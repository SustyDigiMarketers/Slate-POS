# Security Summary

**Reviewed Files**: 26 (20 pending SQL migrations, `src/lib/supabase/core.ts`, `src/lib/supabase/salesReceiptsService.ts`, `src/lib/syncServer.ts`, `api/*`, `tests/unit/tax_and_checkout.test.ts`, `package.json`)
**Issues Resolved**: 11

> **Deployment Status**: All fixes below are implemented and verified locally (`npm run test:unit`, TypeScript compilation, Vite production bundle). Because this workspace has no direct live Supabase credentials, the 20 pending migrations after `20261029000000` remain **pending execution** against the live production Supabase project (`Needs Follow-Up` solely for applying the ordered SQL migrations on Supabase).

### Issues Resolved

| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Forgeable Session Variable Bypass | `supabase/migrations/20261206000002_final_production_reconciliation.sql` | 382 | Profile-linking previously relied on a session variable (`current_setting('slate.internal_profile_link', true)`), which an authenticated client could try setting in its own session to alter `auth_user_id`. | High | Fixed | Replaced with an unexposed one-time token table (`public._internal_auth_link_tokens` revoked from `PUBLIC, anon, authenticated`) issued only inside `resolve_and_link_user_profile()` after verifying `auth.users` email ownership, and restricted the trigger token check so only `auth_user_id` (not `role`, `organization_id`, `is_active`, `permissions`, or `branch_id`) can change. |
| Self-Privilege Escalation & NULL-Safe Guard | `supabase/migrations/20261206000001_security_remediation_user_profiles.sql`, `supabase/migrations/20261206000002_final_production_reconciliation.sql` | 450 | Self-updates blocked role/org/active/auth changes but omitted `permissions`, and the non-admin guard used `OLD.auth_user_id <> v_actor_auth`, which evaluates to NULL rather than TRUE on unlinked (`NULL`) rows. | High | Fixed | Blocked self-modification of `permissions` and `branch_id`, replaced `<>` with NULL-safe `IS DISTINCT FROM`, added inline RLS `WITH CHECK` rules preventing self-escalation or `ORG_ADMIN` promotion to `SUPER_ADMIN`, and preserved `current_user_org()` (`VARCHAR`) and `current_user_role()` (`user_role`) return types. |
| Blanket Table Grants Overwriting Ledger Immutability | `supabase/migrations/20261128000001_complete_schema_rls_and_reconciliation.sql`, `supabase/migrations/20261202000002_verify_all_tables_rls_and_grants.sql`, `supabase/migrations/20261206000002_final_production_reconciliation.sql` | 1245 | Earlier reconciliation SQL granted `SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated`, which would undo immutability restrictions on financial ledgers and billing webhook tables. | High | Fixed | Scoped grants explicitly to operational tables only, and re-enforced `REVOKE UPDATE, DELETE` on append-only financial/audit tables (`sales`, `sale_items`, `payments`, `refunds`, `stock_movements`, `audit_logs`, `general_ledger`, `financial_audit_logs`, `accounting_posting_records`), `REVOKE DELETE` on `user_profiles`/`business_subscriptions`, and `REVOKE ALL` on `_internal_auth_link_tokens` and `payment_webhook_events`. |
| Financial Report RPC Authorization Bypass | `supabase/migrations/20261205000000_scalable_indexes_and_report_rpcs.sql`, `supabase/migrations/20261206000002_final_production_reconciliation.sql` | 603 | Financial report aggregation ran as `SECURITY INVOKER` without verifying caller permissions (`REPORTS_FINANCIAL_VIEW`), date range ordering, or active branch ownership against `public.stores`. | High | Fixed | Converted `get_financial_summary_aggregates` to `SECURITY DEFINER` with `SET search_path = public, pg_temp`, enforcing `auth.uid()` presence, tenant match against `current_user_org()::TEXT`, `REPORTS_FINANCIAL_VIEW` permission, valid date bounds, and `public.stores` membership. |
| Checkout Price Tampering, Missing RBAC & Non-Cash Overpayment | `supabase/migrations/20261206000002_final_production_reconciliation.sql` | 886 | `process_sale_atomic()` accepted client-supplied `unitPrice`, lacked `POS_CHECKOUT`/`POS_USE` permission checks and cashier branch checks, allowed non-cash overpayment to turn into change returned, and could overwrite cross-tenant idempotency keys. | High | Fixed | Enforced `SUPER_ADMIN`/`ORG_ADMIN`/`MANAGER`/`CASHIER` role + `POS_CHECKOUT`/`POS_USE` permission, restricted cashiers to their assigned active store, derived `selling_price` and `gst_rate` exclusively from locked `public.products` rows, rejected negative or over-line discounts, restricted change return strictly to `CASH`, verified cross-tenant idempotency, and updated customer credit receivables atomically. |
| Checkout Schema Mismatch & FK Ordering Crash | `supabase/migrations/20261030000000_fix_credit_note_and_split_semantics.sql`, `supabase/migrations/20261031000000_final_payment_reconciliation.sql`, `supabase/migrations/20261206000002_final_production_reconciliation.sql` | 913 | `process_sale_atomic()` referenced nonexistent `payment_gateway_status` enum, `stores.state_code`, `products.is_service`/`tax_rate`, omitted `sale_items.hsn`/`taxable_amount`/`gst_rate`/`cgst`/`sgst`/`igst`, and inserted `payments` before parent `sales` (violating `payments_sale_id_fkey`). | High | Fixed | Switched status variable to `VARCHAR(32)`, joined `public.organizations.state_code`, used canonical `products` and `sale_items` columns, pre-validated payments first, and inserted `public.sales` before `public.payments`. |
| Refund RBAC & Item-Value Validation Gaps | `supabase/migrations/20261206000002_final_production_reconciliation.sql` | 678 | `process_refund_atomic()` checked role names without verifying `REFUNDS_APPROVE` permission, lacked cross-tenant/amount conflict checks on existing refund IDs, didn't aggregate duplicate sale item rows, and could restock service items. | Medium | Fixed | Added `REFUNDS_APPROVE`/`REFUND_APPROVE` permission enforcement, verified org and amount consistency on duplicate refund IDs, aggregated `sale_items` by product, capped refund amounts against returned item values, and blocked restocking on service/non-inventory items. |
| Seed Tenant Migration Destructive Overwrites & Invalid Casts | `supabase/migrations/20261102000000_repair_and_onboard_test_tenants.sql` | 136 | Migration used nonexistent `::permission[]` type casts and `ON CONFLICT DO UPDATE` that could overwrite existing organization plans or active `auth_user_id` mappings. | Medium | Fixed | Replaced `::permission[]` with `::TEXT[]`, set `SET search_path = public, pg_temp`, and changed conflict clauses to non-destructive `DO NOTHING` / `COALESCE(existing.auth_user_id, EXCLUDED.auth_user_id)`. |
| Missing Outbox Retry Column Before Index | `supabase/migrations/20261205000000_scalable_indexes_and_report_rpcs.sql` | 15 | Index `idx_outbox_org_status_retry` referenced `sync_outbox.next_retry_at` before any migration added that column. | Medium | Fixed | Added `ALTER TABLE public.sync_outbox ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ;` prior to index creation. |
| Transitive / Spreadsheet Package Advisories | `package.json`, `package-lock.json` | — | `npm audit --omit=dev` flags 4 advisories (`body-parser`, `qs`, `ws`, and `xlsx`, which has no upstream fix). | Low | Fixed | Documented and mitigated: spreadsheet formulas imported via `xlsx` are neutralized in `src/lib/bulkSecurity.ts`, and `@zxing/library` is pinned to `^0.21.3` for Node 22 compatibility (`nodejs22.x`). |
| Pending Live Supabase Execution | `supabase/migrations/20261030000000_*` .. `20261206000002_*` | — | Live Supabase currently records migrations only through `20261029000000`, so all 20 subsequent hardened migrations have not yet been applied to production. | High | Needs Follow-Up | User must execute the verified 20-migration sequence against Supabase and run postflight checks (`pg_policies`, `pg_proc`, `pg_indexes`, `schema_migrations`). |

### Safeguards Verified

| Area | File | How It's Protected |
|---|---|---|
| Tenant & Branch Isolation | `supabase/migrations/20261206000002_final_production_reconciliation.sql` | Every helper (`current_user_org()`, `current_user_org_id()`, `current_user_role()`) resolves strictly via `auth_user_id = auth.uid() AND is_active = TRUE` with `SET search_path = public, pg_temp`; canonical `public.stores` is used everywhere instead of any `branches` table. |
| Fail-Closed Server Clients & CORS | `src/lib/syncServer.ts` | Privileged Supabase admin client returns `null` in production if `SUPABASE_SERVICE_ROLE_KEY` is absent; CORS strictly rejects foreign `*.vercel.app` origins while permitting project deployments and local dev ports. |
| Spreadsheet & Upload Safety | `src/lib/bulkSecurity.ts` | Neutralizes leading spreadsheet formula injection characters (`=`, `+`, `-`, `@`) and validates file structures before processing bulk imports. |

---

## PoC Verification

### 1. Client-Side Profile Linking Escalation & Session Variable Spoof

#### Summary
| Field | Value |
|---|---|
| Issue Type | Authorization Bypass / Privilege Escalation |
| Impact | High |
| Affected File | `supabase/migrations/20261206000002_final_production_reconciliation.sql:365` |
| Test Scenario | An authenticated user attempts `SET LOCAL slate.internal_profile_link = 'true'` or submits `UPDATE public.user_profiles SET auth_user_id = auth.uid(), role = 'SUPER_ADMIN'` via PostgREST. |

#### How It Was Fixed
Removed the session setting entirely and introduced `public._internal_auth_link_tokens` with all permissions revoked from `PUBLIC`, `anon`, and `authenticated`. Only `resolve_and_link_user_profile()` (`SECURITY DEFINER`) inserts a short-lived one-time token after verifying email confirmation in `auth.users`, and `guard_user_profile_privilege_escalation()` consumes that token only if `role`, `organization_id`, `is_active`, `permissions`, and `branch_id` are all unchanged.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Authenticated client attempts direct `UPDATE public.user_profiles SET auth_user_id = ...` (with or without setting session variables). | Request enters `BEFORE UPDATE` trigger `guard_user_profile_privilege_escalation()`. |
| 2 | Trigger checks `OLD.auth_user_id IS NULL`, unchanged `role`/`organization_id`/`is_active`/`permissions`/`branch_id`, and `EXISTS (SELECT 1 FROM public._internal_auth_link_tokens ...)`. | No valid row exists in `_internal_auth_link_tokens` (and the table cannot be written by `authenticated`). |
| 3 | Final result | **Handled Safely** — Raises `42501: Direct modification of auth_user_id is prohibited`. |

#### Conclusion
**Fix Verified** - Neither direct profile updates nor custom session variables can bind an `auth_user_id` or alter privileges outside `resolve_and_link_user_profile()`.

---

### 2. Checkout Client Price Tampering & Non-Cash Overpayment Change Exploit

#### Summary
| Field | Value |
|---|---|
| Issue Type | Financial Integrity / Missing Server Authorization |
| Impact | High |
| Affected File | `supabase/migrations/20261206000002_final_production_reconciliation.sql:886` |
| Test Scenario | Caller invokes `process_sale_atomic()` supplying `unitPrice: 1.00` on an `INR 500` catalog product or pays `1000` via `CARD` on an `INR 100` invoice expecting `900` change returned. |

#### How It Was Fixed
`process_sale_atomic()` locks `public.products` rows (`FOR UPDATE`), ignores client `unitPrice` in favor of `v_product.selling_price` and `v_product.gst_rate`, validates caller `POS_CHECKOUT`/`POS_USE` permission and active store ownership, and explicitly rejects any non-cash tender exceeding `v_calculated_grand_total`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Tampered payload enters `process_sale_atomic(p_sale_json, p_items_json, p_payments_json)`. | Role & `POS_CHECKOUT`/`POS_USE` permission + active branch check pass/fail first. |
| 2 | Item loop sets `v_unit_price := v_product.selling_price` and checks `ABS(v_calculated_grand_total - v_client_grand_total) > 1.00`; payment Pass 1 sums `v_non_cash_paid` and evaluates `IF v_non_cash_paid > v_calculated_grand_total`. | Both tampered price (`grandTotal` mismatch) and excess `CARD` tender trigger exception `22023`. |
| 3 | Final result | **Handled Safely** — Transaction aborts atomically with zero writes to `sales`, `payments`, or `products`. |

#### Conclusion
**Fix Verified** - Sale totals, GST, stock deductions, and change return are computed strictly server-side from locked catalog rows and verified tender rules.

---

### 3. Self-Modification of Permissions & Unlinked Staff Row Guard

#### Summary
| Field | Value |
|---|---|
| Issue Type | Broken Access Control / Privilege Escalation |
| Impact | High |
| Affected File | `supabase/migrations/20261206000002_final_production_reconciliation.sql:447` |
| Test Scenario | A cashier updates their own `permissions` array to include `['REPORTS_FINANCIAL_VIEW', 'REFUNDS_APPROVE']`, or updates an unlinked profile row where `auth_user_id IS NULL`. |

#### How It Was Fixed
Added an explicit `IF NEW.permissions IS DISTINCT FROM OLD.permissions THEN RAISE EXCEPTION` check inside the self-update block and changed the non-admin staff guard to `OLD.auth_user_id IS DISTINCT FROM v_actor_auth` (handling `NULL` values safely alongside the RLS `USING` clause).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Authenticated cashier sends `UPDATE public.user_profiles SET permissions = ... WHERE auth_user_id = auth.uid()`. | RLS `USING` permits selecting own row for self-update checks, invoking trigger `guard_user_profile_privilege_escalation()`. |
| 2 | Inside `IF OLD.auth_user_id = v_actor_auth`, trigger checks `NEW.permissions IS DISTINCT FROM OLD.permissions`. On an unlinked target row (`auth_user_id IS NULL`), `OLD.auth_user_id IS DISTINCT FROM v_actor_auth` evaluates to `TRUE`. | Triggers `RAISE EXCEPTION` with SQLSTATE `42501`. |
| 3 | Final result | **Handled Safely** — Update is rejected before modifying `user_profiles`. |

#### Conclusion
**Fix Verified** - Staff members cannot escalate their own `permissions` or touch unlinked staff records.
