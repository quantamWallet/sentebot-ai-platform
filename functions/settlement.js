"use strict";

const {
  calculateWithdrawal,
  refundRejectedWithdrawal
} = require("./financial");

function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function validateAccount(account) {
  if (
    !isPlainObject(account) ||
    !isPlainObject(account.wallet) ||
    account.wallet.currency !== "UGX" ||
    !Number.isSafeInteger(account.wallet.availableBalance) ||
    !Number.isSafeInteger(account.wallet.reservedBalance) ||
    account.wallet.availableBalance < 0 ||
    account.wallet.reservedBalance < 0 ||
    !isPlainObject(account.withdrawals) ||
    !isPlainObject(account.ledger)
  ) {
    throw new Error("Financial account requires administrator review.");
  }
}

function validateAdmin(adminUid) {
  if (
    typeof adminUid !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(adminUid)
  ) {
    throw new Error("Invalid administrator identity.");
  }
}

function verifyWithdrawal(withdrawal, requestId) {
  if (
    !isPlainObject(withdrawal) ||
    withdrawal.requestId !== requestId ||
    withdrawal.currency !== "UGX"
  ) {
    throw new Error("Withdrawal record failed verification.");
  }

  const verified = calculateWithdrawal(withdrawal.amount);

  if (
    withdrawal.fee !== verified.fee ||
    withdrawal.totalDeduction !== verified.totalDeduction
  ) {
    throw new Error("Withdrawal financial details failed verification.");
  }

  return verified;
}

function validateSettlementInput(requestId, now) {
  if (
    typeof requestId !== "string" ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(requestId)
  ) {
    throw new Error("Invalid withdrawal request ID.");
  }

  if (!Number.isSafeInteger(now) || now < 0) {
    throw new Error("Invalid transaction timestamp.");
  }
}

function approveWithdrawalInAccount(
  account,
  requestId,
  paymentReference,
  adminUid,
  now = Date.now()
) {
  validateSettlementInput(requestId, now);
  validateAdmin(adminUid);

  if (
    typeof paymentReference !== "string" ||
    !/^[A-Za-z0-9_-]{4,80}$/.test(paymentReference.trim())
  ) {
    throw new Error("Enter a valid mobile-money payment reference.");
  }

  const reference = paymentReference.trim();

  validateAccount(account);

  const withdrawal = account.withdrawals[requestId];
  const verified = verifyWithdrawal(withdrawal, requestId);

  if (withdrawal.status === "approved") {
    if (
      withdrawal.paymentReference === reference &&
      withdrawal.processedBy === adminUid
    ) {
      return {
        account,
        withdrawal,
        duplicate: true
      };
    }

    if (withdrawal.paymentReference === reference) {
      return {
        account,
        withdrawal,
        duplicate: true
      };
    }

    throw new Error("Withdrawal has already been approved.");
  }

  if (withdrawal.status !== "pending") {
    throw new Error("Only pending withdrawals can be approved.");
  }

  if (account.wallet.reservedBalance < verified.totalDeduction) {
    throw new Error("Insufficient reserved balance for approval.");
  }

  const payoutLedgerId = `withdrawal_payout_${requestId}`;
  const feeLedgerId = `withdrawal_fee_${requestId}`;

  if (
    Object.prototype.hasOwnProperty.call(account.ledger, payoutLedgerId) ||
    Object.prototype.hasOwnProperty.call(account.ledger, feeLedgerId)
  ) {
    throw new Error("Conflicting settlement ledger entry exists.");
  }

  const reservedBefore = account.wallet.reservedBalance;
  const reservedAfter = reservedBefore - verified.totalDeduction;

  const updatedWithdrawal = {
    ...withdrawal,
    status: "approved",
    paymentReference: reference,
    processedBy: adminUid,
    processedAt: now,
    updatedAt: now
  };

  const commonLedger = {
    currency: "UGX",
    status: "completed",
    withdrawalRequestId: requestId,
    processedBy: adminUid,
    createdAt: now,
    reservedBalanceBefore: reservedBefore,
    reservedBalanceAfter: reservedAfter
  };

  return {
    account: {
      ...account,
      wallet: {
        ...account.wallet,
        reservedBalance: reservedAfter,
        updatedAt: now
      },
      withdrawals: {
        ...account.withdrawals,
        [requestId]: updatedWithdrawal
      },
      ledger: {
        ...account.ledger,
        [payoutLedgerId]: {
          ...commonLedger,
          entryId: payoutLedgerId,
          type: "withdrawal_payout",
          direction: "payout",
          amount: verified.amount,
          paymentReference: reference
        },
        [feeLedgerId]: {
          ...commonLedger,
          entryId: feeLedgerId,
          type: "platform_withdrawal_fee",
          direction: "fee_collected",
          amount: verified.fee,
          paymentReference: reference
        }
      },
      updatedAt: now
    },
    withdrawal: updatedWithdrawal,
    duplicate: false
  };
}

function rejectWithdrawalInAccount(
  account,
  requestId,
  rejectionReason,
  adminUid,
  now = Date.now()
) {
  validateSettlementInput(requestId, now);
  validateAdmin(adminUid);
  validateAccount(account);

  const withdrawal = account.withdrawals[requestId];
  const verified = verifyWithdrawal(withdrawal, requestId);

  if (withdrawal.status === "rejected") {
    return {
      account,
      withdrawal,
      duplicate: true
    };
  }

  if (withdrawal.status !== "pending") {
    throw new Error("Only pending withdrawals can be rejected.");
  }

  const reason =
    typeof rejectionReason === "string"
      ? rejectionReason.trim()
      : "";

  if (reason.length < 3 || reason.length > 200) {
    throw new Error(
      "Enter a rejection reason between 3 and 200 characters."
    );
  }

  const refund = refundRejectedWithdrawal(
    account.wallet,
    withdrawal
  );

  const ledgerId = `withdrawal_refund_${requestId}`;

  if (Object.prototype.hasOwnProperty.call(account.ledger, ledgerId)) {
    throw new Error("Conflicting refund ledger entry exists.");
  }

  const updatedWithdrawal = {
    ...refund.withdrawal,
    rejectionReason: reason,
    rejectedBy: adminUid,
    processedBy: adminUid,
    processedAt: now,
    updatedAt: now
  };

  const ledgerEntry = {
    entryId: ledgerId,
    type: "withdrawal_refund",
    direction: "refund",
    amount: verified.totalDeduction,
    requestedAmount: verified.amount,
    fee: verified.fee,
    currency: "UGX",
    status: "completed",
    processedBy: adminUid,
    availableBalanceBefore: account.wallet.availableBalance,
    availableBalanceAfter: refund.wallet.availableBalance,
    reservedBalanceBefore: account.wallet.reservedBalance,
    reservedBalanceAfter: refund.wallet.reservedBalance,
    withdrawalRequestId: requestId,
    createdAt: now
  };

  return {
    account: {
      ...account,
      wallet: {
        ...refund.wallet,
        updatedAt: now
      },
      withdrawals: {
        ...account.withdrawals,
        [requestId]: updatedWithdrawal
      },
      ledger: {
        ...account.ledger,
        [ledgerId]: ledgerEntry
      },
      updatedAt: now
    },
    withdrawal: updatedWithdrawal,
    duplicate: false
  };
}

module.exports = {
  approveWithdrawalInAccount,
  rejectWithdrawalInAccount
};
