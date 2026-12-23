/**
 * SLATE POS — Symmetrical Reverse (Down) Migration
 * Migration: 20261210000001_database_privileges_and_auth_remediation.down.sql
 *
 * Restores the exact pre-migration database state (as of 20261210000000):
 * 1. Restores 20261202000002 handle_new_auth_user() and AFTER INSERT auth.users trigger.
 * 2. Restores 20261210000000 resolve_and_link_user_profile() & guard_user_profile_privilege_escalation(),
 *    and 20261122000000 current_user_branch_id(). Preserves _internal_auth_link_tokens (introduced in 20261206000002).
 * 3. Restores pre-20261210000001 RLS policies across user_profiles, business_subscriptions,
 *    subscription_invoices, role_navigation_configs, audit_logs, products, product_categories,
 *    product_barcodes, coupons, custom_field_definitions, hardware_printers, time_logs, stores,
 *    and all 12 split accounting tables.
 * 4. Restores pre-20261210000001 function search_path settings and EXECUTE ACLs.
 * 5. Restores pre-20261210000001 table grants and default privileges for postgres and supabase_admin.
 */

BEGIN;

-- =============================================================================
-- STEP 1: RESTORE PREVIOUS AUTH TRIGGER (20261202000002 baseline)
-- =============================================================================

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth') THEN
        DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing_profile_id VARCHAR(64);
  v_active_match_count INT := 0;
BEGIN
  IF NEW.email IS NULL
     OR TRIM(NEW.email) = ''
     OR (NEW.email_confirmed_at IS NULL AND NEW.confirmed_at IS NULL) THEN
    RETURN NEW;
  END IF;

  IF EXISTS (SELECT 1 FROM public.user_profiles WHERE auth_user_id = NEW.id) THEN
    RETURN NEW;
  END IF;

  SELECT COUNT(*) INTO v_active_match_count
  FROM public.user_profiles
  WHERE LOWER(TRIM(email)) = LOWER(TRIM(NEW.email))
    AND is_active = TRUE;

  IF v_active_match_count <> 1 THEN
    RETURN NEW;
  END IF;

  SELECT id INTO v_existing_profile_id
  FROM public.user_profiles
  WHERE LOWER(TRIM(email)) = LOWER(TRIM(NEW.email))
    AND is_active = TRUE
    AND auth_user_id IS NULL
  LIMIT 1;

  IF v_existing_profile_id IS NOT NULL THEN
    UPDATE public.user_profiles
       SET auth_user_id = NEW.id,
           updated_at = NOW()
     WHERE id = v_existing_profile_id
       AND auth_user_id IS NULL
       AND is_active = TRUE
       AND NOT EXISTS (SELECT 1 FROM public.user_profiles other WHERE other.auth_user_id = NEW.id);
  END IF;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth') THEN
        CREATE TRIGGER on_auth_user_created
            AFTER INSERT ON auth.users
            FOR EACH ROW
            EXECUTE FUNCTION public.handle_new_auth_user();
    END IF;
END $$;

-- =============================================================================
-- STEP 2: RESTORE 20261210000000 / 20261122000000 HELPER, TRIGGER & LINKING FUNCTIONS
-- =============================================================================

CREATE OR REPLACE FUNCTION public.current_user_branch_id()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT branch_id::text
  FROM public.user_profiles
  WHERE auth_user_id = auth.uid()
    AND is_active = TRUE
  LIMIT 1;
$$;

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

-- =============================================================================
-- STEP 3: RESTORE PRE-20261210000001 RLS POLICIES
-- =============================================================================

-- 3.0 user_profiles Insert Policy (20261206000002 / 20261210000000 exact predicate order)
DROP POLICY IF EXISTS "User Profiles Insert Policy" ON public.user_profiles;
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

-- 3.1 business_subscriptions & subscription_invoices
DROP POLICY IF EXISTS "business_subscriptions_select_tenant" ON public.business_subscriptions;
DROP POLICY IF EXISTS "subscription_invoices_select_tenant" ON public.subscription_invoices;
DROP POLICY IF EXISTS tenant_isolation_org_subscriptions ON public.business_subscriptions;
DROP POLICY IF EXISTS business_subscriptions_update_policy ON public.business_subscriptions;
DROP POLICY IF EXISTS subscription_invoices_select_policy ON public.subscription_invoices;

CREATE POLICY tenant_isolation_org_subscriptions ON public.business_subscriptions
    FOR SELECT TO authenticated
    USING (
        organization_id = public.current_user_org_id()
        AND public.has_permission('SUBSCRIPTIONS_VIEW')
    );

CREATE POLICY business_subscriptions_update_policy ON public.business_subscriptions
    FOR UPDATE TO authenticated
    USING (
        organization_id = public.current_user_org_id()
        AND public.has_permission('SUBSCRIPTIONS_MANAGE')
    )
    WITH CHECK (
        organization_id = public.current_user_org_id()
        AND public.has_permission('SUBSCRIPTIONS_MANAGE')
    );

CREATE POLICY subscription_invoices_select_policy ON public.subscription_invoices
    FOR SELECT TO authenticated
    USING (
        organization_id = public.current_user_org_id()
        AND public.has_permission('SUBSCRIPTIONS_VIEW')
    );

-- 3.2 role_navigation_configs (exact 20261122000000 baseline)
DROP POLICY IF EXISTS "Role Nav Select Policy" ON public.role_navigation_configs;
DROP POLICY IF EXISTS "Role Nav Insert Policy" ON public.role_navigation_configs;
DROP POLICY IF EXISTS "Role Nav Update Policy" ON public.role_navigation_configs;
DROP POLICY IF EXISTS "Role Nav Delete Policy" ON public.role_navigation_configs;

CREATE POLICY "Role Nav Select Policy" ON public.role_navigation_configs
    FOR SELECT TO authenticated
    USING (organization_id = public.current_user_org_id());

CREATE POLICY "Role Nav Insert Policy" ON public.role_navigation_configs
    FOR INSERT TO authenticated
    WITH CHECK (
        organization_id = public.current_user_org_id()
        AND public.has_permission('ROLES_MANAGE')
        AND (public.current_user_role() = 'SUPER_ADMIN' OR role <> 'SUPER_ADMIN')
    );

CREATE POLICY "Role Nav Update Policy" ON public.role_navigation_configs
    FOR UPDATE TO authenticated
    USING (
        organization_id = public.current_user_org_id()
        AND public.has_permission('ROLES_MANAGE')
        AND (public.current_user_role() = 'SUPER_ADMIN' OR role <> 'SUPER_ADMIN')
    )
    WITH CHECK (
        organization_id = public.current_user_org_id()
        AND public.has_permission('ROLES_MANAGE')
        AND (public.current_user_role() = 'SUPER_ADMIN' OR role <> 'SUPER_ADMIN')
    );

CREATE POLICY "Role Nav Delete Policy" ON public.role_navigation_configs
    FOR DELETE TO authenticated
    USING (
        organization_id = public.current_user_org_id()
        AND public.has_permission('ROLES_MANAGE')
        AND (public.current_user_role() = 'SUPER_ADMIN' OR role <> 'SUPER_ADMIN')
    );

-- 3.3 audit_logs (exact 20261206000003 baseline)
DROP POLICY IF EXISTS "Audit Logs Select Policy" ON public.audit_logs;
DROP POLICY IF EXISTS "Audit Logs Service Role Insert Policy" ON public.audit_logs;

CREATE POLICY "Audit Logs Select Policy" ON public.audit_logs
    FOR SELECT TO authenticated
    USING (
        organization_id = public.current_user_org_id()
        AND (
            public.has_permission('AUDIT_VIEW')
            OR public.current_user_role() IN ('SUPER_ADMIN', 'ORG_ADMIN')
        )
    );

CREATE POLICY "Audit Logs Service Role Insert Policy" ON public.audit_logs
    FOR INSERT TO service_role
    WITH CHECK (public.is_trusted_service_role());

-- 3.4 products, product_categories, product_barcodes, coupons
DROP POLICY IF EXISTS "Products Select Policy" ON public.products;
DROP POLICY IF EXISTS "Products Insert Policy" ON public.products;
DROP POLICY IF EXISTS "Products Update Policy" ON public.products;
DROP POLICY IF EXISTS "Products Delete Policy" ON public.products;

CREATE POLICY "Products Select Policy" ON public.products
    FOR SELECT TO authenticated
    USING (organization_id = public.current_user_org_id() AND public.has_permission('PRODUCTS_VIEW'));

CREATE POLICY "Products Insert Policy" ON public.products
    FOR INSERT TO authenticated
    WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('PRODUCTS_CREATE'));

CREATE POLICY "Products Update Policy" ON public.products
    FOR UPDATE TO authenticated
    USING (
        organization_id = public.current_user_org_id()
        AND (public.has_permission('PRODUCTS_EDIT') OR public.has_permission('INVENTORY_ADJUST'))
    )
    WITH CHECK (
        organization_id = public.current_user_org_id()
        AND (public.has_permission('PRODUCTS_EDIT') OR public.has_permission('INVENTORY_ADJUST'))
    );

CREATE POLICY "Products Delete Policy" ON public.products
    FOR DELETE TO authenticated
    USING (
        organization_id = public.current_user_org_id()
        AND public.has_permission('PRODUCTS_EDIT')
        AND public.current_user_role() IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER')
    );

DROP POLICY IF EXISTS "Product Categories Select Policy" ON public.product_categories;
DROP POLICY IF EXISTS "Product Categories Insert Policy" ON public.product_categories;
DROP POLICY IF EXISTS "Product Categories Update Policy" ON public.product_categories;
DROP POLICY IF EXISTS "Product Categories Delete Policy" ON public.product_categories;
DROP POLICY IF EXISTS "Product Categories Manage Policy" ON public.product_categories;

CREATE POLICY "Product Categories Select Policy" ON public.product_categories
    FOR SELECT TO authenticated
    USING (organization_id = public.current_user_org_id() AND public.has_permission('PRODUCTS_VIEW'));

CREATE POLICY "Product Categories Manage Policy" ON public.product_categories
    FOR ALL TO authenticated
    USING (
        organization_id = public.current_user_org_id()
        AND (public.has_permission('PRODUCTS_CREATE') OR public.has_permission('PRODUCTS_EDIT'))
    )
    WITH CHECK (
        organization_id = public.current_user_org_id()
        AND (public.has_permission('PRODUCTS_CREATE') OR public.has_permission('PRODUCTS_EDIT'))
    );

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'product_barcodes') THEN
        DROP POLICY IF EXISTS "Product Barcodes Select Policy" ON public.product_barcodes;
        DROP POLICY IF EXISTS "Product Barcodes Insert Policy" ON public.product_barcodes;
        DROP POLICY IF EXISTS "Product Barcodes Update Policy" ON public.product_barcodes;
        DROP POLICY IF EXISTS "Product Barcodes Delete Policy" ON public.product_barcodes;
        DROP POLICY IF EXISTS "Product Barcodes Manage Policy" ON public.product_barcodes;

        CREATE POLICY "Product Barcodes Select Policy" ON public.product_barcodes
            FOR SELECT TO authenticated
            USING (organization_id::text = public.current_user_org_id());

        CREATE POLICY "Product Barcodes Manage Policy" ON public.product_barcodes
            FOR ALL TO authenticated
            USING (
                organization_id::text = public.current_user_org_id()
                AND (public.has_permission('PRODUCTS_CREATE') OR public.has_permission('PRODUCTS_EDIT'))
            )
            WITH CHECK (
                organization_id::text = public.current_user_org_id()
                AND (public.has_permission('PRODUCTS_CREATE') OR public.has_permission('PRODUCTS_EDIT'))
            );
    END IF;
END $$;

DROP POLICY IF EXISTS "Coupons Select Policy" ON public.coupons;
DROP POLICY IF EXISTS "Coupons Insert Policy" ON public.coupons;
DROP POLICY IF EXISTS "Coupons Update Policy" ON public.coupons;
DROP POLICY IF EXISTS "Coupons Delete Policy" ON public.coupons;
DROP POLICY IF EXISTS "Coupons Manage Policy" ON public.coupons;

CREATE POLICY "Coupons Select Policy" ON public.coupons
    FOR SELECT TO authenticated
    USING (
        organization_id = public.current_user_org_id()
        AND (public.has_permission('POS_USE') OR public.has_permission('SALES_VIEW'))
    );

CREATE POLICY "Coupons Manage Policy" ON public.coupons
    FOR ALL TO authenticated
    USING (organization_id = public.current_user_org_id() AND public.has_permission('ORG_SETTINGS_MANAGE'))
    WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('ORG_SETTINGS_MANAGE'));

-- 3.5 custom_field_definitions, hardware_printers, time_logs (20261023000000 baseline)
DROP POLICY IF EXISTS "Custom Fields Select Policy" ON public.custom_field_definitions;
DROP POLICY IF EXISTS "Custom Fields Insert Policy" ON public.custom_field_definitions;
DROP POLICY IF EXISTS "Custom Fields Update Policy" ON public.custom_field_definitions;
DROP POLICY IF EXISTS "Custom Fields Delete Policy" ON public.custom_field_definitions;
DROP POLICY IF EXISTS "Custom Fields Access Policy" ON public.custom_field_definitions;

CREATE POLICY "Custom Fields Access Policy" ON public.custom_field_definitions
    FOR ALL
    USING (organization_id::text = public.current_user_org()::text);

DROP POLICY IF EXISTS "Hardware Printers Select Policy" ON public.hardware_printers;
DROP POLICY IF EXISTS "Hardware Printers Insert Policy" ON public.hardware_printers;
DROP POLICY IF EXISTS "Hardware Printers Update Policy" ON public.hardware_printers;
DROP POLICY IF EXISTS "Hardware Printers Access Policy" ON public.hardware_printers;

CREATE POLICY "Hardware Printers Access Policy" ON public.hardware_printers
    FOR ALL
    USING (organization_id::text = public.current_user_org()::text);

DROP POLICY IF EXISTS "Time Logs Select Policy" ON public.time_logs;
DROP POLICY IF EXISTS "Time Logs Insert Policy" ON public.time_logs;
DROP POLICY IF EXISTS "Time Logs Update Policy" ON public.time_logs;
DROP POLICY IF EXISTS "Time Logs Access Policy" ON public.time_logs;

CREATE POLICY "Time Logs Access Policy" ON public.time_logs
    FOR ALL
    USING (organization_id::text = public.current_user_org()::text);

-- 3.6 stores (exact pre-20261210000001 baseline)
DROP POLICY IF EXISTS "Stores Select Policy" ON public.stores;
DROP POLICY IF EXISTS "Stores Insert Policy" ON public.stores;
DROP POLICY IF EXISTS "Stores Update Policy" ON public.stores;

CREATE POLICY "Stores Select Policy" ON public.stores
    FOR SELECT TO authenticated
    USING ((organization_id::text = public.current_user_org()::text) OR public.is_trusted_service_role());

CREATE POLICY "Stores Insert Policy" ON public.stores
    FOR INSERT TO authenticated
    WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('BRANCH_MANAGE'));

CREATE POLICY "Stores Update Policy" ON public.stores
    FOR UPDATE TO authenticated
    USING (organization_id = public.current_user_org_id() AND public.has_permission('BRANCH_MANAGE'))
    WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('BRANCH_MANAGE'));

-- 3.7 12 Accounting Tables (20261122000000 / 20261202000002 baseline)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'chart_of_accounts') THEN
        DROP POLICY IF EXISTS "COA Select Policy" ON public.chart_of_accounts;
        DROP POLICY IF EXISTS "COA Insert Policy" ON public.chart_of_accounts;
        DROP POLICY IF EXISTS "COA Update Policy" ON public.chart_of_accounts;
        CREATE POLICY "Tenant isolation for chart_of_accounts" ON public.chart_of_accounts
            FOR ALL TO authenticated
            USING (
                organization_id = public.current_user_org_id()
                AND (public.has_permission('COA_MANAGE') OR public.has_permission('REPORTS_FINANCIAL_VIEW') OR public.has_permission('BUDGETS_MANAGE'))
            )
            WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('COA_MANAGE'));
    END IF;

    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'accounting_periods') THEN
        DROP POLICY IF EXISTS "Accounting Periods Select Policy" ON public.accounting_periods;
        DROP POLICY IF EXISTS "Accounting Periods Insert Policy" ON public.accounting_periods;
        DROP POLICY IF EXISTS "Accounting Periods Update Policy" ON public.accounting_periods;
        CREATE POLICY "Tenant isolation for accounting_periods" ON public.accounting_periods
            FOR ALL TO authenticated
            USING (
                organization_id = public.current_user_org_id()
                AND (public.has_permission('FISCAL_MANAGE') OR public.has_permission('JOURNAL_MANAGE') OR public.has_permission('REPORTS_FINANCIAL_VIEW'))
            )
            WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('FISCAL_MANAGE'));
    END IF;

    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'journal_entries') THEN
        DROP POLICY IF EXISTS "Journal Entries Select Policy" ON public.journal_entries;
        DROP POLICY IF EXISTS "Journal Entries Insert Policy" ON public.journal_entries;
        DROP POLICY IF EXISTS "Journal Entries Update Policy" ON public.journal_entries;
        CREATE POLICY "Tenant isolation for journal_entries" ON public.journal_entries
            FOR ALL TO authenticated
            USING (
                organization_id = public.current_user_org_id()
                AND (public.has_permission('JOURNAL_MANAGE') OR public.has_permission('TRANSACTIONS_VIEW') OR public.has_permission('REPORTS_FINANCIAL_VIEW'))
            )
            WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('JOURNAL_MANAGE'));
    END IF;

    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'journal_entry_lines') THEN
        DROP POLICY IF EXISTS "Journal Entry Lines Select Policy" ON public.journal_entry_lines;
        DROP POLICY IF EXISTS "Journal Entry Lines Insert Policy" ON public.journal_entry_lines;
        CREATE POLICY "Tenant isolation for journal_entry_lines" ON public.journal_entry_lines
            FOR ALL TO authenticated
            USING (
                organization_id = public.current_user_org_id()
                AND (public.has_permission('JOURNAL_MANAGE') OR public.has_permission('TRANSACTIONS_VIEW') OR public.has_permission('REPORTS_FINANCIAL_VIEW'))
            )
            WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('JOURNAL_MANAGE'));
    END IF;

    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'general_ledger') THEN
        DROP POLICY IF EXISTS "General Ledger Select Policy" ON public.general_ledger;
        DROP POLICY IF EXISTS "General Ledger Service Role Policy" ON public.general_ledger;
        CREATE POLICY "Tenant isolation for general_ledger" ON public.general_ledger
            FOR ALL TO authenticated
            USING (
                organization_id = public.current_user_org_id()
                AND (public.has_permission('REPORTS_FINANCIAL_VIEW') OR public.has_permission('TRANSACTIONS_VIEW') OR public.has_permission('JOURNAL_MANAGE'))
            )
            WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('JOURNAL_MANAGE'));
    END IF;

    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'accounting_posting_records') THEN
        DROP POLICY IF EXISTS "Posting Records Select Policy" ON public.accounting_posting_records;
        DROP POLICY IF EXISTS "Posting Records Service Role Policy" ON public.accounting_posting_records;
        CREATE POLICY "Tenant isolation for accounting_posting_records" ON public.accounting_posting_records
            FOR ALL TO authenticated
            USING (
                organization_id = public.current_user_org_id()
                AND (public.has_permission('JOURNAL_MANAGE') OR public.has_permission('REPORTS_FINANCIAL_VIEW'))
            )
            WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('JOURNAL_MANAGE'));
    END IF;

    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'financial_audit_logs') THEN
        DROP POLICY IF EXISTS "Financial Audit Logs Select Policy" ON public.financial_audit_logs;
        DROP POLICY IF EXISTS "Financial Audit Logs Service Role Policy" ON public.financial_audit_logs;
        CREATE POLICY "Tenant isolation for financial_audit_logs" ON public.financial_audit_logs
            FOR ALL TO authenticated
            USING (
                organization_id = public.current_user_org_id()
                AND (
                    public.has_permission('AUDIT_VIEW')
                    OR public.has_permission('JOURNAL_MANAGE')
                    OR public.has_permission('BANKING_MANAGE')
                    OR public.has_permission('DEBIT_NOTES_MANAGE')
                )
            )
            WITH CHECK (organization_id = public.current_user_org_id());
    END IF;

    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'customer_receipts') THEN
        DROP POLICY IF EXISTS "Customer Receipts Select Policy" ON public.customer_receipts;
        DROP POLICY IF EXISTS "Customer Receipts Insert Policy" ON public.customer_receipts;
        DROP POLICY IF EXISTS "Customer Receipts Update Policy" ON public.customer_receipts;
        CREATE POLICY "Tenant isolation for customer_receipts" ON public.customer_receipts
            FOR ALL TO authenticated
            USING (
                organization_id = public.current_user_org_id()
                AND (public.has_permission('PAYMENTS_VIEW') OR public.has_permission('SALES_VIEW'))
            )
            WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('PAYMENTS_COLLECT'));
    END IF;

    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'bank_accounts') THEN
        DROP POLICY IF EXISTS "Bank Accounts Select Policy" ON public.bank_accounts;
        DROP POLICY IF EXISTS "Bank Accounts Insert Policy" ON public.bank_accounts;
        DROP POLICY IF EXISTS "Bank Accounts Update Policy" ON public.bank_accounts;
        CREATE POLICY "Tenant isolation for bank_accounts" ON public.bank_accounts
            FOR ALL TO authenticated
            USING (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_VIEW'))
            WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_MANAGE'));
    END IF;

    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'bank_transactions') THEN
        DROP POLICY IF EXISTS "Bank Transactions Select Policy" ON public.bank_transactions;
        DROP POLICY IF EXISTS "Bank Transactions Insert Policy" ON public.bank_transactions;
        DROP POLICY IF EXISTS "Bank Transactions Update Policy" ON public.bank_transactions;
        CREATE POLICY "Tenant isolation for bank_transactions" ON public.bank_transactions
            FOR ALL TO authenticated
            USING (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_VIEW'))
            WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_MANAGE'));
    END IF;

    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'bank_reconciliations') THEN
        DROP POLICY IF EXISTS "Bank Reconciliations Select Policy" ON public.bank_reconciliations;
        DROP POLICY IF EXISTS "Bank Reconciliations Insert Policy" ON public.bank_reconciliations;
        DROP POLICY IF EXISTS "Bank Reconciliations Update Policy" ON public.bank_reconciliations;
        CREATE POLICY "Tenant isolation for bank_reconciliations" ON public.bank_reconciliations
            FOR ALL TO authenticated
            USING (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_VIEW'))
            WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_RECONCILE'));
    END IF;

    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'bank_reconciliation_items') THEN
        DROP POLICY IF EXISTS "Bank Reconciliation Items Select Policy" ON public.bank_reconciliation_items;
        DROP POLICY IF EXISTS "Bank Reconciliation Items Insert Policy" ON public.bank_reconciliation_items;
        DROP POLICY IF EXISTS "Bank Reconciliation Items Update Policy" ON public.bank_reconciliation_items;
        CREATE POLICY "Tenant isolation for bank_reconciliation_items" ON public.bank_reconciliation_items
            FOR ALL TO authenticated
            USING (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_VIEW'))
            WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_RECONCILE'));
    END IF;
END $$;

-- =============================================================================
-- STEP 4: RESTORE PRE-20261210000001 FUNCTION search_path & EXECUTE ACLs
-- =============================================================================

ALTER FUNCTION public.bump_version_and_updated_at() RESET search_path;
ALTER FUNCTION public.update_role_nav_timestamp() RESET search_path;
ALTER FUNCTION public.confirm_gateway_payment_atomic(VARCHAR, VARCHAR, VARCHAR) SET search_path = public;
ALTER FUNCTION public.guard_business_subscription_immutable_fields() SET search_path = public;
ALTER FUNCTION public.post_journal_entry_atomic(TEXT, TEXT) SET search_path = public;
ALTER FUNCTION public.process_customer_payment_atomic(JSONB) SET search_path = public;
ALTER FUNCTION public.purge_expired_transient_sync_data(INT) SET search_path = public;
ALTER FUNCTION public.reverse_journal_entry_atomic(TEXT, TEXT, TEXT) SET search_path = public;
ALTER FUNCTION public.seed_default_chart_of_accounts(TEXT) SET search_path = public;

DO $$
DECLARE
    f RECORD;
    v_sig TEXT;
    v_trigger_public_funcs TEXT[] := ARRAY[
        'bump_version_and_updated_at',
        'enforce_store_plan_limits',
        'enforce_user_profile_plan_limits',
        'guard_audit_logs_integrity',
        'guard_business_subscription_immutable_fields',
        'guard_user_profile_privilege_escalation'
    ];
    v_service_only_funcs TEXT[] := ARRAY[
        'confirm_gateway_payment_atomic',
        'consume_security_rate_limit',
        'handle_new_auth_user',
        'process_subscription_webhook_atomic',
        'purge_expired_transient_sync_data',
        'update_role_nav_timestamp'
    ];
    v_auth_and_service_funcs TEXT[] := ARRAY[
        'current_user_branch_id',
        'current_user_org',
        'current_user_org_id',
        'current_user_role',
        'get_financial_summary_aggregates',
        'get_my_subscription_entitlement',
        'get_my_subscription_status',
        'has_active_subscription',
        'has_permission',
        'is_trusted_service_role',
        'post_journal_entry_atomic',
        'process_customer_payment_atomic',
        'process_refund_atomic',
        'process_sale_atomic',
        'register_business_tenant_atomic',
        'resolve_and_link_user_profile',
        'reverse_journal_entry_atomic',
        'seed_default_chart_of_accounts'
    ];
BEGIN
    FOR f IN
        SELECT p.oid, p.proname, pg_get_function_identity_arguments(p.oid) AS args
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
    LOOP
        v_sig := format('public.%I(%s)', f.proname, f.args);
        IF f.proname = ANY(v_trigger_public_funcs) THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO PUBLIC, anon, authenticated, service_role;', v_sig);
        ELSIF f.proname = ANY(v_service_only_funcs) THEN
            EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated;', v_sig);
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role;', v_sig);
        ELSIF f.proname = ANY(v_auth_and_service_funcs) THEN
            EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon;', v_sig);
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role;', v_sig);
        ELSE
            -- e.g. uuid_generate_v4() stub if present in public
            EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon, authenticated, service_role;', v_sig);
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO PUBLIC;', v_sig);
        END IF;
    END LOOP;
END $$;

-- =============================================================================
-- STEP 5: RESTORE PRE-20261210000001 TABLE GRANTS
-- =============================================================================

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public') LOOP
        EXECUTE format('GRANT ALL ON TABLE public.%I TO anon, authenticated, service_role;', r.tablename);
    END LOOP;
END $$;

REVOKE ALL ON TABLE public._internal_auth_link_tokens FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.security_rate_limits FROM PUBLIC, anon, authenticated;
REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLE public.payment_webhook_events FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.subscription_plans FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.subscription_invoices FROM PUBLIC, anon, authenticated;
REVOKE INSERT, DELETE ON TABLE public.business_subscriptions FROM PUBLIC, anon, authenticated;
REVOKE DELETE ON TABLE public.user_profiles FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.audit_logs FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
    t TEXT;
    v_no_upd_del TEXT[] := ARRAY[
        'sales',
        'sale_items',
        'payments',
        'refunds',
        'stock_movements',
        'general_ledger',
        'accounting_posting_records',
        'financial_audit_logs'
    ];
BEGIN
    FOREACH t IN ARRAY v_no_upd_del LOOP
        IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = t) THEN
            EXECUTE format('REVOKE UPDATE, DELETE ON TABLE public.%I FROM PUBLIC, anon, authenticated;', t);
        END IF;
    END LOOP;
END $$;

-- =============================================================================
-- STEP 6: RESTORE PRE-20261210000001 DEFAULT PRIVILEGES
-- =============================================================================

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO PUBLIC, anon, authenticated, service_role;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN
        BEGIN
            EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;';
            EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;';
            EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO PUBLIC, anon, authenticated, service_role;';
        EXCEPTION WHEN insufficient_privilege THEN
            RAISE WARNING 'Skipping ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin rollback due to insufficient_privilege in current session role.';
        END;
    END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
