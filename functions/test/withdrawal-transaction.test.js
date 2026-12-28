"use strict";

const assert = require("node:assert/strict");
const { reserveWithdrawalInAccount } = require("../withdrawal");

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
  phoneNumber: "256771234567"
};

console.log("Testing reservation...");
const original = makeAccount();
const result = reserveWithdrawalInAccount(original, input, 200);

assert.equal(result.duplicate, false);
assert.equal(result.account.wallet.availableBalance, 93700);
assert.equal(result.account.wallet.reservedBalance, 6300);
assert.equal(result.withdrawal.fee, 300);
assert.equal(result.withdrawal.totalDeduction, 6300);
assert.equal(result.withdrawal.status, "pending");
assert.equal(Object.keys(result.account.withdrawals).length, 1);
assert.equal(Object.keys(result.account.ledger).length, 1);
assert.equal(original.wallet.availableBalance, 100000);

console.log("Testing duplicate request...");
const duplicate = reserveWithdrawalInAccount(result.account, input, 300);
assert.equal(duplicate.duplicate, true);
assert.equal(duplicate.account.wallet.availableBalance, 93700);
assert.equal(Object.keys(duplicate.account.ledger).length, 1);

console.log("Testing reused request ID...");
assert.throws(() => reserveWithdrawalInAccount(result.account, {
  ...input,
  amount: 10000
}, 400));

console.log("Testing invalid payment method...");
assert.throws(() => reserveWithdrawalInAccount(makeAccount(), {
  ...input,
  method: "Bank Transfer"
}, 500));

console.log("Testing invalid phone...");
assert.throws(() => reserveWithdrawalInAccount(makeAccount(), {
  ...input,
  phoneNumber: "123"
}, 600));

console.log("Testing invalid request ID...");
assert.throws(() => reserveWithdrawalInAccount(makeAccount(), {
  ...input,
  requestId: "bad id"
}, 700));

console.log("Testing insufficient funds...");
const poor = makeAccount();
poor.wallet.availableBalance = 6299;
assert.throws(() => reserveWithdrawalInAccount(poor, input, 800));

console.log("Testing reserved balance overflow...");
const overflow = makeAccount();
overflow.wallet.reservedBalance = Number.MAX_SAFE_INTEGER;
assert.throws(() => reserveWithdrawalInAccount(overflow, input, 900));

console.log("ALL WITHDRAWAL LOGIC TESTS PASSED");

// Additional security tests
const { normalizeUgandaPhone } = require("../withdrawal");

console.log("Testing Uganda phone normalization...");

assert.equal(normalizeUgandaPhone("0771234567"), "256771234567");
assert.equal(normalizeUgandaPhone("256771234567"), "256771234567");
assert.equal(normalizeUgandaPhone("+256771234567"), "256771234567");

console.log("Testing invalid Uganda phone formats...");

assert.throws(() => normalizeUgandaPhone("123456789"));
assert.throws(() => normalizeUgandaPhone("256123456789"));
assert.throws(() => normalizeUgandaPhone("+254771234567"));

console.log("Testing invalid wallet currency...");

const wrongCurrency = makeAccount();
wrongCurrency.wallet.currency = "USD";

assert.throws(() =>
  reserveWithdrawalInAccount(wrongCurrency, input, 1000)
);

console.log("Testing malformed account records...");

const badWithdrawals = makeAccount();
badWithdrawals.withdrawals = [];

assert.throws(() =>
  reserveWithdrawalInAccount(badWithdrawals, input, 1100)
);

const badLedger = makeAccount();
badLedger.ledger = [];

assert.throws(() =>
  reserveWithdrawalInAccount(badLedger, input, 1200)
);

console.log("ALL ADDITIONAL SECURITY TESTS PASSED");
