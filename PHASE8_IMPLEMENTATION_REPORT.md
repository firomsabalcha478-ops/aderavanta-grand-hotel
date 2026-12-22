# Phase 8 Implementation Report — Aderavanta Grand Hotel

**Target Environment:** `hotel_reservation_dev` (localhost MySQL/MariaDB)  
**Production Safety:** `hotel_reservation` left completely untouched (`24` tables, `28` foreign keys, `3` schema migrations)  
**Scope Completed:** Step 8.1 (Centralized Dashboard Analytics) & Step 8.2 (Advanced Reservation Management, Availability Calendar & Customer Management)

---

## Step 8.1 — Centralized Dashboard Analytics & Schema Integration

### Database Changes (`hotel_reservation_dev` only)
- Added additive migration `20261206_007_phase8_integration` in `server.js`:
  - Created `agh_notifications` table.
  - Added `booking_id` column on `agh_restaurant_orders`.
  - Added `income_category` and `income_title` columns on `agh_payments`.

### Backend (`server.js`)
- Expanded `GET /api/admin/overview` with real database-backed aggregates:
  - Room & occupancy counts: `totalRooms`, `cleanRooms`, `dirtyRooms`, `inspectingRooms`, `maintenanceRooms`, `availableRooms`, `occupiedRooms`.
  - Reservation & guest metrics: `totalBookings`, `pendingBookings`, `confirmedBookings`, `cancelledBookings`, `checkedInBookings`, `todaysCheckIns`, `todaysCheckOuts`, `totalCustomers`, `activeCustomers`.
  - Operations & alerts: `totalOrders`, `activeOrders`, `pendingReviews`, `activeInventoryAlerts`, `unreadNotifications`.
  - Role-scoped financials (`revenueSummary`, `expenseSummary`, `profitSummary`) returned only for `manager` and `accountant`; `null` for all other staff roles.
  - Role-scoped `recentActivities` sourced from `agh_audit_logs`.

### Frontend (`admin.html`, `admin.js`)
- Added summary cards (`summaryAvailability`, `summaryReservations`, `summaryCustomersOrders`, `summaryFinanceCard`, `summaryProfitCard`) and `recentActivitySection`.

### Step 8.1 Verification
- `npm test`: `87/87` passed.
- `npm run test:integration` (`hotel_reservation_dev`): `11/11` passed.

---

## Step 8.2 — Advanced Reservation Management, Availability Calendar & Customer Management

### 1. Backward-Compatible Booking Search & Filtering
- **Route:** `GET /api/admin/bookings` (`requireRole('manager', 'reception')`) in `server.js`.
- Supports optional query parameters:
  - `search` (max 120 chars; parameterized `LIKE ? ESCAPE '!'` across `booking_reference`, `customer_name`, `phone`, and `email` via `escapeLikePattern`).
  - `status` (validated against `bookingStatuses`: `pending`, `confirmed`, `checked_in`, `checked_out`, `no_show`, `cancelled`, `rejected`).
  - `roomType` (validated against `roomTypes`).
  - `from` / `to` (ISO dates validated with `validDate`, enforcing `from <= to`; matches overlapping stays).
- Invalid filter values return HTTP `400`; unauthorized roles return HTTP `403`.
- When called without query filters, returns the full booking array structure with `assignedRooms` preserved.

### 2. Accurate Room Availability Calendar
- **Route:** `GET /api/admin/rooms/availability-calendar` (`requireRole('manager', 'reception')`) in `server.js`.
- Query parameters: `from` (defaults to `hotelToday()`), `to` (defaults to `from + 13` days, max 31 days), and optional `roomType`.
- Availability math per room type, floor, and date:
  - Operational capacity uses `agh_rooms` filtered strictly to `is_active = TRUE` and `housekeeping_status IN ('clean', 'dirty', 'inspecting')` on active `agh_room_types`, capped per floor by `agh_room_inventory.total_units`.
  - Excludes `maintenance` and inactive rooms from operational totals and reports `maintenanceOrInactiveUnits` separately.
  - Counts active overlapping holds only for `status IN ('pending', 'confirmed', 'checked_in')` with `check_in <= date AND check_out > date` (excluding `cancelled`, `rejected`, `no_show`, and `checked_out`).
  - Computes per-floor and aggregate `totalUnits`, `bookedUnits`, and `availableUnits`.

### 3. Customer Directory, Profiles, Activity History & Session Invalidation
- **Routes (all gated by `requireRole('manager', 'reception')` in `server.js`):**
  - `GET /api/admin/customers`: supports optional `search` (`full_name`, `email`, `phone`) and `status` (`active` / `inactive`); returns `id`, `fullName`, `email`, `phone`, `active`, `createdAt`, `updatedAt`, `bookingCount`, `orderCount`, and `reviewCount`. Never selects or exposes `password_hash`.
  - `GET /api/admin/customers/:id`: returns customer profile (excluding `password_hash`), summary metrics (`bookingCount`, `orderCount`, `reviewCount`, `totalBookedValue` excluding cancelled/rejected), booking history, restaurant order history, and review history (`404` if not found, `400` for invalid ID).
  - `PATCH /api/admin/customers/:id`: toggles `is_active` inside a DB transaction, writes `customer_reactivate` / `customer_deactivate` entries to `agh_audit_logs` via `recordAuditLog`, and when `active === false`, immediately deletes all matching tokens from `customerSessions` (preventing subsequent session use and `/api/customer/login`).

### 4. Admin Dashboard UI (`admin.html`, `admin.js`, `style.css`)
- Added `#availabilityCalendarForm` and `#availabilityCalendarGrid` inside `#adminPanelBookings` with color-coded day cells (`.is-available`, `.is-low`, `.is-full`, `.is-closed`).
- Added `#bookingFilterForm` (`#bookingFilterSearch`, `#bookingFilterStatus`, `#bookingFilterRoomType`, `#bookingFilterFrom`, `#bookingFilterTo`, `#bookingFilterReset`) integrated with `loadBookings()`.
- Added **Customers** tab (`data-admin-tab="customers"`, `data-roles="manager,reception"`) and `#adminPanelCustomers` (`#customerFilterForm`, `#customerList`, `#customerDetailCard`, `#customerDetailContainer`) wired into `refreshOperationalPanels()`.

### 5. Automated Tests Added
- **Unit / Mocked Tests (`server.test.js`):**
  - `Phase 8.2 booking search and filters preserve backward compatibility and validate inputs`
  - `Phase 8.2 room availability calendar excludes cancelled/rejected/no_show bookings and maintenance rooms`
  - `Phase 8.2 customer directory protects password hashes, enforces RBAC, and deactivation invalidates sessions`
- **Live MySQL Integration Test (`mysql.integration.test.js`):**
  - `Phase 8.2 booking filters, availability calendar, and customer management work end-to-end in MySQL` (executed against `hotel_reservation_dev` only, cleaning up created test records).

### 6. Step 8.2 Verification Results
- **Syntax checks (`node --check`):** `server.js`, `admin.js`, `server.test.js`, `mysql.integration.test.js` — `SYNTAX_OK` (exit code 0).
- **Unit test suite (`npm test`):** `90/90` tests passed (`0` failed, `0` skipped).
- **MySQL integration suite (`npm run test:integration` on `hotel_reservation_dev`):** `12/12` tests passed (`0` failed, `0` skipped).
- **Database Integrity Check:**
  - `hotel_reservation`: `24` tables, `28` foreign keys, `3` migrations (unmodified).
  - `hotel_reservation_dev`: `37` tables, `49` foreign keys, `8` migrations; `CHECK TABLE` reported `OK` on `agh_bookings`, `agh_rooms`, `agh_customers`, `agh_customer_bookings`, `agh_customer_orders`, and `agh_reviews`.

---

## Step 8.3 — Hotel Operations Management

**Updated Scope:** Steps 8.1–8.3 completed on `hotel_reservation_dev`.

### 1. Features Implemented
- **Check-In Management:**
  - Dedicated `POST /api/admin/operations/check-in/:reference` workflow and Operations dashboard arrivals queue (`#opArrivalsList`) displaying today's expected arrivals and confirmed stays, clean room picker, and confirmation prompt.
  - Records `checked_in_at` timestamp and `checked_in_by` staff username on `agh_bookings` (also synced via `PATCH /api/admin/bookings/:reference` and immediate walk-in check-ins on `POST /api/admin/bookings`).
  - Enforces duplicate check-in rejection (`409`), cancelled/unconfirmed booking rejection (`409`), stay-date validation (`409`), and active/clean room validation (`409`).
- **Check-Out Management & Settlement Balance Preview:**
  - Added `GET /api/admin/operations/settlement/:reference` and `POST /api/admin/operations/check-out/:reference` plus Operations in-house guests queue (`#opInHouseList`).
  - Calculates room payments (`agh_payments`), remaining booking balance, and linked restaurant orders (`agh_restaurant_orders.booking_id`) without ever auto-marking unpaid bookings as `paid`.
  - Records `checked_out_at` and `checked_out_by`, prevents duplicate checkout (`409`), marks assigned rooms `dirty`, creates turnover cleaning tasks via `createCheckoutCleaningTasks`, logs `agh_room_status_history` (`occupied -> cleaning`), and returns the updated final invoice (`buildBookingInvoice`).
- **Room Operational Status Separation & Audit History:**
  - Explicitly separates **Booking Lifecycle Status** (`pending`, `confirmed`, `checked_in`, `checked_out`, `no_show`, `cancelled`, `rejected`) from **Physical Room Readiness** (`clean`, `dirty`, `cleaning`, `inspecting`, `maintenance`, `out_of_service`) via `deriveRoomOperationalStatus(...)` into operational states: `available`, `reserved`, `occupied`, `cleaning`, `maintenance`, `out_of_service`.
  - Extended `getAvailability`, `syncRoomInventoryForType`, and `GET /api/admin/rooms/availability-calendar` so `cleaning` remains operational future capacity (while blocked from immediate check-in until `clean`) and both `maintenance` and `out_of_service` are excluded from bookable capacity.
  - Added centralized status control (`PATCH /api/admin/operations/rooms/:id/status`) and transition history (`GET /api/admin/operations/room-status-history`) backed by `agh_room_status_history`, also recorded on check-in, check-out, walk-in check-in, room transfers, housekeeping updates/tasks, maintenance offline/restore, and room inspections.
- **Housekeeping Inspection Workflow & Status Expansion:**
  - Added `cleaning` and `out_of_service` room statuses to `housekeepingStatuses` (`admin.js`, `admin.html`, `server.js`) and task progression (`in_progress` transitions a `dirty` room to `cleaning`).
  - Displays cleaning `startedAt` and `completedAt` on housekeeping task cards.
  - Added structured inspection recording (`GET /api/admin/housekeeping/inspections`, `POST /api/admin/housekeeping/inspections`) backed by `agh_room_inspections` (`passed` -> marks room `clean` and completes tasks; `failed` -> returns room to `dirty` and reopens task).
- **Operations Dashboard KPIs & Role Integration:**
  - Added `GET /api/admin/operations/dashboard` and the **Operations** tab (`adminPanelOperations`) displaying all 11 live DB KPI metrics (`totalRooms`, `availableRooms`, `occupiedRooms`, `reservedRooms`, `cleaningRooms`, `maintenanceRooms`/`outOfServiceRooms`, `expectedArrivalsToday`, `expectedDeparturesToday`, `checkedInGuestsCount`, `pendingHousekeepingTasks`, `openMaintenanceRequests`), arrivals/check-out queues, room status board, and history.
  - Enforces strict role authorization across `manager`, `reception`, `housekeeping`, and `maintenance`: hides guest PII and arrival/in-house financial queues from `maintenance` and `housekeeping`; blocks `reception` from setting `maintenance`/`out_of_service` or approving inspections; blocks `maintenance` from setting rooms `clean`; rejects `kitchen`/`accountant` with `403`.

### 2. Database Migration Created (`hotel_reservation_dev` only)
- **`20261206_008_phase8_operations`** in [server.js](file:///C:/Users/USER/Desktop/grand/server.js#L722-L779):
  - Added `checked_in_at`, `checked_in_by`, `checked_out_at`, `checked_out_by` and `KEY ix_agh_bookings_dates_status` on `agh_bookings`.
  - Created `agh_room_status_history` (with FKs `fk_agh_rsh_room -> agh_rooms(id) ON DELETE CASCADE` and `fk_agh_rsh_booking -> agh_bookings(id) ON DELETE SET NULL`).
  - Created `agh_room_inspections` (with FKs `fk_agh_insp_room -> agh_rooms(id) ON DELETE CASCADE` and `fk_agh_insp_task -> agh_housekeeping_tasks(id) ON DELETE SET NULL`).

### 3. API Endpoints Added
- `GET /api/admin/operations/dashboard` (`manager`, `reception`, `housekeeping`, `maintenance`)
- `GET /api/admin/operations/room-status-history` (`manager`, `reception`, `housekeeping`, `maintenance`)
- `PATCH /api/admin/operations/rooms/:id/status` (`manager`, `reception`, `housekeeping`, `maintenance` — action-scoped)
- `POST /api/admin/operations/check-in/:reference` (`manager`, `reception`)
- `GET /api/admin/operations/settlement/:reference` (`manager`, `reception`)
- `POST /api/admin/operations/check-out/:reference` (`manager`, `reception`)
- `GET /api/admin/housekeeping/inspections` (`manager`, `housekeeping`, `reception`)
- `POST /api/admin/housekeeping/inspections` (`manager`, `housekeeping`)

### 4. Files Modified (No New Code Files Created Aside from Report Update)
- [server.js](file:///C:/Users/USER/Desktop/grand/server.js)
- [admin.html](file:///C:/Users/USER/Desktop/grand/admin.html)
- [admin.js](file:///C:/Users/USER/Desktop/grand/admin.js)
- [style.css](file:///C:/Users/USER/Desktop/grand/style.css)
- [server.test.js](file:///C:/Users/USER/Desktop/grand/server.test.js)
- [mysql.integration.test.js](file:///C:/Users/USER/Desktop/grand/mysql.integration.test.js)
- [PHASE8_IMPLEMENTATION_REPORT.md](file:///C:/Users/USER/Desktop/grand/PHASE8_IMPLEMENTATION_REPORT.md)

### 5. Step 8.3 Verification Results
- **Syntax checks (`node --check`):** `server.js`, `admin.js`, `server.test.js`, `mysql.integration.test.js` — `SYNTAX_OK` (exit code 0).
- **Unit test suite (`npm test`):** `92/92` tests passed (`0` failed, `0` skipped) — includes 2 new Step 8.3 test suites covering check-in/out lifecycle guards, unpaid balances, operations KPIs, room status board separation, housekeeping pass/fail inspections, and RBAC.
- **MySQL integration suite (`npm run test:integration` on `hotel_reservation_dev` only):** `13/13` tests passed (`0` failed, `0` skipped) — covers live migration verification, FK constraint rejection tests, check-in/out DB timestamps, unpaid settlement preservation, `out_of_service` booking guard + rollback, inspection workflow, and status history persistence.
- **Database Integrity Check:**
  - `hotel_reservation`: `24` tables, `28` foreign keys, `3` migrations (unmodified).
  - `hotel_reservation_dev`: `39` tables, `53` foreign keys, `9` migrations; `CHECK TABLE` returned `OK` on `agh_bookings`, `agh_rooms`, `agh_room_status_history`, `agh_room_inspections`, `agh_housekeeping_tasks`, and `agh_maintenance_tickets`.

### 6. Known Notes & Manual Verification Guide
- **Known Notes:**
  - `server.test.js` includes mocked DB connection tests for earlier phases where strict query whitelists were updated minimally to permit `INSERT INTO agh_room_status_history` / `INSERT INTO agh_room_inspections` and the added `'cleaning'` availability filter without relaxing any existing behavioral assertions.
  - Because `DB_NAME=hotel_reservation_dev` and `DEMO_DATA_MODE=true` are required for development startup (`NODE_ENV=development`), ensure those environment variables are set before starting the local dev server.
- **Manual Testing Steps:**
  1. Start local MariaDB and start the app against `hotel_reservation_dev` (`NODE_ENV=development`, `DB_HOST=localhost`, `DB_NAME=hotel_reservation_dev`, `DEMO_DATA_MODE=true`).
  2. Sign in at `/admin/login` as a `manager` or `reception` user and open the **Operations** tab.
  3. Confirm a reservation for today, select a clean room number under **Expected arrivals & quick check-in**, and click **Check in guest** (verify room moves to `OCCUPIED` in the Room Status Board).
  4. Verify an unpaid checked-in stay appears under **Checked-in guests & checkout queue**; click **Check out guest**, confirm the unpaid-balance prompt, and verify payment status remains `pending`, the room becomes `CLEANING` (`dirty`), and an automatic checkout task is created in the **Housekeeping** tab.
  5. Open **Housekeeping**, run **Record room inspection result** with `Failed` (verifies return to `dirty`), then `Passed` (verifies `clean` and history entry in **Room operational status history**).

---

## Step 8.4 — Financial, Inventory & Supplier Integration

### 1. Database Changes (`hotel_reservation_dev` only)
- Added additive, idempotent migration **`20261206_009_phase8_finance_integration`** in [`server.js`](file:///C:/Users/USER/Desktop/grand/server.js) (`agh_schema_migrations` count in `hotel_reservation_dev`: `10`; `hotel_reservation` untouched at `24` tables, `28` FKs, `3` migrations):
  - **`agh_payments`**: added `idempotency_key VARCHAR(64) NULL`, `request_hash CHAR(64) NULL`, and `UNIQUE KEY uq_agh_payments_idempotency (idempotency_key)`.
  - **`agh_expenses`**: added `idempotency_key VARCHAR(64) NULL`, `request_hash CHAR(64) NULL`, and `UNIQUE KEY uq_agh_expenses_idempotency (idempotency_key)`.
- Verified table integrity with `CHECK TABLE` across `agh_payments`, `agh_expenses`, `agh_supplier_invoices`, `agh_supplier_payments`, `agh_inventory_items`, `agh_inventory_alerts`, and `agh_audit_logs` (`OK` on all checked tables).

### 2. Backend Changes
- **Other Income, Idempotency & Duplicate Prevention ([`server.js`](file:///C:/Users/USER/Desktop/grand/server.js)):**
  - Added `otherIncomeCategories`, `computeFinanceHash`, and `recordOtherIncomeTransaction`.
  - Extended `GET /api/admin/payments` and `POST /api/admin/payments` to support `targetType: 'other'`, optional `idempotencyKey` + SHA-256 `request_hash` deduplication (returning `409` on key/payload conflict), and duplicate booking `referenceCode` guarding.
  - Added `GET /api/admin/finance/other-income` and `POST /api/admin/finance/other-income`.
  - Extended `GET /api/admin/expenses` and `POST /api/admin/expenses` with optional `idempotencyKey` + `request_hash` deduplication.
- **Unified Financial Ledger, P&L Summary & Supplier/Inventory Visibility ([`server.js`](file:///C:/Users/USER/Desktop/grand/server.js), [`inventory.js`](file:///C:/Users/USER/Desktop/grand/inventory.js)):**
  - Added `GET /api/admin/finance/summary` combining collected vs. pending vs. refunded room & restaurant payments, `otherIncomeCollected`, operating expenses (`agh_expenses`), supplier AP payments/outstanding balances (`agh_supplier_payments`, `agh_supplier_invoices`) kept separate from operating expenses to avoid double counting, `netOperatingProfit`, `netCashAfterSupplierPayments`, inventory valuation, and low-stock alert counts.
  - Added `GET /api/admin/finance/ledger` providing a unified chronological ledger across payments, expenses, and supplier payments.
  - Updated `GET /api/admin/reports/finance` to include `otherIncomeCollected` accurately.
  - Enhanced `GET /api/admin/inventory/alerts` in [`inventory.js`](file:///C:/Users/USER/Desktop/grand/inventory.js) to join `agh_suppliers` and include `unitCost`, `preferredSupplierId`, and `preferredSupplierName`.
- **Role-Based Authorization & Financial Audit Trail ([`server.js`](file:///C:/Users/USER/Desktop/grand/server.js)):**
  - Authorized both `manager` and `accountant` roles across `GET/POST /api/admin/payments`, `GET/POST /api/admin/expenses`, `GET /api/admin/reports/finance`, `GET /api/admin/finance/other-income`, `GET /api/admin/finance/summary`, and `GET /api/admin/finance/ledger`; kept `DELETE /api/admin/expenses/:id` restricted to `manager` only; added `GET /api/admin/finance/audit-logs` for `manager` and `accountant`. Unauthorized roles receive `403`.

### 3. Frontend Admin Portal Integration
- Updated [`admin.html`](file:///C:/Users/USER/Desktop/grand/admin.html) and [`admin.js`](file:///C:/Users/USER/Desktop/grand/admin.js):
  - Granted `accountant` tab visibility on `payments` and `finance` views and routed accountant audit-log requests to `/api/admin/finance/audit-logs`.
  - Expanded `#financeSummaryGrid` with `finOtherIncome`, `finNetRevenue`, `finSupplierPayments`, `finSupplierPayables`, `finNetCashFlow`, `finRestaurantPending`, `finInventoryValuation`, and `finLowStockAlerts`.
  - Added Other Income capture & history (`#otherIncomeForm`, `#otherIncomeList`), Unified Financial Ledger filtering & table (`#financeLedgerFilterForm`, `#financeLedgerSummaryLine`, `#financeLedgerList`), Inventory Stock & Supplier Reorder Alerts (`#financeLowStockList`), and form idempotency keys (`getOrInitFormIdempotencyKey`).
  - Hid expense Delete actions for non-manager staff in `loadExpenses()`.

### 4. Automated Verification Results
- **Syntax Checks:** `node --check server.js`, `inventory.js`, `admin.js`, `server.test.js`, `mysql.integration.test.js` — passed (`SYNTAX_OK`).
- **Unit & Regression Suite (`npm test`):** `94/94` tests passed (`0` failed, `0` skipped), including new Phase 8.4 tests in [`server.test.js`](file:///C:/Users/USER/Desktop/grand/server.test.js) covering other income, idempotent payments/expenses, accountant RBAC (`403` enforcement for unauthorized roles), P&L calculations, separate supplier AP reporting, and low-stock alerts.
- **Live MySQL Integration Suite (`npm run test:integration` on `hotel_reservation_dev`):** `14/14` tests passed (`0` failed, `0` skipped), including the end-to-end Phase 8.4 test in [`mysql.integration.test.js`](file:///C:/Users/USER/Desktop/grand/mysql.integration.test.js).

### 5. Known Notes & Manual Verification Guide
- **Manual Testing Steps:**
  1. Ensure the local Node server is started after Phase 8.4 edits against `hotel_reservation_dev` (`NODE_ENV=development`, `DB_HOST=localhost`, `DB_NAME=hotel_reservation_dev`, `DEMO_DATA_MODE=true`).
  2. Sign in at `/admin/login` as `manager` or `accountant` and open **Finance & reports** to inspect collected vs. pending vs. refunded figures, other income capture, the unified financial ledger, supplier payables, and low-stock reorder alerts.
  3. Verify an `accountant` user cannot delete operating expenses or access restricted non-finance admin routes (`403 Forbidden`), while non-finance operational roles cannot access `/api/admin/finance/*` endpoints.

---

## Step 8.5 — Notifications and Feedback System

### 1. Database Changes (`hotel_reservation_dev` only)
- Reused the existing `agh_notifications` table introduced in migration `20261206_007_phase8_integration` without creating a duplicate notification table.
- Added additive, idempotent migration **`20261206_010_phase8_notifications_feedback`** in [`server.js`](file:///C:/Users/USER/Desktop/grand/server.js) (`agh_schema_migrations` count in `hotel_reservation_dev`: `11`; `hotel_reservation` untouched at `24` tables, `28` foreign keys, `3` migrations):
  - **`agh_notifications`**: added `read_by VARCHAR(100) NULL` and `KEY ix_agh_notif_ref (reference_type, reference_id)`.
  - **`agh_reviews`**: added `moderated_by VARCHAR(100) NULL` and `moderated_at DATETIME NULL`.

### 2. Backend Notifications, Deduplication & Moderation APIs
- **Central Notification Helper & Event Triggers ([`server.js`](file:///C:/Users/USER/Desktop/grand/server.js), [`inventory.js`](file:///C:/Users/USER/Desktop/grand/inventory.js)):**
  - Added `notificationCategories`, `compactNotificationDedupKey`, `createNotification`, `resolveBookingCustomerId`, and `resolveOrderCustomerId` in [`server.js`](file:///C:/Users/USER/Desktop/grand/server.js) using `INSERT IGNORE INTO agh_notifications` backed by `UNIQUE (dedup_key)` (compacting keys >80 chars deterministically via SHA-256).
  - Wired transactional/deduplicated notifications for:
    - **Bookings:** new reservation, walk-in reservation/check-in, cancellation request & approval/decline decision, desk check-in, check-out + room turnover alert, and status updates.
    - **Payments:** cash/bank/other-income payments & refunds (`POST /api/admin/payments`) and Chapa payment verification/failure (`applyChapaVerifiedPayment`).
    - **Restaurant Orders:** new order creation (`POST /api/orders`) and kitchen status transitions (`PATCH /api/admin/orders/:number`).
    - **Guest Reviews:** verified-stay review submissions (`POST /api/customer/reviews`) and admin moderation/responses (`PATCH /api/admin/reviews/:id`).
    - **Inventory Low-Stock Alerts:** passed `createNotification` into `registerInventoryRoutes` (`inventory.js`) so new active `low_stock`, `out_of_stock`, and `overstock` alerts in `refreshAlerts` notify inventory/procurement roles once per active alert lifecycle without repeating while the alert stays active.
- **Role-Scoped Admin & Customer Notification APIs ([`server.js`](file:///C:/Users/USER/Desktop/grand/server.js)):**
  - Admin endpoints (`requireAdmin`, strictly filtered via `FIND_IN_SET(req.staffUser.role, target_role)`):
    - `GET /api/admin/notifications` (supports validated `status`, `category`, and `limit` filters + role-scoped `unreadCount`).
    - `PATCH /api/admin/notifications/:id/read` (returns `403` if the staff role lacks access to that notification, `404` if missing; records `read_by` and `read_at`).
    - `POST /api/admin/notifications/read-all`.
  - Customer endpoints (`requireCustomer`, strictly bound to `req.customerUser.id`):
    - `GET /api/customer/notifications` (validated `status`, `category`, `limit`).
    - `PATCH /api/customer/notifications/:id/read` (enforces `403` cross-customer isolation).
    - `POST /api/customer/notifications/read-all`.
- **Feedback & Review Moderation Enhancements ([`server.js`](file:///C:/Users/USER/Desktop/grand/server.js)):**
  - Extended `GET /api/admin/reviews` with optional `status`, `rating`, and `search` filters (returning `400` on invalid filters, preserving the array response).
  - Extended `GET /api/admin/reviews/analytics` with `statusCounts` (`pending`, `published`, `rejected`).
  - Updated `PATCH /api/admin/reviews/:id` to record `moderated_by`, `moderated_at`, write `review_moderated` entries to `agh_audit_logs`, and dispatch deduplicated customer review notifications.

### 3. Admin & Customer Portal UI Integration (Minimal / Non-Redesign)
- Updated [`admin.html`](file:///C:/Users/USER/Desktop/grand/admin.html), [`admin.js`](file:///C:/Users/USER/Desktop/grand/admin.js), [`account.html`](file:///C:/Users/USER/Desktop/grand/account.html), [`account.js`](file:///C:/Users/USER/Desktop/grand/account.js), and [`style.css`](file:///C:/Users/USER/Desktop/grand/style.css):
  - **Admin Dashboard:** added toolbar unread badge (`#adminNotifQuickBtn` / `#adminNotifToolbarBadge`), **Notifications** tab badge (`#adminNotifTabBadge`) visible across staff roles, **Guest reviews** pending badge (`#adminReviewsTabBadge`), `#adminPanelNotifications` filter/mark-read/mark-all-read UI, and `#reviewFilterForm` moderation filter controls + moderation metadata display.
  - **Customer Account Portal (`/account`):** added unread notifications summary card (`#summaryCustomerNotifications`), **Notifications** tab (`#tabNotificationsBtn` / `#customerNotifTabBadge` / `#customerPanelNotifications`) with filters and mark-read controls, **Feedback & reviews** tab (`#tabReviewsBtn` / `#customerPanelReviews`) displaying review status, hotel responses, and link to `/reviews#submit-review`, plus Afaan Oromo translations in `account.js`.
  - Kept existing visual design intact with lightweight badge/unread card styling (`.notif-badge`, `.admin-card.is-unread`) in `style.css`.

### 4. Step 8.5 Verification Results
- **Syntax Checks:** `node --check server.js`, `inventory.js`, `admin.js`, `account.js`, `server.test.js`, `mysql.integration.test.js` — passed (`SYNTAX_OK`, exit code `0`).
- **Unit & Regression Suite (`npm test`):** `96/96` tests passed (`0` failed, `0` skipped), including 2 new Phase 8.5 tests in [`server.test.js`](file:///C:/Users/USER/Desktop/grand/server.test.js) covering notification RBAC (`401`/`403`), customer privacy (`403` cross-customer read attempt), `dedup_key` deduplication & key compaction, review moderation filters, audit logging, and portal UI elements (with minimal strict SQL mock whitelist updates on earlier tests in `server.test.js` without relaxing behavioral assertions).
- **Live MySQL Integration Suite (`npm run test:integration` on `hotel_reservation_dev`):** `15/15` tests passed (`0` failed, `0` skipped), including end-to-end verification in [`mysql.integration.test.js`](file:///C:/Users/USER/Desktop/grand/mysql.integration.test.js) across booking, payment, restaurant order, low-stock alert, and review notifications, deduplication, customer isolation, and kitchen vs. manager/reception RBAC.
- **Database Integrity Check:**
  - `hotel_reservation`: `24` tables, `28` foreign keys, `3` migrations (unmodified).
  - `hotel_reservation_dev`: `39` tables, `53` foreign keys, `11` migrations; `CHECK TABLE` returned `OK` across `agh_notifications`, `agh_reviews`, `agh_audit_logs`, `agh_inventory_alerts`, `agh_payments`, `agh_bookings`, and `agh_restaurant_orders`.

