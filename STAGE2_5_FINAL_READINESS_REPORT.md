# STAGE 2.5 — FINAL READINESS REPORT
**Project:** Aderavanta Grand Hotel Management System  
**Repository:** `https://github.com/firomsabalcha478-ops/aderavanta-grand-hotel` (`master`)  
**Target Stack:** Render Web Service (Single Instance) + Render Persistent Disk (`/var/data/uploads/menu`) + DigitalOcean Managed MySQL (`DB_SSL=true`)  
**Strict Boundaries Observed:** **Zero purchases, zero infrastructure provisioning, zero deployments, zero modifications to `hotel_reservation`, zero live Chapa payments activated, and zero Git commits or pushes executed.**

---

## 1. Executive Resolution Summary

| Hosting Concern | Resolution Status | Outcome |
| --- | --- | --- |
| **1. Session Persistence** | **Resolved in Code & Verified in MySQL (`hotel_reservation_dev`)** | Replaced volatile memory-only session reliance with a MySQL-backed write-through session store (`agh_sessions` table via additive migration `20261231_012_persistent_sessions`). Stores SHA-256 `token_hash` values, survives server restarts/deploys, and preserves `HttpOnly`, `SameSite=Strict`, `Secure` (`NODE_ENV=production`), TTL, idle timeout, and account-deactivation revocation. |
| **2. Render Networking & Outbound IPs** | **Documented & Clarified** | Verified Render's official regional egress model (Oregon, Ohio, Virginia, Frankfurt, Singapore): default services use **shared regional CIDR ranges** (retrieved after creation via Render Dashboard → **Connect → Outbound** or `GET /v1/services/{serviceId}/outbound-ips`), distinct from **Dedicated Outbound IPs** (Pro workspace+, 3 static IPv4s, **not purchased**). Documented exact DigitalOcean **Trusted Sources** rules and cross-tenant TLS defense. |
| **3. Persistent Disk & Media (`/var/data/uploads/menu`)** | **Verified & Documented** | Confirmed Render's block-storage **single-instance mount constraint** (`instances: 1`), expected **brief deployment swap downtime** (container stop → unmount → remount), backup/recovery commands, and checksum integrity for all **7** local menu JPEGs (`5,412,955` bytes). |

---

## 2. Session Persistence Findings & Corrections Implemented

### 2.1 Findings
- Previously, `adminSessions` and `customerSessions` (`server.js:108,111`) stored active sessions exclusively in Node.js process RAM, which meant any Render deploy, container swap, or crash signed out all staff and guests immediately.
- Modifying this cleanly required keeping L1 in-memory `Map` compatibility while backing every session in MySQL (`hotel_reservation_dev` / production `hotel_reservation` upon launch).

### 2.2 Corrections Implemented ([server.js](file:///C:/Users/USER/Desktop/grand/server.js), [server.test.js](file:///C:/Users/USER/Desktop/grand/server.test.js), [mysql.integration.test.js](file:///C:/Users/USER/Desktop/grand/mysql.integration.test.js))
1. **Additive Migration `20261231_012_persistent_sessions` (`server.js:936-955`):**
   - Creates `agh_sessions` (`token_hash CHAR(64) PRIMARY KEY`, `session_scope ENUM('admin','customer')`, `subject_id BIGINT UNSIGNED NULL`, `payload_json JSON`, `expires_at_ms BIGINT UNSIGNED`, `last_activity_ms BIGINT UNSIGNED`, `created_at`, `updated_at`, plus indexes `ix_agh_sessions_scope_subject` and `ix_agh_sessions_expires`).
   - **Never stores raw session cookies in the database:** hashes every cookie token with `SHA-256` via `hashSessionToken()`.
2. **Write-Through Persistence & Cold-Start Hydration (`server.js:121-139, 1265-1385`):**
   - Admin login (`POST /api/admin/login`), customer register (`POST /api/customer/register`), customer login (`POST /api/customer/login`), and customer profile update (`PATCH /api/customer/profile`) write through to `agh_sessions` alongside L1 Maps.
   - `getSession(req)` and `getCustomerSession(req)` check L1 cache first (preserving sliding idle timeouts + `60s` throttled DB activity sync), and on L1 cache miss (e.g., server restart or container swap) recover the session transparently from `agh_sessions` if neither `expires_at_ms` nor idle timeout has elapsed.
   - Logout (`POST /api/admin/logout`, `POST /api/customer/logout`), customer password change (`PATCH /api/customer/password`), customer deactivation (`PATCH /api/admin/customers/:id`), and staff deactivation/password/role changes (`PATCH /api/admin/staff/:id`) revoke both L1 Maps and `agh_sessions` rows immediately.
   - Preserves cookie security attributes: `httpOnly: true`, `sameSite: 'strict'`, `path: '/'`, and `secure: process.env.NODE_ENV === 'production'`.
3. **Production DB Guard Maintained:** Applied only to `hotel_reservation_dev`; **`hotel_reservation` remains untouched (`24` tables)**.

---

## 3. Render Outbound Networking & DigitalOcean Trusted Sources Guide

### 3.1 Shared Regional Outbound CIDRs vs. Dedicated Static IPs
| Feature | Default Render Shared Outbound Ranges (`Starter` Plan) | Render Dedicated Outbound IPs (`Pro` Add-On — NOT Purchased) |
| --- | --- | --- |
| **Network Scope** | Shared CIDR pool for all Render customers in the selected region (`Oregon`, `Ohio`, `Virginia`, `Frankfurt`, `Singapore`). | **3 exclusive static IPv4 addresses** reserved solely for your workspace in one region. |
| **Static Assignment** | Service stays within its region's shared CIDR ranges (CIDRs can occasionally expand/rotate by region). | Fixed IPs managed in **Networking → Dedicated IPs** (Render Pro workspace+). |
| **Where Exact CIDRs Appear** | Visible **only after service creation** in Render Dashboard → **Service → Connect → Outbound** tab, or `GET https://api.client.render.com/v1/services/{serviceId}/outbound-ips`. | Listed under **Networking → Dedicated IPs**. |
| **DigitalOcean Trusted Sources Impact** | Must add all region outbound CIDRs copied from Render's **Connect → Outbound** tab (supports up to `100` entries in DigitalOcean Managed MySQL **Trusted Sources**). | Only those `3` workspace-exclusive IPs need allowlisting. |
| **Critical Security Implication** | Because other Render tenants in that region share the same outbound CIDRs, **IP allowlisting alone does NOT isolate our app**. Strong `32+` char `DB_PASSWORD`, least-privilege `agh_prod_app`, and strict `DB_SSL=true` CA verification (`rejectUnauthorized: true`) remain the primary defense. | Isolates network-level DB ingress strictly to your workspace's 3 IPs + TLS/password auth. |

### 3.2 Recommended DigitalOcean Trusted Sources Procedure (Without Buying Dedicated IPs)
1. Provision Render Web Service and DigitalOcean Managed MySQL in geographically close regions (e.g., **Frankfurt / EU** for lowest latency to Ethiopia, or nearest supported matching region).
2. In Render Dashboard, open **Service → Connect → Outbound** and copy every IPv4 CIDR listed for that service.
3. In DigitalOcean Control Panel → **Databases → Cluster → Settings → Trusted Sources**, add those Render CIDR blocks (and remove any broad `0.0.0.0/0` temporary rule once verified).
4. Enable TLS with downloaded `ca-certificate.crt` (`DB_SSL=true`, `DB_SSL_CA=<PEM>`), rejecting unencrypted or unverified connections (`rejectUnauthorized: true`).

---

## 4. Persistent Disk Architecture (`/var/data/uploads/menu`)

- **Single-Instance Mount Constraint (`instances: 1`):** Render Persistent Disks attach to **one VM/container at a time**. Horizontal autoscaling (`>1` instance) is unsupported with an attached disk and must remain disabled (`instances: 1`). *(Notably, rate-limit Maps `loginAttempts`, `customerLoginAttempts`, etc. in `server.js` also expect a single instance).*
- **Expected Redeployment Downtime:** Because Render cannot mount a block volume on two containers simultaneously during a rolling swap, every deploy/restart with `/var/data/uploads/menu` attached stops the existing container, unmounts the disk, attaches it to the new container, and starts the new instance — causing a brief planned **~15–60 second maintenance window** (no zero-downtime rolling swaps while a persistent disk is attached). Because `agh_sessions` is now backed by MySQL, active guests and staff remain signed in automatically once the new container comes online!
- **All 7 Local Menu JPEGs Preserved (`5,412,955` bytes total):** Verified present in `uploads/menu/` (`47a24ee7...jpg`, `5b5b6eb7...jpg`, `a53c83b7...jpg`, `1f6dfe0b...jpg`, `eabe78f5...jpg`, `a0561580...jpg`, `dd67e48a...jpg`), excluded cleanly by `.gitignore`, and ready for one-time seed upload to `/var/data/uploads/menu` (`0o644`).
- **Image Backup & Recovery Procedure:**
  1. Render Persistent Disks have no zero-cost external object replication by default; schedule periodic tar/archive downloads from `/var/data/uploads/menu` (or mirror uploaded food photos alongside the daily database backup off-host).
  2. Recovery on disk loss/replacement: attach a clean Persistent Disk at `/var/data/uploads/menu`, restore the `uploads/menu/*.jpg` archive (including the `7` verified SHA-256 baseline JPEGs listed in `PRODUCTION_DEPLOYMENT_CHECKLIST.md`), and confirm `node scripts/production-preflight.js` outputs `"ok": true`. *(Optional future enhancement: migrate food media to S3/Cloudflare R2 + Redis/MySQL session store to unlock stateless zero-downtime deploys).*

---

## 5. Verification Tests Executed (Post-Edit)

| Test Suite / Verification | Scope | Observed Result |
| --- | --- | --- |
| **Syntax Checks (`node --check`)** | `server.js`, `server.test.js`, `mysql.integration.test.js` | **Passed (`0` errors)** |
| **Preflight (`npm run preflight`)** | Menu assets, HTML CSP, `.gitignore` | **Passed (`ok: true`, `16/16` menu images, `0` inline scripts/styles)** |
| **Unit & Security Suite (`npm test`)** | `NODE_ENV=test DEMO_DATA_MODE=false` | **106/106 Passed** (includes new `Stage 2.5 MySQL-backed persistent sessions` unit test, `1,803.1 ms`) |
| **MySQL Integration Suite (`npm run test:integration`)** | Live MariaDB `hotel_reservation_dev` | **16/16 Passed** (includes live `20261231_012_persistent_sessions` restart survival + deactivation revocation test, `8,348.4 ms`) |
| **Dependency Audit (`npm audit --json`)** | `74` production dependencies | **0 Vulnerabilities** |
| **Database Integrity (`CHECK TABLE`)** | `hotel_reservation_dev` & `hotel_reservation` | **`hotel_reservation_dev`: `40/40 OK` (`0` orphans); `hotel_reservation`: `24/24 OK` (`rooms: 0`, `bookings: 0`, `menu: 0`, `staff: 0` — UNTOUCHED)** |
| **5-Viewport Chrome & Security QA** | `/`, `/reviews`, `/account`, `/admin/login`, `/admin` (`375–1440px`) | **25/25 `overflow: false`**, `37/37` visible homepage images loaded, cart `0 → 1`, `/api/health` `200`, CSRF cross-origin `403`, unauth `/admin` `302`, **`0` console errors, `0` CSP violations** |

---

## 6. Remaining Risks & Stage 3 Readiness Recommendation

### Remaining Risks
1. **Uncommitted Stage 2 / 2.5 Workspace Files:** Stage 2 report (`STAGE2_HOSTING_PREPARATION_REPORT.md`), Stage 2.5 report (`STAGE2_5_FINAL_READINESS_REPORT.md`), and the Stage 2.5 persistent-session edits (`server.js`, `server.test.js`, `mysql.integration.test.js`) remain intentionally uncommitted locally per Stage 2.5 strict rules (`No Git commits or pushes`) — these must be committed and pushed to `origin/master` before Render builds Stage 3!
2. **Database Migration Delta (`10` Pending Migrations `003`–`012`, NOT Applied to Production):** `hotel_reservation_dev` sits at `40` tables / `13` migrations (`20261203_000`–`20261231_012`), while `hotel_reservation` remains untouched at `24` tables / `3` migrations (`20261203_000`–`002`). Upon authorized Stage 3 cutover, `hotel_reservation` will upgrade to **`40` tables** (including `agh_sessions`).
   *(Note: [PRODUCTION_DATABASE_MIGRATION_PLAN.md](./PRODUCTION_DATABASE_MIGRATION_PLAN.md) and [PRODUCTION_DEPLOYMENT_CHECKLIST.md](./PRODUCTION_DEPLOYMENT_CHECKLIST.md) were synchronized in Stage 2.7 to reflect `003`–`012` and `40` tables.)*
3. **In-Memory Rate Limiters (`loginAttempts`, etc.) & Brief Disk Deploy Window:** Single-instance hosting mitigates rate-limiter state splitting; deploys with the persistent disk attached still incur a brief ~15–60s restart swap (though sessions no longer drop!).
4. **Shared Regional Outbound CIDRs on Starter Plan:** DigitalOcean firewall security relies on `DB_SSL=true` CA verification + strong MySQL credentials alongside regional CIDR allowlisting.

### Stage 3 Readiness Recommendation
- **Recommendation:** **READY FOR STAGE 3 AUTHORIZATION** (all three hosting architecture concerns are cleanly resolved or safely documented and verified against `hotel_reservation_dev`).
- **Pre-Stage 3 Action Required First:** Upon your explicit approval, commit & push the verified Stage 2.5 session-persistence changes to `origin/master`, then execute controlled Stage 3 provisioning (DigitalOcean Managed MySQL → Render Service + Persistent Disk `/var/data/uploads/menu` → CIDR allowlist + secrets → migrations `003`–`012` on `hotel_reservation` → upload `7` JPEGs → real hotel data onboarding).
