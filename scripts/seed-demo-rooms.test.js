const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
    assertSafeTarget,
    getInventoryRows,
    parseArgs
} = require('./seed-demo-rooms');

const safeEnvironment = {
    NODE_ENV: 'development',
    DB_HOST: 'localhost',
    DB_NAME: 'hotel_reservation_dev',
    DEMO_DATA_MODE: 'true',
    ALLOW_DEMO_ROOM_SEED: 'true'
};

test('demo room seeding requires the explicitly guarded local development database', () => {
    assert.doesNotThrow(() => assertSafeTarget(safeEnvironment));
    for (const override of [
        { NODE_ENV: 'production' },
        { DB_HOST: 'db.example.com' },
        { DB_NAME: 'hotel_reservation' },
        { DEMO_DATA_MODE: 'false' },
        { ALLOW_DEMO_ROOM_SEED: 'false' }
    ]) {
        assert.throws(
            () => assertSafeTarget({ ...safeEnvironment, ...override }),
            /Refusing demo initialization/
        );
    }
});

test('demo seed defaults to dry-run and only accepts an explicit apply option', () => {
    assert.deepEqual(parseArgs([]), { apply: false, help: false });
    assert.deepEqual(parseArgs(['--dry-run']), { apply: false, help: false });
    assert.deepEqual(parseArgs(['--apply']), { apply: true, help: false });
    assert.throws(() => parseArgs(['--apply', '--dry-run']), /Use no option/);
    assert.throws(() => parseArgs(['--force']), /Use no option/);
});

test('derived demo inventory excludes a room in maintenance and includes every supported floor', () => {
    assert.deepEqual(getInventoryRows('VIP Suite'), [
        { floor: 'First Floor', totalUnits: 0 },
        { floor: 'Second Floor', totalUnits: 0 },
        { floor: 'Third Floor', totalUnits: 0 },
        { floor: 'Fourth Floor', totalUnits: 1 }
    ]);
});
