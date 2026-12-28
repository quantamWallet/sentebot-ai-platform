"use strict";

const MIN_WITHDRAWAL = 6000;
const WITHDRAWAL_FEE_RATE = 0.05;

function calculateWithdrawal(amount) {
  if (!Number.isSafeInteger(amount) || amount < MIN_WITHDRAWAL) {
    throw new Error("Invalid withdrawal amount. Minimum is UGX 6,000.");
  }

  const fee = Math.ceil(amount * WITHDRAWAL_FEE_RATE);
  const totalDeduction = amount + fee;

  if (
    !Number.isSafeInteger(fee) ||
    !Number.isSafeInteger(totalDeduction)
  ) {
    throw new Error("Withdrawal exceeds the supported limit.");
  }

  return { amount, fee, totalDeduction, currency: "UGX" };
}

function validateWallet(wallet) {
  if (
    !wallet ||
    !Number.isSafeInteger(wallet.availableBalance) ||
    !Number.isSafeInteger(wallet.reservedBalance) ||
    wallet.availableBalance < 0 ||
    wallet.reservedBalance < 0
  ) {
    throw new Error("Invalid wallet balance.");
  }
}

function reserveWithdrawal(wallet, amount) {
  validateWallet(wallet);

  const withdrawal = calculateWithdrawal(amount);

  if (wallet.availableBalance < withdrawal.totalDeduction) {
    throw new Error("Insufficient available wallet balance.");
  }

  const newReservedBalance =
    wallet.reservedBalance + withdrawal.totalDeduction;

  if (!Number.isSafeInteger(newReservedBalance)) {
    throw new Error("Reserved balance exceeds supported limit.");
  }

  return {
    wallet: {
      ...wallet,
      availableBalance:
        wallet.availableBalance - withdrawal.totalDeduction,
      reservedBalance: newReservedBalance
    },
    withdrawal: {
      ...withdrawal,
      status: "pending"
    }
  };
}

function refundRejectedWithdrawal(wallet, withdrawal) {
  validateWallet(wallet);

  if (!withdrawal || withdrawal.status !== "pending") {
    throw new Error("Only pending withdrawals can be rejected.");
  }

  // Recalculate all financial values independently.
  const verified = calculateWithdrawal(withdrawal.amount);

  if (
    withdrawal.currency !== "UGX" ||
    withdrawal.fee !== verified.fee ||
    withdrawal.totalDeduction !== verified.totalDeduction
  ) {
    throw new Error("Withdrawal financial details failed verification.");
  }

  if (wallet.reservedBalance < verified.totalDeduction) {
    throw new Error("Insufficient reserved balance for refund.");
  }

  const availableBalance =
    wallet.availableBalance + verified.totalDeduction;

  const reservedBalance =
    wallet.reservedBalance - verified.totalDeduction;

  if (!Number.isSafeInteger(availableBalance)) {
    throw new Error("Refund exceeds supported wallet balance.");
  }

  return {
    wallet: {
      ...wallet,
      availableBalance,
      reservedBalance
    },
    withdrawal: {
      ...withdrawal,
      status: "rejected"
    }
  };
}

module.exports = {
  calculateWithdrawal,
  reserveWithdrawal,
  refundRejectedWithdrawal
};
