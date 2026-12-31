const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { after, before, test } = require('node:test');
const {
    app,
    createSchema,
    runMigrations,
    ensureColumn,
    assertDatabaseConfiguration,
    db,
    adminSessions,
    customerSessions,
    hashSessionToken,
    chapaClient
} = require('./server');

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
    assertDatabaseConfiguration(process.env);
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
            await db.execute(
                `DELETE FROM agh_reviews
                 WHERE booking_id IN (
                     SELECT id FROM agh_bookings WHERE booking_reference = ?
                 )`,
                [ref]
            );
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

test('verified-stay reviews persist, remain private until approved, and support staff responses in MySQL', async () => {
    const suffix = Date.now();
    const email = `review.integration.${suffix}@example.com`;
    const bookingReference = `AGH-RV${suffix}`;
    createdEmails.push(email);
    createdBookingRefs.push(bookingReference);

    const registration = await postJson('/api/customer/register', {
        fullName: 'Review Integration Guest',
        email,
        phone: '+251 911 800 099',
        password: 'review-integration-pass'
    });
    assert.equal(registration.status, 201);
    const customer = (await registration.json()).customer;
    const customerCookie = registration.headers.get('set-cookie').split(';')[0];

    const [roomTypes] = await db.execute(
        'SELECT room_type FROM agh_room_types ORDER BY room_type LIMIT 1'
    );
    assert.ok(roomTypes.length, 'integration database must have a room type for booking references');
    const [bookingResult] = await db.execute(
        `INSERT INTO agh_bookings
            (booking_reference, customer_name, phone, email, room_type, assigned_floor,
             guests, room_count, check_in, check_out, nights, nightly_rate, total_price,
             payment_method, payment_status, status)
         VALUES (?, ?, ?, ?, ?, 'First Floor', 1, 1,
                 DATE_SUB(CURRENT_DATE(), INTERVAL 2 DAY),
                 DATE_SUB(CURRENT_DATE(), INTERVAL 1 DAY),
                 1, 1000, 1000, 'Test', 'paid', 'checked_out')`,
        [
            bookingReference,
            customer.fullName,
            customer.phone,
            email,
            roomTypes[0].room_type
        ]
    );
    await db.execute(
        'INSERT INTO agh_customer_bookings (customer_id, booking_id) VALUES (?, ?)',
        [customer.id, bookingResult.insertId]
    );

    const denied = await postJson('/api/customer/reviews', {
        bookingId: bookingResult.insertId,
        rating: 5,
        cleanlinessRating: 4,
        serviceRating: 5,
        foodRating: 4,
        reviewText: 'A very pleasant stay.'
    });
    assert.equal(denied.status, 401);

    const eligible = await fetch(`${baseUrl}/api/customer/reviews/eligible-bookings`, {
        headers: { Cookie: customerCookie }
    });
    assert.equal(eligible.status, 200);
    assert.equal((await eligible.json())[0].id, bookingResult.insertId);

    const reviewText = 'Comfortable room; <script>alert("review")</script> and helpful staff.';
    const submitted = await postJson('/api/customer/reviews', {
        bookingId: bookingResult.insertId,
        rating: 5,
        cleanlinessRating: 4,
        serviceRating: 5,
        foodRating: 3,
        reviewText,
        status: 'published',
        customerId: 999999
    }, customerCookie);
    assert.equal(submitted.status, 201);
    assert.deepEqual(await submitted.json(), { status: 'pending' });

    const [reviewRows] = await db.execute(
        'SELECT id, customer_id AS customerId, booking_id AS bookingId, status FROM agh_reviews WHERE booking_id = ?',
        [bookingResult.insertId]
    );
    assert.equal(reviewRows.length, 1);
    assert.equal(Number(reviewRows[0].customerId), customer.id);
    assert.equal(Number(reviewRows[0].bookingId), bookingResult.insertId);
    assert.equal(reviewRows[0].status, 'pending');
    const reviewId = Number(reviewRows[0].id);

    const customerReviews = await fetch(`${baseUrl}/api/customer/reviews`, {
        headers: { Cookie: customerCookie }
    });
    assert.equal((await customerReviews.json())[0].reviewText, reviewText);

    const managerLogin = await postJson('/api/admin/login', {
        username: process.env.ADMIN_USERNAME,
        password: process.env.ADMIN_PASSWORD
    });
    assert.equal(managerLogin.status, 200);
    const managerCookie = managerLogin.headers.get('set-cookie').split(';')[0];
    const adminReviews = await fetch(`${baseUrl}/api/admin/reviews`, {
        headers: { Cookie: managerCookie }
    });
    assert.equal(adminReviews.status, 200);
    assert.ok((await adminReviews.json()).some(review => review.id === reviewId && review.verifiedStay));

    const analytics = await fetch(`${baseUrl}/api/admin/reviews/analytics`, {
        headers: { Cookie: managerCookie }
    });
    const analyticsResult = await analytics.json();
    assert.ok(analyticsResult.reviewCount >= 1);
    assert.ok(analyticsResult.averageRatings.overall >= 1);

    const responseText = 'Thank you for sharing your experience.';
    const moderation = await fetch(`${baseUrl}/api/admin/reviews/${reviewId}`, {
        method: 'PATCH',
        headers: { Cookie: managerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'published', adminResponse: responseText })
    });
    assert.equal(moderation.status, 200);

    const publicReviews = await fetch(`${baseUrl}/api/reviews`);
    const published = (await publicReviews.json()).reviews.find(review => review.reviewText === reviewText);
    assert.ok(published);
    assert.equal(published.guestName, 'Verified guest');
    assert.equal(published.adminResponse, responseText);
    assert.equal(published.verifiedStay, true);

    const duplicate = await postJson('/api/customer/reviews', {
        bookingId: bookingResult.insertId,
        rating: 5,
        cleanlinessRating: 4,
        serviceRating: 5,
        foodRating: 3,
        reviewText
    }, customerCookie);
    assert.equal(duplicate.status, 409);

    const source = require('node:fs').readFileSync(require.resolve('./reviews.js'), 'utf8');
    assert.match(source, /textContent/);
    assert.doesNotMatch(source, /\.innerHTML\s*=/);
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

test('Phase 7 regression: idempotent booking submission and direct admin cancellation closing pending requests work in MySQL', async () => {
    const adminLogin = await postJson('/api/admin/login', {
        username: process.env.ADMIN_USERNAME,
        password: process.env.ADMIN_PASSWORD
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

    const suffix = String(Date.now()).slice(-6);
    const guestEmail = `phase7.guest.${suffix}@example.com`;
    const roomNum = `P7-${suffix}`;
    createdEmails.push(guestEmail);
    createdRoomNumbers.push(roomNum);

    const createRoom = await postJson('/api/admin/room-units', {
        roomNumber: roomNum,
        roomType: 'Shared Bed Space',
        floor: 'Fourth Floor',
        housekeepingStatus: 'clean',
        active: true
    }, adminCookie);
    assert.equal(createRoom.status, 201);

    const reg = await postJson('/api/customer/register', {
        fullName: 'Phase Seven Guest',
        email: guestEmail,
        phone: '+251 911 222 333',
        password: 'phase7-password-123'
    });
    assert.equal(reg.status, 201);
    const customerCookie = reg.headers.get('set-cookie').split(';')[0];

    const dateParts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date()).map(part => [part.type, part.value]));
    const today = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
    const futureStart = new Date(Date.parse(`${today}T00:00:00Z`) + 20 * 86400000).toISOString().slice(0, 10);
    const futureEnd = new Date(Date.parse(`${today}T00:00:00Z`) + 22 * 86400000).toISOString().slice(0, 10);

    const key = crypto.randomUUID();
    const bookingBody = {
        customerName: 'Phase Seven Guest',
        phone: '+251 911 222 333',
        email: guestEmail,
        roomType: 'Shared Bed Space',
        floor: 'Fourth Floor',
        guests: 1,
        roomCount: 1,
        checkIn: futureStart,
        checkOut: futureEnd,
        paymentMethod: 'Chapa',
        specialRequests: '',
        idempotencyKey: key
    };

    const firstBook = await postJson('/api/bookings', bookingBody, customerCookie);
    assert.equal(firstBook.status, 201);
    const booked = await firstBook.json();
    createdBookingRefs.push(booked.bookingReference);

    const replayBook = await postJson('/api/bookings', bookingBody, customerCookie);
    assert.equal(replayBook.status, 200);
    const replayed = await replayBook.json();
    assert.equal(replayed.duplicate, true);
    assert.equal(replayed.bookingReference, booked.bookingReference);

    const cancelReq = await postJson(
        `/api/customer/bookings/${booked.bookingReference}/cancel`,
        { reason: 'Testing direct admin cancel sync' },
        customerCookie
    );
    assert.equal(cancelReq.status, 201);

    const directCancel = await fetch(`${baseUrl}/api/admin/bookings/${booked.bookingReference}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ status: 'cancelled', paymentStatus: 'pending' })
    });
    assert.equal(directCancel.status, 200);

    const pendingReqs = await (await fetch(`${baseUrl}/api/admin/cancellation-requests`, {
        headers: { Cookie: adminCookie }
    })).json();
    assert.equal(pendingReqs.some(r => r.bookingReference === booked.bookingReference), false);
});

test('Phase 8.1 migration and centralized overview analytics work end-to-end in MySQL', async () => {
    const adminLogin = await postJson('/api/admin/login', {
        username: process.env.ADMIN_USERNAME,
        password: process.env.ADMIN_PASSWORD
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

    const [migRows] = await db.execute(
        "SELECT version FROM agh_schema_migrations WHERE version = '20261206_007_phase8_integration'"
    );
    assert.equal(migRows.length, 1);

    const [notifTables] = await db.execute(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = DATABASE() AND table_name = 'agh_notifications'`
    );
    assert.equal(notifTables.length, 1);

    const [orderCols] = await db.execute(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = DATABASE() AND table_name = 'agh_restaurant_orders' AND column_name = 'booking_id'`
    );
    assert.equal(orderCols.length, 1);

    const [payCols] = await db.execute(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = DATABASE() AND table_name = 'agh_payments'
           AND column_name IN ('income_category', 'income_title')`
    );
    assert.equal(payCols.length, 2);

    const overviewRes = await fetch(`${baseUrl}/api/admin/overview`, {
        headers: { Cookie: adminCookie }
    });
    assert.equal(overviewRes.status, 200);
    const overview = await overviewRes.json();
    assert.equal(typeof overview.totalBookings, 'number');
    assert.equal(typeof overview.availableRooms, 'number');
    assert.equal(typeof overview.occupiedRooms, 'number');
    assert.equal(typeof overview.totalCustomers, 'number');
    assert.equal(typeof overview.totalOrders, 'number');
    assert.ok(overview.revenueSummary && typeof overview.revenueSummary.totalNetRevenue === 'number');
    assert.ok(overview.expenseSummary && typeof overview.expenseSummary.totalExpenses === 'number');
    assert.ok(overview.profitSummary && typeof overview.profitSummary.totalNetProfit === 'number');
    assert.ok(Array.isArray(overview.recentActivities));

    const suffix = String(Date.now()).slice(-5);
    const recUsername = `p8rec.${suffix}`;
    createdStaffUsernames.push(recUsername);
    const createRec = await postJson('/api/admin/staff', {
        username: recUsername,
        fullName: 'Phase 8 Receptionist',
        role: 'reception',
        password: 'p8-reception-password-123'
    }, adminCookie);
    assert.equal(createRec.status, 201);

    const recLogin = await postJson('/api/admin/login', {
        username: recUsername,
        password: 'p8-reception-password-123'
    });
    assert.equal(recLogin.status, 200);
    const recCookie = recLogin.headers.get('set-cookie').split(';')[0];

    const recOverviewRes = await fetch(`${baseUrl}/api/admin/overview`, {
        headers: { Cookie: recCookie }
    });
    assert.equal(recOverviewRes.status, 200);
    const recOverview = await recOverviewRes.json();
    assert.equal(recOverview.revenueSummary, null);
    assert.equal(recOverview.expenseSummary, null);
    assert.equal(recOverview.profitSummary, null);
});

test('Phase 8.2 booking filters, availability calendar, and customer management work end-to-end in MySQL', async () => {
    const adminLogin = await postJson('/api/admin/login', {
        username: process.env.ADMIN_USERNAME,
        password: process.env.ADMIN_PASSWORD
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

    const suffix = String(Date.now()).slice(-6);
    const cleanRoomNum = `P82C-${suffix}`;
    const maintRoomNum = `P82M-${suffix}`;
    createdRoomNumbers.push(cleanRoomNum, maintRoomNum);

    const dateParts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date()).map(part => [part.type, part.value]));
    const today = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
    const d1 = new Date(Date.parse(`${today}T00:00:00Z`) + 60 * 86400000).toISOString().slice(0, 10);
    const d2 = new Date(Date.parse(`${today}T00:00:00Z`) + 61 * 86400000).toISOString().slice(0, 10);
    const d3 = new Date(Date.parse(`${today}T00:00:00Z`) + 62 * 86400000).toISOString().slice(0, 10);

    const calInitial = await (await fetch(
        `${baseUrl}/api/admin/rooms/availability-calendar?from=${d1}&to=${d3}&roomType=Shared%20Bed%20Space`,
        { headers: { Cookie: adminCookie } }
    )).json();
    const sbsInitial = calInitial.roomTypes.find(r => r.roomType === 'Shared Bed Space');
    assert.ok(sbsInitial);
    const initialMaint = sbsInitial.maintenanceOrInactiveUnits;
    const initialFloor4Day1 = sbsInitial.days[0].floors.find(f => f.floor === 'Fourth Floor') || { totalUnits: 0, bookedUnits: 0, availableUnits: 0 };
    const initialFloor4Day2 = sbsInitial.days[1].floors.find(f => f.floor === 'Fourth Floor') || { totalUnits: 0, bookedUnits: 0, availableUnits: 0 };

    const createClean = await postJson('/api/admin/room-units', {
        roomNumber: cleanRoomNum,
        roomType: 'Shared Bed Space',
        floor: 'Fourth Floor',
        housekeepingStatus: 'clean',
        active: true
    }, adminCookie);
    assert.equal(createClean.status, 201);

    const createMaint = await postJson('/api/admin/room-units', {
        roomNumber: maintRoomNum,
        roomType: 'Shared Bed Space',
        floor: 'Fourth Floor',
        housekeepingStatus: 'maintenance',
        active: true
    }, adminCookie);
    assert.equal(createMaint.status, 201);

    const customerEmail = `p82-customer-${suffix}@example.com`;
    createdEmails.push(customerEmail);
    const registerRes = await postJson('/api/customer/register', {
        fullName: 'Phase82 Guest',
        email: customerEmail,
        phone: '0911882233',
        password: 'p82-customer-pass-123'
    });
    assert.equal(registerRes.status, 201);
    const registered = await registerRes.json();
    const customerId = registered.customer.id;
    const customerCookie = registerRes.headers.get('set-cookie').split(';')[0];

    const calBefore = await (await fetch(
        `${baseUrl}/api/admin/rooms/availability-calendar?from=${d1}&to=${d3}&roomType=Shared%20Bed%20Space`,
        { headers: { Cookie: adminCookie } }
    )).json();
    const sbsBefore = calBefore.roomTypes.find(r => r.roomType === 'Shared Bed Space');
    assert.ok(sbsBefore);
    assert.equal(sbsBefore.maintenanceOrInactiveUnits, initialMaint + 1);
    const day1Floor4Before = sbsBefore.days[0].floors.find(f => f.floor === 'Fourth Floor');
    assert.equal(day1Floor4Before.totalUnits, initialFloor4Day1.totalUnits + 1);
    assert.equal(day1Floor4Before.availableUnits, initialFloor4Day1.availableUnits + 1);

    // Booking 1: active pending booking on Fourth Floor (d1 -> d2)
    const b1Res = await postJson('/api/bookings', {
        customerName: 'Phase82 Guest',
        phone: '0911882233',
        email: customerEmail,
        roomType: 'Shared Bed Space',
        floor: 'Fourth Floor',
        guests: 1,
        roomCount: 1,
        checkIn: d1,
        checkOut: d2,
        paymentMethod: 'Cash at hotel',
        specialRequests: ''
    }, customerCookie);
    assert.equal(b1Res.status, 201);
    const b1 = await b1Res.json();
    createdBookingRefs.push(b1.bookingReference);

    // Booking 2: book (d2 -> d3) then cancel it so calendar excludes cancelled bookings
    const b2Res = await postJson('/api/bookings', {
        customerName: 'Phase82 Guest',
        phone: '0911882233',
        email: customerEmail,
        roomType: 'Shared Bed Space',
        floor: 'Fourth Floor',
        guests: 1,
        roomCount: 1,
        checkIn: d2,
        checkOut: d3,
        paymentMethod: 'Cash at hotel',
        specialRequests: ''
    }, customerCookie);
    assert.equal(b2Res.status, 201);
    const b2 = await b2Res.json();
    createdBookingRefs.push(b2.bookingReference);

    const cancelB2 = await fetch(`${baseUrl}/api/admin/bookings/${b2.bookingReference}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ status: 'cancelled', paymentStatus: 'pending' })
    });
    assert.equal(cancelB2.status, 200);

    // Calendar checks: d1 reflects +1 booked / -1 available, d2 remains unbooked by b2 because cancelled
    const calAfter = await (await fetch(
        `${baseUrl}/api/admin/rooms/availability-calendar?from=${d1}&to=${d3}&roomType=Shared%20Bed%20Space`,
        { headers: { Cookie: adminCookie } }
    )).json();
    const sbsAfter = calAfter.roomTypes.find(r => r.roomType === 'Shared Bed Space');
    const floor4Day1 = sbsAfter.days[0].floors.find(f => f.floor === 'Fourth Floor');
    const floor4Day2 = sbsAfter.days[1].floors.find(f => f.floor === 'Fourth Floor');
    assert.equal(floor4Day1.bookedUnits, initialFloor4Day1.bookedUnits + 1);
    assert.equal(floor4Day1.availableUnits, day1Floor4Before.availableUnits - 1);
    assert.equal(floor4Day2.bookedUnits, initialFloor4Day2.bookedUnits);
    assert.equal(floor4Day2.availableUnits, initialFloor4Day2.availableUnits + 1);

    // Filtered bookings search finds b1 and excludes cancelled b2
    const filteredBookings = await (await fetch(
        `${baseUrl}/api/admin/bookings?search=${encodeURIComponent(customerEmail)}&status=pending&roomType=Shared%20Bed%20Space&from=${d1}&to=${d2}`,
        { headers: { Cookie: adminCookie } }
    )).json();
    assert.equal(filteredBookings.length, 1);
    assert.equal(filteredBookings[0].bookingReference, b1.bookingReference);

    // Customer directory & activity detail (never exposes password_hash)
    const custList = await (await fetch(
        `${baseUrl}/api/admin/customers?search=${encodeURIComponent(customerEmail)}`,
        { headers: { Cookie: adminCookie } }
    )).json();
    assert.equal(custList.length, 1);
    assert.equal(custList[0].id, customerId);
    assert.equal(custList[0].bookingCount, 2);
    assert.equal(custList[0].passwordHash, undefined);
    assert.equal(custList[0].password_hash, undefined);

    const custDetail = await (await fetch(
        `${baseUrl}/api/admin/customers/${customerId}`,
        { headers: { Cookie: adminCookie } }
    )).json();
    assert.equal(custDetail.customer.email, customerEmail);
    assert.equal(custDetail.customer.passwordHash, undefined);
    assert.equal(custDetail.customer.password_hash, undefined);
    assert.equal(custDetail.bookings.length, 2);

    // Deactivating customer immediately invalidates active session and prevents re-login
    try {
        const deactRes = await fetch(`${baseUrl}/api/admin/customers/${customerId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ active: false })
        });
        assert.equal(deactRes.status, 200);

        const sessionAfter = await (await fetch(`${baseUrl}/api/customer/session`, {
            headers: { Cookie: customerCookie }
        })).json();
        assert.equal(sessionAfter.authenticated, false);

        const bookingsAfter = await fetch(`${baseUrl}/api/customer/bookings`, {
            headers: { Cookie: customerCookie }
        });
        assert.equal(bookingsAfter.status, 401);

        const reloginAfter = await postJson('/api/customer/login', {
            email: customerEmail,
            password: 'p82-customer-pass-123'
        });
        assert.equal(reloginAfter.status, 401);
    } finally {
        await db.execute("DELETE FROM agh_audit_logs WHERE target_type = 'customer' AND target_id = ?", [String(customerId)]);
    }
});

test('Phase 8.3 migration, operations check-in/out, room status board, inspections, and FK/rollback integrity work in MySQL', async () => {
    const adminLogin = await postJson('/api/admin/login', {
        username: process.env.ADMIN_USERNAME,
        password: process.env.ADMIN_PASSWORD
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

    // 1. Verify Phase 8.3 migration tables and columns in hotel_reservation_dev
    const [migRows] = await db.execute(
        "SELECT version FROM agh_schema_migrations WHERE version = '20261206_008_phase8_operations'"
    );
    assert.equal(migRows.length, 1);

    const [opTables] = await db.execute(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = DATABASE()
           AND table_name IN ('agh_room_status_history', 'agh_room_inspections')`
    );
    assert.equal(opTables.length, 2);

    // Verify foreign key enforcement on agh_room_status_history and agh_room_inspections
    await assert.rejects(
        db.execute(
            `INSERT INTO agh_room_status_history
                (room_id, source_module, next_operational_status, next_housekeeping_status)
             VALUES (999999999, 'test', 'available', 'clean')`
        )
    );
    await assert.rejects(
        db.execute(
            `INSERT INTO agh_room_inspections
                (room_id, result, inspector_username)
             VALUES (999999999, 'passed', 'tester')`
        )
    );

    const suffix = String(Date.now()).slice(-6);
    const roomNum = `P83-${suffix}`;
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

    const dateParts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date()).map(part => [part.type, part.value]));
    const today = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

    // 2. Create confirmed booking for today via walk-in desk (unpaid pending balance)
    const walkinRes = await postJson('/api/admin/bookings', {
        customerName: 'Phase 8.3 Operations Guest',
        phone: '0911778899',
        email: `p83-${suffix}@example.com`,
        roomType: 'Shared Bed Space',
        floor: 'Second Floor',
        guests: 1,
        roomCount: 1,
        checkIn: today,
        checkOut: tomorrow,
        paymentMethod: 'Cash at hotel',
        paymentStatus: 'pending',
        status: 'confirmed'
    }, adminCookie);
    assert.equal(walkinRes.status, 201);
    const bookingRef = (await walkinRes.json()).bookingReference;
    createdBookingRefs.push(bookingRef);

    // Put room out_of_service first and confirm check-in transaction rejects and rolls back cleanly
    const oosRes = await fetch(`${baseUrl}/api/admin/operations/rooms/${roomId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ housekeepingStatus: 'out_of_service', notes: 'Temp deep check' })
    });
    assert.equal(oosRes.status, 200);

    const oosCheckIn = await postJson(`/api/admin/operations/check-in/${bookingRef}`, {
        roomNumbers: [roomNum]
    }, adminCookie);
    assert.equal(oosCheckIn.status, 409);

    // Return room to clean so check-in succeeds
    const cleanRes = await fetch(`${baseUrl}/api/admin/operations/rooms/${roomId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ housekeepingStatus: 'clean', notes: 'Returned to service' })
    });
    assert.equal(cleanRes.status, 200);

    // 3. Check-in guest via Operations API and verify live dashboard KPIs & room board
    const checkInRes = await postJson(`/api/admin/operations/check-in/${bookingRef}`, {
        roomNumbers: [roomNum],
        notes: 'Early desk check-in'
    }, adminCookie);
    assert.equal(checkInRes.status, 200);
    const ciJson = await checkInRes.json();
    assert.equal(ciJson.status, 'checked_in');
    assert.equal(ciJson.checkedInBy, process.env.ADMIN_USERNAME);

    const dupCheckInRes = await postJson(`/api/admin/operations/check-in/${bookingRef}`, {
        roomNumbers: [roomNum]
    }, adminCookie);
    assert.equal(dupCheckInRes.status, 409);

    const dashAfterCheckIn = await (await fetch(`${baseUrl}/api/admin/operations/dashboard`, {
        headers: { Cookie: adminCookie }
    })).json();
    const boardRoom = dashAfterCheckIn.rooms.find(r => r.roomNumber === roomNum);
    assert.equal(boardRoom.operationalStatus, 'occupied');
    assert.equal(boardRoom.housekeepingStatus, 'clean');
    assert.equal(boardRoom.occupiedByReference, bookingRef);
    assert.ok(dashAfterCheckIn.kpis.occupiedRooms >= 1);

    // 4. Check-out guest with unpaid balance -> preserves paymentStatus='pending', marks room dirty, logs history
    const checkOutRes = await postJson(`/api/admin/operations/check-out/${bookingRef}`, {
        confirmOutstandingBalance: true,
        notes: 'Checked out at desk'
    }, adminCookie);
    assert.equal(checkOutRes.status, 200);
    const coJson = await checkOutRes.json();
    assert.equal(coJson.status, 'checked_out');
    assert.equal(coJson.paymentStatus, 'pending');
    assert.ok(coJson.settlement.bookingBalanceDue > 0);
    assert.equal(coJson.checkedOutBy, process.env.ADMIN_USERNAME);

    const dupCheckOutRes = await postJson(`/api/admin/operations/check-out/${bookingRef}`, {
        confirmOutstandingBalance: true
    }, adminCookie);
    assert.equal(dupCheckOutRes.status, 409);

    // 5. Inspection workflow (failed -> dirty, passed -> clean) & room status history verification
    const failInspRes = await postJson('/api/admin/housekeeping/inspections', {
        roomId,
        result: 'failed',
        score: 2,
        notes: 'Needs re-vacuuming'
    }, adminCookie);
    assert.equal(failInspRes.status, 201);
    assert.equal((await failInspRes.json()).housekeepingStatus, 'dirty');

    const passInspRes = await postJson('/api/admin/housekeeping/inspections', {
        roomId,
        result: 'passed',
        score: 5,
        notes: 'Passed quality check'
    }, adminCookie);
    assert.equal(passInspRes.status, 201);
    assert.equal((await passInspRes.json()).housekeepingStatus, 'clean');

    const historyRows = await (await fetch(`${baseUrl}/api/admin/operations/room-status-history?roomId=${roomId}`, {
        headers: { Cookie: adminCookie }
    })).json();
    assert.ok(historyRows.some(h => h.sourceModule === 'check_in' && h.nextOperationalStatus === 'occupied'));
    assert.ok(historyRows.some(h => h.sourceModule === 'check_out' && h.nextOperationalStatus === 'cleaning'));
    assert.ok(historyRows.some(h => h.sourceModule === 'inspection' && h.nextHousekeepingStatus === 'clean'));

    await db.execute("DELETE FROM agh_audit_logs WHERE target_id = ?", [roomNum]);
});

test('Phase 8.4 migration, other income, unified ledger, accountant RBAC, supplier AP & low-stock integration work end-to-end in MySQL', async () => {
    const adminLogin = await postJson('/api/admin/login', {
        username: process.env.ADMIN_USERNAME,
        password: process.env.ADMIN_PASSWORD
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

    const [migRows] = await db.execute(
        "SELECT version FROM agh_schema_migrations WHERE version = '20261206_009_phase8_finance_integration'"
    );
    assert.equal(migRows.length, 1);

    const suffix = String(Date.now()).slice(-6);
    const acctUsername = `p84acct.${suffix}`;
    createdStaffUsernames.push(acctUsername);
    const createAcct = await postJson('/api/admin/staff', {
        username: acctUsername,
        fullName: 'Phase 8.4 Accountant',
        role: 'accountant',
        password: 'p84-accountant-pass-123'
    }, adminCookie);
    assert.equal(createAcct.status, 201);

    const acctLogin = await postJson('/api/admin/login', {
        username: acctUsername,
        password: 'p84-accountant-pass-123'
    });
    assert.equal(acctLogin.status, 200);
    const acctCookie = acctLogin.headers.get('set-cookie').split(';')[0];

    const dateParts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date()).map(part => [part.type, part.value]));
    const today = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;

    // Baseline summary before creating test financial entries
    const beforeSummary = await (await fetch(
        `${baseUrl}/api/admin/finance/summary?from=${today}&to=${today}`,
        { headers: { Cookie: acctCookie } }
    )).json();
    assert.ok(beforeSummary && beforeSummary.profitAndLoss);

    let createdOtherPaymentId = null;
    let createdExpenseId = null;
    let createdSupplierPaymentId = null;
    let createdSupplierInvoiceId = null;
    let createdSupplierId = null;
    let createdItemId = null;
    let createdCategoryId = null;
    const otherReceiptPrefix = `P84-EVENT-${suffix}`;

    try {
        // 1. Accountant records Other Income idempotently
        const otherIdemKey = `p84-other-${suffix}`;
        const otherBody = {
            incomeCategory: 'Event & Banquet',
            incomeTitle: `Seminar Hall ${suffix}`,
            method: 'Bank transfer',
            amount: 4500,
            paidAt: today,
            referenceCode: otherReceiptPrefix,
            notes: 'Integration verification',
            idempotencyKey: otherIdemKey
        };
        const otherRes = await postJson('/api/admin/finance/other-income', otherBody, acctCookie);
        assert.equal(otherRes.status, 201);
        const otherJson = await otherRes.json();
        createdOtherPaymentId = otherJson.id;

        const otherReplay = await postJson('/api/admin/finance/other-income', otherBody, acctCookie);
        assert.equal(otherReplay.status, 200);
        assert.equal((await otherReplay.json()).duplicate, true);

        const otherConflict = await postJson('/api/admin/finance/other-income', { ...otherBody, amount: 9999 }, acctCookie);
        assert.equal(otherConflict.status, 409);

        // 2. Accountant records Operating Expense idempotently (but cannot delete expenses)
        const expIdemKey = `p84-exp-${suffix}`;
        const expBody = {
            category: 'Utilities',
            title: `Phase84 Utility ${suffix}`,
            amount: 1200,
            expenseDate: today,
            notes: 'Power testing',
            idempotencyKey: expIdemKey
        };
        const expRes = await postJson('/api/admin/expenses', expBody, acctCookie);
        assert.equal(expRes.status, 201);
        createdExpenseId = (await expRes.json()).id;

        const expReplay = await postJson('/api/admin/expenses', expBody, acctCookie);
        assert.equal(expReplay.status, 200);
        assert.equal((await expReplay.json()).duplicate, true);

        const acctDeleteDenied = await fetch(`${baseUrl}/api/admin/expenses/${createdExpenseId}`, {
            method: 'DELETE',
            headers: { Cookie: acctCookie }
        });
        assert.equal(acctDeleteDenied.status, 403);

        // 3. Supplier, Low-Stock Item/Alert, Supplier Invoice & Payment integration
        const supRes = await postJson('/api/admin/suppliers', {
            companyName: `Phase84 Supplier ${suffix}`,
            contactPerson: 'Dawit',
            phone: '0911223344',
            email: `sup84-${suffix}@example.com`,
            supplierCategory: 'Housekeeping'
        }, adminCookie);
        assert.equal(supRes.status, 201);
        createdSupplierId = (await supRes.json()).id;

        const catRes = await postJson('/api/admin/inventory/categories', {
            name: `P84Cat-${suffix}`,
            description: 'Phase 8.4 Test Category'
        }, adminCookie);
        assert.equal(catRes.status, 201);
        createdCategoryId = (await catRes.json()).id;

        const itemRes = await postJson('/api/admin/inventory/items', {
            name: `P84 Soap ${suffix}`,
            sku: `P84-SKU-${suffix}`,
            categoryId: createdCategoryId,
            unitOfMeasure: 'box',
            minimumStock: 10,
            unitCost: 200,
            preferredSupplierId: createdSupplierId
        }, adminCookie);
        assert.equal(itemRes.status, 201);
        createdItemId = (await itemRes.json()).id;

        const stockInRes = await postJson('/api/admin/inventory/stock-in', {
            itemId: createdItemId,
            quantity: 4,
            unitCost: 200,
            transactionType: 'opening_stock',
            referenceNumber: `OPEN-${suffix}`,
            idempotencyKey: crypto.randomUUID()
        }, adminCookie);
        assert.equal(stockInRes.status, 201);

        const invRes = await postJson('/api/admin/supplier-invoices', {
            supplierId: createdSupplierId,
            invoiceNumber: `INV84-${suffix}`,
            invoiceAmount: 2000,
            invoiceDate: today,
            notes: 'Phase 8.4 AP invoice'
        }, acctCookie);
        assert.equal(invRes.status, 201);
        createdSupplierInvoiceId = (await invRes.json()).id;

        const supPayRes = await postJson(`/api/admin/supplier-invoices/${createdSupplierInvoiceId}/payments`, {
            idempotencyKey: crypto.randomUUID(),
            amount: 800,
            paymentDate: today,
            paymentMethod: 'Bank transfer',
            referenceNumber: `SP84-${suffix}`,
            notes: 'Partial settlement'
        }, acctCookie);
        assert.equal(supPayRes.status, 201);
        createdSupplierPaymentId = (await supPayRes.json()).paymentId;

        // 4. Verify live P&L deltas without supplier payment double-counting + low-stock integration
        const afterSummary = await (await fetch(
            `${baseUrl}/api/admin/finance/summary?from=${today}&to=${today}`,
            { headers: { Cookie: acctCookie } }
        )).json();

        assert.equal(afterSummary.revenue.otherIncomeCollected, beforeSummary.revenue.otherIncomeCollected + 4500);
        assert.equal(afterSummary.revenue.netCollectedRevenue, beforeSummary.revenue.netCollectedRevenue + 4500);
        assert.equal(afterSummary.expenses.operatingExpensesTotal, beforeSummary.expenses.operatingExpensesTotal + 1200);
        assert.equal(afterSummary.suppliers.paymentsInRange, beforeSummary.suppliers.paymentsInRange + 800);
        assert.equal(afterSummary.suppliers.outstandingPayables, beforeSummary.suppliers.outstandingPayables + 1200);
        assert.equal(afterSummary.profitAndLoss.netOperatingProfit, beforeSummary.profitAndLoss.netOperatingProfit + 3300);
        assert.equal(afterSummary.profitAndLoss.netCashAfterSupplierPayments, beforeSummary.profitAndLoss.netCashAfterSupplierPayments + 2500);
        assert.ok(afterSummary.inventory.activeAlerts.some(a => a.sku === `P84-SKU-${suffix}` && a.preferredSupplierName === `Phase84 Supplier ${suffix}`));

        // 5. Verify Unified Ledger & Financial Audit Trail
        const ledger = await (await fetch(
            `${baseUrl}/api/admin/finance/ledger?from=${today}&to=${today}&search=${encodeURIComponent(suffix)}`,
            { headers: { Cookie: acctCookie } }
        )).json();
        assert.ok(ledger.entries.some(e => e.entryType === 'other_income' && e.amount === 4500 && e.affectsOperatingPnl === true));
        assert.ok(ledger.entries.some(e => e.entryType === 'expense' && e.amount === 1200 && e.affectsOperatingPnl === true));
        assert.ok(ledger.entries.some(e => e.entryType === 'supplier_payment' && e.amount === 800 && e.affectsOperatingPnl === false));

        const finAudit = await (await fetch(
            `${baseUrl}/api/admin/finance/audit-logs`,
            { headers: { Cookie: acctCookie } }
        )).json();
        assert.ok(finAudit.some(a => a.action === 'other_income_recorded' && a.targetId === otherJson.receiptNumber));
    } finally {
        if (createdSupplierPaymentId) await db.execute('DELETE FROM agh_supplier_payments WHERE id = ?', [createdSupplierPaymentId]);
        if (createdSupplierInvoiceId) await db.execute('DELETE FROM agh_supplier_invoices WHERE id = ?', [createdSupplierInvoiceId]);
        if (createdItemId) {
            await db.execute('DELETE FROM agh_inventory_alerts WHERE item_id = ?', [createdItemId]);
            await db.execute('DELETE FROM agh_inventory_transactions WHERE item_id = ?', [createdItemId]);
            await db.execute('DELETE FROM agh_inventory_items WHERE id = ?', [createdItemId]);
        }
        if (createdCategoryId) await db.execute('DELETE FROM agh_inventory_categories WHERE id = ?', [createdCategoryId]);
        if (createdSupplierId) await db.execute('DELETE FROM agh_suppliers WHERE id = ?', [createdSupplierId]);
        if (createdExpenseId) await db.execute('DELETE FROM agh_expenses WHERE id = ?', [createdExpenseId]);
        if (createdOtherPaymentId) await db.execute('DELETE FROM agh_payments WHERE id = ?', [createdOtherPaymentId]);
        await db.execute('DELETE FROM agh_audit_logs WHERE actor_username IN (?, ?)', [acctUsername, process.env.ADMIN_USERNAME]);
    }
});

test('Phase 8.5 notifications, deduplication, customer isolation, inventory alerts, and review moderation work end-to-end in MySQL', async () => {
    const suffix = Date.now().toString(36).toUpperCase().slice(-6);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Addis_Ababa' }).format(new Date());
    const pastCheckIn = '2026-11-01';
    const pastCheckOut = '2026-11-02';
    const futureCheckIn = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
    const futureCheckOut = new Date(Date.now() + 22 * 86400000).toISOString().slice(0, 10);

    let customerAId;
    let customerBId;
    let bookingRef;
    let bookingId;
    let pastBookingId;
    let orderNumber;
    let orderId;
    let catId;
    let invItemId;
    let menuCatId;
    let menuItemId;
    let paymentId;
    let reviewId;
    const staffTokens = [];
    const custTokens = [];

    const kitUser = `kit85_${suffix}`;
    const mgrUser = process.env.ADMIN_USERNAME;
    await db.execute('DELETE FROM agh_notifications WHERE reference_id LIKE ?', [`%${suffix}%`]);

    try {
        // Verify Phase 8.5 schema columns & index in live hotel_reservation_dev
        const [notifCols] = await db.execute(
            `SELECT COLUMN_NAME AS col FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agh_notifications' AND COLUMN_NAME = 'read_by'`
        );
        assert.equal(notifCols.length, 1);
        const [reviewCols] = await db.execute(
            `SELECT COLUMN_NAME AS col FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agh_reviews' AND COLUMN_NAME IN ('moderated_by', 'moderated_at')`
        );
        assert.equal(reviewCols.length, 2);

        // Register Customer A & Customer B
        const regA = await fetch(`${baseUrl}/api/customer/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                fullName: `Phase85 GuestA ${suffix}`,
                email: `p85a.${suffix}@example.com`,
                phone: '0911850001',
                password: 'phase85-password-a'
            })
        });
        assert.equal(regA.status, 201);
        customerAId = (await regA.json()).customer.id;
        const custACookie = regA.headers.get('set-cookie').split(';')[0];
        custTokens.push(custACookie);

        const regB = await fetch(`${baseUrl}/api/customer/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                fullName: `Phase85 GuestB ${suffix}`,
                email: `p85b.${suffix}@example.com`,
                phone: '0911850002',
                password: 'phase85-password-b'
            })
        });
        assert.equal(regB.status, 201);
        customerBId = (await regB.json()).customer.id;
        const custBCookie = regB.headers.get('set-cookie').split(';')[0];
        custTokens.push(custBCookie);

        // Admin sign-in + kitchen account creation & login
        const mgrLogin = await fetch(`${baseUrl}/api/admin/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: mgrUser, password: process.env.ADMIN_PASSWORD })
        });
        assert.equal(mgrLogin.status, 200);
        const mgrCookie = mgrLogin.headers.get('set-cookie').split(';')[0];

        createdStaffUsernames.push(kitUser);
        const createKit = await fetch(`${baseUrl}/api/admin/staff`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: mgrCookie },
            body: JSON.stringify({
                username: kitUser,
                fullName: 'Phase 8.5 Kitchen',
                role: 'kitchen',
                password: 'p85-kitchen-pass-123'
            })
        });
        assert.equal(createKit.status, 201);
        const kitLogin = await fetch(`${baseUrl}/api/admin/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: kitUser, password: 'p85-kitchen-pass-123' })
        });
        assert.equal(kitLogin.status, 200);
        const kitCookie = kitLogin.headers.get('set-cookie').split(';')[0];

        // 1. Booking event creates both admin + customer notifications
        const bookRes = await fetch(`${baseUrl}/api/bookings`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: custACookie },
            body: JSON.stringify({
                customerName: `Phase85 GuestA ${suffix}`,
                phone: '0911850001',
                email: `p85a.${suffix}@example.com`,
                roomType: 'Standard Room',
                floor: '',
                guests: 1,
                roomCount: 1,
                checkIn: futureCheckIn,
                checkOut: futureCheckOut,
                paymentMethod: 'Cash at hotel',
                specialRequests: ''
            })
        });
        assert.equal(bookRes.status, 201);
        bookingRef = (await bookRes.json()).bookingReference;
        const [[bRow]] = await db.execute('SELECT id FROM agh_bookings WHERE booking_reference = ?', [bookingRef]);
        bookingId = Number(bRow.id);

        // 2. Payment event creates admin + customer notifications
        const payRes = await fetch(`${baseUrl}/api/admin/payments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: mgrCookie },
            body: JSON.stringify({
                targetType: 'booking',
                reference: bookingRef,
                paymentType: 'payment',
                method: 'Cash at hotel',
                amount: 1000,
                paidAt: today,
                notes: `P85-${suffix}`
            })
        });
        assert.equal(payRes.status, 201);
        const payJson = await payRes.json();
        paymentId = payJson.id;

        // 3. Restaurant order event + kitchen status transition
        const menuCatName = `P85Cat-${suffix}`;
        const [mcIns] = await db.execute('INSERT INTO agh_menu_categories (name, is_active) VALUES (?, TRUE)', [menuCatName]);
        menuCatId = Number(mcIns.insertId);
        const [miIns] = await db.execute(
            `INSERT INTO agh_menu_items (item_type, name, description, category, price, is_active, is_available, is_demo)
             VALUES ('food', ?, 'P85 test dish', ?, 250.00, TRUE, TRUE, TRUE)`,
            [`P85 Dish ${suffix}`, menuCatName]
        );
        menuItemId = Number(miIns.insertId);

        const orderRes = await fetch(`${baseUrl}/api/orders`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: custACookie },
            body: JSON.stringify({
                customerName: `Phase85 GuestA ${suffix}`,
                phone: '0911850001',
                serviceType: 'takeaway',
                items: [{ foodId: menuItemId, quantity: 1 }]
            })
        });
        assert.equal(orderRes.status, 201);
        orderNumber = (await orderRes.json()).orderNumber;
        const [[oRow]] = await db.execute('SELECT id FROM agh_restaurant_orders WHERE order_number = ?', [orderNumber]);
        orderId = Number(oRow.id);

        assert.equal((await fetch(`${baseUrl}/api/admin/orders/${orderNumber}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: kitCookie },
            body: JSON.stringify({ status: 'preparing' })
        })).status, 200);

        // 4. Low-stock inventory event triggers alert + single notification (no spam on 2nd stock-out while alert active)
        const [icIns] = await db.execute(
            'INSERT INTO agh_inventory_categories (name, description, is_active) VALUES (?, ?, TRUE)',
            [`P85 InvCat ${suffix}`, 'Phase 8.5']
        );
        catId = Number(icIns.insertId);
        const [itemIns] = await db.execute(
            `INSERT INTO agh_inventory_items
                (name, sku, category_id, unit_of_measure, quantity, minimum_stock, unit_cost, is_active, created_by)
             VALUES (?, ?, ?, 'pcs', 5.000, 3.000, 100.00, TRUE, ?)`,
            [`P85 Soap ${suffix}`, `P85-SKU-${suffix}`, catId, mgrUser]
        );
        invItemId = Number(itemIns.insertId);

        assert.equal((await fetch(`${baseUrl}/api/admin/inventory/stock-out`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: mgrCookie },
            body: JSON.stringify({
                itemId: invItemId, quantity: 3, transactionType: 'issue',
                department: 'Housekeeping', reason: 'Turnovers', idempotencyKey: crypto.randomUUID()
            })
        })).status, 201);
        assert.equal((await fetch(`${baseUrl}/api/admin/inventory/stock-out`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: mgrCookie },
            body: JSON.stringify({
                itemId: invItemId, quantity: 1, transactionType: 'issue',
                department: 'Housekeeping', reason: 'More turnovers', idempotencyKey: crypto.randomUUID()
            })
        })).status, 201);

        const [invNotifRows] = await db.execute(
            `SELECT id FROM agh_notifications
             WHERE recipient_scope = 'admin' AND category = 'inventory' AND reference_id = ?`,
            [String(invItemId)]
        );
        assert.equal(invNotifRows.length, 1);

        // 5. Verified-stay review submission + moderation + customer notification deduplication
        const [pbIns] = await db.execute(
            `INSERT INTO agh_bookings
                (booking_reference, customer_name, phone, email, room_type, assigned_floor,
                 guests, room_count, check_in, check_out, nights, nightly_rate, total_price,
                 payment_method, payment_status, status)
             VALUES (?, ?, '0911850001', ?, 'Standard Room', 'First Floor', 1, 1, ?, ?, 1, 2000, 2000, 'Cash at hotel', 'paid', 'checked_out')`,
            [`AGH-P85REV${suffix}`, `Phase85 GuestA ${suffix}`, `p85a.${suffix}@example.com`, pastCheckIn, pastCheckOut]
        );
        pastBookingId = Number(pbIns.insertId);
        await db.execute('INSERT INTO agh_customer_bookings (customer_id, booking_id) VALUES (?, ?)', [customerAId, pastBookingId]);

        const revRes = await fetch(`${baseUrl}/api/customer/reviews`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: custACookie },
            body: JSON.stringify({
                bookingId: pastBookingId,
                rating: 4, cleanlinessRating: 5, serviceRating: 4, foodRating: 4,
                reviewText: `Great stay P85 ${suffix} with clean linens.`
            })
        });
        assert.equal(revRes.status, 201);
        const filteredReviews = await (await fetch(
            `${baseUrl}/api/admin/reviews?status=pending&search=${encodeURIComponent(suffix)}`,
            { headers: { Cookie: mgrCookie } }
        )).json();
        assert.equal(filteredReviews.length, 1);
        reviewId = filteredReviews[0].id;

        // Moderate twice with identical reply -> single customer notification due to dedup_key
        for (let i = 0; i < 2; i++) {
            assert.equal((await fetch(`${baseUrl}/api/admin/reviews/${reviewId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Cookie: mgrCookie },
                body: JSON.stringify({ status: 'published', adminResponse: 'Thank you for your verified stay review!' })
            })).status, 200);
        }
        const [revNotifRows] = await db.execute(
            `SELECT id FROM agh_notifications
             WHERE recipient_scope = 'customer' AND customer_id = ? AND category = 'review' AND reference_id = ?`,
            [customerAId, String(reviewId)]
        );
        assert.equal(revNotifRows.length, 1);

        // 6. Verify strict privacy + RBAC + read-state persistence
        const custANotifs = await (await fetch(`${baseUrl}/api/customer/notifications`, {
            headers: { Cookie: custACookie }
        })).json();
        assert.ok(custANotifs.notifications.some(n => n.category === 'booking' && n.referenceId === bookingRef));
        assert.ok(custANotifs.notifications.some(n => n.category === 'payment' && n.referenceId === bookingRef));
        assert.ok(custANotifs.notifications.some(n => n.category === 'order' && n.referenceId === orderNumber));
        assert.ok(custANotifs.notifications.some(n => n.category === 'review' && n.referenceId === String(reviewId)));

        const custBNotifs = await (await fetch(`${baseUrl}/api/customer/notifications`, {
            headers: { Cookie: custBCookie }
        })).json();
        assert.equal(custBNotifs.notifications.length, 0);

        const targetNotifId = custANotifs.notifications[0].id;
        assert.equal((await fetch(`${baseUrl}/api/customer/notifications/${targetNotifId}/read`, {
            method: 'PATCH',
            headers: { Cookie: custBCookie }
        })).status, 403);

        // Kitchen sees order notification, NOT booking notification
        const kitNotifs = await (await fetch(`${baseUrl}/api/admin/notifications`, {
            headers: { Cookie: kitCookie }
        })).json();
        assert.ok(kitNotifs.notifications.some(n => n.category === 'order' && n.referenceId === orderNumber));
        assert.equal(kitNotifs.notifications.some(n => n.category === 'booking' && n.referenceId === bookingRef), false);

        const mgrNotifs = await (await fetch(`${baseUrl}/api/admin/notifications?category=booking`, {
            headers: { Cookie: mgrCookie }
        })).json();
        const bookingNotif = mgrNotifs.notifications.find(n => n.referenceId === bookingRef);
        assert.ok(bookingNotif);
        assert.equal((await fetch(`${baseUrl}/api/admin/notifications/${bookingNotif.id}/read`, {
            method: 'PATCH',
            headers: { Cookie: kitCookie }
        })).status, 403);

        assert.equal((await fetch(`${baseUrl}/api/customer/notifications/read-all`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: custACookie },
            body: JSON.stringify({})
        })).status, 200);
        const custAAfter = await (await fetch(`${baseUrl}/api/customer/notifications`, {
            headers: { Cookie: custACookie }
        })).json();
        assert.equal(custAAfter.unreadCount, 0);
    } finally {
        if (reviewId) await db.execute('DELETE FROM agh_reviews WHERE id = ?', [reviewId]);
        if (paymentId) await db.execute('DELETE FROM agh_payments WHERE id = ?', [paymentId]);
        if (orderId) {
            await db.execute('DELETE FROM agh_customer_orders WHERE order_id = ?', [orderId]);
            await db.execute('DELETE FROM agh_restaurant_order_items WHERE order_id = ?', [orderId]);
            await db.execute('DELETE FROM agh_restaurant_orders WHERE id = ?', [orderId]);
        }
        if (menuItemId) await db.execute('DELETE FROM agh_menu_items WHERE id = ?', [menuItemId]);
        if (menuCatId) await db.execute('DELETE FROM agh_menu_categories WHERE id = ?', [menuCatId]);
        if (invItemId) {
            await db.execute('DELETE FROM agh_notifications WHERE reference_type = ? AND reference_id = ?', ['inventory_item', String(invItemId)]);
            await db.execute('DELETE FROM agh_inventory_alerts WHERE item_id = ?', [invItemId]);
            await db.execute('DELETE FROM agh_inventory_transactions WHERE item_id = ?', [invItemId]);
            await db.execute('DELETE FROM agh_inventory_items WHERE id = ?', [invItemId]);
        }
        if (catId) await db.execute('DELETE FROM agh_inventory_categories WHERE id = ?', [catId]);
        if (bookingId) {
            await db.execute('DELETE FROM agh_customer_bookings WHERE booking_id = ?', [bookingId]);
            await db.execute('DELETE FROM agh_bookings WHERE id = ?', [bookingId]);
        }
        if (pastBookingId) {
            await db.execute('DELETE FROM agh_customer_bookings WHERE booking_id = ?', [pastBookingId]);
            await db.execute('DELETE FROM agh_bookings WHERE id = ?', [pastBookingId]);
        }
        if (bookingRef) await db.execute('DELETE FROM agh_notifications WHERE reference_id = ?', [bookingRef]);
        if (orderNumber) await db.execute('DELETE FROM agh_notifications WHERE reference_id = ?', [orderNumber]);
        if (reviewId) await db.execute('DELETE FROM agh_notifications WHERE reference_type = ? AND reference_id = ?', ['review', String(reviewId)]);
        if (customerAId) {
            await db.execute('DELETE FROM agh_notifications WHERE customer_id = ?', [customerAId]);
            await db.execute('DELETE FROM agh_customers WHERE id = ?', [customerAId]);
        }
        if (customerBId) await db.execute('DELETE FROM agh_customers WHERE id = ?', [customerBId]);
        await db.execute('DELETE FROM agh_audit_logs WHERE actor_username IN (?, ?)', [mgrUser, kitUser]);
    }
});

test('Stage 2.5 MySQL persistent sessions survive cache clears and revoke on logout or deactivation in live MySQL', async () => {
    const unique = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const email = `p25-session-${unique}@example.com`;
    let customerId = null;
    const tokenHashesToClean = [];

    try {
        const [migRows] = await db.execute(
            "SELECT version FROM agh_schema_migrations WHERE version = '20261231_012_persistent_sessions'"
        );
        assert.equal(migRows.length, 1);

        const mgrLogin = await fetch(`${baseUrl}/api/admin/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: process.env.ADMIN_USERNAME,
                password: process.env.ADMIN_PASSWORD
            })
        });
        assert.equal(mgrLogin.status, 200);
        const mgrSetCookie = mgrLogin.headers.get('set-cookie');
        assert.match(mgrSetCookie, /HttpOnly/i);
        assert.match(mgrSetCookie, /SameSite=Strict/i);
        const mgrCookie = mgrSetCookie.split(';')[0];
        const mgrToken = mgrCookie.split('=')[1];
        const mgrHash = hashSessionToken(mgrToken);
        tokenHashesToClean.push(mgrHash);

        const [adminDbRows] = await db.execute(
            "SELECT session_scope AS scope FROM agh_sessions WHERE token_hash = ?",
            [mgrHash]
        );
        assert.equal(adminDbRows.length, 1);
        assert.equal(adminDbRows[0].scope, 'admin');

        // Clear L1 cache to simulate Render container restart
        adminSessions.clear();
        const adminAfterClear = await fetch(`${baseUrl}/api/admin/session`, {
            headers: { Cookie: mgrCookie }
        });
        assert.equal((await adminAfterClear.json()).authenticated, true);

        const custReg = await fetch(`${baseUrl}/api/customer/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                fullName: 'Stage 25 Guest',
                email,
                phone: '+251 911 444 555',
                password: 'StrongSession25Pass!'
            })
        });
        assert.equal(custReg.status, 201);
        const custBody = await custReg.json();
        customerId = custBody.customer.id;
        const custCookie = custReg.headers.get('set-cookie').split(';')[0];
        const custToken = custCookie.split('=')[1];
        const custHash = hashSessionToken(custToken);
        tokenHashesToClean.push(custHash);

        customerSessions.clear();
        const custAfterClear = await fetch(`${baseUrl}/api/customer/session`, {
            headers: { Cookie: custCookie }
        });
        const custRecovered = await custAfterClear.json();
        assert.equal(custRecovered.authenticated, true);
        assert.equal(custRecovered.customer.email, email);

        // Manager deactivates customer -> must revoke persisted DB session even across cleared cache
        const deactRes = await fetch(`${baseUrl}/api/admin/customers/${customerId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: mgrCookie },
            body: JSON.stringify({ active: false })
        });
        assert.equal(deactRes.status, 200);
        const [postDeactDb] = await db.execute(
            'SELECT token_hash FROM agh_sessions WHERE token_hash = ?',
            [custHash]
        );
        assert.equal(postDeactDb.length, 0);
        assert.deepEqual(
            await (await fetch(`${baseUrl}/api/customer/session`, { headers: { Cookie: custCookie } })).json(),
            { authenticated: false }
        );

        const adminLogout = await fetch(`${baseUrl}/api/admin/logout`, {
            method: 'POST',
            headers: { Cookie: mgrCookie }
        });
        assert.equal(adminLogout.status, 200);
        const [postLogoutDb] = await db.execute(
            'SELECT token_hash FROM agh_sessions WHERE token_hash = ?',
            [mgrHash]
        );
        assert.equal(postLogoutDb.length, 0);
    } finally {
        for (const h of tokenHashesToClean) {
            await db.execute('DELETE FROM agh_sessions WHERE token_hash = ?', [h]);
        }
        if (customerId) {
            await db.execute('DELETE FROM agh_customers WHERE id = ?', [customerId]);
        }
        await db.execute('DELETE FROM agh_audit_logs WHERE target_type = ? AND target_id = ?', ['customer', String(customerId || '')]);
    }
});

test('Stage 2.7 staff role change revocation across L1 + MySQL and readPersistentSession outage recovery in live MySQL', async () => {
    const unique = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const staffUsername = `p27role.${unique}`;
    const staffPassword = `Stage27Role!${unique}`;
    let staffId = null;
    const tokenHashesToClean = [];
    const originalExecute = db.execute;
    const originalConsoleError = console.error;

    try {
        const mgrLogin = await fetch(`${baseUrl}/api/admin/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: process.env.ADMIN_USERNAME,
                password: process.env.ADMIN_PASSWORD
            })
        });
        assert.equal(mgrLogin.status, 200);
        const mgrCookie = mgrLogin.headers.get('set-cookie').split(';')[0];
        tokenHashesToClean.push(hashSessionToken(mgrCookie.split('=')[1]));

        const staffCreate = await fetch(`${baseUrl}/api/admin/staff`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: mgrCookie },
            body: JSON.stringify({
                username: staffUsername,
                fullName: 'Stage 27 Staff',
                role: 'reception',
                password: staffPassword
            })
        });
        assert.equal(staffCreate.status, 201);
        staffId = (await staffCreate.json()).id;
        createdStaffUsernames.push(staffUsername);

        const staffLogin1 = await fetch(`${baseUrl}/api/admin/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: staffUsername, password: staffPassword })
        });
        assert.equal(staffLogin1.status, 200);
        const oldCookie = staffLogin1.headers.get('set-cookie').split(';')[0];
        const oldHash = hashSessionToken(oldCookie.split('=')[1]);
        tokenHashesToClean.push(oldHash);

        // Verify reception access before role change, then clear L1 cache to test DB revocation path too
        assert.equal((await fetch(`${baseUrl}/api/admin/rooms`, { headers: { Cookie: oldCookie } })).status, 200);
        adminSessions.clear();

        const rolePatch = await fetch(`${baseUrl}/api/admin/staff/${staffId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: mgrCookie },
            body: JSON.stringify({ fullName: 'Stage 27 Staff', role: 'kitchen', active: true })
        });
        assert.equal(rolePatch.status, 200);

        const [remainingOldRows] = await db.execute(
            'SELECT token_hash FROM agh_sessions WHERE token_hash = ?',
            [oldHash]
        );
        assert.equal(remainingOldRows.length, 0);
        assert.equal((await fetch(`${baseUrl}/api/admin/rooms`, { headers: { Cookie: oldCookie } })).status, 401);

        const staffLogin2 = await fetch(`${baseUrl}/api/admin/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: staffUsername, password: staffPassword })
        });
        assert.equal(staffLogin2.status, 200);
        const newCookie = staffLogin2.headers.get('set-cookie').split(';')[0];
        tokenHashesToClean.push(hashSessionToken(newCookie.split('=')[1]));
        assert.equal((await staffLogin2.json()).user.role, 'kitchen');
        assert.equal((await fetch(`${baseUrl}/api/admin/menu`, { headers: { Cookie: newCookie } })).status, 200);
        assert.equal((await fetch(`${baseUrl}/api/admin/rooms`, { headers: { Cookie: newCookie } })).status, 403);

        // Controlled DB outage during readPersistentSession()
        adminSessions.clear();
        console.error = () => {};
        db.execute = async () => {
            const err = new Error('Simulated DB outage internal_host=mysql.internal');
            err.code = 'ECONNRESET';
            throw err;
        };
        const outageRes = await fetch(`${baseUrl}/api/admin/menu`, { headers: { Cookie: newCookie } });
        assert.equal(outageRes.status, 500);
        assert.doesNotMatch(await outageRes.text(), /mysql\.internal|ECONNRESET/);

        // Restore DB connection -> valid persisted session recovers cleanly
        db.execute = originalExecute;
        console.error = originalConsoleError;
        const recoveryRes = await fetch(`${baseUrl}/api/admin/menu`, { headers: { Cookie: newCookie } });
        assert.equal(recoveryRes.status, 200);
    } finally {
        db.execute = originalExecute;
        console.error = originalConsoleError;
        for (const h of tokenHashesToClean) {
            await db.execute('DELETE FROM agh_sessions WHERE token_hash = ?', [h]);
        }
    }
});
