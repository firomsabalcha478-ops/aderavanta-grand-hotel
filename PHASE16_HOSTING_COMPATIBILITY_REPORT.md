# PHASE 16 — HOSTING COMPATIBILITY VERIFICATION REPORT
**Target Stack:** **Render Web Service (Node.js)** + **Render Persistent Disk** + **DigitalOcean Managed MySQL**  
**Repository / Branch:** `origin` (`firomsabalcha478-ops/aderavanta-grand-hotel.git`), `master` (HEAD `58d88d3` + uncommitted Phase 12–16 changes)  
**Mode:** Read-Only Verification & Planning — **No hosting purchased, no deployment, no production database modifications, no live Chapa activation, no code mutations applied.**

---

## 1. Executive Compatibility Summary

| Requirement | Status | Summary of Findings |
| --- | --- | --- |
| **1. Node.js 24 Compatibility** | **Compatible (Pin Needed)** | Verified running locally on Node `v24.22.1` (`npm 11.19.1`) with `104/104` unit tests and `15/15` MySQL integration tests passing. Add `"engines": { "node": ">=24 <25" }` in `package.json` (or `NODE_VERSION=24` / `.node-version`) so Render builds on Node 24. |
| **2. Express 5 Compatibility** | **Compatible** | `express@5.3.0` (`engines: >=18`) and `mysql2@3.26.0` (`engines: >=8.0`) are already running without issues on Node `v24.22.1`; `package-lock.json` is present. |
| **3. `PORT` & `0.0.0.0` Binding** | **Needs Explicit `'0.0.0.0'`** | `PORT` reads `Number(process.env.PORT) || 3000` (`server.js:12`), compatible with Render's dynamic `PORT=10000`. However, `listenApplication()` (`server.js:58-63`) omits host in production (`app.listen(PORT, onListening)`). Change to `app.listen(PORT, '0.0.0.0', onListening)` per Render's container proxy requirement. |
| **4. DigitalOcean MySQL SSL** | **Incompatible Without CA Config** | `server.js:135` sets `ssl: process.env.DB_SSL === 'true' ? {} : undefined`. DigitalOcean Managed MySQL uses a private CA not in Node's root trust store, causing `self signed certificate in certificate chain` (`HANDSHAKE_SSL_ERROR`). Update `createPool` to read `DB_SSL_CA` / `DB_SSL_CA_PATH` with `rejectUnauthorized: true`. |
| **5. Environment Variables** | **Mostly Compatible (Additions Needed)** | `.env.production.example` and `assertDatabaseConfiguration()` cover `NODE_ENV`, `TRUST_PROXY`, `DB_*`, `ADMIN_*`, `DEMO_DATA_MODE`, `APP_BASE_URL`, and `CHAPA_*`. Add `DB_SSL_CA` (or `DB_SSL_CA_PATH`), `MENU_IMAGES_DIR`, and `NODE_VERSION` support for Render/DO. |
| **6. Persistent `uploads/menu/` Storage** | **Incompatible Without Custom Path** | `server.js:1101` hardcodes `path.join(__dirname, 'uploads', 'menu')`, while `.gitignore` excludes `uploads/menu/` (`7` local JPEGs, `5,412,955` bytes). Render's build disk is ephemeral; support `MENU_IMAGES_DIR` pointing to Render's Persistent Disk mount (e.g., `/var/data/uploads/menu`) and seed the `7` JPEGs onto the disk. |
| **7. Single-Worker Deployment** | **Compatible (`instances: 1`)** | In-memory `adminSessions` and `customerSessions` (`server.js:106-119`) and in-memory rate limiters require **1** Render Web Service instance (`scaling: 1` / Starter plan). `app.set('trust proxy', 1)` aligns cleanly with Render's single reverse proxy hop. |
| **8. Health Check Endpoint** | **Compatible** | `GET /api/health` (`server.js:1495-1502`) executes `SELECT 1 AS healthy` and returns HTTP `200 {"status":"ok","database":"connected"}` (or `503` if DB is unreachable). Configure Render **Health Check Path** to `/api/health`. |
| **9. GitHub Deploy Compatibility** | **Needs Commit & Push** | Remote points to `github.com/firomsabalcha478-ops/aderavanta-grand-hotel.git` (`master`), `.gitignore` protects `.env*`, and `package-lock.json` exists. Uncommitted Phase 12–16 edits (`SETUP.md`, `index.html`, `package.json`, `server.js`, `server.test.js`, `style.css`, `scripts/production-preflight.js`, reports) must be committed/pushed before Render deploys from GitHub. |
| **10. Production Backup Config** | **Needs Managed MySQL Dump Flags** | DigitalOcean Managed MySQL provides automated daily snapshots/PITR. For external logical backups, pass `--single-transaction --routines --triggers --hex-blob --no-tablespaces --set-gtid-purged=OFF --result-file=...` to avoid Managed MySQL 8 privilege/GTID warnings, plus separate backup of the Render Persistent Disk (`/var/data/uploads/menu`). |

---

## 2. Required Hosting-Specific Code Changes (Pending Approval)

Do **not** deploy until the following minimal changes are reviewed, approved, applied, and tested locally:

### Change A — Support DigitalOcean Managed MySQL CA Certificate (`server.js:135`)
**Current:**
```js
ssl: process.env.DB_SSL === 'true' ? {} : undefined
```
**Required for Render + DigitalOcean Managed MySQL (keeps strict certificate verification `rejectUnauthorized: true`):**
- Accept `DB_SSL_CA` (PEM content pasted into Render secret env, normalizing escaped `\n`) or `DB_SSL_CA_PATH` (file path if mounted), and pass `{ ca, rejectUnauthorized: true }` when `DB_SSL === 'true'`. Fallback cleanly to `{}` only if neither CA var is provided.

### Change B — Explicit `'0.0.0.0'` Host Binding in Non-Dev Mode (`server.js:58-63`)
**Current:**
```js
function listenApplication(onListening, environment = process.env) {
    if (environment.NODE_ENV === 'development') {
        return app.listen(PORT, '127.0.0.1', onListening);
    }
    return app.listen(PORT, onListening);
}
```
**Required for Render:**
```js
return app.listen(PORT, '0.0.0.0', onListening);
```
Ensures Express binds explicitly to IPv4 wildcard `0.0.0.0` on Render's injected `PORT`.

### Change C — Configurable Persistent Upload Directory (`server.js:1101` & `scripts/production-preflight.js`)
**Current:**
```js
const menuImageDirectory = path.join(__dirname, 'uploads', 'menu');
```
**Required for Render Persistent Disk:**
```js
const menuImageDirectory = process.env.MENU_IMAGES_DIR
    ? path.resolve(process.env.MENU_IMAGES_DIR)
    : path.join(__dirname, 'uploads', 'menu');
```
And update `checkMenuAssets()` in `scripts/production-preflight.js` to inspect `process.env.MENU_IMAGES_DIR` when set, so `npm run preflight` validates the mounted disk path on Render.

### Change D — Pin Node.js 24 Runtime (`package.json`)
Add `"engines": { "node": ">=24 <25" }` to `package.json` (and optionally `NODE_VERSION=24` in Render Environment Variables) so Render selects Node 24 LTS consistently with local `v24.22.1`.

### Change E — Update `.env.production.example` Template
Document the Render/DigitalOcean variables: `DB_PORT=25060` (standard DigitalOcean Managed MySQL port, configurable via `DB_PORT`), `DB_SSL=true`, `DB_SSL_CA`, and `MENU_IMAGES_DIR=/var/data/uploads/menu`.

---

## 3. Recommended Render + DigitalOcean Hosting Configuration

| Component | Recommended Setting |
| --- | --- |
| **Render Service Type** | Web Service (`Node`), Single Instance (`Starter`, `0.5 vCPU / 512 MB RAM`, `$7/mo`, **no horizontal autoscaling** due to in-memory sessions) |
| **Render Build Command** | `npm ci` |
| **Render Start Command** | `npm start` (`node server.js`) |
| **Render Health Check Path** | `/api/health` |
| **Render Persistent Disk** | Name: `agh-media`, Mount Path: `/var/data`, Size: `1 GB` (`$0.25/mo`; minimum tier `1 GB`) |
| **Uploads Subdirectory** | `/var/data/uploads/menu` (`MENU_IMAGES_DIR=/var/data/uploads/menu`) |
| **DigitalOcean Managed MySQL** | MySQL 8.x, Standard Single-Node (`1 vCPU / 1 GiB RAM`, `$15/mo`), Trusted Sources restricted to Render outbound IPs (where fixed/allowlisted) + TLS required |
| **Custom Domain & TLS** | Render Managed TLS or Cloudflare Full (Strict) TLS 1.2+ + Gzip/Brotli compression at proxy edge (`TRUST_PROXY=true`) |

---

## 4. Environment Variables Matrix for Render Dashboard

| Variable | Value / Source | Notes |
| --- | --- | --- |
| `NODE_ENV` | `production` | Activates HSTS, `Secure` cookies, prod Chapa checks, and dev-DB blocking. |
| `NODE_VERSION` | `24` *(or `24.22.1`)* | Matches tested local Node runtime. |
| `PORT` | *Injected automatically by Render* (`10000`) | Do not hardcode `3000` in Render if Render injects `PORT`, or set `PORT=10000`. |
| `TRUST_PROXY` | `true` | Enables `app.set('trust proxy', 1)` for Render proxy client IP & `https` detection. |
| `DB_HOST` | DigitalOcean Managed MySQL private/public host | From DO Connection Details. |
| `DB_PORT` | `25060` *(or DO assigned port)* | DO Managed MySQL uses `25060` by default instead of `3306`. |
| `DB_USER` | `agh_prod_app` *(after migrations)* / DO admin during migration | Principle of least privilege at runtime. |
| `DB_PASSWORD` | Strong 32+ char password | Secret variable in Render. |
| `DB_NAME` | `hotel_reservation` *(or DO DB name; must match config)* | Never `hotel_reservation_dev`. |
| `DB_SSL` | `true` | Mandatory for DigitalOcean Managed MySQL. |
| `DB_SSL_CA` | Contents of DO `ca-certificate.crt` | Required after Change A is applied. |
| `MENU_IMAGES_DIR` | `/var/data/uploads/menu` | Points to Render Persistent Disk after Change C is applied. |
| `DEMO_DATA_MODE` | `false` | Disables all demo prices/rooms/items. |
| `ALLOW_DEMO_MENU_SEED` | `false` | Blocks demo menu seeding. |
| `ALLOW_DEMO_ROOM_SEED` | `false` | Blocks demo room seeding. |
| `ADMIN_USERNAME` | Production bootstrap manager username | 3–100 chars. |
| `ADMIN_PASSWORD` | Production bootstrap manager password | 16–256 chars required. |
| `APP_BASE_URL` | `https://<hotel-domain>` | Required for CORS/Origin check & Chapa `callback_url` / `return_url`. |
| `CHAPA_SECRET_KEY` | `CHASECK_TEST-...` first → `CHASECK-...` on sign-off | Secret variable in Render. |
| `CHAPA_WEBHOOK_SECRET` | Strong random secret matching Chapa Dashboard | Secret variable in Render. |

---

## 5. Persistent Storage & Media Migration Plan (`/var/data/uploads/menu`)

1. Attach Render Persistent Disk at `/var/data` and configure `MENU_IMAGES_DIR=/var/data/uploads/menu`.
2. During initial launch setup (before opening traffic), seed the `7` verified local dish JPEGs (`47a24ee7...jpg`, `5b5b6eb7...jpg`, `a53c83b7...jpg`, `1f6dfe0b...jpg`, `eabe78f5...jpg`, `a0561580...jpg`, `dd67e48a...jpg`, `5,412,955` bytes total) into `/var/data/uploads/menu/` and verify checksums + `node scripts/production-preflight.js --strict-prod`.
3. Future manager uploads via `/api/admin/menu/images` will write directly to `MENU_IMAGES_DIR` (`/var/data/uploads/menu/`) and persist across Render Git redeploys.

---

## 6. Security & Backup Alignment Check

- **Security:** Phase 14 strict CSP (`default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com`, zero `'unsafe-inline'`), `httpOnly` + `sameSite: 'strict'` + `secure: true` session cookies, CSRF `Origin` validation, rate limiting, and `scrypt` password hashes remain 100% compatible behind Render TLS.
- **Note on Render Proxy `Host` & `APP_BASE_URL`:** Render sets `Host` to `<app>.onrender.com` or your custom domain and `X-Forwarded-Proto: https`; `enforceOriginAndCsrf` (`server.js:172-217`) allows both `https://<host>` and `APP_BASE_URL`, so both default Render domain tests and custom-domain requests pass CSRF validation without weakening rules.
- **DigitalOcean MySQL Managed Backups:** Rely on DO daily automated backups + point-in-time recovery, supplemented by scheduled external logical dumps using `--single-transaction --routines --triggers --hex-blob --no-tablespaces --set-gtid-purged=OFF --result-file=...`.

---

## 7. Remaining Blockers Before First Controlled Deploy

1. **Approve & apply Changes A–E** (`DB_SSL_CA`, `'0.0.0.0'`, `MENU_IMAGES_DIR`, `engines.node`, `.env.production.example`) + unit test additions and commit/push `master` to GitHub.
2. **Provision DigitalOcean Managed MySQL** (`hotel_reservation` schema created + `ca-certificate.crt` exported + migrations `000`–`011` cleanly applied or imported from verified schema).
3. **Provision Render Web Service (`instances: 1`) + Persistent Disk (`/var/data`)**, upload the `7` menu JPEGs to `/var/data/uploads/menu/`, and verify `node scripts/production-preflight.js --strict-prod` exits `0`.
4. **Onboard real hotel catalog** (official ETB room types, rooms, menu items/prices, and staff accounts) and test Chapa sandbox (`CHASECK_TEST-`) prior to activating live keys.

**Hold Status:** Phase 16 audit complete. Waiting for your explicit approval before modifying code for Changes A–E or taking any infrastructure action.
