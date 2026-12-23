# Whalecy — Production Launch Execution Runbook

**Status:** **BLOCKED** pending live SUMNEX Supabase verification, Apex Retail (`org_apex_01`) GL/outbox recovery, approved brand assets (500×500 PNG logo + final HTTPS domain), Windows desktop packaging/upgrade test, and staging interactive QA.

Never commit service-role keys, database passwords, or Razorpay secrets to GitHub or client-side code.

---

## Priority 1 — Live Supabase Connectivity & Database Verification

1. Configure production environment variables in your hosting provider (Vercel / Cloud Run) using `.env.example` as the template:
   - Public (`VITE_*`): `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_APP_URL`, `VITE_API_BASE_URL`, `VITE_RAZORPAY_KEY_ID`, `VITE_DEV_LOCAL_MODE=false`.
   - Server-only: `APP_URL`, `ALLOWED_ORIGINS`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RESEND_API_KEY`, `EMAIL_FROM`, `ALLOW_PROTECTED_PROD_ADMIN_RESET=false`.
2. In the **SUMNEX Supabase SQL Editor**, run read-only verification scripts **without mutating data**:
   - `supabase/scripts/verify_production_migration.sql` (row-count snapshot, constraints, duplicate email/preference check, RLS status).
   - `supabase/scripts/diagnose_org_apex_01_gl_incident.sql` (remote migration history A–G, RPC ACLs, `process_sale_atomic` & `_post_sale_gl_internal` dependency check).
3. Confirm migration order before applying any missing migrations:
   - `20261217000000_atomic_sale_gl_and_reporting_integrity.sql` **must** precede `20261218000000_process_sale_product_diagnostics.sql` and `20261219000000_document_sequences_and_sale_gl_integrity.sql`.
   - Tested rollback scripts exist in `supabase/rollbacks/` for each of these migrations.
4. Call the live readiness probe and confirm HTTP 200:
   - `GET https://<approved-domain>/api/health?check=readiness`
   - `GET https://<approved-domain>/api/health?check=liveness`

---

## Priority 2 — Apex Retail (`org_apex_01`) Financial Recovery

Affected sale IDs:
- `sale_conv_1797662194254_2m8h0` — `INV-26-0455` (₹70,800.00)
- `sale_conv_1797591772384_jq7ld` — `INV-26-0454` (₹3,540.00)
- `sale_1797594182657_1on15bp` — `INV-26-0454` (₹1,98,240.00)
- `sale_conv_1797594066496_hylxb` — `INV-26-0454` (₹3,540.00)

Safe recovery sequence:
1. **Export pending outbox backup first**: In the affected Apex Retail browser session, open **Sync Diagnostics → Backup Pending** (and **Export JSON**). Store the exported JSON securely. **Do not clear localStorage or discard failed items.**
2. **Run read-only diagnostics**: Execute `supabase/scripts/diagnose_org_apex_01_gl_incident.sql` in the Supabase SQL Editor. Confirm sale headers, line items, GST breakup, settled payments, branch ownership, accounting period locks, and existing journal entries/postings.
3. **Dry-run repair first**: In `supabase/scripts/repair_missing_sale_gl_proposed.sql`:
   - Populate `v_approved_sale_ids` **only** with sale IDs returning `ELIGIBLE_FOR_REPAIR`.
   - Change `COMMIT;` to `ROLLBACK;` for the dry run and inspect all notices/balances.
4. **Apply approved atomic repair**: Restore `COMMIT;` and execute once. Verify re-running reports skipped/already-posted (strictly idempotent) and writes `GL_REPAIR_APPLIED` entries to `public.financial_audit_logs`.
5. **Re-run reconciliation**: Execute `find_sales_missing_gl_postings` for `org_apex_01` and confirm 0 unposted eligible sales and balanced Trial Balance (`debits = credits`).
6. **Retry pending outbox item** via **Sync Diagnostics → Backup & Retry Failed** (preserving original `entityId` and `idempotencyKey`). Confirm server database confirmation (`gl_posted = true` + non-empty `journal_entry_id`) and zero duplicate rows.
7. **Post-dedup unique invoice index**: Only **after** duplicate `INV-26-0454` rows are formally resolved, run `supabase/scripts/add_unique_invoice_index_after_dedup.sql`.

---

## Priority 3 — Windows Desktop Packaging

Workflow added at `.github/workflows/windows-desktop-release.yml` (runs on `windows-latest` with Rust + Tauri 2).

1. Replace `public/branding/logo.png` with the approved 500×500 transparent Whalecy PNG and regenerate all `src-tauri/icons/*` files (the workflow explicitly rejects the legacy blue SLATE POS SHA-256 hashes).
2. Configure GitHub repository secrets/variables:
   - Secrets: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
   - Variables: `VITE_APP_URL`, `VITE_API_BASE_URL` (both must be HTTPS and non-placeholder), `APPROVED_PRODUCTION_HOSTS` (comma-separated approved hostnames), `APPROVED_LOGO_SHA256` (exact 64-char SHA-256 hex digest of the approved 500×500 Whalecy PNG), plus optional `VITE_RAZORPAY_KEY_ID`, `VITE_MARKETING_WEBSITE_URL`, `VITE_MARKETING_PRICING_PATH`.
3. Run **Actions → Whalecy Windows Desktop Release** (`workflow_dispatch`):
   - Validates approved HTTPS hosts, upgrade identity (`in.slatepos.desktop`), deep-link scheme (`slatepos`), `src/lib/storageMigration.ts`, and approved logo/icon hashes.
   - Runs `typecheck`, `lint`, `test:unit`, `auth_privileges_and_remediation.test.ts`, and `execute_pg_integration_tests.ts`.
   - Requires **BOTH** NSIS (`.exe`) and MSI (`.msi`) installers (fails if either is missing) and generates verified `SHA256SUMS.txt` containing checksums for both.
4. Test on a clean Windows VM and on a VM with an existing **SLATE POS** installation:
   - Fresh install, startup, login, offline checkout, PDF/PNG invoice export.
   - Upgrade from SLATE POS → Whalecy (confirm app identifier `in.slatepos.desktop` and `slatepos://` deep-link compatibility).
   - Confirm `slate_pos_*` → `whalecy_*` localStorage migration preserves pending outbox items and local sales losslessly.
   - Confirm rollback/reinstall preserves customer data.
5. **Note:** A green Windows packaging run does **not** unblock production launch until live Supabase, Apex Retail GL/outbox recovery, and staging QA are independently verified.

---

## Priority 4 — Final Whalecy Branding & Domain

1. Replace `public/branding/logo.png` with the **approved 500×500 transparent Whalecy PNG** and regenerate `src-tauri/icons/{32x32.png,128x128.png,128x128@2x.png,icon.png,icon.ico}`. Do not overwrite tenant-specific `org.logoUrl` values in the database.
2. Replace `https://your-approved-whalecy-domain.example` placeholders with the **approved production HTTPS domain** in:
   - Hosting env vars (`VITE_APP_URL`, `VITE_API_BASE_URL`, `APP_URL`, `ALLOWED_ORIGINS`, `EMAIL_FROM`).
   - Supabase Auth **Site URL** and **Redirect URLs** (`https://<approved-domain>/*`).
   - `src-tauri/tauri.conf.json` CSP `connect-src`.
   - Any fallback password-reset redirect allowlists (`api/provision-user.ts`, `server.ts`).
3. Verify logo across Login, Splash, Sidebar/Title Bar, favicon, Windows icon/installer, and A4 invoices (tenant header logo + Whalecy footer mark).

---

## Priority 5 — Interactive Staging QA

With authorized staging accounts (each role: `SUPER_ADMIN`, `ORG_ADMIN`, `MANAGER`, `CASHIER`, `STORE_OFFICER`):
- Login, logout, password reset, role & permission switching.
- Organization & branch switching (verify zero cross-tenant data leakage).
- Sales, POS checkout, purchases, GRN, supplier bills, credit/debit notes, receipts, payments.
- A4 invoice & thermal receipt generation; PDF and PNG downloads.
- Inventory stock adjustments and movement logs.
- Financial reports (P&L period movement, Balance Sheet, Trial Balance, GST, GL coverage).
- Offline checkout, reconnect, retry recovery, and duplicate prevention.
- Subscription active vs expired lockout (`SUBSCRIPTION LOCKED`).
- Negative/failure scenarios (invalid product, closed period, network drop, unauthorized role).

---

## Priority 6 — Final Release Gate Evidence Sign-Off

| # | Evidence Required | Status |
|---|---|---|
| 1 | Live Supabase readiness (`/api/health?check=readiness`) | **BLOCKED — Pending live env** |
| 2 | Remote migration history verified (`20261217` → `20261218` → `20261219`) | **BLOCKED — Pending live DB** |
| 3 | Apex Retail (`org_apex_01`) 4-sale GL reconciliation & balanced TB | **BLOCKED — Pending live DB** |
| 4 | Pending outbox backup & confirmed sync recovery | **BLOCKED — Pending browser/live DB** |
| 5 | Windows NSIS/MSI artifacts, SHA-256 & SLATE POS upgrade test | **BLOCKED — Pending Windows CI** |
| 6 | Approved 500×500 Whalecy PNG logo & approved HTTPS domain | **BLOCKED — Pending external assets** |
| 7 | Interactive staging QA report (all roles & negative tests) | **BLOCKED — Pending staging** |
| 8 | Local automated regression suite (typecheck, lint, unit, auth, PGlite) | **PASSED (baseline)** |
| 9 | Security & multi-tenant RLS verification against live Supabase | **BLOCKED — Pending live DB** |
| 10 | Open issues signed off / zero unresolved critical defects | **OPEN** |
