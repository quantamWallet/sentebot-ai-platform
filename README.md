
# SenteBot AI Wallet Backend

Secure investment and withdrawal processing API for SenteBot AI.

## Features

- Firebase Authentication token verification.
- MTN and Airtel withdrawal selection.
- Minimum withdrawal: UGX 6,000.
- Withdrawal fee: 5%.
- Fee deducted from requested withdrawal amount.
- Immediate wallet reservation.
- Pending withdrawal records.
- Administrator-controlled completion and failure.
- Full refund of reserved amount when a withdrawal fails.
- Duplicate request protection.
- Firebase Realtime Database transactions.
- Immediate investment balance reservation and automatic maturity credits.

## Requirements

- Node.js 20 or later.
- Firebase project.
- Firebase Realtime Database.
- Firebase service account credentials.
- Hosting provider supporting Node.js.

## Installation

Install dependencies:

    npm install

Start the server:

    npm start

## Environment configuration

Configure these private environment variables:

- PORT
- FIREBASE_DATABASE_URL
- FIREBASE_SERVICE_ACCOUNT_JSON
- ALLOWED_ORIGINS
- ADMIN_UIDS

Never publish Firebase service account credentials.

## API endpoints

### Health check

    GET /health

### Submit withdrawal

    POST /withdrawals

Authorization:

    Bearer FIREBASE_ID_TOKEN

Example request:

    {
      "amount": 100000,
      "network": "MTN",
      "phone": "0767326443",
      "idempotencyKey": "unique-request-12345"
    }

Airtel example:

    {
      "amount": 100000,
      "network": "AIRTEL",
      "phone": "0700123456",
      "idempotencyKey": "unique-request-67890"
    }

Example calculation:

    Requested amount: UGX 100,000
    Fee:              UGX   5,000
    Payout amount:    UGX  95,000

The requested amount is moved from available balance
to reserved balance immediately.

### Start investment

    POST /investments

Authorization:

    Bearer FIREBASE_ID_TOKEN

Example request:

    {
      "amount": 100000,
      "duration": "4h",
      "idempotencyKey": "unique-request-12345"
    }

The backend validates the amount and plan, atomically deducts the principal
from available balance, adds it to reserved balance, and saves an active
investment. At maturity, it returns the principal plus the selected plan's
projected profit to available balance and records the profit in the ledger.
Request IDs make client retries safe.

The API polls the indexed `investmentMaturityQueue` every five seconds.
Keep the backend service running; any overdue records are processed on restart.

### Complete withdrawal

    POST /admin/withdrawals/USER_UID/REQUEST_ID/complete

Only an authorized administrator can use this endpoint.

Call it only after the actual mobile money payout
has been successfully sent and verified.

### Fail withdrawal

    POST /admin/withdrawals/USER_UID/REQUEST_ID/fail

Only an authorized administrator can use this endpoint.

The complete reserved amount is returned to the
user's available balance.

## Database structure

The canonical withdrawal request is stored at:

    financialAccounts
      USER_UID
        wallet
          availableBalance
          reservedBalance
          currency

        withdrawalRequests
          REQUEST_ID
            uid
            amount
            fee
            payoutAmount
            currency
            network
            phone
            status
            createdAt
            updatedAt

A copy is maintained at:

    withdrawals
      USER_UID
        REQUEST_ID

The financialAccounts transaction is authoritative.

The canonical investment is stored at:

    financialAccounts
      USER_UID
        wallet
          availableBalance
          reservedBalance
        investmentRequests
          REQUEST_ID
            amount
            projectedProfit
            projectedTotal
            duration
            status
            maturesAt

A readable copy is maintained at `investments/USER_UID/REQUEST_ID` for
Realtime Database listeners. Due items are indexed in
`investmentMaturityQueue/REQUEST_ID`; backend transactions make maturity
credits idempotent.

## Important wallet behaviour

Example:

Before withdrawal:

    Available: UGX 500,000
    Reserved:  UGX 0

User requests UGX 100,000:

    Available: UGX 400,000
    Reserved:  UGX 100,000

If the withdrawal fails:

    Available: UGX 500,000
    Reserved:  UGX 0

If the withdrawal succeeds:

    Available: UGX 400,000
    Reserved:  UGX 0

The UGX 5,000 fee is retained only after successful payout.

## Security

- Browser requests must carry a valid Firebase ID token.
- Service account credentials remain on the server.
- Only configured administrator UIDs can process decisions.
- Client-side balance modifications must remain disabled.
- Every withdrawal must be processed only once.
- Never mark a withdrawal completed before verifying payout.

## Deployment

1. Push this repository to GitHub.
2. Create a Node.js Web Service on your hosting provider.
3. Set the build command to `npm install`.
4. Set the start command to `npm start`.
5. Add all required environment variables.
6. Deploy.
7. Test the `/health` endpoint.
8. Deploy `database.rules.json` with the Firebase CLI so the maturity queue's
   `maturesAt` index is available:

       firebase deploy --only database

## Important limitation

This backend currently supports secure reservation,
manual completion and automatic failure refunds.

It does not yet initiate MTN or Airtel payouts automatically.
A verified payout integration must be added before
automated withdrawals are enabled.
