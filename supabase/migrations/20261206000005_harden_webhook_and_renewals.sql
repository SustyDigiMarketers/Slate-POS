-- ============================================================================
-- MIGRATION: 20261206000005_harden_webhook_and_renewals.sql
-- Hardens Razorpay webhook processing: exact paise verification against subscription_plans,
-- correct period renewal calculation (extending from existing future end), and
-- strict service_role security.
-- ============================================================================

-- Drop obsolete 9-argument overload from 20261206000003 so only the hardened 8-argument function exists
DROP FUNCTION IF EXISTS public.process_subscription_webhook_atomic(
    VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, INT, INT, INT, JSONB
);

CREATE OR REPLACE FUNCTION public.process_subscription_webhook_atomic(
    p_event_id VARCHAR(128),
    p_event_type VARCHAR(64),
    p_org_id VARCHAR(64),
    p_plan_id VARCHAR(64),
    p_provider_sub_id VARCHAR(100),
    p_amount_paise INT,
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
    v_existing_end TIMESTAMPTZ;
    v_new_end TIMESTAMPTZ;
    v_new_status VARCHAR(32);
    v_is_success BOOLEAN;
    v_is_cancelled BOOLEAN;
    v_is_failed BOOLEAN;
    v_is_completed BOOLEAN;
    v_payment_id VARCHAR(100);
    v_currency VARCHAR(10);
    v_plan_price_inr INT;
    v_plan_gst_pct INT;
    v_expected_paise INT;
    v_tax_inr INT;
    v_amount_inr INT;
BEGIN
    -- 1. Security Gate: Strictly restricted to service_role credentials
    v_is_service_role := public.is_trusted_service_role();
    IF NOT v_is_service_role THEN
        RAISE EXCEPTION 'Access Denied: process_subscription_webhook_atomic requires service_role execution credentials';
    END IF;

    IF p_event_id IS NULL OR TRIM(p_event_id) = '' THEN
        RAISE EXCEPTION 'Invalid webhook event ID';
    END IF;

    -- 2. Concurrency-safe atomic claim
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

    -- 3. Extract Payment ID, Currency
    v_payment_id := COALESCE(
        p_raw_payload->'payload'->'payment'->'entity'->>'id',
        p_raw_payload->>'paymentId',
        p_raw_payload->>'payment_id',
        p_raw_payload->>'id'
    );
    v_currency := COALESCE(
        p_raw_payload->'payload'->'payment'->'entity'->>'currency',
        p_raw_payload->>'currency',
        'INR'
    );

    -- 4. Event Classification
    v_is_success := p_event_type IN ('subscription.charged', 'payment.captured', 'order.paid');
    v_is_failed := p_event_type IN ('payment.failed', 'subscription.halted');
    v_is_cancelled := p_event_type IN ('subscription.cancelled');
    v_is_completed := p_event_type IN ('subscription.completed');

    IF NOT (v_is_success OR v_is_failed OR v_is_cancelled OR v_is_completed) THEN
        UPDATE public.payment_webhook_events
        SET status = 'IGNORED_UNKNOWN_EVENT', processed = TRUE, processed_at = NOW()
        WHERE event_id = p_event_id;

        RETURN jsonb_build_object(
            'success', TRUE,
            'status', 'IGNORED_UNKNOWN',
            'eventType', p_event_type,
            'eventId', p_event_id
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

        -- Verify subscription plan against authoritative table
        SELECT price_inr, gst_percentage INTO v_plan_price_inr, v_plan_gst_pct
        FROM public.subscription_plans
        WHERE id = p_plan_id AND is_active = TRUE;

        IF v_plan_price_inr IS NULL THEN
            RAISE EXCEPTION 'Invalid or unknown subscription plan ID: %', p_plan_id;
        END IF;

        -- Calculate exact expected amount in paise including GST
        v_expected_paise := ROUND(v_plan_price_inr * (100 + COALESCE(v_plan_gst_pct, 18)));
        
        IF p_amount_paise < v_expected_paise THEN
            RAISE EXCEPTION 'Payment amount paise % is less than expected plan amount paise % for %', p_amount_paise, v_expected_paise, p_plan_id;
        END IF;

        -- Prevent duplicate invoice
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

        -- Correct subscription period renewal calculation
        SELECT current_period_end INTO v_existing_end
        FROM public.business_subscriptions
        WHERE organization_id = p_org_id
        FOR UPDATE;

        IF v_existing_end IS NOT NULL AND v_existing_end > NOW() THEN
            v_new_end := v_existing_end + (GREATEST(p_period_days, 1) || ' days')::INTERVAL;
        ELSE
            v_new_end := NOW() + (GREATEST(p_period_days, 1) || ' days')::INTERVAL;
        END IF;

        v_new_status := 'ACTIVE';
        v_amount_inr := ROUND(p_amount_paise / 100.0);
        v_tax_inr := ROUND(v_amount_inr * COALESCE(v_plan_gst_pct, 18) / (100.0 + COALESCE(v_plan_gst_pct, 18)));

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
            current_period_end = v_new_end,
            cancel_at_period_end = FALSE,
            provider_subscription_id = COALESCE(EXCLUDED.provider_subscription_id, business_subscriptions.provider_subscription_id),
            updated_at = NOW()
        RETURNING id INTO v_sub_id;

        IF v_amount_inr > 0 THEN
            INSERT INTO public.subscription_invoices (
                organization_id, subscription_id, amount_paid, tax_amount,
                currency, status, provider_payment_id, paid_at
            ) VALUES (
                p_org_id, v_sub_id, v_amount_inr, v_tax_inr,
                'INR', 'PAID', COALESCE(v_payment_id, 'pay_wh_' || substr(p_event_id, 1, 16)), NOW()
            );
        END IF;

        UPDATE public.organizations
        SET subscription_plan_id = p_plan_id,
            updated_at = NOW()
        WHERE id = p_org_id;

    ELSIF v_is_failed THEN
        UPDATE public.business_subscriptions
        SET status = 'PAST_DUE', updated_at = NOW()
        WHERE organization_id = p_org_id
        RETURNING id INTO v_sub_id;
        v_new_status := 'PAST_DUE';

    ELSIF v_is_cancelled THEN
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

REVOKE ALL ON FUNCTION public.process_subscription_webhook_atomic(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, INT, INT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_subscription_webhook_atomic(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, INT, INT, JSONB) TO service_role;
