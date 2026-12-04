# Aderavanta Grand Hotel operations

## Configure and start

1. Keep the existing `.env` database settings. Add a unique `ADMIN_USERNAME` (at least 3 characters) and `ADMIN_PASSWORD` (16–256 characters) to it. If `.env` does not exist, copy `.env.example` and replace every placeholder. Keep `.env` private; it is ignored by Git.
2. Create the database and grant the application database user only the privileges it needs for this database, including table creation for first startup.
3. Run `npm install`, `npm test` (unit tests), `npm run test:integration` (live MySQL integration tests when MySQL is running), and `npm start`.

The application needs a reachable MySQL server at startup and for all database-backed pages. If `/api/booking-rooms`, `/api/food`, `/api/drinks`, or `/api/reviews` returns an error, check the server log and verify that the configured host, port, database name, user, password, firewall rules, and TLS setting match the running MySQL service. `ECONNREFUSED` means the configured host/port is not accepting connections; restarting the website or adding sample data will not resolve it.

On startup, the server creates the 18 app-owned `agh_*` tables if they do not exist (covering room types, room inventory, individual room numbers, bookings, room assignments, cancellations, menu items, restaurant orders, reviews, staff accounts, customer accounts, payments, expenses, audit logs, and Chapa payment intents). It does not insert sample rates, inventory, food, drinks, or reviews. Configure actual room rates, capacity, and individual room numbers at `/admin`, then add the current restaurant menu and staff accounts (`manager`, `reception`, `kitchen`, `housekeeping`) there. The site will use only the values staff enter.

## Database backups

Before deploying schema or application changes, take a provider-managed backup or export the application database. For a MySQL command-line backup, enter the password at the prompt rather than putting it in the command:

```powershell
mysqldump --single-transaction --routines --triggers -h DB_HOST -u DB_USER -p DB_NAME > .\hotel-backup.sql
```

Store the backup outside the web root and source repository, restrict access to it, and verify that it can be restored to a separate database. A restore can overwrite data; confirm the target database before running:

```powershell
mysql -h DB_HOST -u DB_USER -p DB_NAME < .\hotel-backup.sql
```

Startup uses `CREATE TABLE IF NOT EXISTS`; it does not alter existing tables or seed sample records. Back up production data before applying any future migration that changes existing columns or records.

The admin session is held in server memory and expires after eight hours. This is appropriate for a single Node.js process; use a shared session store before running multiple server instances. In production, set `NODE_ENV=production`, serve the site over HTTPS, and set `DB_SSL=true` when the MySQL provider supports TLS.

Room bookings are requests awaiting hotel confirmation; they reserve inventory while pending, confirmed, or checked in. Online Chapa checkout requires server-side `CHAPA_SECRET_KEY`, `CHAPA_WEBHOOK_SECRET`, and `APP_BASE_URL` environment variables (use Chapa test keys during development and set Chapa's webhook URL to `https://<your-domain>/api/payments/chapa/webhook`; see [SANDBOX_TESTING.md](./SANDBOX_TESTING.md) for the step-by-step sandbox procedure). Payment confirmation is recorded in `agh_payments` only after server-side Chapa API verification. Restrict database access, enable encrypted database storage and backups with the database provider, and establish a retention policy for customer contact details before accepting live guest data.

Guests can request a booking cancellation with their booking reference and phone number. The request remains pending until authorized staff approve or reject it in the administrator dashboard. Inventory is released only after approval and before check-in; payment refunds are not automatic and must be handled separately by hotel staff.

Restaurant guests can track an order with its reference and the phone number used to submit it. Staff can update order progress in the dashboard. Booking check-in is permitted only for a confirmed booking within its reserved dates; checked-in reservations continue to count against availability until checkout.
