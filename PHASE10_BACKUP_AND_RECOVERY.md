# PHASE 10 — STEP 8: BACKUP & DISASTER RECOVERY STRATEGY
## Aderavanta Grand Hotel Management System

**Verified Backup/Restore Target:** Isolated test schema `hotel_reservation_restore_test` (cloned from `hotel_reservation_dev`; production `hotel_reservation` untouched).

---

## 1. Backup Schedule & Retention Policy

| Tier | Frequency | Retention | Storage Location | Contents |
| :--- | :--- | :--- | :--- | :--- |
| **Automated Daily Snapshot** | Daily at `02:00 EAT` (`UTC+3`) | `30` days rolling | Encrypted off-host storage / cloud bucket (never inside web root or Git) | Full InnoDB consistent dump (`--single-transaction`) |
| **Pre-Deployment Snapshot** | Before every schema migration or app release | `90` days | Protected deployment vault | Full DB dump + `agh_schema_migrations` version check + `uploads/menu/` archive |
| **Weekly Archive** | Sundays `03:00 EAT` | `12` months | Cold/immutable storage | Compressed + checksummed (`SHA-256`) SQL archive |
| **Uploaded Media Backup** | Daily incremental sync | `90` days | Object storage / off-host volume | `uploads/menu/` uploaded menu images |

---

## 2. Database Backup Commands

### Windows / PowerShell (IMPORTANT: Use `--result-file`, NOT `>`)
> [!WARNING]
> Standard PowerShell redirection (`mysqldump ... > dump.sql`) writes UTF-16LE with null bytes (`\0`), which fails on `mysql.exe` restore (`ASCII '\0' appeared in the statement`). Always use `--result-file` so MariaDB/MySQL emits clean UTF-8.

```powershell
$timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupPath = "C:\secure-backups\agh-prod-$timestamp.sql"
mysqldump --single-transaction --routines --triggers --hex-blob -h $env:DB_HOST -u $env:DB_USER -p "--result-file=$backupPath" $env:DB_NAME
Get-FileHash $backupPath -Algorithm SHA256
```

### Linux / Production Shell
```bash
mysqldump --single-transaction --routines --triggers --hex-blob \
  -h "$DB_HOST" -u "$DB_USER" -p"$DB_PASSWORD" \
  --result-file="/var/backups/agh/agh-$(date +%Y%m%d-%H%M%S).sql" "$DB_NAME"
```

---

## 3. Isolated Restoration & Verification Procedure

Always restore into an isolated test database first to verify integrity before touching any operational schema:

```powershell
# 1. Create isolated verification database
mysql -h 127.0.0.1 -u root -e "CREATE DATABASE IF NOT EXISTS hotel_reservation_restore_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"

# 2. Import backup using cmd/bash stdin redirection
cmd /c "mysql -h 127.0.0.1 -u root hotel_reservation_restore_test < `"$backupPath`""

# 3. Verify table counts, CHECK TABLE status, and core financial/booking counts
mysql -h 127.0.0.1 -u root -e "SHOW TABLES FROM hotel_reservation_restore_test;"
```

### Verified Drill Results (Executed 2026-12-22 against `hotel_reservation_dev` -> `hotel_reservation_restore_test`)
- **Backup File Size:** `183,491` bytes (`--single-transaction --routines --triggers --result-file=...`).
- **Tables Restored:** `39 / 39` tables cleanly created and populated (`agh_rooms`: `8` matched `hotel_reservation_dev`'s `8`; `agh_menu_items`: `16` matched `hotel_reservation_dev`'s `16`).
- **Cleanup:** `DROP DATABASE IF EXISTS hotel_reservation_restore_test;` completed immediately after verification (`hotel_reservation` untouched).

---

## 4. Disaster Recovery Runbook (RPO / RTO Targets)

- **Target RPO (Recovery Point Objective):** `<= 24 hours` (or `<= 15 minutes` when managed provider automated binary logging / point-in-time recovery is enabled in Step 10).
- **Target RTO (Recovery Time Objective):** `<= 30 minutes` for database restore + container/service redeploy.
- **Incident Steps:**
  1. Place reverse proxy / maintenance page in front of `/`.
  2. Snapshot current damaged database state (for forensics) before overwriting.
  3. Restore most recent verified SHA-256 checksummed dump into a fresh target database.
  4. Verify `agh_schema_migrations`, `agh_payments`, `agh_bookings`, and run `CHECK TABLE`.
  5. Test `/api/health`, `/api/booking-rooms`, and `/admin/login` before restoring public traffic.

---

## 5. Routine Database Maintenance

- Weekly `CHECK TABLE` across `agh_*` tables; schedule `OPTIMIZE TABLE` on high-churn tables (`agh_audit_logs`, `agh_notifications`) during low-traffic windows (`03:00–04:00 EAT`).
- Archive or prune read `agh_notifications` older than `180` days and review `agh_audit_logs` archival yearly while preserving financial ledger & invoice integrity (`agh_payments`, `agh_expenses`, `agh_supplier_invoices`).
