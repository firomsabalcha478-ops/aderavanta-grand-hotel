# STAGE 2 — HOSTING PREPARATION REPORT
**Project:** Aderavanta Grand Hotel Management System  
**Repository:** `https://github.com/firomsabalcha478-ops/aderavanta-grand-hotel`  
**Verified Release Commit (`master` / `origin/master`):** `3b26dd470acaf5f9a79f060448d29149773465bc`  
**Target Stack:** Render Web Service (`instances: 1`) + Render Persistent Disk (`/var/data/uploads/menu`) + DigitalOcean Managed MySQL (`DB_SSL=true`)  
**Execution Boundaries Respected:** **Zero purchases made, zero hosting created, zero deployments run, zero migrations executed against `hotel_reservation`, zero live Chapa payments activated, zero Git commits/pushes added, zero credentials exposed.**

---

## 1. Infrastructure Compatibility Assessment

| Target Component | Codebase Verification Result | Status |
| --- | --- | --- |
| **Render Web Service (Node 24 + Express 5)** | `package.json` pins `"engines": { "node": ">=24 <25" }`, `express@5.3.0` supports `>=18`, `listenApplication()` honors `process.env.PORT` and binds `'0.0.0.0'` in `NODE_ENV=production`. | **Compatible** |
| **Single-Worker & Persistent Sessions** | Resolved via Stage 2.5 migration `20261231_012_persistent_sessions` (`agh_sessions`, SHA-256 token hashes): admin and customer sessions persist in MySQL across Render restarts while `instances: 1` protects single-disk mount & rate limiters. | **Compatible (Persistent Sessions + Single Instance)** |
| **DigitalOcean Managed MySQL + SSL** | `mysql2@3.26.0` (`charset: 'utf8mb4'`, `connectionLimit: 10`), `resolveDatabaseSslConfig()` supports `DB_SSL_CA` (normalized `\n`) and `DB_SSL_CA_PATH` with strict `rejectUnauthorized: true`. | **Compatible** |
| **Cross-Cloud Networking (Render ↔ DigitalOcean)** | Because Render and DigitalOcean are separate cloud providers, DigitalOcean **private VPC networking is not directly reachable from Render**. Render must connect via DigitalOcean's **public TLS hostname (`port 25060`)** protected by `DB_SSL=true`, `DB_SSL_CA`, and DigitalOcean **Trusted Sources** allowlisting Render's **shared regional outbound IP CIDR ranges** (no dedicated IP add-on purchased). | **Compatible via Public TLS + Regional CIDR Allowlist** |
| **Render Persistent Disk (`/var/data/uploads/menu`)** | `resolveMenuImageDirectory()` uses `MENU_IMAGES_DIR` directly when set (`start()` calls `fs.mkdir(..., { recursive: true })`); `/api/admin/menu/images` writes `0o644` files there and `/menu-images/:filename` serves from it cleanly. | **Compatible** |

---

## 2. Render Preparation Results

Verified directly from [package.json](file:///C:/Users/USER/Desktop/grand/package.json), [server.js](file:///C:/Users/USER/Desktop/grand/server.js), and [PHASE17_HOSTING_IMPLEMENTATION_REPORT.md](file:///C:/Users/USER/Desktop/grand/PHASE17_HOSTING_IMPLEMENTATION_REPORT.md):

| Render Setting | Recommended Configuration | Verified Behavior |
| --- | --- | --- |
| **Repository / Branch** | `firomsabalcha478-ops/aderavanta-grand-hotel` / `master` (`3b26dd4`) | Clean fast-forward release commit pushed in Stage 1. |
| **Runtime & Node Version** | Node `24` (pinned via `package.json` `engines: >=24 <25`; optionally `NODE_VERSION=24`) | Matches local tested runtime (`v24.22.1`, `105/105` unit + `15/15` MySQL integration tests passing). |
| **Build Command** | `npm ci --omit=dev` *(or `npm ci`)* | Installs `dotenv@18.0.10`, `express@5.3.0`, `mysql2@3.26.0` (`package-lock.json` lockfile v3 verified; `0` npm audit vulns). |
| **Start Command** | `npm start` (`node server.js`) | Runs `assertDatabaseConfiguration()`, `createSchema()`, `runMigrations()`, `fs.mkdir(menuImageDirectory)`, and listens on `0.0.0.0:PORT`. |
| **Instance Scaling** | **`1` Instance (`Starter`, `0.5 vCPU / 512 MB RAM`)** | Required by Render Persistent Disk single-instance mount & in-memory rate limiters; `agh_sessions` in MySQL preserves logins across brief deploy restarts. |
| **PORT & Host Binding** | Render injects `PORT` (default fallback `10000` in `.env.production.example`) | `listenApplication()` executes `app.listen(port, '0.0.0.0', ...)` whenever `NODE_ENV !== 'development'`. |
| **Health Check Path** | `/api/health` | Verified live (`HTTP 200 {"status":"ok","database":"connected"}`), executes lightweight `SELECT 1 AS healthy` (`503` on DB failure), exposes zero sensitive diagnostics. |
| **Persistent Disk** | Disk Name: `agh-menu-media`, **Mount Path: `/var/data/uploads/menu`**, Size: **`1 GB`** | Pair with `MENU_IMAGES_DIR=/var/data/uploads/menu`. Seed the 7 local JPEGs after mount; expect ~15–60s deploy swap downtime. |
| **Edge Proxy Setting** | `TRUST_PROXY=true` | Enables `app.set('trust proxy', 1)` so `req.ip` and HTTPS cookies/headers work behind Render's TLS proxy. |

---

## 3. DigitalOcean Managed MySQL Compatibility Verification

- **MySQL Version Compatibility:** All DDL in `server.js` and `inventory-schema.js` uses InnoDB with `utf8mb4` (`dateStrings: true`, `decimalNumbers: true`) and standard MySQL 8.x syntax. Note: `server.js` uses `CREATE TABLE IF NOT EXISTS` with explicit `PRIMARY KEY` on all `40` tables (matching dev after migration `012`) — compatible with DigitalOcean Managed MySQL's `sql_require_primary_key = ON` default.
- **Required Database Name (`hotel_reservation`):** DigitalOcean clusters create a default database named `defaultdb`, **however `scripts/production-preflight.js --strict-prod` (`line 155`) requires `DB_NAME=hotel_reservation`**. During provisioning, create database `hotel_reservation` on the cluster rather than using `defaultdb`.
- **SSL / CA Certificate Verification:** `resolveDatabaseSslConfig()` (`server.js:123-144`) enforces `rejectUnauthorized: true` whenever `DB_SSL=true`. Download `ca-certificate.crt` from DigitalOcean Control Panel → Databases → Connection Details and supply it via `DB_SSL_CA` (single-line `\n`-escaped or multiline env var) or `DB_SSL_CA_PATH`.
- **Connection Pooling:** Configured pool limits (`connectionLimit: 10`, `waitForConnections: true`, `queueLimit: 0`, `connectTimeout: 10000`, `enableKeepAlive: true`) stay comfortably within DigitalOcean Single-Node Managed MySQL `max_connections` (`~25–100+`).
- **Database User Privileges:**
  - **Initial Schema Migration Pass (`003`–`012`, not yet executed on production):** Requires `CREATE, ALTER, INDEX, REFERENCES` in addition to `SELECT, INSERT, UPDATE, DELETE` on `hotel_reservation.*`.
  - **Steady-State Runtime User (`agh_prod_app`):** Restrict to `SELECT, INSERT, UPDATE, DELETE` on `hotel_reservation.*` once migrations `20261203_000`–`20261231_012` are applied.
- **Network Access Restrictions (Trusted Sources):** Restrict cluster access via DigitalOcean **Trusted Sources** to Render's **shared regional outbound CIDR ranges** from Render Dashboard → **Service → Connect → Outbound** (shared with same-region Render services unless Dedicated IPs are purchased, so TLS + strong passwords remain primary security).
- **Automated Backup Compatibility:** Use DigitalOcean's built-in automated daily backups + PITR, plus external `mysqldump` backups passing `--single-transaction --routines --triggers --hex-blob --no-tablespaces --set-gtid-purged=OFF --result-file=...` to avoid Managed MySQL 8 privilege errors.

---

## 4. Persistent Storage & Media Readiness (`/var/data/uploads/menu`)

Verified via `npm run preflight` against `scripts/demo-menu-catalog.js` and `uploads/menu/`:
- **Configuration Path:** `resolveMenuImageDirectory()` resolves `MENU_IMAGES_DIR=/var/data/uploads/menu` cleanly without modifying public URLs (`/menu-images/<32-hex>.jpg|png|webp`).
- **Startup & Upload Safety:**
  - `start()` runs `await fs.mkdir(menuImageDirectory, { recursive: true })` (succeeds cleanly when mounted at `/var/data/uploads/menu`).
  - `POST /api/admin/menu/images` enforces `requireRole('manager')`, `5 MB` cap, binary magic-byte checks (JPEG/PNG/WebP), `flag: 'wx'`, and `mode: 0o644` (non-executable permissions, readable by Render container user).
  - `GET /menu-images/:filename` validates `/^[a-f0-9]{32}\.(?:jpg|png|webp)$/` (blocks path traversal), sets `Cache-Control: public, max-age=31536000, immutable`, `Content-Security-Policy: default-src 'none'`, and `Cross-Origin-Resource-Policy: same-origin`.
- **All `7` Local Menu JPEG Files Verified (`5,412,955` bytes total):**
  1. `47a24ee7bb5729cb66cd379498b81ede.jpg` (`783,631` B — *Chechebsa*)
  2. `5b5b6eb7f266f7ff1a35e5bf42275a40.jpg` (`815,017` B — *Ful Medames*)
  3. `a53c83b705092f2ecaf2b4f044ea4e14.jpg` (`797,397` B — *Doro Wat*)
  4. `1f6dfe0bcf975498fecdfd9716addf09.jpg` (`844,474` B — *Beyaynetu*)
  5. `eabe78f5cc8203e38e06e4568ba0e1c4.jpg` (`711,892` B — *Siga Tibs*)
  6. `a0561580111d2409ca69db3823448c22.jpg` (`762,290` B — *Kitfo*)
  7. `dd67e48a142e148e229ebc71bcee3f9e.jpg` (`698,253` B — *Garden Vegetable Burger*)

*(Remaining `9` catalog items reference verified Unsplash HTTPS images allowed by CSP `img-src 'self' https://images.unsplash.com`.)*

---

## 5. Production Environment-Variable Checklist (Secret-Free)

| Env Variable | Required Production Setting | Source / Verification Rule |
| --- | --- | --- |
| `NODE_ENV` | `production` | Required by `assertDatabaseConfiguration()` & `--strict-prod`. |
| `NODE_VERSION` | `24` *(optional if `engines` used)* | Matches `>=24 <25` in `package.json`. |
| `PORT` | Injected by Render (`10000` template default) | Read by `listenApplication()`. |
| `TRUST_PROXY` | `true` | Enables `app.set('trust proxy', 1)` for Render TLS proxy. |
| `DB_HOST` | DigitalOcean Managed MySQL hostname | Never `localhost` in production. |
| `DB_PORT` | `25060` | Default DO Managed MySQL port. |
| `DB_NAME` | `hotel_reservation` | Required by `checkProductionEnv()`; never `hotel_reservation_dev`. |
| `DB_USER` | `agh_prod_app` *(post-migration)* | Dedicated least-privilege MySQL user. |
| `DB_PASSWORD` | Strong 32+ char secret *(unprinted)* | Stored in Render Secret Env Vars. |
| `DB_SSL` | `true` | Required by `checkProductionEnv()` & DO MySQL. |
| `DB_SSL_CA` | Full PEM of DO `ca-certificate.crt` | Verified non-placeholder; keeps `rejectUnauthorized: true`. |
| `MENU_IMAGES_DIR` | `/var/data/uploads/menu` | Matches Render Persistent Disk mount path. |
| `DEMO_DATA_MODE` | `false` | Disables all demo rates/items; enforced by `server.js` prod guard. |
| `ALLOW_DEMO_MENU_SEED` | `false` | Blocks demo menu seeding script. |
| `ALLOW_DEMO_ROOM_SEED` | `false` | Blocks demo room seeding script. |
| `ADMIN_USERNAME` | Production manager username | `3–100` chars. |
| `ADMIN_PASSWORD` | Bootstrap manager password *(16–256 chars)* | Enforced `length >= 16` by `adminConfigured()`. |
| `APP_BASE_URL` | `https://<hotel-domain-or-render-url>` | Must begin with `https://` for Origin check & Chapa callbacks. |
| `CHAPA_SECRET_KEY` | **HOLD / DISABLED** *(or `CHASECK_TEST-...` for sandbox only)* | `server.js` boots safely with Chapa disabled if omitted; `--strict-prod` requires non-placeholder keys when verifying Chapa launch readiness. |
| `CHAPA_WEBHOOK_SECRET` | **HOLD** *(set before enabling Chapa)* | Never activate live `CHASECK-...` without explicit authorization. |

---

## 6. Security Audit Results (Production Hosting Context)

- **HTTPS & HSTS:** `NODE_ENV=production` emits `Strict-Transport-Security: max-age=31536000; includeSubDomains` (`server.js:165-167`), complementing Render's automatic Let's Encrypt TLS termination.
- **Session Cookies:** Both `agh_admin_session` (`8h` max / `2h` idle) and `agh_customer_session` (`24h` max / `6h` idle) enforce `httpOnly: true`, `sameSite: 'strict'`, `path: '/'`, and `secure: process.env.NODE_ENV === 'production'`.
- **CORS & Origin/CSRF Defense:** Application does **not** emit wildcard `Access-Control-Allow-Origin: *`. `enforceOriginAndCsrf()` (`server.js:172-217`) rejects cross-origin `POST/PUT/PATCH/DELETE` and protected `/api/admin*` / `/api/customer*` `GET` calls with HTTP `403`, allowing only the matching `Host` and `APP_BASE_URL` origin (webhook `/api/payments/chapa/webhook` uses HMAC-SHA256 signature verification instead).
- **Content Security Policy:** Verified live on `http://127.0.0.1:3000/api/health`:
  `default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' https://images.unsplash.com data: blob:; connect-src 'self'; frame-src https://www.google.com https://maps.google.com; form-action 'self' https://checkout.chapa.co; frame-ancestors 'self'; object-src 'none'; base-uri 'self'` — zero `'unsafe-inline'` in scripts or styles.
- **Database SSL & Environment Protection:** `DB_SSL=true` enforces `rejectUnauthorized: true` against DigitalOcean CA; `.env*` files are `.gitignore`-protected (`0` secrets tracked in commit `3b26dd4`).
- **Error Handling & Health Exposure:** Generic 500 handler (`server.js:9815-9820`) logs only `error.code || error.name` and returns generic message without stack traces or SQL text. `GET /api/health` returns strictly `{"status":"ok","database":"connected"}` (or `503 {"status":"degraded","database":"disconnected"}`).

---

## 7. Outstanding Configuration Requirements & Architecture Notes

1. **Production Credentials Not Yet Provisioned (HOLD):** No DigitalOcean DB credentials, CA certificate, custom hotel domain, bootstrap production manager password, or live Chapa secrets exist yet — by Stage 2 rule, provisioning cannot begin without authorization.
2. **`scripts/production-preflight.js --strict-prod` vs Disabled Chapa:** Running `--strict-prod` checks for non-placeholder `CHAPA_SECRET_KEY` and `CHAPA_WEBHOOK_SECRET`. If launching initially with online payments disabled, `server.js` still starts cleanly without Chapa keys (logs warning), or `--strict-prod` can be verified using Chapa sandbox (`CHASECK_TEST-`) keys until business sign-off.
3. **Render Outbound IP Allowlisting Caveat:** Verify Render outbound static IP availability on the chosen Render plan/workspace before tightening DigitalOcean Trusted Sources, so DigitalOcean does not block Render's dynamic IPs.
4. **Pending Production DB Migrations (`003`–`012`):** `hotel_reservation` remains cleanly untouched at `24` tables / `3` migrations (`20261203_000`–`002`), while `hotel_reservation_dev` is at `40` tables / `13` migrations (`20261203_000`–`20261231_012`). Starting the server against `hotel_reservation` after provisioning must follow [PRODUCTION_DATABASE_MIGRATION_PLAN.md](file:///C:/Users/USER/Desktop/grand/PRODUCTION_DATABASE_MIGRATION_PLAN.md).

---

## 8. Hosting Cost Considerations (Evaluated, Nothing Purchased)

| Resource | Tier | Estimated Monthly Cost (USD) |
| --- | --- | --- |
| **Render Web Service** | `Starter` (`0.5 vCPU`, `512 MB RAM`, always-on, single instance) | **`$7.00 / mo`** |
| **Render Persistent Disk** | `1 GB` SSD mounted at `/var/data/uploads/menu` (`$0.25/GB`) | **`$0.25 / mo`** |
| **DigitalOcean Managed MySQL** | Standard Single-Node (`1 vCPU`, `1 GiB RAM`, daily backups, TLS) | **`$15.00 / mo`** |
| **DNS & Edge TLS** | Render Managed TLS / Cloudflare Free DNS | **`$0.00 / mo`** *(Domain ~$12/yr extra)* |
| **Estimated Baseline Total** | | **`~$22.25 / month`** *(+$15/mo later if adding HA MySQL standby)* |

---

## 9. Remaining Blockers Before Stage 3 (Controlled Deployment)

- **Authorization Block:** Explicit user approval to purchase/provision DigitalOcean Managed MySQL (`$15/mo`) + Render Starter (`$7/mo`) + Persistent Disk (`$0.25/mo`).
- **Missing Production Infrastructure Inputs:** DigitalOcean `DB_HOST`, `DB_PASSWORD`, `ca-certificate.crt`, custom domain `APP_BASE_URL`, production `ADMIN_USERNAME`/`ADMIN_PASSWORD`, and Stage 3 migration authorization for `hotel_reservation` (`003`–`012`, never yet applied to production).
- **Media Upload Step:** Uploading the `7` JPEG binaries (`5,412,955` bytes) onto the Render Persistent Disk (`/var/data/uploads/menu`) once attached.
- **Official Hotel Business Data:** Entering real room types, ETB nightly rates, room numbers, menu catalog (`is_demo = false`), and staff role accounts in `/admin` prior to public launch.

---

## 10. Recommended Next Steps (Stage 3 — Hold Until Authorized)

1. Authorize hosting provisioning and create the DigitalOcean Managed MySQL 8.x cluster + `hotel_reservation` database + `ca-certificate.crt`.
2. Provision Render Web Service (`master`, `npm ci --omit=dev`, `npm start`, `/api/health`) and attach `1 GB` Persistent Disk at `/var/data/uploads/menu`.
3. Configure environment secrets in Render Dashboard, set DigitalOcean Trusted Sources for Render's outbound IPs, and run `node scripts/production-preflight.js` against `/var/data/uploads/menu`.
4. Seed the `7` verified menu JPEG files to `/var/data/uploads/menu`, execute pre-migration backup & migrations `003`–`012` (`40` tables including `agh_sessions`), restrict runtime DB permissions to `agh_prod_app`, and follow [PRODUCTION_DEPLOYMENT_CHECKLIST.md](file:///C:/Users/USER/Desktop/grand/PRODUCTION_DEPLOYMENT_CHECKLIST.md).
