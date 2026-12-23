-- ============================================================================
-- SLATE POS — Final Production Reconciliation & Complete Security Remediation
-- Migration: 20261206000002_final_production_reconciliation.sql
--
-- Comprehensive Database Hardening:
-- 1. Secure, non-forgeable internal authorization table for atomic profile linking:
--    public._internal_auth_link_tokens (REVOKE ALL FROM PUBLIC, anon, authenticated)
-- 2. Partial unique index on public.user_profiles(auth_user_id) WHERE is_active = TRUE
-- 3. Fixed search_path (public, pg_temp) on all SECURITY DEFINER functions
-- 4. Strict anti-privilege escalation trigger on user_profiles (INSERT & UPDATE)
-- 5. Complete cleanup of all obsolete permissive policies on public.user_profiles
-- 6. Exact least-privilege SELECT, INSERT, and UPDATE policies with inline WITH CHECK constraints
-- 7. Zero-argument atomic profile-linking RPC compatible with frontend authentication
-- 8. Secure financial summary aggregates RPC with authenticated tenant enforcement
-- ============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. NON-FORGEABLE DATABASE INTERNAL PROFILE LINKING TABLE
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public._internal_auth_link_tokens (
    profile_id TEXT PRIMARY KEY,
    auth_uid UUID NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
);

-- Strictly revoke all client access; only internal postgres / SECURITY DEFINER can access
REVOKE ALL ON TABLE public._internal_auth_link_tokens FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public._internal_auth_link_tokens TO postgres, service_role;

-- -----------------------------------------------------------------------------
-- 2. DUPLICATE ACTIVE auth_user_id VALIDATION & PARTIAL UNIQUE INDEX
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    v_dup_count INT;
BEGIN
    SELECT COUNT(*) INTO v_dup_count
    FROM (
        SELECT auth_user_id
        FROM public.user_profiles
        WHERE auth_user_id IS NOT NULL AND is_active = TRUE
        GROUP BY auth_user_id
        HAVING COUNT(*) > 1
    ) t;

    IF v_dup_count > 0 THEN
        RAISE EXCEPTION 'Migration halted: Found % duplicate active auth_user_id mappings in public.user_profiles. Reconcile duplicates before applying partial unique index.', v_dup_count;
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_profiles_single_active_auth
    ON public.user_profiles (auth_user_id)
    WHERE auth_user_id IS NOT NULL AND is_active = TRUE;

-- -----------------------------------------------------------------------------
-- 3. HARDENED AUTHORITATIVE HELPER FUNCTIONS (Preserving live schema types)
-- -----------------------------------------------------------------------------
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

REVOKE ALL ON FUNCTION public.current_user_org() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_user_org() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.current_user_org_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_user_org_id() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.current_user_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_trusted_service_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_trusted_service_role() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.has_permission(p_perm TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role TEXT;
BEGIN
  IF p_perm IS NULL OR TRIM(p_perm) = '' THEN
    RETURN FALSE;
  END IF;

  IF public.is_trusted_service_role() THEN
    RETURN TRUE;
  END IF;

  IF auth.uid() IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT role::text INTO v_role
  FROM public.user_profiles
  WHERE auth_user_id = auth.uid()
    AND is_active = TRUE
  LIMIT 1;

  IF v_role IS NULL THEN
    RETURN FALSE;
  END IF;

  IF v_role = 'PURCHASE_OFFICER' THEN
    v_role := 'STORE_OFFICER';
  END IF;

  IF v_role = 'SUPER_ADMIN' THEN
    RETURN TRUE;
  END IF;

  IF v_role = 'ORG_ADMIN' THEN
    RETURN p_perm <> 'PLATFORM_MANAGE';
  END IF;

  IF v_role = 'MANAGER' THEN
    RETURN p_perm IN (
      'DASHBOARD_VIEW',
      'BANKING_VIEW', 'BANKING_MANAGE', 'BANKING_RECONCILE',
      'CUSTOMERS_VIEW', 'CUSTOMERS_CREATE', 'CUSTOMERS_EDIT', 'CUSTOMERS_DELETE',
      'POS_USE', 'POS_CHECKOUT',
      'QUOTES_VIEW', 'QUOTES_CREATE', 'QUOTES_EDIT', 'QUOTES_DELETE',
      'SALES_VIEW', 'INVOICES_CREATE',
      'PAYMENTS_VIEW', 'PAYMENTS_COLLECT',
      'CREDIT_NOTES_MANAGE',
      'REFUNDS_CREATE', 'REFUNDS_APPROVE',
      'CHALLANS_MANAGE',
      'SUPPLIERS_VIEW', 'SUPPLIERS_MANAGE',
      'PURCHASE_ORDERS_MANAGE', 'GOODS_RECEIPTS_MANAGE', 'SUPPLIER_BILLS_MANAGE', 'DEBIT_NOTES_MANAGE',
      'EXPENSES_VIEW', 'EXPENSES_MANAGE',
      'PRODUCTS_VIEW', 'PRODUCTS_CREATE', 'PRODUCTS_EDIT', 'PRODUCTS_COST_VIEW',
      'INVENTORY_VIEW', 'INVENTORY_ADJUST', 'STOCK_MOVEMENTS_VIEW',
      'COA_MANAGE', 'JOURNAL_MANAGE', 'BUDGETS_MANAGE', 'BUDGETS_APPROVE', 'BULK_UPDATES_MANAGE',
      'TRANSACTIONS_VIEW',
      'REPORTS_FINANCIAL_VIEW', 'REPORTS_INVENTORY_VIEW', 'REPORTS_GST_VIEW', 'AUDIT_VIEW', 'REPORTS_EXPORT',
      'SETTINGS_VIEW', 'ORG_SETTINGS_MANAGE',
      'BRANCH_SWITCH', 'BRANCH_MANAGE', 'FISCAL_MANAGE',
      'USERS_VIEW', 'SYNC_MANAGE'
    );
  END IF;

  IF v_role = 'CASHIER' THEN
    RETURN p_perm IN (
      'POS_USE', 'POS_CHECKOUT',
      'CUSTOMERS_VIEW', 'CUSTOMERS_CREATE', 'CUSTOMERS_EDIT',
      'PRODUCTS_VIEW',
      'QUOTES_VIEW', 'QUOTES_CREATE', 'QUOTES_EDIT',
      'SALES_VIEW', 'INVOICES_CREATE',
      'PAYMENTS_VIEW', 'PAYMENTS_COLLECT'
    );
  END IF;

  IF v_role = 'STORE_OFFICER' THEN
    RETURN p_perm IN (
      'SUPPLIERS_VIEW', 'SUPPLIERS_MANAGE',
      'PRODUCTS_VIEW', 'PRODUCTS_CREATE', 'PRODUCTS_EDIT', 'PRODUCTS_COST_VIEW',
      'INVENTORY_VIEW', 'INVENTORY_ADJUST', 'STOCK_MOVEMENTS_VIEW',
      'QUOTES_VIEW', 'SALES_VIEW',
      'CHALLANS_MANAGE', 'PURCHASE_ORDERS_MANAGE', 'GOODS_RECEIPTS_MANAGE',
      'SUPPLIER_BILLS_MANAGE', 'DEBIT_NOTES_MANAGE',
      'REPORTS_INVENTORY_VIEW'
    );
  END IF;

  RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.has_permission(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_permission(TEXT) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. ZERO-ARGUMENT ATOMIC PROFILE-LINKING RPC (Compatible with frontend core.ts)
-- -----------------------------------------------------------------------------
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
    v_linked_count INT := 0;
    v_email_count INT := 0;
    v_row_count INT := 0;
    v_profile RECORD;
    v_updated public.user_profiles%ROWTYPE;
BEGIN
    IF v_auth_uid IS NULL THEN
        RETURN jsonb_build_object('status', 'UNAUTHENTICATED');
    END IF;

    -- Extract verified email strictly from auth.users (never from client parameter)
    SELECT LOWER(TRIM(au.email)), (au.email_confirmed_at IS NOT NULL OR au.confirmed_at IS NOT NULL)
      INTO v_auth_email, v_email_verified
    FROM auth.users au
    WHERE au.id = v_auth_uid;

    -- 1. Check already linked active profiles
    SELECT COUNT(*) INTO v_linked_count
    FROM public.user_profiles
    WHERE auth_user_id = v_auth_uid
      AND is_active = TRUE;

    IF v_linked_count > 1 THEN
        RETURN jsonb_build_object('status', 'CONFLICT_MULTIPLE_PROFILES');
    END IF;

    IF v_linked_count = 1 THEN
        SELECT * INTO v_profile
        FROM public.user_profiles
        WHERE auth_user_id = v_auth_uid
          AND is_active = TRUE
        LIMIT 1;

        IF v_auth_email IS NOT NULL AND v_profile.email IS NOT NULL AND LOWER(TRIM(v_profile.email)) <> v_auth_email THEN
            RETURN jsonb_build_object('status', 'CONFLICT_CLAIMED');
        END IF;

        RETURN jsonb_build_object(
            'status', 'RESOLVED',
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
                'avatar_url', v_profile.avatar_url,
                'permissions', v_profile.permissions
            )
        );
    END IF;

    -- 2. Verified email fallback across profiles with NULL auth_user_id
    IF v_auth_email IS NULL OR v_auth_email = '' OR NOT COALESCE(v_email_verified, FALSE) THEN
        RETURN jsonb_build_object('status', 'UNVERIFIED_EMAIL');
    END IF;

    SELECT COUNT(*) INTO v_email_count
    FROM public.user_profiles
    WHERE LOWER(TRIM(email)) = v_auth_email
      AND is_active = TRUE;

    IF v_email_count = 0 THEN
        RETURN jsonb_build_object('status', 'NOT_FOUND');
    END IF;

    IF v_email_count > 1 THEN
        RETURN jsonb_build_object('status', 'CONFLICT_DUPLICATE_EMAIL');
    END IF;

    SELECT * INTO v_profile
    FROM public.user_profiles
    WHERE LOWER(TRIM(email)) = v_auth_email
      AND is_active = TRUE
    LIMIT 1;

    IF v_profile.auth_user_id IS NOT NULL AND v_profile.auth_user_id <> v_auth_uid THEN
        RETURN jsonb_build_object('status', 'CONFLICT_CLAIMED');
    END IF;

    -- Clean up any expired linking tokens before issuing a fresh one-time token
    DELETE FROM public._internal_auth_link_tokens WHERE expires_at < clock_timestamp();

    -- Issue database-controlled one-time linking token in unexposed internal table
    INSERT INTO public._internal_auth_link_tokens (profile_id, auth_uid, expires_at)
    VALUES (v_profile.id, v_auth_uid, clock_timestamp() + interval '10 seconds')
    ON CONFLICT (profile_id) DO UPDATE SET auth_uid = EXCLUDED.auth_uid, expires_at = EXCLUDED.expires_at;

    UPDATE public.user_profiles
       SET auth_user_id = v_auth_uid,
           updated_at = NOW()
     WHERE id = v_profile.id
       AND auth_user_id IS NULL
       AND is_active = TRUE
       AND NOT EXISTS (SELECT 1 FROM public.user_profiles other WHERE other.auth_user_id = v_auth_uid AND other.is_active = TRUE)
    RETURNING * INTO v_updated;

    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    IF v_row_count <> 1 THEN
        DELETE FROM public._internal_auth_link_tokens WHERE profile_id = v_profile.id;
        RETURN jsonb_build_object('status', 'CONFLICT_CONCURRENT_LINK');
    END IF;

    -- Consume one-time token immediately upon success
    DELETE FROM public._internal_auth_link_tokens WHERE profile_id = v_profile.id;

    RETURN jsonb_build_object(
        'status', 'LINKED',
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
            'avatar_url', v_updated.avatar_url,
            'permissions', v_updated.permissions
        )
    );
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_and_link_user_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_and_link_user_profile() TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. ANTI-PRIVILEGE ESCALATION TRIGGER FUNCTION (INSERT & UPDATE)
-- -----------------------------------------------------------------------------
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
    -- Allow internal database migrations and verified service-role tasks
    IF v_is_service OR session_user IN ('postgres', 'supabase_admin') THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    -- Check for verified one-time database-controlled atomic link token (auth_user_id assignment ONLY)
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
            -- Consume token immediately upon validation
            DELETE FROM public._internal_auth_link_tokens WHERE profile_id = OLD.id;
            NEW.updated_at := NOW();
            RETURN NEW;
        ELSE
            RAISE EXCEPTION 'Direct modification of auth_user_id is prohibited. Profiles must be linked via verified resolve_and_link_user_profile().'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    IF v_actor_auth IS NULL THEN
        RAISE EXCEPTION 'Authentication required for user profile operations.' USING ERRCODE = '42501';
    END IF;

    -- Resolve actor role and organization strictly from active profile
    SELECT role::text, organization_id::text INTO v_actor_role, v_actor_org
    FROM public.user_profiles
    WHERE auth_user_id = v_actor_auth
      AND is_active = TRUE
    LIMIT 1;

    IF v_actor_role IS NULL THEN
        RAISE EXCEPTION 'Authorized actor profile not found or inactive.' USING ERRCODE = '42501';
    END IF;

    -- ==================== INSERT VALIDATION ====================
    IF TG_OP = 'INSERT' THEN
        IF v_actor_role NOT IN ('SUPER_ADMIN', 'ORG_ADMIN') THEN
            RAISE EXCEPTION 'Only Super Admins and Organization Admins can create user profiles.' USING ERRCODE = '42501';
        END IF;

        IF NEW.organization_id::text IS DISTINCT FROM v_actor_org AND v_actor_role <> 'SUPER_ADMIN' THEN
            RAISE EXCEPTION 'Cannot create user profiles outside your organization.' USING ERRCODE = '42501';
        END IF;

        IF NEW.role::text = 'SUPER_ADMIN' AND v_actor_role <> 'SUPER_ADMIN' THEN
            RAISE EXCEPTION 'Organization administrators cannot create SUPER_ADMIN profiles.' USING ERRCODE = '42501';
        END IF;

        IF NEW.auth_user_id IS NOT NULL AND v_actor_role NOT IN ('SUPER_ADMIN') THEN
            RAISE EXCEPTION 'Direct auth_user_id assignment on profile creation is prohibited. Profiles must be linked via atomic profile linking.' USING ERRCODE = '42501';
        END IF;

        IF NEW.branch_id IS NOT NULL THEN
            IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = NEW.branch_id AND organization_id = NEW.organization_id) THEN
                RAISE EXCEPTION 'Invalid branch assignment: branch % does not exist in organization %.', NEW.branch_id, NEW.organization_id USING ERRCODE = '22023';
            END IF;
        END IF;

        NEW.updated_at := NOW();
        RETURN NEW;
    END IF;

    -- ==================== UPDATE VALIDATION ====================
    -- Cross-tenant write block
    IF OLD.organization_id::text IS DISTINCT FROM v_actor_org AND v_actor_role <> 'SUPER_ADMIN' THEN
        RAISE EXCEPTION 'Cross-tenant profile modification is strictly prohibited.' USING ERRCODE = '42501';
    END IF;

    -- Self-modification restrictions (users cannot alter role, org, activation, auth_user_id, permissions, or branch)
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

    -- Validate branch assignment against canonical stores table
    IF NEW.branch_id IS NOT NULL AND NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
        IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = NEW.branch_id AND organization_id = NEW.organization_id) THEN
            RAISE EXCEPTION 'Invalid branch assignment: branch % does not exist in organization %.', NEW.branch_id, NEW.organization_id USING ERRCODE = '22023';
        END IF;
    END IF;

    -- ORG_ADMIN restrictions
    IF v_actor_role = 'ORG_ADMIN' THEN
        IF OLD.role::text = 'SUPER_ADMIN' OR NEW.role::text = 'SUPER_ADMIN' THEN
            RAISE EXCEPTION 'Organization Admins cannot assign or modify Super Admin roles.' USING ERRCODE = '42501';
        END IF;
        IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
            RAISE EXCEPTION 'Organization Admins cannot transfer organization ownership.' USING ERRCODE = '42501';
        END IF;
        IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
            RAISE EXCEPTION 'Organization Admins cannot modify auth_user_id mappings directly. Profiles must be linked via atomic verification.' USING ERRCODE = '42501';
        END IF;
    END IF;

    -- Non-admin staff restrictions (NULL-safe check cannot modify other or unlinked profiles)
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

-- -----------------------------------------------------------------------------
-- 6. COMPLETE RLS POLICY CLEANUP & AUTHORITATIVE REPLACEMENT
-- -----------------------------------------------------------------------------
-- Drop every potential historical or permissive policy
DROP POLICY IF EXISTS "User Profiles Admin Update Policy" ON public.user_profiles;
DROP POLICY IF EXISTS "User Profiles Update Policy" ON public.user_profiles;
DROP POLICY IF EXISTS "User Profiles Select Policy" ON public.user_profiles;
DROP POLICY IF EXISTS "User Profiles Insert Policy" ON public.user_profiles;
DROP POLICY IF EXISTS "User Profiles Delete Policy" ON public.user_profiles;
DROP POLICY IF EXISTS "User Profiles Self Read Policy" ON public.user_profiles;
DROP POLICY IF EXISTS "User Profiles Read Policy" ON public.user_profiles;
DROP POLICY IF EXISTS "User Profiles Write Policy" ON public.user_profiles;
DROP POLICY IF EXISTS user_profiles_select ON public.user_profiles;
DROP POLICY IF EXISTS user_profiles_update ON public.user_profiles;
DROP POLICY IF EXISTS user_profiles_insert ON public.user_profiles;
DROP POLICY IF EXISTS user_profiles_delete ON public.user_profiles;
DROP POLICY IF EXISTS user_profiles_own_or_org ON public.user_profiles;
DROP POLICY IF EXISTS user_profiles_org_isolation ON public.user_profiles;
DROP POLICY IF EXISTS "Tenant isolation for user_profiles" ON public.user_profiles;

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;

-- Policy 1: Least-Privilege SELECT Policy
-- Users can always read their own profile; SUPER_ADMIN, ORG_ADMIN, and MANAGER can view staff in their organization.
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

-- Policy 2: Strict INSERT Policy
-- Only SUPER_ADMIN and ORG_ADMIN can insert within their organization. ORG_ADMIN cannot create SUPER_ADMIN.
-- auth_user_id must be NULL on insert; linking must occur through verified atomic profile linking.
CREATE POLICY "User Profiles Insert Policy" ON public.user_profiles
    FOR INSERT TO authenticated
    WITH CHECK (
        public.is_trusted_service_role()
        OR (
            organization_id::text = public.current_user_org()
            AND public.current_user_role() IN ('SUPER_ADMIN', 'ORG_ADMIN')
            AND (public.current_user_role() = 'SUPER_ADMIN' OR role <> 'SUPER_ADMIN')
            AND auth_user_id IS NULL
        )
    );

-- Policy 3: Authoritative Admin & Self UPDATE Policy
-- Inline constraints enforce that:
-- a) Rows stay within the caller's organization.
-- b) Org Admins cannot assign or promote to SUPER_ADMIN.
-- c) Users updating their own profile cannot change their role, activation status, organization, or Auth UID.
-- d) Updates to other staff profiles are restricted strictly to Super Admins and Org Admins.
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
            -- Target row must remain within caller's organization
            organization_id::text = public.current_user_org()
            -- ORG_ADMIN cannot assign or promote to SUPER_ADMIN
            AND (public.current_user_role() = 'SUPER_ADMIN' OR role <> 'SUPER_ADMIN')
            -- If user updates own profile, they cannot self-promote, alter activation, org, or auth mapping
            AND (
                auth_user_id IS DISTINCT FROM auth.uid()
                OR (
                    role = public.current_user_role()
                    AND is_active = TRUE
                    AND organization_id::text = public.current_user_org()
                    AND auth_user_id = auth.uid()
                )
            )
            -- If updating someone else's profile, caller must be an admin
            AND (
                auth_user_id = auth.uid()
                OR public.current_user_role() IN ('SUPER_ADMIN', 'ORG_ADMIN')
            )
        )
    );

-- Ensure DELETE is revoked from general authenticated users (use soft deactivation via is_active = FALSE)
REVOKE DELETE ON public.user_profiles FROM anon, authenticated;

-- -----------------------------------------------------------------------------
-- 7. SECURE FINANCIAL SUMMARY AGGREGATION RPC
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_financial_summary_aggregates(
    p_org_id TEXT,
    p_branch_id TEXT DEFAULT NULL,
    p_start_date DATE DEFAULT NULL,
    p_end_date DATE DEFAULT NULL
)
RETURNS TABLE (
    account_id TEXT,
    account_code TEXT,
    account_name TEXT,
    account_class TEXT,
    account_group TEXT,
    normal_balance TEXT,
    opening_balance NUMERIC(15,2),
    period_debit NUMERIC(15,2),
    period_credit NUMERIC(15,2)
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NOT public.is_trusted_service_role() THEN
        IF auth.uid() IS NULL THEN
            RAISE EXCEPTION 'Authentication required to access financial summary.' USING ERRCODE = '42501';
        END IF;

        IF p_org_id IS DISTINCT FROM public.current_user_org()::TEXT THEN
            RAISE EXCEPTION 'Access Denied: Organization ID mismatch or unauthorized cross-tenant report access.' USING ERRCODE = '42501';
        END IF;

        IF NOT public.has_permission('REPORTS_FINANCIAL_VIEW') THEN
            RAISE EXCEPTION 'Access Denied: REPORTS_FINANCIAL_VIEW permission required.' USING ERRCODE = '42501';
        END IF;
    END IF;

    IF p_start_date IS NOT NULL AND p_end_date IS NOT NULL AND p_start_date > p_end_date THEN
        RAISE EXCEPTION 'Invalid date range: start_date (%) cannot be after end_date (%).', p_start_date, p_end_date USING ERRCODE = '22023';
    END IF;

    IF p_branch_id IS NOT NULL AND p_branch_id <> 'ALL' THEN
        IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = p_branch_id AND organization_id = p_org_id) THEN
            RAISE EXCEPTION 'Invalid branch ID: store does not exist in specified organization.' USING ERRCODE = '22023';
        END IF;
    END IF;

    RETURN QUERY
    SELECT
        a.id AS account_id,
        a.code AS account_code,
        a.name AS account_name,
        a.account_class,
        a.account_group,
        a.normal_balance,
        a.opening_balance,
        COALESCE(SUM(g.debit), 0.00)::NUMERIC(15,2) AS period_debit,
        COALESCE(SUM(g.credit), 0.00)::NUMERIC(15,2) AS period_credit
    FROM public.chart_of_accounts a
    LEFT JOIN public.general_ledger g ON g.account_id = a.id
        AND g.organization_id = p_org_id
        AND (p_branch_id IS NULL OR p_branch_id = 'ALL' OR g.branch_id = p_branch_id)
        AND (p_start_date IS NULL OR g.entry_date >= p_start_date)
        AND (p_end_date IS NULL OR g.entry_date <= p_end_date)
    WHERE a.organization_id = p_org_id
    GROUP BY a.id, a.code, a.name, a.account_class, a.account_group, a.normal_balance, a.opening_balance
    ORDER BY a.code ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_financial_summary_aggregates(TEXT, TEXT, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_financial_summary_aggregates(TEXT, TEXT, DATE, DATE) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 8. HARDENED ATOMIC REFUND PROCEDURE (process_refund_atomic)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_refund_atomic(
    p_refund_json JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_auth_id UUID := auth.uid();
    v_is_service_role BOOLEAN := public.is_trusted_service_role();
    v_caller_profile RECORD;
    v_org_id VARCHAR(64);
    v_approved_by VARCHAR(255);
    v_refund_id VARCHAR(64);
    v_sale_id VARCHAR(64);
    v_refund_amount NUMERIC(12, 2);
    v_already_refunded NUMERIC(12, 2);
    v_existing_refund RECORD;
    v_sale_record RECORD;
    v_sale_item RECORD;
    v_prod_record RECORD;
    v_item JSONB;
    v_item_idx INT := 0;
    v_restock BOOLEAN;
    v_prod_id VARCHAR(64);
    v_qty NUMERIC(10, 2);
    v_previous_item_returns NUMERIC(10, 2);
    v_expected_items_total NUMERIC(12, 2) := 0.00;
    v_current_stock NUMERIC(12, 2);
BEGIN
    IF NOT v_is_service_role THEN
        IF v_caller_auth_id IS NULL THEN
            RAISE EXCEPTION 'Authentication required: valid session token must be provided' USING ERRCODE = '42501';
        END IF;

        SELECT id, name, organization_id, branch_id, role
        INTO v_caller_profile
        FROM public.user_profiles
        WHERE auth_user_id = v_caller_auth_id AND is_active = TRUE
        LIMIT 1;

        IF v_caller_profile IS NULL OR v_caller_profile.organization_id IS NULL THEN
            RAISE EXCEPTION 'Access Denied: Caller has no active organization profile' USING ERRCODE = '42501';
        END IF;

        IF v_caller_profile.role NOT IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER')
           OR NOT (public.has_permission('REFUNDS_APPROVE') OR public.has_permission('REFUND_APPROVE')) THEN
            RAISE EXCEPTION 'Access Denied: Role % is not authorized to approve refunds', v_caller_profile.role USING ERRCODE = '42501';
        END IF;

        v_org_id := v_caller_profile.organization_id;
        v_approved_by := v_caller_profile.name;
    ELSE
        v_org_id := NULL;
        v_approved_by := COALESCE(NULLIF(TRIM(p_refund_json->>'approvedBy'), ''), 'System Administrator');
    END IF;

    v_refund_id := NULLIF(TRIM(p_refund_json->>'id'), '');
    v_sale_id := NULLIF(TRIM(p_refund_json->>'saleId'), '');

    IF v_refund_id IS NULL THEN
        RAISE EXCEPTION 'Refund ID cannot be NULL or empty' USING ERRCODE = '22023';
    END IF;

    IF v_sale_id IS NULL THEN
        RAISE EXCEPTION 'Sale ID cannot be NULL or empty' USING ERRCODE = '22023';
    END IF;

    IF (p_refund_json ? 'items') AND p_refund_json->'items' IS NOT NULL AND jsonb_typeof(p_refund_json->'items') <> 'array' THEN
        RAISE EXCEPTION 'Refund items payload must be a JSON array' USING ERRCODE = '22023';
    END IF;

    -- Explicitly reject NULL, zero, and negative refund amounts
    IF p_refund_json->>'refundAmount' IS NULL THEN
        RAISE EXCEPTION 'Refund amount cannot be NULL' USING ERRCODE = '22023';
    END IF;
    v_refund_amount := (p_refund_json->>'refundAmount')::NUMERIC;
    IF v_refund_amount <= 0 THEN
        RAISE EXCEPTION 'Refund amount must be greater than zero' USING ERRCODE = '22023';
    END IF;

    -- Prevent duplicate refund processing with cross-tenant & payload consistency verification
    IF EXISTS (SELECT 1 FROM public.refunds WHERE id = v_refund_id) THEN
        SELECT r.id, r.sale_id, r.refund_amount, s.organization_id AS sale_org_id
        INTO v_existing_refund
        FROM public.refunds r
        JOIN public.sales s ON s.id = r.sale_id
        WHERE r.id = v_refund_id;

        IF v_org_id IS NOT NULL AND v_existing_refund.sale_org_id IS DISTINCT FROM v_org_id THEN
            RAISE EXCEPTION 'Access Denied: Refund % belongs to another organization', v_refund_id USING ERRCODE = '42501';
        END IF;

        IF v_existing_refund.sale_id IS DISTINCT FROM v_sale_id OR ABS(v_existing_refund.refund_amount - v_refund_amount) > 0.01 THEN
            RAISE EXCEPTION 'Idempotency conflict: refund % already exists with mismatched sale or amount', v_refund_id USING ERRCODE = '23505';
        END IF;

        RETURN jsonb_build_object('status', 'ALREADY_EXISTS', 'refund_id', v_refund_id);
    END IF;

    -- Validate original sale belongs to authorized tenant
    SELECT * INTO v_sale_record
    FROM public.sales
    WHERE id = v_sale_id
      AND (v_org_id IS NULL OR organization_id = v_org_id)
    FOR UPDATE;

    IF v_sale_record IS NULL THEN
        RAISE EXCEPTION 'Original sale % not found in authorized organization', v_sale_id USING ERRCODE = '42501';
    END IF;

    -- Compute cumulative previous refunds on this sale
    SELECT COALESCE(SUM(refund_amount), 0) INTO v_already_refunded
    FROM public.refunds
    WHERE sale_id = v_sale_id;

    IF (v_already_refunded + v_refund_amount) > v_sale_record.grand_total THEN
        RAISE EXCEPTION 'Refund amount % exceeds remaining refundable balance % (Original: %, Already Refunded: %)',
            v_refund_amount, (v_sale_record.grand_total - v_already_refunded), v_sale_record.grand_total, v_already_refunded USING ERRCODE = '22023';
    END IF;

    -- Process item returns and validate cumulative return quantities & item value cap
    IF p_refund_json->'items' IS NOT NULL AND jsonb_typeof(p_refund_json->'items') = 'array' AND jsonb_array_length(p_refund_json->'items') > 0 THEN
        FOR v_item IN SELECT * FROM jsonb_array_elements(p_refund_json->'items')
        LOOP
            v_item_idx := v_item_idx + 1;
            v_prod_id := NULLIF(TRIM(v_item->>'productId'), '');
            v_qty := (v_item->>'quantity')::NUMERIC;
            v_restock := COALESCE((v_item->>'restockInventory')::BOOLEAN, false);

            SELECT
                SUM(quantity) AS quantity,
                MAX(product_name) AS product_name,
                MAX(sku) AS sku,
                SUM(total) AS total_value
            INTO v_sale_item
            FROM public.sale_items
            WHERE sale_id = v_sale_id AND product_id = v_prod_id;

            IF v_sale_item IS NULL OR v_sale_item.quantity IS NULL THEN
                RAISE EXCEPTION 'Product % was not found in original sale transaction %', v_prod_id, v_sale_id USING ERRCODE = '22023';
            END IF;

            IF v_qty IS NULL OR v_qty <= 0 THEN
                RAISE EXCEPTION 'Invalid return quantity % for product %', v_qty, v_sale_item.product_name USING ERRCODE = '22023';
            END IF;

            SELECT COALESCE(SUM((ref_item->>'quantity')::NUMERIC), 0)
            INTO v_previous_item_returns
            FROM public.refunds r,
                 jsonb_array_elements(r.items) ref_item
            WHERE r.sale_id = v_sale_id
              AND jsonb_typeof(r.items) = 'array'
              AND (ref_item->>'productId') = v_prod_id;

            IF (v_previous_item_returns + v_qty) > v_sale_item.quantity THEN
                RAISE EXCEPTION 'Cumulative return quantity % exceeds originally purchased quantity % for product % (already returned: %)',
                    (v_previous_item_returns + v_qty), v_sale_item.quantity, v_sale_item.product_name, v_previous_item_returns USING ERRCODE = '22023';
            END IF;

            v_expected_items_total := v_expected_items_total + ROUND((v_sale_item.total_value / NULLIF(v_sale_item.quantity, 0)) * v_qty, 2);

            -- Scope product restocking by BOTH product ID AND sale organization ID; never restock services
            IF v_restock THEN
                SELECT id, item_type, track_inventory INTO v_prod_record
                FROM public.products
                WHERE id = v_prod_id AND organization_id = v_sale_record.organization_id
                FOR UPDATE;

                IF NOT FOUND THEN
                    RAISE EXCEPTION 'Product % not found in organization % for restocking', v_prod_id, v_sale_record.organization_id USING ERRCODE = '42501';
                END IF;

                IF COALESCE(v_prod_record.item_type, 'PRODUCT') <> 'SERVICE' AND COALESCE(v_prod_record.track_inventory, TRUE) = TRUE THEN
                    UPDATE public.products
                    SET current_stock = current_stock + v_qty,
                        updated_at = NOW()
                    WHERE id = v_prod_id AND organization_id = v_sale_record.organization_id
                    RETURNING current_stock INTO v_current_stock;

                    INSERT INTO public.stock_movements (
                        id, organization_id, branch_id, product_id, product_name, sku,
                        type, quantity_change, new_balance, reference_id, notes, performed_by
                    ) VALUES (
                        'mov_ref_' || v_refund_id || '_' || v_prod_id || '_' || v_item_idx,
                        v_sale_record.organization_id,
                        v_sale_record.branch_id,
                        v_prod_id,
                        v_sale_item.product_name,
                        v_sale_item.sku,
                        'RETURN',
                        v_qty,
                        v_current_stock,
                        COALESCE(NULLIF(TRIM(p_refund_json->>'receiptNumber'), ''), v_sale_record.receipt_number),
                        'Customer Return - ' || COALESCE(NULLIF(TRIM(p_refund_json->>'reason'), ''), 'Return restock'),
                        v_approved_by
                    ) ON CONFLICT (id) DO NOTHING;
                END IF;
            END IF;
        END LOOP;

        IF v_refund_amount > (v_expected_items_total + ABS(COALESCE(v_sale_record.rounding_adjustment, 0.00)) + 1.00) THEN
            RAISE EXCEPTION 'Refund amount % exceeds authorized value % of returned items', v_refund_amount, v_expected_items_total USING ERRCODE = '22023';
        END IF;
    END IF;

    -- Insert durable refund record
    INSERT INTO public.refunds (
        id, sale_id, receipt_number, refund_amount, items,
        reason, approved_by, refund_method, created_at
    ) VALUES (
        v_refund_id,
        v_sale_id,
        COALESCE(NULLIF(TRIM(p_refund_json->>'receiptNumber'), ''), v_sale_record.receipt_number),
        v_refund_amount,
        COALESCE(p_refund_json->'items', '[]'::jsonb),
        COALESCE(NULLIF(TRIM(p_refund_json->>'reason'), ''), 'Customer return'),
        v_approved_by,
        COALESCE(NULLIF(TRIM(p_refund_json->>'refundMethod'), ''), 'CASH'),
        NOW()
    );

    -- Ensure partial refunds do not incorrectly mark a paid sale as partially paid
    IF (v_already_refunded + v_refund_amount) >= v_sale_record.grand_total THEN
        UPDATE public.sales
        SET payment_status = 'REFUNDED'
        WHERE id = v_sale_id;
    END IF;

    RETURN jsonb_build_object('status', 'SUCCESS', 'refund_id', v_refund_id);
END;
$$;

REVOKE ALL ON FUNCTION public.process_refund_atomic(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_refund_atomic(JSONB) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 9. HARDENED ATOMIC CHECKOUT & PAYMENT INTEGRITY (process_sale_atomic)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_sale_atomic(
    p_sale_json JSONB,
    p_items_json JSONB,
    p_payments_json JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_auth_id UUID := auth.uid();
    v_is_service_role BOOLEAN := public.is_trusted_service_role();
    v_caller_profile RECORD;
    v_org_id VARCHAR(64);
    v_branch_id VARCHAR(64);
    v_cashier_id VARCHAR(64);
    v_cashier_name VARCHAR(255);
    v_sale_id VARCHAR(64);
    v_idempotency_key VARCHAR(128);
    v_existing_sale_id VARCHAR(64);
    v_existing_org_id VARCHAR(64);
    v_customer_id VARCHAR(64);
    v_customer_record RECORD;
    v_customer_name VARCHAR(255) := 'Walk-In Customer';
    v_customer_state_code VARCHAR(2);
    v_store_state_code VARCHAR(2);
    v_org_gstin VARCHAR(15);
    v_item JSONB;
    v_payment JSONB;
    v_item_idx INT := 0;
    v_pay_idx INT := 0;
    v_product RECORD;
    v_prod_id VARCHAR(64);
    v_qty NUMERIC(10, 2);
    v_is_service BOOLEAN;
    v_unit_price NUMERIC(12, 2);
    v_discount NUMERIC(12, 2);
    v_tax_rate NUMERIC(5, 2);
    v_line_subtotal NUMERIC(12, 2);
    v_line_cgst NUMERIC(12, 2);
    v_line_sgst NUMERIC(12, 2);
    v_line_igst NUMERIC(12, 2);
    v_line_tax NUMERIC(12, 2);
    v_calculated_subtotal NUMERIC(12, 2) := 0.00;
    v_total_item_discounts NUMERIC(12, 2) := 0.00;
    v_calculated_tax NUMERIC(12, 2) := 0.00;
    v_calculated_cgst NUMERIC(12, 2) := 0.00;
    v_calculated_sgst NUMERIC(12, 2) := 0.00;
    v_calculated_igst NUMERIC(12, 2) := 0.00;
    v_total_discount NUMERIC(12, 2) := 0.00;
    v_rounding_adjustment NUMERIC(12, 2) := 0.00;
    v_calculated_grand_total NUMERIC(12, 2) := 0.00;
    v_client_grand_total NUMERIC(12, 2);
    v_payment_sum NUMERIC(12, 2) := 0.00;
    v_verified_paid NUMERIC(12, 2) := 0.00;
    v_cash_paid NUMERIC(12, 2) := 0.00;
    v_non_cash_paid NUMERIC(12, 2) := 0.00;
    v_credit_note_total NUMERIC(12, 2) := 0.00;
    v_amount_paid NUMERIC(12, 2) := 0.00;
    v_change_returned NUMERIC(12, 2) := 0.00;
    v_unpaid_balance NUMERIC(12, 2) := 0.00;
    v_pay_amount NUMERIC(12, 2);
    v_pay_method_text TEXT;
    v_pay_method payment_method;
    v_primary_method payment_method := NULL;
    v_pay_status VARCHAR(32);
    v_sale_payment_status payment_status;
    v_payment_id TEXT;
    v_payment_idemp TEXT;
    v_existing_payment RECORD;
    v_requested_primary TEXT;
    v_is_interstate BOOLEAN := false;
    v_current_stock NUMERIC(12, 2);
BEGIN
    IF NOT v_is_service_role THEN
        IF v_caller_auth_id IS NULL THEN
            RAISE EXCEPTION 'Authentication required: valid session token must be provided' USING ERRCODE = '42501';
        END IF;

        SELECT id, name, organization_id, branch_id, role
        INTO v_caller_profile
        FROM public.user_profiles
        WHERE auth_user_id = v_caller_auth_id AND is_active = TRUE
        LIMIT 1;

        IF v_caller_profile IS NULL OR v_caller_profile.organization_id IS NULL THEN
            RAISE EXCEPTION 'Access Denied: Caller has no active organization profile' USING ERRCODE = '42501';
        END IF;

        IF v_caller_profile.role NOT IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER', 'CASHIER')
           OR NOT (public.has_permission('POS_CHECKOUT') OR public.has_permission('POS_USE')) THEN
            RAISE EXCEPTION 'Access Denied: Role % is not authorized to process POS checkout sales', v_caller_profile.role USING ERRCODE = '42501';
        END IF;

        v_org_id := v_caller_profile.organization_id;
        v_cashier_id := v_caller_profile.id;
        v_cashier_name := v_caller_profile.name;

        IF v_caller_profile.role IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER') THEN
            v_branch_id := COALESCE(NULLIF(TRIM(p_sale_json->>'branchId'), ''), v_caller_profile.branch_id);
        ELSE
            IF v_caller_profile.branch_id IS NOT NULL
               AND NULLIF(TRIM(p_sale_json->>'branchId'), '') IS NOT NULL
               AND TRIM(p_sale_json->>'branchId') <> v_caller_profile.branch_id THEN
                RAISE EXCEPTION 'Access Denied: Cashier assigned to branch % cannot create sales for branch %',
                    v_caller_profile.branch_id, p_sale_json->>'branchId' USING ERRCODE = '42501';
            END IF;
            v_branch_id := COALESCE(v_caller_profile.branch_id, NULLIF(TRIM(p_sale_json->>'branchId'), ''));
        END IF;
    ELSE
        v_org_id := NULLIF(TRIM(p_sale_json->>'organizationId'), '');
        v_branch_id := NULLIF(TRIM(p_sale_json->>'branchId'), '');
        v_cashier_id := COALESCE(NULLIF(TRIM(p_sale_json->>'cashierId'), ''), 'usr_system');
        v_cashier_name := COALESCE(NULLIF(TRIM(p_sale_json->>'cashierName'), ''), 'System Administrator');
    END IF;

    IF v_org_id IS NULL THEN
        RAISE EXCEPTION 'Organization ID is required for checkout' USING ERRCODE = '22023';
    END IF;

    -- Validate branch assignment against canonical stores table (active store required)
    IF v_branch_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.stores WHERE id = v_branch_id AND organization_id = v_org_id AND is_active = TRUE
    ) THEN
        RAISE EXCEPTION 'Active branch % does not exist in organization %', COALESCE(v_branch_id, 'NULL'), v_org_id USING ERRCODE = '22023';
    END IF;

    SELECT NULLIF(TRIM(o.state_code), ''), NULLIF(TRIM(o.gstin), '')
    INTO v_store_state_code, v_org_gstin
    FROM public.organizations o
    WHERE o.id = v_org_id;

    v_sale_id := NULLIF(TRIM(p_sale_json->>'id'), '');
    IF v_sale_id IS NULL THEN
        RAISE EXCEPTION 'Sale ID must be provided' USING ERRCODE = '22023';
    END IF;

    v_idempotency_key := COALESCE(NULLIF(TRIM(p_sale_json->>'idempotencyKey'), ''), v_sale_id);
    v_customer_id := NULLIF(TRIM(p_sale_json->>'customerId'), '');
    v_client_grand_total := NULLIF((p_sale_json->>'grandTotal')::NUMERIC, NULL);
    v_rounding_adjustment := COALESCE((p_sale_json->>'roundingAdjustment')::NUMERIC, 0.00);

    IF ABS(v_rounding_adjustment) > 10.00 THEN
        RAISE EXCEPTION 'Rounding adjustment % exceeds permitted limit (+/- 10.00)', v_rounding_adjustment USING ERRCODE = '22023';
    END IF;

    -- Cross-tenant idempotency check: reject collisions across organizations
    SELECT id, organization_id INTO v_existing_sale_id, v_existing_org_id
    FROM public.sales
    WHERE id = v_sale_id OR (v_idempotency_key IS NOT NULL AND idempotency_key = v_idempotency_key)
    LIMIT 1;

    IF v_existing_sale_id IS NOT NULL THEN
        IF v_existing_org_id IS DISTINCT FROM v_org_id THEN
            RAISE EXCEPTION 'Access Denied: Sale idempotency collision across tenant boundary' USING ERRCODE = '42501';
        END IF;
        RETURN jsonb_build_object('status', 'ALREADY_EXISTS', 'sale_id', v_existing_sale_id);
    END IF;

    -- Validate line items array presence
    IF p_items_json IS NULL OR jsonb_typeof(p_items_json) <> 'array' OR jsonb_array_length(p_items_json) = 0 THEN
        RAISE EXCEPTION 'Sale must contain at least one line item' USING ERRCODE = '22023';
    END IF;

    IF p_payments_json IS NOT NULL AND jsonb_typeof(p_payments_json) <> 'array' THEN
        RAISE EXCEPTION 'Payments payload must be a JSON array' USING ERRCODE = '22023';
    END IF;

    -- Lock customer record (if provided) for atomic receivable/credit-note balance reconciliation
    IF v_customer_id IS NOT NULL THEN
        SELECT * INTO v_customer_record
        FROM public.customers
        WHERE id = v_customer_id AND organization_id = v_org_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Customer % does not belong to authorized organization %', v_customer_id, v_org_id USING ERRCODE = '42501';
        END IF;
        v_customer_name := COALESCE(NULLIF(TRIM(v_customer_record.name), ''), 'Walk-In Customer');
        v_customer_state_code := NULLIF(TRIM(v_customer_record.state_code), '');
    END IF;

    IF p_sale_json->>'customerGstin' IS NOT NULL AND length(trim(p_sale_json->>'customerGstin')) >= 2 THEN
        v_customer_state_code := LEFT(TRIM(p_sale_json->>'customerGstin'), 2);
    END IF;

    -- Determine interstate tax status from resolved state codes (org.state_code -> org.gstin prefix)
    v_store_state_code := COALESCE(v_store_state_code, NULLIF(LEFT(COALESCE(v_org_gstin, ''), 2), ''));
    IF v_customer_state_code IS NOT NULL AND v_store_state_code IS NOT NULL AND v_customer_state_code <> v_store_state_code THEN
        v_is_interstate := TRUE;
    END IF;

    -- Pass 1 (Items): Lock and validate products; compute totals strictly from authoritative DB selling_price & gst_rate
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items_json)
    LOOP
        v_prod_id := NULLIF(TRIM(v_item->>'productId'), '');
        v_qty := (v_item->>'quantity')::NUMERIC;
        v_discount := COALESCE((v_item->>'discount')::NUMERIC, 0.00);

        IF v_prod_id IS NULL THEN
            RAISE EXCEPTION 'Item productId cannot be NULL or empty' USING ERRCODE = '22023';
        END IF;

        IF v_qty IS NULL OR v_qty <= 0 THEN
            RAISE EXCEPTION 'Item quantity must be greater than zero for product %', v_prod_id USING ERRCODE = '22023';
        END IF;

        IF v_discount < 0 THEN
            RAISE EXCEPTION 'Item discount cannot be negative for product %', v_prod_id USING ERRCODE = '22023';
        END IF;

        SELECT * INTO v_product
        FROM public.products
        WHERE id = v_prod_id AND organization_id = v_org_id AND COALESCE(is_active, TRUE) = TRUE
        FOR UPDATE;

        IF v_product IS NULL THEN
            RAISE EXCEPTION 'Active product % not found in organization %', v_prod_id, v_org_id USING ERRCODE = '22023';
        END IF;

        v_is_service := (COALESCE(v_product.item_type, 'PRODUCT') = 'SERVICE') OR (COALESCE(v_product.track_inventory, TRUE) = FALSE);
        IF NOT v_is_service AND v_product.current_stock < v_qty THEN
            RAISE EXCEPTION 'Insufficient stock for product % (Current: %, Requested: %)', v_product.name, v_product.current_stock, v_qty USING ERRCODE = '22023';
        END IF;

        -- Derive authoritative selling price and GST rate strictly from DB catalog (ignore client price tampering)
        v_unit_price := v_product.selling_price;
        IF v_discount > ROUND(v_qty * v_unit_price, 2) THEN
            RAISE EXCEPTION 'Discount % exceeds gross line value % for product %', v_discount, ROUND(v_qty * v_unit_price, 2), v_product.name USING ERRCODE = '22023';
        END IF;

        v_tax_rate := COALESCE(v_product.gst_rate, 0.00);
        v_line_subtotal := ROUND((v_qty * v_unit_price) - v_discount, 2);

        IF v_is_interstate THEN
            v_line_igst := ROUND(v_line_subtotal * (v_tax_rate / 100.0), 2);
            v_line_cgst := 0.00;
            v_line_sgst := 0.00;
            v_line_tax := v_line_igst;
        ELSE
            v_line_tax := ROUND(v_line_subtotal * (v_tax_rate / 100.0), 2);
            v_line_cgst := ROUND(v_line_tax / 2.0, 2);
            v_line_sgst := v_line_tax - v_line_cgst;
            v_line_igst := 0.00;
        END IF;

        v_calculated_subtotal := v_calculated_subtotal + ROUND(v_qty * v_unit_price, 2);
        v_total_item_discounts := v_total_item_discounts + v_discount;
        v_calculated_cgst := v_calculated_cgst + v_line_cgst;
        v_calculated_sgst := v_calculated_sgst + v_line_sgst;
        v_calculated_igst := v_calculated_igst + v_line_igst;
        v_calculated_tax := v_calculated_tax + v_line_tax;
    END LOOP;

    v_total_discount := v_total_item_discounts;
    v_calculated_grand_total := ROUND((v_calculated_subtotal - v_total_discount) + v_calculated_tax + v_rounding_adjustment, 2);

    IF v_client_grand_total IS NOT NULL AND ABS(v_calculated_grand_total - v_client_grand_total) > 1.00 THEN
        RAISE EXCEPTION 'Grand total mismatch: authoritative server total %, supplied %', v_calculated_grand_total, v_client_grand_total USING ERRCODE = '22023';
    END IF;

    -- Pass 1 (Payments): Pre-validate payment entries & idempotency BEFORE parent sale insert
    IF p_payments_json IS NOT NULL AND jsonb_typeof(p_payments_json) = 'array' THEN
        FOR v_payment IN SELECT * FROM jsonb_array_elements(p_payments_json)
        LOOP
            v_pay_idx := v_pay_idx + 1;
            v_pay_amount := (v_payment->>'amount')::NUMERIC;
            IF v_pay_amount IS NULL OR v_pay_amount <= 0 THEN
                RAISE EXCEPTION 'Payment amount must be greater than zero' USING ERRCODE = '22023';
            END IF;

            v_pay_method_text := UPPER(COALESCE(NULLIF(TRIM(v_payment->>'method'), ''), 'CASH'));
            IF v_pay_method_text = 'CREDIT' THEN
                -- On-account credit tender creates receivable balance without inserting a gateway payment row
                CONTINUE;
            END IF;

            IF v_pay_method_text NOT IN ('CASH', 'UPI', 'CARD', 'CREDIT_NOTE', 'SPLIT') THEN
                RAISE EXCEPTION 'Invalid payment method %', v_pay_method_text USING ERRCODE = '22023';
            END IF;

            v_pay_method := v_pay_method_text::payment_method;
            v_primary_method := COALESCE(v_primary_method, v_pay_method);
            v_payment_idemp := COALESCE(NULLIF(TRIM(v_payment->>'idempotencyKey'), ''), COALESCE(v_idempotency_key, v_sale_id) || '_' || v_pay_method_text || '_' || v_pay_idx);

            SELECT * INTO v_existing_payment
            FROM public.payments
            WHERE idempotency_key = v_payment_idemp;

            IF v_existing_payment IS NOT NULL THEN
                IF v_existing_payment.sale_id <> v_sale_id THEN
                    RAISE EXCEPTION 'Idempotency conflict: payment key % already belongs to another sale %', v_payment_idemp, v_existing_payment.sale_id USING ERRCODE = '23505';
                END IF;
                v_payment_sum := v_payment_sum + v_existing_payment.amount;
                IF v_existing_payment.gateway_status = 'VERIFIED' THEN
                    v_verified_paid := v_verified_paid + v_existing_payment.amount;
                END IF;
                IF v_existing_payment.method = 'CASH' THEN
                    v_cash_paid := v_cash_paid + v_existing_payment.amount;
                ELSE
                    v_non_cash_paid := v_non_cash_paid + v_existing_payment.amount;
                END IF;
            ELSE
                IF v_pay_method = 'CREDIT_NOTE' THEN
                    IF v_customer_id IS NULL THEN
                        RAISE EXCEPTION 'Customer required to apply CREDIT_NOTE payment' USING ERRCODE = '22023';
                    END IF;
                    v_credit_note_total := v_credit_note_total + v_pay_amount;
                    IF v_customer_record.current_receivable_balance < v_credit_note_total THEN
                        RAISE EXCEPTION 'Insufficient credit balance for customer %', v_customer_id USING ERRCODE = '22023';
                    END IF;
                    v_verified_paid := v_verified_paid + v_pay_amount;
                    v_non_cash_paid := v_non_cash_paid + v_pay_amount;
                ELSIF v_pay_method = 'CASH' THEN
                    v_verified_paid := v_verified_paid + v_pay_amount;
                    v_cash_paid := v_cash_paid + v_pay_amount;
                ELSE
                    v_non_cash_paid := v_non_cash_paid + v_pay_amount;
                END IF;
                v_payment_sum := v_payment_sum + v_pay_amount;
            END IF;
        END LOOP;
    END IF;

    -- Restrict change return strictly to CASH tenders (non-cash tenders cannot exceed grand_total)
    IF v_non_cash_paid > v_calculated_grand_total THEN
        RAISE EXCEPTION 'Non-cash tender amount (%) cannot exceed sale grand total (%). Overpayment change is restricted to CASH.',
            v_non_cash_paid, v_calculated_grand_total USING ERRCODE = '22023';
    END IF;

    -- Consistent calculations for amount_paid, change_returned, and unpaid_balance
    IF v_payment_sum > v_calculated_grand_total THEN
        v_change_returned := ROUND(v_payment_sum - v_calculated_grand_total, 2);
        v_amount_paid := v_calculated_grand_total;
    ELSE
        v_change_returned := 0.00;
        v_amount_paid := v_payment_sum;
    END IF;

    v_unpaid_balance := GREATEST(0.00, ROUND(v_calculated_grand_total - v_payment_sum, 2));

    -- Consistent payment_status distinction between verified vs pending gateway payments
    IF v_verified_paid >= v_calculated_grand_total THEN
        v_sale_payment_status := 'PAID';
    ELSIF v_verified_paid > 0 THEN
        v_sale_payment_status := 'PARTIALLY_PAID';
    ELSE
        v_sale_payment_status := 'PENDING';
    END IF;

    v_requested_primary := UPPER(COALESCE(NULLIF(TRIM(p_sale_json->>'primaryPaymentMethod'), ''), ''));
    IF v_requested_primary IN ('CASH', 'UPI', 'CARD', 'CREDIT_NOTE', 'SPLIT') THEN
        v_primary_method := v_requested_primary::payment_method;
    END IF;
    v_primary_method := COALESCE(v_primary_method, 'CASH'::payment_method);

    -- Step 2: Insert parent Sale Master Record BEFORE payments (satisfies payments_sale_id_fkey)
    INSERT INTO public.sales (
        id, idempotency_key, invoice_number, receipt_number,
        organization_id, branch_id, cashier_id, cashier_name,
        terminal_code, customer_id, customer_name, customer_phone, customer_gstin,
        subtotal, total_discount, coupon_code, cgst, sgst, igst, total_tax,
        rounding_adjustment, grand_total, amount_paid, change_returned,
        payment_status, primary_payment_method, sync_status, is_offline_created
    ) VALUES (
        v_sale_id,
        v_idempotency_key,
        COALESCE(NULLIF(TRIM(p_sale_json->>'invoiceNumber'), ''), 'INV-' || v_sale_id),
        COALESCE(NULLIF(TRIM(p_sale_json->>'receiptNumber'), ''), 'RCP-' || v_sale_id),
        v_org_id,
        v_branch_id,
        v_cashier_id,
        v_cashier_name,
        COALESCE(NULLIF(TRIM(p_sale_json->>'terminalCode'), ''), 'TERM-01'),
        v_customer_id,
        COALESCE(NULLIF(TRIM(p_sale_json->>'customerName'), ''), v_customer_name),
        p_sale_json->>'customerPhone',
        p_sale_json->>'customerGstin',
        v_calculated_subtotal,
        v_total_discount,
        p_sale_json->>'couponCode',
        v_calculated_cgst,
        v_calculated_sgst,
        v_calculated_igst,
        v_calculated_tax,
        v_rounding_adjustment,
        v_calculated_grand_total,
        v_amount_paid,
        v_change_returned,
        v_sale_payment_status,
        v_primary_method,
        'SYNCED',
        COALESCE((p_sale_json->>'isOfflineCreated')::BOOLEAN, false)
    );

    -- Step 3: Insert validated payment entries and debit CREDIT_NOTE balance
    v_pay_idx := 0;
    IF p_payments_json IS NOT NULL AND jsonb_typeof(p_payments_json) = 'array' THEN
        FOR v_payment IN SELECT * FROM jsonb_array_elements(p_payments_json)
        LOOP
            v_pay_idx := v_pay_idx + 1;
            v_pay_amount := (v_payment->>'amount')::NUMERIC;
            v_pay_method_text := UPPER(COALESCE(NULLIF(TRIM(v_payment->>'method'), ''), 'CASH'));

            IF v_pay_method_text = 'CREDIT' THEN
                CONTINUE;
            END IF;

            v_pay_method := v_pay_method_text::payment_method;
            v_payment_id := COALESCE(NULLIF(TRIM(v_payment->>'id'), ''), 'pay_' || v_sale_id || '_' || v_pay_method_text || '_' || v_pay_idx);
            v_payment_idemp := COALESCE(NULLIF(TRIM(v_payment->>'idempotencyKey'), ''), COALESCE(v_idempotency_key, v_sale_id) || '_' || v_pay_method_text || '_' || v_pay_idx);

            IF NOT EXISTS (SELECT 1 FROM public.payments WHERE idempotency_key = v_payment_idemp) THEN
                IF v_pay_method = 'CREDIT_NOTE' THEN
                    UPDATE public.customers
                    SET current_receivable_balance = current_receivable_balance - v_pay_amount,
                        updated_at = NOW()
                    WHERE id = v_customer_id AND organization_id = v_org_id AND current_receivable_balance >= v_pay_amount;
                    IF NOT FOUND THEN
                        RAISE EXCEPTION 'Insufficient credit balance for customer %', v_customer_id USING ERRCODE = '22023';
                    END IF;
                    v_pay_status := 'VERIFIED';
                ELSIF v_pay_method = 'CASH' THEN
                    v_pay_status := 'VERIFIED';
                ELSE
                    -- Electronic gateway payments remain PENDING until authoritative webhook confirmation
                    v_pay_status := 'PENDING';
                END IF;

                INSERT INTO public.payments (
                    id, idempotency_key, sale_id, customer_id,
                    method, amount, utr_or_ref, gateway_status, timestamp
                ) VALUES (
                    v_payment_id,
                    v_payment_idemp,
                    v_sale_id,
                    v_customer_id,
                    v_pay_method,
                    v_pay_amount,
                    v_payment->>'utrOrRef',
                    v_pay_status,
                    COALESCE((v_payment->>'timestamp')::TIMESTAMPTZ, NOW())
                );
            END IF;
        END LOOP;
    END IF;

    -- Step 4: Insert canonical sale_items and decrement product inventory for physical goods
    v_item_idx := 0;
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items_json)
    LOOP
        v_item_idx := v_item_idx + 1;
        v_prod_id := NULLIF(TRIM(v_item->>'productId'), '');
        v_qty := (v_item->>'quantity')::NUMERIC;
        v_discount := COALESCE((v_item->>'discount')::NUMERIC, 0.00);

        SELECT * INTO v_product
        FROM public.products
        WHERE id = v_prod_id AND organization_id = v_org_id;

        v_unit_price := v_product.selling_price;
        v_tax_rate := COALESCE(v_product.gst_rate, 0.00);
        v_line_subtotal := ROUND((v_qty * v_unit_price) - v_discount, 2);

        IF v_is_interstate THEN
            v_line_igst := ROUND(v_line_subtotal * (v_tax_rate / 100.0), 2);
            v_line_cgst := 0.00;
            v_line_sgst := 0.00;
            v_line_tax := v_line_igst;
        ELSE
            v_line_tax := ROUND(v_line_subtotal * (v_tax_rate / 100.0), 2);
            v_line_cgst := ROUND(v_line_tax / 2.0, 2);
            v_line_sgst := v_line_tax - v_line_cgst;
            v_line_igst := 0.00;
        END IF;

        INSERT INTO public.sale_items (
            id, sale_id, product_id, sku, product_name, hsn,
            item_type, sac_code,
            quantity, unit_price, discount, taxable_amount, gst_rate,
            cgst, sgst, igst, total
        ) VALUES (
            COALESCE(NULLIF(TRIM(v_item->>'id'), ''), v_sale_id || '_item_' || v_item_idx),
            v_sale_id,
            v_prod_id,
            v_product.sku,
            v_product.name,
            COALESCE(NULLIF(TRIM(v_product.hsn), ''), NULLIF(TRIM(v_product.sac_code), ''), '9983'),
            COALESCE(v_product.item_type, 'PRODUCT'),
            v_product.sac_code,
            v_qty,
            v_unit_price,
            v_discount,
            v_line_subtotal,
            v_tax_rate,
            v_line_cgst,
            v_line_sgst,
            v_line_igst,
            ROUND(v_line_subtotal + v_line_tax, 2)
        );

        v_is_service := (COALESCE(v_product.item_type, 'PRODUCT') = 'SERVICE') OR (COALESCE(v_product.track_inventory, TRUE) = FALSE);
        IF NOT v_is_service THEN
            UPDATE public.products
            SET current_stock = current_stock - v_qty,
                updated_at = NOW()
            WHERE id = v_prod_id AND organization_id = v_org_id
            RETURNING current_stock INTO v_current_stock;

            INSERT INTO public.stock_movements (
                id, organization_id, branch_id, product_id, product_name, sku,
                type, quantity_change, new_balance, reference_id, notes, performed_by
            ) VALUES (
                'mov_sale_' || v_sale_id || '_' || v_prod_id || '_' || v_item_idx,
                v_org_id,
                v_branch_id,
                v_prod_id,
                v_product.name,
                v_product.sku,
                'SALE',
                -v_qty,
                v_current_stock,
                COALESCE(NULLIF(TRIM(p_sale_json->>'receiptNumber'), ''), 'RCP-' || v_sale_id),
                'POS Sale checkout',
                v_cashier_name
            ) ON CONFLICT (id) DO NOTHING;
        END IF;
    END LOOP;

    -- Step 5: Update customer order statistics and unpaid credit receivable balance
    IF v_customer_id IS NOT NULL THEN
        UPDATE public.customers
        SET total_orders_count = COALESCE(total_orders_count, 0) + 1,
            current_receivable_balance = COALESCE(current_receivable_balance, 0.00) + v_unpaid_balance,
            updated_at = NOW()
        WHERE id = v_customer_id AND organization_id = v_org_id;
    END IF;

    RETURN jsonb_build_object(
        'status', 'SUCCESS',
        'sale_id', v_sale_id,
        'grand_total', v_calculated_grand_total,
        'amount_paid', v_amount_paid,
        'change_returned', v_change_returned,
        'unpaid_balance', v_unpaid_balance,
        'payment_status', v_sale_payment_status
    );
END;
$$;

REVOKE ALL ON FUNCTION public.process_sale_atomic(JSONB, JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_sale_atomic(JSONB, JSONB, JSONB) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 10. FINAL LEAST-PRIVILEGE TABLE GRANTS & IMMUTABLE LEDGER ENFORCEMENT
-- -----------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;

-- Enforce append-only immutability on financial & audit ledgers
REVOKE UPDATE, DELETE ON TABLE
    public.sales,
    public.sale_items,
    public.payments,
    public.refunds,
    public.stock_movements,
    public.audit_logs,
    public.general_ledger,
    public.financial_audit_logs,
    public.accounting_posting_records
FROM anon, authenticated;

GRANT SELECT, INSERT ON TABLE
    public.sales,
    public.sale_items,
    public.payments,
    public.refunds,
    public.stock_movements,
    public.audit_logs,
    public.general_ledger,
    public.financial_audit_logs,
    public.accounting_posting_records
TO authenticated;

-- Protect billing/subscription & internal link-token tables
REVOKE ALL ON TABLE public._internal_auth_link_tokens FROM PUBLIC, anon, authenticated;
REVOKE DELETE ON TABLE public.user_profiles, public.business_subscriptions FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.subscription_plans, public.subscription_invoices, public.payment_webhook_events FROM anon, authenticated;
REVOKE SELECT ON TABLE public.payment_webhook_events FROM anon, authenticated;
GRANT SELECT ON TABLE public.subscription_plans, public.subscription_invoices TO authenticated;
GRANT SELECT, UPDATE ON TABLE public.business_subscriptions, public.user_profiles TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;

