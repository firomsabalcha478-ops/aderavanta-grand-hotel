# PHASE 10 — STEP 10: PRODUCTION DEPLOYMENT ARCHITECTURE & GUIDE
## Aderavanta Grand Hotel Management System

> [!IMPORTANT]
> **Production Hold Notice:** Per Phase 10 rules, NO hosting has been purchased, NO DNS has been modified, NO application has been deployed, NO production database (`hotel_reservation`) changes have been applied, and live payments remain disabled pending explicit user approval.

---

## 1. Recommended Hosting Architecture

| Component | Recommended Option | Alternative Option | Purpose |
| :--- | :--- | :--- | :--- |
| **App Runtime (Node.js 24 LTS)** | Managed PaaS container / app host (e.g., **Render Starter/Standard** or **DigitalOcean App Platform** or **Ubuntu LTS VPS + PM2/systemd + Nginx**) | Railway / Fly.io single-instance | Runs Express app (`node server.js`, `NODE_ENV=production`) |
| **Managed MySQL / MariaDB** | Managed MySQL 8.x / MariaDB 10.6+ with automated PITR & TLS (`DB_SSL=true`) | Dedicated DigitalOcean Managed MySQL or AWS RDS MySQL Micro | Isolates database from app host, automates encrypted backups |
| **TLS & Reverse Proxy** | Managed TLS edge / Nginx + Let's Encrypt (`TRUST_PROXY=true`) | Cloudflare Full (Strict) TLS + Nginx | Forces HTTPS, HSTS, compression (gzip/brotli), and rate-limit edge shield |
| **Persistent Uploads** | Persistent volume mounted at `uploads/menu` (or S3-compatible object storage in a future release) | App host persistent disk | Preserves uploaded menu photos across deploys |
| **Monitoring & Uptime** | `GET /api/health` HTTP monitor (`60s` interval) + structured log drain | UptimeRobot / Better Stack | Alerts on non-200 readiness or DB connectivity degradation |

> [!NOTE]
> **Session Store Scaling Constraint:** `adminSessions` and `customerSessions` are currently stored in Node.js process memory (`Map`). Deploy **1 Node.js worker process (`instances: 1`)** behind Nginx/TLS until a shared MySQL/Redis session store is added before scaling to multiple Node processes.

---

## 2. Hosting Comparison & Estimated Monthly Costs

| Stack Tier | Components | Estimated Monthly Cost (USD) | Best Fit |
| :--- | :--- | :--- | :--- |
| **Option A — Lean Production (Managed VPS + Managed DB or PaaS)** | PaaS Web Service (~512 MB–1 GB RAM, `$7–$15`) + Managed MySQL (~1 GB RAM + daily backups, `$15`) + Cloudflare Free DNS/WAF (`$0`) + Domain (`~$1/mo amortized`) | **~\$23 – \$35 / month** | Launching Aderavanta Grand Hotel with zero sysadmin DB maintenance overhead |
| **Option B — Single VPS (Budget Self-Managed)** | 1× Ubuntu VPS (2 vCPU / 2 GB RAM, `$12`) + Local MariaDB + Automated Off-Host S3 Backups (`$2–$3`) + Nginx + Certbot | **~\$15 – \$18 / month** | Tightest budget, requires OS patching & manual backup monitoring |
| **Option C — High-Availability Hospitality Cluster** | Multi-instance Node + Redis Session Store + Managed MySQL Standby + Automated Monitoring + CDN | **~\$75 – \$120 / month** | Multi-property or high-concurrency traffic |

**Recommendation:** **Option A (\$23–\$35/mo)** provides automated MySQL backups, TLS (`DB_SSL=true`), hardware isolation, and fast rollback with minimal operational risk.

---

## 3. Infrastructure & Least-Privilege Requirements

1. **Dedicated Least-Privilege MySQL User (`agh_prod_app`):**
   ```sql
   CREATE USER 'agh_prod_app'@'%' IDENTIFIED BY '<strong-random-32-char-password>';
   GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, ALTER ON hotel_reservation.* TO 'agh_prod_app'@'%';
   FLUSH PRIVILEGES;
   ```
   *(Grant `CREATE, ALTER, INDEX` only if startup auto-migrations run under this user; or run migrations via a separate admin user during release and restrict runtime user strictly to `SELECT, INSERT, UPDATE, DELETE`.)*
2. **Environment Configuration:** Populate from [`.env.production.example`](file:///C:/Users/USER/Desktop/grand/.env.production.example) using platform secret storage (`NODE_ENV=production`, `DB_NAME=hotel_reservation`, `DB_SSL=true`, `DEMO_DATA_MODE=false`, `TRUST_PROXY=true`, `APP_BASE_URL=https://...`).
3. **Bootstrap Admin:** Set `ADMIN_USERNAME` and 16+ char `ADMIN_PASSWORD` for initial sign-in, create individual staff accounts in `/admin` with minimal roles, and rotate/remove bootstrap credentials as needed.

---

## 4. Controlled Deployment Procedure

1. Verify Git `master` passes `node --check`, `npm audit`, `npm test`, and `npm run test:integration` against `hotel_reservation_dev`.
2. Back up production `hotel_reservation` using UTF-8 `mysqldump --result-file=...` and verify restore into a staging database.
3. Deploy release artifact (`npm ci --omit=dev`), configure production environment secrets, verify `uploads/menu` volume mount, and start single-worker process (`NODE_ENV=production node server.js`).
4. Verify:
   - `GET https://<domain>/api/health` returns `200 { "status": "ok", "database": "connected" }`.
   - Security headers (`Content-Security-Policy`, `Strict-Transport-Security`, `X-Frame-Options`, `X-Content-Type-Options`) are present.
   - `/admin/login` authenticates and Chapa sandbox test checkout verifies before switching `CHAPA_SECRET_KEY` to live mode.

---

## 5. Rollback & Database Migration Strategy

- **Application Rollback:** Re-deploy the prior verified Git tag/image and restart the Node process (takes `< 2 minutes`).
- **Database Migration Safety:** Every migration in `schemaMigrations` and `inventory-schema.js` is additive and tracked in `agh_schema_migrations`. Avoid destructive `DROP` migrations; if an additive release must roll back, keep the additive nullable column/table in place while reverting the Node application code, or restore the pre-deploy SHA-256 backup during the maintenance window.
