-- ==============================================================================
-- WHALECY — Additive Migration: Document Snapshots, Soft Delete & Branding Assets
-- Migration: 20261222000000_document_snapshots_soft_delete_and_branding.sql
--
-- Safety Guarantees:
-- 1. Purely additive & idempotent (ADD COLUMN IF NOT EXISTS / CREATE TABLE IF NOT EXISTS).
-- 2. Does NOT alter, delete, or renumber any historical sales, invoices, quotes,
--    payments, refunds, or General Ledger records.
-- 3. Enforces tenant isolation via public.current_user_org_id() and role permissions.
-- 4. Protects posted/settled invoices from destructive deletion.
-- ==============================================================================

BEGIN;

-- 1. Structured Document Snapshot & Soft-Delete Audit Columns on public.sales
ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS document_snapshot JSONB,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by TEXT,
  ADD COLUMN IF NOT EXISTS deletion_reason TEXT;

-- 2. Structured Document Snapshot & Soft-Delete Audit Columns on public.quotations
ALTER TABLE public.quotations
  ADD COLUMN IF NOT EXISTS document_snapshot JSONB,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by TEXT,
  ADD COLUMN IF NOT EXISTS deletion_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_sales_org_deleted_at
  ON public.sales (organization_id, deleted_at);

CREATE INDEX IF NOT EXISTS idx_quotations_org_deleted_at
  ON public.quotations (organization_id, deleted_at);

COMMENT ON COLUMN public.sales.document_snapshot IS 'Immutable structured JSONB snapshot captured at issue time (org identity, logo ref, customer, items, taxes, terms).';
COMMENT ON COLUMN public.quotations.document_snapshot IS 'Structured JSONB snapshot preserving quotation org identity, logo ref, customer, line items, taxes, and terms.';

-- 3. Tenant-Secured Branding Asset Metadata (separate company logo & user avatar paths)
CREATE TABLE IF NOT EXISTS public.document_branding_assets (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  asset_scope TEXT NOT NULL CHECK (asset_scope IN ('ORGANIZATION_LOGO', 'USER_AVATAR', 'LOGIN_BANNER')),
  owner_user_id TEXT,
  storage_bucket TEXT NOT NULL DEFAULT 'branding-assets',
  storage_path TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'image/png',
  file_size_bytes INTEGER CHECK (file_size_bytes IS NULL OR (file_size_bytes > 0 AND file_size_bytes <= 2097152)),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  uploaded_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_branding_assets_org_scope
  ON public.document_branding_assets (organization_id, asset_scope, is_active);

ALTER TABLE public.document_branding_assets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Branding Assets Select Tenant" ON public.document_branding_assets;
CREATE POLICY "Branding Assets Select Tenant" ON public.document_branding_assets
  FOR SELECT TO authenticated
  USING (organization_id = public.current_user_org_id());

DROP POLICY IF EXISTS "Branding Assets Insert Tenant" ON public.document_branding_assets;
CREATE POLICY "Branding Assets Insert Tenant" ON public.document_branding_assets
  FOR INSERT TO authenticated
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND (
      (asset_scope IN ('ORGANIZATION_LOGO', 'LOGIN_BANNER') AND public.has_permission('ORG_SETTINGS_MANAGE'))
      OR (asset_scope = 'USER_AVATAR' AND owner_user_id = auth.uid()::text)
    )
  );

DROP POLICY IF EXISTS "Branding Assets Update Tenant" ON public.document_branding_assets;
CREATE POLICY "Branding Assets Update Tenant" ON public.document_branding_assets
  FOR UPDATE TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND (
      (asset_scope IN ('ORGANIZATION_LOGO', 'LOGIN_BANNER') AND public.has_permission('ORG_SETTINGS_MANAGE'))
      OR (asset_scope = 'USER_AVATAR' AND owner_user_id = auth.uid()::text)
    )
  )
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND (
      (asset_scope IN ('ORGANIZATION_LOGO', 'LOGIN_BANNER') AND public.has_permission('ORG_SETTINGS_MANAGE'))
      OR (asset_scope = 'USER_AVATAR' AND owner_user_id = auth.uid()::text)
    )
  );

DROP POLICY IF EXISTS "Branding Assets Delete Tenant" ON public.document_branding_assets;
CREATE POLICY "Branding Assets Delete Tenant" ON public.document_branding_assets
  FOR DELETE TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND (
      (asset_scope IN ('ORGANIZATION_LOGO', 'LOGIN_BANNER') AND public.has_permission('ORG_SETTINGS_MANAGE'))
      OR (asset_scope = 'USER_AVATAR' AND owner_user_id = auth.uid()::text)
    )
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.document_branding_assets TO authenticated;

-- 4. Audited Soft-Delete RPC for Quotations (preserves linked converted invoices)
CREATE OR REPLACE FUNCTION public.soft_delete_quotation(
  p_quote_id TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_org_id TEXT := public.current_user_org_id();
  v_actor TEXT := COALESCE(auth.uid()::text, current_user);
  v_quote RECORD;
BEGIN
  IF v_org_id IS NULL OR NOT public.has_permission('QUOTES_DELETE') THEN
    RAISE EXCEPTION 'Unauthorized to delete quotation' USING ERRCODE = '42501';
  END IF;

  SELECT id, organization_id, quote_number, linked_invoice_id, deleted_at
  INTO v_quote
  FROM public.quotations
  WHERE id = p_quote_id AND organization_id = v_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quotation not found in current organization' USING ERRCODE = 'P0002';
  END IF;

  IF v_quote.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'success', true,
      'alreadyDeleted', true,
      'quotationId', v_quote.id,
      'linkedInvoicePreserved', v_quote.linked_invoice_id IS NOT NULL
    );
  END IF;

  UPDATE public.quotations
  SET
    deleted_at = NOW(),
    deleted_by = v_actor,
    deletion_reason = NULLIF(TRIM(COALESCE(p_reason, '')), ''),
    updated_at = NOW()
  WHERE id = p_quote_id AND organization_id = v_org_id;

  RETURN jsonb_build_object(
    'success', true,
    'quotationId', v_quote.id,
    'quoteNumber', v_quote.quote_number,
    'linkedInvoicePreserved', v_quote.linked_invoice_id IS NOT NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.soft_delete_quotation(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.soft_delete_quotation(TEXT, TEXT) TO authenticated;

-- 5. Audited Soft-Delete RPC for Invoices (blocks deletion of posted/paid/credit-noted records)
CREATE OR REPLACE FUNCTION public.soft_delete_sale(
  p_sale_id TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_org_id TEXT := public.current_user_org_id();
  v_role TEXT := UPPER(COALESCE(public.current_user_role()::text, ''));
  v_actor TEXT := COALESCE(auth.uid()::text, current_user);
  v_sale RECORD;
  v_has_posted_gl BOOLEAN := FALSE;
  v_has_payment BOOLEAN := FALSE;
  v_has_credit_note BOOLEAN := FALSE;
BEGIN
  IF v_org_id IS NULL OR v_role NOT IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER') THEN
    RAISE EXCEPTION 'Unauthorized to delete invoice' USING ERRCODE = '42501';
  END IF;

  SELECT id, organization_id, invoice_number, payment_status, deleted_at
  INTO v_sale
  FROM public.sales
  WHERE id = p_sale_id AND organization_id = v_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found in current organization' USING ERRCODE = 'P0002';
  END IF;

  IF v_sale.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('success', true, 'alreadyDeleted', true, 'saleId', v_sale.id);
  END IF;

  IF to_regclass('public.journal_entries') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.journal_entries je
      WHERE je.organization_id = v_org_id
        AND je.status = 'POSTED'
        AND (je.source_id = v_sale.id OR je.reference_number = v_sale.invoice_number)
    ) INTO v_has_posted_gl;
  END IF;

  IF to_regclass('public.payments') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.payments p
      WHERE p.sale_id = v_sale.id
        AND UPPER(COALESCE(p.method::text, '')) <> 'CREDIT'
        AND COALESCE(p.amount, 0) > 0
    ) INTO v_has_payment;
  END IF;

  IF to_regclass('public.credit_notes') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.credit_notes cn
      WHERE cn.organization_id = v_org_id
        AND cn.invoice_id = v_sale.id
    ) INTO v_has_credit_note;
  END IF;

  IF v_has_posted_gl OR v_has_payment OR v_has_credit_note OR UPPER(COALESCE(v_sale.payment_status::text, '')) = 'REFUNDED' THEN
    RAISE EXCEPTION 'Invoice has accounting, payment, or credit-note dependencies. Use cancellation or credit-note workflow instead.'
      USING ERRCODE = '23503';
  END IF;

  UPDATE public.sales
  SET
    deleted_at = NOW(),
    deleted_by = v_actor,
    deletion_reason = NULLIF(TRIM(COALESCE(p_reason, '')), '')
  WHERE id = p_sale_id AND organization_id = v_org_id;

  RETURN jsonb_build_object('success', true, 'saleId', v_sale.id, 'invoiceNumber', v_sale.invoice_number);
END;
$$;

REVOKE ALL ON FUNCTION public.soft_delete_sale(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.soft_delete_sale(TEXT, TEXT) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
