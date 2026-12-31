const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { after, before, test } = require('node:test');
const {
    app,
    createSchema,
    runMigrations,
    schemaMigrations,
    ensureColumn,
    assertDatabaseConfiguration,
    listenApplication,
    resolveDatabaseSslConfig,
    resolveMenuImageDirectory,
    db,
    adminSessions,
    customerSessions,
    hashSessionToken,
    setSessionPersistenceForTests,
    chapaClient,
    createNotification
} = require('./server');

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
    const adminLoginScript = fs.readFileSync(require.resolve('./admin-login.js'), 'utf8');
    assert.doesNotThrow(() => new vm.Script(adminLoginScript));
    const reviewsScript = fs.readFileSync(require.resolve('./reviews.js'), 'utf8');
    assert.doesNotThrow(() => new vm.Script(reviewsScript));
    const sandboxCheckScript = fs.readFileSync(require.resolve('./scripts/chapa-sandbox-check.js'), 'utf8');
    assert.doesNotThrow(() => new vm.Script(sandboxCheckScript));
});

test('development database configuration is isolated and fails closed', () => {
    const development = {
        NODE_ENV: 'development',
        DB_HOST: 'localhost',
        DB_USER: 'test-user',
        DB_PASSWORD: 'test-only-password',
        DB_NAME: 'hotel_reservation_dev',
        DEMO_DATA_MODE: 'true'
    };

    assert.equal(assertDatabaseConfiguration(development), true);
    assert.throws(() => assertDatabaseConfiguration({
        ...development,
        DB_NAME: 'hotel_reservation'
    }), /Development mode requires/);
    assert.throws(() => assertDatabaseConfiguration({
        ...development,
        DB_HOST: '127.0.0.1'
    }), /Development mode requires/);
    assert.throws(() => assertDatabaseConfiguration({
        ...development,
        DEMO_DATA_MODE: undefined
    }), /Development mode requires/);
    assert.throws(() => assertDatabaseConfiguration({
        ...development,
        NODE_ENV: undefined
    }), /NODE_ENV explicitly/);
    assert.throws(() => assertDatabaseConfiguration({
        ...development,
        DB_PASSWORD: undefined
    }), /Set DB_HOST/);

    assert.equal(assertDatabaseConfiguration({
        ...development,
        NODE_ENV: 'production',
        DB_HOST: 'db.example.invalid',
        DB_NAME: 'hotel_reservation',
        DEMO_DATA_MODE: 'false'
    }), true);
    assert.throws(() => assertDatabaseConfiguration({
        ...development,
        NODE_ENV: 'production'
    }), /Production mode cannot use/);
});

test('development mode rejects the production database before creating the pool', () => {
    const result = spawnSync(process.execPath, ['-e', "require('./server')"], {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: {
            ...process.env,
            NODE_ENV: 'development',
            DB_HOST: 'localhost',
            DB_NAME: 'hotel_reservation',
            DEMO_DATA_MODE: 'true'
        }
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Development mode requires DB_HOST=localhost/);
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
        assert.match(
            statements.find(statement => statement.includes('CREATE TABLE IF NOT EXISTS agh_restaurant_orders')),
            /special_instructions VARCHAR\(500\) NULL/
        );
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

test('availability counts active physical rooms, excludes maintenance, and subtracts overlapping reservations', async () => {
    const execute = db.execute;
    db.execute = async (query, values) => {
        if (query.includes('SELECT nightly_rate')) return [[{ nightlyRate: 2400 }], []];
        if (query.includes('FROM agh_rooms r')) {
            assert.match(query, /r\.is_active = TRUE/);
            assert.match(query, /r\.housekeeping_status IN \('clean', 'dirty', 'cleaning', 'inspecting'\)/);
            assert.match(query, /LEAST\(COUNT\(r\.id\), COALESCE\(MAX\(i\.total_units\)/);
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

test('availability never exceeds active physical room records', async () => {
    const execute = db.execute;
    db.execute = async query => {
        if (query.includes('SELECT nightly_rate')) return [[{ nightlyRate: 1800 }], []];
        if (query.includes('FROM agh_rooms r')) {
            assert.match(query, /LEFT JOIN agh_room_inventory/);
            assert.match(query, /r\.is_active = TRUE/);
            assert.match(query, /r\.housekeeping_status IN \('clean', 'dirty', 'cleaning', 'inspecting'\)/);
            return [[], []];
        }
        throw new Error(`Unexpected availability query: ${query}`);
    };
    try {
        const checkIn = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
        const checkOut = new Date(Date.now() + 8 * 86400000).toISOString().slice(0, 10);
        const query = new URLSearchParams({
            roomType: 'Standard Room',
            checkIn,
            checkOut,
            roomCount: '1'
        });
        const response = await fetch(`${baseUrl}/api/booking-availability?${query}`);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
            available: false,
            availableRooms: 0,
            nightlyRate: 1800,
            nights: 1
        });
    } finally {
        db.execute = execute;
    }
});

test('room catalog returns database-backed rates with numeric values', async () => {
    const execute = db.execute;
    db.execute = async () => [[
        { roomType: 'Standard Room', nightlyRate: 1800, capacity: 2 },
        { roomType: 'Deluxe Room', nightlyRate: 2600, capacity: 2 },
        { roomType: 'VIP Suite', nightlyRate: 5200, capacity: 4 }
    ], []];
    try {
        const response = await fetch(`${baseUrl}/api/booking-rooms`);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), [
            { roomType: 'Standard Room', nightlyRate: 1800, capacity: 2 },
            { roomType: 'Deluxe Room', nightlyRate: 2600, capacity: 2 },
            { roomType: 'VIP Suite', nightlyRate: 5200, capacity: 4 }
        ]);
    } finally {
        db.execute = execute;
    }
});

test('room catalog marks rates as demo only for the guarded local development database', async () => {
    const execute = db.execute;
    const envKeys = ['NODE_ENV', 'DB_NAME', 'DB_HOST', 'DEMO_DATA_MODE'];
    const originalEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
    db.execute = async () => [[{
        roomType: 'Standard Room',
        nightlyRate: 1500,
        capacity: 2
    }], []];
    try {
        process.env.NODE_ENV = 'development';
        process.env.DB_NAME = 'hotel_reservation_dev';
        process.env.DB_HOST = 'localhost';
        process.env.DEMO_DATA_MODE = 'true';
        const demoResponse = await fetch(`${baseUrl}/api/booking-rooms`);
        assert.deepEqual(await demoResponse.json(), [{
            roomType: 'Standard Room',
            nightlyRate: 1500,
            capacity: 2,
            isDemoData: true
        }]);

        process.env.NODE_ENV = 'production';
        const productionResponse = await fetch(`${baseUrl}/api/booking-rooms`);
        assert.deepEqual(await productionResponse.json(), [{
            roomType: 'Standard Room',
            nightlyRate: 1500,
            capacity: 2
        }]);
    } finally {
        db.execute = execute;
        for (const [key, value] of Object.entries(originalEnv)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
});

test('public availability returns database-backed prices for Standard, Deluxe, and VIP rooms', async () => {
    const execute = db.execute;
    const nightlyRates = new Map([
        ['Standard Room', 1800],
        ['Deluxe Room', 2600],
        ['VIP Suite', 5200]
    ]);
    db.execute = async (query, values) => {
        if (query.includes('SELECT nightly_rate')) {
            return [[{ nightlyRate: nightlyRates.get(values[0]) }], []];
        }
        if (query.includes('FROM agh_rooms r')) {
            return [[{ floor: 'Second Floor', totalUnits: 2 }], []];
        }
        if (query.includes('SELECT assigned_floor')) return [[], []];
        throw new Error(`Unexpected public availability query: ${query}`);
    };
    try {
        const checkIn = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
        const checkOut = new Date(Date.now() + 8 * 86400000).toISOString().slice(0, 10);
        for (const [roomType, nightlyRate] of nightlyRates) {
            const query = new URLSearchParams({
                roomType,
                checkIn,
                checkOut,
                roomCount: '1'
            });
            const response = await fetch(`${baseUrl}/api/booking-availability?${query}`);
            assert.equal(response.status, 200, roomType);
            assert.deepEqual(await response.json(), {
                available: true,
                availableRooms: 2,
                nightlyRate,
                nights: 1
            }, roomType);
        }
    } finally {
        db.execute = execute;
    }
});

test('food and drinks APIs return the configured menu as JSON', async () => {
    const execute = db.execute;
    const menuQueries = [];
    db.execute = async (query, values) => {
        menuQueries.push(query);
        return [[{
            id: values[0] === 'food' ? 1 : 2,
            name: values[0] === 'food' ? 'Breakfast' : 'Coffee',
            description: 'Prepared fresh',
            category: values[0] === 'food' ? 'Ethiopian Breakfast' : 'Hot Drinks',
            price: values[0] === 'food' ? 250 : 90,
            image: ''
        }], []];
    };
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
        assert.ok(menuQueries.every(query =>
            query.includes('is_available = TRUE') && query.includes('is_demo = FALSE')
        ));
        assert.equal(food.headers.get('X-Menu-Pricing-Mode'), 'standard');
    } finally {
        db.execute = execute;
    }
});

test('menu prices are manager-controlled and kitchen staff can only change availability', async () => {
    const originalExecute = db.execute;
    const manager = { id: 501, username: 'menu.manager', fullName: 'Menu Manager', role: 'manager' };
    const kitchen = { id: 502, username: 'menu.kitchen', fullName: 'Menu Kitchen', role: 'kitchen' };
    adminSessions.set('menu-manager', { expiresAt: Date.now() + 60000, user: manager });
    adminSessions.set('menu-kitchen', { expiresAt: Date.now() + 60000, user: kitchen });
    const writes = [];
    db.execute = async (query, values) => {
        writes.push({ query, values });
        if (query.includes('SELECT id FROM agh_menu_categories')) return [[{ id: 3 }], []];
        if (query.includes('INSERT INTO agh_menu_categories')) return [{ insertId: 3 }, []];
        if (query.includes('INSERT INTO agh_menu_items')) return [{ insertId: 45 }, []];
        if (query.includes('UPDATE agh_menu_items SET is_available')) return [{ affectedRows: 1 }, []];
        throw new Error(`Unexpected menu authorization query: ${query}`);
    };
    const authorized = (role, url, options = {}) => fetch(`${baseUrl}${url}`, {
        ...options,
        headers: {
            'Content-Type': 'application/json',
            ...(options.headers || {}),
            Cookie: `agh_admin_session=menu-${role}`
        }
    });
    try {
        const body = {
            type: 'drink',
            name: 'Demo Tea',
            description: 'Freshly brewed tea for the menu test.',
            category: 'Hot Drinks',
            price: 12.34,
            image: ''
        };
        const unauthenticated = await postJson('/api/admin/menu', body);
        assert.equal(unauthenticated.status, 401);

        const created = await authorized('manager', '/api/admin/menu', {
            method: 'POST',
            body: JSON.stringify(body)
        });
        assert.equal(created.status, 201);
        const insert = writes.find(entry => entry.query.includes('INSERT INTO agh_menu_items'));
        assert.equal(insert.values[4], 12.34);
        assert.equal(insert.values[8], false);

        const kitchenPriceChange = await authorized('kitchen', '/api/admin/menu/45', {
            method: 'PUT',
            body: JSON.stringify({ ...body, price: 999.99, active: true, available: true })
        });
        assert.equal(kitchenPriceChange.status, 403);

        const availability = await authorized('kitchen', '/api/admin/menu/45', {
            method: 'PATCH',
            body: JSON.stringify({ available: false })
        });
        assert.equal(availability.status, 200);
        assert.ok(writes.some(entry => entry.query.includes('UPDATE agh_menu_items SET is_available')));

        const category = await authorized('manager', '/api/admin/menu/categories', {
            method: 'POST',
            body: JSON.stringify({ name: 'Seasonal Specials' })
        });
        assert.equal(category.status, 201);
        assert.deepEqual(await category.json(), { id: 3, name: 'Seasonal Specials' });
        const kitchenCategory = await authorized('kitchen', '/api/admin/menu/categories', {
            method: 'POST',
            body: JSON.stringify({ name: 'Kitchen Special' })
        });
        assert.equal(kitchenCategory.status, 403);
    } finally {
        adminSessions.delete('menu-manager');
        adminSessions.delete('menu-kitchen');
        db.execute = originalExecute;
    }
});

test('menu image uploads require manager authorization and validate image signatures', async () => {
    const manager = { id: 503, username: 'image.manager', fullName: 'Image Manager', role: 'manager' };
    adminSessions.set('menu-image-manager', { expiresAt: Date.now() + 60000, user: manager });
    let uploadedPath = '';
    try {
        const unauthorized = await fetch(`${baseUrl}/api/admin/menu/images`, {
            method: 'POST',
            headers: { 'Content-Type': 'image/png' },
            body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        });
        assert.equal(unauthorized.status, 401);

        const invalidImage = await fetch(`${baseUrl}/api/admin/menu/images`, {
            method: 'POST',
            headers: {
                'Content-Type': 'image/png',
                Cookie: 'agh_admin_session=menu-image-manager'
            },
            body: Buffer.from('not an image')
        });
        assert.equal(invalidImage.status, 415);

        const oversizedImage = await fetch(`${baseUrl}/api/admin/menu/images`, {
            method: 'POST',
            headers: {
                'Content-Type': 'image/png',
                Cookie: 'agh_admin_session=menu-image-manager'
            },
            body: Buffer.alloc(5 * 1024 * 1024 + 1)
        });
        assert.equal(oversizedImage.status, 413);

        const uploaded = await fetch(`${baseUrl}/api/admin/menu/images`, {
            method: 'POST',
            headers: {
                'Content-Type': 'image/png',
                Cookie: 'agh_admin_session=menu-image-manager'
            },
            body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        });
        assert.equal(uploaded.status, 201);
        const result = await uploaded.json();
        assert.match(result.image, /^\/menu-images\/[a-f0-9]{32}\.png$/);
        uploadedPath = path.join(__dirname, 'uploads', 'menu', path.basename(result.image));

        const imageResponse = await fetch(`${baseUrl}${result.image}`);
        assert.equal(imageResponse.status, 200);
        assert.match(imageResponse.headers.get('content-type'), /image\/png/);
        assert.match(imageResponse.headers.get('x-content-type-options'), /nosniff/);
    } finally {
        adminSessions.delete('menu-image-manager');
        if (uploadedPath && fs.existsSync(uploadedPath)) fs.unlinkSync(uploadedPath);
    }
});

test('menu categories rename item references and cannot be deleted while menu items use them', async () => {
    const originalGetConnection = db.getConnection;
    const categories = new Map([
        [1, 'Hot Drinks'],
        [2, 'Unused Category']
    ]);
    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('SELECT name FROM agh_menu_categories')) {
                return [categories.has(values[0]) ? [{ name: categories.get(values[0]) }] : [], []];
            }
            if (query.includes('UPDATE agh_menu_categories SET name')) {
                categories.set(values[1], values[0]);
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('UPDATE agh_menu_items SET category')) {
                assert.deepEqual(values, ['Warm Drinks', 'Hot Drinks']);
                return [{ affectedRows: 2 }, []];
            }
            if (query.includes('SELECT id FROM agh_menu_items WHERE category')) {
                return [values[0] === 'Warm Drinks' ? [{ id: 8 }] : [], []];
            }
            if (query.includes('DELETE FROM agh_menu_categories')) {
                categories.delete(values[0]);
                return [{ affectedRows: 1 }, []];
            }
            throw new Error(`Unexpected category transaction query: ${query}`);
        }
    };
    const manager = { id: 504, username: 'category.manager', fullName: 'Category Manager', role: 'manager' };
    adminSessions.set('menu-category-manager', { expiresAt: Date.now() + 60000, user: manager });
    db.getConnection = async () => connection;
    const authorized = (url, options = {}) => fetch(`${baseUrl}${url}`, {
        ...options,
        headers: {
            'Content-Type': 'application/json',
            ...(options.headers || {}),
            Cookie: 'agh_admin_session=menu-category-manager'
        }
    });
    try {
        const rename = await authorized('/api/admin/menu/categories/1', {
            method: 'PUT',
            body: JSON.stringify({ name: 'Warm Drinks' })
        });
        assert.equal(rename.status, 200);

        const usedCategory = await authorized('/api/admin/menu/categories/1', { method: 'DELETE' });
        assert.equal(usedCategory.status, 409);

        const unusedCategory = await authorized('/api/admin/menu/categories/2', { method: 'DELETE' });
        assert.equal(unusedCategory.status, 200);
        assert.deepEqual(await unusedCategory.json(), { deleted: true });
        assert.deepEqual(Array.from(categories.entries()), [[1, 'Warm Drinks']]);
    } finally {
        adminSessions.delete('menu-category-manager');
        db.getConnection = originalGetConnection;
    }
});

test('deleting menu items archives order history and removes only unreferenced items', async () => {
    const originalGetConnection = db.getConnection;
    let archived = 0;
    let deleted = 0;
    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('SELECT id FROM agh_menu_items')) {
                return [[{ id: Number(values[0]) }], []];
            }
            if (query.includes('SELECT id FROM agh_restaurant_order_items')) {
                return [Number(values[0]) === 77 ? [{ id: 1 }] : [], []];
            }
            if (query.includes('UPDATE agh_menu_items SET is_active = FALSE')) {
                archived += 1;
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('DELETE FROM agh_menu_items')) {
                deleted += 1;
                return [{ affectedRows: 1 }, []];
            }
            throw new Error(`Unexpected menu delete query: ${query}`);
        }
    };
    const manager = { id: 505, username: 'delete.manager', fullName: 'Delete Manager', role: 'manager' };
    adminSessions.set('menu-delete-manager', { expiresAt: Date.now() + 60000, user: manager });
    db.getConnection = async () => connection;
    const authorized = id => fetch(`${baseUrl}/api/admin/menu/${id}`, {
        method: 'DELETE',
        headers: { Cookie: 'agh_admin_session=menu-delete-manager' }
    });
    try {
        const withHistory = await authorized(77);
        assert.equal(withHistory.status, 200);
        assert.deepEqual(await withHistory.json(), { deleted: false, archived: true });
        const withoutHistory = await authorized(78);
        assert.equal(withoutHistory.status, 200);
        assert.deepEqual(await withoutHistory.json(), { deleted: true, archived: false });
        assert.equal(archived, 1);
        assert.equal(deleted, 1);
    } finally {
        adminSessions.delete('menu-delete-manager');
        db.getConnection = originalGetConnection;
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
            if (query.includes('FROM agh_rooms r')) {
                return [[{ floor: 'Second Floor', totalUnits: 3 }], []];
            }
            if (query.includes('SELECT assigned_floor')) return [[], []];
            if (query.includes('INSERT INTO agh_bookings')) return [{ insertId: 1 }, []];
            if (query.includes('agh_notifications') || query.includes('agh_customer_bookings') || query.includes('agh_customers')) {
                return [[{ affectedRows: 1 }], []];
            }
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

test('restaurant orders recalculate decimal totals from current database prices', async () => {
    const originalGetConnection = db.getConnection;
    let committed = false;
    let orderTotalStored;
    let itemUnitPriceStored;
    let orderSpecialInstructionsStored;
    const connection = {
        beginTransaction: async () => {},
        commit: async () => { committed = true; },
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('SELECT id, name, price')) {
                return [[{ id: 21, name: 'Coffee', price: 90.75 }], []];
            }
            if (query.includes('INSERT INTO agh_restaurant_orders')) {
                orderTotalStored = values[6];
                orderSpecialInstructionsStored = values[7];
                return [{ insertId: 7 }, []];
            }
            if (query.includes('INSERT INTO agh_restaurant_order_items')) {
                itemUnitPriceStored = values[3];
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('agh_notifications')) return [{ affectedRows: 1 }, []];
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
            specialInstructions: '  No onions.\r\nLess spicy.\u0000  ',
            items: [{ foodId: 21, quantity: 2, price: 0.01 }]
        });
        const result = await response.json();
        assert.equal(response.status, 201);
        assert.match(result.orderNumber, /^FOOD-[A-F0-9]{10}$/);
        assert.equal(result.totalPrice, 181.5);
        assert.equal(orderTotalStored, 181.5);
        assert.equal(orderSpecialInstructionsStored, 'No onions.\nLess spicy.');
        assert.equal(itemUnitPriceStored, 90.75);
        assert.equal(committed, true);
    } finally {
        db.getConnection = originalGetConnection;
    }
});

test('restaurant orders accept omitted, empty, and maximum-length special instructions', async () => {
    const originalGetConnection = db.getConnection;
    const storedInstructions = [];
    let insertId = 0;
    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('SELECT id, name, price')) {
                return [[{ id: 21, name: 'Coffee', price: 90.75 }], []];
            }
            if (query.includes('INSERT INTO agh_restaurant_orders')) {
                storedInstructions.push(values[7]);
                return [{ insertId: ++insertId }, []];
            }
            if (query.includes('INSERT INTO agh_restaurant_order_items')) {
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('agh_notifications')) return [{ affectedRows: 1 }, []];
            throw new Error(`Unexpected restaurant query: ${query}`);
        }
    };
    db.getConnection = async () => connection;
    const baseOrder = {
        customerName: 'Hotel Guest',
        phone: '+251 911 000 000',
        serviceType: 'takeaway',
        items: [{ foodId: 21, quantity: 1 }]
    };
    try {
        const omitted = await postJson('/api/orders', baseOrder);
        assert.equal(omitted.status, 201);

        const empty = await postJson('/api/orders', { ...baseOrder, specialInstructions: ' \n\t ' });
        assert.equal(empty.status, 201);

        const maximum = 'A'.repeat(500);
        const maxLength = await postJson('/api/orders', {
            ...baseOrder,
            specialInstructions: maximum
        });
        assert.equal(maxLength.status, 201);
        assert.deepEqual(storedInstructions, [null, null, maximum]);
    } finally {
        db.getConnection = originalGetConnection;
    }
});

test('restaurant order instructions reject excessive or non-string input before database access', async () => {
    const originalGetConnection = db.getConnection;
    let connectionAttempts = 0;
    db.getConnection = async () => {
        connectionAttempts += 1;
        throw new Error('Invalid instruction payload must be rejected before database access.');
    };
    const baseOrder = {
        customerName: 'Hotel Guest',
        phone: '+251 911 000 000',
        serviceType: 'takeaway',
        items: [{ foodId: 21, quantity: 1 }]
    };
    try {
        const excessive = await postJson('/api/orders', {
            ...baseOrder,
            specialInstructions: 'A'.repeat(501)
        });
        assert.equal(excessive.status, 400);

        const invalidType = await postJson('/api/orders', {
            ...baseOrder,
            specialInstructions: ['No onions']
        });
        assert.equal(invalidType.status, 400);
        assert.equal(connectionAttempts, 0);
    } finally {
        db.getConnection = originalGetConnection;
    }
});

test('manager and kitchen order dashboards receive instructions and handle historical NULL values', async () => {
    const originalExecute = db.execute;
    const orders = [
        {
            id: 7,
            orderNumber: 'FOOD-INSTR0001',
            customerName: 'Current Guest',
            phone: '+251 911 000 000',
            serviceType: 'takeaway',
            roomNumber: '',
            tableNumber: null,
            totalPrice: 90.75,
            specialInstructions: 'No onions.',
            status: 'pending',
            createdAt: '2026-12-04 10:00:00'
        },
        {
            id: 8,
            orderNumber: 'FOOD-INSTR0002',
            customerName: 'Earlier Guest',
            phone: '+251 911 000 001',
            serviceType: 'dine-in',
            roomNumber: '',
            tableNumber: 4,
            totalPrice: 90.75,
            specialInstructions: null,
            status: 'pending',
            createdAt: '2026-12-03 10:00:00'
        }
    ];
    db.execute = async query => {
        if (query.includes('FROM agh_restaurant_orders ORDER BY created_at DESC LIMIT 200')) {
            return [orders, []];
        }
        if (query.includes('FROM agh_restaurant_order_items')) {
            return [[
                { orderId: 7, name: 'Coffee', unitPrice: 90.75, quantity: 1 },
                { orderId: 8, name: 'Coffee', unitPrice: 90.75, quantity: 1 }
            ], []];
        }
        throw new Error(`Unexpected restaurant dashboard query: ${query}`);
    };
    const manager = { id: 506, username: 'orders.manager', fullName: 'Orders Manager', role: 'manager' };
    const kitchen = { id: 507, username: 'orders.kitchen', fullName: 'Orders Kitchen', role: 'kitchen' };
    adminSessions.set('order-instructions-manager', { expiresAt: Date.now() + 60000, user: manager });
    adminSessions.set('order-instructions-kitchen', { expiresAt: Date.now() + 60000, user: kitchen });
    try {
        for (const token of ['order-instructions-manager', 'order-instructions-kitchen']) {
            const response = await fetch(`${baseUrl}/api/admin/orders`, {
                headers: { Cookie: `agh_admin_session=${token}` }
            });
            assert.equal(response.status, 200);
            const result = await response.json();
            assert.equal(result[0].specialInstructions, 'No onions.');
            assert.equal(result[1].specialInstructions, null);
        }
    } finally {
        adminSessions.delete('order-instructions-manager');
        adminSessions.delete('order-instructions-kitchen');
        db.execute = originalExecute;
    }
});

test('staff dashboard renders special instructions as text and labels historical orders without them', async () => {
    const source = fs.readFileSync(require.resolve('./admin.js'), 'utf8');
    const makeElementStart = source.indexOf('function makeElement(tag, className, value) {');
    const makeElementEnd = source.indexOf('\nfunction formatEtb(', makeElementStart);
    const loadOrdersStart = source.indexOf('async function loadOrders() {');
    const loadOrdersEnd = source.indexOf('\nasync function loadReviews()', loadOrdersStart);
    assert.ok(makeElementStart >= 0 && makeElementEnd > makeElementStart);
    assert.ok(loadOrdersStart >= 0 && loadOrdersEnd > loadOrdersStart);

    function createNode(tag) {
        return {
            tag,
            className: '',
            textContent: '',
            children: [],
            value: '',
            appendChild(child) { this.children.push(child); return child; },
            append(...children) { this.children.push(...children); },
            addEventListener() {}
        };
    }
    const orderList = createNode('div');
    orderList.replaceChildren = function (...children) { this.children = children; };
    const orders = [
        {
            orderNumber: 'FOOD-HTML000001',
            customerName: 'Guest',
            phone: '09110000000',
            serviceType: 'takeaway',
            roomNumber: '',
            tableNumber: null,
            items: [],
            totalPrice: 0,
            createdAt: '2026-12-04 10:00:00',
            status: 'pending',
            specialInstructions: '<img src=x onerror=alert(1)>'
        },
        {
            orderNumber: 'FOOD-HTML000002',
            customerName: 'Earlier Guest',
            phone: '09110000001',
            serviceType: 'takeaway',
            roomNumber: '',
            tableNumber: null,
            items: [],
            totalPrice: 0,
            createdAt: '2026-12-03 10:00:00',
            status: 'pending',
            specialInstructions: null
        }
    ];
    const context = {
        document: {
            createElement: createNode,
            getElementById: id => id === 'orderList' ? orderList : null
        },
        request: async () => orders,
        makeElement: undefined,
        createSelect: (values, selected) => Object.assign(createNode('select'), { value: selected }),
        formatMenuEtb: value => String(value),
        showMessage() {},
        dashboardMessage: {}
    };
    const rendererSource = [
        source.slice(makeElementStart, makeElementEnd),
        source.slice(loadOrdersStart, loadOrdersEnd),
        'loadOrders()'
    ].join('\n');
    await vm.runInNewContext(rendererSource, context);

    const instructionNodes = orderList.children.map(card =>
        card.children.find(child => child.className === 'restaurant-order-instructions')
    );
    assert.equal(instructionNodes[0].textContent, 'Special instructions: <img src=x onerror=alert(1)>');
    assert.equal(instructionNodes[0].children.length, 0);
    assert.equal(instructionNodes[1].textContent, 'No special instructions provided.');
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
            if (query.includes('agh_notifications')) return [{ affectedRows: 1 }, []];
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
            if (query.includes('agh_customer_bookings') || query.includes('agh_notifications')) return [[], []];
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

test('review submissions require a customer session and restaurant orders reject invalid payloads', async () => {
    const review = await postJson('/api/customer/reviews', { rating: 7, reviewText: 'short' });
    const order = await postJson('/api/orders', { customerName: 'Guest', items: [] });
    assert.equal(review.status, 401);
    assert.equal(order.status, 400);
    assert.match(review.headers.get('content-type'), /application\/json/);
    assert.match(order.headers.get('content-type'), /application\/json/);
});

test('verified-stay reviews validate ratings, isolate customer ownership, and remain pending moderation', async () => {
    const execute = db.execute;
    const getConnection = db.getConnection;
    const customerA = { id: 21, fullName: 'Hotel Guest A', email: 'guest.a@example.test' };
    const customerB = { id: 22, fullName: 'Hotel Guest B', email: 'guest.b@example.test' };
    customerSessions.set('review-customer-a', { expiresAt: Date.now() + 60000, customer: customerA });
    customerSessions.set('review-customer-b', { expiresAt: Date.now() + 60000, customer: customerB });
    let reviewed = false;
    let insertValues;
    let connectionCount = 0;
    const ownReviewRows = customerId => customerId === customerA.id && reviewed
        ? [{
            id: 8,
            bookingId: 42,
            rating: 5,
            cleanlinessRating: 4,
            serviceRating: 5,
            foodRating: 3,
            reviewText: '<img src=x onerror=alert(1)> A thoughtful stay.',
            status: 'pending',
            adminResponse: null,
            createdAt: '2026-12-01 10:00:00',
            respondedAt: null
        }]
        : [];
    db.execute = async (query, values) => {
        if (query.includes('COUNT(*) AS reviewCount')) {
            return [[{ reviewCount: 1, averageRating: 5 }], []];
        }
        if (query.includes('FROM agh_reviews WHERE status = \'published\'')) {
            return [[{
                rating: 5,
                cleanlinessRating: 4,
                serviceRating: 5,
                foodRating: 3,
                verifiedStay: 1,
                reviewText: '<img src=x onerror=alert(1)> A thoughtful stay.',
                createdAt: '2026-12-01 10:00:00'
            }], []];
        }
        if (query.includes('FROM agh_bookings b')) {
            return [reviewed ? [] : [{
                id: 42,
                bookingReference: 'AGH-REVIEW0001',
                roomType: 'Suite',
                checkOut: '2026-11-30'
            }], []];
        }
        if (query.includes('FROM agh_reviews WHERE customer_id = ?')) {
            return [ownReviewRows(values[0]), []];
        }
        throw new Error(`Unexpected review query: ${query}`);
    };
    db.getConnection = async () => {
        connectionCount += 1;
        return {
            beginTransaction: async () => {},
            commit: async () => { reviewed = true; },
            rollback: async () => {},
            release: () => {},
            execute: async (query, values) => {
                if (query.includes('FROM agh_bookings b')) {
                    if (values[0] !== 42 || values[1] !== customerA.id || values[2] !== customerA.email) {
                        return [[], []];
                    }
                    return [[{ id: 42, alreadyReviewed: reviewed ? 1 : 0 }], []];
                }
                if (query.includes('INSERT INTO agh_reviews')) {
                    insertValues = values;
                    return [{ insertId: 1, affectedRows: 1 }, []];
                }
                if (query.includes('agh_notifications')) return [{ affectedRows: 1 }, []];
                throw new Error(`Unexpected review transaction query: ${query}`);
            }
        };
    };
    try {
        const unauthorized = await postJson('/api/customer/reviews', {
            bookingId: 42,
            rating: 5,
            cleanlinessRating: 4,
            serviceRating: 5,
            foodRating: 3,
            reviewText: 'A thoughtful stay.'
        });
        assert.equal(unauthorized.status, 401);

        const cookieA = 'agh_customer_session=review-customer-a';
        const sendReview = (body, cookie = cookieA) => fetch(`${baseUrl}/api/customer/reviews`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify(body)
        });
        const invalid = await sendReview({
            bookingId: 42,
            rating: 6,
            cleanlinessRating: 4,
            serviceRating: 5,
            foodRating: 3,
            reviewText: 'A thoughtful stay.'
        });
        assert.equal(invalid.status, 400);
        const emptyFeedback = await sendReview({
            bookingId: 42,
            rating: 5,
            cleanlinessRating: 4,
            serviceRating: 5,
            foodRating: 3,
            reviewText: '        '
        });
        assert.equal(emptyFeedback.status, 400);
        const invalidAuthorized = await sendReview({
            bookingId: 42,
            rating: 5,
            cleanlinessRating: 4,
            serviceRating: 5,
            foodRating: 3,
            reviewText: 'x'.repeat(1001)
        });
        assert.equal(invalidAuthorized.status, 400);
        assert.equal(connectionCount, 0);

        const maximumFeedback = await sendReview({
            bookingId: 43,
            rating: 5,
            cleanlinessRating: 4,
            serviceRating: 5,
            foodRating: 3,
            reviewText: 'x'.repeat(1000)
        });
        assert.equal(maximumFeedback.status, 403);
        assert.equal(connectionCount, 1);
        connectionCount = 0;

        const eligible = await fetch(`${baseUrl}/api/customer/reviews/eligible-bookings`, {
            headers: { Cookie: cookieA }
        });
        assert.equal(eligible.status, 200);
        assert.equal((await eligible.json())[0].id, 42);

        const foreignBooking = await sendReview({
            bookingId: 42,
            rating: 5,
            cleanlinessRating: 4,
            serviceRating: 5,
            foodRating: 3,
            reviewText: 'A thoughtful stay.'
        }, 'agh_customer_session=review-customer-b');
        assert.equal(foreignBooking.status, 403);

        const submitted = await fetch(`${baseUrl}/api/customer/reviews`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookieA },
            body: JSON.stringify({
                bookingId: 42,
                rating: 5,
                cleanlinessRating: 4,
                serviceRating: 5,
                foodRating: 3,
                reviewText: '  <img src=x onerror=alert(1)> A thoughtful stay.  ',
                customerId: 999,
                guestName: 'Impersonated Guest',
                status: 'published'
            })
        });
        assert.equal(submitted.status, 201);
        assert.deepEqual(await submitted.json(), { status: 'pending' });
        assert.deepEqual(insertValues, [
            customerA.fullName,
            5,
            '<img src=x onerror=alert(1)> A thoughtful stay.',
            customerA.id,
            42,
            4,
            5,
            3
        ]);

        const myReviews = await fetch(`${baseUrl}/api/customer/reviews`, {
            headers: { Cookie: cookieA }
        });
        assert.equal((await myReviews.json())[0].status, 'pending');
        const otherCustomerReviews = await fetch(`${baseUrl}/api/customer/reviews`, {
            headers: { Cookie: 'agh_customer_session=review-customer-b' }
        });
        assert.deepEqual(await otherCustomerReviews.json(), []);

        const duplicate = await fetch(`${baseUrl}/api/customer/reviews`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookieA },
            body: JSON.stringify({
                bookingId: 42,
                rating: 5,
                cleanlinessRating: 4,
                serviceRating: 5,
                foodRating: 3,
                reviewText: 'A thoughtful stay.'
            })
        });
        assert.equal(duplicate.status, 409);

        const response = await fetch(`${baseUrl}/api/reviews`);
        const publicResult = await response.json();
        assert.equal(response.status, 200);
        assert.equal(publicResult.reviewCount, 1);
        assert.equal(publicResult.averageRating, 5);
        assert.equal(publicResult.reviews[0].guestName, 'Verified guest');
        assert.equal(publicResult.reviews[0].verifiedStay, true);
        assert.equal(publicResult.reviews[0].reviewText, '<img src=x onerror=alert(1)> A thoughtful stay.');
    } finally {
        db.execute = execute;
        db.getConnection = getConnection;
        customerSessions.delete('review-customer-a');
        customerSessions.delete('review-customer-b');
    }
});

test('review administration is role-protected and supports analytics, moderation, and responses', async () => {
    const execute = db.execute;
    const manager = { id: 31, username: 'review.manager', fullName: 'Review Manager', role: 'manager' };
    const kitchen = { id: 32, username: 'review.kitchen', fullName: 'Review Kitchen', role: 'kitchen' };
    adminSessions.set('review-manager', { expiresAt: Date.now() + 60000, user: manager });
    adminSessions.set('review-kitchen', { expiresAt: Date.now() + 60000, user: kitchen });
    let updateValues;
    db.execute = async (query, values) => {
        if (query.includes('FROM agh_reviews WHERE status IN')) {
            return [[{
                reviewCount: 3,
                averageRating: 3.5,
                averageCleanliness: 3,
                averageService: 4,
                averageFood: 3.5,
                positiveCount: 2,
                negativeCount: 1,
                cleanlinessIssues: 1,
                serviceIssues: 0,
                foodIssues: 1
            }], []];
        }
        if (query.includes('FROM agh_reviews ORDER BY created_at')) {
            return [[{
                id: 8,
                guestName: 'Hotel Guest',
                rating: 2,
                cleanlinessRating: 1,
                serviceRating: 3,
                foodRating: 2,
                verifiedStay: 1,
                adminResponse: null,
                respondedAt: null,
                reviewText: 'The room needs more attention.',
                status: 'pending',
                createdAt: '2026-12-01 10:00:00'
            }], []];
        }
        if (query.includes('UPDATE agh_reviews') && query.includes('admin_response')) {
            updateValues = values;
            return [{ affectedRows: 1 }, []];
        }
        if (query.includes('UPDATE agh_reviews SET moderated_by') || query.includes('INSERT INTO agh_audit_logs') ||
            query.includes('SELECT customer_id AS customerId FROM agh_reviews') || query.includes('agh_notifications')) {
            return [[], []];
        }
        throw new Error(`Unexpected admin review query: ${query}`);
    };
    try {
        const unauthorized = await fetch(`${baseUrl}/api/admin/reviews`);
        assert.equal(unauthorized.status, 401);
        const forbidden = await fetch(`${baseUrl}/api/admin/reviews/analytics`, {
            headers: { Cookie: 'agh_admin_session=review-kitchen' }
        });
        assert.equal(forbidden.status, 403);

        const headers = { Cookie: 'agh_admin_session=review-manager' };
        const reviews = await fetch(`${baseUrl}/api/admin/reviews`, { headers });
        assert.equal(reviews.status, 200);
        assert.equal((await reviews.json())[0].verifiedStay, true);

        const analytics = await fetch(`${baseUrl}/api/admin/reviews/analytics`, { headers });
        const summary = await analytics.json();
        assert.equal(summary.reviewCount, 3);
        assert.equal(summary.averageRatings.cleanliness, 3);
        assert.equal(summary.positiveCount, 2);
        assert.equal(summary.negativeCount, 1);
        assert.equal(summary.problemCategories[0].count, 1);

        const invalid = await fetch(`${baseUrl}/api/admin/reviews/8`, {
            method: 'PATCH',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'published', adminResponse: 'x'.repeat(1001) })
        });
        assert.equal(invalid.status, 400);

        const saved = await fetch(`${baseUrl}/api/admin/reviews/8`, {
            method: 'PATCH',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'published', adminResponse: '  We appreciate your feedback.  ' })
        });
        assert.equal(saved.status, 200);
        assert.deepEqual(updateValues, ['published', 'We appreciate your feedback.', 'We appreciate your feedback.', 8]);
    } finally {
        db.execute = execute;
        adminSessions.delete('review-manager');
        adminSessions.delete('review-kitchen');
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
                if (query.includes('agh_customer_bookings') || query.includes('agh_notifications')) return [[], []];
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
            if (query.includes('FROM agh_menu_categories')) return [[{ id: 1 }], []];
            if (query.includes('INSERT INTO agh_menu_items')) return [{ insertId: 55 }, []];
            if (query.includes('UPDATE agh_menu_items')) return [{ affectedRows: 1 }, []];
            if (query.includes('SELECT status FROM agh_restaurant_orders')) return [[{ status: 'pending' }], []];
            if (query.includes('UPDATE agh_restaurant_orders')) return [{ affectedRows: 1 }, []];
            if (query.includes('UPDATE agh_reviews')) return [{ affectedRows: 1 }, []];
            if (query.includes('agh_customer_orders') || query.includes('SELECT customer_id AS customerId FROM agh_reviews') ||
                query.includes('INSERT INTO agh_audit_logs') || query.includes('agh_notifications')) return [[], []];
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
                if (query.includes('agh_customer_bookings') || query.includes('agh_notifications')) return [[], []];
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

test('unauthenticated users cannot retrieve admin HTML or dashboard JavaScript', async () => {
    const dashboard = await fetch(`${baseUrl}/admin`, { redirect: 'manual' });
    assert.equal(dashboard.status, 302);
    assert.equal(dashboard.headers.get('location'), '/admin/login');
    assert.doesNotMatch(await dashboard.text(), /Administrator Dashboard/);

    const directHtml = await fetch(`${baseUrl}/admin.html`);
    assert.equal(directHtml.status, 401);
    const adminScript = await fetch(`${baseUrl}/admin.js`);
    assert.equal(adminScript.status, 401);
});

test('public staff login shell does not expose dashboard content or configuration', async () => {
    const pageResponse = await fetch(`${baseUrl}/admin/login`);
    assert.equal(pageResponse.status, 200);
    assert.match(pageResponse.headers.get('cache-control'), /no-store/);
    const page = await pageResponse.text();
    assert.match(page, /Staff Sign In/);
    assert.doesNotMatch(page, /Administrator Dashboard|DB_PASSWORD|ADMIN_PASSWORD/);

    const loginScript = await fetch(`${baseUrl}/admin/login.js`);
    assert.equal(loginScript.status, 200);
    const script = await loginScript.text();
    assert.match(script, /api\/admin\/login/);
    assert.doesNotMatch(script, /DB_PASSWORD|ADMIN_PASSWORD/);
});

test('authenticated administrators can retrieve the dashboard and its JavaScript', async () => {
    const token = 'test-authenticated-admin-page';
    adminSessions.set(token, {
        expiresAt: Date.now() + 60000,
        user: { id: null, username: 'test-manager', fullName: 'Test Manager', role: 'manager' }
    });

    try {
        const headers = { Cookie: `agh_admin_session=${token}` };
        const dashboard = await fetch(`${baseUrl}/admin`, { headers });
        assert.equal(dashboard.status, 200);
        assert.match(dashboard.headers.get('cache-control'), /no-store/);
        assert.match(await dashboard.text(), /Administrator Dashboard/);

        const directHtml = await fetch(`${baseUrl}/admin.html`, { headers });
        assert.equal(directHtml.status, 200);
        const adminScript = await fetch(`${baseUrl}/admin.js`, { headers });
        assert.equal(adminScript.status, 200);
        assert.doesNotMatch(await adminScript.text(), /DB_PASSWORD|ADMIN_PASSWORD/);
    } finally {
        adminSessions.delete(token);
    }
});

test('customer sessions cannot access admin resources while customer pages remain available', async () => {
    const token = 'test-customer-admin-boundary';
    const originalExecute = db.execute;
    db.execute = async query => {
        if (query.includes('FROM agh_bookings b')) return [[], []];
        throw new Error(`Unexpected customer boundary query: ${query}`);
    };
    customerSessions.set(token, {
        expiresAt: Date.now() + 60000,
        customer: { id: 1, fullName: 'Test Guest', email: 'guest@example.test' }
    });

    try {
        const headers = { Cookie: `agh_customer_session=${token}` };
        const dashboard = await fetch(`${baseUrl}/admin`, { headers, redirect: 'manual' });
        assert.equal(dashboard.status, 302);
        assert.equal(dashboard.headers.get('location'), '/admin/login');

        assert.equal((await fetch(`${baseUrl}/admin.html`, { headers })).status, 401);
        assert.equal((await fetch(`${baseUrl}/admin.js`, { headers })).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/admin/rooms`, { headers })).status, 401);

        assert.equal((await fetch(`${baseUrl}/account`)).status, 200);
        assert.equal((await fetch(`${baseUrl}/account.js`)).status, 200);
        assert.deepEqual(await (await fetch(`${baseUrl}/api/customer/session`, { headers })).json(), {
            authenticated: true,
            customer: { id: 1, fullName: 'Test Guest', email: 'guest@example.test' }
        });
        const bookings = await fetch(`${baseUrl}/api/customer/bookings`, { headers });
        assert.equal(bookings.status, 200);
        assert.deepEqual(await bookings.json(), []);
    } finally {
        db.execute = originalExecute;
        customerSessions.delete(token);
    }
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
            if (query.includes('INSERT INTO agh_room_status_history') || query.includes('INSERT INTO agh_room_inspections')) {
                return [{ insertId: 1 }, []];
            }
            if (query.includes('agh_customer_bookings') || query.includes('agh_notifications')) return [[], []];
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

    const reviewsPage = await fetch(`${baseUrl}/reviews`);
    assert.equal(reviewsPage.status, 200);
    assert.match(await reviewsPage.text(), /Reviews &amp; Feedback/);
    const reviewsScript = await fetch(`${baseUrl}/reviews.js`);
    assert.equal(reviewsScript.status, 200);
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
            if (query.includes('FROM agh_rooms r')) return [[{ floor: 'Second Floor', totalUnits: 3 }], []];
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
            if (query.includes('agh_notifications')) return [{ affectedRows: 1 }, []];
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

test('customer order history isolates instructions by authenticated customer and does not allow order edits', async () => {
    const originalExecute = db.execute;
    const customerIdsQueried = [];
    db.execute = async (query, values) => {
        if (query.includes('FROM agh_restaurant_orders o') && query.includes('WHERE co.customer_id = ?')) {
            customerIdsQueried.push(values[0]);
            if (values[0] === 601) {
                return [[{
                    id: 71,
                    orderNumber: 'FOOD-OWN0000001',
                    serviceType: 'takeaway',
                    roomNumber: '',
                    tableNumber: null,
                    totalPrice: 90.75,
                    specialInstructions: 'No onions.',
                    status: 'pending',
                    createdAt: '2026-12-04 10:00:00'
                }], []];
            }
            return [[{
                id: 72,
                orderNumber: 'FOOD-OWN0000002',
                serviceType: 'dine-in',
                roomNumber: '',
                tableNumber: 4,
                totalPrice: 90.75,
                specialInstructions: null,
                status: 'pending',
                createdAt: '2026-12-04 10:01:00'
            }], []];
        }
        if (query.includes('FROM agh_restaurant_order_items')) {
            return [[{
                orderId: values[0],
                name: 'Coffee',
                unitPrice: 90.75,
                quantity: 1
            }], []];
        }
        throw new Error(`Unexpected customer order query: ${query}`);
    };
    const customerOne = { id: 601, fullName: 'Customer One', email: 'one@example.com', phone: '09110000001' };
    const customerTwo = { id: 602, fullName: 'Customer Two', email: 'two@example.com', phone: '09110000002' };
    customerSessions.set('order-instructions-customer-one', {
        expiresAt: Date.now() + 60000,
        customer: customerOne
    });
    customerSessions.set('order-instructions-customer-two', {
        expiresAt: Date.now() + 60000,
        customer: customerTwo
    });
    try {
        const firstResponse = await fetch(`${baseUrl}/api/customer/orders`, {
            headers: { Cookie: 'agh_customer_session=order-instructions-customer-one' }
        });
        assert.equal(firstResponse.status, 200);
        const firstOrders = await firstResponse.json();
        assert.equal(firstOrders[0].specialInstructions, 'No onions.');

        const secondResponse = await fetch(`${baseUrl}/api/customer/orders`, {
            headers: { Cookie: 'agh_customer_session=order-instructions-customer-two' }
        });
        assert.equal(secondResponse.status, 200);
        const secondOrders = await secondResponse.json();
        assert.equal(secondOrders[0].specialInstructions, null);
        assert.deepEqual(customerIdsQueried, [601, 602]);

        const attemptedEdit = await fetch(`${baseUrl}/api/customer/orders/FOOD-OWN0000001`, {
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json',
                Cookie: 'agh_customer_session=order-instructions-customer-two'
            },
            body: JSON.stringify({ specialInstructions: 'Change this order' })
        });
        assert.equal(attemptedEdit.status, 404);
    } finally {
        customerSessions.delete('order-instructions-customer-one');
        customerSessions.delete('order-instructions-customer-two');
        db.execute = originalExecute;
    }
});

test('customer order history renders stored instructions as text', async () => {
    const source = fs.readFileSync(require.resolve('./account.js'), 'utf8');
    const makeElementStart = source.indexOf('function makeElement(tag, className, value) {');
    const makeElementEnd = source.indexOf('\nfunction formatEtb(', makeElementStart);
    const loadOrdersStart = source.indexOf('async function loadCustomerOrders() {');
    const loadOrdersEnd = source.indexOf('\nfunction populateProfileForm()', loadOrdersStart);
    assert.ok(makeElementStart >= 0 && makeElementEnd > makeElementStart);
    assert.ok(loadOrdersStart >= 0 && loadOrdersEnd > loadOrdersStart);

    function createNode(tag) {
        return {
            tag,
            className: '',
            textContent: '',
            children: [],
            appendChild(child) { this.children.push(child); return child; },
            append(...children) { this.children.push(...children); }
        };
    }
    const summary = createNode('strong');
    const list = createNode('div');
    list.replaceChildren = function (...children) { this.children = children; };
    const context = {
        document: {
            createElement: createNode,
            getElementById: id => id === 'summaryCustomerOrders' ? summary : list
        },
        request: async () => [{
            orderNumber: 'FOOD-CUST000001',
            totalPrice: 90.75,
            serviceType: 'takeaway',
            roomNumber: '',
            tableNumber: null,
            createdAt: '2026-12-04 10:00:00',
            items: [{ quantity: 1, name: 'Coffee', unitPrice: 90.75 }],
            status: 'pending',
            specialInstructions: 'Less spicy.'
        }],
        formatRestaurantEtb: value => `${value} ETB`,
        showEmpty() {},
        siteLanguage: 'en'
    };
    const rendererSource = [
        source.slice(makeElementStart, makeElementEnd),
        source.slice(loadOrdersStart, loadOrdersEnd),
        'loadCustomerOrders()'
    ].join('\n');
    await vm.runInNewContext(rendererSource, context);

    const instruction = list.children[0].children.find(child =>
        child.className === 'restaurant-order-instructions'
    );
    assert.equal(instruction.textContent, 'Special instructions: Less spicy.');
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

test('development server binds to loopback while production binds to 0.0.0.0 and honors PORT', () => {
    const originalListen = app.listen;
    const calls = [];
    const onListening = () => {};
    app.listen = (...args) => {
        calls.push(args);
        return {};
    };

    try {
        listenApplication(onListening, { NODE_ENV: 'development' });
        listenApplication(onListening, { NODE_ENV: 'production', PORT: '10000' });

        assert.deepEqual(calls[0], [Number(process.env.PORT) || 3000, '127.0.0.1', onListening]);
        assert.deepEqual(calls[1], [10000, '0.0.0.0', onListening]);
    } finally {
        app.listen = originalListen;
    }
});

test('development admin session cookies work over local HTTP without weakening cookie protections', async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalUsername = process.env.ADMIN_USERNAME;
    const originalPassword = process.env.ADMIN_PASSWORD;
    process.env.NODE_ENV = 'development';
    process.env.ADMIN_USERNAME = 'test-local-admin';
    process.env.ADMIN_PASSWORD = 'test-local-admin-password-12345';

    let sessionId;
    try {
        const response = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        assert.equal(response.status, 200);
        const setCookie = response.headers.get('set-cookie');
        assert.match(setCookie, /HttpOnly/i);
        assert.match(setCookie, /SameSite=Strict/i);
        assert.match(setCookie, /Path=\//i);
        assert.doesNotMatch(setCookie, /;\s*Secure/i);
        sessionId = /agh_admin_session=([^;]+)/.exec(setCookie)?.[1];
        assert.ok(sessionId);
    } finally {
        if (sessionId) adminSessions.delete(decodeURIComponent(sessionId));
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
                if (query.includes('FROM agh_rooms r')) {
                    return [[{ floor: 'Second Floor', totalUnits: 1 }], []];
                }
                if (query.includes('SELECT assigned_floor')) {
                    return [bookedUnits ? [{ floor: 'Second Floor', bookedUnits: String(bookedUnits) }] : [], []];
                }
                if (query.includes('INSERT INTO agh_bookings')) {
                    bookedUnits += 1;
                    return [{ insertId: bookedUnits }, []];
                }
                if (query.includes('agh_customer_bookings') || query.includes('agh_customers') || query.includes('agh_notifications')) {
                    return [[], []];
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
            if (query.includes('FROM agh_rooms r')) return [[{ floor: 'First Floor', totalUnits: 2 }], []];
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
            if (query.includes('INSERT INTO agh_room_status_history') || query.includes('INSERT INTO agh_room_inspections')) {
                return [{ insertId: 1 }, []];
            }
            if (query.includes('FROM agh_booking_room_assignments WHERE booking_id = ?')) {
                return [assignedRoomId ? [{ roomId: assignedRoomId, roomNumber: '102' }] : [], []];
            }
            if (query.includes('UPDATE agh_bookings SET status')) {
                bookingStatus = values[0];
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('agh_customer_bookings') || query.includes('agh_customers') || query.includes('agh_notifications')) {
                return [[], []];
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
            if (query.includes('agh_customer_bookings') || query.includes('agh_customer_orders') || query.includes('agh_notifications')) {
                return [[], []];
            }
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
    const originalConsoleError = console.error;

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
    let failIntentStatusUpdate = false;
    const loggedErrors = [];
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
            if (failIntentStatusUpdate && query.includes("gateway_status = 'init_error'")) {
                const error = new Error('test-only database error');
                error.code = 'ER_ACCESS_DENIED_ERROR';
                throw error;
            }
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
        console.error = (...args) => loggedErrors.push(args);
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

        booking.status = 'confirmed';
        failIntentStatusUpdate = true;
        chapaClient.fetch = async () => {
            const error = new Error('test-only gateway error');
            error.code = 'ECONNRESET';
            throw error;
        };
        const failedInit = await fetch(`${baseUrl}/api/customer/payments/chapa/init`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_customer_session=chapa-init-a' },
            body: JSON.stringify({ bookingReference: booking.bookingReference })
        });
        assert.equal(failedInit.status, 502);
        assert.deepEqual(loggedErrors, [
            ['Chapa payment initialization failed:', 'ECONNRESET'],
            ['Unable to mark Chapa payment intent as failed:', 'ER_ACCESS_DENIED_ERROR']
        ]);
    } finally {
        customerSessions.delete('chapa-init-a');
        customerSessions.delete('chapa-init-b');
        db.execute = originalExecute;
        db.getConnection = originalGetConnection;
        chapaClient.fetch = originalChapaFetch;
        console.error = originalConsoleError;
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
            if (query.includes('agh_customer_bookings') || query.includes('agh_notifications')) return [[], []];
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
                if (query.includes('agh_customer_bookings') || query.includes('agh_notifications')) return [[], []];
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
            if (query.includes('INSERT INTO agh_room_status_history') || query.includes('INSERT INTO agh_room_inspections')) {
                return [{ insertId: 1 }, []];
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
            if (query.includes('INSERT INTO agh_room_status_history') || query.includes('INSERT INTO agh_room_inspections')) {
                return [{ insertId: 1 }, []];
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

test('Phase 6 migration is additive and creates normalized inventory and procurement tables', async () => {
    const migration = schemaMigrations.find(entry => entry.version === '20261204_003_inventory_procurement');
    assert.ok(migration);
    const statements = [];
    await migration.up({ query: async statement => statements.push(statement) });
    assert.equal(statements.length, 11);
    assert.ok(statements.every(statement => statement.includes('CREATE TABLE IF NOT EXISTS')));
    assert.ok(statements.some(statement => statement.includes('agh_inventory_transactions')));
    assert.ok(statements.some(statement => statement.includes('DECIMAL(16,2)')));
    assert.ok(statements.some(statement => statement.includes('idempotency_key')));
    assert.ok(statements.every(statement => !/\b(DROP|TRUNCATE|DELETE FROM)\b/i.test(statement)));
});

test('restaurant menu migration adds categories, availability, demo markers, and decimal prices additively', async () => {
    const migration = schemaMigrations.find(entry =>
        entry.version === '20261204_004_restaurant_menu_management'
    );
    assert.ok(migration);
    const statements = [];
    const categoryInserts = [];
    const executor = {
        query: async statement => statements.push(statement),
        execute: async (statement, values) => {
            categoryInserts.push({ statement, values });
            return [{ affectedRows: 1 }, []];
        }
    };
    const helpers = {
        ensureColumn: async (...args) => statements.push(`ensureColumn ${args.slice(1).join(' ')}`),
        ensureIndex: async (...args) => statements.push(`ensureIndex ${args.slice(1).join(' ')}`)
    };
    await migration.up(executor, helpers);
    assert.ok(statements.some(statement => statement.includes('CREATE TABLE IF NOT EXISTS agh_menu_categories')));
    assert.ok(statements.some(statement => statement.includes('ensureColumn agh_menu_items is_available')));
    assert.ok(statements.some(statement => statement.includes('ensureColumn agh_menu_items is_demo')));
    assert.ok(statements.some(statement => statement.includes('DECIMAL(12,2)')));
    assert.ok(statements.some(statement => statement.includes('DECIMAL(22,2)')));
    assert.equal(categoryInserts.length, 8);
    assert.ok(statements.every(statement => !/\b(DROP|TRUNCATE|DELETE FROM)\b/i.test(statement)));
});

test('restaurant special-instructions migration adds a nullable column without rewriting historical orders', async () => {
    const migration = schemaMigrations.find(entry =>
        entry.version === '20261204_005_restaurant_order_special_instructions'
    );
    assert.ok(migration);
    const ensuredColumns = [];
    const migrationExecutor = {
        query: async statement => {
            assert.doesNotMatch(statement, /\b(DROP|TRUNCATE|DELETE|UPDATE)\b/i);
        }
    };
    const helpers = {
        ensureColumn: async (...args) => ensuredColumns.push(args.slice(1))
    };
    await migration.up(migrationExecutor, helpers);
    assert.deepEqual(ensuredColumns, [[
        'agh_restaurant_orders',
        'special_instructions',
        'VARCHAR(500) NULL'
    ]]);
});

test('customer feedback migration adds nullable legacy-safe review fields and indexes', async () => {
    const migration = schemaMigrations.find(entry =>
        entry.version === '20261204_006_customer_feedback_reviews'
    );
    assert.ok(migration);
    const columns = [];
    const indexes = [];
    const foreignKeys = [];
    const helpers = {
        ensureColumn: async (...args) => columns.push(args.slice(1)),
        ensureIndex: async (...args) => indexes.push(args.slice(1)),
        ensureForeignKey: async (...args) => foreignKeys.push(args.slice(1))
    };
    const executor = {
        query: async statement => {
            assert.doesNotMatch(statement, /\b(DROP|TRUNCATE|DELETE|UPDATE)\b/i);
        }
    };
    await migration.up(executor, helpers);
    assert.deepEqual(columns.map(([table, name]) => [table, name]), [
        ['agh_reviews', 'customer_id'],
        ['agh_reviews', 'booking_id'],
        ['agh_reviews', 'cleanliness_rating'],
        ['agh_reviews', 'service_rating'],
        ['agh_reviews', 'food_rating'],
        ['agh_reviews', 'admin_response'],
        ['agh_reviews', 'responded_at']
    ]);
    assert.ok(columns.every(([, , definition]) => definition.endsWith('NULL')));
    assert.ok(indexes.some(([, name, definition]) =>
        name === 'uq_agh_reviews_booking' && definition.includes('UNIQUE KEY')
    ));
    assert.equal(foreignKeys.length, 2);
    assert.ok(foreignKeys.every(([, , definition]) => definition.includes('ON DELETE SET NULL')));
});

test('Phase 6 inventory routes enforce authentication, role checks, and input validation', async () => {
    const originalExecute = db.execute;
    const inventoryManager = { id: 21, username: 'inv.phase6', fullName: 'Inventory Phase Six', role: 'inventory_manager' };
    const receptionist = { id: 22, username: 'rec.phase6', fullName: 'Reception Phase Six', role: 'reception' };
    adminSessions.set('phase6-inv', { expiresAt: Date.now() + 60000, user: inventoryManager });
    adminSessions.set('phase6-rec', { expiresAt: Date.now() + 60000, user: receptionist });
    db.execute = async () => {
        throw new Error('Invalid requests must be rejected before database access.');
    };
    try {
        const unauthenticated = await fetch(`${baseUrl}/api/admin/inventory/items`);
        assert.equal(unauthenticated.status, 401);

        const forbidden = await fetch(`${baseUrl}/api/admin/inventory/items`, {
            headers: { Cookie: 'agh_admin_session=phase6-rec' }
        });
        assert.equal(forbidden.status, 403);

        const invalid = await fetch(`${baseUrl}/api/admin/inventory/stock-out`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=phase6-inv' },
            body: JSON.stringify({ itemId: 1, quantity: -2, transactionType: 'issue', department: 'Kitchen', reason: 'Used' })
        });
        assert.equal(invalid.status, 400);
        assert.match((await invalid.json()).error, /valid stock-out/i);
    } finally {
        adminSessions.delete('phase6-inv');
        adminSessions.delete('phase6-rec');
        db.execute = originalExecute;
    }
});

test('Phase 6 stock movements prevent negative quantity and replay idempotent stock-in safely', async () => {
    const originalGetConnection = db.getConnection;
    const inventoryManager = { id: 23, username: 'inv.stock', fullName: 'Inventory Stock', role: 'inventory_manager' };
    adminSessions.set('phase6-stock', { expiresAt: Date.now() + 60000, user: inventoryManager });

    let quantity = 0;
    let updateCount = 0;
    let transactionCount = 0;
    let alertCount = 0;
    let rollbackCount = 0;
    const transactions = new Map();
    db.getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => { rollbackCount += 1; },
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('FROM agh_inventory_items WHERE id = ? FOR UPDATE')) {
                return [[{
                    id: 7, name: 'Coffee beans', sku: 'FOOD-COF-01',
                    quantity: quantity.toFixed(3), minimumStock: '2.000',
                    maximumStock: '10.000', unitCost: '5.00', active: 1
                }], []];
            }
            if (query.includes('FROM agh_inventory_transactions WHERE idempotency_key = ?')) {
                const existing = transactions.get(values[0]);
                return [existing ? [existing] : [], []];
            }
            if (query.includes('UPDATE agh_inventory_items')) {
                updateCount += 1;
                quantity = Number(values[0]);
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('INSERT INTO agh_inventory_transactions')) {
                transactionCount += 1;
                transactions.set(values[0], {
                    itemId: values[1],
                    transactionType: values[2],
                    quantityBefore: values[3],
                    quantityChange: values[4],
                    quantityAfter: values[5],
                    unitCost: values[6],
                    department: values[8],
                    reason: values[9],
                    referenceNumber: values[10],
                    description: values[11]
                });
                return [{ insertId: transactionCount }, []];
            }
            if (query.includes('FROM agh_inventory_alerts')) return [[], []];
            if (query.includes('INSERT INTO agh_inventory_alerts')) {
                alertCount += 1;
                assert.equal(values[1], 'low_stock');
                return [{ insertId: alertCount }, []];
            }
            if (query.includes('INSERT INTO agh_audit_logs')) return [{ insertId: 1 }, []];
            if (query.includes('agh_notifications')) return [{ affectedRows: 1 }, []];
            throw new Error(`Unexpected Phase 6 stock query: ${query}`);
        }
    });

    try {
        const negative = await fetch(`${baseUrl}/api/admin/inventory/stock-out`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=phase6-stock' },
            body: JSON.stringify({
                itemId: 7, quantity: 1, transactionType: 'issue',
                department: 'Kitchen', reason: 'Kitchen use', idempotencyKey: crypto.randomUUID()
            })
        });
        assert.equal(negative.status, 409);
        assert.equal(updateCount, 0);
        assert.equal(transactionCount, 0);
        assert.equal(rollbackCount, 1);

        const idempotencyKey = crypto.randomUUID();
        const stockInBody = {
            itemId: 7, quantity: 1, unitCost: 5, transactionType: 'opening_stock',
            referenceNumber: 'OPEN-001', notes: 'Opening count', idempotencyKey
        };
        const first = await fetch(`${baseUrl}/api/admin/inventory/stock-in`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=phase6-stock' },
            body: JSON.stringify(stockInBody)
        });
        assert.equal(first.status, 201);
        assert.equal((await first.json()).quantityAfter, 1);
        const repeated = await fetch(`${baseUrl}/api/admin/inventory/stock-in`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=phase6-stock' },
            body: JSON.stringify(stockInBody)
        });
        assert.equal(repeated.status, 200);
        assert.equal((await repeated.json()).duplicate, true);
        assert.equal(quantity, 1);
        assert.equal(updateCount, 1);
        assert.equal(transactionCount, 1);
        assert.equal(alertCount, 1);
    } finally {
        adminSessions.delete('phase6-stock');
        db.getConnection = originalGetConnection;
    }
});

test('Phase 6 purchase orders calculate server-side totals and replay idempotent creation', async () => {
    const originalGetConnection = db.getConnection;
    adminSessions.set('phase6-po', {
        expiresAt: Date.now() + 60000,
        user: { id: 24, username: 'purchaser.phase6', fullName: 'Purchaser Phase Six', role: 'purchasing_officer' }
    });
    const orders = new Map();
    let orderInsertCount = 0;
    db.getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('FROM agh_purchase_orders WHERE idempotency_key = ?')) {
                const order = orders.get(values[0]);
                return [order ? [order] : [], []];
            }
            if (query.includes('FROM agh_suppliers WHERE id = ? AND is_active = TRUE FOR UPDATE') ||
                query.includes('FROM agh_inventory_items WHERE id = ? AND is_active = TRUE FOR UPDATE')) {
                return [[{ id: values[0] }], []];
            }
            if (query.includes('INSERT INTO agh_purchase_orders')) {
                orderInsertCount += 1;
                orders.set(values[1], {
                    id: orderInsertCount, poNumber: values[0], requestHash: values[2],
                    subtotal: values[4], taxAmount: values[6], grandTotal: values[7]
                });
                return [{ insertId: orderInsertCount }, []];
            }
            if (query.includes('INSERT INTO agh_purchase_order_items') ||
                query.includes('INSERT INTO agh_audit_logs')) return [{ insertId: 1 }, []];
            throw new Error(`Unexpected Phase 6 purchase order query: ${query}`);
        }
    });
    try {
        const idempotencyKey = crypto.randomUUID();
        const body = {
            supplierId: 4, taxRate: 15, items: [{ itemId: 7, quantity: 2, unitCost: 10.25 }],
            idempotencyKey
        };
        const sendOrder = () => fetch(`${baseUrl}/api/admin/purchase-orders`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=phase6-po' },
            body: JSON.stringify(body)
        });
        const first = await sendOrder();
        assert.equal(first.status, 201);
        const firstBody = await first.json();
        assert.equal(firstBody.subtotal, 20.5);
        assert.equal(firstBody.taxAmount, 3.08);
        assert.equal(firstBody.grandTotal, 23.58);
        const repeated = await sendOrder();
        assert.equal(repeated.status, 200);
        assert.equal((await repeated.json()).duplicate, true);
        assert.equal(orderInsertCount, 1);
    } finally {
        adminSessions.delete('phase6-po');
        db.getConnection = originalGetConnection;
    }
});

test('Phase 6 supplier payments support partial/full settlement, retries, and overpayment rejection', async () => {
    const originalGetConnection = db.getConnection;
    adminSessions.set('phase6-payments', {
        expiresAt: Date.now() + 60000,
        user: { id: 25, username: 'accountant.phase6', fullName: 'Accountant Phase Six', role: 'accountant' }
    });
    const payments = new Map();
    let paymentInsertCount = 0;
    let rollbackCount = 0;
    db.getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => { rollbackCount += 1; },
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('FROM agh_supplier_invoices WHERE id = ? FOR UPDATE')) {
                return [[{ id: values[0], invoiceAmount: '100.00' }], []];
            }
            if (query.includes('FROM agh_supplier_payments WHERE idempotency_key = ?')) {
                const payment = payments.get(values[0]);
                return [payment ? [payment] : [], []];
            }
            if (query.includes('SELECT COALESCE(SUM(amount), 0) AS amountPaid FROM agh_supplier_payments WHERE invoice_id = ?')) {
                const total = Array.from(payments.values())
                    .filter(payment => payment.invoiceId === values[0])
                    .reduce((sum, payment) => sum + Number(payment.amount), 0);
                return [[{ amountPaid: total.toFixed(2) }], []];
            }
            if (query.includes('INSERT INTO agh_supplier_payments')) {
                paymentInsertCount += 1;
                payments.set(values[0], {
                    id: paymentInsertCount, requestHash: values[1], invoiceId: values[2], amount: values[3]
                });
                return [{ insertId: paymentInsertCount }, []];
            }
            if (query.includes('INSERT INTO agh_audit_logs')) return [{ insertId: 1 }, []];
            throw new Error(`Unexpected Phase 6 supplier payment query: ${query}`);
        }
    });
    try {
        const sendPayment = (amount, idempotencyKey) => fetch(
            `${baseUrl}/api/admin/supplier-invoices/9/payments`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=phase6-payments' },
                body: JSON.stringify({
                    amount, paymentDate: '2026-12-04', paymentMethod: 'Bank transfer', idempotencyKey
                })
            }
        );
        const firstKey = crypto.randomUUID();
        const first = await sendPayment(40, firstKey);
        assert.equal(first.status, 201);
        const firstBody = await first.json();
        assert.equal(firstBody.amountPaid, 40);
        assert.equal(firstBody.remainingBalance, 60);
        assert.equal(firstBody.paymentStatus, 'partially_paid');
        const repeated = await sendPayment(40, firstKey);
        assert.equal(repeated.status, 200);
        assert.equal((await repeated.json()).duplicate, true);
        assert.equal(paymentInsertCount, 1);
        const second = await sendPayment(60, crypto.randomUUID());
        assert.equal(second.status, 201);
        const secondBody = await second.json();
        assert.equal(secondBody.remainingBalance, 0);
        assert.equal(secondBody.paymentStatus, 'fully_paid');
        const overpayment = await sendPayment(0.01, crypto.randomUUID());
        assert.equal(overpayment.status, 409);
        assert.equal(paymentInsertCount, 2);
        assert.equal(rollbackCount, 1);
    } finally {
        adminSessions.delete('phase6-payments');
        db.getConnection = originalGetConnection;
    }
});

test('Phase 7 regression: duplicate booking idempotency key prevents double bookings and detects mismatched payloads', async () => {
    const originalGetConnection = db.getConnection;
    let insertCount = 0;
    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async query => {
            if (query.includes('SELECT nightly_rate')) {
                return [[{ nightlyRate: 2000, capacity: 2 }], []];
            }
            if (query.includes('FROM agh_rooms r')) {
                return [[{ floor: 'First Floor', totalUnits: 5 }], []];
            }
            if (query.includes('SELECT assigned_floor')) return [[], []];
            if (query.includes('INSERT INTO agh_bookings')) {
                insertCount += 1;
                return [{ insertId: insertCount }, []];
            }
            if (query.includes('agh_customer_bookings') || query.includes('agh_customers') || query.includes('agh_notifications')) {
                return [[], []];
            }
            throw new Error(`Unexpected booking query: ${query}`);
        }
    };
    db.getConnection = async () => connection;
    try {
        const checkIn = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
        const checkOut = new Date(Date.now() + 16 * 86400000).toISOString().slice(0, 10);
        const basePayload = {
            customerName: 'Idempotent Guest',
            phone: '+251 911 555 666',
            email: 'idempotent@example.com',
            roomType: 'Suite',
            floor: 'First Floor',
            guests: 2,
            roomCount: 1,
            checkIn,
            checkOut,
            paymentMethod: 'Chapa',
            specialRequests: ''
        };

        const invalidKey = await postJson('/api/bookings', {
            ...basePayload,
            idempotencyKey: 'bad'
        });
        assert.equal(invalidKey.status, 400);

        const key = crypto.randomUUID();
        const first = await postJson('/api/bookings', { ...basePayload, idempotencyKey: key });
        assert.equal(first.status, 201);
        const firstBody = await first.json();

        const replay = await postJson('/api/bookings', { ...basePayload, idempotencyKey: key });
        assert.equal(replay.status, 200);
        const replayBody = await replay.json();
        assert.equal(replayBody.duplicate, true);
        assert.equal(replayBody.bookingReference, firstBody.bookingReference);
        assert.equal(insertCount, 1);

        const mismatch = await postJson('/api/bookings', {
            ...basePayload,
            guests: 1,
            idempotencyKey: key
        });
        assert.equal(mismatch.status, 409);
        assert.equal(insertCount, 1);
    } finally {
        db.getConnection = originalGetConnection;
    }
});

test('Phase 7 regression: direct admin cancellation closes pending cancellation requests and walk-in guards safe totalPrice', async () => {
    const originalGetConnection = db.getConnection;
    adminSessions.set('phase7-admin-session', {
        expiresAt: Date.now() + 3600000,
        user: { id: 1, username: 'phase7mgr', fullName: 'Phase 7 Manager', role: 'manager' }
    });
    const closedRequests = [];
    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (query, values) => {
            if (query.includes('SELECT nightly_rate')) {
                return [[{ nightlyRate: Number.MAX_SAFE_INTEGER, capacity: 2 }], []];
            }
            if (query.includes('FROM agh_rooms r')) {
                return [[{ floor: 'First Floor', totalUnits: 2 }], []];
            }
            if (query.includes('SELECT assigned_floor')) return [[], []];
            if (query.includes('FROM agh_bookings WHERE booking_reference = ? FOR UPDATE')) {
                return [[{
                    id: 77,
                    roomType: 'Suite',
                    floor: 'First Floor',
                    roomCount: 1,
                    status: 'confirmed',
                    paymentStatus: 'pending',
                    checkIn: '2099-12-10',
                    checkOut: '2099-12-12'
                }], []];
            }
            if (query.includes('FROM agh_booking_room_assignments WHERE booking_id = ?')) {
                return [[], []];
            }
            if (query.includes('UPDATE agh_bookings SET status')) return [{ affectedRows: 1 }, []];
            if (query.includes('DELETE FROM agh_booking_room_assignments')) return [{ affectedRows: 0 }, []];
            if (query.includes('UPDATE agh_booking_cancellation_requests')) {
                closedRequests.push(values);
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('agh_customer_bookings') || query.includes('agh_notifications')) return [[], []];
            throw new Error(`Unexpected Phase 7 admin booking query: ${query}`);
        }
    };
    db.getConnection = async () => connection;
    try {
        const checkIn = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
        const checkOut = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
        const overflow = await fetch(`${baseUrl}/api/admin/bookings`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=phase7-admin-session' },
            body: JSON.stringify({
                customerName: 'Overflow Walkin',
                phone: '+251 911 000 111',
                roomType: 'Suite',
                floor: 'First Floor',
                guests: 1,
                roomCount: 2,
                checkIn,
                checkOut,
                paymentMethod: 'Cash at hotel'
            })
        });
        assert.equal(overflow.status, 400);

        const cancelResp = await fetch(`${baseUrl}/api/admin/bookings/AGH-PHASE7TEST`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=phase7-admin-session' },
            body: JSON.stringify({ status: 'cancelled', paymentStatus: 'pending' })
        });
        assert.equal(cancelResp.status, 200);
        assert.deepEqual(closedRequests, [['approved', 77]]);
    } finally {
        adminSessions.delete('phase7-admin-session');
        db.getConnection = originalGetConnection;
    }
});

test('Phase 7 regression: frontend preserves custom menu categories, Chapa payment option, Oromo labels, and inventory export filters', () => {
    const indexHtml = fs.readFileSync(require.resolve('./index.html'), 'utf8');
    const indexJs = fs.readFileSync(require.resolve('./index.js'), 'utf8');
    const adminJs = fs.readFileSync(require.resolve('./admin.js'), 'utf8');

    assert.match(indexHtml, /<option value="Chapa">/);
    assert.match(indexJs, /#navlinks a\[href="\/reviews"\]/);
    assert.match(indexJs, /#restaurantOrderTitle/);
    assert.match(indexJs, /normalized\.add\(trimmed\)/);
    assert.match(adminJs, /if \(!params\.get\('type'\) && lastInventoryReport\.type\) params\.set\('type', lastInventoryReport\.type\)/);
    assert.match(adminJs, /toggleAvailability\.disabled = false/);
});

test('Phase 8.1 migration defines notifications table, room-service booking_id, and other-income ledger columns additively', async () => {
    const migration = schemaMigrations.find(entry => entry.version === '20261206_007_phase8_integration');
    assert.ok(migration, 'Phase 8 migration should be registered');
    const queries = [];
    const ensuredColumns = [];
    const ensuredIndexes = [];
    const ensuredFks = [];
    await migration.up(
        { query: async sql => queries.push(sql) },
        {
            ensureColumn: async (exec, table, col, def) => {
                ensuredColumns.push([table, col, def]);
                return true;
            },
            ensureIndex: async (exec, table, name, def) => {
                ensuredIndexes.push([table, name, def]);
                return true;
            },
            ensureForeignKey: async (exec, table, name, def) => {
                ensuredFks.push([table, name, def]);
                return true;
            }
        }
    );
    assert.equal(queries.length, 1);
    assert.match(queries[0], /CREATE TABLE IF NOT EXISTS agh_notifications/);
    assert.match(queries[0], /dedup_key VARCHAR\(80\) NULL UNIQUE/);
    assert.deepEqual(ensuredColumns, [
        ['agh_restaurant_orders', 'booking_id', 'BIGINT UNSIGNED NULL'],
        ['agh_payments', 'income_category', 'VARCHAR(60) NULL'],
        ['agh_payments', 'income_title', 'VARCHAR(120) NULL']
    ]);
    assert.equal(ensuredIndexes.length, 2);
    assert.equal(ensuredFks.length, 1);
});

test('Phase 8.1 centralized overview returns real aggregates and restricts financial summaries to manager and accountant roles', async () => {
    const originalExecute = db.execute;
    adminSessions.set('phase8-mgr', {
        expiresAt: Date.now() + 3600000,
        user: { id: 1, username: 'mgr8', fullName: 'Manager 8', role: 'manager' }
    });
    adminSessions.set('phase8-rec', {
        expiresAt: Date.now() + 3600000,
        user: { id: 2, username: 'rec8', fullName: 'Reception 8', role: 'reception' }
    });
    const queriesSeen = [];
    db.execute = async query => {
        queriesSeen.push(query);
        if (query.includes('FROM agh_rooms')) {
            return [[{
                totalRooms: 10, cleanRooms: 6, dirtyRooms: 2, inspectingRooms: 1,
                maintenanceRooms: 1, operationalRooms: 9
            }], []];
        }
        if (query.includes('FROM agh_booking_room_assignments a')) {
            return [[{ occupiedRooms: 4 }], []];
        }
        if (query.includes('FROM agh_bookings')) {
            return [[{
                totalBookings: 25, pendingBookings: 3, confirmedBookings: 10,
                cancelledBookings: 2, todaysCheckIns: 2, todaysCheckOuts: 1, checkedInBookings: 4
            }], []];
        }
        if (query.includes('FROM agh_customers')) {
            return [[{ totalCustomers: 18, activeCustomers: 17 }], []];
        }
        if (query.includes('FROM agh_restaurant_orders')) {
            return [[{ totalOrders: 14, activeOrders: 3 }], []];
        }
        if (query.includes('FROM agh_reviews')) {
            return [[{ pendingReviews: 2 }], []];
        }
        if (query.includes('FROM agh_inventory_alerts')) {
            return [[{ activeInventoryAlerts: 1 }], []];
        }
        if (query.includes('FROM agh_notifications')) {
            return [[{ unreadNotifications: 5 }], []];
        }
        if (query.includes('FROM agh_payments')) {
            return [[{
                roomCollectedTotal: 50000, restaurantCollectedTotal: 8000, otherIncomeTotal: 2000, refundsTotal: 1000,
                roomCollectedMonth: 20000, restaurantCollectedMonth: 3000, otherIncomeMonth: 500, refundsMonth: 500
            }], []];
        }
        if (query.includes('FROM agh_expenses')) {
            return [[{ totalExpenses: 12000, monthExpenses: 4000 }], []];
        }
        if (query.includes('FROM agh_supplier_payments')) {
            return [[{ supplierPaymentsTotal: 6000, supplierPaymentsMonth: 2500 }], []];
        }
        if (query.includes('FROM agh_audit_logs')) {
            return [[{
                id: 99, actorUsername: 'mgr8', actorRole: 'manager',
                action: 'booking_updated', targetType: 'booking', targetId: 'AGH-1',
                details: 'confirmed', createdAt: '2026-12-06 10:00:00'
            }], []];
        }
        throw new Error(`Unexpected overview query: ${query}`);
    };
    try {
        const mgrRes = await fetch(`${baseUrl}/api/admin/overview`, {
            headers: { Cookie: 'agh_admin_session=phase8-mgr' }
        });
        assert.equal(mgrRes.status, 200);
        const mgr = await mgrRes.json();
        assert.equal(mgr.totalBookings, 25);
        assert.equal(mgr.confirmedBookings, 10);
        assert.equal(mgr.cancelledBookings, 2);
        assert.equal(mgr.occupiedRooms, 4);
        assert.equal(mgr.availableRooms, 5);
        assert.equal(mgr.totalCustomers, 18);
        assert.equal(mgr.totalOrders, 14);
        assert.equal(mgr.revenueSummary.monthNetRevenue, 23000);
        assert.equal(mgr.revenueSummary.totalNetRevenue, 59000);
        assert.equal(mgr.expenseSummary.monthExpenses, 4000);
        assert.equal(mgr.profitSummary.monthNetProfit, 19000);
        assert.equal(mgr.profitSummary.totalNetProfit, 47000);
        assert.equal(mgr.recentActivities.length, 1);

        const recRes = await fetch(`${baseUrl}/api/admin/overview`, {
            headers: { Cookie: 'agh_admin_session=phase8-rec' }
        });
        assert.equal(recRes.status, 200);
        const rec = await recRes.json();
        assert.equal(rec.revenueSummary, null);
        assert.equal(rec.expenseSummary, null);
        assert.equal(rec.profitSummary, null);
        assert.ok(queriesSeen.some(q => q.includes("target_type IN ('booking', 'room', 'review', 'housekeeping')")));
    } finally {
        adminSessions.delete('phase8-mgr');
        adminSessions.delete('phase8-rec');
        db.execute = originalExecute;
    }
});

test('Phase 8.2 booking search and filters preserve backward compatibility and validate inputs', async () => {
    const originalExecute = db.execute;
    const queriesSeen = [];
    adminSessions.set('p82-rec', {
        expiresAt: Date.now() + 60000,
        user: { id: 12, username: 'rec82', fullName: 'Reception 8.2', role: 'reception' }
    });
    adminSessions.set('p82-kit', {
        expiresAt: Date.now() + 60000,
        user: { id: 13, username: 'kit82', fullName: 'Kitchen 8.2', role: 'kitchen' }
    });
    db.execute = async (sql, params = []) => {
        const query = String(sql).replace(/\s+/g, ' ').trim();
        queriesSeen.push({ query, params });
        if (query.includes('FROM agh_bookings')) {
            return [[{
                id: 501,
                bookingReference: 'AGH-8201',
                customerName: 'Meron Tesfaye',
                phone: '0911223344',
                email: 'meron@example.com',
                roomType: 'Deluxe Room',
                floor: 'Second Floor',
                guests: 2,
                roomCount: 1,
                checkIn: '2026-12-15',
                checkOut: '2026-12-17',
                nights: 2,
                nightlyRate: 6500,
                totalPrice: 13000,
                paymentMethod: 'Cash at hotel',
                paymentStatus: 'pending',
                status: 'confirmed',
                specialRequests: '',
                createdAt: '2026-12-06 09:00:00'
            }], []];
        }
        if (query.includes('FROM agh_booking_room_assignments')) {
            return [[{ bookingId: 501, roomNumber: '201' }], []];
        }
        throw new Error(`Unexpected query: ${query}`);
    };
    try {
        // Unauthorized role blocked
        const kitRes = await fetch(`${baseUrl}/api/admin/bookings?status=confirmed`, {
            headers: { Cookie: 'agh_admin_session=p82-kit' }
        });
        assert.equal(kitRes.status, 403);

        // Invalid filter inputs rejected with 400
        const badStatus = await fetch(`${baseUrl}/api/admin/bookings?status=invalid_state`, {
            headers: { Cookie: 'agh_admin_session=p82-rec' }
        });
        assert.equal(badStatus.status, 400);

        const badDates = await fetch(`${baseUrl}/api/admin/bookings?from=2026-12-20&to=2026-12-15`, {
            headers: { Cookie: 'agh_admin_session=p82-rec' }
        });
        assert.equal(badDates.status, 400);

        // Valid search and combined filters work and return array shape with assignedRooms
        const filteredRes = await fetch(
            `${baseUrl}/api/admin/bookings?search=meron%25&status=confirmed&roomType=Deluxe%20Room&from=2026-12-15&to=2026-12-16`,
            { headers: { Cookie: 'agh_admin_session=p82-rec' } }
        );
        assert.equal(filteredRes.status, 200);
        const rows = await filteredRes.json();
        assert.equal(Array.isArray(rows), true);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].bookingReference, 'AGH-8201');
        assert.deepEqual(rows[0].assignedRooms, ['201']);

        const bookingQuery = queriesSeen.find(item => item.query.includes('FROM agh_bookings'));
        assert.ok(bookingQuery.query.includes("LOWER(booking_reference) LIKE ? ESCAPE '!'"));
        assert.ok(bookingQuery.query.includes('status = ?'));
        assert.ok(bookingQuery.query.includes('room_type = ?'));
        assert.ok(bookingQuery.query.includes('check_in <= ? AND check_out >= ?'));
        assert.equal(bookingQuery.params[0], '%meron!%%');
    } finally {
        adminSessions.delete('p82-rec');
        adminSessions.delete('p82-kit');
        db.execute = originalExecute;
    }
});

test('Phase 8.2 room availability calendar excludes cancelled/rejected/no_show bookings and maintenance rooms', async () => {
    const originalExecute = db.execute;
    let bookingSqlSeen = '';
    adminSessions.set('p82-cal-rec', {
        expiresAt: Date.now() + 60000,
        user: { id: 14, username: 'calrec', fullName: 'Calendar Reception', role: 'reception' }
    });
    adminSessions.set('p82-cal-kit', {
        expiresAt: Date.now() + 60000,
        user: { id: 15, username: 'calkit', fullName: 'Calendar Kitchen', role: 'kitchen' }
    });
    db.execute = async (sql) => {
        const query = String(sql).replace(/\s+/g, ' ').trim();
        if (query.includes('FROM agh_room_types rt')) {
            return [[
                {
                    roomType: 'Deluxe Room',
                    nightlyRate: 6500,
                    typeActive: 1,
                    floor: 'First Floor',
                    operationalPhysicalUnits: 2,
                    excludedUnits: 1,
                    configuredUnits: 3
                },
                {
                    roomType: 'Deluxe Room',
                    nightlyRate: 6500,
                    typeActive: 1,
                    floor: 'Second Floor',
                    operationalPhysicalUnits: 1,
                    excludedUnits: 0,
                    configuredUnits: 1
                }
            ], []];
        }
        if (query.includes('FROM agh_bookings')) {
            bookingSqlSeen = query;
            return [[
                {
                    roomType: 'Deluxe Room',
                    floor: 'First Floor',
                    checkIn: '2026-12-10',
                    checkOut: '2026-12-12',
                    roomCount: 2
                }
            ], []];
        }
        throw new Error(`Unexpected calendar query: ${query}`);
    };
    try {
        const kitRes = await fetch(`${baseUrl}/api/admin/rooms/availability-calendar?from=2026-12-10&to=2026-12-12`, {
            headers: { Cookie: 'agh_admin_session=p82-cal-kit' }
        });
        assert.equal(kitRes.status, 403);

        const tooLong = await fetch(`${baseUrl}/api/admin/rooms/availability-calendar?from=2026-12-01&to=2027-01-10`, {
            headers: { Cookie: 'agh_admin_session=p82-cal-rec' }
        });
        assert.equal(tooLong.status, 400);

        const calRes = await fetch(
            `${baseUrl}/api/admin/rooms/availability-calendar?from=2026-12-10&to=2026-12-12&roomType=Deluxe%20Room`,
            { headers: { Cookie: 'agh_admin_session=p82-cal-rec' } }
        );
        assert.equal(calRes.status, 200);
        const cal = await calRes.json();
        assert.ok(bookingSqlSeen.includes("status IN ('pending', 'confirmed', 'checked_in')"));
        assert.deepEqual(cal.dates, ['2026-12-10', '2026-12-11', '2026-12-12']);
        assert.equal(cal.roomTypes.length, 1);

        const deluxe = cal.roomTypes[0];
        assert.equal(deluxe.totalUnits, 3); // 2 operational on First Floor (1 maintenance excluded) + 1 on Second Floor
        assert.equal(deluxe.maintenanceOrInactiveUnits, 1);
        assert.deepEqual(
            deluxe.days.map(d => ({ date: d.date, booked: d.bookedUnits, available: d.availableUnits })),
            [
                { date: '2026-12-10', booked: 2, available: 1 },
                { date: '2026-12-11', booked: 2, available: 1 },
                { date: '2026-12-12', booked: 0, available: 3 }
            ]
        );
    } finally {
        adminSessions.delete('p82-cal-rec');
        adminSessions.delete('p82-cal-kit');
        db.execute = originalExecute;
    }
});

test('Phase 8.2 customer directory protects password hashes, enforces RBAC, and deactivation invalidates sessions', async () => {
    const originalExecute = db.execute;
    const originalGetConnection = db.getConnection;
    const queriesSeen = [];
    adminSessions.set('p82-cust-rec', {
        expiresAt: Date.now() + 60000,
        user: { id: 16, username: 'custrec', fullName: 'Customer Reception', role: 'reception' }
    });
    adminSessions.set('p82-cust-acct', {
        expiresAt: Date.now() + 60000,
        user: { id: 17, username: 'custacct', fullName: 'Accountant', role: 'accountant' }
    });
    customerSessions.set('cust-target-token', {
        expiresAt: Date.now() + 60000,
        customer: { id: 77, fullName: 'Target Guest', email: 'target@example.com', phone: '0911000000' }
    });
    customerSessions.set('cust-other-token', {
        expiresAt: Date.now() + 60000,
        customer: { id: 88, fullName: 'Other Guest', email: 'other@example.com', phone: '0922000000' }
    });

    db.execute = async (sql) => {
        const query = String(sql).replace(/\s+/g, ' ').trim();
        queriesSeen.push(query);
        if (query.includes('FROM agh_customers c')) {
            return [[{
                id: 77,
                fullName: 'Target Guest',
                email: 'target@example.com',
                phone: '0911000000',
                active: 1,
                createdAt: '2026-12-01 10:00:00',
                updatedAt: '2026-12-05 12:00:00',
                bookingCount: 1,
                orderCount: 1,
                reviewCount: 1
            }], []];
        }
        if (query.includes('FROM agh_customers WHERE id = ?')) {
            return [[{
                id: 77,
                fullName: 'Target Guest',
                email: 'target@example.com',
                phone: '0911000000',
                active: 1,
                createdAt: '2026-12-01 10:00:00',
                updatedAt: '2026-12-05 12:00:00'
            }], []];
        }
        if (query.includes('FROM agh_bookings b')) {
            return [[{
                id: 301,
                bookingReference: 'AGH-7701',
                roomType: 'Suite',
                floor: 'Third Floor',
                guests: 2,
                roomCount: 1,
                checkIn: '2026-12-10',
                checkOut: '2026-12-12',
                nights: 2,
                totalPrice: 20000,
                paymentStatus: 'paid',
                status: 'confirmed',
                createdAt: '2026-12-01 10:30:00'
            }], []];
        }
        if (query.includes('FROM agh_restaurant_orders o')) {
            return [[{
                id: 401,
                orderNumber: 'ORD-7701',
                serviceType: 'room_service',
                roomNumber: '301',
                tableNumber: '',
                totalPrice: 950,
                status: 'served',
                createdAt: '2026-12-10 19:00:00'
            }], []];
        }
        if (query.includes('FROM agh_reviews')) {
            return [[{
                id: 501,
                rating: 5,
                cleanlinessRating: 5,
                serviceRating: 5,
                foodRating: 4,
                reviewText: 'Excellent stay and service.',
                status: 'published',
                adminResponse: '',
                createdAt: '2026-12-12 08:00:00'
            }], []];
        }
        throw new Error(`Unexpected customer query: ${query}`);
    };
    db.getConnection = async () => ({
        beginTransaction: async () => {},
        execute: async (sql) => {
            const query = String(sql).replace(/\s+/g, ' ').trim();
            queriesSeen.push(query);
            if (query.includes('SELECT id, email, is_active AS active FROM agh_customers')) {
                return [[{ id: 77, email: 'target@example.com', active: 1 }], []];
            }
            if (query.startsWith('UPDATE agh_customers SET is_active = ?') || query.includes('INSERT INTO agh_audit_logs')) {
                return [{ affectedRows: 1 }, []];
            }
            throw new Error(`Unexpected tx query: ${query}`);
        },
        commit: async () => {},
        rollback: async () => {},
        release: () => {}
    });

    try {
        // RBAC check
        const acctRes = await fetch(`${baseUrl}/api/admin/customers`, {
            headers: { Cookie: 'agh_admin_session=p82-cust-acct' }
        });
        assert.equal(acctRes.status, 403);

        // Directory check without password_hash
        const listRes = await fetch(`${baseUrl}/api/admin/customers?search=target&status=active`, {
            headers: { Cookie: 'agh_admin_session=p82-cust-rec' }
        });
        assert.equal(listRes.status, 200);
        const list = await listRes.json();
        assert.equal(list.length, 1);
        assert.equal(list[0].passwordHash, undefined);
        assert.equal(list[0].password_hash, undefined);
        assert.equal(list[0].bookingCount, 1);

        // Profile & activity detail
        const detailRes = await fetch(`${baseUrl}/api/admin/customers/77`, {
            headers: { Cookie: 'agh_admin_session=p82-cust-rec' }
        });
        assert.equal(detailRes.status, 200);
        const detail = await detailRes.json();
        assert.equal(detail.customer.passwordHash, undefined);
        assert.equal(detail.customer.password_hash, undefined);
        assert.equal(detail.summary.totalBookedValue, 20000);
        assert.equal(detail.bookings[0].bookingReference, 'AGH-7701');
        assert.equal(detail.orders[0].orderNumber, 'ORD-7701');
        assert.equal(detail.reviews[0].rating, 5);
        assert.equal(queriesSeen.some(q => q.includes('password_hash')), false);

        // Deactivation invalidates only the target customer's active sessions
        const deactivateRes = await fetch(`${baseUrl}/api/admin/customers/77`, {
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json',
                Cookie: 'agh_admin_session=p82-cust-rec'
            },
            body: JSON.stringify({ active: false })
        });
        assert.equal(deactivateRes.status, 200);
        assert.equal(customerSessions.has('cust-target-token'), false);
        assert.equal(customerSessions.has('cust-other-token'), true);
        assert.ok(queriesSeen.some(q => q.includes('INSERT INTO agh_audit_logs')));
    } finally {
        adminSessions.delete('p82-cust-rec');
        adminSessions.delete('p82-cust-acct');
        customerSessions.delete('cust-target-token');
        customerSessions.delete('cust-other-token');
        db.execute = originalExecute;
        db.getConnection = originalGetConnection;
    }
});

test('Phase 8.3 operations check-in & check-out validate status, duplicate guards, clean room requirement, and unpaid balances', async () => {
    const originalGetConnection = db.getConnection;
    const originalExecute = db.execute;
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date()).map(part => [part.type, part.value]));
    const today = `${parts.year}-${parts.month}-${parts.day}`;
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

    adminSessions.set('p83-rec', {
        expiresAt: Date.now() + 60000,
        user: { id: 21, username: 'rec83', fullName: 'Reception 8.3', role: 'reception' }
    });
    adminSessions.set('p83-kit', {
        expiresAt: Date.now() + 60000,
        user: { id: 22, username: 'kit83', fullName: 'Kitchen 8.3', role: 'kitchen' }
    });

    const bookings = new Map([
        ['AGH-8301', {
            id: 801, bookingReference: 'AGH-8301', customerName: 'Abebe', phone: '0911001122', email: 'abebe@example.com',
            roomType: 'Deluxe Room', floor: 'First Floor', guests: 1, roomCount: 1,
            checkIn: today, checkOut: tomorrow, nights: 1, nightlyRate: 5000, totalPrice: 5000,
            paymentMethod: 'Cash at hotel', paymentStatus: 'pending', status: 'confirmed',
            checkedInAt: null, checkedInBy: null, checkedOutAt: null, checkedOutBy: null, createdAt: '2026-12-06 08:00:00'
        }],
        ['AGH-8302', {
            id: 802, bookingReference: 'AGH-8302', customerName: 'Cancelled Guest', phone: '0911001199', email: 'cancel@example.com',
            roomType: 'Deluxe Room', floor: 'First Floor', guests: 1, roomCount: 1,
            checkIn: today, checkOut: tomorrow, nights: 1, nightlyRate: 5000, totalPrice: 5000,
            paymentMethod: 'Cash at hotel', paymentStatus: 'pending', status: 'cancelled',
            checkedInAt: null, checkedInBy: null, checkedOutAt: null, checkedOutBy: null, createdAt: '2026-12-06 08:00:00'
        }]
    ]);
    const rooms = [
        { id: 91, roomNumber: '101', roomType: 'Deluxe Room', floor: 'First Floor', housekeepingStatus: 'clean', active: 1 },
        { id: 92, roomNumber: '102', roomType: 'Deluxe Room', floor: 'First Floor', housekeepingStatus: 'dirty', active: 1 }
    ];
    let assignments = [];
    const statusHistory = [];
    const auditLogs = [];

    db.getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (sql, values = []) => {
            const query = String(sql).replace(/\s+/g, ' ').trim();
            if (query.includes('FROM agh_bookings WHERE booking_reference = ? FOR UPDATE')) {
                const found = bookings.get(values[0]);
                return [found ? [{ ...found }] : [], []];
            }
            if (query.includes('FROM agh_booking_room_assignments WHERE booking_id = ?')) {
                return [assignments.filter(a => a.bookingId === values[0]), []];
            }
            if (query.includes('FROM agh_rooms WHERE room_number IN')) {
                const found = rooms.find(r => values.includes(r.roomNumber));
                return [found ? [{ ...found }] : [], []];
            }
            if (query.includes('FROM agh_booking_room_assignments a JOIN agh_bookings b')) {
                return [[], []];
            }
            if (query.includes('DELETE FROM agh_booking_room_assignments')) {
                assignments = assignments.filter(a => a.bookingId !== values[0]);
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('INSERT INTO agh_booking_room_assignments')) {
                assignments.push({ bookingId: values[0], roomId: values[1], roomNumber: values[2] });
                return [{ insertId: assignments.length }, []];
            }
            if (query.includes('FROM agh_rooms WHERE id IN')) {
                return [rooms.filter(r => values.includes(r.id)).map(r => ({ ...r })), []];
            }
            if (query.includes("UPDATE agh_bookings SET status = 'checked_in'")) {
                const target = Array.from(bookings.values()).find(b => b.id === values[2]);
                target.status = 'checked_in';
                target.checkedInAt = values[0];
                target.checkedInBy = values[1];
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('FROM agh_payments')) return [[], []];
            if (query.includes('FROM agh_restaurant_orders o')) return [[], []];
            if (query.includes('SELECT room_number AS roomNumber FROM agh_booking_room_assignments')) {
                return [assignments.filter(a => a.bookingId === values[0]).map(a => ({ roomNumber: a.roomNumber })), []];
            }
            if (query.includes("UPDATE agh_bookings SET status = 'checked_out'")) {
                const target = Array.from(bookings.values()).find(b => b.id === values[2]);
                target.status = 'checked_out';
                target.checkedOutAt = values[0];
                target.checkedOutBy = values[1];
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes("UPDATE agh_rooms SET housekeeping_status = 'dirty'")) {
                rooms.filter(r => values.includes(r.id)).forEach(r => { r.housekeepingStatus = 'dirty'; });
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('FROM agh_housekeeping_tasks')) return [[], []];
            if (query.includes('INSERT INTO agh_housekeeping_tasks')) return [{ insertId: 1 }, []];
            if (query.includes('INSERT INTO agh_housekeeping_logs')) return [{ insertId: 1 }, []];
            if (query.includes('INSERT INTO agh_room_status_history')) {
                statusHistory.push({ roomId: values[0], sourceModule: values[2], nextOp: values[4], nextHk: values[6] });
                return [{ insertId: statusHistory.length }, []];
            }
            if (query.includes('INSERT INTO agh_audit_logs')) {
                auditLogs.push({ action: values[2], targetId: values[4], details: values[5] });
                return [{ insertId: auditLogs.length }, []];
            }
            if (query.includes('agh_customer_bookings') || query.includes('agh_notifications')) return [[], []];
            throw new Error(`Unexpected Phase 8.3 check-in/out query: ${query}`);
        }
    });

    try {
        // Unauthorized role rejected
        const kitDenied = await fetch(`${baseUrl}/api/admin/operations/check-in/AGH-8301`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p83-kit' },
            body: JSON.stringify({ roomNumbers: ['101'] })
        });
        assert.equal(kitDenied.status, 403);

        // Cancelled booking rejected
        const cancelDenied = await fetch(`${baseUrl}/api/admin/operations/check-in/AGH-8302`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p83-rec' },
            body: JSON.stringify({ roomNumbers: ['101'] })
        });
        assert.equal(cancelDenied.status, 409);

        // Dirty/unavailable room rejected
        const dirtyDenied = await fetch(`${baseUrl}/api/admin/operations/check-in/AGH-8301`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p83-rec' },
            body: JSON.stringify({ roomNumbers: ['102'] })
        });
        assert.equal(dirtyDenied.status, 409);

        // Valid check-in succeeds and records staff/timestamp/room history
        const checkInOk = await fetch(`${baseUrl}/api/admin/operations/check-in/AGH-8301`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p83-rec' },
            body: JSON.stringify({ roomNumbers: ['101'] })
        });
        assert.equal(checkInOk.status, 200);
        const ciBody = await checkInOk.json();
        assert.equal(ciBody.status, 'checked_in');
        assert.equal(ciBody.checkedInBy, 'rec83');

        // Duplicate check-in rejected
        const dupCheckIn = await fetch(`${baseUrl}/api/admin/operations/check-in/AGH-8301`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p83-rec' },
            body: JSON.stringify({ roomNumbers: ['101'] })
        });
        assert.equal(dupCheckIn.status, 409);

        // Check-out blocked when confirmOutstandingBalance=false on unpaid booking
        const unconfirmedOut = await fetch(`${baseUrl}/api/admin/operations/check-out/AGH-8301`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p83-rec' },
            body: JSON.stringify({ confirmOutstandingBalance: false })
        });
        assert.equal(unconfirmedOut.status, 409);

        // Check-out succeeds with outstanding balance WITHOUT auto-marking booking paid
        const checkOutOk = await fetch(`${baseUrl}/api/admin/operations/check-out/AGH-8301`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p83-rec' },
            body: JSON.stringify({ confirmOutstandingBalance: true })
        });
        assert.equal(checkOutOk.status, 200);
        const coBody = await checkOutOk.json();
        assert.equal(coBody.status, 'checked_out');
        assert.equal(coBody.paymentStatus, 'pending');
        assert.equal(coBody.settlement.bookingBalanceDue, 5000);
        assert.equal(rooms[0].housekeepingStatus, 'dirty');
        assert.equal(statusHistory.some(h => h.sourceModule === 'check_out' && h.nextOp === 'cleaning'), true);

        // Duplicate check-out rejected
        const dupCheckOut = await fetch(`${baseUrl}/api/admin/operations/check-out/AGH-8301`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p83-rec' },
            body: JSON.stringify({ confirmOutstandingBalance: true })
        });
        assert.equal(dupCheckOut.status, 409);
    } finally {
        adminSessions.delete('p83-rec');
        adminSessions.delete('p83-kit');
        db.getConnection = originalGetConnection;
        db.execute = originalExecute;
    }
});

test('Phase 8.3 operations dashboard KPIs, room board, inspections, and RBAC work safely', async () => {
    const originalExecute = db.execute;
    const originalGetConnection = db.getConnection;
    adminSessions.set('p83-mgr', {
        expiresAt: Date.now() + 60000,
        user: { id: 23, username: 'mgr83', fullName: 'Manager 8.3', role: 'manager' }
    });
    adminSessions.set('p83-mnt', {
        expiresAt: Date.now() + 60000,
        user: { id: 24, username: 'mnt83', fullName: 'Maint 8.3', role: 'maintenance' }
    });
    adminSessions.set('p83-rec2', {
        expiresAt: Date.now() + 60000,
        user: { id: 25, username: 'rec83b', fullName: 'Reception 8.3b', role: 'reception' }
    });
    adminSessions.set('p83-hk', {
        expiresAt: Date.now() + 60000,
        user: { id: 26, username: 'hk83', fullName: 'Housekeeper 8.3', role: 'housekeeping' }
    });

    const roomRow = {
        id: 55, roomNumber: '305', roomType: 'Suite', floor: 'Third Floor',
        housekeepingStatus: 'inspecting', active: 1, assignedTo: 'Chaltu', notes: '', updatedAt: '2026-12-06 09:00:00'
    };

    db.execute = async (sql) => {
        const query = String(sql).replace(/\s+/g, ' ').trim();
        if (query.includes('FROM agh_rooms r ORDER BY')) {
            return [[
                {
                    id: 1, roomNumber: '101', roomType: 'Suite', floor: 'First Floor', housekeepingStatus: 'clean',
                    active: 1, assignedTo: '', notes: '', updatedAt: '2026-12-06 09:00:00',
                    occupiedBookingId: 10, occupiedByReference: 'AGH-10', occupiedByGuest: 'Occupied Guest',
                    reservedByReference: null, reservedByGuest: null, openMaintenanceCount: 0, activeHousekeepingTaskStatus: null
                },
                {
                    id: 2, roomNumber: '102', roomType: 'Suite', floor: 'First Floor', housekeepingStatus: 'clean',
                    active: 1, assignedTo: '', notes: '', updatedAt: '2026-12-06 09:00:00',
                    occupiedBookingId: null, occupiedByReference: null, occupiedByGuest: null,
                    reservedByReference: 'AGH-11', reservedByGuest: 'Arriving Guest', openMaintenanceCount: 0, activeHousekeepingTaskStatus: null
                },
                {
                    id: 3, roomNumber: '103', roomType: 'Suite', floor: 'First Floor', housekeepingStatus: 'cleaning',
                    active: 1, assignedTo: 'Hana', notes: '', updatedAt: '2026-12-06 09:00:00',
                    occupiedBookingId: null, occupiedByReference: null, occupiedByGuest: null,
                    reservedByReference: null, reservedByGuest: null, openMaintenanceCount: 0, activeHousekeepingTaskStatus: 'in_progress'
                },
                {
                    id: 4, roomNumber: '104', roomType: 'Suite', floor: 'First Floor', housekeepingStatus: 'maintenance',
                    active: 1, assignedTo: '', notes: '', updatedAt: '2026-12-06 09:00:00',
                    occupiedBookingId: null, occupiedByReference: null, occupiedByGuest: null,
                    reservedByReference: null, reservedByGuest: null, openMaintenanceCount: 1, activeHousekeepingTaskStatus: null
                },
                {
                    id: 5, roomNumber: '105', roomType: 'Suite', floor: 'First Floor', housekeepingStatus: 'out_of_service',
                    active: 1, assignedTo: '', notes: '', updatedAt: '2026-12-06 09:00:00',
                    occupiedBookingId: null, occupiedByReference: null, occupiedByGuest: null,
                    reservedByReference: null, reservedByGuest: null, openMaintenanceCount: 0, activeHousekeepingTaskStatus: null
                },
                {
                    id: 6, roomNumber: '106', roomType: 'Suite', floor: 'First Floor', housekeepingStatus: 'clean',
                    active: 1, assignedTo: '', notes: '', updatedAt: '2026-12-06 09:00:00',
                    occupiedBookingId: null, occupiedByReference: null, occupiedByGuest: null,
                    reservedByReference: null, reservedByGuest: null, openMaintenanceCount: 0, activeHousekeepingTaskStatus: null
                }
            ], []];
        }
        if (query.includes('expectedArrivalsToday')) {
            return [[{ expectedArrivalsToday: 2, expectedDeparturesToday: 1, checkedInGuestsCount: 1 }], []];
        }
        if (query.includes('pendingHousekeepingTasks')) return [[{ pendingHousekeepingTasks: 3 }], []];
        if (query.includes('openMaintenanceRequests')) return [[{ openMaintenanceRequests: 1 }], []];
        if (query.includes("WHERE b.status IN ('pending', 'confirmed')")) return [[], []];
        if (query.includes("WHERE b.status = 'checked_in'")) return [[], []];
        throw new Error(`Unexpected ops dashboard query: ${query}`);
    };

    db.getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (sql, values = []) => {
            const query = String(sql).replace(/\s+/g, ' ').trim();
            if (query.includes('FROM agh_rooms WHERE id = ? FOR UPDATE')) return [[{ ...roomRow }], []];
            if (query.includes('UPDATE agh_rooms SET housekeeping_status = ?')) {
                roomRow.housekeepingStatus = values[0];
                return [{ affectedRows: 1 }, []];
            }
            if (query.includes('GROUP BY floor')) return [[{ floor: 'Third Floor', units: 1 }], []];
            if (query.includes('FROM agh_bookings') && query.includes('check_out > ?')) return [[], []];
            if (query.includes('INSERT INTO agh_room_inventory')) return [{ affectedRows: 1 }, []];
            if (query.includes('UPDATE agh_housekeeping_tasks')) return [{ affectedRows: 1 }, []];
            if (query.includes('INSERT INTO agh_room_inspections')) return [{ insertId: 12 }, []];
            if (query.includes('INSERT INTO agh_housekeeping_logs')) return [{ insertId: 1 }, []];
            if (query.includes('INSERT INTO agh_room_status_history')) return [{ insertId: 1 }, []];
            if (query.includes('INSERT INTO agh_audit_logs')) return [{ insertId: 1 }, []];
            throw new Error(`Unexpected inspection tx query: ${query}`);
        }
    });

    try {
        // Manager dashboard sees all 11 KPI metrics and guest references
        const mgrDash = await (await fetch(`${baseUrl}/api/admin/operations/dashboard`, {
            headers: { Cookie: 'agh_admin_session=p83-mgr' }
        })).json();
        assert.equal(mgrDash.kpis.totalRooms, 6);
        assert.equal(mgrDash.kpis.availableRooms, 1);
        assert.equal(mgrDash.kpis.occupiedRooms, 1);
        assert.equal(mgrDash.kpis.reservedRooms, 1);
        assert.equal(mgrDash.kpis.cleaningRooms, 1);
        assert.equal(mgrDash.kpis.maintenanceRooms, 1);
        assert.equal(mgrDash.kpis.outOfServiceRooms, 1);
        assert.equal(mgrDash.kpis.expectedArrivalsToday, 2);
        assert.equal(mgrDash.kpis.expectedDeparturesToday, 1);
        assert.equal(mgrDash.kpis.checkedInGuestsCount, 1);
        assert.equal(mgrDash.kpis.pendingHousekeepingTasks, 3);
        assert.equal(mgrDash.kpis.openMaintenanceRequests, 1);
        assert.equal(mgrDash.rooms[0].occupiedByGuest, 'Occupied Guest');

        // Maintenance staff does not receive guest names or arrivals/inHouse lists
        const mntDash = await (await fetch(`${baseUrl}/api/admin/operations/dashboard`, {
            headers: { Cookie: 'agh_admin_session=p83-mnt' }
        })).json();
        assert.deepEqual(mntDash.arrivals, []);
        assert.deepEqual(mntDash.inHouse, []);
        assert.equal(mntDash.rooms[0].occupiedByGuest, null);

        // Reception cannot put a room out_of_service or approve room inspection
        const recOutDenied = await fetch(`${baseUrl}/api/admin/operations/rooms/55/status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p83-rec2' },
            body: JSON.stringify({ housekeepingStatus: 'out_of_service' })
        });
        assert.equal(recOutDenied.status, 403);

        const recInspDenied = await fetch(`${baseUrl}/api/admin/housekeeping/inspections`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p83-rec2' },
            body: JSON.stringify({ roomId: 55, result: 'passed' })
        });
        assert.equal(recInspDenied.status, 403);

        // Maintenance cannot mark room clean via room board
        const mntCleanDenied = await fetch(`${baseUrl}/api/admin/operations/rooms/55/status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p83-mnt' },
            body: JSON.stringify({ housekeepingStatus: 'clean' })
        });
        assert.equal(mntCleanDenied.status, 403);

        // Housekeeping failed inspection returns room to dirty; passed inspection marks clean
        const failInsp = await fetch(`${baseUrl}/api/admin/housekeeping/inspections`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p83-hk' },
            body: JSON.stringify({ roomId: 55, result: 'failed', score: 2, notes: 'Bathroom mirror streaks' })
        });
        assert.equal(failInsp.status, 201);
        assert.equal((await failInsp.json()).housekeepingStatus, 'dirty');

        const passInsp = await fetch(`${baseUrl}/api/admin/housekeeping/inspections`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p83-hk' },
            body: JSON.stringify({ roomId: 55, result: 'passed', score: 5, notes: 'Ready for check-in' })
        });
        assert.equal(passInsp.status, 201);
        assert.equal((await passInsp.json()).housekeepingStatus, 'clean');
    } finally {
        adminSessions.delete('p83-mgr');
        adminSessions.delete('p83-mnt');
        adminSessions.delete('p83-rec2');
        adminSessions.delete('p83-hk');
        db.execute = originalExecute;
        db.getConnection = originalGetConnection;
    }
});

test('Phase 8.4 other income, idempotent payments/expenses, and accountant RBAC prevent duplicate recording', async () => {
    const originalExecute = db.execute;
    const originalGetConnection = db.getConnection;
    adminSessions.set('p84-mgr', {
        expiresAt: Date.now() + 60000,
        user: { id: 31, username: 'mgr84', fullName: 'Manager 8.4', role: 'manager' }
    });
    adminSessions.set('p84-acct', {
        expiresAt: Date.now() + 60000,
        user: { id: 32, username: 'acct84', fullName: 'Accountant 8.4', role: 'accountant' }
    });
    adminSessions.set('p84-rec', {
        expiresAt: Date.now() + 60000,
        user: { id: 33, username: 'rec84', fullName: 'Reception 8.4', role: 'reception' }
    });
    adminSessions.set('p84-kit', {
        expiresAt: Date.now() + 60000,
        user: { id: 34, username: 'kit84', fullName: 'Kitchen 8.4', role: 'kitchen' }
    });

    const payByIdem = new Map();
    const expByIdem = new Map();
    const otherIncomeRows = [];
    const auditLogs = [];

    db.execute = async (sql) => {
        const query = String(sql).replace(/\s+/g, ' ').trim();
        if (query.includes('FROM agh_payments') && query.includes('booking_id IS NULL AND order_id IS NULL')) {
            return [otherIncomeRows, []];
        }
        if (query.includes('FROM agh_audit_logs') && query.includes("target_type IN ('booking', 'order', 'other_income'")) {
            return [[{
                id: 1, actorUsername: 'acct84', actorRole: 'accountant',
                action: 'other_income_recorded', targetType: 'other_income',
                targetId: 'RCPT-OTHER1', details: 'Event & Banquet: Hall Rental · 8000 ETB', createdAt: '2026-12-06 10:00:00'
            }], []];
        }
        throw new Error(`Unexpected Phase 8.4 execute query: ${query}`);
    };

    db.getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (sql, values = []) => {
            const query = String(sql).replace(/\s+/g, ' ').trim();
            if (query.includes('FROM agh_payments WHERE idempotency_key = ? FOR UPDATE')) {
                const found = payByIdem.get(values[0]);
                return [found ? [found] : [], []];
            }
            if (query.includes('INSERT INTO agh_payments') && query.includes('income_category, income_title')) {
                const row = {
                    id: otherIncomeRows.length + 100,
                    receiptNumber: values[0],
                    method: values[1],
                    amount: values[2],
                    incomeCategory: values[7],
                    incomeTitle: values[8],
                    requestHash: values[10],
                    paidAt: values[6]
                };
                otherIncomeRows.push(row);
                if (values[9]) payByIdem.set(values[9], row);
                return [{ insertId: row.id }, []];
            }
            if (query.includes('FROM agh_expenses WHERE idempotency_key = ? FOR UPDATE')) {
                const found = expByIdem.get(values[0]);
                return [found ? [found] : [], []];
            }
            if (query.includes('INSERT INTO agh_expenses')) {
                const row = { id: expByIdem.size + 200, category: values[0], title: values[1], amount: values[2], requestHash: values[7] };
                if (values[6]) expByIdem.set(values[6], row);
                return [{ insertId: row.id }, []];
            }
            if (query.includes('INSERT INTO agh_audit_logs')) {
                auditLogs.push({ action: values[2], targetType: values[3], targetId: values[4] });
                return [{ insertId: auditLogs.length }, []];
            }
            if (query.includes('agh_notifications')) return [{ affectedRows: 1 }, []];
            throw new Error(`Unexpected Phase 8.4 tx query: ${query}`);
        }
    });

    try {
        // Unauthorized roles rejected with 403
        assert.equal((await fetch(`${baseUrl}/api/admin/finance/other-income`, {
            headers: { Cookie: 'agh_admin_session=p84-rec' }
        })).status, 403);
        assert.equal((await fetch(`${baseUrl}/api/admin/finance/summary`, {
            headers: { Cookie: 'agh_admin_session=p84-kit' }
        })).status, 403);
        assert.equal((await fetch(`${baseUrl}/api/admin/payments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p84-rec' },
            body: JSON.stringify({
                targetType: 'other', incomeCategory: 'Event & Banquet', incomeTitle: 'Banquet',
                method: 'Cash at hotel', amount: 5000, paidAt: '2026-12-06'
            })
        })).status, 403);
        assert.equal((await fetch(`${baseUrl}/api/admin/expenses/1`, {
            method: 'DELETE',
            headers: { Cookie: 'agh_admin_session=p84-acct' }
        })).status, 403);

        // Accountant can record other income cleanly and idempotency key prevents double entry
        const idemKey = 'idem-other-income-8401';
        const payload = {
            incomeCategory: 'Event & Banquet',
            incomeTitle: 'Corporate Seminar Hall',
            method: 'Bank transfer',
            amount: 12000,
            paidAt: '2026-12-06',
            idempotencyKey: idemKey
        };
        const firstRes = await fetch(`${baseUrl}/api/admin/finance/other-income`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p84-acct' },
            body: JSON.stringify(payload)
        });
        assert.equal(firstRes.status, 201);
        const firstBody = await firstRes.json();
        assert.equal(firstBody.duplicate, false);

        const replayRes = await fetch(`${baseUrl}/api/admin/finance/other-income`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p84-acct' },
            body: JSON.stringify(payload)
        });
        assert.equal(replayRes.status, 200);
        assert.equal((await replayRes.json()).duplicate, true);
        assert.equal(otherIncomeRows.length, 1);

        // Mismatched payload with same idempotency key returns 409 Conflict
        const conflictRes = await fetch(`${baseUrl}/api/admin/finance/other-income`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p84-acct' },
            body: JSON.stringify({ ...payload, amount: 99999 })
        });
        assert.equal(conflictRes.status, 409);

        // Accountant can record expense idempotently
        const expPayload = {
            category: 'Utilities', title: 'Generator Fuel', amount: 4500,
            expenseDate: '2026-12-06', idempotencyKey: 'idem-expense-8401'
        };
        assert.equal((await fetch(`${baseUrl}/api/admin/expenses`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p84-acct' },
            body: JSON.stringify(expPayload)
        })).status, 201);
        const expReplay = await fetch(`${baseUrl}/api/admin/expenses`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p84-acct' },
            body: JSON.stringify(expPayload)
        });
        assert.equal(expReplay.status, 200);
        assert.equal((await expReplay.json()).duplicate, true);

        // Financial audit trail accessible by accountant
        const auditRes = await fetch(`${baseUrl}/api/admin/finance/audit-logs`, {
            headers: { Cookie: 'agh_admin_session=p84-acct' }
        });
        assert.equal(auditRes.status, 200);
        assert.equal((await auditRes.json())[0].targetType, 'other_income');
    } finally {
        adminSessions.delete('p84-mgr');
        adminSessions.delete('p84-acct');
        adminSessions.delete('p84-rec');
        adminSessions.delete('p84-kit');
        db.execute = originalExecute;
        db.getConnection = originalGetConnection;
    }
});

test('Phase 8.4 finance summary & unified ledger compute exact P&L, separate supplier AP without double counting, and include low-stock alerts', async () => {
    const originalExecute = db.execute;
    adminSessions.set('p84-sum-acct', {
        expiresAt: Date.now() + 60000,
        user: { id: 35, username: 'sumacct', fullName: 'Summary Accountant', role: 'accountant' }
    });

    db.execute = async (sql) => {
        const query = String(sql).replace(/\s+/g, ' ').trim();
        if (query.includes('AS roomRefunded')) {
            return [[{
                roomCollected: 25000, restaurantCollected: 6000, otherIncomeCollected: 4000,
                roomRefunded: 2000, restaurantRefunded: 0, otherRefunded: 0
            }], []];
        }
        if (query.includes('GROUP BY COALESCE(NULLIF(income_category')) {
            return [[{ category: 'Event & Banquet', total: 4000 }], []];
        }
        if (query.includes('FROM agh_bookings b LEFT JOIN')) {
            return [[{ billedInRange: 30000, pendingBalance: 7000 }], []];
        }
        if (query.includes('FROM agh_restaurant_orders o LEFT JOIN')) {
            return [[{ billedInRange: 7500, pendingBalance: 1500 }], []];
        }
        if (query.includes('FROM agh_expenses WHERE expense_date BETWEEN')) {
            return [[
                { category: 'Utilities', total: 5000 },
                { category: 'Maintenance', total: 3000 }
            ], []];
        }
        if (query.includes('AS invoicesInRange')) {
            return [[{ invoicesInRange: 10000, paymentsInRange: 6500 }], []];
        }
        if (query.includes('AS outstandingPayables')) {
            return [[{ outstandingPayables: 3500, unpaidInvoiceCount: 1 }], []];
        }
        if (query.includes('AS totalValuation')) {
            return [[{ activeItems: 12, totalValuation: 48000, lowStockCount: 2, outOfStockCount: 1, overstockCount: 0 }], []];
        }
        if (query.includes('AS purchasesCostInRange')) {
            return [[{ purchasesCostInRange: 10000 }], []];
        }
        if (query.includes('FROM agh_inventory_alerts a JOIN')) {
            return [[{
                alertId: 5, itemId: 9, conditionType: 'low_stock',
                sku: 'HK-TOWEL-01', itemName: 'Bath Towel', quantity: 3, minimumStock: 10, unitCost: 350,
                preferredSupplierName: 'Addis Textile PLC', acknowledgedBy: '', createdAt: '2026-12-06 08:00:00'
            }], []];
        }
        if (query.includes('FROM ( SELECT CONCAT(\'PAY-\'')) {
            return [[
                {
                    ledgerId: 'PAY-1', entryType: 'room_payment', direction: 'inflow', referenceNumber: 'RCPT-1',
                    category: 'Room Booking', title: 'AGH-1', method: 'Cash at hotel', amount: 25000,
                    entryDate: '2026-12-06', notes: '', recordedBy: 'rec', recordedAt: '2026-12-06 09:00:00', affectsOperatingPnl: 1
                },
                {
                    ledgerId: 'PAY-2', entryType: 'other_income', direction: 'inflow', referenceNumber: 'RCPT-2',
                    category: 'Event & Banquet', title: 'Conference', method: 'Bank transfer', amount: 4000,
                    entryDate: '2026-12-06', notes: '', recordedBy: 'sumacct', recordedAt: '2026-12-06 09:30:00', affectsOperatingPnl: 1
                },
                {
                    ledgerId: 'PAY-3', entryType: 'refund', direction: 'outflow', referenceNumber: 'RCPT-3',
                    category: 'Room Booking', title: 'AGH-2', method: 'Telebirr', amount: 2000,
                    entryDate: '2026-12-06', notes: '', recordedBy: 'mgr', recordedAt: '2026-12-06 10:00:00', affectsOperatingPnl: 1
                },
                {
                    ledgerId: 'EXP-1', entryType: 'expense', direction: 'outflow', referenceNumber: 'EXP-1',
                    category: 'Utilities', title: 'Power Bill', method: 'Operating Expense', amount: 5000,
                    entryDate: '2026-12-06', notes: '', recordedBy: 'sumacct', recordedAt: '2026-12-06 11:00:00', affectsOperatingPnl: 1
                },
                {
                    ledgerId: 'SUP-1', entryType: 'supplier_payment', direction: 'outflow', referenceNumber: 'INV-100',
                    category: 'Supplier Payable', title: 'Addis Textile PLC · Invoice INV-100', method: 'Bank transfer', amount: 6500,
                    entryDate: '2026-12-06', notes: '', recordedBy: 'sumacct', recordedAt: '2026-12-06 12:00:00', affectsOperatingPnl: 0
                }
            ], []];
        }
        throw new Error(`Unexpected Phase 8.4 summary/ledger query: ${query}`);
    };

    try {
        const sumRes = await fetch(`${baseUrl}/api/admin/finance/summary?from=2026-12-01&to=2026-12-06`, {
            headers: { Cookie: 'agh_admin_session=p84-sum-acct' }
        });
        assert.equal(sumRes.status, 200);
        const sum = await sumRes.json();

        // Net revenue = (25000 + 6000 + 4000) - 2000 = 33000
        assert.equal(sum.revenue.totalGrossCollected, 35000);
        assert.equal(sum.revenue.totalRefunds, 2000);
        assert.equal(sum.revenue.netCollectedRevenue, 33000);
        assert.equal(sum.revenue.roomPendingBalance, 7000);
        assert.equal(sum.revenue.restaurantPendingBalance, 1500);

        // Operating expenses = 5000 + 3000 = 8000 (supplier payment 6500 NOT double counted)
        assert.equal(sum.expenses.operatingExpensesTotal, 8000);
        assert.equal(sum.expenses.maintenanceExpensesTotal, 3000);
        assert.equal(sum.suppliers.paymentsInRange, 6500);
        assert.equal(sum.suppliers.outstandingPayables, 3500);

        // Net operating profit = 33000 - 8000 = 25000; Net cash after AP = 25000 - 6500 = 18500
        assert.equal(sum.profitAndLoss.netOperatingProfit, 25000);
        assert.equal(sum.profitAndLoss.netCashAfterSupplierPayments, 18500);

        // Inventory & low-stock alerts integrated cleanly
        assert.equal(sum.inventory.totalValuation, 48000);
        assert.equal(sum.inventory.lowStockCount, 2);
        assert.equal(sum.inventory.activeAlerts[0].preferredSupplierName, 'Addis Textile PLC');

        // Ledger tests: returns all entries & filter by supplier_payment works without double counting operating profit
        const ledgerRes = await fetch(`${baseUrl}/api/admin/finance/ledger?from=2026-12-01&to=2026-12-06&entryType=supplier_payment`, {
            headers: { Cookie: 'agh_admin_session=p84-sum-acct' }
        });
        assert.equal(ledgerRes.status, 200);
        const ledger = await ledgerRes.json();
        assert.equal(ledger.totals.inflows, 29000);
        assert.equal(ledger.totals.refunds, 2000);
        assert.equal(ledger.totals.operatingExpenses, 5000);
        assert.equal(ledger.totals.supplierPayments, 6500);
        assert.equal(ledger.totals.netProfit, 22000);
        assert.equal(ledger.entries.length, 1);
        assert.equal(ledger.entries[0].entryType, 'supplier_payment');
        assert.equal(ledger.entries[0].affectsOperatingPnl, false);
    } finally {
        adminSessions.delete('p84-sum-acct');
        db.execute = originalExecute;
    }
});

test('Phase 8.5 notifications enforce RBAC, customer privacy, deduplication, and read-state transitions', async () => {
    const originalExecute = db.execute;
    adminSessions.set('p85-kit', { expiresAt: Date.now() + 60000, user: { id: 31, username: 'kit85', fullName: 'Kitchen 85', role: 'kitchen' } });
    adminSessions.set('p85-rec', { expiresAt: Date.now() + 60000, user: { id: 32, username: 'rec85', fullName: 'Reception 85', role: 'reception' } });
    customerSessions.set('p85-cust-a', { expiresAt: Date.now() + 60000, customer: { id: 901, fullName: 'Guest A', email: 'a@example.com', phone: '0911000001' } });
    customerSessions.set('p85-cust-b', { expiresAt: Date.now() + 60000, customer: { id: 902, fullName: 'Guest B', email: 'b@example.com', phone: '0911000002' } });

    const notifications = [
        {
            id: 1, recipientScope: 'admin', targetRole: 'manager,reception', customerId: null,
            category: 'booking', title: 'New reservation received', message: 'AGH-P85BOOK',
            referenceType: 'booking', referenceId: 'AGH-P85BOOK', dedupKey: 'admin:booking:created:AGH-P85BOOK',
            isRead: 0, readAt: null, readBy: null, createdAt: '2026-12-06 10:00:00'
        },
        {
            id: 2, recipientScope: 'admin', targetRole: 'manager,kitchen', customerId: null,
            category: 'order', title: 'New restaurant order', message: 'FOOD-P85ORD',
            referenceType: 'order', referenceId: 'FOOD-P85ORD', dedupKey: 'admin:order:created:FOOD-P85ORD',
            isRead: 0, readAt: null, readBy: null, createdAt: '2026-12-06 10:01:00'
        },
        {
            id: 3, recipientScope: 'customer', targetRole: '', customerId: 901,
            category: 'booking', title: 'Reservation confirmed', message: 'AGH-P85BOOK confirmed',
            referenceType: 'booking', referenceId: 'AGH-P85BOOK', dedupKey: 'cust:booking:status:AGH-P85BOOK:confirmed',
            isRead: 0, readAt: null, readBy: null, createdAt: '2026-12-06 10:02:00'
        }
    ];
    let nextId = 10;

    const mockExecutor = {
        execute: async (sql, values = []) => {
            const query = String(sql).replace(/\s+/g, ' ').trim();
            if (query.includes('INSERT IGNORE INTO agh_notifications')) {
                const dedupKey = values[8];
                if (dedupKey && notifications.some(n => n.dedupKey === dedupKey)) {
                    return [{ affectedRows: 0, insertId: 0 }, []];
                }
                const row = {
                    id: nextId++,
                    recipientScope: values[0],
                    targetRole: values[1],
                    customerId: values[2],
                    category: values[3],
                    title: values[4],
                    message: values[5],
                    referenceType: values[6],
                    referenceId: values[7],
                    dedupKey,
                    isRead: 0,
                    readAt: null,
                    readBy: null,
                    createdAt: '2026-12-06 10:05:00'
                };
                notifications.push(row);
                return [{ affectedRows: 1, insertId: row.id }, []];
            }
            if (query.includes('SELECT id, recipient_scope AS recipientScope, target_role AS targetRole FROM agh_notifications')) {
                const hit = notifications.find(n => n.id === values[0]);
                return [hit ? [hit] : [], []];
            }
            if (query.includes('SELECT id, recipient_scope AS recipientScope, customer_id AS customerId FROM agh_notifications')) {
                const hit = notifications.find(n => n.id === values[0]);
                return [hit ? [hit] : [], []];
            }
            if (query.includes("UPDATE agh_notifications SET is_read = TRUE, read_at = COALESCE(read_at, UTC_TIMESTAMP()), read_by = COALESCE(read_by, ?) WHERE id = ?")) {
                const hit = notifications.find(n => n.id === values[1]);
                if (hit) {
                    hit.isRead = 1;
                    hit.readBy = values[0];
                    hit.readAt = '2026-12-06 10:06:00';
                }
                return [{ affectedRows: hit ? 1 : 0 }, []];
            }
            if (query.includes("UPDATE agh_notifications SET is_read = TRUE, read_at = COALESCE(read_at, UTC_TIMESTAMP()) WHERE id = ? AND customer_id = ?")) {
                const hit = notifications.find(n => n.id === values[0] && n.customerId === values[1]);
                if (hit) {
                    hit.isRead = 1;
                    hit.readAt = '2026-12-06 10:06:00';
                }
                return [{ affectedRows: hit ? 1 : 0 }, []];
            }
            if (query.includes("UPDATE agh_notifications SET is_read = TRUE") && query.includes("FIND_IN_SET(?, target_role)")) {
                const actor = values[0];
                const role = values[1];
                const cat = values[2] || '';
                let updated = 0;
                notifications.forEach(n => {
                    if (n.recipientScope === 'admin' && n.targetRole.split(',').includes(role) && !n.isRead && (!cat || n.category === cat)) {
                        n.isRead = 1;
                        n.readBy = actor;
                        n.readAt = '2026-12-06 10:07:00';
                        updated += 1;
                    }
                });
                return [{ affectedRows: updated }, []];
            }
            if (query.includes("UPDATE agh_notifications SET is_read = TRUE") && query.includes("customer_id = ?")) {
                const custId = values[0];
                const cat = values[1] || '';
                let updated = 0;
                notifications.forEach(n => {
                    if (n.recipientScope === 'customer' && n.customerId === custId && !n.isRead && (!cat || n.category === cat)) {
                        n.isRead = 1;
                        n.readAt = '2026-12-06 10:07:00';
                        updated += 1;
                    }
                });
                return [{ affectedRows: updated }, []];
            }
            if (query.includes('COALESCE(SUM(is_read = FALSE), 0) AS unreadCount') && query.includes("recipient_scope = 'admin'")) {
                const role = values[0];
                const count = notifications.filter(n => n.recipientScope === 'admin' && n.targetRole.split(',').includes(role) && !n.isRead).length;
                return [[{ unreadCount: count }], []];
            }
            if (query.includes('COALESCE(SUM(is_read = FALSE), 0) AS unreadCount') && query.includes("recipient_scope = 'customer'")) {
                const custId = values[0];
                const count = notifications.filter(n => n.recipientScope === 'customer' && n.customerId === custId && !n.isRead).length;
                return [[{ unreadCount: count }], []];
            }
            if (query.includes('FROM agh_notifications WHERE recipient_scope = \'admin\'')) {
                const role = values[0];
                const cat = values[1] || '';
                let rows = notifications.filter(n => n.recipientScope === 'admin' && n.targetRole.split(',').includes(role));
                if (query.includes('is_read = FALSE')) rows = rows.filter(n => !n.isRead);
                if (query.includes('is_read = TRUE')) rows = rows.filter(n => n.isRead);
                if (cat) rows = rows.filter(n => n.category === cat);
                return [rows, []];
            }
            if (query.includes('FROM agh_notifications WHERE recipient_scope = \'customer\'')) {
                const custId = values[0];
                const cat = values[1] || '';
                let rows = notifications.filter(n => n.recipientScope === 'customer' && n.customerId === custId);
                if (query.includes('is_read = FALSE')) rows = rows.filter(n => !n.isRead);
                if (cat) rows = rows.filter(n => n.category === cat);
                return [rows, []];
            }
            throw new Error(`Unexpected Phase 8.5 notif query: ${query}`);
        }
    };
    db.execute = mockExecutor.execute;

    try {
        // 1. Direct deduplication + >80-char key compaction check
        const longKey = `admin:payment:${'X'.repeat(95)}`;
        const firstCreate = await createNotification(mockExecutor, {
            recipientScope: 'admin', targetRole: 'manager,accountant', category: 'payment',
            title: 'Payment recorded', message: 'RCPT-85 · 2000 ETB', dedupKey: longKey
        });
        assert.equal(firstCreate.created, true);
        assert.equal(firstCreate.duplicate, false);
        assert.ok(notifications[notifications.length - 1].dedupKey.length <= 80);

        const secondCreate = await createNotification(mockExecutor, {
            recipientScope: 'admin', targetRole: 'manager,accountant', category: 'payment',
            title: 'Payment recorded', message: 'RCPT-85 · 2000 ETB', dedupKey: longKey
        });
        assert.equal(secondCreate.created, false);
        assert.equal(secondCreate.duplicate, true);

        // 2. Unauthenticated rejected & invalid filters rejected with 400
        assert.equal((await fetch(`${baseUrl}/api/admin/notifications`)).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/customer/notifications`)).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/admin/notifications?status=invalid`, {
            headers: { Cookie: 'agh_admin_session=p85-rec' }
        })).status, 400);

        // 3. Kitchen sees ONLY order notifications, cannot mark reception booking notification read (403)
        const kitList = await (await fetch(`${baseUrl}/api/admin/notifications`, {
            headers: { Cookie: 'agh_admin_session=p85-kit' }
        })).json();
        assert.equal(kitList.unreadCount, 1);
        assert.deepEqual(kitList.notifications.map(n => n.category), ['order']);

        const kitForbidden = await fetch(`${baseUrl}/api/admin/notifications/1/read`, {
            method: 'PATCH',
            headers: { Cookie: 'agh_admin_session=p85-kit' }
        });
        assert.equal(kitForbidden.status, 403);

        // 4. Reception marks booking notification read
        const recMark = await fetch(`${baseUrl}/api/admin/notifications/1/read`, {
            method: 'PATCH',
            headers: { Cookie: 'agh_admin_session=p85-rec' }
        });
        assert.equal(recMark.status, 200);
        assert.equal((await recMark.json()).unreadCount, 0);

        // 5. Customer privacy: Customer B cannot see or mark Customer A's notification
        const custBList = await (await fetch(`${baseUrl}/api/customer/notifications`, {
            headers: { Cookie: 'agh_customer_session=p85-cust-b' }
        })).json();
        assert.equal(custBList.unreadCount, 0);
        assert.equal(custBList.notifications.length, 0);

        const custBForbidden = await fetch(`${baseUrl}/api/customer/notifications/3/read`, {
            method: 'PATCH',
            headers: { Cookie: 'agh_customer_session=p85-cust-b' }
        });
        assert.equal(custBForbidden.status, 403);

        const custAReadAll = await fetch(`${baseUrl}/api/customer/notifications/read-all`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_customer_session=p85-cust-a' },
            body: JSON.stringify({})
        });
        assert.equal(custAReadAll.status, 200);
        assert.deepEqual(await custAReadAll.json(), { updatedCount: 1, unreadCount: 0 });
    } finally {
        adminSessions.delete('p85-kit');
        adminSessions.delete('p85-rec');
        customerSessions.delete('p85-cust-a');
        customerSessions.delete('p85-cust-b');
        db.execute = originalExecute;
    }
});

test('Phase 8.5 review moderation filters, audit logging, customer notifications, and portal UI render safely', async () => {
    const originalExecute = db.execute;
    adminSessions.set('p85-mgr', { expiresAt: Date.now() + 60000, user: { id: 33, username: 'mgr85', fullName: 'Manager 85', role: 'manager' } });
    adminSessions.set('p85-kit2', { expiresAt: Date.now() + 60000, user: { id: 34, username: 'kit85b', fullName: 'Kitchen 85b', role: 'kitchen' } });

    const createdNotifs = [];
    const auditRows = [];
    let filterSqlObserved = '';
    let filterParamsObserved = [];

    db.execute = async (sql, values = []) => {
        const query = String(sql).replace(/\s+/g, ' ').trim();
        if (query.includes('FROM agh_reviews') && query.includes('ORDER BY created_at')) {
            filterSqlObserved = query;
            filterParamsObserved = values;
            return [[{
                id: 55, guestName: 'Lensa Guest', rating: 2, cleanlinessRating: 1,
                serviceRating: 4, foodRating: 3, verifiedStay: 1, adminResponse: null,
                respondedAt: null, moderatedBy: null, moderatedAt: null,
                reviewText: 'Carpet needed vacuuming.', status: 'pending', createdAt: '2026-12-06 09:00:00'
            }], []];
        }
        if (query.includes('UPDATE agh_reviews') && query.includes('admin_response')) {
            return [{ affectedRows: 1 }, []];
        }
        if (query.includes('UPDATE agh_reviews SET moderated_by')) {
            assert.equal(values[0], 'mgr85');
            return [{ affectedRows: 1 }, []];
        }
        if (query.includes('INSERT INTO agh_audit_logs')) {
            auditRows.push({ action: values[2], targetType: values[3], targetId: values[4] });
            return [{ insertId: 1 }, []];
        }
        if (query.includes('SELECT customer_id AS customerId FROM agh_reviews')) {
            return [[{ customerId: 901 }], []];
        }
        if (query.includes('INSERT IGNORE INTO agh_notifications')) {
            createdNotifs.push({ scope: values[0], customerId: values[2], category: values[3], title: values[4], dedupKey: values[8] });
            return [{ affectedRows: 1, insertId: 99 }, []];
        }
        throw new Error(`Unexpected Phase 8.5 review query: ${query}`);
    };

    try {
        assert.equal((await fetch(`${baseUrl}/api/admin/reviews?status=pending`, {
            headers: { Cookie: 'agh_admin_session=p85-kit2' }
        })).status, 403);
        assert.equal((await fetch(`${baseUrl}/api/admin/reviews?status=bogus`, {
            headers: { Cookie: 'agh_admin_session=p85-mgr' }
        })).status, 400);

        const filteredRes = await fetch(`${baseUrl}/api/admin/reviews?status=pending&rating=2&search=carpet`, {
            headers: { Cookie: 'agh_admin_session=p85-mgr' }
        });
        assert.equal(filteredRes.status, 200);
        assert.match(filterSqlObserved, /status = \? AND rating = \? AND/);
        assert.deepEqual(filterParamsObserved, ['pending', 2, '%carpet%', '%carpet%', '%carpet%']);

        const modRes = await fetch(`${baseUrl}/api/admin/reviews/55`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p85-mgr' },
            body: JSON.stringify({ status: 'published', adminResponse: 'Thank you for letting us fix the carpet.' })
        });
        assert.equal(modRes.status, 200);
        assert.equal(auditRows[0].action, 'review_moderated');
        assert.equal(createdNotifs[0].scope, 'customer');
        assert.equal(createdNotifs[0].customerId, 901);
        assert.equal(createdNotifs[0].category, 'review');

        const adminHtml = fs.readFileSync(path.join(__dirname, 'admin.html'), 'utf8');
        const accountHtml = fs.readFileSync(path.join(__dirname, 'account.html'), 'utf8');
        assert.match(adminHtml, /adminPanelNotifications/);
        assert.match(adminHtml, /reviewFilterForm/);
        assert.match(accountHtml, /customerPanelNotifications/);
        assert.match(accountHtml, /customerPanelReviews/);
    } finally {
        adminSessions.delete('p85-mgr');
        adminSessions.delete('p85-kit2');
        db.execute = originalExecute;
    }
});

test('Phase 9 UI/UX transformation: design tokens, unique photography, sidebar, charts, modals, and preserved IDs', () => {
    const css = fs.readFileSync(path.join(__dirname, 'style.css'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const indexJs = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
    const adminHtml = fs.readFileSync(path.join(__dirname, 'admin.html'), 'utf8');
    const adminJs = fs.readFileSync(path.join(__dirname, 'admin.js'), 'utf8');
    const adminLoginHtml = fs.readFileSync(path.join(__dirname, 'admin-login.html'), 'utf8');
    const accountHtml = fs.readFileSync(path.join(__dirname, 'account.html'), 'utf8');
    const reviewsHtml = fs.readFileSync(path.join(__dirname, 'reviews.html'), 'utf8');

    assert.match(css, /--navy:\s*#10243A/);
    assert.match(css, /--gold:\s*#C9A45C/);
    assert.match(css, /--warm-white:\s*#FAF9F6/);
    assert.match(css, /--charcoal:\s*#252525/);
    assert.match(css, /--soft-gray:\s*#F1F2F4/);
    assert.match(css, /--success:\s*#198754/);
    assert.match(css, /--danger:\s*#B91C1C/);
    assert.match(css, /--info:\s*#1D4ED8/);

    const photoIds = Array.from(indexHtml.matchAll(/src="https:\/\/images\.unsplash\.com\/(photo-[^?"]+)/g), m => m[1]);
    assert.ok(photoIds.length >= 18, 'Expected at least 18 public hotel photographs');
    assert.equal(new Set(photoIds).size, photoIds.length, 'Every hotel section/room/gallery photo must be unique');

    assert.match(indexHtml, /id="floatingCartBar"/);
    assert.match(indexHtml, /id="roomQuickViewModal"/);
    assert.match(indexHtml, /id="bookingForm"/);
    assert.match(indexHtml, /id="foodOrderForm"/);
    assert.match(indexJs, /initPhase9PublicExperience/);

    assert.match(adminHtml, /id="adminSidebar"/);
    assert.match(adminHtml, /id="adminSidebarToggle"/);
    assert.match(adminHtml, /id="adminActionModal"/);
    assert.match(adminHtml, /id="overviewOperationsChartWrap"/);
    assert.match(adminHtml, /id="overviewFinanceChartWrap"/);
    assert.match(adminHtml, /id="summaryNetProfit"/);

    const confirmCalls = adminJs.match(/window\.confirm\(/g) || [];
    const promptCalls = adminJs.match(/window\.prompt\(/g) || [];
    assert.equal(confirmCalls.length, 1, 'Only dialog fallback inside openAdminActionDialog may call window.confirm');
    assert.equal(promptCalls.length, 1, 'Only dialog fallback inside openAdminActionDialog may call window.prompt');

    assert.match(adminLoginHtml, /id="toggleAdminPassword"/);
    assert.match(accountHtml, /id="toggleLoginPassword"/);
    assert.match(accountHtml, /id="toggleRegisterPassword"/);
    assert.match(accountHtml, /class="admin-summary-grid customer-summary-grid"/);
    assert.match(reviewsHtml, /class="nav-book"/);
});

test('Phase 10 security headers, CSP, CORS/Origin CSRF blocking, webhook exemption, and malformed cookie resilience', async () => {
    const origEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    adminSessions.set('p10-csrftest', {
        expiresAt: Date.now() + 60000,
        lastActivityAt: Date.now(),
        user: { id: 1, username: 'p10mgr', fullName: 'Manager', role: 'manager' }
    });
    try {
        const homeRes = await fetch(`${baseUrl}/`);
        assert.equal(homeRes.status, 200);
        const csp = homeRes.headers.get('content-security-policy') || '';
        assert.match(csp, /default-src 'self'/);
        assert.match(csp, /object-src 'none'/);
        assert.match(csp, /frame-ancestors 'self'/);
        assert.equal(homeRes.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(homeRes.headers.get('x-frame-options'), 'SAMEORIGIN');
        assert.equal(homeRes.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');
        assert.equal(homeRes.headers.get('cross-origin-opener-policy'), 'same-origin');

        const blockedPost = await fetch(`${baseUrl}/api/admin/logout`, {
            method: 'POST',
            headers: {
                Origin: 'https://evil.example',
                Cookie: 'agh_admin_session=p10-csrftest'
            }
        });
        assert.equal(blockedPost.status, 403);

        const blockedNullOrigin = await fetch(`${baseUrl}/api/admin/overview`, {
            headers: {
                Origin: 'null',
                Cookie: 'agh_admin_session=p10-csrftest'
            }
        });
        assert.equal(blockedNullOrigin.status, 403);

        const malformedCookie = await fetch(`${baseUrl}/api/admin/session`, {
            headers: { Cookie: 'agh_admin_session=%E0%A4%A; agh_customer_session=%E0%A4%A' }
        });
        assert.equal(malformedCookie.status, 200);
        assert.deepEqual(await malformedCookie.json(), { authenticated: false });

        const webhookBypass = await fetch(`${baseUrl}/api/payments/chapa/webhook`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Origin: 'https://api.chapa.co'
            },
            body: JSON.stringify({ tx_ref: 'AGHCHAPA-TEST' })
        });
        assert.notEqual(webhookBypass.status, 403);
    } finally {
        adminSessions.delete('p10-csrftest');
        if (origEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = origEnv;
    }
});

test('Phase 10 password complexity, session idle timeout, and session token rotation', async () => {
    const originalExecute = db.execute;
    adminSessions.set('p10-mgr-pw', {
        expiresAt: Date.now() + 60000,
        lastActivityAt: Date.now(),
        user: { id: 1, username: 'p10mgr', fullName: 'Manager', role: 'manager' }
    });
    adminSessions.set('p10-idle-expired', {
        expiresAt: Date.now() + 60000,
        lastActivityAt: Date.now() - (3 * 60 * 60 * 1000),
        user: { id: 2, username: 'p10rec', fullName: 'Reception', role: 'reception' }
    });
    customerSessions.set('p10-cust-idle', {
        expiresAt: Date.now() + 60000,
        lastActivityAt: Date.now() - (7 * 60 * 60 * 1000),
        customer: { id: 55, fullName: 'Idle Guest', email: 'idle@example.com', phone: '0911223344' }
    });

    db.execute = async () => {
        throw new Error('Weak password requests should fail validation before DB query');
    };
    try {
        for (const weakPw of ['12345678', 'password', 'aaaaaaaa']) {
            const custReg = await fetch(`${baseUrl}/api/customer/register`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    fullName: 'Guest Name',
                    email: 'weak.pass@example.com',
                    phone: '+251911223344',
                    password: weakPw
                })
            });
            assert.equal(custReg.status, 400);

            const staffCreate = await fetch(`${baseUrl}/api/admin/staff`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Cookie: 'agh_admin_session=p10-mgr-pw' },
                body: JSON.stringify({
                    username: 'weak_staff_1',
                    fullName: 'Weak Staff',
                    role: 'reception',
                    password: weakPw
                })
            });
            assert.equal(staffCreate.status, 400);
        }

        const idleAdmin = await fetch(`${baseUrl}/api/admin/overview`, {
            headers: { Cookie: 'agh_admin_session=p10-idle-expired' }
        });
        assert.equal(idleAdmin.status, 401);
        assert.equal(adminSessions.has('p10-idle-expired'), false);

        const idleCustomer = await fetch(`${baseUrl}/api/customer/bookings`, {
            headers: { Cookie: 'agh_customer_session=p10-cust-idle' }
        });
        assert.equal(idleCustomer.status, 401);
        assert.equal(customerSessions.has('p10-cust-idle'), false);

        const origAdminUser = process.env.ADMIN_USERNAME;
        const origAdminPw = process.env.ADMIN_PASSWORD;
        process.env.ADMIN_USERNAME = 'p10_rotate_mgr';
        process.env.ADMIN_PASSWORD = 'RotateStrongPassword2026!';
        try {
            adminSessions.set('p10-old-token', {
                expiresAt: Date.now() + 60000,
                lastActivityAt: Date.now(),
                user: { id: null, username: 'p10_rotate_mgr', fullName: 'Manager', role: 'manager' }
            });
            const relogin = await fetch(`${baseUrl}/api/admin/login`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Cookie: 'agh_admin_session=p10-old-token'
                },
                body: JSON.stringify({
                    username: 'p10_rotate_mgr',
                    password: 'RotateStrongPassword2026!'
                })
            });
            assert.equal(relogin.status, 200);
            assert.equal(adminSessions.has('p10-old-token'), false, 'Old session token must be invalidated upon login');
            const newCookie = relogin.headers.get('set-cookie') || '';
            assert.match(newCookie, /agh_admin_session=[a-f0-9]{64}/);
        } finally {
            if (origAdminUser === undefined) delete process.env.ADMIN_USERNAME;
            else process.env.ADMIN_USERNAME = origAdminUser;
            if (origAdminPw === undefined) delete process.env.ADMIN_PASSWORD;
            else process.env.ADMIN_PASSWORD = origAdminPw;
        }
    } finally {
        adminSessions.delete('p10-mgr-pw');
        adminSessions.delete('p10-idle-expired');
        customerSessions.delete('p10-cust-idle');
        db.execute = originalExecute;
    }
});

test('Phase 10 SQL injection guards, XSS payload handling, health readiness, and Chapa production HTTPS enforcement', async () => {
    const originalQuery = db.query;
    const originalExecute = db.execute;
    const origEnv = process.env.NODE_ENV;
    const origAppBase = process.env.APP_BASE_URL;
    const origChapaSecret = process.env.CHAPA_SECRET_KEY;
    const origFetch = chapaClient.fetch;
    const origGetConnection = db.getConnection;

    db.query = async () => [[{ healthy: 1 }], []];
    try {
        const healthOk = await fetch(`${baseUrl}/api/health`);
        assert.equal(healthOk.status, 200);
        assert.deepEqual(await healthOk.json(), { status: 'ok', database: 'connected' });

        db.query = async () => { throw new Error('Simulated connection drop'); };
        const healthFail = await fetch(`${baseUrl}/api/health`);
        assert.equal(healthFail.status, 503);
        assert.deepEqual(await healthFail.json(), { status: 'degraded', database: 'disconnected' });

        process.env.NODE_ENV = 'production';
        db.query = async () => [[{ 1: 1 }], []];
        const prodTestDb = await fetch(`${baseUrl}/api/test-db`);
        assert.equal(prodTestDb.status, 200);
        const testDbBody = await prodTestDb.json();
        assert.equal(testDbBody.databaseTime, undefined, 'Production /api/test-db must not expose raw database timestamp to anonymous callers');
        delete process.env.NODE_ENV;

        const sqliAvail = await fetch(`${baseUrl}/api/booking-availability?roomType=Standard%20Room' OR '1'='1&checkIn=2027-02-01&checkOut=2027-02-02&roomCount=1`);
        assert.equal(sqliAvail.status, 400);

        let observedLookupParams = null;
        db.execute = async (sql, params) => {
            observedLookupParams = { sql: String(sql), params };
            return [[], []];
        };
        const sqliLookup = await fetch(`${baseUrl}/api/bookings/status`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ bookingReference: "AGH-1' OR 1=1--", phone: '0911223344' })
        });
        assert.equal(sqliLookup.status, 404);
        assert.ok(observedLookupParams && observedLookupParams.sql.includes('WHERE booking_reference = ?'));
        assert.deepEqual(observedLookupParams.params, ["AGH-1' OR 1=1--"]);

        process.env.NODE_ENV = 'production';
        process.env.APP_BASE_URL = 'http://insecure.example.com';
        process.env.CHAPA_SECRET_KEY = 'CHASECK_LIVE-example';
        let capturedInitBody = null;
        chapaClient.fetch = async (url, opts) => {
            capturedInitBody = JSON.parse(opts.body);
            return new Response(JSON.stringify({
                status: 'success',
                data: { checkout_url: 'https://checkout.chapa.co/checkout/payment/test-https' }
            }), { status: 200 });
        };
        customerSessions.set('p10-chapa-https', {
            expiresAt: Date.now() + 60000,
            lastActivityAt: Date.now(),
            customer: { id: 88, fullName: '<script>alert(1)</script>', email: 'p10chapa@example.com', phone: '+251911223344' }
        });
        db.getConnection = async () => ({
            beginTransaction: async () => {},
            commit: async () => {},
            rollback: async () => {},
            release: () => {},
            execute: async sql => {
                const q = String(sql);
                if (q.includes('FROM agh_bookings b')) return [[{ id: 10, bookingReference: 'AGH-P10', status: 'pending', totalPrice: 2000 }], []];
                if (q.includes('FROM agh_payments')) return [[{ totalPaid: 0, totalRefunded: 0 }], []];
                return [[], []];
            }
        });
        db.execute = async () => [[], []];

        const initRes = await fetch(`${baseUrl}/api/customer/payments/chapa/init`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: 'agh_customer_session=p10-chapa-https' },
            body: JSON.stringify({ bookingReference: 'AGH-P10' })
        });
        assert.equal(initRes.status, 201);
        assert.ok(capturedInitBody.callback_url.startsWith('https://'), 'Production Chapa callback_url must enforce HTTPS');
        assert.ok(capturedInitBody.return_url.startsWith('https://'), 'Production Chapa return_url must enforce HTTPS');
    } finally {
        customerSessions.delete('p10-chapa-https');
        chapaClient.fetch = origFetch;
        db.getConnection = origGetConnection;
        db.query = originalQuery;
        db.execute = originalExecute;
        if (origEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = origEnv;
        if (origAppBase === undefined) delete process.env.APP_BASE_URL;
        else process.env.APP_BASE_URL = origAppBase;
        if (origChapaSecret === undefined) delete process.env.CHAPA_SECRET_KEY;
        else process.env.CHAPA_SECRET_KEY = origChapaSecret;
    }
});

test('Phase 11 luxury UI/UX redesign preserves security, adds hotel amenities, concierge lounge, SVG favicons, and zero inline scripts', () => {
    const css = fs.readFileSync(path.join(__dirname, 'style.css'), 'utf8');
    const htmlFiles = ['index.html', 'reviews.html', 'account.html', 'admin.html', 'admin-login.html'];
    for (const file of htmlFiles) {
        const html = fs.readFileSync(path.join(__dirname, file), 'utf8');
        assert.match(html, /rel="icon" type="image\/svg\+xml"/, `${file} must include SVG favicon to prevent 404`);
        assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?\S/, `${file} must not add inline scripts blocked by CSP`);
    }

    const indexHtml = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const accountHtml = fs.readFileSync(path.join(__dirname, 'account.html'), 'utf8');
    const accountJs = fs.readFileSync(path.join(__dirname, 'account.js'), 'utf8');
    const adminJs = fs.readFileSync(path.join(__dirname, 'admin.js'), 'utf8');

    assert.match(indexHtml, /class="hero-credentials"/);
    assert.match(indexHtml, /class="room-amenities"/);
    assert.match(indexHtml, /class="booking-concierge-hours"/);
    assert.match(indexHtml, /id="roomQuickViewAmenities"/);
    assert.match(accountHtml, /class="customer-lounge-actions"/);
    assert.match(accountJs, /loungeBookTitle/);
    assert.match(adminJs, /#10243A/);
    assert.match(adminJs, /#C9A45C/);
    assert.match(css, /\.customer-lounge-actions/);
});

test('Phase 11.5 ultra-luxury enhancements preserve security, translations, and responsive layout hooks', () => {
    const css = fs.readFileSync(path.join(__dirname, 'style.css'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const indexJs = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
    const accountHtml = fs.readFileSync(path.join(__dirname, 'account.html'), 'utf8');
    const adminHtml = fs.readFileSync(path.join(__dirname, 'admin.html'), 'utf8');

    assert.match(indexHtml, /class="hero-eyebrow-rule"/);
    assert.match(indexHtml, /class="pool-highlights"/);
    assert.match(indexHtml, /class="signature-spaces-grid"/);
    assert.match(indexHtml, /class="gallery-item"/);
    assert.match(indexHtml, /id="foodMenuSearchLabel"/);
    assert.match(indexHtml, /id="foodMenuSearch"/);
    assert.match(indexJs, /#sigSpaceReceptionTitle/);
    assert.match(indexJs, /#foodMenuSearchLabel/);
    assert.match(accountHtml, /class="lounge-card-icon"/);
    assert.match(adminHtml, /class="admin-tab-icon"/);
    assert.match(css, /PHASE 11\.5/);
    assert.match(css, /prefers-reduced-motion:\s*reduce/);
});

test('Phase 11.7 homepage visual accuracy replaces coastal imagery and preserves bilingual Adama hospitality hooks', () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const js = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
    const css = fs.readFileSync(path.join(__dirname, 'style.css'), 'utf8');

    assert.doesNotMatch(html, /photo-1540541338287-41700207dee6/, 'Coastal infinity-pool photo must not be used');
    assert.doesNotMatch(html, /photo-1566073771259-6a8506099945/, 'Coastal resort exterior photo must not be used');
    assert.match(html, /class="hero-image"[\s\S]*?photo-1564501049412-61c2a3083791/);
    assert.match(html, /id="heroCredDesk"[^>]*>Adama, Ethiopia/);
    assert.match(js, /#heroCredDesk/);
    assert.match(css, /PHASE 11\.7/);
});

test('Phase 12 production preflight verifies assets, CSP HTML integrity, .gitignore, and strict prod env rules', () => {
    const { runPreflight, checkProductionEnv } = require('./scripts/production-preflight');

    const repoCheck = runPreflight({ strictProduction: false });
    assert.equal(repoCheck.ok, true, `Expected preflight to pass, got failures: ${repoCheck.failures.join('; ')}`);
    assert.equal(repoCheck.menuAssets.totalMenuItems, 16);
    assert.equal(repoCheck.menuAssets.localMenuImages, 7);
    assert.equal(repoCheck.menuAssets.externalMenuImages, 9);
    assert.deepEqual(repoCheck.menuAssets.missingFiles, []);
    assert.deepEqual(repoCheck.htmlAssets.inlineScripts, []);
    assert.deepEqual(repoCheck.htmlAssets.inlineStyles, []);
    assert.deepEqual(repoCheck.htmlAssets.missingRefs, []);
    assert.match(fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8'), /"style-src 'self' https:\/\/fonts\.googleapis\.com"/);
    assert.equal(repoCheck.gitignore.ok, true);
    assert.ok(repoCheck.warnings.some((warning) => warning.includes('uploads/menu/')));

    const insecureProd = checkProductionEnv({
        NODE_ENV: 'development',
        DB_NAME: 'hotel_reservation_dev',
        DB_SSL: 'false',
        DEMO_DATA_MODE: 'true',
        ADMIN_PASSWORD: 'replace-with-16plus-char-manager-password',
        APP_BASE_URL: 'http://localhost:3000'
    });
    assert.equal(insecureProd.ok, false);
    assert.ok(insecureProd.errors.some((err) => err.includes('DB_NAME')));
    assert.ok(insecureProd.errors.some((err) => err.includes('DEMO_DATA_MODE')));
    assert.ok(insecureProd.errors.some((err) => err.includes('APP_BASE_URL')));

    const secureProd = checkProductionEnv({
        NODE_ENV: 'production',
        TRUST_PROXY: 'true',
        DB_HOST: 'db.internal.example',
        DB_USER: 'agh_prod_app',
        DB_PASSWORD: 'S3cure!DbPasswordWith32CharsMinimum',
        DB_NAME: 'hotel_reservation',
        DB_SSL: 'true',
        DEMO_DATA_MODE: 'false',
        ALLOW_DEMO_MENU_SEED: 'false',
        ALLOW_DEMO_ROOM_SEED: 'false',
        ADMIN_USERNAME: 'grand_manager',
        ADMIN_PASSWORD: 'S3cure!AdminPassword24Chars',
        APP_BASE_URL: 'https://book.aderavantagrand.com',
        CHAPA_SECRET_KEY: 'CHASECK_TEST_REDACTED_EXAMPLE_KEY',
        CHAPA_WEBHOOK_SECRET: 'WEBHOOK_SECRET_REDACTED_EXAMPLE'
    });
    assert.deepEqual(secureProd, { ok: true, errors: [] });
});

test('Phase 17 Render and DigitalOcean hosting compatibility configures Node 24, SSL CA, MENU_IMAGES_DIR, and env template', () => {
    const os = require('node:os');
    const { runPreflight, checkProductionEnv } = require('./scripts/production-preflight');
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    const lock = JSON.parse(fs.readFileSync(path.join(__dirname, 'package-lock.json'), 'utf8'));
    const envTemplate = fs.readFileSync(path.join(__dirname, '.env.production.example'), 'utf8');

    assert.equal(pkg.engines?.node, '>=24 <25');
    assert.equal(lock.packages?.['']?.engines?.node, '>=24 <25');

    assert.equal(resolveDatabaseSslConfig({ DB_SSL: 'false' }), undefined);
    assert.deepEqual(resolveDatabaseSslConfig({ DB_SSL: 'true' }), { rejectUnauthorized: true });

    const inlineSsl = resolveDatabaseSslConfig({
        DB_SSL: 'true',
        DB_SSL_CA: '-----BEGIN CERTIFICATE-----\\nTESTCERT\\n-----END CERTIFICATE-----'
    });
    assert.equal(inlineSsl.rejectUnauthorized, true);
    assert.match(inlineSsl.ca, /-----BEGIN CERTIFICATE-----\nTESTCERT\n-----END CERTIFICATE-----/);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agh-ca-test-'));
    try {
        const caFile = path.join(tmpDir, 'ca-certificate.crt');
        fs.writeFileSync(caFile, '-----BEGIN CERTIFICATE-----\nFILECERT\n-----END CERTIFICATE-----\n', 'utf8');
        const pathSsl = resolveDatabaseSslConfig({ DB_SSL: 'true', DB_SSL_CA_PATH: caFile });
        assert.equal(pathSsl.rejectUnauthorized, true);
        assert.match(pathSsl.ca, /FILECERT/);

        const emptyCaFile = path.join(tmpDir, 'empty.crt');
        fs.writeFileSync(emptyCaFile, '   ', 'utf8');
        assert.throws(() => resolveDatabaseSslConfig({ DB_SSL: 'true', DB_SSL_CA_PATH: emptyCaFile }));
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    assert.equal(resolveMenuImageDirectory({}), path.join(__dirname, 'uploads', 'menu'));
    assert.equal(
        resolveMenuImageDirectory({ MENU_IMAGES_DIR: '/var/data/uploads/menu' }),
        path.resolve('/var/data/uploads/menu')
    );

    const customDirCheck = runPreflight({
        rootDir: __dirname,
        env: { MENU_IMAGES_DIR: path.join(__dirname, 'uploads', 'menu') },
        strictProduction: false
    });
    assert.equal(customDirCheck.ok, true);
    assert.equal(customDirCheck.menuAssets.localMenuImages, 7);

    const missingCaEnv = checkProductionEnv({
        NODE_ENV: 'production',
        TRUST_PROXY: 'true',
        DB_HOST: 'db.do.example',
        DB_USER: 'agh_prod_app',
        DB_PASSWORD: 'S3cure!DbPasswordWith32CharsMinimum',
        DB_NAME: 'hotel_reservation',
        DB_SSL: 'true',
        DB_SSL_CA: 'replace-with-digitalocean-ca-certificate-pem',
        ADMIN_USERNAME: 'grand_manager',
        ADMIN_PASSWORD: 'S3cure!AdminPassword24Chars',
        APP_BASE_URL: 'https://book.aderavantagrand.com',
        CHAPA_SECRET_KEY: 'CHASECK_TEST_REDACTED_EXAMPLE_KEY',
        CHAPA_WEBHOOK_SECRET: 'WEBHOOK_SECRET_REDACTED_EXAMPLE'
    });
    assert.equal(missingCaEnv.ok, false);
    assert.ok(missingCaEnv.errors.some((err) => err.includes('DB_SSL_CA')));

    for (const key of [
        'NODE_ENV=', 'PORT=', 'DB_HOST=', 'DB_PORT=', 'DB_NAME=', 'DB_USER=',
        'DB_PASSWORD=', 'DB_SSL=', 'DB_SSL_CA=', 'MENU_IMAGES_DIR='
    ]) {
        assert.ok(envTemplate.includes(key), `.env.production.example must document ${key}`);
    }
});

test('Stage 2.5 MySQL-backed persistent sessions hash tokens, survive cache clears, preserve cookie protections, and revoke cleanly', async () => {
    const migration = schemaMigrations.find(entry => entry.version === '20261231_012_persistent_sessions');
    assert.ok(migration, 'Expected 20261231_012_persistent_sessions migration to be registered');
    const ddlStatements = [];
    await migration.up({
        query: async sql => {
            ddlStatements.push(sql);
        }
    });
    assert.ok(ddlStatements.some(sql => /CREATE TABLE IF NOT EXISTS agh_sessions/i.test(sql)));

    const originalExecute = db.execute;
    const originalNodeEnv = process.env.NODE_ENV;
    const originalAdminUser = process.env.ADMIN_USERNAME;
    const originalAdminPass = process.env.ADMIN_PASSWORD;
    const sessionRows = new Map();
    const customerRows = [];

    process.env.NODE_ENV = 'production';
    process.env.ADMIN_USERNAME = 'stage25-mgr';
    process.env.ADMIN_PASSWORD = 'Stage25!StrongPassword24Ch';
    setSessionPersistenceForTests(true);

    db.execute = async (query, values = []) => {
        if (query.includes('INSERT INTO agh_sessions')) {
            const [tokenHash, scope, subjectId, payloadJson, expiresAtMs, lastActivityMs] = values;
            sessionRows.set(tokenHash, {
                tokenHash,
                scope,
                subjectId,
                payloadJson,
                expiresAtMs: Number(expiresAtMs),
                lastActivityMs: Number(lastActivityMs)
            });
            return [{ affectedRows: 1 }, []];
        }
        if (query.includes('SELECT payload_json') && query.includes('FROM agh_sessions')) {
            const [tokenHash, scope] = values;
            const row = sessionRows.get(tokenHash);
            return [row && row.scope === scope ? [row] : [], []];
        }
        if (query.includes('UPDATE agh_sessions SET last_activity_ms = ?')) {
            const [lastActivityMs, tokenHash, scope] = values;
            const row = sessionRows.get(tokenHash);
            if (row && row.scope === scope) row.lastActivityMs = Number(lastActivityMs);
            return [{ affectedRows: row ? 1 : 0 }, []];
        }
        if (query.includes('DELETE FROM agh_sessions WHERE token_hash = ?')) {
            sessionRows.delete(values[0]);
            return [{ affectedRows: 1 }, []];
        }
        if (query.includes('DELETE FROM agh_sessions WHERE session_scope = ? AND subject_id = ?')) {
            const [scope, subjectId] = values;
            for (const [k, row] of sessionRows.entries()) {
                if (row.scope === scope && Number(row.subjectId) === Number(subjectId)) sessionRows.delete(k);
            }
            return [{ affectedRows: 1 }, []];
        }
        if (query.includes('SELECT id FROM agh_customers WHERE LOWER(email) = ?')) {
            return [customerRows.filter(c => c.email === values[0]), []];
        }
        if (query.includes('INSERT INTO agh_customers')) {
            const record = {
                id: 512,
                fullName: values[0],
                email: values[1],
                phone: values[2],
                passwordHash: values[3],
                active: 1
            };
            customerRows.push(record);
            return [{ insertId: record.id }, []];
        }
        throw new Error(`Unexpected Stage 2.5 query: ${query}`);
    };

    try {
        const adminLoginRes = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        assert.equal(adminLoginRes.status, 200);
        const adminSetCookie = adminLoginRes.headers.get('set-cookie');
        assert.match(adminSetCookie, /HttpOnly/i);
        assert.match(adminSetCookie, /SameSite=Strict/i);
        assert.match(adminSetCookie, /Secure/i);
        const adminCookie = adminSetCookie.split(';')[0];
        const adminRawToken = adminCookie.split('=')[1];
        assert.equal(sessionRows.has(adminRawToken), false, 'Raw bearer token must never be stored directly');
        assert.equal(sessionRows.has(hashSessionToken(adminRawToken)), true, 'SHA-256 token hash must be persisted');

        // Simulate process restart / empty L1 session map
        adminSessions.clear();
        const recoveredAdminSession = await fetch(`${baseUrl}/api/admin/session`, {
            headers: { Cookie: adminCookie }
        });
        assert.deepEqual(await recoveredAdminSession.json(), {
            authenticated: true,
            user: {
                username: 'stage25-mgr',
                fullName: 'Hotel Manager',
                role: 'manager'
            }
        });

        const custRegRes = await postJson('/api/customer/register', {
            fullName: 'Persistent Guest',
            email: 'persist.guest@example.com',
            phone: '+251 911 222 333',
            password: 'StrongGuestPass123!'
        });
        assert.equal(custRegRes.status, 201);
        const custSetCookie = custRegRes.headers.get('set-cookie');
        assert.match(custSetCookie, /HttpOnly/i);
        assert.match(custSetCookie, /SameSite=Strict/i);
        assert.match(custSetCookie, /Secure/i);
        const custCookie = custSetCookie.split(';')[0];
        const custRawToken = custCookie.split('=')[1];

        // Simulate restart / empty L1 customer map
        customerSessions.clear();
        const recoveredCustSession = await fetch(`${baseUrl}/api/customer/session`, {
            headers: { Cookie: custCookie }
        });
        const custBody = await recoveredCustSession.json();
        assert.equal(custBody.authenticated, true);
        assert.equal(custBody.customer.email, 'persist.guest@example.com');

        // Logout deletes both L1 and DB row
        const adminLogoutRes = await fetch(`${baseUrl}/api/admin/logout`, {
            method: 'POST',
            headers: { Cookie: adminCookie }
        });
        assert.equal(adminLogoutRes.status, 200);
        assert.equal(sessionRows.has(hashSessionToken(adminRawToken)), false);
        assert.deepEqual(
            await (await fetch(`${baseUrl}/api/admin/session`, { headers: { Cookie: adminCookie } })).json(),
            { authenticated: false }
        );

        const custLogoutRes = await fetch(`${baseUrl}/api/customer/logout`, {
            method: 'POST',
            headers: { Cookie: custCookie }
        });
        assert.equal(custLogoutRes.status, 200);
        assert.equal(sessionRows.has(hashSessionToken(custRawToken)), false);
    } finally {
        setSessionPersistenceForTests(null);
        adminSessions.clear();
        customerSessions.clear();
        db.execute = originalExecute;
        process.env.NODE_ENV = originalNodeEnv;
        if (originalAdminUser === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalAdminUser;
        if (originalAdminPass === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalAdminPass;
    }
});

test('Stage 2.7 staff role change revokes persisted and cached sessions and updates permissions on re-login', async () => {
    const originalExecute = db.execute;
    const originalNodeEnv = process.env.NODE_ENV;
    const originalAdminUser = process.env.ADMIN_USERNAME;
    const originalAdminPass = process.env.ADMIN_PASSWORD;
    const sessionRows = new Map();
    const staffRows = new Map();
    let nextStaffId = 710;

    process.env.NODE_ENV = 'production';
    process.env.ADMIN_USERNAME = 'stage27-mgr';
    process.env.ADMIN_PASSWORD = 'Stage27!StrongPassword24Ch';
    setSessionPersistenceForTests(true);

    db.execute = async (query, values = []) => {
        if (query.includes('INSERT INTO agh_sessions')) {
            const [tokenHash, scope, subjectId, payloadJson, expiresAtMs, lastActivityMs] = values;
            sessionRows.set(tokenHash, {
                tokenHash,
                scope,
                subjectId,
                payloadJson,
                expiresAtMs: Number(expiresAtMs),
                lastActivityMs: Number(lastActivityMs)
            });
            return [{ affectedRows: 1 }, []];
        }
        if (query.includes('SELECT payload_json') && query.includes('FROM agh_sessions')) {
            const [tokenHash, scope] = values;
            const row = sessionRows.get(tokenHash);
            return [row && row.scope === scope ? [row] : [], []];
        }
        if (query.includes('UPDATE agh_sessions SET last_activity_ms = ?')) {
            const [lastActivityMs, tokenHash, scope] = values;
            const row = sessionRows.get(tokenHash);
            if (row && row.scope === scope) row.lastActivityMs = Number(lastActivityMs);
            return [{ affectedRows: row ? 1 : 0 }, []];
        }
        if (query.includes('DELETE FROM agh_sessions WHERE token_hash = ?')) {
            sessionRows.delete(values[0]);
            return [{ affectedRows: 1 }, []];
        }
        if (query.includes("JSON_EXTRACT(payload_json, '$.user.role')")) {
            const [subjectId, newRole] = values;
            for (const [k, row] of sessionRows.entries()) {
                if (row.scope === 'admin' && Number(row.subjectId) === Number(subjectId)) {
                    const parsed = typeof row.payloadJson === 'string' ? JSON.parse(row.payloadJson) : row.payloadJson;
                    if (parsed?.user?.role !== newRole) sessionRows.delete(k);
                }
            }
            return [{ affectedRows: 1 }, []];
        }
        if (query.includes('SELECT id FROM agh_staff WHERE username = ?')) {
            const match = [...staffRows.values()].filter(s => s.username === values[0]).map(s => ({ id: s.id }));
            return [match, []];
        }
        if (query.includes('INSERT INTO agh_staff')) {
            const id = nextStaffId++;
            staffRows.set(id, {
                id,
                username: values[0],
                fullName: values[1],
                role: values[2],
                passwordHash: values[3],
                active: 1
            });
            return [{ insertId: id }, []];
        }
        if (query.includes('FROM agh_staff WHERE username = ? LIMIT 1')) {
            const match = [...staffRows.values()].filter(s => s.username === values[0]);
            return [match, []];
        }
        if (query.includes('UPDATE agh_staff SET full_name = ?, role = ?, is_active = ? WHERE id = ?')) {
            const [fullName, role, active, id] = values;
            const rec = staffRows.get(Number(id));
            if (!rec) return [{ affectedRows: 0 }, []];
            rec.fullName = fullName;
            rec.role = role;
            rec.active = active ? 1 : 0;
            return [{ affectedRows: 1 }, []];
        }
        if (query.includes('FROM agh_menu_items')) return [[], []];
        if (query.includes('FROM agh_room_types') || query.includes('FROM agh_room_inventory')) return [[], []];
        if (query.includes('FROM agh_rooms')) return [[], []];
        if (query.includes('FROM agh_bookings')) return [[], []];
        throw new Error(`Unexpected Stage 2.7 role test query: ${query}`);
    };

    try {
        const mgrLogin = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        assert.equal(mgrLogin.status, 200);
        const mgrCookie = mgrLogin.headers.get('set-cookie').split(';')[0];

        const createStaffRes = await fetch(`${baseUrl}/api/admin/staff`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: mgrCookie },
            body: JSON.stringify({
                username: 'staff.role.test',
                fullName: 'Role Rotation Staff',
                role: 'reception',
                password: 'StrongStaffPass27!'
            })
        });
        assert.equal(createStaffRes.status, 201);
        const { id: staffId } = await createStaffRes.json();

        const staffLogin1 = await postJson('/api/admin/login', {
            username: 'staff.role.test',
            password: 'StrongStaffPass27!'
        });
        assert.equal(staffLogin1.status, 200);
        const oldStaffCookie = staffLogin1.headers.get('set-cookie').split(';')[0];
        const oldStaffHash = hashSessionToken(oldStaffCookie.split('=')[1]);
        assert.equal(sessionRows.has(oldStaffHash), true);

        // Reception role can read rooms but not kitchen menu write; before role change works
        assert.equal((await fetch(`${baseUrl}/api/admin/rooms`, { headers: { Cookie: oldStaffCookie } })).status, 200);

        // Simulate cache miss before role change so revocation is verified across DB + L1
        adminSessions.clear();
        const roleChangeRes = await fetch(`${baseUrl}/api/admin/staff/${staffId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: mgrCookie },
            body: JSON.stringify({
                fullName: 'Role Rotation Staff',
                role: 'kitchen',
                active: true
            })
        });
        assert.equal(roleChangeRes.status, 200);
        assert.equal(sessionRows.has(oldStaffHash), false, 'Old role session hash must be deleted from MySQL');

        // Old cookie must fail authentication across protected endpoints and session check
        assert.deepEqual(
            await (await fetch(`${baseUrl}/api/admin/session`, { headers: { Cookie: oldStaffCookie } })).json(),
            { authenticated: false }
        );
        assert.equal((await fetch(`${baseUrl}/api/admin/rooms`, { headers: { Cookie: oldStaffCookie } })).status, 401);

        // Re-login gets new kitchen role permissions (allowed /api/admin/menu, denied reception-only /api/admin/rooms)
        const staffLogin2 = await postJson('/api/admin/login', {
            username: 'staff.role.test',
            password: 'StrongStaffPass27!'
        });
        assert.equal(staffLogin2.status, 200);
        const newLoginBody = await staffLogin2.json();
        assert.equal(newLoginBody.user.role, 'kitchen');
        const newStaffCookie = staffLogin2.headers.get('set-cookie').split(';')[0];
        assert.equal((await fetch(`${baseUrl}/api/admin/menu`, { headers: { Cookie: newStaffCookie } })).status, 200);
        assert.equal((await fetch(`${baseUrl}/api/admin/rooms`, { headers: { Cookie: newStaffCookie } })).status, 403);
    } finally {
        setSessionPersistenceForTests(null);
        adminSessions.clear();
        customerSessions.clear();
        db.execute = originalExecute;
        process.env.NODE_ENV = originalNodeEnv;
        if (originalAdminUser === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalAdminUser;
        if (originalAdminPass === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalAdminPass;
    }
});

test('Stage 2.7 database failure in readPersistentSession fails closed without leaking secrets and recovers', async () => {
    const originalExecute = db.execute;
    const originalConsoleError = console.error;
    const originalNodeEnv = process.env.NODE_ENV;
    const originalAdminUser = process.env.ADMIN_USERNAME;
    const originalAdminPass = process.env.ADMIN_PASSWORD;
    const sessionRows = new Map();
    let simulateDbFailure = false;

    process.env.NODE_ENV = 'production';
    process.env.ADMIN_USERNAME = 'stage27-dbfail-mgr';
    process.env.ADMIN_PASSWORD = 'Stage27!DbFailPassword24Ch';
    setSessionPersistenceForTests(true);
    console.error = () => {};

    db.execute = async (query, values = []) => {
        if (simulateDbFailure) {
            const err = new Error('PROTOCOL_CONNECTION_LOST: secret_db_host=10.20.30.40 user=agh_prod_app');
            err.code = 'PROTOCOL_CONNECTION_LOST';
            throw err;
        }
        if (query.includes('INSERT INTO agh_sessions')) {
            const [tokenHash, scope, subjectId, payloadJson, expiresAtMs, lastActivityMs] = values;
            sessionRows.set(tokenHash, {
                tokenHash,
                scope,
                subjectId,
                payloadJson,
                expiresAtMs: Number(expiresAtMs),
                lastActivityMs: Number(lastActivityMs)
            });
            return [{ affectedRows: 1 }, []];
        }
        if (query.includes('SELECT payload_json') && query.includes('FROM agh_sessions')) {
            const [tokenHash, scope] = values;
            const row = sessionRows.get(tokenHash);
            return [row && row.scope === scope ? [row] : [], []];
        }
        if (query.includes('UPDATE agh_sessions SET last_activity_ms = ?')) {
            const [lastActivityMs, tokenHash, scope] = values;
            const row = sessionRows.get(tokenHash);
            if (row && row.scope === scope) row.lastActivityMs = Number(lastActivityMs);
            return [{ affectedRows: row ? 1 : 0 }, []];
        }
        throw new Error(`Unexpected Stage 2.7 DB-failure test query: ${query}`);
    };

    try {
        const mgrLogin = await postJson('/api/admin/login', {
            username: process.env.ADMIN_USERNAME,
            password: process.env.ADMIN_PASSWORD
        });
        assert.equal(mgrLogin.status, 200);
        const validCookie = mgrLogin.headers.get('set-cookie').split(';')[0];

        // Clear L1 cache to force readPersistentSession() to query MySQL during outage
        adminSessions.clear();
        simulateDbFailure = true;

        const failedSessionRes = await fetch(`${baseUrl}/api/admin/session`, {
            headers: { Cookie: validCookie }
        });
        assert.equal(failedSessionRes.status, 500);
        const failedSessionBody = await failedSessionRes.text();
        assert.doesNotMatch(failedSessionBody, /10\.20\.30\.40|agh_prod_app|PROTOCOL_CONNECTION_LOST/);
        assert.match(failedSessionBody, /could not be completed/i);

        const failedProtectedRes = await fetch(`${baseUrl}/api/admin/audit-logs`, {
            headers: { Cookie: validCookie }
        });
        assert.equal(failedProtectedRes.status, 500);
        const failedProtectedBody = await failedProtectedRes.text();
        assert.doesNotMatch(failedProtectedBody, /10\.20\.30\.40|agh_prod_app|PROTOCOL_CONNECTION_LOST/);

        // Forged/invalid session cookie during DB failure also fails closed without authenticating
        const forgedRes = await fetch(`${baseUrl}/api/customer/bookings`, {
            headers: { Cookie: 'agh_customer_session=forged-token-during-outage' }
        });
        assert.equal(forgedRes.status, 500);
        assert.doesNotMatch(await forgedRes.text(), /10\.20\.30\.40|agh_prod_app/);

        // Once DB recovers, valid cookie hydrates and forged cookie returns 401
        simulateDbFailure = false;
        const recoveredSession = await fetch(`${baseUrl}/api/admin/session`, {
            headers: { Cookie: validCookie }
        });
        assert.equal(recoveredSession.status, 200);
        assert.equal((await recoveredSession.json()).authenticated, true);

        const forgedAfterRecovery = await fetch(`${baseUrl}/api/customer/bookings`, {
            headers: { Cookie: 'agh_customer_session=forged-token-during-outage' }
        });
        assert.equal(forgedAfterRecovery.status, 401);
    } finally {
        simulateDbFailure = false;
        setSessionPersistenceForTests(null);
        adminSessions.clear();
        customerSessions.clear();
        db.execute = originalExecute;
        console.error = originalConsoleError;
        process.env.NODE_ENV = originalNodeEnv;
        if (originalAdminUser === undefined) delete process.env.ADMIN_USERNAME;
        else process.env.ADMIN_USERNAME = originalAdminUser;
        if (originalAdminPass === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = originalAdminPass;
    }
});
