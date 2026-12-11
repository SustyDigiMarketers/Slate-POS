/**
 * SLATE POS — Mandatory Security Remediation & Database Integrity Migration
 * Migration: 20261206000001_security_remediation_user_profiles.sql
 * 
 * Reconciled against live schema:
 * - Preserves user_role return type for current_user_role().
 * - Removes id = auth.uid()::text fallbacks; resolves strictly by verified auth_user_id.
 * - Adds partial unique index for exactly one active profile per auth_user_id.
 * - Drops 'User Profiles Admin Update Policy' and establishes strict RBAC RLS policies.
 * - Enforces anti-privilege escalation triggers on both INSERT and UPDATE.
 */

BEGIN;

-- 1. Database-Controlled Internal Profile Linking Token Table (Inaccessible to clients)
CREATE TABLE IF NOT EXISTS public._internal_auth_link_tokens (
    profile_id TEXT PRIMARY KEY,
    auth_uid UUID NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
);
REVOKE ALL ON TABLE public._internal_auth_link_tokens FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public._internal_auth_link_tokens TO postgres, service_role;

-- 2. Partial Unique Index enforcing exactly one active profile per auth_user_id
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_profiles_single_active_auth
  ON public.user_profiles (auth_user_id)
  WHERE auth_user_id IS NOT NULL AND is_active = TRUE;

-- 3. Hardened Authoritative Helper Functions (preserving live schema return types, fixed search_path)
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

-- Preserve exact user_role return type matching established schema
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

-- 4. Anti-Privilege Escalation Trigger Function on user_profiles (INSERT & UPDATE)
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
    -- Trusted service role or internal postgres migrations bypass client-side checks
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
            DELETE FROM public._internal_auth_link_tokens WHERE profile_id = OLD.id;
            NEW.updated_at := NOW();
            RETURN NEW;
        ELSE
            RAISE EXCEPTION 'Direct modification of auth_user_id is prohibited. Profiles must be linked via verified resolve_and_link_user_profile().'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    IF v_actor_auth IS NULL THEN
        RAISE EXCEPTION 'Authentication required for user profile modifications.' USING ERRCODE = '42501';
    END IF;

    -- Resolve actor role and org strictly via verified auth_user_id
    SELECT role::text, organization_id::text INTO v_actor_role, v_actor_org
    FROM public.user_profiles
    WHERE auth_user_id = v_actor_auth
      AND is_active = TRUE
    LIMIT 1;

    -- If no actor profile found, deny access
    IF v_actor_role IS NULL THEN
        RAISE EXCEPTION 'Authorized actor profile not found or inactive.' USING ERRCODE = '42501';
    END IF;

    -- INSERT checks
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

    -- UPDATE checks
    -- Cross-tenant write protection
    IF OLD.organization_id::text IS DISTINCT FROM v_actor_org AND v_actor_role <> 'SUPER_ADMIN' THEN
        RAISE EXCEPTION 'Cross-tenant profile modification is strictly prohibited.' USING ERRCODE = '42501';
    END IF;

    -- Rule: Prevent users from changing their own role, org, activation, permissions, branch, or auth mapping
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

    -- Rule: ORG_ADMIN restrictions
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

    -- Rule: Non-admin staff restrictions (NULL-safe check via IS DISTINCT FROM)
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

-- 5. Clean up legacy and conflicting policies on user_profiles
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
            AND (public.current_user_role() = 'SUPER_ADMIN' OR role <> 'SUPER_ADMIN')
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

REVOKE DELETE ON public.user_profiles FROM anon, authenticated;

-- 6. Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';

COMMIT;

