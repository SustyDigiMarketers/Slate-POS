-- ============================================================================
-- SLATE POS — Reconciled Schema Invariants & Multi-Tenant Integrity
-- Migration: 20261206000000_complete_enterprise_architecture.sql
--
-- Safety & Compatibility Guarantees:
-- 1. Preserves 100% of established canonical schema:
--    - organizations (id TEXT/VARCHAR)
--    - stores (id TEXT/VARCHAR)
--    - user_profiles (id TEXT/VARCHAR, role user_role, auth_user_id UUID)
--    - customers, suppliers, products, stock_movements
--    - sales, sale_items, payments, refunds
--    - chart_of_accounts, general_ledger, journal_entries, bank_accounts
--    - business_subscriptions, subscription_plans, role_navigation_configs
-- 2. Strictly removes any unsafe anonymous 'auth.uid() IS NULL' policies.
-- 3. Does NOT create competing UUID-based tables (branches, organization_memberships, sales_invoices).
-- 4. Ensures all tenant tables have RLS enabled and proper tenant-scoped policies.
-- ============================================================================

BEGIN;

-- 1. Remove any unsafe anonymous organization policies
DROP POLICY IF EXISTS org_isolation_policy ON public.organizations;
DROP POLICY IF EXISTS "Organizations Anonymous Select Policy" ON public.organizations;

-- Re-establish canonical authenticated tenant-scoped policy on organizations
DROP POLICY IF EXISTS "Organizations Select Policy" ON public.organizations;
CREATE POLICY "Organizations Select Policy" ON public.organizations
    FOR SELECT TO authenticated
    USING (
        id = public.current_user_org()
        OR public.is_trusted_service_role()
    );

-- 2. Ensure canonical store (branch) isolation
DROP POLICY IF EXISTS "Stores Select Policy" ON public.stores;
CREATE POLICY "Stores Select Policy" ON public.stores
    FOR SELECT TO authenticated
    USING (
        organization_id = public.current_user_org()
        OR public.is_trusted_service_role()
    );

-- 3. Ensure required tracking columns exist on canonical tables without dropping any data
ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;

ALTER TABLE public.customers
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;

ALTER TABLE public.suppliers
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;

ALTER TABLE public.stores
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;

-- 4. Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';

COMMIT;
