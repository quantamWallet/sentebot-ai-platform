"use strict";

const assert = require("node:assert/strict");

const {
  reservePaymentReference,
  commitPaymentReference,
  getPaymentReferenceHash
} = require("../payment-reference");

function createMockDatabase() {
  const records = {};

  return {
    records,
    ref(path) {
      return {
        async transaction(update) {
          const current = records[path] ?? null;
          const next = update(current);

          if (next === undefined) {
            return {
              committed: false,
              snapshot: {
                exists: () => current !== null,
                val: () => current
              }
            };
          }

          records[path] = next;

          return {
            committed: true,
            snapshot: {
              exists: () => true,
              val: () => next
            }
          };
        }
      };
    }
  };
}

async function run() {
  const db = createMockDatabase();

  const reference = "MTNREF12345";
  const uid = "user001";
  const requestId = "withdrawal001";
  const adminUid = "admin001";

  console.log("Testing first reference reservation...");
  await reservePaymentReference(
    db, reference, uid, requestId, adminUid, 1000
  );

  const hash = getPaymentReferenceHash(reference);
  assert.equal(db.records[`paymentReferenceClaims/${hash}`].status, "reserved");

  console.log("Testing retry by same withdrawal...");
  await reservePaymentReference(
    db, reference, uid, requestId, adminUid, 2000
  );
  assert.equal(db.records[`paymentReferenceClaims/${hash}`].createdAt, 1000);

  console.log("Testing duplicate reference on another withdrawal...");
  await assert.rejects(
    reservePaymentReference(
      db, reference, "user002", "withdrawal002", adminUid, 3000
    ),
    /already reserved or used/
  );

  console.log("Testing reference commitment...");
  await commitPaymentReference(
    db, reference, uid, requestId, adminUid, 4000
  );
  assert.equal(db.records[`paymentReferenceClaims/${hash}`].status, "committed");

  console.log("Testing repeat commitment...");
  await commitPaymentReference(
    db, reference, uid, requestId, adminUid, 5000
  );
  assert.equal(db.records[`paymentReferenceClaims/${hash}`].committedAt, 4000);

  console.log("Testing invalid commitment timestamp...");
  await assert.rejects(
    commitPaymentReference(
      db, "OTHERREF123", uid, requestId, adminUid, -1
    ),
    /Invalid payment reference claim timestamp/
  );

  console.log("ALL PAYMENT REFERENCE TESTS PASSED");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
