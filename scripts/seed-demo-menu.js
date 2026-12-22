const path = require('node:path');
const { MENU_CATEGORIES, DEMO_MENU_ITEMS } = require('./demo-menu-catalog');

const DEMO_DATABASE_NAME = 'hotel_reservation_dev';

function assertSafeTarget(environment) {
    const host = String(environment.DB_HOST || '').trim().toLowerCase();
    if (environment.NODE_ENV !== 'development' ||
        environment.DB_NAME !== DEMO_DATABASE_NAME ||
        !['localhost', '127.0.0.1', '::1'].includes(host) ||
        environment.DEMO_DATA_MODE !== 'true' ||
        environment.ALLOW_DEMO_MENU_SEED !== 'true') {
        throw new Error(
            'Refusing demo menu initialization. Require development mode, local DB_HOST, ' +
            `DB_NAME=${DEMO_DATABASE_NAME}, DEMO_DATA_MODE=true, and ALLOW_DEMO_MENU_SEED=true.`
        );
    }
}

function parseArgs(argv) {
    const allowed = new Set(['--apply', '--dry-run', '--help']);
    if (argv.some(arg => !allowed.has(arg)) ||
        (argv.includes('--apply') && argv.includes('--dry-run'))) {
        throw new Error('Use no option (dry run), --dry-run, --apply, or --help.');
    }
    return { apply: argv.includes('--apply'), help: argv.includes('--help') };
}

async function seedDemoMenu(pool) {
    const connection = await pool.getConnection();
    let transactionStarted = false;
    try {
        await connection.beginTransaction();
        transactionStarted = true;
        const [[database]] = await connection.query('SELECT DATABASE() AS databaseName');
        if (!database || database.databaseName !== DEMO_DATABASE_NAME) {
            throw new Error(`Connected database must be exactly ${DEMO_DATABASE_NAME}.`);
        }

        const [requiredTables] = await connection.execute(
            `SELECT TABLE_NAME AS tableName FROM information_schema.TABLES
             WHERE TABLE_SCHEMA = DATABASE()
               AND TABLE_NAME IN ('agh_menu_items', 'agh_menu_categories')`
        );
        const foundTables = new Set(requiredTables.map(row => row.tableName));
        if (!foundTables.has('agh_menu_items') || !foundTables.has('agh_menu_categories')) {
            throw new Error('Initialize the development schema and restaurant menu migration first.');
        }
        const [requiredColumns] = await connection.execute(
            `SELECT COLUMN_NAME AS columnName FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agh_menu_items'
               AND COLUMN_NAME IN ('is_demo', 'demo_key', 'is_available')`
        );
        if (requiredColumns.length !== 3) {
            throw new Error('Apply the restaurant menu management migration before seeding.');
        }

        for (const category of MENU_CATEGORIES) {
            const [existing] = await connection.execute(
                'SELECT id FROM agh_menu_categories WHERE name = ? LIMIT 1',
                [category]
            );
            if (!existing.length) {
                await connection.execute(
                    'INSERT INTO agh_menu_categories (name) VALUES (?)',
                    [category]
                );
            }
        }

        let inserted = 0;
        let alreadyPresent = 0;
        for (const item of DEMO_MENU_ITEMS) {
            const [existing] = await connection.execute(
                `SELECT item_type AS type, name, category, is_demo AS isDemo
                 FROM agh_menu_items WHERE demo_key = ? FOR UPDATE`,
                [item.demoKey]
            );
            if (existing.length) {
                const row = existing[0];
                if (row.type !== item.type || row.name !== item.name ||
                    row.category !== item.category || Number(row.isDemo) !== 1) {
                    throw new Error(`Demo key ${item.demoKey} conflicts with an existing menu record.`);
                }
                alreadyPresent += 1;
                continue;
            }
            const [nameConflict] = await connection.execute(
                `SELECT id FROM agh_menu_items
                 WHERE name = ? AND category = ? LIMIT 1 FOR UPDATE`,
                [item.name, item.category]
            );
            if (nameConflict.length) {
                throw new Error(
                    `A menu item named ${item.name} already exists in ${item.category}; refusing to duplicate it.`
                );
            }
            await connection.execute(
                `INSERT INTO agh_menu_items
                    (item_type, name, description, category, price, image,
                     is_active, is_available, is_demo, demo_key)
                 VALUES (?, ?, ?, ?, ?, ?, TRUE, TRUE, TRUE, ?)`,
                [item.type, item.name, item.description, item.category,
                    item.price.toFixed(2), item.image, item.demoKey]
            );
            inserted += 1;
        }

        await connection.commit();
        transactionStarted = false;
        return { categories: MENU_CATEGORIES.length, inserted, alreadyPresent };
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
        console.log('Usage: npm run seed:demo-menu [-- --dry-run|--apply]');
        return;
    }
    assertSafeTarget(process.env);

    console.log(`DEMO ONLY: target database ${DEMO_DATABASE_NAME}; menu prices are temporary ETB examples.`);
    if (!args.apply) {
        console.log('Dry run only. No database connection or writes were made. Use --apply to initialize demo menu records.');
        return;
    }

    const { db } = require('../server');
    try {
        const result = await seedDemoMenu(db);
        console.log(JSON.stringify({ result: 'ok', ...result }));
    } finally {
        await db.end();
    }
}

if (require.main === module) {
    main().catch(error => {
        console.error(`Demo menu initialization failed: ${error.message}`);
        process.exitCode = 1;
    });
}

module.exports = { DEMO_DATABASE_NAME, assertSafeTarget, parseArgs, seedDemoMenu };
