/**
 * SLATE POS — Critical Database Privilege, RLS, Function & Auth Remediation
 * Migration: 20261210000001_database_privileges_and_auth_remediation.sql
 *
 * Scope:
 *   Reconciled across the full 57-table public schema produced by migrations
 *   20261010000000 through 20261210000000 (and schema-aware for incremental subsets):
 *   - Revokes all PUBLIC/anon/excessive authenticated privileges on tables, functions, and default ACLs.
 *   - Restores least-privilege authenticated grants per workflow category (Categories A–G, 57/57 tables).
 *   - Hardens guard_user_profile_privilege_escalation(), handle_new_auth_user(), and resolve_and_link_user_profile()
 *     while preserving all 20261210000000 diagnostic states, org/branch active checks, and race-safe locking.
 *   - Eliminates overlapping/broad FOR ALL RLS policies across role_navigation_configs, products,
 *     product_categories, product_barcodes, coupons, business_subscriptions, subscription_invoices,
 *     stores, custom_field_definitions, hardware_printers, time_logs, and accounting ledgers.
 *   - Locks down EXECUTE privileges and sets search_path = public, pg_temp across all SECURITY DEFINER functions.
 *   - Removes blanket authenticated sequence/table/function default privileges for postgres & supabase_admin.
 */

BEGIN;

-- =============================================================================
-- STEP 1: SCHEMA USAGE & PUBLIC / ANONYMOUS TABLE PRIVILEGE REMEDIATION
-- =============================================================================

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public') LOOP
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated;', r.tablename);
        EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role;', r.tablename);
    END LOOP;
END $$;

GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;

-- =============================================================================
-- STEP 2: RECONCILED AUTHENTICATED LEAST-PRIVILEGE TABLE GRANTS (57-TABLE MATRIX)
-- =============================================================================
-- Derived directly from actual client, server, and RPC workflows.
-- Every base table in public schema is classified into exactly one category (A–G).

DO $$
DECLARE
    t TEXT;
    v_cat_a TEXT[] := ARRAY[
        'subscription_plans',
        'business_subscriptions',
        'subscription_invoices',
        'audit_logs',
        'financial_audit_logs',
        'general_ledger',
        'accounting_posting_records'
    ];
    v_cat_b TEXT[] := ARRAY[
        'organizations'
    ];
    v_cat_c TEXT[] := ARRAY[
        'user_profiles',
        'stores'
    ];
    v_cat_d TEXT[] := ARRAY[
        'sales',
        'sale_items',
        'payments',
        'refunds',
        'stock_movements',
        'journal_entry_lines',
        'bulk_import_errors',
        'sync_outbox_events'
    ];
    v_cat_e TEXT[] := ARRAY[
        'credit_notes',
        'customer_receipts',
        'supplier_bills',
        'supplier_payments',
        'goods_receipts',
        'debit_notes',
        'deliveries',
        'bank_accounts',
        'bank_transactions',
        'bank_reconciliations',
        'bank_reconciliation_items',
        'chart_of_accounts',
        'accounting_periods',
        'budgets',
        'budget_lines',
        'journal_entries',
        'bulk_import_batches',
        'hardware_printers',
        'time_logs'
    ];
    v_cat_f TEXT[] := ARRAY[
        'products',
        'product_categories',
        'product_barcodes',
        'custom_field_definitions',
        'customers',
        'quotations',
        'coupons',
        'suppliers',
        'purchase_orders',
        'purchase_order_items',
        'goods_receipt_items',
        'credit_note_items',
        'debit_note_items',
        'expenses',
        'sync_outbox',
        'role_navigation_configs',
        'user_preferences'
    ];
    v_cat_g TEXT[] := ARRAY[
        'payment_webhook_events',
        'security_rate_limits',
        '_internal_auth_link_tokens'
    ];
    v_all_classified TEXT[];
    v_unclassified TEXT[];
BEGIN
    v_all_classified := v_cat_a || v_cat_b || v_cat_c || v_cat_d || v_cat_e || v_cat_f || v_cat_g;

    SELECT ARRAY_AGG(tablename ORDER BY tablename)
      INTO v_unclassified
    FROM pg_tables
    WHERE schemaname = 'public'
      AND NOT (tablename = ANY(v_all_classified));

    IF v_unclassified IS NOT NULL AND array_length(v_unclassified, 1) > 0 THEN
        RAISE EXCEPTION 'Unclassified public tables detected during least-privilege grant reconciliation: %', v_unclassified;
    END IF;

    -- Category A: Reference, Subscriptions & Immutable Audit/GL Ledgers (SELECT only)
    FOREACH t IN ARRAY v_cat_a LOOP
        IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = t) THEN
            EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated;', t);
        END IF;
    END LOOP;

    -- Category B: Tenant Organization Header (SELECT, UPDATE; INSERT via RPC, DELETE prohibited)
    FOREACH t IN ARRAY v_cat_b LOOP
        IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = t) THEN
            EXECUTE format('GRANT SELECT, UPDATE ON TABLE public.%I TO authenticated;', t);
        END IF;
    END LOOP;

    -- Category C: Tenant Staff & Branches (SELECT, INSERT, UPDATE; DELETE prohibited)
    FOREACH t IN ARRAY v_cat_c LOOP
        IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = t) THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE public.%I TO authenticated;', t);
        END IF;
    END LOOP;

    -- Category D: Immutable Financial, Inventory & Sync Event Ledgers (SELECT, INSERT; UPDATE/DELETE prohibited)
    FOREACH t IN ARRAY v_cat_d LOOP
        IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = t) THEN
            EXECUTE format('GRANT SELECT, INSERT ON TABLE public.%I TO authenticated;', t);
        END IF;
    END LOOP;

    -- Category E: Operational Append & Update Modules (SELECT, INSERT, UPDATE; DELETE prohibited)
    FOREACH t IN ARRAY v_cat_e LOOP
        IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = t) THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE public.%I TO authenticated;', t);
        END IF;
    END LOOP;

    -- Category F: Operational CRUD Tables & Replaceable Line-Item Child Tables (SELECT, INSERT, UPDATE, DELETE)
    FOREACH t IN ARRAY v_cat_f LOOP
        IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = t) THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated;', t);
        END IF;
    END LOOP;

    -- Category G: Internal Security, Rate-Limit & Webhook Tables (Zero access for PUBLIC, anon, authenticated)
    FOREACH t IN ARRAY v_cat_g LOOP
        IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = t) THEN
            EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated;', t);
        END IF;
    END LOOP;
END $$;

-- =============================================================================
-- STEP 3: DATABASE-CONTROLLED ONE-TIME LINK TOKEN TABLE
-- =============================================================================

CREATE TABLE IF NOT EXISTS public._internal_auth_link_tokens (
    profile_id TEXT PRIMARY KEY,
    auth_uid UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL
);

ALTER TABLE public._internal_auth_link_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public._internal_auth_link_tokens FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public._internal_auth_link_tokens TO postgres, service_role;

DROP POLICY IF EXISTS "Internal Auth Link Tokens Service Role Only" ON public._internal_auth_link_tokens;
CREATE POLICY "Internal Auth Link Tokens Service Role Only" ON public._internal_auth_link_tokens
    FOR ALL TO service_role
    USING (public.is_trusted_service_role())
    WITH CHECK (public.is_trusted_service_role());

-- =============================================================================
-- STEP 4: HARDENED SECURITY DEFINER HELPER FUNCTIONS (Strict search_path)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.is_trusted_service_role()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT current_setting('request.jwt.claim.role', true) = 'service_role'
        OR auth.role() = 'service_role';
$$;

CREATE OR REPLACE FUNCTION public.current_user_org()
RETURNS VARCHAR
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT organization_id::VARCHAR
    FROM public.user_profiles
    WHERE auth_user_id = auth.uid()
      AND is_active = TRUE
    LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.current_user_org_id()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT public.current_user_org()::TEXT;
$$;

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS user_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT role
    FROM public.user_profiles
    WHERE auth_user_id = auth.uid()
      AND is_active = TRUE
    LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.current_user_branch_id()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT branch_id::TEXT
    FROM public.user_profiles
    WHERE auth_user_id = auth.uid()
      AND is_active = TRUE
    LIMIT 1;
$$;

-- =============================================================================
-- STEP 5: PROFILE PRIVILEGE ESCALATION PROTECTION TRIGGER ON user_profiles
-- (Preserves 20261210000000 active org/branch validation & 6-role checks)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.guard_user_profile_privilege_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_actor_auth UUID := auth.uid();
    v_actor_role TEXT;
    v_actor_org TEXT;
    v_is_service BOOLEAN := public.is_trusted_service_role();
BEGIN
    IF v_is_service
       OR (
           session_user IN ('postgres', 'supabase_admin')
           AND COALESCE(NULLIF(current_setting('role', true), ''), 'none') IN ('none', 'postgres', 'supabase_admin')
           AND COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), '') NOT IN ('anon', 'authenticated')
       )
    THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    -- Internal atomic linking token check (auth_user_id assignment ONLY)
    IF TG_OP = 'UPDATE' AND NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
        IF OLD.auth_user_id IS NULL
           AND NEW.role::text IS NOT DISTINCT FROM OLD.role::text
           AND NEW.organization_id IS NOT DISTINCT FROM OLD.organization_id
           AND NEW.is_active IS NOT DISTINCT FROM OLD.is_active
           AND NEW.permissions IS NOT DISTINCT FROM OLD.permissions
           AND NEW.branch_id IS NOT DISTINCT FROM OLD.branch_id
           AND EXISTS (
               SELECT 1 FROM public._internal_auth_link_tokens
               WHERE profile_id = OLD.id
                 AND auth_uid = NEW.auth_user_id
                 AND expires_at >= clock_timestamp()
           ) THEN
            DELETE FROM public._internal_auth_link_tokens WHERE profile_id = OLD.id;
            NEW.updated_at := NOW();
            RETURN NEW;
        ELSE
            RAISE EXCEPTION 'Direct modification of auth_user_id is prohibited. Profiles must be linked via verified authentication workflows.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    IF v_actor_auth IS NULL THEN
        RAISE EXCEPTION 'Authentication required for user profile modifications.' USING ERRCODE = '42501';
    END IF;

    SELECT role::text, organization_id::text INTO v_actor_role, v_actor_org
    FROM public.user_profiles
    WHERE auth_user_id = v_actor_auth
      AND is_active = TRUE
    LIMIT 1;

    IF v_actor_role IS NULL THEN
        RAISE EXCEPTION 'Authorized actor profile not found or inactive.' USING ERRCODE = '42501';
    END IF;

    IF NEW.role::text NOT IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER', 'CASHIER', 'STORE_OFFICER', 'PURCHASE_OFFICER') THEN
        RAISE EXCEPTION 'Invalid role "%". Allowed roles: SUPER_ADMIN, ORG_ADMIN, MANAGER, CASHIER, STORE_OFFICER, PURCHASE_OFFICER.', NEW.role
            USING ERRCODE = '22023';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF v_actor_role NOT IN ('SUPER_ADMIN', 'ORG_ADMIN') THEN
            RAISE EXCEPTION 'Only Super Admins and Organization Admins can create user profiles.' USING ERRCODE = '42501';
        END IF;
        IF NEW.organization_id::text IS DISTINCT FROM v_actor_org AND v_actor_role <> 'SUPER_ADMIN' THEN
            RAISE EXCEPTION 'Cannot create user profiles outside your organization.' USING ERRCODE = '42501';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = NEW.organization_id AND is_active = TRUE) THEN
            RAISE EXCEPTION 'Target organization % does not exist or is inactive.', NEW.organization_id USING ERRCODE = '22023';
        END IF;
        IF NEW.role::text = 'SUPER_ADMIN' AND v_actor_role <> 'SUPER_ADMIN' THEN
            RAISE EXCEPTION 'Organization administrators cannot create SUPER_ADMIN profiles.' USING ERRCODE = '42501';
        END IF;
        IF NEW.auth_user_id IS NOT NULL AND v_actor_role <> 'SUPER_ADMIN' THEN
            RAISE EXCEPTION 'Direct auth_user_id assignment on profile creation is prohibited. Profiles must be linked via atomic profile linking.' USING ERRCODE = '42501';
        END IF;
        IF NEW.branch_id IS NOT NULL THEN
            IF NOT EXISTS (
                SELECT 1 FROM public.stores
                WHERE id = NEW.branch_id
                  AND organization_id = NEW.organization_id
                  AND is_active = TRUE
            ) THEN
                RAISE EXCEPTION 'Invalid or inactive branch assignment: branch % does not exist as an active store in organization %.', NEW.branch_id, NEW.organization_id
                    USING ERRCODE = '22023';
            END IF;
        END IF;
        NEW.updated_at := NOW();
        RETURN NEW;
    END IF;

    -- UPDATE Checks
    IF OLD.organization_id::text IS DISTINCT FROM v_actor_org AND v_actor_role <> 'SUPER_ADMIN' THEN
        RAISE EXCEPTION 'Cross-tenant profile modification is strictly prohibited.' USING ERRCODE = '42501';
    END IF;

    IF OLD.auth_user_id = v_actor_auth THEN
        IF NEW.role::text IS DISTINCT FROM OLD.role::text THEN
            RAISE EXCEPTION 'Users are prohibited from modifying their own role.' USING ERRCODE = '42501';
        END IF;
        IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
            RAISE EXCEPTION 'Users cannot modify their own organization assignment.' USING ERRCODE = '42501';
        END IF;
        IF NEW.is_active IS DISTINCT FROM OLD.is_active THEN
            RAISE EXCEPTION 'Users cannot alter their own account activation status.' USING ERRCODE = '42501';
        END IF;
        IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
            RAISE EXCEPTION 'Users cannot alter their own auth user mapping.' USING ERRCODE = '42501';
        END IF;
        IF NEW.permissions IS DISTINCT FROM OLD.permissions THEN
            RAISE EXCEPTION 'Users cannot modify their own permissions.' USING ERRCODE = '42501';
        END IF;
        IF NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
            RAISE EXCEPTION 'Users cannot alter their own branch assignment.' USING ERRCODE = '42501';
        END IF;
    END IF;

    IF NEW.branch_id IS NOT NULL AND NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.stores
            WHERE id = NEW.branch_id
              AND organization_id = NEW.organization_id
              AND is_active = TRUE
        ) THEN
            RAISE EXCEPTION 'Invalid or inactive branch assignment: branch % does not exist as an active store in organization %.', NEW.branch_id, NEW.organization_id
                USING ERRCODE = '22023';
        END IF;
    END IF;

    IF v_actor_role = 'ORG_ADMIN' THEN
        IF OLD.role::text = 'SUPER_ADMIN' OR NEW.role::text = 'SUPER_ADMIN' THEN
            RAISE EXCEPTION 'Organization Admins cannot assign or modify Super Admin roles.' USING ERRCODE = '42501';
        END IF;
        IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
            RAISE EXCEPTION 'Organization Admins cannot transfer organization ownership.' USING ERRCODE = '42501';
        END IF;
        IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
            RAISE EXCEPTION 'Organization Admins cannot modify auth_user_id mappings directly.' USING ERRCODE = '42501';
        END IF;
    END IF;

    IF v_actor_role NOT IN ('SUPER_ADMIN', 'ORG_ADMIN') AND OLD.auth_user_id IS DISTINCT FROM v_actor_auth THEN
        RAISE EXCEPTION 'Staff members cannot modify other user profiles.' USING ERRCODE = '42501';
    END IF;

    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_user_profile_privilege_escalation ON public.user_profiles;
CREATE TRIGGER trg_guard_user_profile_privilege_escalation
    BEFORE INSERT OR UPDATE ON public.user_profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_user_profile_privilege_escalation();

-- =============================================================================
-- STEP 6: HARDENED AUTH TRIGGER ON auth.users (handle_new_auth_user)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_norm_email TEXT;
    v_is_email_confirmed BOOLEAN;
    v_active_match_count INT := 0;
    v_target_profile RECORD;
BEGIN
    v_norm_email := LOWER(TRIM(COALESCE(NEW.email, '')));
    IF v_norm_email = '' THEN
        RETURN NEW;
    END IF;

    -- Strictly require confirmed email before linking
    v_is_email_confirmed := (NEW.email_confirmed_at IS NOT NULL OR NEW.confirmed_at IS NOT NULL);
    IF NOT v_is_email_confirmed THEN
        RETURN NEW;
    END IF;

    -- If this Auth UID is already linked to any active profile, exit cleanly
    IF EXISTS (SELECT 1 FROM public.user_profiles WHERE auth_user_id = NEW.id AND is_active = TRUE) THEN
        RETURN NEW;
    END IF;

    -- Count active matching profiles by normalized email
    SELECT COUNT(*) INTO v_active_match_count
    FROM public.user_profiles
    WHERE LOWER(TRIM(email)) = v_norm_email
      AND is_active = TRUE;

    -- Reject missing, inactive-only, or ambiguous duplicate matches (must be exactly 1)
    IF v_active_match_count <> 1 THEN
        RETURN NEW;
    END IF;

    -- Lock and select unclaimed active target profile in an active organization
    SELECT up.* INTO v_target_profile
    FROM public.user_profiles up
    JOIN public.organizations o ON o.id = up.organization_id AND o.is_active = TRUE
    WHERE LOWER(TRIM(up.email)) = v_norm_email
      AND up.is_active = TRUE
      AND up.auth_user_id IS NULL
    FOR UPDATE OF up SKIP LOCKED;

    IF v_target_profile.id IS NOT NULL THEN
        INSERT INTO public._internal_auth_link_tokens (profile_id, auth_uid, expires_at)
        VALUES (v_target_profile.id, NEW.id, clock_timestamp() + interval '10 seconds')
        ON CONFLICT (profile_id) DO UPDATE SET auth_uid = EXCLUDED.auth_uid, expires_at = EXCLUDED.expires_at;

        UPDATE public.user_profiles
           SET auth_user_id = NEW.id,
               updated_at = NOW()
         WHERE id = v_target_profile.id
           AND auth_user_id IS NULL
           AND is_active = TRUE
           AND NOT EXISTS (
               SELECT 1 FROM public.user_profiles other
               WHERE other.auth_user_id = NEW.id AND other.is_active = TRUE
           );

        DELETE FROM public._internal_auth_link_tokens WHERE profile_id = v_target_profile.id;
    END IF;

    RETURN NEW;
END;
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth') THEN
        DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
        CREATE TRIGGER on_auth_user_created
            AFTER INSERT OR UPDATE OF email_confirmed_at, confirmed_at, email ON auth.users
            FOR EACH ROW
            EXECUTE FUNCTION public.handle_new_auth_user();
    END IF;
END $$;

-- =============================================================================
-- STEP 7: HARDENED ATOMIC PROFILE RESOLUTION RPC (resolve_and_link_user_profile)
-- (Preserves 20261210000000 diagnostics + FOR UPDATE SKIP LOCKED race protection)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.resolve_and_link_user_profile()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_auth_uid UUID := auth.uid();
    v_auth_email TEXT;
    v_email_verified BOOLEAN := FALSE;
    v_invite_pending BOOLEAN := FALSE;
    v_linked_active_count INT := 0;
    v_linked_total_count INT := 0;
    v_email_active_count INT := 0;
    v_email_total_count INT := 0;
    v_row_count INT := 0;
    v_profile RECORD;
    v_org RECORD;
    v_branch RECORD;
    v_updated public.user_profiles%ROWTYPE;
BEGIN
    IF v_auth_uid IS NULL THEN
        RETURN jsonb_build_object('status', 'UNAUTHENTICATED');
    END IF;

    SELECT
        LOWER(TRIM(au.email)),
        (au.email_confirmed_at IS NOT NULL OR au.confirmed_at IS NOT NULL),
        (au.invited_at IS NOT NULL AND au.email_confirmed_at IS NULL AND au.confirmed_at IS NULL)
      INTO v_auth_email, v_email_verified, v_invite_pending
    FROM auth.users au
    WHERE au.id = v_auth_uid;

    -- 1. Check profiles already bound to auth_user_id (including inactive check)
    SELECT
        COUNT(*) FILTER (WHERE is_active = TRUE),
        COUNT(*)
      INTO v_linked_active_count, v_linked_total_count
    FROM public.user_profiles
    WHERE auth_user_id = v_auth_uid;

    IF v_linked_active_count > 1 THEN
        RETURN jsonb_build_object('status', 'CONFLICT_MULTIPLE_PROFILES');
    END IF;

    IF v_linked_active_count = 0 AND v_linked_total_count > 0 THEN
        RETURN jsonb_build_object('status', 'PROFILE_INACTIVE');
    END IF;

    IF v_linked_active_count = 1 THEN
        SELECT * INTO v_profile
        FROM public.user_profiles
        WHERE auth_user_id = v_auth_uid
          AND is_active = TRUE
        LIMIT 1;

        IF v_auth_email IS NOT NULL AND v_profile.email IS NOT NULL AND LOWER(TRIM(v_profile.email)) <> v_auth_email THEN
            RETURN jsonb_build_object('status', 'CONFLICT_CLAIMED');
        END IF;

        SELECT id, name, is_active INTO v_org
        FROM public.organizations
        WHERE id = v_profile.organization_id
        LIMIT 1;

        IF v_org.id IS NULL OR v_org.is_active = FALSE THEN
            RETURN jsonb_build_object('status', 'ORG_INACTIVE_OR_MISSING');
        END IF;

        IF v_profile.branch_id IS NOT NULL THEN
            SELECT id, organization_id, code, name, is_active INTO v_branch
            FROM public.stores
            WHERE id = v_profile.branch_id
              AND organization_id = v_profile.organization_id
            LIMIT 1;

            IF v_branch.id IS NULL OR v_branch.is_active = FALSE THEN
                RETURN jsonb_build_object('status', 'BRANCH_INVALID_OR_INACTIVE');
            END IF;
        END IF;

        RETURN jsonb_build_object(
            'status', 'RESOLVED',
            'organization', jsonb_build_object(
                'id', v_org.id,
                'name', v_org.name,
                'is_active', v_org.is_active
            ),
            'branch', CASE WHEN v_branch.id IS NOT NULL THEN jsonb_build_object(
                'id', v_branch.id,
                'organization_id', v_branch.organization_id,
                'code', v_branch.code,
                'name', v_branch.name,
                'is_active', v_branch.is_active
            ) ELSE NULL END,
            'profile', jsonb_build_object(
                'id', v_profile.id,
                'auth_user_id', v_profile.auth_user_id,
                'user_code', v_profile.user_code,
                'name', v_profile.name,
                'email', v_profile.email,
                'phone', v_profile.phone,
                'role', v_profile.role,
                'organization_id', v_profile.organization_id,
                'branch_id', v_profile.branch_id,
                'is_active', v_profile.is_active,
                'avatar_url', v_profile.avatar_url,
                'permissions', v_profile.permissions
            )
        );
    END IF;

    -- 2. Verified email fallback ONLY when email is confirmed
    IF v_invite_pending THEN
        RETURN jsonb_build_object('status', 'INVITATION_PENDING');
    END IF;

    IF v_auth_email IS NULL OR v_auth_email = '' OR NOT COALESCE(v_email_verified, FALSE) THEN
        RETURN jsonb_build_object('status', 'UNVERIFIED_EMAIL');
    END IF;

    SELECT
        COUNT(*) FILTER (WHERE is_active = TRUE),
        COUNT(*)
      INTO v_email_active_count, v_email_total_count
    FROM public.user_profiles
    WHERE LOWER(TRIM(email)) = v_auth_email;

    IF v_email_total_count = 0 THEN
        RETURN jsonb_build_object('status', 'NOT_FOUND');
    END IF;

    IF v_email_active_count = 0 THEN
        RETURN jsonb_build_object('status', 'PROFILE_INACTIVE');
    END IF;

    IF v_email_active_count > 1 THEN
        RETURN jsonb_build_object('status', 'CONFLICT_DUPLICATE_EMAIL');
    END IF;

    -- Lock unclaimed target row atomically to prevent concurrent race claiming
    SELECT * INTO v_profile
    FROM public.user_profiles
    WHERE LOWER(TRIM(email)) = v_auth_email
      AND is_active = TRUE
      AND auth_user_id IS NULL
    FOR UPDATE SKIP LOCKED;

    IF v_profile.id IS NULL THEN
        RETURN jsonb_build_object('status', 'CONFLICT_CLAIMED');
    END IF;

    SELECT id, name, is_active INTO v_org
    FROM public.organizations
    WHERE id = v_profile.organization_id
    LIMIT 1;

    IF v_org.id IS NULL OR v_org.is_active = FALSE THEN
        RETURN jsonb_build_object('status', 'ORG_INACTIVE_OR_MISSING');
    END IF;

    IF v_profile.branch_id IS NOT NULL THEN
        SELECT id, organization_id, code, name, is_active INTO v_branch
        FROM public.stores
        WHERE id = v_profile.branch_id
          AND organization_id = v_profile.organization_id
        LIMIT 1;

        IF v_branch.id IS NULL OR v_branch.is_active = FALSE THEN
            RETURN jsonb_build_object('status', 'BRANCH_INVALID_OR_INACTIVE');
        END IF;
    END IF;

    DELETE FROM public._internal_auth_link_tokens WHERE expires_at < clock_timestamp();

    INSERT INTO public._internal_auth_link_tokens (profile_id, auth_uid, expires_at)
    VALUES (v_profile.id, v_auth_uid, clock_timestamp() + interval '10 seconds')
    ON CONFLICT (profile_id) DO UPDATE SET auth_uid = EXCLUDED.auth_uid, expires_at = EXCLUDED.expires_at;

    UPDATE public.user_profiles
       SET auth_user_id = v_auth_uid,
           updated_at = NOW()
     WHERE id = v_profile.id
       AND auth_user_id IS NULL
       AND is_active = TRUE
       AND NOT EXISTS (
           SELECT 1 FROM public.user_profiles other
           WHERE other.auth_user_id = v_auth_uid AND other.is_active = TRUE
       )
    RETURNING * INTO v_updated;

    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    IF v_row_count <> 1 THEN
        DELETE FROM public._internal_auth_link_tokens WHERE profile_id = v_profile.id;
        RETURN jsonb_build_object('status', 'CONFLICT_CONCURRENT_LINK');
    END IF;

    DELETE FROM public._internal_auth_link_tokens WHERE profile_id = v_profile.id;

    RETURN jsonb_build_object(
        'status', 'LINKED',
        'organization', jsonb_build_object(
            'id', v_org.id,
            'name', v_org.name,
            'is_active', v_org.is_active
        ),
        'branch', CASE WHEN v_branch.id IS NOT NULL THEN jsonb_build_object(
            'id', v_branch.id,
            'organization_id', v_branch.organization_id,
            'code', v_branch.code,
            'name', v_branch.name,
            'is_active', v_branch.is_active
        ) ELSE NULL END,
        'profile', jsonb_build_object(
            'id', v_updated.id,
            'auth_user_id', v_updated.auth_user_id,
            'user_code', v_updated.user_code,
            'name', v_updated.name,
            'email', v_updated.email,
            'phone', v_updated.phone,
            'role', v_updated.role,
            'organization_id', v_updated.organization_id,
            'branch_id', v_updated.branch_id,
            'is_active', v_updated.is_active,
            'avatar_url', v_updated.avatar_url,
            'permissions', v_updated.permissions
        )
    );
END;
$$;

-- =============================================================================
-- STEP 8: RECONCILED RLS POLICIES ACROSS ALL 57 TABLES
-- =============================================================================

-- Ensure RLS is enabled on every public base table
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public') LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', r.tablename);
    END LOOP;
END $$;

-- 8.1 user_profiles RLS Policies
DROP POLICY IF EXISTS "User Profiles Select Policy" ON public.user_profiles;
DROP POLICY IF EXISTS "User Profiles Insert Policy" ON public.user_profiles;
DROP POLICY IF EXISTS "User Profiles Admin Update Policy" ON public.user_profiles;
DROP POLICY IF EXISTS "User Profiles Update Policy" ON public.user_profiles;
DROP POLICY IF EXISTS "User Profiles Delete Policy" ON public.user_profiles;

CREATE POLICY "User Profiles Select Policy" ON public.user_profiles
    FOR SELECT TO authenticated
    USING (
        public.is_trusted_service_role()
        OR auth_user_id = auth.uid()
        OR (
            organization_id::text = public.current_user_org()
            AND public.current_user_role() IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER')
        )
    );

CREATE POLICY "User Profiles Insert Policy" ON public.user_profiles
    FOR INSERT TO authenticated
    WITH CHECK (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND public.current_user_role() IN ('SUPER_ADMIN', 'ORG_ADMIN')
            AND (role <> 'SUPER_ADMIN' OR public.current_user_role() = 'SUPER_ADMIN')
            AND auth_user_id IS NULL
        )
    );

CREATE POLICY "User Profiles Admin Update Policy" ON public.user_profiles
    FOR UPDATE TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (
                auth_user_id = auth.uid()
                OR public.current_user_role() IN ('SUPER_ADMIN', 'ORG_ADMIN')
            )
        )
    )
    WITH CHECK (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (public.current_user_role() = 'SUPER_ADMIN' OR role <> 'SUPER_ADMIN')
            AND (
                auth_user_id IS DISTINCT FROM auth.uid()
                OR (
                    role = public.current_user_role()
                    AND is_active = TRUE
                    AND organization_id::text = public.current_user_org()
                    AND auth_user_id = auth.uid()
                )
            )
            AND (
                auth_user_id = auth.uid()
                OR public.current_user_role() IN ('SUPER_ADMIN', 'ORG_ADMIN')
            )
        )
    );

-- 8.2 business_subscriptions & subscription_invoices RLS Policies
-- Read-only for SUPER_ADMIN / ORG_ADMIN (SUBSCRIPTIONS_VIEW); staff check entitlement via get_my_subscription_status() RPC.
-- Client writes are completely disabled (webhook/server-managed via service_role).
DROP POLICY IF EXISTS "tenant_isolation_org_subscriptions" ON public.business_subscriptions;
DROP POLICY IF EXISTS "business_subscriptions_update_policy" ON public.business_subscriptions;
DROP POLICY IF EXISTS "business_subscriptions_select_tenant" ON public.business_subscriptions;
DROP POLICY IF EXISTS "subscription_invoices_select_policy" ON public.subscription_invoices;
DROP POLICY IF EXISTS "subscription_invoices_select_tenant" ON public.subscription_invoices;

CREATE POLICY "business_subscriptions_select_tenant" ON public.business_subscriptions
    FOR SELECT TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND public.has_permission('SUBSCRIPTIONS_VIEW')
        )
    );

CREATE POLICY "subscription_invoices_select_tenant" ON public.subscription_invoices
    FOR SELECT TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND public.has_permission('SUBSCRIPTIONS_VIEW')
        )
    );

-- 8.3 role_navigation_configs RLS Policies
-- Strictly SUPER_ADMIN & ORG_ADMIN writes (ROLES_MANAGE); MANAGER is read-only (matches roleNavigation.ts & permissions.ts).
DROP POLICY IF EXISTS role_nav_select_tenant ON public.role_navigation_configs;
DROP POLICY IF EXISTS role_nav_admin_all ON public.role_navigation_configs;
DROP POLICY IF EXISTS role_nav_manager_update ON public.role_navigation_configs;
DROP POLICY IF EXISTS role_nav_manager_modify ON public.role_navigation_configs;
DROP POLICY IF EXISTS "Role Nav Select Policy" ON public.role_navigation_configs;
DROP POLICY IF EXISTS "Role Nav Insert Policy" ON public.role_navigation_configs;
DROP POLICY IF EXISTS "Role Nav Update Policy" ON public.role_navigation_configs;
DROP POLICY IF EXISTS "Role Nav Delete Policy" ON public.role_navigation_configs;

CREATE POLICY "Role Nav Select Policy" ON public.role_navigation_configs
    FOR SELECT TO authenticated
    USING (
        public.is_trusted_service_role()
        OR organization_id::text = public.current_user_org()
    );

CREATE POLICY "Role Nav Insert Policy" ON public.role_navigation_configs
    FOR INSERT TO authenticated
    WITH CHECK (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND public.has_permission('ROLES_MANAGE')
            AND (public.current_user_role() = 'SUPER_ADMIN' OR role <> 'SUPER_ADMIN')
        )
    );

CREATE POLICY "Role Nav Update Policy" ON public.role_navigation_configs
    FOR UPDATE TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND public.has_permission('ROLES_MANAGE')
            AND (public.current_user_role() = 'SUPER_ADMIN' OR role <> 'SUPER_ADMIN')
        )
    )
    WITH CHECK (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND public.has_permission('ROLES_MANAGE')
            AND (public.current_user_role() = 'SUPER_ADMIN' OR role <> 'SUPER_ADMIN')
        )
    );

CREATE POLICY "Role Nav Delete Policy" ON public.role_navigation_configs
    FOR DELETE TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND public.has_permission('ROLES_MANAGE')
            AND (public.current_user_role() = 'SUPER_ADMIN' OR role <> 'SUPER_ADMIN')
        )
    );

-- 8.4 audit_logs RLS Policies (Read-only for managers/admins; writes strictly service_role)
DROP POLICY IF EXISTS "Audit Logs Select Policy" ON public.audit_logs;
DROP POLICY IF EXISTS "Audit Logs Insert Policy" ON public.audit_logs;
DROP POLICY IF EXISTS "Audit Logs Service Role Insert Policy" ON public.audit_logs;

CREATE POLICY "Audit Logs Select Policy" ON public.audit_logs
    FOR SELECT TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (
                public.has_permission('AUDIT_VIEW')
                OR public.current_user_role() IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER')
            )
        )
    );

CREATE POLICY "Audit Logs Service Role Insert Policy" ON public.audit_logs
    FOR INSERT TO service_role
    WITH CHECK (public.is_trusted_service_role());

-- 8.5 products, product_categories, product_barcodes & coupons RLS Policies
-- Explicit per-operation policies; STORE_OFFICER / PURCHASE_OFFICER cannot DELETE products/categories.
DROP POLICY IF EXISTS "Products Select Policy" ON public.products;
DROP POLICY IF EXISTS "Products Insert Policy" ON public.products;
DROP POLICY IF EXISTS "Products Update Policy" ON public.products;
DROP POLICY IF EXISTS "Products Delete Policy" ON public.products;
DROP POLICY IF EXISTS "Products Manage Policy" ON public.products;
DROP POLICY IF EXISTS "Products Insert/Update Policy" ON public.products;

CREATE POLICY "Products Select Policy" ON public.products
    FOR SELECT TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (organization_id::text = public.current_user_org() AND public.has_permission('PRODUCTS_VIEW'))
    );

CREATE POLICY "Products Insert Policy" ON public.products
    FOR INSERT TO authenticated
    WITH CHECK (
        public.is_trusted_service_role()
        OR (organization_id::text = public.current_user_org() AND public.has_permission('PRODUCTS_CREATE'))
    );

CREATE POLICY "Products Update Policy" ON public.products
    FOR UPDATE TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (public.has_permission('PRODUCTS_EDIT') OR public.has_permission('INVENTORY_ADJUST'))
        )
    )
    WITH CHECK (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (public.has_permission('PRODUCTS_EDIT') OR public.has_permission('INVENTORY_ADJUST'))
        )
    );

CREATE POLICY "Products Delete Policy" ON public.products
    FOR DELETE TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND public.has_permission('PRODUCTS_EDIT')
            AND public.current_user_role() IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER')
        )
    );

DROP POLICY IF EXISTS "Product Categories Select Policy" ON public.product_categories;
DROP POLICY IF EXISTS "Product Categories Manage Policy" ON public.product_categories;
DROP POLICY IF EXISTS "Product Categories Insert Policy" ON public.product_categories;
DROP POLICY IF EXISTS "Product Categories Update Policy" ON public.product_categories;
DROP POLICY IF EXISTS "Product Categories Delete Policy" ON public.product_categories;

CREATE POLICY "Product Categories Select Policy" ON public.product_categories
    FOR SELECT TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (organization_id::text = public.current_user_org() AND public.has_permission('PRODUCTS_VIEW'))
    );

CREATE POLICY "Product Categories Insert Policy" ON public.product_categories
    FOR INSERT TO authenticated
    WITH CHECK (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (public.has_permission('PRODUCTS_CREATE') OR public.has_permission('PRODUCTS_EDIT'))
        )
    );

CREATE POLICY "Product Categories Update Policy" ON public.product_categories
    FOR UPDATE TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (public.has_permission('PRODUCTS_CREATE') OR public.has_permission('PRODUCTS_EDIT'))
        )
    )
    WITH CHECK (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (public.has_permission('PRODUCTS_CREATE') OR public.has_permission('PRODUCTS_EDIT'))
        )
    );

CREATE POLICY "Product Categories Delete Policy" ON public.product_categories
    FOR DELETE TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND public.has_permission('PRODUCTS_EDIT')
            AND public.current_user_role() IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER')
        )
    );

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'product_barcodes') THEN
        DROP POLICY IF EXISTS "Product Barcodes Select Policy" ON public.product_barcodes;
        DROP POLICY IF EXISTS "Product Barcodes Manage Policy" ON public.product_barcodes;
        DROP POLICY IF EXISTS "Product Barcodes Insert Policy" ON public.product_barcodes;
        DROP POLICY IF EXISTS "Product Barcodes Update Policy" ON public.product_barcodes;
        DROP POLICY IF EXISTS "Product Barcodes Delete Policy" ON public.product_barcodes;

        CREATE POLICY "Product Barcodes Select Policy" ON public.product_barcodes
            FOR SELECT TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (organization_id::text = public.current_user_org() AND public.has_permission('PRODUCTS_VIEW'))
            );

        CREATE POLICY "Product Barcodes Insert Policy" ON public.product_barcodes
            FOR INSERT TO authenticated
            WITH CHECK (
                public.is_trusted_service_role()
                OR (
                    organization_id::text = public.current_user_org()
                    AND (public.has_permission('PRODUCTS_CREATE') OR public.has_permission('PRODUCTS_EDIT'))
                )
            );

        CREATE POLICY "Product Barcodes Update Policy" ON public.product_barcodes
            FOR UPDATE TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (
                    organization_id::text = public.current_user_org()
                    AND (public.has_permission('PRODUCTS_CREATE') OR public.has_permission('PRODUCTS_EDIT'))
                )
            )
            WITH CHECK (
                public.is_trusted_service_role()
                OR (
                    organization_id::text = public.current_user_org()
                    AND (public.has_permission('PRODUCTS_CREATE') OR public.has_permission('PRODUCTS_EDIT'))
                )
            );

        CREATE POLICY "Product Barcodes Delete Policy" ON public.product_barcodes
            FOR DELETE TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (
                    organization_id::text = public.current_user_org()
                    AND (public.has_permission('PRODUCTS_CREATE') OR public.has_permission('PRODUCTS_EDIT'))
                )
            );
    END IF;
END $$;

DROP POLICY IF EXISTS "Coupons Select Policy" ON public.coupons;
DROP POLICY IF EXISTS "Coupons Manage Policy" ON public.coupons;
DROP POLICY IF EXISTS "Coupons Insert Policy" ON public.coupons;
DROP POLICY IF EXISTS "Coupons Update Policy" ON public.coupons;
DROP POLICY IF EXISTS "Coupons Delete Policy" ON public.coupons;

CREATE POLICY "Coupons Select Policy" ON public.coupons
    FOR SELECT TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (
                public.has_permission('POS_USE')
                OR public.has_permission('SALES_VIEW')
                OR public.has_permission('ORG_SETTINGS_MANAGE')
            )
        )
    );

CREATE POLICY "Coupons Insert Policy" ON public.coupons
    FOR INSERT TO authenticated
    WITH CHECK (
        public.is_trusted_service_role()
        OR (organization_id::text = public.current_user_org() AND public.has_permission('ORG_SETTINGS_MANAGE'))
    );

CREATE POLICY "Coupons Update Policy" ON public.coupons
    FOR UPDATE TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (organization_id::text = public.current_user_org() AND public.has_permission('ORG_SETTINGS_MANAGE'))
    )
    WITH CHECK (
        public.is_trusted_service_role()
        OR (organization_id::text = public.current_user_org() AND public.has_permission('ORG_SETTINGS_MANAGE'))
    );

CREATE POLICY "Coupons Delete Policy" ON public.coupons
    FOR DELETE TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (organization_id::text = public.current_user_org() AND public.has_permission('ORG_SETTINGS_MANAGE'))
    );

-- 8.6 custom_field_definitions, hardware_printers & time_logs (Role-scoped TO authenticated)
DROP POLICY IF EXISTS "Custom Fields Access Policy" ON public.custom_field_definitions;
DROP POLICY IF EXISTS "Custom Fields Select Policy" ON public.custom_field_definitions;
DROP POLICY IF EXISTS "Custom Fields Insert Policy" ON public.custom_field_definitions;
DROP POLICY IF EXISTS "Custom Fields Update Policy" ON public.custom_field_definitions;
DROP POLICY IF EXISTS "Custom Fields Delete Policy" ON public.custom_field_definitions;

CREATE POLICY "Custom Fields Select Policy" ON public.custom_field_definitions
    FOR SELECT TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (public.has_permission('QUOTES_VIEW') OR public.has_permission('SETTINGS_VIEW'))
        )
    );

CREATE POLICY "Custom Fields Insert Policy" ON public.custom_field_definitions
    FOR INSERT TO authenticated
    WITH CHECK (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (
                public.has_permission('QUOTES_CREATE')
                OR public.has_permission('QUOTES_EDIT')
                OR public.has_permission('ORG_SETTINGS_MANAGE')
            )
        )
    );

CREATE POLICY "Custom Fields Update Policy" ON public.custom_field_definitions
    FOR UPDATE TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (
                public.has_permission('QUOTES_CREATE')
                OR public.has_permission('QUOTES_EDIT')
                OR public.has_permission('ORG_SETTINGS_MANAGE')
            )
        )
    )
    WITH CHECK (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (
                public.has_permission('QUOTES_CREATE')
                OR public.has_permission('QUOTES_EDIT')
                OR public.has_permission('ORG_SETTINGS_MANAGE')
            )
        )
    );

CREATE POLICY "Custom Fields Delete Policy" ON public.custom_field_definitions
    FOR DELETE TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (
                public.has_permission('QUOTES_CREATE')
                OR public.has_permission('QUOTES_EDIT')
                OR public.has_permission('ORG_SETTINGS_MANAGE')
            )
        )
    );

DROP POLICY IF EXISTS "Hardware Printers Access Policy" ON public.hardware_printers;
DROP POLICY IF EXISTS "Hardware Printers Select Policy" ON public.hardware_printers;
DROP POLICY IF EXISTS "Hardware Printers Insert Policy" ON public.hardware_printers;
DROP POLICY IF EXISTS "Hardware Printers Update Policy" ON public.hardware_printers;

CREATE POLICY "Hardware Printers Select Policy" ON public.hardware_printers
    FOR SELECT TO authenticated
    USING (
        public.is_trusted_service_role()
        OR organization_id::text = public.current_user_org()
    );

CREATE POLICY "Hardware Printers Insert Policy" ON public.hardware_printers
    FOR INSERT TO authenticated
    WITH CHECK (
        public.is_trusted_service_role()
        OR (organization_id::text = public.current_user_org() AND public.has_permission('ORG_SETTINGS_MANAGE'))
    );

CREATE POLICY "Hardware Printers Update Policy" ON public.hardware_printers
    FOR UPDATE TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (organization_id::text = public.current_user_org() AND public.has_permission('ORG_SETTINGS_MANAGE'))
    )
    WITH CHECK (
        public.is_trusted_service_role()
        OR (organization_id::text = public.current_user_org() AND public.has_permission('ORG_SETTINGS_MANAGE'))
    );

DROP POLICY IF EXISTS "Time Logs Access Policy" ON public.time_logs;
DROP POLICY IF EXISTS "Time Logs Select Policy" ON public.time_logs;
DROP POLICY IF EXISTS "Time Logs Insert Policy" ON public.time_logs;
DROP POLICY IF EXISTS "Time Logs Update Policy" ON public.time_logs;

CREATE POLICY "Time Logs Select Policy" ON public.time_logs
    FOR SELECT TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (
                user_id = auth.uid()::text
                OR EXISTS (
                    SELECT 1 FROM public.user_profiles up
                    WHERE up.id = time_logs.user_id
                      AND up.auth_user_id = auth.uid()
                )
                OR public.current_user_role() IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER')
            )
        )
    );

CREATE POLICY "Time Logs Insert Policy" ON public.time_logs
    FOR INSERT TO authenticated
    WITH CHECK (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (
                user_id = auth.uid()::text
                OR EXISTS (
                    SELECT 1 FROM public.user_profiles up
                    WHERE up.id = time_logs.user_id
                      AND up.auth_user_id = auth.uid()
                )
                OR public.current_user_role() IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER')
            )
        )
    );

CREATE POLICY "Time Logs Update Policy" ON public.time_logs
    FOR UPDATE TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (
                user_id = auth.uid()::text
                OR EXISTS (
                    SELECT 1 FROM public.user_profiles up
                    WHERE up.id = time_logs.user_id
                      AND up.auth_user_id = auth.uid()
                )
                OR public.current_user_role() IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER')
            )
        )
    )
    WITH CHECK (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND (
                user_id = auth.uid()::text
                OR EXISTS (
                    SELECT 1 FROM public.user_profiles up
                    WHERE up.id = time_logs.user_id
                      AND up.auth_user_id = auth.uid()
                )
                OR public.current_user_role() IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER')
            )
        )
    );

-- 8.7 stores RLS Policies (Aligned with permissions.ts BRANCH_MANAGE: SUPER_ADMIN, ORG_ADMIN, MANAGER)
DROP POLICY IF EXISTS "Stores Select Policy" ON public.stores;
DROP POLICY IF EXISTS "Stores Insert Policy" ON public.stores;
DROP POLICY IF EXISTS "Stores Update Policy" ON public.stores;
DROP POLICY IF EXISTS "Stores Delete Policy" ON public.stores;

CREATE POLICY "Stores Select Policy" ON public.stores
    FOR SELECT TO authenticated
    USING (
        public.is_trusted_service_role()
        OR organization_id::text = public.current_user_org()
    );

CREATE POLICY "Stores Insert Policy" ON public.stores
    FOR INSERT TO authenticated
    WITH CHECK (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND public.has_permission('BRANCH_MANAGE')
        )
    );

CREATE POLICY "Stores Update Policy" ON public.stores
    FOR UPDATE TO authenticated
    USING (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND public.has_permission('BRANCH_MANAGE')
        )
    )
    WITH CHECK (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND public.has_permission('BRANCH_MANAGE')
        )
    );

-- 8.8 Split Broad FOR ALL Accounting Policies into Explicit Operation Policies
DO $$
BEGIN
    -- chart_of_accounts
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'chart_of_accounts') THEN
        DROP POLICY IF EXISTS "Tenant isolation for chart_of_accounts" ON public.chart_of_accounts;
        DROP POLICY IF EXISTS "COA Select Policy" ON public.chart_of_accounts;
        DROP POLICY IF EXISTS "COA Insert Policy" ON public.chart_of_accounts;
        DROP POLICY IF EXISTS "COA Update Policy" ON public.chart_of_accounts;

        CREATE POLICY "COA Select Policy" ON public.chart_of_accounts
            FOR SELECT TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (
                    organization_id = public.current_user_org_id()
                    AND (
                        public.has_permission('COA_MANAGE')
                        OR public.has_permission('JOURNAL_MANAGE')
                        OR public.has_permission('REPORTS_FINANCIAL_VIEW')
                        OR public.has_permission('BUDGETS_MANAGE')
                    )
                )
            );
        CREATE POLICY "COA Insert Policy" ON public.chart_of_accounts
            FOR INSERT TO authenticated
            WITH CHECK (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('COA_MANAGE'))
            );
        CREATE POLICY "COA Update Policy" ON public.chart_of_accounts
            FOR UPDATE TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('COA_MANAGE'))
            )
            WITH CHECK (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('COA_MANAGE'))
            );
    END IF;

    -- accounting_periods
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'accounting_periods') THEN
        DROP POLICY IF EXISTS "Tenant isolation for accounting_periods" ON public.accounting_periods;
        DROP POLICY IF EXISTS "Accounting Periods Select Policy" ON public.accounting_periods;
        DROP POLICY IF EXISTS "Accounting Periods Insert Policy" ON public.accounting_periods;
        DROP POLICY IF EXISTS "Accounting Periods Update Policy" ON public.accounting_periods;

        CREATE POLICY "Accounting Periods Select Policy" ON public.accounting_periods
            FOR SELECT TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (
                    organization_id = public.current_user_org_id()
                    AND (
                        public.has_permission('FISCAL_MANAGE')
                        OR public.has_permission('COA_MANAGE')
                        OR public.has_permission('JOURNAL_MANAGE')
                        OR public.has_permission('REPORTS_FINANCIAL_VIEW')
                    )
                )
            );
        CREATE POLICY "Accounting Periods Insert Policy" ON public.accounting_periods
            FOR INSERT TO authenticated
            WITH CHECK (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('FISCAL_MANAGE'))
            );
        CREATE POLICY "Accounting Periods Update Policy" ON public.accounting_periods
            FOR UPDATE TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('FISCAL_MANAGE'))
            )
            WITH CHECK (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('FISCAL_MANAGE'))
            );
    END IF;

    -- journal_entries
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'journal_entries') THEN
        DROP POLICY IF EXISTS "Tenant isolation for journal_entries" ON public.journal_entries;
        DROP POLICY IF EXISTS "Journal Entries Select Policy" ON public.journal_entries;
        DROP POLICY IF EXISTS "Journal Entries Insert Policy" ON public.journal_entries;
        DROP POLICY IF EXISTS "Journal Entries Update Policy" ON public.journal_entries;

        CREATE POLICY "Journal Entries Select Policy" ON public.journal_entries
            FOR SELECT TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (
                    organization_id = public.current_user_org_id()
                    AND (
                        public.has_permission('JOURNAL_MANAGE')
                        OR public.has_permission('TRANSACTIONS_VIEW')
                        OR public.has_permission('REPORTS_FINANCIAL_VIEW')
                    )
                )
            );
        CREATE POLICY "Journal Entries Insert Policy" ON public.journal_entries
            FOR INSERT TO authenticated
            WITH CHECK (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('JOURNAL_MANAGE'))
            );
        CREATE POLICY "Journal Entries Update Policy" ON public.journal_entries
            FOR UPDATE TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('JOURNAL_MANAGE'))
            )
            WITH CHECK (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('JOURNAL_MANAGE'))
            );
    END IF;

    -- journal_entry_lines
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'journal_entry_lines') THEN
        DROP POLICY IF EXISTS "Tenant isolation for journal_entry_lines" ON public.journal_entry_lines;
        DROP POLICY IF EXISTS "Journal Entry Lines Select Policy" ON public.journal_entry_lines;
        DROP POLICY IF EXISTS "Journal Entry Lines Insert Policy" ON public.journal_entry_lines;

        CREATE POLICY "Journal Entry Lines Select Policy" ON public.journal_entry_lines
            FOR SELECT TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (
                    organization_id = public.current_user_org_id()
                    AND (
                        public.has_permission('JOURNAL_MANAGE')
                        OR public.has_permission('TRANSACTIONS_VIEW')
                        OR public.has_permission('REPORTS_FINANCIAL_VIEW')
                    )
                )
            );
        CREATE POLICY "Journal Entry Lines Insert Policy" ON public.journal_entry_lines
            FOR INSERT TO authenticated
            WITH CHECK (
                public.is_trusted_service_role()
                OR (
                    organization_id = public.current_user_org_id()
                    AND public.has_permission('JOURNAL_MANAGE')
                    AND EXISTS (
                        SELECT 1 FROM public.journal_entries je
                        WHERE je.id = journal_entry_lines.journal_entry_id
                          AND je.organization_id = public.current_user_org_id()
                    )
                )
            );
    END IF;

    -- general_ledger (Read-only for clients; written strictly by RPCs / service_role)
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'general_ledger') THEN
        DROP POLICY IF EXISTS "Tenant isolation for general_ledger" ON public.general_ledger;
        DROP POLICY IF EXISTS "General Ledger Select Policy" ON public.general_ledger;
        DROP POLICY IF EXISTS "General Ledger Service Role Policy" ON public.general_ledger;

        CREATE POLICY "General Ledger Select Policy" ON public.general_ledger
            FOR SELECT TO authenticated
            USING (
                organization_id = public.current_user_org_id()
                AND (
                    public.has_permission('REPORTS_FINANCIAL_VIEW')
                    OR public.has_permission('TRANSACTIONS_VIEW')
                    OR public.has_permission('JOURNAL_MANAGE')
                )
            );
        CREATE POLICY "General Ledger Service Role Policy" ON public.general_ledger
            FOR ALL TO service_role
            USING (public.is_trusted_service_role())
            WITH CHECK (public.is_trusted_service_role());
    END IF;

    -- accounting_posting_records (Read-only for clients; written strictly by RPCs / service_role)
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'accounting_posting_records') THEN
        DROP POLICY IF EXISTS "Tenant isolation for accounting_posting_records" ON public.accounting_posting_records;
        DROP POLICY IF EXISTS "Posting Records Select Policy" ON public.accounting_posting_records;
        DROP POLICY IF EXISTS "Posting Records Service Role Policy" ON public.accounting_posting_records;

        CREATE POLICY "Posting Records Select Policy" ON public.accounting_posting_records
            FOR SELECT TO authenticated
            USING (
                organization_id = public.current_user_org_id()
                AND (public.has_permission('JOURNAL_MANAGE') OR public.has_permission('REPORTS_FINANCIAL_VIEW'))
            );
        CREATE POLICY "Posting Records Service Role Policy" ON public.accounting_posting_records
            FOR ALL TO service_role
            USING (public.is_trusted_service_role())
            WITH CHECK (public.is_trusted_service_role());
    END IF;

    -- financial_audit_logs (Read-only for clients; written strictly by RPCs / service_role)
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'financial_audit_logs') THEN
        DROP POLICY IF EXISTS "Tenant isolation for financial_audit_logs" ON public.financial_audit_logs;
        DROP POLICY IF EXISTS "Financial Audit Logs Select Policy" ON public.financial_audit_logs;
        DROP POLICY IF EXISTS "Financial Audit Logs Service Role Policy" ON public.financial_audit_logs;

        CREATE POLICY "Financial Audit Logs Select Policy" ON public.financial_audit_logs
            FOR SELECT TO authenticated
            USING (
                organization_id = public.current_user_org_id()
                AND (
                    public.has_permission('AUDIT_VIEW')
                    OR public.has_permission('JOURNAL_MANAGE')
                    OR public.has_permission('BANKING_MANAGE')
                    OR public.has_permission('DEBIT_NOTES_MANAGE')
                )
            );
        CREATE POLICY "Financial Audit Logs Service Role Policy" ON public.financial_audit_logs
            FOR ALL TO service_role
            USING (public.is_trusted_service_role())
            WITH CHECK (public.is_trusted_service_role());
    END IF;

    -- customer_receipts
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'customer_receipts') THEN
        DROP POLICY IF EXISTS "Tenant isolation for customer_receipts" ON public.customer_receipts;
        DROP POLICY IF EXISTS "Customer Receipts Select Policy" ON public.customer_receipts;
        DROP POLICY IF EXISTS "Customer Receipts Insert Policy" ON public.customer_receipts;
        DROP POLICY IF EXISTS "Customer Receipts Update Policy" ON public.customer_receipts;

        CREATE POLICY "Customer Receipts Select Policy" ON public.customer_receipts
            FOR SELECT TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (
                    organization_id = public.current_user_org_id()
                    AND (public.has_permission('PAYMENTS_VIEW') OR public.has_permission('SALES_VIEW'))
                )
            );
        CREATE POLICY "Customer Receipts Insert Policy" ON public.customer_receipts
            FOR INSERT TO authenticated
            WITH CHECK (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('PAYMENTS_COLLECT'))
            );
        CREATE POLICY "Customer Receipts Update Policy" ON public.customer_receipts
            FOR UPDATE TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('PAYMENTS_COLLECT'))
            )
            WITH CHECK (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('PAYMENTS_COLLECT'))
            );
    END IF;

    -- bank_accounts
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'bank_accounts') THEN
        DROP POLICY IF EXISTS "Tenant isolation for bank_accounts" ON public.bank_accounts;
        DROP POLICY IF EXISTS "Bank Accounts Select Policy" ON public.bank_accounts;
        DROP POLICY IF EXISTS "Bank Accounts Insert Policy" ON public.bank_accounts;
        DROP POLICY IF EXISTS "Bank Accounts Update Policy" ON public.bank_accounts;

        CREATE POLICY "Bank Accounts Select Policy" ON public.bank_accounts
            FOR SELECT TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_VIEW'))
            );
        CREATE POLICY "Bank Accounts Insert Policy" ON public.bank_accounts
            FOR INSERT TO authenticated
            WITH CHECK (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_MANAGE'))
            );
        CREATE POLICY "Bank Accounts Update Policy" ON public.bank_accounts
            FOR UPDATE TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_MANAGE'))
            )
            WITH CHECK (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_MANAGE'))
            );
    END IF;

    -- bank_transactions
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'bank_transactions') THEN
        DROP POLICY IF EXISTS "Tenant isolation for bank_transactions" ON public.bank_transactions;
        DROP POLICY IF EXISTS "Bank Transactions Select Policy" ON public.bank_transactions;
        DROP POLICY IF EXISTS "Bank Transactions Insert Policy" ON public.bank_transactions;
        DROP POLICY IF EXISTS "Bank Transactions Update Policy" ON public.bank_transactions;

        CREATE POLICY "Bank Transactions Select Policy" ON public.bank_transactions
            FOR SELECT TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_VIEW'))
            );
        CREATE POLICY "Bank Transactions Insert Policy" ON public.bank_transactions
            FOR INSERT TO authenticated
            WITH CHECK (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_MANAGE'))
            );
        CREATE POLICY "Bank Transactions Update Policy" ON public.bank_transactions
            FOR UPDATE TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_MANAGE'))
            )
            WITH CHECK (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_MANAGE'))
            );
    END IF;

    -- bank_reconciliations
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'bank_reconciliations') THEN
        DROP POLICY IF EXISTS "Tenant isolation for bank_reconciliations" ON public.bank_reconciliations;
        DROP POLICY IF EXISTS "Bank Reconciliations Select Policy" ON public.bank_reconciliations;
        DROP POLICY IF EXISTS "Bank Reconciliations Insert Policy" ON public.bank_reconciliations;
        DROP POLICY IF EXISTS "Bank Reconciliations Update Policy" ON public.bank_reconciliations;

        CREATE POLICY "Bank Reconciliations Select Policy" ON public.bank_reconciliations
            FOR SELECT TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_VIEW'))
            );
        CREATE POLICY "Bank Reconciliations Insert Policy" ON public.bank_reconciliations
            FOR INSERT TO authenticated
            WITH CHECK (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_RECONCILE'))
            );
        CREATE POLICY "Bank Reconciliations Update Policy" ON public.bank_reconciliations
            FOR UPDATE TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_RECONCILE'))
            )
            WITH CHECK (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_RECONCILE'))
            );
    END IF;

    -- bank_reconciliation_items
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'bank_reconciliation_items') THEN
        DROP POLICY IF EXISTS "Tenant isolation for bank_reconciliation_items" ON public.bank_reconciliation_items;
        DROP POLICY IF EXISTS "Bank Reconciliation Items Select Policy" ON public.bank_reconciliation_items;
        DROP POLICY IF EXISTS "Bank Reconciliation Items Insert Policy" ON public.bank_reconciliation_items;
        DROP POLICY IF EXISTS "Bank Reconciliation Items Update Policy" ON public.bank_reconciliation_items;

        CREATE POLICY "Bank Reconciliation Items Select Policy" ON public.bank_reconciliation_items
            FOR SELECT TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_VIEW'))
            );
        CREATE POLICY "Bank Reconciliation Items Insert Policy" ON public.bank_reconciliation_items
            FOR INSERT TO authenticated
            WITH CHECK (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_RECONCILE'))
            );
        CREATE POLICY "Bank Reconciliation Items Update Policy" ON public.bank_reconciliation_items
            FOR UPDATE TO authenticated
            USING (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_RECONCILE'))
            )
            WITH CHECK (
                public.is_trusted_service_role()
                OR (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_RECONCILE'))
            );
    END IF;
END $$;

-- =============================================================================
-- STEP 9: FUNCTION search_path & EXECUTE PRIVILEGE LOCKDOWN
-- =============================================================================

DO $$
DECLARE
    f RECORD;
    v_client_callable_funcs TEXT[] := ARRAY[
        'current_user_org',
        'current_user_org_id',
        'current_user_role',
        'current_user_branch_id',
        'is_trusted_service_role',
        'has_permission',
        'has_active_subscription',
        'get_my_subscription_status',
        'get_my_subscription_entitlement',
        'get_financial_summary_aggregates',
        'resolve_and_link_user_profile',
        'register_business_tenant_atomic',
        'process_sale_atomic',
        'process_refund_atomic',
        'process_customer_payment_atomic',
        'post_journal_entry_atomic',
        'reverse_journal_entry_atomic',
        'seed_default_chart_of_accounts'
    ];
    v_sig TEXT;
BEGIN
    FOR f IN
        SELECT p.oid, p.proname, p.prosecdef, pg_get_function_identity_arguments(p.oid) AS args
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
    LOOP
        v_sig := format('public.%I(%s)', f.proname, f.args);

        -- Enforce strict search_path = public, pg_temp on every SECURITY DEFINER and trigger function
        IF f.prosecdef OR f.proname IN ('bump_version_and_updated_at', 'update_role_nav_timestamp') THEN
            EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp;', v_sig);
        END IF;

        -- Revoke PUBLIC, anon, authenticated EXECUTE on ALL functions first
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated;', v_sig);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role;', v_sig);

        -- Restore authenticated EXECUTE ONLY on explicit client-callable helper/RPC functions
        IF f.proname = ANY(v_client_callable_funcs) THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated;', v_sig);
        END IF;
    END LOOP;
END $$;

-- =============================================================================
-- STEP 10: DEFAULT PRIVILEGES FOR postgres & supabase_admin
-- (Zero blanket grants to PUBLIC, anon, or authenticated on tables, sequences, or functions)
-- =============================================================================

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN
        BEGIN
            EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;';
            EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;';
            EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;';
            EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO service_role;';
            EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;';
            EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;';
        EXCEPTION WHEN insufficient_privilege THEN
            RAISE WARNING 'Skipping ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin due to insufficient_privilege in current session role.';
        END;
    END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
