-- ==============================================================================
-- SLATE POS — Additive Composite Performance Indexes for Tenant Queries
-- Migration: 20261202000001_performance_indexes_and_query_optimization.sql
--
-- Safety Guarantees:
-- 1. Purely additive & idempotent (CREATE INDEX IF NOT EXISTS wrapped safely).
-- 2. Zero DROP TABLE / DROP INDEX / TRUNCATE / RLS policy modifications.
-- 3. Matches exact organization_id + filter + ORDER BY columns used by
--    src/lib/supabase/* modular services.
-- ==============================================================================

BEGIN;

-- Core tenant operational catalog & master directory sort indexes
CREATE INDEX IF NOT EXISTS idx_products_org_name
  ON public.products (organization_id, name);

CREATE INDEX IF NOT EXISTS idx_products_org_type_name
  ON public.products (organization_id, item_type, name);

CREATE INDEX IF NOT EXISTS idx_customers_org_name
  ON public.customers (organization_id, name);

CREATE INDEX IF NOT EXISTS idx_suppliers_org_name
  ON public.suppliers (organization_id, name);

CREATE INDEX IF NOT EXISTS idx_stores_org_active_code
  ON public.stores (organization_id, is_active, code);

-- Core ledger & billing feed indexes matching organization-wide ORDER BY created_at DESC / date DESC
CREATE INDEX IF NOT EXISTS idx_sales_org_created
  ON public.sales (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_expenses_org_date
  ON public.expenses (organization_id, date DESC);

CREATE INDEX IF NOT EXISTS idx_quotations_org_only_created
  ON public.quotations (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_quotations_org_status_created
  ON public.quotations (organization_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_credit_notes_org_created
  ON public.credit_notes (organization_id, created_at DESC);

-- Extended procurement, banking & receipt indexes (guarded safely for schema parity)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'purchase_orders') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_purchase_orders_org_created ON public.purchase_orders (organization_id, created_at DESC)';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'goods_receipts') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_goods_receipts_org_created ON public.goods_receipts (organization_id, created_at DESC)';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'supplier_bills') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_supplier_bills_org_created ON public.supplier_bills (organization_id, created_at DESC)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_supplier_bills_org_status_created ON public.supplier_bills (organization_id, status, created_at DESC)';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'supplier_payments') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_supplier_payments_org_created ON public.supplier_payments (organization_id, created_at DESC)';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'bank_transactions') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_bank_transactions_org_created ON public.bank_transactions (organization_id, created_at DESC)';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'bank_accounts') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_bank_accounts_org_name ON public.bank_accounts (organization_id, account_name)';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'customer_receipts') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_customer_receipts_org_created ON public.customer_receipts (organization_id, created_at DESC)';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'coupons') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_coupons_org_code ON public.coupons (organization_id, code)';
  END IF;
END $$;

COMMIT;
