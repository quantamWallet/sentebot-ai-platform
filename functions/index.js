
"use strict";

const crypto = require("crypto");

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

const {
  approveWithdrawalInAccount,
  rejectWithdrawalInAccount
} = require("./settlement");

initializeApp({
  projectId: "sentebot-ai",
  databaseURL:
    "https://sentebot-ai-default-rtdb.europe-west1.firebasedatabase.app"
});

const db = getDatabase();

setGlobalOptions({
  maxInstances: 10
});

// ---------------------------------------------------------
// REGISTRATION HELPERS
// ---------------------------------------------------------

function validateRegistrationInput(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new HttpsError("invalid-argument", "Invalid registration details.");
  }

  const username =
    typeof data.username === "string"
      ? data.username.trim()
      : "";

  if (!/^[a-z]{6}$/.test(username)) {
    throw new HttpsError(
      "invalid-argument",
      "Username must contain exactly six lowercase letters."
    );
  }

  let phoneNumber;

  try {
    phoneNumber = normalizeUgandaPhone(data.phone);
  } catch (error) {
    throw new HttpsError(
      "invalid-argument",
      "Enter a valid Ugandan mobile number."
    );
  }

  const referralCodeEntered =
    typeof data.referralCodeEntered === "string"
      ? data.referralCodeEntered.trim().toUpperCase()
      : "";

  if (
    referralCodeEntered.length > 30 ||
    (referralCodeEntered &&
      !/^[A-Z0-9_-]+$/.test(referralCodeEntered))
  ) {
    throw new HttpsError(
      "invalid-argument",
      "The referral code format is invalid."
    );
  }

  return {
    username,
    usernameLower: username,
    phone: phoneNumber,
    referralCodeEntered
  };
}

async function reserveUniqueReferralCode(uid) {
  const referralCodesRef = db.ref("referralCodes");

  for (let attempt = 0; attempt < 10; attempt++) {
    const code = crypto
      .randomBytes(6)
      .toString("hex")
      .toUpperCase();

    const codeRef = referralCodesRef.child(code);

    const result = await codeRef.transaction((current) => {
      if (current === null) return uid;
      return;
    }, undefined, false);

    if (result.committed && result.snapshot.val() === uid) {
      return code;
    }
  }

  throw new HttpsError(
    "resource-exhausted",
    "A referral code could not be generated. Please try again."
  );
}

async function releaseReferralCode(code, uid) {
  if (!code) return;

  const codeRef = db.ref(`referralCodes/${code}`);

  await codeRef.transaction((current) => {
    return current === uid ? null : current;
  }, undefined, false);
}

// ---------------------------------------------------------
// COMPLETE REGISTRATION
// ---------------------------------------------------------
//
// The user first creates their Firebase Authentication
// account. This callable then securely creates their profile,
// reserves their username and creates referral tracking.
//
// The password is never sent to or stored by this function.
// ---------------------------------------------------------

exports.completeRegistration = onCall(
  { region: "europe-west1" },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError(
        "unauthenticated",
        "Please sign in before completing registration."
      );
    }

    const uid = request.auth.uid;
    const email =
      typeof request.auth.token.email === "string"
        ? request.auth.token.email
        : "";

    if (!email) {
      throw new HttpsError(
        "failed-precondition",
        "Your authenticated account does not have an email address."
      );
    }

    const input = validateRegistrationInput(request.data);

    const userRef = db.ref(`users/${uid}`);
    const usernameRef = db.ref(
      `usernames/${input.usernameLower}`
    );

    let reservedReferralCode = null;

    try {
      // If registration was already completed, return the
      // existing profile instead of creating another one.
      const existingSnapshot = await userRef.once("value");

      if (existingSnapshot.exists()) {
        const existing = existingSnapshot.val();

        if (
          existing.username !== input.username ||
          existing.uid !== uid
        ) {
          throw new HttpsError(
            "failed-precondition",
            "Your account already has a different registered username."
          );
        }

        // Repair the referral relationship if a previous
        // registration attempt stopped after profile creation.
        if (existing.referredBy) {
          const referralPath =
            `referrals/${existing.referredBy}/${uid}`;

          const referralSnapshot = await db
            .ref(referralPath)
            .once("value");

          if (!referralSnapshot.exists()) {
            await db.ref().update({
              [referralPath]: {
                referredUid: uid,
                referralCode: existing.referralCodeEntered || "",
                status: "registered",
                createdAt: existing.createdAt || Date.now()
              }
            });
          }
        }

        return {
          success: true,
          existing: true,
          message: "Your registration is already complete.",
          username: existing.username,
          referralCode: existing.referralCode
        };
      }

      // Check and resolve the supplied referral code.
      let referrerUid = null;

      if (input.referralCodeEntered) {
        const referrerSnapshot = await db
          .ref(`referralCodes/${input.referralCodeEntered}`)
          .once("value");

        if (!referrerSnapshot.exists()) {
          throw new HttpsError(
            "invalid-argument",
            "The referral code you entered is not valid."
          );
        }

        referrerUid = referrerSnapshot.val();

        if (referrerUid === uid) {
          throw new HttpsError(
            "invalid-argument",
            "You cannot use your own referral code."
          );
        }

        const referrerProfile = await db
          .ref(`users/${referrerUid}`)
          .once("value");

        if (!referrerProfile.exists()) {
          throw new HttpsError(
            "failed-precondition",
            "The referral account could not be verified."
          );
        }
      }

      // Reserve the username. A username already owned by
      // another UID can never be claimed by this account.
      const usernameResult = await usernameRef.transaction(
        (current) => {
          if (current === null) return uid;
          if (current === uid) return current;
          return;
        },
        undefined,
        false
      );

      if (
        !usernameResult.committed ||
        usernameResult.snapshot.val() !== uid
      ) {
        throw new HttpsError(
          "already-exists",
          "That username is already taken. Please choose another."
        );
      }

      // Generate and reserve this user's unique referral code.
      reservedReferralCode = await reserveUniqueReferralCode(uid);

      const now = Date.now();

      const profile = {
        uid,
        username: input.username,
        usernameLower: input.usernameLower,
        fullName: input.username,
        email,
        phone: input.phone,
        referralCode: reservedReferralCode,
        referralCodeEntered: input.referralCodeEntered,
        status: "registered",
        createdAt: now
      };

      if (referrerUid) {
        profile.referredBy = referrerUid;
      }

      // Create the profile only if it does not already exist.
      // This protects against simultaneous registration calls.
      const profileResult = await userRef.transaction(
        (current) => {
          if (current === null) return profile;
          return;
        },
        undefined,
        false
      );

      if (!profileResult.committed) {
        const savedProfile = profileResult.snapshot.val();

        await releaseReferralCode(reservedReferralCode, uid);
        reservedReferralCode = null;

        if (
          savedProfile &&
          savedProfile.uid === uid &&
          savedProfile.username === input.username
        ) {
          return {
            success: true,
            existing: true,
            message: "Your registration is already complete.",
            username: savedProfile.username,
            referralCode: savedProfile.referralCode
          };
        }

        throw new HttpsError(
          "already-exists",
          "Your registration profile already exists."
        );
      }

      // Create the referral relationship. This is tracking
      // only; the 5% reward is paid by the investment backend.
      if (referrerUid) {
        await db.ref().update({
          [`referrals/${referrerUid}/${uid}`]: {
            referredUid: uid,
            referralCode: input.referralCodeEntered,
            status: "registered",
            createdAt: now
          }
        });
      }

      return {
        success: true,
        message: "Registration completed successfully.",
        username: input.username,
        referralCode: reservedReferralCode
      };

    } catch (error) {
      if (reservedReferralCode) {
        try {
          await releaseReferralCode(reservedReferralCode, uid);
        } catch (cleanupError) {
          console.error(
            "Referral code cleanup failed:",
            cleanupError.message
          );
        }
      }

      if (error instanceof HttpsError) {
        throw error;
      }

      console.error(
        "Registration completion failed:",
        error && error.message ? error.message : "Unknown error"
      );

      throw new HttpsError(
        "internal",
        "Registration could not be completed. Please try again."
      );
    }
  }
);

// ---------------------------------------------------------
// INITIALIZE WALLET
// ---------------------------------------------------------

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

// ---------------------------------------------------------
// REQUEST WITHDRAWAL
// ---------------------------------------------------------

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

      if (outcome.duplicate) return;

      return outcome.account;
    }, undefined, false);

    const account = result.snapshot.val();
    const existing = account &&
      account.withdrawals &&
      account.withdrawals[input.requestId];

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
      throw new HttpsError("failed-precondition", message);
    }

    throw new HttpsError(
      "internal",
      "Unable to process your withdrawal right now. Please try again."
    );
  }
});

// ---------------------------------------------------------
// ADMINISTRATOR VERIFICATION
// ---------------------------------------------------------

async function verifyAdministrator(adminUid) {
  let snapshot;

  try {
    snapshot = await db.ref(`admins/${adminUid}`).once("value");
  } catch (error) {
    console.error(
      "Administrator verification database error:",
      error.message
    );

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
    throw new HttpsError(
      "invalid-argument",
      "Invalid withdrawal request ID."
    );
  }
}

// ---------------------------------------------------------
// APPROVE WITHDRAWAL
// ---------------------------------------------------------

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
