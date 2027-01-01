
"use strict";

const express = require("express");
const cors = require("cors");
const admin = require("firebase-admin");
const { rateLimit } = require("express-rate-limit");

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "20kb" }));

const PORT = process.env.PORT || 3000;
const DATABASE_URL =
  process.env.FIREBASE_DATABASE_URL ||
  "https://sentebot-ai-default-rtdb.europe-west1.firebasedatabase.app";

if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
  throw new Error("Missing FIREBASE_SERVICE_ACCOUNT_JSON environment variable.");
}

const serviceAccount = JSON.parse(
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON
);

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  databaseURL: DATABASE_URL
});

const db = admin.database();
const auth = admin.auth();

const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map(value => value.trim())
  .filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    return callback(new Error("Origin not allowed."));
  },
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"]
}));

const requestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

const adminUids = new Set(
  (process.env.ADMIN_UIDS || "")
    .split(",")
    .map(value => value.trim())
    .filter(Boolean)
);

function sendError(res, status, message) {
  return res.status(status).json({
    success: false,
    message
  });
}

async function requireUser(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const match = header.match(/^Bearer (.+)$/i);

    if (!match) {
      return sendError(res, 401, "Authentication token required.");
    }

    const decoded = await auth.verifyIdToken(match[1], true);

    req.user = decoded;
    next();
  } catch (error) {
    console.error("Authentication error:", error.code || error.message);
    return sendError(res, 401, "Invalid or expired login session.");
  }
}

function requireAdmin(req, res, next) {
  if (!adminUids.has(req.user.uid)) {
    return sendError(res, 403, "Administrator access required.");
  }

  next();
}

function validRequestId(value) {
  return typeof value === "string" &&
    /^[A-Za-z0-9_-]{8,80}$/.test(value);
}

function validPhone(value) {
  return typeof value === "string" &&
    /^\+?[0-9]{9,15}$/.test(value);
}

function validNetwork(value) {
  return value === "MTN" || value === "AIRTEL";
}

function calculateWithdrawal(amount) {
  const fee = Math.round(amount * 5 / 100);

  return {
    requestedAmount: amount,
    fee,
    payoutAmount: amount - fee
  };
}

const investmentPlans = {
  "4h": { label: "4 Hours", durationMs: 4 * 60 * 60 * 1000, low: 30, middle: 50, high: 60 },
  "1d": { label: "1 Day", durationMs: 24 * 60 * 60 * 1000, low: 53, middle: 53, high: 60 },
  "7d": { label: "7 Days", durationMs: 7 * 24 * 60 * 60 * 1000, low: 53, middle: 53, high: 120 },
  "14d": { label: "14 Days", durationMs: 14 * 24 * 60 * 60 * 1000, low: 53, middle: 53, high: 160 },
  "30d": { label: "30 Days", durationMs: 30 * 24 * 60 * 60 * 1000, low: 53, middle: 53, high: 300 },
  "60d": { label: "60 Days", durationMs: 60 * 24 * 60 * 60 * 1000, low: 53, middle: 53, high: 500 }
};

function calculateInvestment(amount, duration) {
  const plan = investmentPlans[duration];

  if (!plan || !Number.isSafeInteger(amount) || amount <= 0 || amount > 1000000000) {
    return null;
  }

  if (amount !== 10000 && amount !== 20000 && amount < 91000) {
    return null;
  }

  const rate = amount < 250000
    ? plan.low
    : amount < 500000
      ? plan.middle
      : plan.high;
  const profit = Math.round(amount * rate / 100);
  const total = amount + profit;

  if (!Number.isSafeInteger(total)) {
    return null;
  }

  return { plan, rate, profit, total };
}

app.get("/health", (req, res) => {
  res.json({
    success: true,
    service: "SenteBot AI Account API",
    status: "online"
  });
});

app.post(
  "/investments",
  requestLimiter,
  requireUser,
  async (req, res) => {
    try {
      const { amount, duration, idempotencyKey } = req.body;
      const calculation = calculateInvestment(amount, duration);

      if (!calculation) {
        return sendError(res, 400, "Enter a valid investment amount and duration.");
      }

      if (!validRequestId(idempotencyKey)) {
        return sendError(res, 400, "A valid unique investment ID is required.");
      }

      const uid = req.user.uid;
      const accountRef = db.ref(`financialAccounts/${uid}`);
      const createdAt = Date.now();
      const investment = {
        id: idempotencyKey,
        uid,
        amount,
        currency: "UGX",
        duration,
        durationLabel: calculation.plan.label,
        proposedRate: calculation.rate,
        projectedProfit: calculation.profit,
        projectedTotal: calculation.total,
        profit: calculation.profit,
        total: calculation.total,
        status: "active",
        createdAt,
        submittedAt: createdAt,
        maturityAt: createdAt + calculation.plan.durationMs
      };

      const result = await accountRef.transaction(current => {
        if (!current || !current.wallet) {
          return;
        }

        const investments = current.investments || {};
        if (investments[idempotencyKey]) {
          return;
        }

        const wallet = current.wallet;
        if (
          !Number.isSafeInteger(wallet.availableBalance) ||
          !Number.isSafeInteger(wallet.reservedBalance) ||
          wallet.availableBalance < amount ||
          wallet.reservedBalance < 0
        ) {
          return;
        }

        return {
          ...current,
          wallet: {
            ...wallet,
            availableBalance: wallet.availableBalance - amount
          },
          investments: {
            ...investments,
            [idempotencyKey]: investment
          }
        };
      }, undefined, false);

      if (!result.committed) {
        const latest = result.snapshot.val();
        const existing = latest?.investments?.[idempotencyKey];

        if (existing) {
          if (existing.amount !== amount || existing.duration !== duration) {
            return sendError(res, 409, "This investment ID was already used for different details.");
          }

          return res.json({
            success: true,
            duplicate: true,
            investment: existing
          });
        }

        return sendError(
          res,
          409,
          "Investment could not be started. Check your available wallet balance and try again."
        );
      }

      scheduleInvestmentSettlement(
        uid,
        idempotencyKey,
        investment.maturityAt
      );

      return res.status(201).json({
        success: true,
        message: "Investment started and wallet balance updated.",
        investment
      });
    } catch (error) {
      console.error("Investment creation error:", error);
      return sendError(res, 500, "Unable to start this investment. Please try again.");
    }
  }
);

/*
 * CREATE WITHDRAWAL
 *
 * The requested amount is reserved immediately.
 * The fee is deducted from the requested amount.
 *
 * Example:
 * Requested: 100000 UGX
 * Fee:         5000 UGX
 * Payout:     95000 UGX
 */

app.post(
  "/withdrawals",
  requestLimiter,
  requireUser,
  async (req, res) => {
    try {
      const { amount, network, phone, idempotencyKey } = req.body;

      if (!Number.isSafeInteger(amount) || amount < 6000) {
        return sendError(
          res,
          400,
          "Minimum withdrawal is UGX 6,000."
        );
      }

      if (!validNetwork(network)) {
        return sendError(
          res,
          400,
          "Select MTN or Airtel."
        );
      }

      if (!validPhone(phone)) {
        return sendError(
          res,
          400,
          "Enter a valid phone number."
        );
      }

      if (!validRequestId(idempotencyKey)) {
        return sendError(
          res,
          400,
          "A valid unique request ID is required."
        );
      }

      const uid = req.user.uid;
      const requestId = idempotencyKey;
      const accountRef = db.ref(`financialAccounts/${uid}`);

      const calculation = calculateWithdrawal(amount);

      const withdrawal = {
        id: requestId,
        uid,
        amount: calculation.requestedAmount,
        fee: calculation.fee,
        payoutAmount: calculation.payoutAmount,
        currency: "UGX",
        network,
        phone,
        status: "pending",
        createdAt: Date.now(),
        updatedAt: Date.now()
      };

      /*
       * Wallet balances and the canonical withdrawal record
       * are changed together in one per-user transaction.
       */

      const result = await accountRef.transaction(current => {
        if (!current || !current.wallet) {
          return;
        }

        const existing =
          current.withdrawalRequests &&
          current.withdrawalRequests[requestId];

        if (existing) {
          return;
        }

        const wallet = current.wallet;

        const available = wallet.availableBalance;
        const reserved = wallet.reservedBalance;

        if (
          !Number.isSafeInteger(available) ||
          !Number.isSafeInteger(reserved) ||
          available < amount ||
          reserved < 0
        ) {
          return;
        }

        return {
          ...current,
          wallet: {
            ...wallet,
            availableBalance: available - amount,
            reservedBalance: reserved + amount
          },
          withdrawalRequests: {
            ...(current.withdrawalRequests || {}),
            [requestId]: withdrawal
          }
        };
      }, undefined, false);

      if (!result.committed) {
        const latest = result.snapshot.val();

        const existing =
          latest &&
          latest.withdrawalRequests &&
          latest.withdrawalRequests[requestId];

        if (existing) {
          return res.status(200).json({
            success: true,
            duplicate: true,
            withdrawal: existing
          });
        }

        return sendError(
          res,
          400,
          "Withdrawal could not be reserved. Check your available balance and try again."
        );
      }

      /*
       * Mirror the canonical request into withdrawals/{uid}
       * for the website's withdrawal history.
       * The financialAccounts transaction above is authoritative.
       */

      try {
        await db.ref(`withdrawals/${uid}/${requestId}`).set(withdrawal);
      } catch (mirrorError) {
        console.error(
          "Withdrawal history mirror failed:",
          mirrorError.message
        );
      }

      return res.status(201).json({
        success: true,
        message: "Withdrawal reserved and submitted for approval.",
        withdrawal
      });

    } catch (error) {
      console.error("Withdrawal creation error:", error);
      return sendError(
        res,
        500,
        "Unable to process withdrawal. Please try again."
      );
    }
  }
);

/*
 * ADMINISTRATOR WITHDRAWAL DECISION
 *
 * POST /admin/withdrawals/:uid/:requestId/complete
 * POST /admin/withdrawals/:uid/:requestId/fail
 *
 * COMPLETE must only be called after the payout has actually
 * been sent and verified.
 *
 * FAIL refunds the entire reserved amount.
 */

app.post(
  "/admin/withdrawals/:uid/:requestId/:action",
  adminLimiter,
  requireUser,
  requireAdmin,
  async (req, res) => {
    try {
      const { uid, requestId, action } = req.params;

      if (!uid || !validRequestId(requestId)) {
        return sendError(res, 400, "Invalid withdrawal reference.");
      }

      if (action !== "complete" && action !== "fail") {
        return sendError(res, 400, "Invalid administrator action.");
      }

      const accountRef = db.ref(`financialAccounts/${uid}`);
      let outcome = null;

      const result = await accountRef.transaction(current => {
        if (!current || !current.wallet) {
          return;
        }

        const requests = current.withdrawalRequests || {};
        const withdrawal = requests[requestId];

        if (!withdrawal || withdrawal.status !== "pending") {
          return;
        }

        const wallet = current.wallet;
        const amount = withdrawal.amount;

        if (
          !Number.isSafeInteger(amount) ||
          !Number.isSafeInteger(wallet.reservedBalance) ||
          wallet.reservedBalance < amount
        ) {
          return;
        }

        const updatedWithdrawal = {
          ...withdrawal,
          status: action === "complete" ? "completed" : "failed",
          updatedAt: Date.now(),
          processedBy: req.user.uid
        };

        if (action === "fail") {
          if (!Number.isSafeInteger(wallet.availableBalance)) {
            return;
          }

          updatedWithdrawal.refundedAmount = amount;

          outcome = "failed";

          return {
            ...current,
            wallet: {
              ...wallet,
              availableBalance: wallet.availableBalance + amount,
              reservedBalance: wallet.reservedBalance - amount
            },
            withdrawalRequests: {
              ...requests,
              [requestId]: updatedWithdrawal
            }
          };
        }

        updatedWithdrawal.refundedAmount = 0;
        outcome = "completed";

        return {
          ...current,
          wallet: {
            ...wallet,
            reservedBalance: wallet.reservedBalance - amount
          },
          withdrawalRequests: {
            ...requests,
            [requestId]: updatedWithdrawal
          }
        };
      }, undefined, false);

      if (!result.committed) {
        return sendError(
          res,
          409,
          "Withdrawal was not changed. It may already have been processed or its reserved balance is insufficient."
        );
      }

      const updated =
        result.snapshot.val().withdrawalRequests[requestId];

      try {
        await db.ref(`withdrawals/${uid}/${requestId}`).set(updated);
      } catch (mirrorError) {
        console.error(
          "Withdrawal history update failed:",
          mirrorError.message
        );
      }

      return res.json({
        success: true,
        message: outcome === "failed"
          ? "Withdrawal failed. The full reserved amount was refunded."
          : "Withdrawal completed. The reserved amount was settled.",
        withdrawal: updated
      });

    } catch (error) {
      console.error("Withdrawal decision error:", error);
      return sendError(
        res,
        500,
        "Unable to process administrator decision."
      );
    }
  }
);

app.use((error, req, res, next) => {
  console.error("Server error:", error.message);

  if (error.message === "Origin not allowed.") {
    return sendError(res, 403, "Website origin not allowed.");
  }

  return sendError(res, 500, "Server error.");
});

const maturityTimers = new Map();
let processingMaturedInvestments = false;

function scheduleInvestmentSettlement(uid, investmentId, maturityAt) {
  const timerKey = `${uid}:${investmentId}`;
  if (maturityTimers.has(timerKey)) return;

  const maximumTimerDelay = 2147483647;
  const delay = Math.max(
    0,
    Math.min(maturityAt - Date.now(), maximumTimerDelay)
  );
  const timer = setTimeout(async () => {
    maturityTimers.delete(timerKey);

    if (Date.now() < maturityAt) {
      scheduleInvestmentSettlement(uid, investmentId, maturityAt);
      return;
    }

    await settleInvestment(uid, investmentId);
  }, delay);

  maturityTimers.set(timerKey, timer);
}

async function settleInvestment(uid, investmentId) {
  try {
    const settledAt = Date.now();
    const accountRef = db.ref(`financialAccounts/${uid}`);
    const result = await accountRef.transaction(current => {
      const investment = current?.investments?.[investmentId];
      const wallet = current?.wallet;

      if (
        !investment ||
        investment.status !== "active" ||
        !Number.isSafeInteger(investment.maturityAt) ||
        investment.maturityAt > settledAt ||
        !Number.isSafeInteger(investment.amount) ||
        !Number.isSafeInteger(investment.profit) ||
        !Number.isSafeInteger(wallet?.availableBalance)
      ) {
        return;
      }

      const creditedAmount = investment.amount + investment.profit;
      const availableBalance = wallet.availableBalance + creditedAmount;
      if (!Number.isSafeInteger(creditedAmount) || !Number.isSafeInteger(availableBalance)) {
        return;
      }

      return {
        ...current,
        wallet: {
          ...wallet,
          availableBalance
        },
        investments: {
          ...current.investments,
          [investmentId]: {
            ...investment,
            status: "matured",
            settledAt,
            updatedAt: settledAt,
            creditedAmount
          }
        },
        ledger: {
          ...(current.ledger || {}),
          [`investmentProfit_${investmentId}`]: {
            type: "investment_profit",
            amount: investment.profit,
            investmentId,
            createdAt: settledAt
          }
        }
      };
    }, undefined, false);

    if (result.committed) {
      console.log(`Matured investment settled for account ${uid}.`);
    }
  } catch (error) {
    console.error("Investment maturity settlement error:", error);
  }
}

async function settleMaturedInvestments() {
  if (processingMaturedInvestments) return;
  processingMaturedInvestments = true;

  try {
    const snapshot = await db.ref("financialAccounts").once("value");
    const accounts = snapshot.val() || {};
    const now = Date.now();

    await Promise.all(Object.entries(accounts).map(async ([uid, account]) => {
      const investments = Object.entries(account?.investments || {})
        .filter(([, investment]) =>
          investment &&
          investment.status === "active" &&
          Number.isSafeInteger(investment.maturityAt)
        );

      for (const [investmentId, investment] of investments) {
        if (investment.maturityAt <= now) {
          await settleInvestment(uid, investmentId);
        } else {
          scheduleInvestmentSettlement(
            uid,
            investmentId,
            investment.maturityAt
          );
        }
      }
    }));
  } catch (error) {
    console.error("Investment maturity scan error:", error);
  } finally {
    processingMaturedInvestments = false;
  }
}

app.listen(PORT, () => {
  console.log(`SenteBot AI Account API running on port ${PORT}`);
  void settleMaturedInvestments();
  setInterval(() => {
    void settleMaturedInvestments();
  }, 30 * 1000);
});
