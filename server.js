const crypto = require('crypto');
const path = require('path');
const express = require('express');
const mysql = require('mysql2/promise');
require('dotenv').config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const floors = ['First Floor', 'Second Floor', 'Third Floor', 'Fourth Floor'];
const roomTypes = [
    'Standard Room',
    'Deluxe Room',
    'VIP Suite',
    'Suite',
    'Twin Room',
    'Family Room',
    'Shared Bed Space'
];
const menuCategories = [
    'Ethiopian Breakfast',
    'Ethiopian Traditional Food',
    'Lunch & Dinner',
    'Fast Food',
    'Hot Drinks',
    'Fresh Juices',
    'Cold Drinks',
    'Special Drinks'
];
const staffRoles = ['manager', 'reception', 'kitchen', 'housekeeping', 'maintenance'];
const housekeepingStatuses = ['clean', 'dirty', 'inspecting', 'maintenance'];
const housekeepingTaskTypes = ['checkout_clean', 'stayover_clean', 'deep_clean', 'inspection'];
const housekeepingTaskPriorities = ['low', 'normal', 'high', 'urgent'];
const housekeepingTaskStatuses = ['pending', 'in_progress', 'awaiting_inspection', 'completed', 'cancelled'];
const maintenanceTypes = ['corrective', 'preventive', 'emergency', 'inspection'];
const maintenanceIssueCategories = ['plumbing', 'electrical', 'hvac', 'furniture', 'appliance', 'structural', 'other'];
const maintenancePriorities = ['low', 'normal', 'high', 'critical'];
const maintenanceTicketStatuses = ['open', 'assigned', 'in_progress', 'awaiting_parts', 'resolved', 'closed', 'cancelled'];
const equipmentCategories = ['hvac', 'plumbing', 'electrical', 'kitchen_appliance', 'elevator', 'generator', 'furniture', 'other'];
const equipmentStatuses = ['operational', 'needs_service', 'out_of_service', 'retired'];
const paymentMethods = ['Cash at hotel', 'Telebirr', 'CBE Birr', 'Bank transfer', 'Card', 'PayPal', 'Chapa'];
const expenseCategories = ['Utilities', 'Food & Beverage', 'Housekeeping & Supplies', 'Maintenance', 'Staff & Payroll', 'Marketing', 'Other'];
const chapaIntentStatuses = ['pending', 'paid', 'failed', 'cancelled', 'expired'];
const chapaClient = {
    baseUrl: process.env.CHAPA_BASE_URL || 'https://api.chapa.co/v1',
    fetch: (...args) => globalThis.fetch(...args)
};
const adminSessions = new Map();
const loginAttempts = new Map();
const customerSessions = new Map();
const customerLoginAttempts = new Map();
const lookupAttempts = new Map();

const db = mysql.createPool({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    charset: 'utf8mb4',
    dateStrings: true,
    decimalNumbers: true,
    ssl: process.env.DB_SSL === 'true' ? {} : undefined
});

app.disable('x-powered-by');
if (process.env.NODE_ENV === 'production' || process.env.TRUST_PROXY === 'true') {
    app.set('trust proxy', 1);
}
app.use(function setSecurityHeaders(req, res, next) {
    res.set({
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'X-Frame-Options': 'SAMEORIGIN',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
    });
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    next();
});
app.use(express.json({
    limit: '32kb',
    strict: true,
    verify: (req, res, buf) => {
        req.rawBody = buf;
    }
}));

function createSchema() {
    const schema = [
        `CREATE TABLE IF NOT EXISTS agh_room_types (
            room_type VARCHAR(80) NOT NULL PRIMARY KEY,
            nightly_rate INT UNSIGNED NOT NULL,
            capacity TINYINT UNSIGNED NOT NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_room_inventory (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            room_type VARCHAR(80) NOT NULL,
            floor VARCHAR(40) NOT NULL,
            total_units SMALLINT UNSIGNED NOT NULL,
            UNIQUE KEY uq_agh_inventory_room_floor (room_type, floor),
            CONSTRAINT fk_agh_inventory_room FOREIGN KEY (room_type)
                REFERENCES agh_room_types (room_type) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_bookings (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            booking_reference VARCHAR(24) NOT NULL UNIQUE,
            customer_name VARCHAR(80) NOT NULL,
            phone VARCHAR(20) NOT NULL,
            email VARCHAR(254) NOT NULL,
            room_type VARCHAR(80) NOT NULL,
            assigned_floor VARCHAR(40) NOT NULL,
            guests TINYINT UNSIGNED NOT NULL,
            room_count TINYINT UNSIGNED NOT NULL,
            check_in DATE NOT NULL,
            check_out DATE NOT NULL,
            nights SMALLINT UNSIGNED NOT NULL,
            nightly_rate INT UNSIGNED NOT NULL,
            total_price BIGINT UNSIGNED NOT NULL,
            payment_method VARCHAR(40) NOT NULL,
            payment_status VARCHAR(20) NOT NULL DEFAULT 'pending',
            status VARCHAR(20) NOT NULL DEFAULT 'pending',
            special_requests VARCHAR(500) NOT NULL DEFAULT '',
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            KEY ix_agh_booking_availability (room_type, assigned_floor, status, check_in, check_out),
            KEY ix_agh_booking_created (created_at),
            CONSTRAINT fk_agh_booking_room FOREIGN KEY (room_type)
                REFERENCES agh_room_types (room_type)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_booking_cancellation_requests (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            booking_id BIGINT UNSIGNED NOT NULL,
            reason VARCHAR(500) NOT NULL DEFAULT '',
            status VARCHAR(20) NOT NULL DEFAULT 'pending',
            reviewed_at DATETIME NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            KEY ix_agh_cancellation_booking_status (booking_id, status),
            KEY ix_agh_cancellation_created (created_at),
            CONSTRAINT fk_agh_cancellation_booking FOREIGN KEY (booking_id)
                REFERENCES agh_bookings (id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_menu_items (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            item_type VARCHAR(10) NOT NULL,
            name VARCHAR(100) NOT NULL,
            description VARCHAR(500) NOT NULL,
            category VARCHAR(60) NOT NULL,
            price INT UNSIGNED NOT NULL,
            image VARCHAR(500) NOT NULL DEFAULT '',
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            KEY ix_agh_menu_type_active (item_type, is_active)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_restaurant_orders (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            order_number VARCHAR(24) NOT NULL UNIQUE,
            customer_name VARCHAR(80) NOT NULL,
            phone VARCHAR(20) NOT NULL,
            service_type VARCHAR(20) NOT NULL,
            room_number VARCHAR(12) NOT NULL DEFAULT '',
            table_number SMALLINT UNSIGNED NULL,
            total_price BIGINT UNSIGNED NOT NULL,
            status VARCHAR(20) NOT NULL DEFAULT 'pending',
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            KEY ix_agh_orders_created (created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_restaurant_order_items (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            order_id BIGINT UNSIGNED NOT NULL,
            menu_item_id BIGINT UNSIGNED NULL,
            item_name VARCHAR(100) NOT NULL,
            unit_price INT UNSIGNED NOT NULL,
            quantity TINYINT UNSIGNED NOT NULL,
            CONSTRAINT fk_agh_order_item_order FOREIGN KEY (order_id)
                REFERENCES agh_restaurant_orders (id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_reviews (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            guest_name VARCHAR(80) NOT NULL,
            rating TINYINT UNSIGNED NOT NULL,
            review_text VARCHAR(1000) NOT NULL,
            status VARCHAR(20) NOT NULL DEFAULT 'pending',
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            KEY ix_agh_reviews_status_created (status, created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_staff (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            username VARCHAR(100) NOT NULL UNIQUE,
            full_name VARCHAR(80) NOT NULL,
            role VARCHAR(20) NOT NULL,
            password_hash VARCHAR(255) NOT NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            KEY ix_agh_staff_role_active (role, is_active)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_rooms (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            room_number VARCHAR(20) NOT NULL UNIQUE,
            room_type VARCHAR(80) NOT NULL,
            floor VARCHAR(40) NOT NULL,
            housekeeping_status VARCHAR(20) NOT NULL DEFAULT 'clean',
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            notes VARCHAR(500) NOT NULL DEFAULT '',
            assigned_to VARCHAR(80) NOT NULL DEFAULT '',
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            KEY ix_agh_rooms_type_floor (room_type, floor, is_active),
            KEY ix_agh_rooms_housekeeping (housekeeping_status),
            CONSTRAINT fk_agh_rooms_type FOREIGN KEY (room_type)
                REFERENCES agh_room_types (room_type) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_booking_room_assignments (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            booking_id BIGINT UNSIGNED NOT NULL,
            room_id BIGINT UNSIGNED NOT NULL,
            room_number VARCHAR(20) NOT NULL,
            assigned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY uq_agh_assignment_booking_room (booking_id, room_id),
            KEY ix_agh_assignment_room (room_id),
            CONSTRAINT fk_agh_assignment_booking FOREIGN KEY (booking_id)
                REFERENCES agh_bookings (id) ON DELETE CASCADE,
            CONSTRAINT fk_agh_assignment_room FOREIGN KEY (room_id)
                REFERENCES agh_rooms (id) ON DELETE RESTRICT
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_customers (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            full_name VARCHAR(80) NOT NULL,
            email VARCHAR(254) NOT NULL UNIQUE,
            phone VARCHAR(20) NOT NULL,
            password_hash VARCHAR(255) NOT NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            KEY ix_agh_customers_phone (phone)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_customer_bookings (
            customer_id BIGINT UNSIGNED NOT NULL,
            booking_id BIGINT UNSIGNED NOT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (customer_id, booking_id),
            CONSTRAINT fk_agh_cust_book_customer FOREIGN KEY (customer_id)
                REFERENCES agh_customers (id) ON DELETE CASCADE,
            CONSTRAINT fk_agh_cust_book_booking FOREIGN KEY (booking_id)
                REFERENCES agh_bookings (id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_customer_orders (
            customer_id BIGINT UNSIGNED NOT NULL,
            order_id BIGINT UNSIGNED NOT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (customer_id, order_id),
            CONSTRAINT fk_agh_cust_ord_customer FOREIGN KEY (customer_id)
                REFERENCES agh_customers (id) ON DELETE CASCADE,
            CONSTRAINT fk_agh_cust_ord_order FOREIGN KEY (order_id)
                REFERENCES agh_restaurant_orders (id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_payments (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            receipt_number VARCHAR(28) NOT NULL UNIQUE,
            booking_id BIGINT UNSIGNED NULL,
            order_id BIGINT UNSIGNED NULL,
            payment_type VARCHAR(20) NOT NULL DEFAULT 'payment',
            method VARCHAR(40) NOT NULL,
            amount BIGINT UNSIGNED NOT NULL,
            reference_code VARCHAR(80) NOT NULL DEFAULT '',
            notes VARCHAR(300) NOT NULL DEFAULT '',
            recorded_by VARCHAR(100) NOT NULL DEFAULT '',
            paid_at DATE NOT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            KEY ix_agh_payments_paid_at (paid_at),
            KEY ix_agh_payments_booking (booking_id),
            KEY ix_agh_payments_order (order_id),
            CONSTRAINT fk_agh_payments_booking FOREIGN KEY (booking_id)
                REFERENCES agh_bookings (id) ON DELETE CASCADE,
            CONSTRAINT fk_agh_payments_order FOREIGN KEY (order_id)
                REFERENCES agh_restaurant_orders (id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_expenses (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            category VARCHAR(40) NOT NULL,
            title VARCHAR(120) NOT NULL,
            amount BIGINT UNSIGNED NOT NULL,
            expense_date DATE NOT NULL,
            notes VARCHAR(300) NOT NULL DEFAULT '',
            recorded_by VARCHAR(100) NOT NULL DEFAULT '',
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            KEY ix_agh_expenses_date (expense_date),
            KEY ix_agh_expenses_category (category)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_audit_logs (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            actor_username VARCHAR(100) NOT NULL,
            actor_role VARCHAR(20) NOT NULL,
            action VARCHAR(60) NOT NULL,
            target_type VARCHAR(40) NOT NULL,
            target_id VARCHAR(64) NOT NULL,
            details VARCHAR(500) NOT NULL DEFAULT '',
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            KEY ix_agh_audit_created (created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_payment_intents (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            tx_ref VARCHAR(64) NOT NULL UNIQUE,
            booking_id BIGINT UNSIGNED NOT NULL,
            customer_id BIGINT UNSIGNED NULL,
            provider VARCHAR(20) NOT NULL DEFAULT 'chapa',
            amount BIGINT UNSIGNED NOT NULL,
            currency VARCHAR(10) NOT NULL DEFAULT 'ETB',
            status VARCHAR(20) NOT NULL DEFAULT 'pending',
            checkout_url VARCHAR(500) NOT NULL DEFAULT '',
            chapa_reference VARCHAR(100) NOT NULL DEFAULT '',
            gateway_status VARCHAR(40) NOT NULL DEFAULT '',
            expires_at DATETIME NOT NULL,
            verified_at DATETIME NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            KEY ix_agh_intents_booking_status (booking_id, status),
            KEY ix_agh_intents_customer_created (customer_id, created_at),
            CONSTRAINT fk_agh_intents_booking FOREIGN KEY (booking_id)
                REFERENCES agh_bookings (id) ON DELETE CASCADE,
            CONSTRAINT fk_agh_intents_customer FOREIGN KEY (customer_id)
                REFERENCES agh_customers (id) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
    ];
    return schema.reduce(
        (pending, statement) => pending.then(() => db.query(statement)),
        Promise.resolve()
    );
}

const schemaMigrations = [
    {
        version: '20261203_000_migration_foundation',
        description: 'Initialize schema migration baseline for Phase 5+',
        async up() {
            // Baseline marker for databases upgraded cleanly past Phase 4.1.
        }
    },
    {
        version: '20261203_001_advanced_housekeeping',
        description: 'Add agh_housekeeping_tasks and agh_housekeeping_logs tables for Phase 5.1',
        async up(executor) {
            await executor.query(
                `CREATE TABLE IF NOT EXISTS agh_housekeeping_tasks (
                    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                    room_id BIGINT UNSIGNED NOT NULL,
                    booking_id BIGINT UNSIGNED NULL,
                    task_type VARCHAR(30) NOT NULL DEFAULT 'checkout_clean',
                    priority VARCHAR(20) NOT NULL DEFAULT 'normal',
                    status VARCHAR(30) NOT NULL DEFAULT 'pending',
                    assigned_staff_id BIGINT UNSIGNED NULL,
                    assigned_name VARCHAR(80) NOT NULL DEFAULT '',
                    checklist_json TEXT NOT NULL,
                    notes VARCHAR(500) NOT NULL DEFAULT '',
                    due_date DATE NULL,
                    started_at DATETIME NULL,
                    completed_at DATETIME NULL,
                    inspected_by VARCHAR(100) NOT NULL DEFAULT '',
                    created_by VARCHAR(100) NOT NULL DEFAULT '',
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                    KEY ix_agh_hk_tasks_status_priority (status, priority, created_at),
                    KEY ix_agh_hk_tasks_room_status (room_id, status),
                    CONSTRAINT fk_agh_hk_task_room FOREIGN KEY (room_id)
                        REFERENCES agh_rooms (id) ON DELETE CASCADE,
                    CONSTRAINT fk_agh_hk_task_booking FOREIGN KEY (booking_id)
                        REFERENCES agh_bookings (id) ON DELETE SET NULL,
                    CONSTRAINT fk_agh_hk_task_staff FOREIGN KEY (assigned_staff_id)
                        REFERENCES agh_staff (id) ON DELETE SET NULL
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
            );
            await executor.query(
                `CREATE TABLE IF NOT EXISTS agh_housekeeping_logs (
                    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                    room_id BIGINT UNSIGNED NOT NULL,
                    task_id BIGINT UNSIGNED NULL,
                    previous_status VARCHAR(20) NOT NULL DEFAULT '',
                    next_status VARCHAR(20) NOT NULL,
                    changed_by VARCHAR(100) NOT NULL DEFAULT '',
                    notes VARCHAR(500) NOT NULL DEFAULT '',
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    KEY ix_agh_hk_logs_room_created (room_id, created_at),
                    CONSTRAINT fk_agh_hk_log_room FOREIGN KEY (room_id)
                        REFERENCES agh_rooms (id) ON DELETE CASCADE,
                    CONSTRAINT fk_agh_hk_log_task FOREIGN KEY (task_id)
                        REFERENCES agh_housekeeping_tasks (id) ON DELETE SET NULL
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
            );
        }
    },
    {
        version: '20261203_002_maintenance_management',
        description: 'Add agh_equipment_assets, agh_maintenance_tickets, and agh_maintenance_logs for Phase 5.2',
        async up(executor) {
            await executor.query(
                `CREATE TABLE IF NOT EXISTS agh_equipment_assets (
                    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                    asset_code VARCHAR(32) NOT NULL UNIQUE,
                    name VARCHAR(120) NOT NULL,
                    category VARCHAR(40) NOT NULL,
                    room_id BIGINT UNSIGNED NULL,
                    location_label VARCHAR(100) NOT NULL DEFAULT '',
                    serial_number VARCHAR(80) NOT NULL DEFAULT '',
                    status VARCHAR(20) NOT NULL DEFAULT 'operational',
                    warranty_until DATE NULL,
                    last_service_date DATE NULL,
                    next_service_date DATE NULL,
                    service_interval_days SMALLINT UNSIGNED NULL,
                    notes VARCHAR(500) NOT NULL DEFAULT '',
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                    KEY ix_agh_eq_status_next_service (status, next_service_date),
                    KEY ix_agh_eq_room (room_id),
                    CONSTRAINT fk_agh_eq_room FOREIGN KEY (room_id)
                        REFERENCES agh_rooms (id) ON DELETE SET NULL
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
            );
            await executor.query(
                `CREATE TABLE IF NOT EXISTS agh_maintenance_tickets (
                    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                    ticket_number VARCHAR(24) NOT NULL UNIQUE,
                    room_id BIGINT UNSIGNED NULL,
                    equipment_id BIGINT UNSIGNED NULL,
                    location_label VARCHAR(100) NOT NULL DEFAULT '',
                    maintenance_type VARCHAR(20) NOT NULL DEFAULT 'corrective',
                    issue_category VARCHAR(30) NOT NULL DEFAULT 'other',
                    priority VARCHAR(20) NOT NULL DEFAULT 'normal',
                    status VARCHAR(30) NOT NULL DEFAULT 'open',
                    title VARCHAR(120) NOT NULL,
                    description VARCHAR(1000) NOT NULL DEFAULT '',
                    takes_room_offline BOOLEAN NOT NULL DEFAULT FALSE,
                    assigned_staff_id BIGINT UNSIGNED NULL,
                    assigned_name VARCHAR(80) NOT NULL DEFAULT '',
                    scheduled_date DATE NULL,
                    estimated_cost BIGINT UNSIGNED NOT NULL DEFAULT 0,
                    actual_cost BIGINT UNSIGNED NOT NULL DEFAULT 0,
                    expense_id BIGINT UNSIGNED NULL UNIQUE,
                    reported_by VARCHAR(100) NOT NULL DEFAULT '',
                    resolved_by VARCHAR(100) NOT NULL DEFAULT '',
                    resolution_notes VARCHAR(500) NOT NULL DEFAULT '',
                    started_at DATETIME NULL,
                    resolved_at DATETIME NULL,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                    KEY ix_agh_mnt_status_priority (status, priority, created_at),
                    KEY ix_agh_mnt_room_status (room_id, status),
                    KEY ix_agh_mnt_sched_status (scheduled_date, status),
                    CONSTRAINT fk_agh_mnt_room FOREIGN KEY (room_id)
                        REFERENCES agh_rooms (id) ON DELETE SET NULL,
                    CONSTRAINT fk_agh_mnt_equipment FOREIGN KEY (equipment_id)
                        REFERENCES agh_equipment_assets (id) ON DELETE SET NULL,
                    CONSTRAINT fk_agh_mnt_staff FOREIGN KEY (assigned_staff_id)
                        REFERENCES agh_staff (id) ON DELETE SET NULL,
                    CONSTRAINT fk_agh_mnt_expense FOREIGN KEY (expense_id)
                        REFERENCES agh_expenses (id) ON DELETE SET NULL
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
            );
            await executor.query(
                `CREATE TABLE IF NOT EXISTS agh_maintenance_logs (
                    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                    ticket_id BIGINT UNSIGNED NOT NULL,
                    room_id BIGINT UNSIGNED NULL,
                    equipment_id BIGINT UNSIGNED NULL,
                    previous_status VARCHAR(30) NOT NULL DEFAULT '',
                    next_status VARCHAR(30) NOT NULL,
                    action_type VARCHAR(40) NOT NULL,
                    changed_by VARCHAR(100) NOT NULL DEFAULT '',
                    notes VARCHAR(500) NOT NULL DEFAULT '',
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    KEY ix_agh_mnt_logs_ticket (ticket_id, created_at),
                    KEY ix_agh_mnt_logs_room (room_id, created_at),
                    CONSTRAINT fk_agh_mnt_log_ticket FOREIGN KEY (ticket_id)
                        REFERENCES agh_maintenance_tickets (id) ON DELETE CASCADE,
                    CONSTRAINT fk_agh_mnt_log_room FOREIGN KEY (room_id)
                        REFERENCES agh_rooms (id) ON DELETE SET NULL,
                    CONSTRAINT fk_agh_mnt_log_equipment FOREIGN KEY (equipment_id)
                        REFERENCES agh_equipment_assets (id) ON DELETE SET NULL
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
            );
        }
    }
];

function validSqlIdentifier(identifier) {
    return typeof identifier === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(identifier);
}

async function columnExists(executor, tableName, columnName) {
    if (!validSqlIdentifier(tableName) || !validSqlIdentifier(columnName)) {
        throw new Error('Invalid SQL identifier for column inspection.');
    }
    const [rows] = await executor.execute(
        `SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?
         LIMIT 1`,
        [tableName, columnName]
    );
    return rows.length > 0;
}

async function indexExists(executor, tableName, indexName) {
    if (!validSqlIdentifier(tableName) || !validSqlIdentifier(indexName)) {
        throw new Error('Invalid SQL identifier for index inspection.');
    }
    const [rows] = await executor.execute(
        `SELECT 1 FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?
         LIMIT 1`,
        [tableName, indexName]
    );
    return rows.length > 0;
}

async function ensureColumn(executor, tableName, columnName, columnDefinitionSql) {
    if (await columnExists(executor, tableName, columnName)) return false;
    await executor.query(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDefinitionSql}`);
    return true;
}

async function ensureIndex(executor, tableName, indexName, indexDefinitionSql) {
    if (await indexExists(executor, tableName, indexName)) return false;
    await executor.query(`ALTER TABLE ${tableName} ADD ${indexDefinitionSql}`);
    return true;
}

async function runMigrations(migrations = schemaMigrations) {
    await db.query(
        `CREATE TABLE IF NOT EXISTS agh_schema_migrations (
            version VARCHAR(64) NOT NULL PRIMARY KEY,
            description VARCHAR(255) NOT NULL,
            applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
    );
    const [existingRows] = await db.execute(
        'SELECT version FROM agh_schema_migrations ORDER BY version ASC'
    );
    const appliedSet = new Set(existingRows.map(row => row.version));
    const applied = [];
    const skipped = [];
    const helpers = { columnExists, indexExists, ensureColumn, ensureIndex };

    for (const migration of migrations) {
        if (!migration || typeof migration.version !== 'string' || typeof migration.up !== 'function') {
            throw new Error('Invalid migration definition.');
        }
        if (appliedSet.has(migration.version)) {
            skipped.push(migration.version);
            continue;
        }
        await migration.up(db, helpers);
        await db.execute(
            `INSERT IGNORE INTO agh_schema_migrations (version, description)
             VALUES (?, ?)`,
            [migration.version, String(migration.description || '').slice(0, 255)]
        );
        applied.push(migration.version);
        appliedSet.add(migration.version);
    }

    return { applied, skipped, total: migrations.length };
}

function fail(res, status, error) {
    return res.status(status).json({ error });
}

function isDuplicateEntryError(error) {
    return Boolean(error && (error.code === 'ER_DUP_ENTRY' || error.errno === 1062));
}

async function existsWhenUnchanged(result, query, values) {
    if (result.affectedRows || result.changedRows) return true;
    const [rows] = await db.execute(query, values);
    return rows.length > 0;
}

function stringValue(value, min, max) {
    return typeof value === 'string' && value.trim().length >= min &&
        value.trim().length <= max;
}

function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function stayLength(checkIn, checkOut) {
    return Math.round((Date.parse(`${checkOut}T00:00:00Z`) -
        Date.parse(`${checkIn}T00:00:00Z`)) / 86400000);
}

function hotelToday() {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
}

function normalizePhone(phone) {
    return phone.replace(/\D/g, '');
}

function validImageUrl(image) {
    if (image === '') return true;
    if (/^\/public\/images\/[A-Za-z0-9._/-]+$/.test(image)) return true;
    try {
        return new URL(image).protocol === 'https:';
    } catch (error) {
        return false;
    }
}

function createReference(prefix) {
    return `${prefix}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}

function readCookie(req, name) {
    const cookies = req.headers.cookie || '';
    const entry = cookies.split(';').map(value => value.trim())
        .find(value => value.startsWith(`${name}=`));
    return entry ? decodeURIComponent(entry.slice(name.length + 1)) : '';
}

function adminConfigured() {
    return typeof process.env.ADMIN_USERNAME === 'string' &&
        process.env.ADMIN_USERNAME.trim().length >= 3 &&
        process.env.ADMIN_USERNAME.length <= 100 &&
        typeof process.env.ADMIN_PASSWORD === 'string' &&
        process.env.ADMIN_PASSWORD.length >= 16 &&
        process.env.ADMIN_PASSWORD.length <= 256;
}

function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(password, salt, 64).toString('hex');
    return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password, storedHash) {
    if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
    const parts = storedHash.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const [, salt, hexHash] = parts;
    if (!salt || !hexHash) return false;
    try {
        const expected = Buffer.from(hexHash, 'hex');
        const actual = crypto.scryptSync(password, salt, expected.length);
        return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
    } catch (error) {
        return false;
    }
}

function readSessionFromMap(req, cookieName, sessionMap) {
    const sessionId = readCookie(req, cookieName);
    const session = sessionMap.get(sessionId);
    if (!sessionId || !session || session.expiresAt <= Date.now()) {
        if (sessionId) sessionMap.delete(sessionId);
        return null;
    }
    return { sessionId, ...session };
}

function getSession(req) {
    return readSessionFromMap(req, 'agh_admin_session', adminSessions);
}

function getCustomerSession(req) {
    return readSessionFromMap(req, 'agh_customer_session', customerSessions);
}

function setSessionCookie(res, cookieName, sessionId, maxAgeMs) {
    res.cookie(cookieName, sessionId, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        path: '/',
        maxAge: maxAgeMs
    });
}

function clearSessionCookie(res, cookieName) {
    res.clearCookie(cookieName, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        path: '/'
    });
}

function checkRateLimit(attemptMap, ip, maxAttempts = 8) {
    const now = Date.now();
    if (attemptMap.size > 500) {
        for (const [key, entry] of attemptMap.entries()) {
            if (now - entry.startedAt > 15 * 60 * 1000) attemptMap.delete(key);
        }
    }
    const attempt = attemptMap.get(ip) || { count: 0, startedAt: now };
    if (now - attempt.startedAt > 15 * 60 * 1000) {
        attempt.count = 0;
        attempt.startedAt = now;
    }
    if (attempt.count >= maxAttempts) return false;
    attempt.count += 1;
    attemptMap.set(ip, attempt);
    return true;
}

function pruneExpiredSessions(sessionMap) {
    if (sessionMap.size < 200) return;
    const now = Date.now();
    for (const [token, session] of sessionMap.entries()) {
        if (session.expiresAt <= now) sessionMap.delete(token);
    }
}

async function recordAuditLog(executor, staffUser, action, targetType, targetId, details = '') {
    if (!staffUser) return;
    await executor.execute(
        `INSERT INTO agh_audit_logs (actor_username, actor_role, action, target_type, target_id, details)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [staffUser.username, staffUser.role, action, targetType, String(targetId), String(details).slice(0, 500)]
    );
}

function requireAdmin(req, res, next) {
    const session = getSession(req);
    if (!session) return fail(res, 401, 'Administrator sign-in is required.');
    req.staffUser = session.user;
    next();
}

function requireCustomer(req, res, next) {
    const session = getCustomerSession(req);
    if (!session) return fail(res, 401, 'Customer sign-in is required.');
    req.customerUser = session.customer;
    next();
}

function requireRole(...roles) {
    return (req, res, next) => {
        if (!req.staffUser || !roles.includes(req.staffUser.role)) {
            return fail(res, 403, 'You do not have permission to access this operation.');
        }
        next();
    };
}

function validRoomNumber(value) {
    return typeof value === 'string' && /^[A-Za-z0-9-]{1,20}$/.test(value.trim());
}

function validUsername(value) {
    return typeof value === 'string' && /^[A-Za-z0-9._-]{3,100}$/.test(value.trim());
}

function validEmail(value) {
    return stringValue(value, 3, 254) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function validPhone(value) {
    return typeof value === 'string' && /^[0-9+\-\s()]{7,20}$/.test(value.trim());
}

function validCustomerData(body) {
    return body && stringValue(body.customerName, 2, 80) &&
        validPhone(body.phone || '') &&
        validEmail(body.email) &&
        roomTypes.includes(body.roomType) &&
        (body.floor === '' || floors.includes(body.floor)) &&
        Number.isSafeInteger(body.guests) && body.guests >= 1 && body.guests <= 10 &&
        Number.isSafeInteger(body.roomCount) && body.roomCount >= 1 && body.roomCount <= 10 &&
        validDate(body.checkIn) && validDate(body.checkOut) && body.checkOut > body.checkIn &&
        paymentMethods.includes(body.paymentMethod) &&
        typeof body.specialRequests === 'string' && body.specialRequests.length <= 500;
}

async function getAvailability(roomType, checkIn, checkOut, floor, executor = db) {
    const [inventory] = await executor.execute(
        'SELECT floor, total_units AS totalUnits FROM agh_room_inventory WHERE room_type = ? AND (? = \'\' OR floor = ?)',
        [roomType, floor, floor]
    );
    if (!inventory.length) return { availableRooms: 0, floors: [] };
    const [booked] = await executor.execute(
        `SELECT assigned_floor AS floor, COALESCE(SUM(room_count), 0) AS bookedUnits
         FROM agh_bookings
         WHERE room_type = ? AND status IN ('pending', 'confirmed', 'checked_in')
           AND check_in < ? AND check_out > ? AND (? = '' OR assigned_floor = ?)
         GROUP BY assigned_floor`,
        [roomType, checkOut, checkIn, floor, floor]
    );
    const bookedByFloor = new Map(booked.map(row => [row.floor, Number(row.bookedUnits)]));
    const availability = inventory.map(row => ({
        floor: row.floor,
        available: Math.max(0, Number(row.totalUnits) - (bookedByFloor.get(row.floor) || 0))
    }));
    return {
        availableRooms: Math.max(0, ...availability.map(row => row.available)),
        floors: availability
    };
}

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/index.html', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/style.css', (req, res) => res.sendFile(path.join(__dirname, 'style.css')));
app.get('/index.js', (req, res) => res.sendFile(path.join(__dirname, 'index.js')));
app.get('/account', (req, res) => res.sendFile(path.join(__dirname, 'account.html')));
app.get('/account.js', (req, res) => res.sendFile(path.join(__dirname, 'account.js')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'admin.html')));
app.get('/admin.js', (req, res) => res.sendFile(path.join(__dirname, 'admin.js')));

app.get('/api/test-db', async (req, res, next) => {
    try {
        const [rows] = await db.query('SELECT NOW() AS currentTime');
        res.json({ success: true, databaseTime: rows[0].currentTime });
    } catch (error) {
        next(error);
    }
});

app.get('/api/booking-rooms', async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            'SELECT room_type AS roomType, nightly_rate AS nightlyRate, capacity FROM agh_room_types WHERE is_active = TRUE ORDER BY room_type'
        );
        res.json(rows.map(row => ({
            ...row,
            nightlyRate: Number(row.nightlyRate),
            capacity: Number(row.capacity)
        })));
    } catch (error) {
        next(error);
    }
});

app.get('/api/booking-availability', async (req, res, next) => {
    const { roomType, checkIn, checkOut, roomCount, floor = '' } = req.query;
    const requestedCount = Number(roomCount);
    if (!roomTypes.includes(roomType) || !validDate(checkIn) || !validDate(checkOut) ||
        checkOut <= checkIn || !Number.isSafeInteger(requestedCount) ||
        requestedCount < 1 || requestedCount > 10 || (floor && !floors.includes(floor))) {
        return fail(res, 400, 'Choose a valid room, date range, room count, and floor.');
    }
    try {
        const [rooms] = await db.execute(
            'SELECT nightly_rate AS nightlyRate FROM agh_room_types WHERE room_type = ? AND is_active = TRUE',
            [roomType]
        );
        if (!rooms.length) return fail(res, 404, 'This room is not currently available to book.');
        const availability = await getAvailability(roomType, checkIn, checkOut, floor);
        res.json({
            available: availability.availableRooms >= requestedCount,
            availableRooms: availability.availableRooms,
            nightlyRate: Number(rooms[0].nightlyRate),
            nights: stayLength(checkIn, checkOut)
        });
    } catch (error) {
        next(error);
    }
});

app.post('/api/bookings', async (req, res, next) => {
    const body = req.body;
    if (!validCustomerData(body)) return fail(res, 400, 'Check the booking details and try again.');
    const nights = stayLength(body.checkIn, body.checkOut);
    if (nights < 1 || nights > 365) return fail(res, 400, 'Choose a stay between 1 and 365 nights.');
    const today = hotelToday();
    if (body.checkIn < today) return fail(res, 400, 'Check-in cannot be in the past.');

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [roomRows] = await connection.execute(
            'SELECT nightly_rate AS nightlyRate, capacity FROM agh_room_types WHERE room_type = ? AND is_active = TRUE FOR UPDATE',
            [body.roomType]
        );
        if (!roomRows.length) {
            await connection.rollback();
            return fail(res, 404, 'This room is not currently available to book.');
        }
        const room = roomRows[0];
        if (body.guests > Number(room.capacity) * body.roomCount) {
            await connection.rollback();
            return fail(res, 400, 'The selected room count does not have enough guest capacity.');
        }
        const availability = await getAvailability(
            body.roomType, body.checkIn, body.checkOut, body.floor, connection
        );
        const assignedFloor = body.floor ||
            availability.floors.find(row => row.available >= body.roomCount)?.floor;
        if (availability.availableRooms < body.roomCount || !assignedFloor) {
            await connection.rollback();
            return fail(res, 409, 'There is not enough availability for those dates.');
        }
        const nightlyRate = Number(room.nightlyRate);
        const totalPrice = nightlyRate * nights * body.roomCount;
        if (!Number.isSafeInteger(totalPrice)) {
            await connection.rollback();
            return fail(res, 400, 'The booking total is outside the supported range.');
        }
        const bookingReference = createReference('AGH');
        const customerSession = getCustomerSession(req);
        const [insert] = await connection.execute(
            `INSERT INTO agh_bookings
                (booking_reference, customer_name, phone, email, room_type, assigned_floor,
                 guests, room_count, check_in, check_out, nights, nightly_rate, total_price,
                 payment_method, special_requests)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [bookingReference, body.customerName.trim(), body.phone.trim(), body.email.trim(),
                body.roomType, assignedFloor, body.guests, body.roomCount, body.checkIn,
                body.checkOut, nights, nightlyRate, totalPrice, body.paymentMethod,
                body.specialRequests.trim()]
        );
        if (customerSession && insert && insert.insertId) {
            await connection.execute(
                'INSERT IGNORE INTO agh_customer_bookings (customer_id, booking_id) VALUES (?, ?)',
                [customerSession.customer.id, insert.insertId]
            );
        }
        await connection.commit();
        res.status(201).json({
            bookingReference,
            status: 'pending',
            paymentStatus: 'pending',
            roomType: body.roomType,
            floor: assignedFloor,
            roomCount: body.roomCount,
            nights,
            totalPrice
        });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.post('/api/bookings/status', async (req, res, next) => {
    if (!checkRateLimit(lookupAttempts, req.ip, 30)) {
        return fail(res, 429, 'Too many status checks. Try again later.');
    }
    const { bookingReference, phone } = req.body || {};
    if (!stringValue(bookingReference, 5, 24) || !/^[0-9+\-\s()]{7,20}$/.test(phone || '')) {
        return fail(res, 400, 'Enter a valid booking reference and phone number.');
    }
    try {
        const [rows] = await db.execute(
            `SELECT booking_reference AS bookingReference, phone, room_type AS roomType,
                    check_in AS checkIn, check_out AS checkOut, nights, total_price AS totalPrice,
                    status, payment_status AS paymentStatus,
                    (SELECT status FROM agh_booking_cancellation_requests
                     WHERE booking_id = agh_bookings.id ORDER BY created_at DESC LIMIT 1)
                        AS cancellationStatus
             FROM agh_bookings WHERE booking_reference = ?`,
            [bookingReference.trim().toUpperCase()]
        );
        const booking = rows[0];
        if (!booking || normalizePhone(booking.phone) !== normalizePhone(phone.trim())) {
            return fail(res, 404, 'No booking matched those details.');
        }
        delete booking.phone;
        booking.totalPrice = Number(booking.totalPrice);
        booking.nights = Number(booking.nights);
        res.json(booking);
    } catch (error) {
        next(error);
    }
});

app.post('/api/bookings/cancellation-requests', async (req, res, next) => {
    const { bookingReference, phone, reason = '' } = req.body || {};
    if (!stringValue(bookingReference, 5, 24) ||
        !/^[0-9+\-\s()]{7,20}$/.test(phone || '') ||
        typeof reason !== 'string' || reason.length > 500) {
        return fail(res, 400, 'Enter a valid booking reference, phone number, and cancellation reason.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [bookings] = await connection.execute(
            `SELECT id, phone, check_in AS checkIn, status
             FROM agh_bookings WHERE booking_reference = ? FOR UPDATE`,
            [bookingReference.trim().toUpperCase()]
        );
        const booking = bookings[0];
        if (!booking || normalizePhone(booking.phone) !== normalizePhone(phone.trim())) {
            await connection.rollback();
            return fail(res, 404, 'No booking matched those details.');
        }
        if (!['pending', 'confirmed'].includes(booking.status) || booking.checkIn < hotelToday()) {
            await connection.rollback();
            return fail(res, 409, 'This booking is no longer eligible for a cancellation request.');
        }
        const [existing] = await connection.execute(
            `SELECT id FROM agh_booking_cancellation_requests
             WHERE booking_id = ? AND status = 'pending' LIMIT 1`,
            [booking.id]
        );
        if (existing.length) {
            await connection.rollback();
            return fail(res, 409, 'A cancellation request is already awaiting hotel review.');
        }
        await connection.execute(
            `INSERT INTO agh_booking_cancellation_requests (booking_id, reason)
             VALUES (?, ?)`,
            [booking.id, reason.trim()]
        );
        await connection.commit();
        res.status(201).json({ status: 'pending' });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

async function getMenuItems(type, res, next) {
    try {
        const [items] = await db.execute(
            `SELECT id, name, description, category, price, image
             FROM agh_menu_items WHERE item_type = ? AND is_active = TRUE ORDER BY category, name`,
            [type]
        );
        res.json(items.map(item => ({ ...item, id: Number(item.id), price: Number(item.price) })));
    } catch (error) {
        next(error);
    }
}

app.get('/api/food', (req, res, next) => getMenuItems('food', res, next));
app.get('/api/drinks', (req, res, next) => getMenuItems('drink', res, next));

app.post('/api/orders', async (req, res, next) => {
    const body = req.body;
    if (!body || !stringValue(body.customerName, 2, 80) ||
        !/^[0-9+\-\s()]{7,20}$/.test(body.phone || '') ||
        !['dine-in', 'takeaway', 'room-service'].includes(body.serviceType) ||
        !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 40 ||
        (body.serviceType === 'dine-in' &&
            (!Number.isSafeInteger(body.tableNumber) || body.tableNumber < 1 || body.tableNumber > 99)) ||
        (body.serviceType === 'room-service' && !stringValue(body.roomNumber, 1, 12))) {
        return fail(res, 400, 'Check the restaurant order details and try again.');
    }
    const quantities = new Map();
    for (const item of body.items) {
        if (!item || !Number.isSafeInteger(item.foodId) || item.foodId < 1 ||
            !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 20) {
            return fail(res, 400, 'The order contains an invalid menu item or quantity.');
        }
        quantities.set(item.foodId, (quantities.get(item.foodId) || 0) + item.quantity);
        if (quantities.get(item.foodId) > 20) {
            return fail(res, 400, 'Each menu item is limited to 20 servings per order.');
        }
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const ids = Array.from(quantities.keys());
        const placeholders = ids.map(() => '?').join(',');
        const [items] = await connection.execute(
            `SELECT id, name, price FROM agh_menu_items
             WHERE is_active = TRUE AND id IN (${placeholders}) FOR UPDATE`,
            ids
        );
        if (items.length !== ids.length) {
            await connection.rollback();
            return fail(res, 409, 'One or more selected menu items are no longer available.');
        }
        const totalPrice = items.reduce((total, item) =>
            total + Number(item.price) * quantities.get(Number(item.id)), 0);
        if (!Number.isSafeInteger(totalPrice)) {
            await connection.rollback();
            return fail(res, 400, 'The order total is outside the supported range.');
        }
        const orderNumber = createReference('FOOD');
        const customerSession = getCustomerSession(req);
        const [insert] = await connection.execute(
            `INSERT INTO agh_restaurant_orders
                (order_number, customer_name, phone, service_type, room_number, table_number, total_price)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [orderNumber, body.customerName.trim(), body.phone.trim(), body.serviceType,
                body.serviceType === 'room-service' ? body.roomNumber.trim() : '',
                body.serviceType === 'dine-in' ? body.tableNumber : null, totalPrice]
        );
        for (const item of items) {
            await connection.execute(
                `INSERT INTO agh_restaurant_order_items
                    (order_id, menu_item_id, item_name, unit_price, quantity)
                 VALUES (?, ?, ?, ?, ?)`,
                [insert.insertId, item.id, item.name, item.price, quantities.get(Number(item.id))]
            );
        }
        if (customerSession && insert && insert.insertId) {
            await connection.execute(
                'INSERT IGNORE INTO agh_customer_orders (customer_id, order_id) VALUES (?, ?)',
                [customerSession.customer.id, insert.insertId]
            );
        }
        await connection.commit();
        res.status(201).json({ orderNumber, status: 'pending', totalPrice });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.post('/api/orders/status', async (req, res, next) => {
    if (!checkRateLimit(lookupAttempts, req.ip, 30)) {
        return fail(res, 429, 'Too many status checks. Try again later.');
    }
    const { orderNumber, phone } = req.body || {};
    if (!stringValue(orderNumber, 5, 24) ||
        !/^[0-9+\-\s()]{7,20}$/.test(phone || '')) {
        return fail(res, 400, 'Enter a valid order reference and phone number.');
    }
    try {
        const [rows] = await db.execute(
            `SELECT order_number AS orderNumber, phone, status, total_price AS totalPrice
             FROM agh_restaurant_orders WHERE order_number = ?`,
            [orderNumber.trim().toUpperCase()]
        );
        const order = rows[0];
        if (!order || normalizePhone(order.phone) !== normalizePhone(phone.trim())) {
            return fail(res, 404, 'No restaurant order matched those details.');
        }
        delete order.phone;
        order.totalPrice = Number(order.totalPrice);
        res.json(order);
    } catch (error) {
        next(error);
    }
});

app.get('/api/reviews', async (req, res, next) => {
    try {
        const [reviews] = await db.execute(
            `SELECT guest_name AS guestName, rating, review_text AS reviewText,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_reviews WHERE status = 'published' ORDER BY created_at DESC LIMIT 100`
        );
        const [summary] = await db.execute(
            `SELECT COUNT(*) AS reviewCount, COALESCE(AVG(rating), 0) AS averageRating
             FROM agh_reviews WHERE status = 'published'`
        );
        res.json({
            reviewCount: Number(summary[0].reviewCount),
            averageRating: Number(summary[0].averageRating),
            reviews: reviews.map(review => ({ ...review, rating: Number(review.rating) }))
        });
    } catch (error) {
        next(error);
    }
});

app.post('/api/reviews', async (req, res, next) => {
    const { guestName, rating, reviewText } = req.body || {};
    if (!stringValue(guestName, 2, 80) || !Number.isSafeInteger(rating) ||
        rating < 1 || rating > 5 || !stringValue(reviewText, 10, 1000)) {
        return fail(res, 400, 'Enter your name, a rating from 1 to 5, and a review of 10 to 1000 characters.');
    }
    try {
        await db.execute(
            'INSERT INTO agh_reviews (guest_name, rating, review_text) VALUES (?, ?, ?)',
            [guestName.trim(), rating, reviewText.trim()]
        );
        res.status(201).json({ status: 'pending' });
    } catch (error) {
        next(error);
    }
});

function createCustomerSession(res, customer) {
    pruneExpiredSessions(customerSessions);
    const sessionId = crypto.randomBytes(32).toString('hex');
    const maxAgeMs = 24 * 60 * 60 * 1000;
    const publicCustomer = {
        id: Number(customer.id),
        fullName: customer.fullName,
        email: customer.email,
        phone: customer.phone
    };
    customerSessions.set(sessionId, {
        expiresAt: Date.now() + maxAgeMs,
        customer: publicCustomer
    });
    setSessionCookie(res, 'agh_customer_session', sessionId, maxAgeMs);
    return publicCustomer;
}

app.post('/api/customer/register', async (req, res, next) => {
    const { fullName, email, phone, password } = req.body || {};
    if (!stringValue(fullName, 2, 80) || !validEmail(email) || !validPhone(phone || '') ||
        typeof password !== 'string' || password.length < 8 || password.length > 256) {
        return fail(res, 400, 'Provide your full name, valid email, phone number, and a password (8+ characters).');
    }
    const normalizedEmail = email.trim().toLowerCase();
    try {
        const [existing] = await db.execute(
            'SELECT id FROM agh_customers WHERE LOWER(email) = ? LIMIT 1',
            [normalizedEmail]
        );
        if (existing.length) {
            return fail(res, 409, 'An account with this email address already exists.');
        }
        const [result] = await db.execute(
            `INSERT INTO agh_customers (full_name, email, phone, password_hash)
             VALUES (?, ?, ?, ?)`,
            [fullName.trim(), normalizedEmail, phone.trim(), hashPassword(password)]
        );
        const customer = createCustomerSession(res, {
            id: Number(result.insertId),
            fullName: fullName.trim(),
            email: normalizedEmail,
            phone: phone.trim()
        });
        res.status(201).json({ authenticated: true, customer });
    } catch (error) {
        if (isDuplicateEntryError(error)) {
            return fail(res, 409, 'An account with this email address already exists.');
        }
        next(error);
    }
});

app.post('/api/customer/login', async (req, res, next) => {
    if (!checkRateLimit(customerLoginAttempts, req.ip)) {
        return fail(res, 429, 'Too many sign-in attempts. Try again later.');
    }
    const { email, password } = req.body || {};
    if (!validEmail(email) || typeof password !== 'string' || !password) {
        return fail(res, 401, 'Invalid email or password.');
    }
    try {
        const [rows] = await db.execute(
            `SELECT id, full_name AS fullName, email, phone,
                    password_hash AS passwordHash, is_active AS active
             FROM agh_customers WHERE LOWER(email) = ? LIMIT 1`,
            [email.trim().toLowerCase()]
        );
        const account = rows[0];
        if (!account || !Boolean(account.active) || !verifyPassword(password, account.passwordHash)) {
            return fail(res, 401, 'Invalid email or password.');
        }
        customerLoginAttempts.delete(req.ip);
        const customer = createCustomerSession(res, account);
        res.json({ authenticated: true, customer });
    } catch (error) {
        next(error);
    }
});

app.post('/api/customer/logout', (req, res) => {
    const sessionId = readCookie(req, 'agh_customer_session');
    if (sessionId) customerSessions.delete(sessionId);
    clearSessionCookie(res, 'agh_customer_session');
    res.json({ authenticated: false });
});

app.get('/api/customer/session', (req, res) => {
    const session = getCustomerSession(req);
    if (!session) return res.json({ authenticated: false });
    res.json({ authenticated: true, customer: session.customer });
});

app.patch('/api/customer/profile', requireCustomer, async (req, res, next) => {
    const { fullName, phone } = req.body || {};
    if (!stringValue(fullName, 2, 80) || !validPhone(phone || '')) {
        return fail(res, 400, 'Provide a valid full name and phone number.');
    }
    try {
        await db.execute(
            'UPDATE agh_customers SET full_name = ?, phone = ? WHERE id = ?',
            [fullName.trim(), phone.trim(), req.customerUser.id]
        );
        req.customerUser.fullName = fullName.trim();
        req.customerUser.phone = phone.trim();
        res.json({ saved: true, customer: req.customerUser });
    } catch (error) {
        next(error);
    }
});

app.patch('/api/customer/password', requireCustomer, async (req, res, next) => {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== 'string' || !currentPassword ||
        typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 256) {
        return fail(res, 400, 'Enter your current password and a new password (8+ characters).');
    }
    try {
        const [rows] = await db.execute(
            'SELECT password_hash AS passwordHash FROM agh_customers WHERE id = ? LIMIT 1',
            [req.customerUser.id]
        );
        const account = rows[0];
        if (!account || !verifyPassword(currentPassword, account.passwordHash)) {
            return fail(res, 401, 'Current password is incorrect.');
        }
        await db.execute(
            'UPDATE agh_customers SET password_hash = ? WHERE id = ?',
            [hashPassword(newPassword), req.customerUser.id]
        );
        for (const [token, session] of customerSessions.entries()) {
            if (session.customer.id === req.customerUser.id) {
                customerSessions.delete(token);
            }
        }
        createCustomerSession(res, req.customerUser);
        res.json({ saved: true });
    } catch (error) {
        next(error);
    }
});

app.get('/api/customer/bookings', requireCustomer, async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT b.id, b.booking_reference AS bookingReference, b.room_type AS roomType,
                    b.assigned_floor AS floor, b.guests, b.room_count AS roomCount,
                    b.check_in AS checkIn, b.check_out AS checkOut, b.nights,
                    b.nightly_rate AS nightlyRate, b.total_price AS totalPrice,
                    b.payment_method AS paymentMethod, b.payment_status AS paymentStatus,
                    b.status, b.special_requests AS specialRequests,
                    DATE_FORMAT(b.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
                    (SELECT status FROM agh_booking_cancellation_requests
                     WHERE booking_id = b.id ORDER BY created_at DESC LIMIT 1)
                        AS cancellationStatus
             FROM agh_bookings b
             LEFT JOIN agh_customer_bookings cb
               ON cb.booking_id = b.id AND cb.customer_id = ?
             WHERE cb.customer_id IS NOT NULL
                OR (LOWER(b.email) = ? AND NOT EXISTS (
                    SELECT 1 FROM agh_customer_bookings any_cb WHERE any_cb.booking_id = b.id
                ))
             ORDER BY b.created_at DESC LIMIT 100`,
            [req.customerUser.id, req.customerUser.email.toLowerCase()]
        );
        let roomsByBooking = new Map();
        if (rows.length) {
            const ids = rows.map(row => Number(row.id));
            const placeholders = ids.map(() => '?').join(',');
            const [assignments] = await db.execute(
                `SELECT booking_id AS bookingId, room_number AS roomNumber
                 FROM agh_booking_room_assignments
                 WHERE booking_id IN (${placeholders})
                 ORDER BY room_number`,
                ids
            );
            assignments.forEach(row => {
                const key = Number(row.bookingId);
                if (!roomsByBooking.has(key)) roomsByBooking.set(key, []);
                roomsByBooking.get(key).push(row.roomNumber);
            });
        }
        res.json(rows.map(row => ({
            bookingReference: row.bookingReference,
            roomType: row.roomType,
            floor: row.floor,
            guests: Number(row.guests),
            roomCount: Number(row.roomCount),
            checkIn: row.checkIn,
            checkOut: row.checkOut,
            nights: Number(row.nights),
            nightlyRate: Number(row.nightlyRate),
            totalPrice: Number(row.totalPrice),
            paymentMethod: row.paymentMethod,
            paymentStatus: row.paymentStatus,
            status: row.status,
            specialRequests: row.specialRequests,
            createdAt: row.createdAt,
            cancellationStatus: row.cancellationStatus || null,
            assignedRooms: roomsByBooking.get(Number(row.id)) || []
        })));
    } catch (error) {
        next(error);
    }
});

app.post('/api/customer/bookings/:reference/cancel', requireCustomer, async (req, res, next) => {
    const { reason = '' } = req.body || {};
    if (typeof reason !== 'string' || reason.length > 500) {
        return fail(res, 400, 'Cancellation reason must be 500 characters or fewer.');
    }
    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [bookings] = await connection.execute(
            `SELECT b.id, b.check_in AS checkIn, b.status
             FROM agh_bookings b
             LEFT JOIN agh_customer_bookings cb
               ON cb.booking_id = b.id AND cb.customer_id = ?
             WHERE b.booking_reference = ?
               AND (cb.customer_id IS NOT NULL
                    OR (LOWER(b.email) = ? AND NOT EXISTS (
                        SELECT 1 FROM agh_customer_bookings any_cb WHERE any_cb.booking_id = b.id
                    )))
             FOR UPDATE`,
            [req.customerUser.id, req.params.reference.trim().toUpperCase(), req.customerUser.email.toLowerCase()]
        );
        const booking = bookings[0];
        if (!booking) {
            await connection.rollback();
            return fail(res, 404, 'Booking not found in your account.');
        }
        if (!['pending', 'confirmed'].includes(booking.status) || booking.checkIn < hotelToday()) {
            await connection.rollback();
            return fail(res, 409, 'This booking is no longer eligible for a cancellation request.');
        }
        const [existing] = await connection.execute(
            `SELECT id FROM agh_booking_cancellation_requests
             WHERE booking_id = ? AND status = 'pending' LIMIT 1`,
            [booking.id]
        );
        if (existing.length) {
            await connection.rollback();
            return fail(res, 409, 'A cancellation request is already awaiting hotel review.');
        }
        await connection.execute(
            'INSERT INTO agh_booking_cancellation_requests (booking_id, reason) VALUES (?, ?)',
            [booking.id, reason.trim()]
        );
        await connection.commit();
        res.status(201).json({ status: 'pending' });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.get('/api/customer/orders', requireCustomer, async (req, res, next) => {
    try {
        const [orders] = await db.execute(
            `SELECT o.id, o.order_number AS orderNumber, o.service_type AS serviceType,
                    o.room_number AS roomNumber, o.table_number AS tableNumber,
                    o.total_price AS totalPrice, o.status,
                    DATE_FORMAT(o.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_restaurant_orders o
             JOIN agh_customer_orders co ON co.order_id = o.id
             WHERE co.customer_id = ?
             ORDER BY o.created_at DESC LIMIT 100`,
            [req.customerUser.id]
        );
        const itemsByOrder = new Map();
        if (orders.length) {
            const ids = orders.map(order => Number(order.id));
            const placeholders = ids.map(() => '?').join(',');
            const [items] = await db.execute(
                `SELECT order_id AS orderId, item_name AS name, unit_price AS unitPrice, quantity
                 FROM agh_restaurant_order_items
                 WHERE order_id IN (${placeholders})
                 ORDER BY id`,
                ids
            );
            items.forEach(item => {
                const key = Number(item.orderId);
                if (!itemsByOrder.has(key)) itemsByOrder.set(key, []);
                itemsByOrder.get(key).push({
                    name: item.name,
                    unitPrice: Number(item.unitPrice),
                    quantity: Number(item.quantity)
                });
            });
        }
        res.json(orders.map(order => ({
            orderNumber: order.orderNumber,
            serviceType: order.serviceType,
            roomNumber: order.roomNumber,
            tableNumber: order.tableNumber,
            totalPrice: Number(order.totalPrice),
            status: order.status,
            createdAt: order.createdAt,
            items: itemsByOrder.get(Number(order.id)) || []
        })));
    } catch (error) {
        next(error);
    }
});

async function buildBookingInvoice(bookingRow, executor = db) {
    const [assignments] = await executor.execute(
        'SELECT room_number AS roomNumber FROM agh_booking_room_assignments WHERE booking_id = ? ORDER BY room_number',
        [bookingRow.id]
    );
    const [payments] = await executor.execute(
        `SELECT id, receipt_number AS receiptNumber, payment_type AS paymentType, method,
                amount, reference_code AS referenceCode, notes, recorded_by AS recordedBy,
                paid_at AS paidAt, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
         FROM agh_payments
         WHERE booking_id = ?
         ORDER BY paid_at ASC, id ASC`,
        [bookingRow.id]
    );
    const normalizedPayments = payments.map(entry => ({
        ...entry,
        id: Number(entry.id),
        amount: Number(entry.amount)
    }));
    const totalPaid = normalizedPayments
        .filter(entry => entry.paymentType === 'payment')
        .reduce((sum, entry) => sum + entry.amount, 0);
    const totalRefunded = normalizedPayments
        .filter(entry => entry.paymentType === 'refund')
        .reduce((sum, entry) => sum + entry.amount, 0);
    const netPaid = Math.max(0, totalPaid - totalRefunded);
    const totalPrice = Number(bookingRow.totalPrice);
    const balanceDue = Math.max(0, totalPrice - netPaid);
    return {
        bookingReference: bookingRow.bookingReference,
        customerName: bookingRow.customerName,
        phone: bookingRow.phone,
        email: bookingRow.email,
        roomType: bookingRow.roomType,
        floor: bookingRow.floor,
        guests: Number(bookingRow.guests),
        roomCount: Number(bookingRow.roomCount),
        checkIn: bookingRow.checkIn,
        checkOut: bookingRow.checkOut,
        nights: Number(bookingRow.nights),
        nightlyRate: Number(bookingRow.nightlyRate),
        totalPrice,
        paymentMethod: bookingRow.paymentMethod,
        paymentStatus: bookingRow.paymentStatus,
        status: bookingRow.status,
        createdAt: bookingRow.createdAt,
        assignedRooms: assignments.map(row => row.roomNumber),
        payments: normalizedPayments,
        totalPaid,
        totalRefunded,
        netPaid,
        balanceDue
    };
}

app.get('/api/customer/bookings/:reference/invoice', requireCustomer, async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT b.id, b.booking_reference AS bookingReference, b.customer_name AS customerName,
                    b.phone, b.email, b.room_type AS roomType, b.assigned_floor AS floor,
                    b.guests, b.room_count AS roomCount, b.check_in AS checkIn,
                    b.check_out AS checkOut, b.nights, b.nightly_rate AS nightlyRate,
                    b.total_price AS totalPrice, b.payment_method AS paymentMethod,
                    b.payment_status AS paymentStatus, b.status,
                    DATE_FORMAT(b.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_bookings b
             LEFT JOIN agh_customer_bookings cb
               ON cb.booking_id = b.id AND cb.customer_id = ?
             WHERE b.booking_reference = ?
               AND (cb.customer_id IS NOT NULL
                    OR (LOWER(b.email) = ? AND NOT EXISTS (
                        SELECT 1 FROM agh_customer_bookings any_cb WHERE any_cb.booking_id = b.id
                    )))
             LIMIT 1`,
            [req.customerUser.id, req.params.reference.trim().toUpperCase(), req.customerUser.email.toLowerCase()]
        );
        const booking = rows[0];
        if (!booking) return fail(res, 404, 'Booking not found in your account.');
        res.json(await buildBookingInvoice(booking));
    } catch (error) {
        next(error);
    }
});

function chapaConfigured() {
    return typeof process.env.CHAPA_SECRET_KEY === 'string' &&
        process.env.CHAPA_SECRET_KEY.trim().length > 0;
}

function chapaWebhookConfigured() {
    return typeof process.env.CHAPA_WEBHOOK_SECRET === 'string' &&
        process.env.CHAPA_WEBHOOK_SECRET.trim().length > 0;
}

function chapaMode() {
    if (!chapaConfigured()) return 'unconfigured';
    const key = process.env.CHAPA_SECRET_KEY.trim();
    if (key.startsWith('CHASECK_TEST-')) return 'test';
    if (key.startsWith('CHASECK-')) return 'live';
    return 'custom';
}

function chapaSandboxGuardError() {
    if (chapaMode() === 'live' && process.env.NODE_ENV !== 'production' &&
        process.env.CHAPA_ALLOW_LIVE !== 'true') {
        return 'Live Chapa keys are blocked outside production. Use a CHASECK_TEST- sandbox key.';
    }
    return '';
}

function normalizeChapaPhone(phone) {
    const cleaned = String(phone || '').replace(/[^\d+]/g, '');
    if (/^\+251[79]\d{8}$/.test(cleaned)) return `0${cleaned.slice(4)}`;
    if (/^251[79]\d{8}$/.test(cleaned)) return `0${cleaned.slice(3)}`;
    if (/^0[79]\d{8}$/.test(cleaned)) return cleaned;
    return undefined;
}

function splitGuestName(fullName) {
    const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
    return {
        firstName: (parts[0] || 'Hotel').slice(0, 40),
        lastName: (parts.slice(1).join(' ') || 'Guest').slice(0, 40)
    };
}

function resolveAppBaseUrl(req) {
    const configured = (process.env.APP_BASE_URL || '').trim();
    if (configured) {
        try {
            const parsed = new URL(configured);
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                return parsed.origin;
            }
        } catch (error) {
            // Fall through to safe host header resolution below.
        }
    }
    const host = (req.get('host') || '').trim();
    const safeHost = /^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(host) ? host : `127.0.0.1:${PORT}`;
    const proto = req.protocol === 'https' ? 'https' : 'http';
    return `${proto}://${safeHost}`;
}

function isIntentExpired(expiresAt) {
    if (!expiresAt) return false;
    const iso = String(expiresAt).includes('T')
        ? String(expiresAt)
        : `${String(expiresAt).replace(' ', 'T')}Z`;
    const ts = Date.parse(iso);
    return Number.isFinite(ts) && ts <= Date.now();
}

function validTxRef(value) {
    return typeof value === 'string' && /^[A-Za-z0-9._-]{6,64}$/.test(value.trim());
}

function timingSafeHexEqual(actual, expectedHex) {
    if (typeof actual !== 'string' || typeof expectedHex !== 'string') return false;
    const normalizedActual = actual.trim().toLowerCase();
    const normalizedExpected = expectedHex.trim().toLowerCase();
    if (!normalizedActual || normalizedActual.length !== normalizedExpected.length ||
        !/^[a-f0-9]+$/.test(normalizedActual)) {
        return false;
    }
    return crypto.timingSafeEqual(
        Buffer.from(normalizedActual, 'utf8'),
        Buffer.from(normalizedExpected, 'utf8')
    );
}

function verifyChapaWebhookSignature(req) {
    if (!chapaWebhookConfigured()) return false;
    const secret = process.env.CHAPA_WEBHOOK_SECRET.trim();
    const directSignature = req.get('chapa-signature') || '';
    const eventSignature = req.get('x-chapa-signature') || '';
    const expectedDirect = crypto.createHmac('sha256', secret).update(secret).digest('hex');
    const rawBody = Buffer.isBuffer(req.rawBody)
        ? req.rawBody
        : Buffer.from(JSON.stringify(req.body || {}), 'utf8');
    const expectedEvent = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    return timingSafeHexEqual(directSignature, expectedDirect) ||
        timingSafeHexEqual(eventSignature, expectedEvent);
}

async function chapaApiRequest(endpointPath, options = {}) {
    if (!chapaConfigured()) {
        const error = new Error('Chapa secret key is not configured.');
        error.code = 'CHAPA_NOT_CONFIGURED';
        throw error;
    }
    const guardError = chapaSandboxGuardError();
    if (guardError) {
        const error = new Error(guardError);
        error.code = 'CHAPA_LIVE_BLOCKED';
        throw error;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
        const response = await chapaClient.fetch(`${chapaClient.baseUrl}${endpointPath}`, {
            method: options.method || 'GET',
            headers: {
                Authorization: `Bearer ${process.env.CHAPA_SECRET_KEY.trim()}`,
                'Content-Type': 'application/json',
                ...(options.headers || {})
            },
            body: options.body ? JSON.stringify(options.body) : undefined,
            signal: controller.signal
        });
        const text = await response.text();
        let payload = {};
        try {
            payload = text ? JSON.parse(text) : {};
        } catch (error) {
            payload = { message: 'Invalid JSON response from Chapa.' };
        }
        return { ok: response.ok, status: response.status, payload };
    } finally {
        clearTimeout(timer);
    }
}

async function verifyAndFinalizeChapaIntent(txRef, actorLabel) {
    const normalizedTxRef = txRef.trim();
    const [intents] = await db.execute(
        `SELECT i.id, i.tx_ref AS txRef, i.booking_id AS bookingId, i.customer_id AS customerId,
                i.amount, i.currency, i.status, i.checkout_url AS checkoutUrl,
                i.chapa_reference AS chapaReference, i.gateway_status AS gatewayStatus,
                i.expires_at AS expiresAt, i.verified_at AS verifiedAt,
                b.booking_reference AS bookingReference, b.payment_status AS bookingPaymentStatus
         FROM agh_payment_intents i
         JOIN agh_bookings b ON b.id = i.booking_id
         WHERE i.tx_ref = ? LIMIT 1`,
        [normalizedTxRef]
    );
    const intent = intents[0];
    if (!intent) return { found: false };

    if (intent.status === 'paid') {
        const [receiptRows] = await db.execute(
            `SELECT receipt_number AS receiptNumber
             FROM agh_payments
             WHERE booking_id = ? AND payment_type = 'payment' AND method = 'Chapa' AND reference_code = ?
             LIMIT 1`,
            [intent.bookingId, normalizedTxRef]
        );
        return {
            found: true,
            alreadyProcessed: true,
            status: 'paid',
            txRef: intent.txRef,
            bookingReference: intent.bookingReference,
            paymentStatus: intent.bookingPaymentStatus,
            receiptNumber: receiptRows[0] ? receiptRows[0].receiptNumber : null,
            amount: Number(intent.amount),
            currency: intent.currency
        };
    }

    let gateway;
    try {
        gateway = await chapaApiRequest(`/transaction/verify/${encodeURIComponent(normalizedTxRef)}`, {
            method: 'GET'
        });
    } catch (error) {
        if (error.code === 'CHAPA_NOT_CONFIGURED' || error.code === 'CHAPA_LIVE_BLOCKED') throw error;
        return { found: true, gatewayError: true, status: intent.status, reason: 'Unable to reach Chapa verification API.' };
    }

    if (gateway.status >= 500) {
        return { found: true, gatewayError: true, status: intent.status, reason: 'Chapa verification service returned an error.' };
    }

    const payload = gateway.payload || {};
    if (!gateway.ok || payload.status !== 'success' || !payload.data || typeof payload.data !== 'object') {
        await db.execute(
            `UPDATE agh_payment_intents
             SET gateway_status = ?
             WHERE id = ? AND status <> 'paid'`,
            [String(payload.status || `http_${gateway.status}`).slice(0, 40), intent.id]
        );
        return {
            found: true,
            invalidTransaction: true,
            status: isIntentExpired(intent.expiresAt) ? 'expired' : intent.status,
            txRef: intent.txRef,
            bookingReference: intent.bookingReference,
            reason: typeof payload.message === 'string' && payload.message
                ? payload.message
                : 'Transaction could not be verified with Chapa.'
        };
    }

    const data = payload.data;
    const verifiedTxRef = typeof data.tx_ref === 'string' ? data.tx_ref.trim() : '';
    const verifiedCurrency = typeof data.currency === 'string' ? data.currency.trim().toUpperCase() : '';
    const verifiedAmount = Number(data.amount);
    const chapaRef = typeof data.reference === 'string' ? data.reference.trim().slice(0, 100) : '';
    const rawGatewayStatus = typeof data.status === 'string' ? data.status.trim().toLowerCase() : '';

    if (verifiedTxRef !== intent.txRef ||
        verifiedCurrency !== String(intent.currency || 'ETB').toUpperCase() ||
        !Number.isFinite(verifiedAmount) || verifiedAmount !== Number(intent.amount)) {
        await db.execute(
            `UPDATE agh_payment_intents
             SET gateway_status = 'mismatch_rejected'
             WHERE id = ? AND status <> 'paid'`,
            [intent.id]
        );
        return {
            found: true,
            mismatch: true,
            status: intent.status,
            txRef: intent.txRef,
            bookingReference: intent.bookingReference,
            reason: 'Verified transaction details did not match this payment intent.'
        };
    }

    let nextIntentStatus = 'pending';
    if (rawGatewayStatus === 'success') {
        nextIntentStatus = 'paid';
    } else if (rawGatewayStatus.includes('cancel')) {
        nextIntentStatus = 'cancelled';
    } else if (rawGatewayStatus.includes('fail') || ['declined', 'error'].includes(rawGatewayStatus)) {
        nextIntentStatus = 'failed';
    } else if (rawGatewayStatus.includes('expir') || isIntentExpired(intent.expiresAt)) {
        nextIntentStatus = 'expired';
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();

        const [lockedIntents] = await connection.execute(
            `SELECT id, tx_ref AS txRef, booking_id AS bookingId, amount, currency, status
             FROM agh_payment_intents
             WHERE id = ? FOR UPDATE`,
            [intent.id]
        );
        const lockedIntent = lockedIntents[0];
        if (!lockedIntent) {
            await connection.rollback();
            return { found: false };
        }

        const [lockedBookings] = await connection.execute(
            `SELECT id, booking_reference AS bookingReference, status, total_price AS totalPrice,
                    payment_status AS paymentStatus
             FROM agh_bookings
             WHERE id = ? FOR UPDATE`,
            [lockedIntent.bookingId]
        );
        const lockedBooking = lockedBookings[0];
        if (!lockedBooking) {
            await connection.rollback();
            return { found: false };
        }

        if (lockedIntent.status === 'paid') {
            const [existingPayments] = await connection.execute(
                `SELECT receipt_number AS receiptNumber
                 FROM agh_payments
                 WHERE booking_id = ? AND payment_type = 'payment' AND method = 'Chapa' AND reference_code = ?
                 LIMIT 1`,
                [lockedIntent.bookingId, lockedIntent.txRef]
            );
            await connection.commit();
            return {
                found: true,
                alreadyProcessed: true,
                status: 'paid',
                txRef: lockedIntent.txRef,
                bookingReference: lockedBooking.bookingReference,
                paymentStatus: lockedBooking.paymentStatus,
                receiptNumber: existingPayments[0] ? existingPayments[0].receiptNumber : null,
                amount: Number(lockedIntent.amount),
                currency: lockedIntent.currency
            };
        }

        if (nextIntentStatus === 'paid') {
            const [existingPayments] = await connection.execute(
                `SELECT receipt_number AS receiptNumber
                 FROM agh_payments
                 WHERE booking_id = ? AND payment_type = 'payment' AND method = 'Chapa' AND reference_code = ?
                 LIMIT 1`,
                [lockedIntent.bookingId, lockedIntent.txRef]
            );
            let receiptNumber = existingPayments[0] ? existingPayments[0].receiptNumber : null;
            let nextPaymentStatus = lockedBooking.paymentStatus;

            if (!receiptNumber) {
                const [[totals]] = await connection.execute(
                    `SELECT COALESCE(SUM(CASE WHEN payment_type = 'payment' THEN amount ELSE 0 END), 0) AS totalPaid,
                            COALESCE(SUM(CASE WHEN payment_type = 'refund' THEN amount ELSE 0 END), 0) AS totalRefunded
                     FROM agh_payments WHERE booking_id = ?`,
                    [lockedBooking.id]
                );
                const nextNet = Number(totals.totalPaid) - Number(totals.totalRefunded) + Number(lockedIntent.amount);
                nextPaymentStatus = nextNet >= Number(lockedBooking.totalPrice)
                    ? 'paid'
                    : (nextNet > 0 ? 'pending' : lockedBooking.paymentStatus);

                receiptNumber = createReference('RCPT');
                const closedBookingNote = ['cancelled', 'rejected', 'no_show'].includes(lockedBooking.status)
                    ? 'Late Chapa payment on cancelled booking — refund review required'
                    : `Chapa verified online payment${chapaRef ? ` (${chapaRef})` : ''}`;
                await connection.execute(
                    `INSERT INTO agh_payments
                        (receipt_number, booking_id, order_id, payment_type, method, amount, reference_code, notes, recorded_by, paid_at)
                     VALUES (?, ?, NULL, 'payment', 'Chapa', ?, ?, ?, ?, ?)`,
                    [
                        receiptNumber,
                        lockedBooking.id,
                        Number(lockedIntent.amount),
                        lockedIntent.txRef,
                        closedBookingNote.slice(0, 300),
                        String(actorLabel || 'chapa').slice(0, 100),
                        hotelToday()
                    ]
                );
                await connection.execute(
                    'UPDATE agh_bookings SET payment_status = ? WHERE id = ?',
                    [nextPaymentStatus, lockedBooking.id]
                );
                await recordAuditLog(
                    connection,
                    { username: String(actorLabel || 'chapa').slice(0, 100), role: 'system' },
                    'chapa_payment_verified',
                    'booking',
                    lockedBooking.bookingReference,
                    `${receiptNumber} · ${Number(lockedIntent.amount)} ETB · ${lockedIntent.txRef}`
                );
            }

            await connection.execute(
                `UPDATE agh_payment_intents
                 SET status = 'paid', chapa_reference = ?, gateway_status = ?, verified_at = UTC_TIMESTAMP()
                 WHERE id = ?`,
                [chapaRef, rawGatewayStatus || 'success', lockedIntent.id]
            );
            await connection.commit();
            return {
                found: true,
                alreadyProcessed: Boolean(existingPayments[0]),
                status: 'paid',
                txRef: lockedIntent.txRef,
                bookingReference: lockedBooking.bookingReference,
                paymentStatus: nextPaymentStatus,
                receiptNumber,
                amount: Number(lockedIntent.amount),
                currency: lockedIntent.currency
            };
        }

        await connection.execute(
            `UPDATE agh_payment_intents
             SET status = ?, chapa_reference = ?, gateway_status = ?
             WHERE id = ? AND status <> 'paid'`,
            [nextIntentStatus, chapaRef, rawGatewayStatus.slice(0, 40) || nextIntentStatus, lockedIntent.id]
        );
        await connection.commit();
        return {
            found: true,
            alreadyProcessed: false,
            status: nextIntentStatus,
            txRef: lockedIntent.txRef,
            bookingReference: lockedBooking.bookingReference,
            paymentStatus: lockedBooking.paymentStatus,
            receiptNumber: null,
            amount: Number(lockedIntent.amount),
            currency: lockedIntent.currency
        };
    } catch (error) {
        if (connection) await connection.rollback();
        throw error;
    } finally {
        if (connection) connection.release();
    }
}

app.get('/api/customer/bookings/:reference/payment-intents', requireCustomer, async (req, res, next) => {
    try {
        const [bookings] = await db.execute(
            `SELECT b.id
             FROM agh_bookings b
             LEFT JOIN agh_customer_bookings cb
               ON cb.booking_id = b.id AND cb.customer_id = ?
             WHERE b.booking_reference = ?
               AND (cb.customer_id IS NOT NULL
                    OR (LOWER(b.email) = ? AND NOT EXISTS (
                        SELECT 1 FROM agh_customer_bookings any_cb WHERE any_cb.booking_id = b.id
                    )))
             LIMIT 1`,
            [req.customerUser.id, req.params.reference.trim().toUpperCase(), req.customerUser.email.toLowerCase()]
        );
        if (!bookings.length) return fail(res, 404, 'Booking not found in your account.');

        const [intents] = await db.execute(
            `SELECT tx_ref AS txRef, provider, amount, currency, status, checkout_url AS checkoutUrl,
                    gateway_status AS gatewayStatus,
                    DATE_FORMAT(expires_at, '%Y-%m-%d %H:%i:%s') AS expiresAt,
                    DATE_FORMAT(verified_at, '%Y-%m-%d %H:%i:%s') AS verifiedAt,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_payment_intents
             WHERE booking_id = ?
             ORDER BY id DESC LIMIT 10`,
            [bookings[0].id]
        );
        res.json(intents.map(row => ({
            ...row,
            amount: Number(row.amount),
            status: row.status === 'pending' && isIntentExpired(row.expiresAt) ? 'expired' : row.status
        })));
    } catch (error) {
        next(error);
    }
});

app.post('/api/customer/payments/chapa/init', requireCustomer, async (req, res, next) => {
    const { bookingReference } = req.body || {};
    if (!stringValue(bookingReference, 5, 24)) {
        return fail(res, 400, 'Provide a valid booking reference.');
    }
    if (!chapaConfigured()) {
        return fail(res, 503, 'Online Chapa payments are not configured yet.');
    }
    const guardError = chapaSandboxGuardError();
    if (guardError) {
        return fail(res, 403, guardError);
    }

    const normalizedRef = bookingReference.trim().toUpperCase();
    const txRef = `AGHCHAPA-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
    let amountToCharge = 0;

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();

        const [bookings] = await connection.execute(
            `SELECT b.id, b.booking_reference AS bookingReference, b.status, b.total_price AS totalPrice
             FROM agh_bookings b
             LEFT JOIN agh_customer_bookings cb
               ON cb.booking_id = b.id AND cb.customer_id = ?
             WHERE b.booking_reference = ?
               AND (cb.customer_id IS NOT NULL
                    OR (LOWER(b.email) = ? AND NOT EXISTS (
                        SELECT 1 FROM agh_customer_bookings any_cb WHERE any_cb.booking_id = b.id
                    )))
             FOR UPDATE`,
            [req.customerUser.id, normalizedRef, req.customerUser.email.toLowerCase()]
        );
        const booking = bookings[0];
        if (!booking) {
            await connection.rollback();
            return fail(res, 404, 'Booking not found in your account.');
        }
        if (!['pending', 'confirmed', 'checked_in'].includes(booking.status)) {
            await connection.rollback();
            return fail(res, 409, 'Only active reservations can be paid online.');
        }

        await connection.execute(
            `UPDATE agh_payment_intents
             SET status = 'expired'
             WHERE booking_id = ? AND status = 'pending' AND expires_at <= UTC_TIMESTAMP()`,
            [booking.id]
        );

        const [[totals]] = await connection.execute(
            `SELECT COALESCE(SUM(CASE WHEN payment_type = 'payment' THEN amount ELSE 0 END), 0) AS totalPaid,
                    COALESCE(SUM(CASE WHEN payment_type = 'refund' THEN amount ELSE 0 END), 0) AS totalRefunded
             FROM agh_payments WHERE booking_id = ?`,
            [booking.id]
        );
        const netPaid = Math.max(0, Number(totals.totalPaid) - Number(totals.totalRefunded));
        amountToCharge = Math.max(0, Number(booking.totalPrice) - netPaid);
        if (amountToCharge < 1) {
            await connection.rollback();
            return fail(res, 409, 'This booking has no remaining balance due.');
        }

        await connection.execute(
            `INSERT INTO agh_payment_intents
                (tx_ref, booking_id, customer_id, provider, amount, currency, status, expires_at)
             VALUES (?, ?, ?, 'chapa', ?, 'ETB', 'pending', ?)`,
            [txRef, booking.id, req.customerUser.id, amountToCharge, expiresAt]
        );
        await connection.commit();
    } catch (error) {
        if (connection) await connection.rollback();
        return next(error);
    } finally {
        if (connection) connection.release();
    }

    const baseUrl = resolveAppBaseUrl(req);
    const { firstName, lastName } = splitGuestName(req.customerUser.fullName);
    const phone = normalizeChapaPhone(req.customerUser.phone);
    const initPayload = {
        amount: String(amountToCharge),
        currency: 'ETB',
        email: req.customerUser.email,
        first_name: firstName,
        last_name: lastName,
        tx_ref: txRef,
        callback_url: `${baseUrl}/api/payments/chapa/webhook`,
        return_url: `${baseUrl}/account?chapa_tx_ref=${encodeURIComponent(txRef)}`,
        customization: {
            title: 'Aderavanta Hotel',
            description: `Room booking ${normalizedRef}`.replace(/[^A-Za-z0-9\-_ .]/g, '')
        }
    };
    if (phone) initPayload.phone_number = phone;

    try {
        const gateway = await chapaApiRequest('/transaction/initialize', {
            method: 'POST',
            body: initPayload
        });
        const checkoutUrl = gateway.payload &&
            gateway.payload.data &&
            typeof gateway.payload.data.checkout_url === 'string'
            ? gateway.payload.data.checkout_url.trim()
            : '';
        let safeCheckoutUrl = false;
        if (checkoutUrl) {
            try {
                safeCheckoutUrl = new URL(checkoutUrl).protocol === 'https:';
            } catch (error) {
                safeCheckoutUrl = false;
            }
        }
        if (!gateway.ok || !gateway.payload || gateway.payload.status !== 'success' || !safeCheckoutUrl) {
            await db.execute(
                `UPDATE agh_payment_intents
                 SET status = 'failed', gateway_status = 'init_failed'
                 WHERE tx_ref = ? AND status = 'pending'`,
                [txRef]
            );
            return fail(res, 502, 'Could not initialize Chapa payment checkout. Please try again.');
        }

        await db.execute(
            `UPDATE agh_payment_intents
             SET checkout_url = ?, gateway_status = 'initialized'
             WHERE tx_ref = ?`,
            [checkoutUrl.slice(0, 500), txRef]
        );
        res.status(201).json({
            txRef,
            checkoutUrl,
            amount: amountToCharge,
            currency: 'ETB',
            status: 'pending',
            expiresAt
        });
    } catch (error) {
        await db.execute(
            `UPDATE agh_payment_intents
             SET status = 'failed', gateway_status = 'init_error'
             WHERE tx_ref = ? AND status = 'pending'`,
            [txRef]
        ).catch(() => {});
        return fail(res, 502, 'Could not reach Chapa payment service. Please try again.');
    }
});

app.post('/api/customer/payments/chapa/verify', requireCustomer, async (req, res, next) => {
    const { txRef } = req.body || {};
    if (!validTxRef(txRef)) {
        return fail(res, 400, 'Provide a valid transaction reference.');
    }
    if (!chapaConfigured()) {
        return fail(res, 503, 'Online Chapa verification is not configured yet.');
    }
    const guardError = chapaSandboxGuardError();
    if (guardError) {
        return fail(res, 403, guardError);
    }
    try {
        const normalizedTxRef = txRef.trim();
        const [owned] = await db.execute(
            `SELECT i.id
             FROM agh_payment_intents i
             JOIN agh_bookings b ON b.id = i.booking_id
             LEFT JOIN agh_customer_bookings cb
               ON cb.booking_id = b.id AND cb.customer_id = ?
             WHERE i.tx_ref = ?
               AND (cb.customer_id IS NOT NULL
                    OR (LOWER(b.email) = ? AND NOT EXISTS (
                        SELECT 1 FROM agh_customer_bookings any_cb WHERE any_cb.booking_id = b.id
                    )))
             LIMIT 1`,
            [req.customerUser.id, normalizedTxRef, req.customerUser.email.toLowerCase()]
        );
        if (!owned.length) return fail(res, 404, 'Payment transaction not found in your account.');

        const result = await verifyAndFinalizeChapaIntent(normalizedTxRef, req.customerUser.email);
        if (!result.found) return fail(res, 404, 'Payment transaction not found.');
        if (result.gatewayError) return fail(res, 502, result.reason);
        if (result.mismatch || result.invalidTransaction) return fail(res, 409, result.reason);

        res.json({
            txRef: result.txRef,
            status: result.status,
            bookingReference: result.bookingReference,
            paymentStatus: result.paymentStatus,
            receiptNumber: result.receiptNumber,
            alreadyProcessed: Boolean(result.alreadyProcessed),
            amount: result.amount,
            currency: result.currency
        });
    } catch (error) {
        next(error);
    }
});

app.post('/api/payments/chapa/webhook', async (req, res, next) => {
    if (!chapaWebhookConfigured() || !chapaConfigured()) {
        return fail(res, 503, 'Chapa webhook processing is not configured.');
    }
    const guardError = chapaSandboxGuardError();
    if (guardError) {
        return fail(res, 403, guardError);
    }
    if (!verifyChapaWebhookSignature(req)) {
        return fail(res, 401, 'Invalid webhook signature.');
    }
    const rawTxRef = req.body && typeof req.body === 'object'
        ? (req.body.tx_ref || req.body.trx_ref ||
            (req.body.data && typeof req.body.data === 'object'
                ? (req.body.data.tx_ref || req.body.data.trx_ref || '')
                : ''))
        : '';
    if (!validTxRef(rawTxRef)) {
        return fail(res, 400, 'Invalid transaction reference in webhook payload.');
    }
    try {
        const result = await verifyAndFinalizeChapaIntent(rawTxRef, 'chapa-webhook');
        if (!result.found) return fail(res, 404, 'Payment intent not found.');
        if (result.gatewayError) return fail(res, 502, result.reason);
        if (result.mismatch || result.invalidTransaction) return fail(res, 409, result.reason);

        res.json({
            received: true,
            txRef: result.txRef,
            status: result.status,
            bookingReference: result.bookingReference,
            paymentStatus: result.paymentStatus,
            receiptNumber: result.receiptNumber,
            alreadyProcessed: Boolean(result.alreadyProcessed)
        });
    } catch (error) {
        next(error);
    }
});

app.post('/api/admin/login', async (req, res, next) => {
    if (!checkRateLimit(loginAttempts, req.ip)) {
        return fail(res, 429, 'Too many sign-in attempts. Try again later.');
    }

    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' ||
        !username.trim() || !password) {
        return fail(res, 401, 'Invalid administrator credentials.');
    }

    const safeCompare = (actual, expected) => {
        const actualBuffer = Buffer.from(actual);
        const expectedBuffer = Buffer.from(expected);
        return actualBuffer.length === expectedBuffer.length &&
            crypto.timingSafeEqual(actualBuffer, expectedBuffer);
    };

    let staffUser = null;
    if (adminConfigured() &&
        safeCompare(username, process.env.ADMIN_USERNAME) &&
        safeCompare(password, process.env.ADMIN_PASSWORD)) {
        staffUser = {
            id: null,
            username: process.env.ADMIN_USERNAME.trim(),
            fullName: 'Hotel Manager',
            role: 'manager',
            source: 'env'
        };
    } else {
        try {
            const [rows] = await db.execute(
                `SELECT id, username, full_name AS fullName, role,
                        password_hash AS passwordHash, is_active AS active
                 FROM agh_staff WHERE username = ? LIMIT 1`,
                [username.trim()]
            );
            const account = rows[0];
            if (account && Boolean(account.active) && staffRoles.includes(account.role) &&
                verifyPassword(password, account.passwordHash)) {
                staffUser = {
                    id: Number(account.id),
                    username: account.username,
                    fullName: account.fullName,
                    role: account.role,
                    source: 'staff'
                };
            }
        } catch (error) {
            if (!adminConfigured()) return fail(res, 503, 'Administrator credentials are not configured.');
            return next(error);
        }
    }

    if (!staffUser) {
        return fail(res, 401, 'Invalid administrator credentials.');
    }

    loginAttempts.delete(req.ip);
    pruneExpiredSessions(adminSessions);
    const sessionId = crypto.randomBytes(32).toString('hex');
    adminSessions.set(sessionId, {
        expiresAt: Date.now() + 8 * 60 * 60 * 1000,
        user: staffUser
    });
    res.cookie('agh_admin_session', sessionId, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        path: '/',
        maxAge: 8 * 60 * 60 * 1000
    });
    res.json({
        authenticated: true,
        user: {
            username: staffUser.username,
            fullName: staffUser.fullName,
            role: staffUser.role
        }
    });
});

app.post('/api/admin/logout', requireAdmin, (req, res) => {
    adminSessions.delete(readCookie(req, 'agh_admin_session'));
    res.clearCookie('agh_admin_session', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        path: '/'
    });
    res.json({ authenticated: false });
});

app.get('/api/admin/session', (req, res) => {
    const session = getSession(req);
    if (!session) return res.json({ authenticated: false });
    res.json({
        authenticated: true,
        user: {
            username: session.user.username,
            fullName: session.user.fullName,
            role: session.user.role
        }
    });
});

app.use('/api/admin', requireAdmin);

app.get('/api/admin/overview', async (req, res, next) => {
    const today = hotelToday();
    try {
        const [[roomStats]] = await db.execute(
            `SELECT COUNT(*) AS totalRooms,
                    COALESCE(SUM(housekeeping_status = 'clean' AND is_active = TRUE), 0) AS cleanRooms,
                    COALESCE(SUM(housekeeping_status = 'dirty' AND is_active = TRUE), 0) AS dirtyRooms,
                    COALESCE(SUM(housekeeping_status = 'inspecting' AND is_active = TRUE), 0) AS inspectingRooms,
                    COALESCE(SUM(housekeeping_status = 'maintenance' OR is_active = FALSE), 0) AS maintenanceRooms
             FROM agh_rooms`
        );
        const [[bookingStats]] = await db.execute(
            `SELECT COALESCE(SUM(status = 'pending'), 0) AS pendingBookings,
                    COALESCE(SUM(status = 'confirmed' AND check_in = ?), 0) AS todaysCheckIns,
                    COALESCE(SUM(status = 'checked_in' AND check_out = ?), 0) AS todaysCheckOuts,
                    COALESCE(SUM(status = 'checked_in'), 0) AS checkedInBookings
             FROM agh_bookings`,
            [today, today]
        );
        const [[orderStats]] = await db.execute(
            `SELECT COALESCE(SUM(status IN ('pending', 'accepted', 'preparing', 'ready')), 0) AS activeOrders
             FROM agh_restaurant_orders`
        );
        const [[reviewStats]] = await db.execute(
            `SELECT COALESCE(SUM(status = 'pending'), 0) AS pendingReviews
             FROM agh_reviews`
        );
        res.json({
            totalRooms: Number(roomStats.totalRooms),
            cleanRooms: Number(roomStats.cleanRooms),
            dirtyRooms: Number(roomStats.dirtyRooms),
            inspectingRooms: Number(roomStats.inspectingRooms),
            maintenanceRooms: Number(roomStats.maintenanceRooms),
            pendingBookings: Number(bookingStats.pendingBookings),
            todaysCheckIns: Number(bookingStats.todaysCheckIns),
            todaysCheckOuts: Number(bookingStats.todaysCheckOuts),
            checkedInBookings: Number(bookingStats.checkedInBookings),
            activeOrders: Number(orderStats.activeOrders),
            pendingReviews: Number(reviewStats.pendingReviews)
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/staff', requireRole('manager'), async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT id, username, full_name AS fullName, role, is_active AS active,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_staff ORDER BY role, full_name`
        );
        res.json(rows.map(row => ({
            ...row,
            id: Number(row.id),
            active: Boolean(row.active)
        })));
    } catch (error) {
        next(error);
    }
});

app.post('/api/admin/staff', requireRole('manager'), async (req, res, next) => {
    const { username, fullName, role, password } = req.body || {};
    if (!validUsername(username) || !stringValue(fullName, 2, 80) ||
        !staffRoles.includes(role) || typeof password !== 'string' ||
        password.length < 8 || password.length > 256) {
        return fail(res, 400, 'Provide a valid username, full name, role, and password (8+ characters).');
    }
    try {
        const [existing] = await db.execute(
            'SELECT id FROM agh_staff WHERE username = ? LIMIT 1',
            [username.trim()]
        );
        if (existing.length ||
            (adminConfigured() && username.trim() === process.env.ADMIN_USERNAME.trim())) {
            return fail(res, 409, 'A staff account with that username already exists.');
        }
        const [result] = await db.execute(
            `INSERT INTO agh_staff (username, full_name, role, password_hash)
             VALUES (?, ?, ?, ?)`,
            [username.trim(), fullName.trim(), role, hashPassword(password)]
        );
        res.status(201).json({ id: Number(result.insertId) });
    } catch (error) {
        if (isDuplicateEntryError(error)) {
            return fail(res, 409, 'A staff account with that username already exists.');
        }
        next(error);
    }
});

app.patch('/api/admin/staff/:id', requireRole('manager'), async (req, res, next) => {
    const id = Number(req.params.id);
    const { fullName, role, active, password } = req.body || {};
    if (!Number.isSafeInteger(id) || id < 1 || !stringValue(fullName, 2, 80) ||
        !staffRoles.includes(role) || typeof active !== 'boolean' ||
        (password !== undefined && password !== '' &&
            (typeof password !== 'string' || password.length < 8 || password.length > 256))) {
        return fail(res, 400, 'Provide valid staff details, role, active state, and optional password (8+ characters).');
    }
    if (req.staffUser.id === id && (!active || role !== 'manager')) {
        return fail(res, 409, 'You cannot deactivate or demote your own active manager account.');
    }
    try {
        const updateSql = password
            ? 'UPDATE agh_staff SET full_name = ?, role = ?, is_active = ?, password_hash = ? WHERE id = ?'
            : 'UPDATE agh_staff SET full_name = ?, role = ?, is_active = ? WHERE id = ?';
        const params = password
            ? [fullName.trim(), role, active, hashPassword(password), id]
            : [fullName.trim(), role, active, id];
        const [result] = await db.execute(updateSql, params);
        if (!await existsWhenUnchanged(result, 'SELECT id FROM agh_staff WHERE id = ?', [id])) {
            return fail(res, 404, 'Staff account not found.');
        }
        for (const [token, session] of adminSessions.entries()) {
            if (session.user.id === id && (!active || Boolean(password) || session.user.role !== role)) {
                adminSessions.delete(token);
            }
        }
        res.json({ saved: true });
    } catch (error) {
        next(error);
    }
});

function checkInventoryAgainstReservations(reservations, floorUnitsList) {
    const occupiedByFloor = new Map();
    reservations.forEach(reservation => {
        if (!occupiedByFloor.has(reservation.floor)) occupiedByFloor.set(reservation.floor, []);
        const start = reservation.checkIn < hotelToday()
            ? hotelToday()
            : reservation.checkIn;
        const events = occupiedByFloor.get(reservation.floor);
        events.push([start, Number(reservation.roomCount)]);
        events.push([reservation.checkOut, -Number(reservation.roomCount)]);
    });
    for (const row of floorUnitsList) {
        const events = (occupiedByFloor.get(row.floor) || [])
            .sort((first, second) => first[0].localeCompare(second[0]) || first[1] - second[1]);
        let occupied = 0;
        let maximum = 0;
        events.forEach(event => {
            occupied += event[1];
            maximum = Math.max(maximum, occupied);
        });
        if (row.units < maximum) {
            return `${row.floor} inventory cannot be lower than existing reservations.`;
        }
    }
    return null;
}

async function syncRoomInventoryForType(connection, roomType) {
    const [counts] = await connection.execute(
        `SELECT floor,
                SUM(CASE WHEN is_active = TRUE AND housekeeping_status <> 'maintenance' THEN 1 ELSE 0 END) AS units
         FROM agh_rooms
         WHERE room_type = ?
         GROUP BY floor`,
        [roomType]
    );
    const countByFloor = new Map(counts.map(row => [row.floor, Number(row.units)]));
    const floorUnitsList = floors.map(floor => ({
        floor,
        units: countByFloor.get(floor) || 0
    }));
    const [reservations] = await connection.execute(
        `SELECT assigned_floor AS floor, guests, check_in AS checkIn,
                check_out AS checkOut, room_count AS roomCount
         FROM agh_bookings
         WHERE room_type = ? AND status IN ('pending', 'confirmed', 'checked_in')
           AND check_out > ?`,
        [roomType, hotelToday()]
    );
    const conflict = checkInventoryAgainstReservations(reservations, floorUnitsList);
    if (conflict) return conflict;
    for (const row of floorUnitsList) {
        await connection.execute(
            `INSERT INTO agh_room_inventory (room_type, floor, total_units)
             VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE total_units = VALUES(total_units)`,
            [roomType, row.floor, row.units]
        );
    }
    return null;
}

app.get('/api/admin/rooms', requireRole('manager', 'reception'), async (req, res, next) => {
    try {
        const [rooms] = await db.execute(
            `SELECT room_type AS roomType, nightly_rate AS nightlyRate, capacity, is_active AS active
             FROM agh_room_types ORDER BY room_type`
        );
        const [inventory] = await db.execute(
            'SELECT room_type AS roomType, floor, total_units AS units FROM agh_room_inventory ORDER BY room_type, floor'
        );
        const byRoom = new Map();
        inventory.forEach(row => {
            if (!byRoom.has(row.roomType)) byRoom.set(row.roomType, []);
            byRoom.get(row.roomType).push({ floor: row.floor, units: Number(row.units) });
        });
        res.json(rooms.map(room => ({
            ...room,
            nightlyRate: Number(room.nightlyRate),
            capacity: Number(room.capacity),
            active: Boolean(room.active),
            inventory: byRoom.get(room.roomType) || []
        })));
    } catch (error) {
        next(error);
    }
});

app.put('/api/admin/rooms', requireRole('manager'), async (req, res, next) => {
    const { roomType, nightlyRate, capacity, active, inventory } = req.body || {};
    if (!roomTypes.includes(roomType) || !Number.isSafeInteger(nightlyRate) ||
        nightlyRate < 1 || nightlyRate > 10000000 ||
        !Number.isSafeInteger(capacity) || capacity < 1 || capacity > 10 ||
        typeof active !== 'boolean' || !Array.isArray(inventory) ||
        inventory.length !== floors.length ||
        new Set(inventory.map(row => row && row.floor)).size !== floors.length ||
        inventory.some(row => !row || !floors.includes(row.floor) ||
            !Number.isSafeInteger(row.units) || row.units < 0 || row.units > 300)) {
        return fail(res, 400, 'Provide a valid room type, rate, capacity, and inventory for each floor.');
    }
    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        await connection.execute(
            'SELECT room_type FROM agh_room_types WHERE room_type = ? FOR UPDATE',
            [roomType]
        );
        const [reservations] = await connection.execute(
            `SELECT assigned_floor AS floor, guests, check_in AS checkIn,
                    check_out AS checkOut, room_count AS roomCount
             FROM agh_bookings
             WHERE room_type = ? AND status IN ('pending', 'confirmed', 'checked_in')
               AND check_out > ?`,
            [roomType, hotelToday()]
        );
        if (reservations.some(reservation =>
            Number(reservation.guests) > capacity * Number(reservation.roomCount))) {
            await connection.rollback();
            return fail(res, 409, 'Room capacity cannot be lower than an existing reservation.');
        }
        const conflict = checkInventoryAgainstReservations(reservations, inventory);
        if (conflict) {
            await connection.rollback();
            return fail(res, 409, conflict);
        }
        await connection.execute(
            `INSERT INTO agh_room_types (room_type, nightly_rate, capacity, is_active)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE nightly_rate = VALUES(nightly_rate),
                 capacity = VALUES(capacity), is_active = VALUES(is_active)`,
            [roomType, nightlyRate, capacity, active]
        );
        for (const row of inventory) {
            await connection.execute(
                `INSERT INTO agh_room_inventory (room_type, floor, total_units)
                 VALUES (?, ?, ?)
                 ON DUPLICATE KEY UPDATE total_units = VALUES(total_units)`,
                [roomType, row.floor, row.units]
            );
        }
        await connection.commit();
        res.json({ saved: true });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.get('/api/admin/room-units', requireRole('manager', 'reception', 'housekeeping'), async (req, res, next) => {
    try {
        const [rooms] = await db.execute(
            `SELECT r.id, r.room_number AS roomNumber, r.room_type AS roomType, r.floor,
                    r.housekeeping_status AS housekeepingStatus, r.is_active AS active,
                    r.notes, r.assigned_to AS assignedTo,
                    DATE_FORMAT(r.updated_at, '%Y-%m-%d %H:%i:%s') AS updatedAt,
                    (SELECT b.booking_reference
                     FROM agh_booking_room_assignments a
                     JOIN agh_bookings b ON b.id = a.booking_id
                     WHERE a.room_id = r.id AND b.status = 'checked_in'
                     LIMIT 1) AS occupiedByReference,
                    (SELECT b.customer_name
                     FROM agh_booking_room_assignments a
                     JOIN agh_bookings b ON b.id = a.booking_id
                     WHERE a.room_id = r.id AND b.status = 'checked_in'
                     LIMIT 1) AS occupiedByGuest
             FROM agh_rooms r
             ORDER BY r.floor, r.room_number`
        );
        res.json(rooms.map(room => ({
            ...room,
            id: Number(room.id),
            active: Boolean(room.active)
        })));
    } catch (error) {
        next(error);
    }
});

app.post('/api/admin/room-units', requireRole('manager'), async (req, res, next) => {
    const {
        roomNumber,
        roomType,
        floor,
        housekeepingStatus = 'clean',
        active = true,
        notes = '',
        assignedTo = ''
    } = req.body || {};
    if (!validRoomNumber(roomNumber) || !roomTypes.includes(roomType) || !floors.includes(floor) ||
        !housekeepingStatuses.includes(housekeepingStatus) || typeof active !== 'boolean' ||
        typeof notes !== 'string' || notes.length > 500 ||
        typeof assignedTo !== 'string' || assignedTo.length > 80) {
        return fail(res, 400, 'Provide a valid room number, room type, floor, and housekeeping status.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [typeRows] = await connection.execute(
            'SELECT room_type FROM agh_room_types WHERE room_type = ? FOR UPDATE',
            [roomType]
        );
        if (!typeRows.length) {
            await connection.rollback();
            return fail(res, 409, 'Configure the nightly rate and capacity for this room type first.');
        }
        const [existing] = await connection.execute(
            'SELECT id FROM agh_rooms WHERE room_number = ? LIMIT 1',
            [roomNumber.trim().toUpperCase()]
        );
        if (existing.length) {
            await connection.rollback();
            return fail(res, 409, 'That room number already exists.');
        }
        const [insert] = await connection.execute(
            `INSERT INTO agh_rooms
                (room_number, room_type, floor, housekeeping_status, is_active, notes, assigned_to)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [roomNumber.trim().toUpperCase(), roomType, floor, housekeepingStatus,
                active, notes.trim(), assignedTo.trim()]
        );
        const conflict = await syncRoomInventoryForType(connection, roomType);
        if (conflict) {
            await connection.rollback();
            return fail(res, 409, conflict);
        }
        await connection.commit();
        res.status(201).json({ id: Number(insert.insertId) });
    } catch (error) {
        if (connection) await connection.rollback();
        if (isDuplicateEntryError(error)) {
            return fail(res, 409, 'That room number already exists.');
        }
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.put('/api/admin/room-units/:id', requireRole('manager'), async (req, res, next) => {
    const id = Number(req.params.id);
    const {
        roomNumber,
        roomType,
        floor,
        housekeepingStatus,
        active,
        notes = '',
        assignedTo = ''
    } = req.body || {};
    if (!Number.isSafeInteger(id) || id < 1 || !validRoomNumber(roomNumber) ||
        !roomTypes.includes(roomType) || !floors.includes(floor) ||
        !housekeepingStatuses.includes(housekeepingStatus) || typeof active !== 'boolean' ||
        typeof notes !== 'string' || notes.length > 500 ||
        typeof assignedTo !== 'string' || assignedTo.length > 80) {
        return fail(res, 400, 'Provide valid room unit details.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [existingRows] = await connection.execute(
            'SELECT id, room_type AS roomType, floor FROM agh_rooms WHERE id = ? FOR UPDATE',
            [id]
        );
        const current = existingRows[0];
        if (!current) {
            await connection.rollback();
            return fail(res, 404, 'Room not found.');
        }
        const [typeRows] = await connection.execute(
            'SELECT room_type FROM agh_room_types WHERE room_type = ? FOR UPDATE',
            [roomType]
        );
        if (!typeRows.length) {
            await connection.rollback();
            return fail(res, 409, 'Configure the nightly rate and capacity for this room type first.');
        }
        const normalizedNumber = roomNumber.trim().toUpperCase();
        const [duplicate] = await connection.execute(
            'SELECT id FROM agh_rooms WHERE room_number = ? AND id <> ? LIMIT 1',
            [normalizedNumber, id]
        );
        if (duplicate.length) {
            await connection.rollback();
            return fail(res, 409, 'Another room already uses that room number.');
        }
        const [occupiedRows] = await connection.execute(
            `SELECT b.booking_reference AS bookingReference
             FROM agh_booking_room_assignments a
             JOIN agh_bookings b ON b.id = a.booking_id
             WHERE a.room_id = ? AND b.status = 'checked_in'
             LIMIT 1`,
            [id]
        );
        if (occupiedRows.length &&
            (!active || housekeepingStatus === 'maintenance' ||
                current.roomType !== roomType || current.floor !== floor)) {
            await connection.rollback();
            return fail(res, 409, `Room ${normalizedNumber} is currently occupied by ${occupiedRows[0].bookingReference}.`);
        }

        await connection.execute(
            `UPDATE agh_rooms
             SET room_number = ?, room_type = ?, floor = ?, housekeeping_status = ?,
                 is_active = ?, notes = ?, assigned_to = ?
             WHERE id = ?`,
            [normalizedNumber, roomType, floor, housekeepingStatus,
                active, notes.trim(), assignedTo.trim(), id]
        );
        await connection.execute(
            'UPDATE agh_booking_room_assignments SET room_number = ? WHERE room_id = ?',
            [normalizedNumber, id]
        );

        const typesToSync = current.roomType === roomType
            ? [roomType]
            : [current.roomType, roomType];
        for (const typeName of typesToSync) {
            const conflict = await syncRoomInventoryForType(connection, typeName);
            if (conflict) {
                await connection.rollback();
                return fail(res, 409, conflict);
            }
        }
        await connection.commit();
        res.json({ saved: true });
    } catch (error) {
        if (connection) await connection.rollback();
        if (isDuplicateEntryError(error)) {
            return fail(res, 409, 'Another room already uses that room number.');
        }
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

function defaultHousekeepingChecklist(taskType) {
    const labelsByType = {
        checkout_clean: [
            'Strip and replace bed linens',
            'Sanitize bathroom and fixtures',
            'Vacuum and mop floors',
            'Restock towels and toiletries',
            'Final room and minibar check'
        ],
        stayover_clean: [
            'Make beds and tidy room',
            'Refresh bathroom and towels',
            'Empty bins and wipe surfaces'
        ],
        deep_clean: [
            'Deep scrub bathroom and tiles',
            'Clean windows, curtains, and vents',
            'Sanitize furniture and upholstery',
            'Restock and inspect room appliances'
        ],
        inspection: [
            'Verify cleanliness and room freshness',
            'Confirm linens and amenities are complete',
            'Check lighting, plumbing, and AC'
        ]
    };
    const items = labelsByType[taskType] || labelsByType.checkout_clean;
    return items.map((label, index) => ({
        key: `item_${index + 1}`,
        label,
        done: false
    }));
}

function parseChecklistJson(rawValue, fallbackType = 'checkout_clean') {
    try {
        const parsed = JSON.parse(rawValue);
        if (Array.isArray(parsed)) {
            return parsed
                .filter(entry => entry && typeof entry.label === 'string' && entry.label.trim())
                .slice(0, 15)
                .map((entry, index) => ({
                    key: typeof entry.key === 'string' && entry.key.trim() ? entry.key.trim().slice(0, 32) : `item_${index + 1}`,
                    label: entry.label.trim().slice(0, 100),
                    done: Boolean(entry.done)
                }));
        }
    } catch (error) {
        // Fall through to default checklist template.
    }
    return defaultHousekeepingChecklist(fallbackType);
}

function normalizeChecklistInput(input, fallbackType) {
    if (input === undefined) return { valid: true, items: null };
    if (!Array.isArray(input) || input.length > 15) return { valid: false };
    const normalized = [];
    for (let i = 0; i < input.length; i++) {
        const entry = input[i];
        if (!entry || typeof entry.label !== 'string' ||
            entry.label.trim().length < 2 || entry.label.trim().length > 100 ||
            typeof entry.done !== 'boolean') {
            return { valid: false };
        }
        normalized.push({
            key: typeof entry.key === 'string' && entry.key.trim() ? entry.key.trim().slice(0, 32) : `item_${i + 1}`,
            label: entry.label.trim(),
            done: entry.done
        });
    }
    if (!normalized.length) return { valid: true, items: defaultHousekeepingChecklist(fallbackType) };
    return { valid: true, items: normalized };
}

async function recordHousekeepingLog(executor, { roomId, taskId = null, previousStatus = '', nextStatus, changedBy = '', notes = '' }) {
    await executor.execute(
        `INSERT INTO agh_housekeeping_logs (room_id, task_id, previous_status, next_status, changed_by, notes)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [roomId, taskId, String(previousStatus || '').slice(0, 20), nextStatus, String(changedBy || '').slice(0, 100), String(notes || '').slice(0, 500)]
    );
}

async function createCheckoutCleaningTasks(connection, roomIds, bookingId, actorUsername, noteText) {
    if (!roomIds.length) return;
    const checklist = JSON.stringify(defaultHousekeepingChecklist('checkout_clean'));
    const today = hotelToday();
    for (const roomId of roomIds) {
        const [existing] = await connection.execute(
            `SELECT id FROM agh_housekeeping_tasks
             WHERE room_id = ? AND booking_id = ? AND status IN ('pending', 'in_progress', 'awaiting_inspection')
             LIMIT 1`,
            [roomId, bookingId]
        );
        let taskId = existing[0] ? Number(existing[0].id) : null;
        if (!taskId) {
            const [inserted] = await connection.execute(
                `INSERT INTO agh_housekeeping_tasks
                    (room_id, booking_id, task_type, priority, status, assigned_staff_id, assigned_name,
                     checklist_json, notes, due_date, created_by)
                 VALUES (?, ?, 'checkout_clean', 'high', 'pending', NULL, '', ?, ?, ?, ?)`,
                [roomId, bookingId, checklist, String(noteText || 'Turnover cleaning required').slice(0, 500), today, String(actorUsername || '').slice(0, 100)]
            );
            taskId = Number(inserted.insertId);
        }
        await recordHousekeepingLog(connection, {
            roomId,
            taskId,
            previousStatus: '',
            nextStatus: 'dirty',
            changedBy: actorUsername,
            notes: noteText || 'Marked dirty after stay'
        });
    }
}

app.patch('/api/admin/housekeeping/:id', requireRole('manager', 'housekeeping', 'reception'), async (req, res, next) => {
    const id = Number(req.params.id);
    const { housekeepingStatus, notes, assignedTo } = req.body || {};
    if (!Number.isSafeInteger(id) || id < 1 || !housekeepingStatuses.includes(housekeepingStatus) ||
        (notes !== undefined && (typeof notes !== 'string' || notes.length > 500)) ||
        (assignedTo !== undefined && (typeof assignedTo !== 'string' || assignedTo.length > 80))) {
        return fail(res, 400, 'Provide a valid housekeeping status and optional notes.');
    }
    if (req.staffUser.role === 'reception' && housekeepingStatus === 'maintenance') {
        return fail(res, 403, 'Only managers or housekeeping staff can place a room into maintenance.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [rooms] = await connection.execute(
            `SELECT id, room_number AS roomNumber, room_type AS roomType,
                    housekeeping_status AS housekeepingStatus, notes, assigned_to AS assignedTo
             FROM agh_rooms WHERE id = ? FOR UPDATE`,
            [id]
        );
        const room = rooms[0];
        if (!room) {
            await connection.rollback();
            return fail(res, 404, 'Room not found.');
        }
        if (housekeepingStatus === 'maintenance') {
            const [occupied] = await connection.execute(
                `SELECT b.booking_reference AS bookingReference
                 FROM agh_booking_room_assignments a
                 JOIN agh_bookings b ON b.id = a.booking_id
                 WHERE a.room_id = ? AND b.status = 'checked_in'
                 LIMIT 1`,
                [id]
            );
            if (occupied.length) {
                await connection.rollback();
                return fail(res, 409, `Room ${room.roomNumber} is currently occupied by ${occupied[0].bookingReference}.`);
            }
        }
        if (room.housekeepingStatus === 'maintenance' && housekeepingStatus !== 'maintenance') {
            const [blockingTickets] = await connection.execute(
                `SELECT ticket_number AS ticketNumber
                 FROM agh_maintenance_tickets
                 WHERE room_id = ? AND takes_room_offline = TRUE
                   AND status IN ('open', 'assigned', 'in_progress', 'awaiting_parts')
                 LIMIT 1`,
                [id]
            );
            if (blockingTickets.length) {
                await connection.rollback();
                return fail(res, 409, `Resolve or cancel active maintenance ticket ${blockingTickets[0].ticketNumber} before returning room ${room.roomNumber} to housekeeping service.`);
            }
        }
        const nextNotes = notes !== undefined ? notes.trim() : room.notes;
        const nextAssignedTo = assignedTo !== undefined ? assignedTo.trim() : room.assignedTo;
        await connection.execute(
            `UPDATE agh_rooms SET housekeeping_status = ?, notes = ?, assigned_to = ? WHERE id = ?`,
            [housekeepingStatus, nextNotes, nextAssignedTo, id]
        );
        const conflict = await syncRoomInventoryForType(connection, room.roomType);
        if (conflict) {
            await connection.rollback();
            return fail(res, 409, conflict);
        }
        if (housekeepingStatus === 'clean') {
            await connection.execute(
                `UPDATE agh_housekeeping_tasks
                 SET status = 'completed', completed_at = COALESCE(completed_at, UTC_TIMESTAMP()), inspected_by = ?
                 WHERE room_id = ? AND status IN ('pending', 'in_progress', 'awaiting_inspection')`,
                [req.staffUser.username, id]
            );
        }
        await recordHousekeepingLog(connection, {
            roomId: id,
            previousStatus: room.housekeepingStatus || '',
            nextStatus: housekeepingStatus,
            changedBy: req.staffUser.username,
            notes: nextNotes
        });
        await connection.commit();
        res.json({ saved: true });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.get('/api/admin/housekeeping/staff', requireRole('manager', 'housekeeping', 'reception'), async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT id, username, full_name AS fullName, role
             FROM agh_staff
             WHERE is_active = TRUE
             ORDER BY (role = 'housekeeping') DESC, full_name ASC`
        );
        res.json(rows.map(row => ({ ...row, id: Number(row.id) })));
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/housekeeping/tasks', requireRole('manager', 'housekeeping', 'reception'), async (req, res, next) => {
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const priorityFilter = typeof req.query.priority === 'string' ? req.query.priority.trim() : '';
    const floorFilter = typeof req.query.floor === 'string' ? req.query.floor.trim() : '';
    if ((statusFilter && !housekeepingTaskStatuses.includes(statusFilter)) ||
        (priorityFilter && !housekeepingTaskPriorities.includes(priorityFilter)) ||
        (floorFilter && !floors.includes(floorFilter))) {
        return fail(res, 400, 'Choose valid housekeeping task filters.');
    }
    try {
        const conditions = [];
        const params = [];
        if (statusFilter) {
            conditions.push('t.status = ?');
            params.push(statusFilter);
        }
        if (priorityFilter) {
            conditions.push('t.priority = ?');
            params.push(priorityFilter);
        }
        if (floorFilter) {
            conditions.push('r.floor = ?');
            params.push(floorFilter);
        }
        const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const [rows] = await db.execute(
            `SELECT t.id, t.room_id AS roomId, t.booking_id AS bookingId,
                    t.task_type AS taskType, t.priority, t.status,
                    t.assigned_staff_id AS assignedStaffId, t.assigned_name AS assignedName,
                    t.checklist_json AS checklistJson, t.notes, t.due_date AS dueDate,
                    DATE_FORMAT(t.started_at, '%Y-%m-%d %H:%i:%s') AS startedAt,
                    DATE_FORMAT(t.completed_at, '%Y-%m-%d %H:%i:%s') AS completedAt,
                    t.inspected_by AS inspectedBy, t.created_by AS createdBy,
                    DATE_FORMAT(t.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
                    r.room_number AS roomNumber, r.room_type AS roomType, r.floor,
                    r.housekeeping_status AS roomHousekeepingStatus,
                    b.booking_reference AS bookingReference
             FROM agh_housekeeping_tasks t
             JOIN agh_rooms r ON r.id = t.room_id
             LEFT JOIN agh_bookings b ON b.id = t.booking_id
             ${whereClause}
             ORDER BY FIELD(t.status, 'pending', 'in_progress', 'awaiting_inspection', 'completed', 'cancelled'),
                      FIELD(t.priority, 'urgent', 'high', 'normal', 'low'),
                      t.id DESC
             LIMIT 200`,
            params
        );
        res.json(rows.map(row => ({
            id: Number(row.id),
            roomId: Number(row.roomId),
            bookingId: row.bookingId ? Number(row.bookingId) : null,
            bookingReference: row.bookingReference || null,
            roomNumber: row.roomNumber,
            roomType: row.roomType,
            floor: row.floor,
            roomHousekeepingStatus: row.roomHousekeepingStatus,
            taskType: row.taskType,
            priority: row.priority,
            status: row.status,
            assignedStaffId: row.assignedStaffId ? Number(row.assignedStaffId) : null,
            assignedName: row.assignedName || '',
            checklist: parseChecklistJson(row.checklistJson, row.taskType),
            notes: row.notes || '',
            dueDate: row.dueDate || null,
            startedAt: row.startedAt || null,
            completedAt: row.completedAt || null,
            inspectedBy: row.inspectedBy || '',
            createdBy: row.createdBy || '',
            createdAt: row.createdAt
        })));
    } catch (error) {
        next(error);
    }
});

app.post('/api/admin/housekeeping/tasks', requireRole('manager', 'housekeeping', 'reception'), async (req, res, next) => {
    const {
        roomId,
        taskType = 'stayover_clean',
        priority = 'normal',
        assignedStaffId = null,
        assignedName = '',
        dueDate = hotelToday(),
        notes = '',
        checklist
    } = req.body || {};
    const parsedRoomId = Number(roomId);
    const parsedStaffId = assignedStaffId === null || assignedStaffId === '' || assignedStaffId === undefined
        ? null
        : Number(assignedStaffId);
    const checklistResult = normalizeChecklistInput(checklist, taskType);
    if (!Number.isSafeInteger(parsedRoomId) || parsedRoomId < 1 ||
        !housekeepingTaskTypes.includes(taskType) ||
        !housekeepingTaskPriorities.includes(priority) ||
        (parsedStaffId !== null && (!Number.isSafeInteger(parsedStaffId) || parsedStaffId < 1)) ||
        typeof assignedName !== 'string' || assignedName.length > 80 ||
        (dueDate !== null && dueDate !== '' && !validDate(dueDate)) ||
        typeof notes !== 'string' || notes.length > 500 ||
        !checklistResult.valid) {
        return fail(res, 400, 'Provide valid housekeeping task details.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [rooms] = await connection.execute(
            'SELECT id, room_number AS roomNumber, housekeeping_status AS housekeepingStatus FROM agh_rooms WHERE id = ? FOR UPDATE',
            [parsedRoomId]
        );
        const room = rooms[0];
        if (!room) {
            await connection.rollback();
            return fail(res, 404, 'Room not found.');
        }

        let resolvedStaffName = assignedName.trim();
        if (parsedStaffId !== null) {
            const [staffRows] = await connection.execute(
                'SELECT id, full_name AS fullName, is_active AS active FROM agh_staff WHERE id = ? LIMIT 1',
                [parsedStaffId]
            );
            const staffMember = staffRows[0];
            if (!staffMember || !Boolean(staffMember.active)) {
                await connection.rollback();
                return fail(res, 404, 'Assigned staff member was not found or is inactive.');
            }
            if (!resolvedStaffName) resolvedStaffName = staffMember.fullName;
        }

        const finalChecklist = checklistResult.items || defaultHousekeepingChecklist(taskType);
        const [insert] = await connection.execute(
            `INSERT INTO agh_housekeeping_tasks
                (room_id, booking_id, task_type, priority, status, assigned_staff_id, assigned_name,
                 checklist_json, notes, due_date, created_by)
             VALUES (?, NULL, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
            [
                parsedRoomId,
                taskType,
                priority,
                parsedStaffId,
                resolvedStaffName,
                JSON.stringify(finalChecklist),
                notes.trim(),
                dueDate || null,
                req.staffUser.username
            ]
        );
        if (resolvedStaffName) {
            await connection.execute(
                'UPDATE agh_rooms SET assigned_to = ? WHERE id = ?',
                [resolvedStaffName, parsedRoomId]
            );
        }
        await recordAuditLog(
            connection,
            req.staffUser,
            'housekeeping_task_created',
            'room',
            room.roomNumber,
            `${taskType} (${priority})`
        );
        await connection.commit();
        res.status(201).json({ id: Number(insert.insertId) });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.patch('/api/admin/housekeeping/tasks/:id', requireRole('manager', 'housekeeping', 'reception'), async (req, res, next) => {
    const id = Number(req.params.id);
    const { status, priority, assignedStaffId, assignedName, checklist, notes } = req.body || {};
    const parsedStaffId = assignedStaffId === undefined
        ? undefined
        : (assignedStaffId === null || assignedStaffId === '' ? null : Number(assignedStaffId));
    if (!Number.isSafeInteger(id) || id < 1 ||
        (status !== undefined && !housekeepingTaskStatuses.includes(status)) ||
        (priority !== undefined && !housekeepingTaskPriorities.includes(priority)) ||
        (parsedStaffId !== undefined && parsedStaffId !== null && (!Number.isSafeInteger(parsedStaffId) || parsedStaffId < 1)) ||
        (assignedName !== undefined && (typeof assignedName !== 'string' || assignedName.length > 80)) ||
        (notes !== undefined && (typeof notes !== 'string' || notes.length > 500))) {
        return fail(res, 400, 'Provide valid housekeeping task updates.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [taskRows] = await connection.execute(
            `SELECT id, room_id AS roomId, task_type AS taskType, priority, status,
                    assigned_staff_id AS assignedStaffId, assigned_name AS assignedName,
                    checklist_json AS checklistJson, notes, started_at AS startedAt
             FROM agh_housekeeping_tasks WHERE id = ? FOR UPDATE`,
            [id]
        );
        const task = taskRows[0];
        if (!task) {
            await connection.rollback();
            return fail(res, 404, 'Housekeeping task not found.');
        }

        const [roomRows] = await connection.execute(
            `SELECT id, room_number AS roomNumber, room_type AS roomType,
                    housekeeping_status AS housekeepingStatus, is_active AS active
             FROM agh_rooms WHERE id = ? FOR UPDATE`,
            [task.roomId]
        );
        const room = roomRows[0];
        if (!room) {
            await connection.rollback();
            return fail(res, 404, 'Room not found.');
        }

        const nextStatus = status !== undefined ? status : task.status;
        const allowedTaskTransitions = {
            pending: ['pending', 'in_progress', 'awaiting_inspection', 'completed', 'cancelled'],
            in_progress: ['in_progress', 'awaiting_inspection', 'completed', 'cancelled'],
            awaiting_inspection: ['awaiting_inspection', 'in_progress', 'completed', 'cancelled'],
            completed: ['completed'],
            cancelled: ['cancelled']
        };
        if (!allowedTaskTransitions[task.status] || !allowedTaskTransitions[task.status].includes(nextStatus)) {
            await connection.rollback();
            return fail(res, 409, `Housekeeping task cannot move from ${task.status} to ${nextStatus}.`);
        }
        if (nextStatus === 'completed' && req.staffUser.role === 'reception') {
            await connection.rollback();
            return fail(res, 403, 'Only managers or housekeeping supervisors can approve completed inspections.');
        }

        const checklistResult = normalizeChecklistInput(checklist, task.taskType);
        if (!checklistResult.valid) {
            await connection.rollback();
            return fail(res, 400, 'Provide a valid checklist array.');
        }
        const nextChecklist = checklistResult.items || parseChecklistJson(task.checklistJson, task.taskType);
        if (nextStatus === 'completed' && nextChecklist.length > 0 && nextChecklist.some(item => !item.done)) {
            await connection.rollback();
            return fail(res, 409, 'Complete all checklist items before approving room inspection.');
        }

        let nextStaffId = parsedStaffId !== undefined ? parsedStaffId : (task.assignedStaffId ? Number(task.assignedStaffId) : null);
        let nextStaffName = assignedName !== undefined ? assignedName.trim() : task.assignedName;
        if (parsedStaffId !== undefined && parsedStaffId !== null) {
            const [staffRows] = await connection.execute(
                'SELECT id, full_name AS fullName, is_active AS active FROM agh_staff WHERE id = ? LIMIT 1',
                [parsedStaffId]
            );
            const staffMember = staffRows[0];
            if (!staffMember || !Boolean(staffMember.active)) {
                await connection.rollback();
                return fail(res, 404, 'Assigned staff member was not found or is inactive.');
            }
            if (assignedName === undefined || !assignedName.trim()) {
                nextStaffName = staffMember.fullName;
            }
        } else if (parsedStaffId === null && assignedName === undefined) {
            nextStaffName = '';
        }

        const nextPriority = priority !== undefined ? priority : task.priority;
        const nextNotes = notes !== undefined ? notes.trim() : task.notes;
        const markStarted = nextStatus === 'in_progress' || nextStatus === 'awaiting_inspection' || nextStatus === 'completed';
        const markCompleted = nextStatus === 'completed';

        await connection.execute(
            `UPDATE agh_housekeeping_tasks
             SET status = ?, priority = ?, assigned_staff_id = ?, assigned_name = ?,
                 checklist_json = ?, notes = ?,
                 started_at = IF(? AND started_at IS NULL, UTC_TIMESTAMP(), started_at),
                 completed_at = IF(?, COALESCE(completed_at, UTC_TIMESTAMP()), completed_at),
                 inspected_by = IF(?, ?, inspected_by)
             WHERE id = ?`,
            [
                nextStatus,
                nextPriority,
                nextStaffId,
                nextStaffName,
                JSON.stringify(nextChecklist),
                nextNotes,
                markStarted ? 1 : 0,
                markCompleted ? 1 : 0,
                markCompleted ? 1 : 0,
                req.staffUser.username,
                id
            ]
        );

        let nextRoomStatus = null;
        if (nextStatus === 'awaiting_inspection' && room.housekeepingStatus !== 'maintenance') {
            nextRoomStatus = 'inspecting';
        } else if (nextStatus === 'completed' && room.housekeepingStatus !== 'maintenance') {
            nextRoomStatus = 'clean';
        }

        if (nextRoomStatus) {
            await connection.execute(
                'UPDATE agh_rooms SET housekeeping_status = ?, assigned_to = ? WHERE id = ?',
                [nextRoomStatus, nextStaffName || '', room.id]
            );
            const conflict = await syncRoomInventoryForType(connection, room.roomType);
            if (conflict) {
                await connection.rollback();
                return fail(res, 409, conflict);
            }
            if (nextRoomStatus !== room.housekeepingStatus) {
                await recordHousekeepingLog(connection, {
                    roomId: room.id,
                    taskId: id,
                    previousStatus: room.housekeepingStatus,
                    nextStatus: nextRoomStatus,
                    changedBy: req.staffUser.username,
                    notes: nextNotes || `${task.taskType} (${nextStatus})`
                });
            }
        }

        if (markCompleted) {
            await recordAuditLog(
                connection,
                req.staffUser,
                'housekeeping_inspection_approved',
                'room',
                room.roomNumber,
                `Task #${id} (${task.taskType}) completed`
            );
        }

        await connection.commit();
        res.json({
            saved: true,
            status: nextStatus,
            roomHousekeepingStatus: nextRoomStatus || room.housekeepingStatus
        });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.get('/api/admin/housekeeping/logs', requireRole('manager', 'housekeeping', 'reception'), async (req, res, next) => {
    const roomIdParam = req.query.roomId ? Number(req.query.roomId) : null;
    if (req.query.roomId !== undefined && (!Number.isSafeInteger(roomIdParam) || roomIdParam < 1)) {
        return fail(res, 400, 'Choose a valid room ID.');
    }
    try {
        const whereClause = roomIdParam ? 'WHERE l.room_id = ?' : '';
        const params = roomIdParam ? [roomIdParam] : [];
        const [rows] = await db.execute(
            `SELECT l.id, l.room_id AS roomId, l.task_id AS taskId,
                    l.previous_status AS previousStatus, l.next_status AS nextStatus,
                    l.changed_by AS changedBy, l.notes,
                    DATE_FORMAT(l.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
                    r.room_number AS roomNumber, r.room_type AS roomType, r.floor
             FROM agh_housekeeping_logs l
             JOIN agh_rooms r ON r.id = l.room_id
             ${whereClause}
             ORDER BY l.id DESC
             LIMIT 100`,
            params
        );
        res.json(rows.map(row => ({
            ...row,
            id: Number(row.id),
            roomId: Number(row.roomId),
            taskId: row.taskId ? Number(row.taskId) : null
        })));
    } catch (error) {
        next(error);
    }
});

function addDaysToIsoDate(isoDate, days) {
    const ms = Date.parse(`${isoDate}T00:00:00Z`) + days * 86400000;
    return new Date(ms).toISOString().slice(0, 10);
}

async function recordMaintenanceLog(executor, {
    ticketId,
    roomId = null,
    equipmentId = null,
    previousStatus = '',
    nextStatus,
    actionType,
    changedBy = '',
    notes = ''
}) {
    await executor.execute(
        `INSERT INTO agh_maintenance_logs
            (ticket_id, room_id, equipment_id, previous_status, next_status, action_type, changed_by, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            ticketId,
            roomId,
            equipmentId,
            String(previousStatus || '').slice(0, 30),
            String(nextStatus).slice(0, 30),
            String(actionType).slice(0, 40),
            String(changedBy || '').slice(0, 100),
            String(notes || '').slice(0, 500)
        ]
    );
}

async function placeRoomInMaintenanceOffline(connection, roomId, ticketNumber, staffUser, noteText) {
    const [rooms] = await connection.execute(
        `SELECT id, room_number AS roomNumber, room_type AS roomType, housekeeping_status AS housekeepingStatus
         FROM agh_rooms WHERE id = ? FOR UPDATE`,
        [roomId]
    );
    const room = rooms[0];
    if (!room) return { errorStatus: 404, error: 'Room not found.' };

    const [occupied] = await connection.execute(
        `SELECT b.booking_reference AS bookingReference
         FROM agh_booking_room_assignments a
         JOIN agh_bookings b ON b.id = a.booking_id
         WHERE a.room_id = ? AND b.status = 'checked_in'
         LIMIT 1`,
        [roomId]
    );
    if (occupied.length) {
        return {
            errorStatus: 409,
            error: `Room ${room.roomNumber} is currently occupied by ${occupied[0].bookingReference}. Transfer the guest before placing it into maintenance.`
        };
    }

    if (room.housekeepingStatus !== 'maintenance') {
        await connection.execute(
            "UPDATE agh_rooms SET housekeeping_status = 'maintenance' WHERE id = ?",
            [roomId]
        );
        const conflict = await syncRoomInventoryForType(connection, room.roomType);
        if (conflict) {
            return { errorStatus: 409, error: conflict };
        }
        await recordHousekeepingLog(connection, {
            roomId,
            previousStatus: room.housekeepingStatus,
            nextStatus: 'maintenance',
            changedBy: staffUser.username,
            notes: `Maintenance ticket ${ticketNumber}${noteText ? ` · ${noteText}` : ''}`
        });
        await recordAuditLog(connection, staffUser, 'room_placed_maintenance', 'room', room.roomNumber, ticketNumber);
    }
    return { room };
}

async function releaseRoomFromMaintenanceToHousekeeping(connection, roomId, ticketId, ticketNumber, staffUser) {
    const [otherBlocking] = await connection.execute(
        `SELECT id FROM agh_maintenance_tickets
         WHERE room_id = ? AND id <> ? AND takes_room_offline = TRUE
           AND status IN ('open', 'assigned', 'in_progress', 'awaiting_parts')
         LIMIT 1`,
        [roomId, ticketId]
    );
    if (otherBlocking.length) return false;

    const [rooms] = await connection.execute(
        `SELECT id, room_number AS roomNumber, room_type AS roomType, housekeeping_status AS housekeepingStatus
         FROM agh_rooms WHERE id = ? FOR UPDATE`,
        [roomId]
    );
    const room = rooms[0];
    if (!room || room.housekeepingStatus !== 'maintenance') return false;

    await connection.execute(
        "UPDATE agh_rooms SET housekeeping_status = 'dirty' WHERE id = ?",
        [roomId]
    );
    await syncRoomInventoryForType(connection, room.roomType);

    const [openHkTasks] = await connection.execute(
        `SELECT id FROM agh_housekeeping_tasks
         WHERE room_id = ? AND status IN ('pending', 'in_progress', 'awaiting_inspection')
         LIMIT 1`,
        [roomId]
    );
    let hkTaskId = openHkTasks[0] ? Number(openHkTasks[0].id) : null;
    if (!hkTaskId) {
        const [insertedTask] = await connection.execute(
            `INSERT INTO agh_housekeeping_tasks
                (room_id, booking_id, task_type, priority, status, assigned_staff_id, assigned_name,
                 checklist_json, notes, due_date, created_by)
             VALUES (?, NULL, 'deep_clean', 'high', 'pending', NULL, '', ?, ?, ?, ?)`,
            [
                roomId,
                JSON.stringify(defaultHousekeepingChecklist('deep_clean')),
                `Post-maintenance cleaning required (${ticketNumber})`,
                hotelToday(),
                staffUser.username
            ]
        );
        hkTaskId = Number(insertedTask.insertId);
    }

    await recordHousekeepingLog(connection, {
        roomId,
        taskId: hkTaskId,
        previousStatus: 'maintenance',
        nextStatus: 'dirty',
        changedBy: staffUser.username,
        notes: `Maintenance ${ticketNumber} completed; housekeeping cleaning required before check-in`
    });
    await recordAuditLog(connection, staffUser, 'room_restored_to_housekeeping', 'room', room.roomNumber, ticketNumber);
    return true;
}

app.get('/api/admin/maintenance/technicians', requireRole('manager', 'maintenance', 'housekeeping', 'reception'), async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT id, username, full_name AS fullName, role
             FROM agh_staff
             WHERE is_active = TRUE
             ORDER BY (role = 'maintenance') DESC, (role = 'housekeeping') DESC, full_name ASC`
        );
        res.json(rows.map(row => ({ ...row, id: Number(row.id) })));
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/maintenance/rooms', requireRole('manager', 'maintenance', 'housekeeping', 'reception'), async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT id, room_number AS roomNumber, room_type AS roomType, floor,
                    housekeeping_status AS housekeepingStatus, is_active AS active
             FROM agh_rooms
             ORDER BY floor, room_number`
        );
        res.json(rows.map(row => ({
            ...row,
            id: Number(row.id),
            active: Boolean(row.active)
        })));
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/maintenance/equipment', requireRole('manager', 'maintenance', 'housekeeping'), async (req, res, next) => {
    try {
        const today = hotelToday();
        const soonLimit = addDaysToIsoDate(today, 7);
        const [rows] = await db.execute(
            `SELECT e.id, e.asset_code AS assetCode, e.name, e.category, e.room_id AS roomId,
                    e.location_label AS locationLabel, e.serial_number AS serialNumber, e.status,
                    e.warranty_until AS warrantyUntil, e.last_service_date AS lastServiceDate,
                    e.next_service_date AS nextServiceDate, e.service_interval_days AS serviceIntervalDays,
                    e.notes, DATE_FORMAT(e.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
                    r.room_number AS roomNumber, r.floor AS roomFloor
             FROM agh_equipment_assets e
             LEFT JOIN agh_rooms r ON r.id = e.room_id
             ORDER BY (e.next_service_date IS NULL) ASC, e.next_service_date ASC, e.name ASC`
        );
        res.json(rows.map(row => ({
            ...row,
            id: Number(row.id),
            roomId: row.roomId ? Number(row.roomId) : null,
            serviceIntervalDays: row.serviceIntervalDays ? Number(row.serviceIntervalDays) : null,
            overdue: Boolean(row.nextServiceDate && row.status !== 'retired' && row.nextServiceDate < today),
            dueSoon: Boolean(row.nextServiceDate && row.status !== 'retired' && row.nextServiceDate >= today && row.nextServiceDate <= soonLimit)
        })));
    } catch (error) {
        next(error);
    }
});

app.post('/api/admin/maintenance/equipment', requireRole('manager', 'maintenance'), async (req, res, next) => {
    const {
        assetCode,
        name,
        category,
        roomId = null,
        locationLabel = '',
        serialNumber = '',
        status = 'operational',
        warrantyUntil = null,
        lastServiceDate = null,
        nextServiceDate = null,
        serviceIntervalDays = null,
        notes = ''
    } = req.body || {};
    const parsedRoomId = roomId === null || roomId === '' || roomId === undefined ? null : Number(roomId);
    const parsedInterval = serviceIntervalDays === null || serviceIntervalDays === '' || serviceIntervalDays === undefined
        ? null
        : Number(serviceIntervalDays);
    if (!validRoomNumber(assetCode) || !stringValue(name, 2, 120) ||
        !equipmentCategories.includes(category) || !equipmentStatuses.includes(status) ||
        (parsedRoomId !== null && (!Number.isSafeInteger(parsedRoomId) || parsedRoomId < 1)) ||
        typeof locationLabel !== 'string' || locationLabel.length > 100 ||
        typeof serialNumber !== 'string' || serialNumber.length > 80 ||
        (warrantyUntil !== null && warrantyUntil !== '' && !validDate(warrantyUntil)) ||
        (lastServiceDate !== null && lastServiceDate !== '' && !validDate(lastServiceDate)) ||
        (nextServiceDate !== null && nextServiceDate !== '' && !validDate(nextServiceDate)) ||
        (parsedInterval !== null && (!Number.isSafeInteger(parsedInterval) || parsedInterval < 1 || parsedInterval > 3650)) ||
        typeof notes !== 'string' || notes.length > 500) {
        return fail(res, 400, 'Provide valid equipment details, category, status, and optional service dates.');
    }

    const normalizedCode = assetCode.trim().toUpperCase();
    try {
        if (parsedRoomId !== null) {
            const [rooms] = await db.execute('SELECT id FROM agh_rooms WHERE id = ? LIMIT 1', [parsedRoomId]);
            if (!rooms.length) return fail(res, 404, 'Selected room was not found.');
        }
        const [existing] = await db.execute('SELECT id FROM agh_equipment_assets WHERE asset_code = ? LIMIT 1', [normalizedCode]);
        if (existing.length) return fail(res, 409, 'An equipment asset with that code already exists.');

        const computedNextService = nextServiceDate || (lastServiceDate && parsedInterval ? addDaysToIsoDate(lastServiceDate, parsedInterval) : null);
        const [insert] = await db.execute(
            `INSERT INTO agh_equipment_assets
                (asset_code, name, category, room_id, location_label, serial_number, status,
                 warranty_until, last_service_date, next_service_date, service_interval_days, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                normalizedCode,
                name.trim(),
                category,
                parsedRoomId,
                locationLabel.trim(),
                serialNumber.trim(),
                status,
                warrantyUntil || null,
                lastServiceDate || null,
                computedNextService,
                parsedInterval,
                notes.trim()
            ]
        );
        await recordAuditLog(db, req.staffUser, 'equipment_registered', 'equipment', normalizedCode, `${name.trim()} (${category})`);
        res.status(201).json({ id: Number(insert.insertId), assetCode: normalizedCode });
    } catch (error) {
        if (isDuplicateEntryError(error)) return fail(res, 409, 'An equipment asset with that code already exists.');
        next(error);
    }
});

app.put('/api/admin/maintenance/equipment/:id', requireRole('manager', 'maintenance'), async (req, res, next) => {
    const id = Number(req.params.id);
    const {
        assetCode,
        name,
        category,
        roomId = null,
        locationLabel = '',
        serialNumber = '',
        status = 'operational',
        warrantyUntil = null,
        lastServiceDate = null,
        nextServiceDate = null,
        serviceIntervalDays = null,
        notes = ''
    } = req.body || {};
    const parsedRoomId = roomId === null || roomId === '' || roomId === undefined ? null : Number(roomId);
    const parsedInterval = serviceIntervalDays === null || serviceIntervalDays === '' || serviceIntervalDays === undefined
        ? null
        : Number(serviceIntervalDays);
    if (!Number.isSafeInteger(id) || id < 1 || !validRoomNumber(assetCode) || !stringValue(name, 2, 120) ||
        !equipmentCategories.includes(category) || !equipmentStatuses.includes(status) ||
        (parsedRoomId !== null && (!Number.isSafeInteger(parsedRoomId) || parsedRoomId < 1)) ||
        typeof locationLabel !== 'string' || locationLabel.length > 100 ||
        typeof serialNumber !== 'string' || serialNumber.length > 80 ||
        (warrantyUntil !== null && warrantyUntil !== '' && !validDate(warrantyUntil)) ||
        (lastServiceDate !== null && lastServiceDate !== '' && !validDate(lastServiceDate)) ||
        (nextServiceDate !== null && nextServiceDate !== '' && !validDate(nextServiceDate)) ||
        (parsedInterval !== null && (!Number.isSafeInteger(parsedInterval) || parsedInterval < 1 || parsedInterval > 3650)) ||
        typeof notes !== 'string' || notes.length > 500) {
        return fail(res, 400, 'Provide valid equipment update details.');
    }

    const normalizedCode = assetCode.trim().toUpperCase();
    try {
        if (parsedRoomId !== null) {
            const [rooms] = await db.execute('SELECT id FROM agh_rooms WHERE id = ? LIMIT 1', [parsedRoomId]);
            if (!rooms.length) return fail(res, 404, 'Selected room was not found.');
        }
        const [dup] = await db.execute('SELECT id FROM agh_equipment_assets WHERE asset_code = ? AND id <> ? LIMIT 1', [normalizedCode, id]);
        if (dup.length) return fail(res, 409, 'Another equipment asset already uses that code.');

        const [result] = await db.execute(
            `UPDATE agh_equipment_assets
             SET asset_code = ?, name = ?, category = ?, room_id = ?, location_label = ?,
                 serial_number = ?, status = ?, warranty_until = ?, last_service_date = ?,
                 next_service_date = ?, service_interval_days = ?, notes = ?
             WHERE id = ?`,
            [
                normalizedCode,
                name.trim(),
                category,
                parsedRoomId,
                locationLabel.trim(),
                serialNumber.trim(),
                status,
                warrantyUntil || null,
                lastServiceDate || null,
                nextServiceDate || null,
                parsedInterval,
                notes.trim(),
                id
            ]
        );
        if (!await existsWhenUnchanged(result, 'SELECT id FROM agh_equipment_assets WHERE id = ?', [id])) {
            return fail(res, 404, 'Equipment asset not found.');
        }
        await recordAuditLog(db, req.staffUser, 'equipment_updated', 'equipment', normalizedCode, `${status}`);
        res.json({ saved: true });
    } catch (error) {
        if (isDuplicateEntryError(error)) return fail(res, 409, 'Another equipment asset already uses that code.');
        next(error);
    }
});

app.get('/api/admin/maintenance/tickets', requireRole('manager', 'maintenance', 'housekeeping', 'reception'), async (req, res, next) => {
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const priorityFilter = typeof req.query.priority === 'string' ? req.query.priority.trim() : '';
    const typeFilter = typeof req.query.maintenanceType === 'string' ? req.query.maintenanceType.trim() : '';
    const roomIdFilter = req.query.roomId ? Number(req.query.roomId) : null;
    if ((statusFilter && !maintenanceTicketStatuses.includes(statusFilter)) ||
        (priorityFilter && !maintenancePriorities.includes(priorityFilter)) ||
        (typeFilter && !maintenanceTypes.includes(typeFilter)) ||
        (req.query.roomId !== undefined && (!Number.isSafeInteger(roomIdFilter) || roomIdFilter < 1))) {
        return fail(res, 400, 'Choose valid maintenance ticket filters.');
    }
    try {
        const conditions = [];
        const params = [];
        if (statusFilter) {
            conditions.push('t.status = ?');
            params.push(statusFilter);
        }
        if (priorityFilter) {
            conditions.push('t.priority = ?');
            params.push(priorityFilter);
        }
        if (typeFilter) {
            conditions.push('t.maintenance_type = ?');
            params.push(typeFilter);
        }
        if (roomIdFilter) {
            conditions.push('t.room_id = ?');
            params.push(roomIdFilter);
        }
        const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const [rows] = await db.execute(
            `SELECT t.id, t.ticket_number AS ticketNumber, t.room_id AS roomId, t.equipment_id AS equipmentId,
                    t.location_label AS locationLabel, t.maintenance_type AS maintenanceType,
                    t.issue_category AS issueCategory, t.priority, t.status, t.title, t.description,
                    t.takes_room_offline AS takesRoomOffline, t.assigned_staff_id AS assignedStaffId,
                    t.assigned_name AS assignedName, t.scheduled_date AS scheduledDate,
                    t.estimated_cost AS estimatedCost, t.actual_cost AS actualCost, t.expense_id AS expenseId,
                    t.reported_by AS reportedBy, t.resolved_by AS resolvedBy, t.resolution_notes AS resolutionNotes,
                    DATE_FORMAT(t.started_at, '%Y-%m-%d %H:%i:%s') AS startedAt,
                    DATE_FORMAT(t.resolved_at, '%Y-%m-%d %H:%i:%s') AS resolvedAt,
                    DATE_FORMAT(t.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
                    r.room_number AS roomNumber, r.floor AS roomFloor, r.housekeeping_status AS roomHousekeepingStatus,
                    e.asset_code AS equipmentCode, e.name AS equipmentName
             FROM agh_maintenance_tickets t
             LEFT JOIN agh_rooms r ON r.id = t.room_id
             LEFT JOIN agh_equipment_assets e ON e.id = t.equipment_id
             ${whereClause}
             ORDER BY FIELD(t.status, 'open', 'assigned', 'in_progress', 'awaiting_parts', 'resolved', 'closed', 'cancelled'),
                      FIELD(t.priority, 'critical', 'high', 'normal', 'low'),
                      t.id DESC
             LIMIT 200`,
            params
        );
        const canSeeCosts = req.staffUser.role === 'manager' || req.staffUser.role === 'maintenance';
        res.json(rows.map(row => ({
            ...row,
            id: Number(row.id),
            roomId: row.roomId ? Number(row.roomId) : null,
            equipmentId: row.equipmentId ? Number(row.equipmentId) : null,
            assignedStaffId: row.assignedStaffId ? Number(row.assignedStaffId) : null,
            takesRoomOffline: Boolean(row.takesRoomOffline),
            estimatedCost: canSeeCosts ? Number(row.estimatedCost) : null,
            actualCost: canSeeCosts ? Number(row.actualCost) : null,
            expenseId: canSeeCosts && row.expenseId ? Number(row.expenseId) : null
        })));
    } catch (error) {
        next(error);
    }
});

app.post('/api/admin/maintenance/tickets', requireRole('manager', 'maintenance', 'housekeeping', 'reception'), async (req, res, next) => {
    const {
        roomId = null,
        equipmentId = null,
        locationLabel = '',
        maintenanceType = 'corrective',
        issueCategory = 'other',
        priority = 'normal',
        title,
        description = '',
        takesRoomOffline = false,
        assignedStaffId = null,
        assignedName = '',
        scheduledDate = null,
        estimatedCost = 0
    } = req.body || {};

    const parsedRoomId = roomId === null || roomId === '' || roomId === undefined ? null : Number(roomId);
    const parsedEquipmentId = equipmentId === null || equipmentId === '' || equipmentId === undefined ? null : Number(equipmentId);
    const parsedStaffId = assignedStaffId === null || assignedStaffId === '' || assignedStaffId === undefined ? null : Number(assignedStaffId);
    const parsedEstCost = Number(estimatedCost);

    if ((parsedRoomId !== null && (!Number.isSafeInteger(parsedRoomId) || parsedRoomId < 1)) ||
        (parsedEquipmentId !== null && (!Number.isSafeInteger(parsedEquipmentId) || parsedEquipmentId < 1)) ||
        typeof locationLabel !== 'string' || locationLabel.length > 100 ||
        !maintenanceTypes.includes(maintenanceType) ||
        !maintenanceIssueCategories.includes(issueCategory) ||
        !maintenancePriorities.includes(priority) ||
        !stringValue(title, 3, 120) ||
        typeof description !== 'string' || description.length > 1000 ||
        typeof takesRoomOffline !== 'boolean' ||
        (parsedStaffId !== null && (!Number.isSafeInteger(parsedStaffId) || parsedStaffId < 1)) ||
        typeof assignedName !== 'string' || assignedName.length > 80 ||
        (scheduledDate !== null && scheduledDate !== '' && !validDate(scheduledDate)) ||
        !Number.isSafeInteger(parsedEstCost) || parsedEstCost < 0 || parsedEstCost > 100000000) {
        return fail(res, 400, 'Provide valid maintenance request details.');
    }
    if (takesRoomOffline && parsedRoomId === null) {
        return fail(res, 400, 'Select a room when placing a room offline for maintenance.');
    }
    if (takesRoomOffline && req.staffUser.role === 'reception') {
        return fail(res, 403, 'Reception cannot place a room offline into maintenance.');
    }

    const ticketNumber = createReference('MNT');
    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();

        let roomLabel = locationLabel.trim();
        if (parsedRoomId !== null) {
            const [rooms] = await connection.execute(
                'SELECT id, room_number AS roomNumber, floor FROM agh_rooms WHERE id = ? FOR UPDATE',
                [parsedRoomId]
            );
            if (!rooms.length) {
                await connection.rollback();
                return fail(res, 404, 'Selected room was not found.');
            }
            if (!roomLabel) roomLabel = `Room ${rooms[0].roomNumber} (${rooms[0].floor})`;
        }

        if (parsedEquipmentId !== null) {
            const [assets] = await connection.execute(
                'SELECT id, name, location_label AS locationLabel FROM agh_equipment_assets WHERE id = ? FOR UPDATE',
                [parsedEquipmentId]
            );
            if (!assets.length) {
                await connection.rollback();
                return fail(res, 404, 'Selected equipment asset was not found.');
            }
            if (!roomLabel) roomLabel = assets[0].locationLabel || assets[0].name;
        }

        let resolvedAssignedName = assignedName.trim();
        if (parsedStaffId !== null) {
            const [staffRows] = await connection.execute(
                'SELECT id, full_name AS fullName, is_active AS active FROM agh_staff WHERE id = ? LIMIT 1',
                [parsedStaffId]
            );
            if (!staffRows.length || !Boolean(staffRows[0].active)) {
                await connection.rollback();
                return fail(res, 404, 'Assigned technician was not found or is inactive.');
            }
            if (!resolvedAssignedName) resolvedAssignedName = staffRows[0].fullName;
        }

        const initialStatus = parsedStaffId !== null || resolvedAssignedName ? 'assigned' : 'open';

        if (takesRoomOffline && parsedRoomId !== null) {
            const offlineResult = await placeRoomInMaintenanceOffline(
                connection,
                parsedRoomId,
                ticketNumber,
                req.staffUser,
                title.trim()
            );
            if (offlineResult.error) {
                await connection.rollback();
                return fail(res, offlineResult.errorStatus, offlineResult.error);
            }
        }

        const [insert] = await connection.execute(
            `INSERT INTO agh_maintenance_tickets
                (ticket_number, room_id, equipment_id, location_label, maintenance_type, issue_category,
                 priority, status, title, description, takes_room_offline, assigned_staff_id, assigned_name,
                 scheduled_date, estimated_cost, reported_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                ticketNumber,
                parsedRoomId,
                parsedEquipmentId,
                roomLabel.slice(0, 100),
                maintenanceType,
                issueCategory,
                priority,
                initialStatus,
                title.trim(),
                description.trim(),
                takesRoomOffline ? 1 : 0,
                parsedStaffId,
                resolvedAssignedName,
                scheduledDate || null,
                parsedEstCost,
                req.staffUser.username
            ]
        );
        const ticketId = Number(insert.insertId);
        await recordMaintenanceLog(connection, {
            ticketId,
            roomId: parsedRoomId,
            equipmentId: parsedEquipmentId,
            previousStatus: '',
            nextStatus: initialStatus,
            actionType: takesRoomOffline ? 'room_offline' : 'created',
            changedBy: req.staffUser.username,
            notes: `${title.trim()} (${priority})`
        });
        await recordAuditLog(connection, req.staffUser, 'maintenance_ticket_created', 'maintenance', ticketNumber, `${title.trim()} · ${priority}`);
        await connection.commit();
        res.status(201).json({ id: ticketId, ticketNumber, status: initialStatus });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.patch('/api/admin/maintenance/tickets/:id', requireRole('manager', 'maintenance', 'housekeeping'), async (req, res, next) => {
    const id = Number(req.params.id);
    const {
        status,
        priority,
        assignedStaffId,
        assignedName,
        takesRoomOffline,
        actualCost,
        resolutionNotes
    } = req.body || {};

    const parsedStaffId = assignedStaffId === undefined
        ? undefined
        : (assignedStaffId === null || assignedStaffId === '' ? null : Number(assignedStaffId));
    const parsedActualCost = actualCost === undefined ? undefined : Number(actualCost);

    if (!Number.isSafeInteger(id) || id < 1 ||
        (status !== undefined && !maintenanceTicketStatuses.includes(status)) ||
        (priority !== undefined && !maintenancePriorities.includes(priority)) ||
        (parsedStaffId !== undefined && parsedStaffId !== null && (!Number.isSafeInteger(parsedStaffId) || parsedStaffId < 1)) ||
        (assignedName !== undefined && (typeof assignedName !== 'string' || assignedName.length > 80)) ||
        (takesRoomOffline !== undefined && typeof takesRoomOffline !== 'boolean') ||
        (parsedActualCost !== undefined && (!Number.isSafeInteger(parsedActualCost) || parsedActualCost < 0 || parsedActualCost > 100000000)) ||
        (resolutionNotes !== undefined && (typeof resolutionNotes !== 'string' || resolutionNotes.length > 500))) {
        return fail(res, 400, 'Provide valid maintenance ticket updates.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();

        const [rows] = await connection.execute(
            `SELECT id, ticket_number AS ticketNumber, room_id AS roomId, equipment_id AS equipmentId,
                    maintenance_type AS maintenanceType, priority, status, title,
                    takes_room_offline AS takesRoomOffline, assigned_staff_id AS assignedStaffId,
                    assigned_name AS assignedName, actual_cost AS actualCost, resolution_notes AS resolutionNotes
             FROM agh_maintenance_tickets WHERE id = ? FOR UPDATE`,
            [id]
        );
        const ticket = rows[0];
        if (!ticket) {
            await connection.rollback();
            return fail(res, 404, 'Maintenance ticket not found.');
        }

        const nextStatus = status !== undefined ? status : ticket.status;
        const allowedTicketTransitions = {
            open: ['open', 'assigned', 'in_progress', 'awaiting_parts', 'resolved', 'closed', 'cancelled'],
            assigned: ['assigned', 'in_progress', 'awaiting_parts', 'resolved', 'closed', 'cancelled'],
            in_progress: ['in_progress', 'awaiting_parts', 'resolved', 'closed', 'cancelled'],
            awaiting_parts: ['awaiting_parts', 'in_progress', 'resolved', 'closed', 'cancelled'],
            resolved: ['resolved', 'closed', 'in_progress'],
            closed: ['closed'],
            cancelled: ['cancelled']
        };
        if (!allowedTicketTransitions[ticket.status] || !allowedTicketTransitions[ticket.status].includes(nextStatus)) {
            await connection.rollback();
            return fail(res, 409, `Maintenance ticket cannot move from ${ticket.status} to ${nextStatus}.`);
        }

        const isTerminal = ['resolved', 'closed', 'cancelled'].includes(nextStatus);
        const nextTakesOffline = takesRoomOffline !== undefined ? takesRoomOffline : Boolean(ticket.takesRoomOffline);
        if (nextTakesOffline && !ticket.roomId) {
            await connection.rollback();
            return fail(res, 400, 'Cannot place a room offline on a ticket without a room.');
        }

        let nextStaffId = parsedStaffId !== undefined ? parsedStaffId : (ticket.assignedStaffId ? Number(ticket.assignedStaffId) : null);
        let nextStaffName = assignedName !== undefined ? assignedName.trim() : ticket.assignedName;
        if (parsedStaffId !== undefined && parsedStaffId !== null) {
            const [staffRows] = await connection.execute(
                'SELECT id, full_name AS fullName, is_active AS active FROM agh_staff WHERE id = ? LIMIT 1',
                [parsedStaffId]
            );
            if (!staffRows.length || !Boolean(staffRows[0].active)) {
                await connection.rollback();
                return fail(res, 404, 'Assigned technician was not found or is inactive.');
            }
            if (assignedName === undefined || !assignedName.trim()) {
                nextStaffName = staffRows[0].fullName;
            }
        } else if (parsedStaffId === null && assignedName === undefined) {
            nextStaffName = '';
        }

        const nextPriority = priority !== undefined ? priority : ticket.priority;
        const nextActualCost = parsedActualCost !== undefined ? parsedActualCost : Number(ticket.actualCost);
        const nextResolutionNotes = resolutionNotes !== undefined ? resolutionNotes.trim() : ticket.resolutionNotes;
        const markStarted = ['in_progress', 'awaiting_parts', 'resolved', 'closed'].includes(nextStatus);
        const markResolved = ['resolved', 'closed'].includes(nextStatus);

        let roomRestoredToDirty = false;
        if (ticket.roomId) {
            if (nextTakesOffline && !isTerminal) {
                const offlineResult = await placeRoomInMaintenanceOffline(
                    connection,
                    Number(ticket.roomId),
                    ticket.ticketNumber,
                    req.staffUser,
                    ticket.title
                );
                if (offlineResult.error) {
                    await connection.rollback();
                    return fail(res, offlineResult.errorStatus, offlineResult.error);
                }
            } else if ((Boolean(ticket.takesRoomOffline) && (!nextTakesOffline || isTerminal))) {
                roomRestoredToDirty = await releaseRoomFromMaintenanceToHousekeeping(
                    connection,
                    Number(ticket.roomId),
                    ticket.id,
                    ticket.ticketNumber,
                    req.staffUser
                );
            }
        }

        await connection.execute(
            `UPDATE agh_maintenance_tickets
             SET status = ?, priority = ?, assigned_staff_id = ?, assigned_name = ?,
                 takes_room_offline = ?, actual_cost = ?, resolution_notes = ?,
                 started_at = IF(? AND started_at IS NULL, UTC_TIMESTAMP(), started_at),
                 resolved_at = IF(?, COALESCE(resolved_at, UTC_TIMESTAMP()), resolved_at),
                 resolved_by = IF(?, COALESCE(NULLIF(resolved_by, ''), ?), resolved_by)
             WHERE id = ?`,
            [
                nextStatus,
                nextPriority,
                nextStaffId,
                nextStaffName,
                nextTakesOffline ? 1 : 0,
                nextActualCost,
                nextResolutionNotes,
                markStarted ? 1 : 0,
                markResolved ? 1 : 0,
                markResolved ? 1 : 0,
                req.staffUser.username,
                id
            ]
        );

        if (ticket.equipmentId && markResolved && ticket.maintenanceType === 'preventive') {
            const [assets] = await connection.execute(
                'SELECT id, service_interval_days AS serviceIntervalDays FROM agh_equipment_assets WHERE id = ? FOR UPDATE',
                [ticket.equipmentId]
            );
            if (assets.length) {
                const today = hotelToday();
                const interval = assets[0].serviceIntervalDays ? Number(assets[0].serviceIntervalDays) : 0;
                const nextDue = interval > 0 ? addDaysToIsoDate(today, interval) : null;
                await connection.execute(
                    `UPDATE agh_equipment_assets
                     SET status = 'operational', last_service_date = ?, next_service_date = COALESCE(?, next_service_date)
                     WHERE id = ?`,
                    [today, nextDue, ticket.equipmentId]
                );
            }
        }

        await recordMaintenanceLog(connection, {
            ticketId: id,
            roomId: ticket.roomId ? Number(ticket.roomId) : null,
            equipmentId: ticket.equipmentId ? Number(ticket.equipmentId) : null,
            previousStatus: ticket.status,
            nextStatus,
            actionType: roomRestoredToDirty ? 'room_restored' : (markResolved && ticket.maintenanceType === 'preventive' ? 'preventive_completed' : 'status_changed'),
            changedBy: req.staffUser.username,
            notes: nextResolutionNotes || `${nextStatus}`
        });
        await recordAuditLog(connection, req.staffUser, 'maintenance_ticket_updated', 'maintenance', ticket.ticketNumber, `${ticket.status} -> ${nextStatus}`);
        await connection.commit();
        res.json({ saved: true, status: nextStatus, roomRestoredToDirty });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.post('/api/admin/maintenance/preventive/generate', requireRole('manager', 'maintenance'), async (req, res, next) => {
    const today = hotelToday();
    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [dueAssets] = await connection.execute(
            `SELECT id, asset_code AS assetCode, name, category, room_id AS roomId,
                    location_label AS locationLabel, next_service_date AS nextServiceDate
             FROM agh_equipment_assets
             WHERE status <> 'retired' AND next_service_date IS NOT NULL AND next_service_date <= ?
             FOR UPDATE`,
            [today]
        );
        const createdTickets = [];
        for (const asset of dueAssets) {
            const [existingOpen] = await connection.execute(
                `SELECT id FROM agh_maintenance_tickets
                 WHERE equipment_id = ? AND maintenance_type = 'preventive'
                   AND status IN ('open', 'assigned', 'in_progress', 'awaiting_parts')
                 LIMIT 1`,
                [asset.id]
            );
            if (existingOpen.length) continue;

            const ticketNumber = createReference('MNT');
            const ticketCategory = maintenanceIssueCategories.includes(asset.category)
                ? asset.category
                : (asset.category === 'kitchen_appliance' || asset.category === 'generator' || asset.category === 'elevator' ? 'appliance' : 'other');
            const title = `Preventive service: ${asset.name} (${asset.assetCode})`.slice(0, 120);
            const [insert] = await connection.execute(
                `INSERT INTO agh_maintenance_tickets
                    (ticket_number, room_id, equipment_id, location_label, maintenance_type, issue_category,
                     priority, status, title, description, takes_room_offline, scheduled_date, reported_by)
                 VALUES (?, ?, ?, ?, 'preventive', ?, 'normal', 'open', ?, ?, FALSE, ?, ?)`,
                [
                    ticketNumber,
                    asset.roomId ? Number(asset.roomId) : null,
                    asset.id,
                    asset.locationLabel || asset.name,
                    ticketCategory,
                    title,
                    `Scheduled preventive maintenance due on ${asset.nextServiceDate}`,
                    asset.nextServiceDate,
                    req.staffUser.username
                ]
            );
            const ticketId = Number(insert.insertId);
            await recordMaintenanceLog(connection, {
                ticketId,
                roomId: asset.roomId ? Number(asset.roomId) : null,
                equipmentId: asset.id,
                previousStatus: '',
                nextStatus: 'open',
                actionType: 'created',
                changedBy: req.staffUser.username,
                notes: 'Auto-generated preventive service ticket'
            });
            createdTickets.push({ id: ticketId, ticketNumber, assetCode: asset.assetCode });
        }
        if (createdTickets.length) {
            await recordAuditLog(connection, req.staffUser, 'preventive_tickets_generated', 'maintenance', String(createdTickets.length), createdTickets.map(t => t.ticketNumber).join(', '));
        }
        await connection.commit();
        res.status(201).json({ createdCount: createdTickets.length, tickets: createdTickets });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.post('/api/admin/maintenance/tickets/:id/expense', requireRole('manager'), async (req, res, next) => {
    const id = Number(req.params.id);
    const {
        amount,
        expenseDate = hotelToday(),
        notes = ''
    } = req.body || {};
    if (!Number.isSafeInteger(id) || id < 1 ||
        !Number.isSafeInteger(amount) || amount < 1 || amount > 100000000 ||
        !validDate(expenseDate) || typeof notes !== 'string' || notes.length > 300) {
        return fail(res, 400, 'Provide a valid maintenance expense amount, date, and optional notes.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [tickets] = await connection.execute(
            `SELECT id, ticket_number AS ticketNumber, room_id AS roomId, equipment_id AS equipmentId,
                    status, title, expense_id AS expenseId
             FROM agh_maintenance_tickets WHERE id = ? FOR UPDATE`,
            [id]
        );
        const ticket = tickets[0];
        if (!ticket) {
            await connection.rollback();
            return fail(res, 404, 'Maintenance ticket not found.');
        }
        if (ticket.status === 'cancelled') {
            await connection.rollback();
            return fail(res, 409, 'Cannot record an expense on a cancelled maintenance ticket.');
        }
        if (ticket.expenseId) {
            await connection.rollback();
            return fail(res, 409, 'A maintenance expense has already been recorded for this ticket.');
        }

        const expenseTitle = `${ticket.ticketNumber}: ${ticket.title}`.slice(0, 120);
        const [expInsert] = await connection.execute(
            `INSERT INTO agh_expenses (category, title, amount, expense_date, notes, recorded_by)
             VALUES ('Maintenance', ?, ?, ?, ?, ?)`,
            [expenseTitle, amount, expenseDate, notes.trim(), req.staffUser.username]
        );
        const expenseId = Number(expInsert.insertId);
        await connection.execute(
            'UPDATE agh_maintenance_tickets SET actual_cost = ?, expense_id = ? WHERE id = ?',
            [amount, expenseId, id]
        );
        await recordMaintenanceLog(connection, {
            ticketId: id,
            roomId: ticket.roomId ? Number(ticket.roomId) : null,
            equipmentId: ticket.equipmentId ? Number(ticket.equipmentId) : null,
            previousStatus: ticket.status,
            nextStatus: ticket.status,
            actionType: 'expense_posted',
            changedBy: req.staffUser.username,
            notes: `Expense #${expenseId}: ${amount} ETB`
        });
        await recordAuditLog(connection, req.staffUser, 'maintenance_expense_recorded', 'maintenance', ticket.ticketNumber, `Expense #${expenseId} · ${amount} ETB`);
        await connection.commit();
        res.status(201).json({ expenseId, ticketNumber: ticket.ticketNumber, actualCost: amount });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.get('/api/admin/maintenance/logs', requireRole('manager', 'maintenance', 'housekeeping', 'reception'), async (req, res, next) => {
    const roomIdParam = req.query.roomId ? Number(req.query.roomId) : null;
    const ticketIdParam = req.query.ticketId ? Number(req.query.ticketId) : null;
    if ((req.query.roomId !== undefined && (!Number.isSafeInteger(roomIdParam) || roomIdParam < 1)) ||
        (req.query.ticketId !== undefined && (!Number.isSafeInteger(ticketIdParam) || ticketIdParam < 1))) {
        return fail(res, 400, 'Choose a valid room or ticket ID.');
    }
    try {
        const conditions = [];
        const params = [];
        if (roomIdParam) {
            conditions.push('l.room_id = ?');
            params.push(roomIdParam);
        }
        if (ticketIdParam) {
            conditions.push('l.ticket_id = ?');
            params.push(ticketIdParam);
        }
        const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const [rows] = await db.execute(
            `SELECT l.id, l.ticket_id AS ticketId, l.room_id AS roomId, l.equipment_id AS equipmentId,
                    l.previous_status AS previousStatus, l.next_status AS nextStatus,
                    l.action_type AS actionType, l.changed_by AS changedBy, l.notes,
                    DATE_FORMAT(l.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
                    t.ticket_number AS ticketNumber, r.room_number AS roomNumber, e.asset_code AS assetCode
             FROM agh_maintenance_logs l
             JOIN agh_maintenance_tickets t ON t.id = l.ticket_id
             LEFT JOIN agh_rooms r ON r.id = l.room_id
             LEFT JOIN agh_equipment_assets e ON e.id = l.equipment_id
             ${whereClause}
             ORDER BY l.id DESC LIMIT 120`,
            params
        );
        res.json(rows.map(row => ({
            ...row,
            id: Number(row.id),
            ticketId: Number(row.ticketId),
            roomId: row.roomId ? Number(row.roomId) : null,
            equipmentId: row.equipmentId ? Number(row.equipmentId) : null
        })));
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/maintenance/reports', requireRole('manager', 'maintenance'), async (req, res, next) => {
    const today = hotelToday();
    const defaultFrom = `${today.slice(0, 7)}-01`;
    const from = typeof req.query.from === 'string' && req.query.from ? req.query.from : defaultFrom;
    const to = typeof req.query.to === 'string' && req.query.to ? req.query.to : today;
    if (!validDate(from) || !validDate(to) || to < from) {
        return fail(res, 400, 'Choose a valid reporting date range.');
    }
    try {
        const [[ticketStats]] = await db.execute(
            `SELECT COALESCE(SUM(status IN ('open', 'assigned', 'in_progress', 'awaiting_parts')), 0) AS openTickets,
                    COALESCE(SUM(status IN ('open', 'assigned', 'in_progress', 'awaiting_parts') AND priority IN ('high', 'critical')), 0) AS urgentTickets,
                    COALESCE(SUM(status IN ('resolved', 'closed') AND DATE(resolved_at) BETWEEN ? AND ?), 0) AS resolvedInRange,
                    COALESCE(SUM(maintenance_type = 'preventive' AND DATE(created_at) BETWEEN ? AND ?), 0) AS preventiveInRange,
                    COALESCE(SUM(maintenance_type IN ('corrective', 'emergency') AND DATE(created_at) BETWEEN ? AND ?), 0) AS correctiveInRange,
                    COALESCE(ROUND(AVG(CASE WHEN resolved_at IS NOT NULL AND DATE(resolved_at) BETWEEN ? AND ? THEN TIMESTAMPDIFF(HOUR, created_at, resolved_at) ELSE NULL END), 1), 0) AS avgResolutionHours
             FROM agh_maintenance_tickets`,
            [from, to, from, to, from, to, from, to]
        );
        const [[offlineStats]] = await db.execute(
            `SELECT COALESCE(SUM(housekeeping_status = 'maintenance'), 0) AS roomsOffline
             FROM agh_rooms`
        );
        const [[equipmentStats]] = await db.execute(
            `SELECT COALESCE(SUM(status <> 'retired' AND next_service_date IS NOT NULL AND next_service_date < ?), 0) AS overdueEquipment,
                    COALESCE(SUM(status = 'out_of_service'), 0) AS outOfServiceEquipment
             FROM agh_equipment_assets`,
            [today]
        );
        const [byCategory] = await db.execute(
            `SELECT issue_category AS category, COUNT(*) AS count
             FROM agh_maintenance_tickets
             WHERE DATE(created_at) BETWEEN ? AND ?
             GROUP BY issue_category
             ORDER BY count DESC`,
            [from, to]
        );

        let totalMaintenanceExpenses = null;
        if (req.staffUser.role === 'manager') {
            const [[expStats]] = await db.execute(
                `SELECT COALESCE(SUM(amount), 0) AS totalMaintenanceExpenses
                 FROM agh_expenses
                 WHERE category = 'Maintenance' AND expense_date BETWEEN ? AND ?`,
                [from, to]
            );
            totalMaintenanceExpenses = Number(expStats.totalMaintenanceExpenses);
        }

        res.json({
            from,
            to,
            openTickets: Number(ticketStats.openTickets),
            urgentTickets: Number(ticketStats.urgentTickets),
            resolvedInRange: Number(ticketStats.resolvedInRange),
            preventiveInRange: Number(ticketStats.preventiveInRange),
            correctiveInRange: Number(ticketStats.correctiveInRange),
            avgResolutionHours: Number(ticketStats.avgResolutionHours),
            roomsOffline: Number(offlineStats.roomsOffline),
            overdueEquipment: Number(equipmentStats.overdueEquipment),
            outOfServiceEquipment: Number(equipmentStats.outOfServiceEquipment),
            totalMaintenanceExpenses,
            byCategory: byCategory.map(row => ({ category: row.category, count: Number(row.count) }))
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/bookings', requireRole('manager', 'reception'), async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT id, booking_reference AS bookingReference, customer_name AS customerName,
                    phone, email, room_type AS roomType, assigned_floor AS floor, guests,
                    room_count AS roomCount, check_in AS checkIn, check_out AS checkOut, nights,
                    nightly_rate AS nightlyRate, total_price AS totalPrice, payment_method AS paymentMethod,
                    payment_status AS paymentStatus, status, special_requests AS specialRequests,
                    created_at AS createdAt
             FROM agh_bookings ORDER BY created_at DESC LIMIT 200`
        );
        const [assignments] = await db.execute(
            `SELECT booking_id AS bookingId, room_number AS roomNumber
             FROM agh_booking_room_assignments ORDER BY room_number`
        );
        const roomsByBooking = new Map();
        assignments.forEach(row => {
            const key = Number(row.bookingId);
            if (!roomsByBooking.has(key)) roomsByBooking.set(key, []);
            roomsByBooking.get(key).push(row.roomNumber);
        });
        res.json(rows.map(row => ({
            ...row,
            id: Number(row.id),
            guests: Number(row.guests),
            roomCount: Number(row.roomCount),
            nights: Number(row.nights),
            nightlyRate: Number(row.nightlyRate),
            totalPrice: Number(row.totalPrice),
            assignedRooms: roomsByBooking.get(Number(row.id)) || []
        })));
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/bookings/:reference/available-rooms', requireRole('manager', 'reception'), async (req, res, next) => {
    try {
        const [bookings] = await db.execute(
            `SELECT id, room_type AS roomType, assigned_floor AS floor,
                    check_in AS checkIn, check_out AS checkOut
             FROM agh_bookings WHERE booking_reference = ? LIMIT 1`,
            [req.params.reference]
        );
        const booking = bookings[0];
        if (!booking) return fail(res, 404, 'Booking not found.');

        const [rooms] = await db.execute(
            `SELECT r.id, r.room_number AS roomNumber, r.room_type AS roomType,
                    r.floor, r.housekeeping_status AS housekeepingStatus
             FROM agh_rooms r
             WHERE r.room_type = ? AND r.floor = ? AND r.is_active = TRUE
               AND (
                   r.housekeeping_status = 'clean'
                   OR EXISTS (
                       SELECT 1 FROM agh_booking_room_assignments self_a
                       WHERE self_a.booking_id = ? AND self_a.room_id = r.id
                   )
               )
               AND NOT EXISTS (
                   SELECT 1
                   FROM agh_booking_room_assignments other_a
                   JOIN agh_bookings other_b ON other_b.id = other_a.booking_id
                   WHERE other_a.room_id = r.id
                     AND other_b.id <> ?
                     AND (
                         other_b.status = 'checked_in'
                         OR (other_b.status = 'confirmed' AND other_b.check_in < ? AND other_b.check_out > ?)
                     )
               )
             ORDER BY r.room_number`,
            [booking.roomType, booking.floor, booking.id, booking.id, booking.checkOut, booking.checkIn]
        );
        res.json(rooms.map(room => ({ ...room, id: Number(room.id) })));
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/cancellation-requests', requireRole('manager', 'reception'), async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT r.id AS requestId, b.booking_reference AS bookingReference,
                    b.customer_name AS customerName, b.phone, b.room_type AS roomType,
                    b.check_in AS checkIn, b.check_out AS checkOut, b.status AS bookingStatus,
                    r.reason, r.created_at AS requestedAt
             FROM agh_booking_cancellation_requests r
             JOIN agh_bookings b ON b.id = r.booking_id
             WHERE r.status = 'pending'
             ORDER BY r.created_at ASC LIMIT 200`
        );
        res.json(rows.map(row => ({ ...row, requestId: Number(row.requestId) })));
    } catch (error) {
        next(error);
    }
});

app.patch('/api/admin/cancellation-requests/:id', requireRole('manager', 'reception'), async (req, res, next) => {
    const id = Number(req.params.id);
    const { status } = req.body || {};
    if (!Number.isSafeInteger(id) || id < 1 || !['approved', 'rejected'].includes(status)) {
        return fail(res, 400, 'Choose a valid cancellation request decision.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [requests] = await connection.execute(
            `SELECT id, booking_id AS bookingId, status
             FROM agh_booking_cancellation_requests WHERE id = ? FOR UPDATE`,
            [id]
        );
        const request = requests[0];
        if (!request) {
            await connection.rollback();
            return fail(res, 404, 'Cancellation request not found.');
        }
        if (request.status !== 'pending') {
            await connection.rollback();
            return fail(res, 409, 'This cancellation request has already been reviewed.');
        }
        const [bookings] = await connection.execute(
            `SELECT status, check_in AS checkIn FROM agh_bookings WHERE id = ? FOR UPDATE`,
            [request.bookingId]
        );
        const booking = bookings[0];
        if (status === 'approved' && (!booking ||
            !['pending', 'confirmed'].includes(booking.status) ||
            booking.checkIn < hotelToday())) {
            await connection.rollback();
            return fail(res, 409, 'This booking is no longer eligible for cancellation.');
        }
        if (status === 'approved') {
            await connection.execute(
                `UPDATE agh_bookings SET status = 'cancelled' WHERE id = ?`,
                [request.bookingId]
            );
            await connection.execute(
                'DELETE FROM agh_booking_room_assignments WHERE booking_id = ?',
                [request.bookingId]
            );
        }
        await connection.execute(
            `UPDATE agh_booking_cancellation_requests
             SET status = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?`,
            [status, id]
        );
        await connection.commit();
        res.json({ saved: true });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

async function assignRoomsToBooking(connection, booking, normalizedRooms) {
    if (normalizedRooms.length !== Number(booking.roomCount)) {
        return { errorStatus: 400, error: `Assign exactly ${booking.roomCount} room number(s) for this booking.` };
    }
    const placeholders = normalizedRooms.map(() => '?').join(',');
    const [roomRows] = await connection.execute(
        `SELECT id, room_number AS roomNumber, room_type AS roomType, floor,
                housekeeping_status AS housekeepingStatus, is_active AS active
         FROM agh_rooms WHERE room_number IN (${placeholders}) FOR UPDATE`,
        normalizedRooms
    );
    if (roomRows.length !== normalizedRooms.length) {
        return { errorStatus: 404, error: 'One or more selected room numbers were not found.' };
    }
    for (const room of roomRows) {
        if (!Boolean(room.active)) {
            return { errorStatus: 409, error: `Room ${room.roomNumber} is currently inactive.` };
        }
        if (room.roomType !== booking.roomType || room.floor !== booking.floor) {
            return { errorStatus: 409, error: `Room ${room.roomNumber} does not match ${booking.roomType} on ${booking.floor}.` };
        }
        if (room.housekeepingStatus !== 'clean') {
            return { errorStatus: 409, error: `Room ${room.roomNumber} is currently ${room.housekeepingStatus} and must be clean before assignment.` };
        }
    }
    const roomIds = roomRows.map(room => Number(room.id));
    const idPlaceholders = roomIds.map(() => '?').join(',');
    const [conflicts] = await connection.execute(
        `SELECT a.room_number AS roomNumber, b.booking_reference AS bookingReference
         FROM agh_booking_room_assignments a
         JOIN agh_bookings b ON b.id = a.booking_id
         WHERE a.room_id IN (${idPlaceholders})
           AND b.id <> ?
           AND (
               b.status = 'checked_in'
               OR (b.status = 'confirmed' AND b.check_in < ? AND b.check_out > ?)
           )
         LIMIT 1`,
        [...roomIds, booking.id, booking.checkOut, booking.checkIn]
    );
    if (conflicts.length) {
        return { errorStatus: 409, error: `Room ${conflicts[0].roomNumber} is already assigned to ${conflicts[0].bookingReference}.` };
    }
    await connection.execute(
        'DELETE FROM agh_booking_room_assignments WHERE booking_id = ?',
        [booking.id]
    );
    for (const room of roomRows) {
        await connection.execute(
            `INSERT INTO agh_booking_room_assignments (booking_id, room_id, room_number)
             VALUES (?, ?, ?)`,
            [booking.id, room.id, room.roomNumber]
        );
    }
    return { roomIds };
}

app.post('/api/admin/bookings', requireRole('manager', 'reception'), async (req, res, next) => {
    const body = req.body || {};
    const status = body.status === 'checked_in' ? 'checked_in' : 'confirmed';
    const paymentStatus = ['pending', 'paid'].includes(body.paymentStatus) ? body.paymentStatus : 'pending';
    const normalizedEmail = typeof body.email === 'string' && body.email.trim()
        ? body.email.trim()
        : 'walkin@aderavantagrand.local';
    if (!stringValue(body.customerName, 2, 80) || !validPhone(body.phone || '') ||
        !validEmail(normalizedEmail) || !roomTypes.includes(body.roomType) ||
        (body.floor !== '' && body.floor !== undefined && !floors.includes(body.floor)) ||
        !Number.isSafeInteger(body.guests) || body.guests < 1 || body.guests > 10 ||
        !Number.isSafeInteger(body.roomCount) || body.roomCount < 1 || body.roomCount > 10 ||
        !validDate(body.checkIn) || !validDate(body.checkOut) || body.checkOut <= body.checkIn ||
        !paymentMethods.includes(body.paymentMethod) ||
        (body.specialRequests !== undefined && (typeof body.specialRequests !== 'string' || body.specialRequests.length > 500))) {
        return fail(res, 400, 'Check the walk-in booking details and try again.');
    }
    const nights = stayLength(body.checkIn, body.checkOut);
    if (nights < 1 || nights > 365) return fail(res, 400, 'Choose a stay between 1 and 365 nights.');
    const today = hotelToday();
    if (body.checkIn < today) return fail(res, 400, 'Check-in cannot be in the past.');
    if (status === 'checked_in' && (body.checkIn > today || body.checkOut <= today)) {
        return fail(res, 409, 'Immediate check-in requires today within the stay dates.');
    }

    let normalizedRooms;
    if (body.roomNumbers !== undefined) {
        if (!Array.isArray(body.roomNumbers) || body.roomNumbers.some(value => !validRoomNumber(value))) {
            return fail(res, 400, 'Provide valid room numbers.');
        }
        normalizedRooms = body.roomNumbers.map(value => value.trim().toUpperCase());
        if (new Set(normalizedRooms).size !== normalizedRooms.length) {
            return fail(res, 400, 'Duplicate room numbers cannot be assigned.');
        }
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [roomRows] = await connection.execute(
            'SELECT nightly_rate AS nightlyRate, capacity FROM agh_room_types WHERE room_type = ? AND is_active = TRUE FOR UPDATE',
            [body.roomType]
        );
        if (!roomRows.length) {
            await connection.rollback();
            return fail(res, 404, 'This room type is not configured or active.');
        }
        const room = roomRows[0];
        if (body.guests > Number(room.capacity) * body.roomCount) {
            await connection.rollback();
            return fail(res, 400, 'The selected room count does not have enough guest capacity.');
        }
        const preferredFloor = body.floor || '';
        const availability = await getAvailability(body.roomType, body.checkIn, body.checkOut, preferredFloor, connection);
        const assignedFloor = preferredFloor ||
            availability.floors.find(row => row.available >= body.roomCount)?.floor;
        if (availability.availableRooms < body.roomCount || !assignedFloor) {
            await connection.rollback();
            return fail(res, 409, 'There is not enough availability for those dates.');
        }
        const nightlyRate = Number(room.nightlyRate);
        const totalPrice = nightlyRate * nights * body.roomCount;
        const bookingReference = createReference('AGH');
        const [insert] = await connection.execute(
            `INSERT INTO agh_bookings
                (booking_reference, customer_name, phone, email, room_type, assigned_floor,
                 guests, room_count, check_in, check_out, nights, nightly_rate, total_price,
                 payment_method, payment_status, status, special_requests)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [bookingReference, body.customerName.trim(), body.phone.trim(), normalizedEmail,
                body.roomType, assignedFloor, body.guests, body.roomCount, body.checkIn,
                body.checkOut, nights, nightlyRate, totalPrice, body.paymentMethod,
                paymentStatus, status, (body.specialRequests || '').trim()]
        );

        if (normalizedRooms && normalizedRooms.length > 0) {
            const assignResult = await assignRoomsToBooking(connection, {
                id: insert.insertId,
                roomType: body.roomType,
                floor: assignedFloor,
                roomCount: body.roomCount,
                checkIn: body.checkIn,
                checkOut: body.checkOut
            }, normalizedRooms);
            if (assignResult.error) {
                await connection.rollback();
                return fail(res, assignResult.errorStatus, assignResult.error);
            }
        } else if (status === 'checked_in') {
            const [[roomUnitCount]] = await connection.execute(
                'SELECT COUNT(*) AS unitCount FROM agh_rooms WHERE room_type = ? AND is_active = TRUE',
                [body.roomType]
            );
            if (Number(roomUnitCount.unitCount) > 0) {
                await connection.rollback();
                return fail(res, 409, 'Assign specific clean room number(s) for immediate walk-in check-in.');
            }
        }

        if (paymentStatus === 'paid') {
            await connection.execute(
                `INSERT INTO agh_payments
                    (receipt_number, booking_id, payment_type, method, amount, reference_code, notes, recorded_by, paid_at)
                 VALUES (?, ?, 'payment', ?, ?, '', 'Walk-in desk payment', ?, ?)`,
                [createReference('RCPT'), insert.insertId, body.paymentMethod, totalPrice, req.staffUser.username, today]
            );
        }
        await recordAuditLog(connection, req.staffUser, 'walkin_booking_created', 'booking', bookingReference, `${body.roomType} · ${status}`);
        await connection.commit();
        res.status(201).json({
            bookingReference,
            status,
            paymentStatus,
            floor: assignedFloor,
            nights,
            totalPrice
        });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.patch('/api/admin/bookings/:reference', requireRole('manager', 'reception'), async (req, res, next) => {
    const { status, paymentStatus, roomNumbers } = req.body || {};
    if (!['pending', 'confirmed', 'checked_in', 'checked_out', 'no_show', 'cancelled', 'rejected'].includes(status) ||
        !['pending', 'paid', 'refunded'].includes(paymentStatus)) {
        return fail(res, 400, 'Choose a valid booking and payment status.');
    }
    let normalizedRooms;
    if (roomNumbers !== undefined) {
        if (!Array.isArray(roomNumbers) || roomNumbers.some(value => !validRoomNumber(value))) {
            return fail(res, 400, 'Provide valid room numbers.');
        }
        normalizedRooms = roomNumbers.map(value => value.trim().toUpperCase());
        if (new Set(normalizedRooms).size !== normalizedRooms.length) {
            return fail(res, 400, 'Duplicate room numbers cannot be assigned to the same booking.');
        }
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [rows] = await connection.execute(
            `SELECT id, room_type AS roomType, assigned_floor AS floor, room_count AS roomCount,
                    status, payment_status AS paymentStatus,
                    check_in AS checkIn, check_out AS checkOut
             FROM agh_bookings WHERE booking_reference = ? FOR UPDATE`,
            [req.params.reference]
        );
        const booking = rows[0];
        if (!booking) {
            await connection.rollback();
            return fail(res, 404, 'Booking not found.');
        }

        const allowedTransitions = {
            pending: ['pending', 'confirmed', 'cancelled', 'rejected'],
            confirmed: ['confirmed', 'checked_in', 'no_show', 'cancelled', 'rejected'],
            checked_in: ['checked_in', 'checked_out'],
            checked_out: ['checked_out'],
            no_show: ['no_show'],
            cancelled: ['cancelled'],
            rejected: ['rejected']
        };
        if (!allowedTransitions[booking.status] ||
            !allowedTransitions[booking.status].includes(status)) {
            await connection.rollback();
            return fail(res, 409, 'This booking cannot move to the selected status.');
        }
        if (status === 'checked_in' &&
            (booking.checkIn > hotelToday() || booking.checkOut <= hotelToday())) {
            await connection.rollback();
            return fail(res, 409, 'Check-in is only available during the reserved stay dates.');
        }
        if (paymentStatus === 'refunded' &&
            !['paid', 'refunded'].includes(booking.paymentStatus)) {
            await connection.rollback();
            return fail(res, 409, 'Only a verified payment can be marked as refunded.');
        }

        const [existingAssignments] = await connection.execute(
            'SELECT room_id AS roomId, room_number AS roomNumber FROM agh_booking_room_assignments WHERE booking_id = ?',
            [booking.id]
        );
        let activeRoomIds = existingAssignments.map(row => Number(row.roomId));

        if (normalizedRooms !== undefined) {
            if (['cancelled', 'rejected', 'checked_out', 'no_show'].includes(status) && normalizedRooms.length > 0) {
                await connection.rollback();
                return fail(res, 409, 'Cannot assign rooms when moving a booking to cancelled, rejected, no-show, or checked out.');
            }
            if (normalizedRooms.length > 0) {
                const assignResult = await assignRoomsToBooking(connection, booking, normalizedRooms);
                if (assignResult.error) {
                    await connection.rollback();
                    return fail(res, assignResult.errorStatus, assignResult.error);
                }
                activeRoomIds = assignResult.roomIds;
            } else {
                await connection.execute(
                    'DELETE FROM agh_booking_room_assignments WHERE booking_id = ?',
                    [booking.id]
                );
                activeRoomIds = [];
            }
        }

        if (status === 'checked_in' && activeRoomIds.length === 0) {
            const [[roomUnitCount]] = await connection.execute(
                'SELECT COUNT(*) AS unitCount FROM agh_rooms WHERE room_type = ? AND is_active = TRUE',
                [booking.roomType]
            );
            if (Number(roomUnitCount.unitCount) > 0) {
                await connection.rollback();
                return fail(res, 409, 'Assign specific clean room number(s) before checking the guest in.');
            }
        }

        if (status === 'checked_in' && activeRoomIds.length > 0) {
            const idPlaceholders = activeRoomIds.map(() => '?').join(',');
            const [assignedRooms] = await connection.execute(
                `SELECT room_number AS roomNumber, housekeeping_status AS housekeepingStatus, is_active AS active
                 FROM agh_rooms WHERE id IN (${idPlaceholders}) FOR UPDATE`,
                activeRoomIds
            );
            const notReady = assignedRooms.find(room => !Boolean(room.active) || room.housekeepingStatus !== 'clean');
            if (notReady) {
                await connection.rollback();
                return fail(res, 409, `Assigned room ${notReady.roomNumber} is ${notReady.housekeepingStatus} and must be clean before check-in.`);
            }
        }

        await connection.execute(
            `UPDATE agh_bookings SET status = ?, payment_status = ?
             WHERE id = ?`,
            [status, paymentStatus, booking.id]
        );

        if (status === 'checked_out' && activeRoomIds.length > 0) {
            const idPlaceholders = activeRoomIds.map(() => '?').join(',');
            await connection.execute(
                `UPDATE agh_rooms SET housekeeping_status = 'dirty' WHERE id IN (${idPlaceholders})`,
                activeRoomIds
            );
            await createCheckoutCleaningTasks(
                connection,
                activeRoomIds,
                booking.id,
                req.staffUser.username,
                `Check-out turnover for ${req.params.reference}`
            );
        }
        if (['cancelled', 'rejected', 'no_show'].includes(status)) {
            await connection.execute(
                'DELETE FROM agh_booking_room_assignments WHERE booking_id = ?',
                [booking.id]
            );
        }

        await connection.commit();
        res.json({ saved: true });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.post('/api/admin/bookings/:reference/transfer', requireRole('manager', 'reception'), async (req, res, next) => {
    const { fromRoomNumber, toRoomNumber, reason = '' } = req.body || {};
    if (!validRoomNumber(fromRoomNumber) || !validRoomNumber(toRoomNumber) ||
        typeof reason !== 'string' || reason.length > 300) {
        return fail(res, 400, 'Provide valid current and destination room numbers.');
    }
    const fromNum = fromRoomNumber.trim().toUpperCase();
    const toNum = toRoomNumber.trim().toUpperCase();
    if (fromNum === toNum) {
        return fail(res, 400, 'Choose a different destination room number.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [bookings] = await connection.execute(
            `SELECT id, room_type AS roomType, assigned_floor AS floor, status,
                    check_in AS checkIn, check_out AS checkOut
             FROM agh_bookings WHERE booking_reference = ? FOR UPDATE`,
            [req.params.reference]
        );
        const booking = bookings[0];
        if (!booking) {
            await connection.rollback();
            return fail(res, 404, 'Booking not found.');
        }
        if (booking.status !== 'checked_in') {
            await connection.rollback();
            return fail(res, 409, 'Room transfers are only available for checked-in stays.');
        }
        const [currentAssignment] = await connection.execute(
            `SELECT id, room_id AS roomId FROM agh_booking_room_assignments
             WHERE booking_id = ? AND room_number = ? FOR UPDATE`,
            [booking.id, fromNum]
        );
        if (!currentAssignment.length) {
            await connection.rollback();
            return fail(res, 404, `Room ${fromNum} is not assigned to ${req.params.reference}.`);
        }
        const [targetRooms] = await connection.execute(
            `SELECT id, room_number AS roomNumber, room_type AS roomType, floor,
                    housekeeping_status AS housekeepingStatus, is_active AS active
             FROM agh_rooms WHERE room_number = ? FOR UPDATE`,
            [toNum]
        );
        const target = targetRooms[0];
        if (!target) {
            await connection.rollback();
            return fail(res, 404, `Destination room ${toNum} not found.`);
        }
        if (!Boolean(target.active) || target.housekeepingStatus !== 'clean') {
            await connection.rollback();
            return fail(res, 409, `Room ${toNum} must be active and clean for transfer.`);
        }
        if (target.roomType !== booking.roomType || target.floor !== booking.floor) {
            await connection.rollback();
            return fail(res, 409, `Room ${toNum} does not match ${booking.roomType} on ${booking.floor}.`);
        }
        const [conflicts] = await connection.execute(
            `SELECT b.booking_reference AS bookingReference
             FROM agh_booking_room_assignments a
             JOIN agh_bookings b ON b.id = a.booking_id
             WHERE a.room_id = ?
               AND (
                   b.id = ?
                   OR b.status = 'checked_in'
                   OR (b.status = 'confirmed' AND b.check_in < ? AND b.check_out > ?)
               )
             LIMIT 1`,
            [target.id, booking.id, booking.checkOut, booking.checkIn]
        );
        if (conflicts.length) {
            await connection.rollback();
            return fail(res, 409, `Room ${toNum} is already assigned to ${conflicts[0].bookingReference}.`);
        }

        await connection.execute(
            'UPDATE agh_booking_room_assignments SET room_id = ?, room_number = ? WHERE id = ?',
            [target.id, target.roomNumber, currentAssignment[0].id]
        );
        await connection.execute(
            "UPDATE agh_rooms SET housekeeping_status = 'dirty' WHERE id = ?",
            [currentAssignment[0].roomId]
        );
        await createCheckoutCleaningTasks(
            connection,
            [Number(currentAssignment[0].roomId)],
            booking.id,
            req.staffUser.username,
            `Room transfer from ${fromNum} to ${toNum} (${req.params.reference})`
        );
        await recordAuditLog(
            connection,
            req.staffUser,
            'room_transferred',
            'booking',
            req.params.reference,
            `${fromNum} -> ${toNum}${reason.trim() ? ` (${reason.trim()})` : ''}`
        );
        await connection.commit();
        res.json({ saved: true, fromRoomNumber: fromNum, toRoomNumber: toNum });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.get('/api/admin/bookings/:reference/invoice', requireRole('manager', 'reception'), async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT id, booking_reference AS bookingReference, customer_name AS customerName,
                    phone, email, room_type AS roomType, assigned_floor AS floor,
                    guests, room_count AS roomCount, check_in AS checkIn,
                    check_out AS checkOut, nights, nightly_rate AS nightlyRate,
                    total_price AS totalPrice, payment_method AS paymentMethod,
                    payment_status AS paymentStatus, status,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_bookings WHERE booking_reference = ? LIMIT 1`,
            [req.params.reference]
        );
        const booking = rows[0];
        if (!booking) return fail(res, 404, 'Booking not found.');
        res.json(await buildBookingInvoice(booking));
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/menu', requireRole('manager', 'kitchen'), async (req, res, next) => {
    try {
        const [items] = await db.execute(
            `SELECT id, item_type AS type, name, description, category, price, image,
                    is_active AS active
             FROM agh_menu_items ORDER BY item_type, category, name`
        );
        res.json(items.map(item => ({
            ...item,
            id: Number(item.id),
            price: Number(item.price),
            active: Boolean(item.active)
        })));
    } catch (error) {
        next(error);
    }
});

app.post('/api/admin/menu', requireRole('manager', 'kitchen'), async (req, res, next) => {
    const { type, name, description, category, price, image = '' } = req.body || {};
    if (!['food', 'drink'].includes(type) || !stringValue(name, 2, 100) ||
        !stringValue(description, 2, 500) || !menuCategories.includes(category) ||
        !Number.isSafeInteger(price) || price < 1 || price > 1000000 ||
        typeof image !== 'string' || image.length > 500 ||
        !validImageUrl(image)) {
        return fail(res, 400, 'Provide valid menu item details and an HTTPS image URL.');
    }
    try {
        const [result] = await db.execute(
            `INSERT INTO agh_menu_items (item_type, name, description, category, price, image)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [type, name.trim(), description.trim(), category, price, image]
        );
        res.status(201).json({ id: Number(result.insertId) });
    } catch (error) {
        next(error);
    }
});

app.put('/api/admin/menu/:id', requireRole('manager', 'kitchen'), async (req, res, next) => {
    const { type, name, description, category, price, image = '', active } = req.body || {};
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1 || !['food', 'drink'].includes(type) ||
        !stringValue(name, 2, 100) || !stringValue(description, 2, 500) ||
        !menuCategories.includes(category) || !Number.isSafeInteger(price) ||
        price < 1 || price > 1000000 || typeof image !== 'string' || image.length > 500 ||
        !validImageUrl(image) ||
        typeof active !== 'boolean') {
        return fail(res, 400, 'Provide valid menu item details and an HTTPS image URL.');
    }
    try {
        const [result] = await db.execute(
            `UPDATE agh_menu_items
             SET item_type = ?, name = ?, description = ?, category = ?, price = ?, image = ?, is_active = ?
             WHERE id = ?`,
            [type, name.trim(), description.trim(), category, price, image, active, id]
        );
        if (!await existsWhenUnchanged(
            result,
            'SELECT id FROM agh_menu_items WHERE id = ?',
            [id]
        )) return fail(res, 404, 'Menu item not found.');
        res.json({ saved: true });
    } catch (error) {
        next(error);
    }
});

app.patch('/api/admin/menu/:id', requireRole('manager', 'kitchen'), async (req, res, next) => {
    const { active } = req.body || {};
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1 || typeof active !== 'boolean') {
        return fail(res, 400, 'Provide a valid menu item and active state.');
    }
    try {
        const [result] = await db.execute(
            'UPDATE agh_menu_items SET is_active = ? WHERE id = ?',
            [active, id]
        );
        if (!await existsWhenUnchanged(
            result,
            'SELECT id FROM agh_menu_items WHERE id = ?',
            [id]
        )) return fail(res, 404, 'Menu item not found.');
        res.json({ saved: true });
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/orders', requireRole('manager', 'kitchen'), async (req, res, next) => {
    try {
        const [orders] = await db.execute(
            `SELECT id, order_number AS orderNumber, customer_name AS customerName, phone,
                    service_type AS serviceType, room_number AS roomNumber,
                    table_number AS tableNumber, total_price AS totalPrice, status,
                    created_at AS createdAt
             FROM agh_restaurant_orders ORDER BY created_at DESC LIMIT 200`
        );
        const itemsByOrder = new Map();
        if (orders.length) {
            const ids = orders.map(order => Number(order.id));
            const placeholders = ids.map(() => '?').join(',');
            const [items] = await db.execute(
                `SELECT order_id AS orderId, item_name AS name, unit_price AS unitPrice, quantity
                 FROM agh_restaurant_order_items
                 WHERE order_id IN (${placeholders})
                 ORDER BY id`,
                ids
            );
            items.forEach(item => {
                const key = Number(item.orderId);
                if (!itemsByOrder.has(key)) itemsByOrder.set(key, []);
                itemsByOrder.get(key).push({
                    name: item.name,
                    unitPrice: Number(item.unitPrice),
                    quantity: Number(item.quantity)
                });
            });
        }
        res.json(orders.map(order => ({
            ...order,
            totalPrice: Number(order.totalPrice),
            items: itemsByOrder.get(Number(order.id)) || []
        })));
    } catch (error) {
        next(error);
    }
});

app.patch('/api/admin/orders/:number', requireRole('manager', 'kitchen'), async (req, res, next) => {
    const { status } = req.body || {};
    if (!['pending', 'accepted', 'preparing', 'ready', 'served', 'completed', 'cancelled'].includes(status)) {
        return fail(res, 400, 'Choose a valid restaurant order status.');
    }
    try {
        const [rows] = await db.execute(
            'SELECT status FROM agh_restaurant_orders WHERE order_number = ? LIMIT 1',
            [req.params.number]
        );
        const current = rows[0];
        if (!current) return fail(res, 404, 'Restaurant order not found.');

        const allowedOrderTransitions = {
            pending: ['pending', 'accepted', 'preparing', 'cancelled'],
            accepted: ['accepted', 'preparing', 'ready', 'cancelled'],
            preparing: ['preparing', 'ready', 'cancelled'],
            ready: ['ready', 'served', 'completed', 'cancelled'],
            served: ['served', 'completed'],
            completed: ['completed'],
            cancelled: ['cancelled']
        };
        if (!allowedOrderTransitions[current.status] ||
            !allowedOrderTransitions[current.status].includes(status)) {
            return fail(res, 409, `Order cannot move from ${current.status} to ${status}.`);
        }

        await db.execute(
            'UPDATE agh_restaurant_orders SET status = ? WHERE order_number = ?',
            [status, req.params.number]
        );
        res.json({ saved: true });
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/reviews', requireRole('manager', 'reception'), async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT id, guest_name AS guestName, rating, review_text AS reviewText,
                    status, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_reviews ORDER BY created_at DESC LIMIT 300`
        );
        res.json(rows.map(row => ({ ...row, id: Number(row.id), rating: Number(row.rating) })));
    } catch (error) {
        next(error);
    }
});

app.patch('/api/admin/reviews/:id', requireRole('manager', 'reception'), async (req, res, next) => {
    const { status } = req.body || {};
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1 || !['pending', 'published', 'rejected'].includes(status)) {
        return fail(res, 400, 'Choose a valid review and moderation status.');
    }
    try {
        const [result] = await db.execute(
            'UPDATE agh_reviews SET status = ? WHERE id = ?',
            [status, id]
        );
        if (!await existsWhenUnchanged(
            result,
            'SELECT id FROM agh_reviews WHERE id = ?',
            [id]
        )) return fail(res, 404, 'Review not found.');
        res.json({ saved: true });
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/payments', requireRole('manager', 'reception'), async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT p.id, p.receipt_number AS receiptNumber, p.payment_type AS paymentType,
                    p.method, p.amount, p.reference_code AS referenceCode, p.notes,
                    p.recorded_by AS recordedBy, p.paid_at AS paidAt,
                    DATE_FORMAT(p.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
                    b.booking_reference AS bookingReference, b.customer_name AS bookingGuest,
                    o.order_number AS orderNumber, o.customer_name AS orderGuest
             FROM agh_payments p
             LEFT JOIN agh_bookings b ON b.id = p.booking_id
             LEFT JOIN agh_restaurant_orders o ON o.id = p.order_id
             ORDER BY p.paid_at DESC, p.id DESC LIMIT 200`
        );
        res.json(rows.map(row => ({
            ...row,
            id: Number(row.id),
            amount: Number(row.amount)
        })));
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/payment-intents', requireRole('manager', 'reception'), async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT i.id, i.tx_ref AS txRef, i.provider, i.amount, i.currency,
                    i.status, i.chapa_reference AS chapaReference, i.gateway_status AS gatewayStatus,
                    DATE_FORMAT(i.expires_at, '%Y-%m-%d %H:%i:%s') AS expiresAt,
                    DATE_FORMAT(i.verified_at, '%Y-%m-%d %H:%i:%s') AS verifiedAt,
                    DATE_FORMAT(i.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
                    b.booking_reference AS bookingReference, b.customer_name AS customerName,
                    b.payment_status AS bookingPaymentStatus
             FROM agh_payment_intents i
             JOIN agh_bookings b ON b.id = i.booking_id
             ORDER BY i.id DESC LIMIT 200`
        );
        res.json(rows.map(row => ({
            ...row,
            id: Number(row.id),
            amount: Number(row.amount),
            status: row.status === 'pending' && isIntentExpired(row.expiresAt) ? 'expired' : row.status
        })));
    } catch (error) {
        next(error);
    }
});

app.post('/api/admin/payments', requireRole('manager', 'reception'), async (req, res, next) => {
    const {
        targetType,
        reference,
        paymentType = 'payment',
        method,
        amount,
        referenceCode = '',
        notes = '',
        paidAt = hotelToday()
    } = req.body || {};
    if (!['booking', 'order'].includes(targetType) || !stringValue(reference, 5, 24) ||
        !['payment', 'refund'].includes(paymentType) || !paymentMethods.includes(method) ||
        !Number.isSafeInteger(amount) || amount < 1 || amount > 100000000 ||
        typeof referenceCode !== 'string' || referenceCode.length > 80 ||
        typeof notes !== 'string' || notes.length > 300 || !validDate(paidAt)) {
        return fail(res, 400, 'Provide valid payment target, type, method, amount, and date.');
    }

    const normalizedRef = reference.trim().toUpperCase();
    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();

        let bookingId = null;
        let orderId = null;
        let nextBookingPaymentStatus = null;

        if (targetType === 'booking') {
            const [bookings] = await connection.execute(
                'SELECT id, status, total_price AS totalPrice, payment_status AS paymentStatus FROM agh_bookings WHERE booking_reference = ? FOR UPDATE',
                [normalizedRef]
            );
            const booking = bookings[0];
            if (!booking) {
                await connection.rollback();
                return fail(res, 404, 'Booking not found.');
            }
            if (paymentType === 'payment' && ['cancelled', 'rejected', 'no_show'].includes(booking.status)) {
                await connection.rollback();
                return fail(res, 409, 'Cannot record a new payment for a cancelled, rejected, or no-show booking.');
            }
            bookingId = booking.id;
            const [[totals]] = await connection.execute(
                `SELECT COALESCE(SUM(CASE WHEN payment_type = 'payment' THEN amount ELSE 0 END), 0) AS totalPaid,
                        COALESCE(SUM(CASE WHEN payment_type = 'refund' THEN amount ELSE 0 END), 0) AS totalRefunded
                 FROM agh_payments WHERE booking_id = ?`,
                [bookingId]
            );
            const prevPaid = Number(totals.totalPaid);
            const prevRefunded = Number(totals.totalRefunded);
            const prevNet = prevPaid - prevRefunded;
            if (paymentType === 'refund' && amount > prevNet) {
                await connection.rollback();
                return fail(res, 409, 'Refund amount cannot exceed net payments received for this booking.');
            }
            const nextPaid = prevPaid + (paymentType === 'payment' ? amount : 0);
            const nextRefunded = prevRefunded + (paymentType === 'refund' ? amount : 0);
            const nextNet = nextPaid - nextRefunded;
            nextBookingPaymentStatus = nextNet >= Number(booking.totalPrice)
                ? 'paid'
                : (nextRefunded > 0 && nextNet <= 0 ? 'refunded' : 'pending');
        } else {
            const [orders] = await connection.execute(
                'SELECT id, status, total_price AS totalPrice FROM agh_restaurant_orders WHERE order_number = ? FOR UPDATE',
                [normalizedRef]
            );
            const order = orders[0];
            if (!order) {
                await connection.rollback();
                return fail(res, 404, 'Restaurant order not found.');
            }
            if (paymentType === 'payment' && order.status === 'cancelled') {
                await connection.rollback();
                return fail(res, 409, 'Cannot record a new payment for a cancelled restaurant order.');
            }
            orderId = order.id;
            const [[totals]] = await connection.execute(
                `SELECT COALESCE(SUM(CASE WHEN payment_type = 'payment' THEN amount ELSE 0 END), 0) AS totalPaid,
                        COALESCE(SUM(CASE WHEN payment_type = 'refund' THEN amount ELSE 0 END), 0) AS totalRefunded
                 FROM agh_payments WHERE order_id = ?`,
                [orderId]
            );
            const prevNet = Number(totals.totalPaid) - Number(totals.totalRefunded);
            if (paymentType === 'refund' && amount > prevNet) {
                await connection.rollback();
                return fail(res, 409, 'Refund amount cannot exceed net payments received for this order.');
            }
        }

        const receiptNumber = createReference('RCPT');
        const [insert] = await connection.execute(
            `INSERT INTO agh_payments
                (receipt_number, booking_id, order_id, payment_type, method, amount, reference_code, notes, recorded_by, paid_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [receiptNumber, bookingId, orderId, paymentType, method, amount,
                referenceCode.trim(), notes.trim(), req.staffUser.username, paidAt]
        );
        if (bookingId && nextBookingPaymentStatus) {
            await connection.execute(
                'UPDATE agh_bookings SET payment_status = ? WHERE id = ?',
                [nextBookingPaymentStatus, bookingId]
            );
        }
        await recordAuditLog(
            connection,
            req.staffUser,
            `payment_${paymentType}_recorded`,
            targetType,
            normalizedRef,
            `${receiptNumber} · ${amount} ETB · ${method}`
        );
        await connection.commit();
        res.status(201).json({
            id: Number(insert.insertId),
            receiptNumber,
            paymentStatus: nextBookingPaymentStatus
        });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.get('/api/admin/expenses', requireRole('manager'), async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT id, category, title, amount, expense_date AS expenseDate,
                    notes, recorded_by AS recordedBy,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_expenses ORDER BY expense_date DESC, id DESC LIMIT 200`
        );
        res.json(rows.map(row => ({
            ...row,
            id: Number(row.id),
            amount: Number(row.amount)
        })));
    } catch (error) {
        next(error);
    }
});

app.post('/api/admin/expenses', requireRole('manager'), async (req, res, next) => {
    const {
        category,
        title,
        amount,
        expenseDate = hotelToday(),
        notes = ''
    } = req.body || {};
    if (!expenseCategories.includes(category) || !stringValue(title, 2, 120) ||
        !Number.isSafeInteger(amount) || amount < 1 || amount > 100000000 ||
        !validDate(expenseDate) || typeof notes !== 'string' || notes.length > 300) {
        return fail(res, 400, 'Provide a valid expense category, title, amount, and date.');
    }
    try {
        const [result] = await db.execute(
            `INSERT INTO agh_expenses (category, title, amount, expense_date, notes, recorded_by)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [category, title.trim(), amount, expenseDate, notes.trim(), req.staffUser.username]
        );
        await recordAuditLog(db, req.staffUser, 'expense_recorded', 'expense', result.insertId, `${category}: ${title.trim()} (${amount} ETB)`);
        res.status(201).json({ id: Number(result.insertId) });
    } catch (error) {
        next(error);
    }
});

app.delete('/api/admin/expenses/:id', requireRole('manager'), async (req, res, next) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
        return fail(res, 400, 'Invalid expense ID.');
    }
    try {
        const [result] = await db.execute('DELETE FROM agh_expenses WHERE id = ?', [id]);
        if (!result.affectedRows) return fail(res, 404, 'Expense not found.');
        await recordAuditLog(db, req.staffUser, 'expense_deleted', 'expense', id, '');
        res.json({ deleted: true });
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/reports/finance', requireRole('manager'), async (req, res, next) => {
    const today = hotelToday();
    const defaultFrom = `${today.slice(0, 7)}-01`;
    const from = typeof req.query.from === 'string' && req.query.from ? req.query.from : defaultFrom;
    const to = typeof req.query.to === 'string' && req.query.to ? req.query.to : today;
    if (!validDate(from) || !validDate(to) || to < from) {
        return fail(res, 400, 'Choose a valid reporting date range.');
    }
    try {
        const [[paymentTotals]] = await db.execute(
            `SELECT COALESCE(SUM(CASE WHEN booking_id IS NOT NULL AND payment_type = 'payment' THEN amount ELSE 0 END), 0) AS roomCollected,
                    COALESCE(SUM(CASE WHEN order_id IS NOT NULL AND payment_type = 'payment' THEN amount ELSE 0 END), 0) AS restaurantCollected,
                    COALESCE(SUM(CASE WHEN payment_type = 'refund' THEN amount ELSE 0 END), 0) AS refundsTotal
             FROM agh_payments
             WHERE paid_at BETWEEN ? AND ?`,
            [from, to]
        );
        const [[billedBookings]] = await db.execute(
            `SELECT COALESCE(SUM(total_price), 0) AS bookedRoomValue,
                    COUNT(*) AS activeBookingCount
             FROM agh_bookings
             WHERE status IN ('confirmed', 'checked_in', 'checked_out')
               AND check_in BETWEEN ? AND ?`,
            [from, to]
        );
        const [[billedOrders]] = await db.execute(
            `SELECT COALESCE(SUM(total_price), 0) AS restaurantOrderValue,
                    COUNT(*) AS orderCount
             FROM agh_restaurant_orders
             WHERE status <> 'cancelled'
               AND DATE(created_at) BETWEEN ? AND ?`,
            [from, to]
        );
        const [[outstandingStats]] = await db.execute(
            `SELECT COALESCE(SUM(GREATEST(0, CAST(b.total_price AS SIGNED) - COALESCE(p.net_paid, 0))), 0) AS outstandingBalance
             FROM agh_bookings b
             LEFT JOIN (
                 SELECT booking_id,
                        SUM(CASE WHEN payment_type = 'payment' THEN CAST(amount AS SIGNED) ELSE -CAST(amount AS SIGNED) END) AS net_paid
                 FROM agh_payments
                 WHERE booking_id IS NOT NULL
                 GROUP BY booking_id
             ) p ON p.booking_id = b.id
             WHERE b.status IN ('pending', 'confirmed', 'checked_in', 'checked_out')`
        );
        const [expenseByCategory] = await db.execute(
            `SELECT category, COALESCE(SUM(amount), 0) AS total
             FROM agh_expenses
             WHERE expense_date BETWEEN ? AND ?
             GROUP BY category
             ORDER BY total DESC`,
            [from, to]
        );
        const [[inventoryStats]] = await db.execute(
            'SELECT COALESCE(SUM(total_units), 0) AS totalBookableUnits FROM agh_room_inventory'
        );
        const [[occupiedTodayStats]] = await db.execute(
            `SELECT COALESCE(SUM(room_count), 0) AS occupiedUnits
             FROM agh_bookings
             WHERE status IN ('confirmed', 'checked_in')
               AND check_in <= ? AND check_out > ?`,
            [today, today]
        );

        const roomCollected = Number(paymentTotals.roomCollected);
        const restaurantCollected = Number(paymentTotals.restaurantCollected);
        const refundsTotal = Number(paymentTotals.refundsTotal);
        const netCollectedRevenue = roomCollected + restaurantCollected - refundsTotal;
        const expensesByCategory = expenseByCategory.map(row => ({
            category: row.category,
            total: Number(row.total)
        }));
        const totalExpenses = expensesByCategory.reduce((sum, row) => sum + row.total, 0);
        const totalBookableUnits = Number(inventoryStats.totalBookableUnits);
        const occupiedUnitsToday = Number(occupiedTodayStats.occupiedUnits);
        const occupancyRatePercent = totalBookableUnits > 0
            ? Math.min(100, Math.round((occupiedUnitsToday / totalBookableUnits) * 100))
            : 0;

        res.json({
            from,
            to,
            roomCollected,
            restaurantCollected,
            refundsTotal,
            netCollectedRevenue,
            bookedRoomValue: Number(billedBookings.bookedRoomValue),
            activeBookingCount: Number(billedBookings.activeBookingCount),
            restaurantOrderValue: Number(billedOrders.restaurantOrderValue),
            orderCount: Number(billedOrders.orderCount),
            totalExpenses,
            netProfit: netCollectedRevenue - totalExpenses,
            outstandingBalance: Number(outstandingStats.outstandingBalance),
            totalBookableUnits,
            occupiedUnitsToday,
            occupancyRatePercent,
            expensesByCategory
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/chapa/status', requireRole('manager'), (req, res) => {
    const baseUrl = resolveAppBaseUrl(req);
    const parsedBase = new URL(baseUrl);
    const isLocalhost = ['localhost', '127.0.0.1', '::1'].includes(parsedBase.hostname);
    const appBaseUrlConfigured = Boolean((process.env.APP_BASE_URL || '').trim());
    res.json({
        secretConfigured: chapaConfigured(),
        webhookSecretConfigured: chapaWebhookConfigured(),
        mode: chapaMode(),
        sandboxGuardBlocked: Boolean(chapaSandboxGuardError()),
        appBaseUrlConfigured,
        appBaseUrl: baseUrl,
        callbackUrl: `${baseUrl}/api/payments/chapa/webhook`,
        returnUrlTemplate: `${baseUrl}/account?chapa_tx_ref={tx_ref}`,
        callbackReachablePublicly: parsedBase.protocol === 'https:' && !isLocalhost
    });
});

app.get('/api/admin/migrations', requireRole('manager'), async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT version, description, DATE_FORMAT(applied_at, '%Y-%m-%d %H:%i:%s') AS appliedAt
             FROM agh_schema_migrations
             ORDER BY version ASC`
        );
        res.json(rows);
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/audit-logs', requireRole('manager'), async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT id, actor_username AS actorUsername, actor_role AS actorRole,
                    action, target_type AS targetType, target_id AS targetId,
                    details, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_audit_logs ORDER BY id DESC LIMIT 100`
        );
        res.json(rows.map(row => ({ ...row, id: Number(row.id) })));
    } catch (error) {
        next(error);
    }
});

app.use('/api', (req, res) => fail(res, 404, 'API endpoint not found.'));
app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (req.path.startsWith('/api/')) {
        if (error instanceof SyntaxError && error.status === 400 && 'body' in error) {
            return fail(res, 400, 'Request body must be valid JSON.');
        }
        console.error('API request failed:', error.code || error.name || 'unknown error');
        return fail(res, 500, 'The request could not be completed. Please try again later.');
    }
    console.error('HTTP request failed:', error.code || error.name || 'unknown error');
    res.status(500).send('The request could not be completed.');
});

async function start() {
    if (!process.env.DB_HOST || !process.env.DB_USER || !process.env.DB_NAME ||
        process.env.DB_PASSWORD === undefined) {
        throw new Error('Set DB_HOST, DB_USER, DB_PASSWORD, and DB_NAME in the environment.');
    }
    await createSchema();
    await runMigrations();
    app.listen(PORT, () => {
        console.log(`Aderavanta Hotel Server running on port ${PORT}`);
        if (!adminConfigured()) {
            console.warn('Admin dashboard is disabled until ADMIN_USERNAME and ADMIN_PASSWORD are configured.');
        }
        const mode = chapaMode();
        if (mode === 'unconfigured') {
            console.warn('Chapa online payments are disabled until CHAPA_SECRET_KEY is configured.');
        } else {
            console.log(`Chapa payment gateway configured in ${mode.toUpperCase()} mode (webhook secret: ${chapaWebhookConfigured() ? 'configured' : 'missing'}).`);
        }
        if (chapaSandboxGuardError()) {
            console.warn(chapaSandboxGuardError());
        }
    });
}

if (require.main === module) {
    start().catch(error => {
        console.error('Unable to start hotel server:', error.code || error.message);
        process.exitCode = 1;
    });
}

module.exports = {
    app,
    createSchema,
    runMigrations,
    schemaMigrations,
    ensureColumn,
    ensureIndex,
    db,
    adminSessions,
    customerSessions,
    chapaClient
};
