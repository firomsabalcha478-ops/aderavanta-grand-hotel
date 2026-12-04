const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { after, before, test } = require('node:test');
const { app, createSchema, runMigrations, ensureColumn, db, chapaClient } = require('./server');

let server;
let baseUrl;
const createdEmails = [];
const createdStaffUsernames = [];
const createdRoomNumbers = [];
const createdBookingRefs = [];
const createdExpenseIds = [];
const createdEquipmentIds = [];
const createdMaintenanceTicketIds = [];
let createdRoomTypeForTest = false;
let previousRoomTypeSnapshot = null;
let previousInventorySnapshot = [];
const originalAdminUsername = process.env.ADMIN_USERNAME;
const originalAdminPassword = process.env.ADMIN_PASSWORD;
const originalChapaSecret = process.env.CHAPA_SECRET_KEY;
const originalChapaWebhookSecret = process.env.CHAPA_WEBHOOK_SECRET;
const originalChapaFetch = chapaClient.fetch;

before(async () => {
    if (!process.env.ADMIN_USERNAME) process.env.ADMIN_USERNAME = 'int-test-manager';
    if (!process.env.ADMIN_PASSWORD) process.env.ADMIN_PASSWORD = 'integration-test-password-12345';
    await createSchema();
    await runMigrations();
    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    try {
        for (const ticketId of createdMaintenanceTicketIds) {
            await db.execute('DELETE FROM agh_maintenance_tickets WHERE id = ?', [ticketId]);
        }
        for (const eqId of createdEquipmentIds) {
            await db.execute('DELETE FROM agh_equipment_assets WHERE id = ?', [eqId]);
        }
        for (const expenseId of createdExpenseIds) {
            await db.execute('DELETE FROM agh_expenses WHERE id = ?', [expenseId]);
        }
        for (const ref of createdBookingRefs) {
            await db.execute('DELETE FROM agh_audit_logs WHERE target_id = ?', [ref]);
            await db.execute('DELETE FROM agh_bookings WHERE booking_reference = ?', [ref]);
        }
        for (const roomNumber of createdRoomNumbers) {
            await db.execute('DELETE FROM agh_rooms WHERE room_number = ?', [roomNumber]);
        }
        for (const username of createdStaffUsernames) {
            await db.execute('DELETE FROM agh_staff WHERE username = ?', [username]);
        }
        for (const email of createdEmails) {
            await db.execute('DELETE FROM agh_customers WHERE email = ?', [email]);
        }
        if (createdRoomTypeForTest) {
            await db.execute('DELETE FROM agh_room_types WHERE room_type = ?', ['Shared Bed Space']);
        } else if (previousRoomTypeSnapshot) {
            await db.execute(
                `UPDATE agh_room_types
                 SET nightly_rate = ?, capacity = ?, is_active = ?
                 WHERE room_type = 'Shared Bed Space'`,
                [previousRoomTypeSnapshot.nightly_rate, previousRoomTypeSnapshot.capacity, previousRoomTypeSnapshot.is_active]
            );
            for (const row of previousInventorySnapshot) {
                await db.execute(
                    `INSERT INTO agh_room_inventory (room_type, floor, total_units)
                     VALUES ('Shared Bed Space', ?, ?)
                     ON DUPLICATE KEY UPDATE total_units = VALUES(total_units)`,
                    [row.floor, row.total_units]
                );
            }
        }
    } finally {
        if (originalAdminUsername === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalAdminUsername;
        if (originalAdminPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalAdminPassword;
        if (originalChapaSecret === undefined) delete process.env.CHAPA_SECRET_KEY;
        else process.env.CHAPA_SECRET_KEY = originalChapaSecret;
        if (originalChapaWebhookSecret === undefined) delete process.env.CHAPA_WEBHOOK_SECRET;
        else process.env.CHAPA_WEBHOOK_SECRET = originalChapaWebhookSecret;
        chapaClient.fetch = originalChapaFetch;
        if (server) {
            await new Promise((resolve, reject) => {
                server.close(error => error ? reject(error) : resolve());
            });
        }
        await db.end();
    }
});

async function postJson(path, body, cookie) {
    return fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(cookie ? { Cookie: cookie } : {})
        },
        body: JSON.stringify(body)
    });
}

test('MySQL foreign keys reject invalid room and assignment references', async () => {
    await assert.rejects(
        () => db.execute(
            `INSERT INTO agh_rooms (room_number, room_type, floor)
             VALUES (?, ?, ?)`,
            ['INT-BAD-999', 'Nonexistent Room Type', 'First Floor']
        ),
        error => error.code === 'ER_NO_REFERENCED_ROW_2' || error.errno === 1452
    );
});

test('simultaneous duplicate email registration is prevented by MySQL UNIQUE constraint', async () => {
    const suffix = Date.now();
    const emailUpper = `Integration.Race.${suffix}@Example.com`;
    const emailLower = emailUpper.toLowerCase();
    createdEmails.push(emailLower);

    const [resA, resB] = await Promise.all([
        postJson('/api/customer/register', {
            fullName: 'Integration Guest A',
            email: emailUpper,
            phone: '+251 911 800 001',
            password: 'integration-pass-123'
        }),
        postJson('/api/customer/register', {
            fullName: 'Integration Guest B',
            email: emailLower,
            phone: '+251 911 800 002',
            password: 'integration-pass-123'
        })
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    const [rows] = await db.execute('SELECT COUNT(*) AS count FROM agh_customers WHERE email = ?', [emailLower]);
    assert.equal(Number(rows[0].count), 1);
});

test('concurrent bookings, cross-customer isolation, cancellation release, and housekeeping work end-to-end in MySQL', async () => {
    const login = await postJson('/api/admin/login', {
        username: process.env.ADMIN_USERNAME,
        password: process.env.ADMIN_PASSWORD
    });
    assert.equal(login.status, 200);
    const adminCookie = login.headers.get('set-cookie').split(';')[0];

    const [existingTypes] = await db.execute(
        `SELECT room_type, nightly_rate, capacity, is_active
         FROM agh_room_types WHERE room_type = 'Shared Bed Space' LIMIT 1`
    );
    if (existingTypes.length) {
        previousRoomTypeSnapshot = existingTypes[0];
        const [inv] = await db.execute(
            `SELECT floor, total_units FROM agh_room_inventory WHERE room_type = 'Shared Bed Space'`
        );
        previousInventorySnapshot = inv;
    } else {
        createdRoomTypeForTest = true;
    }

    const setupRoomType = await fetch(`${baseUrl}/api/admin/rooms`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({
            roomType: 'Shared Bed Space',
            nightlyRate: 900,
            capacity: 2,
            active: true,
            inventory: [
                { floor: 'First Floor', units: 0 },
                { floor: 'Second Floor', units: 0 },
                { floor: 'Third Floor', units: 0 },
                { floor: 'Fourth Floor', units: 0 }
            ]
        })
    });
    assert.equal(setupRoomType.status, 200);

    const testRoomNumber = `INT-${String(Date.now()).slice(-6)}`;
    createdRoomNumbers.push(testRoomNumber);
    const createRoom = await postJson('/api/admin/room-units', {
        roomNumber: testRoomNumber,
        roomType: 'Shared Bed Space',
        floor: 'Fourth Floor',
        housekeepingStatus: 'clean',
        active: true
    }, adminCookie);
    assert.equal(createRoom.status, 201);
    const roomId = (await createRoom.json()).id;

    const suffix = Date.now();
    const aliceEmail = `alice.int.${suffix}@example.com`;
    const bobEmail = `bob.int.${suffix}@example.com`;
    createdEmails.push(aliceEmail, bobEmail);

    const aliceReg = await postJson('/api/customer/register', {
        fullName: 'Alice Integration',
        email: aliceEmail,
        phone: '+251 911 900 001',
        password: 'alice-password-123'
    });
    assert.equal(aliceReg.status, 201);
    const aliceCookie = aliceReg.headers.get('set-cookie').split(';')[0];

    const bobReg = await postJson('/api/customer/register', {
        fullName: 'Bob Integration',
        email: bobEmail,
        phone: '+251 911 900 002',
        password: 'bob-password-123'
    });
    assert.equal(bobReg.status, 201);
    const bobCookie = bobReg.headers.get('set-cookie').split(';')[0];

    const dateParts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date()).map(part => [part.type, part.value]));
    const today = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

    const bookingPayload = (email, name) => ({
        customerName: name,
        phone: '+251 911 900 001',
        email,
        roomType: 'Shared Bed Space',
        floor: 'Fourth Floor',
        guests: 1,
        roomCount: 1,
        checkIn: today,
        checkOut: tomorrow,
        paymentMethod: 'Cash at hotel',
        specialRequests: ''
    });

    const [bookA, bookB] = await Promise.all([
        postJson('/api/bookings', bookingPayload(aliceEmail, 'Alice Integration'), aliceCookie),
        postJson('/api/bookings', bookingPayload(bobEmail, 'Bob Integration'), bobCookie)
    ]);
    const winnerResp = bookA.status === 201 ? bookA : bookB;
    const loserResp = bookA.status === 201 ? bookB : bookA;
    assert.equal(winnerResp.status, 201);
    assert.equal(loserResp.status, 409);

    const winnerBody = await winnerResp.json();
    createdBookingRefs.push(winnerBody.bookingReference);
    const winnerCookie = bookA.status === 201 ? aliceCookie : bobCookie;
    const otherCookie = bookA.status === 201 ? bobCookie : aliceCookie;

    const otherBookings = await fetch(`${baseUrl}/api/customer/bookings`, {
        headers: { Cookie: otherCookie }
    });
    assert.deepEqual(await otherBookings.json(), []);

    const otherCancel = await postJson(
        `/api/customer/bookings/${winnerBody.bookingReference}/cancel`,
        { reason: 'Should be denied' },
        otherCookie
    );
    assert.equal(otherCancel.status, 404);

    const ownerCancel = await postJson(
        `/api/customer/bookings/${winnerBody.bookingReference}/cancel`,
        { reason: 'Testing inventory release' },
        winnerCookie
    );
    assert.equal(ownerCancel.status, 201);

    const stillBlocked = await postJson(
        '/api/bookings',
        bookingPayload(bobEmail, 'Bob Blocked'),
        otherCookie
    );
    assert.equal(stillBlocked.status, 409);

    const pendingRequests = await (await fetch(`${baseUrl}/api/admin/cancellation-requests`, {
        headers: { Cookie: adminCookie }
    })).json();
    const targetRequest = pendingRequests.find(r => r.bookingReference === winnerBody.bookingReference);
    assert.ok(targetRequest);

    const approveCancel = await fetch(`${baseUrl}/api/admin/cancellation-requests/${targetRequest.requestId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ status: 'approved' })
    });
    assert.equal(approveCancel.status, 200);

    const rebooked = await postJson(
        '/api/bookings',
        bookingPayload(bobEmail, 'Bob Rebooked'),
        otherCookie
    );
    assert.equal(rebooked.status, 201);
    const rebookedBody = await rebooked.json();
    createdBookingRefs.push(rebookedBody.bookingReference);

    const confirmResp = await fetch(`${baseUrl}/api/admin/bookings/${rebookedBody.bookingReference}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ status: 'confirmed', paymentStatus: 'paid', roomNumbers: [testRoomNumber] })
    });
    assert.equal(confirmResp.status, 200);

    const checkInResp = await fetch(`${baseUrl}/api/admin/bookings/${rebookedBody.bookingReference}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ status: 'checked_in', paymentStatus: 'paid' })
    });
    assert.equal(checkInResp.status, 200);

    const checkOutResp = await fetch(`${baseUrl}/api/admin/bookings/${rebookedBody.bookingReference}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ status: 'checked_out', paymentStatus: 'paid' })
    });
    assert.equal(checkOutResp.status, 200);

    const roomUnits = await (await fetch(`${baseUrl}/api/admin/room-units`, {
        headers: { Cookie: adminCookie }
    })).json();
    const updatedRoom = roomUnits.find(r => r.id === roomId);
    assert.equal(updatedRoom.housekeepingStatus, 'dirty');

    const hkClean = await fetch(`${baseUrl}/api/admin/housekeeping/${roomId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ housekeepingStatus: 'clean', notes: 'Integration clean' })
    });
    assert.equal(hkClean.status, 200);
});


test('Phase 3 walk-in, room transfer, payments, refunds, invoice, expenses, and financial report work in MySQL', async () => {
    const login = await postJson('/api/admin/login', {
        username: process.env.ADMIN_USERNAME,
        password: process.env.ADMIN_PASSWORD
    });
    assert.equal(login.status, 200);
    const adminCookie = login.headers.get('set-cookie').split(';')[0];

    const suffix = String(Date.now()).slice(-5);
    const roomA = `INT-A-${suffix}`;
    const roomB = `INT-B-${suffix}`;
    createdRoomNumbers.push(roomA, roomB);

    const createA = await postJson('/api/admin/room-units', {
        roomNumber: roomA,
        roomType: 'Shared Bed Space',
        floor: 'Fourth Floor',
        housekeepingStatus: 'clean',
        active: true
    }, adminCookie);
    assert.equal(createA.status, 201);

    const createB = await postJson('/api/admin/room-units', {
        roomNumber: roomB,
        roomType: 'Shared Bed Space',
        floor: 'Fourth Floor',
        housekeepingStatus: 'clean',
        active: true
    }, adminCookie);
    assert.equal(createB.status, 201);

    const dateParts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date()).map(part => [part.type, part.value]));
    const today = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

    const walkinResp = await postJson('/api/admin/bookings', {
        customerName: 'MySQL Walkin Guest',
        phone: '+251 911 777 888',
        roomType: 'Shared Bed Space',
        floor: 'Fourth Floor',
        guests: 1,
        roomCount: 1,
        checkIn: today,
        checkOut: tomorrow,
        paymentMethod: 'Cash at hotel',
        status: 'checked_in',
        paymentStatus: 'pending',
        roomNumbers: [roomA]
    }, adminCookie);
    assert.equal(walkinResp.status, 201);
    const walkin = await walkinResp.json();
    createdBookingRefs.push(walkin.bookingReference);

    const transferResp = await postJson(`/api/admin/bookings/${walkin.bookingReference}/transfer`, {
        fromRoomNumber: roomA,
        toRoomNumber: roomB,
        reason: 'Integration transfer test'
    }, adminCookie);
    assert.equal(transferResp.status, 200);

    const partialPay = await postJson('/api/admin/payments', {
        targetType: 'booking',
        reference: walkin.bookingReference,
        paymentType: 'payment',
        method: 'Telebirr',
        amount: 400,
        paidAt: today
    }, adminCookie);
    assert.equal(partialPay.status, 201);
    assert.equal((await partialPay.json()).paymentStatus, 'pending');

    const overRefund = await postJson('/api/admin/payments', {
        targetType: 'booking',
        reference: walkin.bookingReference,
        paymentType: 'refund',
        method: 'Telebirr',
        amount: 500,
        paidAt: today
    }, adminCookie);
    assert.equal(overRefund.status, 409);

    const finalPay = await postJson('/api/admin/payments', {
        targetType: 'booking',
        reference: walkin.bookingReference,
        paymentType: 'payment',
        method: 'Cash at hotel',
        amount: 500,
        paidAt: today
    }, adminCookie);
    assert.equal(finalPay.status, 201);
    assert.equal((await finalPay.json()).paymentStatus, 'paid');

    const invoiceResp = await fetch(`${baseUrl}/api/admin/bookings/${walkin.bookingReference}/invoice`, {
        headers: { Cookie: adminCookie }
    });
    assert.equal(invoiceResp.status, 200);
    const invoice = await invoiceResp.json();
    assert.deepEqual(invoice.assignedRooms, [roomB]);
    assert.equal(invoice.totalPaid, 900);
    assert.equal(invoice.balanceDue, 0);

    const expenseResp = await postJson('/api/admin/expenses', {
        category: 'Utilities',
        title: 'Integration test power bill',
        amount: 250,
        expenseDate: today
    }, adminCookie);
    assert.equal(expenseResp.status, 201);
    const expenseId = (await expenseResp.json()).id;
    createdExpenseIds.push(expenseId);

    const reportResp = await fetch(`${baseUrl}/api/admin/reports/finance?from=${today}&to=${today}`, {
        headers: { Cookie: adminCookie }
    });
    assert.equal(reportResp.status, 200);
    const report = await reportResp.json();
    assert.ok(report.roomCollected >= 900);
    assert.ok(report.totalExpenses >= 250);
});

test('Phase 4.1 Chapa payment intents, webhook deduplication, ledger recording, and visibility work end-to-end in MySQL', async () => {
    process.env.CHAPA_SECRET_KEY = 'CHASECK_TEST-mysql-integration-secret';
    process.env.CHAPA_WEBHOOK_SECRET = 'mysql-integration-webhook-secret';

    const suffix = Date.now();
    const aliceEmail = `chapa.alice.${suffix}@example.com`;
    const bobEmail = `chapa.bob.${suffix}@example.com`;
    createdEmails.push(aliceEmail, bobEmail);

    const aliceReg = await postJson('/api/customer/register', {
        fullName: 'Alice Chapa',
        email: aliceEmail,
        phone: '+251 911 600 001',
        password: 'alice-chapa-pass-123'
    });
    assert.equal(aliceReg.status, 201);
    const aliceCookie = aliceReg.headers.get('set-cookie').split(';')[0];

    const bobReg = await postJson('/api/customer/register', {
        fullName: 'Bob Chapa',
        email: bobEmail,
        phone: '+251 911 600 002',
        password: 'bob-chapa-pass-123'
    });
    assert.equal(bobReg.status, 201);
    const bobCookie = bobReg.headers.get('set-cookie').split(';')[0];

    const adminLogin = await postJson('/api/admin/login', {
        username: process.env.ADMIN_USERNAME,
        password: process.env.ADMIN_PASSWORD
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

    const roomNum = `CHP-${String(suffix).slice(-5)}`;
    createdRoomNumbers.push(roomNum);
    const createRoom = await postJson('/api/admin/room-units', {
        roomNumber: roomNum,
        roomType: 'Shared Bed Space',
        floor: 'Fourth Floor',
        housekeepingStatus: 'clean',
        active: true
    }, adminCookie);
    assert.equal(createRoom.status, 201);

    const dateParts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date()).map(part => [part.type, part.value]));
    const today = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

    const bookResp = await postJson('/api/bookings', {
        customerName: 'Alice Chapa',
        phone: '+251 911 600 001',
        email: aliceEmail,
        roomType: 'Shared Bed Space',
        floor: 'Fourth Floor',
        guests: 1,
        roomCount: 1,
        checkIn: today,
        checkOut: tomorrow,
        paymentMethod: 'Chapa',
        specialRequests: ''
    }, aliceCookie);
    assert.equal(bookResp.status, 201);
    const booking = await bookResp.json();
    createdBookingRefs.push(booking.bookingReference);

    let verifyMode = 'success';
    chapaClient.fetch = async (url, init) => {
        if (url.endsWith('/transaction/initialize')) {
            const payload = JSON.parse(init.body);
            return {
                ok: true,
                status: 200,
                text: async () => JSON.stringify({
                    status: 'success',
                    data: { checkout_url: `https://checkout.chapa.co/checkout/payment/${payload.tx_ref}` }
                })
            };
        }
        const txRef = decodeURIComponent(url.split('/').pop());
        return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
                status: 'success',
                data: {
                    tx_ref: txRef,
                    amount: '900',
                    currency: 'ETB',
                    status: verifyMode,
                    reference: `AP-${verifyMode.toUpperCase()}-MYSQL`
                }
            })
        };
    };

    const bobInit = await postJson('/api/customer/payments/chapa/init', {
        bookingReference: booking.bookingReference
    }, bobCookie);
    assert.equal(bobInit.status, 404);

    verifyMode = 'failed';
    const failedInit = await postJson('/api/customer/payments/chapa/init', {
        bookingReference: booking.bookingReference
    }, aliceCookie);
    assert.equal(failedInit.status, 201);
    const failedIntent = await failedInit.json();

    const failedVerify = await postJson('/api/customer/payments/chapa/verify', {
        txRef: failedIntent.txRef
    }, aliceCookie);
    assert.equal(failedVerify.status, 200);
    assert.equal((await failedVerify.json()).status, 'failed');

    verifyMode = 'failed/cancelled';
    const cancelledInit = await postJson('/api/customer/payments/chapa/init', {
        bookingReference: booking.bookingReference
    }, aliceCookie);
    assert.equal(cancelledInit.status, 201);
    const cancelledIntent = await cancelledInit.json();

    const cancelledVerify = await postJson('/api/customer/payments/chapa/verify', {
        txRef: cancelledIntent.txRef
    }, aliceCookie);
    assert.equal(cancelledVerify.status, 200);
    assert.equal((await cancelledVerify.json()).status, 'cancelled');

    const unpaidInvoiceResp = await fetch(`${baseUrl}/api/customer/bookings/${booking.bookingReference}/invoice`, {
        headers: { Cookie: aliceCookie }
    });
    assert.equal(unpaidInvoiceResp.status, 200);
    const unpaidInvoice = await unpaidInvoiceResp.json();
    assert.equal(unpaidInvoice.paymentStatus, 'pending');
    assert.equal(unpaidInvoice.totalPaid, 0);
    assert.equal(unpaidInvoice.balanceDue, 900);

    verifyMode = 'success';
    const goodInit = await postJson('/api/customer/payments/chapa/init', {
        bookingReference: booking.bookingReference
    }, aliceCookie);
    assert.equal(goodInit.status, 201);
    const goodIntent = await goodInit.json();

    const webhookBody = JSON.stringify({ event: 'charge.success', tx_ref: goodIntent.txRef, status: 'success' });
    const xSig = crypto.createHmac('sha256', process.env.CHAPA_WEBHOOK_SECRET).update(webhookBody).digest('hex');
    const directSig = crypto.createHmac('sha256', process.env.CHAPA_WEBHOOK_SECRET)
        .update(process.env.CHAPA_WEBHOOK_SECRET)
        .digest('hex');

    const [hook1, hook2, custVerify] = await Promise.all([
        fetch(`${baseUrl}/api/payments/chapa/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-chapa-signature': xSig },
            body: webhookBody
        }),
        fetch(`${baseUrl}/api/payments/chapa/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'chapa-signature': directSig },
            body: webhookBody
        }),
        postJson('/api/customer/payments/chapa/verify', { txRef: goodIntent.txRef }, aliceCookie)
    ]);

    assert.equal(hook1.status, 200);
    assert.equal(hook2.status, 200);
    assert.equal(custVerify.status, 200);

    const [ledgerRows] = await db.execute(
        `SELECT COUNT(*) AS count, COALESCE(SUM(amount), 0) AS sumAmount
         FROM agh_payments p
         JOIN agh_bookings b ON b.id = p.booking_id
         WHERE b.booking_reference = ?`,
        [booking.bookingReference]
    );
    assert.equal(Number(ledgerRows[0].count), 1);
    assert.equal(Number(ledgerRows[0].sumAmount), 900);

    const invoiceResp = await fetch(`${baseUrl}/api/customer/bookings/${booking.bookingReference}/invoice`, {
        headers: { Cookie: aliceCookie }
    });
    assert.equal(invoiceResp.status, 200);
    const invoice = await invoiceResp.json();
    assert.equal(invoice.paymentStatus, 'paid');
    assert.equal(invoice.totalPaid, 900);
    assert.equal(invoice.balanceDue, 0);
    assert.equal(invoice.payments.length, 1);

    const chapaStatusResp = await fetch(`${baseUrl}/api/admin/chapa/status`, {
        headers: { Cookie: adminCookie }
    });
    assert.equal(chapaStatusResp.status, 200);
    const chapaStatusBody = await chapaStatusResp.json();
    assert.equal(chapaStatusBody.mode, 'test');

    const adminIntentsResp = await fetch(`${baseUrl}/api/admin/payment-intents`, {
        headers: { Cookie: adminCookie }
    });
    assert.equal(adminIntentsResp.status, 200);
    const adminIntents = await adminIntentsResp.json();
    assert.ok(adminIntents.some(row => row.txRef === goodIntent.txRef && row.status === 'paid'));
    assert.ok(adminIntents.some(row => row.txRef === failedIntent.txRef && row.status === 'failed'));
    assert.ok(adminIntents.some(row => row.txRef === cancelledIntent.txRef && row.status === 'cancelled'));
});

test('Phase 5.0 schema migration runner tracks applied versions and is idempotent in live MySQL', async () => {
    const adminLogin = await postJson('/api/admin/login', {
        username: process.env.ADMIN_USERNAME,
        password: process.env.ADMIN_PASSWORD
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

    const secondRun = await runMigrations();
    assert.deepEqual(secondRun.applied, []);
    assert.ok(secondRun.skipped.includes('20261203_000_migration_foundation'));

    const existingColAdded = await ensureColumn(db, 'agh_rooms', 'room_number', 'VARCHAR(20) NOT NULL');
    assert.equal(existingColAdded, false);

    const migrationsResp = await fetch(`${baseUrl}/api/admin/migrations`, {
        headers: { Cookie: adminCookie }
    });
    assert.equal(migrationsResp.status, 200);
    const migrations = await migrationsResp.json();
    assert.ok(migrations.some(row => row.version === '20261203_000_migration_foundation'));
    assert.ok(migrations.some(row => row.version === '20261203_001_advanced_housekeeping'));
});

test('Phase 5.1 checkout turnover tasks, checklist inspection workflow, and housekeeping logs work end-to-end in MySQL', async () => {
    const adminLogin = await postJson('/api/admin/login', {
        username: process.env.ADMIN_USERNAME,
        password: process.env.ADMIN_PASSWORD
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

    const suffix = String(Date.now()).slice(-5);
    const hkUsername = `hk.int.${suffix}`;
    const recUsername = `rec.int.${suffix}`;
    createdStaffUsernames.push(hkUsername, recUsername);

    const createHkStaff = await postJson('/api/admin/staff', {
        username: hkUsername,
        fullName: 'Integration Housekeeper',
        role: 'housekeeping',
        password: 'hk-integration-pass-123'
    }, adminCookie);
    assert.equal(createHkStaff.status, 201);
    const hkStaffId = (await createHkStaff.json()).id;

    const createRecStaff = await postJson('/api/admin/staff', {
        username: recUsername,
        fullName: 'Integration Receptionist',
        role: 'reception',
        password: 'rec-integration-pass-123'
    }, adminCookie);
    assert.equal(createRecStaff.status, 201);

    const recLogin = await postJson('/api/admin/login', {
        username: recUsername,
        password: 'rec-integration-pass-123'
    });
    assert.equal(recLogin.status, 200);
    const recCookie = recLogin.headers.get('set-cookie').split(';')[0];

    const hkLogin = await postJson('/api/admin/login', {
        username: hkUsername,
        password: 'hk-integration-pass-123'
    });
    assert.equal(hkLogin.status, 200);
    const hkCookie = hkLogin.headers.get('set-cookie').split(';')[0];

    const roomNum = `HK5-${suffix}`;
    createdRoomNumbers.push(roomNum);
    const createRoom = await postJson('/api/admin/room-units', {
        roomNumber: roomNum,
        roomType: 'Shared Bed Space',
        floor: 'Fourth Floor',
        housekeepingStatus: 'clean',
        active: true
    }, adminCookie);
    assert.equal(createRoom.status, 201);
    const roomId = (await createRoom.json()).id;

    const dateParts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date()).map(part => [part.type, part.value]));
    const today = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

    const walkinResp = await postJson('/api/admin/bookings', {
        customerName: 'HK Turnover Guest',
        phone: '+251 911 500 900',
        roomType: 'Shared Bed Space',
        floor: 'Fourth Floor',
        guests: 1,
        roomCount: 1,
        checkIn: today,
        checkOut: tomorrow,
        paymentMethod: 'Cash at hotel',
        status: 'checked_in',
        paymentStatus: 'paid',
        roomNumbers: [roomNum]
    }, adminCookie);
    assert.equal(walkinResp.status, 201);
    const walkinRef = (await walkinResp.json()).bookingReference;
    createdBookingRefs.push(walkinRef);

    const checkoutResp = await fetch(`${baseUrl}/api/admin/bookings/${walkinRef}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ status: 'checked_out', paymentStatus: 'paid' })
    });
    assert.equal(checkoutResp.status, 200);

    const tasksResp = await fetch(`${baseUrl}/api/admin/housekeeping/tasks`, {
        headers: { Cookie: hkCookie }
    });
    assert.equal(tasksResp.status, 200);
    const tasks = await tasksResp.json();
    const turnoverTask = tasks.find(t => t.roomId === roomId && t.taskType === 'checkout_clean' && t.status === 'pending');
    assert.ok(turnoverTask);
    assert.equal(turnoverTask.priority, 'high');
    assert.ok(turnoverTask.checklist.length >= 3);

    const inspectResp = await fetch(`${baseUrl}/api/admin/housekeeping/tasks/${turnoverTask.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: hkCookie },
        body: JSON.stringify({
            status: 'awaiting_inspection',
            assignedStaffId: hkStaffId,
            notes: 'Linen changed'
        })
    });
    assert.equal(inspectResp.status, 200);
    assert.equal((await inspectResp.json()).roomHousekeepingStatus, 'inspecting');

    const recBlocked = await fetch(`${baseUrl}/api/admin/housekeeping/tasks/${turnoverTask.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: recCookie },
        body: JSON.stringify({
            status: 'completed',
            checklist: turnoverTask.checklist.map(item => ({ ...item, done: true }))
        })
    });
    assert.equal(recBlocked.status, 403);

    const incompleteBlocked = await fetch(`${baseUrl}/api/admin/housekeeping/tasks/${turnoverTask.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: hkCookie },
        body: JSON.stringify({ status: 'completed' })
    });
    assert.equal(incompleteBlocked.status, 409);

    const approveResp = await fetch(`${baseUrl}/api/admin/housekeeping/tasks/${turnoverTask.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: hkCookie },
        body: JSON.stringify({
            status: 'completed',
            checklist: turnoverTask.checklist.map(item => ({ ...item, done: true }))
        })
    });
    assert.equal(approveResp.status, 200);
    assert.equal((await approveResp.json()).roomHousekeepingStatus, 'clean');

    const logsResp = await fetch(`${baseUrl}/api/admin/housekeeping/logs?roomId=${roomId}`, {
        headers: { Cookie: adminCookie }
    });
    assert.equal(logsResp.status, 200);
    const logs = await logsResp.json();
    assert.ok(logs.some(entry => entry.nextStatus === 'dirty'));
    assert.ok(logs.some(entry => entry.nextStatus === 'inspecting'));
    assert.ok(logs.some(entry => entry.nextStatus === 'clean'));
});

test('Phase 5.2 maintenance offline hold, booking exclusion, housekeeping restoration, preventive assets, and expense integration work end-to-end in MySQL', async () => {
    const adminLogin = await postJson('/api/admin/login', {
        username: process.env.ADMIN_USERNAME,
        password: process.env.ADMIN_PASSWORD
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

    const suffix = String(Date.now()).slice(-5);
    const techUsername = `mnt.int.${suffix}`;
    createdStaffUsernames.push(techUsername);

    const createTech = await postJson('/api/admin/staff', {
        username: techUsername,
        fullName: 'Integration Maintenance Tech',
        role: 'maintenance',
        password: 'mnt-integration-pass-123'
    }, adminCookie);
    assert.equal(createTech.status, 201);
    const techId = (await createTech.json()).id;

    const techLogin = await postJson('/api/admin/login', {
        username: techUsername,
        password: 'mnt-integration-pass-123'
    });
    assert.equal(techLogin.status, 200);
    const techCookie = techLogin.headers.get('set-cookie').split(';')[0];

    const roomNum = `MNT-${suffix}`;
    createdRoomNumbers.push(roomNum);
    const createRoom = await postJson('/api/admin/room-units', {
        roomNumber: roomNum,
        roomType: 'Shared Bed Space',
        floor: 'Second Floor',
        housekeepingStatus: 'clean',
        active: true
    }, adminCookie);
    assert.equal(createRoom.status, 201);
    const roomId = (await createRoom.json()).id;

    const eqResp = await postJson('/api/admin/maintenance/equipment', {
        assetCode: `EQ-${suffix}`,
        name: 'Room Split AC',
        category: 'hvac',
        roomId,
        locationLabel: `Room ${roomNum}`,
        status: 'operational',
        nextServiceDate: '2025-01-01',
        serviceIntervalDays: 60
    }, techCookie);
    assert.equal(eqResp.status, 201);
    const eqId = (await eqResp.json()).id;
    createdEquipmentIds.push(eqId);

    const dateParts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date()).map(part => [part.type, part.value]));
    const today = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
    const futureStart = new Date(Date.parse(`${today}T00:00:00Z`) + 45 * 86400000).toISOString().slice(0, 10);
    const futureEnd = new Date(Date.parse(`${today}T00:00:00Z`) + 46 * 86400000).toISOString().slice(0, 10);

    const availBefore = await (await fetch(`${baseUrl}/api/booking-availability?roomType=Shared%20Bed%20Space&floor=Second%20Floor&checkIn=${futureStart}&checkOut=${futureEnd}&roomCount=1`)).json();
    assert.equal(availBefore.available, true);

    const offlineTicketResp = await postJson('/api/admin/maintenance/tickets', {
        roomId,
        equipmentId: eqId,
        title: 'Plumbing valve replacement',
        maintenanceType: 'corrective',
        issueCategory: 'plumbing',
        priority: 'high',
        takesRoomOffline: true,
        assignedStaffId: techId,
        estimatedCost: 1200
    }, techCookie);
    assert.equal(offlineTicketResp.status, 201);
    const ticketId = (await offlineTicketResp.json()).id;
    createdMaintenanceTicketIds.push(ticketId);

    const availDuring = await (await fetch(`${baseUrl}/api/booking-availability?roomType=Shared%20Bed%20Space&floor=Second%20Floor&checkIn=${futureStart}&checkOut=${futureEnd}&roomCount=1`)).json();
    assert.equal(availDuring.available, false);

    const hkCannotBypass = await fetch(`${baseUrl}/api/admin/housekeeping/${roomId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ housekeepingStatus: 'clean' })
    });
    assert.equal(hkCannotBypass.status, 409);

    const resolveResp = await fetch(`${baseUrl}/api/admin/maintenance/tickets/${ticketId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: techCookie },
        body: JSON.stringify({ status: 'resolved', actualCost: 1350, resolutionNotes: 'Replaced valve and pressure-tested' })
    });
    assert.equal(resolveResp.status, 200);
    assert.equal((await resolveResp.json()).roomRestoredToDirty, true);

    const roomsAfterResolve = await (await fetch(`${baseUrl}/api/admin/room-units`, {
        headers: { Cookie: adminCookie }
    })).json();
    assert.equal(roomsAfterResolve.find(r => r.id === roomId).housekeepingStatus, 'dirty');

    const expResp = await postJson(`/api/admin/maintenance/tickets/${ticketId}/expense`, {
        amount: 1350,
        expenseDate: today,
        notes: 'Integration maintenance receipt'
    }, adminCookie);
    assert.equal(expResp.status, 201);
    const expId = (await expResp.json()).expenseId;
    createdExpenseIds.push(expId);

    const prevResp = await postJson('/api/admin/maintenance/preventive/generate', {}, techCookie);
    assert.equal(prevResp.status, 201);
    const prevBody = await prevResp.json();
    assert.ok(prevBody.tickets.some(t => t.assetCode === `EQ-${suffix}`));
    prevBody.tickets.forEach(t => createdMaintenanceTicketIds.push(t.id));

    const logsResp = await fetch(`${baseUrl}/api/admin/maintenance/logs?roomId=${roomId}`, {
        headers: { Cookie: adminCookie }
    });
    assert.equal(logsResp.status, 200);
    const mntLogs = await logsResp.json();
    assert.ok(mntLogs.some(l => l.actionType === 'room_restored'));
    assert.ok(mntLogs.some(l => l.actionType === 'expense_posted'));

    const finReport = await (await fetch(`${baseUrl}/api/admin/reports/finance?from=${today}&to=${today}`, {
        headers: { Cookie: adminCookie }
    })).json();
    assert.ok(finReport.expensesByCategory.some(c => c.category === 'Maintenance' && c.total >= 1350));
});
