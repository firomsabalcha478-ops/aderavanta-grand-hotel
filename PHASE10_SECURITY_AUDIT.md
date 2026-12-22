# PHASE 10 — STEP 1: COMPLETE SECURITY AUDIT
## Aderavanta Grand Hotel Management System

**Audit Date:** 2026-12-22  
**Git Baseline Commit:** `7a12857` (`master` — prior Phase 9 baseline `8f450ab`)  
**Node.js / npm:** `v24.22.1` / `11.19.1`  
**Active Audit Database:** `hotel_reservation_dev` (`39` tables verified; production `hotel_reservation` has `24` tables and remains untouched)  
**Dependency Audit (`npm audit`):** **0 vulnerabilities** (`critical: 0`, `high: 0`, `moderate: 0`, `low: 0`, `info: 0`; `74` prod / `75` total packages)

---

## 1. Executive Audit Summary

The existing codebase already implements solid foundational security controls: parameterized `mysql2/promise` prepared statements (`db.execute`), salted `scrypt` password hashing with `crypto.timingSafeEqual`, `HttpOnly; SameSite=Strict` session cookies, strict magic-byte validation for menu image uploads (`5 MB` limit), RBAC enforcement across staff endpoints, server-side pricing/availability transactions, and server-side Chapa verification + HMAC webhook checks.

No **Critical** active remote-code-execution or SQL-injection flaws were found. However, **2 High**, **5 Medium**, **3 Low**, and **2 Informational** security and production-readiness gaps were identified across HTTP security headers/CSP, CSRF origin enforcement, rate limiting & brute-force monitoring, malformed cookie error handling, payment gateway timeouts/HTTPS enforcement, public DB timestamp exposure, and single-process session/process lifecycle management.

---

## 2. Detailed Findings (Areas A–O)

### F-10-001 — Missing Content-Security-Policy (CSP) and Production HSTS Headers
- **Severity:** **High**
- **Audit Categories:** B (XSS Defense-in-Depth), E (Transport & Framing Security)
- **Affected File:** [`server.js`](file:///C:/Users/USER/Desktop/grand/server.js) (`setSecurityHeaders`, lines 132–141)
- **Description:** `setSecurityHeaders` sets `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, and `Permissions-Policy`, but omits `Content-Security-Policy` (CSP), `Cross-Origin-Opener-Policy`, `X-DNS-Prefetch-Control`, and production `Strict-Transport-Security` (HSTS).
- **Potential Business Impact:** Without CSP, any future DOM or stored rendering oversight could execute arbitrary inline/third-party scripts. Without HSTS in production, initial HTTP requests could be downgraded before TLS redirect.
- **Evidence:** Inspected `setSecurityHeaders` in `server.js:132-141` — neither `Content-Security-Policy` nor `Strict-Transport-Security` is set.
- **Recommended Solution:** Add a strict `Content-Security-Policy` (`default-src 'self'`, `script-src 'self'`, `style-src 'self' https://fonts.googleapis.com 'unsafe-inline'`, `font-src 'self' https://fonts.gstatic.com`, `img-src 'self' https://images.unsplash.com data: blob:`, `frame-src https://www.google.com https://maps.google.com`, `connect-src 'self'`, `form-action 'self' https://checkout.chapa.co`, `frame-ancestors 'self'`, `object-src 'none'`, `base-uri 'self'`) and emit `Strict-Transport-Security: max-age=31536000; includeSubDomains` when `NODE_ENV === 'production'`.
- **Verification Method:** Automated HTTP response header tests in `server.test.js` inspecting CSP and production HSTS headers.

### F-10-002 — No Server-Side Origin/Referer CSRF Defense-in-Depth on State-Changing Routes
- **Severity:** **High**
- **Audit Categories:** C (CSRF), J (API Security)
- **Affected File:** [`server.js`](file:///C:/Users/USER/Desktop/grand/server.js) (`setSessionCookie`, `/api/admin/*`, `/api/customer/*`)
- **Description:** Cookie-authenticated endpoints rely exclusively on `SameSite=Strict` cookies and lack server-side `Origin` / `Referer` validation on state-changing HTTP requests (`POST`, `PUT`, `PATCH`, `DELETE`). Additionally, `OPTIONS` preflight / cross-origin requests are not explicitly constrained.
- **Potential Business Impact:** Older clients or relaxed proxy configurations that do not strictly enforce `SameSite=Strict` could allow cross-site state changes using an active customer or staff session cookie.
- **Evidence:** Searched `server.js` and `inventory.js` for `Origin`/`Referer`/CSRF middleware — none exists.
- **Recommended Solution:** Add Express middleware enforcing same-origin `Origin` (and `Referer` fallback when `Origin` is absent) on state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`), explicitly exempting server-to-server signed webhook routes (`/api/payments/chapa/webhook`) and requests with no browser `Origin`/`Referer` where appropriate for CLI/test parity while rejecting mismatched external origins with `403`. Reject cross-origin requests to authenticated APIs.
- **Verification Method:** Automated tests sending `POST`/`PATCH`/`DELETE` requests with mismatched `Origin: https://evil.example` and verifying `403` rejection, while same-origin requests succeed.

### F-10-003 — Unthrottled Public Mutation Endpoints & Missing Login Audit Trail
- **Severity:** **Medium**
- **Audit Categories:** D (Authentication), J (API Abuse), O (Business Logic)
- **Affected File:** [`server.js`](file:///C:/Users/USER/Desktop/grand/server.js) (`checkRateLimit`, `/api/bookings`, `/api/orders`, `/api/customer/register`, `/api/admin/login`, `/api/customer/login`)
- **Description:**
  1. `POST /api/bookings`, `POST /api/orders`, and `POST /api/customer/register` have no rate limiting, allowing automated flooding that locks room inventory (`pending` holds) or fills restaurant queues/customer tables.
  2. `checkRateLimit` keys only on `req.ip`; distributed credential-stuffing across IPs targeting one username/email is unrestricted.
  3. `/api/admin/login` does not write failed/successful login events to `agh_audit_logs` (or structured security logs).
- **Potential Business Impact:** Denial of room inventory via scripted pending bookings, spam orders/registrations, and lack of forensic trail for brute-force staff login attempts.
- **Evidence:** Inspected lines 1401 (`POST /api/bookings`), 1692 (`POST /api/orders`), 2027 (`POST /api/customer/register`), and 3354 (`POST /api/admin/login`) — only `/api/admin/login`, `/api/customer/login`, and status lookups call `checkRateLimit`.
- **Recommended Solution:** Apply bounded rate limiting on public mutations (`/api/bookings`, `/api/orders`, `/api/customer/register`), add secondary per-account login throttling keyed by `ip + normalized username/email`, return standard `Retry-After` headers on `429`, and log sanitized staff login successes/failures to `agh_audit_logs` (never logging passwords).
- **Verification Method:** Automated rate-limit & audit-log regression tests verifying `429` + `Retry-After` and safe audit trail creation.

### F-10-004 — Weak Password Complexity Rules (8-Character Minimum Only) & Missing Self-Service Reset
- **Severity:** **Medium**
- **Audit Categories:** D (Authentication), G (Password Storage)
- **Affected File:** [`server.js`](file:///C:/Users/USER/Desktop/grand/server.js) (`/api/customer/register` line 2030, `/api/customer/password` line 2123, `/api/admin/staff` line 3665)
- **Description:** Passwords for customers and staff accept any 8+ character string (e.g., `"12345678"`, `"password"`). Meanwhile, bootstrap manager password in `adminConfigured()` (`server.js:1051`) requires 16–256 chars. There is also no automated self-service password reset token flow (staff/manager resets staff passwords via admin portal).
- **Potential Business Impact:** Staff with elevated roles (`accountant`, `reception`, `inventory_manager`) could set trivial passwords susceptible to guessing.
- **Evidence:** `server.js:2030`, `server.js:2123`, `server.js:3665` check only `password.length >= 8 && password.length <= 256`.
- **Recommended Solution:** Enforce a helper `validStrongPassword(password)` requiring length `>= 8` (`<= 256`), at least one letter and one digit (or mixed character classes / non-trivial check, while keeping `8+` backward-compatible with existing integration test fixtures like `Password123!` and `Pass#12345` — verify existing tests before tightening!). Document admin-assisted customer/staff password reset workflow and future email-token reset roadmap.
- **Verification Method:** Regression tests validating weak password rejection (`"12345678"`, `"aaaaaaaa"`) and valid passphrase acceptance.

### F-10-005 — Malformed Cookie Header Can Trigger Uncaught `URIError` (HTTP 500)
- **Severity:** **Medium**
- **Audit Categories:** F (Session Security), M (Error Handling)
- **Affected File:** [`server.js`](file:///C:/Users/USER/Desktop/grand/server.js) (`readCookie`, lines 1039–1044)
- **Description:** `readCookie` calls `decodeURIComponent(entry.slice(name.length + 1))` without a `try/catch`. A malformed `Cookie: agh_admin_session=%E0%A4%A` header causes an uncaught `URIError` inside route middleware.
- **Potential Business Impact:** Any client or scanner sending malformed cookie percent-encoding triggers unnecessary HTTP 500 errors and error log noise on session-checked endpoints.
- **Evidence:** Verified `readCookie` implementation at `server.js:1039-1044`.
- **Recommended Solution:** Wrap `decodeURIComponent` in `try { ... } catch { return ''; }` inside `readCookie`.
- **Verification Method:** Automated test sending malformed `%E0%A4%A` cookie to `/api/admin/session` and `/api/customer/session`, verifying safe `200 { authenticated: false }` response.

### F-10-006 — Single-Process Session Store & No Periodic Active-Flag Revalidation for Long-Lived Sessions
- **Severity:** **Medium**
- **Audit Categories:** E (Authorization), F (Session Security)
- **Affected File:** [`server.js`](file:///C:/Users/USER/Desktop/grand/server.js) (`adminSessions`, `customerSessions`, `requireAdmin`, `requireCustomer`, lines 106–108, 1222–1234)
- **Description:**
  1. `adminSessions` (8h TTL) and `customerSessions` (24h TTL) live in process memory (`Map`). Deactivation handlers (`/api/admin/staff/:id`, `/api/admin/customers/:id`) explicitly clear matching tokens from the `Map`, which works on a single Node.js instance; however, server restarts log out all users, and multi-worker scaling requires an external/DB session store.
  2. Idle timeout (`inactivity`) is not tracked on admin sessions (only absolute 8h TTL).
- **Potential Business Impact:** Unattended logged-in admin terminals stay valid for a full 8 hours even if idle, and scaling horizontally across multiple processes breaks session continuity.
- **Evidence:** `server.js:106-109`, `3415-3418`, `2019-2022`.
- **Recommended Solution:** Track `lastActivityAt` on sessions with an idle timeout (e.g., 2h idle for staff, sliding refresh within max 8h lifetime), and document single-process vs shared MySQL/Redis session store requirement in Step 10 deployment architecture.
- **Verification Method:** Unit tests verifying idle-expired session rejection and active sliding renewal within absolute TTL.

### F-10-007 — Chapa Production HTTPS Base-URL Enforcement & Telebirr Manual Verification Clarity
- **Severity:** **Medium**
- **Audit Categories:** K (Payment Security), O (Availability)
- **Affected File:** [`server.js`](file:///C:/Users/USER/Desktop/grand/server.js) (`resolveAppBaseUrl` line 2670, `paymentMethods` line 84)
- **Description:**
  1. `chapaApiRequest` already implements a 15-second `AbortController` timeout (`server.js:2741-2763`) and `verifyChapaWebhookSignature` uses `crypto.timingSafeEqual`. However, when `NODE_ENV === 'production'`, `resolveAppBaseUrl` (`server.js:2670`) accepts an `http://` URL in `APP_BASE_URL` or fallback host header without enforcing HTTPS for webhook/return callbacks.
  2. **`Telebirr`, `CBE Birr`, `Bank transfer`, `Card`, `PayPal`** are reservation payment method selections (`payment_status = 'pending'`) requiring manual staff verification/recording via `/api/admin/payments` — there is no direct automated Telebirr gateway API integration in this codebase.
- **Potential Business Impact:** Misconfigured `http://` callback URLs in production; operational misunderstanding if staff expect automatic Telebirr settlement.
- **Evidence:** Inspected `chapaApiRequest` (`server.js:2729-2765`), `resolveAppBaseUrl` (`server.js:2670-2686`), and `paymentMethods` (`server.js:84`).
- **Recommended Solution:** Enforce `https:` in `resolveAppBaseUrl` (or reject `http://` `APP_BASE_URL`) when `NODE_ENV === 'production'`, keep Chapa 15s timeout & timing-safe HMAC checks intact, and clearly document the Telebirr manual reconciliation workflow alongside Chapa automation.
- **Verification Method:** Unit tests with mocked production HTTP vs HTTPS `APP_BASE_URL` verifying HTTPS enforcement.

### F-10-008 — Public `/api/test-db` Exposes Database Timestamp Without Auth & Missing `/api/health` + Graceful Shutdown
- **Severity:** **Low**
- **Audit Categories:** H (Information Exposure), N (Database Reliability)
- **Affected File:** [`server.js`](file:///C:/Users/USER/Desktop/grand/server.js) (`/api/test-db` lines 1349–1356, `mysql.createPool` lines 113–126)
- **Description:**
  1. `/api/test-db` exposes `databaseTime` publicly.
  2. No dedicated `/api/health` readiness probe returns structured `{ status: 'ok' | 'degraded' }` for load balancers/monitoring without leaking DB internals.
  3. `mysql.createPool` omits explicit `connectTimeout: 10000` and `enableKeepAlive: true`, and `server.js` has no `SIGINT`/`SIGTERM` graceful HTTP server + DB pool close handler.
- **Potential Business Impact:** Minor internal server clock disclosure; slower crash/restart recovery during deployment rollouts.
- **Evidence:** Inspected `server.js:113-126`, `1349-1356`, `9631-9657`.
- **Recommended Solution:** Restrict `/api/test-db` detailed output in production or require admin auth for detailed telemetry, add a clean `/api/health` endpoint (`SELECT 1` DB check returning `200 { status: 'ok', database: 'connected' }` or `503`), add `connectTimeout: 10000` & `enableKeepAlive: true` to pool config, and wire graceful `SIGINT`/`SIGTERM` shutdown.
- **Verification Method:** Automated tests checking `/api/health` (200 healthy, 503 on DB failure) and production `/api/test-db` safety.

### F-10-009 — Uploaded Menu Images Lack Strict Inline-Display Hardening Headers
- **Severity:** **Low**
- **Audit Categories:** I (File Uploads), B (XSS Defense)
- **Affected File:** [`server.js`](file:///C:/Users/USER/Desktop/grand/server.js) (`/menu-images/:filename`, lines 1315–1325)
- **Description:** Although uploads validate JPEG/PNG/WebP magic bytes and use generated CSPRNG hex filenames, `/menu-images/:filename` can further set `Content-Security-Policy: default-src 'none'` and `Cross-Origin-Resource-Policy: same-origin`.
- **Potential Business Impact:** Defense-in-depth improvement for user-uploaded static images.
- **Evidence:** `server.js:1315-1325`.
- **Recommended Solution:** Add `Content-Security-Policy: default-src 'none'` and `Cross-Origin-Resource-Policy: same-origin` headers on `/menu-images/:filename` responses.
- **Verification Method:** Response header check on `/menu-images/:filename`.

### F-10-010 — Missing Static Asset `Cache-Control` Strategy & Production Compression/ETag Policy
- **Severity:** **Low**
- **Audit Categories:** Performance & Availability
- **Affected File:** [`server.js`](file:///C:/Users/USER/Desktop/grand/server.js) (lines 1307–1314)
- **Description:** Static routes (`/style.css`, `/index.js`, `/account.js`, `/reviews.js`) lack explicit cache-control headers in production, causing clients to revalidate every asset request.
- **Potential Business Impact:** Slightly higher latency and bandwidth on repeat page loads.
- **Evidence:** `server.js:1307-1314`.
- **Recommended Solution:** Set explicit `Cache-Control: public, max-age=3600` (in production; `no-cache` in development) on `/style.css` and public JS bundles while keeping `/admin*`, `/account`, and `/api/*` strictly `no-store`.
- **Verification Method:** HTTP header verification tests.

### F-10-011 — Dependency Audit (`npm audit`) Clean Baseline
- **Severity:** **Informational**
- **Audit Categories:** L (Dependency Vulnerabilities)
- **Affected File:** [`package.json`](file:///C:/Users/USER/Desktop/grand/package.json), `package-lock.json`
- **Description:** `npm audit` ran cleanly across all `74` production (`75` total) dependencies (`dotenv`, `express`, `mysql2`) and reported `0` known vulnerabilities.
- **Evidence:** `npm audit --json` exited `0` with `vulnerabilities.total = 0`.
- **Verification Method:** Re-run `npm audit` before deployment.

### F-10-012 — SQL Query Parameterization & DOM XSS Output Encoding Verified
- **Severity:** **Informational**
- **Audit Categories:** A (SQL Injection), B (Stored/Reflected DOM XSS)
- **Affected Files:** `server.js`, `inventory.js`, `index.js`, `admin.js`, `account.js`, `reviews.js`
- **Description:** All database queries across `server.js` and `inventory.js` use bound `?` prepared-statement parameters (`db.execute` / `connection.execute`). Zero `.innerHTML =` or `eval(` patterns exist in frontend JavaScript files; rendering uses `document.createElement` and `.textContent`.
- **Evidence:** Workspace-wide `Select-String` scans found zero SQL string-interpolation injections and zero `.innerHTML =` assignments in application code.
- **Verification Method:** Preserve existing SQL & XSS tests and add dedicated SQLi & XSS payload security regression tests in Step 9.
