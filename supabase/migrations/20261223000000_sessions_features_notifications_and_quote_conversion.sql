-- ==============================================================================
-- WHALECY — Additive Migration:
--   1. Atomic Quotation -> Invoice Conversion (sequence-backed, idempotent)
--   2. Database-Backed Cross-Device Session Management (single active session)
--   3. Organization Feature Configuration (Configure Features page)
--   4. Multi-Tenant Persistent Notification Center
--
-- Migration: 20261223000000_sessions_features_notifications_and_quote_conversion.sql
--
-- Safety Guarantees:
-- - Purely additive & idempotent (IF NOT EXISTS / CREATE OR REPLACE).
-- - Zero destructive operations on existing organizations, sales, payments,
--   quotations, refunds, or General Ledger records.
-- - Preserves backward compatibility with all existing migrations and RPCs.
-- - Enforces strict tenant isolation (RLS + current_user_org_id()) and
--   least-privilege EXECUTE grants.
-- ==============================================================================

BEGIN;

-- ==============================================================================
-- 1. QUOTATION -> INVOICE LINKAGE & IDEMPOTENCY COLUMNS ON public.sales
-- ==============================================================================
ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS quotation_id VARCHAR(64),
  ADD COLUMN IF NOT EXISTS quote_number VARCHAR(64),
  ADD COLUMN IF NOT EXISTS invoice_date DATE,
  ADD COLUMN IF NOT EXISTS due_date DATE,
  ADD COLUMN IF NOT EXISTS notes TEXT,
  ADD COLUMN IF NOT EXISTS terms_and_conditions TEXT;

-- Ensure deleted_at exists on sales and quotations even if 20261222000000 was skipped
ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS document_snapshot JSONB,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by TEXT,
  ADD COLUMN IF NOT EXISTS deletion_reason TEXT;

ALTER TABLE public.quotations
  ADD COLUMN IF NOT EXISTS document_snapshot JSONB,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by TEXT,
  ADD COLUMN IF NOT EXISTS deletion_reason TEXT;

-- Allow ad-hoc/custom quotation line items (no product_id) to convert cleanly;
-- the foreign key to public.products(id) remains strictly enforced whenever product_id IS NOT NULL.
ALTER TABLE public.sale_items
  ALTER COLUMN product_id DROP NOT NULL;

-- Guarantee at most ONE active converted invoice per quotation per organization
CREATE UNIQUE INDEX IF NOT EXISTS uq_sales_org_quotation_id_active
  ON public.sales (organization_id, quotation_id)
  WHERE quotation_id IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_sales_org_quotation_lookup
  ON public.sales (organization_id, quotation_id);

-- ==============================================================================
-- 2. DATABASE-BACKED CROSS-DEVICE SESSION MANAGEMENT
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.user_sessions (
  id TEXT PRIMARY KEY,
  auth_user_id UUID NOT NULL,
  user_profile_id VARCHAR(64) REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  organization_id VARCHAR(64) NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  session_token_hash TEXT NOT NULL,
  device_label TEXT NOT NULL DEFAULT 'Web Browser',
  user_agent TEXT,
  ip_address TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVOKED', 'EXPIRED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  revoked_by_session_id TEXT,
  revoke_reason TEXT
);

-- Enforce atomically: at most ONE ACTIVE session per authenticated user
CREATE UNIQUE INDEX IF NOT EXISTS uq_user_sessions_one_active_per_auth_user
  ON public.user_sessions (auth_user_id)
  WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_user_sessions_org_user_status
  ON public.user_sessions (organization_id, auth_user_id, status);

CREATE INDEX IF NOT EXISTS idx_user_sessions_token_hash
  ON public.user_sessions (session_token_hash);

ALTER TABLE public.user_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "user_sessions_self_select" ON public.user_sessions;
CREATE POLICY "user_sessions_self_select" ON public.user_sessions
  FOR SELECT TO authenticated
  USING (
    auth_user_id = auth.uid()
    AND organization_id = public.current_user_org_id()
  );

-- Direct INSERT/UPDATE/DELETE revoked from client roles; use atomic RPCs or service_role
REVOKE ALL ON TABLE public.user_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.user_sessions TO authenticated;
GRANT ALL ON TABLE public.user_sessions TO service_role;

-- Helper: returns current user's active session metadata (never returns token hash)
CREATE OR REPLACE FUNCTION public.check_active_user_session()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_auth_uid UUID := auth.uid();
  v_org_id TEXT := public.current_user_org_id();
  v_sess RECORD;
BEGIN
  IF v_auth_uid IS NULL OR v_org_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT id, device_label, user_agent, ip_address, status, created_at, last_activity_at
  INTO v_sess
  FROM public.user_sessions
  WHERE auth_user_id = v_auth_uid
    AND organization_id = v_org_id
    AND status = 'ACTIVE'
  ORDER BY last_activity_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('hasActiveSession', false, 'session', NULL);
  END IF;

  RETURN jsonb_build_object(
    'hasActiveSession', true,
    'session', jsonb_build_object(
      'id', v_sess.id,
      'deviceLabel', v_sess.device_label,
      'userAgent', COALESCE(v_sess.user_agent, ''),
      'ipAddress', COALESCE(v_sess.ip_address, ''),
      'status', v_sess.status,
      'createdAt', v_sess.created_at,
      'lastActivityAt', v_sess.last_activity_at
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.check_active_user_session() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_active_user_session() TO authenticated, service_role;

-- Atomic session registration with advisory lock preventing simultaneous double-active logins
CREATE OR REPLACE FUNCTION public.register_user_session(
  p_session_token_hash TEXT,
  p_device_label TEXT DEFAULT 'Web Browser',
  p_user_agent TEXT DEFAULT NULL,
  p_ip_address TEXT DEFAULT NULL,
  p_force_replace BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_auth_uid UUID := auth.uid();
  v_org_id TEXT := public.current_user_org_id();
  v_profile_id TEXT;
  v_existing RECORD;
  v_new_id TEXT;
  v_clean_hash TEXT := NULLIF(TRIM(COALESCE(p_session_token_hash, '')), '');
  v_revoked_count INT := 0;
BEGIN
  IF v_auth_uid IS NULL OR v_org_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF v_clean_hash IS NULL OR LENGTH(v_clean_hash) < 32 THEN
    RAISE EXCEPTION 'Valid session token hash is required' USING ERRCODE = '22023';
  END IF;

  SELECT id INTO v_profile_id
  FROM public.user_profiles
  WHERE auth_user_id = v_auth_uid
    AND organization_id = v_org_id
    AND is_active = TRUE
  LIMIT 1;

  IF v_profile_id IS NULL THEN
    RAISE EXCEPTION 'Active user profile not found' USING ERRCODE = '42501';
  END IF;

  -- Serialize concurrent login attempts for the same authenticated account
  PERFORM pg_advisory_xact_lock(hashtext('whalecy_user_session:' || v_auth_uid::text));

  -- Check if this exact session token is already ACTIVE (idempotent reload)
  SELECT id, device_label, created_at, last_activity_at
  INTO v_existing
  FROM public.user_sessions
  WHERE auth_user_id = v_auth_uid
    AND session_token_hash = v_clean_hash
    AND status = 'ACTIVE'
  LIMIT 1;

  IF FOUND THEN
    UPDATE public.user_sessions
    SET last_activity_at = NOW(),
        device_label = COALESCE(NULLIF(TRIM(p_device_label), ''), device_label)
    WHERE id = v_existing.id;

    RETURN jsonb_build_object(
      'status', 'ACTIVE',
      'sessionId', v_existing.id,
      'reused', true,
      'revokedCount', 0
    );
  END IF;

  -- Look for another device's active session
  SELECT id, device_label, user_agent, ip_address, created_at, last_activity_at
  INTO v_existing
  FROM public.user_sessions
  WHERE auth_user_id = v_auth_uid
    AND status = 'ACTIVE'
  LIMIT 1;

  IF FOUND AND NOT COALESCE(p_force_replace, FALSE) THEN
    RETURN jsonb_build_object(
      'status', 'CONFLICT',
      'existingSession', jsonb_build_object(
        'id', v_existing.id,
        'deviceLabel', v_existing.device_label,
        'userAgent', COALESCE(v_existing.user_agent, ''),
        'ipAddress', COALESCE(v_existing.ip_address, ''),
        'createdAt', v_existing.created_at,
        'lastActivityAt', v_existing.last_activity_at
      )
    );
  END IF;

  v_new_id := 'sess_' || replace(gen_random_uuid()::text, '-', '');

  -- Atomically revoke any previous active session(s) for THIS user only
  UPDATE public.user_sessions
  SET status = 'REVOKED',
      revoked_at = NOW(),
      revoked_by_session_id = v_new_id,
      revoke_reason = 'REPLACED_BY_NEW_LOGIN'
  WHERE auth_user_id = v_auth_uid
    AND status = 'ACTIVE';
  GET DIAGNOSTICS v_revoked_count = ROW_COUNT;

  INSERT INTO public.user_sessions (
    id, auth_user_id, user_profile_id, organization_id, session_token_hash,
    device_label, user_agent, ip_address, status, created_at, last_activity_at
  )
  VALUES (
    v_new_id,
    v_auth_uid,
    v_profile_id,
    v_org_id,
    v_clean_hash,
    COALESCE(NULLIF(TRIM(p_device_label), ''), 'Web Browser'),
    LEFT(NULLIF(TRIM(COALESCE(p_user_agent, '')), ''), 512),
    LEFT(NULLIF(TRIM(COALESCE(p_ip_address, '')), ''), 64),
    'ACTIVE',
    NOW(),
    NOW()
  );

  RETURN jsonb_build_object(
    'status', 'ACTIVE',
    'sessionId', v_new_id,
    'reused', false,
    'revokedCount', v_revoked_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.register_user_session(TEXT, TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_user_session(TEXT, TEXT, TEXT, TEXT, BOOLEAN) TO authenticated, service_role;

-- Validate session token hash belongs to caller and is still ACTIVE
CREATE OR REPLACE FUNCTION public.validate_user_session(p_session_token_hash TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_auth_uid UUID := auth.uid();
  v_clean_hash TEXT := NULLIF(TRIM(COALESCE(p_session_token_hash, '')), '');
  v_sess RECORD;
BEGIN
  IF v_auth_uid IS NULL THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'UNAUTHENTICATED');
  END IF;
  IF v_clean_hash IS NULL THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'MISSING_SESSION');
  END IF;

  SELECT id, status, revoke_reason, revoked_at, last_activity_at
  INTO v_sess
  FROM public.user_sessions
  WHERE auth_user_id = v_auth_uid
    AND session_token_hash = v_clean_hash
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'SESSION_NOT_FOUND');
  END IF;

  IF v_sess.status <> 'ACTIVE' THEN
    RETURN jsonb_build_object(
      'valid', false,
      'reason', 'SESSION_REVOKED',
      'revokeReason', v_sess.revoke_reason,
      'revokedAt', v_sess.revoked_at
    );
  END IF;

  UPDATE public.user_sessions
  SET last_activity_at = NOW()
  WHERE id = v_sess.id;

  RETURN jsonb_build_object('valid', true, 'sessionId', v_sess.id);
END;
$$;

REVOKE ALL ON FUNCTION public.validate_user_session(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.validate_user_session(TEXT) TO authenticated, service_role;

-- Revoke strictly the caller's own session (prevents terminating another user's session)
CREATE OR REPLACE FUNCTION public.revoke_user_session(
  p_session_id TEXT,
  p_reason TEXT DEFAULT 'USER_SIGN_OUT'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_auth_uid UUID := auth.uid();
  v_org_id TEXT := public.current_user_org_id();
  v_updated INT := 0;
BEGIN
  IF v_auth_uid IS NULL OR v_org_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.user_sessions
  SET status = 'REVOKED',
      revoked_at = NOW(),
      revoke_reason = COALESCE(NULLIF(TRIM(p_reason), ''), 'USER_SIGN_OUT')
  WHERE id = p_session_id
    AND auth_user_id = v_auth_uid
    AND organization_id = v_org_id
    AND status = 'ACTIVE';

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  IF v_updated = 0 THEN
    RAISE EXCEPTION 'Active session not found or not owned by caller' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object('success', true, 'sessionId', p_session_id, 'revoked', true);
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_user_session(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_user_session(TEXT, TEXT) TO authenticated, service_role;

-- ==============================================================================
-- 3. ORGANIZATION FEATURE CONFIGURATION (Configure Features Page)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.organization_features (
  organization_id VARCHAR(64) PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  quotes_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  retainer_invoices_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  timesheet_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  price_list_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  sales_orders_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  delivery_challans_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  purchase_orders_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  inventory_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  inventory_start_date DATE,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_inventory_start_date_when_enabled
    CHECK (NOT inventory_enabled OR inventory_start_date IS NOT NULL)
);

ALTER TABLE public.organization_features ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "org_features_select_tenant" ON public.organization_features;
CREATE POLICY "org_features_select_tenant" ON public.organization_features
  FOR SELECT TO authenticated
  USING (organization_id = public.current_user_org_id());

DROP POLICY IF EXISTS "org_features_insert_admin" ON public.organization_features;
CREATE POLICY "org_features_insert_admin" ON public.organization_features
  FOR INSERT TO authenticated
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND (
      public.has_permission('ORG_SETTINGS_MANAGE')
      OR public.current_user_role()::text IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER')
    )
  );

DROP POLICY IF EXISTS "org_features_update_admin" ON public.organization_features;
CREATE POLICY "org_features_update_admin" ON public.organization_features
  FOR UPDATE TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND (
      public.has_permission('ORG_SETTINGS_MANAGE')
      OR public.current_user_role()::text IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER')
    )
  )
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND (
      public.has_permission('ORG_SETTINGS_MANAGE')
      OR public.current_user_role()::text IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER')
    )
  );

REVOKE ALL ON TABLE public.organization_features FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON TABLE public.organization_features TO authenticated;
GRANT ALL ON TABLE public.organization_features TO service_role;

-- ==============================================================================
-- 4. MULTI-TENANT PERSISTENT NOTIFICATION CENTER
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.notifications (
  id TEXT PRIMARY KEY,
  organization_id VARCHAR(64) NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_profile_id VARCHAR(64) REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  category TEXT NOT NULL DEFAULT 'SYSTEM'
    CHECK (category IN ('INVOICES', 'PAYMENTS', 'QUOTATIONS', 'APPROVALS', 'INVENTORY', 'SUBSCRIPTION', 'SYSTEM')),
  priority TEXT NOT NULL DEFAULT 'NORMAL'
    CHECK (priority IN ('NORMAL', 'HIGH', 'URGENT')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  source_name TEXT NOT NULL DEFAULT 'Whalecy System',
  related_doc_type TEXT,
  related_doc_id TEXT,
  related_doc_number TEXT,
  target_view TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  archived_at TIMESTAMPTZ,
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_org_user_created
  ON public.notifications (organization_id, user_profile_id, created_at DESC)
  WHERE is_deleted = FALSE;

CREATE INDEX IF NOT EXISTS idx_notifications_org_category_state
  ON public.notifications (organization_id, category, is_read, is_archived)
  WHERE is_deleted = FALSE;

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "notifications_select_scoped" ON public.notifications;
CREATE POLICY "notifications_select_scoped" ON public.notifications
  FOR SELECT TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND is_deleted = FALSE
    AND (
      user_profile_id IS NULL
      OR user_profile_id IN (
        SELECT up.id FROM public.user_profiles up
        WHERE up.auth_user_id = auth.uid()
          AND up.organization_id = public.current_user_org_id()
      )
    )
  );

DROP POLICY IF EXISTS "notifications_insert_tenant" ON public.notifications;
CREATE POLICY "notifications_insert_tenant" ON public.notifications
  FOR INSERT TO authenticated
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND (
      user_profile_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.user_profiles up
        WHERE up.id = user_profile_id
          AND up.organization_id = public.current_user_org_id()
      )
    )
  );

DROP POLICY IF EXISTS "notifications_update_scoped" ON public.notifications;
CREATE POLICY "notifications_update_scoped" ON public.notifications
  FOR UPDATE TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND (
      user_profile_id IS NULL
      OR user_profile_id IN (
        SELECT up.id FROM public.user_profiles up
        WHERE up.auth_user_id = auth.uid()
          AND up.organization_id = public.current_user_org_id()
      )
    )
  )
  WITH CHECK (
    organization_id = public.current_user_org_id()
  );

REVOKE ALL ON TABLE public.notifications FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON TABLE public.notifications TO authenticated;
GRANT ALL ON TABLE public.notifications TO service_role;

-- ==============================================================================
-- 5. ATOMIC, IDEMPOTENT QUOTATION -> INVOICE CONVERSION RPC
--    - Row-locks public.quotations FOR UPDATE (prevents double conversion)
--    - Allocates invoice & receipt numbers from public.allocate_document_number()
--    - Fails closed if allocator fails (never creates local fallback numbers)
--    - Marks unpaid converted invoice as PENDING (never auto-PAID or OVERDUE)
--    - Preserves original quotation number, link, and activity history
--    - Deducts inventory for tracked products & posts balanced GL once
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.convert_quotation_to_invoice_atomic(
  p_quote_id TEXT,
  p_idempotency_key TEXT DEFAULT NULL,
  p_branch_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_org_id TEXT := public.current_user_org_id();
  v_role TEXT := UPPER(COALESCE(public.current_user_role()::text, ''));
  v_auth_uid UUID := auth.uid();
  v_profile RECORD;
  v_quote RECORD;
  v_existing_sale RECORD;
  v_branch_id TEXT;
  v_inv_num TEXT;
  v_rcpt_num TEXT;
  v_yy TEXT := TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YY');
  v_yyyy TEXT := TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY');
  v_sale_id TEXT;
  v_idem TEXT;
  v_due_date DATE;
  v_subtotal NUMERIC(12, 2);
  v_discount NUMERIC(12, 2);
  v_cgst NUMERIC(12, 2) := 0;
  v_sgst NUMERIC(12, 2) := 0;
  v_igst NUMERIC(12, 2) := 0;
  v_total_tax NUMERIC(12, 2) := 0;
  v_round_off NUMERIC(12, 2) := 0;
  v_grand_total NUMERIC(12, 2);
  v_item JSONB;
  v_item_prod_id TEXT;
  v_item_qty NUMERIC(12, 3);
  v_item_rate NUMERIC(12, 2);
  v_item_disc NUMERIC(12, 2);
  v_item_taxable NUMERIC(12, 2);
  v_item_gst_rate NUMERIC(5, 2);
  v_item_cgst NUMERIC(12, 2);
  v_item_sgst NUMERIC(12, 2);
  v_item_igst NUMERIC(12, 2);
  v_item_total NUMERIC(12, 2);
  v_prod RECORD;
  v_new_stock NUMERIC(12, 3);
  v_je_id TEXT;
  v_gl_posted BOOLEAN := FALSE;
  v_ar_acct_id TEXT;
  v_rev_acct_id TEXT;
  v_cgst_acct_id TEXT;
  v_sgst_acct_id TEXT;
  v_igst_acct_id TEXT;
  v_je_num TEXT;
  v_activities JSONB;
  v_new_activity JSONB;
  v_snapshot JSONB;
  v_org RECORD;
BEGIN
  IF v_auth_uid IS NULL OR v_org_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT (
    v_role IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER', 'CASHIER')
    OR public.has_permission('POS_CHECKOUT')
    OR public.has_permission('INVOICE_CREATE')
  ) THEN
    RAISE EXCEPTION 'Access Denied: insufficient role to convert quotations to invoices' USING ERRCODE = '42501';
  END IF;

  SELECT id, name, branch_id INTO v_profile
  FROM public.user_profiles
  WHERE auth_user_id = v_auth_uid
    AND organization_id = v_org_id
    AND is_active = TRUE
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active user profile not found' USING ERRCODE = '42501';
  END IF;

  -- Lock quotation row FOR UPDATE so concurrent conversions serialize atomically
  SELECT *
  INTO v_quote
  FROM public.quotations
  WHERE id = p_quote_id
    AND organization_id = v_org_id
    AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quotation not found in current organization' USING ERRCODE = 'P0002';
  END IF;

  -- Idempotency check 1: quotation already converted
  IF v_quote.linked_invoice_id IS NOT NULL THEN
    SELECT id, invoice_number, receipt_number, payment_status, grand_total, sync_status, created_at
    INTO v_existing_sale
    FROM public.sales
    WHERE id = v_quote.linked_invoice_id
      AND organization_id = v_org_id
      AND deleted_at IS NULL
    LIMIT 1;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', true,
        'alreadyConverted', true,
        'saleId', v_existing_sale.id,
        'invoiceNumber', v_existing_sale.invoice_number,
        'receiptNumber', v_existing_sale.receipt_number,
        'paymentStatus', v_existing_sale.payment_status::text,
        'grandTotal', v_existing_sale.grand_total,
        'syncStatus', v_existing_sale.sync_status::text,
        'quoteId', v_quote.id,
        'quoteNumber', v_quote.quote_number
      );
    END IF;
  END IF;

  -- Idempotency check 2: sale already linked via quotation_id
  SELECT id, invoice_number, receipt_number, payment_status, grand_total, sync_status
  INTO v_existing_sale
  FROM public.sales
  WHERE organization_id = v_org_id
    AND quotation_id = v_quote.id
    AND deleted_at IS NULL
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', true,
      'alreadyConverted', true,
      'saleId', v_existing_sale.id,
      'invoiceNumber', v_existing_sale.invoice_number,
      'receiptNumber', v_existing_sale.receipt_number,
      'paymentStatus', v_existing_sale.payment_status::text,
      'grandTotal', v_existing_sale.grand_total,
      'syncStatus', v_existing_sale.sync_status::text,
      'quoteId', v_quote.id,
      'quoteNumber', v_quote.quote_number
    );
  END IF;

  IF UPPER(COALESCE(v_quote.status, '')) IN ('DECLINED', 'EXPIRED') THEN
    RAISE EXCEPTION 'Cannot convert a % quotation to an invoice.', LOWER(v_quote.status) USING ERRCODE = '22023';
  END IF;

  v_branch_id := COALESCE(NULLIF(TRIM(p_branch_id), ''), v_quote.branch_id, v_profile.branch_id);
  IF v_branch_id IS NULL THEN
    RAISE EXCEPTION 'Active branch is required to convert quotation' USING ERRCODE = '22023';
  END IF;

  -- Authoritative database sequence allocation (fails closed if missing/unavailable)
  v_inv_num := public.allocate_document_number(v_org_id, 'INVOICE', 'INV', v_yy, 4);
  v_rcpt_num := public.allocate_document_number(v_org_id, 'RECEIPT', 'BLR', v_yyyy, 5);

  IF v_inv_num IS NULL OR TRIM(v_inv_num) = '' OR v_rcpt_num IS NULL OR TRIM(v_rcpt_num) = '' THEN
    RAISE EXCEPTION 'Document number allocator returned empty value' USING ERRCODE = '55000';
  END IF;

  v_sale_id := 'sale_qconv_' || replace(gen_random_uuid()::text, '-', '');
  v_idem := COALESCE(NULLIF(TRIM(p_idempotency_key), ''), 'qconv_' || v_quote.id);
  v_subtotal := COALESCE(v_quote.subtotal, 0);
  v_discount := COALESCE(v_quote.discount_total, 0);
  v_cgst := COALESCE(v_quote.cgst_total, 0);
  v_sgst := COALESCE(v_quote.sgst_total, 0);
  v_igst := COALESCE(v_quote.igst_total, 0);
  v_total_tax := COALESCE(v_quote.tax_amount, v_cgst + v_sgst + v_igst, 0);
  v_round_off := COALESCE(v_quote.round_off, 0);
  v_grand_total := COALESCE(v_quote.grand_total, 0);
  v_due_date := COALESCE((v_quote.valid_until)::date, CURRENT_DATE + 15);

  SELECT id, name, trade_name, gstin, pan, state, logo_url INTO v_org
  FROM public.organizations WHERE id = v_org_id LIMIT 1;

  v_snapshot := COALESCE(
    v_quote.document_snapshot,
    jsonb_build_object(
      'schemaVersion', 1,
      'documentType', 'INVOICE',
      'documentId', v_sale_id,
      'documentNumber', v_inv_num,
      'receiptNumber', v_rcpt_num,
      'sourceQuoteId', v_quote.id,
      'sourceQuoteNumber', v_quote.quote_number,
      'organization', jsonb_build_object(
        'name', COALESCE(v_org.name, ''),
        'tradeName', v_org.trade_name,
        'gstin', v_org.gstin,
        'pan', v_org.pan,
        'state', v_org.state,
        'logoUrl', v_org.logo_url
      ),
      'customer', jsonb_build_object(
        'id', v_quote.customer_id,
        'name', v_quote.customer_name,
        'companyName', v_quote.company_name
      )
    )
  ) || jsonb_build_object('documentType', 'INVOICE', 'documentId', v_sale_id, 'documentNumber', v_inv_num, 'receiptNumber', v_rcpt_num, 'sourceQuoteNumber', v_quote.quote_number);

  -- Insert authoritative sales invoice with payment_status = 'PENDING' (never auto-PAID)
  INSERT INTO public.sales (
    id, idempotency_key, receipt_number, invoice_number, organization_id, branch_id,
    cashier_id, cashier_name, terminal_code, customer_id, customer_name,
    subtotal, total_discount, cgst, sgst, igst, total_tax, rounding_adjustment,
    grand_total, amount_paid, change_returned, payment_status,
    is_offline_created, sync_status, quotation_id, quote_number,
    invoice_date, due_date, notes, terms_and_conditions, document_snapshot, created_at
  )
  VALUES (
    v_sale_id, v_idem, v_rcpt_num, v_inv_num, v_org_id, v_branch_id,
    v_profile.id, v_profile.name, 'WEB-QUOTE', v_quote.customer_id, v_quote.customer_name,
    v_subtotal, v_discount, v_cgst, v_sgst, v_igst, v_total_tax, v_round_off,
    v_grand_total, 0, 0, 'PENDING',
    FALSE, 'SYNCED', v_quote.id, v_quote.quote_number,
    CURRENT_DATE, v_due_date, v_quote.notes, NULL, v_snapshot, NOW()
  );

  -- Insert line items & deduct inventory for tracked catalog products
  IF v_quote.items IS NOT NULL AND jsonb_typeof(v_quote.items) = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_quote.items)
    LOOP
      v_item_prod_id := NULLIF(TRIM(COALESCE(v_item->>'productId', v_item->>'product_id', '')), '');
      v_item_qty := COALESCE((v_item->>'quantity')::numeric, 0);
      v_item_rate := COALESCE((v_item->>'rate')::numeric, (v_item->>'unitPrice')::numeric, 0);
      v_item_disc := COALESCE((v_item->>'discountAmount')::numeric, 0);
      v_item_taxable := COALESCE((v_item->>'taxableAmount')::numeric, (v_item_qty * v_item_rate) - v_item_disc);
      v_item_gst_rate := COALESCE((v_item->>'gstRate')::numeric, 0);
      v_item_cgst := COALESCE((v_item->>'cgstAmount')::numeric, 0);
      v_item_sgst := COALESCE((v_item->>'sgstAmount')::numeric, 0);
      v_item_igst := COALESCE((v_item->>'igstAmount')::numeric, 0);
      v_item_total := COALESCE((v_item->>'total')::numeric, v_item_taxable + v_item_cgst + v_item_sgst + v_item_igst);

      INSERT INTO public.sale_items (
        id, sale_id, product_id, sku, hsn, product_name,
        quantity, unit_price, discount, taxable_amount, gst_rate,
        cgst, sgst, igst, total
      )
      VALUES (
        'si_' || replace(gen_random_uuid()::text, '-', ''),
        v_sale_id,
        v_item_prod_id,
        COALESCE(v_item->>'sku', 'GEN-SKU'),
        COALESCE(v_item->>'hsn', '9983'),
        COALESCE(v_item->>'name', 'Quotation Line Item'),
        v_item_qty, v_item_rate, v_item_disc, v_item_taxable, v_item_gst_rate,
        v_item_cgst, v_item_sgst, v_item_igst, v_item_total
      );

      IF v_item_prod_id IS NOT NULL AND v_item_qty > 0 THEN
        SELECT id, name, sku, current_stock, item_type, track_inventory
        INTO v_prod
        FROM public.products
        WHERE id = v_item_prod_id
          AND organization_id = v_org_id
          AND deleted_at IS NULL
        FOR UPDATE;

        IF FOUND AND UPPER(COALESCE(v_prod.item_type::text, 'GOODS')) <> 'SERVICE' AND COALESCE(v_prod.track_inventory, TRUE) = TRUE THEN
          IF COALESCE(v_prod.current_stock, 0) < v_item_qty THEN
            RAISE EXCEPTION 'Insufficient stock for product % (Current: %, Requested: %)', v_prod.name, v_prod.current_stock, v_item_qty
              USING ERRCODE = '22023';
          END IF;
          v_new_stock := v_prod.current_stock - v_item_qty;
          UPDATE public.products
          SET current_stock = v_new_stock,
              updated_at = NOW()
          WHERE id = v_prod.id AND organization_id = v_org_id;

          IF to_regclass('public.stock_movements') IS NOT NULL THEN
            INSERT INTO public.stock_movements (
              id, organization_id, branch_id, product_id, product_name, sku,
              type, quantity_change, new_balance, reference_id, notes, performed_by, timestamp
            )
            VALUES (
              'mov_' || replace(gen_random_uuid()::text, '-', ''),
              v_org_id, v_branch_id, v_prod.id, v_prod.name, COALESCE(v_prod.sku, ''),
              'SALE', -v_item_qty, v_new_stock, v_inv_num,
              'Stock deducted on Quote ' || v_quote.quote_number || ' -> Invoice ' || v_inv_num,
              v_profile.name, NOW()
            );
          END IF;
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- Post balanced GL entry strictly once when COA accounts are provisioned
  IF to_regclass('public.chart_of_accounts') IS NOT NULL AND to_regclass('public.journal_entries') IS NOT NULL AND to_regclass('public.journal_entry_lines') IS NOT NULL THEN
    DECLARE
      v_ar_acct RECORD;
      v_rev_acct RECORD;
      v_cgst_acct RECORD;
      v_sgst_acct RECORD;
      v_igst_acct RECORD;
      v_has_ar BOOLEAN := FALSE;
      v_has_rev BOOLEAN := FALSE;
      v_has_cgst BOOLEAN := FALSE;
      v_has_sgst BOOLEAN := FALSE;
      v_has_igst BOOLEAN := FALSE;
      v_tax_posted NUMERIC(12, 2) := 0;
      v_rev_credit NUMERIC(12, 2) := 0;
    BEGIN
      SELECT id, code, name INTO v_ar_acct FROM public.chart_of_accounts WHERE organization_id = v_org_id AND code = '1200' LIMIT 1;
      v_has_ar := FOUND;
      SELECT id, code, name INTO v_rev_acct FROM public.chart_of_accounts WHERE organization_id = v_org_id AND code = '4000' LIMIT 1;
      v_has_rev := FOUND;
      SELECT id, code, name INTO v_cgst_acct FROM public.chart_of_accounts WHERE organization_id = v_org_id AND code = '2200' LIMIT 1;
      v_has_cgst := FOUND;
      SELECT id, code, name INTO v_sgst_acct FROM public.chart_of_accounts WHERE organization_id = v_org_id AND code = '2210' LIMIT 1;
      v_has_sgst := FOUND;
      SELECT id, code, name INTO v_igst_acct FROM public.chart_of_accounts WHERE organization_id = v_org_id AND code = '2220' LIMIT 1;
      v_has_igst := FOUND;

      IF v_has_ar AND v_has_rev AND v_grand_total > 0 THEN
        v_je_id := 'je_qconv_' || replace(gen_random_uuid()::text, '-', '');
        v_je_num := 'JV-' || v_yy || '-' || LPAD(FLOOR(random() * 900000 + 100000)::INT::TEXT, 6, '0');

        IF v_cgst > 0 AND v_has_cgst THEN v_tax_posted := v_tax_posted + v_cgst; END IF;
        IF v_sgst > 0 AND v_has_sgst THEN v_tax_posted := v_tax_posted + v_sgst; END IF;
        IF v_igst > 0 AND v_has_igst THEN v_tax_posted := v_tax_posted + v_igst; END IF;
        v_rev_credit := ROUND(GREATEST(0, v_grand_total - v_tax_posted), 2);

        INSERT INTO public.journal_entries (
          id, organization_id, branch_id, journal_number, entry_date, reference_number,
          narration, status, source_type, source_id, idempotency_key,
          total_debit, total_credit, created_by, created_by_name, posted_at, created_at
        )
        VALUES (
          v_je_id, v_org_id, v_branch_id, v_je_num, CURRENT_DATE, v_inv_num,
          'Sales Invoice ' || v_inv_num || ' converted from Quote ' || v_quote.quote_number,
          'POSTED', 'SALE', v_sale_id, 'je_' || v_idem,
          v_grand_total, v_grand_total, v_profile.id, v_profile.name, NOW(), NOW()
        );

        INSERT INTO public.journal_entry_lines (
          id, journal_entry_id, organization_id, account_id, account_code, account_name,
          description, debit, credit, party_type, party_id, party_name, line_order
        )
        VALUES (
          'jel_' || replace(gen_random_uuid()::text, '-', ''), v_je_id, v_org_id,
          v_ar_acct.id, v_ar_acct.code, v_ar_acct.name,
          'Accounts Receivable - ' || v_inv_num, v_grand_total, 0,
          'CUSTOMER', v_quote.customer_id, v_quote.customer_name, 1
        );

        IF v_rev_credit > 0 THEN
          INSERT INTO public.journal_entry_lines (
            id, journal_entry_id, organization_id, account_id, account_code, account_name,
            description, debit, credit, line_order
          )
          VALUES (
            'jel_' || replace(gen_random_uuid()::text, '-', ''), v_je_id, v_org_id,
            v_rev_acct.id, v_rev_acct.code, v_rev_acct.name,
            'Sales Revenue - ' || v_inv_num, 0, v_rev_credit, 2
          );
        END IF;

        IF v_cgst > 0 AND v_has_cgst THEN
          INSERT INTO public.journal_entry_lines (
            id, journal_entry_id, organization_id, account_id, account_code, account_name,
            description, debit, credit, tax_code, line_order
          )
          VALUES (
            'jel_' || replace(gen_random_uuid()::text, '-', ''), v_je_id, v_org_id,
            v_cgst_acct.id, v_cgst_acct.code, v_cgst_acct.name,
            'Output CGST - ' || v_inv_num, 0, v_cgst, 'CGST', 3
          );
        END IF;
        IF v_sgst > 0 AND v_has_sgst THEN
          INSERT INTO public.journal_entry_lines (
            id, journal_entry_id, organization_id, account_id, account_code, account_name,
            description, debit, credit, tax_code, line_order
          )
          VALUES (
            'jel_' || replace(gen_random_uuid()::text, '-', ''), v_je_id, v_org_id,
            v_sgst_acct.id, v_sgst_acct.code, v_sgst_acct.name,
            'Output SGST - ' || v_inv_num, 0, v_sgst, 'SGST', 4
          );
        END IF;
        IF v_igst > 0 AND v_has_igst THEN
          INSERT INTO public.journal_entry_lines (
            id, journal_entry_id, organization_id, account_id, account_code, account_name,
            description, debit, credit, tax_code, line_order
          )
          VALUES (
            'jel_' || replace(gen_random_uuid()::text, '-', ''), v_je_id, v_org_id,
            v_igst_acct.id, v_igst_acct.code, v_igst_acct.name,
            'Output IGST - ' || v_inv_num, 0, v_igst, 'IGST', 5
          );
        END IF;

        v_gl_posted := TRUE;
      END IF;
    END;
  END IF;

  -- Preserve original quotation number & append immutable audit activity
  v_new_activity := jsonb_build_object(
    'id', 'act_' || replace(gen_random_uuid()::text, '-', ''),
    'timestamp', NOW(),
    'action', 'Converted quotation to Tax Invoice ' || v_inv_num,
    'actor', v_profile.name,
    'notes', 'Invoice ' || v_inv_num || ' allocated atomically from DB sequence'
  );
  v_activities := COALESCE(v_quote.activities, '[]'::jsonb);
  IF jsonb_typeof(v_activities) <> 'array' THEN
    v_activities := '[]'::jsonb;
  END IF;

  UPDATE public.quotations
  SET status = 'INVOICED',
      linked_invoice_id = v_sale_id,
      linked_invoice_number = v_inv_num,
      activities = jsonb_build_array(v_new_activity) || v_activities,
      updated_at = NOW()
  WHERE id = v_quote.id AND organization_id = v_org_id;

  -- Update customer order count & receivable balance
  IF v_quote.customer_id IS NOT NULL THEN
    UPDATE public.customers
    SET current_receivable_balance = COALESCE(current_receivable_balance, 0) + v_grand_total,
        total_orders_count = COALESCE(total_orders_count, 0) + 1
    WHERE id = v_quote.customer_id AND organization_id = v_org_id;
  END IF;

  -- Record persistent notification for the conversion
  INSERT INTO public.notifications (
    id, organization_id, user_profile_id, category, priority, title, message,
    source_name, related_doc_type, related_doc_id, related_doc_number, target_view, created_at
  )
  VALUES (
    'ntf_' || replace(gen_random_uuid()::text, '-', ''),
    v_org_id, NULL, 'QUOTATIONS', 'NORMAL',
    'Quotation ' || v_quote.quote_number || ' converted to ' || v_inv_num,
    'Invoice ' || v_inv_num || ' (' || v_quote.customer_name || ') was created with status PENDING for Rs ' || ROUND(v_grand_total, 2)::text || '.',
    v_profile.name, 'INVOICE', v_sale_id, v_inv_num, 'SALES', NOW()
  );

  RETURN jsonb_build_object(
    'success', true,
    'alreadyConverted', false,
    'saleId', v_sale_id,
    'invoiceNumber', v_inv_num,
    'receiptNumber', v_rcpt_num,
    'paymentStatus', 'PENDING',
    'grandTotal', v_grand_total,
    'syncStatus', 'SYNCED',
    'glPosted', v_gl_posted,
    'journalEntryId', v_je_id,
    'quoteId', v_quote.id,
    'quoteNumber', v_quote.quote_number
  );
END;
$$;

REVOKE ALL ON FUNCTION public.convert_quotation_to_invoice_atomic(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.convert_quotation_to_invoice_atomic(TEXT, TEXT, TEXT) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
