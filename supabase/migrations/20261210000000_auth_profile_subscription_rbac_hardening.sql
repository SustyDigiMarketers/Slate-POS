-- ==============================================================================
-- SLATE POS — Additive Auth, Profile Linking, Subscription, Plan Limits & RLS Hardening
-- Migration: 20261210000000_auth_profile_subscription_rbac_hardening.sql
--
-- Non-Destructive & Additive Guarantees:
-- - Does NOT reset the database, drop tables, delete users, or alter existing
--   organizations (including org_apex_01), subscriptions, or financial records.
-- - Adds guarded integrity constraints, active org/branch validation, clear
--   diagnostic profile-resolution states (INVITATION_PENDING, PROFILE_INACTIVE,
--   ORG_INACTIVE_OR_MISSING, BRANCH_INVALID_OR_INACTIVE, CONFLICT_CLAIMED, etc.),
--   plan quota triggers (max_branches, max_users, max_terminals), SUSPENDED /
--   inactive-plan subscription checks, and full public-schema RLS coverage.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. NON-DESTRUCTIVE PRE-FLIGHT DIAGNOSTICS & SAFE DEFAULT HYGIENE
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_dup_active_emails INT := 0;
  v_dup_active_auth INT := 0;
  v_orphan_branches INT := 0;
  v_orphan_auth_refs INT := 0;
BEGIN
  SELECT COUNT(*) INTO v_dup_active_auth
  FROM (
    SELECT auth_user_id
    FROM public.user_profiles
    WHERE auth_user_id IS NOT NULL AND COALESCE(is_active, TRUE) = TRUE
    GROUP BY auth_user_id
    HAVING COUNT(*) > 1
  ) t;

  IF v_dup_active_auth > 0 THEN
    RAISE WARNING 'Diagnostic: Found % duplicate active auth_user_id values in public.user_profiles. Run supabase/scripts/reconcile_auth_profiles_readonly.sql to inspect.', v_dup_active_auth;
  END IF;

  SELECT COUNT(*) INTO v_dup_active_emails
  FROM (
    SELECT LOWER(TRIM(email))
    FROM public.user_profiles
    WHERE COALESCE(is_active, TRUE) = TRUE
    GROUP BY LOWER(TRIM(email))
    HAVING COUNT(*) > 1
  ) t;

  IF v_dup_active_emails > 0 THEN
    RAISE WARNING 'Diagnostic: Found % duplicate active email addresses in public.user_profiles. Active email unique index deferred until reconciled.', v_dup_active_emails;
  END IF;

  SELECT COUNT(*) INTO v_orphan_branches
  FROM public.user_profiles up
  LEFT JOIN public.stores s ON s.id = up.branch_id
  WHERE up.branch_id IS NOT NULL
    AND (s.id IS NULL OR s.organization_id IS DISTINCT FROM up.organization_id);

  IF v_orphan_branches > 0 THEN
    RAISE WARNING 'Diagnostic: Found % user_profiles with invalid or cross-organization branch_id assignments.', v_orphan_branches;
  END IF;

  SELECT COUNT(*) INTO v_orphan_auth_refs
  FROM public.user_profiles up
  LEFT JOIN auth.users au ON au.id = up.auth_user_id
  WHERE up.auth_user_id IS NOT NULL AND au.id IS NULL;

  IF v_orphan_auth_refs > 0 THEN
    RAISE WARNING 'Diagnostic: Found % user_profiles referencing missing auth.users rows.', v_orphan_auth_refs;
  END IF;
END $$;

-- Ensure deterministic is_active defaults without overriding FALSE
UPDATE public.organizations SET is_active = TRUE WHERE is_active IS NULL;
UPDATE public.stores SET is_active = TRUE WHERE is_active IS NULL;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.user_profiles WHERE is_active IS NULL) THEN
    IF EXISTS (
      SELECT 1 FROM pg_trigger
      WHERE tgname = 'trg_guard_user_profile_privilege_escalation'
        AND tgrelid = 'public.user_profiles'::regclass
    ) THEN
      ALTER TABLE public.user_profiles DISABLE TRIGGER trg_guard_user_profile_privilege_escalation;
      UPDATE public.user_profiles SET is_active = TRUE WHERE is_active IS NULL;
      ALTER TABLE public.user_profiles ENABLE TRIGGER trg_guard_user_profile_privilege_escalation;
    ELSE
      UPDATE public.user_profiles SET is_active = TRUE WHERE is_active IS NULL;
    END IF;
  END IF;
END $$;

ALTER TABLE public.organizations ALTER COLUMN is_active SET DEFAULT TRUE;
ALTER TABLE public.organizations ALTER COLUMN is_active SET NOT NULL;
ALTER TABLE public.stores ALTER COLUMN is_active SET DEFAULT TRUE;
ALTER TABLE public.stores ALTER COLUMN is_active SET NOT NULL;
ALTER TABLE public.user_profiles ALTER COLUMN is_active SET DEFAULT TRUE;
ALTER TABLE public.user_profiles ALTER COLUMN is_active SET NOT NULL;

-- ------------------------------------------------------------------------------
-- 2. GUARDED REFERENTIAL INTEGRITY & UNIQUENESS INDEXES
-- ------------------------------------------------------------------------------
-- Composite unique index on stores(organization_id, id) for safe same-org FK
CREATE UNIQUE INDEX IF NOT EXISTS idx_stores_org_id_id
  ON public.stores (organization_id, id);

-- Enforce single active profile per email when clean (non-destructive if historical dupes exist)
DO $$
DECLARE
  v_dup_active_emails INT := 0;
BEGIN
  SELECT COUNT(*) INTO v_dup_active_emails
  FROM (
    SELECT LOWER(TRIM(email))
    FROM public.user_profiles
    WHERE is_active = TRUE
    GROUP BY LOWER(TRIM(email))
    HAVING COUNT(*) > 1
  ) t;

  IF v_dup_active_emails = 0 THEN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_user_profiles_single_active_email
      ON public.user_profiles (LOWER(TRIM(email)))
      WHERE is_active = TRUE;
  END IF;
END $$;

-- Guarded FK from user_profiles(auth_user_id) -> auth.users(id) using NOT VALID so
-- legacy/pre-existing rows are preserved while all new/updated links are strictly checked
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_user_profiles_auth_user_id'
      AND conrelid = 'public.user_profiles'::regclass
  ) THEN
    ALTER TABLE public.user_profiles
      ADD CONSTRAINT fk_user_profiles_auth_user_id
      FOREIGN KEY (auth_user_id) REFERENCES auth.users(id)
      ON DELETE SET NULL
      NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.user_profiles up
    LEFT JOIN auth.users au ON au.id = up.auth_user_id
    WHERE up.auth_user_id IS NOT NULL AND au.id IS NULL
  ) THEN
    ALTER TABLE public.user_profiles
      VALIDATE CONSTRAINT fk_user_profiles_auth_user_id;
  END IF;
END $$;

-- Guarded FK ensuring any assigned branch_id belongs to the user's organization_id
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_user_profiles_org_branch'
      AND conrelid = 'public.user_profiles'::regclass
  ) THEN
    ALTER TABLE public.user_profiles
      ADD CONSTRAINT fk_user_profiles_org_branch
      FOREIGN KEY (organization_id, branch_id)
      REFERENCES public.stores (organization_id, id)
      MATCH SIMPLE
      ON UPDATE CASCADE
      ON DELETE RESTRICT
      NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.user_profiles up
    LEFT JOIN public.stores s
      ON s.organization_id = up.organization_id AND s.id = up.branch_id
    WHERE up.branch_id IS NOT NULL AND s.id IS NULL
  ) THEN
    ALTER TABLE public.user_profiles
      VALIDATE CONSTRAINT fk_user_profiles_org_branch;
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 3. LOCK DOWN _internal_auth_link_tokens WITH RLS ENABLED
-- ------------------------------------------------------------------------------
ALTER TABLE public._internal_auth_link_tokens ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public._internal_auth_link_tokens FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public._internal_auth_link_tokens TO postgres, service_role;

DROP POLICY IF EXISTS "Internal Auth Link Tokens Service Role Only" ON public._internal_auth_link_tokens;
CREATE POLICY "Internal Auth Link Tokens Service Role Only" ON public._internal_auth_link_tokens
  FOR ALL TO service_role
  USING (public.is_trusted_service_role())
  WITH CHECK (public.is_trusted_service_role());

-- ------------------------------------------------------------------------------
-- 4. PRESERVE & HARDEN RBAC PERMISSION MATRIX (ALL 6 ROLES INCL. PURCHASE_OFFICER)
-- ------------------------------------------------------------------------------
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

-- ------------------------------------------------------------------------------
-- 5. HARDENED PROFILE RESOLUTION & LINKING RPC (DIAGNOSTIC + TENANT VALIDATION)
-- ------------------------------------------------------------------------------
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

        -- Validate organization exists & is active
        SELECT id, name, is_active INTO v_org
        FROM public.organizations
        WHERE id = v_profile.organization_id
        LIMIT 1;

        IF v_org.id IS NULL OR v_org.is_active = FALSE THEN
            RETURN jsonb_build_object('status', 'ORG_INACTIVE_OR_MISSING');
        END IF;

        -- Validate assigned branch belongs to organization & is active (if assigned)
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

    -- 2. Verified email fallback ONLY when invited user confirmed & email is verified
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

    SELECT * INTO v_profile
    FROM public.user_profiles
    WHERE LOWER(TRIM(email)) = v_auth_email
      AND is_active = TRUE
    LIMIT 1;

    IF v_profile.auth_user_id IS NOT NULL AND v_profile.auth_user_id <> v_auth_uid THEN
        RETURN jsonb_build_object('status', 'CONFLICT_CLAIMED');
    END IF;

    -- Validate organization & branch BEFORE issuing atomic link token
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

REVOKE ALL ON FUNCTION public.resolve_and_link_user_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_and_link_user_profile() TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6. HARDENED TRIGGER: PREVENT ESCALATION, CROSS-ORG BRANCHES & INACTIVE TENANTS
-- ------------------------------------------------------------------------------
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
    IF v_is_service OR session_user IN ('postgres', 'supabase_admin') THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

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
            RAISE EXCEPTION 'Direct modification of auth_user_id is prohibited. Profiles must be linked via verified resolve_and_link_user_profile().'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    IF v_actor_auth IS NULL THEN
        RAISE EXCEPTION 'Authentication required for user profile operations.' USING ERRCODE = '42501';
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

    -- UPDATE checks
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
            RAISE EXCEPTION 'Organization Admins cannot modify auth_user_id mappings directly. Use atomic profile linking.' USING ERRCODE = '42501';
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

-- ------------------------------------------------------------------------------
-- 7. HARDEN register_business_tenant_atomic AGAINST EMAIL CLAIM HIJACKING
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_business_tenant_atomic(
    p_org_id VARCHAR,
    p_org_name VARCHAR,
    p_legal_name VARCHAR,
    p_trade_name VARCHAR,
    p_gstin VARCHAR,
    p_pan VARCHAR,
    p_state VARCHAR,
    p_state_code VARCHAR,
    p_auth_user_id UUID,
    p_user_email VARCHAR,
    p_user_name VARCHAR,
    p_user_phone VARCHAR,
    p_initial_plan_id VARCHAR DEFAULT 'plan_growth_monthly'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_auth_id UUID;
    v_is_service_role BOOLEAN;
    v_existing_profile RECORD;
    v_existing_org_code VARCHAR(32);
    v_existing_org_slug VARCHAR(64);
    v_org_code VARCHAR(32);
    v_base_slug VARCHAR(64);
    v_org_slug VARCHAR(64);
    v_slug_suffix INT := 1;
    v_reserved TEXT[] := ARRAY[
      'www', 'app', 'api', 'admin', 'auth', 'support', 'help', 'mail',
      'billing', 'status', 'root', 'system', 'static', 'assets', 'cdn', 'staging', 'dev'
    ];
    v_user_code VARCHAR(6);
    v_profile_id VARCHAR(64);
    v_branch_id VARCHAR(64);
    v_plan_exists VARCHAR(64);
    v_clean_gstin VARCHAR(15);
    v_clean_pan VARCHAR(10);
    i INT := 0;
BEGIN
    v_caller_auth_id := auth.uid();
    v_is_service_role := public.is_trusted_service_role();

    IF v_caller_auth_id IS NOT NULL THEN
        p_auth_user_id := v_caller_auth_id;
    ELSIF NOT v_is_service_role THEN
        RAISE EXCEPTION 'Authentication required: valid user session required for business registration';
    END IF;

    IF p_auth_user_id IS NULL THEN
        RAISE EXCEPTION 'A valid authenticated user ID must be provided';
    END IF;

    v_clean_gstin := NULLIF(TRIM(p_gstin), '');
    IF v_clean_gstin IN ('OPTIONAL', 'NONE', 'UNREGISTERED', 'NULL') THEN
        v_clean_gstin := NULL;
    END IF;

    v_clean_pan := NULLIF(TRIM(p_pan), '');
    IF v_clean_pan IN ('OPTIONAL', 'NONE', 'UNREGISTERED', 'NULL') THEN
        v_clean_pan := NULL;
    END IF;

    -- First check strict auth_user_id binding
    SELECT id, organization_id, branch_id, user_code, is_active, auth_user_id
    INTO v_existing_profile
    FROM public.user_profiles
    WHERE auth_user_id = p_auth_user_id
    LIMIT 1;

    IF v_existing_profile.id IS NOT NULL THEN
        IF v_existing_profile.is_active = FALSE THEN
            RAISE EXCEPTION 'Access Denied: Your business profile is currently deactivated.' USING ERRCODE = '42501';
        END IF;

        SELECT organization_code, organization_slug INTO v_existing_org_code, v_existing_org_slug
        FROM public.organizations
        WHERE id = v_existing_profile.organization_id;

        RETURN jsonb_build_object(
            'success', TRUE,
            'isExisting', TRUE,
            'organizationId', v_existing_profile.organization_id,
            'organizationCode', v_existing_org_code,
            'organizationSlug', v_existing_org_slug,
            'branchId', v_existing_profile.branch_id,
            'profileId', v_existing_profile.id,
            'userId', v_existing_profile.id,
            'userCode', v_existing_profile.user_code,
            'message', 'User is already associated with an active organization'
        );
    END IF;

    -- Refuse to hijack an email already owned by a different auth_user_id or inactive record
    IF EXISTS (
        SELECT 1 FROM public.user_profiles
        WHERE LOWER(TRIM(email)) = LOWER(TRIM(p_user_email))
          AND (
            (auth_user_id IS NOT NULL AND auth_user_id <> p_auth_user_id)
            OR is_active = FALSE
          )
    ) THEN
        RAISE EXCEPTION 'Conflict: A profile for % already exists with another identity or deactivated status.', p_user_email
            USING ERRCODE = '23505';
    END IF;

    -- Validate active plan
    SELECT id INTO v_plan_exists FROM public.subscription_plans WHERE id = p_initial_plan_id AND is_active = TRUE;
    IF v_plan_exists IS NULL THEN
        SELECT id INTO v_plan_exists FROM public.subscription_plans WHERE id = 'plan_growth_monthly' AND is_active = TRUE;
        IF v_plan_exists IS NULL THEN
            RAISE EXCEPTION 'No active subscription plan available for tenant onboarding.' USING ERRCODE = '22023';
        END IF;
        p_initial_plan_id := v_plan_exists;
    END IF;

    i := 0;
    LOOP
        v_org_code := UPPER(SUBSTRING(md5(random()::text || clock_timestamp()::text) FROM 1 FOR 10));
        EXIT WHEN NOT EXISTS (SELECT 1 FROM public.organizations WHERE organization_code = v_org_code);
        i := i + 1;
        IF i > 100 THEN
            v_org_code := 'ORG' || TO_CHAR(EXTRACT(EPOCH FROM NOW()) * 1000, 'FM9999999999');
            EXIT;
        END IF;
    END LOOP;

    v_base_slug := LOWER(REGEXP_REPLACE(COALESCE(NULLIF(TRIM(p_org_name), ''), p_org_id), '[^a-zA-Z0-9]+', '-', 'g'));
    v_base_slug := TRIM(BOTH '-' FROM v_base_slug);
    IF v_base_slug = '' THEN
        v_base_slug := 'tenant';
    END IF;
    v_base_slug := SUBSTRING(v_base_slug FROM 1 FOR 48);
    IF v_base_slug = ANY(v_reserved) THEN
        v_base_slug := v_base_slug || '-org';
    END IF;

    v_org_slug := v_base_slug;
    v_slug_suffix := 1;
    WHILE EXISTS (SELECT 1 FROM public.organizations WHERE LOWER(organization_slug) = v_org_slug) LOOP
        v_slug_suffix := v_slug_suffix + 1;
        v_org_slug := SUBSTRING(v_base_slug FROM 1 FOR 42) || '-' || v_slug_suffix::TEXT;
    END LOOP;

    INSERT INTO public.organizations (
        id, name, legal_name, trade_name, gstin, pan, state, state_code,
        currency, fiscal_year_start, subscription_plan_id, organization_code,
        organization_slug, is_active, created_at, updated_at
    ) VALUES (
        p_org_id,
        p_org_name,
        COALESCE(NULLIF(TRIM(p_legal_name), ''), p_org_name),
        COALESCE(NULLIF(TRIM(p_trade_name), ''), p_org_name),
        v_clean_gstin,
        v_clean_pan,
        p_state,
        p_state_code,
        'INR',
        '04-01',
        p_initial_plan_id,
        v_org_code,
        v_org_slug,
        TRUE,
        NOW(),
        NOW()
    );

    v_branch_id := 'br_' || SUBSTRING(p_org_id FROM 1 FOR 16) || '_main';
    INSERT INTO public.stores (
        id, organization_id, code, name, city, state, address, phone, gstin,
        is_active, is_headquarters, max_terminals, created_at, updated_at
    ) VALUES (
        v_branch_id, p_org_id, 'MAIN-01', p_org_name || ' Main Store',
        p_state, p_state, 'Primary Registered Commercial Address', p_user_phone,
        v_clean_gstin, TRUE, TRUE, 1, NOW(), NOW()
    ) ON CONFLICT (id) DO NOTHING;

    i := 0;
    LOOP
        v_user_code := LPAD(FLOOR(RANDOM() * 1000000)::TEXT, 6, '0');
        EXIT WHEN NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE user_code = v_user_code);
        i := i + 1;
        IF i > 100 THEN
            v_user_code := LPAD((ABS(HASHTEXT(random()::text || clock_timestamp()::text)) % 1000000)::TEXT, 6, '0');
            EXIT;
        END IF;
    END LOOP;

    v_profile_id := 'usr_' || SUBSTRING(p_auth_user_id::text FROM 1 FOR 8) || '_' || FLOOR(RANDOM() * 9000 + 1000)::text;

    INSERT INTO public.user_profiles (
        id, auth_user_id, organization_id, branch_id, email, name, phone, role,
        is_active, user_code, permissions, created_at, updated_at
    ) VALUES (
        v_profile_id,
        p_auth_user_id,
        p_org_id,
        v_branch_id,
        LOWER(TRIM(p_user_email)),
        p_user_name,
        p_user_phone,
        'ORG_ADMIN',
        TRUE,
        v_user_code,
        ARRAY[
            'POS_USE', 'PRODUCT_VIEW', 'PRODUCT_CREATE', 'PRODUCT_EDIT', 'PRODUCT_COST_VIEW',
            'INVENTORY_ADJUST', 'CUSTOMER_VIEW', 'CUSTOMER_EDIT', 'SALES_VIEW', 'INVOICE_CREATE',
            'REFUND_CREATE', 'REFUND_APPROVE', 'REPORT_VIEW', 'REPORT_EXPORT', 'BUSINESS_SETTINGS',
            'STAFF_MANAGE', 'BRANCH_MANAGE', 'SUBSCRIPTION_MANAGE',
            'SUPPLIER_VIEW', 'SUPPLIER_EDIT', 'QUOTES_VIEW', 'INVOICE_VIEW', 'DELIVERY_MANAGE'
        ]::TEXT[],
        NOW(),
        NOW()
    );

    INSERT INTO public.business_subscriptions (
        id, organization_id, plan_id, status, billing_interval,
        current_period_start, current_period_end, created_at, updated_at
    ) VALUES (
        'sub_' || p_org_id,
        p_org_id,
        p_initial_plan_id,
        'TRIALING',
        'MONTHLY',
        NOW(),
        NOW() + INTERVAL '30 days',
        NOW(),
        NOW()
    ) ON CONFLICT (organization_id) DO NOTHING;

    RETURN jsonb_build_object(
        'success', TRUE,
        'organizationId', p_org_id,
        'organizationCode', v_org_code,
        'organizationSlug', v_org_slug,
        'branchId', v_branch_id,
        'profileId', v_profile_id,
        'userId', v_profile_id,
        'userCode', v_user_code,
        'subscriptionStatus', 'TRIALING',
        'trialEndsAt', (NOW() + INTERVAL '30 days')::text
    );
END;
$$;

REVOKE ALL ON FUNCTION public.register_business_tenant_atomic(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, UUID, VARCHAR, VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_business_tenant_atomic(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, UUID, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 8. SUBSCRIPTION ENTITLEMENT & PLAN RESOURCE LIMIT ENFORCEMENT
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.has_active_subscription(p_org_id TEXT DEFAULT NULL)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_target_org TEXT;
BEGIN
  IF public.is_trusted_service_role() THEN
    v_target_org := COALESCE(NULLIF(TRIM(p_org_id), ''), public.current_user_org_id());
  ELSE
    v_target_org := public.current_user_org_id();
  END IF;

  IF v_target_org IS NULL OR TRIM(v_target_org) = '' THEN
    RETURN FALSE;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.business_subscriptions bs
    JOIN public.organizations o ON o.id = bs.organization_id
    JOIN public.subscription_plans sp ON sp.id = bs.plan_id
    WHERE bs.organization_id = v_target_org
      AND o.is_active = TRUE
      AND sp.is_active = TRUE
      AND UPPER(COALESCE(bs.status, '')) IN ('ACTIVE', 'TRIALING', 'CANCELLED', 'CANCELED')
      AND bs.current_period_start IS NOT NULL
      AND bs.current_period_end IS NOT NULL
      AND bs.current_period_start <= NOW()
      AND NOW() < bs.current_period_end
  );
END;
$$;

REVOKE ALL ON FUNCTION public.has_active_subscription(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_active_subscription(TEXT) TO authenticated, service_role;

-- Keep get_my_subscription_status() return type intact while scoping search_path cleanly
CREATE OR REPLACE FUNCTION public.get_my_subscription_status()
RETURNS TABLE (
  id VARCHAR(64),
  organization_id VARCHAR(64),
  plan_id VARCHAR(64),
  status VARCHAR(32),
  billing_interval VARCHAR(20),
  current_period_start TIMESTAMPTZ,
  current_period_end TIMESTAMPTZ,
  cancel_at_period_end BOOLEAN,
  canceled_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    bs.id,
    bs.organization_id,
    bs.plan_id,
    bs.status,
    bs.billing_interval,
    bs.current_period_start,
    bs.current_period_end,
    bs.cancel_at_period_end,
    bs.canceled_at,
    bs.updated_at
  FROM public.business_subscriptions bs
  WHERE bs.organization_id = public.current_user_org_id()
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_my_subscription_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_subscription_status() TO authenticated, service_role;

-- Extended RPC returning subscription + subscription_plans limits + org active status
CREATE OR REPLACE FUNCTION public.get_my_subscription_entitlement()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'organization_id', o.id,
    'organization_is_active', o.is_active,
    'subscription', CASE WHEN bs.id IS NOT NULL THEN jsonb_build_object(
      'id', bs.id,
      'organization_id', bs.organization_id,
      'plan_id', bs.plan_id,
      'status', bs.status,
      'billing_interval', bs.billing_interval,
      'current_period_start', bs.current_period_start,
      'current_period_end', bs.current_period_end,
      'cancel_at_period_end', bs.cancel_at_period_end,
      'canceled_at', bs.canceled_at,
      'updated_at', bs.updated_at
    ) ELSE NULL END,
    'plan', CASE WHEN sp.id IS NOT NULL THEN jsonb_build_object(
      'id', sp.id,
      'name', sp.name,
      'tier', sp.tier,
      'is_active', sp.is_active,
      'max_branches', sp.max_branches,
      'max_users', sp.max_users,
      'max_terminals', sp.max_terminals
    ) ELSE NULL END
  )
  FROM public.organizations o
  LEFT JOIN public.business_subscriptions bs ON bs.organization_id = o.id
  LEFT JOIN public.subscription_plans sp ON sp.id = bs.plan_id
  WHERE o.id = public.current_user_org_id()
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_my_subscription_entitlement() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_subscription_entitlement() TO authenticated, service_role;

-- Database-level plan quota enforcement triggers on public.stores and public.user_profiles
CREATE OR REPLACE FUNCTION public.enforce_store_plan_limits()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_max_branches INT;
  v_max_terminals INT;
  v_other_branches INT;
  v_other_terminals INT;
  v_new_terminals INT;
BEGIN
  IF session_user IN ('postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF NEW.is_active = FALSE THEN
    RETURN NEW;
  END IF;

  SELECT sp.max_branches, sp.max_terminals
    INTO v_max_branches, v_max_terminals
  FROM public.business_subscriptions bs
  JOIN public.subscription_plans sp ON sp.id = bs.plan_id
  WHERE bs.organization_id = NEW.organization_id
    AND sp.is_active = TRUE
  LIMIT 1;

  IF v_max_branches IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT
      COUNT(*),
      COALESCE(SUM(GREATEST(COALESCE(max_terminals, 1), 1)), 0)
    INTO v_other_branches, v_other_terminals
  FROM public.stores
  WHERE organization_id = NEW.organization_id
    AND is_active = TRUE
    AND (TG_OP = 'INSERT' OR id <> OLD.id);

  IF (v_other_branches + 1) > v_max_branches THEN
    RAISE EXCEPTION 'Subscription limit exceeded: plan allows at most % active branch(es).', v_max_branches
      USING ERRCODE = '42501';
  END IF;

  v_new_terminals := GREATEST(COALESCE(NEW.max_terminals, 1), 1);
  IF (v_other_terminals + v_new_terminals) > v_max_terminals THEN
    RAISE EXCEPTION 'Subscription limit exceeded: plan allows at most % total POS terminal(s).', v_max_terminals
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_store_plan_limits ON public.stores;
CREATE TRIGGER trg_enforce_store_plan_limits
  BEFORE INSERT OR UPDATE ON public.stores
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_store_plan_limits();

CREATE OR REPLACE FUNCTION public.enforce_user_profile_plan_limits()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_max_users INT;
  v_other_active_users INT;
BEGIN
  IF session_user IN ('postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF NEW.is_active = FALSE THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.is_active = TRUE AND NEW.organization_id = OLD.organization_id THEN
    RETURN NEW;
  END IF;

  SELECT sp.max_users INTO v_max_users
  FROM public.business_subscriptions bs
  JOIN public.subscription_plans sp ON sp.id = bs.plan_id
  WHERE bs.organization_id = NEW.organization_id
    AND sp.is_active = TRUE
  LIMIT 1;

  IF v_max_users IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT COUNT(*) INTO v_other_active_users
  FROM public.user_profiles
  WHERE organization_id = NEW.organization_id
    AND is_active = TRUE
    AND (TG_OP = 'INSERT' OR id <> OLD.id);

  IF (v_other_active_users + 1) > v_max_users THEN
    RAISE EXCEPTION 'User Limit Exceeded: subscription plan limits active staff users to %.', v_max_users
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_user_profile_plan_limits ON public.user_profiles;
CREATE TRIGGER trg_enforce_user_profile_plan_limits
  BEFORE INSERT OR UPDATE ON public.user_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_user_profile_plan_limits();

-- ------------------------------------------------------------------------------
-- 9. COMPREHENSIVE PUBLIC-SCHEMA RLS VERIFICATION & LEAST-PRIVILEGE ENFORCEMENT
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl RECORD;
  v_unprotected_policy_tables INT := 0;
BEGIN
  -- Enable RLS unconditionally on every base table in public schema
  FOR v_tbl IN
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', v_tbl.tablename);
  END LOOP;

  -- Confirm zero public tables lack at least one RLS policy
  SELECT COUNT(*) INTO v_unprotected_policy_tables
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_policies p ON p.schemaname = 'public' AND p.tablename = c.relname
  WHERE n.nspname = 'public'
    AND c.relkind = 'r'
    AND p.policyname IS NULL;

  IF v_unprotected_policy_tables > 0 THEN
    RAISE WARNING 'RLS audit notice: % public table(s) have RLS enabled without explicit policies (default-deny active).', v_unprotected_policy_tables;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- ==============================================================================
-- ROLLBACK GUIDANCE (Non-Destructive Manual Reversal Steps)
-- ------------------------------------------------------------------------------
-- 1. Drop quota enforcement triggers if rollback of DB-level quota checks needed:
--      DROP TRIGGER IF EXISTS trg_enforce_store_plan_limits ON public.stores;
--      DROP TRIGGER IF EXISTS trg_enforce_user_profile_plan_limits ON public.user_profiles;
--      DROP FUNCTION IF EXISTS public.enforce_store_plan_limits();
--      DROP FUNCTION IF EXISTS public.enforce_user_profile_plan_limits();
-- 2. Drop new extended RPC if reverting client contract:
--      DROP FUNCTION IF EXISTS public.get_my_subscription_entitlement();
-- 3. Drop NOT VALID / validated foreign keys & unique index only if needed:
--      ALTER TABLE public.user_profiles DROP CONSTRAINT IF EXISTS fk_user_profiles_org_branch;
--      ALTER TABLE public.user_profiles DROP CONSTRAINT IF EXISTS fk_user_profiles_auth_user_id;
--      DROP INDEX IF EXISTS public.idx_user_profiles_single_active_email;
--      DROP INDEX IF EXISTS public.idx_stores_org_id_id;
-- 4. Re-apply previous definitions of resolve_and_link_user_profile(),
--    has_active_subscription(), guard_user_profile_privilege_escalation(), and
--    register_business_tenant_atomic() from 20261206000002 / 20261204000000 / 20261202000000.
-- ==============================================================================
