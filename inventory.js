const crypto = require('crypto');

const departments = ['Kitchen', 'Housekeeping', 'Maintenance', 'Laundry', 'Restaurant', 'Office', 'Other'];
const stockOutTypes = ['issue', 'damaged', 'expired', 'transfer'];
const paymentMethods = ['Cash', 'Bank transfer', 'Card', 'Cheque', 'Other'];

function registerInventoryRoutes(app, dependencies) {
    const { db, requireRole, recordAuditLog, fail, createNotification } = dependencies;
    const inventoryManager = requireRole('manager', 'inventory_manager');
    const purchasing = requireRole('manager', 'purchasing_officer');
    const stockReceiver = requireRole('manager', 'storekeeper');
    const reportAccess = requireRole('manager', 'inventory_manager', 'accountant');
    const inventoryReader = requireRole(
        'manager', 'inventory_manager', 'storekeeper', 'purchasing_officer',
        'accountant', 'kitchen', 'housekeeping', 'maintenance'
    );
    const stockIssueAccess = requireRole(
        'manager', 'inventory_manager', 'storekeeper', 'kitchen', 'housekeeping', 'maintenance'
    );

    function positiveId(value) {
        const id = Number(value);
        return Number.isSafeInteger(id) && id > 0 ? id : null;
    }

    function decimal(value, max, places, allowZero) {
        if (typeof value !== 'number' && typeof value !== 'string') return null;
        if (typeof value === 'string' && !/^\d+(?:\.\d{1,3})?$/.test(value.trim())) return null;
        const number = Number(value);
        if (!Number.isFinite(number) || number < (allowZero ? 0 : Number.EPSILON) ||
            number > max || Number(number.toFixed(places)) !== number) return null;
        return number;
    }

    function text(value, min, max, optional) {
        if (optional && (value === undefined || value === null)) return '';
        return typeof value === 'string' && value.trim().length >= min &&
            value.trim().length <= max ? value.trim() : null;
    }

    function validDate(value) {
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    }

    function validDateRange(query) {
        const from = query.from || '';
        const to = query.to || '';
        if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) {
            return null;
        }
        return { from, to };
    }

    function money(value) {
        return Number((Math.round((value + Number.EPSILON) * 100) / 100).toFixed(2));
    }

    function formatQuantity(value) {
        return Number(value).toFixed(3);
    }

    function formatMoney(value) {
        return money(Number(value)).toFixed(2);
    }

    function actor(req) {
        return req.staffUser.username;
    }

    function makeReference(prefix) {
        return `${prefix}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    }

    function requestFingerprint(value) {
        return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
    }

    function duplicateResponse(res, error, message) {
        if (error && (error.code === 'ER_DUP_ENTRY' || error.errno === 1062)) {
            return fail(res, 409, message);
        }
        return null;
    }

    async function withTransaction(operation) {
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            const result = await operation(connection);
            await connection.commit();
            return result;
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    }

    async function audit(connection, req, action, entity, entityId, details) {
        await recordAuditLog(connection, req.staffUser, action, entity, entityId, details);
    }

    async function refreshAlerts(connection, itemId, quantity, minimum, maximum, itemMeta = null) {
        const wanted = [];
        if (quantity === 0) wanted.push('out_of_stock');
        if (quantity <= minimum) wanted.push('low_stock');
        if (maximum !== null && quantity > maximum) wanted.push('overstock');

        const [activeRows] = await connection.execute(
            `SELECT id, condition_type AS conditionType
             FROM agh_inventory_alerts
             WHERE item_id = ? AND is_active = TRUE FOR UPDATE`,
            [itemId]
        );
        const active = new Map(activeRows.map(row => [row.conditionType, Number(row.id)]));
        for (const [condition, alertId] of active) {
            if (!wanted.includes(condition)) {
                await connection.execute(
                    `UPDATE agh_inventory_alerts
                     SET is_active = FALSE, resolved_at = CURRENT_TIMESTAMP
                     WHERE id = ?`,
                    [alertId]
                );
            }
        }
        for (const condition of wanted) {
            if (!active.has(condition)) {
                const [alertInsert] = await connection.execute(
                    `INSERT INTO agh_inventory_alerts (item_id, condition_type)
                     VALUES (?, ?)`,
                    [itemId, condition]
                );
                if (typeof createNotification === 'function') {
                    const itemLabel = itemMeta && itemMeta.name
                        ? `${itemMeta.name}${itemMeta.sku ? ` (${itemMeta.sku})` : ''}`
                        : `Inventory item #${itemId}`;
                    const title = condition === 'out_of_stock'
                        ? 'Inventory out of stock'
                        : condition === 'low_stock'
                            ? 'Low-stock inventory alert'
                            : 'Overstock inventory alert';
                    const alertId = alertInsert && alertInsert.insertId ? Number(alertInsert.insertId) : 0;
                    await createNotification(connection, {
                        recipientScope: 'admin',
                        targetRole: 'manager,inventory_manager,storekeeper,purchasing_officer',
                        category: 'inventory',
                        title,
                        message: `${itemLabel} is ${condition.replace(/_/g, ' ')} (${Number(quantity).toFixed(2)} remaining, min ${Number(minimum).toFixed(2)}).`,
                        referenceType: 'inventory_item',
                        referenceId: String(itemId),
                        dedupKey: `admin:inv:${condition}:item:${itemId}:alert:${alertId}`
                    });
                }
            }
        }
    }

    async function clearItemAlerts(connection, itemId) {
        await connection.execute(
            `UPDATE agh_inventory_alerts
             SET is_active = FALSE, resolved_at = CURRENT_TIMESTAMP
             WHERE item_id = ? AND is_active = TRUE`,
            [itemId]
        );
    }

    async function applyStockChange(connection, req, change) {
        const [items] = await connection.execute(
            `SELECT id, name, sku, quantity, minimum_stock AS minimumStock,
                    maximum_stock AS maximumStock, unit_cost AS unitCost, is_active AS active
             FROM agh_inventory_items WHERE id = ? FOR UPDATE`,
            [change.itemId]
        );
        const item = items[0];
        if (!item || !Boolean(item.active)) {
            const error = new Error('Inventory item not found or inactive.');
            error.statusCode = 404;
            throw error;
        }
        if (change.idempotencyKey) {
            const [existingTransactions] = await connection.execute(
                `SELECT id, item_id AS itemId, transaction_type AS transactionType,
                        quantity_before AS quantityBefore, quantity_change AS quantityChange,
                        quantity_after AS quantityAfter, unit_cost AS unitCost,
                        department, reason, reference_number AS referenceNumber, description
                 FROM agh_inventory_transactions WHERE idempotency_key = ?`,
                [change.idempotencyKey]
            );
            if (existingTransactions.length) {
                const existing = existingTransactions[0];
                if (Number(existing.itemId) !== change.itemId) {
                    const error = new Error('This idempotency key was already used for a different item.');
                    error.statusCode = 409;
                    throw error;
                }
                const expectedCost = change.unitCost === undefined ? Number(item.unitCost) : change.unitCost;
                if (existing.transactionType !== change.type ||
                    Number(existing.quantityChange) !== change.delta ||
                    (change.unitCost !== undefined && Number(existing.unitCost) !== expectedCost) ||
                    existing.department !== (change.department || '') ||
                    existing.reason !== (change.reason || '') ||
                    existing.referenceNumber !== (change.referenceNumber || '') ||
                    existing.description !== (change.description || '')) {
                    const error = new Error('This idempotency key was already used for a different stock movement.');
                    error.statusCode = 409;
                    throw error;
                }
                return {
                    itemId: change.itemId,
                    quantityBefore: Number(existing.quantityBefore),
                    quantityAfter: Number(existing.quantityAfter),
                    duplicate: true
                };
            }
        }
        const before = Number(item.quantity);
        const after = Number((before + change.delta).toFixed(3));
        if (after < 0) {
            const error = new Error('Stock cannot be reduced below zero.');
            error.statusCode = 409;
            throw error;
        }
        const unitCost = change.unitCost === undefined ? Number(item.unitCost) : change.unitCost;
        const totalCost = money(Math.abs(change.delta) * unitCost);
        await connection.execute(
            `UPDATE agh_inventory_items
             SET quantity = ?, unit_cost = ?
             WHERE id = ?`,
            [formatQuantity(after), formatMoney(unitCost), change.itemId]
        );
        await connection.execute(
            `INSERT INTO agh_inventory_transactions
                (idempotency_key, item_id, transaction_type, quantity_before, quantity_change,
                 quantity_after, unit_cost, total_cost, department, reason, reference_number,
                 description, supplier_id, purchase_order_id, goods_received_note_id, actor_username)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                change.idempotencyKey || null,
                change.itemId,
                change.type,
                formatQuantity(before),
                formatQuantity(change.delta),
                formatQuantity(after),
                formatMoney(unitCost),
                formatMoney(totalCost),
                change.department || '',
                change.reason || '',
                change.referenceNumber || '',
                change.description || '',
                change.supplierId || null,
                change.purchaseOrderId || null,
                change.goodsReceivedNoteId || null,
                actor(req)
            ]
        );
        await refreshAlerts(connection, change.itemId, after, Number(item.minimumStock),
            item.maximumStock === null ? null : Number(item.maximumStock),
            { name: item.name, sku: item.sku });
        await audit(connection, req, 'stock_movement', 'inventory_item', change.itemId,
            `${change.type}: ${formatQuantity(change.delta)} ${item.sku} (${formatQuantity(before)} -> ${formatQuantity(after)})`);
        return { itemId: change.itemId, sku: item.sku, quantityBefore: before, quantityAfter: after };
    }

    function validateItem(body) {
        const name = text(body.name, 2, 120);
        const sku = text(body.sku, 1, 64);
        const unit = text(body.unitOfMeasure, 1, 30);
        const description = text(body.description || '', 0, 500);
        const location = text(body.storageLocation || '', 0, 100);
        const categoryId = positiveId(body.categoryId);
        const minimum = decimal(body.minimumStock, 999999999, 3, true);
        const maximum = body.maximumStock === '' || body.maximumStock === null ||
            body.maximumStock === undefined ? null : decimal(body.maximumStock, 999999999, 3, true);
        const unitCost = decimal(body.unitCost, 999999999999, 2, true);
        const supplierId = body.preferredSupplierId === '' || body.preferredSupplierId === null ||
            body.preferredSupplierId === undefined ? null : positiveId(body.preferredSupplierId);
        if (!name || !sku || !unit || description === null || location === null || !categoryId ||
            minimum === null || (maximum === null && body.maximumStock !== '' &&
                body.maximumStock !== null && body.maximumStock !== undefined) ||
            unitCost === null || (body.preferredSupplierId && !supplierId) ||
            (maximum !== null && maximum < minimum) ||
            (body.active !== undefined && typeof body.active !== 'boolean')) return null;
        return {
            name, sku, unit, description, location, categoryId, minimum, maximum, unitCost,
            supplierId, active: body.active === undefined ? true : body.active
        };
    }

    function validateSupplier(body) {
        const companyName = text(body.companyName, 2, 120);
        const contactPerson = text(body.contactPerson || '', 0, 100);
        const phone = text(body.phone || '', 0, 30);
        const email = text(body.email || '', 0, 254);
        const physicalAddress = text(body.physicalAddress || '', 0, 300);
        const taxId = text(body.taxId || '', 0, 40);
        const category = text(body.category || '', 0, 60);
        const paymentTerms = text(body.paymentTerms || '', 0, 100);
        const notes = text(body.notes || '', 0, 500);
        if (!companyName || contactPerson === null || phone === null || email === null ||
            physicalAddress === null || taxId === null || category === null ||
            paymentTerms === null || notes === null ||
            (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) ||
            (body.active !== undefined && typeof body.active !== 'boolean')) return null;
        return { companyName, contactPerson, phone, email, physicalAddress, taxId, category, paymentTerms, notes };
    }

    async function itemExists(connection, itemId) {
        const [rows] = await connection.execute(
            'SELECT id FROM agh_inventory_items WHERE id = ? AND is_active = TRUE FOR UPDATE',
            [itemId]
        );
        return rows.length > 0;
    }

    async function validateItemReferences(connection, item) {
        const [categories] = await connection.execute(
            'SELECT id FROM agh_inventory_categories WHERE id = ? AND is_active = TRUE FOR UPDATE',
            [item.categoryId]
        );
        if (!categories.length) {
            const error = new Error('Choose an active inventory category.');
            error.statusCode = 400;
            throw error;
        }
        if (item.supplierId) {
            const [suppliers] = await connection.execute(
                'SELECT id FROM agh_suppliers WHERE id = ? AND is_active = TRUE FOR UPDATE',
                [item.supplierId]
            );
            if (!suppliers.length) {
                const error = new Error('Choose an active preferred supplier.');
                error.statusCode = 400;
                throw error;
            }
        }
    }

    app.get('/api/admin/inventory/dashboard', inventoryReader, async (req, res, next) => {
        const range = validDateRange(req.query);
        if (!range) return fail(res, 400, 'Provide a valid date range.');
        try {
            const [[summary]] = await db.execute(
                `SELECT COUNT(*) AS totalItems,
                        COALESCE(SUM(quantity), 0) AS totalQuantity,
                        COALESCE(SUM(quantity * unit_cost), 0) AS valuation,
                        COALESCE(SUM(quantity <= minimum_stock), 0) AS lowStockItems,
                        COALESCE(SUM(quantity = 0), 0) AS outOfStockItems,
                        COALESCE(SUM(maximum_stock IS NOT NULL AND quantity > maximum_stock), 0) AS overstockItems
                 FROM agh_inventory_items WHERE is_active = TRUE`
            );
            const [[categorySummary]] = await db.execute(
                'SELECT COUNT(*) AS totalCategories FROM agh_inventory_categories WHERE is_active = TRUE'
            );
            const [[activity]] = await db.execute(
                `SELECT COUNT(*) AS transactionCount,
                        COALESCE(SUM(CASE WHEN quantity_change > 0 THEN quantity_change ELSE 0 END), 0) AS stockIn,
                        COALESCE(SUM(CASE WHEN quantity_change < 0 THEN -quantity_change ELSE 0 END), 0) AS stockOut
                 FROM agh_inventory_transactions
                 WHERE (? = '' OR created_at >= CONCAT(?, ' 00:00:00'))
                   AND (? = '' OR created_at < DATE_ADD(?, INTERVAL 1 DAY))`,
                [range.from, range.from, range.to, range.to]
            );
            const [transactions] = await db.execute(
                `SELECT t.id, i.name AS itemName, i.sku, t.transaction_type AS transactionType,
                        t.quantity_change AS quantityChange, t.quantity_after AS quantityAfter,
                        t.actor_username AS actorUsername, t.reference_number AS referenceNumber,
                        DATE_FORMAT(t.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
                 FROM agh_inventory_transactions t
                 JOIN agh_inventory_items i ON i.id = t.item_id
                 ORDER BY t.id DESC LIMIT 10`
            );
            const [purchases] = await db.execute(
                `SELECT po.id, po.po_number AS poNumber, s.company_name AS supplierName,
                        po.status, po.grand_total AS grandTotal,
                        DATE_FORMAT(po.ordered_at, '%Y-%m-%d %H:%i:%s') AS orderedAt
                 FROM agh_purchase_orders po
                 JOIN agh_suppliers s ON s.id = po.supplier_id
                 ORDER BY po.id DESC LIMIT 5`
            );
            const [monthlyActivity] = await db.execute(
                `SELECT DATE_FORMAT(created_at, '%Y-%m') AS month,
                        COALESCE(SUM(CASE WHEN quantity_change > 0 THEN quantity_change ELSE 0 END), 0) AS stockIn,
                        COALESCE(SUM(CASE WHEN quantity_change < 0 THEN -quantity_change ELSE 0 END), 0) AS stockOut
                 FROM agh_inventory_transactions
                 WHERE created_at >= DATE_SUB(CURRENT_DATE, INTERVAL 11 MONTH)
                 GROUP BY DATE_FORMAT(created_at, '%Y-%m')
                 ORDER BY month`
            );
            const [alerts] = await db.execute(
                `SELECT a.id, a.condition_type AS conditionType, i.name AS itemName, i.sku,
                        i.quantity, i.minimum_stock AS minimumStock, i.maximum_stock AS maximumStock,
                        a.acknowledged_by AS acknowledgedBy,
                        DATE_FORMAT(a.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
                 FROM agh_inventory_alerts a
                 JOIN agh_inventory_items i ON i.id = a.item_id
                 WHERE a.is_active = TRUE
                 ORDER BY a.created_at DESC LIMIT 10`
            );
            res.json({
                summary: {
                    ...Object.fromEntries(Object.entries(summary).map(([key, value]) => [key, Number(value)])),
                    totalCategories: Number(categorySummary.totalCategories)
                },
                activity: Object.fromEntries(Object.entries(activity).map(([key, value]) => [key, Number(value)])),
                transactions,
                purchases,
                monthlyActivity,
                alerts
            });
        } catch (error) {
            next(error);
        }
    });

    app.get('/api/admin/inventory/categories', inventoryReader, async (req, res, next) => {
        const search = text(req.query.search || '', 0, 80);
        if (search === null) return fail(res, 400, 'Search must be 80 characters or fewer.');
        try {
            const [rows] = await db.execute(
                `SELECT c.id, c.name, c.description, c.is_active AS active,
                        COUNT(i.id) AS itemCount
                 FROM agh_inventory_categories c
                 LEFT JOIN agh_inventory_items i ON i.category_id = c.id AND i.is_active = TRUE
                 WHERE (? = '' OR c.name LIKE CONCAT('%', ?, '%'))
                 GROUP BY c.id ORDER BY c.name`,
                [search, search]
            );
            res.json(rows.map(row => ({ ...row, id: Number(row.id), active: Boolean(row.active), itemCount: Number(row.itemCount) })));
        } catch (error) {
            next(error);
        }
    });

    app.post('/api/admin/inventory/categories', inventoryManager, async (req, res, next) => {
        const name = text(req.body && req.body.name, 2, 80);
        const description = text((req.body && req.body.description) || '', 0, 300);
        if (!name || description === null) return fail(res, 400, 'Provide a category name and valid description.');
        try {
            const result = await withTransaction(async connection => {
                const [insert] = await connection.execute(
                    `INSERT INTO agh_inventory_categories (name, description, created_by)
                     VALUES (?, ?, ?)`,
                    [name, description, actor(req)]
                );
                await audit(connection, req, 'inventory_category_created', 'inventory_category', insert.insertId, name);
                return Number(insert.insertId);
            });
            res.status(201).json({ id: result, name });
        } catch (error) {
            if (duplicateResponse(res, error, 'A category with that name already exists.')) return;
            next(error);
        }
    });

    app.put('/api/admin/inventory/categories/:id', inventoryManager, async (req, res, next) => {
        const id = positiveId(req.params.id);
        const name = text(req.body && req.body.name, 2, 80);
        const description = text((req.body && req.body.description) || '', 0, 300);
        const active = req.body && req.body.active;
        if (!id || !name || description === null || (active !== undefined && typeof active !== 'boolean')) {
            return fail(res, 400, 'Provide valid category details.');
        }
        try {
            await withTransaction(async connection => {
                if (active === false) {
                    const [[items]] = await connection.execute(
                        'SELECT COUNT(*) AS activeItems FROM agh_inventory_items WHERE category_id = ? AND is_active = TRUE',
                        [id]
                    );
                    if (Number(items.activeItems)) {
                        const error = new Error('Deactivate or reassign active items before deactivating this category.');
                        error.statusCode = 409;
                        throw error;
                    }
                }
                const [result] = await connection.execute(
                    `UPDATE agh_inventory_categories SET name = ?, description = ?, is_active = ?
                     WHERE id = ?`,
                    [name, description, active === undefined ? true : active, id]
                );
                if (!result.affectedRows) {
                    const [rows] = await connection.execute('SELECT id FROM agh_inventory_categories WHERE id = ?', [id]);
                    if (!rows.length) {
                        const error = new Error('Category not found.');
                        error.statusCode = 404;
                        throw error;
                    }
                }
                await audit(connection, req, 'inventory_category_updated', 'inventory_category', id, name);
            });
            res.json({ saved: true });
        } catch (error) {
            if (error.statusCode) return fail(res, error.statusCode, error.message);
            if (duplicateResponse(res, error, 'A category with that name already exists.')) return;
            next(error);
        }
    });

    app.delete('/api/admin/inventory/categories/:id', inventoryManager, async (req, res, next) => {
        const id = positiveId(req.params.id);
        if (!id) return fail(res, 400, 'Invalid category ID.');
        try {
            await withTransaction(async connection => {
                const [categories] = await connection.execute(
                    'SELECT id FROM agh_inventory_categories WHERE id = ? FOR UPDATE',
                    [id]
                );
                if (!categories.length) {
                    const error = new Error('Category not found.');
                    error.statusCode = 404;
                    throw error;
                }
                const [[counts]] = await connection.execute(
                    `SELECT COALESCE(SUM(is_active = TRUE), 0) AS activeItems,
                            COUNT(*) AS totalItems
                     FROM agh_inventory_items WHERE category_id = ?`,
                    [id]
                );
                if (!Number(counts.totalItems)) {
                    const [result] = await connection.execute('DELETE FROM agh_inventory_categories WHERE id = ?', [id]);
                    if (!result.affectedRows) {
                        const error = new Error('Category not found.');
                        error.statusCode = 404;
                        throw error;
                    }
                } else {
                    if (Number(counts.activeItems)) {
                        const error = new Error('Deactivate or move active inventory items before deleting this category.');
                        error.statusCode = 409;
                        throw error;
                    }
                    await connection.execute(
                        'UPDATE agh_inventory_categories SET is_active = FALSE WHERE id = ?',
                        [id]
                    );
                }
                await audit(connection, req, 'inventory_category_deleted', 'inventory_category', id, '');
            });
            res.json({ deleted: true });
        } catch (error) {
            if (error.statusCode) return fail(res, error.statusCode, error.message);
            next(error);
        }
    });

    app.get('/api/admin/inventory/items', inventoryReader, async (req, res, next) => {
        const search = text(req.query.search || '', 0, 100);
        const categoryId = req.query.categoryId ? positiveId(req.query.categoryId) : null;
        const status = req.query.status || 'active';
        const page = Number(req.query.page || 1);
        const limit = Number(req.query.limit || 100);
        const includeMeta = req.query.includeMeta === 'true';
        if (search === null || (req.query.categoryId && !categoryId) ||
            !['active', 'inactive', 'all'].includes(status) ||
            !Number.isSafeInteger(page) || page < 1 ||
            !Number.isSafeInteger(limit) || limit < 1 || limit > 200 ||
            (req.query.includeMeta !== undefined && !['true', 'false'].includes(req.query.includeMeta))) {
            return fail(res, 400, 'Invalid inventory search or pagination parameters.');
        }
        try {
            const activeFilter = status === 'all' ? null : status === 'active' ? 1 : 0;
            const [rows] = await db.execute(
                `SELECT i.id, i.name, i.sku, i.category_id AS categoryId, c.name AS categoryName,
                        i.description, i.unit_of_measure AS unitOfMeasure, i.quantity,
                        i.minimum_stock AS minimumStock, i.maximum_stock AS maximumStock,
                        i.unit_cost AS unitCost, i.storage_location AS storageLocation,
                        i.preferred_supplier_id AS preferredSupplierId,
                        s.company_name AS preferredSupplier, i.is_active AS active,
                        DATE_FORMAT(i.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
                        DATE_FORMAT(i.updated_at, '%Y-%m-%d %H:%i:%s') AS updatedAt
                 FROM agh_inventory_items i
                 JOIN agh_inventory_categories c ON c.id = i.category_id
                 LEFT JOIN agh_suppliers s ON s.id = i.preferred_supplier_id
                 WHERE (? IS NULL OR i.is_active = ?)
                   AND (? IS NULL OR i.category_id = ?)
                   AND (? = '' OR i.name LIKE CONCAT('%', ?, '%') OR i.sku LIKE CONCAT('%', ?, '%'))
                 ORDER BY i.name LIMIT ? OFFSET ?`,
                [activeFilter, activeFilter, categoryId, categoryId, search, search, search, limit + 1, (page - 1) * limit]
            );
            const hasMore = rows.length > limit;
            const data = rows.slice(0, limit).map(row => ({
                ...row,
                id: Number(row.id),
                categoryId: Number(row.categoryId),
                preferredSupplierId: row.preferredSupplierId === null ? null : Number(row.preferredSupplierId),
                quantity: Number(row.quantity),
                minimumStock: Number(row.minimumStock),
                maximumStock: row.maximumStock === null ? null : Number(row.maximumStock),
                unitCost: Number(row.unitCost),
                active: Boolean(row.active)
            }));
            res.json(includeMeta ? { items: data, hasMore } : data);
        } catch (error) {
            next(error);
        }
    });

    app.post('/api/admin/inventory/items', inventoryManager, async (req, res, next) => {
        const item = validateItem(req.body || {});
        if (!item) return fail(res, 400, 'Provide valid inventory item details.');
        try {
            const result = await withTransaction(async connection => {
                await validateItemReferences(connection, item);
                const [insert] = await connection.execute(
                    `INSERT INTO agh_inventory_items
                        (name, sku, category_id, description, unit_of_measure, minimum_stock,
                         maximum_stock, unit_cost, storage_location, preferred_supplier_id,
                         is_active, created_by)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [item.name, item.sku, item.categoryId, item.description, item.unit, formatQuantity(item.minimum),
                        item.maximum === null ? null : formatQuantity(item.maximum), formatMoney(item.unitCost),
                        item.location, item.supplierId, item.active, actor(req)]
                );
                if (item.active) await refreshAlerts(connection, Number(insert.insertId), 0, item.minimum, item.maximum, { name: item.name, sku: item.sku });
                await audit(connection, req, 'inventory_item_created', 'inventory_item', insert.insertId, item.sku);
                return Number(insert.insertId);
            });
            res.status(201).json({ id: result, sku: item.sku });
        } catch (error) {
            if (error.statusCode) return fail(res, error.statusCode, error.message);
            if (duplicateResponse(res, error, 'An inventory item with that SKU already exists.')) return;
            next(error);
        }
    });

    app.put('/api/admin/inventory/items/:id', inventoryManager, async (req, res, next) => {
        const id = positiveId(req.params.id);
        const item = validateItem(req.body || {});
        if (!id || !item) return fail(res, 400, 'Provide valid inventory item details.');
        try {
            await withTransaction(async connection => {
                const [items] = await connection.execute(
                    `SELECT id, quantity FROM agh_inventory_items WHERE id = ? FOR UPDATE`,
                    [id]
                );
                if (!items.length) {
                    const error = new Error('Inventory item not found.');
                    error.statusCode = 404;
                    throw error;
                }
                if (!item.active) {
                    const [[orders]] = await connection.execute(
                        `SELECT COUNT(*) AS openOrders
                         FROM agh_purchase_order_items poi
                         JOIN agh_purchase_orders po ON po.id = poi.purchase_order_id
                         WHERE poi.item_id = ?
                           AND po.status IN ('draft', 'pending_approval', 'approved', 'partially_received')`,
                        [id]
                    );
                    if (Number(orders.openOrders)) {
                        const error = new Error('Cancel or complete open purchase orders before deactivating this item.');
                        error.statusCode = 409;
                        throw error;
                    }
                }
                await validateItemReferences(connection, item);
                await connection.execute(
                    `UPDATE agh_inventory_items
                     SET name = ?, sku = ?, category_id = ?, description = ?, unit_of_measure = ?,
                         minimum_stock = ?, maximum_stock = ?, unit_cost = ?, storage_location = ?,
                         preferred_supplier_id = ?, is_active = ?
                     WHERE id = ?`,
                    [item.name, item.sku, item.categoryId, item.description, item.unit,
                        formatQuantity(item.minimum), item.maximum === null ? null : formatQuantity(item.maximum),
                        formatMoney(item.unitCost), item.location, item.supplierId, item.active, id]
                );
                if (item.active) {
                    await refreshAlerts(connection, id, Number(items[0].quantity), item.minimum, item.maximum, { name: item.name, sku: item.sku });
                } else {
                    await clearItemAlerts(connection, id);
                }
                await audit(connection, req, 'inventory_item_updated', 'inventory_item', id,
                    `${item.name} (${item.sku})`);
            });
            res.json({ saved: true });
        } catch (error) {
            if (error.statusCode) return fail(res, error.statusCode, error.message);
            if (duplicateResponse(res, error, 'An inventory item with that SKU already exists.')) return;
            next(error);
        }
    });

    app.get('/api/admin/inventory/stock-history', inventoryReader, async (req, res, next) => {
        const { from, to } = req.query;
        const range = validDateRange(req.query);
        const itemId = req.query.itemId ? positiveId(req.query.itemId) : null;
        const categoryId = req.query.categoryId ? positiveId(req.query.categoryId) : null;
        const type = text(req.query.type || '', 0, 32);
        const department = text(req.query.department || '', 0, 40);
        const staff = text(req.query.staff || '', 0, 100);
        if (!range || (req.query.itemId && !itemId) || (req.query.categoryId && !categoryId) ||
            type === null || department === null || staff === null) {
            return fail(res, 400, 'Invalid stock history filters.');
        }
        try {
            const [rows] = await db.execute(
                `SELECT t.id, i.id AS itemId, i.name AS itemName, i.sku, c.name AS categoryName,
                        t.transaction_type AS transactionType, t.quantity_before AS quantityBefore,
                        t.quantity_change AS quantityChange, t.quantity_after AS quantityAfter,
                        t.department, t.reason, t.reference_number AS referenceNumber,
                        t.description, t.actor_username AS actorUsername,
                        DATE_FORMAT(t.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
                 FROM agh_inventory_transactions t
                 JOIN agh_inventory_items i ON i.id = t.item_id
                 JOIN agh_inventory_categories c ON c.id = i.category_id
                 WHERE (? = '' OR t.created_at >= CONCAT(?, ' 00:00:00'))
                   AND (? = '' OR t.created_at < DATE_ADD(?, INTERVAL 1 DAY))
                   AND (? IS NULL OR t.item_id = ?)
                   AND (? IS NULL OR i.category_id = ?)
                   AND (? = '' OR t.transaction_type = ?)
                   AND (? = '' OR t.department = ?)
                   AND (? = '' OR t.actor_username = ?)
                 ORDER BY t.id DESC LIMIT 500`,
                [from || '', from || '', to || '', to || '', itemId, itemId, categoryId, categoryId,
                    type, type, department, department, staff, staff]
            );
            res.json(rows.map(row => ({
                ...row,
                id: Number(row.id),
                itemId: Number(row.itemId),
                quantityBefore: Number(row.quantityBefore),
                quantityChange: Number(row.quantityChange),
                quantityAfter: Number(row.quantityAfter)
            })));
        } catch (error) {
            next(error);
        }
    });

    app.post('/api/admin/inventory/stock-in', inventoryManager, async (req, res, next) => {
        const itemId = positiveId(req.body && req.body.itemId);
        const quantity = decimal(req.body && req.body.quantity, 999999999, 3, false);
        const unitCost = decimal(req.body && req.body.unitCost, 999999999999, 2, true);
        const type = req.body && req.body.transactionType;
        const idempotencyKey = text(req.body && req.body.idempotencyKey, 36, 36);
        const referenceNumber = text((req.body && req.body.referenceNumber) || '', 0, 80);
        const notes = text((req.body && req.body.notes) || '', 0, 500);
        if (!itemId || quantity === null || unitCost === null || !idempotencyKey ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey) ||
            !['opening_stock', 'manual_stock_in', 'return'].includes(type) ||
            referenceNumber === null || notes === null) {
            return fail(res, 400, 'Provide valid stock-in details and transaction type.');
        }
        try {
            const result = await withTransaction(async connection => {
                const changed = await applyStockChange(connection, req, {
                    itemId, delta: quantity, unitCost, type,
                    reason: type, referenceNumber, description: notes, idempotencyKey
                });
                return changed;
            });
            res.status(result.duplicate ? 200 : 201).json(result);
        } catch (error) {
            if (error.statusCode) return fail(res, error.statusCode, error.message);
            if (duplicateResponse(res, error, 'This stock-in transaction has already been processed.')) return;
            next(error);
        }
    });

    app.post('/api/admin/inventory/stock-out', stockIssueAccess, async (req, res, next) => {
        const itemId = positiveId(req.body && req.body.itemId);
        const quantity = decimal(req.body && req.body.quantity, 999999999, 3, false);
        const type = req.body && req.body.transactionType;
        const idempotencyKey = text(req.body && req.body.idempotencyKey, 36, 36);
        const requestedDepartment = req.body && req.body.department;
        const reason = text((req.body && req.body.reason) || '', 2, 200);
        const referenceNumber = text((req.body && req.body.referenceNumber) || '', 0, 80);
        const notes = text((req.body && req.body.notes) || '', 0, 500);
        const departmentForRole = {
            kitchen: 'Kitchen',
            housekeeping: 'Housekeeping',
            maintenance: 'Maintenance'
        };
        const department = departmentForRole[req.staffUser.role] || requestedDepartment;
        if (!itemId || quantity === null || !idempotencyKey ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey) ||
            !stockOutTypes.includes(type) ||
            !departments.includes(department) || reason === null ||
            referenceNumber === null || notes === null) {
            return fail(res, 400, 'Provide valid stock-out details and department.');
        }
        if (departmentForRole[req.staffUser.role] && type !== 'issue') {
            return fail(res, 403, 'Your role may only record issues for its assigned department.');
        }
        try {
            const result = await withTransaction(async connection => applyStockChange(connection, req, {
                itemId, delta: -quantity, type, department, reason, referenceNumber, description: notes,
                idempotencyKey
            }));
            res.status(result.duplicate ? 200 : 201).json(result);
        } catch (error) {
            if (error.statusCode) return fail(res, error.statusCode, error.message);
            if (duplicateResponse(res, error, 'This stock-out transaction has already been processed.')) return;
            next(error);
        }
    });

    app.get('/api/admin/inventory/alerts', inventoryReader, async (req, res, next) => {
        try {
            const [rows] = await db.execute(
                `SELECT a.id, a.item_id AS itemId, a.condition_type AS conditionType,
                        a.acknowledged_by AS acknowledgedBy,
                        DATE_FORMAT(a.acknowledged_at, '%Y-%m-%d %H:%i:%s') AS acknowledgedAt,
                        DATE_FORMAT(a.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
                        i.name AS itemName, i.sku, i.quantity, i.unit_cost AS unitCost,
                        i.minimum_stock AS minimumStock, i.maximum_stock AS maximumStock,
                        i.preferred_supplier_id AS preferredSupplierId,
                        s.company_name AS preferredSupplierName,
                        c.name AS categoryName
                 FROM agh_inventory_alerts a
                 JOIN agh_inventory_items i ON i.id = a.item_id
                 JOIN agh_inventory_categories c ON c.id = i.category_id
                 LEFT JOIN agh_suppliers s ON s.id = i.preferred_supplier_id
                 WHERE a.is_active = TRUE ORDER BY a.created_at DESC LIMIT 500`
            );
            res.json(rows.map(row => ({
                ...row,
                id: Number(row.id),
                itemId: Number(row.itemId),
                preferredSupplierId: row.preferredSupplierId ? Number(row.preferredSupplierId) : null,
                unitCost: Number(row.unitCost || 0),
                quantity: Number(row.quantity)
            })));
        } catch (error) {
            next(error);
        }
    });

    app.patch('/api/admin/inventory/alerts/:id/acknowledge', requireRole(
        'manager', 'inventory_manager', 'storekeeper'
    ), async (req, res, next) => {
        const id = positiveId(req.params.id);
        if (!id) return fail(res, 400, 'Invalid alert ID.');
        try {
            await withTransaction(async connection => {
                const [result] = await connection.execute(
                    `UPDATE agh_inventory_alerts SET acknowledged_by = ?, acknowledged_at = CURRENT_TIMESTAMP
                     WHERE id = ? AND is_active = TRUE`,
                    [actor(req), id]
                );
                if (!result.affectedRows) {
                    const error = new Error('Active inventory alert not found.');
                    error.statusCode = 404;
                    throw error;
                }
                await audit(connection, req, 'inventory_alert_acknowledged', 'inventory_alert', id, '');
            });
            res.json({ acknowledged: true });
        } catch (error) {
            if (error.statusCode) return fail(res, error.statusCode, error.message);
            next(error);
        }
    });

    app.get('/api/admin/suppliers', requireRole(
        'manager', 'inventory_manager', 'storekeeper', 'purchasing_officer', 'accountant'
    ), async (req, res, next) => {
        const search = text(req.query.search || '', 0, 100);
        const rawActive = req.query.active;
        const active = rawActive === undefined || rawActive === '' ? null :
            rawActive === 'true' ? 1 : rawActive === 'false' ? 0 : -1;
        if (search === null || active === -1) return fail(res, 400, 'Invalid supplier search.');
        try {
            const [rows] = await db.execute(
                `SELECT s.id, s.company_name AS companyName, s.contact_person AS contactPerson,
                        s.phone, s.email, s.physical_address AS physicalAddress,
                        s.tax_id AS taxId, s.supplier_category AS category,
                        s.payment_terms AS paymentTerms, s.notes, s.is_active AS active,
                        DATE_FORMAT(s.created_at, '%Y-%m-%d %H:%i:%s') AS registeredAt
                 FROM agh_suppliers s
                 WHERE (? = '' OR s.company_name LIKE CONCAT('%', ?, '%')
                    OR s.contact_person LIKE CONCAT('%', ?, '%') OR s.email LIKE CONCAT('%', ?, '%'))
                   AND (? IS NULL OR s.is_active = ?)
                 ORDER BY s.company_name LIMIT 200`,
                [search, search, search, search, active, active]
            );
            res.json(rows.map(row => ({ ...row, id: Number(row.id), active: Boolean(row.active) })));
        } catch (error) {
            next(error);
        }
    });

    app.post('/api/admin/suppliers', purchasing, async (req, res, next) => {
        const supplier = validateSupplier(req.body || {});
        if (!supplier) return fail(res, 400, 'Provide valid supplier details.');
        try {
            const result = await withTransaction(async connection => {
                const [insert] = await connection.execute(
                    `INSERT INTO agh_suppliers
                        (company_name, contact_person, phone, email, physical_address, tax_id,
                         supplier_category, payment_terms, notes, registered_by)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [supplier.companyName, supplier.contactPerson, supplier.phone, supplier.email,
                        supplier.physicalAddress, supplier.taxId || null, supplier.category,
                        supplier.paymentTerms, supplier.notes, actor(req)]
                );
                await audit(connection, req, 'supplier_created', 'supplier', insert.insertId, supplier.companyName);
                return Number(insert.insertId);
            });
            res.status(201).json({ id: result });
        } catch (error) {
            if (duplicateResponse(res, error, 'A supplier with that company name or tax ID already exists.')) return;
            next(error);
        }
    });

    app.put('/api/admin/suppliers/:id', purchasing, async (req, res, next) => {
        const id = positiveId(req.params.id);
        const supplier = validateSupplier(req.body || {});
        const active = req.body && req.body.active;
        if (!id || !supplier || (active !== undefined && typeof active !== 'boolean')) {
            return fail(res, 400, 'Provide valid supplier details.');
        }
        try {
            await withTransaction(async connection => {
                const [suppliers] = await connection.execute(
                    'SELECT id FROM agh_suppliers WHERE id = ? FOR UPDATE',
                    [id]
                );
                if (!suppliers.length) {
                    const error = new Error('Supplier not found.');
                    error.statusCode = 404;
                    throw error;
                }
                await connection.execute(
                    `UPDATE agh_suppliers
                     SET company_name = ?, contact_person = ?, phone = ?, email = ?,
                         physical_address = ?, tax_id = ?, supplier_category = ?,
                         payment_terms = ?, notes = ?, is_active = ?
                     WHERE id = ?`,
                    [supplier.companyName, supplier.contactPerson, supplier.phone, supplier.email,
                        supplier.physicalAddress, supplier.taxId || null, supplier.category,
                        supplier.paymentTerms, supplier.notes, active === undefined ? true : active, id]
                );
                await audit(connection, req, 'supplier_updated', 'supplier', id, supplier.companyName);
            });
            res.json({ saved: true });
        } catch (error) {
            if (error.statusCode) return fail(res, error.statusCode, error.message);
            if (duplicateResponse(res, error, 'A supplier with that company name or tax ID already exists.')) return;
            next(error);
        }
    });

    app.get('/api/admin/suppliers/:id/purchases', requireRole(
        'manager', 'inventory_manager', 'purchasing_officer', 'accountant'
    ), async (req, res, next) => {
        const supplierId = positiveId(req.params.id);
        if (!supplierId) return fail(res, 400, 'Invalid supplier ID.');
        try {
            const [orders] = await db.execute(
                `SELECT id, po_number AS poNumber, status, subtotal, tax_amount AS taxAmount,
                        grand_total AS grandTotal,
                        DATE_FORMAT(ordered_at, '%Y-%m-%d %H:%i:%s') AS orderedAt
                 FROM agh_purchase_orders WHERE supplier_id = ?
                 ORDER BY id DESC LIMIT 100`,
                [supplierId]
            );
            const [invoices] = await db.execute(
                `SELECT i.id, i.invoice_number AS invoiceNumber, i.invoice_amount AS invoiceAmount,
                        i.invoice_date AS invoiceDate,
                        COALESCE(paid.amountPaid, 0) AS amountPaid
                 FROM agh_supplier_invoices i
                 LEFT JOIN (
                    SELECT invoice_id, SUM(amount) AS amountPaid
                    FROM agh_supplier_payments GROUP BY invoice_id
                 ) paid ON paid.invoice_id = i.id
                 WHERE i.supplier_id = ? ORDER BY i.invoice_date DESC LIMIT 100`,
                [supplierId]
            );
            res.json({
                orders: orders.map(order => ({
                    ...order, id: Number(order.id), subtotal: Number(order.subtotal),
                    taxAmount: Number(order.taxAmount), grandTotal: Number(order.grandTotal)
                })),
                invoices: invoices.map(invoice => ({
                    ...invoice, id: Number(invoice.id), invoiceAmount: Number(invoice.invoiceAmount),
                    amountPaid: Number(invoice.amountPaid)
                }))
            });
        } catch (error) {
            next(error);
        }
    });

    app.get('/api/admin/purchase-orders', requireRole(
        'manager', 'inventory_manager', 'storekeeper', 'purchasing_officer', 'accountant'
    ), async (req, res, next) => {
        const status = text(req.query.status || '', 0, 24);
        const supplierId = req.query.supplierId ? positiveId(req.query.supplierId) : null;
        const search = text(req.query.search || '', 0, 40);
        const range = validDateRange(req.query);
        if (status === null || supplierId === null && req.query.supplierId ||
            search === null || !range ||
            (status && !['draft', 'pending_approval', 'approved', 'rejected', 'partially_received', 'fully_received', 'cancelled'].includes(status))) {
            return fail(res, 400, 'Invalid purchase order filters.');
        }
        try {
            const [rows] = await db.execute(
                `SELECT po.id, po.po_number AS poNumber, po.supplier_id AS supplierId,
                        s.company_name AS supplierName, po.status, po.subtotal, po.tax_rate AS taxRate,
                        po.tax_amount AS taxAmount, po.grand_total AS grandTotal,
                        po.expected_delivery_date AS expectedDeliveryDate, po.notes,
                        po.created_by AS createdBy, po.approved_by AS approvedBy,
                        DATE_FORMAT(po.ordered_at, '%Y-%m-%d %H:%i:%s') AS orderedAt,
                        COALESCE(po_lines.lineCount, 0) AS lineCount,
                        COALESCE(po_lines.orderedQuantity, 0) AS orderedQuantity,
                        COALESCE(receipts.receivedQuantity, 0) AS receivedQuantity,
                        COALESCE(receipts.damagedQuantity, 0) AS damagedQuantity,
                        DATE_FORMAT(receipts.actualReceivingDate, '%Y-%m-%d %H:%i:%s') AS actualReceivingDate,
                        COALESCE(invoices.invoiceAmount, 0) AS invoiceAmount,
                        COALESCE(invoices.amountPaid, 0) AS amountPaid,
                        CASE WHEN invoices.invoiceAmount IS NULL THEN 'unbilled'
                             WHEN invoices.amountPaid = 0 THEN 'unpaid'
                             WHEN invoices.amountPaid < invoices.invoiceAmount THEN 'partially_paid'
                             ELSE 'fully_paid' END AS paymentStatus
                 FROM agh_purchase_orders po
                 JOIN agh_suppliers s ON s.id = po.supplier_id
                 LEFT JOIN (
                    SELECT purchase_order_id, COUNT(*) AS lineCount,
                           SUM(ordered_quantity) AS orderedQuantity
                    FROM agh_purchase_order_items GROUP BY purchase_order_id
                 ) po_lines ON po_lines.purchase_order_id = po.id
                 LEFT JOIN (
                    SELECT grn.purchase_order_id,
                           SUM(gri.received_quantity) AS receivedQuantity,
                           SUM(gri.damaged_quantity) AS damagedQuantity,
                           MAX(grn.received_at) AS actualReceivingDate
                    FROM agh_goods_received_notes grn
                    JOIN agh_goods_received_items gri ON gri.goods_received_note_id = grn.id
                    GROUP BY grn.purchase_order_id
                 ) receipts ON receipts.purchase_order_id = po.id
                 LEFT JOIN (
                    SELECT invoice.purchase_order_id, SUM(invoice.invoice_amount) AS invoiceAmount,
                           SUM(COALESCE(payments.amountPaid, 0)) AS amountPaid
                    FROM agh_supplier_invoices invoice
                    LEFT JOIN (
                        SELECT invoice_id, SUM(amount) AS amountPaid
                        FROM agh_supplier_payments GROUP BY invoice_id
                    ) payments ON payments.invoice_id = invoice.id
                    WHERE invoice.purchase_order_id IS NOT NULL
                    GROUP BY invoice.purchase_order_id
                 ) invoices ON invoices.purchase_order_id = po.id
                 WHERE (? = '' OR po.status = ?)
                   AND (? IS NULL OR po.supplier_id = ?)
                   AND (? = '' OR po.po_number LIKE CONCAT('%', ?, '%'))
                   AND (? = '' OR po.ordered_at >= CONCAT(?, ' 00:00:00'))
                   AND (? = '' OR po.ordered_at < DATE_ADD(?, INTERVAL 1 DAY))
                 ORDER BY po.id DESC LIMIT 200`,
                [status, status, supplierId, supplierId, search, search,
                    range.from, range.from, range.to, range.to]
            );
            res.json(rows.map(row => ({
                ...row,
                id: Number(row.id),
                supplierId: Number(row.supplierId),
                subtotal: Number(row.subtotal),
                taxRate: Number(row.taxRate),
                taxAmount: Number(row.taxAmount),
                grandTotal: Number(row.grandTotal),
                lineCount: Number(row.lineCount),
                orderedQuantity: Number(row.orderedQuantity),
                receivedQuantity: Number(row.receivedQuantity),
                damagedQuantity: Number(row.damagedQuantity),
                invoiceAmount: Number(row.invoiceAmount),
                amountPaid: Number(row.amountPaid)
            })));
        } catch (error) {
            next(error);
        }
    });

    app.get('/api/admin/purchase-orders/:id', requireRole(
        'manager', 'inventory_manager', 'storekeeper', 'purchasing_officer', 'accountant'
    ), async (req, res, next) => {
        const id = positiveId(req.params.id);
        if (!id) return fail(res, 400, 'Invalid purchase order ID.');
        try {
            const [[order]] = await db.execute(
                `SELECT po.*, s.company_name AS supplierName
                 FROM agh_purchase_orders po JOIN agh_suppliers s ON s.id = po.supplier_id
                 WHERE po.id = ?`,
                [id]
            );
            if (!order) return fail(res, 404, 'Purchase order not found.');
            const [items] = await db.execute(
                `SELECT poi.id, poi.item_id AS itemId, i.name AS itemName, i.sku,
                        poi.ordered_quantity AS orderedQuantity,
                        COALESCE(receipts.receivedQuantity, 0) AS receivedQuantity,
                        COALESCE(receipts.damagedQuantity, 0) AS damagedQuantity,
                        poi.unit_cost AS unitCost, poi.line_total AS lineTotal
                 FROM agh_purchase_order_items poi
                 JOIN agh_inventory_items i ON i.id = poi.item_id
                 LEFT JOIN (
                    SELECT purchase_order_item_id, SUM(received_quantity) AS receivedQuantity,
                           SUM(damaged_quantity) AS damagedQuantity
                    FROM agh_goods_received_items GROUP BY purchase_order_item_id
                 ) receipts ON receipts.purchase_order_item_id = poi.id
                 WHERE poi.purchase_order_id = ?
                 ORDER BY poi.id`,
                [id]
            );
            res.json({
                id: Number(order.id),
                poNumber: order.po_number,
                supplierId: Number(order.supplier_id),
                supplierName: order.supplierName,
                status: order.status,
                subtotal: Number(order.subtotal),
                taxRate: Number(order.tax_rate),
                taxAmount: Number(order.tax_amount),
                grandTotal: Number(order.grand_total),
                expectedDeliveryDate: order.expected_delivery_date,
                notes: order.notes,
                items: items.map(item => ({
                    id: Number(item.id), itemId: Number(item.itemId), itemName: item.itemName, sku: item.sku,
                    orderedQuantity: Number(item.orderedQuantity),
                    receivedQuantity: Number(item.receivedQuantity),
                    damagedQuantity: Number(item.damagedQuantity),
                    accountedQuantity: Number(item.receivedQuantity) + Number(item.damagedQuantity),
                    remainingQuantity: Number((Number(item.orderedQuantity) - Number(item.receivedQuantity) - Number(item.damagedQuantity)).toFixed(3)),
                    unitCost: Number(item.unitCost), lineTotal: Number(item.lineTotal)
                }))
            });
        } catch (error) {
            next(error);
        }
    });

    app.post('/api/admin/purchase-orders', purchasing, async (req, res, next) => {
        const supplierId = positiveId(req.body && req.body.supplierId);
        const idempotencyKey = text(req.body && req.body.idempotencyKey, 36, 36);
        const taxRateValue = req.body && req.body.taxRate !== undefined ? req.body.taxRate : 0;
        const taxRate = decimal(taxRateValue, 100, 2, true);
        const expectedDate = req.body && req.body.expectedDeliveryDate || null;
        const notes = text((req.body && req.body.notes) || '', 0, 500);
        const lines = req.body && req.body.items;
        if (!supplierId || !idempotencyKey ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey) ||
            taxRate === null || notes === null ||
            (expectedDate !== null && !validDate(expectedDate)) ||
            !Array.isArray(lines) || !lines.length || lines.length > 100) {
            return fail(res, 400, 'Provide a supplier and one or more valid purchase order lines.');
        }
        const parsedLines = [];
        const itemIds = new Set();
        for (const line of lines) {
            const itemId = positiveId(line && line.itemId);
            const quantity = decimal(line && line.quantity, 999999999, 3, false);
            const unitCost = decimal(line && line.unitCost, 999999999999, 2, false);
            if (!itemId || !quantity || unitCost === null || itemIds.has(itemId)) {
                return fail(res, 400, 'Each order line must have a unique item, positive quantity, and valid unit price.');
            }
            itemIds.add(itemId);
            parsedLines.push({ itemId, quantity, unitCost, total: money(quantity * unitCost) });
        }
        const subtotal = money(parsedLines.reduce((sum, line) => sum + line.total, 0));
        const taxAmount = money(subtotal * taxRate / 100);
        const total = money(subtotal + taxAmount);
        const fingerprint = requestFingerprint({
            supplierId, taxRate, expectedDate, notes,
            items: parsedLines.map(line => ({
                itemId: line.itemId, quantity: line.quantity, unitCost: line.unitCost
            }))
        });
        try {
            const result = await withTransaction(async connection => {
                const [previousOrders] = await connection.execute(
                    `SELECT id, po_number AS poNumber, request_hash AS requestHash,
                            subtotal, tax_amount AS taxAmount, grand_total AS grandTotal
                     FROM agh_purchase_orders WHERE idempotency_key = ?`,
                    [idempotencyKey]
                );
                if (previousOrders.length) {
                    if (previousOrders[0].requestHash !== fingerprint) {
                        const error = new Error('This idempotency key was already used for a different purchase order.');
                        error.statusCode = 409;
                        throw error;
                    }
                    return {
                        id: Number(previousOrders[0].id), poNumber: previousOrders[0].poNumber,
                        subtotal: Number(previousOrders[0].subtotal),
                        taxAmount: Number(previousOrders[0].taxAmount),
                        grandTotal: Number(previousOrders[0].grandTotal),
                        duplicate: true
                    };
                }
                const [[supplier]] = await connection.execute(
                    'SELECT id FROM agh_suppliers WHERE id = ? AND is_active = TRUE FOR UPDATE',
                    [supplierId]
                );
                if (!supplier) {
                    const error = new Error('Active supplier not found.');
                    error.statusCode = 404;
                    throw error;
                }
                for (const line of parsedLines) {
                    if (!await itemExists(connection, line.itemId)) {
                        const error = new Error('One or more inventory items are missing or inactive.');
                        error.statusCode = 400;
                        throw error;
                    }
                }
                const poNumber = `AGH-PO-${new Date().getFullYear()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
                const [insert] = await connection.execute(
                    `INSERT INTO agh_purchase_orders
                        (po_number, idempotency_key, request_hash, supplier_id, status, subtotal, tax_rate, tax_amount, grand_total,
                         expected_delivery_date, notes, created_by)
                     VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)`,
                    [poNumber, idempotencyKey, fingerprint, supplierId, formatMoney(subtotal), formatMoney(taxRate),
                        formatMoney(taxAmount), formatMoney(total), expectedDate, notes, actor(req)]
                );
                for (const line of parsedLines) {
                    await connection.execute(
                        `INSERT INTO agh_purchase_order_items
                            (purchase_order_id, item_id, ordered_quantity, unit_cost, line_total)
                         VALUES (?, ?, ?, ?, ?)`,
                        [insert.insertId, line.itemId, formatQuantity(line.quantity),
                            formatMoney(line.unitCost), formatMoney(line.total)]
                    );
                }
                await audit(connection, req, 'purchase_order_created', 'purchase_order', insert.insertId, poNumber);
                return { id: Number(insert.insertId), poNumber, subtotal, taxAmount, grandTotal: total, duplicate: false };
            });
            res.status(result.duplicate ? 200 : 201).json(result);
        } catch (error) {
            if (error.statusCode) return fail(res, error.statusCode, error.message);
            if (duplicateResponse(res, error, 'The purchase order could not be created due to a duplicate reference.')) return;
            next(error);
        }
    });

    app.post('/api/admin/purchase-orders/:id/submit', purchasing, async (req, res, next) => {
        const id = positiveId(req.params.id);
        if (!id) return fail(res, 400, 'Invalid purchase order ID.');
        try {
            await withTransaction(async connection => {
                const [[order]] = await connection.execute(
                    'SELECT status, created_by AS createdBy FROM agh_purchase_orders WHERE id = ? FOR UPDATE',
                    [id]
                );
                if (!order) {
                    const error = new Error('Purchase order not found.');
                    error.statusCode = 404;
                    throw error;
                }
                if (order.createdBy !== actor(req)) {
                    const error = new Error('Only the purchase order creator can submit it.');
                    error.statusCode = 403;
                    throw error;
                }
                if (order.status !== 'draft') {
                    const error = new Error('Only draft purchase orders can be submitted.');
                    error.statusCode = 409;
                    throw error;
                }
                await connection.execute(
                    `UPDATE agh_purchase_orders SET status = 'pending_approval' WHERE id = ?`,
                    [id]
                );
                await audit(connection, req, 'purchase_order_submitted', 'purchase_order', id, '');
            });
            res.json({ submitted: true });
        } catch (error) {
            if (error.statusCode) return fail(res, error.statusCode, error.message);
            next(error);
        }
    });

    app.post('/api/admin/purchase-orders/:id/decision', requireRole('manager', 'inventory_manager'), async (req, res, next) => {
        const id = positiveId(req.params.id);
        const decision = req.body && req.body.decision;
        const reason = text((req.body && req.body.reason) || '', 0, 300);
        if (!id || !['approved', 'rejected'].includes(decision) || reason === null ||
            (decision === 'rejected' && reason.length < 2)) {
            return fail(res, 400, 'Provide a valid approval decision and rejection reason when rejecting.');
        }
        try {
            const result = await withTransaction(async connection => {
                const [[order]] = await connection.execute(
                    `SELECT id, status, created_by FROM agh_purchase_orders WHERE id = ? FOR UPDATE`,
                    [id]
                );
                if (!order) {
                    const error = new Error('Purchase order not found.');
                    error.statusCode = 404;
                    throw error;
                }
                if (order.status !== 'pending_approval') {
                    const error = new Error('Only pending purchase orders can be approved or rejected.');
                    error.statusCode = 409;
                    throw error;
                }
                if (order.created_by === actor(req)) {
                    const error = new Error('You cannot approve or reject a purchase order you created.');
                    error.statusCode = 403;
                    throw error;
                }
                await connection.execute(
                    `UPDATE agh_purchase_orders
                     SET status = ?, approved_by = ?, rejection_reason = ?
                     WHERE id = ?`,
                    [decision, actor(req), decision === 'rejected' ? reason : '', id]
                );
                await audit(connection, req, `purchase_order_${decision}`, 'purchase_order', id, reason);
                return { status: decision };
            });
            res.json(result);
        } catch (error) {
            if (error.statusCode) return fail(res, error.statusCode, error.message);
            next(error);
        }
    });

    app.post('/api/admin/purchase-orders/:id/cancel', purchasing, async (req, res, next) => {
        const id = positiveId(req.params.id);
        if (!id) return fail(res, 400, 'Invalid purchase order ID.');
        try {
            const result = await withTransaction(async connection => {
                const [[order]] = await connection.execute(
                    `SELECT id, status, created_by FROM agh_purchase_orders WHERE id = ? FOR UPDATE`,
                    [id]
                );
                if (!order) {
                    const error = new Error('Purchase order not found.');
                    error.statusCode = 404;
                    throw error;
                }
                if (!['draft', 'pending_approval', 'approved', 'rejected'].includes(order.status)) {
                    const error = new Error('A purchase order with received goods cannot be cancelled.');
                    error.statusCode = 409;
                    throw error;
                }
                if (order.created_by !== actor(req) && req.staffUser.role !== 'manager') {
                    const error = new Error('Only the purchase order creator or a manager can cancel this order.');
                    error.statusCode = 403;
                    throw error;
                }
                await connection.execute(
                    `UPDATE agh_purchase_orders SET status = 'cancelled' WHERE id = ?`,
                    [id]
                );
                await audit(connection, req, 'purchase_order_cancelled', 'purchase_order', id, order.status);
                return { status: 'cancelled' };
            });
            res.json(result);
        } catch (error) {
            if (error.statusCode) return fail(res, error.statusCode, error.message);
            next(error);
        }
    });

    app.post('/api/admin/purchase-orders/:id/receive', stockReceiver, async (req, res, next) => {
        const orderId = positiveId(req.params.id);
        const idempotencyKey = text(req.body && req.body.idempotencyKey, 36, 36);
        const notes = text((req.body && req.body.notes) || '', 0, 500);
        const lines = req.body && req.body.items;
        if (!orderId || !idempotencyKey || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey) ||
            notes === null || !Array.isArray(lines) || !lines.length || lines.length > 100) {
            return fail(res, 400, 'Provide a valid receiving key, notes, and one or more receipt lines.');
        }
        const parsed = [];
        const seen = new Set();
        for (const line of lines) {
            const purchaseOrderItemId = positiveId(line && line.purchaseOrderItemId);
            const receivedQuantity = decimal(line && line.receivedQuantity, 999999999, 3, true);
            const damagedQuantity = decimal(line && line.damagedQuantity === undefined ? 0 : line.damagedQuantity, 999999999, 3, true);
            if (!purchaseOrderItemId || receivedQuantity === null || damagedQuantity === null ||
                receivedQuantity + damagedQuantity <= 0 || seen.has(purchaseOrderItemId)) {
                return fail(res, 400, 'Each receipt line must contain a unique order item and positive received or damaged quantity.');
            }
            seen.add(purchaseOrderItemId);
            parsed.push({ purchaseOrderItemId, receivedQuantity, damagedQuantity });
        }
        const fingerprint = requestFingerprint({
            orderId, notes, items: parsed
        });
        try {
            const result = await withTransaction(async connection => {
                const [[order]] = await connection.execute(
                    `SELECT id, supplier_id AS supplierId, status
                     FROM agh_purchase_orders WHERE id = ? FOR UPDATE`,
                    [orderId]
                );
                if (!order) {
                    const error = new Error('Purchase order not found.');
                    error.statusCode = 404;
                    throw error;
                }
                const [existing] = await connection.execute(
                    `SELECT id, purchase_order_id AS purchaseOrderId, grn_number AS grnNumber,
                            request_hash AS requestHash
                     FROM agh_goods_received_notes WHERE idempotency_key = ?`,
                    [idempotencyKey]
                );
                if (existing.length) {
                    if (Number(existing[0].purchaseOrderId) !== orderId) {
                        const error = new Error('This receiving key was already used for a different purchase order.');
                        error.statusCode = 409;
                        throw error;
                    }
                    if (existing[0].requestHash !== fingerprint) {
                        const error = new Error('This receiving key was already used for a different goods receipt.');
                        error.statusCode = 409;
                        throw error;
                    }
                    return { grnNumber: existing[0].grnNumber, duplicate: true };
                }
                if (!['approved', 'partially_received'].includes(order.status)) {
                    const error = new Error('Only approved, not-yet-complete purchase orders can be received.');
                    error.statusCode = 409;
                    throw error;
                }
                const [insert] = await connection.execute(
                    `INSERT INTO agh_goods_received_notes
                        (grn_number, idempotency_key, request_hash, purchase_order_id, received_by, notes)
                     VALUES (?, ?, ?, ?, ?, ?)`,
                    [makeReference('AGH-GRN'), idempotencyKey, fingerprint, orderId, actor(req), notes]
                );
                const grnNumber = (await connection.execute(
                    'SELECT grn_number AS grnNumber FROM agh_goods_received_notes WHERE id = ?',
                    [insert.insertId]
                ))[0][0].grnNumber;
                for (const line of parsed) {
                    const [[poItem]] = await connection.execute(
                        `SELECT id, item_id AS itemId, ordered_quantity AS orderedQuantity, unit_cost AS unitCost
                         FROM agh_purchase_order_items
                         WHERE id = ? AND purchase_order_id = ? FOR UPDATE`,
                        [line.purchaseOrderItemId, orderId]
                    );
                    if (!poItem) {
                        const error = new Error('A receiving line does not belong to this purchase order.');
                        error.statusCode = 400;
                        throw error;
                    }
                    const [[previous]] = await connection.execute(
                        `SELECT COALESCE(SUM(received_quantity + damaged_quantity), 0) AS accounted
                         FROM agh_goods_received_items WHERE purchase_order_item_id = ?`,
                        [poItem.id]
                    );
                    const accounted = Number(previous.accounted);
                    const incoming = line.receivedQuantity + line.damagedQuantity;
                    if (accounted + incoming > Number(poItem.orderedQuantity) + 0.000001) {
                        const error = new Error('Received and damaged quantities cannot exceed the remaining ordered quantity.');
                        error.statusCode = 409;
                        throw error;
                    }
                    await connection.execute(
                        `INSERT INTO agh_goods_received_items
                            (goods_received_note_id, purchase_order_item_id, item_id,
                             received_quantity, damaged_quantity, unit_cost)
                         VALUES (?, ?, ?, ?, ?, ?)`,
                        [insert.insertId, poItem.id, poItem.itemId, formatQuantity(line.receivedQuantity),
                            formatQuantity(line.damagedQuantity), formatMoney(Number(poItem.unitCost))]
                    );
                    if (line.receivedQuantity > 0) {
                        await applyStockChange(connection, req, {
                            itemId: Number(poItem.itemId),
                            delta: line.receivedQuantity,
                            unitCost: Number(poItem.unitCost),
                            type: 'purchase',
                            reason: 'goods_received',
                            referenceNumber: grnNumber,
                            description: line.damagedQuantity ? `Damaged on delivery: ${formatQuantity(line.damagedQuantity)}` : '',
                            idempotencyKey: `${idempotencyKey}-${poItem.id}`,
                            supplierId: Number(order.supplierId),
                            purchaseOrderId: orderId,
                            goodsReceivedNoteId: Number(insert.insertId)
                        });
                    }
                }
                const [[remaining]] = await connection.execute(
                    `SELECT COUNT(*) AS outstanding
                     FROM agh_purchase_order_items poi
                     LEFT JOIN (
                         SELECT purchase_order_item_id,
                                SUM(received_quantity + damaged_quantity) AS accounted
                         FROM agh_goods_received_items GROUP BY purchase_order_item_id
                     ) received ON received.purchase_order_item_id = poi.id
                     WHERE poi.purchase_order_id = ?
                       AND COALESCE(received.accounted, 0) < poi.ordered_quantity`,
                    [orderId]
                );
                const status = Number(remaining.outstanding) ? 'partially_received' : 'fully_received';
                await connection.execute(
                    'UPDATE agh_purchase_orders SET status = ? WHERE id = ?',
                    [status, orderId]
                );
                await audit(connection, req, 'goods_received', 'purchase_order', orderId, grnNumber);
                return { grnNumber, status, duplicate: false };
            });
            res.status(result.duplicate ? 200 : 201).json(result);
        } catch (error) {
            if (error.statusCode) return fail(res, error.statusCode, error.message);
            if (duplicateResponse(res, error, 'This goods receipt has already been processed.')) return;
            next(error);
        }
    });

    app.get('/api/admin/supplier-invoices', requireRole('manager', 'accountant'), async (req, res, next) => {
        const supplierId = req.query.supplierId ? positiveId(req.query.supplierId) : null;
        const status = req.query.status || '';
        if ((req.query.supplierId && !supplierId) ||
            !['', 'unpaid', 'partially_paid', 'fully_paid'].includes(status)) {
            return fail(res, 400, 'Invalid supplier invoice filters.');
        }
        try {
            const [rows] = await db.execute(
                `SELECT i.id, i.supplier_id AS supplierId, s.company_name AS supplierName,
                        i.purchase_order_id AS purchaseOrderId, po.po_number AS poNumber,
                        i.invoice_number AS invoiceNumber, i.invoice_amount AS invoiceAmount,
                        COALESCE(paid.amountPaid, 0) AS amountPaid,
                        i.invoice_amount - COALESCE(paid.amountPaid, 0) AS remainingBalance,
                        CASE WHEN COALESCE(paid.amountPaid, 0) = 0 THEN 'unpaid'
                             WHEN COALESCE(paid.amountPaid, 0) < i.invoice_amount THEN 'partially_paid'
                             ELSE 'fully_paid' END AS paymentStatus,
                        i.invoice_date AS invoiceDate, i.due_date AS dueDate, i.notes
                 FROM agh_supplier_invoices i
                 JOIN agh_suppliers s ON s.id = i.supplier_id
                 LEFT JOIN agh_purchase_orders po ON po.id = i.purchase_order_id
                 LEFT JOIN (
                    SELECT invoice_id, SUM(amount) AS amountPaid
                    FROM agh_supplier_payments GROUP BY invoice_id
                 ) paid ON paid.invoice_id = i.id
                 WHERE (? IS NULL OR i.supplier_id = ?)
                   AND (? = '' OR
                        CASE WHEN COALESCE(paid.amountPaid, 0) = 0 THEN 'unpaid'
                             WHEN COALESCE(paid.amountPaid, 0) < i.invoice_amount THEN 'partially_paid'
                             ELSE 'fully_paid' END = ?)
                 ORDER BY i.invoice_date DESC, i.id DESC LIMIT 200`,
                [supplierId, supplierId, status, status]
            );
            res.json(rows.map(row => ({
                ...row,
                id: Number(row.id),
                supplierId: Number(row.supplierId),
                purchaseOrderId: row.purchaseOrderId === null ? null : Number(row.purchaseOrderId),
                invoiceAmount: Number(row.invoiceAmount),
                amountPaid: Number(row.amountPaid),
                remainingBalance: Number(row.remainingBalance)
            })));
        } catch (error) {
            next(error);
        }
    });

    app.get('/api/admin/supplier-invoices/:id/payments', requireRole('manager', 'accountant'), async (req, res, next) => {
        const invoiceId = positiveId(req.params.id);
        if (!invoiceId) return fail(res, 400, 'Invalid supplier invoice ID.');
        try {
            const [[invoice]] = await db.execute(
                `SELECT i.id, i.invoice_number AS invoiceNumber, s.company_name AS supplierName
                 FROM agh_supplier_invoices i
                 JOIN agh_suppliers s ON s.id = i.supplier_id
                 WHERE i.id = ?`,
                [invoiceId]
            );
            if (!invoice) return fail(res, 404, 'Supplier invoice not found.');
            const [payments] = await db.execute(
                `SELECT id, amount, payment_date AS paymentDate, payment_method AS paymentMethod,
                        reference_number AS referenceNumber, notes, recorded_by AS recordedBy,
                        DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS recordedAt
                 FROM agh_supplier_payments WHERE invoice_id = ?
                 ORDER BY payment_date DESC, id DESC`,
                [invoiceId]
            );
            res.json({
                invoice: { id: Number(invoice.id), invoiceNumber: invoice.invoiceNumber, supplierName: invoice.supplierName },
                payments: payments.map(payment => ({ ...payment, id: Number(payment.id), amount: Number(payment.amount) }))
            });
        } catch (error) {
            next(error);
        }
    });

    app.post('/api/admin/supplier-invoices', requireRole('manager', 'accountant'), async (req, res, next) => {
        const supplierId = positiveId(req.body && req.body.supplierId);
        const purchaseOrderId = req.body && req.body.purchaseOrderId ? positiveId(req.body.purchaseOrderId) : null;
        const invoiceNumber = text(req.body && req.body.invoiceNumber, 1, 80);
        const amount = decimal(req.body && req.body.invoiceAmount, 99999999999999, 2, false);
        const invoiceDate = req.body && req.body.invoiceDate;
        const dueDate = req.body && req.body.dueDate || null;
        const notes = text((req.body && req.body.notes) || '', 0, 500);
        if (!supplierId || (req.body.purchaseOrderId && !purchaseOrderId) ||
            !invoiceNumber || amount === null || !validDate(invoiceDate) ||
            (dueDate && !validDate(dueDate)) || notes === null) {
            return fail(res, 400, 'Provide a supplier, invoice number, positive amount, and valid invoice dates.');
        }
        try {
            const result = await withTransaction(async connection => {
                const [suppliers] = await connection.execute(
                    'SELECT id FROM agh_suppliers WHERE id = ? FOR UPDATE',
                    [supplierId]
                );
                if (!suppliers.length) {
                    const error = new Error('Supplier not found.');
                    error.statusCode = 404;
                    throw error;
                }
                if (purchaseOrderId) {
                    const [orders] = await connection.execute(
                        'SELECT id FROM agh_purchase_orders WHERE id = ? AND supplier_id = ? FOR UPDATE',
                        [purchaseOrderId, supplierId]
                    );
                    if (!orders.length) {
                        const error = new Error('The selected purchase order does not belong to this supplier.');
                        error.statusCode = 400;
                        throw error;
                    }
                }
                const [insert] = await connection.execute(
                    `INSERT INTO agh_supplier_invoices
                        (supplier_id, purchase_order_id, invoice_number, invoice_amount,
                         invoice_date, due_date, notes, recorded_by)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                    [supplierId, purchaseOrderId, invoiceNumber, formatMoney(amount), invoiceDate, dueDate, notes, actor(req)]
                );
                await audit(connection, req, 'supplier_invoice_created', 'supplier_invoice', insert.insertId, invoiceNumber);
                return Number(insert.insertId);
            });
            res.status(201).json({ id: result, paymentStatus: 'unpaid', remainingBalance: amount });
        } catch (error) {
            if (error.statusCode) return fail(res, error.statusCode, error.message);
            if (duplicateResponse(res, error, 'That invoice number is already recorded for this supplier.')) return;
            next(error);
        }
    });

    app.post('/api/admin/supplier-invoices/:id/payments', requireRole('manager', 'accountant'), async (req, res, next) => {
        const invoiceId = positiveId(req.params.id);
        const idempotencyKey = text(req.body && req.body.idempotencyKey, 36, 36);
        const amount = decimal(req.body && req.body.amount, 99999999999999, 2, false);
        const paymentDate = req.body && req.body.paymentDate;
        const method = req.body && req.body.paymentMethod;
        const referenceNumber = text((req.body && req.body.referenceNumber) || '', 0, 80);
        const notes = text((req.body && req.body.notes) || '', 0, 300);
        if (!invoiceId || !idempotencyKey ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey) ||
            amount === null || !validDate(paymentDate) ||
            !paymentMethods.includes(method) || referenceNumber === null || notes === null) {
            return fail(res, 400, 'Provide a positive payment amount, valid date, and payment method.');
        }
        const fingerprint = requestFingerprint({ invoiceId, amount, paymentDate, method, referenceNumber, notes });
        try {
            const result = await withTransaction(async connection => {
                const [[invoice]] = await connection.execute(
                    `SELECT id, invoice_amount AS invoiceAmount
                     FROM agh_supplier_invoices WHERE id = ? FOR UPDATE`,
                    [invoiceId]
                );
                if (!invoice) {
                    const error = new Error('Supplier invoice not found.');
                    error.statusCode = 404;
                    throw error;
                }
                const [previousPayments] = await connection.execute(
                    `SELECT id, request_hash AS requestHash
                     FROM agh_supplier_payments WHERE idempotency_key = ?`,
                    [idempotencyKey]
                );
                if (previousPayments.length) {
                    if (previousPayments[0].requestHash !== fingerprint) {
                        const error = new Error('This idempotency key was already used for a different payment.');
                        error.statusCode = 409;
                        throw error;
                    }
                    const [[paidTotal]] = await connection.execute(
                        'SELECT COALESCE(SUM(amount), 0) AS amountPaid FROM agh_supplier_payments WHERE invoice_id = ?',
                        [invoiceId]
                    );
                    const remainingBalance = money(Number(invoice.invoiceAmount) - Number(paidTotal.amountPaid));
                    return {
                        paymentId: Number(previousPayments[0].id),
                        amountPaid: Number(paidTotal.amountPaid),
                        remainingBalance,
                        paymentStatus: remainingBalance === 0 ? 'fully_paid' : 'partially_paid',
                        duplicate: true
                    };
                }
                const [[paid]] = await connection.execute(
                    'SELECT COALESCE(SUM(amount), 0) AS amountPaid FROM agh_supplier_payments WHERE invoice_id = ?',
                    [invoiceId]
                );
                const balance = money(Number(invoice.invoiceAmount) - Number(paid.amountPaid));
                if (amount > balance) {
                    const error = new Error('Payment cannot exceed the outstanding invoice balance.');
                    error.statusCode = 409;
                    throw error;
                }
                const [payment] = await connection.execute(
                    `INSERT INTO agh_supplier_payments
                        (idempotency_key, request_hash, invoice_id, amount, payment_date,
                         payment_method, reference_number, notes, recorded_by)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [idempotencyKey, fingerprint, invoiceId, formatMoney(amount), paymentDate,
                        method, referenceNumber, notes, actor(req)]
                );
                const remainingBalance = money(balance - amount);
                await audit(connection, req, 'supplier_payment_recorded', 'supplier_invoice', invoiceId,
                    `${formatMoney(amount)} ${method}; balance ${formatMoney(remainingBalance)}`);
                return {
                    paymentId: Number(payment.insertId),
                    amountPaid: money(Number(paid.amountPaid) + amount),
                    remainingBalance,
                    paymentStatus: remainingBalance === 0 ? 'fully_paid' : 'partially_paid',
                    duplicate: false
                };
            });
            res.status(result.duplicate ? 200 : 201).json(result);
        } catch (error) {
            if (error.statusCode) return fail(res, error.statusCode, error.message);
            next(error);
        }
    });

    async function getReportRows(type, range) {
        if (type === 'stock') {
            return db.execute(
                `SELECT i.sku, i.name, c.name AS category, i.quantity, i.unit_of_measure AS unit,
                        i.minimum_stock AS minimumStock, i.maximum_stock AS maximumStock,
                        i.unit_cost AS unitCost, i.quantity * i.unit_cost AS valuation,
                        CASE WHEN i.quantity = 0 THEN 'out_of_stock'
                             WHEN i.quantity <= i.minimum_stock THEN 'low_stock'
                             WHEN i.maximum_stock IS NOT NULL AND i.quantity > i.maximum_stock THEN 'overstock'
                             ELSE 'normal' END AS stockStatus
                 FROM agh_inventory_items i
                 JOIN agh_inventory_categories c ON c.id = i.category_id
                 WHERE i.is_active = TRUE ORDER BY c.name, i.name`
            );
        }
        if (type === 'consumption') {
            return db.execute(
                `SELECT t.department, i.sku, i.name AS item,
                        SUM(-t.quantity_change) AS quantityConsumed,
                        COUNT(*) AS issueCount
                 FROM agh_inventory_transactions t
                 JOIN agh_inventory_items i ON i.id = t.item_id
                 WHERE t.transaction_type = 'issue'
                   AND t.quantity_change < 0
                   AND t.created_at >= CONCAT(?, ' 00:00:00')
                   AND t.created_at < DATE_ADD(?, INTERVAL 1 DAY)
                 GROUP BY t.department, i.id ORDER BY t.department, i.name`,
                [range.from, range.to]
            );
        }
        if (type === 'movement') {
            return db.execute(
                `SELECT t.id, i.sku, i.name AS item, t.transaction_type AS transactionType,
                        t.quantity_before AS quantityBefore, t.quantity_change AS quantityChange,
                        t.quantity_after AS quantityAfter, t.department, t.reason,
                        t.reference_number AS referenceNumber, t.actor_username AS staff,
                        DATE_FORMAT(t.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
                 FROM agh_inventory_transactions t
                 JOIN agh_inventory_items i ON i.id = t.item_id
                 WHERE t.created_at >= CONCAT(?, ' 00:00:00')
                   AND t.created_at < DATE_ADD(?, INTERVAL 1 DAY)
                 ORDER BY t.id DESC LIMIT 5000`,
                [range.from, range.to]
            );
        }
        if (type === 'damaged') {
            return db.execute(
                `SELECT 'damaged_delivery' AS eventType, grn.grn_number AS referenceNumber,
                        s.company_name AS supplier, i.sku, i.name AS item,
                        gri.damaged_quantity AS quantity, gri.unit_cost AS unitCost,
                        gri.damaged_quantity * gri.unit_cost AS value,
                        'Supplier delivery' AS department, grn.received_by AS staff,
                        DATE_FORMAT(grn.received_at, '%Y-%m-%d %H:%i:%s') AS occurredAt
                 FROM agh_goods_received_items gri
                 JOIN agh_goods_received_notes grn ON grn.id = gri.goods_received_note_id
                 JOIN agh_purchase_orders po ON po.id = grn.purchase_order_id
                 JOIN agh_suppliers s ON s.id = po.supplier_id
                 JOIN agh_inventory_items i ON i.id = gri.item_id
                 WHERE grn.received_at >= CONCAT(?, ' 00:00:00')
                   AND grn.received_at < DATE_ADD(?, INTERVAL 1 DAY)
                   AND gri.damaged_quantity > 0
                 UNION ALL
                 SELECT t.transaction_type AS eventType, t.reference_number AS referenceNumber,
                        '' AS supplier, i.sku, i.name AS item, -t.quantity_change AS quantity,
                        t.unit_cost AS unitCost, t.total_cost AS value, t.department,
                        t.actor_username AS staff,
                        DATE_FORMAT(t.created_at, '%Y-%m-%d %H:%i:%s') AS occurredAt
                 FROM agh_inventory_transactions t
                 JOIN agh_inventory_items i ON i.id = t.item_id
                 WHERE t.transaction_type IN ('damaged', 'expired')
                   AND t.created_at >= CONCAT(?, ' 00:00:00')
                   AND t.created_at < DATE_ADD(?, INTERVAL 1 DAY)
                 ORDER BY occurredAt DESC LIMIT 5000`,
                [range.from, range.to, range.from, range.to]
            );
        }
        return null;
    }

    app.get('/api/admin/inventory/reports', reportAccess, async (req, res, next) => {
        const type = req.query.type || 'stock';
        const range = validDateRange(req.query);
        if (!['stock', 'movement', 'consumption', 'damaged'].includes(type) || !range) {
            return fail(res, 400, 'Choose a supported report and valid date range.');
        }
        try {
            const reportRange = {
                from: range.from || new Date().toISOString().slice(0, 10),
                to: range.to || new Date().toISOString().slice(0, 10)
            };
            const result = await getReportRows(type, reportRange);
            const rows = result && result[0] ? result[0] : [];
            res.json({ type, from: reportRange.from, to: reportRange.to, rows });
        } catch (error) {
            next(error);
        }
    });

    app.get('/api/admin/inventory/reports/export', reportAccess, async (req, res, next) => {
        const type = req.query.type || 'stock';
        const range = validDateRange(req.query);
        if (!['stock', 'movement', 'consumption', 'damaged'].includes(type) || !range) {
            return fail(res, 400, 'Choose a supported report and valid date range.');
        }
        try {
            const reportRange = {
                from: range.from || new Date().toISOString().slice(0, 10),
                to: range.to || new Date().toISOString().slice(0, 10)
            };
            const result = await getReportRows(type, reportRange);
            const rows = result && result[0] ? result[0] : [];
            const columns = rows.length ? Object.keys(rows[0]) : [];
            const csvCell = value => {
                const safeValue = String(value === null || value === undefined ? '' : value)
                    .replace(/^[=+\-@]/, "'$&");
                return `"${safeValue.replace(/"/g, '""')}"`;
            };
            const csv = [
                columns.map(csvCell).join(','),
                ...rows.map(row => columns.map(column => csvCell(row[column])).join(','))
            ].join('\r\n');
            res.set({
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': `attachment; filename="inventory-${type}-${reportRange.from}-${reportRange.to}.csv"`
            });
            res.send(csv);
        } catch (error) {
            next(error);
        }
    });

}

module.exports = { registerInventoryRoutes };
