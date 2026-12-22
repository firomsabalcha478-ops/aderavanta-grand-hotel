# Phase 6 — Inventory and Procurement

Phase 6 is integrated with the existing `/admin` dashboard, Express API, staff sessions, MySQL database, and `agh_audit_logs`. It does not create sample records and does not change customer/Chapa payments.

## Database deployment and rollback

The versioned migration `20261204_003_inventory_procurement` is registered in `server.js` and is applied by the existing startup migration runner. It creates 11 additive tables with InnoDB foreign keys and indexes:

- `agh_inventory_categories`, `agh_inventory_items`, `agh_inventory_transactions`, `agh_inventory_alerts`
- `agh_suppliers`, `agh_purchase_orders`, `agh_purchase_order_items`
- `agh_goods_received_notes`, `agh_goods_received_items`
- `agh_supplier_invoices`, `agh_supplier_payments`

Before deploying, verify the host, database name, existing migration ledger and table metadata using the approved DBA procedure. Back up the target database and verify the backup can be restored. Do not start the app against an unverified production target for inspection: app startup applies pending migrations automatically.

The migration runner has no automatic `down` operation. Rolling back application code can leave these additive tables in place without affecting existing hotel modules. Do not drop Phase 6 tables if they contain operational data. If a database rollback is required, first stop writes, export/verify the Phase 6 data, and obtain DBA approval. Only an empty or separately restored test database is appropriate for schema removal; tables must be removed in reverse foreign-key order: supplier payments, supplier invoices, inventory alerts/transactions, goods-received items/notes, purchase-order items/orders, inventory items/categories, and suppliers.

## Staff roles

All Phase 6 APIs require the existing staff session. Access is enforced by backend middleware; dashboard tab visibility is only a usability layer.

| Existing/new role | Phase 6 access |
| --- | --- |
| `manager` | Full inventory, supplier, purchase, approval, receiving, invoice/payment, audit, and report access. Cannot approve/reject an order they created. |
| `inventory_manager` | Manage categories/items and stock, acknowledge alerts, review reports and procurement records, and approve/reject orders they did not create. |
| `storekeeper` | View stock/history/suppliers/orders, receive approved orders, acknowledge alerts, and record authorized stock issues. |
| `purchasing_officer` | Manage suppliers, draft/submit/cancel their own purchase orders, and review procurement history. Cannot approve orders or receive goods. |
| `accountant` | Review suppliers/orders, create supplier invoices, record supplier payments, and view inventory/purchase reports. |
| `kitchen`, `housekeeping`, `maintenance` | View inventory and history; record stock issues only for their own department. |
| `reception` | No Phase 6 access. |

Create these staff accounts from **Staff accounts** in `/admin`. The configured environment manager remains a `manager`; no new authentication system is introduced.

## Inventory workflow

1. An inventory manager or manager creates categories and item details. SKU is unique. Item creation starts at zero quantity; stock is never editable in the item form.
2. Record opening stock, an authorized manual stock-in, or an approved return through **Stock in**. Actual purchase receipts enter stock only through goods receiving.
3. Use **Stock out** for department issues or authorized write-offs. Department staff are bound server-side to their department. Stock cannot fall below zero.
4. Every movement locks the item row, updates quantity, writes an immutable before/change/after transaction and audit log, and synchronizes low/out/overstock alerts in one transaction. Replayed stock-in/out requests use a unique idempotency key.
5. Use dashboard date filters, search/category/status filters, paged item lists, movement filters, acknowledgement controls, reports, CSV export, and print view.

## Procurement workflow

1. Purchasing staff register a supplier and create a draft order with one or more distinct inventory item lines, quantities, prices, optional tax, expected delivery date, and notes. Totals are recalculated server-side.
2. The creator submits the draft for approval. A manager or inventory manager other than the creator approves or rejects it; rejection requires a reason. Eligible unreceived orders can be cancelled by their creator or a manager.
3. A storekeeper or manager selects an approved order and records accepted and damaged quantities. Partial deliveries are supported. Each receipt has a unique idempotency key/GRN; only accepted quantities increase inventory, in the same transaction that persists the GRN and movement history.
4. An accountant or manager records a supplier invoice. It is unpaid until a separate supplier payment is recorded. Multiple payments are allowed, payment cannot exceed the remaining invoice balance, and the payment ledger remains separate from customer payment processing.

## API reference

All routes below are under `/api/admin` and require staff authentication. Endpoints also enforce the role groups in the table above. JSON bodies are validated server-side; SQL values are parameterized.

| Method and path | Purpose |
| --- | --- |
| `GET /inventory/dashboard?from=&to=` | Live item/category/quantity/value totals, alerts, monthly movement, recent transactions and purchases. |
| `GET /inventory/categories?search=` | Find categories and active-item counts. |
| `POST /inventory/categories`, `PUT /inventory/categories/:id`, `DELETE /inventory/categories/:id` | Manage categories; active items prevent category deletion. Categories with historical inactive items are archived. |
| `GET /inventory/items?search=&categoryId=&status=&page=&limit=` | Search and page inventory records. |
| `POST /inventory/items`, `PUT /inventory/items/:id` | Create or update item metadata and active status; quantity is not accepted. |
| `POST /inventory/stock-in`, `POST /inventory/stock-out` | Record stock movements with a UUID idempotency key. |
| `GET /inventory/alerts`, `PATCH /inventory/alerts/:id/acknowledge` | Review/acknowledge active alerts. |
| `GET /inventory/stock-history?...` | Filter immutable movements by item, category, type, department, staff, and dates. |
| `GET /suppliers?search=&active=` | Search suppliers. |
| `POST /suppliers`, `PUT /suppliers/:id` | Register/update supplier profiles; company name and non-empty TIN are unique. |
| `GET /suppliers/:id/purchases` | Supplier order and invoice history. |
| `GET /purchase-orders?...`, `GET /purchase-orders/:id` | Purchase order history and line/receiving details. |
| `POST /purchase-orders` | Create a server-priced, tax-calculated draft from multiple lines; send a UUID `idempotencyKey`. |
| `POST /purchase-orders/:id/submit` | Submit a creator-owned draft for approval. |
| `POST /purchase-orders/:id/decision` | Approve/reject a pending request, with separation of duties. |
| `POST /purchase-orders/:id/cancel` | Cancel an eligible unreceived order. |
| `POST /purchase-orders/:id/receive` | Record an idempotent partial/full GRN and stock movements; send a UUID `idempotencyKey`. |
| `GET /supplier-invoices?status=&supplierId=` | Review invoices and derived unpaid/partial/paid balances. |
| `POST /supplier-invoices` | Record an unpaid supplier invoice. |
| `GET /supplier-invoices/:id/payments` | Review the immutable supplier payment ledger. |
| `POST /supplier-invoices/:id/payments` | Record a payment against the remaining invoice balance; send a UUID `idempotencyKey`. |
| `GET /inventory/reports?type=&from=&to=` | Current stock/valuation, movement, department consumption, or damaged/expired goods. |
| `GET /inventory/reports/export?type=&from=&to=` | Download a formula-safe CSV report. |

## Testing

- `npm test` runs the mocked API/unit suite, including migration shape, auth/RBAC, invalid input, negative-stock prevention, idempotent stock movements and purchase orders, server-calculated order totals, partial/full supplier payments, overpayment rejection, and existing regression tests.
- `npm run test:integration` requires a dedicated, disposable MySQL test database. It may create and mutate records; never point it at production. Phase 6 live-MySQL workflow coverage should be run after configuring that isolated target.
- Before a production migration, verify a tested backup/restore and run the integration checks against a staging database with the same MySQL version and SQL mode.
