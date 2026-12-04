const crypto = require('node:crypto');
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { db } = require('../server');

function parseArgs(argv) {
    const args = {
        verifyTxRef: '',
        simulateWebhookTxRef: '',
        bookingRef: ''
    };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--verify' && argv[i + 1]) args.verifyTxRef = argv[++i].trim();
        else if (argv[i] === '--simulate-webhook' && argv[i + 1]) args.simulateWebhookTxRef = argv[++i].trim();
        else if (argv[i] === '--booking' && argv[i + 1]) args.bookingRef = argv[++i].trim().toUpperCase();
    }
    return args;
}

async function checkEnvironment() {
    const secret = (process.env.CHAPA_SECRET_KEY || '').trim();
    const webhookSecret = (process.env.CHAPA_WEBHOOK_SECRET || '').trim();
    const appBaseUrl = (process.env.APP_BASE_URL || '').trim();
    const port = Number(process.env.PORT) || 3000;
    const effectiveBase = appBaseUrl || `http://127.0.0.1:${port}`;

    let parsedBase;
    try {
        parsedBase = new URL(effectiveBase);
    } catch (error) {
        parsedBase = null;
    }

    const mode = !secret
        ? 'UNCONFIGURED'
        : secret.startsWith('CHASECK_TEST-')
            ? 'SANDBOX_TEST'
            : secret.startsWith('CHASECK-')
                ? 'LIVE'
                : 'CUSTOM';

    console.log('--- Chapa Sandbox Preflight Check ---');
    console.log(`CHAPA_SECRET_KEY:      ${secret ? `SET (${mode})` : 'MISSING'}`);
    console.log(`CHAPA_WEBHOOK_SECRET:  ${webhookSecret ? 'SET (redacted)' : 'MISSING'}`);
    console.log(`APP_BASE_URL:          ${effectiveBase}${appBaseUrl ? '' : ' (fallback default)'}`);
    console.log(`Callback URL:          ${effectiveBase}/api/payments/chapa/webhook`);
    console.log(`Return URL pattern:    ${effectiveBase}/account?chapa_tx_ref=<tx_ref>`);

    if (mode === 'LIVE') {
        console.error('ERROR: CHAPA_SECRET_KEY appears to be a LIVE key. Switch to a CHASECK_TEST- sandbox key before testing.');
        process.exitCode = 1;
    }
    if (!parsedBase || !['http:', 'https:'].includes(parsedBase.protocol)) {
        console.error('ERROR: APP_BASE_URL must be a valid http:// or https:// URL.');
        process.exitCode = 1;
    } else if (['localhost', '127.0.0.1', '::1'].includes(parsedBase.hostname) || parsedBase.protocol !== 'https:') {
        console.warn('NOTE: Chapa external webhooks require a public HTTPS URL (set APP_BASE_URL to your HTTPS tunnel/domain and TRUST_PROXY=true).');
    }

    return { secret, webhookSecret, effectiveBase, mode };
}

async function inspectDatabase(bookingRef) {
    console.log('\n--- Database Readiness Check ---');
    const [tables] = await db.query(
        `SELECT table_name AS tableName
         FROM information_schema.tables
         WHERE table_schema = DATABASE() AND table_name = 'agh_payment_intents'`
    );
    console.log(`agh_payment_intents table: ${tables.length ? 'PRESENT' : 'MISSING (start server or run schema init)'}`);

    if (bookingRef) {
        const [bookings] = await db.execute(
            `SELECT id, booking_reference AS bookingReference, status, payment_status AS paymentStatus, total_price AS totalPrice
             FROM agh_bookings WHERE booking_reference = ? LIMIT 1`,
            [bookingRef]
        );
        if (!bookings.length) {
            console.log(`Booking ${bookingRef}: NOT FOUND`);
            return;
        }
        const b = bookings[0];
        const [payments] = await db.execute(
            `SELECT receipt_number AS receiptNumber, payment_type AS paymentType, method, amount, reference_code AS referenceCode, paid_at AS paidAt
             FROM agh_payments WHERE booking_id = ? ORDER BY id ASC`,
            [b.id]
        );
        const [intents] = await db.execute(
            `SELECT tx_ref AS txRef, amount, status, gateway_status AS gatewayStatus, chapa_reference AS chapaReference, verified_at AS verifiedAt
             FROM agh_payment_intents WHERE booking_id = ? ORDER BY id DESC`,
            [b.id]
        );
        console.log(`Booking ${b.bookingReference}: status=${b.status}, payment_status=${b.paymentStatus}, total_price=${b.totalPrice} ETB`);
        console.log(`Ledger rows (${payments.length}):`, payments);
        console.log(`Intent rows (${intents.length}):`, intents);
    }
}

async function verifyTxDirectly(secret, txRef) {
    if (!secret) {
        throw new Error('CHAPA_SECRET_KEY is required for --verify.');
    }
    const response = await fetch(`https://api.chapa.co/v1/transaction/verify/${encodeURIComponent(txRef)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${secret}` }
    });
    const body = await response.json().catch(() => ({}));
    console.log('\n--- Chapa Server Verify Result ---');
    console.log(`HTTP ${response.status}:`, JSON.stringify(body, null, 2));
}

async function simulateSignedWebhook(webhookSecret, baseUrl, txRef) {
    if (!webhookSecret) {
        throw new Error('CHAPA_WEBHOOK_SECRET is required for --simulate-webhook.');
    }
    const payload = JSON.stringify({ event: 'charge.success', tx_ref: txRef });
    const xChapaSig = crypto.createHmac('sha256', webhookSecret).update(payload).digest('hex');
    const targetUrl = `${baseUrl}/api/payments/chapa/webhook`;
    console.log(`\n--- Sending Signed Local Webhook to ${targetUrl} ---`);
    const response = await fetch(targetUrl, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-chapa-signature': xChapaSig
        },
        body: payload
    });
    const result = await response.json().catch(() => ({}));
    console.log(`Webhook HTTP ${response.status}:`, JSON.stringify(result, null, 2));
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const { secret, webhookSecret, effectiveBase } = await checkEnvironment();

    if (process.env.DB_HOST && process.env.DB_USER && process.env.DB_NAME) {
        try {
            await inspectDatabase(args.bookingRef);
        } catch (error) {
            console.warn(`Database check skipped/failed (${error.code || error.message}). Ensure MySQL is running.`);
        } finally {
            await db.end().catch(() => {});
        }
    } else {
        console.warn('Database env vars incomplete; skipping DB check.');
        await db.end().catch(() => {});
    }

    if (args.verifyTxRef) {
        await verifyTxDirectly(secret, args.verifyTxRef);
    }
    if (args.simulateWebhookTxRef) {
        await simulateSignedWebhook(webhookSecret, effectiveBase, args.simulateWebhookTxRef);
    }
}

main().catch(error => {
    console.error('Sandbox check failed:', error.message);
    process.exitCode = 1;
});
