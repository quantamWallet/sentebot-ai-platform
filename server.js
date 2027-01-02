
"use strict";

const express = require("express");
const cors = require("cors");
const admin = require("firebase-admin");
const { rateLimit } = require("express-rate-limit");

const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
  console.log(
    `[REQUEST] ${req.method} ${req.originalUrl} - ${new Date().toISOString()}`
  );
  next();
});

const PORT = process.env.PORT || 3000;

const DATABASE_URL =
  process.env.FIREBASE_DATABASE_URL ||
  "https://sentebot-ai-default-rtdb.europe-west1.firebasedatabase.app";

const SERVICE_ACCOUNT_JSON =
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

if (!SERVICE_ACCOUNT_JSON) {
  throw new Error(
    "Missing FIREBASE_SERVICE_ACCOUNT_JSON environment variable."
  );
}

let serviceAccount;

try {
  serviceAccount = JSON.parse(SERVICE_ACCOUNT_JSON);
} catch {
  throw new Error(
    "FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON."
  );
}

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  databaseURL: DATABASE_URL
});

const db = admin.database();
const auth = admin.auth();

app.use(express.json({ limit: "20kb" }));

// --------------------------------------------------
// CORS
// --------------------------------------------------

const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map(value => value.trim())
  .filter(Boolean);

const corsOptions = {
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    return callback(new Error("Origin not allowed."));
  },
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"]
};

app.use(cors(corsOptions));

// --------------------------------------------------
// RATE LIMITING
// --------------------------------------------------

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

// --------------------------------------------------
// ADMINISTRATORS
// --------------------------------------------------

const adminUids = new Set(
  (process.env.ADMIN_UIDS || "")
    .split(",")
    .map(value => value.trim())
    .filter(Boolean)
);

// --------------------------------------------------
// COMMON HELPERS
// --------------------------------------------------

function sendError(res, status, message) {
  return res.status(status).json({
    success: false,
    message
  });
}

function validRequestId(value) {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9_-]{8,80}$/.test(value)
  );
}

function validPhone(value) {
  return (
    typeof value === "string" &&
    /^\+?[0-9]{9,15}$/.test(value)
  );
}

function validNetwork(value) {
  return value === "MTN" || value === "AIRTEL";
}

function calculateWithdrawal(amount) {
  const fee = Math.round(amount * 0.05);

  return {
    requestedAmount: amount,
    fee,
    payoutAmount: amount - fee
  };
}

// --------------------------------------------------
// FIREBASE AUTHENTICATION
// --------------------------------------------------

async function requireUser(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const match = header.match(/^Bearer (.+)$/i);

    if (!match) {
      return sendError(
        res,
        401,
        "Authentication token required."
      );
    }

    const decoded = await auth.verifyIdToken(match[1], true);

    req.user = decoded;

    return next();
  } catch (error) {
    console.error(
      "Authentication error:",
      error.code || error.message
    );

    return sendError(
      res,
      401,
      "Invalid or expired login session."
    );
  }
}

function requireAdmin(req, res, next) {
  if (!adminUids.has(req.user.uid)) {
    return sendError(
      res,
      403,
      "Administrator access required."
    );
  }

  return next();
}

// --------------------------------------------------
// HEALTH CHECK
// --------------------------------------------------

app.get("/health", (req, res) => {
  return res.json({
    success: true,
    service: "SenteBot AI Backend",
    status: "online",
    timestamp: Date.now()
  });
});

// --------------------------------------------------
// INVESTMENTS
// --------------------------------------------------

// New investment activation is deliberately disabled
// until the product's legal structure, funding and
// customer obligations have been independently verified.
//
// Existing investment records are not modified here.

app.post(
  "/investments",
  requestLimiter,
  requireUser,
  (req, res) => {
    return sendError(
      res,
      503,
      "New investments are temporarily unavailable pending product verification."
    );
  }
);

// --------------------------------------------------
// CREATE WITHDRAWAL
// --------------------------------------------------

app.post(
  "/withdrawals",
  requestLimiter,
  requireUser,
  async (req, res) => {
    try {
      const {
        amount,
        network,
        phone,
        idempotencyKey
      } = req.body || {};

      if (
        !Number.isSafeInteger(amount) ||
        amount < 6000
      ) {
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

      const accountRef = db.ref(
        `financialAccounts/${uid}`
      );

      const calculation = calculateWithdrawal(amount);
      const now = Date.now();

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
        createdAt: now,
        updatedAt: now
      };

      // Reserve the requested amount atomically.
      // Never change unrelated wallet fields.

      const result = await accountRef.transaction(current => {
        if (!current || !current.wallet) {
          return;
        }

        const requests = current.withdrawalRequests || {};
        const existing = requests[requestId];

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
          reserved < 0 ||
          !Number.isSafeInteger(reserved + amount)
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
            ...requests,
            [requestId]: withdrawal
          }
        };
      }, undefined, false);

      if (!result.committed) {
        const latest = result.snapshot.val();

        const existing =
          latest?.withdrawalRequests?.[requestId];

        if (existing) {
          const sameRequest =
            existing.uid === uid &&
            existing.amount === amount &&
            existing.network === network &&
            existing.phone === phone;

          if (!sameRequest) {
            return sendError(
              res,
              409,
              "This request ID has already been used with different withdrawal details."
            );
          }

          return res.json({
            success: true,
            duplicate: true,
            withdrawal: existing
          });
        }

        return sendError(
          res,
          409,
          "Withdrawal could not be reserved. Check your available wallet balance."
        );
      }

      // Secondary history copy. The canonical record
      // remains financialAccounts/{uid}/withdrawalRequests.

      try {
        await db.ref(
          `withdrawals/${uid}/${requestId}`
        ).set(withdrawal);
      } catch (error) {
        console.error(
          "Withdrawal history mirror failed:",
          error.message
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

// --------------------------------------------------
// ADMINISTRATOR WITHDRAWAL PROCESSING
// --------------------------------------------------

// POST /admin/withdrawals/:uid/:requestId/complete
// POST /admin/withdrawals/:uid/:requestId/fail

app.post(
  "/admin/withdrawals/:uid/:requestId/:action",
  adminLimiter,
  requireUser,
  requireAdmin,
  async (req, res) => {
    try {
      const { uid, requestId, action } = req.params;

      if (
        !uid ||
        !validRequestId(requestId)
      ) {
        return sendError(
          res,
          400,
          "Invalid withdrawal reference."
        );
      }

      if (
        action !== "complete" &&
        action !== "fail"
      ) {
        return sendError(
          res,
          400,
          "Invalid administrator action."
        );
      }

      const accountRef = db.ref(
        `financialAccounts/${uid}`
      );

      const now = Date.now();

      const result = await accountRef.transaction(current => {
        if (!current || !current.wallet) {
          return;
        }

        const requests = current.withdrawalRequests || {};
        const withdrawal = requests[requestId];

        if (
          !withdrawal ||
          withdrawal.status !== "pending"
        ) {
          return;
        }

        const wallet = current.wallet;
        const amount = withdrawal.amount;

        if (
          !Number.isSafeInteger(amount) ||
          !Number.isSafeInteger(wallet.reservedBalance) ||
          !Number.isSafeInteger(wallet.availableBalance) ||
          wallet.reservedBalance < amount
        ) {
          return;
        }

        const updatedWithdrawal = {
          ...withdrawal,
          status: action === "complete"
            ? "completed"
            : "failed",
          updatedAt: now,
          processedBy: req.user.uid
        };

        const updatedRequests = {
          ...requests,
          [requestId]: updatedWithdrawal
        };

        if (action === "fail") {
          const refundedBalance =
            wallet.availableBalance + amount;

          if (!Number.isSafeInteger(refundedBalance)) {
            return;
          }

          updatedWithdrawal.refundedAmount = amount;

          return {
            ...current,

            wallet: {
              ...wallet,
              availableBalance: refundedBalance,
              reservedBalance: wallet.reservedBalance - amount
            },

            withdrawalRequests: updatedRequests,

            ledger: {
              ...(current.ledger || {}),
              [`withdrawalRefund_${requestId}`]: {
                type: "withdrawal_refund",
                amount,
                withdrawalId: requestId,
                createdAt: now
              }
            }
          };
        }

        // COMPLETE must only be called after the
        // actual external payout has been verified.

        updatedWithdrawal.refundedAmount = 0;

        return {
          ...current,

          wallet: {
            ...wallet,
            reservedBalance: wallet.reservedBalance - amount
          },

          withdrawalRequests: updatedRequests,

          ledger: {
            ...(current.ledger || {}),

            [`withdrawalPayout_${requestId}`]: {
              type: "withdrawal_payout",
              amount: withdrawal.payoutAmount,
              withdrawalId: requestId,
              createdAt: now
            },

            [`withdrawalFee_${requestId}`]: {
              type: "withdrawal_fee",
              amount: withdrawal.fee,
              withdrawalId: requestId,
              createdAt: now
            }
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
        result.snapshot.val()
          .withdrawalRequests[requestId];

      try {
        await db.ref(
          `withdrawals/${uid}/${requestId}`
        ).set(updated);
      } catch (error) {
        console.error(
          "Withdrawal history update failed:",
          error.message
        );
      }

      return res.json({
        success: true,

        message: action === "fail"
          ? "Withdrawal failed. The full reserved amount was refunded."
          : "Withdrawal completed and the reserved amount was settled.",

        withdrawal: updated
      });

    } catch (error) {
      console.error(
        "Administrator withdrawal error:",
        error
      );

      return sendError(
        res,
        500,
        "Unable to process administrator decision."
      );
    }
  }
);

// --------------------------------------------------
// UNKNOWN ENDPOINT
// --------------------------------------------------

app.use((req, res) => {
  return sendError(
    res,
    404,
    "Endpoint not found."
  );
});

// --------------------------------------------------
// ERROR HANDLER
// --------------------------------------------------

app.use((error, req, res, next) => {
  console.error("Server error:", error.message);

  if (res.headersSent) {
    return next(error);
  }

  if (error.message === "Origin not allowed.") {
    return sendError(
      res,
      403,
      "Website origin not allowed."
    );
  }

  if (error.type === "entity.parse.failed") {
    return sendError(
      res,
      400,
      "Invalid JSON request."
    );
  }

  return sendError(
    res,
    500,
    "Server error."
  );
});

// --------------------------------------------------
// START SERVER
// --------------------------------------------------

app.listen(PORT, "0.0.0.0", () => {
  console.log(
    `SenteBot AI Backend running on port ${PORT}`
  );

  console.log(
    `Firebase database configured: ${DATABASE_URL}`
  );
});
