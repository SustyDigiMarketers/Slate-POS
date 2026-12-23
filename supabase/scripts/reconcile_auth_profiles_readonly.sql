-- ==============================================================================
-- SLATE POS — Read-Only Auth, Profile, Organization, Subscription & RLS Audit
-- File: supabase/scripts/reconcile_auth_profiles_readonly.sql
--
-- SAFETY:
-- - Strictly READ-ONLY (contains ZERO INSERT, UPDATE, DELETE, DROP, or TRUNCATE).
-- - Safe to execute in Supabase SQL Editor or via `psql "$DATABASE_URL"`.
-- - Surfaces exact root causes for "Access Denied: No active business profile"
--   and lists reconciliation candidates without altering production data.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. DUPLICATE auth_user_id MAPPINGS IN public.user_profiles
-- ------------------------------------------------------------------------------
SELECT
    '1_DUPLICATE_AUTH_UID' AS audit_check,
    up.auth_user_id,
    COUNT(*) AS total_profiles,
    COUNT(*) FILTER (WHERE up.is_active = TRUE) AS active_profiles,
    ARRAY_AGG(up.id ORDER BY up.created_at ASC) AS profile_ids,
    ARRAY_AGG(up.email ORDER BY up.created_at ASC) AS emails,
    ARRAY_AGG(up.organization_id ORDER BY up.created_at ASC) AS organization_ids
FROM public.user_profiles up
WHERE up.auth_user_id IS NOT NULL
GROUP BY up.auth_user_id
HAVING COUNT(*) > 1 OR COUNT(*) FILTER (WHERE up.is_active = TRUE) > 1;

-- ------------------------------------------------------------------------------
-- 2. DUPLICATE EMAIL ADDRESSES IN public.user_profiles (CASE-INSENSITIVE)
-- ------------------------------------------------------------------------------
SELECT
    '2_DUPLICATE_EMAIL' AS audit_check,
    LOWER(TRIM(up.email)) AS normalized_email,
    COUNT(*) AS total_profiles,
    COUNT(*) FILTER (WHERE up.is_active = TRUE) AS active_profiles,
    ARRAY_AGG(up.id ORDER BY up.created_at ASC) AS profile_ids,
    ARRAY_AGG(up.organization_id ORDER BY up.created_at ASC) AS organization_ids,
    ARRAY_AGG(up.auth_user_id ORDER BY up.created_at ASC) AS auth_user_ids
FROM public.user_profiles up
GROUP BY LOWER(TRIM(up.email))
HAVING COUNT(*) > 1 OR COUNT(*) FILTER (WHERE up.is_active = TRUE) > 1;

-- ------------------------------------------------------------------------------
-- 3. SUPABASE AUTH USERS WITHOUT ANY MATCHING user_profiles ROW
--    Distinguishes:
--      - INVITATION_PENDING (invited, not yet confirmed)
--      - EMAIL_UNCONFIRMED  (signed up, email not confirmed)
--      - ORPHAN_AUTH_USER   (confirmed user whose profile insert previously failed)
--      - LINKABLE_BY_EMAIL  (unlinked profile exists with same verified email)
-- ------------------------------------------------------------------------------
SELECT
    '3_AUTH_USERS_PROFILE_DIAGNOSTIC' AS audit_check,
    au.id AS auth_user_id,
    au.email AS auth_email,
    au.created_at AS auth_created_at,
    au.invited_at,
    COALESCE(au.email_confirmed_at, au.confirmed_at) AS confirmed_at,
    CASE
        WHEN au.invited_at IS NOT NULL AND au.email_confirmed_at IS NULL AND au.confirmed_at IS NULL
            THEN 'INVITATION_PENDING'
        WHEN au.email_confirmed_at IS NULL AND au.confirmed_at IS NULL
            THEN 'EMAIL_UNCONFIRMED'
        WHEN EXISTS (
            SELECT 1 FROM public.user_profiles p
            WHERE LOWER(TRIM(p.email)) = LOWER(TRIM(au.email))
              AND p.auth_user_id IS NULL
              AND p.is_active = TRUE
        )
            THEN 'UNLINKED_ACTIVE_PROFILE_MATCHING_EMAIL'
        WHEN EXISTS (
            SELECT 1 FROM public.user_profiles p
            WHERE LOWER(TRIM(p.email)) = LOWER(TRIM(au.email))
              AND p.is_active = FALSE
        )
            THEN 'MATCHING_EMAIL_PROFILE_INACTIVE'
        WHEN EXISTS (
            SELECT 1 FROM public.user_profiles p
            WHERE LOWER(TRIM(p.email)) = LOWER(TRIM(au.email))
              AND p.auth_user_id IS NOT NULL
              AND p.auth_user_id <> au.id
        )
            THEN 'EMAIL_CLAIMED_BY_OTHER_AUTH_UID'
        ELSE 'MISSING_PROFILE_OR_FAILED_INSERT'
    END AS diagnostic_reason
FROM auth.users au
WHERE NOT EXISTS (
    SELECT 1
    FROM public.user_profiles up
    WHERE up.auth_user_id = au.id
)
ORDER BY au.created_at DESC;

-- ------------------------------------------------------------------------------
-- 4. PROFILES WITH NULL, ORPHAN, OR MISMATCHED auth_user_id / EMAIL
-- ------------------------------------------------------------------------------
SELECT
    '4_PROFILE_AUTH_LINK_MISMATCH' AS audit_check,
    up.id AS profile_id,
    up.email AS profile_email,
    up.auth_user_id,
    au.email AS auth_email,
    up.organization_id,
    up.branch_id,
    up.role,
    up.is_active,
    CASE
        WHEN up.auth_user_id IS NULL THEN 'UNLINKED_PROFILE (auth_user_id IS NULL)'
        WHEN au.id IS NULL THEN 'ORPHAN_AUTH_UID (auth.users record missing)'
        WHEN LOWER(TRIM(up.email)) <> LOWER(TRIM(au.email)) THEN 'EMAIL_MISMATCH_WITH_AUTH_USER'
        WHEN up.is_active = FALSE THEN 'DEACTIVATED_PROFILE (is_active = FALSE)'
        ELSE 'OK'
    END AS issue_type
FROM public.user_profiles up
LEFT JOIN auth.users au ON au.id = up.auth_user_id
WHERE up.auth_user_id IS NULL
   OR au.id IS NULL
   OR LOWER(TRIM(up.email)) <> LOWER(TRIM(au.email))
   OR up.is_active = FALSE
ORDER BY up.organization_id, up.created_at;

-- ------------------------------------------------------------------------------
-- 5. ORGANIZATION & BRANCH INTEGRITY VIOLATIONS ON user_profiles
-- ------------------------------------------------------------------------------
SELECT
    '5_PROFILE_ORG_BRANCH_INTEGRITY' AS audit_check,
    up.id AS profile_id,
    up.email,
    up.role,
    up.is_active AS profile_active,
    up.organization_id,
    o.is_active AS org_active,
    up.branch_id,
    s.organization_id AS branch_org_id,
    s.is_active AS branch_active,
    CASE
        WHEN o.id IS NULL THEN 'MISSING_ORGANIZATION'
        WHEN o.is_active = FALSE THEN 'INACTIVE_ORGANIZATION'
        WHEN up.branch_id IS NOT NULL AND s.id IS NULL THEN 'MISSING_BRANCH'
        WHEN up.branch_id IS NOT NULL AND s.organization_id <> up.organization_id THEN 'CROSS_ORG_BRANCH_ASSIGNMENT'
        WHEN up.branch_id IS NOT NULL AND s.is_active = FALSE THEN 'INACTIVE_BRANCH_ASSIGNMENT'
        ELSE 'OK'
    END AS integrity_issue
FROM public.user_profiles up
LEFT JOIN public.organizations o ON o.id = up.organization_id
LEFT JOIN public.stores s ON s.id = up.branch_id
WHERE o.id IS NULL
   OR o.is_active = FALSE
   OR (up.branch_id IS NOT NULL AND (s.id IS NULL OR s.organization_id <> up.organization_id OR s.is_active = FALSE));

-- ------------------------------------------------------------------------------
-- 6. ORGANIZATION SUBSCRIPTION ENTITLEMENT & PLAN LIMIT COMPLIANCE AUDIT
-- ------------------------------------------------------------------------------
WITH org_counts AS (
    SELECT
        o.id AS organization_id,
        o.name AS organization_name,
        o.is_active AS org_is_active,
        o.subscription_plan_id,
        bs.plan_id AS sub_plan_id,
        bs.status AS sub_status,
        bs.current_period_start,
        bs.current_period_end,
        sp.is_active AS plan_is_active,
        sp.max_branches,
        sp.max_users,
        sp.max_terminals,
        (SELECT COUNT(*) FROM public.stores s WHERE s.organization_id = o.id AND s.is_active = TRUE) AS active_branches,
        (SELECT COALESCE(SUM(COALESCE(s.max_terminals, 1)), 0) FROM public.stores s WHERE s.organization_id = o.id AND s.is_active = TRUE) AS total_terminals,
        (SELECT COUNT(*) FROM public.user_profiles u WHERE u.organization_id = o.id AND u.is_active = TRUE) AS active_users
    FROM public.organizations o
    LEFT JOIN public.business_subscriptions bs ON bs.organization_id = o.id
    LEFT JOIN public.subscription_plans sp ON sp.id = bs.plan_id
)
SELECT
    '6_SUBSCRIPTION_AND_QUOTAS' AS audit_check,
    organization_id,
    organization_name,
    org_is_active,
    sub_plan_id,
    sub_status,
    current_period_start,
    current_period_end,
    plan_is_active,
    active_branches,
    max_branches,
    total_terminals,
    max_terminals,
    active_users,
    max_users,
    CASE
        WHEN org_is_active = FALSE THEN 'ORG_INACTIVE'
        WHEN sub_status IS NULL THEN 'MISSING_SUBSCRIPTION'
        WHEN UPPER(sub_status) = 'SUSPENDED' THEN 'SUBSCRIPTION_SUSPENDED'
        WHEN UPPER(sub_status) NOT IN ('ACTIVE', 'TRIALING', 'CANCELLED', 'CANCELED') THEN 'SUBSCRIPTION_NON_ACTIVE: ' || sub_status
        WHEN current_period_end IS NULL OR NOW() >= current_period_end THEN 'SUBSCRIPTION_EXPIRED'
        WHEN plan_is_active IS DISTINCT FROM TRUE THEN 'PLAN_MISSING_OR_INACTIVE'
        WHEN active_branches > max_branches THEN 'OVER_BRANCH_LIMIT'
        WHEN total_terminals > max_terminals THEN 'OVER_TERMINAL_LIMIT'
        WHEN active_users > max_users THEN 'OVER_USER_LIMIT'
        ELSE 'ENTITLED_AND_WITHIN_LIMITS'
    END AS entitlement_summary
FROM org_counts
ORDER BY organization_id;

-- ------------------------------------------------------------------------------
-- 7. PUBLIC TABLE RLS & PRIVILEGE HYGIENE CHECK
-- ------------------------------------------------------------------------------
SELECT
    '7_RLS_MISSING_OR_NO_POLICY' AS audit_check,
    c.relname AS table_name,
    c.relrowsecurity AS rls_enabled,
    COUNT(p.policyname) AS policy_count
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_policies p ON p.schemaname = 'public' AND p.tablename = c.relname
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
GROUP BY c.relname, c.relrowsecurity
HAVING c.relrowsecurity = FALSE OR COUNT(p.policyname) = 0
ORDER BY c.relname;
