"use strict";

const http = require("node:http");
const { initializeApp, cert, getApps } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getDatabase } = require("firebase-admin/database");

const {
  reserveWithdrawalInAccount,
  normalizeUgandaPhone
} = require("./withdrawal");

const {
  approveWithdrawalInAccount,
  rejectWithdrawalInAccount
} = require("./settlement");

const {
  normalizePaymentReference,
  reservePaymentReference,
  commitPaymentReference
} = require("./payment-reference");

const PORT = Number(process.env.PORT || 10000);
const DATABASE_URL =
  process.env.FIREBASE_DATABASE_URL ||
  "https://sentebot-ai-default-rtdb.europe-west1.firebasedatabase.app";

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function initializeFirebase() {
  if (getApps().length) return;

  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;

  if (!raw) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT environment variable is missing.");
  }

  let serviceAccount;

  try {
    serviceAccount = JSON.parse(raw);
  } catch {
    throw new Error("FIREBASE_SERVICE_ACCOUNT is not valid JSON.");
  }

  if (!serviceAccount.project_id || !serviceAccount.private_key) {
    throw new Error("Firebase service account credentials are incomplete.");
  }

  serviceAccount.private_key =
    serviceAccount.private_key.replace(/\\n/g, "\n");

  initializeApp({
    credential: cert(serviceAccount),
    projectId: serviceAccount.project_id,
    databaseURL: DATABASE_URL
  });
}

initializeFirebase();

const db = getDatabase();
const auth = getAuth();

function send(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(data));
}

function configureCors(req, res) {
  const origin = req.headers.origin;

  const configured = (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map(value => value.trim())
    .filter(Boolean);

  const allowed = configured.length
    ? configured
    : ["http://localhost:5173", "http://127.0.0.1:5173"];

  if (origin && !allowed.includes(origin)) {
    throw new ApiError(403, "This website is not permitted to access the API.");
  }

  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }

  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type"
  );
}

async function authenticate(req) {
  const header = req.headers.authorization || "";
  const match = header.match(/^Bearer (.+)$/i);

  if (!match) {
    throw new ApiError(401, "Please sign in.");
  }

  try {
    return await auth.verifyIdToken(match[1], true);
  } catch {
    throw new ApiError(401, "Your session is invalid or expired. Please sign in again.");
  }
}

async function readBody(req) {
  let body = "";
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;

    if (size > 32768) {
      throw new ApiError(413, "Request is too large.");
    }

    body += chunk;
  }

  if (!body) return {};

  try {
    const value = JSON.parse(body);

    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error();
    }

    return value;
  } catch {
    throw new ApiError(400, "Invalid JSON request.");
  }
}

async function verifyAdministrator(uid) {
  const snapshot = await db.ref(`admins/${uid}`).once("value");
  const admin = snapshot.val();

  if (
    !admin ||
    admin.active !== true ||
    !["admin", "superadmin"].includes(admin.role)
  ) {
    throw new ApiError(403, "Administrator access is required.");
  }
}

function validateSettlementRequest(data) {
  if (
    typeof data.uid !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(data.uid)
  ) {
    throw new ApiError(400, "Invalid user account.");
  }

  if (
    typeof data.requestId !== "string" ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(data.requestId)
  ) {
    throw new ApiError(400, "Invalid withdrawal request ID.");
  }
}

async function initializeWallet(uid) {
  const accountRef = db.ref(`financialAccounts/${uid}`);
  const now = Date.now();

  const result = await accountRef.transaction(current => {
    if (current !== null) return current;

    return {
      wallet: {
        currency: "UGX",
        availableBalance: 0,
        reservedBalance: 0,
        createdAt: now,
        updatedAt: now
      },
      withdrawals: {},
      ledger: {},
      createdAt: now,
      updatedAt: now
    };
  });

  const account = result.snapshot.val();

  if (
    !account ||
    !account.wallet ||
    account.wallet.currency !== "UGX" ||
    !Number.isSafeInteger(account.wallet.availableBalance) ||
    !Number.isSafeInteger(account.wallet.reservedBalance) ||
    account.wallet.availableBalance < 0 ||
    account.wallet.reservedBalance < 0
  ) {
    throw new ApiError(
      409,
      "The existing wallet requires administrator review."
    );
  }

  return {
    success: true,
    message: "Wallet is ready.",
    wallet: account.wallet
  };
}

async function requestWithdrawal(uid, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ApiError(400, "Invalid request.");
  }

  const phoneNumber = normalizeUgandaPhone(input.phoneNumber);
  const accountRef = db.ref(`financialAccounts/${uid}`);
  const now = Date.now();

  const result = await accountRef.transaction(current => {
    const outcome = reserveWithdrawalInAccount(
      current,
      {
        requestId: input.requestId,
        amount: input.amount,
        method: input.method,
        phoneNumber
      },
      now
    );

    if (outcome.duplicate) return undefined;

    return outcome.account;
  }, undefined, false);

  const account = result.snapshot.val();
  const existing = account?.withdrawals?.[input.requestId];

  if (!result.committed && existing) {
    if (
      existing.amount === input.amount &&
      existing.method === input.method &&
      existing.phoneNumber === phoneNumber
    ) {
      return {
        success: true,
        duplicate: true,
        message: "This withdrawal request was already submitted.",
        withdrawal: existing
      };
    }

    throw new ApiError(409, "This request ID has already been used.");
  }

  if (!result.committed || !account) {
    throw new ApiError(409, "Withdrawal could not be completed. Please try again.");
  }

  const withdrawal = account.withdrawals?.[input.requestId];

  if (!withdrawal) {
    throw new ApiError(500, "Withdrawal record could not be verified.");
  }

  return {
    success: true,
    duplicate: false,
    message: "Withdrawal request submitted successfully.",
    withdrawal,
    wallet: account.wallet
  };
}

async function approveWithdrawal(adminUid, input) {
  validateSettlementRequest(input);

  const paymentReference = normalizePaymentReference(input.paymentReference);
  const { uid, requestId } = input;
  const now = Date.now();

  await reservePaymentReference(
    db, paymentReference, uid, requestId, adminUid, now
  );

  const accountRef = db.ref(`financialAccounts/${uid}`);
  let duplicate = false;

  const result = await accountRef.transaction(current => {
    duplicate = false;

    const outcome = approveWithdrawalInAccount(
      current, requestId, paymentReference, adminUid, now
    );

    duplicate = outcome.duplicate;
    return outcome.account;
  }, undefined, false);

  if (!result.committed || !result.snapshot.exists()) {
    throw new ApiError(409, "Approval could not be confirmed. Retry with the same payment reference.");
  }

  const account = result.snapshot.val();
  const withdrawal = account.withdrawals?.[requestId];

  if (
    !withdrawal ||
    withdrawal.status !== "approved" ||
    withdrawal.paymentReference !== paymentReference.trim()
  ) {
    throw new ApiError(
      409,
      "Approval verification failed. The reference remains reserved for review."
    );
  }

  await commitPaymentReference(
    db, paymentReference, uid, requestId, adminUid, Date.now()
  );

  return {
    success: true,
    duplicate,
    message: duplicate
      ? "This withdrawal was already approved and verified."
      : "Withdrawal approved and payment reference secured.",
    withdrawal
  };
}

async function rejectWithdrawal(adminUid, input) {
  validateSettlementRequest(input);

  const { uid, requestId, reason } = input;
  const accountRef = db.ref(`financialAccounts/${uid}`);
  const now = Date.now();
  let duplicate = false;

  const result = await accountRef.transaction(current => {
    duplicate = false;

    const outcome = rejectWithdrawalInAccount(
      current, requestId, reason, adminUid, now
    );

    duplicate = outcome.duplicate;
    return outcome.account;
  }, undefined, false);

  if (!result.committed || !result.snapshot.exists()) {
    throw new ApiError(409, "Withdrawal rejection could not be completed.");
  }

  const withdrawal =
    result.snapshot.val().withdrawals?.[requestId];

  if (!withdrawal || withdrawal.status !== "rejected") {
    throw new ApiError(500, "Rejected withdrawal could not be verified.");
  }

  return {
    success: true,
    duplicate,
    message: duplicate
      ? "This withdrawal was already rejected."
      : "Withdrawal rejected and full refund recorded.",
    withdrawal
  };
}

async function handle(req, res) {
  configureCors(req, res);

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url, "http://localhost");

  if (req.method === "GET" && url.pathname === "/health") {
    return send(res, 200, {
      success: true,
      service: "SenteBot AI API",
      status: "healthy"
    });
  }

  if (req.method !== "POST") {
    throw new ApiError(404, "Endpoint not found.");
  }

  const user = await authenticate(req);
  const input = await readBody(req);

  if (url.pathname === "/api/wallet/initialize") {
    return send(res, 200, await initializeWallet(user.uid));
  }

  if (url.pathname === "/api/withdrawals") {
    return send(res, 200, await requestWithdrawal(user.uid, input));
  }

  if (url.pathname === "/api/admin/withdrawals/approve") {
    await verifyAdministrator(user.uid);
    return send(res, 200, await approveWithdrawal(user.uid, input));
  }

  if (url.pathname === "/api/admin/withdrawals/reject") {
    await verifyAdministrator(user.uid);
    return send(res, 200, await rejectWithdrawal(user.uid, input));
  }

  throw new ApiError(404, "Endpoint not found.");
}

const server = http.createServer(async (req, res) => {
  try {
    await handle(req, res);
  } catch (error) {
    let status = 500;

    if (error instanceof ApiError) {
      status = error.status;
    } else {
      const message = error && error.message ? error.message : "";

      const inputErrors = [
        "Invalid request.",
        "Invalid withdrawal request ID.",
        "Unsupported withdrawal method.",
        "Enter a valid Ugandan mobile number.",
        "Invalid withdrawal amount. Minimum is UGX 6,000.",
        "Withdrawal exceeds the supported limit.",
        "Enter a valid mobile-money payment reference.",
        "Invalid user account.",
        "Enter a rejection reason between 3 and 200 characters."
      ];

      const conflictErrors = [
        "This payment reference is already reserved or used by another withdrawal.",
        "Only pending withdrawals can be approved.",
        "Withdrawal has already been approved.",
        "Only pending withdrawals can be rejected.",
        "Insufficient available wallet balance.",
        "Insufficient reserved balance for approval.",
        "Insufficient reserved balance for refund.",
        "Financial account requires administrator review.",
        "The existing wallet requires administrator review.",
        "Wallet requires administrator review.",
        "Invalid wallet balance.",
        "Withdrawal financial details failed verification.",
        "Withdrawal record failed verification."
      ];

      if (inputErrors.includes(message)) status = 400;
      else if (conflictErrors.includes(message)) status = 409;
    }

    if (!(error instanceof ApiError)) {
      console.error("API request failed:", error.message);
    }

    send(res, status, {
      success: false,
      message: error.message || "The request could not be completed."
    });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`SenteBot AI API listening on port ${PORT}`);
});
