# Aderavanta Grand Hotel operations

## Configure and start

1. For local development, set `NODE_ENV=development`, `DB_HOST=localhost`, `DB_NAME=hotel_reservation_dev`, and `DEMO_DATA_MODE=true` in the same shell before starting. Development startup refuses any other host, database, or demo-mode setting. Do not rely on `.env`'s database name to select the development database.
2. Provide `DB_USER` and `DB_PASSWORD` through a private local configuration or secret manager. The `.env` file is Git-ignored; never commit credentials.
3. Configure the bootstrap manager through process-scoped `ADMIN_USERNAME` and `ADMIN_PASSWORD`. The username must be 3–100 characters and the password 16–256 characters. There are no default administrator credentials and no account is created automatically. For a local PowerShell session, enter the password through a secure prompt rather than placing it in command history:

   ```powershell
   $env:NODE_ENV = 'development'
   $env:DB_HOST = 'localhost'
   $env:DB_NAME = 'hotel_reservation_dev'
   $env:DEMO_DATA_MODE = 'true'
   $env:ADMIN_USERNAME = Read-Host 'Development admin username'
   $secure = Read-Host 'Development admin password (16–256 characters)' -AsSecureString
   $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
   try {
       $env:ADMIN_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
   } finally {
       [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
       $secure.Dispose()
   }
   ```

4. Set `NODE_ENV=production` and production database credentials explicitly in the production environment; do not enable `DEMO_DATA_MODE` there. Do not start the app with an unset or ambiguous `NODE_ENV`.
5. Run `npm test` (unit tests), then `npm start` for local development. Run `npm run test:integration` only against an isolated development/test database; the integration suite creates and removes test records.

The application needs a reachable MySQL server at startup and for all database-backed pages. If `/api/booking-rooms`, `/api/food`, `/api/drinks`, or `/api/reviews` returns an error, check the server log and verify that the configured host, port, database name, user, password, firewall rules, and TLS setting match the running MySQL service. `ECONNREFUSED` means the configured host/port is not accepting connections; restarting the website or adding sample data will not resolve it.

On startup, the server creates the 18 base app-owned `agh_*` tables if they do not exist (covering room types, room inventory, individual room numbers, bookings, room assignments, cancellations, menu items, restaurant orders, reviews, staff accounts, customer accounts, payments, expenses, audit logs, and Chapa payment intents), then applies pending versioned migrations. It does not automatically insert sample rates, inventory, food, drinks, or reviews. Configure actual room rates, capacity, and individual room numbers at `/admin`, then manage restaurant categories and menu items there. The site reads prices from the selected database and the server recalculates order totals from current database prices.

Customer feedback uses the existing `agh_reviews` table. Customers must sign in and select a completed stay linked to their account; each stay can be reviewed once. New feedback records overall, room-cleanliness, staff-service, and food-quality ratings and remains pending until manager or reception moderation. Public pages show only published reviews and do not display guest names.

Phase 6 inventory and procurement tables are added by the versioned migration `20261204_003_inventory_procurement` at startup. Before deploying to a database with operational data, verify the selected database and current `agh_schema_migrations` state, take and verify a backup, then deploy during a controlled maintenance window. The migration is additive and idempotent; it does not seed sample categories, suppliers, stock, purchase orders, invoices, or payments. See [PHASE6_GUIDE.md](./PHASE6_GUIDE.md) for the API, permissions, workflows, and rollback precautions. Do not start the application against production merely to inspect the migration: startup applies pending migrations automatically.

## Development-only room demonstration data

The room demo initializer is explicit and is never run by server startup. It targets only a local `hotel_reservation_dev` database, requires `NODE_ENV=development`, `DEMO_DATA_MODE=true`, and `ALLOW_DEMO_ROOM_SEED=true`, and refuses other database names or non-local hosts. It defaults to a dry run; `--apply` is required to insert records. It never updates or deletes existing room data and aborts on conflicting records.

Create and initialize the dedicated development database using the project schema and migrations, then run the initializer from PowerShell:

```powershell
$env:NODE_ENV = 'development'
$env:DB_HOST = 'localhost'
$env:DB_NAME = 'hotel_reservation_dev'
$env:DEMO_DATA_MODE = 'true'
$env:ALLOW_DEMO_ROOM_SEED = 'true'
npm run seed:demo-rooms
npm run seed:demo-rooms -- --apply
```

The sample rates and room numbers are hypothetical test fixtures, not hotel business information. The public accommodation section displays a persistent demo-only warning when the guarded development database is in use. Do not configure production to use this database or enable these flags there.

## Database backups

Before deploying schema or application changes, take a provider-managed backup or export the application database. For a MySQL command-line backup, enter the password at the prompt rather than putting it in the command:

```powershell
mysqldump --single-transaction --routines --triggers --hex-blob -h DB_HOST -u DB_USER -p "--result-file=C:\secure-backups\hotel-backup.sql" DB_NAME
```

Store the backup outside the web root and source repository, restrict access to it, and verify that it can be restored to an isolated restore database. Note that `--result-file=` avoids PowerShell UTF-16LE `>` encoding issues that break `mysql.exe` restore. Replace the example path with a protected directory on this machine. A restore can overwrite data; confirm the target database is the isolated restore database, never production:

```powershell
cmd /c "mysql -h DB_HOST -u DB_USER -p hotel_reservation_restore_test < C:\secure-backups\hotel-backup.sql"
```

Base startup uses `CREATE TABLE IF NOT EXISTS`; versioned migrations may alter existing column types while preserving values. Back up production data before applying migrations.

The admin session is held in server memory and expires after eight hours. This is appropriate for a single Node.js process; use a shared session store before running multiple server instances. In production, set `NODE_ENV=production`, serve the site over HTTPS, and set `DB_SSL=true` when the MySQL provider supports TLS.

Room bookings are requests awaiting hotel confirmation; they reserve inventory while pending, confirmed, or checked in. Online Chapa checkout requires server-side `CHAPA_SECRET_KEY`, `CHAPA_WEBHOOK_SECRET`, and `APP_BASE_URL` environment variables (use Chapa test keys during development and set Chapa's webhook URL to `https://<your-domain>/api/payments/chapa/webhook`; see [SANDBOX_TESTING.md](./SANDBOX_TESTING.md) for the step-by-step sandbox procedure). Payment confirmation is recorded in `agh_payments` only after server-side Chapa API verification. Restrict database access, enable encrypted database storage and backups with the database provider, and establish a retention policy for customer contact details before accepting live guest data.

Guests can request a booking cancellation with their booking reference and phone number. The request remains pending until authorized staff approve or reject it in the administrator dashboard. Inventory is released only after approval and before check-in; payment refunds are not automatic and must be handled separately by hotel staff.

Restaurant guests can track an order with its reference and the phone number used to submit it. The customer order form accepts optional special instructions up to 500 characters; instructions are stored as plain text with the order and displayed to the owning customer and authorized manager/kitchen staff. Existing orders receive `NULL` for this new field. Staff can update order progress in the dashboard. Booking check-in is permitted only for a confirmed booking within its reserved dates; checked-in reservations continue to count against availability until checkout.

The additive, idempotent migration `20261204_005_restaurant_order_special_instructions` adds nullable `special_instructions VARCHAR(500)` to `agh_restaurant_orders`. Application startup applies pending migrations, so verify the database target and migration state before starting against any database with operational data.

## Development-only restaurant menu demonstration

The restaurant demo catalog contains 16 illustrative food and drink items across the eight menu categories. Every listed amount is a temporary example price in Ethiopian Birr (ETB), not an official hotel price. The demo catalog uses licensed Unsplash food photography; replace it with hotel-authorized images before production. Demo items are marked in `agh_menu_items` and production APIs explicitly exclude them. The initializer is not run by application startup, is dry-run by default, and requires a separate opt-in flag in addition to the local development database safeguards.

Set these variables in the same PowerShell process used for the development server and initializer; this overrides the `.env` database name without modifying that file:

```powershell
$env:NODE_ENV = 'development'
$env:DB_HOST = 'localhost'
$env:DB_NAME = 'hotel_reservation_dev'
$env:DEMO_DATA_MODE = 'true'
$env:ALLOW_DEMO_MENU_SEED = 'true'
```

Start the application once in this guarded environment to create the restaurant-management schema and apply its migration. Then, in a shell with the same variables, preview and apply the repeatable menu initializer:

```powershell
npm run seed:demo-menu -- --dry-run
npm run seed:demo-menu -- --apply
```

The migration adds managed menu categories, independent availability and demo markers, unique demo keys, and decimal monetary precision (`DECIMAL(12,2)` menu prices and unit prices; `DECIMAL(22,2)` order totals). Existing restaurant orders and item snapshots are retained. The demo initializer inserts only into `hotel_reservation_dev`; it refuses other databases, non-local hosts, production mode, or a missing explicit opt-in. Uploaded menu images are restricted to JPEG, PNG, and WebP, capped at 5 MB, and stored under the ignored local `uploads/menu/` directory.
