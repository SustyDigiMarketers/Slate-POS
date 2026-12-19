-- ============================================================================
-- SLATE POS — SaaS Subscription Entitlement & Tamper-Hardening Migration
-- Purely Additive & Non-Destructive:
-- 1. Preserves ALL existing organizations, plans, subscriptions, invoices & ledger rows
-- 2. Adds index on business_subscriptions(organization_id, status, current_period_end)
-- 3. Adds SECURITY DEFINER helpers:
--    - public.has_active_subscription(p_org_id TEXT DEFAULT NULL) -> BOOLEAN
--    - public.get_my_subscription_status() -> safe org entitlement projection
-- 4. Installs BEFORE UPDATE trigger on business_subscriptions blocking any direct
--    client-side modification of status, plan_id, billing_interval, period dates,
--    organization_id, or gateway provider IDs unless executing as trusted service_role
-- 5. Hardens table-level grants on subscription tables
-- ============================================================================

BEGIN;

-- 1. Index for fast organization subscription period checks
CREATE INDEX IF NOT EXISTS idx_business_subscriptions_org_status_period
  ON public.business_subscriptions (organization_id, status, current_period_end);

-- 2. Authoritative Service-Period Helper Function
-- Valid strictly during [current_period_start, current_period_end) for ACTIVE, TRIALING,
-- or CANCELLED (remaining paid grace period).
CREATE OR REPLACE FUNCTION public.has_active_subscription(p_org_id TEXT DEFAULT NULL)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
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
    WHERE bs.organization_id = v_target_org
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

-- 3. Safe Read-Only Subscription Status RPC for All Organization Members
-- Allows non-admin authenticated roles (Manager, Cashier, Store Officer) to inspect their
-- own organization's service period status without weakening table RLS on invoices/billing.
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
SET search_path = public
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

-- 4. Anti-Tamper Trigger on business_subscriptions
-- Prevents authenticated clients from directly altering status, plan_id, billing_interval,
-- current_period_start, current_period_end, organization_id, or provider IDs.
-- Subscription period extension and plan activation must occur strictly via trusted
-- server-side webhook reconciliation (process_subscription_webhook_atomic / service_role).
CREATE OR REPLACE FUNCTION public.guard_business_subscription_immutable_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_trusted_service_role() THEN
    RETURN NEW;
  END IF;

  IF OLD.organization_id IS DISTINCT FROM public.current_user_org_id()
     OR NOT public.has_permission('SUBSCRIPTIONS_MANAGE') THEN
    RAISE EXCEPTION 'Access Denied: Only authorized Organization Admins or verified billing webhooks may update subscription preferences.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.plan_id IS DISTINCT FROM OLD.plan_id
     OR NEW.billing_interval IS DISTINCT FROM OLD.billing_interval
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.current_period_start IS DISTINCT FROM OLD.current_period_start
     OR NEW.current_period_end IS DISTINCT FROM OLD.current_period_end
     OR NEW.provider_subscription_id IS DISTINCT FROM OLD.provider_subscription_id
     OR NEW.provider_customer_id IS DISTINCT FROM OLD.provider_customer_id THEN
    RAISE EXCEPTION 'Security Violation: Subscription status, plan tier, and service period dates cannot be modified or extended directly by client requests. Complete verified payment checkout.'
      USING ERRCODE = '42501';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_business_subscription_immutable ON public.business_subscriptions;
CREATE TRIGGER trg_guard_business_subscription_immutable
  BEFORE UPDATE ON public.business_subscriptions
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_business_subscription_immutable_fields();

-- 5. Least-Privilege Grant Hardening on Subscription Ledger Tables
REVOKE INSERT, DELETE ON TABLE public.business_subscriptions FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.subscription_plans FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.subscription_invoices FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.payment_webhook_events FROM anon, authenticated;

GRANT SELECT ON TABLE public.subscription_plans TO authenticated;
GRANT SELECT, UPDATE ON TABLE public.business_subscriptions TO authenticated;
GRANT SELECT ON TABLE public.subscription_invoices TO authenticated;

-- 6. Reload PostgREST schema cache cleanly
NOTIFY pgrst, 'reload schema';

COMMIT;
