# PRODUCTION ROLLBACK PLAN
**Project:** Aderavanta Grand Hotel Management System  
**Target Environment:** Node.js App Host (`instances: 1`) + `hotel_reservation` MySQL/MariaDB  
**Target Recovery Metrics:** Application Rollback `<= 5 minutes`; Full Database Restore `<= 30 minutes`

---

## 1. Rollback Trigger Conditions
Initiate rollback immediately if any of the following occur during deployment or migration:
1. Startup migration fails (`server.js` exits non-zero during `20261204_003`–`20261215_011`) or `CHECK TABLE` reports errors on `hotel_reservation`.
2. `GET /api/health` fails (`503` / unreachable) after service restart.
3. Staff sign-in (`/api/admin/login`), customer booking availability (`/api/booking-rooms`), or Chapa verification (`/api/payments/chapa/webhook`) returns persistent `5xx` errors or broken security checks.
4. Critical missing media (`/menu-images/*.jpg` returning `404`) or broken CSP/UI rendering across production browsers.

---

## 2. Case A — Application-Only Rollback (No Schema Corruption)
*Use when additive migrations succeeded (`003`–`011` intact) and only Node application code or proxy configuration regressed:*
1. Enable maintenance page / pause incoming public mutations at Nginx/Cloudflare.
2. Stop the current Node process (`systemctl stop aderavanta-hotel` or `pm2 stop aderavanta-hotel`).
3. Check out or restore the previous verified Git release artifact (`git checkout <verified-tag-or-commit>` / container tag) and run `npm ci --omit=dev`.
4. Confirm `uploads/menu/*.jpg` (`7` files) remain intact on persistent storage.
5. Start the previous verified Node release (`NODE_ENV=production node server.js`) — additive nullable columns/new tables remain harmlessly unused while old code runs.
6. Verify `GET /api/health` returns `200`, verify `/`, `/account`, `/admin/login`, and re-open traffic.

---

## 3. Case B — Full Database + Application Rollback (Migration Failure or Data Integrity Incident)
*Use when schema migration `003`–`011` fails mid-flight or production data corruption is detected:*
1. Stop the Node process immediately (`systemctl stop aderavanta-hotel`) so no partial requests write to `hotel_reservation`.
2. Capture a forensic snapshot of the current damaged state (`--result-file=`) before touching production tables.
3. Verify the pre-deployment backup file checksum (`SHA-256`) matches the recorded pre-migration hash in the launch log:
   - **PowerShell:** `Get-FileHash C:\secure-backups\agh-prod-pre-p14.sql -Algorithm SHA256`
   - **Linux:** `sha256sum /var/backups/agh/agh-prod-pre-p14.sql`
4. Restore `hotel_reservation` cleanly from the pre-migration UTF-8 backup:
   - **Linux:**
     ```bash
     mysql -h "$DB_HOST" -u "$DB_ADMIN_USER" -p"$DB_ADMIN_PASSWORD" hotel_reservation < /var/backups/agh/agh-prod-pre-p14.sql
     ```
   - **Windows PowerShell (cmd redirection required):**
     ```powershell
     cmd /c "mysql -h DB_HOST -u DB_ADMIN_USER -p hotel_reservation < C:\secure-backups\agh-prod-pre-p14.sql"
     ```
5. Verify restored schema tables (`SHOW TABLES FROM hotel_reservation`, `CHECK TABLE`, and `agh_schema_migrations` matches `20261203_000`–`20261203_002`).
6. Deploy the prior verified application artifact and restart single-worker Node (`instances: 1`).
7. Confirm `/api/health` (`200`), verify no unintended data changes remain, and document the root cause before re-scheduling migration.
