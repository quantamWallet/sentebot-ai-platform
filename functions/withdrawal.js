"use strict";

const { reserveWithdrawal } = require("./financial");

const ALLOWED_METHODS = new Set([
  "MTN MoMo Uganda",
  "Airtel Money Uganda"
]);

function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function normalizeUgandaPhone(phoneNumber) {
  if (typeof phoneNumber !== "string") {
    throw new Error("Enter a valid Ugandan mobile number.");
  }

  const phone = phoneNumber.trim();

  if (/^07[0-9]{8}$/.test(phone)) {
    return `256${phone.slice(1)}`;
  }

  if (/^2567[0-9]{8}$/.test(phone)) {
    return phone;
  }

  if (/^\+2567[0-9]{8}$/.test(phone)) {
    return phone.slice(1);
  }

  throw new Error("Enter a valid Ugandan mobile number.");
}

function validateWithdrawalInput(input) {
  if (!isPlainObject(input)) {
    throw new Error("Invalid withdrawal request.");
  }

  if (
    typeof input.requestId !== "string" ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(input.requestId)
  ) {
    throw new Error("Invalid withdrawal request ID.");
  }

  if (!ALLOWED_METHODS.has(input.method)) {
    throw new Error("Unsupported withdrawal method.");
  }

  normalizeUgandaPhone(input.phoneNumber);
}

function reserveWithdrawalInAccount(account, input, now = Date.now()) {
  validateWithdrawalInput(input);

  if (!Number.isSafeInteger(now) || now < 0) {
    throw new Error("Invalid transaction timestamp.");
  }

  if (
    !isPlainObject(account) ||
    !isPlainObject(account.wallet)
  ) {
    throw new Error("Financial account or wallet does not exist.");
  }

  if (
    account.wallet.currency !== "UGX" ||
    !Number.isSafeInteger(account.wallet.availableBalance) ||
    !Number.isSafeInteger(account.wallet.reservedBalance) ||
    account.wallet.availableBalance < 0 ||
    account.wallet.reservedBalance < 0
  ) {
    throw new Error("Wallet requires administrator review.");
  }

  const withdrawals =
    account.withdrawals === undefined ? {} : account.withdrawals;

  const ledger =
    account.ledger === undefined ? {} : account.ledger;

  if (!isPlainObject(withdrawals) || !isPlainObject(ledger)) {
    throw new Error("Financial account records require administrator review.");
  }

  const requestId = input.requestId;
  const phoneNumber = normalizeUgandaPhone(input.phoneNumber);
  const existing = withdrawals[requestId];

  if (existing) {
    if (
      !isPlainObject(existing) ||
      existing.amount !== input.amount ||
      existing.method !== input.method ||
      existing.phoneNumber !== phoneNumber
    ) {
      throw new Error("This request ID has already been used.");
    }

    return {
      account,
      withdrawal: existing,
      duplicate: true
    };
  }

  const reserved = reserveWithdrawal(account.wallet, input.amount);

  const withdrawal = {
    ...reserved.withdrawal,
    requestId,
    method: input.method,
    phoneNumber,
    createdAt: now,
    updatedAt: now
  };

  const ledgerId = `withdrawal_reservation_${requestId}`;

  if (Object.prototype.hasOwnProperty.call(ledger, ledgerId)) {
    throw new Error("A conflicting ledger entry already exists.");
  }

  const ledgerEntry = {
    entryId: ledgerId,
    type: "withdrawal_reservation",
    direction: "reserve",
    amount: withdrawal.totalDeduction,
    requestedAmount: withdrawal.amount,
    fee: withdrawal.fee,
    currency: "UGX",
    status: "reserved",
    availableBalanceBefore: account.wallet.availableBalance,
    availableBalanceAfter: reserved.wallet.availableBalance,
    reservedBalanceBefore: account.wallet.reservedBalance,
    reservedBalanceAfter: reserved.wallet.reservedBalance,
    withdrawalRequestId: requestId,
    createdAt: now
  };

  return {
    account: {
      ...account,
      wallet: {
        ...reserved.wallet,
        updatedAt: now
      },
      withdrawals: {
        ...withdrawals,
        [requestId]: withdrawal
      },
      ledger: {
        ...ledger,
        [ledgerId]: ledgerEntry
      },
      updatedAt: now
    },
    withdrawal,
    duplicate: false
  };
}

module.exports = {
  reserveWithdrawalInAccount,
  normalizeUgandaPhone
};
