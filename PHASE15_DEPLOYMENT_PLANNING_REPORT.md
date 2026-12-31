# PHASE 15 — PRODUCTION DEPLOYMENT PLANNING REPORT
**Project:** Aderavanta Grand Hotel Management System  
**Branch:** `master`  
**Mode:** Deployment Planning Only — **Zero purchases made, zero DNS modifications, zero deployments, zero production DB (`hotel_reservation`) changes, zero live payment activations.**

---

## 1. Hosting Evaluation & Provider Comparison

Because `adminSessions` and `customerSessions` run in Node.js memory (`instances: 1`) and `7` local dish photographs reside in `uploads/menu/`, the production host **must** support:
- Always-on Node.js 24 LTS (`1` persistent worker, no serverless auto-sleep/scale-to-zero)
- Persistent writable SSD volume mounted at `uploads/menu/`
- MySQL 8 / MariaDB 10.6+ with TLS (`DB_SSL=true`) and automated daily backups
- HTTPS / Custom Domain with reverse proxy (`TRUST_PROXY=true`, Gzip/Brotli compression)

### Provider Comparison (Evaluated Without Purchasing)

| Hosting Architecture | Compute & Persistent Storage | Database | Estimated Monthly Cost (USD) | Operational Tradeoffs |
| --- | --- | --- | --- | --- |
| **Option 1 (Recommended): Render Starter + DigitalOcean Managed MySQL + Cloudflare DNS** | Render Starter (`0.5 vCPU`, `512 MB RAM`, `$7/mo`) + `1–5 GB` Persistent Disk (`$0.25/GB/mo` ≈ `$1.25/mo`) | DigitalOcean Standard Single-Node Managed MySQL (`1 vCPU`, `1 GiB RAM`, automated daily backups + TLS, `$15/mo`) | **~$23 – $25 / month** *(+$0 Cloudflare Free DNS/WAF + ~$1/mo amortized domain)* | **Best balance for first launch:** managed OS/TLS, automatic MySQL snapshots, persistent disk prevents `uploads/menu/` loss on redeploy; DB HA standby costs `+$15/mo` later. |
| **Option 2: Railway Project (Pro Credit Model: Node Service + MySQL Volume)** | Metered usage: Node (`0.5 vCPU`, `512 MB RAM` ≈ `$10/mo`) + App Volume (`1 GB` ≈ `$0.15/mo`) | Railway MySQL (`0.25 vCPU`, `256 MB RAM`, `5 GB` volume ≈ `$8.25/mo`) | **~$18.50 – $22 / month** *(Pro base `$20/mo` usage credit covers baseline load)* | Very fast Git-based deploys and unified project dashboard; however, MySQL backups must be scripted (`mysqldump`) externally and variable billing scales under heavy traffic. |
| **Option 3: Single Cloud VPS (Hetzner CX23 Ubuntu LTS + Nginx + MariaDB + S3 Backups)** | Hetzner CX23 (`2 vCPU`, `4 GB RAM`, `40 GB NVMe`, `€5.49/mo` + IPv4 `€0.50/mo` ≈ `$6.50–$7/mo`, VAT excl.) + Certbot TLS (`$0`) | Local MariaDB 10.6+ (`$0`) + Hetzner automated snapshots (`+20%` ≈ `$1.30/mo`) + external S3/B2 backup vault (`~$2/mo`) | **~$10 – $15 / month** | Highest compute-per-dollar and full control (`systemd`, Nginx `gzip`/`brotli`), but hotel/IT team owns Linux security patching, firewall (`ufw`), and database administration. |

**Recommendation for First Controlled Launch:** **Option 1 (Render Starter + DigitalOcean Managed MySQL)** for lowest sysadmin risk and automated MySQL backups (`~$23–$25/mo`), or **Option 3 (Hetzner CX23 + Nginx + MariaDB)** (`~$10–$15/mo`) if an administrator maintains the Linux VPS.

---

## 2. Recommended Production Architecture

```text
[ Guests & Hotel Staff ]
          │  HTTPS (TLS 1.2+, HSTS, Port 443)
          ▼
[ Cloudflare DNS / Edge TLS + Nginx Reverse Proxy ]
   ├─ Terminates SSL, forwards X-Forwarded-Proto & X-Forwarded-For (TRUST_PROXY=true)
   ├─ Applies Gzip / Brotli compression to HTML / style.css (99.1 KB) / JS (83.5–210.6 KB)
   └─ Routes traffic to single-worker upstream (127.0.0.1:3000)
          │
          ▼
[ Node.js 24 LTS / Express 5 (server.js + inventory.js) — instances: 1 ]
   ├─ In-memory sessions (adminSessions 8h/2h idle, customerSessions 24h/6h idle)
   ├─ Strict CSP (no 'unsafe-inline' in script-src OR style-src), CSRF Origin/SameSite=Strict
   ├─ Local Media Mount: persistent SSD at <app>/uploads/menu/ (7 verified dish JPEGs)
   └─ Outbound HTTPS: Chapa API (api.chapa.co) + webhook receiver (/api/payments/chapa/webhook)
          │
          ├─► [ Managed MySQL / MariaDB (DB_SSL=true) ]
          │      └─ Database: hotel_reservation (39 tables after 003–011 migrations)
          │         Runtime user: agh_prod_app (SELECT, INSERT, UPDATE, DELETE)
          │
          └─► [ Automated Daily Off-Host Backups (02:00 EAT) ]
                 └─ UTF-8 mysqldump (--result-file=) + SHA-256 checksum + persistent media copy
```

- **Environment Variables Contract:** Managed strictly via host secret store matching [.env.production.example](file:///C:/Users/USER/Desktop/grand/.env.production.example) (`NODE_ENV=production`, `DB_NAME=hotel_reservation`, `DB_SSL=true`, `TRUST_PROXY=true`, `DEMO_DATA_MODE=false`, `ALLOW_DEMO_MENU_SEED=false`, `ALLOW_DEMO_ROOM_SEED=false`, `ADMIN_PASSWORD` `16–256` chars, `APP_BASE_URL=https://<hotel-domain>`).

---

## 3. Production Database Migration & Verification Sequence

Per [PRODUCTION_DATABASE_MIGRATION_PLAN.md](file:///C:/Users/USER/Desktop/grand/PRODUCTION_DATABASE_MIGRATION_PLAN.md), `hotel_reservation` is currently at **`24` tables / `3` migrations (`20261203_000`–`20261203_002`)** vs `hotel_reservation_dev` (`39` tables / `12` migrations `20261203_000`–`20261215_011`).

**Controlled Execution Sequence (Hold Until Approval):**
1. **Maintenance Gate:** Keep public proxy closed to normal traffic during cutover.
2. **Pre-Migration Backup:** Capture consistent UTF-8 snapshot of `hotel_reservation` via `mysqldump --single-transaction --routines --triggers --hex-blob --result-file=...` and verify restoration into `hotel_reservation_restore_test`.
3. **Strict Preflight:** Run `node scripts/production-preflight.js --strict-prod` against production environment secrets; require `"ok": true`.
4. **Apply Pending Additive Migrations (`003`–`011`):** Start `server.js` once with migration credentials (`CREATE, ALTER, INDEX, REFERENCES`). Server applies all `9` pending additive migrations (`15` new tables, `24` new columns, `3` decimal monetary type upgrades, `26` FKs, `71` indexes) idempotently.
5. **Post-Migration Verification:**
   - Query `agh_schema_migrations`: verify `12` rows (`20261203_000` through `20261215_011`).
   - Run `SHOW TABLES` (`39` tables) and `CHECK TABLE` across all `39` tables (`OK`).
6. **Privilege Lock-Down:** Switch runtime `DB_USER` to least-privilege `agh_prod_app` (`SELECT, INSERT, UPDATE, DELETE`) for normal operation.

---

## 4. Chapa Payment Integration Plan

Reviewed directly in [SANDBOX_TESTING.md](file:///C:/Users/USER/Desktop/grand/SANDBOX_TESTING.md) and [server.js](file:///C:/Users/USER/Desktop/grand/server.js#L2810-L3534):

1. **Initialization & Security Guardrails:**
   - `POST /api/customer/payments/chapa/init` creates a 30-minute pending intent in `agh_payment_intents` (`tx_ref = AGHCHAPA-...`) for the exact server-computed remaining `balanceDue` in `ETB`.
   - `chapaSandboxGuardError()` blocks `CHASECK-` live keys outside `NODE_ENV=production`.
2. **Callback & Return URLs (`/api/admin/chapa/status`):**
   - **Webhook `callback_url`:** `https://<hotel-domain>/api/payments/chapa/webhook`
   - **Customer `return_url`:** `https://<hotel-domain>/account?chapa_tx_ref={tx_ref}`
   - Never trusts redirect query parameters; `/account` invokes `POST /api/customer/payments/chapa/verify`, and webhook verifies `chapa-signature` / `x-chapa-signature` HMAC-SHA256 using `crypto.timingSafeEqual`.
3. **Server-Side Verification & Reconciliation (`verifyAndFinalizeChapaIntent`):**
   - Queries Chapa `GET /transaction/verify/<tx_ref>`, checks exact `tx_ref`, `currency === 'ETB'`, and `verifiedAmount === intent.amount` (rejects mismatches with `409` and `gateway_status = 'mismatch_rejected'`).
   - Acquires transactional row locks (`FOR UPDATE` on `agh_payment_intents` and `agh_bookings`), records one `RCPT-...` row in `agh_payments` (`method = 'Chapa'`, `reference_code = txRef`), updates `agh_bookings.payment_status`, logs `chapa_payment_verified` in `agh_audit_logs`, and prevents duplicate credits via `alreadyProcessed: true`.
   - **Late payment handling:** If a Chapa payment succeeds after booking cancellation/rejection/no-show, payment is logged with `'Late Chapa payment on cancelled booking — refund review required'` for staff reconciliation.
4. **Go-Live Chapa Activation Protocol (When Approved):**
   - First verify Scenario A–D from [SANDBOX_TESTING.md](file:///C:/Users/USER/Desktop/grand/SANDBOX_TESTING.md) using `CHASECK_TEST-...` on the HTTPS staging/production URL (`npm run chapa:check`).
   - Only after explicit business sign-off, swap `CHAPA_SECRET_KEY` to `CHASECK-...` live key, set live `CHAPA_WEBHOOK_SECRET`, register `https://<hotel-domain>/api/payments/chapa/webhook` in Chapa Live Mode, and execute one small verification payment + refund audit.

---

## 5. Controlled Deployment & Rollback Strategy

### Step-by-Step Deployment Sequence
1. Provision chosen host + TLS reverse proxy + Managed MySQL (`hotel_reservation`) + persistent `uploads/menu/` mount (per [PRODUCTION_DEPLOYMENT_CHECKLIST.md](file:///C:/Users/USER/Desktop/grand/PRODUCTION_DEPLOYMENT_CHECKLIST.md)).
2. Configure production environment variables and verify `node scripts/production-preflight.js --strict-prod` exits `0`.
3. Execute pre-migration UTF-8 backup and run database migration step (Section 3).
4. Sync all **7** verified local JPEG files to `<app>/uploads/menu/` and confirm exact SHA-256 checksums (`total 5,412,955` bytes).
5. Start single-worker Node (`instances: 1`, `NODE_ENV=production node server.js`), verify `GET https://<hotel-domain>/api/health` returns `200 {"status":"ok","database":"connected"}` and strict CSP / HSTS headers.
6. Sign into `/admin/login` with bootstrap `ADMIN_USERNAME`/`ADMIN_PASSWORD` and configure official Room Types, ETB rates, room numbers, approved restaurant dishes/prices (`is_demo = false`), and department staff accounts.
7. Validate Chapa sandbox flow → obtain business approval → enable live Chapa keys + monitor `/api/health` and daily backups.

### Rollback Summary ([PRODUCTION_ROLLBACK_PLAN.md](file:///C:/Users/USER/Desktop/grand/PRODUCTION_ROLLBACK_PLAN.md))
- **Code-Only Issue (`<= 5 min`):** Stop Node, deploy prior verified Git commit/image (`npm ci --omit=dev`), confirm `uploads/menu/*.jpg` intact, restart `instances: 1`.
- **Database/Migration Issue (`<= 30 min`):** Stop Node immediately, take forensic dump, verify SHA-256 checksum of pre-migration dump, restore `hotel_reservation` via `mysql ... < agh-prod-pre-p14.sql`, verify `CHECK TABLE` + `20261203_000`–`002`, restart prior release.

---

## 6. Remaining Pre-Launch Risks & Prerequisites

1. **Zero Production Business Data Yet:** `hotel_reservation` contains `0` rooms, `0` room types, `0` menu items, and `0` staff — all must be entered via `/admin` before opening bookings to guests.
2. **Single-Worker Session Constraint:** `adminSessions` and `customerSessions` are in-memory (`instances: 1` required; process restarts sign out users until Redis/MySQL session storage is added in a future phase).
3. **No Outbound SMTP / Transactional Email:** Confirmations and resets rely on portal notifications (`agh_notifications`), booking reference/phone lookup, and manual staff workflows.
4. **Proxy-Dependent Compression & TLS Validation:** Gzip/Brotli and TLS termination depend on Nginx/Cloudflare proxy configuration (`TRUST_PROXY=true`, `DB_SSL=true`).
5. **Uncompressed Local Dish JPEGs (`~700–844 KB` each):** Validated functional, though progressive re-encoding (`~150–250 KB`) can improve mobile loading speeds post-launch.

**Launch Status:** Planning complete and verified. **Awaiting explicit user approval before any hosting provisioning, DNS setup, production DB migration, deployment, or live Chapa activation.**
