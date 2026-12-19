-- ============================================================================
-- SLATE POS — Additive Auth Security Audit, Server-Side Rate Limiting & RLS Verification
-- Migration: 20261206000003_auth_security_audit_and_rls_verification.sql
--
-- Non-destructive additive hardening:
-- 1. Preserves all organizations, user_profiles, stores, subscriptions, and financial history.
-- 2. Revokes all direct client INSERT/UPDATE/DELETE/TRUNCATE privileges on public.audit_logs
--    so security audit entries can ONLY be written server-side by trusted service_role after verification.
-- 3. Blocks any secret/password/token fields from being written into audit_logs.payload.
-- 4. Adds PostgreSQL-backed atomic rate limiting (security_rate_limits + consume_security_rate_limit)
--    for multi-instance serverless security enforcement (eliminates process-local memory bypasses).
-- 5. Verifies user_profiles contains zero plaintext/hash password columns and keeps RLS active.
-- ============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. ADDITIVE INDEXING & COLUMN SAFETY ON public.audit_logs
-- -----------------------------------------------------------------------------
ALTER TABLE public.audit_logs
  ADD COLUMN IF NOT EXISTS device_id VARCHAR(64);

ALTER TABLE public.audit_logs
  ADD COLUMN IF NOT EXISTS payload JSONB;

CREATE INDEX IF NOT EXISTS idx_audit_logs_org_action_date
  ON public.audit_logs (organization_id, action, created_at DESC);

-- -----------------------------------------------------------------------------
-- 2. IMMUTABILITY, SERVER-ONLY WRITE & SECRET-SANITIZATION ON public.audit_logs
-- -----------------------------------------------------------------------------
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.audit_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.audit_logs TO authenticated;
GRANT ALL ON TABLE public.audit_logs TO postgres, service_role;

CREATE OR REPLACE FUNCTION public.guard_audit_logs_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_payload_text TEXT;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'Audit log records are immutable and cannot be modified or deleted.';
  END IF;

  IF NEW.payload IS NOT NULL THEN
    v_payload_text := lower(NEW.payload::TEXT);
    IF v_payload_text ~ '"(password|new_password|current_password|password_hash|reset_token|recovery_token|access_token|refresh_token|action_link)"\s*:' THEN
      RAISE EXCEPTION 'Security policy violation: audit_logs.payload cannot contain passwords, tokens, or recovery links.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_audit_logs_integrity ON public.audit_logs;
CREATE TRIGGER trg_guard_audit_logs_integrity
  BEFORE INSERT OR UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_audit_logs_integrity();

-- -----------------------------------------------------------------------------
-- 3. HARDENED RLS POLICIES FOR public.audit_logs (Read-only for org admins; service-role insert only)
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Audit Logs Select Policy" ON public.audit_logs;
DROP POLICY IF EXISTS "Audit Logs Insert Policy" ON public.audit_logs;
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

-- -----------------------------------------------------------------------------
-- 4. PERSISTENT ATOMIC RATE LIMITING FOR MULTI-INSTANCE SERVERLESS SECURITY
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.security_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  request_count INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.security_rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.security_rate_limits FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.security_rate_limits TO postgres, service_role;

DROP POLICY IF EXISTS "Security Rate Limits Service Role Only" ON public.security_rate_limits;
CREATE POLICY "Security Rate Limits Service Role Only" ON public.security_rate_limits
  FOR ALL TO service_role
  USING (public.is_trusted_service_role())
  WITH CHECK (public.is_trusted_service_role());

CREATE OR REPLACE FUNCTION public.consume_security_rate_limit(
  p_bucket_key TEXT,
  p_max_requests INT DEFAULT 3,
  p_window_seconds INT DEFAULT 900
)
RETURNS TABLE (
  allowed BOOLEAN,
  current_count INT,
  retry_after_seconds INT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_window INTERVAL := make_interval(secs => GREATEST(1, COALESCE(p_window_seconds, 900)));
  v_max INT := GREATEST(1, COALESCE(p_max_requests, 3));
  v_row public.security_rate_limits%ROWTYPE;
BEGIN
  IF p_bucket_key IS NULL OR btrim(p_bucket_key) = '' THEN
    RAISE EXCEPTION 'p_bucket_key is required';
  END IF;

  INSERT INTO public.security_rate_limits AS srl (bucket_key, window_start, request_count, updated_at)
  VALUES (btrim(p_bucket_key), v_now, 1, v_now)
  ON CONFLICT (bucket_key) DO UPDATE
  SET
    window_start = CASE
      WHEN srl.window_start + v_window <= v_now THEN v_now
      ELSE srl.window_start
    END,
    request_count = CASE
      WHEN srl.window_start + v_window <= v_now THEN 1
      ELSE LEAST(srl.request_count + 1, v_max + 1)
    END,
    updated_at = v_now
  RETURNING * INTO v_row;

  IF v_row.request_count > v_max THEN
    allowed := FALSE;
    current_count := v_row.request_count;
    retry_after_seconds := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_row.window_start + v_window) - v_now)))::INT);
    RETURN NEXT;
    RETURN;
  END IF;

  allowed := TRUE;
  current_count := v_row.request_count;
  retry_after_seconds := 0;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_security_rate_limit(TEXT, INT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_security_rate_limit(TEXT, INT, INT) TO service_role;

-- -----------------------------------------------------------------------------
-- 5. LIVE SCHEMA ASSERTIONS (Zero password columns, active RLS, server-only audit inserts)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_forbidden_cols INT;
  v_rls_user_profiles BOOLEAN;
  v_rls_audit_logs BOOLEAN;
  v_rls_rate_limits BOOLEAN;
  v_auth_can_insert BOOLEAN;
BEGIN
  SELECT COUNT(*) INTO v_forbidden_cols
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'user_profiles'
    AND lower(column_name) IN (
      'password', 'password_hash', 'encrypted_password', 'hashed_password', 'pass_hash', 'pin_hash'
    );

  IF v_forbidden_cols > 0 THEN
    RAISE EXCEPTION 'Security assertion failed: Forbidden password column detected on public.user_profiles.';
  END IF;

  SELECT relrowsecurity INTO v_rls_user_profiles
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'user_profiles';

  SELECT relrowsecurity INTO v_rls_audit_logs
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'audit_logs';

  SELECT relrowsecurity INTO v_rls_rate_limits
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'security_rate_limits';

  IF COALESCE(v_rls_user_profiles, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Security assertion failed: RLS must remain enabled on public.user_profiles.';
  END IF;

  IF COALESCE(v_rls_audit_logs, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Security assertion failed: RLS must remain enabled on public.audit_logs.';
  END IF;

  IF COALESCE(v_rls_rate_limits, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Security assertion failed: RLS must remain enabled on public.security_rate_limits.';
  END IF;

  SELECT has_table_privilege('authenticated', 'public.audit_logs', 'INSERT')
    INTO v_auth_can_insert;
  IF COALESCE(v_auth_can_insert, FALSE) IS TRUE THEN
    RAISE EXCEPTION 'Security assertion failed: authenticated role must NOT have direct INSERT privilege on public.audit_logs.';
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 6. HARDENED ATOMIC SUBSCRIPTION WEBHOOK PROCESSOR: process_subscription_webhook_atomic
-- -----------------------------------------------------------------------------
ALTER TABLE public.payment_webhook_events
  ADD COLUMN IF NOT EXISTS status VARCHAR(32) DEFAULT 'PENDING';

CREATE OR REPLACE FUNCTION public.process_subscription_webhook_atomic(
    p_event_id VARCHAR(128),
    p_event_type VARCHAR(64),
    p_org_id VARCHAR(64),
    p_plan_id VARCHAR(64),
    p_provider_sub_id VARCHAR(100),
    p_amount INT,
    p_tax INT,
    p_period_days INT DEFAULT 30,
    p_raw_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_is_service_role BOOLEAN;
    v_already_processed BOOLEAN;
    v_existing_status VARCHAR(32);
    v_sub_id VARCHAR(64);
    v_new_end TIMESTAMPTZ;
    v_new_status VARCHAR(32);
    v_is_success BOOLEAN;
    v_is_cancelled BOOLEAN;
    v_is_failed BOOLEAN;
    v_is_completed BOOLEAN;
    v_payment_id VARCHAR(100);
    v_order_id VARCHAR(100);
    v_plan_price INT;
    v_plan_gst INT;
    v_plan_interval VARCHAR(32);
    v_currency VARCHAR(10);
BEGIN
    -- 1. Security Gate: Strictly restricted to service_role credentials
    v_is_service_role := public.is_trusted_service_role();
    IF NOT v_is_service_role THEN
        RAISE EXCEPTION 'Access Denied: process_subscription_webhook_atomic requires service_role execution credentials';
    END IF;

    IF p_event_id IS NULL OR TRIM(p_event_id) = '' THEN
        RAISE EXCEPTION 'Invalid webhook event ID';
    END IF;

    -- 2. Concurrency-safe atomic claim using ON CONFLICT DO NOTHING and FOR UPDATE lock
    INSERT INTO public.payment_webhook_events (event_id, event_type, payload, status, processed, created_at)
    VALUES (p_event_id, p_event_type, p_raw_payload, 'PROCESSING', FALSE, NOW())
    ON CONFLICT (event_id) DO NOTHING;

    SELECT processed, status INTO v_already_processed, v_existing_status
    FROM public.payment_webhook_events
    WHERE event_id = p_event_id
    FOR UPDATE;

    IF v_already_processed = TRUE OR v_existing_status = 'PROCESSED' THEN
        RETURN jsonb_build_object(
            'success', TRUE,
            'status', 'ALREADY_PROCESSED',
            'eventId', p_event_id
        );
    END IF;

    -- 3. Extract Payment ID, Order ID, and Currency
    v_payment_id := COALESCE(
        p_raw_payload->'payload'->'payment'->'entity'->>'id',
        p_raw_payload->>'paymentId',
        p_raw_payload->>'payment_id',
        p_raw_payload->>'id'
    );
    v_order_id := COALESCE(
        p_raw_payload->'payload'->'payment'->'entity'->>'order_id',
        p_raw_payload->'payload'->'order'->'entity'->>'id',
        p_raw_payload->>'orderId',
        p_raw_payload->>'order_id'
    );
    v_currency := COALESCE(
        p_raw_payload->'payload'->'payment'->'entity'->>'currency',
        p_raw_payload->>'currency',
        'INR'
    );

    -- 4. Event Classification & Explicit Handling
    v_is_success := p_event_type IN ('subscription.charged', 'payment.captured', 'order.paid');
    v_is_failed := p_event_type IN ('payment.failed', 'subscription.halted');
    v_is_cancelled := p_event_type IN ('subscription.cancelled');
    v_is_completed := p_event_type IN ('subscription.completed');

    IF NOT (v_is_success OR v_is_failed OR v_is_cancelled OR v_is_completed) THEN
        -- UNKNOWN EVENT: Record safely without activating or mutating any subscription
        UPDATE public.payment_webhook_events
        SET status = 'IGNORED_UNKNOWN_EVENT', processed = TRUE, processed_at = NOW()
        WHERE event_id = p_event_id;

        RETURN jsonb_build_object(
            'success', TRUE,
            'status', 'IGNORED_UNKNOWN',
            'eventType', p_event_type,
            'eventId', p_event_id,
            'message', 'Unknown event safely recorded without state mutation.'
        );
    END IF;

    -- 5. Validate Target Organization
    IF p_org_id IS NULL OR TRIM(p_org_id) = '' THEN
        RAISE EXCEPTION 'Target organization ID is required for webhook processing';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = p_org_id) THEN
        RAISE EXCEPTION 'Organization % not found', p_org_id;
    END IF;

    -- 6. Process Verified Successful Payment
    IF v_is_success THEN
        IF v_currency <> 'INR' THEN
            RAISE EXCEPTION 'Invalid currency: % (expected INR)', v_currency;
        END IF;

        -- Verify subscription plan against authoritative database table
        SELECT price_inr, gst_percentage, billing_interval INTO v_plan_price, v_plan_gst, v_plan_interval
        FROM public.subscription_plans
        WHERE id = p_plan_id AND is_active = TRUE;

        IF v_plan_price IS NULL THEN
            RAISE EXCEPTION 'Invalid or unknown subscription plan ID: %', p_plan_id;
        END IF;

        IF p_amount < v_plan_price THEN
            RAISE EXCEPTION 'Payment amount % is less than required plan price % for %', p_amount, v_plan_price, p_plan_id;
        END IF;

        -- Prevent duplicate invoice and duplicate subscription period extension
        IF v_payment_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.subscription_invoices WHERE provider_payment_id = v_payment_id
        ) THEN
            UPDATE public.payment_webhook_events
            SET status = 'PROCESSED', processed = TRUE, processed_at = NOW()
            WHERE event_id = p_event_id;

            RETURN jsonb_build_object(
                'success', TRUE,
                'status', 'PAYMENT_ALREADY_INVOICED',
                'eventId', p_event_id,
                'paymentId', v_payment_id
            );
        END IF;

        v_new_end := NOW() + (GREATEST(p_period_days, 1) || ' days')::INTERVAL;
        v_new_status := 'ACTIVE';

        INSERT INTO public.business_subscriptions (
            organization_id, plan_id, status, billing_interval,
            current_period_start, current_period_end,
            provider_subscription_id, updated_at
        ) VALUES (
            p_org_id, p_plan_id, 'ACTIVE',
            CASE WHEN p_period_days > 60 THEN 'ANNUAL' ELSE 'MONTHLY' END,
            NOW(), v_new_end, p_provider_sub_id, NOW()
        )
        ON CONFLICT (organization_id) DO UPDATE SET
            plan_id = EXCLUDED.plan_id,
            status = 'ACTIVE',
            billing_interval = EXCLUDED.billing_interval,
            current_period_end = GREATEST(business_subscriptions.current_period_end, v_new_end),
            cancel_at_period_end = FALSE,
            provider_subscription_id = COALESCE(EXCLUDED.provider_subscription_id, business_subscriptions.provider_subscription_id),
            updated_at = NOW()
        RETURNING id INTO v_sub_id;

        -- Record invoice with verified payment ID
        IF p_amount > 0 THEN
            INSERT INTO public.subscription_invoices (
                organization_id, subscription_id, amount_paid, tax_amount,
                currency, status, provider_payment_id, paid_at
            ) VALUES (
                p_org_id, v_sub_id, p_amount, p_tax,
                'INR', 'PAID', COALESCE(v_payment_id, 'pay_wh_' || substr(p_event_id, 1, 16)), NOW()
            );
        END IF;

        UPDATE public.organizations
        SET subscription_plan_id = p_plan_id,
            updated_at = NOW()
        WHERE id = p_org_id;

    ELSIF v_is_failed THEN
        -- Apply PAST_DUE policy (never activate subscription)
        UPDATE public.business_subscriptions
        SET status = 'PAST_DUE', updated_at = NOW()
        WHERE organization_id = p_org_id
        RETURNING id INTO v_sub_id;
        v_new_status := 'PAST_DUE';

    ELSIF v_is_cancelled THEN
        -- Apply CANCELLED policy (never extend period)
        UPDATE public.business_subscriptions
        SET status = 'CANCELLED', cancel_at_period_end = TRUE, updated_at = NOW()
        WHERE organization_id = p_org_id
        RETURNING id INTO v_sub_id;
        v_new_status := 'CANCELLED';

    ELSIF v_is_completed THEN
        UPDATE public.business_subscriptions
        SET status = 'EXPIRED', updated_at = NOW()
        WHERE organization_id = p_org_id
        RETURNING id INTO v_sub_id;
        v_new_status := 'EXPIRED';
    END IF;

    -- 7. Mark event PROCESSED only after all operations succeed
    UPDATE public.payment_webhook_events
    SET status = 'PROCESSED', processed = TRUE, processed_at = NOW()
    WHERE event_id = p_event_id;

    RETURN jsonb_build_object(
        'success', TRUE,
        'status', 'PROCESSED',
        'eventType', p_event_type,
        'subscriptionStatus', v_new_status,
        'subscriptionId', v_sub_id,
        'currentPeriodEnd', v_new_end,
        'paymentId', v_payment_id
    );
END;
$$;

REVOKE ALL ON FUNCTION public.process_subscription_webhook_atomic(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, INT, INT, INT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_subscription_webhook_atomic(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, INT, INT, INT, JSONB) TO service_role;

COMMIT;
