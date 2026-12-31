# PRODUCTION DEPLOYMENT CHECKLIST
**Project:** Aderavanta Grand Hotel Management System  
**Deployment Model:** Single Node.js Worker (`instances: 1`) + Nginx/Cloudflare TLS Proxy + Managed MySQL/MariaDB (`DB_SSL=true`)  
**Policy:** Complete every checkbox in sequence during an approved launch window. Never deploy demo data or enable live Chapa keys without explicit sign-off.

---

## 1. Environment & Secret Configuration
- [ ] Populate production secrets from [.env.production.example](file:///C:/Users/USER/Desktop/grand/.env.production.example) (never commit `.env` or `.env.production`):
  - [ ] `NODE_ENV=production`
  - [ ] `PORT=3000` (or platform-injected port behind TLS proxy)
  - [ ] `TRUST_PROXY=true`
  - [ ] `DB_HOST=<production-mysql-host>`, `DB_PORT=3306`, `DB_USER=agh_prod_app`, `DB_PASSWORD=<32-char-secret>`, `DB_NAME=hotel_reservation`, `DB_SSL=true`
  - [ ] `DEMO_DATA_MODE=false`, `ALLOW_DEMO_MENU_SEED=false`, `ALLOW_DEMO_ROOM_SEED=false`
  - [ ] `ADMIN_USERNAME=<prod-manager-username>`, `ADMIN_PASSWORD=<16-256-char-secret>`
  - [ ] `APP_BASE_URL=https://<hotel-domain>`
  - [ ] `CHAPA_SECRET_KEY=<sandbox-first-then-approved-live-key>`
  - [ ] `CHAPA_WEBHOOK_SECRET=<chapa-webhook-secret>`
- [ ] Verify host CA trust store validates `DB_SSL=true` connection to production MySQL.
- [ ] Run strict preflight on target host:
  ```bash
  node scripts/production-preflight.js --strict-prod
  ```
  Confirm output `"ok": true` with `"failures": []`.

---

## 2. Database Pre-Flight & Migration
- [ ] Capture pre-migration SHA-256 backup of `hotel_reservation` using `--result-file=` per [PRODUCTION_DATABASE_MIGRATION_PLAN.md](./PRODUCTION_DATABASE_MIGRATION_PLAN.md).
- [ ] Verify restore test passes cleanly into an isolated database.
- [ ] Boot Node application (`instances: 1`) to apply additive migrations `20261204_003`–`20261215_011`.
- [ ] Confirm `hotel_reservation` shows `39` tables, `12` migrations, `54` foreign keys, `146` indexes, and `39/39 CHECK TABLE OK`.

---

## 3. Uploaded Menu Media Deployment (`uploads/menu/` — Git-Ignored)
- [ ] Mount persistent host storage at `<app-root>/uploads/menu/` (survives container/release rebuilds).
- [ ] Sync all **7** verified local JPEG files from development to persistent `uploads/menu/` and verify byte sizes & SHA-256 checksums:

| Dish Name | Filename | Expected Bytes | SHA-256 Checksum |
| --- | --- | ---: | --- |
| Beyaynetu | `1f6dfe0bcf975498fecdfd9716addf09.jpg` | `844474` | `94FB9B43507CB5441132184BD11D08A0CF9B5DE89B1242C7EB4E9C3CB33D1D3A` |
| Chechebsa | `47a24ee7bb5729cb66cd379498b81ede.jpg` | `783631` | `37B28647F14D18645D00BEFBD0E1085D09116C3F418DE13D6A71CA4D6C986321` |
| Ful Medames | `5b5b6eb7f266f7ff1a35e5bf42275a40.jpg` | `815017` | `D6A264434A215B7D3BB5A10B4AD8B8DF6E9A289FEECFE17BE6BD9100E9A0517A` |
| Kitfo | `a0561580111d2409ca69db3823448c22.jpg` | `762290` | `0225BDEBAB62A6DE94A87B4C05C7D10A07A872CE539C22B53807CB2CE25CC2B5` |
| Doro Wat | `a53c83b705092f2ecaf2b4f044ea4e14.jpg` | `797397` | `B57A4EF0E6AFA8CC1E4185D3BD1B14F729545A56A710ED167B1A1D1BC86A32A5` |
| Garden Vegetable Burger | `dd67e48a142e148e229ebc71bcee3f9e.jpg` | `698253` | `756EB17047E8566B6B7E39ABD3E9144CE3A8D64DEF0CE28125072890908036E2` |
| Siga Tibs | `eabe78f5cc8203e38e06e4568ba0e1c4.jpg` | `711892` | `9FF15679DFBE1272FE37B980218D779FCCB90DA8561D267C657747FD0DFEB404` |

- [ ] Confirm `GET https://<hotel-domain>/menu-images/47a24ee7bb5729cb66cd379498b81ede.jpg` returns HTTP `200` with `Content-Type: image/jpeg` and `Content-Security-Policy: default-src 'none'`.

---

## 4. TLS, Proxy, Process & Monitoring Configuration
- [ ] Configure Nginx or Cloudflare Full (Strict) TLS 1.2+ forwarding `X-Forwarded-Proto: https` and `X-Forwarded-For`.
- [ ] Enable `gzip` / `brotli` compression at Nginx/Cloudflare for HTML, CSS, and JS assets (`style.css`, `index.js`, `admin.js`).
- [ ] Run Node under `systemd` / PM2 with strictly **`instances: 1`** (required by in-memory `adminSessions`/`customerSessions`).
- [ ] Configure `GET https://<hotel-domain>/api/health` uptime monitoring (`60s` interval) expecting HTTP `200 {"status":"ok","database":"connected"}`.
- [ ] Enable automated daily encrypted `mysqldump --result-file=` backups + off-host storage + monthly restore drill.

---

## 5. Business Data Onboarding & Post-Deploy Smoke Test
- [ ] Sign into `https://<hotel-domain>/admin/login` using bootstrap `ADMIN_USERNAME` / `ADMIN_PASSWORD`.
- [ ] Enter official hotel Room Types & ETB nightly rates, physical room numbers, approved restaurant menu items/prices (`is_demo = false`), and department staff accounts (`reception`, `kitchen`, `housekeeping`, `maintenance`, `accountant`, inventory/purchasing).
- [ ] Register `https://<hotel-domain>/api/payments/chapa/webhook` in Chapa and test sandbox payment flow before switching to approved live Chapa keys.
- [ ] Verify `/`, `/reviews`, `/account`, `/admin/login`, `/admin`, security headers (`HSTS`, `CSP` without `'unsafe-inline'`, `X-Frame-Options`), and `0` console/CSP errors in browser DevTools.
