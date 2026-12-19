-- ============================================================================
-- SLATE POS — Non-Destructive Verification Script for SaaS Subscription Migration
-- Read-only inspection queries for subscription_plans, business_subscriptions,
-- security helpers, and anti-tamper trigger enforcement.
-- ============================================================================

-- 1. Verify subscription tables and existing row counts remain intact
SELECT 'subscription_plans' AS table_name, COUNT(*) AS row_count FROM public.subscription_plans
UNION ALL
SELECT 'business_subscriptions', COUNT(*) FROM public.business_subscriptions
UNION ALL
SELECT 'subscription_invoices', COUNT(*) FROM public.subscription_invoices
UNION ALL
SELECT 'payment_webhook_events', COUNT(*) FROM public.payment_webhook_events;

-- 2. Verify active plans seeded with 18% GST and valid positive INR pricing
SELECT id, name, tier, billing_interval, price_inr, gst_percentage, is_active
FROM public.subscription_plans
ORDER BY price_inr ASC;

-- 3. Inspect current organization subscription statuses & period boundaries (UTC)
SELECT
  bs.organization_id,
  bs.plan_id,
  bs.status,
  bs.billing_interval,
  bs.current_period_start,
  bs.current_period_end,
  bs.cancel_at_period_end,
  (bs.current_period_start <= NOW() AND NOW() < bs.current_period_end) AS within_utc_period
FROM public.business_subscriptions bs
ORDER BY bs.organization_id;

-- 4. Verify RLS enabled across all subscription tables
SELECT schemaname, tablename, rowsecurity
FROM pg_tables
WHERE schemaname = 'public'
  AND tablename IN (
    'subscription_plans',
    'business_subscriptions',
    'subscription_invoices',
    'payment_webhook_events'
  )
ORDER BY tablename;

-- 5. Verify new SECURITY DEFINER helpers and anti-tamper trigger exist
SELECT proname, prosecdef, proconfig
FROM pg_proc
WHERE pronamespace = 'public'::regnamespace
  AND proname IN (
    'has_active_subscription',
    'get_my_subscription_status',
    'guard_business_subscription_immutable_fields',
    'process_subscription_webhook_atomic'
  )
ORDER BY proname;

SELECT tgname, tgrelid::regclass AS table_name, tgenabled
FROM pg_trigger
WHERE tgrelid = 'public.business_subscriptions'::regclass
  AND NOT tgisinternal;
