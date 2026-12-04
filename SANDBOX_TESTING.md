# Chapa Sandbox Testing Procedure — Aderavanta Grand Hotel

This guide covers end-to-end verification of Chapa payments in **Test / Sandbox Mode** without charging real customer money.

## 1. Prerequisites & Environment Variables

1. Ensure MySQL is running and `.env` has valid database credentials (`DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`).
2. In your Chapa Dashboard, switch the toggle to **Test Mode** and obtain:
   - Your **Test Secret Key** (`CHASECK_TEST-...`)
   - Your **Webhook Secret** (any strong secret saved in Chapa Dashboard -> Settings -> Webhooks)
3. Update `.env` (never commit `.env` or put keys in frontend files):

```env
NODE_ENV=development
PORT=3000
TRUST_PROXY=true
CHAPA_SECRET_KEY=CHASECK_TEST-your-sandbox-secret-key
CHAPA_WEBHOOK_SECRET=your-webhook-secret
APP_BASE_URL=https://your-public-tunnel-domain.example
```

> **Safety Guard:** Outside `NODE_ENV=production`, `server.js` automatically blocks live keys (`CHASECK-...` without `_TEST-`) so real customer money cannot be charged accidentally during sandbox tests.

## 2. Expose Local Server for Webhook & Redirect Testing

Chapa webhooks and redirects require a publicly reachable HTTPS callback URL during sandbox testing:

1. Start a tunnel to port `3000` (e.g., `ngrok http 3000` or `cloudflared tunnel --url http://localhost:3000`).
2. Copy the HTTPS tunnel URL into `APP_BASE_URL` in `.env` (no trailing slash).
3. In Chapa Dashboard -> **Webhooks**, set the webhook URL to:
   `https://<your-tunnel-domain>/api/payments/chapa/webhook`
   with your matching `CHAPA_WEBHOOK_SECRET`.
4. Confirm callback/return resolution:
   - `callback_url` sent to Chapa: `<APP_BASE_URL>/api/payments/chapa/webhook`
   - `return_url` sent to Chapa: `<APP_BASE_URL>/account?chapa_tx_ref=<tx_ref>`

## 3. Preflight Readiness Check

Start the hotel server (`npm start`) and run the non-secret preflight check:

```powershell
npm run chapa:check
```

Expected output checks:
- `CHAPA_SECRET_KEY: SET (SANDBOX_TEST)`
- `CHAPA_WEBHOOK_SECRET: SET (redacted)`
- `APP_BASE_URL` uses `https://...`
- `agh_payment_intents table: PRESENT`

Managers can also sign in at `/admin` -> **Payments** tab to view the **Online Chapa payment attempts** panel and confirm the `Chapa mode: TEST` readiness banner.

## 4. Test Scenarios & Verification Checklist

Create a customer account at `/account`, book an active room reservation on `/`, and sign into `/account` as that customer.

### Scenario A — Successful Sandbox Payment + Duplicate Webhook Guard
1. Click **Pay online (Chapa)** on the unpaid reservation in `/account`.
2. Verify `POST /api/customer/payments/chapa/init` creates a row in `agh_payment_intents` with `status = 'pending'`, unique `tx_ref` (`AGHCHAPA-...`), and exact remaining `balanceDue` in `ETB`.
3. Complete the Chapa Test Checkout using Chapa's sandbox test payment method / OTP.
4. When redirected back to `/account?chapa_tx_ref=...`:
   - `/account` automatically calls `POST /api/customer/payments/chapa/verify` (never trusting URL parameters directly).
   - Verify the booking shows `paymentStatus = 'paid'` and clicking **View invoice** displays `Balance due: 0 ETB` with an official `RCPT-...` payment entry.
5. Re-send a signed webhook for that `tx_ref` (`npm run chapa:check -- --simulate-webhook <tx_ref>`):
   - Response returns `200 OK` with `"alreadyProcessed": true`.
6. Inspect the booking's DB state (`npm run chapa:check -- --booking <BOOKING_REF>`):
   - **Exactly 1** row exists in `agh_payments` (`method = 'Chapa'`, `reference_code = <tx_ref>`).
   - `agh_payment_intents.status = 'paid'` with non-null `verified_at` and `chapa_reference`.
   - `agh_bookings.payment_status = 'paid'`.

### Scenario B — Failed Sandbox Payment
1. Book a new reservation and click **Pay online (Chapa)**.
2. Trigger a failed payment in Chapa Test Checkout (e.g., invalid test OTP or sandbox decline).
3. Verify `/account` and `npm run chapa:check -- --booking <BOOKING_REF>`:
   - `agh_payment_intents.status = 'failed'`.
   - **0 rows** added to `agh_payments`.
   - `agh_bookings.payment_status` remains `'pending'`.
   - Customer invoice continues to show full `balanceDue`.

### Scenario C — Cancelled Sandbox Payment
1. Book or select an unpaid reservation and click **Pay online (Chapa)**.
2. Cancel / exit checkout on Chapa's hosted page without paying and return to `/account?chapa_tx_ref=...`.
3. Confirm:
   - `agh_payment_intents` is NOT `'paid'` (`cancelled` or `pending`/`expired` depending on Chapa gateway state).
   - **0 rows** added to `agh_payments`.
   - `agh_bookings.payment_status` remains `'pending'`.

### Scenario D — Security & Cross-Customer Checks
- Signed-in Customer B calling `POST /api/customer/payments/chapa/init` or `/verify` for Customer A's booking/txRef receives `404`.
- Calling `POST /api/payments/chapa/webhook` with a missing or wrong `chapa-signature` / `x-chapa-signature` receives `401`.
- Modifying amount or currency in a mocked/tampered verification fails with `409` and writes nothing to `agh_payments`.

## 5. Before Moving to Production

1. Set `NODE_ENV=production` behind HTTPS (`APP_BASE_URL=https://your-hotel-domain.com`, `TRUST_PROXY=true`, `DB_SSL=true`).
2. Replace `CHASECK_TEST-...` with your live `CHASECK-...` secret key and a fresh production `CHAPA_WEBHOOK_SECRET`.
3. Configure Chapa Dashboard **Live Mode** Webhook URL to `https://your-hotel-domain.com/api/payments/chapa/webhook`.
4. Perform one small live verification booking and refund test if required by your hotel accounting policy.
