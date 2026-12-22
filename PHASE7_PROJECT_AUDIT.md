# Phase 7 — Complete Project Audit
**Project:** Aderavanta Grand Hotel Management and Reservation System  
**Location:** `C:\Users\USER\Desktop\grand`  
**Audit Date:** 2026-12-06  

---

## 1. Architecture & Inventory Summary

### 1.1 Technology Stack
- **Runtime & Backend:** Node.js (v24.22.1), Express `^5.3.0`, `mysql2/promise` `^3.26.0`, `dotenv` `^18.0.10`.
- **Database:** Local XAMPP MariaDB 10.4.32 (`C:\xampp\mysql\bin\mysqld.exe`, InnoDB tables with `utf8mb4`).
- **Frontend:** Vanilla HTML5, CSS3 (`style.css`, 3218 lines), and modular browser JS (`index.js`, `account.js`, `reviews.js`, `admin-login.js`, `admin.js`) served directly by Express.
- **Testing:** Node built-in test runner (`node --test`):
  - Unit/mocked API suite: `server.test.js`, `scripts/seed-demo-rooms.test.js`, `scripts/seed-demo-menu.test.js` (`82/82` passing).
  - Live MySQL integration suite: `mysql.integration.test.js` (currently blocked from running until local MariaDB starts).
- **Dependencies Security:** `npm audit --json` reports `0` known vulnerabilities across 75 packages (`74` prod, `2` peer).

### 1.2 File Inventory
- **Backend:** `server.js` (6467 lines), `inventory.js` (1819 lines), `inventory-schema.js` (209 lines).
- **Frontend:** `index.html` (1318 lines), `index.js` (1685 lines), `account.html` (119 lines), `account.js` (509 lines), `reviews.html` (138 lines), `reviews.js` (215 lines), `admin-login.html` (33 lines), `admin-login.js` (35 lines), `admin.html` (803 lines), `admin.js` (3247 lines), `style.css` (3218 lines).
- **Scripts & Guides:** `scripts/chapa-sandbox-check.js`, `scripts/demo-menu-catalog.js`, `scripts/seed-demo-menu.js`, `scripts/seed-demo-rooms.js`, `SETUP.md`, `PHASE6_GUIDE.md`, `SANDBOX_TESTING.md`.

---

## 2. Database & Environment Findings (Critical)

| Finding | Severity | Details |
| --- | --- | --- |
| **Local MariaDB cannot start (`mysql.db` crashed)** | **CRITICAL** | Starting `C:\xampp\mysql\bin\mysqld.exe` fails immediately with `Table '.\mysql\db' is marked as crashed and last (automatic?) repair failed` (`C:\xampp\mysql\data\mysql_error.log`). Because MariaDB refuses to boot, `npm run test:integration` and live DB inspection cannot run until `C:\xampp\mysql\data` is backed up and the Aria privilege table (`mysql\db.MAI`) is repaired or restored. |
| **Schema divergence between `hotel_reservation` and `hotel_reservation_dev`** | **HIGH** | Inspecting `C:\xampp\mysql\data\` shows `hotel_reservation_dev` has all 34 tables (including Phase 6 inventory/procurement tables and `agh_menu_categories`), whereas `hotel_reservation` only has 22 tables (missing `agh_menu_categories` and the 11 Phase 6 `agh_suppliers` / `agh_inventory_*` / `agh_purchase_orders*` / `agh_goods_received_*` / `agh_supplier_*` tables). Starting the app against `hotel_reservation` will auto-run pending migrations—a verified backup must be taken first. |
| **`.env` incomplete for startup** | **HIGH** | `.env` sets `DB_HOST=localhost`, `DB_USER`, `DB_NAME=hotel_reservation`, with `NODE_ENV`, `DB_PASSWORD`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `CHAPA_SECRET_KEY`, and `CHAPA_WEBHOOK_SECRET` unset. `assertDatabaseConfiguration()` fails closed unless `NODE_ENV` (`development` or `production`) and `DB_PASSWORD` are set. |
| **Uncommitted Phase 5/6 changes in Git** | **MEDIUM** | `git status` shows 13 modified tracked files and 12 untracked files since baseline commit `73014c6`. |

---

## 3. Implemented Modules Audit (Phases 1–6)

### 3.1 Customer Website (`index.html`, `index.js`, `reviews.html`, `reviews.js`, `account.html`, `account.js`)
- **Implemented & Working:**
  - Hotel overview, 4 floor cards, 7 room type cards with live DB rates (`/api/booking-rooms`) and date-range availability (`/api/booking-availability`), room search & category filters, gallery lightbox, WhatsApp booking inquiry builder, contact cards, and Google Maps embed.
  - Booking submission (`POST /api/bookings`) with server-side rate calculation, guest capacity verification, `FOR UPDATE` transactional locking, and `AGH-*` reference generation.
  - Guest booking status lookup (`POST /api/bookings/status`) and cancellation request submission (`POST /api/bookings/cancellation-requests`) gated by phone normalization.
  - Restaurant menu (`/api/food`, `/api/drinks`, `/api/menu/categories`), cart management (20-item limit per item), dine-in/takeaway/room-service order placement (`POST /api/orders`) with server-recalculated decimal totals and 500-char `specialInstructions`, and order tracking (`POST /api/orders/status`).
  - Customer registration/login/logout, profile & password updates, active vs past booking lists, invoice & Chapa payment intent viewing, online Chapa checkout init & server-side verification, and verified-stay review submission (`/reviews`).
  - Bilingual English / Afaan Oromo toggle on `/` and `/account`.
- **Bugs & Gaps Found:**
  1. **Custom Menu Categories Broken on Customer Site (`index.js` lines 462–489):** `normalizeCategories(item)` filters item categories against a hardcoded 8-category array. Any new category created by a manager in `/admin` appears as a filter button from `/api/menu/categories` (`renderMenuFilters`) but maps to `[]` in `normalizeCategories`, causing clicking that filter button to show zero items.
  2. **Booking Payment Method Dropdown Missing `Chapa` (`index.html` lines 670–678):** Backend `paymentMethods` includes `'Chapa'`, and `/account` provides Chapa online checkout, yet `#payment` in `index.html` omits `Chapa` and the form note at line 761 still claims *"Payment is not processed online"*.
  3. **Incomplete Afaan Oromo Translations (`index.js` lines 1510–1607):** `/reviews` nav link, `#services` cards, `#restaurant-order` form/cart/tracker labels, and room-card tags are not translated when switching to Afaan Oromo.
  4. **Inactive Room Types Still Selectable in Static HTML (`index.html` lines 335–516, 619–628):** Deactivated room types remain visible in the room grid (`"Call us for rates"`) and selectable in `#room` until rejected by API.
  5. **No Duplicate Booking Prevention (`server.js` `POST /api/bookings`):** Rapid double-clicks or repeated identical submissions create duplicate reservations when >= 2 rooms are available.
  6. **Room-Service Order Not Validated Against Rooms/Checked-In Stays (`server.js` line 1362):** `POST /api/orders` accepts any 1–12 char string for `roomNumber` without verifying the room exists or has an active checked-in stay.
  7. **No Customer Order Payment Visibility (`account.js`):** Customers can view booking invoices/payments in `/account`, but restaurant order cards do not show order payment status/receipts even though `agh_payments` supports `order_id`.

### 3.2 Admin Dashboard (`admin.html`, `admin.js`, `admin-login.html`, `admin-login.js`)
- **Implemented & Working:**
  - Protected `/admin` and `/admin.js` behind `requireAdmin` (redirects to `/admin/login`).
  - Role-based tab visibility and backend `requireRole(...)` enforcement across 9 staff roles (`manager`, `reception`, `kitchen`, `housekeeping`, `maintenance`, `inventory_manager`, `storekeeper`, `purchasing_officer`, `accountant`).
  - Booking management (walk-in creation, room number assignment, check-in/out lifecycle, mid-stay room transfer, invoice viewer/print, cancellation approval/rejection).
  - Payments ledger + Chapa payment intent monitoring + manual payment/refund recording (`POST /api/admin/payments`) + Chapa config status (`/api/admin/chapa/status`).
  - Housekeeping room board, task queue with checklists, inspection sign-off, and turnaround logs.
  - Maintenance equipment registry, work orders, room-offline reservation guard, preventive ticket generation, ticket expense posting, and KPI reports.
  - Menu category CRUD, menu item CRUD + binary-signature-validated image upload, kitchen order workflow.
  - Review moderation, ratings analytics, and hotel response posting.
  - Phase 6 Inventory & Procurement (categories, items, stock-in/out with UUID idempotency, alerts, movement history, reports + CSV export, suppliers, PO draft/submit/approve/reject/cancel/receive GRN, supplier invoices & payments).
  - Expense CRUD, financial/occupancy report, staff account management, audit logs, and applied migration viewer.
- **Bugs & Gaps Found:**
  1. **Payment Status vs Payment Ledger Desync (`server.js` lines 5237–5352):** `PATCH /api/admin/bookings/:reference` lets staff set `paymentStatus = 'paid'` or `'refunded'` directly on `agh_bookings` without writing a row in `agh_payments`, causing invoices (`balanceDue`) and `/api/admin/reports/finance` (`roomCollected`, `outstandingBalance`) to disagree with `agh_bookings.payment_status`.
  2. **Direct Admin Cancellation Leaves Pending Cancellation Requests Open (`server.js` lines 5368–5373):** When staff mark a booking `'cancelled'` or `'rejected'` via `PATCH /api/admin/bookings/:reference`, any `'pending'` row in `agh_booking_cancellation_requests` for that booking stays `'pending'` in the queue.
  3. **Inventory CSV Export Bug (`admin.js` lines 2560–2567):** `inventoryExportBtn` overwrites the form's current `type`, `from`, and `to` parameters with `lastInventoryReport`, which starts as `{ type: 'stock', from: '', to: '' }` until the user clicks "Run report". Changing report filters and clicking "Export CSV" exports the wrong/stale selection.
  4. **Menu Action Buttons Stay Disabled on Error (`admin.js` lines 960–1003):** Delete, Activate/Deactivate, and Availability toggle buttons set `disabled = true` before `request(...)` and omit re-enabling in the `catch` block.
  5. **Admin Booking List Lacks Search/Filters & Pagination (`server.js` line 4896, `admin.js`):** Hardcoded `LIMIT 200` with no search by reference/customer, date range filter, status filter, or room availability calendar.
  6. **Missing Admin Modules (for Phase 8):**
     - No **Customer Management** API or tab (`agh_customers` list/search/history/active toggle).
     - No **Centralized Analytics** on `/api/admin/overview` (missing total/confirmed/cancelled bookings, available vs occupied rooms, total customers, total orders, revenue/expense/profit summaries, recent activity feed).
     - No **Notification System** (no `agh_notifications` table or UI feed for bookings, cancellations, payments, orders, reviews, low stock).
     - No **Unified Reporting / CSV Export** for bookings, customers, occupancy, restaurant orders, revenue, expenses, and feedback (only inventory reports currently export CSV).
     - No **System Settings** view (read-only/operational config status beyond Chapa status & migrations).
     - Financial report (`GET /api/admin/reports/finance`) does not surface supplier invoice/payment totals (`agh_supplier_payments`) or support non-booking/non-order "Other income".

### 3.3 Security, Auth & Operations Audit
- **Strong Controls Already Present:**
  - Salted `scrypt` password hashing (`crypto.scryptSync` + `timingSafeEqual`).
  - `HttpOnly`, `SameSite=Strict`, `Path=/`, and production `Secure` cookies.
  - Parameterized SQL queries across `server.js` and `inventory.js`; SQL identifier whitelist in migration helpers.
  - Transaction row locking (`FOR UPDATE`) on booking creation, room assignment, cancellation, Chapa verification, housekeeping/maintenance room state, and inventory/procurement mutations.
  - DOM construction via `textContent` (no `.innerHTML` XSS sinks observed in `index.js`, `account.js`, `reviews.js`, `admin.js`).
  - Chapa HMAC-SHA256 webhook verification and server-side amount/currency/txRef verification.
- **Security & Reliability Gaps (to address in Phase 7/9):**
  1. **Missing Rate Limiting** on `POST /api/customer/register`, `POST /api/bookings`, `POST /api/orders`, `POST /api/bookings/cancellation-requests`, and `POST /api/customer/payments/chapa/init` (currently only login and status lookup endpoints are rate-limited).
  2. **Missing HTTP Security Headers:** `Content-Security-Policy` and production `Strict-Transport-Security` are not set in `setSecurityHeaders`.
  3. **In-Memory Session & Rate-Limit Stores:** `adminSessions` and `customerSessions` are in-memory `Map`s (cleared on restart; single-process only).
  4. **No Staff Self-Service Password Change:** Non-manager staff cannot change their own password without manager intervention.
  5. **Walk-In `totalPrice` Overflow Guard Missing (`server.js` line 5173):** `POST /api/admin/bookings` does not check `Number.isSafeInteger(totalPrice)` unlike `POST /api/bookings`.
  6. **Eligible Review Date Check Timezone Subtlety (`server.js` lines 1507, 1581):** Uses MySQL `CURRENT_DATE()` instead of `hotelToday()` (`Africa/Addis_Ababa`), and blocks reviews if a guest checks out early before the scheduled `check_out` date.
  7. **Orphaned Uploaded Menu Images:** Replacing or deleting menu items leaves old files in `uploads/menu/` unreferenced.

---

## 4. Prioritized Action Plan (Phase 7 Next Steps)
1. **Immediate (with user confirmation):** Back up `C:\xampp\mysql\data` safely, repair the crashed `mysql.db` Aria privilege table so local MariaDB starts cleanly, inspect live `hotel_reservation` and `hotel_reservation_dev` tables/data, back up `hotel_reservation` before any migrations, and run `npm run test:integration` against `hotel_reservation_dev`.
2. **Phase 7 Bug Fixes:**
   - Fix `normalizeCategories` in `index.js` so custom manager-created menu categories filter properly.
   - Add `Chapa` to booking payment options in `index.html` (or clarify online payment flow) and complete Afaan Oromo translations in `index.js`.
   - Fix `admin.js` inventory CSV export filter mismatch and menu button re-enablement on error.
   - Fix `server.js` `PATCH /api/admin/bookings/:reference` to close pending cancellation requests when cancelled/rejected by staff and guard payment ledger consistency; add `Number.isSafeInteger(totalPrice)` guard on walk-in bookings; add duplicate-booking submission protection.
   - Re-run all unit and live MySQL integration tests and produce `PHASE7_TEST_REPORT.md`.
