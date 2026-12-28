"use strict";

const { initializeApp } = require("firebase-admin/app");
const { getDatabase } = require("firebase-admin/database");

const { setGlobalOptions } = require("firebase-functions");
const {
  onCall,
  HttpsError
} = require("firebase-functions/v2/https");

const {
  reserveWithdrawalInAccount,
  normalizeUgandaPhone
} = require("./withdrawal");

const {
  reservePaymentReference,
  commitPaymentReference
} = require("./payment-reference");

initializeApp({
  projectId: "sentebot-ai",
  databaseURL:
    "https://sentebot-ai-default-rtdb.europe-west1.firebasedatabase.app"
});

const db = getDatabase();

setGlobalOptions({
  maxInstances: 10
});

// Initialize a user's private financial account.
exports.initializeWallet = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError(
      "unauthenticated",
      "Please sign in before initializing your wallet."
    );
  }

  const uid = request.auth.uid;
  const accountRef = db.ref(`financialAccounts/${uid}`);
  const now = Date.now();

  try {
    const result = await accountRef.transaction((current) => {
      if (current !== null) return current;

      return {
        wallet: {
          currency: "UGX",
          availableBalance: 0,
          reservedBalance: 0,
          createdAt: now,
          updatedAt: now
        },
        withdrawals: {},
        ledger: {},
        createdAt: now,
        updatedAt: now
      };
    });

    if (!result.snapshot.exists()) {
      throw new HttpsError(
        "internal",
        "Financial account initialization failed."
      );
    }

    const account = result.snapshot.val();

    if (
      !account.wallet ||
      account.wallet.currency !== "UGX" ||
      !Number.isSafeInteger(account.wallet.availableBalance) ||
      !Number.isSafeInteger(account.wallet.reservedBalance) ||
      account.wallet.availableBalance < 0 ||
      account.wallet.reservedBalance < 0
    ) {
      throw new HttpsError(
        "failed-precondition",
        "The existing wallet requires administrator review."
      );
    }

    return {
      success: true,
      message: "Wallet is ready.",
      wallet: account.wallet
    };

  } catch (error) {
    console.error("Wallet initialization failed:", error);

    if (error instanceof HttpsError) throw error;

    throw new HttpsError(
      "internal",
      "Unable to initialize your wallet."
    );
  }
});

// Reserve withdrawal funds and create the withdrawal and ledger
// records in one transaction at financialAccounts/{uid}.
exports.requestWithdrawal = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError(
      "unauthenticated",
      "Please sign in before requesting a withdrawal."
    );
  }

  const uid = request.auth.uid;
  const input = request.data;

  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpsError("invalid-argument", "Invalid request.");
  }

  const accountRef = db.ref(`financialAccounts/${uid}`);
  const now = Date.now();

  try {
    // Validate and normalize the phone before entering the transaction.
    const normalizedPhone = normalizeUgandaPhone(input.phoneNumber);

    const result = await accountRef.transaction((current) => {
      const outcome = reserveWithdrawalInAccount(
        current,
        {
          requestId: input.requestId,
          amount: input.amount,
          method: input.method,
          phoneNumber: normalizedPhone
        },
        now
      );

      // Returning undefined aborts an identical duplicate request.
      if (outcome.duplicate) return;

      return outcome.account;
    }, undefined, false);

    const account = result.snapshot.val();
    const existing = account &&
      account.withdrawals &&
      account.withdrawals[input.requestId];

    // Verify an aborted transaction is genuinely an identical duplicate.
    if (!result.committed && existing) {
      if (
        existing.amount === input.amount &&
        existing.method === input.method &&
        existing.phoneNumber === normalizedPhone
      ) {
        return {
          success: true,
          duplicate: true,
          message: "This withdrawal request was already submitted.",
          withdrawal: {
            requestId: existing.requestId,
            amount: existing.amount,
            fee: existing.fee,
            totalDeduction: existing.totalDeduction,
            currency: existing.currency,
            status: existing.status
          }
        };
      }
    }

    if (!result.committed || !account) {
      throw new HttpsError(
        "aborted",
        "Withdrawal could not be completed. Please try again."
      );
    }

    const withdrawal = account.withdrawals &&
      account.withdrawals[input.requestId];

    if (!withdrawal) {
      throw new HttpsError(
        "internal",
        "Withdrawal record could not be verified."
      );
    }

    return {
      success: true,
      duplicate: false,
      message: "Withdrawal request submitted successfully.",
      withdrawal: {
        requestId: withdrawal.requestId,
        amount: withdrawal.amount,
        fee: withdrawal.fee,
        totalDeduction: withdrawal.totalDeduction,
        currency: withdrawal.currency,
        status: withdrawal.status
      },
      wallet: {
        availableBalance: account.wallet.availableBalance,
        reservedBalance: account.wallet.reservedBalance,
        currency: account.wallet.currency
      }
    };

  } catch (error) {
    if (error instanceof HttpsError) throw error;

    const message = error && error.message
      ? error.message
      : "";

    console.error("Withdrawal request failed:", message || "Unknown error");

    const invalidMessages = new Set([
      "Invalid withdrawal request.",
      "Invalid withdrawal request ID.",
      "Unsupported withdrawal method.",
      "Enter a valid Ugandan mobile number.",
      "Invalid withdrawal amount. Minimum is UGX 6,000.",
      "Withdrawal exceeds the supported limit.",
      "This request ID has already been used."
    ]);

    const preconditionMessages = new Set([
      "Financial account or wallet does not exist.",
      "Wallet requires administrator review.",
      "Invalid wallet balance.",
      "Financial account records require administrator review.",
      "Insufficient available wallet balance.",
      "Reserved balance exceeds supported limit.",
      "A conflicting ledger entry already exists."
    ]);

    if (invalidMessages.has(message)) {
      throw new HttpsError("invalid-argument", message);
    }

    if (preconditionMessages.has(message)) {
      throw new HttpsError(
        "failed-precondition",
        message
      );
    }

    throw new HttpsError(
      "internal",
      "Unable to process your withdrawal right now. Please try again."
    );
  }
});

// Settlement functions: administrator-only operations.
const {
  approveWithdrawalInAccount,
  rejectWithdrawalInAccount
} = require("./settlement");

async function verifyAdministrator(adminUid) {
  let snapshot;

  try {
    snapshot = await db.ref(`admins/${adminUid}`).once("value");
  } catch (error) {
    console.error("Administrator verification database error:", error.message);

    throw new HttpsError(
      "internal",
      "Administrator access could not be verified. Please try again."
    );
  }

  const admin = snapshot.val();

  if (
    !admin ||
    admin.active !== true ||
    !["admin", "superadmin"].includes(admin.role)
  ) {
    throw new HttpsError(
      "permission-denied",
      "Administrator access is required."
    );
  }
}

function validateSettlementRequest(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new HttpsError("invalid-argument", "Invalid settlement request.");
  }

  if (
    typeof data.uid !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(data.uid)
  ) {
    throw new HttpsError("invalid-argument", "Invalid user account.");
  }

  if (
    typeof data.requestId !== "string" ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(data.requestId)
  ) {
    throw new HttpsError("invalid-argument", "Invalid withdrawal request ID.");
  }
}

exports.approveWithdrawal = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Please sign in.");
  }

  await verifyAdministrator(request.auth.uid);
  validateSettlementRequest(request.data);

  const { uid, requestId, paymentReference } = request.data;
  const adminUid = request.auth.uid;
  const now = Date.now();

  try {
    await reservePaymentReference(
      db,
      paymentReference,
      uid,
      requestId,
      adminUid,
      now
    );

    const accountRef = db.ref(`financialAccounts/${uid}`);
    let duplicate = false;

    const result = await accountRef.transaction((current) => {
      duplicate = false;

      const outcome = approveWithdrawalInAccount(
        current,
        requestId,
        paymentReference,
        adminUid,
        now
      );

      duplicate = outcome.duplicate;
      return outcome.account;
    }, undefined, false);

    if (!result.committed || !result.snapshot.exists()) {
      throw new HttpsError(
        "aborted",
        "Approval outcome could not be confirmed. Retry using the same payment reference."
      );
    }

    const account = result.snapshot.val();
    const withdrawal = account.withdrawals &&
      account.withdrawals[requestId];

    if (
      !withdrawal ||
      withdrawal.status !== "approved" ||
      withdrawal.paymentReference !== paymentReference.trim()
    ) {
      throw new HttpsError(
        "failed-precondition",
        "Approved withdrawal verification failed. The reference remains reserved for review."
      );
    }

    await commitPaymentReference(
      db,
      paymentReference,
      uid,
      requestId,
      adminUid,
      Date.now()
    );

    return {
      success: true,
      duplicate,
      message: duplicate
        ? "This withdrawal was already approved and its reference verified."
        : "Withdrawal approved and payment reference secured.",
      withdrawal: {
        requestId,
        amount: withdrawal.amount,
        fee: withdrawal.fee,
        totalDeduction: withdrawal.totalDeduction,
        paymentReference: withdrawal.paymentReference,
        status: withdrawal.status
      }
    };
  } catch (error) {
    if (error instanceof HttpsError) throw error;

    console.error("Withdrawal approval failed:", error.message);

    const knownErrors = [
      "Invalid payment reference claim identity.",
      "Invalid payment reference claim timestamp.",
      "This payment reference is already reserved or used by another withdrawal.",
      "Enter a valid mobile-money payment reference.",
      "Only pending withdrawals can be approved.",
      "Withdrawal has already been approved.",
      "Withdrawal record failed verification.",
      "Invalid withdrawal amount. Minimum is UGX 6,000.",
      "Withdrawal financial details failed verification.",
      "Insufficient reserved balance for approval.",
      "Conflicting settlement ledger entry exists.",
      "Financial account requires administrator review."
    ];

    if (knownErrors.includes(error.message)) {
      throw new HttpsError("failed-precondition", error.message);
    }

    throw new HttpsError(
      "internal",
      "Approval could not be fully confirmed. Retry with the original payment reference or request administrator review."
    );
  }
});

exports.rejectWithdrawal = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Please sign in.");
  }

  await verifyAdministrator(request.auth.uid);
  validateSettlementRequest(request.data);

  const { uid, requestId, reason } = request.data;

  const accountRef = db.ref(`financialAccounts/${uid}`);
  const now = Date.now();

  let duplicate = false;

  try {
    const result = await accountRef.transaction((current) => {
      duplicate = false;

      const outcome = rejectWithdrawalInAccount(
        current,
        requestId,
        reason,
        request.auth.uid,
        now
      );

      duplicate = outcome.duplicate;
      return outcome.account;
    }, undefined, false);

    if (!result.committed || !result.snapshot.exists()) {
      throw new HttpsError(
        "aborted",
        "Withdrawal rejection could not be completed."
      );
    }

    const account = result.snapshot.val();
    const withdrawal = account.withdrawals &&
      account.withdrawals[requestId];

    if (!withdrawal || withdrawal.status !== "rejected") {
      throw new HttpsError(
        "internal",
        "Rejected withdrawal could not be verified."
      );
    }

    return {
      success: true,
      duplicate,
      message: duplicate
        ? "This withdrawal was already rejected."
        : "Withdrawal rejected and full refund recorded.",
      withdrawal: {
        requestId,
        amount: withdrawal.amount,
        fee: withdrawal.fee,
        totalDeduction: withdrawal.totalDeduction,
        status: withdrawal.status
      }
    };
  } catch (error) {
    if (error instanceof HttpsError) throw error;

    console.error("Withdrawal rejection failed:", error.message);

    const knownErrors = [
      "Invalid withdrawal request ID.",
      "Only pending withdrawals can be rejected.",
      "Withdrawal record failed verification.",
      "Invalid withdrawal amount. Minimum is UGX 6,000.",
      "Withdrawal financial details failed verification.",
      "Insufficient reserved balance for refund.",
      "Refund exceeds supported wallet balance.",
      "Enter a rejection reason between 3 and 200 characters.",
      "Conflicting refund ledger entry exists.",
      "Financial account requires administrator review."
    ];

    if (knownErrors.includes(error.message)) {
      throw new HttpsError("failed-precondition", error.message);
    }

    throw new HttpsError(
      "internal",
      "Unable to reject this withdrawal."
    );
  }
});
