const assert = require('node:assert/strict');
const { test } = require('node:test');
const { MENU_CATEGORIES, DEMO_MENU_ITEMS } = require('./demo-menu-catalog');
const {
    DEMO_DATABASE_NAME,
    assertSafeTarget,
    parseArgs,
    seedDemoMenu
} = require('./seed-demo-menu');

const safeEnvironment = {
    NODE_ENV: 'development',
    DB_HOST: 'localhost',
    DB_NAME: 'hotel_reservation_dev',
    DEMO_DATA_MODE: 'true',
    ALLOW_DEMO_MENU_SEED: 'true'
};

test('demo menu initialization is restricted to the explicitly guarded local development database', () => {
    assert.doesNotThrow(() => assertSafeTarget(safeEnvironment));
    for (const override of [
        { NODE_ENV: 'production' },
        { DB_HOST: 'db.example.com' },
        { DB_NAME: 'hotel_reservation' },
        { DEMO_DATA_MODE: 'false' },
        { ALLOW_DEMO_MENU_SEED: 'false' }
    ]) {
        assert.throws(
            () => assertSafeTarget({ ...safeEnvironment, ...override }),
            /Refusing demo menu initialization/
        );
    }
});

test('demo menu seeding defaults to dry-run and only accepts explicit apply', () => {
    assert.deepEqual(parseArgs([]), { apply: false, help: false });
    assert.deepEqual(parseArgs(['--dry-run']), { apply: false, help: false });
    assert.deepEqual(parseArgs(['--apply']), { apply: true, help: false });
    assert.throws(() => parseArgs(['--apply', '--dry-run']), /Use no option/);
    assert.throws(() => parseArgs(['--force']), /Use no option/);
});

test('demo menu catalog includes each required category and only valid database-backed prices', () => {
    assert.deepEqual(MENU_CATEGORIES, [
        'Ethiopian Breakfast',
        'Ethiopian Traditional Food',
        'Lunch & Dinner',
        'Fast Food',
        'Hot Drinks',
        'Fresh Juices',
        'Cold Drinks',
        'Special Drinks'
    ]);
    assert.ok(DEMO_MENU_ITEMS.length >= MENU_CATEGORIES.length);
    assert.deepEqual(
        new Set(DEMO_MENU_ITEMS.map(item => item.category)),
        new Set(MENU_CATEGORIES)
    );
    assert.equal(new Set(DEMO_MENU_ITEMS.map(item => item.demoKey)).size, DEMO_MENU_ITEMS.length);
    DEMO_MENU_ITEMS.forEach(item => {
        assert.ok(item.price > 0 && Number.isFinite(item.price));
        assert.match(item.image, /^(?:https:\/\/images\.unsplash\.com\/|\/menu-images\/[a-f0-9]{32}\.(?:jpg|png|webp)$)/);
    });
});

test('demo menu seeding is repeatable and preserves administrator price changes', async () => {
    const categories = new Map();
    const items = new Map();
    const connection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        query: async () => [[{ databaseName: DEMO_DATABASE_NAME }], []],
        execute: async (query, values) => {
            if (query.includes('information_schema.TABLES')) {
                return [[{ tableName: 'agh_menu_items' }, { tableName: 'agh_menu_categories' }], []];
            }
            if (query.includes('information_schema.COLUMNS')) {
                return [[
                    { columnName: 'is_demo' },
                    { columnName: 'demo_key' },
                    { columnName: 'is_available' }
                ], []];
            }
            if (query.includes('SELECT id FROM agh_menu_categories')) {
                const row = categories.get(values[0]);
                return [row ? [{ id: row.id }] : [], []];
            }
            if (query.includes('INSERT INTO agh_menu_categories')) {
                const id = categories.size + 1;
                categories.set(values[0], { id });
                return [{ insertId: id }, []];
            }
            if (query.includes('SELECT item_type AS type, name, category, is_demo AS isDemo')) {
                const row = items.get(values[0]);
                return [row ? [{ ...row }] : [], []];
            }
            if (query.includes('SELECT id FROM agh_menu_items') && query.includes('WHERE name = ?')) {
                return [[], []];
            }
            if (query.includes('INSERT INTO agh_menu_items')) {
                items.set(values[6], {
                    type: values[0],
                    name: values[1],
                    category: values[3],
                    price: Number(values[4]),
                    isDemo: 1
                });
                return [{ insertId: items.size }, []];
            }
            throw new Error(`Unexpected demo menu query: ${query}`);
        }
    };
    const pool = { getConnection: async () => connection };

    const first = await seedDemoMenu(pool);
    assert.deepEqual(first, { categories: 8, inserted: 16, alreadyPresent: 0 });
    items.get('demo-chechebsa').price = 199;
    const second = await seedDemoMenu(pool);
    assert.deepEqual(second, { categories: 8, inserted: 0, alreadyPresent: 16 });
    assert.equal(items.size, 16);
    assert.equal(items.get('demo-chechebsa').price, 199);
});
