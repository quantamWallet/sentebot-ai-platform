"use strict";

const { createHash } = require("node:crypto");

function normalizePaymentReference(reference) {
  if (
    typeof reference !== "string" ||
    !/^[A-Za-z0-9_-]{4,80}$/.test(reference.trim())
  ) {
    throw new Error("Enter a valid mobile-money payment reference.");
  }

  return reference.trim();
}

function getPaymentReferenceHash(reference) {
  const normalized = normalizePaymentReference(reference);

  return createHash("sha256")
    .update(normalized, "utf8")
    .digest("hex");
}

function validateClaimIdentity(uid, requestId, adminUid) {
  if (
    typeof uid !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(uid) ||
    typeof requestId !== "string" ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(requestId) ||
    typeof adminUid !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(adminUid)
  ) {
    throw new Error("Invalid payment reference claim identity.");
  }
}

async function reservePaymentReference(
  db,
  reference,
  uid,
  requestId,
  adminUid,
  now = Date.now()
) {
  validateClaimIdentity(uid, requestId, adminUid);

  if (!Number.isSafeInteger(now) || now < 0) {
    throw new Error("Invalid payment reference claim timestamp.");
  }

  const referenceHash = getPaymentReferenceHash(reference);

  const claimRef = db.ref(
    `paymentReferenceClaims/${referenceHash}`
  );

  const result = await claimRef.transaction((current) => {
    if (current === null) {
      return {
        referenceHash,
        uid,
        requestId,
        reservedBy: adminUid,
        status: "reserved",
        createdAt: now,
        updatedAt: now
      };
    }

    if (
      !current ||
      current.referenceHash !== referenceHash ||
      current.uid !== uid ||
      current.requestId !== requestId ||
      !["reserved", "committed"].includes(current.status)
    ) {
      return;
    }

    return current;
  }, undefined, false);

  if (!result.committed || !result.snapshot.exists()) {
    throw new Error(
      "This payment reference is already reserved or used by another withdrawal."
    );
  }

  return {
    referenceHash,
    claim: result.snapshot.val()
  };
}

async function commitPaymentReference(
  db,
  reference,
  uid,
  requestId,
  adminUid,
  now = Date.now()
) {
  validateClaimIdentity(uid, requestId, adminUid);

  if (!Number.isSafeInteger(now) || now < 0) {
    throw new Error("Invalid payment reference claim timestamp.");
  }

  const referenceHash = getPaymentReferenceHash(reference);

  const claimRef = db.ref(
    `paymentReferenceClaims/${referenceHash}`
  );

  const result = await claimRef.transaction((current) => {
    if (
      !current ||
      current.referenceHash !== referenceHash ||
      current.uid !== uid ||
      current.requestId !== requestId ||
      !["reserved", "committed"].includes(current.status)
    ) {
      return;
    }

    if (current.status === "committed") {
      return current;
    }

    return {
      ...current,
      status: "committed",
      committedBy: adminUid,
      committedAt: now,
      updatedAt: now
    };
  }, undefined, false);

  if (!result.committed || !result.snapshot.exists()) {
    throw new Error(
      "Payment reference claim could not be committed. Manual review is required."
    );
  }

  return result.snapshot.val();
}

module.exports = {
  normalizePaymentReference,
  getPaymentReferenceHash,
  reservePaymentReference,
  commitPaymentReference
};
