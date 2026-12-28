"use strict";

const assert = require("node:assert/strict");

const {
  reserveWithdrawalInAccount
} = require("../withdrawal");

const {
  approveWithdrawalInAccount,
  rejectWithdrawalInAccount
} = require("../settlement");

function makeAccount() {
  return {
    wallet: {
      currency: "UGX",
      availableBalance: 100000,
      reservedBalance: 0,
      createdAt: 100,
      updatedAt: 100
    },
    withdrawals: {},
    ledger: {},
    createdAt: 100,
    updatedAt: 100
  };
}

const input = {
  requestId: "withdrawal_0001",
  amount: 6000,
  method: "MTN MoMo Uganda",
  phoneNumber: "0771234567"
};

const adminUid = "test_admin_001";

function makePendingAccount() {
  return reserveWithdrawalInAccount(
    makeAccount(),
    input,
    200
  ).account;
}

console.log("Testing manual approval...");

const pending = makePendingAccount();

const approved = approveWithdrawalInAccount(
  pending,
  input.requestId,
  "MTNREF12345",
  adminUid,
  300
);

assert.equal(approved.duplicate, false);
assert.equal(approved.withdrawal.status, "approved");
assert.equal(approved.withdrawal.paymentReference, "MTNREF12345");
assert.equal(approved.withdrawal.processedBy, adminUid);
assert.equal(approved.withdrawal.processedAt, 300);
assert.equal(approved.account.wallet.availableBalance, 93700);
assert.equal(approved.account.wallet.reservedBalance, 0);
assert.equal(Object.keys(approved.account.ledger).length, 3);

console.log("Testing approval ledger audit...");

assert.equal(
  approved.account.ledger.withdrawal_payout_withdrawal_0001.processedBy,
  adminUid
);

assert.equal(
  approved.account.ledger.withdrawal_fee_withdrawal_0001.processedBy,
  adminUid
);

console.log("Testing duplicate approval...");

const duplicateApproval = approveWithdrawalInAccount(
  approved.account,
  input.requestId,
  "MTNREF12345",
  adminUid,
  400
);

assert.equal(duplicateApproval.duplicate, true);
assert.equal(duplicateApproval.account.wallet.reservedBalance, 0);
assert.equal(Object.keys(duplicateApproval.account.ledger).length, 3);

console.log("Testing conflicting approval...");

assert.throws(() =>
  approveWithdrawalInAccount(
    approved.account,
    input.requestId,
    "DIFFERENT123",
    adminUid,
    500
  )
);

console.log("Testing rejection and full refund...");

const rejected = rejectWithdrawalInAccount(
  makePendingAccount(),
  input.requestId,
  "Incorrect payout details",
  adminUid,
  600
);

assert.equal(rejected.withdrawal.status, "rejected");
assert.equal(rejected.withdrawal.rejectedBy, adminUid);
assert.equal(rejected.withdrawal.processedBy, adminUid);
assert.equal(rejected.withdrawal.processedAt, 600);
assert.equal(rejected.account.wallet.availableBalance, 100000);
assert.equal(rejected.account.wallet.reservedBalance, 0);

assert.equal(
  rejected.account.ledger.withdrawal_refund_withdrawal_0001.amount,
  6300
);

assert.equal(
  rejected.account.ledger.withdrawal_refund_withdrawal_0001.processedBy,
  adminUid
);

console.log("Testing duplicate rejection...");

const duplicateRejection = rejectWithdrawalInAccount(
  rejected.account,
  input.requestId,
  "Incorrect payout details",
  adminUid,
  700
);

assert.equal(duplicateRejection.duplicate, true);
assert.equal(duplicateRejection.account.wallet.availableBalance, 100000);

console.log("Testing approval after rejection...");

assert.throws(() =>
  approveWithdrawalInAccount(
    rejected.account,
    input.requestId,
    "MTNREF12345",
    adminUid,
    800
  )
);

console.log("Testing rejection after approval...");

assert.throws(() =>
  rejectWithdrawalInAccount(
    approved.account,
    input.requestId,
    "Incorrect payout details",
    adminUid,
    900
  )
);

console.log("Testing invalid payment reference...");

assert.throws(() =>
  approveWithdrawalInAccount(
    makePendingAccount(),
    input.requestId,
    "!",
    adminUid,
    1000
  )
);

console.log("Testing invalid rejection reason...");

assert.throws(() =>
  rejectWithdrawalInAccount(
    makePendingAccount(),
    input.requestId,
    " ",
    adminUid,
    1100
  )
);

console.log("Testing invalid administrator identity...");

assert.throws(() =>
  approveWithdrawalInAccount(
    makePendingAccount(),
    input.requestId,
    "MTNREF12345",
    "",
    1200
  )
);

console.log("ALL SETTLEMENT TESTS PASSED");
