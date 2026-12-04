const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const { after, before, test } = require('node:test');
const { app, createSchema, runMigrations, ensureColumn, db, adminSessions, customerSessions, chapaClient } = require('./server');

let server;
let baseUrl;

before(async () => {
    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
    await db.end();
});

async function postJson(path, body) {
    return fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
}

test('admin browser script parses successfully', () => {
    const script = fs.readFileSync(require.resolve('./admin.js'), 'utf8');
    assert.doesNotThrow(() => new vm.Script(script));
    const customerScript = fs.readFileSync(require.resolve('./index.js'), 'utf8');
    assert.doesNotThrow(() => new vm.Script(customerScript));
    const accountScript = fs.readFileSync(require.resolve('./account.js'), 'utf8');
    assert.doesNotThrow(() => new vm.Script(accountScript));
    const sandboxCheckScript = fs.readFileSync(require.resolve('./scripts/chapa-sandbox-check.js'), 'utf8');
    assert.doesNotThrow(() => new vm.Script(sandboxCheckScript));
});

test('unknown API routes return a JSON 404 instead of an HTML page', async () => {
    const response = await fetch(`${baseUrl}/api/not-a-route`);
    assert.equal(response.status, 404);
    assert.match(response.headers.get('content-type'), /application\/json/);
    assert.deepEqual(await response.json(), { error: 'API endpoint not found.' });
});

test('database schema initialization creates app tables in foreign-key order', async () => {
    const query = db.query;
    const statements = [];
    db.query = async statement => {
        statements.push(statement);
        return [{}, []];
    };
    try {
        await createSchema();
        assert.equal(statements.length, 18);
        assert.match(statements[0], /CREATE TABLE IF NOT EXISTS agh_room_types/);
        assert.match(statements[1], /CREATE TABLE IF NOT EXISTS agh_room_inventory/);
        assert.match(statements[2], /CREATE TABLE IF NOT EXISTS agh_bookings/);
        assert.match(statements[3], /CREATE TABLE IF NOT EXISTS agh_booking_cancellation_requests/);
        assert.match(statements[7], /CREATE TABLE IF NOT EXISTS agh_reviews/);
        assert.match(statements[8], /CREATE TABLE IF NOT EXISTS agh_staff/);
        assert.match(statements[9], /CREATE TABLE IF NOT EXISTS agh_rooms/);
        assert.match(statements[10], /CREATE TABLE IF NOT EXISTS agh_booking_room_assignments/);
        assert.match(statements[11], /CREATE TABLE IF NOT EXISTS agh_customers/);
        assert.match(statements[12], /CREATE TABLE IF NOT EXISTS agh_customer_bookings/);
        assert.match(statements[13], /CREATE TABLE IF NOT EXISTS agh_customer_orders/);
        assert.match(statements[14], /CREATE TABLE IF NOT EXISTS agh_payments/);
        assert.match(statements[15], /CREATE TABLE IF NOT EXISTS agh_expenses/);
        assert.match(statements[16], /CREATE TABLE IF NOT EXISTS agh_audit_logs/);
        assert.match(statements[17], /CREATE TABLE IF NOT EXISTS agh_payment_intents/);
        assert.ok(statements.every(statement => statement.includes('agh_')));
    } finally {
        db.query = query;
    }
});

test('booking availability rejects invalid dates without querying MySQL', async () => {
    const response = await fetch(`${baseUrl}/api/booking-availability?roomType=Suite&checkIn=2026-02-31&checkOut=2026-03-02&roomCount=1`);
    assert.equal(response.status, 400);
    assert.match(response.headers.get('content-type'), /application\/json/);
});

test('availability reports database inventory minus overlapping reservations', async () => {
    const execute = db.execute;
    db.execute = async (query, values) => {
        if (query.includes('SELECT nightly_rate')) return [[{ nightlyRate: 2400 }], []];
        if (query.includes('SELECT floor, total_units')) {
            return [[{ floor: 'Second Floor', totalUnits: 3 }], []];
        }
        if (query.includes('SELECT assigned_floor')) {
            assert.match(query, /'checked_in'/);
            return [[{ floor: 'Second Floor', bookedUnits: '1' }], []];
        }
        throw new Error(`Unexpected availability query: ${query}; ${values}`);
    };
    try {
        const checkIn = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
        const checkOut = new Date(Date.now() + 9 * 86400000).toISOString().slice(0, 10);
        const query = new URLSearchParams({
            roomType: 'Suite',
            checkIn,
            checkOut,
            roomCount: '2',
            floor: 'Second Floor'
        });
        const response = await fetch(`${baseUrl}/api/booking-availability?${query}`);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
            available: true,
            availableRooms: 2,
            nightlyRate: 2400,
            nights: 2
        });
    } finally {
        db.execute = execute;
    }
});

test('room catalog returns database-backed rates with numeric values', async () => {
    const execute = db.execute;
    db.execute = async () => [[{ roomType: 'Suite', nightlyRate: 2400, capacity: 2 }], []];
    try {
        const response = await fetch(`${baseUrl}/api/booking-rooms`);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), [
            { roomType: 'Suite', nightlyRate: 2400, capacity: 2 }
        ]);
    } finally {
        db.execute = execute;
    }
});

test('food and drinks APIs return the configured menu as JSON', async () => {
    const execute = db.execute;
    db.execute = async (query, values) => [[{
        id: values[0] === 'food' ? 1 : 2,
        name: values[0] === 'food' ? 'Breakfast' : 'Coffee',
        description: 'Prepared fresh',
        category: values[0] === 'food' ? 'Ethiopian Breakfast' : 'Hot Drinks',
        price: values[0] === 'food' ? 250 : 90,
        image: ''
    }], []];
    try {
        const [food, drinks] = await Promise.all([
            fetch(`${baseUrl}/api/food`),
            fetch(`${baseUrl}/api/drinks`)
        ]);
        assert.deepEqual(await food.json(), [{
            id: 1,
            name: 'Breakfast',
            description: 'Prepared fresh',
            category: 'Ethiopian Breakfast',
            price: 250,
            image: ''
        }]);
        assert.deepEqual(await drinks.json(), [{
            id: 2,
            name: 'Coffee',
            description: 'Prepared fresh',
            category: 'Hot Drinks',
            price: 90,
            image: ''
        }]);
    } finally {
        db.execute = execute;
    }
});

test('booking submissions validate customer and stay details', async () => {
    const response = await postJson('/api/bookings', {
        customerName: 'A',
        phone: '123',
        email: 'not-an-email',
        roomType: 'Unknown room',
        floor: '',
        guests: 1,
        roomCount: 1,
        checkIn: '2026-12-10',
        checkOut: '2026-12-11',
        paymentMethod: 'Cash at hotel',
        specialRequests: ''
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'Check the booking details and try again.' });
});

test('valid booking requests store an inventory hold and return the confirmation reference', async () => {
    const originalGetConnection = db.getConnection;
    let committed = false;
    const connection = {
        beginTransaction: async () => {},
        commit: async () => { committed = true; },
        rollback: async () => {},
        release: () => {},
        execute: async query => {
            if (query.includes('SELECT nightly_rate')) {
                return [[{ nightlyRate: 2400, capacity: 2 }], []];
            }
            if (query.includes('SELECT floor, total_units')) {
                return [[{ floor: 'Second Floor', totalUnits: 3 }], []];
            }
            if (query.includes('SELECT assigned_floor')) return [[], []];
            if (query.includes('INSERT INTO agh_bookings')) return [{ affectedRows: 1 }, []];
            throw new Error(`Unexpected booking query: ${query}`);
        }
    };
    db.getConnection = async () => connection;
    try {
        const checkIn = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
        const checkOut = new Date(Date.now() + 9 * 86400000).toISOString().slice(0, 10);
        const response = await postJson('/api/bookings', {
            customerName: 'Hotel Guest',
            phone: '+251 911 000 000',
            email: 'guest@example.com',
            roomType: 'Suite',
            floor: '',
            guests: 2,
            roomCount: 1,
            checkIn,
            checkOut,
            paymentMethod: 'Cash at hotel',
            specialRequests: ''
        });
        const result = await response.json();
        assert.equal(response.status, 201);
        assert.match(result.bookingReference, /^AGH-[A-F0-9]{10}$/);
        assert.equal(result.status, 'pending');
        assert.equal(result.floor, 'Second Floor');
        assert.equal(result.totalPrice, 4800);
        assert.equal(committed, true);
    } finally {
        db.getConnection = originalGetConnection;
    }
});

test('restaurant orders recalculate their total from active database prices', async () => {
    const originalGetConnection = db.getConnection;
    let committed = false;
    const connection = {
        beginTransaction: async () => {},
        commit: async () => { committed = true; },
        rollback: async () => {},
        release: () => {},
        execute: async query => {
            if (query.includes('SELECT id, name, price')) {
                return [[{ id: 21, name: 'Coffee', price: 90 }], []];
            }
            if (query.includes('INSERT INTO agh_restaurant_orders')) {
                return [{ insertId: 7 }, []];
            }
            if (query.includes('INSERT INTO agh_restaurant_order_items')) {
                return [{ affectedRows: 1 }, []];
            }
            throw new Error(`Unexpected restaurant query: ${query}`);
        }
    };
    db.getConnection = async () => connection;
    try {
        const response = await postJson('/api/orders', {
            customerName: 'Hotel Guest',
            phone: '+251 911 000 000',
            serviceType: 'takeaway',
            roomNumber: '',
            tableNumber: null,
            items: [{ foodId: 21, quantity: 2 }]
        });
        const result = await response.json();
        assert.equal(response.status, 201);
        assert.match(result.orderNumber, /^FOOD-[A-F0-9]{10}$/);
        assert.equal(result.totalPrice, 180);
        assert.equal(committed, true);
    } finally {
        db.getConnection = originalGetConnection;
    }
});

test('restaurant order status lookup requires the order phone and returns safe JSON', async () => {
    const execute = db.execute;
    db.execute = async (query, values) => {
        assert.match(query, /FROM agh_restaurant_orders WHERE order_number = \?/);
        assert.deepEqual(values, ['FOOD-0123456789']);
        return [[{
            orderNumber: 'FOOD-0123456789',
            phone: '+251 911 222 333',
            status: 'preparing',
            totalPrice: '780'
        }], []];
    };
    try {
        const response = await postJson('/api/orders/status', {
            orderNumber: 'food-0123456789',
            phone: '+251-911-222-333'
        });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
            orderNumber: 'FOOD-0123456789',
            status: 'preparing',
            totalPrice: 780
        });
        const mismatch = await postJson('/api/orders/status', {
            orderNumber: 'FOOD-0123456789',
            phone: '0911-000-000'
        });
        assert.equal(mismatch.status, 404);
    } finally {
        db.execute = execute;
    }
});

test('booking status lookup requires the matching phone number', async () => {
    const execute = db.execute;
    db.execute = async () => [[{
        bookingReference: 'AGH-0123456789',
        phone: '+251 911 000 000',
        roomType: 'Suite',
        checkIn: '2026-12-10',
        checkOut: '2026-12-12',
        nights: 2,
        totalPrice: 4800,
        status: 'pending',
        paymentStatus: 'pending'
    }], []];
    try {
        const response = await postJson('/api/bookings/status', {
            bookingReference: 'agh-0123456789',
            phone: '251911000000'
        });
        const result = await response.json();
        assert.equal(response.status, 200);
        assert.equal(result.bookingReference, 'AGH-0123456789');
        assert.equal(result.totalPrice, 4800);
        assert.equal(Object.prototype.hasOwnProperty.call(result, 'phone'), false);
    } finally {
        db.execute = execute;
    }
});

test('guests can request booking cancellation without releasing inventory', async () => {
    const originalGetConnection = db.getConnection;
    let committed = false;
    let inserted = false;
    const connection = {
        beginTransaction: async () => {},
        commit: async () => { committed = true; },
        rollback: async () => {},
        release: () => {},
        execute: async query => {
            if (query.includes('FROM agh_bookings WHERE booking_reference')) {
                return [[{
                    id: 8,
                    phone: '+251 911 000 000',
                    checkIn: '2099-12-10',
                    status: 'confirmed'
                }], []];
            }
            if (query.includes('FROM agh_booking_cancellation_requests')) return [[], []];
            if (query.includes('INSERT INTO agh_booking_cancellation_requests')) {
                inserted = true;
                return [{ insertId: 1 }, []];
            }
            throw new Error(`Unexpected cancellation query: ${query}`);
        }
    };
    db.getConnection = async () => connection;
    try {
        const response = await postJson('/api/bookings/cancellation-requests', {
            bookingReference: 'agh-0123456789',
            phone: '251911000000',
            reason: 'Travel plans changed'
        });
        assert.equal(response.status, 201);
        assert.deepEqual(await response.json(), { status: 'pending' });
        assert.equal(inserted, true);
        assert.equal(committed, true);
    } finally {
        db.getConnection = originalGetConnection;
    }
});

test('cancellation requests require the phone number on the reservation', async () => {
    const originalGetConnection = db.getConnection;
    let rolledBack = false;
    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => { rolledBack = true; },
        release: () => {},
        execute: async query => {
            if (query.includes('FROM agh_bookings WHERE booking_reference')) {
                return [[{
                    id: 8,
                    phone: '+251 911 000 000',
                    checkIn: '2099-12-10',
                    status: 'confirmed'
                }], []];
            }
            throw new Error(`Unexpected cancellation query: ${query}`);
        }
    };
    db.getConnection = async () => connection;
    try {
        const response = await postJson('/api/bookings/cancellation-requests', {
            bookingReference: 'AGH-0123456789',
            phone: '+251 922 000 000'
        });
        assert.equal(response.status, 404);
        assert.equal(rolledBack, true);
    } finally {
        db.getConnection = originalGetConnection;
    }
});

test('admin approval cancels the booking and closes its request atomically', async () => {
    const originalUsername = process.env.ADMIN_USERNAME;
    const originalPassword = process.env.ADMIN_PASSWORD;
    const originalGetConnection = db.getConnection;
    process.env.ADMIN_USERNAME = 'test-hotel-admin';
    process.env.ADMIN_PASSWORD = 'test-admin-password-12345';
    let committed = false;
    const writes = [];
    const connection = {
        beginTransaction: async () => {},
        commit: async () => { committed = true; },
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('FROM agh_booking_cancellation_requests WHERE id')) {
                return [[{ id: 4, bookingId: 8, status: 'pending' }], []];
            }
            if (query.includes('FROM agh_bookings WHERE id')) {
                return [[{ status: 'confirmed', checkIn: '2099-12-10' }], []];
            }
            if (query.includes('UPDATE agh_bookings SET status')) {
                writes.push(['booking', values]);
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('DELETE FROM agh_booking_room_assignments')) {
                writes.push(['release_rooms', values]);
                return [{ affectedRows: 0 }, []];
            }
            if (query.includes('UPDATE agh_booking_cancellation_requests')) {
                writes.push(['request', values]);
                return [{ affectedRows: 1 }, []];
            }
            throw new Error(`Unexpected cancellation approval query: ${query}`);
        }
    };
    db.getConnection = async () => connection;
    try {
        const login = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        const cookie = login.headers.get('set-cookie').split(';')[0];
        const response = await fetch(`${baseUrl}/api/admin/cancellation-requests/4`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ status: 'approved' })
        });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { saved: true });
        assert.deepEqual(writes, [
            ['booking', [8]],
            ['release_rooms', [8]],
            ['request', ['approved', 4]]
        ]);
        assert.equal(committed, true);
    } finally {
        db.getConnection = originalGetConnection;
        if (originalUsername === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalUsername;
        if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalPassword;
    }
});

test('reviews and restaurant orders reject invalid payloads with JSON errors', async () => {
    const review = await postJson('/api/reviews', { guestName: '', rating: 7, reviewText: 'short' });
    const order = await postJson('/api/orders', { customerName: 'Guest', items: [] });
    assert.equal(review.status, 400);
    assert.equal(order.status, 400);
    assert.match(review.headers.get('content-type'), /application\/json/);
    assert.match(order.headers.get('content-type'), /application\/json/);
});

test('review responses provide a valid JSON summary and moderation state', async () => {
    const execute = db.execute;
    db.execute = async query => {
        if (query.includes('COUNT(*) AS reviewCount')) {
            return [[{ reviewCount: 1, averageRating: 5 }], []];
        }
        if (query.includes('FROM agh_reviews WHERE status')) {
            return [[{
                guestName: 'Hotel Guest',
                rating: 5,
                reviewText: 'A very comfortable stay.',
                createdAt: '2026-12-01 10:00:00'
            }], []];
        }
        if (query.includes('INSERT INTO agh_reviews')) return [{ affectedRows: 1 }, []];
        throw new Error(`Unexpected review query: ${query}`);
    };
    try {
        const response = await fetch(`${baseUrl}/api/reviews`);
        const result = await response.json();
        assert.equal(response.status, 200);
        assert.equal(result.reviewCount, 1);
        assert.equal(result.averageRating, 5);
        assert.equal(result.reviews[0].rating, 5);

        const submitted = await postJson('/api/reviews', {
            guestName: 'Hotel Guest',
            rating: 5,
            reviewText: 'A very comfortable stay.'
        });
        assert.equal(submitted.status, 201);
        assert.deepEqual(await submitted.json(), { status: 'pending' });
    } finally {
        db.execute = execute;
    }
});

test('database failures still return JSON instead of an HTML error page', async () => {
    const execute = db.execute;
    const logError = console.error;
    db.execute = async () => {
        const error = new Error('Database connection unavailable.');
        error.code = 'ECONNREFUSED';
        throw error;
    };
    console.error = () => {};
    try {
        const response = await fetch(`${baseUrl}/api/reviews`);
        assert.equal(response.status, 500);
        assert.match(response.headers.get('content-type'), /application\/json/);
        assert.deepEqual(await response.json(), {
            error: 'The request could not be completed. Please try again later.'
        });
    } finally {
        db.execute = execute;
        console.error = logError;
    }
});

test('admin session check is safe when no session cookie exists', async () => {
    const response = await fetch(`${baseUrl}/api/admin/session`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { authenticated: false });
});

test('admin operations are protected by a session cookie', async () => {
    const response = await fetch(`${baseUrl}/api/admin/rooms`);
    assert.equal(response.status, 401);
    assert.match(response.headers.get('content-type'), /application\/json/);
});

test('admin check-in and check-out follow the booking lifecycle', async () => {
    const originalUsername = process.env.ADMIN_USERNAME;
    const originalPassword = process.env.ADMIN_PASSWORD;
    const originalGetConnection = db.getConnection;
    process.env.ADMIN_USERNAME = 'test-hotel-admin';
    process.env.ADMIN_PASSWORD = 'test-admin-password-12345';
    try {
        const login = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        const cookie = login.headers.get('set-cookie').split(';')[0];
        const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Africa/Addis_Ababa',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).formatToParts(new Date()).map(part => [part.type, part.value]));
        const checkIn = `${parts.year}-${parts.month}-${parts.day}`;
        const checkOut = new Date(Date.parse(`${checkIn}T00:00:00Z`) + 86400000)
            .toISOString().slice(0, 10);
        const booking = {
            id: 12,
            roomType: 'Suite',
            floor: 'Second Floor',
            roomCount: 1,
            status: 'confirmed',
            paymentStatus: 'pending',
            checkIn,
            checkOut
        };
        let writes = 0;
        const connection = {
            beginTransaction: async () => {},
            commit: async () => {},
            rollback: async () => {},
            release: () => {},
            execute: async (query, values) => {
                if (query.includes('FROM agh_bookings WHERE booking_reference = ?')) {
                    return [[{ ...booking }], []];
                }
                if (query.includes('FROM agh_booking_room_assignments WHERE booking_id = ?')) {
                    return [[], []];
                }
                if (query.includes('SELECT COUNT(*) AS unitCount FROM agh_rooms')) {
                    return [[{ unitCount: 0 }], []];
                }
                if (query.includes('UPDATE agh_bookings SET status')) {
                    writes += 1;
                    booking.status = values[0];
                    booking.paymentStatus = values[1];
                    return [{ affectedRows: 1 }, []];
                }
                throw new Error(`Unexpected booking lifecycle query: ${query}`);
            }
        };
        db.getConnection = async () => connection;
        const updateStatus = status => fetch(
            `${baseUrl}/api/admin/bookings/AGH-0123456789`,
            {
                method: 'PATCH',
                headers: { Cookie: cookie, 'Content-Type': 'application/json' },
                body: JSON.stringify({ status, paymentStatus: 'pending' })
            }
        );

        assert.equal((await updateStatus('checked_in')).status, 200);
        assert.equal((await updateStatus('checked_out')).status, 200);
        assert.equal((await updateStatus('confirmed')).status, 409);
        assert.equal(writes, 2);
    } finally {
        db.getConnection = originalGetConnection;
        if (originalUsername === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalUsername;
        if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalPassword;
    }
});

test('admin can sign in and manage hotel data through authenticated APIs', async () => {
    const originalUsername = process.env.ADMIN_USERNAME;
    const originalPassword = process.env.ADMIN_PASSWORD;
    const originalExecute = db.execute;
    const originalGetConnection = db.getConnection;
    process.env.ADMIN_USERNAME = 'test-hotel-admin';
    process.env.ADMIN_PASSWORD = 'test-admin-password-12345';
    try {
        const login = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        assert.equal(login.status, 200);
        const cookieHeader = login.headers.get('set-cookie');
        assert.match(cookieHeader, /HttpOnly/i);
        assert.match(cookieHeader, /SameSite=Strict/i);
        const cookie = cookieHeader.split(';')[0];

        db.execute = async query => {
            if (query.includes('SELECT room_type AS roomType')) {
                return [[{ roomType: 'Suite', nightlyRate: 2400, capacity: 2, active: 1 }], []];
            }
            if (query.includes('SELECT room_type AS roomType, floor')) {
                return [[{ roomType: 'Suite', floor: 'Second Floor', units: 3 }], []];
            }
            if (query.includes('INSERT INTO agh_menu_items')) return [{ insertId: 55 }, []];
            if (query.includes('UPDATE agh_menu_items')) return [{ affectedRows: 1 }, []];
            if (query.includes('SELECT status FROM agh_restaurant_orders')) return [[{ status: 'pending' }], []];
            if (query.includes('UPDATE agh_restaurant_orders')) return [{ affectedRows: 1 }, []];
            if (query.includes('UPDATE agh_reviews')) return [{ affectedRows: 1 }, []];
            throw new Error(`Unexpected admin query: ${query}`);
        };
        const bookingConnection = {
            beginTransaction: async () => {},
            commit: async () => {},
            rollback: async () => {},
            release: () => {},
            execute: async query => {
                if (query.includes('FROM agh_bookings WHERE booking_reference = ?')) {
                    return [[{
                        id: 12,
                        roomType: 'Suite',
                        floor: 'Second Floor',
                        roomCount: 1,
                        status: 'confirmed',
                        paymentStatus: 'pending',
                        checkIn: '2099-12-10',
                        checkOut: '2099-12-11'
                    }], []];
                }
                if (query.includes('FROM agh_booking_room_assignments WHERE booking_id = ?')) {
                    return [[], []];
                }
                if (query.includes('UPDATE agh_bookings')) return [{ affectedRows: 1 }, []];
                throw new Error(`Unexpected booking transaction query: ${query}`);
            }
        };
        db.getConnection = async () => bookingConnection;
        const authorized = (url, options) => fetch(`${baseUrl}${url}`, {
            ...options,
            headers: { ...(options && options.headers), Cookie: cookie }
        });

        const rooms = await authorized('/api/admin/rooms');
        assert.equal(rooms.status, 200);
        assert.equal((await rooms.json())[0].nightlyRate, 2400);

        const menu = await authorized('/api/admin/menu', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'drink',
                name: 'Coffee',
                description: 'Freshly brewed coffee',
                category: 'Hot Drinks',
                price: 90,
                image: ''
            })
        });
        assert.equal(menu.status, 201);
        assert.deepEqual(await menu.json(), { id: 55 });

        for (const [url, body] of [
            ['/api/admin/bookings/AGH-0123456789', { status: 'confirmed', paymentStatus: 'pending' }],
            ['/api/admin/menu/55', {
                type: 'drink', name: 'Coffee', description: 'Freshly brewed coffee',
                category: 'Hot Drinks', price: 100, image: '', active: true
            }],
            ['/api/admin/orders/FOOD-0123456789', { status: 'preparing' }],
            ['/api/admin/reviews/5', { status: 'published' }]
        ]) {
            const response = await authorized(url, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            assert.equal(response.status, 200, url);
        }

        let roomWrites = 0;
        const connection = {
            beginTransaction: async () => {},
            commit: async () => {},
            rollback: async () => {},
            release: () => {},
            execute: async query => {
                if (query.includes('SELECT room_type FROM')) return [[{ roomType: 'Suite' }], []];
                if (query.includes('SELECT assigned_floor')) return [[], []];
                if (query.includes('INSERT INTO agh_room_types') ||
                    query.includes('INSERT INTO agh_room_inventory')) {
                    roomWrites += 1;
                    return [{ affectedRows: 1 }, []];
                }
                throw new Error(`Unexpected room settings query: ${query}`);
            }
        };
        db.getConnection = async () => connection;
        const roomUpdate = await authorized('/api/admin/rooms', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                roomType: 'Suite',
                nightlyRate: 2500,
                capacity: 2,
                active: true,
                inventory: [
                    { floor: 'First Floor', units: 0 },
                    { floor: 'Second Floor', units: 3 },
                    { floor: 'Third Floor', units: 0 },
                    { floor: 'Fourth Floor', units: 0 }
                ]
            })
        });
        assert.equal(roomUpdate.status, 200);
        assert.equal(roomWrites, 5);
    } finally {
        db.execute = originalExecute;
        db.getConnection = originalGetConnection;
        if (originalUsername === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalUsername;
        if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalPassword;
    }
});

test('admin cannot reduce room capacity below an existing reservation', async () => {
    const originalUsername = process.env.ADMIN_USERNAME;
    const originalPassword = process.env.ADMIN_PASSWORD;
    const originalGetConnection = db.getConnection;
    process.env.ADMIN_USERNAME = 'test-hotel-admin';
    process.env.ADMIN_PASSWORD = 'test-admin-password-12345';
    let rolledBack = false;
    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => { rolledBack = true; },
        release: () => {},
        execute: async query => {
            if (query.includes('SELECT room_type FROM')) return [[{ roomType: 'Suite' }], []];
            if (query.includes('SELECT assigned_floor AS floor, guests')) {
                return [[{
                    floor: 'Second Floor',
                    guests: 3,
                    checkIn: '2026-12-10',
                    checkOut: '2026-12-12',
                    roomCount: 2
                }], []];
            }
            throw new Error(`Unexpected room settings query: ${query}`);
        }
    };
    db.getConnection = async () => connection;
    try {
        const login = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        const cookie = login.headers.get('set-cookie').split(';')[0];
        const response = await fetch(`${baseUrl}/api/admin/rooms`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({
                roomType: 'Suite',
                nightlyRate: 2500,
                capacity: 1,
                active: true,
                inventory: [
                    { floor: 'First Floor', units: 0 },
                    { floor: 'Second Floor', units: 3 },
                    { floor: 'Third Floor', units: 0 },
                    { floor: 'Fourth Floor', units: 0 }
                ]
            })
        });
        assert.equal(response.status, 409);
        assert.equal(rolledBack, true);
        assert.deepEqual(await response.json(), {
            error: 'Room capacity cannot be lower than an existing reservation.'
        });
    } finally {
        db.getConnection = originalGetConnection;
        if (originalUsername === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalUsername;
        if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalPassword;
    }
});

test('admin dashboard is served without exposing database configuration', async () => {
    const response = await fetch(`${baseUrl}/admin`);
    assert.equal(response.status, 200);
    const page = await response.text();
    assert.match(page, /Administrator Dashboard/);
    assert.doesNotMatch(page, /DB_PASSWORD|ADMIN_PASSWORD/);
});


test('staff accounts can sign in and endpoints enforce role permissions', async () => {
    const originalUsername = process.env.ADMIN_USERNAME;
    const originalPassword = process.env.ADMIN_PASSWORD;
    const originalExecute = db.execute;
    process.env.ADMIN_USERNAME = 'test-hotel-admin';
    process.env.ADMIN_PASSWORD = 'test-admin-password-12345';
    const createdStaff = [];
    db.execute = async (query, values) => {
        if (query.includes('SELECT id FROM agh_staff WHERE username')) {
            return [createdStaff.filter(member => member.username === values[0]), []];
        }
        if (query.includes('INSERT INTO agh_staff')) {
            const record = {
                id: createdStaff.length + 1,
                username: values[0],
                fullName: values[1],
                role: values[2],
                passwordHash: values[3],
                active: 1
            };
            createdStaff.push(record);
            return [{ insertId: record.id }, []];
        }
        if (query.includes('FROM agh_staff WHERE username = ? LIMIT 1')) {
            return [createdStaff.filter(member => member.username === values[0]), []];
        }
        if (query.includes('FROM agh_restaurant_orders')) return [[], []];
        if (query.includes('FROM agh_restaurant_order_items')) return [[], []];
        if (query.includes('FROM agh_bookings')) return [[], []];
        if (query.includes('FROM agh_booking_room_assignments')) return [[], []];
        throw new Error(`Unexpected staff RBAC query: ${query}`);
    };
    try {
        const managerLogin = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        assert.equal(managerLogin.status, 200);
        const managerBody = await managerLogin.json();
        assert.equal(managerBody.user.role, 'manager');
        const managerCookie = managerLogin.headers.get('set-cookie').split(';')[0];

        const createKitchen = await fetch(`${baseUrl}/api/admin/staff`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: managerCookie },
            body: JSON.stringify({
                username: 'chef.abebe',
                fullName: 'Abebe Chef',
                role: 'kitchen',
                password: 'kitchen-pass-12345'
            })
        });
        assert.equal(createKitchen.status, 201);

        const createHousekeeping = await fetch(`${baseUrl}/api/admin/staff`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: managerCookie },
            body: JSON.stringify({
                username: 'hk.chaltu',
                fullName: 'Chaltu Clean',
                role: 'housekeeping',
                password: 'housekeeping-pass-12345'
            })
        });
        assert.equal(createHousekeeping.status, 201);

        const kitchenLogin = await postJson('/api/admin/login', {
            username: 'chef.abebe',
            password: 'kitchen-pass-12345'
        });
        assert.equal(kitchenLogin.status, 200);
        assert.equal((await kitchenLogin.json()).user.role, 'kitchen');
        const kitchenCookie = kitchenLogin.headers.get('set-cookie').split(';')[0];

        assert.equal((await fetch(`${baseUrl}/api/admin/orders`, {
            headers: { Cookie: kitchenCookie }
        })).status, 200);
        assert.equal((await fetch(`${baseUrl}/api/admin/bookings`, {
            headers: { Cookie: kitchenCookie }
        })).status, 403);
        assert.equal((await fetch(`${baseUrl}/api/admin/staff`, {
            headers: { Cookie: kitchenCookie }
        })).status, 403);

        const hkLogin = await postJson('/api/admin/login', {
            username: 'hk.chaltu',
            password: 'housekeeping-pass-12345'
        });
        assert.equal(hkLogin.status, 200);
        const hkCookie = hkLogin.headers.get('set-cookie').split(';')[0];
        assert.equal((await fetch(`${baseUrl}/api/admin/bookings`, {
            headers: { Cookie: hkCookie }
        })).status, 403);
    } finally {
        db.execute = originalExecute;
        if (originalUsername === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalUsername;
        if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalPassword;
    }
});

test('adding a room unit syncs floor inventory automatically', async () => {
    const originalUsername = process.env.ADMIN_USERNAME;
    const originalPassword = process.env.ADMIN_PASSWORD;
    const originalGetConnection = db.getConnection;
    process.env.ADMIN_USERNAME = 'test-hotel-admin';
    process.env.ADMIN_PASSWORD = 'test-admin-password-12345';
    const syncedFloors = [];
    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('SELECT room_type FROM agh_room_types')) return [[{ room_type: 'Suite' }], []];
            if (query.includes('SELECT id FROM agh_rooms WHERE room_number')) return [[], []];
            if (query.includes('INSERT INTO agh_rooms')) return [{ insertId: 10 }, []];
            if (query.includes('FROM agh_rooms') && query.includes('GROUP BY floor')) {
                return [[{ floor: 'Second Floor', units: 2 }], []];
            }
            if (query.includes('FROM agh_bookings') && query.includes('check_out > ?')) return [[], []];
            if (query.includes('INSERT INTO agh_room_inventory')) {
                syncedFloors.push([values[1], values[2]]);
                return [{ affectedRows: 1 }, []];
            }
            throw new Error(`Unexpected room unit query: ${query}`);
        }
    };
    db.getConnection = async () => connection;
    try {
        const login = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        const cookie = login.headers.get('set-cookie').split(';')[0];
        const response = await fetch(`${baseUrl}/api/admin/room-units`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({
                roomNumber: '201',
                roomType: 'Suite',
                floor: 'Second Floor',
                housekeepingStatus: 'clean',
                active: true
            })
        });
        assert.equal(response.status, 201);
        assert.deepEqual(await response.json(), { id: 10 });
        assert.deepEqual(syncedFloors, [
            ['First Floor', 0],
            ['Second Floor', 2],
            ['Third Floor', 0],
            ['Fourth Floor', 0]
        ]);
    } finally {
        db.getConnection = originalGetConnection;
        if (originalUsername === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalUsername;
        if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalPassword;
    }
});

test('room assignment requires clean rooms on check-in and marks rooms dirty on check-out', async () => {
    const originalUsername = process.env.ADMIN_USERNAME;
    const originalPassword = process.env.ADMIN_PASSWORD;
    const originalGetConnection = db.getConnection;
    process.env.ADMIN_USERNAME = 'test-hotel-admin';
    process.env.ADMIN_PASSWORD = 'test-admin-password-12345';
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date()).map(part => [part.type, part.value]));
    const checkIn = `${parts.year}-${parts.month}-${parts.day}`;
    const checkOut = new Date(Date.parse(`${checkIn}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

    const booking = {
        id: 25,
        roomType: 'Suite',
        floor: 'Second Floor',
        roomCount: 1,
        status: 'confirmed',
        paymentStatus: 'pending',
        checkIn,
        checkOut
    };
    const room = {
        id: 7,
        roomNumber: '201',
        roomType: 'Suite',
        floor: 'Second Floor',
        housekeepingStatus: 'dirty',
        active: 1
    };
    let assigned = false;
    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('FROM agh_bookings WHERE booking_reference = ?')) return [[{ ...booking }], []];
            if (query.includes('FROM agh_booking_room_assignments WHERE booking_id = ?')) {
                return [assigned ? [{ roomId: room.id, roomNumber: room.roomNumber }] : [], []];
            }
            if (query.includes('FROM agh_rooms WHERE room_number IN')) return [[{ ...room }], []];
            if (query.includes('FROM agh_booking_room_assignments a')) return [[], []];
            if (query.includes('DELETE FROM agh_booking_room_assignments')) {
                assigned = false;
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('INSERT INTO agh_booking_room_assignments')) {
                assigned = true;
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('FROM agh_rooms WHERE id IN')) return [[{ ...room }], []];
            if (query.includes('UPDATE agh_bookings SET status')) {
                booking.status = values[0];
                booking.paymentStatus = values[1];
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes("UPDATE agh_rooms SET housekeeping_status = 'dirty'")) {
                room.housekeepingStatus = 'dirty';
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('FROM agh_housekeeping_tasks')) return [[], []];
            if (query.includes('INSERT INTO agh_housekeeping_tasks')) return [{ insertId: 1 }, []];
            if (query.includes('INSERT INTO agh_housekeeping_logs')) return [{ insertId: 1 }, []];
            throw new Error(`Unexpected room assignment query: ${query}`);
        }
    };
    db.getConnection = async () => connection;
    try {
        const login = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        const cookie = login.headers.get('set-cookie').split(';')[0];

        const dirtyCheckIn = await fetch(`${baseUrl}/api/admin/bookings/AGH-1234567890`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ status: 'checked_in', paymentStatus: 'pending', roomNumbers: ['201'] })
        });
        assert.equal(dirtyCheckIn.status, 409);

        room.housekeepingStatus = 'clean';
        const cleanCheckIn = await fetch(`${baseUrl}/api/admin/bookings/AGH-1234567890`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ status: 'checked_in', paymentStatus: 'paid', roomNumbers: ['201'] })
        });
        assert.equal(cleanCheckIn.status, 200);
        assert.equal(assigned, true);

        const checkOutResp = await fetch(`${baseUrl}/api/admin/bookings/AGH-1234567890`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ status: 'checked_out', paymentStatus: 'paid' })
        });
        assert.equal(checkOutResp.status, 200);
        assert.equal(room.housekeepingStatus, 'dirty');
    } finally {
        db.getConnection = originalGetConnection;
        if (originalUsername === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalUsername;
        if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalPassword;
    }
});

test('housekeeping blocks maintenance on occupied rooms', async () => {
    const originalUsername = process.env.ADMIN_USERNAME;
    const originalPassword = process.env.ADMIN_PASSWORD;
    const originalGetConnection = db.getConnection;
    process.env.ADMIN_USERNAME = 'test-hotel-admin';
    process.env.ADMIN_PASSWORD = 'test-admin-password-12345';
    let rolledBack = false;
    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => { rolledBack = true; },
        release: () => {},
        execute: async query => {
            if (query.includes('FROM agh_rooms WHERE id = ?')) {
                return [[{
                    id: 7,
                    roomNumber: '201',
                    roomType: 'Suite',
                    notes: '',
                    assignedTo: ''
                }], []];
            }
            if (query.includes("b.status = 'checked_in'")) {
                return [[{ bookingReference: 'AGH-1234567890' }], []];
            }
            throw new Error(`Unexpected housekeeping query: ${query}`);
        }
    };
    db.getConnection = async () => connection;
    try {
        const login = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        const cookie = login.headers.get('set-cookie').split(';')[0];
        const response = await fetch(`${baseUrl}/api/admin/housekeeping/7`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ housekeepingStatus: 'maintenance', notes: 'AC repair' })
        });
        assert.equal(response.status, 409);
        assert.equal(rolledBack, true);
    } finally {
        db.getConnection = originalGetConnection;
        if (originalUsername === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalUsername;
        if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalPassword;
    }
});


test('customer portal endpoints require authentication and account page renders safely', async () => {
    const session = await fetch(`${baseUrl}/api/customer/session`);
    assert.equal(session.status, 200);
    assert.deepEqual(await session.json(), { authenticated: false });

    const unauthBookings = await fetch(`${baseUrl}/api/customer/bookings`);
    assert.equal(unauthBookings.status, 401);
    assert.match(unauthBookings.headers.get('content-type'), /application\/json/);

    const page = await fetch(`${baseUrl}/account`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Customer Account/);
    assert.doesNotMatch(html, /DB_PASSWORD|ADMIN_PASSWORD/);
});

test('customers can register, log in, update profile and password, and access bookings and orders', async () => {
    const originalExecute = db.execute;
    const originalGetConnection = db.getConnection;
    const customers = [];
    let linkedBooking = false;
    let linkedOrder = false;
    let cancellationCreated = false;

    db.execute = async (query, values) => {
        if (query.includes('SELECT id FROM agh_customers WHERE LOWER(email)')) {
            return [customers.filter(customer => customer.email === values[0]), []];
        }
        if (query.includes('INSERT INTO agh_customers')) {
            const record = {
                id: customers.length + 1,
                fullName: values[0],
                email: values[1],
                phone: values[2],
                passwordHash: values[3],
                active: 1
            };
            customers.push(record);
            return [{ insertId: record.id }, []];
        }
        if (query.includes('FROM agh_customers WHERE LOWER(email)')) {
            return [customers.filter(customer => customer.email === values[0]), []];
        }
        if (query.includes('UPDATE agh_customers SET full_name')) {
            const record = customers.find(customer => customer.id === values[2]);
            if (record) {
                record.fullName = values[0];
                record.phone = values[1];
            }
            return [{ affectedRows: record ? 1 : 0 }, []];
        }
        if (query.includes('SELECT password_hash AS passwordHash FROM agh_customers')) {
            const record = customers.find(customer => customer.id === values[0]);
            return [record ? [{ passwordHash: record.passwordHash }] : [], []];
        }
        if (query.includes('UPDATE agh_customers SET password_hash')) {
            const record = customers.find(customer => customer.id === values[1]);
            if (record) record.passwordHash = values[0];
            return [{ affectedRows: record ? 1 : 0 }, []];
        }
        if (query.includes('FROM agh_bookings b') && query.includes('agh_customer_bookings')) {
            return [[{
                id: 50,
                bookingReference: 'AGH-CUST000001',
                roomType: 'Suite',
                floor: 'Second Floor',
                guests: 2,
                roomCount: 1,
                checkIn: '2099-12-10',
                checkOut: '2099-12-12',
                nights: 2,
                nightlyRate: 2400,
                totalPrice: 4800,
                paymentMethod: 'Telebirr',
                paymentStatus: 'pending',
                status: 'confirmed',
                specialRequests: '',
                createdAt: '2026-12-03 10:00:00',
                cancellationStatus: null
            }], []];
        }
        if (query.includes('FROM agh_booking_room_assignments') && query.includes('booking_id IN')) {
            return [[{ bookingId: 50, roomNumber: '201' }], []];
        }
        if (query.includes('FROM agh_restaurant_orders o') && query.includes('agh_customer_orders')) {
            return [[{
                id: 77,
                orderNumber: 'FOOD-CUST000001',
                serviceType: 'room-service',
                roomNumber: '201',
                tableNumber: null,
                totalPrice: 350,
                status: 'preparing',
                createdAt: '2026-12-03 11:00:00'
            }], []];
        }
        if (query.includes('FROM agh_restaurant_order_items') && query.includes('order_id IN')) {
            return [[{ orderId: 77, name: 'Doro Wat', unitPrice: 350, quantity: 1 }], []];
        }
        throw new Error(`Unexpected customer portal query: ${query}`);
    };

    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async query => {
            if (query.includes('SELECT nightly_rate')) return [[{ nightlyRate: 2400, capacity: 2 }], []];
            if (query.includes('SELECT floor, total_units')) return [[{ floor: 'Second Floor', totalUnits: 3 }], []];
            if (query.includes('SELECT assigned_floor')) return [[], []];
            if (query.includes('INSERT INTO agh_bookings')) return [{ insertId: 50 }, []];
            if (query.includes('INSERT IGNORE INTO agh_customer_bookings')) {
                linkedBooking = true;
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('SELECT id, name, price FROM agh_menu_items')) {
                return [[{ id: 12, name: 'Doro Wat', price: 350 }], []];
            }
            if (query.includes('INSERT INTO agh_restaurant_orders')) return [{ insertId: 77 }, []];
            if (query.includes('INSERT INTO agh_restaurant_order_items')) return [{ affectedRows: 1 }, []];
            if (query.includes('INSERT IGNORE INTO agh_customer_orders')) {
                linkedOrder = true;
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('FROM agh_bookings b') && query.includes('FOR UPDATE')) {
                return [[{ id: 50, checkIn: '2099-12-10', status: 'confirmed' }], []];
            }
            if (query.includes('FROM agh_booking_cancellation_requests')) return [[], []];
            if (query.includes('INSERT INTO agh_booking_cancellation_requests')) {
                cancellationCreated = true;
                return [{ insertId: 1 }, []];
            }
            throw new Error(`Unexpected customer transaction query: ${query}`);
        }
    };
    db.getConnection = async () => connection;

    try {
        const register = await postJson('/api/customer/register', {
            fullName: 'Bonsa Tadesse',
            email: 'Bonsa@Example.com',
            phone: '+251 911 234 567',
            password: 'guest-password-123'
        });
        assert.equal(register.status, 201);
        const regBody = await register.json();
        assert.equal(regBody.authenticated, true);
        assert.equal(regBody.customer.email, 'bonsa@example.com');
        const cookie = register.headers.get('set-cookie').split(';')[0];

        const duplicate = await postJson('/api/customer/register', {
            fullName: 'Bonsa Duplicate',
            email: 'bonsa@example.com',
            phone: '+251 911 234 567',
            password: 'guest-password-123'
        });
        assert.equal(duplicate.status, 409);

        const checkIn = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
        const checkOut = new Date(Date.now() + 9 * 86400000).toISOString().slice(0, 10);
        const booked = await fetch(`${baseUrl}/api/bookings`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({
                customerName: 'Bonsa Tadesse',
                phone: '+251 911 234 567',
                email: 'bonsa@example.com',
                roomType: 'Suite',
                floor: '',
                guests: 2,
                roomCount: 1,
                checkIn,
                checkOut,
                paymentMethod: 'Telebirr',
                specialRequests: ''
            })
        });
        assert.equal(booked.status, 201);
        assert.equal(linkedBooking, true);

        const ordered = await fetch(`${baseUrl}/api/orders`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({
                customerName: 'Bonsa Tadesse',
                phone: '+251 911 234 567',
                serviceType: 'room-service',
                roomNumber: '201',
                tableNumber: null,
                items: [{ foodId: 12, quantity: 1 }]
            })
        });
        assert.equal(ordered.status, 201);
        assert.equal(linkedOrder, true);

        const bookings = await fetch(`${baseUrl}/api/customer/bookings`, {
            headers: { Cookie: cookie }
        });
        assert.equal(bookings.status, 200);
        const bookingList = await bookings.json();
        assert.equal(bookingList[0].bookingReference, 'AGH-CUST000001');
        assert.deepEqual(bookingList[0].assignedRooms, ['201']);

        const orders = await fetch(`${baseUrl}/api/customer/orders`, {
            headers: { Cookie: cookie }
        });
        assert.equal(orders.status, 200);
        const orderList = await orders.json();
        assert.equal(orderList[0].orderNumber, 'FOOD-CUST000001');
        assert.equal(orderList[0].items[0].name, 'Doro Wat');

        const cancelResp = await fetch(`${baseUrl}/api/customer/bookings/AGH-CUST000001/cancel`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ reason: 'Flight delayed' })
        });
        assert.equal(cancelResp.status, 201);
        assert.equal(cancellationCreated, true);

        const profileResp = await fetch(`${baseUrl}/api/customer/profile`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ fullName: 'Bonsa T. Updated', phone: '+251 922 333 444' })
        });
        assert.equal(profileResp.status, 200);
        assert.equal((await profileResp.json()).customer.fullName, 'Bonsa T. Updated');

        const pwResp = await fetch(`${baseUrl}/api/customer/password`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ currentPassword: 'guest-password-123', newPassword: 'new-password-456' })
        });
        assert.equal(pwResp.status, 200);

        const reLogin = await postJson('/api/customer/login', {
            email: 'bonsa@example.com',
            password: 'new-password-456'
        });
        assert.equal(reLogin.status, 200);
        assert.equal((await reLogin.json()).customer.fullName, 'Bonsa T. Updated');
    } finally {
        db.execute = originalExecute;
        db.getConnection = originalGetConnection;
    }
});


test('expired sessions are rejected and logout invalidates session cookies', async () => {
    const originalUsername = process.env.ADMIN_USERNAME;
    const originalPassword = process.env.ADMIN_PASSWORD;
    const originalExecute = db.execute;
    process.env.ADMIN_USERNAME = 'test-hotel-admin';
    process.env.ADMIN_PASSWORD = 'test-admin-password-12345';
    try {
        const adminLogin = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        assert.equal(adminLogin.status, 200);
        const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];
        const adminToken = adminCookie.split('=')[1];

        adminSessions.get(adminToken).expiresAt = Date.now() - 1000;
        const expiredSessionCheck = await fetch(`${baseUrl}/api/admin/session`, {
            headers: { Cookie: adminCookie }
        });
        assert.deepEqual(await expiredSessionCheck.json(), { authenticated: false });
        assert.equal(adminSessions.has(adminToken), false);
        assert.equal((await fetch(`${baseUrl}/api/admin/rooms`, {
            headers: { Cookie: adminCookie }
        })).status, 401);

        const freshAdminLogin = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        const freshAdminCookie = freshAdminLogin.headers.get('set-cookie').split(';')[0];
        const adminLogout = await fetch(`${baseUrl}/api/admin/logout`, {
            method: 'POST',
            headers: { Cookie: freshAdminCookie }
        });
        assert.equal(adminLogout.status, 200);
        assert.match(adminLogout.headers.get('set-cookie'), /Expires=Thu, 01 Jan 1970/i);
        assert.equal((await fetch(`${baseUrl}/api/admin/rooms`, {
            headers: { Cookie: freshAdminCookie }
        })).status, 401);

        const customers = [];
        db.execute = async (query, values) => {
            if (query.includes('SELECT id FROM agh_customers')) return [[], []];
            if (query.includes('INSERT INTO agh_customers')) {
                const record = {
                    id: 91,
                    fullName: values[0],
                    email: values[1],
                    phone: values[2],
                    passwordHash: values[3],
                    active: 1
                };
                customers.push(record);
                return [{ insertId: record.id }, []];
            }
            throw new Error(`Unexpected logout test query: ${query}`);
        };
        const custReg = await postJson('/api/customer/register', {
            fullName: 'Session Guest',
            email: 'session@example.com',
            phone: '+251 911 555 666',
            password: 'guest-password-123'
        });
        const custCookie = custReg.headers.get('set-cookie').split(';')[0];
        const custToken = custCookie.split('=')[1];

        customerSessions.get(custToken).expiresAt = Date.now() - 1000;
        const expiredCustCheck = await fetch(`${baseUrl}/api/customer/session`, {
            headers: { Cookie: custCookie }
        });
        assert.deepEqual(await expiredCustCheck.json(), { authenticated: false });
        assert.equal(customerSessions.has(custToken), false);
        assert.equal((await fetch(`${baseUrl}/api/customer/bookings`, {
            headers: { Cookie: custCookie }
        })).status, 401);
    } finally {
        db.execute = originalExecute;
        if (originalUsername === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalUsername;
        if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalPassword;
    }
});

test('production cookies include HttpOnly, SameSite=Strict, Path=/, and Secure flags', async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalUsername = process.env.ADMIN_USERNAME;
    const originalPassword = process.env.ADMIN_PASSWORD;
    const originalExecute = db.execute;
    process.env.NODE_ENV = 'production';
    process.env.ADMIN_USERNAME = 'test-hotel-admin';
    process.env.ADMIN_PASSWORD = 'test-admin-password-12345';
    db.execute = async (query, values) => {
        if (query.includes('SELECT id FROM agh_customers')) return [[], []];
        if (query.includes('INSERT INTO agh_customers')) return [{ insertId: 101 }, []];
        throw new Error(`Unexpected prod cookie query: ${query}`);
    };
    try {
        const adminLogin = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        const adminSetCookie = adminLogin.headers.get('set-cookie');
        assert.match(adminSetCookie, /HttpOnly/i);
        assert.match(adminSetCookie, /SameSite=Strict/i);
        assert.match(adminSetCookie, /Path=\//i);
        assert.match(adminSetCookie, /;\s*Secure/i);

        const custReg = await postJson('/api/customer/register', {
            fullName: 'Prod Cookie Guest',
            email: 'prodcookie@example.com',
            phone: '+251 911 111 222',
            password: 'guest-password-123'
        });
        const custSetCookie = custReg.headers.get('set-cookie');
        assert.match(custSetCookie, /HttpOnly/i);
        assert.match(custSetCookie, /SameSite=Strict/i);
        assert.match(custSetCookie, /Path=\//i);
        assert.match(custSetCookie, /;\s*Secure/i);
    } finally {
        db.execute = originalExecute;
        if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = originalNodeEnv;
        if (originalUsername === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalUsername;
        if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalPassword;
    }
});

test('passwords use salted scrypt hashes and password change invalidates other customer sessions', async () => {
    const originalExecute = db.execute;
    const customers = [];
    db.execute = async (query, values) => {
        if (query.includes('SELECT id FROM agh_customers')) {
            return [customers.filter(c => c.email === values[0]), []];
        }
        if (query.includes('INSERT INTO agh_customers')) {
            const record = {
                id: 55,
                fullName: values[0],
                email: values[1],
                phone: values[2],
                passwordHash: values[3],
                active: 1
            };
            customers.push(record);
            return [{ insertId: record.id }, []];
        }
        if (query.includes('FROM agh_customers WHERE LOWER(email)')) {
            return [customers.filter(c => c.email === values[0]), []];
        }
        if (query.includes('SELECT password_hash AS passwordHash FROM agh_customers')) {
            const record = customers.find(c => c.id === values[0]);
            return [record ? [{ passwordHash: record.passwordHash }] : [], []];
        }
        if (query.includes('UPDATE agh_customers SET password_hash')) {
            const record = customers.find(c => c.id === values[1]);
            if (record) record.passwordHash = values[0];
            return [{ affectedRows: 1 }, []];
        }
        if (query.includes('FROM agh_bookings b')) return [[], []];
        throw new Error(`Unexpected password test query: ${query}`);
    };
    try {
        const reg = await postJson('/api/customer/register', {
            fullName: 'Hash Test Guest',
            email: 'hash@example.com',
            phone: '+251 911 222 444',
            password: 'initial-password-123'
        });
        assert.equal(reg.status, 201);
        assert.match(customers[0].passwordHash, /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/);
        assert.notEqual(customers[0].passwordHash, 'initial-password-123');
        const firstCookie = reg.headers.get('set-cookie').split(';')[0];

        const secondLogin = await postJson('/api/customer/login', {
            email: 'hash@example.com',
            password: 'initial-password-123'
        });
        assert.equal(secondLogin.status, 200);
        const secondCookie = secondLogin.headers.get('set-cookie').split(';')[0];

        const wrongChange = await fetch(`${baseUrl}/api/customer/password`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: secondCookie },
            body: JSON.stringify({ currentPassword: 'wrong-password', newPassword: 'updated-password-456' })
        });
        assert.equal(wrongChange.status, 401);

        const okChange = await fetch(`${baseUrl}/api/customer/password`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: secondCookie },
            body: JSON.stringify({ currentPassword: 'initial-password-123', newPassword: 'updated-password-456' })
        });
        assert.equal(okChange.status, 200);
        const rotatedCookie = okChange.headers.get('set-cookie').split(';')[0];
        assert.notEqual(rotatedCookie, secondCookie);

        assert.equal((await fetch(`${baseUrl}/api/customer/bookings`, {
            headers: { Cookie: firstCookie }
        })).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/customer/bookings`, {
            headers: { Cookie: secondCookie }
        })).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/customer/bookings`, {
            headers: { Cookie: rotatedCookie }
        })).status, 200);
    } finally {
        db.execute = originalExecute;
    }
});

test('customers cannot view or cancel another customer booking', async () => {
    const originalExecute = db.execute;
    const originalGetConnection = db.getConnection;
    const customers = [
        { id: 1, fullName: 'Alice', email: 'alice@example.com', phone: '+251911000001' },
        { id: 2, fullName: 'Bob', email: 'bob@example.com', phone: '+251911000002' }
    ];
    const bookings = [
        {
            id: 301,
            bookingReference: 'AGH-ALICE00001',
            email: 'alice@example.com',
            ownerCustomerId: 1,
            roomType: 'Suite',
            floor: 'Second Floor',
            guests: 2,
            roomCount: 1,
            checkIn: '2099-12-10',
            checkOut: '2099-12-12',
            nights: 2,
            nightlyRate: 2400,
            totalPrice: 4800,
            paymentMethod: 'Telebirr',
            paymentStatus: 'pending',
            status: 'confirmed',
            specialRequests: '',
            createdAt: '2026-12-03 10:00:00',
            cancellationStatus: null
        }
    ];
    db.execute = async (query, values) => {
        if (query.includes('FROM agh_bookings b') && query.includes('agh_customer_bookings')) {
            const customerId = values[0];
            const customerEmail = values[1];
            const visible = bookings.filter(b =>
                b.ownerCustomerId === customerId ||
                (b.email.toLowerCase() === customerEmail && b.ownerCustomerId === null)
            );
            return [visible, []];
        }
        if (query.includes('FROM agh_booking_room_assignments')) return [[], []];
        throw new Error(`Unexpected isolation query: ${query}`);
    };
    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('FROM agh_bookings b') && query.includes('FOR UPDATE')) {
                const [customerId, ref, customerEmail] = values;
                const matched = bookings.filter(b =>
                    b.bookingReference === ref &&
                    (b.ownerCustomerId === customerId ||
                        (b.email.toLowerCase() === customerEmail && b.ownerCustomerId === null))
                );
                return [matched, []];
            }
            throw new Error(`Unexpected isolation tx query: ${query}`);
        }
    };
    db.getConnection = async () => connection;
    try {
        const aliceToken = 'alice-isolation-token';
        const bobToken = 'bob-isolation-token';
        customerSessions.set(aliceToken, { expiresAt: Date.now() + 60000, customer: customers[0] });
        customerSessions.set(bobToken, { expiresAt: Date.now() + 60000, customer: customers[1] });

        const bobBookings = await fetch(`${baseUrl}/api/customer/bookings`, {
            headers: { Cookie: `agh_customer_session=${bobToken}` }
        });
        assert.equal(bobBookings.status, 200);
        assert.deepEqual(await bobBookings.json(), []);

        const bobCancelAlice = await fetch(`${baseUrl}/api/customer/bookings/AGH-ALICE00001/cancel`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: `agh_customer_session=${bobToken}` },
            body: JSON.stringify({ reason: 'Unauthorized attempt' })
        });
        assert.equal(bobCancelAlice.status, 404);

        const aliceBookings = await fetch(`${baseUrl}/api/customer/bookings`, {
            headers: { Cookie: `agh_customer_session=${aliceToken}` }
        });
        assert.equal((await aliceBookings.json()).length, 1);
    } finally {
        customerSessions.delete('alice-isolation-token');
        customerSessions.delete('bob-isolation-token');
        db.execute = originalExecute;
        db.getConnection = originalGetConnection;
    }
});

test('simultaneous duplicate email registration returns 409 Conflict instead of 500', async () => {
    const originalExecute = db.execute;
    let insertCalls = 0;
    db.execute = async query => {
        if (query.includes('SELECT id FROM agh_customers')) return [[], []];
        if (query.includes('INSERT INTO agh_customers')) {
            insertCalls += 1;
            if (insertCalls === 1) return [{ insertId: 201 }, []];
            const dupError = new Error("Duplicate entry 'race@example.com' for key 'email'");
            dupError.code = 'ER_DUP_ENTRY';
            dupError.errno = 1062;
            throw dupError;
        }
        throw new Error(`Unexpected race registration query: ${query}`);
    };
    try {
        const [first, second] = await Promise.all([
            postJson('/api/customer/register', {
                fullName: 'Guest One',
                email: 'Race@Example.com',
                phone: '+251 911 100 100',
                password: 'guest-password-123'
            }),
            postJson('/api/customer/register', {
                fullName: 'Guest Two',
                email: 'race@example.com',
                phone: '+251 911 200 200',
                password: 'guest-password-123'
            })
        ]);
        const statuses = [first.status, second.status].sort((a, b) => a - b);
        assert.deepEqual(statuses, [201, 409]);
    } finally {
        db.execute = originalExecute;
    }
});

test('concurrent bookings for the last room serialize and prevent overbooking', async () => {
    const originalGetConnection = db.getConnection;
    let lockChain = Promise.resolve();
    let bookedUnits = 0;
    let rollbacks = 0;

    db.getConnection = async () => {
        let releaseLock;
        const connection = {
            beginTransaction: async () => {},
            commit: async () => {
                if (releaseLock) releaseLock();
            },
            rollback: async () => {
                rollbacks += 1;
                if (releaseLock) releaseLock();
            },
            release: () => {
                if (releaseLock) releaseLock();
            },
            execute: async query => {
                if (query.includes('SELECT nightly_rate') && query.includes('FOR UPDATE')) {
                    const prev = lockChain;
                    let resolver;
                    lockChain = new Promise(resolve => { resolver = resolve; });
                    await prev;
                    releaseLock = () => {
                        const r = resolver;
                        resolver = null;
                        if (r) r();
                    };
                    return [[{ nightlyRate: 2400, capacity: 2 }], []];
                }
                if (query.includes('SELECT floor, total_units')) {
                    return [[{ floor: 'Second Floor', totalUnits: 1 }], []];
                }
                if (query.includes('SELECT assigned_floor')) {
                    return [bookedUnits ? [{ floor: 'Second Floor', bookedUnits: String(bookedUnits) }] : [], []];
                }
                if (query.includes('INSERT INTO agh_bookings')) {
                    bookedUnits += 1;
                    return [{ insertId: bookedUnits }, []];
                }
                throw new Error(`Unexpected concurrent booking query: ${query}`);
            }
        };
        return connection;
    };

    try {
        const checkIn = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
        const checkOut = new Date(Date.now() + 12 * 86400000).toISOString().slice(0, 10);
        const payload = {
            customerName: 'Concurrent Guest',
            phone: '+251 911 333 444',
            email: 'concurrent@example.com',
            roomType: 'Suite',
            floor: 'Second Floor',
            guests: 2,
            roomCount: 1,
            checkIn,
            checkOut,
            paymentMethod: 'Cash at hotel',
            specialRequests: ''
        };
        const [resA, resB] = await Promise.all([
            postJson('/api/bookings', payload),
            postJson('/api/bookings', payload)
        ]);
        const statuses = [resA.status, resB.status].sort((a, b) => a - b);
        assert.deepEqual(statuses, [201, 409]);
        assert.equal(bookedUnits, 1);
        assert.equal(rollbacks, 1);
    } finally {
        db.getConnection = originalGetConnection;
    }
});


test('walk-in booking, no-show release, and mid-stay room transfer work atomically', async () => {
    const originalUsername = process.env.ADMIN_USERNAME;
    const originalPassword = process.env.ADMIN_PASSWORD;
    const originalGetConnection = db.getConnection;
    process.env.ADMIN_USERNAME = 'test-hotel-admin';
    process.env.ADMIN_PASSWORD = 'test-admin-password-12345';

    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date()).map(part => [part.type, part.value]));
    const today = `${parts.year}-${parts.month}-${parts.day}`;
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

    const rooms = [
        { id: 1, roomNumber: '101', roomType: 'Suite', floor: 'First Floor', housekeepingStatus: 'clean', active: 1 },
        { id: 2, roomNumber: '102', roomType: 'Suite', floor: 'First Floor', housekeepingStatus: 'clean', active: 1 }
    ];
    let assignedRoomId = null;
    let bookingStatus = 'checked_in';
    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('SELECT nightly_rate')) return [[{ nightlyRate: 2500, capacity: 2 }], []];
            if (query.includes('SELECT floor, total_units')) return [[{ floor: 'First Floor', totalUnits: 2 }], []];
            if (query.includes('SELECT assigned_floor')) return [[], []];
            if (query.includes('INSERT INTO agh_bookings')) return [{ insertId: 90 }, []];
            if (query.includes('FROM agh_rooms WHERE room_number IN')) {
                return [[rooms.find(r => r.roomNumber === values[0])].filter(Boolean), []];
            }
            if (query.includes('FROM agh_booking_room_assignments a')) return [[], []];
            if (query.includes('DELETE FROM agh_booking_room_assignments')) {
                assignedRoomId = null;
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('INSERT INTO agh_booking_room_assignments')) {
                assignedRoomId = values[1];
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('INSERT INTO agh_audit_logs')) return [{ insertId: 1 }, []];
            if (query.includes('FROM agh_bookings WHERE booking_reference = ? FOR UPDATE')) {
                return [[{
                    id: 90,
                    roomType: 'Suite',
                    floor: 'First Floor',
                    roomCount: 1,
                    status: bookingStatus,
                    paymentStatus: 'pending',
                    checkIn: today,
                    checkOut: tomorrow
                }], []];
            }
            if (query.includes('WHERE booking_id = ? AND room_number = ? FOR UPDATE')) {
                return [assignedRoomId === 1 ? [{ id: 1, roomId: 1 }] : [], []];
            }
            if (query.includes('FROM agh_rooms WHERE room_number = ? FOR UPDATE')) {
                return [[rooms.find(r => r.roomNumber === values[0])].filter(Boolean), []];
            }
            if (query.includes('UPDATE agh_booking_room_assignments SET room_id')) {
                assignedRoomId = values[0];
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes("UPDATE agh_rooms SET housekeeping_status = 'dirty' WHERE id = ?")) {
                const target = rooms.find(r => r.id === values[0]);
                if (target) target.housekeepingStatus = 'dirty';
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('FROM agh_housekeeping_tasks')) return [[], []];
            if (query.includes('INSERT INTO agh_housekeeping_tasks')) return [{ insertId: 1 }, []];
            if (query.includes('INSERT INTO agh_housekeeping_logs')) return [{ insertId: 1 }, []];
            if (query.includes('FROM agh_booking_room_assignments WHERE booking_id = ?')) {
                return [assignedRoomId ? [{ roomId: assignedRoomId, roomNumber: '102' }] : [], []];
            }
            if (query.includes('UPDATE agh_bookings SET status')) {
                bookingStatus = values[0];
                return [{ affectedRows: 1 }, []];
            }
            throw new Error(`Unexpected walkin/transfer query: ${query}`);
        }
    };
    db.getConnection = async () => connection;
    try {
        const login = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        const cookie = login.headers.get('set-cookie').split(';')[0];

        const walkin = await fetch(`${baseUrl}/api/admin/bookings`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({
                customerName: 'Walk-in Guest',
                phone: '+251 911 400 500',
                roomType: 'Suite',
                floor: 'First Floor',
                guests: 1,
                roomCount: 1,
                checkIn: today,
                checkOut: tomorrow,
                paymentMethod: 'Cash at hotel',
                status: 'checked_in',
                roomNumbers: ['101']
            })
        });
        assert.equal(walkin.status, 201);
        assert.equal(assignedRoomId, 1);

        const walkinBody = await walkin.json();
        const transfer = await fetch(`${baseUrl}/api/admin/bookings/${walkinBody.bookingReference}/transfer`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ fromRoomNumber: '101', toRoomNumber: '102', reason: 'AC issue' })
        });
        assert.equal(transfer.status, 200);
        assert.equal(assignedRoomId, 2);
        assert.equal(rooms[0].housekeepingStatus, 'dirty');

        bookingStatus = 'confirmed';
        const noShow = await fetch(`${baseUrl}/api/admin/bookings/${walkinBody.bookingReference}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ status: 'no_show', paymentStatus: 'pending' })
        });
        assert.equal(noShow.status, 200);
        assert.equal(assignedRoomId, null);
    } finally {
        db.getConnection = originalGetConnection;
        if (originalUsername === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalUsername;
        if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalPassword;
    }
});

test('restaurant order transitions block reopening cancelled or completed orders', async () => {
    const originalUsername = process.env.ADMIN_USERNAME;
    const originalPassword = process.env.ADMIN_PASSWORD;
    const originalExecute = db.execute;
    process.env.ADMIN_USERNAME = 'test-hotel-admin';
    process.env.ADMIN_PASSWORD = 'test-admin-password-12345';
    db.execute = async query => {
        if (query.includes('SELECT status FROM agh_restaurant_orders')) return [[{ status: 'cancelled' }], []];
        throw new Error(`Unexpected order transition query: ${query}`);
    };
    try {
        const login = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        const cookie = login.headers.get('set-cookie').split(';')[0];
        const response = await fetch(`${baseUrl}/api/admin/orders/FOOD-0123456789`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ status: 'preparing' })
        });
        assert.equal(response.status, 409);
    } finally {
        db.execute = originalExecute;
        if (originalUsername === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalUsername;
        if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalPassword;
    }
});

test('Phase 3 payments, refunds, invoices, expenses, and financial reports enforce rules and roles', async () => {
    const originalUsername = process.env.ADMIN_USERNAME;
    const originalPassword = process.env.ADMIN_PASSWORD;
    const originalExecute = db.execute;
    const originalGetConnection = db.getConnection;
    process.env.ADMIN_USERNAME = 'test-hotel-admin';
    process.env.ADMIN_PASSWORD = 'test-admin-password-12345';

    const booking = {
        id: 80,
        bookingReference: 'AGH-FIN0000001',
        customerName: 'Finance Guest',
        phone: '+251 911 700 800',
        email: 'finance@example.com',
        roomType: 'Suite',
        floor: 'Second Floor',
        guests: 2,
        roomCount: 1,
        checkIn: '2026-12-01',
        checkOut: '2026-12-03',
        nights: 2,
        nightlyRate: 2500,
        totalPrice: 5000,
        paymentMethod: 'Telebirr',
        paymentStatus: 'pending',
        status: 'confirmed',
        createdAt: '2026-12-01 09:00:00'
    };
    const payments = [];
    const receptionUser = { id: 12, username: 'rec.tester', fullName: 'Reception Tester', role: 'reception' };
    adminSessions.set('reception-finance-test-token', { expiresAt: Date.now() + 60000, user: receptionUser });

    db.execute = async (query, values) => {
        if (query.includes('FROM agh_bookings WHERE booking_reference = ? LIMIT 1')) return [[{ ...booking }], []];
        if (query.includes('FROM agh_booking_room_assignments WHERE booking_id = ?')) return [[{ roomNumber: '201' }], []];
        if (query.includes('FROM agh_payments') && query.includes('WHERE booking_id = ?')) return [payments, []];
        if (query.includes('INSERT INTO agh_expenses')) return [{ insertId: 14 }, []];
        if (query.includes('INSERT INTO agh_audit_logs')) return [{ insertId: 1 }, []];
        if (query.includes('SUM(CASE WHEN booking_id IS NOT NULL')) {
            return [[{ roomCollected: 5000, restaurantCollected: 1200, refundsTotal: 1000 }], []];
        }
        if (query.includes('AS bookedRoomValue')) return [[{ bookedRoomValue: 5000, activeBookingCount: 1 }], []];
        if (query.includes('AS restaurantOrderValue')) return [[{ restaurantOrderValue: 1200, orderCount: 2 }], []];
        if (query.includes('AS outstandingBalance')) return [[{ outstandingBalance: 1000 }], []];
        if (query.includes('FROM agh_expenses') && query.includes('GROUP BY category')) {
            return [[{ category: 'Utilities', total: 800 }], []];
        }
        if (query.includes('AS totalBookableUnits')) return [[{ totalBookableUnits: 10 }], []];
        if (query.includes('AS occupiedUnits')) return [[{ occupiedUnits: 4 }], []];
        throw new Error(`Unexpected Phase 3 query: ${query}`);
    };

    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('FROM agh_bookings WHERE booking_reference = ? FOR UPDATE')) {
                return [[{ id: booking.id, status: booking.status, totalPrice: booking.totalPrice, paymentStatus: booking.paymentStatus }], []];
            }
            if (query.includes('FROM agh_payments WHERE booking_id = ?')) {
                const totalPaid = payments.filter(p => p.paymentType === 'payment').reduce((s, p) => s + p.amount, 0);
                const totalRefunded = payments.filter(p => p.paymentType === 'refund').reduce((s, p) => s + p.amount, 0);
                return [[{ totalPaid, totalRefunded }], []];
            }
            if (query.includes('INSERT INTO agh_payments')) {
                const row = {
                    id: payments.length + 1,
                    receiptNumber: values[0],
                    paymentType: values[3],
                    method: values[4],
                    amount: values[5],
                    referenceCode: values[6],
                    notes: values[7],
                    recordedBy: values[8],
                    paidAt: values[9],
                    createdAt: '2026-12-03 10:00:00'
                };
                payments.push(row);
                return [{ insertId: row.id }, []];
            }
            if (query.includes('UPDATE agh_bookings SET payment_status')) {
                booking.paymentStatus = values[0];
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('INSERT INTO agh_audit_logs')) return [{ insertId: 1 }, []];
            throw new Error(`Unexpected Phase 3 tx query: ${query}`);
        }
    };
    db.getConnection = async () => connection;

    try {
        const login = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        const managerCookie = login.headers.get('set-cookie').split(';')[0];

        const partial = await fetch(`${baseUrl}/api/admin/payments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: managerCookie },
            body: JSON.stringify({
                targetType: 'booking',
                reference: 'AGH-FIN0000001',
                paymentType: 'payment',
                method: 'Telebirr',
                amount: 2000,
                paidAt: '2026-12-03'
            })
        });
        assert.equal(partial.status, 201);
        assert.equal((await partial.json()).paymentStatus, 'pending');

        const overRefund = await fetch(`${baseUrl}/api/admin/payments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: managerCookie },
            body: JSON.stringify({
                targetType: 'booking',
                reference: 'AGH-FIN0000001',
                paymentType: 'refund',
                method: 'Telebirr',
                amount: 3000,
                paidAt: '2026-12-03'
            })
        });
        assert.equal(overRefund.status, 409);

        const finalPay = await fetch(`${baseUrl}/api/admin/payments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: managerCookie },
            body: JSON.stringify({
                targetType: 'booking',
                reference: 'AGH-FIN0000001',
                paymentType: 'payment',
                method: 'Cash at hotel',
                amount: 3000,
                paidAt: '2026-12-03'
            })
        });
        assert.equal(finalPay.status, 201);
        assert.equal((await finalPay.json()).paymentStatus, 'paid');

        const invoiceResp = await fetch(`${baseUrl}/api/admin/bookings/AGH-FIN0000001/invoice`, {
            headers: { Cookie: managerCookie }
        });
        assert.equal(invoiceResp.status, 200);
        const invoice = await invoiceResp.json();
        assert.equal(invoice.totalPaid, 5000);
        assert.equal(invoice.balanceDue, 0);
        assert.equal(invoice.payments.length, 2);

        const expenseResp = await fetch(`${baseUrl}/api/admin/expenses`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: managerCookie },
            body: JSON.stringify({
                category: 'Utilities',
                title: 'Electric bill',
                amount: 800,
                expenseDate: '2026-12-03'
            })
        });
        assert.equal(expenseResp.status, 201);

        const reportResp = await fetch(`${baseUrl}/api/admin/reports/finance?from=2026-12-01&to=2026-12-03`, {
            headers: { Cookie: managerCookie }
        });
        assert.equal(reportResp.status, 200);
        const report = await reportResp.json();
        assert.equal(report.netCollectedRevenue, 5200);
        assert.equal(report.totalExpenses, 800);
        assert.equal(report.netProfit, 4400);
        assert.equal(report.occupancyRatePercent, 40);

        const receptionBlockedReport = await fetch(`${baseUrl}/api/admin/reports/finance?from=2026-12-01&to=2026-12-03`, {
            headers: { Cookie: 'agh_admin_session=reception-finance-test-token' }
        });
        assert.equal(receptionBlockedReport.status, 403);

        booking.status = 'cancelled';
        const payCancelled = await fetch(`${baseUrl}/api/admin/payments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: managerCookie },
            body: JSON.stringify({
                targetType: 'booking',
                reference: 'AGH-FIN0000001',
                paymentType: 'payment',
                method: 'Cash at hotel',
                amount: 500,
                paidAt: '2026-12-03'
            })
        });
        assert.equal(payCancelled.status, 409);
    } finally {
        adminSessions.delete('reception-finance-test-token');
        db.execute = originalExecute;
        db.getConnection = originalGetConnection;
        if (originalUsername === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalUsername;
        if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalPassword;
    }
});

function mockGatewayResponse(status, body) {
    return {
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(body)
    };
}

test('Phase 4.1 Chapa payment init checks config, customer ownership, balance due, and booking status', async () => {
    const originalExecute = db.execute;
    const originalGetConnection = db.getConnection;
    const originalChapaFetch = chapaClient.fetch;
    const originalSecretKey = process.env.CHAPA_SECRET_KEY;

    const customerA = { id: 501, fullName: 'Abebe Bikila', email: 'abebe@example.com', phone: '+251 911 100 200' };
    const customerB = { id: 502, fullName: 'Chaltu Lemma', email: 'chaltu@example.com', phone: '+251 911 100 300' };
    customerSessions.set('chapa-init-a', { expiresAt: Date.now() + 60000, customer: customerA });
    customerSessions.set('chapa-init-b', { expiresAt: Date.now() + 60000, customer: customerB });

    const booking = {
        id: 91,
        bookingReference: 'AGH-CHAPA00001',
        status: 'confirmed',
        totalPrice: 4000,
        paymentStatus: 'pending'
    };
    let paidSoFar = 1000;
    const intents = [];

    db.execute = async (query, values) => {
        if (query.includes('UPDATE agh_payment_intents') && query.includes("gateway_status = 'initialized'")) {
            const intent = intents.find(row => row.txRef === values[1]);
            if (intent) {
                intent.checkoutUrl = values[0];
                intent.gatewayStatus = 'initialized';
            }
            return [{ affectedRows: 1 }, []];
        }
        if (query.includes('UPDATE agh_payment_intents') && query.includes("status = 'failed'")) {
            const intent = intents.find(row => row.txRef === values[0]);
            if (intent) intent.status = 'failed';
            return [{ affectedRows: 1 }, []];
        }
        throw new Error(`Unexpected Chapa init db.execute: ${query}`);
    };

    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('FROM agh_bookings b') && query.includes('FOR UPDATE')) {
                const custId = values[0];
                const ref = values[1];
                if (ref === booking.bookingReference && custId === customerA.id) {
                    return [[{ ...booking }], []];
                }
                return [[], []];
            }
            if (query.includes("UPDATE agh_payment_intents") && query.includes("SET status = 'expired'")) {
                return [{ affectedRows: 0 }, []];
            }
            if (query.includes('FROM agh_payments WHERE booking_id = ?')) {
                return [[{ totalPaid: paidSoFar, totalRefunded: 0 }], []];
            }
            if (query.includes('INSERT INTO agh_payment_intents')) {
                intents.push({
                    id: intents.length + 1,
                    txRef: values[0],
                    bookingId: values[1],
                    customerId: values[2],
                    amount: values[3],
                    currency: 'ETB',
                    status: 'pending',
                    expiresAt: values[4]
                });
                return [{ insertId: intents.length }, []];
            }
            throw new Error(`Unexpected Chapa init tx query: ${query}`);
        }
    };
    db.getConnection = async () => connection;

    try {
        delete process.env.CHAPA_SECRET_KEY;
        const missingConfig = await fetch(`${baseUrl}/api/customer/payments/chapa/init`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_customer_session=chapa-init-a' },
            body: JSON.stringify({ bookingReference: booking.bookingReference })
        });
        assert.equal(missingConfig.status, 503);

        process.env.CHAPA_SECRET_KEY = 'CHASECK_TEST-unit-test-secret';
        chapaClient.fetch = async (url, init) => {
            assert.equal(url, 'https://api.chapa.co/v1/transaction/initialize');
            assert.equal(init.headers.Authorization, 'Bearer CHASECK_TEST-unit-test-secret');
            const sent = JSON.parse(init.body);
            assert.equal(sent.amount, '3000');
            assert.equal(sent.currency, 'ETB');
            assert.equal(sent.email, customerA.email);
            assert.match(sent.tx_ref, /^AGHCHAPA-[A-F0-9]{16}$/);
            return mockGatewayResponse(200, {
                status: 'success',
                data: { checkout_url: `https://checkout.chapa.co/checkout/payment/${sent.tx_ref}` }
            });
        };

        const otherCustomer = await fetch(`${baseUrl}/api/customer/payments/chapa/init`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_customer_session=chapa-init-b' },
            body: JSON.stringify({ bookingReference: booking.bookingReference })
        });
        assert.equal(otherCustomer.status, 404);

        const validInit = await fetch(`${baseUrl}/api/customer/payments/chapa/init`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_customer_session=chapa-init-a' },
            body: JSON.stringify({ bookingReference: booking.bookingReference })
        });
        assert.equal(validInit.status, 201);
        const initBody = await validInit.json();
        assert.match(initBody.txRef, /^AGHCHAPA-[A-F0-9]{16}$/);
        assert.equal(initBody.amount, 3000);
        assert.equal(initBody.currency, 'ETB');
        assert.equal(initBody.status, 'pending');
        assert.ok(initBody.checkoutUrl.startsWith('https://checkout.chapa.co/'));

        paidSoFar = 4000;
        const alreadyPaid = await fetch(`${baseUrl}/api/customer/payments/chapa/init`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_customer_session=chapa-init-a' },
            body: JSON.stringify({ bookingReference: booking.bookingReference })
        });
        assert.equal(alreadyPaid.status, 409);

        paidSoFar = 0;
        booking.status = 'cancelled';
        const cancelledBooking = await fetch(`${baseUrl}/api/customer/payments/chapa/init`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_customer_session=chapa-init-a' },
            body: JSON.stringify({ bookingReference: booking.bookingReference })
        });
        assert.equal(cancelledBooking.status, 409);
    } finally {
        customerSessions.delete('chapa-init-a');
        customerSessions.delete('chapa-init-b');
        db.execute = originalExecute;
        db.getConnection = originalGetConnection;
        chapaClient.fetch = originalChapaFetch;
        if (originalSecretKey === undefined) delete process.env.CHAPA_SECRET_KEY;
        else process.env.CHAPA_SECRET_KEY = originalSecretKey;
    }
});

test('Phase 4.1 Chapa verification rejects invalid/tampered transactions and handles failed, cancelled, expired, and pending statuses without recording payments', async () => {
    const originalExecute = db.execute;
    const originalGetConnection = db.getConnection;
    const originalChapaFetch = chapaClient.fetch;
    const originalSecretKey = process.env.CHAPA_SECRET_KEY;
    process.env.CHAPA_SECRET_KEY = 'CHASECK_TEST-verify-secret';

    const customer = { id: 510, fullName: 'Bona Tadesse', email: 'bona@example.com', phone: '0911223344' };
    customerSessions.set('chapa-verify-statuses', { expiresAt: Date.now() + 60000, customer });

    const booking = { id: 92, bookingReference: 'AGH-CHAPA00002', status: 'confirmed', totalPrice: 2500, paymentStatus: 'pending' };
    const intents = new Map([
        ['AGHCHAPA-INVALID00000001', { id: 1, txRef: 'AGHCHAPA-INVALID00000001', bookingId: 92, customerId: 510, amount: 2500, currency: 'ETB', status: 'pending', expiresAt: '2099-01-01 00:00:00' }],
        ['AGHCHAPA-MISMATCH0000001', { id: 2, txRef: 'AGHCHAPA-MISMATCH0000001', bookingId: 92, customerId: 510, amount: 2500, currency: 'ETB', status: 'pending', expiresAt: '2099-01-01 00:00:00' }],
        ['AGHCHAPA-FAILED000000001', { id: 3, txRef: 'AGHCHAPA-FAILED000000001', bookingId: 92, customerId: 510, amount: 2500, currency: 'ETB', status: 'pending', expiresAt: '2099-01-01 00:00:00' }],
        ['AGHCHAPA-CANCEL000000001', { id: 4, txRef: 'AGHCHAPA-CANCEL000000001', bookingId: 92, customerId: 510, amount: 2500, currency: 'ETB', status: 'pending', expiresAt: '2099-01-01 00:00:00' }],
        ['AGHCHAPA-EXPIRED00000001', { id: 5, txRef: 'AGHCHAPA-EXPIRED00000001', bookingId: 92, customerId: 510, amount: 2500, currency: 'ETB', status: 'pending', expiresAt: '2020-01-01 00:00:00' }],
        ['AGHCHAPA-PENDING00000001', { id: 6, txRef: 'AGHCHAPA-PENDING00000001', bookingId: 92, customerId: 510, amount: 2500, currency: 'ETB', status: 'pending', expiresAt: '2099-01-01 00:00:00' }]
    ]);
    const recordedPayments = [];

    db.execute = async (query, values) => {
        if (query.includes('FROM agh_payment_intents i') && query.includes('WHERE i.tx_ref = ?')) {
            const tx = values.find(val => typeof val === 'string' && val.startsWith('AGHCHAPA-'));
            const intent = intents.get(tx);
            if (!intent) return [[], []];
            if (values[0] === customer.id) return [[{ id: intent.id }], []];
            return [[{
                ...intent,
                bookingReference: booking.bookingReference,
                bookingPaymentStatus: booking.paymentStatus
            }], []];
        }
        if (query.includes('UPDATE agh_payment_intents') && query.includes('SET gateway_status =')) {
            const intent = Array.from(intents.values()).find(row => row.id === values[values.length - 1]);
            if (intent) {
                intent.gatewayStatus = query.includes("'mismatch_rejected'") ? 'mismatch_rejected' : values[0];
            }
            return [{ affectedRows: 1 }, []];
        }
        throw new Error(`Unexpected verify execute query: ${query}`);
    };

    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('FROM agh_payment_intents') && query.includes('FOR UPDATE')) {
                const intent = Array.from(intents.values()).find(row => row.id === values[0]);
                return [intent ? [{ ...intent }] : [], []];
            }
            if (query.includes('FROM agh_bookings') && query.includes('FOR UPDATE')) {
                return [[{ ...booking }], []];
            }
            if (query.includes('INSERT INTO agh_payments')) {
                recordedPayments.push(values);
                return [{ insertId: 1 }, []];
            }
            if (query.includes('UPDATE agh_payment_intents') && query.includes('SET status = ?')) {
                const intent = Array.from(intents.values()).find(row => row.id === values[3]);
                if (intent && intent.status !== 'paid') {
                    intent.status = values[0];
                    intent.gatewayStatus = values[2];
                }
                return [{ affectedRows: 1 }, []];
            }
            throw new Error(`Unexpected verify tx query: ${query}`);
        }
    };
    db.getConnection = async () => connection;

    chapaClient.fetch = async url => {
        const txRef = url.split('/').pop();
        if (txRef === 'AGHCHAPA-INVALID00000001') {
            return mockGatewayResponse(404, { message: 'Transaction reference not found', status: 'failed', data: null });
        }
        if (txRef === 'AGHCHAPA-MISMATCH0000001') {
            return mockGatewayResponse(200, {
                status: 'success',
                data: { tx_ref: txRef, amount: '50', currency: 'ETB', status: 'success', reference: 'AP-MISMATCH' }
            });
        }
        const statusByRef = {
            'AGHCHAPA-FAILED000000001': 'failed',
            'AGHCHAPA-CANCEL000000001': 'cancelled',
            'AGHCHAPA-EXPIRED00000001': 'pending',
            'AGHCHAPA-PENDING00000001': 'pending'
        };
        return mockGatewayResponse(200, {
            status: 'success',
            data: { tx_ref: txRef, amount: '2500', currency: 'ETB', status: statusByRef[txRef], reference: `AP-${txRef}` }
        });
    };

    try {
        const invalidResp = await fetch(`${baseUrl}/api/customer/payments/chapa/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_customer_session=chapa-verify-statuses' },
            body: JSON.stringify({ txRef: 'AGHCHAPA-INVALID00000001' })
        });
        assert.equal(invalidResp.status, 409);

        const mismatchResp = await fetch(`${baseUrl}/api/customer/payments/chapa/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_customer_session=chapa-verify-statuses' },
            body: JSON.stringify({ txRef: 'AGHCHAPA-MISMATCH0000001' })
        });
        assert.equal(mismatchResp.status, 409);
        assert.equal(intents.get('AGHCHAPA-MISMATCH0000001').gatewayStatus, 'mismatch_rejected');

        for (const [txRef, expected] of [
            ['AGHCHAPA-FAILED000000001', 'failed'],
            ['AGHCHAPA-CANCEL000000001', 'cancelled'],
            ['AGHCHAPA-EXPIRED00000001', 'expired'],
            ['AGHCHAPA-PENDING00000001', 'pending']
        ]) {
            const resp = await fetch(`${baseUrl}/api/customer/payments/chapa/verify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Cookie: 'agh_customer_session=chapa-verify-statuses' },
                body: JSON.stringify({ txRef })
            });
            assert.equal(resp.status, 200);
            const body = await resp.json();
            assert.equal(body.status, expected);
            assert.equal(body.paymentStatus, 'pending');
            assert.equal(body.receiptNumber, null);
        }

        assert.equal(recordedPayments.length, 0);
        assert.equal(booking.paymentStatus, 'pending');
    } finally {
        customerSessions.delete('chapa-verify-statuses');
        db.execute = originalExecute;
        db.getConnection = originalGetConnection;
        chapaClient.fetch = originalChapaFetch;
        if (originalSecretKey === undefined) delete process.env.CHAPA_SECRET_KEY;
        else process.env.CHAPA_SECRET_KEY = originalSecretKey;
    }
});

test('Phase 4.1 Chapa webhook verifies HMAC signatures, prevents duplicate/concurrent processing, and exposes customer & manager visibility', async () => {
    const originalExecute = db.execute;
    const originalGetConnection = db.getConnection;
    const originalChapaFetch = chapaClient.fetch;
    const originalSecretKey = process.env.CHAPA_SECRET_KEY;
    const originalWebhookSecret = process.env.CHAPA_WEBHOOK_SECRET;
    process.env.CHAPA_SECRET_KEY = 'CHASECK_TEST-webhook-api-key';
    process.env.CHAPA_WEBHOOK_SECRET = 'chapa-unit-webhook-secret-key';

    const customer = { id: 520, fullName: 'Hanna Bekele', email: 'hanna@example.com', phone: '0911556677' };
    const managerUser = { id: 1, username: 'mgr.tester', fullName: 'Manager Tester', role: 'manager' };
    const kitchenUser = { id: 2, username: 'kit.tester', fullName: 'Kitchen Tester', role: 'kitchen' };
    customerSessions.set('chapa-webhook-cust', { expiresAt: Date.now() + 60000, customer });
    adminSessions.set('chapa-webhook-mgr', { expiresAt: Date.now() + 60000, user: managerUser });
    adminSessions.set('chapa-webhook-kit', { expiresAt: Date.now() + 60000, user: kitchenUser });

    const booking = { id: 93, bookingReference: 'AGH-CHAPA00003', status: 'confirmed', totalPrice: 3600, paymentStatus: 'pending' };
    const intent = {
        id: 77,
        txRef: 'AGHCHAPA-CONCUR00000001',
        bookingId: 93,
        customerId: 520,
        amount: 3600,
        currency: 'ETB',
        status: 'pending',
        checkoutUrl: 'https://checkout.chapa.co/checkout/payment/test',
        chapaReference: '',
        gatewayStatus: 'initialized',
        expiresAt: '2099-01-01 00:00:00',
        verifiedAt: null,
        createdAt: '2026-12-03 10:00:00'
    };
    const payments = [];
    let txLock = Promise.resolve();

    db.execute = async (query, values) => {
        if (query.includes('FROM agh_payment_intents i') && query.includes('WHERE i.tx_ref = ?')) {
            if (values[0] !== intent.txRef && values[1] !== intent.txRef) return [[], []];
            if (values[0] === customer.id) return [[{ id: intent.id }], []];
            return [[{
                ...intent,
                bookingReference: booking.bookingReference,
                bookingPaymentStatus: booking.paymentStatus
            }], []];
        }
        if (query.includes('FROM agh_payments') && query.includes('WHERE booking_id = ?')) {
            return [payments.filter(p => p.referenceCode === intent.txRef).map(p => ({ receiptNumber: p.receiptNumber })), []];
        }
        if (query.includes('FROM agh_bookings b') && query.includes('WHERE b.booking_reference = ?')) {
            return [[{ id: booking.id }], []];
        }
        if (query.includes('FROM agh_payment_intents') && query.includes('WHERE booking_id = ?')) {
            return [[{ ...intent }], []];
        }
        if (query.includes('FROM agh_payment_intents i') && query.includes('JOIN agh_bookings b ON b.id = i.booking_id')) {
            return [[{ ...intent, bookingReference: booking.bookingReference, customerName: customer.fullName, bookingPaymentStatus: booking.paymentStatus }], []];
        }
        throw new Error(`Unexpected webhook db.execute: ${query}`);
    };

    db.getConnection = async () => {
        let releaseLock;
        const previousLock = txLock;
        txLock = new Promise(resolve => { releaseLock = resolve; });
        await previousLock;
        return {
            beginTransaction: async () => {},
            commit: async () => { releaseLock(); },
            rollback: async () => { releaseLock(); },
            release: () => { releaseLock(); },
            execute: async (query, values) => {
                if (query.includes('FROM agh_payment_intents') && query.includes('FOR UPDATE')) {
                    return [[{ ...intent }], []];
                }
                if (query.includes('FROM agh_bookings') && query.includes('FOR UPDATE')) {
                    return [[{ ...booking }], []];
                }
                if (query.includes('FROM agh_payments') && query.includes('reference_code = ?')) {
                    const hit = payments.find(p => p.referenceCode === values[1]);
                    return [hit ? [{ receiptNumber: hit.receiptNumber }] : [], []];
                }
                if (query.includes('COALESCE(SUM(CASE WHEN payment_type')) {
                    const totalPaid = payments.reduce((sum, p) => sum + p.amount, 0);
                    return [[{ totalPaid, totalRefunded: 0 }], []];
                }
                if (query.includes('INSERT INTO agh_payments')) {
                    payments.push({
                        receiptNumber: values[0],
                        bookingId: values[1],
                        amount: values[2],
                        referenceCode: values[3],
                        notes: values[4],
                        recordedBy: values[5],
                        paidAt: values[6]
                    });
                    return [{ insertId: payments.length }, []];
                }
                if (query.includes('UPDATE agh_bookings SET payment_status')) {
                    booking.paymentStatus = values[0];
                    return [{ affectedRows: 1 }, []];
                }
                if (query.includes('INSERT INTO agh_audit_logs')) return [{ insertId: 1 }, []];
                if (query.includes('UPDATE agh_payment_intents')) {
                    intent.status = 'paid';
                    intent.chapaReference = values[0];
                    intent.gatewayStatus = values[1];
                    intent.verifiedAt = '2026-12-03 10:05:00';
                    return [{ affectedRows: 1 }, []];
                }
                throw new Error(`Unexpected webhook tx query: ${query}`);
            }
        };
    };

    chapaClient.fetch = async url => {
        assert.match(url, /\/v1\/transaction\/verify\/AGHCHAPA-CONCUR00000001$/);
        return mockGatewayResponse(200, {
            status: 'success',
            data: { tx_ref: intent.txRef, amount: '3600', currency: 'ETB', status: 'success', reference: 'AP-CHAPA-999' }
        });
    };

    try {
        const badWebhook = await fetch(`${baseUrl}/api/payments/chapa/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-chapa-signature': 'deadbeef' },
            body: JSON.stringify({ tx_ref: intent.txRef, status: 'success' })
        });
        assert.equal(badWebhook.status, 401);
        assert.equal(payments.length, 0);

        const body1 = JSON.stringify({ event: 'charge.success', tx_ref: intent.txRef, status: 'success' });
        const xSig1 = crypto.createHmac('sha256', process.env.CHAPA_WEBHOOK_SECRET).update(body1).digest('hex');
        const directSig = crypto.createHmac('sha256', process.env.CHAPA_WEBHOOK_SECRET)
            .update(process.env.CHAPA_WEBHOOK_SECRET)
            .digest('hex');

        const [hookA, hookB, verifyReq] = await Promise.all([
            fetch(`${baseUrl}/api/payments/chapa/webhook`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-chapa-signature': xSig1 },
                body: body1
            }),
            fetch(`${baseUrl}/api/payments/chapa/webhook`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'chapa-signature': directSig },
                body: body1
            }),
            fetch(`${baseUrl}/api/customer/payments/chapa/verify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Cookie: 'agh_customer_session=chapa-webhook-cust' },
                body: JSON.stringify({ txRef: intent.txRef })
            })
        ]);

        assert.equal(hookA.status, 200);
        assert.equal(hookB.status, 200);
        assert.equal(verifyReq.status, 200);

        const results = await Promise.all([hookA.json(), hookB.json(), verifyReq.json()]);
        assert.equal(payments.length, 1);
        assert.equal(booking.paymentStatus, 'paid');
        assert.ok(results.every(r => r.status === 'paid' && r.receiptNumber === payments[0].receiptNumber));
        assert.equal(results.filter(r => r.alreadyProcessed === false).length, 1);

        const dupWebhook = await fetch(`${baseUrl}/api/payments/chapa/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-chapa-signature': xSig1 },
            body: body1
        });
        assert.equal(dupWebhook.status, 200);
        const dupBody = await dupWebhook.json();
        assert.equal(dupBody.alreadyProcessed, true);
        assert.equal(payments.length, 1);

        const custIntents = await fetch(`${baseUrl}/api/customer/bookings/${booking.bookingReference}/payment-intents`, {
            headers: { Cookie: 'agh_customer_session=chapa-webhook-cust' }
        });
        assert.equal(custIntents.status, 200);
        assert.equal((await custIntents.json())[0].status, 'paid');

        const mgrIntents = await fetch(`${baseUrl}/api/admin/payment-intents`, {
            headers: { Cookie: 'agh_admin_session=chapa-webhook-mgr' }
        });
        assert.equal(mgrIntents.status, 200);
        assert.equal((await mgrIntents.json())[0].txRef, intent.txRef);

        const kitIntents = await fetch(`${baseUrl}/api/admin/payment-intents`, {
            headers: { Cookie: 'agh_admin_session=chapa-webhook-kit' }
        });
        assert.equal(kitIntents.status, 403);
    } finally {
        customerSessions.delete('chapa-webhook-cust');
        adminSessions.delete('chapa-webhook-mgr');
        adminSessions.delete('chapa-webhook-kit');
        db.execute = originalExecute;
        db.getConnection = originalGetConnection;
        chapaClient.fetch = originalChapaFetch;
        if (originalSecretKey === undefined) delete process.env.CHAPA_SECRET_KEY;
        else process.env.CHAPA_SECRET_KEY = originalSecretKey;
        if (originalWebhookSecret === undefined) delete process.env.CHAPA_WEBHOOK_SECRET;
        else process.env.CHAPA_WEBHOOK_SECRET = originalWebhookSecret;
    }
});

test('Phase 4.1 Chapa sandbox prep verifies APP_BASE_URL callbacks, blocks live keys outside production, handles failed/cancelled, and hides secrets on status API', async () => {
    const originalExecute = db.execute;
    const originalGetConnection = db.getConnection;
    const originalChapaFetch = chapaClient.fetch;
    const originalSecretKey = process.env.CHAPA_SECRET_KEY;
    const originalWebhookSecret = process.env.CHAPA_WEBHOOK_SECRET;
    const originalAppBaseUrl = process.env.APP_BASE_URL;

    const customer = { id: 530, fullName: 'Sora Kebede', email: 'sora@example.com', phone: '+251 911 445 566' };
    const managerUser = { id: 10, username: 'mgr.sandbox', fullName: 'Manager Sandbox', role: 'manager' };
    const receptionUser = { id: 11, username: 'rec.sandbox', fullName: 'Reception Sandbox', role: 'reception' };
    customerSessions.set('chapa-sbx-cust', { expiresAt: Date.now() + 60000, customer });
    adminSessions.set('chapa-sbx-mgr', { expiresAt: Date.now() + 60000, user: managerUser });
    adminSessions.set('chapa-sbx-rec', { expiresAt: Date.now() + 60000, user: receptionUser });

    const booking = { id: 94, bookingReference: 'AGH-SBX000001', status: 'confirmed', totalPrice: 2800, paymentStatus: 'pending' };
    const intents = new Map();

    db.execute = async (query, values) => {
        if (query.includes('FROM agh_payment_intents i') && query.includes('WHERE i.tx_ref = ?')) {
            const tx = values.find(val => typeof val === 'string' && val.startsWith('AGHCHAPA-'));
            const intent = intents.get(tx);
            if (!intent) return [[], []];
            if (values[0] === customer.id) return [[{ id: intent.id }], []];
            return [[{
                ...intent,
                bookingReference: booking.bookingReference,
                bookingPaymentStatus: booking.paymentStatus
            }], []];
        }
        if (query.includes('UPDATE agh_payment_intents') && query.includes("gateway_status = 'initialized'")) {
            const intent = intents.get(values[1]);
            if (intent) intent.checkoutUrl = values[0];
            return [{ affectedRows: 1 }, []];
        }
        throw new Error(`Unexpected sandbox prep db.execute: ${query}`);
    };

    db.getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('FROM agh_bookings b') && query.includes('FOR UPDATE')) {
                return [[{ ...booking }], []];
            }
            if (query.includes("UPDATE agh_payment_intents") && query.includes("SET status = 'expired'")) {
                return [{ affectedRows: 0 }, []];
            }
            if (query.includes('FROM agh_payments WHERE booking_id = ?')) {
                return [[{ totalPaid: 0, totalRefunded: 0 }], []];
            }
            if (query.includes('INSERT INTO agh_payment_intents')) {
                intents.set(values[0], {
                    id: intents.size + 1,
                    txRef: values[0],
                    bookingId: values[1],
                    customerId: values[2],
                    amount: values[3],
                    currency: 'ETB',
                    status: 'pending',
                    expiresAt: values[4]
                });
                return [{ insertId: intents.size }, []];
            }
            if (query.includes('FROM agh_payment_intents') && query.includes('FOR UPDATE')) {
                const intent = Array.from(intents.values()).find(row => row.id === values[0]);
                return [intent ? [{ ...intent }] : [], []];
            }
            if (query.includes('FROM agh_bookings') && query.includes('FOR UPDATE')) {
                return [[{ ...booking }], []];
            }
            if (query.includes('UPDATE agh_payment_intents') && query.includes('SET status = ?')) {
                const intent = Array.from(intents.values()).find(row => row.id === values[3]);
                if (intent) intent.status = values[0];
                return [{ affectedRows: 1 }, []];
            }
            throw new Error(`Unexpected sandbox prep tx query: ${query}`);
        }
    });

    try {
        process.env.APP_BASE_URL = 'https://hotel-sandbox.example/ignored-path';
        process.env.CHAPA_SECRET_KEY = 'CHASECK_TEST-sandbox-ready-key';
        process.env.CHAPA_WEBHOOK_SECRET = 'sandbox-webhook-secret';

        const statusRec = await fetch(`${baseUrl}/api/admin/chapa/status`, {
            headers: { Cookie: 'agh_admin_session=chapa-sbx-rec' }
        });
        assert.equal(statusRec.status, 403);

        const statusMgr = await fetch(`${baseUrl}/api/admin/chapa/status`, {
            headers: { Cookie: 'agh_admin_session=chapa-sbx-mgr' }
        });
        assert.equal(statusMgr.status, 200);
        const statusText = await statusMgr.text();
        assert.ok(!statusText.includes('CHASECK_TEST-sandbox-ready-key'));
        assert.ok(!statusText.includes('sandbox-webhook-secret'));
        const statusBody = JSON.parse(statusText);
        assert.equal(statusBody.mode, 'test');
        assert.equal(statusBody.callbackUrl, 'https://hotel-sandbox.example/api/payments/chapa/webhook');
        assert.equal(statusBody.callbackReachablePublicly, true);

        let capturedInit;
        chapaClient.fetch = async (url, init) => {
            if (url.endsWith('/transaction/initialize')) {
                capturedInit = JSON.parse(init.body);
                return mockGatewayResponse(200, {
                    status: 'success',
                    data: { checkout_url: `https://checkout.chapa.co/checkout/payment/${capturedInit.tx_ref}` }
                });
            }
            const txRef = url.split('/').pop();
            return mockGatewayResponse(200, {
                status: 'success',
                data: { tx_ref: txRef, amount: '2800', currency: 'ETB', status: 'failed/cancelled', reference: 'AP-SBX-CANCEL' }
            });
        };

        const initResp = await fetch(`${baseUrl}/api/customer/payments/chapa/init`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_customer_session=chapa-sbx-cust' },
            body: JSON.stringify({ bookingReference: booking.bookingReference })
        });
        assert.equal(initResp.status, 201);
        const { txRef } = await initResp.json();
        assert.equal(capturedInit.callback_url, 'https://hotel-sandbox.example/api/payments/chapa/webhook');
        assert.equal(capturedInit.return_url, `https://hotel-sandbox.example/account?chapa_tx_ref=${encodeURIComponent(txRef)}`);

        const nestedBody = JSON.stringify({ event: 'charge.cancelled', data: { tx_ref: txRef } });
        const nestedSig = crypto.createHmac('sha256', process.env.CHAPA_WEBHOOK_SECRET).update(nestedBody).digest('hex');
        const cancelHook = await fetch(`${baseUrl}/api/payments/chapa/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-chapa-signature': nestedSig },
            body: nestedBody
        });
        assert.equal(cancelHook.status, 200);
        const cancelHookBody = await cancelHook.json();
        assert.equal(cancelHookBody.status, 'cancelled');
        assert.equal(cancelHookBody.paymentStatus, 'pending');
        assert.equal(cancelHookBody.receiptNumber, null);

        process.env.CHAPA_SECRET_KEY = 'CHASECK-live-production-key-blocked-in-dev';
        const liveBlocked = await fetch(`${baseUrl}/api/customer/payments/chapa/init`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_customer_session=chapa-sbx-cust' },
            body: JSON.stringify({ bookingReference: booking.bookingReference })
        });
        assert.equal(liveBlocked.status, 403);
    } finally {
        customerSessions.delete('chapa-sbx-cust');
        adminSessions.delete('chapa-sbx-mgr');
        adminSessions.delete('chapa-sbx-rec');
        db.execute = originalExecute;
        db.getConnection = originalGetConnection;
        chapaClient.fetch = originalChapaFetch;
        if (originalSecretKey === undefined) delete process.env.CHAPA_SECRET_KEY;
        else process.env.CHAPA_SECRET_KEY = originalSecretKey;
        if (originalWebhookSecret === undefined) delete process.env.CHAPA_WEBHOOK_SECRET;
        else process.env.CHAPA_WEBHOOK_SECRET = originalWebhookSecret;
        if (originalAppBaseUrl === undefined) delete process.env.APP_BASE_URL;
        else process.env.APP_BASE_URL = originalAppBaseUrl;
    }
});

test('Phase 5.0 database migration runner applies pending versions idempotently, validates SQL identifiers, and restricts status endpoint to managers', async () => {
    const originalQuery = db.query;
    const originalExecute = db.execute;
    const appliedVersions = new Set(['20261203_000_baseline']);
    const executedLog = [];

    db.query = async sql => {
        executedLog.push(sql);
        return [{}, []];
    };
    db.execute = async (sql, values) => {
        if (sql.includes('SELECT version FROM agh_schema_migrations')) {
            return [Array.from(appliedVersions, version => ({ version })), []];
        }
        if (sql.includes('FROM information_schema.COLUMNS')) {
            return [[], []];
        }
        if (sql.includes('INSERT IGNORE INTO agh_schema_migrations')) {
            appliedVersions.add(values[0]);
            return [{ affectedRows: 1 }, []];
        }
        if (sql.includes('FROM agh_schema_migrations')) {
            return [[{ version: '20261203_000_baseline', description: 'Baseline', appliedAt: '2026-12-03 10:00:00' }], []];
        }
        throw new Error(`Unexpected migration query: ${sql}`);
    };

    const managerUser = { id: 1, username: 'mgr.mig', fullName: 'Manager Mig', role: 'manager' };
    const receptionUser = { id: 2, username: 'rec.mig', fullName: 'Reception Mig', role: 'reception' };
    adminSessions.set('mig-mgr', { expiresAt: Date.now() + 60000, user: managerUser });
    adminSessions.set('mig-rec', { expiresAt: Date.now() + 60000, user: receptionUser });

    try {
        await assert.rejects(
            () => ensureColumn(db, 'agh_rooms; DROP TABLE agh_bookings', 'col', 'INT'),
            /Invalid SQL identifier/
        );

        const customMigrations = [
            {
                version: '20261203_000_baseline',
                description: 'Already applied',
                async up() {
                    throw new Error('Should not re-run applied migration');
                }
            },
            {
                version: '20261203_099_sample_add_column',
                description: 'Sample additive column migration',
                async up(executor, helpers) {
                    const added = await helpers.ensureColumn(executor, 'agh_rooms', 'floor_zone', "VARCHAR(20) NOT NULL DEFAULT ''");
                    assert.equal(added, true);
                }
            }
        ];

        const firstRun = await runMigrations(customMigrations);
        assert.deepEqual(firstRun.applied, ['20261203_099_sample_add_column']);
        assert.deepEqual(firstRun.skipped, ['20261203_000_baseline']);
        assert.ok(executedLog.some(sql => sql.includes('CREATE TABLE IF NOT EXISTS agh_schema_migrations')));
        assert.ok(executedLog.some(sql => sql.includes('ALTER TABLE agh_rooms ADD COLUMN floor_zone')));

        const secondRun = await runMigrations(customMigrations);
        assert.deepEqual(secondRun.applied, []);
        assert.deepEqual(secondRun.skipped, ['20261203_000_baseline', '20261203_099_sample_add_column']);

        const recResp = await fetch(`${baseUrl}/api/admin/migrations`, {
            headers: { Cookie: 'agh_admin_session=mig-rec' }
        });
        assert.equal(recResp.status, 403);

        const mgrResp = await fetch(`${baseUrl}/api/admin/migrations`, {
            headers: { Cookie: 'agh_admin_session=mig-mgr' }
        });
        assert.equal(mgrResp.status, 200);
        const body = await mgrResp.json();
        assert.equal(body[0].version, '20261203_000_baseline');
    } finally {
        adminSessions.delete('mig-mgr');
        adminSessions.delete('mig-rec');
        db.query = originalQuery;
        db.execute = originalExecute;
    }
});

test('Phase 5.1 advanced housekeeping tasks, checklists, inspection roles, room state sync, and turnaround logs', async () => {
    const originalExecute = db.execute;
    const originalGetConnection = db.getConnection;

    const mgrUser = { id: 1, username: 'mgr.hk', fullName: 'Manager HK', role: 'manager' };
    const recUser = { id: 2, username: 'rec.hk', fullName: 'Reception HK', role: 'reception' };
    const hkUser = { id: 3, username: 'hk.staff', fullName: 'Housekeeper One', role: 'housekeeping' };
    const kitchenUser = { id: 4, username: 'kit.hk', fullName: 'Kitchen Blocked', role: 'kitchen' };
    adminSessions.set('hk51-mgr', { expiresAt: Date.now() + 60000, user: mgrUser });
    adminSessions.set('hk51-rec', { expiresAt: Date.now() + 60000, user: recUser });
    adminSessions.set('hk51-hk', { expiresAt: Date.now() + 60000, user: hkUser });
    adminSessions.set('hk51-kit', { expiresAt: Date.now() + 60000, user: kitchenUser });

    const room = { id: 41, roomNumber: '305', roomType: 'Suite', floor: 'Third Floor', housekeepingStatus: 'dirty', active: 1, assignedTo: '' };
    const staffMember = { id: 3, username: 'hk.staff', fullName: 'Housekeeper One', role: 'housekeeping', active: 1 };
    const tasks = [];
    const logs = [];

    db.execute = async (query, values) => {
        if (query.includes('FROM agh_staff') && query.includes('is_active = TRUE')) {
            return [[staffMember], []];
        }
        if (query.includes('FROM agh_housekeeping_tasks t')) {
            return [tasks.map(t => ({
                ...t,
                roomNumber: room.roomNumber,
                roomType: room.roomType,
                floor: room.floor,
                roomHousekeepingStatus: room.housekeepingStatus,
                bookingReference: null
            })), []];
        }
        if (query.includes('FROM agh_housekeeping_logs l')) {
            return [logs.map(l => ({
                ...l,
                roomNumber: room.roomNumber,
                roomType: room.roomType,
                floor: room.floor
            })), []];
        }
        throw new Error(`Unexpected Phase 5.1 execute query: ${query}`);
    };

    db.getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('FROM agh_rooms WHERE id = ? FOR UPDATE')) {
                return [values[0] === room.id ? [{ ...room }] : [], []];
            }
            if (query.includes('FROM agh_staff WHERE id = ? LIMIT 1')) {
                return [values[0] === staffMember.id ? [{ ...staffMember }] : [], []];
            }
            if (query.includes('INSERT INTO agh_housekeeping_tasks')) {
                const task = {
                    id: tasks.length + 1,
                    roomId: values[0],
                    bookingId: null,
                    taskType: values[1],
                    priority: values[2],
                    status: 'pending',
                    assignedStaffId: values[3],
                    assignedName: values[4],
                    checklistJson: values[5],
                    notes: values[6],
                    dueDate: values[7],
                    startedAt: null,
                    completedAt: null,
                    inspectedBy: '',
                    createdBy: values[8],
                    createdAt: '2026-12-03 10:00:00'
                };
                tasks.push(task);
                return [{ insertId: task.id }, []];
            }
            if (query.includes('UPDATE agh_rooms SET assigned_to = ?')) {
                room.assignedTo = values[0];
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('INSERT INTO agh_audit_logs')) return [{ insertId: 1 }, []];
            if (query.includes('FROM agh_housekeeping_tasks WHERE id = ? FOR UPDATE')) {
                const found = tasks.find(t => t.id === values[0]);
                return [found ? [{ ...found }] : [], []];
            }
            if (query.includes('UPDATE agh_housekeeping_tasks')) {
                const target = tasks.find(t => t.id === values[10]);
                if (target) {
                    target.status = values[0];
                    target.priority = values[1];
                    target.assignedStaffId = values[2];
                    target.assignedName = values[3];
                    target.checklistJson = values[4];
                    target.notes = values[5];
                    if (values[6]) target.startedAt = '2026-12-03 10:01:00';
                    if (values[7]) target.completedAt = '2026-12-03 10:05:00';
                    if (values[8]) target.inspectedBy = values[9];
                }
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('UPDATE agh_rooms SET housekeeping_status = ?, assigned_to = ?')) {
                room.housekeepingStatus = values[0];
                room.assignedTo = values[1];
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('GROUP BY floor')) return [[{ floor: 'Third Floor', units: 1 }], []];
            if (query.includes('FROM agh_bookings') && query.includes('check_out > ?')) return [[], []];
            if (query.includes('INSERT INTO agh_room_inventory')) return [{ affectedRows: 1 }, []];
            if (query.includes('INSERT INTO agh_housekeeping_logs')) {
                logs.push({
                    id: logs.length + 1,
                    roomId: values[0],
                    taskId: values[1],
                    previousStatus: values[2],
                    nextStatus: values[3],
                    changedBy: values[4],
                    notes: values[5],
                    createdAt: '2026-12-03 10:05:00'
                });
                return [{ insertId: logs.length }, []];
            }
            throw new Error(`Unexpected Phase 5.1 tx query: ${query}`);
        }
    });

    try {
        const kitDenied = await fetch(`${baseUrl}/api/admin/housekeeping/tasks`, {
            headers: { Cookie: 'agh_admin_session=hk51-kit' }
        });
        assert.equal(kitDenied.status, 403);

        const staffList = await fetch(`${baseUrl}/api/admin/housekeeping/staff`, {
            headers: { Cookie: 'agh_admin_session=hk51-hk' }
        });
        assert.equal(staffList.status, 200);
        assert.equal((await staffList.json())[0].username, 'hk.staff');

        const createTask = await fetch(`${baseUrl}/api/admin/housekeeping/tasks`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=hk51-rec' },
            body: JSON.stringify({
                roomId: room.id,
                taskType: 'deep_clean',
                priority: 'urgent',
                assignedStaffId: staffMember.id,
                notes: 'VIP arrival preparation'
            })
        });
        assert.equal(createTask.status, 201);
        const taskId = (await createTask.json()).id;

        const moveInspect = await fetch(`${baseUrl}/api/admin/housekeeping/tasks/${taskId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=hk51-hk' },
            body: JSON.stringify({ status: 'awaiting_inspection' })
        });
        assert.equal(moveInspect.status, 200);
        assert.equal((await moveInspect.json()).roomHousekeepingStatus, 'inspecting');
        assert.equal(room.housekeepingStatus, 'inspecting');

        const recCannotApprove = await fetch(`${baseUrl}/api/admin/housekeeping/tasks/${taskId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=hk51-rec' },
            body: JSON.stringify({ status: 'completed' })
        });
        assert.equal(recCannotApprove.status, 403);

        const incompleteChecklist = await fetch(`${baseUrl}/api/admin/housekeeping/tasks/${taskId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=hk51-mgr' },
            body: JSON.stringify({ status: 'completed' })
        });
        assert.equal(incompleteChecklist.status, 409);

        const completedChecklist = JSON.parse(tasks[0].checklistJson).map(item => ({ ...item, done: true }));
        const approveClean = await fetch(`${baseUrl}/api/admin/housekeeping/tasks/${taskId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=hk51-mgr' },
            body: JSON.stringify({ status: 'completed', checklist: completedChecklist })
        });
        assert.equal(approveClean.status, 200);
        assert.equal((await approveClean.json()).roomHousekeepingStatus, 'clean');
        assert.equal(room.housekeepingStatus, 'clean');

        const logsResp = await fetch(`${baseUrl}/api/admin/housekeeping/logs`, {
            headers: { Cookie: 'agh_admin_session=hk51-mgr' }
        });
        assert.equal(logsResp.status, 200);
        const fetchedLogs = await logsResp.json();
        assert.equal(fetchedLogs.length, 2);
        assert.equal(fetchedLogs[1].nextStatus, 'clean');
    } finally {
        adminSessions.delete('hk51-mgr');
        adminSessions.delete('hk51-rec');
        adminSessions.delete('hk51-hk');
        adminSessions.delete('hk51-kit');
        db.execute = originalExecute;
        db.getConnection = originalGetConnection;
    }
});

test('Phase 5.2 maintenance RBAC, room-offline reservation guard, housekeeping restoration, preventive assets, and single-expense sync', async () => {
    const originalExecute = db.execute;
    const originalGetConnection = db.getConnection;

    const mgrUser = { id: 1, username: 'mgr.mnt', fullName: 'Manager Mnt', role: 'manager' };
    const recUser = { id: 2, username: 'rec.mnt', fullName: 'Reception Mnt', role: 'reception' };
    const techUser = { id: 5, username: 'tech.mnt', fullName: 'Chief Engineer', role: 'maintenance' };
    const kitchenUser = { id: 4, username: 'kit.mnt', fullName: 'Kitchen Mnt', role: 'kitchen' };
    adminSessions.set('mnt52-mgr', { expiresAt: Date.now() + 60000, user: mgrUser });
    adminSessions.set('mnt52-rec', { expiresAt: Date.now() + 60000, user: recUser });
    adminSessions.set('mnt52-tech', { expiresAt: Date.now() + 60000, user: techUser });
    adminSessions.set('mnt52-kit', { expiresAt: Date.now() + 60000, user: kitchenUser });

    const room = { id: 88, roomNumber: '402', roomType: 'Suite', floor: 'Fourth Floor', housekeepingStatus: 'clean', active: 1 };
    let occupiedBookingRef = 'AGH-STAY999';
    const equipment = [
        { id: 12, assetCode: 'EQ-AC-402', name: 'Inverter AC', category: 'hvac', roomId: 88, locationLabel: 'Room 402', status: 'operational', nextServiceDate: '2020-01-01', serviceIntervalDays: 90 }
    ];
    const tickets = [];
    const maintenanceLogs = [];
    const hkLogs = [];
    const hkTasks = [];
    const expenses = [];

    db.execute = async (query, values) => {
        if (query.includes('FROM agh_maintenance_tickets t')) {
            return [tickets.map(t => ({
                ...t,
                roomNumber: t.roomId ? room.roomNumber : null,
                roomFloor: t.roomId ? room.floor : null,
                roomHousekeepingStatus: t.roomId ? room.housekeepingStatus : null,
                equipmentCode: t.equipmentId ? equipment[0].assetCode : null,
                equipmentName: t.equipmentId ? equipment[0].name : null
            })), []];
        }
        if (query.includes('FROM agh_equipment_assets WHERE status')) return [[...equipment], []];
        if (query.includes('FROM agh_maintenance_reports') || query.includes('AVG(CASE WHEN resolved_at')) {
            return [[{
                openTickets: tickets.filter(t => !['resolved', 'closed', 'cancelled'].includes(t.status)).length,
                urgentTickets: 0,
                resolvedInRange: 1,
                preventiveInRange: 1,
                correctiveInRange: 1,
                avgResolutionHours: 2.5
            }], []];
        }
        if (query.includes("COALESCE(SUM(housekeeping_status = 'maintenance')")) return [[{ roomsOffline: room.housekeepingStatus === 'maintenance' ? 1 : 0 }], []];
        if (query.includes('next_service_date < ?')) return [[{ overdueEquipment: 0, outOfServiceEquipment: 0 }], []];
        if (query.includes('GROUP BY issue_category')) return [[{ category: 'hvac', count: 1 }], []];
        if (query.includes("category = 'Maintenance' AND expense_date")) {
            return [[{ totalMaintenanceExpenses: expenses.reduce((s, e) => s + e.amount, 0) }], []];
        }
        throw new Error(`Unexpected Phase 5.2 execute: ${query}`);
    };

    db.getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('FROM agh_rooms WHERE id = ? FOR UPDATE')) {
                return [values[0] === room.id ? [{ ...room }] : [], []];
            }
            if (query.includes('FROM agh_equipment_assets WHERE id = ? FOR UPDATE')) {
                return [values[0] === equipment[0].id ? [{ ...equipment[0] }] : [], []];
            }
            if (query.includes('FROM agh_staff WHERE id = ? LIMIT 1')) {
                return [values[0] === techUser.id ? [{ id: techUser.id, fullName: techUser.fullName, active: 1 }] : [], []];
            }
            if (query.includes("b.status = 'checked_in'")) {
                return [occupiedBookingRef ? [{ bookingReference: occupiedBookingRef }] : [], []];
            }
            if (query.includes("UPDATE agh_rooms SET housekeeping_status = 'maintenance'")) {
                room.housekeepingStatus = 'maintenance';
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes("UPDATE agh_rooms SET housekeeping_status = 'dirty'")) {
                room.housekeepingStatus = 'dirty';
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('GROUP BY floor')) {
                return [[{ floor: 'Fourth Floor', units: room.housekeepingStatus === 'maintenance' ? 0 : 1 }], []];
            }
            if (query.includes('FROM agh_bookings') && query.includes('check_out > ?')) return [[], []];
            if (query.includes('INSERT INTO agh_room_inventory')) return [{ affectedRows: 1 }, []];
            if (query.includes('INSERT INTO agh_housekeeping_logs')) {
                hkLogs.push({ roomId: values[0], nextStatus: values[3] });
                return [{ insertId: hkLogs.length }, []];
            }
            if (query.includes('INSERT INTO agh_housekeeping_tasks')) {
                hkTasks.push({ id: hkTasks.length + 1, roomId: values[0] });
                return [{ insertId: hkTasks.length }, []];
            }
            if (query.includes('FROM agh_housekeeping_tasks') && query.includes('LIMIT 1')) return [[], []];
            if (query.includes('INSERT INTO agh_audit_logs')) return [{ insertId: 1 }, []];
            if (query.includes('INSERT INTO agh_maintenance_tickets')) {
                const isPreventiveInsert = query.includes("'preventive'");
                const ticket = isPreventiveInsert
                    ? {
                        id: tickets.length + 1,
                        ticketNumber: values[0],
                        roomId: values[1],
                        equipmentId: values[2],
                        locationLabel: values[3],
                        maintenanceType: 'preventive',
                        issueCategory: values[4],
                        priority: 'normal',
                        status: 'open',
                        title: values[5],
                        description: values[6],
                        takesRoomOffline: false,
                        assignedStaffId: null,
                        assignedName: '',
                        scheduledDate: values[7],
                        estimatedCost: 0,
                        actualCost: 0,
                        expenseId: null,
                        reportedBy: values[8],
                        resolvedBy: '',
                        resolutionNotes: '',
                        startedAt: null,
                        resolvedAt: null,
                        createdAt: '2026-12-03 10:00:00'
                    }
                    : {
                        id: tickets.length + 1,
                        ticketNumber: values[0],
                        roomId: values[1],
                        equipmentId: values[2],
                        locationLabel: values[3],
                        maintenanceType: values[4],
                        issueCategory: values[5],
                        priority: values[6],
                        status: values[7],
                        title: values[8],
                        description: values[9],
                        takesRoomOffline: Boolean(values[10]),
                        assignedStaffId: values[11],
                        assignedName: values[12],
                        scheduledDate: values[13],
                        estimatedCost: values[14],
                        actualCost: 0,
                        expenseId: null,
                        reportedBy: values[15],
                        resolvedBy: '',
                        resolutionNotes: '',
                        startedAt: null,
                        resolvedAt: null,
                        createdAt: '2026-12-03 10:00:00'
                    };
                tickets.push(ticket);
                return [{ insertId: ticket.id }, []];
            }
            if (query.includes('INSERT INTO agh_maintenance_logs')) {
                maintenanceLogs.push({ ticketId: values[0], nextStatus: values[4], actionType: values[5] });
                return [{ insertId: maintenanceLogs.length }, []];
            }
            if (query.includes('FROM agh_maintenance_tickets') && query.includes('takes_room_offline = TRUE')) {
                const blocking = tickets.find(t =>
                    t.roomId === values[0] && t.id !== (values.length > 1 ? values[1] : -1) &&
                    t.takesRoomOffline && ['open', 'assigned', 'in_progress', 'awaiting_parts'].includes(t.status)
                );
                return [blocking ? [{ id: blocking.id, ticketNumber: blocking.ticketNumber }] : [], []];
            }
            if (query.includes('FROM agh_maintenance_tickets WHERE id = ? FOR UPDATE')) {
                const found = tickets.find(t => t.id === values[0]);
                return [found ? [{ ...found }] : [], []];
            }
            if (query.includes('UPDATE agh_maintenance_tickets') && query.includes('SET status = ?')) {
                const target = tickets.find(t => t.id === values[11]);
                if (target) {
                    target.status = values[0];
                    target.priority = values[1];
                    target.assignedStaffId = values[2];
                    target.assignedName = values[3];
                    target.takesRoomOffline = Boolean(values[4]);
                    target.actualCost = values[5];
                    target.resolutionNotes = values[6];
                }
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('FROM agh_equipment_assets') && query.includes('next_service_date <= ?')) {
                return [[...equipment], []];
            }
            if (query.includes('FROM agh_maintenance_tickets') && query.includes("maintenance_type = 'preventive'")) {
                const dup = tickets.find(t => t.equipmentId === values[0] && t.maintenanceType === 'preventive' && ['open', 'assigned', 'in_progress', 'awaiting_parts'].includes(t.status));
                return [dup ? [{ id: dup.id }] : [], []];
            }
            if (query.includes('UPDATE agh_equipment_assets') && query.includes("status = 'operational'")) {
                equipment[0].lastServiceDate = values[0];
                equipment[0].nextServiceDate = values[1];
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('INSERT INTO agh_expenses')) {
                const exp = { id: expenses.length + 1, title: values[0], amount: values[1] };
                expenses.push(exp);
                return [{ insertId: exp.id }, []];
            }
            if (query.includes('UPDATE agh_maintenance_tickets SET actual_cost = ?, expense_id = ?')) {
                const target = tickets.find(t => t.id === values[2]);
                if (target) {
                    target.actualCost = values[0];
                    target.expenseId = values[1];
                }
                return [{ affectedRows: 1 }, []];
            }
            throw new Error(`Unexpected Phase 5.2 tx query: ${query}`);
        }
    });

    try {
        assert.equal((await fetch(`${baseUrl}/api/admin/maintenance/tickets`, {
            headers: { Cookie: 'agh_admin_session=mnt52-kit' }
        })).status, 403);

        assert.equal((await fetch(`${baseUrl}/api/admin/expenses`, {
            headers: { Cookie: 'agh_admin_session=mnt52-tech' }
        })).status, 403);

        const recOfflineDenied = await fetch(`${baseUrl}/api/admin/maintenance/tickets`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=mnt52-rec' },
            body: JSON.stringify({ roomId: room.id, title: 'Broken AC', takesRoomOffline: true })
        });
        assert.equal(recOfflineDenied.status, 403);

        const occupiedBlocked = await fetch(`${baseUrl}/api/admin/maintenance/tickets`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=mnt52-tech' },
            body: JSON.stringify({ roomId: room.id, title: 'Broken AC', issueCategory: 'hvac', priority: 'high', takesRoomOffline: true })
        });
        assert.equal(occupiedBlocked.status, 409);

        occupiedBookingRef = null;
        const offlineTicket = await fetch(`${baseUrl}/api/admin/maintenance/tickets`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=mnt52-tech' },
            body: JSON.stringify({
                roomId: room.id,
                equipmentId: equipment[0].id,
                title: 'AC fan motor replacement',
                issueCategory: 'hvac',
                priority: 'critical',
                takesRoomOffline: true,
                assignedStaffId: techUser.id,
                estimatedCost: 1500
            })
        });
        assert.equal(offlineTicket.status, 201);
        const ticketId = (await offlineTicket.json()).id;
        assert.equal(room.housekeepingStatus, 'maintenance');

        const hkBypassBlocked = await fetch(`${baseUrl}/api/admin/housekeeping/${room.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=mnt52-mgr' },
            body: JSON.stringify({ housekeepingStatus: 'clean' })
        });
        assert.equal(hkBypassBlocked.status, 409);

        const resolveResp = await fetch(`${baseUrl}/api/admin/maintenance/tickets/${ticketId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=mnt52-tech' },
            body: JSON.stringify({ status: 'resolved', actualCost: 1800, resolutionNotes: 'Replaced capacitor & tested cooling' })
        });
        assert.equal(resolveResp.status, 200);
        assert.equal((await resolveResp.json()).roomRestoredToDirty, true);
        assert.equal(room.housekeepingStatus, 'dirty');
        assert.equal(hkTasks.length, 1);

        const prevGen = await fetch(`${baseUrl}/api/admin/maintenance/preventive/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=mnt52-tech' },
            body: '{}'
        });
        assert.equal(prevGen.status, 201);
        assert.equal((await prevGen.json()).createdCount, 1);

        const prevDup = await fetch(`${baseUrl}/api/admin/maintenance/preventive/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=mnt52-tech' },
            body: '{}'
        });
        assert.equal((await prevDup.json()).createdCount, 0);

        const techCannotPostExp = await fetch(`${baseUrl}/api/admin/maintenance/tickets/${ticketId}/expense`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=mnt52-tech' },
            body: JSON.stringify({ amount: 1800 })
        });
        assert.equal(techCannotPostExp.status, 403);

        const mgrPostExp = await fetch(`${baseUrl}/api/admin/maintenance/tickets/${ticketId}/expense`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=mnt52-mgr' },
            body: JSON.stringify({ amount: 1800, notes: 'Vendor invoice #AC-402' })
        });
        assert.equal(mgrPostExp.status, 201);
        assert.equal(expenses.length, 1);

        const dupExp = await fetch(`${baseUrl}/api/admin/maintenance/tickets/${ticketId}/expense`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=mnt52-mgr' },
            body: JSON.stringify({ amount: 1800 })
        });
        assert.equal(dupExp.status, 409);

        const techReport = await (await fetch(`${baseUrl}/api/admin/maintenance/reports`, {
            headers: { Cookie: 'agh_admin_session=mnt52-tech' }
        })).json();
        assert.equal(techReport.totalMaintenanceExpenses, null);

        const mgrReport = await (await fetch(`${baseUrl}/api/admin/maintenance/reports`, {
            headers: { Cookie: 'agh_admin_session=mnt52-mgr' }
        })).json();
        assert.equal(mgrReport.totalMaintenanceExpenses, 1800);
    } finally {
        adminSessions.delete('mnt52-mgr');
        adminSessions.delete('mnt52-rec');
        adminSessions.delete('mnt52-tech');
        adminSessions.delete('mnt52-kit');
        db.execute = originalExecute;
        db.getConnection = originalGetConnection;
    }
});
