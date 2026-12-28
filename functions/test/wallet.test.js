"use strict";

const assert = require("node:assert/strict");

const {
  reserveWithdrawal,
  refundRejectedWithdrawal
} = require("./financial");

console.log("Testing normal reservation...");

const wallet = {
  availableBalance: 100000,
  reservedBalance: 0
};

const reserved = reserveWithdrawal(wallet, 6000);

assert.equal(reserved.wallet.availableBalance, 93700);
assert.equal(reserved.wallet.reservedBalance, 6300);
assert.equal(reserved.withdrawal.fee, 300);

console.log("Testing insufficient funds...");

assert.throws(() =>
  reserveWithdrawal({ availableBalance: 6299, reservedBalance: 0 }, 6000)
);

console.log("Testing reservation overflow...");

assert.throws(() =>
  reserveWithdrawal({
    availableBalance: 10000,
    reservedBalance: Number.MAX_SAFE_INTEGER
  }, 6000)
);

console.log("Testing valid refund...");

const refunded = refundRejectedWithdrawal(
  reserved.wallet,
  reserved.withdrawal
);

assert.equal(refunded.wallet.availableBalance, 100000);
assert.equal(refunded.wallet.reservedBalance, 0);
assert.equal(refunded.withdrawal.status, "rejected");

console.log("Testing duplicate refund...");

assert.throws(() =>
  refundRejectedWithdrawal(refunded.wallet, refunded.withdrawal)
);

console.log("Testing manipulated fee...");

assert.throws(() =>
  refundRejectedWithdrawal(
    reserved.wallet,
    { ...reserved.withdrawal, fee: 1 }
  )
);

console.log("Testing manipulated total...");

assert.throws(() =>
  refundRejectedWithdrawal(
    reserved.wallet,
    { ...reserved.withdrawal, totalDeduction: 1 }
  )
);

console.log("ALL WALLET SECURITY TESTS PASSED");
