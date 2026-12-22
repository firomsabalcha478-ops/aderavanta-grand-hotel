const inventoryPhase6Migration = {
    version: '20261204_003_inventory_procurement',
    description: 'Add inventory, supplier, purchasing, receiving, and supplier payment tables',
    async up(executor) {
        const statements = [
            `CREATE TABLE IF NOT EXISTS agh_suppliers (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                company_name VARCHAR(120) NOT NULL UNIQUE,
                contact_person VARCHAR(100) NOT NULL DEFAULT '',
                phone VARCHAR(30) NOT NULL DEFAULT '',
                email VARCHAR(254) NOT NULL DEFAULT '',
                physical_address VARCHAR(300) NOT NULL DEFAULT '',
                tax_id VARCHAR(40) NULL UNIQUE,
                supplier_category VARCHAR(60) NOT NULL DEFAULT '',
                payment_terms VARCHAR(100) NOT NULL DEFAULT '',
                notes VARCHAR(500) NOT NULL DEFAULT '',
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                registered_by VARCHAR(100) NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                KEY ix_agh_suppliers_active_name (is_active, company_name)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS agh_inventory_categories (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                name VARCHAR(80) NOT NULL UNIQUE,
                description VARCHAR(300) NOT NULL DEFAULT '',
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                created_by VARCHAR(100) NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS agh_inventory_items (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                name VARCHAR(120) NOT NULL,
                sku VARCHAR(64) NOT NULL UNIQUE,
                category_id BIGINT UNSIGNED NOT NULL,
                description VARCHAR(500) NOT NULL DEFAULT '',
                unit_of_measure VARCHAR(30) NOT NULL,
                quantity DECIMAL(14,3) NOT NULL DEFAULT 0,
                minimum_stock DECIMAL(14,3) NOT NULL DEFAULT 0,
                maximum_stock DECIMAL(14,3) NULL,
                unit_cost DECIMAL(14,2) NOT NULL DEFAULT 0,
                storage_location VARCHAR(100) NOT NULL DEFAULT '',
                preferred_supplier_id BIGINT UNSIGNED NULL,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                created_by VARCHAR(100) NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                KEY ix_agh_inventory_category_active (category_id, is_active),
                KEY ix_agh_inventory_status_quantity (is_active, quantity),
                CONSTRAINT fk_agh_inventory_item_category FOREIGN KEY (category_id)
                    REFERENCES agh_inventory_categories (id) ON DELETE RESTRICT,
                CONSTRAINT fk_agh_inventory_item_supplier FOREIGN KEY (preferred_supplier_id)
                    REFERENCES agh_suppliers (id) ON DELETE SET NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS agh_purchase_orders (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                po_number VARCHAR(32) NOT NULL UNIQUE,
                idempotency_key CHAR(36) NOT NULL UNIQUE,
                request_hash CHAR(64) NOT NULL,
                supplier_id BIGINT UNSIGNED NOT NULL,
                status VARCHAR(24) NOT NULL DEFAULT 'draft',
                subtotal DECIMAL(16,2) NOT NULL DEFAULT 0,
                tax_rate DECIMAL(5,2) NOT NULL DEFAULT 0,
                tax_amount DECIMAL(16,2) NOT NULL DEFAULT 0,
                grand_total DECIMAL(16,2) NOT NULL DEFAULT 0,
                expected_delivery_date DATE NULL,
                notes VARCHAR(500) NOT NULL DEFAULT '',
                rejection_reason VARCHAR(300) NOT NULL DEFAULT '',
                created_by VARCHAR(100) NOT NULL,
                approved_by VARCHAR(100) NOT NULL DEFAULT '',
                ordered_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                KEY ix_agh_purchase_orders_supplier_status (supplier_id, status),
                KEY ix_agh_purchase_orders_ordered (ordered_at),
                CONSTRAINT fk_agh_purchase_order_supplier FOREIGN KEY (supplier_id)
                    REFERENCES agh_suppliers (id) ON DELETE RESTRICT
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS agh_purchase_order_items (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                purchase_order_id BIGINT UNSIGNED NOT NULL,
                item_id BIGINT UNSIGNED NOT NULL,
                ordered_quantity DECIMAL(14,3) NOT NULL,
                unit_cost DECIMAL(14,2) NOT NULL,
                line_total DECIMAL(16,2) NOT NULL,
                KEY ix_agh_po_items_order (purchase_order_id),
                KEY ix_agh_po_items_item (item_id),
                CONSTRAINT fk_agh_po_item_order FOREIGN KEY (purchase_order_id)
                    REFERENCES agh_purchase_orders (id) ON DELETE CASCADE,
                CONSTRAINT fk_agh_po_item_inventory FOREIGN KEY (item_id)
                    REFERENCES agh_inventory_items (id) ON DELETE RESTRICT
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS agh_goods_received_notes (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                grn_number VARCHAR(32) NOT NULL UNIQUE,
                idempotency_key CHAR(36) NOT NULL UNIQUE,
                request_hash CHAR(64) NOT NULL,
                purchase_order_id BIGINT UNSIGNED NOT NULL,
                received_by VARCHAR(100) NOT NULL,
                notes VARCHAR(500) NOT NULL DEFAULT '',
                received_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY ix_agh_grn_order_received (purchase_order_id, received_at),
                CONSTRAINT fk_agh_grn_order FOREIGN KEY (purchase_order_id)
                    REFERENCES agh_purchase_orders (id) ON DELETE RESTRICT
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS agh_goods_received_items (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                goods_received_note_id BIGINT UNSIGNED NOT NULL,
                purchase_order_item_id BIGINT UNSIGNED NOT NULL,
                item_id BIGINT UNSIGNED NOT NULL,
                received_quantity DECIMAL(14,3) NOT NULL,
                damaged_quantity DECIMAL(14,3) NOT NULL DEFAULT 0,
                unit_cost DECIMAL(14,2) NOT NULL,
                KEY ix_agh_grn_items_note (goods_received_note_id),
                KEY ix_agh_grn_items_po_item (purchase_order_item_id),
                CONSTRAINT fk_agh_grn_item_note FOREIGN KEY (goods_received_note_id)
                    REFERENCES agh_goods_received_notes (id) ON DELETE RESTRICT,
                CONSTRAINT fk_agh_grn_item_po_item FOREIGN KEY (purchase_order_item_id)
                    REFERENCES agh_purchase_order_items (id) ON DELETE RESTRICT,
                CONSTRAINT fk_agh_grn_item_inventory FOREIGN KEY (item_id)
                    REFERENCES agh_inventory_items (id) ON DELETE RESTRICT
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS agh_inventory_transactions (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                idempotency_key VARCHAR(64) NULL UNIQUE,
                item_id BIGINT UNSIGNED NOT NULL,
                transaction_type VARCHAR(32) NOT NULL,
                quantity_before DECIMAL(14,3) NOT NULL,
                quantity_change DECIMAL(14,3) NOT NULL,
                quantity_after DECIMAL(14,3) NOT NULL,
                unit_cost DECIMAL(14,2) NOT NULL DEFAULT 0,
                total_cost DECIMAL(16,2) NOT NULL DEFAULT 0,
                department VARCHAR(40) NOT NULL DEFAULT '',
                reason VARCHAR(200) NOT NULL DEFAULT '',
                reference_number VARCHAR(80) NOT NULL DEFAULT '',
                description VARCHAR(500) NOT NULL DEFAULT '',
                supplier_id BIGINT UNSIGNED NULL,
                purchase_order_id BIGINT UNSIGNED NULL,
                goods_received_note_id BIGINT UNSIGNED NULL,
                actor_username VARCHAR(100) NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY ix_agh_inventory_tx_item_created (item_id, created_at),
                KEY ix_agh_inventory_tx_type_created (transaction_type, created_at),
                KEY ix_agh_inventory_tx_department_created (department, created_at),
                CONSTRAINT fk_agh_inventory_tx_item FOREIGN KEY (item_id)
                    REFERENCES agh_inventory_items (id) ON DELETE RESTRICT,
                CONSTRAINT fk_agh_inventory_tx_supplier FOREIGN KEY (supplier_id)
                    REFERENCES agh_suppliers (id) ON DELETE SET NULL,
                CONSTRAINT fk_agh_inventory_tx_po FOREIGN KEY (purchase_order_id)
                    REFERENCES agh_purchase_orders (id) ON DELETE SET NULL,
                CONSTRAINT fk_agh_inventory_tx_grn FOREIGN KEY (goods_received_note_id)
                    REFERENCES agh_goods_received_notes (id) ON DELETE SET NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS agh_inventory_alerts (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                item_id BIGINT UNSIGNED NOT NULL,
                condition_type VARCHAR(20) NOT NULL,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                acknowledged_by VARCHAR(100) NOT NULL DEFAULT '',
                acknowledged_at DATETIME NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                resolved_at DATETIME NULL,
                KEY ix_agh_inventory_alert_active (is_active, condition_type, created_at),
                KEY ix_agh_inventory_alert_item (item_id, is_active),
                CONSTRAINT fk_agh_inventory_alert_item FOREIGN KEY (item_id)
                    REFERENCES agh_inventory_items (id) ON DELETE RESTRICT
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS agh_supplier_invoices (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                supplier_id BIGINT UNSIGNED NOT NULL,
                purchase_order_id BIGINT UNSIGNED NULL,
                invoice_number VARCHAR(80) NOT NULL,
                invoice_amount DECIMAL(16,2) NOT NULL,
                invoice_date DATE NOT NULL,
                due_date DATE NULL,
                notes VARCHAR(500) NOT NULL DEFAULT '',
                recorded_by VARCHAR(100) NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY uq_agh_supplier_invoice_number (supplier_id, invoice_number),
                KEY ix_agh_supplier_invoice_date (invoice_date),
                CONSTRAINT fk_agh_supplier_invoice_supplier FOREIGN KEY (supplier_id)
                    REFERENCES agh_suppliers (id) ON DELETE RESTRICT,
                CONSTRAINT fk_agh_supplier_invoice_po FOREIGN KEY (purchase_order_id)
                    REFERENCES agh_purchase_orders (id) ON DELETE SET NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS agh_supplier_payments (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                idempotency_key CHAR(36) NOT NULL UNIQUE,
                request_hash CHAR(64) NOT NULL,
                invoice_id BIGINT UNSIGNED NOT NULL,
                amount DECIMAL(16,2) NOT NULL,
                payment_date DATE NOT NULL,
                payment_method VARCHAR(40) NOT NULL,
                reference_number VARCHAR(80) NOT NULL DEFAULT '',
                notes VARCHAR(300) NOT NULL DEFAULT '',
                recorded_by VARCHAR(100) NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY ix_agh_supplier_payment_invoice (invoice_id, payment_date),
                CONSTRAINT fk_agh_supplier_payment_invoice FOREIGN KEY (invoice_id)
                    REFERENCES agh_supplier_invoices (id) ON DELETE RESTRICT
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
        ];
        for (const statement of statements) {
            await executor.query(statement);
        }
    }
};

const inventoryPhase53Migration = {
    version: '20261215_011_phase53_inventory_dept_expense',
    description: 'Add optional department scoping on inventory categories and expense linkage on purchase orders',
    async up(executor, helpers) {
        await helpers.ensureColumn(
            executor,
            'agh_inventory_categories',
            'department',
            "VARCHAR(40) NOT NULL DEFAULT ''"
        );
        await helpers.ensureIndex(
            executor,
            'agh_inventory_categories',
            'ix_agh_inv_cat_department',
            'KEY ix_agh_inv_cat_department (department)'
        );
        await helpers.ensureColumn(
            executor,
            'agh_purchase_orders',
            'expense_id',
            'BIGINT UNSIGNED NULL'
        );
        await helpers.ensureIndex(
            executor,
            'agh_purchase_orders',
            'uq_agh_po_expense',
            'UNIQUE KEY uq_agh_po_expense (expense_id)'
        );
        await helpers.ensureForeignKey(
            executor,
            'agh_purchase_orders',
            'fk_agh_po_expense',
            'FOREIGN KEY (expense_id) REFERENCES agh_expenses (id) ON DELETE SET NULL'
        );
        await helpers.ensureColumn(
            executor,
            'agh_purchase_orders',
            'expense_posted_at',
            'DATETIME NULL'
        );
        await helpers.ensureColumn(
            executor,
            'agh_purchase_orders',
            'expense_posted_by',
            'VARCHAR(100) NULL'
        );
    }
};

module.exports = { inventoryPhase6Migration, inventoryPhase53Migration };
