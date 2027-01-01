"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createInvestment,
  isValidInvestmentAmount,
  matureInvestment,
  reserveInvestment
} = require("../investment");

test("investment amount validation matches the page limits", () => {
  for (const amount of [10000, 20000, 91000, 1000000000]) {
    assert.equal(isValidInvestmentAmount(amount), true);
  }

  for (const amount of [0, 20001, 90999, 1000000001, 10000.5]) {
    assert.equal(isValidInvestmentAmount(amount), false);
  }
});

test("investment calculation uses the selected amount tier and maturity", () => {
  const investment = createInvestment(
    "user-1",
    "user@example.com",
    "request-123",
    500000,
    "60d",
    1000
  );

  assert.equal(investment.proposedRate, 500);
  assert.equal(investment.projectedProfit, 2500000);
  assert.equal(investment.projectedTotal, 3000000);
  assert.equal(investment.maturesAt, 1000 + 60 * 24 * 60 * 60 * 1000);
  assert.equal(investment.status, "active");
});

test("investment calculation rejects unknown durations", () => {
  assert.equal(
    createInvestment("user-1", "", "request-123", 100000, "2d", 1000),
    null
  );
  assert.equal(
    createInvestment("user-1", "", "request-123", 100000, "__proto__", 1000),
    null
  );
});

test("investment reservation deducts available and increases reserved", () => {
  const account = reserveInvestment(
    {
      wallet: {
        availableBalance: 150000,
        reservedBalance: 5000,
        currency: "UGX"
      }
    },
    {
      requestId: "request-123",
      amount: 100000,
      status: "active"
    }
  );

  assert.equal(account.wallet.availableBalance, 50000);
  assert.equal(account.wallet.reservedBalance, 105000);
  assert.equal(account.investmentRequests["request-123"].status, "active");
});

test("investment reservation rejects insufficient funds and duplicate IDs", () => {
  const existing = {
    wallet: { availableBalance: 1000, reservedBalance: 0 },
    investmentRequests: {
      "request-123": { amount: 1000 }
    }
  };

  assert.equal(
    reserveInvestment(existing, {
      requestId: "request-456",
      amount: 10000
    }),
    null
  );
  assert.equal(
    reserveInvestment(existing, {
      requestId: "request-123",
      amount: 100
    }),
    null
  );
});

test("maturity credits principal and projected profit exactly once", () => {
  const account = {
    wallet: {
      availableBalance: 25000,
      reservedBalance: 100000,
      currency: "UGX"
    },
    investmentRequests: {
      "request-123": {
        requestId: "request-123",
        amount: 100000,
        projectedProfit: 53000,
        projectedTotal: 153000,
        maturesAt: 2000,
        status: "active"
      }
    }
  };

  const matured = matureInvestment(account, "request-123", 2000);

  assert.equal(matured.wallet.availableBalance, 178000);
  assert.equal(matured.wallet.reservedBalance, 0);
  assert.equal(
    matured.investmentRequests["request-123"].status,
    "matured"
  );
  assert.equal(
    matured.ledger["investment_profit_request-123"].amount,
    53000
  );
  assert.equal(matureInvestment(matured, "request-123", 2001), null);
});

test("maturity does not credit before its deadline", () => {
  const account = {
    wallet: { availableBalance: 0, reservedBalance: 100000 },
    investmentRequests: {
      "request-123": {
        amount: 100000,
        projectedProfit: 53000,
        projectedTotal: 153000,
        maturesAt: 2000,
        status: "active"
      }
    }
  };

  assert.equal(matureInvestment(account, "request-123", 1999), null);
});
