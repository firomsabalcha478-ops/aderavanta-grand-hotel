# PRODUCTION DATABASE MIGRATION PLAN
**Project:** Aderavanta Grand Hotel Management System  
**Target Database:** `hotel_reservation` (Production — **UNTOUCHED UNTIL EXPLICIT APPROVAL**)  
**Reference Development Schema:** `hotel_reservation_dev` (`40` tables, `13` migrations, `54` foreign keys, `149` indexes)

---

## 1. Schema Delta Summary (`hotel_reservation` vs `hotel_reservation_dev`)

| Metric | Production (`hotel_reservation`) | Development (`hotel_reservation_dev`) | Delta Requiring Migration |
| --- | --- | --- | --- |
| **Applied Migrations (`agh_schema_migrations`)** | `3` (`20261203_000`–`20261203_002`) | `13` (`20261203_000`–`20261231_012`) | **`10` pending additive migrations (`003`–`012`)** |
| **Tables** | `24` (`CHECK TABLE` `24/24 OK`) | `40` (`CHECK TABLE` `40/40 OK`) | **`16` new tables** |
| **Foreign Keys** | `28` | `54` | **`26` new foreign-key constraints** |
| **Indexes** | `75` | `149` | **`74` new indexes (`10` on existing tables + `64` on new tables)** |

### 1.1 Pending Migrations to Apply (`003`–`012`) — *Not Applied to Production Yet*
1. `20261204_003_inventory_procurement` — Creates inventory, supplier, purchase order, goods receipt, invoice, and supplier payment tables.
2. `20261204_004_restaurant_menu_management` — Adds `agh_menu_categories`, `is_available`/`is_demo`/`demo_key`, and upgrades `agh_menu_items.price` (`int(10) unsigned` → `decimal(12,2) unsigned`), `agh_restaurant_orders.total_price` (`bigint(20) unsigned` → `decimal(22,2) unsigned`), and `agh_restaurant_order_items.unit_price` (`int(10) unsigned` → `decimal(12,2) unsigned`).
3. `20261204_005_restaurant_order_special_instructions` — Adds nullable `agh_restaurant_orders.special_instructions VARCHAR(500)`.
4. `20261204_006_customer_feedback_reviews` — Adds `customer_id`, `booking_id`, `cleanliness_rating`, `service_rating`, `food_rating`, `admin_response`, `responded_at`, unique booking review constraint `uq_agh_reviews_booking`, and customer/FK indexes to `agh_reviews`.
5. `20261206_007_phase8_integration` — Creates `agh_notifications` (`fk_agh_notifications_customer`), links `agh_restaurant_orders.booking_id` (`fk_agh_orders_booking`), and adds `income_category`/`income_title` to `agh_payments`.
6. `20261206_008_phase8_operations` — Creates `agh_room_inspections` & `agh_room_status_history` and adds `checked_in_at`, `checked_in_by`, `checked_out_at`, `checked_out_by` to `agh_bookings` plus `ix_agh_bookings_dates_status`.
7. `20261206_009_phase8_finance_integration` — Adds `idempotency_key`/`request_hash` and unique constraints (`uq_agh_payments_idempotency`, `uq_agh_expenses_idempotency`) to `agh_payments` and `agh_expenses`.
8. `20261206_010_phase8_notifications_feedback` — Adds `read_by` + `ix_agh_notif_ref` to `agh_notifications` and `moderated_by`/`moderated_at` to `agh_reviews`.
9. `20261215_011_phase53_inventory_dept_expense` — Adds optional department scoping on `agh_inventory_categories` and expense linkage (`fk_agh_po_expense`) on `agh_purchase_orders`.
10. `20261231_012_persistent_sessions` — Adds MySQL-backed persistent session table `agh_sessions` (SHA-256 `token_hash` `PRIMARY KEY`, `session_scope`, `subject_id`, `payload_json`, `expires_at_ms`, `last_activity_ms`, indexes `ix_agh_sessions_scope_subject` and `ix_agh_sessions_expires`) for admin and customer sessions across restarts.

### 1.2 All 16 Tables Created by Migrations `003`–`012`
- Inventory & Procurement (`11`): `agh_inventory_categories`, `agh_inventory_items`, `agh_inventory_transactions`, `agh_inventory_alerts`, `agh_suppliers`, `agh_purchase_orders`, `agh_purchase_order_items`, `agh_goods_received_notes`, `agh_goods_received_items`, `agh_supplier_invoices`, `agh_supplier_payments`
- Menu (`1`): `agh_menu_categories`
- Notifications (`1`): `agh_notifications`
- Room Operations (`2`): `agh_room_inspections`, `agh_room_status_history`
- Sessions (`1`): `agh_sessions`

### 1.3 New Columns on Existing Tables (`24` Columns) & Type Upgrades (`3` Columns)
- `agh_bookings`: `checked_in_at`, `checked_in_by`, `checked_out_at`, `checked_out_by` + `ix_agh_bookings_dates_status`
- `agh_expenses`: `idempotency_key`, `request_hash` + `uq_agh_expenses_idempotency`
- `agh_menu_items`: `is_available`, `is_demo`, `demo_key` + `uq_agh_menu_demo_key`, `ix_agh_menu_category`, and `price` → `decimal(12,2) unsigned`
- `agh_payments`: `income_category`, `income_title`, `idempotency_key`, `request_hash` + `uq_agh_payments_idempotency`, `ix_agh_payments_income_category`
- `agh_restaurant_orders`: `special_instructions`, `booking_id` + `ix_agh_orders_booking` + `fk_agh_orders_booking`, and `total_price` → `decimal(22,2) unsigned`
- `agh_restaurant_order_items`: `ix_agh_order_item_menu`, and `unit_price` → `decimal(12,2) unsigned`
- `agh_reviews`: `customer_id`, `booking_id`, `cleanliness_rating`, `service_rating`, `food_rating`, `admin_response`, `responded_at`, `moderated_by`, `moderated_at` + `uq_agh_reviews_booking`, `ix_agh_reviews_customer_created`, `fk_agh_reviews_booking`, `fk_agh_reviews_customer`

---

## 2. Pre-Migration Backup & Recovery Verification Procedure

1. **Take a UTF-8 consistent snapshot (`--result-file=`)** outside the repository:
   - **Windows PowerShell:**
     ```powershell
     mysqldump --single-transaction --routines --triggers --hex-blob -h $env:DB_HOST -u $env:DB_USER -p "--result-file=C:\secure-backups\agh-prod-pre-p14.sql" hotel_reservation
     Get-FileHash C:\secure-backups\agh-prod-pre-p14.sql -Algorithm SHA256
     ```
   - **Linux:**
     ```bash
     mysqldump --single-transaction --routines --triggers --hex-blob -h "$DB_HOST" -u "$DB_USER" -p"$DB_PASSWORD" --result-file="/var/backups/agh/agh-prod-pre-p14.sql" hotel_reservation
     sha256sum /var/backups/agh/agh-prod-pre-p14.sql
     ```
2. **Test restore into an isolated schema (`hotel_reservation_restore_test`)** and verify `SHOW TABLES` and `CHECK TABLE` pass before running migrations against production.

---

## 3. Safe Execution Sequence (Hold Until Explicit Launch Approval)

1. Confirm maintenance window and block public ingress via reverse proxy.
2. Verify `.env` / platform secret store passes `node scripts/production-preflight.js --strict-prod` (`DB_NAME=hotel_reservation`, `NODE_ENV=production`, `DB_SSL=true`, `DEMO_DATA_MODE=false`).
3. Ensure DB migration credentials have temporary `CREATE, ALTER, INDEX, REFERENCES` permissions on `hotel_reservation.*`.
4. Start the Node server once (`NODE_ENV=production node server.js`) so `server.js` runs idempotent startup migrations `20261204_003`–`20261231_012` (remember to grant `CREATE, ALTER, INDEX, REFERENCES` for migration step only).
5. Verify post-migration state:
   - `agh_schema_migrations` contains `13` rows (`20261203_000` through `20261231_012`).
   - `SHOW TABLES` returns `40` tables (including `agh_sessions`).
   - `CHECK TABLE` passes `OK` on all `40` tables (`54` foreign keys, `149` indexes).
6. Switch runtime DB user to least-privilege `agh_prod_app` (`SELECT, INSERT, UPDATE, DELETE`) once migrations are verified.
7. Execute [PRODUCTION_ROLLBACK_PLAN.md](./PRODUCTION_ROLLBACK_PLAN.md) immediately if any migration error occurs.
