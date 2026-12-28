"use strict";

const assert = require("node:assert/strict");
const { calculateWithdrawal } = require("./financial");

console.log("Testing valid withdrawals...");

const cases = [
  [6000, 300, 6300],
  [6001, 301, 6302],
  [10000, 500, 10500],
  [25001, 1251, 26252],
  [100000, 5000, 105000]
];

for (const [amount, fee, total] of cases) {
  const result = calculateWithdrawal(amount);

  assert.equal(result.fee, fee);
  assert.equal(result.totalDeduction, total);
}

console.log("Testing invalid withdrawals...");

const invalidAmounts = [
  0, -6000, 5999, 6000.5, "10000", null, NaN,
  Infinity, Number.MAX_SAFE_INTEGER
];

for (const amount of invalidAmounts) {
  assert.throws(() => calculateWithdrawal(amount));
}

console.log("ALL FINANCIAL TESTS PASSED");
