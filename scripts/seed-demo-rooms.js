const path = require('node:path');

const DEMO_DATABASE_NAME = 'hotel_reservation_dev';
const DEMO_ROOM_NOTE = 'DEMO ONLY - not real hotel inventory';
const FLOORS = ['First Floor', 'Second Floor', 'Third Floor', 'Fourth Floor'];

const ROOM_TYPES = [
    { roomType: 'Standard Room', nightlyRate: 1500, capacity: 2 },
    { roomType: 'Deluxe Room', nightlyRate: 2500, capacity: 2 },
    { roomType: 'VIP Suite', nightlyRate: 5000, capacity: 4 }
];

const ROOMS = [
    { roomNumber: 'STD-101', roomType: 'Standard Room', floor: 'First Floor', housekeepingStatus: 'clean', active: true },
    { roomNumber: 'STD-102', roomType: 'Standard Room', floor: 'First Floor', housekeepingStatus: 'clean', active: true },
    { roomNumber: 'STD-201', roomType: 'Standard Room', floor: 'Second Floor', housekeepingStatus: 'clean', active: true },
    { roomNumber: 'DLX-201', roomType: 'Deluxe Room', floor: 'Second Floor', housekeepingStatus: 'clean', active: true },
    { roomNumber: 'DLX-202', roomType: 'Deluxe Room', floor: 'Second Floor', housekeepingStatus: 'clean', active: true },
    { roomNumber: 'DLX-301', roomType: 'Deluxe Room', floor: 'Third Floor', housekeepingStatus: 'clean', active: true },
    { roomNumber: 'VIP-401', roomType: 'VIP Suite', floor: 'Fourth Floor', housekeepingStatus: 'clean', active: true },
    { roomNumber: 'VIP-402', roomType: 'VIP Suite', floor: 'Fourth Floor', housekeepingStatus: 'maintenance', active: true }
].map(room => ({
    ...room,
    notes: room.housekeepingStatus === 'maintenance'
        ? `${DEMO_ROOM_NOTE}; intentionally under maintenance for availability tests`
        : DEMO_ROOM_NOTE
}));

function assertSafeTarget(environment) {
    const host = String(environment.DB_HOST || '').trim().toLowerCase();
    if (environment.NODE_ENV !== 'development' ||
        environment.DB_NAME !== DEMO_DATABASE_NAME ||
        !['localhost', '127.0.0.1', '::1'].includes(host) ||
        environment.DEMO_DATA_MODE !== 'true' ||
        environment.ALLOW_DEMO_ROOM_SEED !== 'true') {
        throw new Error(
            'Refusing demo initialization. Require development mode, local DB_HOST, ' +
            `DB_NAME=${DEMO_DATABASE_NAME}, DEMO_DATA_MODE=true, and ALLOW_DEMO_ROOM_SEED=true.`
        );
    }
}

function parseArgs(argv) {
    const allowed = new Set(['--apply', '--dry-run', '--help']);
    if (argv.some(arg => !allowed.has(arg)) ||
        (argv.includes('--apply') && argv.includes('--dry-run'))) {
        throw new Error('Use no option (dry run), --dry-run, --apply, or --help.');
    }
    return {
        apply: argv.includes('--apply'),
        help: argv.includes('--help')
    };
}

function getInventoryRows(roomType) {
    return FLOORS.map(floor => ({
        floor,
        totalUnits: ROOMS.filter(room =>
            room.roomType === roomType &&
            room.floor === floor &&
            room.active &&
            room.housekeepingStatus !== 'maintenance'
        ).length
    }));
}

function sameRoomRecord(existing, expected) {
    return existing.roomType === expected.roomType &&
        existing.floor === expected.floor &&
        existing.housekeepingStatus === expected.housekeepingStatus &&
        Number(existing.active) === Number(expected.active) &&
        existing.notes === expected.notes;
}

async function seedDemoRoomCatalog(pool) {
    const connection = await pool.getConnection();
    let transactionStarted = false;
    try {
        await connection.beginTransaction();
        transactionStarted = true;

        const [[database]] = await connection.query('SELECT DATABASE() AS databaseName');
        if (!database || database.databaseName !== DEMO_DATABASE_NAME) {
            throw new Error(`Connected database must be exactly ${DEMO_DATABASE_NAME}.`);
        }

        const [tableRows] = await connection.execute(
            `SELECT TABLE_NAME AS tableName
             FROM information_schema.TABLES
             WHERE TABLE_SCHEMA = DATABASE()
               AND TABLE_NAME IN ('agh_room_types', 'agh_room_inventory', 'agh_rooms')`
        );
        const existingTables = new Set(tableRows.map(row => row.tableName));
        const missingTables = ['agh_room_types', 'agh_room_inventory', 'agh_rooms']
            .filter(tableName => !existingTables.has(tableName));
        if (missingTables.length) {
            throw new Error(`Initialize the development schema first; missing: ${missingTables.join(', ')}.`);
        }

        const existingTypes = new Map();
        for (const type of ROOM_TYPES) {
            const [rows] = await connection.execute(
                `SELECT room_type AS roomType, nightly_rate AS nightlyRate,
                        capacity, is_active AS active
                 FROM agh_room_types WHERE room_type = ? FOR UPDATE`,
                [type.roomType]
            );
            existingTypes.set(type.roomType, rows[0] || null);
        }

        const existingRooms = new Map();
        for (const room of ROOMS) {
            const [rows] = await connection.execute(
                `SELECT room_type AS roomType, floor,
                        housekeeping_status AS housekeepingStatus,
                        is_active AS active, notes
                 FROM agh_rooms WHERE room_number = ? FOR UPDATE`,
                [room.roomNumber]
            );
            existingRooms.set(room.roomNumber, rows[0] || null);
            if (rows[0] && !sameRoomRecord(rows[0], room)) {
                throw new Error(`Room ${room.roomNumber} exists with conflicting non-demo data; refusing to overwrite it.`);
            }
        }

        for (const type of ROOM_TYPES) {
            const existing = existingTypes.get(type.roomType);
            if (!existing) continue;
            const hasDemoRoom = ROOMS.some(room =>
                room.roomType === type.roomType &&
                existingRooms.get(room.roomNumber) &&
                sameRoomRecord(existingRooms.get(room.roomNumber), room)
            );
            if (Number(existing.nightlyRate) !== type.nightlyRate ||
                Number(existing.capacity) !== type.capacity ||
                Number(existing.active) !== 1 ||
                !hasDemoRoom) {
                throw new Error(`Room type ${type.roomType} exists but is not this demo fixture; refusing to overwrite it.`);
            }
        }

        for (const room of ROOMS) {
            if (!existingTypes.get(room.roomType) && existingRooms.get(room.roomNumber)) {
                throw new Error(`Demo room ${room.roomNumber} exists without its room type; refusing to continue.`);
            }
        }

        let roomTypesInserted = 0;
        for (const type of ROOM_TYPES) {
            if (existingTypes.get(type.roomType)) continue;
            await connection.execute(
                `INSERT INTO agh_room_types (room_type, nightly_rate, capacity, is_active)
                 VALUES (?, ?, ?, TRUE)`,
                [type.roomType, type.nightlyRate, type.capacity]
            );
            roomTypesInserted += 1;
        }

        let roomsInserted = 0;
        for (const room of ROOMS) {
            if (existingRooms.get(room.roomNumber)) continue;
            await connection.execute(
                `INSERT INTO agh_rooms
                    (room_number, room_type, floor, housekeeping_status, is_active, notes)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [room.roomNumber, room.roomType, room.floor, room.housekeepingStatus, room.active, room.notes]
            );
            roomsInserted += 1;
        }

        let inventoryRowsInserted = 0;
        for (const type of ROOM_TYPES) {
            for (const inventory of getInventoryRows(type.roomType)) {
                const [rows] = await connection.execute(
                    `SELECT total_units AS totalUnits FROM agh_room_inventory
                     WHERE room_type = ? AND floor = ? FOR UPDATE`,
                    [type.roomType, inventory.floor]
                );
                if (rows[0]) {
                    if (Number(rows[0].totalUnits) !== inventory.totalUnits) {
                        throw new Error(
                            `Inventory for ${type.roomType} on ${inventory.floor} conflicts with demo room records; refusing to overwrite it.`
                        );
                    }
                    continue;
                }
                await connection.execute(
                    `INSERT INTO agh_room_inventory (room_type, floor, total_units)
                     VALUES (?, ?, ?)`,
                    [type.roomType, inventory.floor, inventory.totalUnits]
                );
                inventoryRowsInserted += 1;
            }
        }

        await connection.commit();
        transactionStarted = false;
        return { roomTypesInserted, roomsInserted, inventoryRowsInserted };
    } catch (error) {
        if (transactionStarted) await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

async function main(argv = process.argv.slice(2)) {
    require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
    const args = parseArgs(argv);
    if (args.help) {
        console.log('Usage: npm run seed:demo-rooms [-- --dry-run|--apply]');
        return;
    }
    assertSafeTarget(process.env);

    console.log(`DEMO ONLY: target database ${DEMO_DATABASE_NAME}; sample rates and rooms are not real hotel data.`);
    if (!args.apply) {
        console.log('Dry run only. No database connection or writes were made. Use --apply to initialize the demo records.');
        return;
    }

    const { db } = require('../server');
    try {
        const result = await seedDemoRoomCatalog(db);
        console.log(JSON.stringify({ result: 'ok', ...result }));
    } finally {
        await db.end();
    }
}

if (require.main === module) {
    main().catch(error => {
        console.error(`Demo room initialization failed: ${error.message}`);
        process.exitCode = 1;
    });
}

module.exports = {
    DEMO_DATABASE_NAME,
    DEMO_ROOM_NOTE,
    FLOORS,
    ROOMS,
    ROOM_TYPES,
    assertSafeTarget,
    getInventoryRows,
    parseArgs,
    sameRoomRecord,
    seedDemoRoomCatalog
};
