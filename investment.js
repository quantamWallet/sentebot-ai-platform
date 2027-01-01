"use strict";

const plans = {
  "4h": { durationMs: 4 * 60 * 60 * 1000, low: 30, middle: 50, high: 60 },
  "1d": { durationMs: 24 * 60 * 60 * 1000, low: 53, middle: 53, high: 60 },
  "7d": { durationMs: 7 * 24 * 60 * 60 * 1000, low: 53, middle: 53, high: 120 },
  "14d": { durationMs: 14 * 24 * 60 * 60 * 1000, low: 53, middle: 53, high: 160 },
  "30d": { durationMs: 30 * 24 * 60 * 60 * 1000, low: 53, middle: 53, high: 300 },
  "60d": { durationMs: 60 * 24 * 60 * 60 * 1000, low: 53, middle: 53, high: 500 }
};

const durationLabels = {
  "4h": "4 Hours",
  "1d": "1 Day",
  "7d": "7 Days",
  "14d": "14 Days",
  "30d": "30 Days",
  "60d": "60 Days"
};

function isValidInvestmentAmount(amount) {
  return Number.isSafeInteger(amount) &&
    amount <= 1000000000 &&
    (amount === 10000 ||
      amount === 20000 ||
      amount >= 91000);
}

function createInvestment(uid, email, requestId, amount, duration, now) {
  if (!Object.hasOwn(plans, duration)) {
    return null;
  }

  const plan = plans[duration];

  const rate = amount < 250000
    ? plan.low
    : amount < 500000
      ? plan.middle
      : plan.high;
  const profit = Math.round(amount * rate / 100);

  return {
    requestId,
    uid,
    email: email || "",
    amount,
    currency: "UGX",
    duration,
    durationLabel: durationLabels[duration],
    proposedRate: rate,
    projectedProfit: profit,
    projectedTotal: amount + profit,
    status: "active",
    submittedAt: now,
    maturesAt: now + plan.durationMs
  };
}

function reserveInvestment(current, investment) {
  if (!current || !current.wallet) {
    return null;
  }

  const requests = current.investmentRequests || {};
  const wallet = current.wallet;
  const available = wallet.availableBalance;
  const reserved = wallet.reservedBalance;
  const amount = investment.amount;

  if (
    Object.hasOwn(requests, investment.requestId) ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !Number.isSafeInteger(available) ||
    !Number.isSafeInteger(reserved) ||
    available < amount ||
    reserved < 0 ||
    !Number.isSafeInteger(reserved + amount)
  ) {
    return null;
  }

  return {
    ...current,
    wallet: {
      ...wallet,
      availableBalance: available - amount,
      reservedBalance: reserved + amount
    },
    investmentRequests: {
      ...requests,
      [investment.requestId]: investment
    }
  };
}

function matureInvestment(current, requestId, now) {
  if (!current || !current.wallet) {
    return null;
  }

  const requests = current.investmentRequests || {};
  const investment = Object.hasOwn(requests, requestId)
    ? requests[requestId]
    : null;

  if (!investment || investment.status !== "active") {
    return null;
  }

  const wallet = current.wallet;
  const amount = investment.amount;
  const profit = investment.projectedProfit;
  const total = investment.projectedTotal;
  const available = wallet.availableBalance;
  const reserved = wallet.reservedBalance;

  if (
    !Number.isSafeInteger(investment.maturesAt) ||
    investment.maturesAt > now ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !Number.isSafeInteger(profit) ||
    profit < 0 ||
    total !== amount + profit ||
    !Number.isSafeInteger(available) ||
    !Number.isSafeInteger(reserved) ||
    reserved < amount ||
    !Number.isSafeInteger(available + total) ||
    !Number.isSafeInteger(reserved - amount)
  ) {
    return null;
  }

  const maturedInvestment = {
    ...investment,
    status: "matured",
    maturedAt: now
  };

  return {
    ...current,
    wallet: {
      ...wallet,
      availableBalance: available + total,
      reservedBalance: reserved - amount
    },
    investmentRequests: {
      ...requests,
      [requestId]: maturedInvestment
    },
    ledger: {
      ...(current.ledger || {}),
      [`investment_profit_${requestId}`]: {
        type: "investment_profit",
        amount: profit,
        currency: "UGX",
        investmentId: requestId,
        createdAt: now
      }
    }
  };
}

module.exports = {
  createInvestment,
  isValidInvestmentAmount,
  matureInvestment,
  plans,
  reserveInvestment
};
