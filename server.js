const crypto = require('crypto');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const path = require('path');
const express = require('express');
const mysql = require('mysql2/promise');
const { inventoryPhase6Migration, inventoryPhase53Migration } = require('./inventory-schema');
const { registerInventoryRoutes } = require('./inventory');
const { MENU_CATEGORIES: menuCategories } = require('./scripts/demo-menu-catalog');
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

function isDemoDataMode() {
    return process.env.NODE_ENV === 'development' &&
        process.env.DB_NAME === 'hotel_reservation_dev' &&
        process.env.DEMO_DATA_MODE === 'true' &&
        ['localhost', '127.0.0.1', '::1'].includes((process.env.DB_HOST || '').toLowerCase());
}

function assertDatabaseTarget(environment) {
    if (environment.NODE_ENV === 'development' &&
        (environment.DB_HOST !== 'localhost' ||
            environment.DB_NAME !== 'hotel_reservation_dev' ||
            environment.DEMO_DATA_MODE !== 'true')) {
        throw new Error(
            'Development mode requires DB_HOST=localhost, DB_NAME=hotel_reservation_dev, and DEMO_DATA_MODE=true.'
        );
    }
    if (environment.NODE_ENV === 'production' &&
        (environment.DB_NAME === 'hotel_reservation_dev' || environment.DEMO_DATA_MODE === 'true')) {
        throw new Error('Production mode cannot use the development database or demo-data mode.');
    }
}

function assertDatabaseConfiguration(environment = process.env) {
    if (!['development', 'production'].includes(environment.NODE_ENV)) {
        throw new Error('Set NODE_ENV explicitly to development or production.');
    }
    assertDatabaseTarget(environment);
    if (!environment.DB_HOST || !environment.DB_USER || !environment.DB_NAME ||
        environment.DB_PASSWORD === undefined) {
        throw new Error('Set DB_HOST, DB_USER, DB_PASSWORD, and DB_NAME in the environment.');
    }
    return true;
}

function listenApplication(onListening, environment = process.env) {
    const port = Number(environment.PORT) || PORT;
    if (environment.NODE_ENV === 'development') {
        return app.listen(port, '127.0.0.1', onListening);
    }
    return app.listen(port, '0.0.0.0', onListening);
}

if (process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'production') {
    assertDatabaseTarget(process.env);
}

const staffRoles = [
    'manager', 'reception', 'kitchen', 'housekeeping', 'maintenance',
    'inventory_manager', 'storekeeper', 'purchasing_officer', 'accountant'
];
const housekeepingStatuses = ['clean', 'dirty', 'cleaning', 'inspecting', 'maintenance', 'out_of_service'];
const operationalRoomStatuses = ['available', 'reserved', 'occupied', 'cleaning', 'maintenance', 'out_of_service'];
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
const otherIncomeCategories = ['Event & Banquet', 'Spa & Wellness', 'Laundry Service', 'Airport Shuttle', 'Conference Hall', 'Parking & Misc', 'Other'];
const chapaIntentStatuses = ['pending', 'paid', 'failed', 'cancelled', 'expired'];
const notificationCategories = ['booking', 'payment', 'order', 'review', 'inventory', 'system'];

function computeFinanceHash(payload) {
    return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function compactNotificationDedupKey(rawKey) {
    if (rawKey === undefined || rawKey === null || rawKey === '') return null;
    const text = String(rawKey).trim();
    if (!text) return null;
    if (text.length <= 80) return text;
    return `${text.slice(0, 60)}:${crypto.createHash('sha256').update(text).digest('hex').slice(0, 19)}`;
}
const MAX_RESTAURANT_SPECIAL_INSTRUCTIONS_LENGTH = 500;
const chapaClient = {
    baseUrl: process.env.CHAPA_BASE_URL || 'https://api.chapa.co/v1',
    fetch: (...args) => globalThis.fetch(...args)
};
const adminSessions = new Map();
const loginAttempts = new Map();
const adminAccountAttempts = new Map();
const customerSessions = new Map();
const customerLoginAttempts = new Map();
const customerAccountAttempts = new Map();
const lookupAttempts = new Map();
const publicMutationAttempts = new Map();
const recentBookingIdempotency = new Map();

const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const ADMIN_SESSION_IDLE_MS = 2 * 60 * 60 * 1000;
const CUSTOMER_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const CUSTOMER_SESSION_IDLE_MS = 6 * 60 * 60 * 1000;
const SESSION_ACTIVITY_SYNC_INTERVAL_MS = 60 * 1000;
const BOOT_NODE_ENV = process.env.NODE_ENV;
let sessionPersistenceOverride = null;

function isSessionPersistenceActive() {
    if (sessionPersistenceOverride !== null) return Boolean(sessionPersistenceOverride);
    return BOOT_NODE_ENV === 'development' || BOOT_NODE_ENV === 'production';
}

function setSessionPersistenceForTests(enabled) {
    sessionPersistenceOverride = enabled === null ? null : Boolean(enabled);
}

function hashSessionToken(sessionId) {
    return crypto.createHash('sha256').update(String(sessionId || '')).digest('hex');
}

function resolveDatabaseSslConfig(environment = process.env) {
    if (String(environment.DB_SSL || '').toLowerCase() !== 'true') {
        return undefined;
    }
    const inlineCa = typeof environment.DB_SSL_CA === 'string'
        ? environment.DB_SSL_CA.replace(/\\n/g, '\n').trim()
        : '';
    if (inlineCa) {
        return { ca: inlineCa, rejectUnauthorized: true };
    }
    const caPath = typeof environment.DB_SSL_CA_PATH === 'string'
        ? environment.DB_SSL_CA_PATH.trim()
        : '';
    if (caPath) {
        const caContent = fsSync.readFileSync(path.resolve(caPath), 'utf8').trim();
        if (!caContent) {
            throw new Error('DB_SSL_CA_PATH points to an empty CA certificate file.');
        }
        return { ca: caContent, rejectUnauthorized: true };
    }
    return { rejectUnauthorized: true };
}

const db = mysql.createPool({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    connectTimeout: 10000,
    enableKeepAlive: true,
    charset: 'utf8mb4',
    dateStrings: true,
    decimalNumbers: true,
    ssl: resolveDatabaseSslConfig(process.env)
});

app.disable('x-powered-by');
if (process.env.NODE_ENV === 'production' || process.env.TRUST_PROXY === 'true') {
    app.set('trust proxy', 1);
}
app.use(function setSecurityHeaders(req, res, next) {
    const headers = {
        'Content-Security-Policy': [
            "default-src 'self'",
            "script-src 'self'",
            "style-src 'self' https://fonts.googleapis.com",
            "font-src 'self' https://fonts.gstatic.com data:",
            "img-src 'self' https://images.unsplash.com data: blob:",
            "connect-src 'self'",
            "frame-src https://www.google.com https://maps.google.com",
            "form-action 'self' https://checkout.chapa.co",
            "frame-ancestors 'self'",
            "object-src 'none'",
            "base-uri 'self'"
        ].join('; '),
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'X-Frame-Options': 'SAMEORIGIN',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'X-DNS-Prefetch-Control': 'off',
        'Vary': 'Origin'
    };
    if (process.env.NODE_ENV === 'production') {
        headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
    }
    res.set(headers);
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    next();
});
app.use(function enforceOriginAndCsrf(req, res, next) {
    if (req.path === '/api/payments/chapa/webhook') return next();
    const rawOrigin = req.get('origin');
    const rawReferer = req.get('referer');
    const host = (req.get('host') || '').trim();
    if (!rawOrigin && !rawReferer) return next();

    const allowedOrigins = new Set();
    if (host) {
        allowedOrigins.add(`http://${host}`);
        allowedOrigins.add(`https://${host}`);
    }
    const appBase = (process.env.APP_BASE_URL || '').trim();
    if (appBase) {
        try {
            allowedOrigins.add(new URL(appBase).origin);
        } catch (error) {
            // Ignore invalid optional APP_BASE_URL
        }
    }

    const extractOrigin = value => {
        if (!value || value === 'null') return null;
        try {
            return new URL(value).origin;
        } catch (error) {
            return null;
        }
    };

    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
    const isProtectedGet = req.path.startsWith('/api/admin') || req.path.startsWith('/api/customer');

    if (rawOrigin !== undefined) {
        const origin = extractOrigin(rawOrigin);
        if ((isMutation || isProtectedGet) && (!origin || !allowedOrigins.has(origin))) {
            return res.status(403).json({ error: 'Cross-origin request rejected.' });
        }
    } else if (isMutation && rawReferer) {
        const refOrigin = extractOrigin(rawReferer);
        if (!refOrigin || !allowedOrigins.has(refOrigin)) {
            return res.status(403).json({ error: 'Cross-site request rejected.' });
        }
    }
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
            price DECIMAL(12,2) UNSIGNED NOT NULL,
            image VARCHAR(500) NOT NULL DEFAULT '',
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            is_available BOOLEAN NOT NULL DEFAULT TRUE,
            is_demo BOOLEAN NOT NULL DEFAULT FALSE,
            demo_key VARCHAR(60) NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            KEY ix_agh_menu_category (category),
            KEY ix_agh_menu_type_active (item_type, is_active, is_available),
            UNIQUE KEY uq_agh_menu_demo_key (demo_key)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS agh_restaurant_orders (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            order_number VARCHAR(24) NOT NULL UNIQUE,
            customer_name VARCHAR(80) NOT NULL,
            phone VARCHAR(20) NOT NULL,
            service_type VARCHAR(20) NOT NULL,
            room_number VARCHAR(12) NOT NULL DEFAULT '',
            table_number SMALLINT UNSIGNED NULL,
            special_instructions VARCHAR(500) NULL,
            total_price DECIMAL(22,2) UNSIGNED NOT NULL,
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
            unit_price DECIMAL(12,2) UNSIGNED NOT NULL,
            quantity TINYINT UNSIGNED NOT NULL,
            KEY ix_agh_order_item_menu (menu_item_id),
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
    },
    inventoryPhase6Migration,
    {
        version: '20261204_004_restaurant_menu_management',
        description: 'Add managed restaurant categories, availability, demo markers, and decimal prices',
        async up(executor, helpers) {
            await executor.query(
                `CREATE TABLE IF NOT EXISTS agh_menu_categories (
                    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                    name VARCHAR(60) NOT NULL UNIQUE,
                    is_active BOOLEAN NOT NULL DEFAULT TRUE,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
            );
            await helpers.ensureColumn(
                executor,
                'agh_menu_items',
                'is_available',
                'BOOLEAN NOT NULL DEFAULT TRUE'
            );
            await helpers.ensureColumn(
                executor,
                'agh_menu_items',
                'is_demo',
                'BOOLEAN NOT NULL DEFAULT FALSE'
            );
            await helpers.ensureColumn(executor, 'agh_menu_items', 'demo_key', 'VARCHAR(60) NULL');
            await helpers.ensureIndex(
                executor,
                'agh_menu_items',
                'uq_agh_menu_demo_key',
                'UNIQUE KEY uq_agh_menu_demo_key (demo_key)'
            );
            await helpers.ensureIndex(
                executor,
                'agh_menu_items',
                'ix_agh_menu_category',
                'KEY ix_agh_menu_category (category)'
            );
            await helpers.ensureIndex(
                executor,
                'agh_restaurant_order_items',
                'ix_agh_order_item_menu',
                'KEY ix_agh_order_item_menu (menu_item_id)'
            );
            await executor.query(
                'ALTER TABLE agh_menu_items MODIFY COLUMN price DECIMAL(12,2) UNSIGNED NOT NULL'
            );
            await executor.query(
                'ALTER TABLE agh_restaurant_orders MODIFY COLUMN total_price DECIMAL(22,2) UNSIGNED NOT NULL'
            );
            await executor.query(
                'ALTER TABLE agh_restaurant_order_items MODIFY COLUMN unit_price DECIMAL(12,2) UNSIGNED NOT NULL'
            );
            await executor.query(
                `INSERT IGNORE INTO agh_menu_categories (name)
                 SELECT DISTINCT category FROM agh_menu_items WHERE category <> ''`
            );
            for (const category of menuCategories) {
                await executor.execute(
                    'INSERT IGNORE INTO agh_menu_categories (name) VALUES (?)',
                    [category]
                );
            }
        }
    },
    {
        version: '20261204_005_restaurant_order_special_instructions',
        description: 'Add optional special instructions to restaurant orders',
        async up(executor, helpers) {
            await helpers.ensureColumn(
                executor,
                'agh_restaurant_orders',
                'special_instructions',
                'VARCHAR(500) NULL'
            );
        }
    },
    {
        version: '20261204_006_customer_feedback_reviews',
        description: 'Extend reviews with verified stays, category ratings, and hotel responses',
        async up(executor, helpers) {
            for (const [columnName, definition] of [
                ['customer_id', 'BIGINT UNSIGNED NULL'],
                ['booking_id', 'BIGINT UNSIGNED NULL'],
                ['cleanliness_rating', 'TINYINT UNSIGNED NULL'],
                ['service_rating', 'TINYINT UNSIGNED NULL'],
                ['food_rating', 'TINYINT UNSIGNED NULL'],
                ['admin_response', 'VARCHAR(1000) NULL'],
                ['responded_at', 'DATETIME NULL']
            ]) {
                await helpers.ensureColumn(executor, 'agh_reviews', columnName, definition);
            }
            await helpers.ensureIndex(
                executor,
                'agh_reviews',
                'uq_agh_reviews_booking',
                'UNIQUE KEY uq_agh_reviews_booking (booking_id)'
            );
            await helpers.ensureIndex(
                executor,
                'agh_reviews',
                'ix_agh_reviews_customer_created',
                'KEY ix_agh_reviews_customer_created (customer_id, created_at)'
            );
            await helpers.ensureForeignKey(
                executor,
                'agh_reviews',
                'fk_agh_reviews_customer',
                'FOREIGN KEY (customer_id) REFERENCES agh_customers (id) ON DELETE SET NULL'
            );
            await helpers.ensureForeignKey(
                executor,
                'agh_reviews',
                'fk_agh_reviews_booking',
                'FOREIGN KEY (booking_id) REFERENCES agh_bookings (id) ON DELETE SET NULL'
            );
        }
    },
    {
        version: '20261206_007_phase8_integration',
        description: 'Add notifications table, room-service booking link, and other-income ledger columns for Phase 8',
        async up(executor, helpers) {
            await executor.query(
                `CREATE TABLE IF NOT EXISTS agh_notifications (
                    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                    recipient_scope VARCHAR(20) NOT NULL,
                    target_role VARCHAR(64) NOT NULL DEFAULT '',
                    customer_id BIGINT UNSIGNED NULL,
                    category VARCHAR(32) NOT NULL,
                    title VARCHAR(120) NOT NULL,
                    message VARCHAR(500) NOT NULL,
                    reference_type VARCHAR(40) NOT NULL DEFAULT '',
                    reference_id VARCHAR(64) NOT NULL DEFAULT '',
                    dedup_key VARCHAR(80) NULL UNIQUE,
                    is_read BOOLEAN NOT NULL DEFAULT FALSE,
                    read_at DATETIME NULL,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    KEY ix_agh_notif_scope_read_created (recipient_scope, is_read, created_at),
                    KEY ix_agh_notif_customer_created (customer_id, is_read, created_at),
                    KEY ix_agh_notif_role_created (target_role, is_read, created_at),
                    CONSTRAINT fk_agh_notifications_customer FOREIGN KEY (customer_id)
                        REFERENCES agh_customers (id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
            );
            await helpers.ensureColumn(
                executor,
                'agh_restaurant_orders',
                'booking_id',
                'BIGINT UNSIGNED NULL'
            );
            await helpers.ensureIndex(
                executor,
                'agh_restaurant_orders',
                'ix_agh_orders_booking',
                'KEY ix_agh_orders_booking (booking_id)'
            );
            await helpers.ensureForeignKey(
                executor,
                'agh_restaurant_orders',
                'fk_agh_orders_booking',
                'FOREIGN KEY (booking_id) REFERENCES agh_bookings (id) ON DELETE SET NULL'
            );
            await helpers.ensureColumn(
                executor,
                'agh_payments',
                'income_category',
                'VARCHAR(60) NULL'
            );
            await helpers.ensureColumn(
                executor,
                'agh_payments',
                'income_title',
                'VARCHAR(120) NULL'
            );
            await helpers.ensureIndex(
                executor,
                'agh_payments',
                'ix_agh_payments_income_category',
                'KEY ix_agh_payments_income_category (income_category)'
            );
        }
    },
    {
        version: '20261206_008_phase8_operations',
        description: 'Add booking check-in/out audit timestamps, room status history, and room inspection records for Phase 8.3',
        async up(executor, helpers) {
            for (const [columnName, definition] of [
                ['checked_in_at', 'DATETIME NULL'],
                ['checked_in_by', 'VARCHAR(100) NULL'],
                ['checked_out_at', 'DATETIME NULL'],
                ['checked_out_by', 'VARCHAR(100) NULL']
            ]) {
                await helpers.ensureColumn(executor, 'agh_bookings', columnName, definition);
            }
            await helpers.ensureIndex(
                executor,
                'agh_bookings',
                'ix_agh_bookings_dates_status',
                'KEY ix_agh_bookings_dates_status (status, check_in, check_out)'
            );
            await executor.query(
                `CREATE TABLE IF NOT EXISTS agh_room_status_history (
                    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                    room_id BIGINT UNSIGNED NOT NULL,
                    booking_id BIGINT UNSIGNED NULL,
                    source_module VARCHAR(40) NOT NULL,
                    previous_operational_status VARCHAR(30) NOT NULL DEFAULT '',
                    next_operational_status VARCHAR(30) NOT NULL,
                    previous_housekeeping_status VARCHAR(20) NOT NULL DEFAULT '',
                    next_housekeeping_status VARCHAR(20) NOT NULL,
                    changed_by VARCHAR(100) NOT NULL DEFAULT '',
                    notes VARCHAR(500) NOT NULL DEFAULT '',
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    KEY ix_agh_rsh_room_created (room_id, created_at),
                    KEY ix_agh_rsh_source_created (source_module, created_at),
                    CONSTRAINT fk_agh_rsh_room FOREIGN KEY (room_id)
                        REFERENCES agh_rooms (id) ON DELETE CASCADE,
                    CONSTRAINT fk_agh_rsh_booking FOREIGN KEY (booking_id)
                        REFERENCES agh_bookings (id) ON DELETE SET NULL
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
            );
            await executor.query(
                `CREATE TABLE IF NOT EXISTS agh_room_inspections (
                    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                    room_id BIGINT UNSIGNED NOT NULL,
                    task_id BIGINT UNSIGNED NULL,
                    result VARCHAR(20) NOT NULL,
                    score TINYINT UNSIGNED NULL,
                    inspector_username VARCHAR(100) NOT NULL,
                    notes VARCHAR(500) NOT NULL DEFAULT '',
                    inspected_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    KEY ix_agh_insp_room_date (room_id, inspected_at),
                    KEY ix_agh_insp_task (task_id),
                    CONSTRAINT fk_agh_insp_room FOREIGN KEY (room_id)
                        REFERENCES agh_rooms (id) ON DELETE CASCADE,
                    CONSTRAINT fk_agh_insp_task FOREIGN KEY (task_id)
                        REFERENCES agh_housekeeping_tasks (id) ON DELETE SET NULL
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
            );
        }
    },
    {
        version: '20261206_009_phase8_finance_integration',
        description: 'Add idempotency guards on payments and expenses for Phase 8.4 duplicate-free financial ledger integration',
        async up(executor, helpers) {
            await helpers.ensureColumn(executor, 'agh_payments', 'idempotency_key', 'VARCHAR(64) NULL');
            await helpers.ensureColumn(executor, 'agh_payments', 'request_hash', 'CHAR(64) NULL');
            await helpers.ensureIndex(
                executor,
                'agh_payments',
                'uq_agh_payments_idempotency',
                'UNIQUE KEY uq_agh_payments_idempotency (idempotency_key)'
            );
            await helpers.ensureColumn(executor, 'agh_expenses', 'idempotency_key', 'VARCHAR(64) NULL');
            await helpers.ensureColumn(executor, 'agh_expenses', 'request_hash', 'CHAR(64) NULL');
            await helpers.ensureIndex(
                executor,
                'agh_expenses',
                'uq_agh_expenses_idempotency',
                'UNIQUE KEY uq_agh_expenses_idempotency (idempotency_key)'
            );
        }
    },
    {
        version: '20261206_010_phase8_notifications_feedback',
        description: 'Add notification read audit column, reference lookup index, and review moderation audit fields for Phase 8.5',
        async up(executor, helpers) {
            await helpers.ensureColumn(executor, 'agh_notifications', 'read_by', 'VARCHAR(100) NULL');
            await helpers.ensureIndex(
                executor,
                'agh_notifications',
                'ix_agh_notif_ref',
                'KEY ix_agh_notif_ref (reference_type, reference_id)'
            );
            await helpers.ensureColumn(executor, 'agh_reviews', 'moderated_by', 'VARCHAR(100) NULL');
            await helpers.ensureColumn(executor, 'agh_reviews', 'moderated_at', 'DATETIME NULL');
        }
    },
    inventoryPhase53Migration,
    {
        version: '20261231_012_persistent_sessions',
        description: 'Add MySQL-backed persistent session storage (agh_sessions) for admin and customer survival across restarts',
        async up(executor) {
            await executor.query(`
                CREATE TABLE IF NOT EXISTS agh_sessions (
                    token_hash CHAR(64) NOT NULL,
                    session_scope ENUM('admin', 'customer') NOT NULL,
                    subject_id BIGINT UNSIGNED NULL,
                    payload_json JSON NOT NULL,
                    expires_at_ms BIGINT UNSIGNED NOT NULL,
                    last_activity_ms BIGINT UNSIGNED NOT NULL,
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                    PRIMARY KEY (token_hash),
                    KEY ix_agh_sessions_scope_subject (session_scope, subject_id),
                    KEY ix_agh_sessions_expires (expires_at_ms)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            `);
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

async function foreignKeyExists(executor, tableName, foreignKeyName) {
    if (!validSqlIdentifier(tableName) || !validSqlIdentifier(foreignKeyName)) {
        throw new Error('Invalid SQL identifier for foreign-key inspection.');
    }
    const [rows] = await executor.execute(
        `SELECT 1 FROM information_schema.REFERENTIAL_CONSTRAINTS
         WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?
         LIMIT 1`,
        [tableName, foreignKeyName]
    );
    return rows.length > 0;
}

async function ensureForeignKey(executor, tableName, foreignKeyName, foreignKeyDefinitionSql) {
    if (await foreignKeyExists(executor, tableName, foreignKeyName)) return false;
    await executor.query(
        `ALTER TABLE ${tableName} ADD CONSTRAINT ${foreignKeyName} ${foreignKeyDefinitionSql}`
    );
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
    const helpers = {
        columnExists,
        indexExists,
        ensureColumn,
        ensureIndex,
        foreignKeyExists,
        ensureForeignKey
    };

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

function parseRestaurantSpecialInstructions(value) {
    if (value === undefined || value === null) {
        return { valid: true, value: null };
    }
    if (typeof value !== 'string' || value.length > MAX_RESTAURANT_SPECIAL_INSTRUCTIONS_LENGTH) {
        return { valid: false, value: null };
    }
    const sanitized = value
        .replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
        .trim();
    return { valid: true, value: sanitized || null };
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
    if (/^\/menu-images\/[a-f0-9]{32}\.(?:jpg|png|webp)$/.test(image)) return true;
    if (/^\/public\/images\/(?!.*(?:^|\/)\.\.?\/)[A-Za-z0-9._/-]+$/.test(image)) return true;
    try {
        return new URL(image).protocol === 'https:';
    } catch (error) {
        return false;
    }
}

function menuPriceToCents(price) {
    if (typeof price !== 'number' || !Number.isFinite(price) || price < 0.01 || price > 1000000) {
        return null;
    }
    const cents = Math.round(price * 100);
    return Math.abs(price - cents / 100) < 0.000001 ? cents : null;
}

function isValidMenuCategoryName(name) {
    return stringValue(name, 2, 60);
}

function resolveMenuImageDirectory(environment = process.env) {
    const configured = typeof environment.MENU_IMAGES_DIR === 'string'
        ? environment.MENU_IMAGES_DIR.trim()
        : '';
    return configured ? path.resolve(configured) : path.join(__dirname, 'uploads', 'menu');
}

const menuImageDirectory = resolveMenuImageDirectory(process.env);
const menuImageTypes = new Map([
    ['image/jpeg', { extension: 'jpg', signature: buffer => buffer.length >= 3 &&
        buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff }],
    ['image/png', { extension: 'png', signature: buffer => buffer.length >= 8 &&
        buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) }],
    ['image/webp', { extension: 'webp', signature: buffer => buffer.length >= 12 &&
        buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP' }]
]);

function createReference(prefix) {
    return `${prefix}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}

function readCookie(req, name) {
    const cookies = req.headers.cookie || '';
    const entry = cookies.split(';').map(value => value.trim())
        .find(value => value.startsWith(`${name}=`));
    if (!entry) return '';
    try {
        return decodeURIComponent(entry.slice(name.length + 1));
    } catch (error) {
        return '';
    }
}

const WEAK_PASSWORDS = new Set([
    'password', 'password1', 'password123', '12345678', '123456789', '1234567890',
    'qwertyui', 'qwerty123', 'admin123', 'admin1234', 'letmein1', 'welcome1', 'aderavanta'
]);

function validStrongPassword(password) {
    if (typeof password !== 'string' || password.length < 8 || password.length > 256) return false;
    const trimmed = password.trim();
    if (trimmed.length < 8 || WEAK_PASSWORDS.has(trimmed.toLowerCase())) return false;
    if (/^(.)\1+$/.test(password)) return false;
    const classes = [
        /[a-z]/.test(password),
        /[A-Z]/.test(password),
        /[0-9]/.test(password),
        /[^A-Za-z0-9]/.test(password)
    ].filter(Boolean).length;
    if (password.length >= 12) {
        return classes >= 2 || new Set(password).size >= 6;
    }
    return classes >= 2;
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

async function persistSessionRecord(scope, sessionId, sessionRecord, subjectId = null) {
    const sessionMap = scope === 'admin' ? adminSessions : customerSessions;
    sessionMap.set(sessionId, sessionRecord);
    if (!isSessionPersistenceActive()) return;
    const payload = scope === 'admin'
        ? { user: sessionRecord.user }
        : { customer: sessionRecord.customer };
    const normalizedSubjectId = Number.isSafeInteger(Number(subjectId)) && Number(subjectId) > 0
        ? Number(subjectId)
        : null;
    await db.execute(
        `INSERT INTO agh_sessions (token_hash, session_scope, subject_id, payload_json, expires_at_ms, last_activity_ms)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
            subject_id = VALUES(subject_id),
            payload_json = VALUES(payload_json),
            expires_at_ms = VALUES(expires_at_ms),
            last_activity_ms = VALUES(last_activity_ms)`,
        [
            hashSessionToken(sessionId),
            scope,
            normalizedSubjectId,
            JSON.stringify(payload),
            sessionRecord.expiresAt,
            sessionRecord.lastActivityAt
        ]
    );
}

async function deleteSessionRecord(scope, sessionId) {
    if (!sessionId) return;
    const sessionMap = scope === 'admin' ? adminSessions : customerSessions;
    sessionMap.delete(sessionId);
    if (!isSessionPersistenceActive()) return;
    await db.execute(
        'DELETE FROM agh_sessions WHERE token_hash = ? AND session_scope = ?',
        [hashSessionToken(sessionId), scope]
    );
}

async function revokeSessionsBySubject(scope, subjectId) {
    const numericId = Number(subjectId);
    if (!Number.isSafeInteger(numericId) || numericId <= 0) return;
    const sessionMap = scope === 'admin' ? adminSessions : customerSessions;
    for (const [token, session] of sessionMap.entries()) {
        const entryId = scope === 'admin'
            ? (session.user && session.user.id)
            : (session.customer && session.customer.id);
        if (Number(entryId) === numericId) {
            sessionMap.delete(token);
        }
    }
    if (!isSessionPersistenceActive()) return;
    await db.execute(
        'DELETE FROM agh_sessions WHERE session_scope = ? AND subject_id = ?',
        [scope, numericId]
    );
}

async function readPersistentSession(req, cookieName, scope, sessionMap, idleTimeoutMs = 0) {
    const sessionId = readCookie(req, cookieName);
    if (!sessionId) return null;

    const now = Date.now();
    const cached = sessionMap.get(sessionId);
    if (cached) {
        if (cached.expiresAt <= now ||
            (idleTimeoutMs > 0 && cached.lastActivityAt && (now - cached.lastActivityAt > idleTimeoutMs))) {
            await deleteSessionRecord(scope, sessionId);
            return null;
        }
        cached.lastActivityAt = now;
        if (isSessionPersistenceActive() &&
            (!cached.lastPersistedActivityAt || now - cached.lastPersistedActivityAt >= SESSION_ACTIVITY_SYNC_INTERVAL_MS)) {
            cached.lastPersistedActivityAt = now;
            await db.execute(
                'UPDATE agh_sessions SET last_activity_ms = ? WHERE token_hash = ? AND session_scope = ?',
                [now, hashSessionToken(sessionId), scope]
            );
        }
        return { sessionId, ...cached };
    }

    if (!isSessionPersistenceActive()) return null;

    const [rows] = await db.execute(
        `SELECT payload_json AS payloadJson, expires_at_ms AS expiresAtMs, last_activity_ms AS lastActivityMs
         FROM agh_sessions
         WHERE token_hash = ? AND session_scope = ?
         LIMIT 1`,
        [hashSessionToken(sessionId), scope]
    );
    const row = rows[0];
    if (!row) return null;

    const expiresAt = Number(row.expiresAtMs);
    const lastActivityAt = Number(row.lastActivityMs);
    if (!Number.isFinite(expiresAt) || expiresAt <= now ||
        (idleTimeoutMs > 0 && Number.isFinite(lastActivityAt) && (now - lastActivityAt > idleTimeoutMs))) {
        await deleteSessionRecord(scope, sessionId);
        return null;
    }

    let parsedPayload;
    try {
        parsedPayload = typeof row.payloadJson === 'string'
            ? JSON.parse(row.payloadJson)
            : row.payloadJson;
    } catch (error) {
        await deleteSessionRecord(scope, sessionId);
        return null;
    }

    const validShape = scope === 'admin'
        ? (parsedPayload && parsedPayload.user && typeof parsedPayload.user.username === 'string')
        : (parsedPayload && parsedPayload.customer && Number.isSafeInteger(Number(parsedPayload.customer.id)));
    if (!validShape) {
        await deleteSessionRecord(scope, sessionId);
        return null;
    }

    const hydrated = {
        ...parsedPayload,
        expiresAt,
        lastActivityAt: now,
        lastPersistedActivityAt: now
    };
    sessionMap.set(sessionId, hydrated);
    await db.execute(
        'UPDATE agh_sessions SET last_activity_ms = ? WHERE token_hash = ? AND session_scope = ?',
        [now, hashSessionToken(sessionId), scope]
    );
    return { sessionId, ...hydrated };
}

async function getSession(req) {
    return readPersistentSession(req, 'agh_admin_session', 'admin', adminSessions, ADMIN_SESSION_IDLE_MS);
}

async function getCustomerSession(req) {
    return readPersistentSession(req, 'agh_customer_session', 'customer', customerSessions, CUSTOMER_SESSION_IDLE_MS);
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

function enforceRateLimit(res, attemptMap, key, maxAttempts, message) {
    const now = Date.now();
    const existing = attemptMap.get(key);
    const allowed = checkRateLimit(attemptMap, key, maxAttempts);
    if (!allowed) {
        const retryAfter = existing
            ? Math.max(1, Math.ceil((existing.startedAt + 15 * 60 * 1000 - now) / 1000))
            : 900;
        res.set('Retry-After', String(retryAfter));
        fail(res, 429, message);
        return false;
    }
    return true;
}

function logSecurityEvent(eventType, details = {}) {
    const safeDetails = { ...details };
    delete safeDetails.password;
    delete safeDetails.secret;
    delete safeDetails.token;
    console.info(JSON.stringify({
        securityEvent: eventType,
        timestamp: new Date().toISOString(),
        ...safeDetails
    }));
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

async function createNotification(executor, {
    recipientScope,
    targetRole = '',
    customerId = null,
    category = 'system',
    title,
    message,
    referenceType = '',
    referenceId = '',
    dedupKey = null
}) {
    if (!executor) return { created: false, duplicate: false };
    const scope = recipientScope === 'customer' ? 'customer' : 'admin';
    const normalizedCustomerId = scope === 'customer'
        ? (Number.isSafeInteger(Number(customerId)) && Number(customerId) > 0 ? Number(customerId) : null)
        : null;
    if (scope === 'customer' && !normalizedCustomerId) {
        return { created: false, duplicate: false };
    }
    const safeCategory = notificationCategories.includes(category) ? category : 'system';
    const safeRole = scope === 'admin' ? String(targetRole || '').trim().slice(0, 64) : '';
    const safeTitle = String(title || '').trim().slice(0, 120);
    const safeMessage = String(message || '').trim().slice(0, 500);
    if (!safeTitle || !safeMessage) return { created: false, duplicate: false };
    const safeRefType = String(referenceType || '').trim().slice(0, 40);
    const safeRefId = String(referenceId || '').trim().slice(0, 64);
    const safeDedup = compactNotificationDedupKey(dedupKey);
    const [result] = await executor.execute(
        `INSERT IGNORE INTO agh_notifications
            (recipient_scope, target_role, customer_id, category, title, message, reference_type, reference_id, dedup_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [scope, safeRole, normalizedCustomerId, safeCategory, safeTitle, safeMessage, safeRefType, safeRefId, safeDedup]
    );
    return {
        created: Boolean(result && result.affectedRows > 0),
        duplicate: Boolean(safeDedup && (!result || result.affectedRows === 0)),
        id: result && result.insertId ? Number(result.insertId) : null
    };
}

async function resolveBookingCustomerId(executor, bookingId, email = '') {
    if (!executor || !bookingId) return null;
    const [rows] = await executor.execute(
        `SELECT COALESCE(
                    (SELECT cb.customer_id FROM agh_customer_bookings cb WHERE cb.booking_id = ? LIMIT 1),
                    (SELECT c.id FROM agh_customers c
                     JOIN agh_bookings b ON LOWER(b.email) = LOWER(c.email)
                     WHERE b.id = ? LIMIT 1)
                ) AS customerId`,
        [bookingId, bookingId]
    );
    const found = rows && rows[0] ? Number(rows[0].customerId) : 0;
    if (Number.isSafeInteger(found) && found > 0) return found;
    if (email && typeof email === 'string' && email.trim()) {
        const [byEmail] = await executor.execute(
            'SELECT id FROM agh_customers WHERE LOWER(email) = ? LIMIT 1',
            [email.trim().toLowerCase()]
        );
        const id = byEmail && byEmail[0] ? Number(byEmail[0].id) : 0;
        return Number.isSafeInteger(id) && id > 0 ? id : null;
    }
    return null;
}

async function resolveOrderCustomerId(executor, orderId) {
    if (!executor || !orderId) return null;
    const [rows] = await executor.execute(
        'SELECT customer_id AS customerId FROM agh_customer_orders WHERE order_id = ? LIMIT 1',
        [orderId]
    );
    const id = rows && rows[0] ? Number(rows[0].customerId) : 0;
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

async function requireAdmin(req, res, next) {
    try {
        const session = await getSession(req);
        if (!session) return fail(res, 401, 'Administrator sign-in is required.');
        req.staffUser = session.user;
        next();
    } catch (error) {
        next(error);
    }
}

async function requireCustomer(req, res, next) {
    try {
        const session = await getCustomerSession(req);
        if (!session) return fail(res, 401, 'Customer sign-in is required.');
        req.customerUser = session.customer;
        next();
    } catch (error) {
        next(error);
    }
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
        `SELECT r.floor,
                LEAST(COUNT(r.id), COALESCE(MAX(i.total_units), COUNT(r.id))) AS totalUnits
         FROM agh_rooms r
         LEFT JOIN agh_room_inventory i
           ON i.room_type = r.room_type AND i.floor = r.floor
         WHERE r.room_type = ? AND r.is_active = TRUE
           AND r.housekeeping_status IN ('clean', 'dirty', 'cleaning', 'inspecting')
           AND (? = '' OR r.floor = ?)
         GROUP BY r.floor`,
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

function publicAssetOptions() {
    return process.env.NODE_ENV === 'production'
        ? { maxAge: '1h', immutable: false }
        : { maxAge: 0 };
}

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/index.html', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/style.css', (req, res) => res.sendFile(path.join(__dirname, 'style.css'), publicAssetOptions()));
app.get('/index.js', (req, res) => res.sendFile(path.join(__dirname, 'index.js'), publicAssetOptions()));
app.get('/reviews', (req, res) => res.sendFile(path.join(__dirname, 'reviews.html')));
app.get('/reviews.js', (req, res) => res.sendFile(path.join(__dirname, 'reviews.js'), publicAssetOptions()));
app.get('/account', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname, 'account.html'));
});
app.get('/account.js', (req, res) => res.sendFile(path.join(__dirname, 'account.js'), publicAssetOptions()));
app.get('/menu-images/:filename', (req, res, next) => {
    if (!/^[a-f0-9]{32}\.(?:jpg|png|webp)$/.test(req.params.filename)) {
        return res.sendStatus(404);
    }
    res.set({
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Content-Security-Policy': "default-src 'none'",
        'Cross-Origin-Resource-Policy': 'same-origin'
    });
    res.sendFile(path.join(menuImageDirectory, req.params.filename), error => {
        if (!error) return;
        if (error.status === 404 && !res.headersSent) return res.sendStatus(404);
        next(error);
    });
});
app.get('/admin/login', async (req, res, next) => {
    try {
        res.set('Cache-Control', 'no-store');
        if (await getSession(req)) return res.redirect(302, '/admin');
        res.sendFile(path.join(__dirname, 'admin-login.html'));
    } catch (error) {
        next(error);
    }
});
app.get('/admin/login.js', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname, 'admin-login.js'));
});
app.get('/admin', async (req, res, next) => {
    try {
        res.set('Cache-Control', 'no-store');
        if (!await getSession(req)) return res.redirect(302, '/admin/login');
        res.sendFile(path.join(__dirname, 'admin.html'));
    } catch (error) {
        next(error);
    }
});
app.get('/admin.html', requireAdmin, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname, 'admin.html'));
});
app.get('/admin.js', requireAdmin, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname, 'admin.js'));
});

app.get('/api/health', async (req, res) => {
    try {
        await db.query('SELECT 1 AS healthy');
        res.json({ status: 'ok', database: 'connected' });
    } catch (error) {
        res.status(503).json({ status: 'degraded', database: 'disconnected' });
    }
});

app.get('/api/test-db', async (req, res, next) => {
    try {
        if (process.env.NODE_ENV === 'production' && !await getSession(req)) {
            await db.query('SELECT 1');
            return res.json({ success: true });
        }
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
            capacity: Number(row.capacity),
            ...(isDemoDataMode() ? { isDemoData: true } : {})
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
            nights: stayLength(checkIn, checkOut),
            ...(isDemoDataMode() ? { isDemoData: true } : {})
        });
    } catch (error) {
        next(error);
    }
});

app.post('/api/bookings', async (req, res, next) => {
    if (!enforceRateLimit(res, publicMutationAttempts, `booking:${req.ip}`, 60, 'Too many booking attempts. Please wait a few minutes and try again.')) {
        return;
    }
    const body = req.body;
    if (!validCustomerData(body)) return fail(res, 400, 'Check the booking details and try again.');
    const nights = stayLength(body.checkIn, body.checkOut);
    if (nights < 1 || nights > 365) return fail(res, 400, 'Choose a stay between 1 and 365 nights.');
    const today = hotelToday();
    if (body.checkIn < today) return fail(res, 400, 'Check-in cannot be in the past.');

    const rawIdempotencyKey = body.idempotencyKey;
    let idempotencyKey = '';
    let requestFingerprint = '';
    if (rawIdempotencyKey !== undefined && rawIdempotencyKey !== null && rawIdempotencyKey !== '') {
        if (typeof rawIdempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(rawIdempotencyKey.trim())) {
            return fail(res, 400, 'Invalid booking submission key.');
        }
        idempotencyKey = rawIdempotencyKey.trim();
        const now = Date.now();
        if (recentBookingIdempotency.size > 500) {
            for (const [k, entry] of recentBookingIdempotency.entries()) {
                if (entry.expiresAt <= now) recentBookingIdempotency.delete(k);
            }
        }
        requestFingerprint = crypto.createHash('sha256').update(JSON.stringify({
            customerName: body.customerName.trim(),
            phone: body.phone.trim(),
            email: body.email.trim().toLowerCase(),
            roomType: body.roomType,
            floor: body.floor,
            guests: body.guests,
            roomCount: body.roomCount,
            checkIn: body.checkIn,
            checkOut: body.checkOut,
            paymentMethod: body.paymentMethod,
            specialRequests: body.specialRequests.trim()
        })).digest('hex');
        const existingEntry = recentBookingIdempotency.get(idempotencyKey);
        if (existingEntry && existingEntry.expiresAt > now) {
            if (existingEntry.inFlight) {
                return fail(res, 409, 'This booking request is already being processed.');
            }
            if (existingEntry.fingerprint !== requestFingerprint) {
                return fail(res, 409, 'This booking submission key was already used for different details.');
            }
            return res.status(200).json({ ...existingEntry.response, duplicate: true });
        }
        recentBookingIdempotency.set(idempotencyKey, {
            inFlight: true,
            fingerprint: requestFingerprint,
            expiresAt: now + 15 * 60 * 1000
        });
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
            if (idempotencyKey) recentBookingIdempotency.delete(idempotencyKey);
            return fail(res, 404, 'This room is not currently available to book.');
        }
        const room = roomRows[0];
        if (body.guests > Number(room.capacity) * body.roomCount) {
            await connection.rollback();
            if (idempotencyKey) recentBookingIdempotency.delete(idempotencyKey);
            return fail(res, 400, 'The selected room count does not have enough guest capacity.');
        }
        const availability = await getAvailability(
            body.roomType, body.checkIn, body.checkOut, body.floor, connection
        );
        const assignedFloor = body.floor ||
            availability.floors.find(row => row.available >= body.roomCount)?.floor;
        if (availability.availableRooms < body.roomCount || !assignedFloor) {
            await connection.rollback();
            if (idempotencyKey) recentBookingIdempotency.delete(idempotencyKey);
            return fail(res, 409, 'There is not enough availability for those dates.');
        }
        const nightlyRate = Number(room.nightlyRate);
        const totalPrice = nightlyRate * nights * body.roomCount;
        if (!Number.isSafeInteger(totalPrice)) {
            await connection.rollback();
            if (idempotencyKey) recentBookingIdempotency.delete(idempotencyKey);
            return fail(res, 400, 'The booking total is outside the supported range.');
        }
        const bookingReference = createReference('AGH');
        const customerSession = await getCustomerSession(req);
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
        await createNotification(connection, {
            recipientScope: 'admin',
            targetRole: 'manager,reception',
            category: 'booking',
            title: 'New reservation received',
            message: `${bookingReference} · ${body.customerName.trim()} · ${body.roomType} (${body.checkIn} to ${body.checkOut})`,
            referenceType: 'booking',
            referenceId: bookingReference,
            dedupKey: `admin:booking:created:${bookingReference}`
        });
        const notifCustomerId = customerSession && customerSession.customer
            ? customerSession.customer.id
            : await resolveBookingCustomerId(connection, insert && insert.insertId ? insert.insertId : null, body.email);
        if (notifCustomerId) {
            await createNotification(connection, {
                recipientScope: 'customer',
                customerId: notifCustomerId,
                category: 'booking',
                title: 'Reservation received',
                message: `Your reservation ${bookingReference} (${body.roomType}, ${body.checkIn} to ${body.checkOut}) is awaiting confirmation.`,
                referenceType: 'booking',
                referenceId: bookingReference,
                dedupKey: `cust:booking:created:${bookingReference}`
            });
        }
        await connection.commit();
        const responseBody = {
            bookingReference,
            status: 'pending',
            paymentStatus: 'pending',
            roomType: body.roomType,
            floor: assignedFloor,
            roomCount: body.roomCount,
            nights,
            totalPrice,
            ...(isDemoDataMode() ? { isDemoData: true } : {})
        };
        if (idempotencyKey) {
            recentBookingIdempotency.set(idempotencyKey, {
                inFlight: false,
                fingerprint: requestFingerprint,
                response: responseBody,
                expiresAt: Date.now() + 15 * 60 * 1000
            });
        }
        res.status(201).json(responseBody);
    } catch (error) {
        if (idempotencyKey) recentBookingIdempotency.delete(idempotencyKey);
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
        const [cancelInsert] = await connection.execute(
            `INSERT INTO agh_booking_cancellation_requests (booking_id, reason)
             VALUES (?, ?)`,
            [booking.id, reason.trim()]
        );
        const normalizedRef = bookingReference.trim().toUpperCase();
        await createNotification(connection, {
            recipientScope: 'admin',
            targetRole: 'manager,reception',
            category: 'booking',
            title: 'Booking cancellation request',
            message: `Guest requested cancellation for ${normalizedRef}${reason.trim() ? `: ${reason.trim().slice(0, 120)}` : '.'}`,
            referenceType: 'booking',
            referenceId: normalizedRef,
            dedupKey: `admin:booking:cancel_req:${booking.id}:${cancelInsert && cancelInsert.insertId ? cancelInsert.insertId : 0}`
        });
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
            `SELECT item.id, item.name, item.description, item.category, item.price, item.image
             FROM agh_menu_items AS item
             INNER JOIN agh_menu_categories AS category
                 ON category.name = item.category AND category.is_active = TRUE
             WHERE item.item_type = ? AND item.is_active = TRUE
               AND item.is_available = TRUE
               ${isDemoDataMode() ? '' : 'AND item.is_demo = FALSE'}
             ORDER BY item.category, item.name`,
            [type]
        );
        res.set('X-Menu-Pricing-Mode', isDemoDataMode() ? 'demo' : 'standard');
        res.json(items.map(item => ({ ...item, id: Number(item.id), price: Number(item.price) })));
    } catch (error) {
        next(error);
    }
}

app.get('/api/menu/categories', async (req, res, next) => {
    try {
        const [categories] = await db.execute(
            `SELECT name FROM agh_menu_categories
             WHERE is_active = TRUE ORDER BY name`
        );
        res.set('X-Menu-Pricing-Mode', isDemoDataMode() ? 'demo' : 'standard');
        res.json(categories.map(category => category.name));
    } catch (error) {
        next(error);
    }
});

app.get('/api/food', (req, res, next) => getMenuItems('food', res, next));
app.get('/api/drinks', (req, res, next) => getMenuItems('drink', res, next));

app.post('/api/orders', async (req, res, next) => {
    if (!enforceRateLimit(res, publicMutationAttempts, `order:${req.ip}`, 60, 'Too many order attempts. Please wait a few minutes and try again.')) {
        return;
    }
    const body = req.body;
    if (!body) {
        return fail(res, 400, 'Check the restaurant order details and try again.');
    }
    const specialInstructions = parseRestaurantSpecialInstructions(body.specialInstructions);
    if (!specialInstructions.valid) {
        return fail(res, 400, 'Special instructions must be 500 characters or fewer.');
    }
    if (!stringValue(body.customerName, 2, 80) ||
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
             WHERE is_active = TRUE AND is_available = TRUE
               ${isDemoDataMode() ? '' : 'AND is_demo = FALSE'}
               AND id IN (${placeholders}) FOR UPDATE`,
            ids
        );
        if (items.length !== ids.length) {
            await connection.rollback();
            return fail(res, 409, 'One or more selected menu items are no longer available.');
        }
        const totalPriceCents = items.reduce((total, item) => {
            const unitPriceCents = menuPriceToCents(Number(item.price));
            return unitPriceCents === null
                ? Number.MAX_SAFE_INTEGER
                : total + unitPriceCents * quantities.get(Number(item.id));
        }, 0);
        if (!Number.isSafeInteger(totalPriceCents)) {
            await connection.rollback();
            return fail(res, 400, 'The order total is outside the supported range.');
        }
        const totalPrice = totalPriceCents / 100;
        const orderNumber = createReference('FOOD');
        const customerSession = await getCustomerSession(req);
        const [insert] = await connection.execute(
            `INSERT INTO agh_restaurant_orders
                (order_number, customer_name, phone, service_type, room_number, table_number, total_price, special_instructions)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [orderNumber, body.customerName.trim(), body.phone.trim(), body.serviceType,
                body.serviceType === 'room-service' ? body.roomNumber.trim() : '',
                body.serviceType === 'dine-in' ? body.tableNumber : null, totalPrice,
                specialInstructions.value]
        );
        for (const item of items) {
            await connection.execute(
                `INSERT INTO agh_restaurant_order_items
                    (order_id, menu_item_id, item_name, unit_price, quantity)
                 VALUES (?, ?, ?, ?, ?)`,
                    [insert.insertId, item.id, item.name, Number(item.price), quantities.get(Number(item.id))]
            );
        }
        if (customerSession && insert && insert.insertId) {
            await connection.execute(
                'INSERT IGNORE INTO agh_customer_orders (customer_id, order_id) VALUES (?, ?)',
                [customerSession.customer.id, insert.insertId]
            );
        }
        await createNotification(connection, {
            recipientScope: 'admin',
            targetRole: 'manager,kitchen',
            category: 'order',
            title: 'New restaurant order',
            message: `${orderNumber} · ${body.serviceType} · ${totalPrice.toFixed(2)} ETB`,
            referenceType: 'order',
            referenceId: orderNumber,
            dedupKey: `admin:order:created:${orderNumber}`
        });
        if (customerSession && customerSession.customer) {
            await createNotification(connection, {
                recipientScope: 'customer',
                customerId: customerSession.customer.id,
                category: 'order',
                title: 'Restaurant order placed',
                message: `Your order ${orderNumber} (${totalPrice.toFixed(2)} ETB) has been sent to our kitchen.`,
                referenceType: 'order',
                referenceId: orderNumber,
                dedupKey: `cust:order:created:${orderNumber}`
            });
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
            `SELECT rating, review_text AS reviewText,
                    cleanliness_rating AS cleanlinessRating,
                    service_rating AS serviceRating,
                    food_rating AS foodRating,
                    admin_response AS adminResponse,
                    booking_id IS NOT NULL AS verifiedStay,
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
            reviews: reviews.map(review => ({
                ...review,
                guestName: review.verifiedStay ? 'Verified guest' : 'Hotel guest',
                rating: Number(review.rating),
                cleanlinessRating: review.cleanlinessRating === null ? null : Number(review.cleanlinessRating),
                serviceRating: review.serviceRating === null ? null : Number(review.serviceRating),
                foodRating: review.foodRating === null ? null : Number(review.foodRating),
                verifiedStay: Boolean(review.verifiedStay)
            }))
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/customer/reviews/eligible-bookings', requireCustomer, async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT b.id, b.booking_reference AS bookingReference, b.room_type AS roomType,
                    b.check_out AS checkOut
             FROM agh_bookings b
             WHERE b.status = 'checked_out' AND b.check_out <= CURRENT_DATE()
               AND (
                    EXISTS (
                        SELECT 1 FROM agh_customer_bookings cb
                        WHERE cb.booking_id = b.id AND cb.customer_id = ?
                    )
                    OR (LOWER(b.email) = ? AND NOT EXISTS (
                        SELECT 1 FROM agh_customer_bookings linked WHERE linked.booking_id = b.id
                    ))
               )
               AND NOT EXISTS (
                    SELECT 1 FROM agh_reviews r WHERE r.booking_id = b.id
               )
             ORDER BY b.check_out DESC, b.id DESC LIMIT 100`,
            [req.customerUser.id, req.customerUser.email.trim().toLowerCase()]
        );
        res.json(rows.map(row => ({ ...row, id: Number(row.id) })));
    } catch (error) {
        next(error);
    }
});

app.get('/api/customer/reviews', requireCustomer, async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT id, booking_id AS bookingId, rating,
                    cleanliness_rating AS cleanlinessRating,
                    service_rating AS serviceRating, food_rating AS foodRating,
                    review_text AS reviewText, status,
                    admin_response AS adminResponse,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
                    DATE_FORMAT(responded_at, '%Y-%m-%d %H:%i:%s') AS respondedAt
             FROM agh_reviews WHERE customer_id = ?
             ORDER BY created_at DESC LIMIT 100`,
            [req.customerUser.id]
        );
        res.json(rows.map(row => ({
            ...row,
            id: Number(row.id),
            bookingId: row.bookingId === null ? null : Number(row.bookingId),
            rating: Number(row.rating),
            cleanlinessRating: row.cleanlinessRating === null ? null : Number(row.cleanlinessRating),
            serviceRating: row.serviceRating === null ? null : Number(row.serviceRating),
            foodRating: row.foodRating === null ? null : Number(row.foodRating)
        })));
    } catch (error) {
        next(error);
    }
});

app.post('/api/customer/reviews', requireCustomer, async (req, res, next) => {
    const {
        bookingId,
        rating,
        cleanlinessRating,
        serviceRating,
        foodRating,
        reviewText
    } = req.body || {};
    const ratings = [rating, cleanlinessRating, serviceRating, foodRating];
    if (!Number.isSafeInteger(bookingId) || bookingId < 1 ||
        ratings.some(value => !Number.isSafeInteger(value) || value < 1 || value > 5) ||
        !stringValue(reviewText, 10, 1000)) {
        return fail(res, 400, 'Choose a completed stay, rate each category from 1 to 5, and enter 10 to 1000 characters of feedback.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [bookings] = await connection.execute(
            `SELECT b.id,
                    EXISTS (SELECT 1 FROM agh_reviews r WHERE r.booking_id = b.id) AS alreadyReviewed
             FROM agh_bookings b
             WHERE b.id = ? AND b.status = 'checked_out' AND b.check_out <= CURRENT_DATE()
               AND (
                    EXISTS (
                        SELECT 1 FROM agh_customer_bookings cb
                        WHERE cb.booking_id = b.id AND cb.customer_id = ?
                    )
                    OR (LOWER(b.email) = ? AND NOT EXISTS (
                        SELECT 1 FROM agh_customer_bookings linked WHERE linked.booking_id = b.id
                    ))
               )
             FOR UPDATE`,
            [bookingId, req.customerUser.id, req.customerUser.email.trim().toLowerCase()]
        );
        if (!bookings[0]) {
            await connection.rollback();
            return fail(res, 403, 'A completed stay linked to your customer account is required to submit a review.');
        }
        if (Boolean(bookings[0].alreadyReviewed)) {
            await connection.rollback();
            return fail(res, 409, 'A review has already been submitted for this stay.');
        }
        const [reviewInsert] = await connection.execute(
            `INSERT INTO agh_reviews
                (guest_name, rating, review_text, customer_id, booking_id,
                 cleanliness_rating, service_rating, food_rating)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                req.customerUser.fullName.trim(),
                rating,
                reviewText.trim(),
                req.customerUser.id,
                bookingId,
                cleanlinessRating,
                serviceRating,
                foodRating
            ]
        );
        const reviewRefId = reviewInsert && reviewInsert.insertId ? Number(reviewInsert.insertId) : bookingId;
        await createNotification(connection, {
            recipientScope: 'admin',
            targetRole: 'manager,reception',
            category: 'review',
            title: 'New guest review awaiting moderation',
            message: `${req.customerUser.fullName.trim()} submitted a ${rating}/5 review for stay #${bookingId}.`,
            referenceType: 'review',
            referenceId: String(reviewRefId),
            dedupKey: `admin:review:submitted:${reviewRefId}`
        });
        await connection.commit();
        res.status(201).json({ status: 'pending' });
    } catch (error) {
        if (connection) await connection.rollback();
        if (isDuplicateEntryError(error)) {
            return fail(res, 409, 'A review has already been submitted for this stay.');
        }
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

async function createCustomerSession(res, customer, previousSessionId = '') {
    if (previousSessionId) await deleteSessionRecord('customer', previousSessionId);
    pruneExpiredSessions(customerSessions);
    const sessionId = crypto.randomBytes(32).toString('hex');
    const maxAgeMs = CUSTOMER_SESSION_TTL_MS;
    const now = Date.now();
    const publicCustomer = {
        id: Number(customer.id),
        fullName: customer.fullName,
        email: customer.email,
        phone: customer.phone
    };
    await persistSessionRecord('customer', sessionId, {
        expiresAt: now + maxAgeMs,
        lastActivityAt: now,
        lastPersistedActivityAt: now,
        customer: publicCustomer
    }, publicCustomer.id);
    setSessionCookie(res, 'agh_customer_session', sessionId, maxAgeMs);
    return publicCustomer;
}

app.post('/api/customer/register', async (req, res, next) => {
    if (!enforceRateLimit(res, publicMutationAttempts, `register:${req.ip}`, 30, 'Too many registration attempts. Try again later.')) {
        return;
    }
    const { fullName, email, phone, password } = req.body || {};
    if (!stringValue(fullName, 2, 80) || !validEmail(email) || !validPhone(phone || '') ||
        !validStrongPassword(password)) {
        return fail(res, 400, 'Provide your full name, valid email, phone number, and a stronger password (8+ characters with letters and numbers or symbols).');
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
        const customer = await createCustomerSession(res, {
            id: Number(result.insertId),
            fullName: fullName.trim(),
            email: normalizedEmail,
            phone: phone.trim()
        }, readCookie(req, 'agh_customer_session'));
        res.status(201).json({ authenticated: true, customer });
    } catch (error) {
        if (isDuplicateEntryError(error)) {
            return fail(res, 409, 'An account with this email address already exists.');
        }
        next(error);
    }
});

app.post('/api/customer/login', async (req, res, next) => {
    if (!enforceRateLimit(res, customerLoginAttempts, req.ip, 8, 'Too many sign-in attempts. Try again later.')) {
        return;
    }
    const { email, password } = req.body || {};
    if (!validEmail(email) || typeof password !== 'string' || !password) {
        return fail(res, 401, 'Invalid email or password.');
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (!enforceRateLimit(res, customerAccountAttempts, normalizedEmail, 10, 'Too many sign-in attempts. Try again later.')) {
        return;
    }
    try {
        const [rows] = await db.execute(
            `SELECT id, full_name AS fullName, email, phone,
                    password_hash AS passwordHash, is_active AS active
             FROM agh_customers WHERE LOWER(email) = ? LIMIT 1`,
            [normalizedEmail]
        );
        const account = rows[0];
        if (!account || !Boolean(account.active) || !verifyPassword(password, account.passwordHash)) {
            logSecurityEvent('customer_login_failed', { ip: req.ip, account: normalizedEmail });
            return fail(res, 401, 'Invalid email or password.');
        }
        customerLoginAttempts.delete(req.ip);
        customerAccountAttempts.delete(normalizedEmail);
        const customer = await createCustomerSession(res, account, readCookie(req, 'agh_customer_session'));
        res.json({ authenticated: true, customer });
    } catch (error) {
        next(error);
    }
});

app.post('/api/customer/logout', async (req, res, next) => {
    try {
        const sessionId = readCookie(req, 'agh_customer_session');
        if (sessionId) await deleteSessionRecord('customer', sessionId);
        clearSessionCookie(res, 'agh_customer_session');
        res.json({ authenticated: false });
    } catch (error) {
        next(error);
    }
});

app.get('/api/customer/session', async (req, res, next) => {
    try {
        const session = await getCustomerSession(req);
        if (!session) return res.json({ authenticated: false });
        res.json({ authenticated: true, customer: session.customer });
    } catch (error) {
        next(error);
    }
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
        const sessionId = readCookie(req, 'agh_customer_session');
        const cached = sessionId ? customerSessions.get(sessionId) : null;
        if (sessionId && cached) {
            await persistSessionRecord('customer', sessionId, cached, req.customerUser.id);
        }
        res.json({ saved: true, customer: req.customerUser });
    } catch (error) {
        next(error);
    }
});

app.patch('/api/customer/password', requireCustomer, async (req, res, next) => {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== 'string' || !currentPassword ||
        !validStrongPassword(newPassword)) {
        return fail(res, 400, 'Enter your current password and a stronger new password (8+ characters with letters and numbers or symbols).');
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
        await revokeSessionsBySubject('customer', req.customerUser.id);
        await createCustomerSession(res, req.customerUser);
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
        const [cancelInsert] = await connection.execute(
            'INSERT INTO agh_booking_cancellation_requests (booking_id, reason) VALUES (?, ?)',
            [booking.id, reason.trim()]
        );
        const normalizedRef = req.params.reference.trim().toUpperCase();
        await createNotification(connection, {
            recipientScope: 'admin',
            targetRole: 'manager,reception',
            category: 'booking',
            title: 'Customer cancellation request',
            message: `Customer ${req.customerUser.fullName} requested cancellation for ${normalizedRef}.`,
            referenceType: 'booking',
            referenceId: normalizedRef,
            dedupKey: `admin:booking:cancel_req:${booking.id}:${cancelInsert && cancelInsert.insertId ? cancelInsert.insertId : 0}`
        });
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
                    o.total_price AS totalPrice, o.special_instructions AS specialInstructions,
                    o.status,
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
            specialInstructions: order.specialInstructions,
            status: order.status,
            createdAt: order.createdAt,
            items: itemsByOrder.get(Number(order.id)) || []
        })));
    } catch (error) {
        next(error);
    }
});

app.get('/api/customer/notifications', requireCustomer, async (req, res, next) => {
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const limitRaw = req.query.limit !== undefined ? Number(req.query.limit) : 50;
    if ((status && !['unread', 'read'].includes(status)) ||
        (category && !notificationCategories.includes(category)) ||
        !Number.isSafeInteger(limitRaw) || limitRaw < 1 || limitRaw > 100) {
        return fail(res, 400, 'Provide valid customer notification filters.');
    }
    try {
        const filters = ["recipient_scope = 'customer'", 'customer_id = ?'];
        const params = [req.customerUser.id];
        if (status === 'unread') filters.push('is_read = FALSE');
        if (status === 'read') filters.push('is_read = TRUE');
        if (category) {
            filters.push('category = ?');
            params.push(category);
        }
        const [rows] = await db.execute(
            `SELECT id, category, title, message,
                    reference_type AS referenceType, reference_id AS referenceId,
                    is_read AS isRead,
                    DATE_FORMAT(read_at, '%Y-%m-%d %H:%i:%s') AS readAt,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_notifications
             WHERE ${filters.join(' AND ')}
             ORDER BY is_read ASC, id DESC
             LIMIT ${limitRaw}`,
            params
        );
        const [[counts]] = await db.execute(
            `SELECT COALESCE(SUM(is_read = FALSE), 0) AS unreadCount
             FROM agh_notifications
             WHERE recipient_scope = 'customer' AND customer_id = ?`,
            [req.customerUser.id]
        );
        res.json({
            unreadCount: Number(counts ? counts.unreadCount : 0),
            notifications: rows.map(row => ({
                ...row,
                id: Number(row.id),
                isRead: Boolean(row.isRead)
            }))
        });
    } catch (error) {
        next(error);
    }
});

app.patch('/api/customer/notifications/:id/read', requireCustomer, async (req, res, next) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
        return fail(res, 400, 'Provide a valid notification ID.');
    }
    try {
        const [rows] = await db.execute(
            `SELECT id, recipient_scope AS recipientScope, customer_id AS customerId
             FROM agh_notifications WHERE id = ? LIMIT 1`,
            [id]
        );
        const existing = rows[0];
        if (!existing) return fail(res, 404, 'Notification not found.');
        if (existing.recipientScope !== 'customer' || Number(existing.customerId) !== Number(req.customerUser.id)) {
            return fail(res, 403, 'You cannot access another customer notification.');
        }
        await db.execute(
            `UPDATE agh_notifications
             SET is_read = TRUE, read_at = COALESCE(read_at, UTC_TIMESTAMP())
             WHERE id = ? AND customer_id = ?`,
            [id, req.customerUser.id]
        );
        const [[counts]] = await db.execute(
            `SELECT COALESCE(SUM(is_read = FALSE), 0) AS unreadCount
             FROM agh_notifications
             WHERE recipient_scope = 'customer' AND customer_id = ?`,
            [req.customerUser.id]
        );
        res.json({ saved: true, unreadCount: Number(counts ? counts.unreadCount : 0) });
    } catch (error) {
        next(error);
    }
});

app.post('/api/customer/notifications/read-all', requireCustomer, async (req, res, next) => {
    const category = req.body && typeof req.body.category === 'string' ? req.body.category.trim() : '';
    if (category && !notificationCategories.includes(category)) {
        return fail(res, 400, 'Choose a valid notification category.');
    }
    try {
        const filters = ["recipient_scope = 'customer'", 'customer_id = ?', 'is_read = FALSE'];
        const params = [req.customerUser.id];
        if (category) {
            filters.push('category = ?');
            params.push(category);
        }
        const [result] = await db.execute(
            `UPDATE agh_notifications
             SET is_read = TRUE, read_at = COALESCE(read_at, UTC_TIMESTAMP())
             WHERE ${filters.join(' AND ')}`,
            params
        );
        const [[counts]] = await db.execute(
            `SELECT COALESCE(SUM(is_read = FALSE), 0) AS unreadCount
             FROM agh_notifications
             WHERE recipient_scope = 'customer' AND customer_id = ?`,
            [req.customerUser.id]
        );
        res.json({
            updatedCount: Number(result.affectedRows || 0),
            unreadCount: Number(counts ? counts.unreadCount : 0)
        });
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
        checkedInAt: bookingRow.checkedInAt || null,
        checkedInBy: bookingRow.checkedInBy || null,
        checkedOutAt: bookingRow.checkedOutAt || null,
        checkedOutBy: bookingRow.checkedOutBy || null,
        assignedRooms: assignments.map(row => row.roomNumber),
        payments: normalizedPayments,
        totalPaid,
        totalRefunded,
        netPaid,
        balanceDue
    };
}

function deriveRoomOperationalStatus(room, activeCheckedInRef, activeReservedRef) {
    if (!Boolean(room.active) || room.housekeepingStatus === 'out_of_service') {
        return 'out_of_service';
    }
    if (room.housekeepingStatus === 'maintenance') {
        return 'maintenance';
    }
    if (activeCheckedInRef) {
        return 'occupied';
    }
    if (room.housekeepingStatus === 'dirty' || room.housekeepingStatus === 'cleaning' || room.housekeepingStatus === 'inspecting') {
        return 'cleaning';
    }
    if (activeReservedRef) {
        return 'reserved';
    }
    return 'available';
}

async function recordRoomStatusHistory(executor, {
    roomId,
    bookingId = null,
    sourceModule,
    previousOperationalStatus = '',
    nextOperationalStatus,
    previousHousekeepingStatus = '',
    nextHousekeepingStatus,
    changedBy = '',
    notes = ''
}) {
    await executor.execute(
        `INSERT INTO agh_room_status_history
            (room_id, booking_id, source_module, previous_operational_status, next_operational_status,
             previous_housekeeping_status, next_housekeeping_status, changed_by, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            roomId,
            bookingId,
            String(sourceModule || 'system').slice(0, 40),
            String(previousOperationalStatus || '').slice(0, 30),
            String(nextOperationalStatus).slice(0, 30),
            String(previousHousekeepingStatus || '').slice(0, 20),
            String(nextHousekeepingStatus).slice(0, 20),
            String(changedBy || '').slice(0, 100),
            String(notes || '').slice(0, 500)
        ]
    );
}

async function calculateBookingSettlement(bookingRow, executor = db) {
    const invoice = await buildBookingInvoice(bookingRow, executor);
    const [linkedOrders] = await executor.execute(
        `SELECT o.id, o.order_number AS orderNumber, o.service_type AS serviceType,
                o.room_number AS roomNumber, o.total_price AS totalPrice, o.status,
                COALESCE(SUM(CASE WHEN p.payment_type = 'payment' THEN p.amount WHEN p.payment_type = 'refund' THEN -p.amount ELSE 0 END), 0) AS netPaid
         FROM agh_restaurant_orders o
         LEFT JOIN agh_payments p ON p.order_id = o.id
         WHERE o.booking_id = ? AND o.status <> 'cancelled'
         GROUP BY o.id, o.order_number, o.service_type, o.room_number, o.total_price, o.status
         ORDER BY o.id DESC`,
        [bookingRow.id]
    );
    const normalizedOrders = linkedOrders.map(row => {
        const total = Number(row.totalPrice || 0);
        const paid = Math.max(0, Number(row.netPaid || 0));
        return {
            id: Number(row.id),
            orderNumber: row.orderNumber,
            serviceType: row.serviceType,
            roomNumber: row.roomNumber || '',
            status: row.status,
            totalPrice: total,
            netPaid: paid,
            balanceDue: Math.max(0, total - paid)
        };
    });
    const linkedOrderTotal = normalizedOrders.reduce((sum, entry) => sum + entry.totalPrice, 0);
    const linkedOrderPaid = normalizedOrders.reduce((sum, entry) => sum + entry.netPaid, 0);
    const linkedOrderBalanceDue = Math.max(0, linkedOrderTotal - linkedOrderPaid);
    return {
        invoice,
        bookingTotal: invoice.totalPrice,
        bookingNetPaid: invoice.netPaid,
        bookingBalanceDue: invoice.balanceDue,
        linkedOrders: normalizedOrders,
        linkedOrderCount: normalizedOrders.length,
        linkedOrderTotal,
        linkedOrderPaid,
        linkedOrderBalanceDue,
        combinedBalanceDue: invoice.balanceDue + linkedOrderBalanceDue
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
    const isProd = process.env.NODE_ENV === 'production';
    const configured = (process.env.APP_BASE_URL || '').trim();
    if (configured) {
        try {
            const parsed = new URL(configured);
            if (isProd ? parsed.protocol === 'https:' : (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
                return parsed.origin;
            }
        } catch (error) {
            // Fall through to safe host header resolution below.
        }
    }
    const host = (req.get('host') || '').trim();
    const safeHost = /^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(host) ? host : `127.0.0.1:${PORT}`;
    const proto = isProd ? 'https' : (req.protocol === 'https' ? 'https' : 'http');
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
                await createNotification(connection, {
                    recipientScope: 'admin',
                    targetRole: 'manager,accountant,reception',
                    category: 'payment',
                    title: 'Online Chapa payment received',
                    message: `${receiptNumber} · ${Number(lockedIntent.amount)} ETB for ${lockedBooking.bookingReference} (${lockedIntent.txRef}).`,
                    referenceType: 'booking',
                    referenceId: lockedBooking.bookingReference,
                    dedupKey: `admin:chapa:${lockedIntent.txRef}:paid`
                });
                const chapaCustomerId = await resolveBookingCustomerId(connection, lockedBooking.id);
                if (chapaCustomerId) {
                    await createNotification(connection, {
                        recipientScope: 'customer',
                        customerId: chapaCustomerId,
                        category: 'payment',
                        title: 'Online payment confirmed',
                        message: `Your Chapa payment of ${Number(lockedIntent.amount)} ETB for ${lockedBooking.bookingReference} (${receiptNumber}) is confirmed.`,
                        referenceType: 'booking',
                        referenceId: lockedBooking.bookingReference,
                        dedupKey: `cust:chapa:${lockedIntent.txRef}:paid`
                    });
                }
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
        if (nextIntentStatus === 'failed') {
            const failedCustomerId = await resolveBookingCustomerId(connection, lockedBooking.id);
            if (failedCustomerId) {
                await createNotification(connection, {
                    recipientScope: 'customer',
                    customerId: failedCustomerId,
                    category: 'payment',
                    title: 'Online payment not completed',
                    message: `Chapa payment ${lockedIntent.txRef} for ${lockedBooking.bookingReference} reported status: failed.`,
                    referenceType: 'booking',
                    referenceId: lockedBooking.bookingReference,
                    dedupKey: `cust:chapa:${lockedIntent.txRef}:failed`
                });
            }
        }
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
        console.error('Chapa payment initialization failed:', error.code || error.name || 'unknown error');
        try {
            await db.execute(
                `UPDATE agh_payment_intents
                 SET status = 'failed', gateway_status = 'init_error'
                 WHERE tx_ref = ? AND status = 'pending'`,
                [txRef]
            );
        } catch (updateError) {
            console.error(
                'Unable to mark Chapa payment intent as failed:',
                updateError.code || updateError.name || 'unknown error'
            );
        }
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
    if (!enforceRateLimit(res, loginAttempts, req.ip, 8, 'Too many sign-in attempts. Try again later.')) {
        return;
    }

    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' ||
        !username.trim() || !password) {
        return fail(res, 401, 'Invalid administrator credentials.');
    }
    const normalizedUsername = username.trim().toLowerCase();
    if (!enforceRateLimit(res, adminAccountAttempts, normalizedUsername, 10, 'Too many sign-in attempts. Try again later.')) {
        return;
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
        logSecurityEvent('admin_login_failed', { ip: req.ip, username: normalizedUsername });
        return fail(res, 401, 'Invalid administrator credentials.');
    }

    loginAttempts.delete(req.ip);
    adminAccountAttempts.delete(normalizedUsername);
    const prevAdminToken = readCookie(req, 'agh_admin_session');
    if (prevAdminToken) await deleteSessionRecord('admin', prevAdminToken);
    pruneExpiredSessions(adminSessions);
    const sessionId = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    try {
        await persistSessionRecord('admin', sessionId, {
            expiresAt: now + ADMIN_SESSION_TTL_MS,
            lastActivityAt: now,
            lastPersistedActivityAt: now,
            user: staffUser
        }, staffUser.id);
    } catch (error) {
        return next(error);
    }
    logSecurityEvent('admin_login_success', { ip: req.ip, username: staffUser.username, role: staffUser.role });
    setSessionCookie(res, 'agh_admin_session', sessionId, ADMIN_SESSION_TTL_MS);
    res.json({
        authenticated: true,
        user: {
            username: staffUser.username,
            fullName: staffUser.fullName,
            role: staffUser.role
        }
    });
});

app.post('/api/admin/logout', requireAdmin, async (req, res, next) => {
    try {
        await deleteSessionRecord('admin', readCookie(req, 'agh_admin_session'));
        clearSessionCookie(res, 'agh_admin_session');
        res.json({ authenticated: false });
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/session', async (req, res, next) => {
    try {
        const session = await getSession(req);
        if (!session) return res.json({ authenticated: false });
        res.json({
            authenticated: true,
            user: {
                username: session.user.username,
                fullName: session.user.fullName,
                role: session.user.role
            }
        });
    } catch (error) {
        next(error);
    }
});

app.use('/api/admin', requireAdmin);

registerInventoryRoutes(app, {
    db,
    requireRole,
    recordAuditLog,
    fail,
    createNotification
});

app.get('/api/admin/overview', async (req, res, next) => {
    const today = hotelToday();
    const monthStart = `${today.slice(0, 7)}-01`;
    const role = req.staffUser.role;
    const canViewFinance = role === 'manager' || role === 'accountant';
    try {
        const [[roomStats]] = await db.execute(
            `SELECT COUNT(*) AS totalRooms,
                    COALESCE(SUM(housekeeping_status = 'clean' AND is_active = TRUE), 0) AS cleanRooms,
                    COALESCE(SUM(housekeeping_status = 'dirty' AND is_active = TRUE), 0) AS dirtyRooms,
                    COALESCE(SUM(housekeeping_status = 'inspecting' AND is_active = TRUE), 0) AS inspectingRooms,
                    COALESCE(SUM(housekeeping_status = 'maintenance' OR is_active = FALSE), 0) AS maintenanceRooms,
                    COALESCE(SUM(is_active = TRUE AND housekeeping_status <> 'maintenance'), 0) AS operationalRooms
             FROM agh_rooms`
        );
        const [[occupancyStats]] = await db.execute(
            `SELECT COUNT(DISTINCT a.room_id) AS occupiedRooms
             FROM agh_booking_room_assignments a
             JOIN agh_bookings b ON b.id = a.booking_id
             JOIN agh_rooms r ON r.id = a.room_id
             WHERE b.status = 'checked_in' AND r.is_active = TRUE`
        );
        const [[bookingStats]] = await db.execute(
            `SELECT COUNT(*) AS totalBookings,
                    COALESCE(SUM(status = 'pending'), 0) AS pendingBookings,
                    COALESCE(SUM(status = 'confirmed'), 0) AS confirmedBookings,
                    COALESCE(SUM(status = 'cancelled'), 0) AS cancelledBookings,
                    COALESCE(SUM(status = 'confirmed' AND check_in = ?), 0) AS todaysCheckIns,
                    COALESCE(SUM(status = 'checked_in' AND check_out = ?), 0) AS todaysCheckOuts,
                    COALESCE(SUM(status = 'checked_in'), 0) AS checkedInBookings
             FROM agh_bookings`,
            [today, today]
        );
        const [[customerStats]] = await db.execute(
            `SELECT COUNT(*) AS totalCustomers,
                    COALESCE(SUM(is_active = TRUE), 0) AS activeCustomers
             FROM agh_customers`
        );
        const [[orderStats]] = await db.execute(
            `SELECT COUNT(*) AS totalOrders,
                    COALESCE(SUM(status IN ('pending', 'accepted', 'preparing', 'ready')), 0) AS activeOrders
             FROM agh_restaurant_orders`
        );
        const [[reviewStats]] = await db.execute(
            `SELECT COALESCE(SUM(status = 'pending'), 0) AS pendingReviews
             FROM agh_reviews`
        );
        const [[alertStats]] = await db.execute(
            `SELECT COUNT(*) AS activeInventoryAlerts
             FROM agh_inventory_alerts
             WHERE is_active = TRUE`
        );
        const [[notifStats]] = await db.execute(
            `SELECT COUNT(*) AS unreadNotifications
             FROM agh_notifications
             WHERE recipient_scope = 'admin' AND is_read = FALSE
               AND (target_role = '' OR target_role = 'all' OR FIND_IN_SET(?, target_role) > 0)`,
            [role]
        );

        let revenueSummary = null;
        let expenseSummary = null;
        let profitSummary = null;
        if (canViewFinance) {
            const [[payStats]] = await db.execute(
                `SELECT COALESCE(SUM(CASE WHEN booking_id IS NOT NULL AND payment_type = 'payment' THEN amount ELSE 0 END), 0) AS roomCollectedTotal,
                        COALESCE(SUM(CASE WHEN order_id IS NOT NULL AND payment_type = 'payment' THEN amount ELSE 0 END), 0) AS restaurantCollectedTotal,
                        COALESCE(SUM(CASE WHEN booking_id IS NULL AND order_id IS NULL AND payment_type = 'payment' THEN amount ELSE 0 END), 0) AS otherIncomeTotal,
                        COALESCE(SUM(CASE WHEN payment_type = 'refund' THEN amount ELSE 0 END), 0) AS refundsTotal,
                        COALESCE(SUM(CASE WHEN paid_at >= ? AND booking_id IS NOT NULL AND payment_type = 'payment' THEN amount ELSE 0 END), 0) AS roomCollectedMonth,
                        COALESCE(SUM(CASE WHEN paid_at >= ? AND order_id IS NOT NULL AND payment_type = 'payment' THEN amount ELSE 0 END), 0) AS restaurantCollectedMonth,
                        COALESCE(SUM(CASE WHEN paid_at >= ? AND booking_id IS NULL AND order_id IS NULL AND payment_type = 'payment' THEN amount ELSE 0 END), 0) AS otherIncomeMonth,
                        COALESCE(SUM(CASE WHEN paid_at >= ? AND payment_type = 'refund' THEN amount ELSE 0 END), 0) AS refundsMonth
                 FROM agh_payments`,
                [monthStart, monthStart, monthStart, monthStart]
            );
            const [[expStats]] = await db.execute(
                `SELECT COALESCE(SUM(amount), 0) AS totalExpenses,
                        COALESCE(SUM(CASE WHEN expense_date >= ? THEN amount ELSE 0 END), 0) AS monthExpenses
                 FROM agh_expenses`,
                [monthStart]
            );
            const [[supPayStats]] = await db.execute(
                `SELECT COALESCE(SUM(amount), 0) AS supplierPaymentsTotal,
                        COALESCE(SUM(CASE WHEN payment_date >= ? THEN amount ELSE 0 END), 0) AS supplierPaymentsMonth
                 FROM agh_supplier_payments`,
                [monthStart]
            );
            const totalNetRevenue = Number(payStats.roomCollectedTotal) +
                Number(payStats.restaurantCollectedTotal) +
                Number(payStats.otherIncomeTotal) -
                Number(payStats.refundsTotal);
            const monthNetRevenue = Number(payStats.roomCollectedMonth) +
                Number(payStats.restaurantCollectedMonth) +
                Number(payStats.otherIncomeMonth) -
                Number(payStats.refundsMonth);
            const totalExpenses = Number(expStats.totalExpenses);
            const monthExpenses = Number(expStats.monthExpenses);
            revenueSummary = {
                monthNetRevenue,
                totalNetRevenue,
                roomCollectedTotal: Number(payStats.roomCollectedTotal),
                restaurantCollectedTotal: Number(payStats.restaurantCollectedTotal),
                otherIncomeTotal: Number(payStats.otherIncomeTotal),
                refundsTotal: Number(payStats.refundsTotal)
            };
            expenseSummary = {
                monthExpenses,
                totalExpenses,
                supplierPaymentsMonth: Number(supPayStats.supplierPaymentsMonth),
                supplierPaymentsTotal: Number(supPayStats.supplierPaymentsTotal)
            };
            profitSummary = {
                monthNetProfit: monthNetRevenue - monthExpenses,
                totalNetProfit: totalNetRevenue - totalExpenses
            };
        }

        const activityTargetClause = role === 'manager'
            ? ''
            : role === 'reception'
                ? "WHERE target_type IN ('booking', 'room', 'review', 'housekeeping')"
                : role === 'accountant'
                    ? "WHERE target_type IN ('booking', 'expense', 'supplier_invoice', 'payment')"
                    : role === 'maintenance'
                        ? "WHERE target_type IN ('maintenance', 'equipment', 'room')"
                        : role === 'housekeeping'
                            ? "WHERE target_type IN ('room', 'housekeeping')"
                            : "WHERE target_type IN ('inventory_item', 'inventory_category', 'inventory_alert', 'purchase_order', 'supplier', 'supplier_invoice')";
        const [recentActivities] = await db.execute(
            `SELECT id, actor_username AS actorUsername, actor_role AS actorRole,
                    action, target_type AS targetType, target_id AS targetId,
                    details, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_audit_logs
             ${activityTargetClause}
             ORDER BY id DESC LIMIT 12`
        );

        const operationalRooms = Number(roomStats.operationalRooms);
        const occupiedRooms = Number(occupancyStats.occupiedRooms);
        const availableRooms = Math.max(0, operationalRooms - occupiedRooms);

        res.json({
            totalRooms: Number(roomStats.totalRooms),
            cleanRooms: Number(roomStats.cleanRooms),
            dirtyRooms: Number(roomStats.dirtyRooms),
            inspectingRooms: Number(roomStats.inspectingRooms),
            maintenanceRooms: Number(roomStats.maintenanceRooms),
            availableRooms,
            occupiedRooms,
            totalBookings: Number(bookingStats.totalBookings),
            pendingBookings: Number(bookingStats.pendingBookings),
            confirmedBookings: Number(bookingStats.confirmedBookings),
            cancelledBookings: Number(bookingStats.cancelledBookings),
            todaysCheckIns: Number(bookingStats.todaysCheckIns),
            todaysCheckOuts: Number(bookingStats.todaysCheckOuts),
            checkedInBookings: Number(bookingStats.checkedInBookings),
            totalCustomers: Number(customerStats.totalCustomers),
            activeCustomers: Number(customerStats.activeCustomers),
            totalOrders: Number(orderStats.totalOrders),
            activeOrders: Number(orderStats.activeOrders),
            pendingReviews: Number(reviewStats.pendingReviews),
            activeInventoryAlerts: Number(alertStats.activeInventoryAlerts),
            unreadNotifications: Number(notifStats.unreadNotifications),
            revenueSummary,
            expenseSummary,
            profitSummary,
            recentActivities: recentActivities.map(row => ({ ...row, id: Number(row.id) }))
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
        !staffRoles.includes(role) || !validStrongPassword(password)) {
        return fail(res, 400, 'Provide a valid username, full name, role, and strong password (8+ characters with letters and numbers or symbols).');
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
        (password !== undefined && password !== '' && !validStrongPassword(password))) {
        return fail(res, 400, 'Provide valid staff details, role, active state, and optional strong password (8+ characters).');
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
        if (!active || Boolean(password)) {
            await revokeSessionsBySubject('admin', id);
        } else {
            for (const [token, session] of adminSessions.entries()) {
                if (session.user.id === id && session.user.role !== role) {
                    await deleteSessionRecord('admin', token);
                }
            }
            if (isSessionPersistenceActive()) {
                await db.execute(
                    "DELETE FROM agh_sessions WHERE session_scope = 'admin' AND subject_id = ? AND JSON_UNQUOTE(JSON_EXTRACT(payload_json, '$.user.role')) <> ?",
                    [id, role]
                );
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
                SUM(CASE WHEN is_active = TRUE AND housekeeping_status NOT IN ('maintenance', 'out_of_service') THEN 1 ELSE 0 END) AS units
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
    if (req.staffUser.role === 'reception' && ['maintenance', 'out_of_service'].includes(housekeepingStatus)) {
        return fail(res, 403, 'Only managers or housekeeping staff can place a room into maintenance or out of service.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [rooms] = await connection.execute(
            `SELECT id, room_number AS roomNumber, room_type AS roomType,
                    housekeeping_status AS housekeepingStatus, is_active AS active, notes, assigned_to AS assignedTo
             FROM agh_rooms WHERE id = ? FOR UPDATE`,
            [id]
        );
        const room = rooms[0];
        if (!room) {
            await connection.rollback();
            return fail(res, 404, 'Room not found.');
        }
        if (['maintenance', 'out_of_service'].includes(housekeepingStatus)) {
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
        await recordRoomStatusHistory(connection, {
            roomId: id,
            sourceModule: 'housekeeping',
            previousOperationalStatus: deriveRoomOperationalStatus({ ...room, active: room.active !== undefined ? room.active : true }, null, null),
            nextOperationalStatus: deriveRoomOperationalStatus({ active: room.active !== undefined ? room.active : true, housekeepingStatus }, null, null),
            previousHousekeepingStatus: room.housekeepingStatus || '',
            nextHousekeepingStatus: housekeepingStatus,
            changedBy: req.staffUser.username,
            notes: nextNotes || `Housekeeping set ${housekeepingStatus}`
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
        if (nextStatus === 'in_progress' && room.housekeepingStatus === 'dirty') {
            nextRoomStatus = 'cleaning';
        } else if (nextStatus === 'awaiting_inspection' && !['maintenance', 'out_of_service'].includes(room.housekeepingStatus)) {
            nextRoomStatus = 'inspecting';
        } else if (nextStatus === 'completed' && !['maintenance', 'out_of_service'].includes(room.housekeepingStatus)) {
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
                await recordRoomStatusHistory(connection, {
                    roomId: room.id,
                    sourceModule: 'housekeeping_task',
                    previousOperationalStatus: deriveRoomOperationalStatus(room, null, null),
                    nextOperationalStatus: deriveRoomOperationalStatus({ active: room.active, housekeepingStatus: nextRoomStatus }, null, null),
                    previousHousekeepingStatus: room.housekeepingStatus,
                    nextHousekeepingStatus: nextRoomStatus,
                    changedBy: req.staffUser.username,
                    notes: `Task #${id} (${nextStatus})`
                });
            }
        }

        if (markCompleted) {
            await connection.execute(
                `INSERT INTO agh_room_inspections (room_id, task_id, result, score, inspector_username, notes)
                 VALUES (?, ?, 'passed', 5, ?, ?)`,
                [room.id, id, req.staffUser.username, (nextNotes || `Task #${id} (${task.taskType}) inspection approved`).slice(0, 500)]
            );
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
        await recordRoomStatusHistory(connection, {
            roomId,
            sourceModule: 'maintenance',
            previousOperationalStatus: deriveRoomOperationalStatus({ active: true, housekeepingStatus: room.housekeepingStatus }, null, null),
            nextOperationalStatus: 'maintenance',
            previousHousekeepingStatus: room.housekeepingStatus,
            nextHousekeepingStatus: 'maintenance',
            changedBy: staffUser.username,
            notes: `Ticket ${ticketNumber}${noteText ? ` · ${noteText}` : ''}`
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
    await recordRoomStatusHistory(connection, {
        roomId,
        sourceModule: 'maintenance',
        previousOperationalStatus: 'maintenance',
        nextOperationalStatus: 'cleaning',
        previousHousekeepingStatus: 'maintenance',
        nextHousekeepingStatus: 'dirty',
        changedBy: staffUser.username,
        notes: `Maintenance ${ticketNumber} resolved; returned to housekeeping`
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

const bookingStatuses = ['pending', 'confirmed', 'checked_in', 'checked_out', 'no_show', 'cancelled', 'rejected'];

function escapeLikePattern(value) {
    return String(value).replace(/[!%_]/g, match => `!${match}`);
}

app.get('/api/admin/bookings', requireRole('manager', 'reception'), async (req, res, next) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const roomType = typeof req.query.roomType === 'string' ? req.query.roomType.trim() : '';
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';

    if (search.length > 120) {
        return fail(res, 400, 'Search query is too long.');
    }
    if (status && !bookingStatuses.includes(status)) {
        return fail(res, 400, 'Choose a valid booking status filter.');
    }
    if (roomType && !roomTypes.includes(roomType)) {
        return fail(res, 400, 'Choose a valid room type filter.');
    }
    if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) {
        return fail(res, 400, 'Choose a valid booking date range.');
    }

    const whereClauses = [];
    const params = [];
    if (search) {
        const pattern = `%${escapeLikePattern(search.toLowerCase())}%`;
        whereClauses.push(
            "(LOWER(booking_reference) LIKE ? ESCAPE '!' OR LOWER(customer_name) LIKE ? ESCAPE '!' OR LOWER(phone) LIKE ? ESCAPE '!' OR LOWER(email) LIKE ? ESCAPE '!')"
        );
        params.push(pattern, pattern, pattern, pattern);
    }
    if (status) {
        whereClauses.push('status = ?');
        params.push(status);
    }
    if (roomType) {
        whereClauses.push('room_type = ?');
        params.push(roomType);
    }
    if (from && to) {
        whereClauses.push('check_in <= ? AND check_out >= ?');
        params.push(to, from);
    } else if (from) {
        whereClauses.push('check_out >= ?');
        params.push(from);
    } else if (to) {
        whereClauses.push('check_in <= ?');
        params.push(to);
    }
    const whereSql = whereClauses.length ? ` WHERE ${whereClauses.join(' AND ')}` : '';

    try {
        const [rows] = await db.execute(
            `SELECT id, booking_reference AS bookingReference, customer_name AS customerName,
                    phone, email, room_type AS roomType, assigned_floor AS floor, guests,
                    room_count AS roomCount, check_in AS checkIn, check_out AS checkOut, nights,
                    nightly_rate AS nightlyRate, total_price AS totalPrice, payment_method AS paymentMethod,
                    payment_status AS paymentStatus, status, special_requests AS specialRequests,
                    DATE_FORMAT(checked_in_at, '%Y-%m-%d %H:%i:%s') AS checkedInAt,
                    checked_in_by AS checkedInBy,
                    DATE_FORMAT(checked_out_at, '%Y-%m-%d %H:%i:%s') AS checkedOutAt,
                    checked_out_by AS checkedOutBy,
                    created_at AS createdAt
             FROM agh_bookings${whereSql} ORDER BY created_at DESC LIMIT 200`,
            params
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
        const cancelCustId = await resolveBookingCustomerId(connection, request.bookingId);
        if (cancelCustId) {
            await createNotification(connection, {
                recipientScope: 'customer',
                customerId: cancelCustId,
                category: 'booking',
                title: `Cancellation request ${status}`,
                message: status === 'approved'
                    ? 'Your booking cancellation request was approved and your reservation is now cancelled.'
                    : 'Your booking cancellation request was declined. Contact the front desk for details.',
                referenceType: 'booking',
                referenceId: String(request.bookingId),
                dedupKey: `cust:booking:cancel_dec:${id}:${status}`
            });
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
        if (!Number.isSafeInteger(totalPrice)) {
            await connection.rollback();
            return fail(res, 400, 'The booking total is outside the supported range.');
        }
        const bookingReference = createReference('AGH');
        const [insert] = await connection.execute(
            `INSERT INTO agh_bookings
                (booking_reference, customer_name, phone, email, room_type, assigned_floor,
                 guests, room_count, check_in, check_out, nights, nightly_rate, total_price,
                 payment_method, payment_status, status, special_requests, checked_in_at, checked_in_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [bookingReference, body.customerName.trim(), body.phone.trim(), normalizedEmail,
                body.roomType, assignedFloor, body.guests, body.roomCount, body.checkIn,
                body.checkOut, nights, nightlyRate, totalPrice, body.paymentMethod,
                paymentStatus, status, (body.specialRequests || '').trim(),
                status === 'checked_in' ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null,
                status === 'checked_in' ? req.staffUser.username : null]
        );

        let assignedRoomIds = [];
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
            assignedRoomIds = assignResult.roomIds;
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

        if (status === 'checked_in' && assignedRoomIds.length > 0) {
            for (const rid of assignedRoomIds) {
                await recordRoomStatusHistory(connection, {
                    roomId: rid,
                    bookingId: insert.insertId,
                    sourceModule: 'walkin_check_in',
                    previousOperationalStatus: 'available',
                    nextOperationalStatus: 'occupied',
                    previousHousekeepingStatus: 'clean',
                    nextHousekeepingStatus: 'clean',
                    changedBy: req.staffUser.username,
                    notes: `Walk-in check-in (${bookingReference})`
                });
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
        await createNotification(connection, {
            recipientScope: 'admin',
            targetRole: 'manager,reception',
            category: 'booking',
            title: status === 'checked_in' ? 'Walk-in check-in completed' : 'New walk-in reservation',
            message: `${bookingReference} · ${body.customerName.trim()} · ${body.roomType} (${totalPrice} ETB)`,
            referenceType: 'booking',
            referenceId: bookingReference,
            dedupKey: `admin:booking:created:${bookingReference}`
        });
        const walkinCustId = await resolveBookingCustomerId(connection, insert.insertId, normalizedEmail);
        if (walkinCustId) {
            await createNotification(connection, {
                recipientScope: 'customer',
                customerId: walkinCustId,
                category: 'booking',
                title: status === 'checked_in' ? 'Checked in to your stay' : 'Walk-in reservation recorded',
                message: `Reservation ${bookingReference} (${body.roomType}, ${body.checkIn} to ${body.checkOut}) is ${status.replace('_', ' ')}.`,
                referenceType: 'booking',
                referenceId: bookingReference,
                dedupKey: `cust:booking:created:${bookingReference}`
            });
        }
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

        const becomingCheckedIn = status === 'checked_in' && booking.status !== 'checked_in';
        const becomingCheckedOut = status === 'checked_out' && booking.status !== 'checked_out';
        await connection.execute(
            `UPDATE agh_bookings SET status = ?, payment_status = ?,
                 checked_in_at = IF(?, COALESCE(checked_in_at, UTC_TIMESTAMP()), checked_in_at),
                 checked_in_by = IF(?, COALESCE(checked_in_by, ?), checked_in_by),
                 checked_out_at = IF(?, COALESCE(checked_out_at, UTC_TIMESTAMP()), checked_out_at),
                 checked_out_by = IF(?, COALESCE(checked_out_by, ?), checked_out_by)
             WHERE id = ?`,
            [
                status,
                paymentStatus,
                becomingCheckedIn ? 1 : 0,
                becomingCheckedIn ? 1 : 0,
                req.staffUser.username,
                becomingCheckedOut ? 1 : 0,
                becomingCheckedOut ? 1 : 0,
                req.staffUser.username,
                booking.id
            ]
        );

        if (becomingCheckedIn && activeRoomIds.length > 0) {
            for (const rid of activeRoomIds) {
                await recordRoomStatusHistory(connection, {
                    roomId: rid,
                    bookingId: booking.id,
                    sourceModule: 'check_in',
                    previousOperationalStatus: 'reserved',
                    nextOperationalStatus: 'occupied',
                    previousHousekeepingStatus: 'clean',
                    nextHousekeepingStatus: 'clean',
                    changedBy: req.staffUser.username,
                    notes: `Guest checked in (${req.params.reference})`
                });
            }
        }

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
            if (becomingCheckedOut) {
                for (const rid of activeRoomIds) {
                    await recordRoomStatusHistory(connection, {
                        roomId: rid,
                        bookingId: booking.id,
                        sourceModule: 'check_out',
                        previousOperationalStatus: 'occupied',
                        nextOperationalStatus: 'cleaning',
                        previousHousekeepingStatus: 'clean',
                        nextHousekeepingStatus: 'dirty',
                        changedBy: req.staffUser.username,
                        notes: `Guest checked out (${req.params.reference}); marked dirty`
                    });
                }
            }
        }
        if (['cancelled', 'rejected', 'no_show'].includes(status)) {
            await connection.execute(
                'DELETE FROM agh_booking_room_assignments WHERE booking_id = ?',
                [booking.id]
            );
        }
        if (['cancelled', 'rejected'].includes(status)) {
            await connection.execute(
                `UPDATE agh_booking_cancellation_requests
                 SET status = ?, reviewed_at = CURRENT_TIMESTAMP
                 WHERE booking_id = ? AND status = 'pending'`,
                [status === 'cancelled' ? 'approved' : 'rejected', booking.id]
            );
        }

        if (status !== booking.status) {
            const bookingCustomerId = await resolveBookingCustomerId(connection, booking.id);
            if (bookingCustomerId) {
                const statusTitleMap = {
                    confirmed: 'Reservation confirmed',
                    checked_in: 'Welcome — check-in complete',
                    checked_out: 'Check-out complete — thank you',
                    cancelled: 'Reservation cancelled',
                    rejected: 'Reservation could not be confirmed',
                    no_show: 'Reservation marked no-show'
                };
                const statusMessageMap = {
                    confirmed: `Reservation ${req.params.reference} (${booking.checkIn} to ${booking.checkOut}) is confirmed.`,
                    checked_in: `You are checked in for ${req.params.reference}. Enjoy your stay at Aderavanta Grand Hotel.`,
                    checked_out: `Thank you for staying with us (${req.params.reference}). Your completed stay is now eligible for guest feedback.`,
                    cancelled: `Reservation ${req.params.reference} has been cancelled.`,
                    rejected: `Reservation ${req.params.reference} could not be confirmed.`,
                    no_show: `Reservation ${req.params.reference} was marked as a no-show.`
                };
                await createNotification(connection, {
                    recipientScope: 'customer',
                    customerId: bookingCustomerId,
                    category: 'booking',
                    title: statusTitleMap[status] || `Reservation updated (${status})`,
                    message: statusMessageMap[status] || `Reservation ${req.params.reference} status is now ${status}.`,
                    referenceType: 'booking',
                    referenceId: req.params.reference,
                    dedupKey: `cust:booking:status:${req.params.reference}:${status}`
                });
            }
            if (status === 'checked_out') {
                await createNotification(connection, {
                    recipientScope: 'admin',
                    targetRole: 'manager,reception,housekeeping',
                    category: 'booking',
                    title: 'Guest checked out — room turnover queued',
                    message: `${req.params.reference} checked out; assigned room(s) marked dirty for housekeeping.`,
                    referenceType: 'booking',
                    referenceId: req.params.reference,
                    dedupKey: `admin:booking:checkout:${req.params.reference}`
                });
            }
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
        await recordRoomStatusHistory(connection, {
            roomId: Number(currentAssignment[0].roomId),
            bookingId: booking.id,
            sourceModule: 'room_transfer',
            previousOperationalStatus: 'occupied',
            nextOperationalStatus: 'cleaning',
            previousHousekeepingStatus: 'clean',
            nextHousekeepingStatus: 'dirty',
            changedBy: req.staffUser.username,
            notes: `Transferred out (${fromNum} -> ${toNum})`
        });
        await recordRoomStatusHistory(connection, {
            roomId: target.id,
            bookingId: booking.id,
            sourceModule: 'room_transfer',
            previousOperationalStatus: 'available',
            nextOperationalStatus: 'occupied',
            previousHousekeepingStatus: target.housekeepingStatus,
            nextHousekeepingStatus: target.housekeepingStatus,
            changedBy: req.staffUser.username,
            notes: `Transferred in (${fromNum} -> ${toNum})`
        });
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
                    DATE_FORMAT(checked_in_at, '%Y-%m-%d %H:%i:%s') AS checkedInAt,
                    checked_in_by AS checkedInBy,
                    DATE_FORMAT(checked_out_at, '%Y-%m-%d %H:%i:%s') AS checkedOutAt,
                    checked_out_by AS checkedOutBy,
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

const parseMenuImageBody = express.raw({
    type: Array.from(menuImageTypes.keys()),
    limit: '5mb'
});

function parseMenuImageRequest(req, res, next) {
    parseMenuImageBody(req, res, error => {
        if (error && error.type === 'entity.too.large') {
            return fail(res, 413, 'Menu images must be 5 MB or smaller.');
        }
        if (error) return next(error);
        next();
    });
}

app.get('/api/admin/menu/categories', requireRole('manager', 'kitchen'), async (req, res, next) => {
    try {
        const [categories] = await db.execute(
            `SELECT category.id, category.name, category.is_active AS active,
                    COUNT(item.id) AS itemCount
             FROM agh_menu_categories AS category
             LEFT JOIN agh_menu_items AS item
               ON item.category = category.name
              AND (item.is_demo = FALSE OR ? = TRUE)
             GROUP BY category.id, category.name, category.is_active
             ORDER BY category.name`,
            [isDemoDataMode()]
        );
        res.json(categories.map(category => ({
            ...category,
            id: Number(category.id),
            active: Boolean(category.active),
            itemCount: Number(category.itemCount)
        })));
    } catch (error) {
        next(error);
    }
});

app.post('/api/admin/menu/categories', requireRole('manager'), async (req, res, next) => {
    const { name } = req.body || {};
    if (!isValidMenuCategoryName(name)) {
        return fail(res, 400, 'Provide a category name between 2 and 60 characters.');
    }
    try {
        const [result] = await db.execute(
            'INSERT INTO agh_menu_categories (name) VALUES (?)',
            [name.trim()]
        );
        res.status(201).json({ id: Number(result.insertId), name: name.trim() });
    } catch (error) {
        if (isDuplicateEntryError(error)) return fail(res, 409, 'That menu category already exists.');
        next(error);
    }
});

app.put('/api/admin/menu/categories/:id', requireRole('manager'), async (req, res, next) => {
    const id = Number(req.params.id);
    const { name } = req.body || {};
    if (!Number.isSafeInteger(id) || id < 1 || !isValidMenuCategoryName(name)) {
        return fail(res, 400, 'Provide a valid category ID and name.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [rows] = await connection.execute(
            'SELECT name FROM agh_menu_categories WHERE id = ? FOR UPDATE',
            [id]
        );
        if (!rows[0]) {
            await connection.rollback();
            return fail(res, 404, 'Menu category not found.');
        }
        const previousName = rows[0].name;
        const nextName = name.trim();
        await connection.execute(
            'UPDATE agh_menu_categories SET name = ? WHERE id = ?',
            [nextName, id]
        );
        await connection.execute(
            'UPDATE agh_menu_items SET category = ? WHERE category = ?',
            [nextName, previousName]
        );
        await connection.commit();
        res.json({ saved: true });
    } catch (error) {
        if (connection) await connection.rollback();
        if (isDuplicateEntryError(error)) return fail(res, 409, 'That menu category already exists.');
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.patch('/api/admin/menu/categories/:id', requireRole('manager'), async (req, res, next) => {
    const id = Number(req.params.id);
    const { active } = req.body || {};
    if (!Number.isSafeInteger(id) || id < 1 || typeof active !== 'boolean') {
        return fail(res, 400, 'Provide a valid category and active state.');
    }
    try {
        const [result] = await db.execute(
            'UPDATE agh_menu_categories SET is_active = ? WHERE id = ?',
            [active, id]
        );
        if (!await existsWhenUnchanged(
            result,
            'SELECT id FROM agh_menu_categories WHERE id = ?',
            [id]
        )) return fail(res, 404, 'Menu category not found.');
        res.json({ saved: true });
    } catch (error) {
        next(error);
    }
});

app.delete('/api/admin/menu/categories/:id', requireRole('manager'), async (req, res, next) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return fail(res, 400, 'Provide a valid category ID.');
    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [rows] = await connection.execute(
            'SELECT name FROM agh_menu_categories WHERE id = ? FOR UPDATE',
            [id]
        );
        if (!rows[0]) {
            await connection.rollback();
            return fail(res, 404, 'Menu category not found.');
        }
        const [items] = await connection.execute(
            'SELECT id FROM agh_menu_items WHERE category = ? LIMIT 1 FOR UPDATE',
            [rows[0].name]
        );
        if (items.length) {
            await connection.rollback();
            return fail(res, 409, 'Move or delete its menu items before deleting this category.');
        }
        await connection.execute('DELETE FROM agh_menu_categories WHERE id = ?', [id]);
        await connection.commit();
        res.json({ deleted: true });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.post('/api/admin/menu/images', requireRole('manager'), parseMenuImageRequest, async (req, res, next) => {
    const mediaType = String(req.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
    const imageType = menuImageTypes.get(mediaType);
    if (!imageType || !Buffer.isBuffer(req.body) || req.body.length === 0 ||
        !imageType.signature(req.body)) {
        return fail(res, 415, 'Upload a valid JPEG, PNG, or WebP image.');
    }
    const filename = `${crypto.randomBytes(16).toString('hex')}.${imageType.extension}`;
    try {
        await fs.mkdir(menuImageDirectory, { recursive: true });
        await fs.writeFile(path.join(menuImageDirectory, filename), req.body, {
            flag: 'wx',
            mode: 0o644
        });
        res.status(201).json({ image: `/menu-images/${filename}` });
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/menu', requireRole('manager', 'kitchen'), async (req, res, next) => {
    try {
        const [items] = await db.execute(
            `SELECT id, item_type AS type, name, description, category, price, image,
                    is_active AS active, is_available AS available, is_demo AS isDemo
             FROM agh_menu_items
             WHERE is_demo = FALSE OR ? = TRUE
             ORDER BY item_type, category, name`,
            [isDemoDataMode()]
        );
        res.set('X-Menu-Pricing-Mode', isDemoDataMode() ? 'demo' : 'standard');
        res.json(items.map(item => ({
            ...item,
            id: Number(item.id),
            price: Number(item.price),
            active: Boolean(item.active),
            available: Boolean(item.available),
            isDemo: Boolean(item.isDemo)
        })));
    } catch (error) {
        next(error);
    }
});

app.post('/api/admin/menu', requireRole('manager'), async (req, res, next) => {
    const {
        type,
        name,
        description,
        category,
        price,
        image = '',
        active = true,
        available = true
    } = req.body || {};
    const priceCents = menuPriceToCents(price);
    if (!['food', 'drink'].includes(type) || !stringValue(name, 2, 100) ||
        !stringValue(description, 2, 500) || !isValidMenuCategoryName(category) ||
        priceCents === null || typeof image !== 'string' || image.length > 500 ||
        !validImageUrl(image) || typeof active !== 'boolean' || typeof available !== 'boolean') {
        return fail(res, 400, 'Provide valid menu details, a price with up to two decimals, and an HTTPS image URL.');
    }
    try {
        const [categories] = await db.execute(
            'SELECT id FROM agh_menu_categories WHERE name = ? AND is_active = TRUE LIMIT 1',
            [category.trim()]
        );
        if (!categories.length) return fail(res, 400, 'Choose an active menu category.');
        const [result] = await db.execute(
            `INSERT INTO agh_menu_items
                (item_type, name, description, category, price, image, is_active, is_available, is_demo)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [type, name.trim(), description.trim(), category.trim(), priceCents / 100,
                image, active, available, isDemoDataMode()]
        );
        res.status(201).json({ id: Number(result.insertId) });
    } catch (error) {
        next(error);
    }
});

app.put('/api/admin/menu/:id', requireRole('manager'), async (req, res, next) => {
    const { type, name, description, category, price, image = '', active, available } = req.body || {};
    const id = Number(req.params.id);
    const priceCents = menuPriceToCents(price);
    if (!Number.isSafeInteger(id) || id < 1 || !['food', 'drink'].includes(type) ||
        !stringValue(name, 2, 100) || !stringValue(description, 2, 500) ||
        !isValidMenuCategoryName(category) || priceCents === null ||
        typeof image !== 'string' || image.length > 500 || !validImageUrl(image) ||
        typeof active !== 'boolean' || typeof available !== 'boolean') {
        return fail(res, 400, 'Provide valid menu details, a price with up to two decimals, and an HTTPS image URL.');
    }
    try {
        const [categories] = await db.execute(
            'SELECT id FROM agh_menu_categories WHERE name = ? AND is_active = TRUE LIMIT 1',
            [category.trim()]
        );
        if (!categories.length) return fail(res, 400, 'Choose an active menu category.');
        const [result] = await db.execute(
            `UPDATE agh_menu_items
             SET item_type = ?, name = ?, description = ?, category = ?, price = ?,
                 image = ?, is_active = ?, is_available = ?
             WHERE id = ? AND (is_demo = FALSE OR ? = TRUE)`,
            [type, name.trim(), description.trim(), category.trim(), priceCents / 100,
                image, active, available, id, isDemoDataMode()]
        );
        if (!await existsWhenUnchanged(
            result,
            'SELECT id FROM agh_menu_items WHERE id = ? AND (is_demo = FALSE OR ? = TRUE)',
            [id, isDemoDataMode()]
        )) return fail(res, 404, 'Menu item not found.');
        res.json({ saved: true });
    } catch (error) {
        next(error);
    }
});

app.patch('/api/admin/menu/:id', requireRole('manager', 'kitchen'), async (req, res, next) => {
    const id = Number(req.params.id);
    const { active, available } = req.body || {};
    const changesActive = typeof active === 'boolean' && available === undefined;
    const changesAvailability = typeof available === 'boolean' && active === undefined;
    if (!Number.isSafeInteger(id) || id < 1 || (!changesActive && !changesAvailability)) {
        return fail(res, 400, 'Provide one valid menu item status.');
    }
    const column = changesActive ? 'is_active' : 'is_available';
    const value = changesActive ? active : available;
    try {
        const [result] = await db.execute(
            `UPDATE agh_menu_items SET ${column} = ?
             WHERE id = ? AND (is_demo = FALSE OR ? = TRUE)`,
            [value, id, isDemoDataMode()]
        );
        if (!await existsWhenUnchanged(
            result,
            'SELECT id FROM agh_menu_items WHERE id = ? AND (is_demo = FALSE OR ? = TRUE)',
            [id, isDemoDataMode()]
        )) return fail(res, 404, 'Menu item not found.');
        res.json({ saved: true });
    } catch (error) {
        next(error);
    }
});

app.delete('/api/admin/menu/:id', requireRole('manager'), async (req, res, next) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return fail(res, 400, 'Provide a valid menu item ID.');
    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [items] = await connection.execute(
            `SELECT id FROM agh_menu_items
             WHERE id = ? AND (is_demo = FALSE OR ? = TRUE) FOR UPDATE`,
            [id, isDemoDataMode()]
        );
        if (!items.length) {
            await connection.rollback();
            return fail(res, 404, 'Menu item not found.');
        }
        const [orders] = await connection.execute(
            'SELECT id FROM agh_restaurant_order_items WHERE menu_item_id = ? LIMIT 1 FOR UPDATE',
            [id]
        );
        if (orders.length) {
            await connection.execute(
                'UPDATE agh_menu_items SET is_active = FALSE, is_available = FALSE WHERE id = ?',
                [id]
            );
            await connection.commit();
            return res.json({ deleted: false, archived: true });
        }
        await connection.execute('DELETE FROM agh_menu_items WHERE id = ?', [id]);
        await connection.commit();
        res.json({ deleted: true, archived: false });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.get('/api/admin/orders', requireRole('manager', 'kitchen'), async (req, res, next) => {
    try {
        const [orders] = await db.execute(
            `SELECT id, order_number AS orderNumber, customer_name AS customerName, phone,
                    service_type AS serviceType, room_number AS roomNumber,
                    table_number AS tableNumber, total_price AS totalPrice,
                    special_instructions AS specialInstructions, status,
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
        if (status !== current.status) {
            const [linkedOrders] = await db.execute(
                `SELECT o.id, co.customer_id AS customerId
                 FROM agh_restaurant_orders o
                 LEFT JOIN agh_customer_orders co ON co.order_id = o.id
                 WHERE o.order_number = ? LIMIT 1`,
                [req.params.number]
            );
            const orderCustId = linkedOrders && linkedOrders[0] && linkedOrders[0].customerId
                ? Number(linkedOrders[0].customerId)
                : null;
            if (orderCustId) {
                await createNotification(db, {
                    recipientScope: 'customer',
                    customerId: orderCustId,
                    category: 'order',
                    title: `Restaurant order ${status}`,
                    message: `Your order ${req.params.number} is now ${status}.`,
                    referenceType: 'order',
                    referenceId: req.params.number,
                    dedupKey: `cust:order:status:${req.params.number}:${status}`
                });
            }
            if (status === 'ready' || status === 'cancelled') {
                await createNotification(db, {
                    recipientScope: 'admin',
                    targetRole: status === 'ready' ? 'manager,kitchen,reception' : 'manager,kitchen',
                    category: 'order',
                    title: status === 'ready' ? 'Restaurant order ready' : 'Restaurant order cancelled',
                    message: `Order ${req.params.number} moved to ${status}.`,
                    referenceType: 'order',
                    referenceId: req.params.number,
                    dedupKey: `admin:order:status:${req.params.number}:${status}`
                });
            }
        }
        res.json({ saved: true });
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/reviews', requireRole('manager', 'reception'), async (req, res, next) => {
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const ratingRaw = typeof req.query.rating === 'string' ? req.query.rating.trim() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const rating = ratingRaw ? Number(ratingRaw) : null;
    if ((status && !['pending', 'published', 'rejected'].includes(status)) ||
        (ratingRaw && (!Number.isSafeInteger(rating) || rating < 1 || rating > 5)) ||
        search.length > 120) {
        return fail(res, 400, 'Provide valid review moderation filter parameters.');
    }
    try {
        const filters = [];
        const params = [];
        if (status) {
            filters.push('status = ?');
            params.push(status);
        }
        if (rating !== null) {
            filters.push('rating = ?');
            params.push(rating);
        }
        if (search) {
            const pattern = `%${escapeLikePattern(search)}%`;
            filters.push("(guest_name LIKE ? ESCAPE '!' OR review_text LIKE ? ESCAPE '!' OR COALESCE(admin_response, '') LIKE ? ESCAPE '!')");
            params.push(pattern, pattern, pattern);
        }
        const whereClause = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
        const [rows] = await db.execute(
            `SELECT id, guest_name AS guestName, rating, review_text AS reviewText,
                    cleanliness_rating AS cleanlinessRating,
                    service_rating AS serviceRating, food_rating AS foodRating,
                    booking_id IS NOT NULL AS verifiedStay,
                    admin_response AS adminResponse,
                    DATE_FORMAT(responded_at, '%Y-%m-%d %H:%i:%s') AS respondedAt,
                    moderated_by AS moderatedBy,
                    DATE_FORMAT(moderated_at, '%Y-%m-%d %H:%i:%s') AS moderatedAt,
                    status, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_reviews ${whereClause ? `${whereClause} ` : ''}ORDER BY created_at DESC LIMIT 300`,
            params
        );
        res.json(rows.map(row => ({
            ...row,
            id: Number(row.id),
            rating: Number(row.rating),
            cleanlinessRating: row.cleanlinessRating === null ? null : Number(row.cleanlinessRating),
            serviceRating: row.serviceRating === null ? null : Number(row.serviceRating),
            foodRating: row.foodRating === null ? null : Number(row.foodRating),
            verifiedStay: Boolean(row.verifiedStay)
        })));
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/reviews/analytics', requireRole('manager', 'reception'), async (req, res, next) => {
    try {
        const [[stats]] = await db.execute(
            `SELECT COUNT(*) AS reviewCount,
                    COALESCE(AVG(rating), 0) AS averageRating,
                    COALESCE(AVG(cleanliness_rating), 0) AS averageCleanliness,
                    COALESCE(AVG(service_rating), 0) AS averageService,
                    COALESCE(AVG(food_rating), 0) AS averageFood,
                    COALESCE(SUM(rating >= 4), 0) AS positiveCount,
                    COALESCE(SUM(rating <= 2), 0) AS negativeCount,
                    COALESCE(SUM(cleanliness_rating <= 2), 0) AS cleanlinessIssues,
                    COALESCE(SUM(service_rating <= 2), 0) AS serviceIssues,
                    COALESCE(SUM(food_rating <= 2), 0) AS foodIssues,
                    COALESCE(SUM(status = 'pending'), 0) AS pendingCount,
                    COALESCE(SUM(status = 'published'), 0) AS publishedCount,
                    COALESCE(SUM(status = 'rejected'), 0) AS rejectedCount
             FROM agh_reviews WHERE status IN ('published', 'pending', 'rejected')`
        );
        const problemCategories = [
            { category: 'Room cleanliness', count: Number(stats.cleanlinessIssues) },
            { category: 'Staff service', count: Number(stats.serviceIssues) },
            { category: 'Food quality', count: Number(stats.foodIssues) }
        ].sort((left, right) => right.count - left.count);
        res.json({
            reviewCount: Number(stats.reviewCount),
            averageRatings: {
                overall: Number(stats.averageRating),
                cleanliness: Number(stats.averageCleanliness),
                staffService: Number(stats.averageService),
                foodQuality: Number(stats.averageFood)
            },
            positiveCount: Number(stats.positiveCount),
            negativeCount: Number(stats.negativeCount),
            statusCounts: {
                pending: Number(stats.pendingCount || 0),
                published: Number(stats.publishedCount || 0),
                rejected: Number(stats.rejectedCount || 0)
            },
            problemCategories
        });
    } catch (error) {
        next(error);
    }
});

app.patch('/api/admin/reviews/:id', requireRole('manager', 'reception'), async (req, res, next) => {
    const { status, adminResponse } = req.body || {};
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1 ||
        !['pending', 'published', 'rejected'].includes(status) ||
        (adminResponse !== undefined && adminResponse !== null &&
            (typeof adminResponse !== 'string' || adminResponse.length > 1000))) {
        return fail(res, 400, 'Choose a valid review and moderation status, with a response of up to 1000 characters.');
    }
    try {
        const responseProvided = adminResponse !== undefined;
        const normalizedResponse = typeof adminResponse === 'string' && adminResponse.trim()
            ? adminResponse.trim()
            : null;
        const [result] = responseProvided
            ? await db.execute(
                `UPDATE agh_reviews
                 SET status = ?, admin_response = ?,
                     responded_at = IF(? IS NULL, NULL, CURRENT_TIMESTAMP)
                 WHERE id = ?`,
                [status, normalizedResponse, normalizedResponse, id]
            )
            : await db.execute(
                'UPDATE agh_reviews SET status = ? WHERE id = ?',
                [status, id]
            );
        if (!await existsWhenUnchanged(
            result,
            'SELECT id FROM agh_reviews WHERE id = ?',
            [id]
        )) return fail(res, 404, 'Review not found.');
        await db.execute(
            'UPDATE agh_reviews SET moderated_by = ?, moderated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [req.staffUser.username, id]
        );
        await recordAuditLog(
            db,
            req.staffUser,
            'review_moderated',
            'review',
            id,
            `Status: ${status}${normalizedResponse ? ' · hotel response saved' : ''}`
        );
        const [reviewRows] = await db.execute(
            'SELECT customer_id AS customerId FROM agh_reviews WHERE id = ? LIMIT 1',
            [id]
        );
        const reviewCustomerId = reviewRows && reviewRows[0] && reviewRows[0].customerId
            ? Number(reviewRows[0].customerId)
            : null;
        if (reviewCustomerId && (status !== 'pending' || normalizedResponse)) {
            const responseHash = computeFinanceHash({ status, normalizedResponse }).slice(0, 12);
            const title = status === 'published'
                ? (normalizedResponse ? 'Your review was published with a hotel reply' : 'Your review was published')
                : status === 'rejected'
                    ? 'Update on your submitted review'
                    : 'The hotel responded to your review';
            const message = normalizedResponse
                ? `Hotel response: "${normalizedResponse.slice(0, 320)}"`
                : `Your feedback status has been updated to ${status}.`;
            await createNotification(db, {
                recipientScope: 'customer',
                customerId: reviewCustomerId,
                category: 'review',
                title,
                message,
                referenceType: 'review',
                referenceId: String(id),
                dedupKey: `cust:review:mod:${id}:${status}:${responseHash}`
            });
        }
        res.json({ saved: true });
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/payments', requireRole('manager', 'reception', 'accountant'), async (req, res, next) => {
    const targetType = typeof req.query.targetType === 'string' ? req.query.targetType.trim() : '';
    const method = typeof req.query.method === 'string' ? req.query.method.trim() : '';
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';
    if ((targetType && !['booking', 'order', 'other'].includes(targetType)) ||
        (method && !paymentMethods.includes(method)) ||
        (from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) {
        return fail(res, 400, 'Choose valid payment filter options.');
    }
    const whereClauses = [];
    const params = [];
    if (targetType === 'booking') whereClauses.push('p.booking_id IS NOT NULL');
    else if (targetType === 'order') whereClauses.push('p.order_id IS NOT NULL');
    else if (targetType === 'other') whereClauses.push('p.booking_id IS NULL AND p.order_id IS NULL');
    if (method) {
        whereClauses.push('p.method = ?');
        params.push(method);
    }
    if (from && to) {
        whereClauses.push('p.paid_at BETWEEN ? AND ?');
        params.push(from, to);
    } else if (from) {
        whereClauses.push('p.paid_at >= ?');
        params.push(from);
    } else if (to) {
        whereClauses.push('p.paid_at <= ?');
        params.push(to);
    }
    const whereSql = whereClauses.length ? ` WHERE ${whereClauses.join(' AND ')}` : '';
    try {
        const [rows] = await db.execute(
            `SELECT p.id, p.receipt_number AS receiptNumber, p.payment_type AS paymentType,
                    p.method, p.amount, p.reference_code AS referenceCode, p.notes,
                    p.recorded_by AS recordedBy, p.paid_at AS paidAt,
                    p.income_category AS incomeCategory, p.income_title AS incomeTitle,
                    DATE_FORMAT(p.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
                    b.booking_reference AS bookingReference, b.customer_name AS bookingGuest,
                    o.order_number AS orderNumber, o.customer_name AS orderGuest
             FROM agh_payments p
             LEFT JOIN agh_bookings b ON b.id = p.booking_id
             LEFT JOIN agh_restaurant_orders o ON o.id = p.order_id${whereSql}
             ORDER BY p.paid_at DESC, p.id DESC LIMIT 200`,
            params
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

app.get('/api/admin/payment-intents', requireRole('manager', 'reception', 'accountant'), async (req, res, next) => {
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

async function recordOtherIncomeTransaction(req, {
    incomeCategory,
    incomeTitle,
    method,
    amount,
    referenceCode = '',
    notes = '',
    paidAt = hotelToday(),
    idempotencyKey
}) {
    const cleanRef = referenceCode.trim();
    const cleanNotes = notes.trim();
    const cleanTitle = incomeTitle.trim();
    const cleanKey = idempotencyKey ? idempotencyKey.trim() : null;
    const hash = cleanKey
        ? computeFinanceHash({
            targetType: 'other',
            incomeCategory,
            incomeTitle: cleanTitle,
            method,
            amount,
            referenceCode: cleanRef,
            notes: cleanNotes,
            paidAt
        })
        : null;

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();

        if (cleanKey) {
            const [existing] = await connection.execute(
                `SELECT id, receipt_number AS receiptNumber, request_hash AS requestHash
                 FROM agh_payments WHERE idempotency_key = ? FOR UPDATE`,
                [cleanKey]
            );
            if (existing.length) {
                if (existing[0].requestHash !== hash) {
                    await connection.rollback();
                    return { errorStatus: 409, error: 'This idempotency key was already used for a different other-income entry.' };
                }
                await connection.commit();
                return {
                    status: 200,
                    payload: {
                        id: Number(existing[0].id),
                        receiptNumber: existing[0].receiptNumber,
                        duplicate: true
                    }
                };
            }
        }

        const receiptNumber = createReference('RCPT');
        const [insert] = await connection.execute(
            `INSERT INTO agh_payments
                (receipt_number, booking_id, order_id, payment_type, method, amount, reference_code, notes, recorded_by, paid_at, income_category, income_title, idempotency_key, request_hash)
             VALUES (?, NULL, NULL, 'payment', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [receiptNumber, method, amount, cleanRef, cleanNotes, req.staffUser.username, paidAt, incomeCategory, cleanTitle, cleanKey, hash]
        );
        await recordAuditLog(
            connection,
            req.staffUser,
            'other_income_recorded',
            'other_income',
            receiptNumber,
            `${incomeCategory}: ${cleanTitle} · ${amount} ETB · ${method}`
        );
        await createNotification(connection, {
            recipientScope: 'admin',
            targetRole: 'manager,accountant',
            category: 'payment',
            title: 'Other income recorded',
            message: `${receiptNumber} · ${incomeCategory}: ${cleanTitle} (${amount} ETB via ${method}).`,
            referenceType: 'payment',
            referenceId: receiptNumber,
            dedupKey: `admin:payment:${receiptNumber}`
        });
        await connection.commit();
        return {
            status: 201,
            payload: {
                id: Number(insert.insertId),
                receiptNumber,
                incomeCategory,
                incomeTitle: cleanTitle,
                amount,
                paidAt,
                duplicate: false
            }
        };
    } catch (error) {
        if (connection) await connection.rollback();
        throw error;
    } finally {
        if (connection) connection.release();
    }
}

app.post('/api/admin/payments', requireRole('manager', 'reception', 'accountant'), async (req, res, next) => {
    const {
        targetType,
        reference = '',
        paymentType = 'payment',
        method,
        amount,
        referenceCode = '',
        notes = '',
        paidAt = hotelToday(),
        incomeCategory,
        incomeTitle,
        idempotencyKey
    } = req.body || {};

    if (idempotencyKey !== undefined && !stringValue(idempotencyKey, 12, 64)) {
        return fail(res, 400, 'Provide a valid transaction idempotency key (12 to 64 characters).');
    }

    if (targetType === 'other') {
        if (!['manager', 'accountant'].includes(req.staffUser.role)) {
            return fail(res, 403, 'Only managers or accountants can record other-income transactions.');
        }
        if (!otherIncomeCategories.includes(incomeCategory) || !stringValue(incomeTitle, 2, 120) ||
            paymentType !== 'payment' || !paymentMethods.includes(method) ||
            !Number.isSafeInteger(amount) || amount < 1 || amount > 100000000 ||
            typeof referenceCode !== 'string' || referenceCode.length > 80 ||
            typeof notes !== 'string' || notes.length > 300 || !validDate(paidAt)) {
            return fail(res, 400, 'Provide a valid other-income category, title, method, amount, and date.');
        }
        try {
            const result = await recordOtherIncomeTransaction(req, {
                incomeCategory,
                incomeTitle,
                method,
                amount,
                referenceCode,
                notes,
                paidAt,
                idempotencyKey
            });
            if (result.error) return fail(res, result.errorStatus, result.error);
            return res.status(result.status).json(result.payload);
        } catch (error) {
            if (isDuplicateEntryError(error)) return fail(res, 409, 'This transaction has already been recorded.');
            return next(error);
        }
    }

    if (!['booking', 'order'].includes(targetType) || !stringValue(reference, 5, 24) ||
        !['payment', 'refund'].includes(paymentType) || !paymentMethods.includes(method) ||
        !Number.isSafeInteger(amount) || amount < 1 || amount > 100000000 ||
        typeof referenceCode !== 'string' || referenceCode.length > 80 ||
        typeof notes !== 'string' || notes.length > 300 || !validDate(paidAt)) {
        return fail(res, 400, 'Provide valid payment target, type, method, amount, and date.');
    }

    const normalizedRef = reference.trim().toUpperCase();
    const cleanRefCode = referenceCode.trim();
    const cleanIdempotencyKey = idempotencyKey ? idempotencyKey.trim() : null;
    const requestHash = cleanIdempotencyKey
        ? computeFinanceHash({ targetType, normalizedRef, paymentType, method, amount, referenceCode: cleanRefCode, notes: notes.trim(), paidAt })
        : null;
    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();

        if (cleanIdempotencyKey) {
            const [existingIdem] = await connection.execute(
                `SELECT id, receipt_number AS receiptNumber, request_hash AS requestHash
                 FROM agh_payments WHERE idempotency_key = ? FOR UPDATE`,
                [cleanIdempotencyKey]
            );
            if (existingIdem.length) {
                if (existingIdem[0].requestHash !== requestHash) {
                    await connection.rollback();
                    return fail(res, 409, 'This idempotency key was already used for a different payment transaction.');
                }
                await connection.commit();
                return res.status(200).json({
                    id: Number(existingIdem[0].id),
                    receiptNumber: existingIdem[0].receiptNumber,
                    duplicate: true
                });
            }
        }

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
            if (paymentType === 'payment' && cleanRefCode) {
                const [dupRef] = await connection.execute(
                    `SELECT id FROM agh_payments
                     WHERE booking_id = ? AND payment_type = 'payment' AND reference_code = ?
                     LIMIT 1`,
                    [bookingId, cleanRefCode]
                );
                if (dupRef.length) {
                    await connection.rollback();
                    return fail(res, 409, `Reference code ${cleanRefCode} was already recorded for ${normalizedRef}.`);
                }
            }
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
        const [insert] = cleanIdempotencyKey
            ? await connection.execute(
                `INSERT INTO agh_payments
                    (receipt_number, booking_id, order_id, payment_type, method, amount, reference_code, notes, recorded_by, paid_at, idempotency_key, request_hash)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [receiptNumber, bookingId, orderId, paymentType, method, amount,
                    cleanRefCode, notes.trim(), req.staffUser.username, paidAt, cleanIdempotencyKey, requestHash]
            )
            : await connection.execute(
                `INSERT INTO agh_payments
                    (receipt_number, booking_id, order_id, payment_type, method, amount, reference_code, notes, recorded_by, paid_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [receiptNumber, bookingId, orderId, paymentType, method, amount,
                    cleanRefCode, notes.trim(), req.staffUser.username, paidAt]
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
        await createNotification(connection, {
            recipientScope: 'admin',
            targetRole: targetType === 'booking' ? 'manager,accountant,reception' : 'manager,accountant,kitchen',
            category: 'payment',
            title: paymentType === 'refund' ? 'Payment refund recorded' : 'Payment recorded',
            message: `${receiptNumber} · ${amount} ETB (${method}) for ${targetType} ${normalizedRef}.`,
            referenceType: targetType,
            referenceId: normalizedRef,
            dedupKey: `admin:payment:${receiptNumber}`
        });
        const paymentCustomerId = bookingId
            ? await resolveBookingCustomerId(connection, bookingId)
            : await resolveOrderCustomerId(connection, orderId);
        if (paymentCustomerId) {
            await createNotification(connection, {
                recipientScope: 'customer',
                customerId: paymentCustomerId,
                category: 'payment',
                title: paymentType === 'refund' ? 'Refund processed' : 'Payment confirmed',
                message: `${paymentType === 'refund' ? 'Refund' : 'Payment'} of ${amount} ETB (${receiptNumber}) recorded for ${normalizedRef}.`,
                referenceType: targetType,
                referenceId: normalizedRef,
                dedupKey: `cust:payment:${receiptNumber}`
            });
        }
        await connection.commit();
        res.status(201).json({
            id: Number(insert.insertId),
            receiptNumber,
            paymentStatus: nextBookingPaymentStatus
        });
    } catch (error) {
        if (connection) await connection.rollback();
        if (isDuplicateEntryError(error)) return fail(res, 409, 'This payment transaction has already been recorded.');
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.get('/api/admin/expenses', requireRole('manager', 'accountant'), async (req, res, next) => {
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

app.post('/api/admin/expenses', requireRole('manager', 'accountant'), async (req, res, next) => {
    const {
        category,
        title,
        amount,
        expenseDate = hotelToday(),
        notes = '',
        idempotencyKey
    } = req.body || {};
    if (!expenseCategories.includes(category) || !stringValue(title, 2, 120) ||
        !Number.isSafeInteger(amount) || amount < 1 || amount > 100000000 ||
        !validDate(expenseDate) || typeof notes !== 'string' || notes.length > 300 ||
        (idempotencyKey !== undefined && !stringValue(idempotencyKey, 12, 64))) {
        return fail(res, 400, 'Provide a valid expense category, title, amount, and date.');
    }
    const cleanKey = idempotencyKey ? idempotencyKey.trim() : null;
    if (!cleanKey) {
        try {
            const [result] = await db.execute(
                `INSERT INTO agh_expenses (category, title, amount, expense_date, notes, recorded_by)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [category, title.trim(), amount, expenseDate, notes.trim(), req.staffUser.username]
            );
            await recordAuditLog(db, req.staffUser, 'expense_recorded', 'expense', result.insertId, `${category}: ${title.trim()} (${amount} ETB)`);
            return res.status(201).json({ id: Number(result.insertId) });
        } catch (error) {
            return next(error);
        }
    }

    const requestHash = computeFinanceHash({ category, title: title.trim(), amount, expenseDate, notes: notes.trim() });
    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [existing] = await connection.execute(
            'SELECT id, request_hash AS requestHash FROM agh_expenses WHERE idempotency_key = ? FOR UPDATE',
            [cleanKey]
        );
        if (existing.length) {
            if (existing[0].requestHash !== requestHash) {
                await connection.rollback();
                return fail(res, 409, 'This idempotency key was already used for a different expense.');
            }
            await connection.commit();
            return res.status(200).json({ id: Number(existing[0].id), duplicate: true });
        }
        const [insert] = await connection.execute(
            `INSERT INTO agh_expenses (category, title, amount, expense_date, notes, recorded_by, idempotency_key, request_hash)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [category, title.trim(), amount, expenseDate, notes.trim(), req.staffUser.username, cleanKey, requestHash]
        );
        await recordAuditLog(connection, req.staffUser, 'expense_recorded', 'expense', insert.insertId, `${category}: ${title.trim()} (${amount} ETB)`);
        await connection.commit();
        res.status(201).json({ id: Number(insert.insertId), duplicate: false });
    } catch (error) {
        if (connection) await connection.rollback();
        if (isDuplicateEntryError(error)) return fail(res, 409, 'This expense has already been recorded.');
        next(error);
    } finally {
        if (connection) connection.release();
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

app.get('/api/admin/reports/finance', requireRole('manager', 'accountant'), async (req, res, next) => {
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
                    COALESCE(SUM(CASE WHEN booking_id IS NULL AND order_id IS NULL AND payment_type = 'payment' THEN amount ELSE 0 END), 0) AS otherIncomeCollected,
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
        const otherIncomeCollected = Number(paymentTotals.otherIncomeCollected || 0);
        const refundsTotal = Number(paymentTotals.refundsTotal);
        const netCollectedRevenue = roomCollected + restaurantCollected + otherIncomeCollected - refundsTotal;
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
            otherIncomeCollected,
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

app.get('/api/admin/rooms/availability-calendar', requireRole('manager', 'reception'), async (req, res, next) => {
    const today = hotelToday();
    const from = typeof req.query.from === 'string' && req.query.from.trim() ? req.query.from.trim() : today;
    const to = typeof req.query.to === 'string' && req.query.to.trim()
        ? req.query.to.trim()
        : addDaysToIsoDate(from, 13);
    const roomTypeFilter = typeof req.query.roomType === 'string' ? req.query.roomType.trim() : '';

    if (!validDate(from) || !validDate(to) || to < from) {
        return fail(res, 400, 'Choose a valid calendar date range.');
    }
    const dayCount = stayLength(from, to) + 1;
    if (dayCount < 1 || dayCount > 31) {
        return fail(res, 400, 'Availability calendar supports up to 31 days at a time.');
    }
    if (roomTypeFilter && !roomTypes.includes(roomTypeFilter)) {
        return fail(res, 400, 'Choose a valid room type filter.');
    }

    const dates = [];
    for (let current = from; current <= to; current = addDaysToIsoDate(current, 1)) {
        dates.push(current);
    }

    try {
        const capacityWhere = roomTypeFilter ? 'WHERE rt.room_type = ?' : '';
        const capacityParams = roomTypeFilter ? [roomTypeFilter] : [];
        const [capacityRows] = await db.execute(
            `SELECT rt.room_type AS roomType,
                    rt.nightly_rate AS nightlyRate,
                    rt.is_active AS typeActive,
                    r.floor,
                    COALESCE(SUM(CASE WHEN r.is_active = TRUE AND r.housekeeping_status IN ('clean', 'dirty', 'cleaning', 'inspecting') THEN 1 ELSE 0 END), 0) AS operationalPhysicalUnits,
                    COALESCE(SUM(CASE WHEN r.id IS NOT NULL AND (r.is_active = FALSE OR r.housekeeping_status IN ('maintenance', 'out_of_service')) THEN 1 ELSE 0 END), 0) AS excludedUnits,
                    MAX(i.total_units) AS configuredUnits
             FROM agh_room_types rt
             LEFT JOIN agh_rooms r ON r.room_type = rt.room_type
             LEFT JOIN agh_room_inventory i ON i.room_type = r.room_type AND i.floor = r.floor
             ${capacityWhere}
             GROUP BY rt.room_type, rt.nightly_rate, rt.is_active, r.floor
             ORDER BY rt.room_type ASC, r.floor ASC`,
            capacityParams
        );

        const bookingsParams = roomTypeFilter ? [to, from, roomTypeFilter] : [to, from];
        const [bookingRows] = await db.execute(
            `SELECT room_type AS roomType,
                    assigned_floor AS floor,
                    check_in AS checkIn,
                    check_out AS checkOut,
                    room_count AS roomCount
             FROM agh_bookings
             WHERE status IN ('pending', 'confirmed', 'checked_in')
               AND check_in <= ?
               AND check_out > ?${roomTypeFilter ? ' AND room_type = ?' : ''}`,
            bookingsParams
        );

        const roomTypeMap = new Map();
        capacityRows.forEach(row => {
            if (!roomTypeMap.has(row.roomType)) {
                roomTypeMap.set(row.roomType, {
                    roomType: row.roomType,
                    nightlyRate: Number(row.nightlyRate || 0),
                    active: Boolean(row.typeActive),
                    maintenanceOrInactiveUnits: 0,
                    floors: new Map()
                });
            }
            const entry = roomTypeMap.get(row.roomType);
            entry.maintenanceOrInactiveUnits += Number(row.excludedUnits || 0);
            if (row.floor) {
                const physicalOperational = Number(row.operationalPhysicalUnits || 0);
                const configured = row.configuredUnits === null || row.configuredUnits === undefined
                    ? physicalOperational
                    : Number(row.configuredUnits);
                const floorTotal = entry.active ? Math.max(0, Math.min(physicalOperational, configured)) : 0;
                entry.floors.set(row.floor, floorTotal);
            }
        });

        const calendarRoomTypes = Array.from(roomTypeMap.values()).map(entry => {
            const typeBookings = bookingRows.filter(b => b.roomType === entry.roomType);
            const totalUnits = Array.from(entry.floors.values()).reduce((sum, count) => sum + count, 0);
            const days = dates.map(date => {
                const bookedByFloor = new Map();
                let bookedUnits = 0;
                typeBookings.forEach(booking => {
                    if (booking.checkIn <= date && booking.checkOut > date) {
                        const units = Number(booking.roomCount || 0);
                        bookedUnits += units;
                        const floorName = booking.floor || 'Unassigned';
                        bookedByFloor.set(floorName, (bookedByFloor.get(floorName) || 0) + units);
                    }
                });
                let availableUnits = 0;
                const floorDetails = [];
                entry.floors.forEach((floorTotal, floorName) => {
                    const floorBooked = bookedByFloor.get(floorName) || 0;
                    const floorAvailable = Math.max(0, floorTotal - floorBooked);
                    availableUnits += floorAvailable;
                    floorDetails.push({
                        floor: floorName,
                        totalUnits: floorTotal,
                        bookedUnits: floorBooked,
                        availableUnits: floorAvailable
                    });
                });
                return {
                    date,
                    totalUnits,
                    bookedUnits,
                    availableUnits,
                    floors: floorDetails
                };
            });
            return {
                roomType: entry.roomType,
                nightlyRate: entry.nightlyRate,
                active: entry.active,
                totalUnits,
                maintenanceOrInactiveUnits: entry.maintenanceOrInactiveUnits,
                days
            };
        });

        res.json({ from, to, dates, roomTypes: calendarRoomTypes });
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/customers', requireRole('manager', 'reception'), async (req, res, next) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';

    if (search.length > 120) {
        return fail(res, 400, 'Customer search query is too long.');
    }
    if (status && !['active', 'inactive'].includes(status)) {
        return fail(res, 400, 'Choose a valid customer status filter.');
    }

    const whereClauses = [];
    const params = [];
    if (search) {
        const pattern = `%${escapeLikePattern(search.toLowerCase())}%`;
        whereClauses.push(
            "(LOWER(c.full_name) LIKE ? ESCAPE '!' OR LOWER(c.email) LIKE ? ESCAPE '!' OR LOWER(c.phone) LIKE ? ESCAPE '!')"
        );
        params.push(pattern, pattern, pattern);
    }
    if (status === 'active') {
        whereClauses.push('c.is_active = TRUE');
    } else if (status === 'inactive') {
        whereClauses.push('c.is_active = FALSE');
    }
    const whereSql = whereClauses.length ? ` WHERE ${whereClauses.join(' AND ')}` : '';

    try {
        const [rows] = await db.execute(
            `SELECT c.id, c.full_name AS fullName, c.email, c.phone, c.is_active AS active,
                    DATE_FORMAT(c.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
                    DATE_FORMAT(c.updated_at, '%Y-%m-%d %H:%i:%s') AS updatedAt,
                    (SELECT COUNT(*)
                     FROM agh_bookings b
                     WHERE EXISTS (
                         SELECT 1 FROM agh_customer_bookings cb
                         WHERE cb.booking_id = b.id AND cb.customer_id = c.id
                     ) OR (
                         LOWER(b.email) = LOWER(c.email)
                         AND NOT EXISTS (SELECT 1 FROM agh_customer_bookings any_cb WHERE any_cb.booking_id = b.id)
                     )) AS bookingCount,
                    (SELECT COUNT(*) FROM agh_customer_orders co WHERE co.customer_id = c.id) AS orderCount,
                    (SELECT COUNT(*) FROM agh_reviews r WHERE r.customer_id = c.id) AS reviewCount
             FROM agh_customers c${whereSql}
             ORDER BY c.created_at DESC, c.id DESC
             LIMIT 200`,
            params
        );
        res.json(rows.map(row => ({
            id: Number(row.id),
            fullName: row.fullName,
            email: row.email,
            phone: row.phone,
            active: Boolean(row.active),
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
            bookingCount: Number(row.bookingCount || 0),
            orderCount: Number(row.orderCount || 0),
            reviewCount: Number(row.reviewCount || 0)
        })));
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/customers/:id', requireRole('manager', 'reception'), async (req, res, next) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
        return fail(res, 400, 'Provide a valid customer account ID.');
    }
    try {
        const [customers] = await db.execute(
            `SELECT id, full_name AS fullName, email, phone, is_active AS active,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
                    DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updatedAt
             FROM agh_customers WHERE id = ? LIMIT 1`,
            [id]
        );
        const customer = customers[0];
        if (!customer) {
            return fail(res, 404, 'Customer account not found.');
        }

        const [bookings] = await db.execute(
            `SELECT b.id, b.booking_reference AS bookingReference, b.room_type AS roomType,
                    b.assigned_floor AS floor, b.guests, b.room_count AS roomCount,
                    b.check_in AS checkIn, b.check_out AS checkOut, b.nights,
                    b.total_price AS totalPrice, b.payment_status AS paymentStatus, b.status,
                    DATE_FORMAT(b.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_bookings b
             LEFT JOIN agh_customer_bookings cb
               ON cb.booking_id = b.id AND cb.customer_id = ?
             WHERE cb.customer_id IS NOT NULL
                OR (LOWER(b.email) = ? AND NOT EXISTS (
                    SELECT 1 FROM agh_customer_bookings any_cb WHERE any_cb.booking_id = b.id
                ))
             ORDER BY b.created_at DESC, b.id DESC
             LIMIT 100`,
            [id, String(customer.email).toLowerCase()]
        );

        const [orders] = await db.execute(
            `SELECT o.id, o.order_number AS orderNumber, o.service_type AS serviceType,
                    o.room_number AS roomNumber, o.table_number AS tableNumber,
                    o.total_price AS totalPrice, o.status,
                    DATE_FORMAT(o.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_restaurant_orders o
             JOIN agh_customer_orders co ON co.order_id = o.id
             WHERE co.customer_id = ?
             ORDER BY o.created_at DESC, o.id DESC
             LIMIT 100`,
            [id]
        );

        const [reviews] = await db.execute(
            `SELECT id, rating, cleanliness_rating AS cleanlinessRating,
                    service_rating AS serviceRating, food_rating AS foodRating,
                    review_text AS reviewText, status, admin_response AS adminResponse,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_reviews
             WHERE customer_id = ?
             ORDER BY created_at DESC, id DESC
             LIMIT 50`,
            [id]
        );

        const normalizedBookings = bookings.map(row => ({
            ...row,
            id: Number(row.id),
            guests: Number(row.guests),
            roomCount: Number(row.roomCount),
            nights: Number(row.nights),
            totalPrice: Number(row.totalPrice)
        }));
        const normalizedOrders = orders.map(row => ({
            ...row,
            id: Number(row.id),
            totalPrice: Number(row.totalPrice)
        }));
        const normalizedReviews = reviews.map(row => ({
            ...row,
            id: Number(row.id),
            rating: Number(row.rating),
            cleanlinessRating: Number(row.cleanlinessRating),
            serviceRating: Number(row.serviceRating),
            foodRating: Number(row.foodRating)
        }));

        const totalBookedValue = normalizedBookings
            .filter(row => !['cancelled', 'rejected'].includes(row.status))
            .reduce((sum, row) => sum + row.totalPrice, 0);

        res.json({
            customer: {
                id: Number(customer.id),
                fullName: customer.fullName,
                email: customer.email,
                phone: customer.phone,
                active: Boolean(customer.active),
                createdAt: customer.createdAt,
                updatedAt: customer.updatedAt
            },
            summary: {
                bookingCount: normalizedBookings.length,
                orderCount: normalizedOrders.length,
                reviewCount: normalizedReviews.length,
                totalBookedValue
            },
            bookings: normalizedBookings,
            orders: normalizedOrders,
            reviews: normalizedReviews
        });
    } catch (error) {
        next(error);
    }
});

app.patch('/api/admin/customers/:id', requireRole('manager', 'reception'), async (req, res, next) => {
    const id = Number(req.params.id);
    const { active } = req.body || {};
    if (!Number.isSafeInteger(id) || id < 1 || typeof active !== 'boolean') {
        return fail(res, 400, 'Provide a valid customer ID and active status.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [rows] = await connection.execute(
            'SELECT id, email, is_active AS active FROM agh_customers WHERE id = ? FOR UPDATE',
            [id]
        );
        const existing = rows[0];
        if (!existing) {
            await connection.rollback();
            return fail(res, 404, 'Customer account not found.');
        }

        await connection.execute(
            'UPDATE agh_customers SET is_active = ? WHERE id = ?',
            [active, id]
        );
        await recordAuditLog(
            connection,
            req.staffUser,
            active ? 'customer_reactivate' : 'customer_deactivate',
            'customer',
            id,
            `${existing.email} -> ${active ? 'active' : 'inactive'}`
        );
        await connection.commit();

        if (!active) {
            await revokeSessionsBySubject('customer', id);
        }
        res.json({ saved: true, id, active });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.get('/api/admin/operations/dashboard', requireRole('manager', 'reception', 'housekeeping', 'maintenance'), async (req, res, next) => {
    const today = hotelToday();
    const canViewGuestsAndFinance = ['manager', 'reception'].includes(req.staffUser.role);
    try {
        const [rooms] = await db.execute(
            `SELECT r.id, r.room_number AS roomNumber, r.room_type AS roomType, r.floor,
                    r.housekeeping_status AS housekeepingStatus, r.is_active AS active,
                    r.assigned_to AS assignedTo, r.notes,
                    DATE_FORMAT(r.updated_at, '%Y-%m-%d %H:%i:%s') AS updatedAt,
                    (SELECT b.id FROM agh_booking_room_assignments a
                     JOIN agh_bookings b ON b.id = a.booking_id
                     WHERE a.room_id = r.id AND b.status = 'checked_in' LIMIT 1) AS occupiedBookingId,
                    (SELECT b.booking_reference FROM agh_booking_room_assignments a
                     JOIN agh_bookings b ON b.id = a.booking_id
                     WHERE a.room_id = r.id AND b.status = 'checked_in' LIMIT 1) AS occupiedByReference,
                    (SELECT b.customer_name FROM agh_booking_room_assignments a
                     JOIN agh_bookings b ON b.id = a.booking_id
                     WHERE a.room_id = r.id AND b.status = 'checked_in' LIMIT 1) AS occupiedByGuest,
                    (SELECT b.booking_reference FROM agh_booking_room_assignments a
                     JOIN agh_bookings b ON b.id = a.booking_id
                     WHERE a.room_id = r.id AND b.status = 'confirmed'
                       AND b.check_in <= ? AND b.check_out > ?
                     ORDER BY b.check_in ASC LIMIT 1) AS reservedByReference,
                    (SELECT b.customer_name FROM agh_booking_room_assignments a
                     JOIN agh_bookings b ON b.id = a.booking_id
                     WHERE a.room_id = r.id AND b.status = 'confirmed'
                       AND b.check_in <= ? AND b.check_out > ?
                     ORDER BY b.check_in ASC LIMIT 1) AS reservedByGuest,
                    (SELECT COUNT(*) FROM agh_maintenance_tickets mt
                     WHERE mt.room_id = r.id AND mt.status IN ('open', 'assigned', 'in_progress', 'awaiting_parts')) AS openMaintenanceCount,
                    (SELECT hk.status FROM agh_housekeeping_tasks hk
                     WHERE hk.room_id = r.id AND hk.status IN ('pending', 'in_progress', 'awaiting_inspection')
                     ORDER BY hk.id DESC LIMIT 1) AS activeHousekeepingTaskStatus
             FROM agh_rooms r
             ORDER BY r.floor ASC, r.room_number ASC`,
            [today, today, today, today]
        );

        const [[bookingCounts]] = await db.execute(
            `SELECT COALESCE(SUM(status IN ('pending', 'confirmed') AND check_in = ?), 0) AS expectedArrivalsToday,
                    COALESCE(SUM(status = 'checked_in' AND check_out = ?), 0) AS expectedDeparturesToday,
                    COALESCE(SUM(status = 'checked_in'), 0) AS checkedInGuestsCount
             FROM agh_bookings`,
            [today, today]
        );
        const [[taskCounts]] = await db.execute(
            `SELECT COALESCE(SUM(status IN ('pending', 'in_progress', 'awaiting_inspection')), 0) AS pendingHousekeepingTasks
             FROM agh_housekeeping_tasks`
        );
        const [[mntCounts]] = await db.execute(
            `SELECT COALESCE(SUM(status IN ('open', 'assigned', 'in_progress', 'awaiting_parts')), 0) AS openMaintenanceRequests
             FROM agh_maintenance_tickets`
        );

        const roomBoard = rooms.map(row => {
            const operationalStatus = deriveRoomOperationalStatus(
                row,
                row.occupiedByReference,
                row.reservedByReference
            );
            return {
                id: Number(row.id),
                roomNumber: row.roomNumber,
                roomType: row.roomType,
                floor: row.floor,
                active: Boolean(row.active),
                housekeepingStatus: row.housekeepingStatus,
                operationalStatus,
                assignedTo: row.assignedTo || '',
                notes: row.notes || '',
                updatedAt: row.updatedAt,
                occupiedBookingId: row.occupiedBookingId ? Number(row.occupiedBookingId) : null,
                occupiedByReference: canViewGuestsAndFinance ? (row.occupiedByReference || null) : (row.occupiedByReference ? 'Occupied' : null),
                occupiedByGuest: canViewGuestsAndFinance ? (row.occupiedByGuest || null) : null,
                reservedByReference: canViewGuestsAndFinance ? (row.reservedByReference || null) : (row.reservedByReference ? 'Reserved' : null),
                reservedByGuest: canViewGuestsAndFinance ? (row.reservedByGuest || null) : null,
                openMaintenanceCount: Number(row.openMaintenanceCount || 0),
                activeHousekeepingTaskStatus: row.activeHousekeepingTaskStatus || null
            };
        });

        const kpis = {
            totalRooms: roomBoard.length,
            availableRooms: roomBoard.filter(r => r.operationalStatus === 'available').length,
            occupiedRooms: roomBoard.filter(r => r.operationalStatus === 'occupied').length,
            reservedRooms: roomBoard.filter(r => r.operationalStatus === 'reserved').length,
            cleaningRooms: roomBoard.filter(r => r.operationalStatus === 'cleaning').length,
            maintenanceRooms: roomBoard.filter(r => r.operationalStatus === 'maintenance').length,
            outOfServiceRooms: roomBoard.filter(r => r.operationalStatus === 'out_of_service').length,
            expectedArrivalsToday: Number(bookingCounts.expectedArrivalsToday || 0),
            expectedDeparturesToday: Number(bookingCounts.expectedDeparturesToday || 0),
            checkedInGuestsCount: Number(bookingCounts.checkedInGuestsCount || 0),
            pendingHousekeepingTasks: Number(taskCounts.pendingHousekeepingTasks || 0),
            openMaintenanceRequests: Number(mntCounts.openMaintenanceRequests || 0)
        };

        let arrivals = [];
        let inHouse = [];
        if (canViewGuestsAndFinance) {
            const [arrivalRows] = await db.execute(
                `SELECT b.id, b.booking_reference AS bookingReference, b.customer_name AS customerName,
                        b.phone, b.email, b.room_type AS roomType, b.assigned_floor AS floor,
                        b.guests, b.room_count AS roomCount, b.check_in AS checkIn, b.check_out AS checkOut,
                        b.nights, b.total_price AS totalPrice, b.payment_status AS paymentStatus, b.status
                 FROM agh_bookings b
                 WHERE b.status IN ('pending', 'confirmed')
                   AND b.check_in <= ? AND b.check_out > ?
                 ORDER BY (b.check_in = ?) DESC, b.check_in ASC, b.created_at DESC
                 LIMIT 100`,
                [today, today, today]
            );

            const [inHouseRows] = await db.execute(
                `SELECT b.id, b.booking_reference AS bookingReference, b.customer_name AS customerName,
                        b.phone, b.email, b.room_type AS roomType, b.assigned_floor AS floor,
                        b.guests, b.room_count AS roomCount, b.check_in AS checkIn, b.check_out AS checkOut,
                        b.nights, b.total_price AS totalPrice, b.payment_status AS paymentStatus, b.status,
                        DATE_FORMAT(b.checked_in_at, '%Y-%m-%d %H:%i:%s') AS checkedInAt,
                        b.checked_in_by AS checkedInBy,
                        COALESCE((SELECT SUM(CASE WHEN p.payment_type = 'payment' THEN p.amount WHEN p.payment_type = 'refund' THEN -p.amount ELSE 0 END)
                                  FROM agh_payments p WHERE p.booking_id = b.id), 0) AS netPaid,
                        COALESCE((SELECT SUM(o.total_price)
                                  FROM agh_restaurant_orders o
                                  WHERE o.booking_id = b.id AND o.status <> 'cancelled'), 0) AS linkedOrderTotal
                 FROM agh_bookings b
                 WHERE b.status = 'checked_in'
                 ORDER BY (b.check_out = ?) DESC, b.check_out ASC, b.id DESC
                 LIMIT 100`,
                [today]
            );

            const allBookingIds = [...arrivalRows, ...inHouseRows].map(r => Number(r.id));
            const assignedByBooking = new Map();
            if (allBookingIds.length) {
                const ph = allBookingIds.map(() => '?').join(',');
                const [assignRows] = await db.execute(
                    `SELECT booking_id AS bookingId, room_number AS roomNumber
                     FROM agh_booking_room_assignments
                     WHERE booking_id IN (${ph})
                     ORDER BY room_number ASC`,
                    allBookingIds
                );
                assignRows.forEach(a => {
                    const key = Number(a.bookingId);
                    if (!assignedByBooking.has(key)) assignedByBooking.set(key, []);
                    assignedByBooking.get(key).push(a.roomNumber);
                });
            }

            arrivals = arrivalRows.map(row => ({
                ...row,
                id: Number(row.id),
                guests: Number(row.guests),
                roomCount: Number(row.roomCount),
                nights: Number(row.nights),
                totalPrice: Number(row.totalPrice),
                isExpectedToday: row.checkIn === today,
                assignedRooms: assignedByBooking.get(Number(row.id)) || []
            }));

            inHouse = inHouseRows.map(row => {
                const totalPrice = Number(row.totalPrice);
                const netPaid = Math.max(0, Number(row.netPaid || 0));
                const balanceDue = Math.max(0, totalPrice - netPaid);
                const linkedOrderTotal = Number(row.linkedOrderTotal || 0);
                return {
                    id: Number(row.id),
                    bookingReference: row.bookingReference,
                    customerName: row.customerName,
                    phone: row.phone,
                    email: row.email,
                    roomType: row.roomType,
                    floor: row.floor,
                    guests: Number(row.guests),
                    roomCount: Number(row.roomCount),
                    checkIn: row.checkIn,
                    checkOut: row.checkOut,
                    nights: Number(row.nights),
                    totalPrice,
                    netPaid,
                    balanceDue,
                    linkedOrderTotal,
                    paymentStatus: row.paymentStatus,
                    status: row.status,
                    checkedInAt: row.checkedInAt || null,
                    checkedInBy: row.checkedInBy || null,
                    isExpectedDepartureToday: row.checkOut === today,
                    assignedRooms: assignedByBooking.get(Number(row.id)) || []
                };
            });
        }

        res.json({ today, kpis, rooms: roomBoard, arrivals, inHouse });
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/operations/room-status-history', requireRole('manager', 'reception', 'housekeeping', 'maintenance'), async (req, res, next) => {
    const roomIdParam = req.query.roomId ? Number(req.query.roomId) : null;
    const sourceModule = typeof req.query.sourceModule === 'string' ? req.query.sourceModule.trim() : '';
    if (req.query.roomId !== undefined && (!Number.isSafeInteger(roomIdParam) || roomIdParam < 1)) {
        return fail(res, 400, 'Choose a valid room ID.');
    }
    if (sourceModule.length > 40) {
        return fail(res, 400, 'Choose a valid source module filter.');
    }
    try {
        const conditions = [];
        const params = [];
        if (roomIdParam) {
            conditions.push('h.room_id = ?');
            params.push(roomIdParam);
        }
        if (sourceModule) {
            conditions.push('h.source_module = ?');
            params.push(sourceModule);
        }
        const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const [rows] = await db.execute(
            `SELECT h.id, h.room_id AS roomId, h.booking_id AS bookingId,
                    h.source_module AS sourceModule,
                    h.previous_operational_status AS previousOperationalStatus,
                    h.next_operational_status AS nextOperationalStatus,
                    h.previous_housekeeping_status AS previousHousekeepingStatus,
                    h.next_housekeeping_status AS nextHousekeepingStatus,
                    h.changed_by AS changedBy, h.notes,
                    DATE_FORMAT(h.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
                    r.room_number AS roomNumber, r.room_type AS roomType, r.floor
             FROM agh_room_status_history h
             JOIN agh_rooms r ON r.id = h.room_id
             ${whereSql}
             ORDER BY h.id DESC
             LIMIT 150`,
            params
        );
        res.json(rows.map(row => ({
            ...row,
            id: Number(row.id),
            roomId: Number(row.roomId),
            bookingId: row.bookingId ? Number(row.bookingId) : null
        })));
    } catch (error) {
        next(error);
    }
});

app.patch('/api/admin/operations/rooms/:id/status', requireRole('manager', 'reception', 'housekeeping', 'maintenance'), async (req, res, next) => {
    const id = Number(req.params.id);
    const { housekeepingStatus, active, notes = '' } = req.body || {};
    if (!Number.isSafeInteger(id) || id < 1 ||
        (housekeepingStatus !== undefined && !housekeepingStatuses.includes(housekeepingStatus)) ||
        (active !== undefined && typeof active !== 'boolean') ||
        typeof notes !== 'string' || notes.length > 500) {
        return fail(res, 400, 'Provide valid room operational status details.');
    }
    const role = req.staffUser.role;
    if (role === 'reception' && (active === false || ['maintenance', 'out_of_service'].includes(housekeepingStatus))) {
        return fail(res, 403, 'Reception cannot take a room offline or into maintenance.');
    }
    if (role === 'maintenance' && housekeepingStatus !== undefined && !['maintenance', 'out_of_service', 'dirty'].includes(housekeepingStatus)) {
        return fail(res, 403, 'Maintenance staff may only mark rooms for maintenance, out of service, or dirty for post-repair cleaning.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [rows] = await connection.execute(
            `SELECT id, room_number AS roomNumber, room_type AS roomType,
                    housekeeping_status AS housekeepingStatus, is_active AS active, notes
             FROM agh_rooms WHERE id = ? FOR UPDATE`,
            [id]
        );
        const room = rows[0];
        if (!room) {
            await connection.rollback();
            return fail(res, 404, 'Room not found.');
        }

        const nextHkStatus = housekeepingStatus !== undefined ? housekeepingStatus : room.housekeepingStatus;
        const nextActive = active !== undefined ? active : Boolean(room.active);

        if (!nextActive || ['maintenance', 'out_of_service'].includes(nextHkStatus)) {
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
        if (room.housekeepingStatus === 'maintenance' && nextHkStatus !== 'maintenance') {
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
                return fail(res, 409, `Resolve active maintenance ticket ${blockingTickets[0].ticketNumber} first.`);
            }
        }

        const nextNotes = notes.trim() || room.notes;
        await connection.execute(
            'UPDATE agh_rooms SET housekeeping_status = ?, is_active = ?, notes = ? WHERE id = ?',
            [nextHkStatus, nextActive ? 1 : 0, nextNotes, id]
        );
        const conflict = await syncRoomInventoryForType(connection, room.roomType);
        if (conflict) {
            await connection.rollback();
            return fail(res, 409, conflict);
        }

        const prevOp = deriveRoomOperationalStatus(room, null, null);
        const nextOp = deriveRoomOperationalStatus({ active: nextActive, housekeepingStatus: nextHkStatus }, null, null);
        if (nextHkStatus !== room.housekeepingStatus) {
            await recordHousekeepingLog(connection, {
                roomId: id,
                previousStatus: room.housekeepingStatus,
                nextStatus: nextHkStatus,
                changedBy: req.staffUser.username,
                notes: notes.trim() || `Operational room board updated to ${nextHkStatus}`
            });
        }
        await recordRoomStatusHistory(connection, {
            roomId: id,
            sourceModule: 'operations_board',
            previousOperationalStatus: prevOp,
            nextOperationalStatus: nextOp,
            previousHousekeepingStatus: room.housekeepingStatus,
            nextHousekeepingStatus: nextHkStatus,
            changedBy: req.staffUser.username,
            notes: notes.trim() || `Room status set to ${nextOp}`
        });
        await recordAuditLog(connection, req.staffUser, 'room_operational_status_updated', 'room', room.roomNumber, `${prevOp} -> ${nextOp}`);
        await connection.commit();
        res.json({ saved: true, housekeepingStatus: nextHkStatus, active: nextActive, operationalStatus: nextOp });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.post('/api/admin/operations/check-in/:reference', requireRole('manager', 'reception'), async (req, res, next) => {
    const reference = String(req.params.reference || '').trim().toUpperCase();
    const { roomNumbers, notes = '' } = req.body || {};
    if (!stringValue(reference, 5, 24) || typeof notes !== 'string' || notes.length > 500) {
        return fail(res, 400, 'Provide a valid booking reference and check-in notes.');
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
            `SELECT id, booking_reference AS bookingReference, room_type AS roomType, assigned_floor AS floor,
                    room_count AS roomCount, status, payment_status AS paymentStatus,
                    check_in AS checkIn, check_out AS checkOut
             FROM agh_bookings WHERE booking_reference = ? FOR UPDATE`,
            [reference]
        );
        const booking = rows[0];
        if (!booking) {
            await connection.rollback();
            return fail(res, 404, 'Booking not found.');
        }
        if (booking.status === 'checked_in') {
            await connection.rollback();
            return fail(res, 409, 'Guest is already checked in for this reservation.');
        }
        if (booking.status !== 'confirmed') {
            await connection.rollback();
            return fail(res, 409, `Cannot check in a booking with status '${booking.status}'. Confirm the booking first.`);
        }
        const today = hotelToday();
        if (booking.checkIn > today || booking.checkOut <= today) {
            await connection.rollback();
            return fail(res, 409, 'Check-in is only permitted during the reserved stay dates.');
        }

        const [existingAssignments] = await connection.execute(
            'SELECT room_id AS roomId, room_number AS roomNumber FROM agh_booking_room_assignments WHERE booking_id = ?',
            [booking.id]
        );
        let activeRoomIds = existingAssignments.map(row => Number(row.roomId));
        let assignedRoomNumbers = existingAssignments.map(row => row.roomNumber);

        if (normalizedRooms !== undefined) {
            const assignResult = await assignRoomsToBooking(connection, booking, normalizedRooms);
            if (assignResult.error) {
                await connection.rollback();
                return fail(res, assignResult.errorStatus, assignResult.error);
            }
            activeRoomIds = assignResult.roomIds;
            assignedRoomNumbers = normalizedRooms;
        }

        if (activeRoomIds.length === 0) {
            const [[roomUnitCount]] = await connection.execute(
                'SELECT COUNT(*) AS unitCount FROM agh_rooms WHERE room_type = ? AND is_active = TRUE',
                [booking.roomType]
            );
            if (Number(roomUnitCount.unitCount) > 0) {
                await connection.rollback();
                return fail(res, 409, 'Assign specific clean room number(s) before completing check-in.');
            }
        } else {
            const ph = activeRoomIds.map(() => '?').join(',');
            const [assignedRooms] = await connection.execute(
                `SELECT id, room_number AS roomNumber, housekeeping_status AS housekeepingStatus, is_active AS active
                 FROM agh_rooms WHERE id IN (${ph}) FOR UPDATE`,
                activeRoomIds
            );
            const notReady = assignedRooms.find(r => !Boolean(r.active) || r.housekeepingStatus !== 'clean');
            if (notReady) {
                await connection.rollback();
                return fail(res, 409, `Assigned room ${notReady.roomNumber} is ${notReady.housekeepingStatus} and unavailable for check-in.`);
            }
        }

        const checkedInAt = new Date().toISOString().slice(0, 19).replace('T', ' ');
        await connection.execute(
            `UPDATE agh_bookings
             SET status = 'checked_in', checked_in_at = ?, checked_in_by = ?
             WHERE id = ?`,
            [checkedInAt, req.staffUser.username, booking.id]
        );

        for (const rid of activeRoomIds) {
            await recordRoomStatusHistory(connection, {
                roomId: rid,
                bookingId: booking.id,
                sourceModule: 'check_in',
                previousOperationalStatus: 'reserved',
                nextOperationalStatus: 'occupied',
                previousHousekeepingStatus: 'clean',
                nextHousekeepingStatus: 'clean',
                changedBy: req.staffUser.username,
                notes: notes.trim() || `Checked in (${reference})`
            });
        }
        await recordAuditLog(
            connection,
            req.staffUser,
            'guest_checked_in',
            'booking',
            reference,
            assignedRoomNumbers.length ? `Rooms: ${assignedRoomNumbers.join(', ')}` : booking.roomType
        );
        const checkInCustId = await resolveBookingCustomerId(connection, booking.id);
        if (checkInCustId) {
            await createNotification(connection, {
                recipientScope: 'customer',
                customerId: checkInCustId,
                category: 'booking',
                title: 'Welcome — check-in complete',
                message: `You are checked in for ${reference}${assignedRoomNumbers.length ? ` (Room ${assignedRoomNumbers.join(', ')})` : ''}.`,
                referenceType: 'booking',
                referenceId: reference,
                dedupKey: `cust:booking:status:${reference}:checked_in`
            });
        }
        await connection.commit();
        res.json({
            saved: true,
            bookingReference: reference,
            status: 'checked_in',
            checkedInAt,
            checkedInBy: req.staffUser.username,
            assignedRooms: assignedRoomNumbers
        });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.get('/api/admin/operations/settlement/:reference', requireRole('manager', 'reception'), async (req, res, next) => {
    const reference = String(req.params.reference || '').trim().toUpperCase();
    try {
        const [rows] = await db.execute(
            `SELECT id, booking_reference AS bookingReference, customer_name AS customerName,
                    phone, email, room_type AS roomType, assigned_floor AS floor,
                    guests, room_count AS roomCount, check_in AS checkIn, check_out AS checkOut,
                    nights, nightly_rate AS nightlyRate, total_price AS totalPrice,
                    payment_method AS paymentMethod, payment_status AS paymentStatus, status,
                    DATE_FORMAT(checked_in_at, '%Y-%m-%d %H:%i:%s') AS checkedInAt,
                    checked_in_by AS checkedInBy,
                    DATE_FORMAT(checked_out_at, '%Y-%m-%d %H:%i:%s') AS checkedOutAt,
                    checked_out_by AS checkedOutBy,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_bookings WHERE booking_reference = ? LIMIT 1`,
            [reference]
        );
        const booking = rows[0];
        if (!booking) return fail(res, 404, 'Booking not found.');
        res.json(await calculateBookingSettlement(booking, db));
    } catch (error) {
        next(error);
    }
});

app.post('/api/admin/operations/check-out/:reference', requireRole('manager', 'reception'), async (req, res, next) => {
    const reference = String(req.params.reference || '').trim().toUpperCase();
    const { confirmOutstandingBalance, notes = '' } = req.body || {};
    if (!stringValue(reference, 5, 24) || typeof notes !== 'string' || notes.length > 500 ||
        (confirmOutstandingBalance !== undefined && typeof confirmOutstandingBalance !== 'boolean')) {
        return fail(res, 400, 'Provide a valid booking reference and checkout confirmation.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [rows] = await connection.execute(
            `SELECT id, booking_reference AS bookingReference, customer_name AS customerName,
                    phone, email, room_type AS roomType, assigned_floor AS floor,
                    guests, room_count AS roomCount, check_in AS checkIn, check_out AS checkOut,
                    nights, nightly_rate AS nightlyRate, total_price AS totalPrice,
                    payment_method AS paymentMethod, payment_status AS paymentStatus, status,
                    DATE_FORMAT(checked_in_at, '%Y-%m-%d %H:%i:%s') AS checkedInAt,
                    checked_in_by AS checkedInBy,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_bookings WHERE booking_reference = ? FOR UPDATE`,
            [reference]
        );
        const booking = rows[0];
        if (!booking) {
            await connection.rollback();
            return fail(res, 404, 'Booking not found.');
        }
        if (booking.status === 'checked_out') {
            await connection.rollback();
            return fail(res, 409, 'Guest has already checked out of this reservation.');
        }
        if (booking.status !== 'checked_in') {
            await connection.rollback();
            return fail(res, 409, `Only checked-in reservations can be checked out (current status: ${booking.status}).`);
        }

        const settlement = await calculateBookingSettlement(booking, connection);
        if (confirmOutstandingBalance === false && settlement.combinedBalanceDue > 0) {
            await connection.rollback();
            return fail(res, 409, `Booking ${reference} has an unpaid balance of ${settlement.combinedBalanceDue} ETB. Confirm checkout or record payment first.`);
        }

        const checkedOutAt = new Date().toISOString().slice(0, 19).replace('T', ' ');
        await connection.execute(
            `UPDATE agh_bookings
             SET status = 'checked_out', checked_out_at = ?, checked_out_by = ?
             WHERE id = ?`,
            [checkedOutAt, req.staffUser.username, booking.id]
        );

        const [assignments] = await connection.execute(
            'SELECT room_id AS roomId FROM agh_booking_room_assignments WHERE booking_id = ?',
            [booking.id]
        );
        const roomIds = assignments.map(row => Number(row.roomId));
        if (roomIds.length) {
            const ph = roomIds.map(() => '?').join(',');
            await connection.execute(
                `UPDATE agh_rooms SET housekeeping_status = 'dirty' WHERE id IN (${ph})`,
                roomIds
            );
            await createCheckoutCleaningTasks(
                connection,
                roomIds,
                booking.id,
                req.staffUser.username,
                notes.trim() || `Check-out turnover for ${reference}`
            );
            for (const rid of roomIds) {
                await recordRoomStatusHistory(connection, {
                    roomId: rid,
                    bookingId: booking.id,
                    sourceModule: 'check_out',
                    previousOperationalStatus: 'occupied',
                    nextOperationalStatus: 'cleaning',
                    previousHousekeepingStatus: 'clean',
                    nextHousekeepingStatus: 'dirty',
                    changedBy: req.staffUser.username,
                    notes: notes.trim() || `Checked out (${reference}); awaiting cleaning`
                });
            }
        }

        await recordAuditLog(
            connection,
            req.staffUser,
            'guest_checked_out',
            'booking',
            reference,
            `Payment: ${booking.paymentStatus} · Balance due: ${settlement.combinedBalanceDue} ETB`
        );
        await createNotification(connection, {
            recipientScope: 'admin',
            targetRole: 'manager,reception,housekeeping',
            category: 'booking',
            title: 'Guest checked out — room turnover queued',
            message: `${reference} checked out (${settlement.combinedBalanceDue} ETB balance due); housekeeping turnover queued.`,
            referenceType: 'booking',
            referenceId: reference,
            dedupKey: `admin:booking:checkout:${reference}`
        });
        const checkOutCustId = await resolveBookingCustomerId(connection, booking.id);
        if (checkOutCustId) {
            await createNotification(connection, {
                recipientScope: 'customer',
                customerId: checkOutCustId,
                category: 'booking',
                title: 'Check-out complete — share your feedback',
                message: `Thank you for staying with us (${reference}). You can now submit a verified stay review on our Reviews page.`,
                referenceType: 'booking',
                referenceId: reference,
                dedupKey: `cust:booking:status:${reference}:checked_out`
            });
        }
        await connection.commit();

        const updatedInvoice = {
            ...settlement.invoice,
            status: 'checked_out',
            checkedOutAt,
            checkedOutBy: req.staffUser.username
        };
        res.json({
            saved: true,
            bookingReference: reference,
            status: 'checked_out',
            paymentStatus: booking.paymentStatus,
            checkedOutAt,
            checkedOutBy: req.staffUser.username,
            settlement: {
                ...settlement,
                invoice: updatedInvoice
            },
            invoice: updatedInvoice
        });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.get('/api/admin/housekeeping/inspections', requireRole('manager', 'housekeeping', 'reception'), async (req, res, next) => {
    const roomIdParam = req.query.roomId ? Number(req.query.roomId) : null;
    if (req.query.roomId !== undefined && (!Number.isSafeInteger(roomIdParam) || roomIdParam < 1)) {
        return fail(res, 400, 'Choose a valid room ID.');
    }
    try {
        const whereSql = roomIdParam ? 'WHERE i.room_id = ?' : '';
        const params = roomIdParam ? [roomIdParam] : [];
        const [rows] = await db.execute(
            `SELECT i.id, i.room_id AS roomId, i.task_id AS taskId, i.result, i.score,
                    i.inspector_username AS inspectorUsername, i.notes,
                    DATE_FORMAT(i.inspected_at, '%Y-%m-%d %H:%i:%s') AS inspectedAt,
                    r.room_number AS roomNumber, r.room_type AS roomType, r.floor
             FROM agh_room_inspections i
             JOIN agh_rooms r ON r.id = i.room_id
             ${whereSql}
             ORDER BY i.id DESC
             LIMIT 100`,
            params
        );
        res.json(rows.map(row => ({
            ...row,
            id: Number(row.id),
            roomId: Number(row.roomId),
            taskId: row.taskId ? Number(row.taskId) : null,
            score: row.score !== null && row.score !== undefined ? Number(row.score) : null
        })));
    } catch (error) {
        next(error);
    }
});

app.post('/api/admin/housekeeping/inspections', requireRole('manager', 'housekeeping'), async (req, res, next) => {
    const { roomId, taskId = null, result, score = null, notes = '' } = req.body || {};
    const parsedRoomId = Number(roomId);
    const parsedTaskId = taskId === null || taskId === '' || taskId === undefined ? null : Number(taskId);
    const parsedScore = score === null || score === '' || score === undefined ? null : Number(score);
    if (!Number.isSafeInteger(parsedRoomId) || parsedRoomId < 1 ||
        (parsedTaskId !== null && (!Number.isSafeInteger(parsedTaskId) || parsedTaskId < 1)) ||
        !['passed', 'failed'].includes(result) ||
        (parsedScore !== null && (!Number.isSafeInteger(parsedScore) || parsedScore < 1 || parsedScore > 5)) ||
        typeof notes !== 'string' || notes.length > 500) {
        return fail(res, 400, 'Provide a valid room inspection result (passed or failed) and optional score (1–5).');
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [rooms] = await connection.execute(
            `SELECT id, room_number AS roomNumber, room_type AS roomType,
                    housekeeping_status AS housekeepingStatus, is_active AS active
             FROM agh_rooms WHERE id = ? FOR UPDATE`,
            [parsedRoomId]
        );
        const room = rooms[0];
        if (!room) {
            await connection.rollback();
            return fail(res, 404, 'Room not found.');
        }
        if (['maintenance', 'out_of_service'].includes(room.housekeepingStatus)) {
            await connection.rollback();
            return fail(res, 409, `Room ${room.roomNumber} is currently ${room.housekeepingStatus} and cannot pass inspection until returned to housekeeping.`);
        }

        const nextHkStatus = result === 'passed' ? 'clean' : 'dirty';
        await connection.execute(
            'UPDATE agh_rooms SET housekeeping_status = ? WHERE id = ?',
            [nextHkStatus, parsedRoomId]
        );
        const conflict = await syncRoomInventoryForType(connection, room.roomType);
        if (conflict) {
            await connection.rollback();
            return fail(res, 409, conflict);
        }

        if (parsedTaskId !== null) {
            if (result === 'passed') {
                await connection.execute(
                    `UPDATE agh_housekeeping_tasks
                     SET status = 'completed', completed_at = COALESCE(completed_at, UTC_TIMESTAMP()), inspected_by = ?
                     WHERE id = ? AND room_id = ?`,
                    [req.staffUser.username, parsedTaskId, parsedRoomId]
                );
            } else {
                await connection.execute(
                    `UPDATE agh_housekeeping_tasks
                     SET status = 'in_progress', notes = ?
                     WHERE id = ? AND room_id = ? AND status IN ('pending', 'in_progress', 'awaiting_inspection')`,
                    [notes.trim() || 'Inspection failed; re-cleaning required', parsedTaskId, parsedRoomId]
                );
            }
        } else if (result === 'passed') {
            await connection.execute(
                `UPDATE agh_housekeeping_tasks
                 SET status = 'completed', completed_at = COALESCE(completed_at, UTC_TIMESTAMP()), inspected_by = ?
                 WHERE room_id = ? AND status IN ('pending', 'in_progress', 'awaiting_inspection')`,
                [req.staffUser.username, parsedRoomId]
            );
        }

        const [insert] = await connection.execute(
            `INSERT INTO agh_room_inspections (room_id, task_id, result, score, inspector_username, notes)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [parsedRoomId, parsedTaskId, result, parsedScore, req.staffUser.username, notes.trim()]
        );

        await recordHousekeepingLog(connection, {
            roomId: parsedRoomId,
            taskId: parsedTaskId,
            previousStatus: room.housekeepingStatus,
            nextStatus: nextHkStatus,
            changedBy: req.staffUser.username,
            notes: `Inspection ${result}${notes.trim() ? `: ${notes.trim()}` : ''}`
        });
        await recordRoomStatusHistory(connection, {
            roomId: parsedRoomId,
            sourceModule: 'inspection',
            previousOperationalStatus: deriveRoomOperationalStatus(room, null, null),
            nextOperationalStatus: deriveRoomOperationalStatus({ active: room.active, housekeepingStatus: nextHkStatus }, null, null),
            previousHousekeepingStatus: room.housekeepingStatus,
            nextHousekeepingStatus: nextHkStatus,
            changedBy: req.staffUser.username,
            notes: `Inspection ${result}${notes.trim() ? `: ${notes.trim()}` : ''}`
        });
        await recordAuditLog(connection, req.staffUser, `room_inspection_${result}`, 'room', room.roomNumber, notes.trim() || result);
        await connection.commit();
        res.status(201).json({
            id: Number(insert.insertId),
            roomId: parsedRoomId,
            result,
            housekeepingStatus: nextHkStatus
        });
    } catch (error) {
        if (connection) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

app.get('/api/admin/finance/other-income', requireRole('manager', 'accountant'), async (req, res, next) => {
    const today = hotelToday();
    const from = typeof req.query.from === 'string' && req.query.from.trim() ? req.query.from.trim() : `${today.slice(0, 7)}-01`;
    const to = typeof req.query.to === 'string' && req.query.to.trim() ? req.query.to.trim() : today;
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const method = typeof req.query.method === 'string' ? req.query.method.trim() : '';

    if (!validDate(from) || !validDate(to) || to < from ||
        (category && !otherIncomeCategories.includes(category)) ||
        (method && !paymentMethods.includes(method))) {
        return fail(res, 400, 'Choose valid other-income filters.');
    }

    const clauses = ['booking_id IS NULL', 'order_id IS NULL', 'paid_at BETWEEN ? AND ?'];
    const params = [from, to];
    if (category) {
        clauses.push('income_category = ?');
        params.push(category);
    }
    if (method) {
        clauses.push('method = ?');
        params.push(method);
    }
    try {
        const [rows] = await db.execute(
            `SELECT id, receipt_number AS receiptNumber,
                    COALESCE(NULLIF(income_category, ''), 'Other') AS incomeCategory,
                    COALESCE(NULLIF(income_title, ''), notes) AS incomeTitle,
                    payment_type AS paymentType, method, amount, reference_code AS referenceCode,
                    notes, recorded_by AS recordedBy, paid_at AS paidAt,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_payments
             WHERE ${clauses.join(' AND ')}
             ORDER BY paid_at DESC, id DESC
             LIMIT 200`,
            params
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

app.post('/api/admin/finance/other-income', requireRole('manager', 'accountant'), async (req, res, next) => {
    const {
        incomeCategory,
        incomeTitle,
        method,
        amount,
        referenceCode = '',
        notes = '',
        paidAt = hotelToday(),
        idempotencyKey
    } = req.body || {};

    if (!otherIncomeCategories.includes(incomeCategory) ||
        !stringValue(incomeTitle, 2, 120) ||
        !paymentMethods.includes(method) ||
        !Number.isSafeInteger(amount) || amount < 1 || amount > 100000000 ||
        typeof referenceCode !== 'string' || referenceCode.length > 80 ||
        typeof notes !== 'string' || notes.length > 300 ||
        !validDate(paidAt) ||
        (idempotencyKey !== undefined && !stringValue(idempotencyKey, 12, 64))) {
        return fail(res, 400, 'Provide a valid other-income category, title, method, positive amount, and date.');
    }

    try {
        const result = await recordOtherIncomeTransaction(req, {
            incomeCategory,
            incomeTitle,
            method,
            amount,
            referenceCode,
            notes,
            paidAt,
            idempotencyKey
        });
        if (result.error) return fail(res, result.errorStatus, result.error);
        res.status(result.status).json(result.payload);
    } catch (error) {
        if (isDuplicateEntryError(error)) return fail(res, 409, 'This other-income transaction has already been recorded.');
        next(error);
    }
});

app.get('/api/admin/finance/summary', requireRole('manager', 'accountant'), async (req, res, next) => {
    const today = hotelToday();
    const defaultFrom = `${today.slice(0, 7)}-01`;
    const from = typeof req.query.from === 'string' && req.query.from.trim() ? req.query.from.trim() : defaultFrom;
    const to = typeof req.query.to === 'string' && req.query.to.trim() ? req.query.to.trim() : today;
    if (!validDate(from) || !validDate(to) || to < from) {
        return fail(res, 400, 'Choose a valid financial summary date range.');
    }
    try {
        const [[paymentTotals]] = await db.execute(
            `SELECT COALESCE(SUM(CASE WHEN booking_id IS NOT NULL AND payment_type = 'payment' THEN amount ELSE 0 END), 0) AS roomCollected,
                    COALESCE(SUM(CASE WHEN order_id IS NOT NULL AND payment_type = 'payment' THEN amount ELSE 0 END), 0) AS restaurantCollected,
                    COALESCE(SUM(CASE WHEN booking_id IS NULL AND order_id IS NULL AND payment_type = 'payment' THEN amount ELSE 0 END), 0) AS otherIncomeCollected,
                    COALESCE(SUM(CASE WHEN booking_id IS NOT NULL AND payment_type = 'refund' THEN amount ELSE 0 END), 0) AS roomRefunded,
                    COALESCE(SUM(CASE WHEN order_id IS NOT NULL AND payment_type = 'refund' THEN amount ELSE 0 END), 0) AS restaurantRefunded,
                    COALESCE(SUM(CASE WHEN booking_id IS NULL AND order_id IS NULL AND payment_type = 'refund' THEN amount ELSE 0 END), 0) AS otherRefunded
             FROM agh_payments
             WHERE paid_at BETWEEN ? AND ?`,
            [from, to]
        );
        const [otherCategoryRows] = await db.execute(
            `SELECT COALESCE(NULLIF(income_category, ''), 'Other') AS category,
                    COALESCE(SUM(amount), 0) AS total
             FROM agh_payments
             WHERE booking_id IS NULL AND order_id IS NULL AND payment_type = 'payment'
               AND paid_at BETWEEN ? AND ?
             GROUP BY COALESCE(NULLIF(income_category, ''), 'Other')
             ORDER BY total DESC`,
            [from, to]
        );
        const [[bookingReceivables]] = await db.execute(
            `SELECT COALESCE(SUM(CASE WHEN b.check_in BETWEEN ? AND ? THEN b.total_price ELSE 0 END), 0) AS billedInRange,
                    COALESCE(SUM(GREATEST(0, CAST(b.total_price AS SIGNED) - COALESCE(p.net_paid, 0))), 0) AS pendingBalance
             FROM agh_bookings b
             LEFT JOIN (
                 SELECT booking_id,
                        SUM(CASE WHEN payment_type = 'payment' THEN CAST(amount AS SIGNED) ELSE -CAST(amount AS SIGNED) END) AS net_paid
                 FROM agh_payments
                 WHERE booking_id IS NOT NULL
                 GROUP BY booking_id
             ) p ON p.booking_id = b.id
             WHERE b.status IN ('pending', 'confirmed', 'checked_in', 'checked_out')`,
            [from, to]
        );
        const [[orderReceivables]] = await db.execute(
            `SELECT COALESCE(SUM(CASE WHEN DATE(o.created_at) BETWEEN ? AND ? THEN o.total_price ELSE 0 END), 0) AS billedInRange,
                    COALESCE(SUM(GREATEST(0, o.total_price - COALESCE(p.net_paid, 0))), 0) AS pendingBalance
             FROM agh_restaurant_orders o
             LEFT JOIN (
                 SELECT order_id,
                        SUM(CASE WHEN payment_type = 'payment' THEN CAST(amount AS SIGNED) ELSE -CAST(amount AS SIGNED) END) AS net_paid
                 FROM agh_payments
                 WHERE order_id IS NOT NULL
                 GROUP BY order_id
             ) p ON p.order_id = o.id
             WHERE o.status <> 'cancelled'`,
            [from, to]
        );
        const [expenseByCategory] = await db.execute(
            `SELECT category, COALESCE(SUM(amount), 0) AS total
             FROM agh_expenses
             WHERE expense_date BETWEEN ? AND ?
             GROUP BY category
             ORDER BY total DESC`,
            [from, to]
        );
        const [[supplierPeriodStats]] = await db.execute(
            `SELECT COALESCE((SELECT SUM(invoice_amount) FROM agh_supplier_invoices WHERE invoice_date BETWEEN ? AND ?), 0) AS invoicesInRange,
                    COALESCE((SELECT SUM(amount) FROM agh_supplier_payments WHERE payment_date BETWEEN ? AND ?), 0) AS paymentsInRange`,
            [from, to, from, to]
        );
        const [[supplierOutstanding]] = await db.execute(
            `SELECT COALESCE(SUM(GREATEST(0, i.invoice_amount - COALESCE(paid.amountPaid, 0))), 0) AS outstandingPayables,
                    COUNT(CASE WHEN (i.invoice_amount - COALESCE(paid.amountPaid, 0)) > 0 THEN 1 END) AS unpaidInvoiceCount
             FROM agh_supplier_invoices i
             LEFT JOIN (
                 SELECT invoice_id, SUM(amount) AS amountPaid
                 FROM agh_supplier_payments
                 GROUP BY invoice_id
             ) paid ON paid.invoice_id = i.id`
        );
        const [[inventorySummary]] = await db.execute(
            `SELECT COUNT(*) AS activeItems,
                    COALESCE(SUM(quantity * unit_cost), 0) AS totalValuation,
                    COALESCE(SUM(quantity <= minimum_stock), 0) AS lowStockCount,
                    COALESCE(SUM(quantity = 0), 0) AS outOfStockCount,
                    COALESCE(SUM(maximum_stock IS NOT NULL AND quantity > maximum_stock), 0) AS overstockCount
             FROM agh_inventory_items
             WHERE is_active = TRUE`
        );
        const [[inventoryPurchasePeriod]] = await db.execute(
            `SELECT COALESCE(SUM(total_cost), 0) AS purchasesCostInRange
             FROM agh_inventory_transactions
             WHERE transaction_type = 'purchase'
               AND created_at >= CONCAT(?, ' 00:00:00')
               AND created_at < DATE_ADD(?, INTERVAL 1 DAY)`,
            [from, to]
        );
        const [lowStockAlerts] = await db.execute(
            `SELECT a.id AS alertId, a.item_id AS itemId, a.condition_type AS conditionType,
                    i.sku, i.name AS itemName, i.quantity, i.minimum_stock AS minimumStock, i.unit_cost AS unitCost,
                    s.company_name AS preferredSupplierName, a.acknowledged_by AS acknowledgedBy,
                    DATE_FORMAT(a.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_inventory_alerts a
             JOIN agh_inventory_items i ON i.id = a.item_id
             LEFT JOIN agh_suppliers s ON s.id = i.preferred_supplier_id
             WHERE a.is_active = TRUE
             ORDER BY FIELD(a.condition_type, 'out_of_stock', 'low_stock', 'overstock'), a.created_at DESC
             LIMIT 25`
        );

        const roomCollected = Number(paymentTotals.roomCollected || 0);
        const restaurantCollected = Number(paymentTotals.restaurantCollected || 0);
        const otherIncomeCollected = Number(paymentTotals.otherIncomeCollected || 0);
        const roomRefunded = Number(paymentTotals.roomRefunded || 0);
        const restaurantRefunded = Number(paymentTotals.restaurantRefunded || 0);
        const otherRefunded = Number(paymentTotals.otherRefunded || 0);
        const totalGrossCollected = roomCollected + restaurantCollected + otherIncomeCollected;
        const totalRefunds = roomRefunded + restaurantRefunded + otherRefunded;
        const netCollectedRevenue = totalGrossCollected - totalRefunds;

        const normalizedExpenses = expenseByCategory.map(row => ({
            category: row.category,
            total: Number(row.total || 0)
        }));
        const operatingExpensesTotal = normalizedExpenses.reduce((sum, row) => sum + row.total, 0);
        const maintenanceExpensesTotal = (normalizedExpenses.find(row => row.category === 'Maintenance') || { total: 0 }).total;
        const supplierPaymentsInRange = Number(supplierPeriodStats.paymentsInRange || 0);
        const netOperatingProfit = netCollectedRevenue - operatingExpensesTotal;
        const netCashAfterSupplierPayments = netOperatingProfit - supplierPaymentsInRange;

        res.json({
            from,
            to,
            revenue: {
                roomCollected,
                restaurantCollected,
                otherIncomeCollected,
                roomRefunded,
                restaurantRefunded,
                otherRefunded,
                totalGrossCollected,
                totalRefunds,
                netCollectedRevenue,
                roomBilledInRange: Number(bookingReceivables.billedInRange || 0),
                roomPendingBalance: Number(bookingReceivables.pendingBalance || 0),
                restaurantBilledInRange: Number(orderReceivables.billedInRange || 0),
                restaurantPendingBalance: Number(orderReceivables.pendingBalance || 0),
                otherIncomeByCategory: otherCategoryRows.map(row => ({
                    category: row.category,
                    total: Number(row.total || 0)
                }))
            },
            expenses: {
                operatingExpensesTotal,
                maintenanceExpensesTotal,
                byCategory: normalizedExpenses
            },
            suppliers: {
                invoicesInRange: Number(supplierPeriodStats.invoicesInRange || 0),
                paymentsInRange: supplierPaymentsInRange,
                outstandingPayables: Number(supplierOutstanding.outstandingPayables || 0),
                unpaidInvoiceCount: Number(supplierOutstanding.unpaidInvoiceCount || 0)
            },
            profitAndLoss: {
                netCollectedRevenue,
                operatingExpensesTotal,
                netOperatingProfit,
                supplierPaymentsInRange,
                netCashAfterSupplierPayments
            },
            inventory: {
                activeItems: Number(inventorySummary.activeItems || 0),
                totalValuation: Number(inventorySummary.totalValuation || 0),
                lowStockCount: Number(inventorySummary.lowStockCount || 0),
                outOfStockCount: Number(inventorySummary.outOfStockCount || 0),
                overstockCount: Number(inventorySummary.overstockCount || 0),
                purchasesCostInRange: Number(inventoryPurchasePeriod.purchasesCostInRange || 0),
                activeAlerts: lowStockAlerts.map(row => ({
                    ...row,
                    alertId: Number(row.alertId),
                    itemId: Number(row.itemId),
                    quantity: Number(row.quantity || 0),
                    minimumStock: Number(row.minimumStock || 0),
                    unitCost: Number(row.unitCost || 0)
                }))
            }
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/finance/ledger', requireRole('manager', 'accountant'), async (req, res, next) => {
    const today = hotelToday();
    const defaultFrom = `${today.slice(0, 7)}-01`;
    const from = typeof req.query.from === 'string' && req.query.from.trim() ? req.query.from.trim() : defaultFrom;
    const to = typeof req.query.to === 'string' && req.query.to.trim() ? req.query.to.trim() : today;
    const entryType = typeof req.query.entryType === 'string' ? req.query.entryType.trim() : '';
    const method = typeof req.query.method === 'string' ? req.query.method.trim() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    const validEntryTypes = ['', 'room_payment', 'restaurant_payment', 'other_income', 'refund', 'expense', 'supplier_payment'];
    if (!validDate(from) || !validDate(to) || to < from ||
        !validEntryTypes.includes(entryType) ||
        search.length > 120 || method.length > 40) {
        return fail(res, 400, 'Choose valid financial ledger filters.');
    }

    try {
        const [rows] = await db.execute(
            `SELECT * FROM (
                SELECT CONCAT('PAY-', p.id) AS ledgerId,
                       CASE
                           WHEN p.payment_type = 'refund' THEN 'refund'
                           WHEN p.booking_id IS NOT NULL THEN 'room_payment'
                           WHEN p.order_id IS NOT NULL THEN 'restaurant_payment'
                           ELSE 'other_income'
                       END AS entryType,
                       CASE WHEN p.payment_type = 'refund' THEN 'outflow' ELSE 'inflow' END AS direction,
                       p.receipt_number AS referenceNumber,
                       COALESCE(
                           NULLIF(p.income_category, ''),
                           IF(p.booking_id IS NOT NULL, 'Room Booking', IF(p.order_id IS NOT NULL, 'Restaurant Order', 'Other'))
                       ) AS category,
                       COALESCE(
                           NULLIF(p.income_title, ''),
                           b.booking_reference,
                           o.order_number,
                           'General Payment'
                       ) AS title,
                       p.method AS method,
                       p.amount AS amount,
                       p.paid_at AS entryDate,
                       p.notes AS notes,
                       p.recorded_by AS recordedBy,
                       DATE_FORMAT(p.created_at, '%Y-%m-%d %H:%i:%s') AS recordedAt,
                       1 AS affectsOperatingPnl
                FROM agh_payments p
                LEFT JOIN agh_bookings b ON b.id = p.booking_id
                LEFT JOIN agh_restaurant_orders o ON o.id = p.order_id
                WHERE p.paid_at BETWEEN ? AND ?

                UNION ALL

                SELECT CONCAT('EXP-', e.id) AS ledgerId,
                       'expense' AS entryType,
                       'outflow' AS direction,
                       CONCAT('EXP-', e.id) AS referenceNumber,
                       e.category AS category,
                       e.title AS title,
                       'Operating Expense' AS method,
                       e.amount AS amount,
                       e.expense_date AS entryDate,
                       e.notes AS notes,
                       e.recorded_by AS recordedBy,
                       DATE_FORMAT(e.created_at, '%Y-%m-%d %H:%i:%s') AS recordedAt,
                       1 AS affectsOperatingPnl
                FROM agh_expenses e
                WHERE e.expense_date BETWEEN ? AND ?

                UNION ALL

                SELECT CONCAT('SUP-', sp.id) AS ledgerId,
                       'supplier_payment' AS entryType,
                       'outflow' AS direction,
                       COALESCE(NULLIF(sp.reference_number, ''), i.invoice_number) AS referenceNumber,
                       'Supplier Payable' AS category,
                       CONCAT(s.company_name, ' · Invoice ', i.invoice_number) AS title,
                       sp.payment_method AS method,
                       sp.amount AS amount,
                       sp.payment_date AS entryDate,
                       sp.notes AS notes,
                       sp.recorded_by AS recordedBy,
                       DATE_FORMAT(sp.created_at, '%Y-%m-%d %H:%i:%s') AS recordedAt,
                       0 AS affectsOperatingPnl
                FROM agh_supplier_payments sp
                JOIN agh_supplier_invoices i ON i.id = sp.invoice_id
                JOIN agh_suppliers s ON s.id = i.supplier_id
                WHERE sp.payment_date BETWEEN ? AND ?
            ) ledger
            ORDER BY entryDate DESC, recordedAt DESC
            LIMIT 400`,
            [from, to, from, to, from, to]
        );

        const allEntries = rows.map(row => ({
            ...row,
            amount: Number(row.amount || 0),
            affectsOperatingPnl: Boolean(row.affectsOperatingPnl)
        }));

        const inflows = allEntries
            .filter(entry => entry.direction === 'inflow')
            .reduce((sum, entry) => sum + entry.amount, 0);
        const refunds = allEntries
            .filter(entry => entry.entryType === 'refund')
            .reduce((sum, entry) => sum + entry.amount, 0);
        const operatingExpenses = allEntries
            .filter(entry => entry.entryType === 'expense')
            .reduce((sum, entry) => sum + entry.amount, 0);
        const supplierPayments = allEntries
            .filter(entry => entry.entryType === 'supplier_payment')
            .reduce((sum, entry) => sum + entry.amount, 0);

        const term = search.toLowerCase();
        const filteredEntries = allEntries.filter(entry =>
            (!entryType || entry.entryType === entryType) &&
            (!method || entry.method === method) &&
            (!term ||
                String(entry.referenceNumber).toLowerCase().includes(term) ||
                String(entry.category).toLowerCase().includes(term) ||
                String(entry.title).toLowerCase().includes(term) ||
                String(entry.notes).toLowerCase().includes(term))
        );

        res.json({
            from,
            to,
            totals: {
                inflows,
                refunds,
                netRevenue: inflows - refunds,
                operatingExpenses,
                supplierPayments,
                netProfit: inflows - refunds - operatingExpenses
            },
            entries: filteredEntries.slice(0, 250)
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/admin/finance/audit-logs', requireRole('manager', 'accountant'), async (req, res, next) => {
    try {
        const [rows] = await db.execute(
            `SELECT id, actor_username AS actorUsername, actor_role AS actorRole,
                    action, target_type AS targetType, target_id AS targetId,
                    details, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_audit_logs
             WHERE target_type IN ('booking', 'order', 'other_income', 'expense', 'supplier', 'supplier_invoice', 'payment')
             ORDER BY id DESC LIMIT 100`
        );
        res.json(rows.map(row => ({ ...row, id: Number(row.id) })));
    } catch (error) {
        next(error);
    }
});

function adminRoleCanAccessNotification(role, recipientScope, targetRole) {
    if (recipientScope !== 'admin') return false;
    const raw = String(targetRole || '').trim();
    if (!raw || raw === 'all') return true;
    return raw.split(',').map(item => item.trim()).filter(Boolean).includes(role);
}

app.get('/api/admin/notifications', async (req, res, next) => {
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const limitRaw = req.query.limit !== undefined ? Number(req.query.limit) : 50;
    if ((status && !['unread', 'read'].includes(status)) ||
        (category && !notificationCategories.includes(category)) ||
        !Number.isSafeInteger(limitRaw) || limitRaw < 1 || limitRaw > 100) {
        return fail(res, 400, 'Provide valid notification filter options.');
    }
    const role = req.staffUser.role;
    try {
        const filters = [
            "recipient_scope = 'admin'",
            "(target_role = '' OR target_role = 'all' OR FIND_IN_SET(?, target_role) > 0)"
        ];
        const params = [role];
        if (status === 'unread') filters.push('is_read = FALSE');
        if (status === 'read') filters.push('is_read = TRUE');
        if (category) {
            filters.push('category = ?');
            params.push(category);
        }
        const [rows] = await db.execute(
            `SELECT id, target_role AS targetRole, category, title, message,
                    reference_type AS referenceType, reference_id AS referenceId,
                    is_read AS isRead, read_by AS readBy,
                    DATE_FORMAT(read_at, '%Y-%m-%d %H:%i:%s') AS readAt,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
             FROM agh_notifications
             WHERE ${filters.join(' AND ')}
             ORDER BY is_read ASC, id DESC
             LIMIT ${limitRaw}`,
            params
        );
        const [[counts]] = await db.execute(
            `SELECT COALESCE(SUM(is_read = FALSE), 0) AS unreadCount
             FROM agh_notifications
             WHERE recipient_scope = 'admin'
               AND (target_role = '' OR target_role = 'all' OR FIND_IN_SET(?, target_role) > 0)`,
            [role]
        );
        res.json({
            unreadCount: Number(counts ? counts.unreadCount : 0),
            notifications: rows.map(row => ({
                ...row,
                id: Number(row.id),
                isRead: Boolean(row.isRead)
            }))
        });
    } catch (error) {
        next(error);
    }
});

app.patch('/api/admin/notifications/:id/read', async (req, res, next) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
        return fail(res, 400, 'Provide a valid notification ID.');
    }
    const role = req.staffUser.role;
    try {
        const [rows] = await db.execute(
            `SELECT id, recipient_scope AS recipientScope, target_role AS targetRole
             FROM agh_notifications WHERE id = ? LIMIT 1`,
            [id]
        );
        const existing = rows[0];
        if (!existing) return fail(res, 404, 'Notification not found.');
        if (!adminRoleCanAccessNotification(role, existing.recipientScope, existing.targetRole)) {
            return fail(res, 403, 'Your staff role does not have access to this notification.');
        }
        await db.execute(
            `UPDATE agh_notifications
             SET is_read = TRUE, read_at = COALESCE(read_at, UTC_TIMESTAMP()), read_by = COALESCE(read_by, ?)
             WHERE id = ?`,
            [req.staffUser.username, id]
        );
        const [[counts]] = await db.execute(
            `SELECT COALESCE(SUM(is_read = FALSE), 0) AS unreadCount
             FROM agh_notifications
             WHERE recipient_scope = 'admin'
               AND (target_role = '' OR target_role = 'all' OR FIND_IN_SET(?, target_role) > 0)`,
            [role]
        );
        res.json({ saved: true, unreadCount: Number(counts ? counts.unreadCount : 0) });
    } catch (error) {
        next(error);
    }
});

app.post('/api/admin/notifications/read-all', async (req, res, next) => {
    const category = req.body && typeof req.body.category === 'string' ? req.body.category.trim() : '';
    if (category && !notificationCategories.includes(category)) {
        return fail(res, 400, 'Choose a valid notification category.');
    }
    const role = req.staffUser.role;
    try {
        const filters = [
            "recipient_scope = 'admin'",
            "(target_role = '' OR target_role = 'all' OR FIND_IN_SET(?, target_role) > 0)",
            'is_read = FALSE'
        ];
        const params = [req.staffUser.username, role];
        if (category) {
            filters.push('category = ?');
            params.push(category);
        }
        const [result] = await db.execute(
            `UPDATE agh_notifications
             SET is_read = TRUE, read_at = COALESCE(read_at, UTC_TIMESTAMP()), read_by = COALESCE(read_by, ?)
             WHERE ${filters.join(' AND ')}`,
            params
        );
        const [[counts]] = await db.execute(
            `SELECT COALESCE(SUM(is_read = FALSE), 0) AS unreadCount
             FROM agh_notifications
             WHERE recipient_scope = 'admin'
               AND (target_role = '' OR target_role = 'all' OR FIND_IN_SET(?, target_role) > 0)`,
            [role]
        );
        res.json({
            updatedCount: Number(result.affectedRows || 0),
            unreadCount: Number(counts ? counts.unreadCount : 0)
        });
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
    assertDatabaseConfiguration(process.env);
    await createSchema();
    await runMigrations();
    await fs.mkdir(menuImageDirectory, { recursive: true });
    const server = listenApplication(() => {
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
    const shutdown = signal => {
        console.info(`Received ${signal}; shutting down Aderavanta Hotel Server gracefully.`);
        server.close(async () => {
            try {
                await db.end();
            } catch (error) {
                // Ignore pool shutdown error during exit
            }
            process.exit(0);
        });
    };
    process.once('SIGTERM', () => shutdown('SIGTERM'));
    process.once('SIGINT', () => shutdown('SIGINT'));
    return server;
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
};
