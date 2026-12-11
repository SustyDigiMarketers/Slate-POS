-- ==============================================================================
-- SLATE POS — Additive Migration: Scalable Indexes, Financial Report RPCs & Performance
-- Migration: 20261205000000_scalable_indexes_and_report_rpcs.sql
--
-- Safety Guarantees:
-- 1. Purely additive & idempotent (CREATE INDEX IF NOT EXISTS / CREATE OR REPLACE FUNCTION).
-- 2. Preserves 100% of existing tenant isolation, RLS policies, RBAC, and double-entry invariants.
-- 3. Adds optimized composite indexes for high-frequency cursor pagination, tenant filters,
--    barcode/SKU active lookups, and secure SQL aggregation RPCs.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. HIGH-FREQUENCY COMPOSITE & PARTIAL INDEXES
-- ------------------------------------------------------------------------------

-- Products & Barcodes
CREATE INDEX IF NOT EXISTS idx_products_org_updated_id
  ON public.products (organization_id, updated_at DESC, id);

CREATE INDEX IF NOT EXISTS idx_products_org_sku_lower_active
  ON public.products (organization_id, LOWER(sku))
  WHERE deleted_at IS NULL;

-- Customers
CREATE INDEX IF NOT EXISTS idx_customers_org_updated_id
  ON public.customers (organization_id, updated_at DESC, id);

CREATE INDEX IF NOT EXISTS idx_customers_org_phone_active
  ON public.customers (organization_id, phone)
  WHERE deleted_at IS NULL;

-- Suppliers
CREATE INDEX IF NOT EXISTS idx_suppliers_org_updated_id
  ON public.suppliers (organization_id, updated_at DESC, id);

-- Sales & Invoices
CREATE INDEX IF NOT EXISTS idx_sales_org_created_id
  ON public.sales (organization_id, created_at DESC, id);

CREATE INDEX IF NOT EXISTS idx_sales_org_customer_date
  ON public.sales (organization_id, customer_id, created_at DESC);

-- Stock Movements
CREATE INDEX IF NOT EXISTS idx_stock_movements_org_prod_ts
  ON public.stock_movements (organization_id, product_id, timestamp DESC);

-- General Ledger & Journals (Financial Reporting & Trial Balance Acceleration)
CREATE INDEX IF NOT EXISTS idx_gl_org_branch_date_acc
  ON public.general_ledger (organization_id, branch_id, entry_date DESC, account_id);

CREATE INDEX IF NOT EXISTS idx_gl_org_source_date
  ON public.general_ledger (organization_id, source_type, entry_date DESC);

CREATE INDEX IF NOT EXISTS idx_journals_org_status_date
  ON public.journal_entries (organization_id, status, entry_date DESC);

-- Bank Accounts & Transactions
CREATE INDEX IF NOT EXISTS idx_bank_transactions_org_account_date
  ON public.bank_transactions (organization_id, bank_account_id, transaction_date DESC);

-- Outbox Events (ensure next_retry_at exists before indexing)
ALTER TABLE public.sync_outbox
  ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_outbox_org_status_retry
  ON public.sync_outbox (organization_id, status, next_retry_at);

-- ------------------------------------------------------------------------------
-- 2. SECURE FINANCIAL SUMMARY AGGREGATION RPC
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_financial_summary_aggregates(
  p_org_id TEXT,
  p_branch_id TEXT DEFAULT NULL,
  p_start_date DATE DEFAULT NULL,
  p_end_date DATE DEFAULT NULL
)
RETURNS TABLE (
  account_id TEXT,
  account_code TEXT,
  account_name TEXT,
  account_class TEXT,
  account_group TEXT,
  normal_balance TEXT,
  opening_balance NUMERIC(15,2),
  period_debit NUMERIC(15,2),
  period_credit NUMERIC(15,2)
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_trusted_service_role() THEN
    IF auth.uid() IS NULL THEN
      RAISE EXCEPTION 'Authentication required to access financial summary.' USING ERRCODE = '42501';
    END IF;
    IF p_org_id IS DISTINCT FROM public.current_user_org()::TEXT THEN
      RAISE EXCEPTION 'Access Denied: Organization ID mismatch or unauthorized cross-tenant report access.' USING ERRCODE = '42501';
    END IF;
    IF NOT public.has_permission('REPORTS_FINANCIAL_VIEW') THEN
      RAISE EXCEPTION 'Access Denied: REPORTS_FINANCIAL_VIEW permission required.' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_start_date IS NOT NULL AND p_end_date IS NOT NULL AND p_start_date > p_end_date THEN
    RAISE EXCEPTION 'Invalid date range: start_date (%) cannot be after end_date (%).', p_start_date, p_end_date USING ERRCODE = '22023';
  END IF;

  IF p_branch_id IS NOT NULL AND p_branch_id <> 'ALL' THEN
    IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = p_branch_id AND organization_id = p_org_id) THEN
      RAISE EXCEPTION 'Invalid branch ID: store does not exist in specified organization.' USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN QUERY
  SELECT
    a.id AS account_id,
    a.code AS account_code,
    a.name AS account_name,
    a.account_class,
    a.account_group,
    a.normal_balance,
    a.opening_balance,
    COALESCE(SUM(g.debit), 0.00)::NUMERIC(15,2) AS period_debit,
    COALESCE(SUM(g.credit), 0.00)::NUMERIC(15,2) AS period_credit
  FROM public.chart_of_accounts a
  LEFT JOIN public.general_ledger g ON g.account_id = a.id
    AND g.organization_id = p_org_id
    AND (p_branch_id IS NULL OR p_branch_id = 'ALL' OR g.branch_id = p_branch_id)
    AND (p_start_date IS NULL OR g.entry_date >= p_start_date)
    AND (p_end_date IS NULL OR g.entry_date <= p_end_date)
  WHERE a.organization_id = p_org_id
  GROUP BY a.id, a.code, a.name, a.account_class, a.account_group, a.normal_balance, a.opening_balance
  ORDER BY a.code ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_financial_summary_aggregates(TEXT, TEXT, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_financial_summary_aggregates(TEXT, TEXT, DATE, DATE) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
