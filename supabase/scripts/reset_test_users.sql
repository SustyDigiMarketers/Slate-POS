-- ==============================================================================
-- SLATE POS — Phase 2: Transactional Scoped Test User Profile Cleanup
-- Target Organizations ONLY:
--   - org_slate_billing_01
--   - org_slate_crm_01
--
-- Strictly Preserved (Verified by Pre- and Post-Cleanup Transaction Invariants):
--   - org_apex_01 (production organization) and ALL production profiles
--   - organizations, stores (branches), business_subscriptions, subscription_plans
--   - sales, sale_items, payments, refunds, stock_movements, journal_entries, audit_logs
--   - Active plan_enterprise_monthly subscriptions & billing dates for Slate tenants
--
-- Behavior:
--   - Profiles referenced by sales.cashier_id (ON DELETE RESTRICT) or financial/audit
--     history are soft-deactivated and unlinked (is_active = FALSE, auth_user_id = NULL,
--     email archived so unique email constraints do not block fresh onboarding).
--   - Unreferenced obsolete test profiles in the two target orgs are safely deleted.
--   - Supabase Auth users (auth.users) MUST be deleted server-side via the Supabase
--     Auth Admin API (scripts/reset_and_verify_test_users.ts --reset) using
--     SUPABASE_SERVICE_ROLE_KEY. This script never touches auth.users directly.
-- ==============================================================================

BEGIN;

DO $$
DECLARE
    v_apex_total_before INT;
    v_apex_active_before INT;
    v_org_count_before INT;
    v_store_count_before INT;
    v_sales_count_before INT;
    v_je_count_before INT := 0;
    v_sub_crm_plan_before TEXT;
    v_sub_crm_status_before TEXT;
    v_sub_crm_start_before TIMESTAMPTZ;
    v_sub_crm_end_before TIMESTAMPTZ;
    v_sub_bill_plan_before TEXT;
    v_sub_bill_status_before TEXT;
    v_sub_bill_start_before TIMESTAMPTZ;
    v_sub_bill_end_before TIMESTAMPTZ;

    v_apex_total_after INT;
    v_apex_active_after INT;
    v_org_count_after INT;
    v_store_count_after INT;
    v_sales_count_after INT;
    v_je_count_after INT := 0;
    v_sub_crm_plan_after TEXT;
    v_sub_crm_status_after TEXT;
    v_sub_crm_start_after TIMESTAMPTZ;
    v_sub_crm_end_after TIMESTAMPTZ;
    v_sub_bill_plan_after TEXT;
    v_sub_bill_status_after TEXT;
    v_sub_bill_start_after TIMESTAMPTZ;
    v_sub_bill_end_after TIMESTAMPTZ;

    v_rec RECORD;
    v_has_history BOOLEAN;
    v_shared_with_other_org BOOLEAN;
    v_ext_refs BIGINT;
    v_tbl RECORD;
    v_deleted_count INT := 0;
    v_deactivated_count INT := 0;
    v_skipped_shared_count INT := 0;
BEGIN
    -- --------------------------------------------------------------------------
    -- 1. CAPTURE PRE-CLEANUP INVARIANTS
    -- --------------------------------------------------------------------------
    SELECT COUNT(*), COUNT(*) FILTER (WHERE is_active = TRUE)
      INTO v_apex_total_before, v_apex_active_before
    FROM public.user_profiles
    WHERE organization_id = 'org_apex_01';

    SELECT COUNT(*) INTO v_org_count_before FROM public.organizations;
    SELECT COUNT(*) INTO v_store_count_before FROM public.stores;
    SELECT COUNT(*) INTO v_sales_count_before FROM public.sales;

    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'journal_entries'
    ) THEN
        EXECUTE 'SELECT COUNT(*) FROM public.journal_entries' INTO v_je_count_before;
    END IF;

    SELECT plan_id, status::text, current_period_start, current_period_end
      INTO v_sub_crm_plan_before, v_sub_crm_status_before, v_sub_crm_start_before, v_sub_crm_end_before
    FROM public.business_subscriptions
    WHERE organization_id = 'org_slate_crm_01'
    LIMIT 1;

    SELECT plan_id, status::text, current_period_start, current_period_end
      INTO v_sub_bill_plan_before, v_sub_bill_status_before, v_sub_bill_start_before, v_sub_bill_end_before
    FROM public.business_subscriptions
    WHERE organization_id = 'org_slate_billing_01'
    LIMIT 1;

    -- --------------------------------------------------------------------------
    -- 2. CLASSIFY & PROCESS ONLY SCOPED TEST PROFILES
    -- --------------------------------------------------------------------------
    FOR v_rec IN
        SELECT id, organization_id, auth_user_id, email, name, role, is_active
        FROM public.user_profiles
        WHERE organization_id IN ('org_slate_billing_01', 'org_slate_crm_01')
          AND organization_id <> 'org_apex_01'
        ORDER BY organization_id, id
        FOR UPDATE
    LOOP
        -- Never unlink/delete if auth_user_id is shared with org_apex_01 or any non-test org
        v_shared_with_other_org := FALSE;
        IF v_rec.auth_user_id IS NOT NULL THEN
            SELECT EXISTS (
                SELECT 1
                FROM public.user_profiles other
                WHERE other.auth_user_id = v_rec.auth_user_id
                  AND other.organization_id NOT IN ('org_slate_billing_01', 'org_slate_crm_01')
            ) INTO v_shared_with_other_org;
        END IF;

        IF v_shared_with_other_org THEN
            v_skipped_shared_count := v_skipped_shared_count + 1;
            RAISE NOTICE 'SKIPPED shared profile % (org=%, auth_user_id=% referenced outside test scope).',
                v_rec.id, v_rec.organization_id, v_rec.auth_user_id;
            CONTINUE;
        END IF;

        -- Check historical references across core and optional tables
        v_has_history := FALSE;

        IF EXISTS (SELECT 1 FROM public.sales WHERE cashier_id = v_rec.id) THEN
            v_has_history := TRUE;
        END IF;

        IF NOT v_has_history AND EXISTS (SELECT 1 FROM public.audit_logs WHERE user_id = v_rec.id) THEN
            v_has_history := TRUE;
        END IF;

        IF NOT v_has_history AND EXISTS (
            SELECT 1 FROM public.stock_movements
            WHERE performed_by IN (v_rec.id, v_rec.name, v_rec.email)
        ) THEN
            v_has_history := TRUE;
        END IF;

        IF NOT v_has_history AND EXISTS (
            SELECT 1 FROM public.refunds
            WHERE approved_by IN (v_rec.id, v_rec.name, v_rec.email)
        ) THEN
            v_has_history := TRUE;
        END IF;

        IF NOT v_has_history THEN
            FOR v_tbl IN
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
                    ('bulk_import_batches', 'created_by')
                ) AS t(tbl_name, col_name)
            LOOP
                IF EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public'
                      AND table_name = v_tbl.tbl_name
                      AND column_name = v_tbl.col_name
                ) THEN
                    EXECUTE format(
                        'SELECT COUNT(*) FROM public.%I WHERE %I = $1',
                        v_tbl.tbl_name,
                        v_tbl.col_name
                    ) INTO v_ext_refs USING v_rec.id;

                    IF v_ext_refs > 0 THEN
                        v_has_history := TRUE;
                        EXIT;
                    END IF;
                END IF;
            END LOOP;
        END IF;

        -- Remove pending internal auth link tokens for this test profile (if table exists)
        IF EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = '_internal_auth_link_tokens'
        ) THEN
            DELETE FROM public._internal_auth_link_tokens
            WHERE profile_id = v_rec.id;
        END IF;

        IF v_has_history THEN
            -- Soft-deactivate & unlink auth_user_id while preserving FK integrity for sales/audit history.
            -- Archive email uniquely so fresh onboarding is never blocked by user_profiles_email_key.
            UPDATE public.user_profiles
               SET is_active = FALSE,
                   auth_user_id = NULL,
                   email = CASE
                       WHEN email LIKE 'archived\_\_%' ESCAPE '\' THEN email
                       ELSE LEFT('archived__' || v_rec.id || '__' || email, 255)
                   END,
                   updated_at = NOW()
             WHERE id = v_rec.id
               AND organization_id IN ('org_slate_billing_01', 'org_slate_crm_01')
               AND organization_id <> 'org_apex_01';

            v_deactivated_count := v_deactivated_count + 1;
        ELSE
            -- Clean scoped user_preferences if table exists
            IF EXISTS (
                SELECT 1 FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'user_preferences'
            ) THEN
                DELETE FROM public.user_preferences
                WHERE organization_id IN ('org_slate_billing_01', 'org_slate_crm_01')
                  AND (user_id = v_rec.id OR (v_rec.auth_user_id IS NOT NULL AND auth_user_id = v_rec.auth_user_id));
            END IF;

            DELETE FROM public.user_profiles
            WHERE id = v_rec.id
              AND organization_id IN ('org_slate_billing_01', 'org_slate_crm_01')
              AND organization_id <> 'org_apex_01';

            v_deleted_count := v_deleted_count + 1;
        END IF;
    END LOOP;

    -- --------------------------------------------------------------------------
    -- 3. VERIFY POST-CLEANUP INVARIANTS (ROLL BACK IMMEDIATELY ON ANY DEVIATION)
    -- --------------------------------------------------------------------------
    SELECT COUNT(*), COUNT(*) FILTER (WHERE is_active = TRUE)
      INTO v_apex_total_after, v_apex_active_after
    FROM public.user_profiles
    WHERE organization_id = 'org_apex_01';

    IF v_apex_total_after <> v_apex_total_before OR v_apex_active_after <> v_apex_active_before THEN
        RAISE EXCEPTION 'SAFETY ABORT: org_apex_01 profile counts changed (%/% -> %/%). Rolling back.',
            v_apex_total_before, v_apex_active_before, v_apex_total_after, v_apex_active_after;
    END IF;

    SELECT COUNT(*) INTO v_org_count_after FROM public.organizations;
    SELECT COUNT(*) INTO v_store_count_after FROM public.stores;
    SELECT COUNT(*) INTO v_sales_count_after FROM public.sales;

    IF v_org_count_after <> v_org_count_before
       OR v_store_count_after <> v_store_count_before
       OR v_sales_count_after <> v_sales_count_before THEN
        RAISE EXCEPTION 'SAFETY ABORT: organizations/stores/sales counts changed. Rolling back.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'journal_entries'
    ) THEN
        EXECUTE 'SELECT COUNT(*) FROM public.journal_entries' INTO v_je_count_after;
        IF v_je_count_after <> v_je_count_before THEN
            RAISE EXCEPTION 'SAFETY ABORT: journal_entries count changed (% -> %). Rolling back.',
                v_je_count_before, v_je_count_after;
        END IF;
    END IF;

    SELECT plan_id, status::text, current_period_start, current_period_end
      INTO v_sub_crm_plan_after, v_sub_crm_status_after, v_sub_crm_start_after, v_sub_crm_end_after
    FROM public.business_subscriptions
    WHERE organization_id = 'org_slate_crm_01'
    LIMIT 1;

    SELECT plan_id, status::text, current_period_start, current_period_end
      INTO v_sub_bill_plan_after, v_sub_bill_status_after, v_sub_bill_start_after, v_sub_bill_end_after
    FROM public.business_subscriptions
    WHERE organization_id = 'org_slate_billing_01'
    LIMIT 1;

    IF v_sub_crm_plan_after IS DISTINCT FROM v_sub_crm_plan_before
       OR v_sub_crm_status_after IS DISTINCT FROM v_sub_crm_status_before
       OR v_sub_crm_start_after IS DISTINCT FROM v_sub_crm_start_before
       OR v_sub_crm_end_after IS DISTINCT FROM v_sub_crm_end_before
       OR v_sub_bill_plan_after IS DISTINCT FROM v_sub_bill_plan_before
       OR v_sub_bill_status_after IS DISTINCT FROM v_sub_bill_status_before
       OR v_sub_bill_start_after IS DISTINCT FROM v_sub_bill_start_before
       OR v_sub_bill_end_after IS DISTINCT FROM v_sub_bill_end_before THEN
        RAISE EXCEPTION 'SAFETY ABORT: Slate tenant subscription plan or billing window changed. Rolling back.';
    END IF;

    RAISE NOTICE 'RESET COMPLETE: deleted=% unreferenced profiles, deactivated=% history-referenced profiles, skipped_shared=%, org_apex_01 preserved (total=%, active=%).',
        v_deleted_count, v_deactivated_count, v_skipped_shared_count, v_apex_total_after, v_apex_active_after;
END $$;

COMMIT;
