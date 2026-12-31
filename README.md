SenteBot AI secure withdrawal backend
Deploy as a Node.js Web Service
This API cannot run on GitHub Pages. Put these files in a separate GitHub repository and deploy that repository as a Node.js Web Service (for example, Render).
Build command: npm install Start command: npm start Health check: /health
Required environment variables
FIREBASE_DATABASE_URL = https://sentebot-ai-default-rtdb.europe-west1.firebasedatabase.app
FIREBASE_SERVICE_ACCOUNT_JSON = complete Firebase service-account JSON, stored only as a private host secret
ALLOWED_ORIGINS = exact origin of the published SenteBot site, e.g. https://YOUR-USERNAME.github.io
ADMIN_UIDS = comma-separated Firebase Authentication UID(s) allowed to approve/fail withdrawals
PORT = normally supplied by the host
Never put the service-account JSON in GitHub or browser code.
Wallet and fee rules
Minimum request: UGX 6,000. Fee: 5% of requested amount, rounded to the nearest whole UGX. For a request of UGX 100,000, reserve UGX 100,000, fee is UGX 5,000 and payout is UGX 95,000. On failure the full UGX 100,000 is refunded. On approval the full reserved amount leaves reserved balance. Only approve after the actual payout has been sent and verified.
The wallet must already exist at financialAccounts/{uid}/wallet with integer availableBalance and reservedBalance values. The backend uses a Realtime Database transaction on financialAccounts/{uid} to reserve funds and save an idempotency marker at withdrawalOperations/{requestId}. It mirrors the record to withdrawals/{uid}/{requestId}. Firebase Admin SDK bypasses Realtime Database rules, so protect the service-account secret.
API
GET /health
User request: POST /v1/withdrawals Headers: Authorization: Bearer FIREBASE_ID_TOKEN, Idempotency-Key: unique-id-12-to-80-chars JSON: {"amount":100000,"network":"MTN","phoneNumber":"0767123456"}
Admin resolution: POST /v1/admin/withdrawals/{uid}/{requestId}/resolve Headers: Authorization: Bearer ADMIN_FIREBASE_ID_TOKEN Approve only after paying: {"outcome":"approved","payoutReference":"payment-reference"} Fail only after confirming payout did not occur: {"outcome":"failed"}
Admin UIDs must be configured in ADMIN_UIDS. The withdrawal page must never call the admin endpoint. This backend does not yet send MTN/Airtel payouts automatically; approval is a trusted manual reconciliation step until a payout provider is integrated.
