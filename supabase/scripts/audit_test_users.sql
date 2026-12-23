-- ==============================================================================
-- SLATE POS — Phase 1: Scoped Test User & Dependency Audit (READ-ONLY)
-- Target Organizations ONLY:
--   - org_slate_billing_01
--   - org_slate_crm_01
--
-- Strictly Excluded:
--   - org_apex_01 (production organization) and ALL production users
--   - Organizations, branches (stores), subscriptions, invoices, sales, accounting
--
-- Usage:
--   Execute in Supabase Dashboard SQL Editor or via:
--   psql "$DATABASE_URL" -f supabase/scripts/audit_test_users.sql
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. TARGET ORGANIZATIONS, BRANCHES & PRODUCTION EXCLUSION BASELINE
-- ------------------------------------------------------------------------------
SELECT
    o.id AS organization_id,
    o.name,
    o.trade_name,
    o.subscription_plan_id,
    CASE
        WHEN o.id IN ('org_slate_billing_01', 'org_slate_crm_01') THEN 'ELIGIBLE_TEST_ORG'
        WHEN o.id = 'org_apex_01' THEN 'PROTECTED_PRODUCTION_ORG'
        ELSE 'EXCLUDED_OTHER_ORG'
    END AS scope_classification,
    (SELECT COUNT(*) FROM public.stores s WHERE s.organization_id = o.id) AS branch_count,
    (SELECT COUNT(*) FROM public.user_profiles up WHERE up.organization_id = o.id) AS total_profiles,
    (SELECT COUNT(*) FROM public.user_profiles up WHERE up.organization_id = o.id AND up.is_active = TRUE) AS active_profiles
FROM public.organizations o
WHERE o.id IN ('org_slate_billing_01', 'org_slate_crm_01', 'org_apex_01')
ORDER BY o.id;

-- ------------------------------------------------------------------------------
-- 2. PRESERVED SUBSCRIPTION SNAPSHOT (Phase 4 Baseline Verification)
-- ------------------------------------------------------------------------------
SELECT
    bs.organization_id,
    bs.plan_id,
    bs.status,
    bs.billing_interval,
    bs.current_period_start,
    bs.current_period_end,
    bs.cancel_at_period_end,
    bs.updated_at
FROM public.business_subscriptions bs
WHERE bs.organization_id IN ('org_slate_billing_01', 'org_slate_crm_01', 'org_apex_01')
ORDER BY bs.organization_id;

-- ------------------------------------------------------------------------------
-- 3. FOREIGN KEY CONSTRAINTS REFERENCING public.user_profiles OR auth.users
-- ------------------------------------------------------------------------------
SELECT
    n_child.nspname AS child_schema,
    c_child.relname AS child_table,
    con.conname AS constraint_name,
    pg_get_constraintdef(con.oid) AS constraint_definition,
    CASE con.confdeltype
        WHEN 'a' THEN 'NO ACTION'
        WHEN 'r' THEN 'RESTRICT'
        WHEN 'c' THEN 'CASCADE'
        WHEN 'n' THEN 'SET NULL'
        WHEN 'd' THEN 'SET DEFAULT'
    END AS on_delete_action
FROM pg_constraint con
JOIN pg_class c_child ON c_child.oid = con.conrelid
JOIN pg_namespace n_child ON n_child.oid = c_child.relnamespace
JOIN pg_class c_parent ON c_parent.oid = con.confrelid
JOIN pg_namespace n_parent ON n_parent.oid = c_parent.relnamespace
WHERE con.contype = 'f'
  AND (
      (n_parent.nspname = 'public' AND c_parent.relname = 'user_profiles')
      OR (n_parent.nspname = 'auth' AND c_parent.relname = 'users')
  )
ORDER BY n_child.nspname, c_child.relname, con.conname;

-- ------------------------------------------------------------------------------
-- 4. ALL TEST ORGANIZATION USER PROFILES & SUPABASE AUTH LINKAGE + SAFETY CHECKS
-- ------------------------------------------------------------------------------
WITH target_profiles AS (
    SELECT
        up.id,
        up.user_code,
        up.organization_id,
        up.branch_id,
        up.email,
        up.name,
        up.role,
        up.is_active,
        up.auth_user_id,
        up.created_at
    FROM public.user_profiles up
    WHERE up.organization_id IN ('org_slate_billing_01', 'org_slate_crm_01')
),
shared_auth AS (
    SELECT
        tp.auth_user_id,
        ARRAY_AGG(DISTINCT other.organization_id) AS other_orgs
    FROM target_profiles tp
    JOIN public.user_profiles other
      ON other.auth_user_id = tp.auth_user_id
     AND other.organization_id NOT IN ('org_slate_billing_01', 'org_slate_crm_01')
    WHERE tp.auth_user_id IS NOT NULL
    GROUP BY tp.auth_user_id
),
sales_refs AS (
    SELECT
        s.cashier_id AS profile_id,
        COUNT(*) AS sale_count
    FROM public.sales s
    GROUP BY s.cashier_id
),
audit_refs AS (
    SELECT
        al.user_id AS profile_id,
        COUNT(*) AS audit_count
    FROM public.audit_logs al
    GROUP BY al.user_id
),
stock_refs AS (
    SELECT
        sm.performed_by AS ref_actor,
        COUNT(*) AS stock_mov_count
    FROM public.stock_movements sm
    GROUP BY sm.performed_by
),
refund_refs AS (
    SELECT
        r.approved_by AS ref_actor,
        COUNT(*) AS refund_count
    FROM public.refunds r
    GROUP BY r.approved_by
)
SELECT
    tp.id AS profile_id,
    tp.user_code,
    tp.organization_id,
    tp.branch_id,
    tp.name,
    tp.email,
    tp.role,
    tp.is_active,
    tp.auth_user_id,
    au.email AS auth_email,
    au.email_confirmed_at,
    au.last_sign_in_at,
    COALESCE(sr.sale_count, 0) AS sales_references,
    COALESCE(ar.audit_count, 0) AS audit_references,
    COALESCE(st.stock_mov_count, 0) AS stock_movement_references,
    COALESCE(rf.refund_count, 0) AS refund_references,
    sa.other_orgs AS shared_with_non_test_orgs,
    CASE
        WHEN sa.other_orgs IS NOT NULL THEN 'RETAIN_SHARED_AUTH_LINK'
        WHEN COALESCE(sr.sale_count, 0) > 0
          OR COALESCE(ar.audit_count, 0) > 0
          OR COALESCE(st.stock_mov_count, 0) > 0
          OR COALESCE(rf.refund_count, 0) > 0
        THEN 'DEACTIVATE_AND_UNLINK_PROFILE'
        ELSE 'DELETE_PROFILE'
    END AS profile_disposition,
    CASE
        WHEN tp.auth_user_id IS NULL THEN 'NO_AUTH_ACCOUNT'
        WHEN sa.other_orgs IS NOT NULL THEN 'RETAIN_SHARED_AUTH_ACCOUNT'
        ELSE 'DELETE_AUTH_ACCOUNT_VIA_ADMIN_API'
    END AS auth_disposition
FROM target_profiles tp
LEFT JOIN auth.users au ON au.id = tp.auth_user_id
LEFT JOIN shared_auth sa ON sa.auth_user_id = tp.auth_user_id
LEFT JOIN sales_refs sr ON sr.profile_id = tp.id
LEFT JOIN audit_refs ar ON ar.profile_id = tp.id
LEFT JOIN stock_refs st ON st.ref_actor IN (tp.id, tp.name, tp.email)
LEFT JOIN refund_refs rf ON rf.ref_actor IN (tp.id, tp.name, tp.email)
ORDER BY tp.organization_id, tp.role, tp.email;

-- ------------------------------------------------------------------------------
-- 5. SUPABASE AUTH USERS MATCHING TEST EMAILS OR TEST PROFILES (UNLINKED CHECK)
-- ------------------------------------------------------------------------------
SELECT
    au.id AS auth_user_id,
    au.email AS auth_email,
    au.created_at,
    au.email_confirmed_at,
    au.last_sign_in_at,
    up.id AS linked_profile_id,
    up.organization_id AS linked_org_id,
    up.role AS linked_role,
    CASE
        WHEN up.organization_id = 'org_apex_01' THEN 'PROTECTED_PRODUCTION_AUTH'
        WHEN up.organization_id NOT IN ('org_slate_billing_01', 'org_slate_crm_01') AND up.id IS NOT NULL THEN 'EXCLUDED_OTHER_ORG_AUTH'
        ELSE 'TEST_SCOPE_CANDIDATE'
    END AS auth_scope
FROM auth.users au
LEFT JOIN public.user_profiles up ON up.auth_user_id = au.id
WHERE au.id IN (
    SELECT auth_user_id
    FROM public.user_profiles
    WHERE organization_id IN ('org_slate_billing_01', 'org_slate_crm_01')
      AND auth_user_id IS NOT NULL
)
   OR LOWER(au.email) IN (
    SELECT LOWER(email)
    FROM public.user_profiles
    WHERE organization_id IN ('org_slate_billing_01', 'org_slate_crm_01')
)
   OR LOWER(au.email) LIKE '%@slatecrm.com'
   OR LOWER(au.email) LIKE '%@slatebilling.com'
ORDER BY au.email;

-- ------------------------------------------------------------------------------
-- 6. EXTENDED FINANCIAL & AUDIT DEPENDENCY SCAN (DYNAMIC OPTIONAL TABLES)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    v_rec RECORD;
    v_ref_count BIGINT;
BEGIN
    FOR v_rec IN
        SELECT * FROM (VALUES
            ('time_logs', 'user_id'),
            ('bank_transactions', 'initiated_by'),
            ('credit_notes', 'created_by'),
            ('credit_notes', 'approved_by'),
            ('customer_receipts', 'created_by'),
            ('purchase_orders', 'created_by'),
            ('goods_receipts', 'received_by'),
            ('supplier_payments', 'created_by'),
            ('debit_notes', 'created_by'),
            ('debit_notes', 'approved_by'),
            ('journal_entries', 'created_by'),
            ('journal_entries', 'approved_by'),
            ('financial_audit_logs', 'user_id'),
            ('bulk_import_batches', 'created_by'),
            ('user_preferences', 'user_id')
        ) AS t(tbl_name, col_name)
    LOOP
        IF EXISTS (
            SELECT 1
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = v_rec.tbl_name
              AND column_name = v_rec.col_name
        ) THEN
            EXECUTE format(
                'SELECT COUNT(*) FROM public.%I t WHERE t.%I IN (SELECT id FROM public.user_profiles WHERE organization_id IN (''org_slate_billing_01'', ''org_slate_crm_01''))',
                v_rec.tbl_name,
                v_rec.col_name
            ) INTO v_ref_count;

            RAISE NOTICE 'Dependency scan %.%: % matching test-profile reference row(s).',
                v_rec.tbl_name, v_rec.col_name, v_ref_count;
        END IF;
    END LOOP;
END $$;

-- ------------------------------------------------------------------------------
-- 7. GUARD VERIFICATION: CONFIRM ZERO OVERLAP WITH org_apex_01
-- ------------------------------------------------------------------------------
SELECT
    COUNT(*) AS overlapping_production_rows
FROM public.user_profiles up_test
JOIN public.user_profiles up_prod
  ON up_prod.organization_id = 'org_apex_01'
 AND (
     (up_test.auth_user_id IS NOT NULL AND up_test.auth_user_id = up_prod.auth_user_id)
     OR LOWER(TRIM(up_test.email)) = LOWER(TRIM(up_prod.email))
 )
WHERE up_test.organization_id IN ('org_slate_billing_01', 'org_slate_crm_01');
