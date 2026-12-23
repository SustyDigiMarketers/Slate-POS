-- ============================================================================
-- SLATE POS — Idempotent Verification & Repair Migration for All Required Tables
-- Ensures user_preferences, banking, credit/debit notes, procurement, receipts,
-- and bulk audit tables match canonical Nov 20 / Nov 21 / Nov 28 schemas cleanly,
-- preserves all existing tenant rows, aligns RLS policies without relaxing RBAC,
-- refreshes grants/indexes, and reloads the PostgREST schema cache.
-- Safe to execute repeatedly on both existing Nov 28 DBs and partial/unmigrated DBs.
-- ============================================================================

BEGIN;

-- 0. Ensure organizations & products extensions exist
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS organization_slug TEXT,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS logo_url TEXT,
  ADD COLUMN IF NOT EXISTS login_banner_url TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_organizations_slug_unique
  ON public.organizations (LOWER(organization_slug))
  WHERE organization_slug IS NOT NULL;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS item_type TEXT NOT NULL DEFAULT 'PRODUCT',
  ADD COLUMN IF NOT EXISTS sac_code TEXT,
  ADD COLUMN IF NOT EXISTS barcode_type TEXT DEFAULT 'EAN13',
  ADD COLUMN IF NOT EXISTS barcode_source TEXT DEFAULT 'MANUAL',
  ADD COLUMN IF NOT EXISTS track_inventory BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS reorder_level NUMERIC NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS branch_availability JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS image_url TEXT,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

-- 1. Guarantee canonical bump_version_and_updated_at trigger helper exists
CREATE OR REPLACE FUNCTION public.bump_version_and_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := NOW();
  NEW.version := COALESCE(OLD.version, 1) + 1;
  RETURN NEW;
END;
$$;

-- 2. Canonical user_preferences table + non-destructive repair for drifted schemas
CREATE TABLE IF NOT EXISTS public.user_preferences (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  auth_user_id UUID,
  user_id TEXT NOT NULL,
  quote_preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
  custom_preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
  drafts JSONB NOT NULL DEFAULT '{}'::jsonb,
  fiscal_year VARCHAR(32),
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_user_prefs_org_user UNIQUE (organization_id, user_id)
);

DO $$
DECLARE
  v_user_id_type TEXT;
  v_pk_name TEXT;
  v_pk_col TEXT;
BEGIN
  -- Drop potentially incompatible legacy/drifted policies before repairing column types
  DROP POLICY IF EXISTS user_preferences_own_or_org ON public.user_preferences;
  DROP POLICY IF EXISTS "User Preferences Select Policy" ON public.user_preferences;
  DROP POLICY IF EXISTS "User Preferences Insert Policy" ON public.user_preferences;
  DROP POLICY IF EXISTS "User Preferences Update Policy" ON public.user_preferences;
  DROP POLICY IF EXISTS "User Preferences Delete Policy" ON public.user_preferences;

  -- Add any missing canonical columns additively without losing existing data
  ALTER TABLE public.user_preferences
    ADD COLUMN IF NOT EXISTS id TEXT,
    ADD COLUMN IF NOT EXISTS organization_id TEXT,
    ADD COLUMN IF NOT EXISTS auth_user_id UUID,
    ADD COLUMN IF NOT EXISTS quote_preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS custom_preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS drafts JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS fiscal_year VARCHAR(32),
    ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

  -- If an earlier partial migration created user_id as UUID, preserve auth_user_id and convert user_id to TEXT
  SELECT data_type INTO v_user_id_type
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'user_preferences'
    AND column_name = 'user_id';

  IF v_user_id_type = 'uuid' THEN
    -- Drop old primary key if it was defined on user_id
    SELECT tc.constraint_name, kcu.column_name
      INTO v_pk_name, v_pk_col
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON tc.constraint_name = kcu.constraint_name
     AND tc.table_schema = kcu.table_schema
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'user_preferences'
      AND tc.constraint_type = 'PRIMARY KEY'
    LIMIT 1;

    IF v_pk_name IS NOT NULL AND v_pk_col = 'user_id' THEN
      EXECUTE format('ALTER TABLE public.user_preferences DROP CONSTRAINT %I', v_pk_name);
    END IF;

    UPDATE public.user_preferences
       SET auth_user_id = COALESCE(auth_user_id, user_id)
     WHERE auth_user_id IS NULL;

    ALTER TABLE public.user_preferences
      ALTER COLUMN user_id TYPE TEXT USING user_id::text;
  END IF;

  -- Deterministic backfill of missing user_id from auth_user_id when available
  UPDATE public.user_preferences
     SET user_id = auth_user_id::text
   WHERE (user_id IS NULL OR TRIM(user_id) = '')
     AND auth_user_id IS NOT NULL;

  -- Halt safely with diagnostic if any row lacks mandatory org/user ownership for deterministic PK reconciliation
  IF EXISTS (
    SELECT 1 FROM public.user_preferences
    WHERE (id IS NULL OR TRIM(id) = '')
      AND (organization_id IS NULL OR TRIM(organization_id) = '' OR user_id IS NULL OR TRIM(user_id) = '')
  ) THEN
    RAISE EXCEPTION 'Migration halted safely: public.user_preferences contains rows with missing id and incomplete organization_id/user_id ownership. Reconcile before retrying.';
  END IF;

  -- Check duplicate (organization_id, user_id) rows BEFORE attempting deterministic id backfill or unique constraint creation
  IF EXISTS (
    SELECT 1 FROM public.user_preferences
    WHERE organization_id IS NOT NULL AND user_id IS NOT NULL
    GROUP BY organization_id, user_id
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Migration halted safely: duplicate (organization_id, user_id) rows detected in public.user_preferences. Reconcile duplicates manually before applying uq_user_prefs_org_user.';
  END IF;

  -- Deterministically backfill canonical id without deleting or randomizing records
  UPDATE public.user_preferences
     SET id = organization_id || '_' || user_id
   WHERE (id IS NULL OR TRIM(id) = '')
     AND organization_id IS NOT NULL
     AND user_id IS NOT NULL;

  IF EXISTS (
    SELECT 1 FROM public.user_preferences WHERE id IS NULL OR TRIM(id) = ''
  ) THEN
    RAISE EXCEPTION 'Migration halted safely: public.user_preferences still contains NULL or empty id values after deterministic backfill.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_preferences
    GROUP BY id
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Migration halted safely: duplicate id values detected in public.user_preferences.';
  END IF;

  ALTER TABLE public.user_preferences
    ALTER COLUMN id SET NOT NULL;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints
    WHERE table_schema = 'public'
      AND table_name = 'user_preferences'
      AND constraint_type = 'PRIMARY KEY'
  ) THEN
    ALTER TABLE public.user_preferences ADD PRIMARY KEY (id);
  END IF;

  -- Ensure UNIQUE (organization_id, user_id) constraint exists for ON CONFLICT upserts
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.user_preferences'::regclass
      AND conname = 'uq_user_prefs_org_user'
  ) THEN
    -- If another unique constraint/index doesn't already cover (organization_id, user_id), create canonical constraint
    IF NOT EXISTS (
      SELECT 1
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = 'user_preferences'
        AND indexdef ILIKE '%(organization_id, user_id)%'
    ) THEN
      ALTER TABLE public.user_preferences
        ADD CONSTRAINT uq_user_prefs_org_user UNIQUE (organization_id, user_id);
    END IF;
  END IF;

  -- Ensure version + updated_at trigger is attached
  DROP TRIGGER IF EXISTS trg_user_preferences_bump_version ON public.user_preferences;
  CREATE TRIGGER trg_user_preferences_bump_version
    BEFORE UPDATE ON public.user_preferences
    FOR EACH ROW EXECUTE FUNCTION public.bump_version_and_updated_at();
END $$;

-- 3. Guarantee canonical Financial, Procurement & Bulk Tables exist and have every required column
CREATE TABLE IF NOT EXISTS public.bank_accounts (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES public.stores(id),
  account_name TEXT NOT NULL,
  account_holder_name TEXT NOT NULL DEFAULT '',
  account_number TEXT NOT NULL DEFAULT '0000',
  bank_name TEXT NOT NULL,
  ifsc_code TEXT NOT NULL DEFAULT '',
  branch_name TEXT,
  account_type TEXT NOT NULL DEFAULT 'CURRENT',
  opening_balance NUMERIC(15, 2) NOT NULL DEFAULT 0,
  current_balance NUMERIC(15, 2) NOT NULL DEFAULT 0,
  is_primary BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  notes TEXT,
  version INT NOT NULL DEFAULT 1,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.bank_accounts
  ADD COLUMN IF NOT EXISTS account_holder_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS account_number TEXT NOT NULL DEFAULT '0000',
  ADD COLUMN IF NOT EXISTS branch_name TEXT,
  ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS notes TEXT,
  ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  ALTER TABLE public.bank_accounts DROP CONSTRAINT IF EXISTS bank_accounts_account_type_check;
  ALTER TABLE public.bank_accounts ADD CONSTRAINT bank_accounts_account_type_check
    CHECK (account_type IN ('CURRENT', 'SAVINGS', 'OVERDRAFT', 'CASH_CREDIT', 'CASH', 'CASH_DRAWER', 'OD_CC'));
END $$;

CREATE TABLE IF NOT EXISTS public.bank_transactions (
  id TEXT PRIMARY KEY,
  transaction_number TEXT NOT NULL UNIQUE,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES public.stores(id),
  bank_account_id TEXT NOT NULL REFERENCES public.bank_accounts(id) ON DELETE RESTRICT,
  bank_account_name TEXT NOT NULL DEFAULT 'Bank Account',
  type TEXT NOT NULL DEFAULT 'DEPOSIT',
  amount NUMERIC(15, 2) NOT NULL,
  balance_before NUMERIC(15, 2) NOT NULL DEFAULT 0,
  balance_after NUMERIC(15, 2) NOT NULL DEFAULT 0,
  transaction_date DATE NOT NULL DEFAULT CURRENT_DATE,
  reference_number TEXT,
  description TEXT,
  category TEXT NOT NULL DEFAULT 'General',
  payee_payer TEXT,
  status TEXT NOT NULL DEFAULT 'COMPLETED',
  reversal_reason TEXT,
  reversed_at TIMESTAMPTZ,
  reversal_transaction_id TEXT,
  transfer_to_account_id TEXT REFERENCES public.bank_accounts(id),
  transfer_from_account_id TEXT REFERENCES public.bank_accounts(id),
  initiated_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.bank_transactions
  ADD COLUMN IF NOT EXISTS transaction_number TEXT,
  ADD COLUMN IF NOT EXISTS bank_account_name TEXT NOT NULL DEFAULT 'Bank Account',
  ADD COLUMN IF NOT EXISTS balance_before NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS balance_after NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'General',
  ADD COLUMN IF NOT EXISTS payee_payer TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'COMPLETED',
  ADD COLUMN IF NOT EXISTS reversal_reason TEXT,
  ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reversal_transaction_id TEXT,
  ADD COLUMN IF NOT EXISTS transfer_to_account_id TEXT,
  ADD COLUMN IF NOT EXISTS transfer_from_account_id TEXT,
  ADD COLUMN IF NOT EXISTS initiated_by TEXT NOT NULL DEFAULT 'system',
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE TABLE IF NOT EXISTS public.credit_notes (
  id TEXT PRIMARY KEY,
  credit_note_number TEXT NOT NULL UNIQUE,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES public.stores(id),
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL DEFAULT 'Walk-in Customer',
  customer_gstin TEXT,
  invoice_id TEXT,
  invoice_number TEXT,
  subtotal NUMERIC(15, 2) NOT NULL DEFAULT 0,
  taxable_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  cgst_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  sgst_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  igst_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  total_tax NUMERIC(15, 2) NOT NULL DEFAULT 0,
  total_credit_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  allocated_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  remaining_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT 'Sales Return',
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'ISSUED',
  restock_inventory BOOLEAN NOT NULL DEFAULT true,
  idempotency_key VARCHAR(128),
  version INT NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_by_name TEXT,
  approved_by TEXT,
  approved_by_name TEXT,
  approved_at TIMESTAMPTZ,
  issued_by TEXT,
  issued_by_name TEXT,
  issue_date DATE DEFAULT CURRENT_DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

ALTER TABLE public.credit_notes
  ADD COLUMN IF NOT EXISTS invoice_id TEXT,
  ADD COLUMN IF NOT EXISTS total_tax NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS allocated_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS remaining_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128),
  ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS created_by_name TEXT,
  ADD COLUMN IF NOT EXISTS approved_by_name TEXT,
  ADD COLUMN IF NOT EXISTS issued_by TEXT,
  ADD COLUMN IF NOT EXISTS issued_by_name TEXT,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE TABLE IF NOT EXISTS public.credit_note_items (
  id TEXT PRIMARY KEY,
  credit_note_id TEXT NOT NULL REFERENCES public.credit_notes(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  quantity NUMERIC(12, 3) NOT NULL DEFAULT 1,
  unit_price NUMERIC(15, 2) NOT NULL DEFAULT 0,
  taxable_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  tax_rate NUMERIC(5, 2) NOT NULL DEFAULT 0,
  cgst_rate NUMERIC(5, 2) DEFAULT 0,
  cgst_amount NUMERIC(15, 2) DEFAULT 0,
  sgst_rate NUMERIC(5, 2) DEFAULT 0,
  sgst_amount NUMERIC(15, 2) DEFAULT 0,
  igst_rate NUMERIC(5, 2) DEFAULT 0,
  igst_amount NUMERIC(15, 2) DEFAULT 0,
  total NUMERIC(15, 2) NOT NULL DEFAULT 0
);

ALTER TABLE public.credit_note_items
  ADD COLUMN IF NOT EXISTS cgst_rate NUMERIC(5, 2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sgst_rate NUMERIC(5, 2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS igst_rate NUMERIC(5, 2) DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.customer_receipts (
  id TEXT PRIMARY KEY,
  receipt_number TEXT NOT NULL,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES public.stores(id),
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  amount NUMERIC(15, 2) NOT NULL,
  allocated_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  unallocated_advance NUMERIC(15, 2) NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'UPI',
  bank_account_id TEXT,
  bank_account_name TEXT,
  receipt_date DATE NOT NULL DEFAULT CURRENT_DATE,
  reference_number TEXT,
  notes TEXT,
  allocations JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'COMPLETED',
  reversal_reason TEXT,
  reversed_at TIMESTAMPTZ,
  reversed_by TEXT,
  journal_entry_id TEXT,
  journal_number TEXT,
  idempotency_key VARCHAR(128),
  created_by TEXT NOT NULL DEFAULT 'system',
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_customer_receipt_org_number UNIQUE (organization_id, receipt_number)
);

ALTER TABLE public.customer_receipts
  ADD COLUMN IF NOT EXISTS allocated_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS unallocated_advance NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS bank_account_name TEXT,
  ADD COLUMN IF NOT EXISTS allocations JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS reversal_reason TEXT,
  ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reversed_by TEXT,
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128),
  ADD COLUMN IF NOT EXISTS created_by_name TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE TABLE IF NOT EXISTS public.purchase_orders (
  id TEXT PRIMARY KEY,
  po_number TEXT NOT NULL UNIQUE,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES public.stores(id),
  supplier_id TEXT NOT NULL,
  supplier_name TEXT NOT NULL,
  supplier_gstin TEXT,
  order_date DATE NOT NULL DEFAULT CURRENT_DATE,
  expected_delivery_date DATE,
  subtotal NUMERIC(15, 2) NOT NULL DEFAULT 0,
  tax_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  discount_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  additional_charges NUMERIC(15, 2) NOT NULL DEFAULT 0,
  grand_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  received_total NUMERIC(12, 3) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ORDERED',
  notes TEXT,
  idempotency_key VARCHAR(128),
  version INT NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

ALTER TABLE public.purchase_orders
  ADD COLUMN IF NOT EXISTS expected_delivery_date DATE,
  ADD COLUMN IF NOT EXISTS tax_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS additional_charges NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS received_total NUMERIC(12, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128),
  ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS created_by_name TEXT,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE TABLE IF NOT EXISTS public.purchase_order_items (
  id TEXT PRIMARY KEY,
  purchase_order_id TEXT NOT NULL REFERENCES public.purchase_orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  ordered_quantity NUMERIC(12, 3) NOT NULL DEFAULT 1,
  received_quantity NUMERIC(12, 3) NOT NULL DEFAULT 0,
  unit_price NUMERIC(15, 2) NOT NULL DEFAULT 0,
  tax_rate NUMERIC(5, 2) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  total NUMERIC(15, 2) NOT NULL DEFAULT 0
);

ALTER TABLE public.purchase_order_items
  ADD COLUMN IF NOT EXISTS ordered_quantity NUMERIC(12, 3) NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS received_quantity NUMERIC(12, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS unit_price NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(15, 2) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.goods_receipts (
  id TEXT PRIMARY KEY,
  grn_number TEXT NOT NULL UNIQUE,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES public.stores(id),
  purchase_order_id TEXT,
  po_number TEXT,
  supplier_id TEXT NOT NULL,
  supplier_name TEXT NOT NULL,
  received_date DATE NOT NULL DEFAULT CURRENT_DATE,
  received_by TEXT NOT NULL DEFAULT 'system',
  received_by_name TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.goods_receipts
  ADD COLUMN IF NOT EXISTS received_date DATE NOT NULL DEFAULT CURRENT_DATE,
  ADD COLUMN IF NOT EXISTS received_by TEXT NOT NULL DEFAULT 'system',
  ADD COLUMN IF NOT EXISTS received_by_name TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE TABLE IF NOT EXISTS public.goods_receipt_items (
  id TEXT PRIMARY KEY,
  goods_receipt_id TEXT NOT NULL REFERENCES public.goods_receipts(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  quantity_received NUMERIC(12, 3) NOT NULL DEFAULT 1,
  unit_price NUMERIC(15, 2) NOT NULL DEFAULT 0,
  batch_number TEXT,
  expiry_date TEXT
);

ALTER TABLE public.goods_receipt_items
  ADD COLUMN IF NOT EXISTS quantity_received NUMERIC(12, 3) NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS unit_price NUMERIC(15, 2) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.supplier_bills (
  id TEXT PRIMARY KEY,
  bill_number TEXT NOT NULL UNIQUE,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES public.stores(id),
  purchase_order_id TEXT,
  po_number TEXT,
  goods_receipt_id TEXT,
  grn_number TEXT,
  supplier_id TEXT NOT NULL,
  supplier_name TEXT NOT NULL,
  supplier_gstin TEXT,
  bill_date DATE NOT NULL DEFAULT CURRENT_DATE,
  due_date DATE,
  subtotal NUMERIC(15, 2) NOT NULL DEFAULT 0,
  taxable_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  gst_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  discount_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  additional_charges NUMERIC(15, 2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  paid_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  outstanding_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PENDING',
  notes TEXT,
  idempotency_key VARCHAR(128),
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

ALTER TABLE public.supplier_bills
  ADD COLUMN IF NOT EXISTS po_number TEXT,
  ADD COLUMN IF NOT EXISTS grn_number TEXT,
  ADD COLUMN IF NOT EXISTS discount_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS additional_charges NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS outstanding_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128),
  ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE TABLE IF NOT EXISTS public.supplier_payments (
  id TEXT PRIMARY KEY,
  payment_number TEXT NOT NULL UNIQUE,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES public.stores(id),
  supplier_id TEXT NOT NULL,
  supplier_name TEXT NOT NULL,
  supplier_bill_id TEXT,
  bill_number TEXT,
  amount NUMERIC(15, 2) NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'BANK',
  bank_account_id TEXT,
  bank_account_name TEXT,
  payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  reference_number TEXT,
  notes TEXT,
  allocated_bills JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_advance BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'COMPLETED',
  reversal_reason TEXT,
  reversed_at TIMESTAMPTZ,
  reversed_by TEXT,
  idempotency_key VARCHAR(128),
  created_by TEXT NOT NULL DEFAULT 'system',
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  ALTER TABLE public.supplier_payments ALTER COLUMN supplier_bill_id DROP NOT NULL;
  ALTER TABLE public.supplier_payments ALTER COLUMN bill_number DROP NOT NULL;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

ALTER TABLE public.supplier_payments
  ADD COLUMN IF NOT EXISTS bank_account_name TEXT,
  ADD COLUMN IF NOT EXISTS allocated_bills JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS is_advance BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'COMPLETED',
  ADD COLUMN IF NOT EXISTS reversal_reason TEXT,
  ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reversed_by TEXT,
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128),
  ADD COLUMN IF NOT EXISTS created_by_name TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE TABLE IF NOT EXISTS public.debit_notes (
  id TEXT PRIMARY KEY,
  debit_note_number TEXT NOT NULL,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES public.stores(id),
  supplier_id TEXT NOT NULL,
  supplier_name TEXT NOT NULL,
  supplier_gstin TEXT,
  supplier_bill_id TEXT,
  bill_number TEXT,
  subtotal NUMERIC(15, 2) NOT NULL DEFAULT 0,
  taxable_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  cgst_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  sgst_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  igst_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  gst_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
  total_debit_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT 'Purchase Return',
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  reduce_inventory BOOLEAN NOT NULL DEFAULT true,
  issue_date DATE NOT NULL DEFAULT CURRENT_DATE,
  journal_entry_id TEXT,
  journal_number TEXT,
  idempotency_key VARCHAR(128),
  version INT NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_by_name TEXT,
  approved_by TEXT,
  approved_by_name TEXT,
  approved_at TIMESTAMPTZ,
  cancelled_by TEXT,
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  CONSTRAINT uq_debit_note_org_number UNIQUE (organization_id, debit_note_number)
);

ALTER TABLE public.debit_notes
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128),
  ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS approved_by TEXT,
  ADD COLUMN IF NOT EXISTS approved_by_name TEXT,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by TEXT,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE TABLE IF NOT EXISTS public.debit_note_items (
  id TEXT PRIMARY KEY,
  debit_note_id TEXT NOT NULL REFERENCES public.debit_notes(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  sku TEXT,
  hsn TEXT,
  quantity NUMERIC(12, 3) NOT NULL DEFAULT 1,
  unit_price NUMERIC(15, 2) NOT NULL DEFAULT 0,
  taxable_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  tax_rate NUMERIC(5, 2) NOT NULL DEFAULT 0,
  cgst_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  sgst_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  igst_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
  total NUMERIC(15, 2) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.bulk_import_batches (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES public.stores(id),
  target TEXT NOT NULL,
  file_name TEXT NOT NULL,
  total_rows INTEGER NOT NULL DEFAULT 0,
  valid_rows INTEGER NOT NULL DEFAULT 0,
  error_rows INTEGER NOT NULL DEFAULT 0,
  imported_rows INTEGER NOT NULL DEFAULT 0,
  updated_rows INTEGER NOT NULL DEFAULT 0,
  skipped_duplicates INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'COMMITTED',
  requires_approval BOOLEAN NOT NULL DEFAULT false,
  journal_entry_id TEXT,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_by_name TEXT,
  approved_by TEXT,
  approved_by_name TEXT,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.bulk_import_batches
  ADD COLUMN IF NOT EXISTS updated_rows INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS skipped_duplicates INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rejected_rows INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS confirmed_rows INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS queued_rows INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS journal_entry_id TEXT,
  ADD COLUMN IF NOT EXISTS created_by_name TEXT,
  ADD COLUMN IF NOT EXISTS approved_by_name TEXT;

DO $$
BEGIN
  ALTER TABLE public.bulk_import_batches DROP CONSTRAINT IF EXISTS bulk_import_batches_target_check;
  ALTER TABLE public.bulk_import_batches ADD CONSTRAINT bulk_import_batches_target_check CHECK (
    target IN (
      'PRODUCTS_PRICING_GST', 'PRODUCTS', 'PRODUCT_PRICING', 'TAX_CLASSIFICATIONS',
      'ACCOUNT_CLASSIFICATIONS', 'CUSTOMERS', 'SUPPLIERS', 'BANK_ACCOUNTS',
      'CHART_OF_ACCOUNTS', 'OPENING_BALANCES', 'EXPENSES', 'SUPPLIER_BILLS'
    )
  );

  ALTER TABLE public.bulk_import_batches DROP CONSTRAINT IF EXISTS bulk_import_batches_status_check;
  ALTER TABLE public.bulk_import_batches ADD CONSTRAINT bulk_import_batches_status_check CHECK (
    status IN (
      'PREVIEW', 'APPROVED', 'COMMITTED', 'PARTIALLY_COMMITTED', 'PENDING_SYNC',
      'QUEUED', 'PARTIAL', 'VALIDATED', 'PENDING_APPROVAL', 'COMPLETED', 'FAILED', 'CANCELLED'
    )
  );
END $$;

CREATE TABLE IF NOT EXISTS public.bulk_import_errors (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES public.bulk_import_batches(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  row_number INTEGER NOT NULL,
  field TEXT NOT NULL DEFAULT 'unknown',
  message TEXT NOT NULL DEFAULT 'Validation error',
  raw_value TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.bulk_import_errors
  ADD COLUMN IF NOT EXISTS field TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS message TEXT NOT NULL DEFAULT 'Validation error',
  ADD COLUMN IF NOT EXISTS raw_value TEXT,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 4. Performance Indexes for Tenant Sync & Financial Queries
CREATE INDEX IF NOT EXISTS idx_user_preferences_org ON public.user_preferences (organization_id);
CREATE INDEX IF NOT EXISTS idx_bank_accounts_org_upd ON public.bank_accounts (organization_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_bank_tx_org_upd ON public.bank_transactions (organization_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_credit_notes_org_upd ON public.credit_notes (organization_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_receipts_org_upd ON public.customer_receipts (organization_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_org_upd ON public.purchase_orders (organization_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_goods_receipts_org_upd ON public.goods_receipts (organization_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_supplier_bills_org_upd ON public.supplier_bills (organization_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_supplier_payments_org_upd ON public.supplier_payments (organization_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_debit_notes_org_upd ON public.debit_notes (organization_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_bulk_batches_org_created ON public.bulk_import_batches (organization_id, created_at DESC);

-- 5. Enable Row Level Security on every table
ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_note_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goods_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goods_receipt_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.debit_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.debit_note_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bulk_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bulk_import_errors ENABLE ROW LEVEL SECURITY;

-- 6. Strict Tenant-Scoped & RBAC-Safe RLS Policies (no permissive bypass policies)
-- user_preferences: UUID & TEXT user_id safe, strictly scoped to active user's organization & profile
DROP POLICY IF EXISTS user_preferences_own_or_org ON public.user_preferences;
DROP POLICY IF EXISTS "User Preferences Select Policy" ON public.user_preferences;
DROP POLICY IF EXISTS "User Preferences Insert Policy" ON public.user_preferences;
DROP POLICY IF EXISTS "User Preferences Update Policy" ON public.user_preferences;
DROP POLICY IF EXISTS "User Preferences Delete Policy" ON public.user_preferences;

CREATE POLICY "User Preferences Select Policy" ON public.user_preferences
  FOR SELECT TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND (
      auth_user_id = auth.uid()
      OR user_id = auth.uid()::text
      OR EXISTS (
        SELECT 1 FROM public.user_profiles up
        WHERE up.id = user_preferences.user_id
          AND up.auth_user_id = auth.uid()
          AND up.organization_id = public.current_user_org_id()
      )
    )
  );

CREATE POLICY "User Preferences Insert Policy" ON public.user_preferences
  FOR INSERT TO authenticated
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND (
      auth_user_id = auth.uid()
      OR user_id = auth.uid()::text
      OR EXISTS (
        SELECT 1 FROM public.user_profiles up
        WHERE up.id = user_preferences.user_id
          AND up.auth_user_id = auth.uid()
          AND up.organization_id = public.current_user_org_id()
      )
    )
  );

CREATE POLICY "User Preferences Update Policy" ON public.user_preferences
  FOR UPDATE TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND (
      auth_user_id = auth.uid()
      OR user_id = auth.uid()::text
      OR EXISTS (
        SELECT 1 FROM public.user_profiles up
        WHERE up.id = user_preferences.user_id
          AND up.auth_user_id = auth.uid()
          AND up.organization_id = public.current_user_org_id()
      )
    )
  )
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND (
      auth_user_id = auth.uid()
      OR user_id = auth.uid()::text
      OR EXISTS (
        SELECT 1 FROM public.user_profiles up
        WHERE up.id = user_preferences.user_id
          AND up.auth_user_id = auth.uid()
          AND up.organization_id = public.current_user_org_id()
      )
    )
  );

CREATE POLICY "User Preferences Delete Policy" ON public.user_preferences
  FOR DELETE TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND (
      auth_user_id = auth.uid()
      OR user_id = auth.uid()::text
      OR EXISTS (
        SELECT 1 FROM public.user_profiles up
        WHERE up.id = user_preferences.user_id
          AND up.auth_user_id = auth.uid()
          AND up.organization_id = public.current_user_org_id()
      )
    )
  );

-- Remove broad permissive *_org_isolation policies from earlier draft and enforce canonical RBAC + tenant policies
DO $$
DECLARE
  v_has_rbac BOOLEAN;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM pg_proc
    WHERE proname = 'has_permission'
      AND pronamespace = 'public'::regnamespace
  ) INTO v_has_rbac;

  DROP POLICY IF EXISTS bank_accounts_org_isolation ON public.bank_accounts;
  DROP POLICY IF EXISTS bank_transactions_org_isolation ON public.bank_transactions;
  DROP POLICY IF EXISTS credit_notes_org_isolation ON public.credit_notes;
  DROP POLICY IF EXISTS credit_note_items_org_isolation ON public.credit_note_items;
  DROP POLICY IF EXISTS customer_receipts_org_isolation ON public.customer_receipts;
  DROP POLICY IF EXISTS purchase_orders_org_isolation ON public.purchase_orders;
  DROP POLICY IF EXISTS purchase_order_items_org_isolation ON public.purchase_order_items;
  DROP POLICY IF EXISTS goods_receipts_org_isolation ON public.goods_receipts;
  DROP POLICY IF EXISTS goods_receipt_items_org_isolation ON public.goods_receipt_items;
  DROP POLICY IF EXISTS supplier_bills_org_isolation ON public.supplier_bills;
  DROP POLICY IF EXISTS supplier_payments_org_isolation ON public.supplier_payments;
  DROP POLICY IF EXISTS debit_notes_org_isolation ON public.debit_notes;
  DROP POLICY IF EXISTS debit_note_items_org_isolation ON public.debit_note_items;
  DROP POLICY IF EXISTS bulk_import_batches_org_isolation ON public.bulk_import_batches;
  DROP POLICY IF EXISTS bulk_import_errors_org_isolation ON public.bulk_import_errors;

  DROP POLICY IF EXISTS "Tenant isolation for bank_accounts" ON public.bank_accounts;
  DROP POLICY IF EXISTS "Tenant isolation for bank_transactions" ON public.bank_transactions;
  DROP POLICY IF EXISTS "Tenant isolation for credit_notes" ON public.credit_notes;
  DROP POLICY IF EXISTS "Tenant isolation for credit_note_items" ON public.credit_note_items;
  DROP POLICY IF EXISTS "Tenant isolation for customer_receipts" ON public.customer_receipts;
  DROP POLICY IF EXISTS "Tenant isolation for purchase_orders" ON public.purchase_orders;
  DROP POLICY IF EXISTS "Tenant isolation for purchase_order_items" ON public.purchase_order_items;
  DROP POLICY IF EXISTS "Tenant isolation for goods_receipts" ON public.goods_receipts;
  DROP POLICY IF EXISTS "Tenant isolation for goods_receipt_items" ON public.goods_receipt_items;
  DROP POLICY IF EXISTS "Tenant isolation for supplier_bills" ON public.supplier_bills;
  DROP POLICY IF EXISTS "Tenant isolation for supplier_payments" ON public.supplier_payments;
  DROP POLICY IF EXISTS "Tenant isolation for debit_notes" ON public.debit_notes;
  DROP POLICY IF EXISTS "Tenant isolation for debit_note_items" ON public.debit_note_items;
  DROP POLICY IF EXISTS "Tenant isolation for bulk_import_batches" ON public.bulk_import_batches;
  DROP POLICY IF EXISTS "Tenant isolation for bulk_import_errors" ON public.bulk_import_errors;

  IF v_has_rbac THEN
    CREATE POLICY "Tenant isolation for bank_accounts" ON public.bank_accounts
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_VIEW'))
      WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_MANAGE'));

    CREATE POLICY "Tenant isolation for bank_transactions" ON public.bank_transactions
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_VIEW'))
      WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('BANKING_MANAGE'));

    CREATE POLICY "Tenant isolation for credit_notes" ON public.credit_notes
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id() AND public.has_permission('CREDIT_NOTES_MANAGE'))
      WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('CREDIT_NOTES_MANAGE'));

    CREATE POLICY "Tenant isolation for credit_note_items" ON public.credit_note_items
      FOR ALL TO authenticated
      USING (
        public.has_permission('CREDIT_NOTES_MANAGE')
        AND EXISTS (
          SELECT 1 FROM public.credit_notes cn
          WHERE cn.id = credit_note_items.credit_note_id
            AND cn.organization_id = public.current_user_org_id()
        )
      )
      WITH CHECK (
        public.has_permission('CREDIT_NOTES_MANAGE')
        AND EXISTS (
          SELECT 1 FROM public.credit_notes cn
          WHERE cn.id = credit_note_items.credit_note_id
            AND cn.organization_id = public.current_user_org_id()
        )
      );

    CREATE POLICY "Tenant isolation for customer_receipts" ON public.customer_receipts
      FOR ALL TO authenticated
      USING (
        organization_id = public.current_user_org_id()
        AND (public.has_permission('PAYMENTS_VIEW') OR public.has_permission('SALES_VIEW'))
      )
      WITH CHECK (
        organization_id = public.current_user_org_id()
        AND public.has_permission('PAYMENTS_COLLECT')
      );

    CREATE POLICY "Tenant isolation for purchase_orders" ON public.purchase_orders
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id() AND public.has_permission('PURCHASE_ORDERS_MANAGE'))
      WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('PURCHASE_ORDERS_MANAGE'));

    CREATE POLICY "Tenant isolation for purchase_order_items" ON public.purchase_order_items
      FOR ALL TO authenticated
      USING (
        public.has_permission('PURCHASE_ORDERS_MANAGE')
        AND EXISTS (
          SELECT 1 FROM public.purchase_orders po
          WHERE po.id = purchase_order_items.purchase_order_id
            AND po.organization_id = public.current_user_org_id()
        )
      )
      WITH CHECK (
        public.has_permission('PURCHASE_ORDERS_MANAGE')
        AND EXISTS (
          SELECT 1 FROM public.purchase_orders po
          WHERE po.id = purchase_order_items.purchase_order_id
            AND po.organization_id = public.current_user_org_id()
        )
      );

    CREATE POLICY "Tenant isolation for goods_receipts" ON public.goods_receipts
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id() AND public.has_permission('GOODS_RECEIPTS_MANAGE'))
      WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('GOODS_RECEIPTS_MANAGE'));

    CREATE POLICY "Tenant isolation for goods_receipt_items" ON public.goods_receipt_items
      FOR ALL TO authenticated
      USING (
        public.has_permission('GOODS_RECEIPTS_MANAGE')
        AND EXISTS (
          SELECT 1 FROM public.goods_receipts gr
          WHERE gr.id = goods_receipt_items.goods_receipt_id
            AND gr.organization_id = public.current_user_org_id()
        )
      )
      WITH CHECK (
        public.has_permission('GOODS_RECEIPTS_MANAGE')
        AND EXISTS (
          SELECT 1 FROM public.goods_receipts gr
          WHERE gr.id = goods_receipt_items.goods_receipt_id
            AND gr.organization_id = public.current_user_org_id()
        )
      );

    CREATE POLICY "Tenant isolation for supplier_bills" ON public.supplier_bills
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id() AND public.has_permission('SUPPLIER_BILLS_MANAGE'))
      WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('SUPPLIER_BILLS_MANAGE'));

    CREATE POLICY "Tenant isolation for supplier_payments" ON public.supplier_payments
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id() AND public.has_permission('SUPPLIER_BILLS_MANAGE'))
      WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('SUPPLIER_BILLS_MANAGE'));

    CREATE POLICY "Tenant isolation for debit_notes" ON public.debit_notes
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id() AND public.has_permission('DEBIT_NOTES_MANAGE'))
      WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('DEBIT_NOTES_MANAGE'));

    CREATE POLICY "Tenant isolation for debit_note_items" ON public.debit_note_items
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id() AND public.has_permission('DEBIT_NOTES_MANAGE'))
      WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('DEBIT_NOTES_MANAGE'));

    CREATE POLICY "Tenant isolation for bulk_import_batches" ON public.bulk_import_batches
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id() AND public.has_permission('BULK_UPDATES_MANAGE'))
      WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('BULK_UPDATES_MANAGE'));

    CREATE POLICY "Tenant isolation for bulk_import_errors" ON public.bulk_import_errors
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id() AND public.has_permission('BULK_UPDATES_MANAGE'))
      WITH CHECK (organization_id = public.current_user_org_id() AND public.has_permission('BULK_UPDATES_MANAGE'));
  ELSE
    CREATE POLICY "Tenant isolation for bank_accounts" ON public.bank_accounts
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id())
      WITH CHECK (organization_id = public.current_user_org_id());

    CREATE POLICY "Tenant isolation for bank_transactions" ON public.bank_transactions
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id())
      WITH CHECK (organization_id = public.current_user_org_id());

    CREATE POLICY "Tenant isolation for credit_notes" ON public.credit_notes
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id())
      WITH CHECK (organization_id = public.current_user_org_id());

    CREATE POLICY "Tenant isolation for credit_note_items" ON public.credit_note_items
      FOR ALL TO authenticated
      USING (EXISTS (SELECT 1 FROM public.credit_notes cn WHERE cn.id = credit_note_items.credit_note_id AND cn.organization_id = public.current_user_org_id()))
      WITH CHECK (EXISTS (SELECT 1 FROM public.credit_notes cn WHERE cn.id = credit_note_items.credit_note_id AND cn.organization_id = public.current_user_org_id()));

    CREATE POLICY "Tenant isolation for customer_receipts" ON public.customer_receipts
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id())
      WITH CHECK (organization_id = public.current_user_org_id());

    CREATE POLICY "Tenant isolation for purchase_orders" ON public.purchase_orders
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id())
      WITH CHECK (organization_id = public.current_user_org_id());

    CREATE POLICY "Tenant isolation for purchase_order_items" ON public.purchase_order_items
      FOR ALL TO authenticated
      USING (EXISTS (SELECT 1 FROM public.purchase_orders po WHERE po.id = purchase_order_items.purchase_order_id AND po.organization_id = public.current_user_org_id()))
      WITH CHECK (EXISTS (SELECT 1 FROM public.purchase_orders po WHERE po.id = purchase_order_items.purchase_order_id AND po.organization_id = public.current_user_org_id()));

    CREATE POLICY "Tenant isolation for goods_receipts" ON public.goods_receipts
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id())
      WITH CHECK (organization_id = public.current_user_org_id());

    CREATE POLICY "Tenant isolation for goods_receipt_items" ON public.goods_receipt_items
      FOR ALL TO authenticated
      USING (EXISTS (SELECT 1 FROM public.goods_receipts gr WHERE gr.id = goods_receipt_items.goods_receipt_id AND gr.organization_id = public.current_user_org_id()))
      WITH CHECK (EXISTS (SELECT 1 FROM public.goods_receipts gr WHERE gr.id = goods_receipt_items.goods_receipt_id AND gr.organization_id = public.current_user_org_id()));

    CREATE POLICY "Tenant isolation for supplier_bills" ON public.supplier_bills
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id())
      WITH CHECK (organization_id = public.current_user_org_id());

    CREATE POLICY "Tenant isolation for supplier_payments" ON public.supplier_payments
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id())
      WITH CHECK (organization_id = public.current_user_org_id());

    CREATE POLICY "Tenant isolation for debit_notes" ON public.debit_notes
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id())
      WITH CHECK (organization_id = public.current_user_org_id());

    CREATE POLICY "Tenant isolation for debit_note_items" ON public.debit_note_items
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id())
      WITH CHECK (organization_id = public.current_user_org_id());

    CREATE POLICY "Tenant isolation for bulk_import_batches" ON public.bulk_import_batches
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id())
      WITH CHECK (organization_id = public.current_user_org_id());

    CREATE POLICY "Tenant isolation for bulk_import_errors" ON public.bulk_import_errors
      FOR ALL TO authenticated
      USING (organization_id = public.current_user_org_id())
      WITH CHECK (organization_id = public.current_user_org_id());
  END IF;
END $$;

-- 7. Atomic Server-Side User Profile Resolution & Linking (Cross-Tenant Duplicate Safe)
CREATE OR REPLACE FUNCTION public.resolve_and_link_user_profile()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_auth_uid UUID := auth.uid();
  v_auth_email TEXT;
  v_email_verified BOOLEAN := FALSE;
  v_linked_count INT := 0;
  v_email_count INT := 0;
  v_row_count INT := 0;
  v_profile RECORD;
  v_updated public.user_profiles%ROWTYPE;
BEGIN
  IF v_auth_uid IS NULL THEN
    RETURN jsonb_build_object('status', 'UNAUTHENTICATED');
  END IF;

  -- Derive email and email verification strictly from auth.users (never from client form input)
  SELECT LOWER(TRIM(au.email)), (au.email_confirmed_at IS NOT NULL OR au.confirmed_at IS NOT NULL)
    INTO v_auth_email, v_email_verified
  FROM auth.users au
  WHERE au.id = v_auth_uid;

  -- 1. Check already-linked profiles matching auth_user_id strictly
  SELECT COUNT(*) INTO v_linked_count
  FROM public.user_profiles
  WHERE auth_user_id = v_auth_uid
    AND is_active = TRUE;

  IF v_linked_count > 1 THEN
    RETURN jsonb_build_object('status', 'CONFLICT_MULTIPLE_PROFILES');
  END IF;

  IF v_linked_count = 1 THEN
    SELECT * INTO v_profile
    FROM public.user_profiles
    WHERE auth_user_id = v_auth_uid
      AND is_active = TRUE
    LIMIT 1;

    IF v_auth_email IS NOT NULL AND v_profile.email IS NOT NULL AND LOWER(TRIM(v_profile.email)) <> v_auth_email THEN
      RETURN jsonb_build_object('status', 'CONFLICT_CLAIMED');
    END IF;

    RETURN jsonb_build_object(
      'status', 'RESOLVED',
      'profile', jsonb_build_object(
        'id', v_profile.id,
        'auth_user_id', v_profile.auth_user_id,
        'user_code', v_profile.user_code,
        'name', v_profile.name,
        'email', v_profile.email,
        'phone', v_profile.phone,
        'role', v_profile.role,
        'organization_id', v_profile.organization_id,
        'branch_id', v_profile.branch_id,
        'avatar_url', v_profile.avatar_url,
        'permissions', v_profile.permissions
      )
    );
  END IF;

  -- 2. Check legacy ID match ONLY if auth_user_id is NULL (never override an existing conflicting auth_user_id)
  SELECT * INTO v_profile
  FROM public.user_profiles
  WHERE id = v_auth_uid::text
    AND is_active = TRUE
  LIMIT 1;

  IF FOUND THEN
    IF v_profile.auth_user_id IS NOT NULL AND v_profile.auth_user_id <> v_auth_uid THEN
      RETURN jsonb_build_object('status', 'CONFLICT_CLAIMED');
    END IF;
    IF NOT COALESCE(v_email_verified, FALSE) THEN
      RETURN jsonb_build_object('status', 'UNVERIFIED_EMAIL');
    END IF;
    IF v_auth_email IS NOT NULL AND v_profile.email IS NOT NULL AND LOWER(TRIM(v_profile.email)) <> v_auth_email THEN
      RETURN jsonb_build_object('status', 'CONFLICT_CLAIMED');
    END IF;

    UPDATE public.user_profiles
       SET auth_user_id = v_auth_uid,
           updated_at = NOW()
     WHERE id = v_profile.id
       AND auth_user_id IS NULL
       AND is_active = TRUE
       AND NOT EXISTS (SELECT 1 FROM public.user_profiles other WHERE other.auth_user_id = v_auth_uid)
     RETURNING * INTO v_updated;

    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    IF v_row_count <> 1 THEN
      RETURN jsonb_build_object('status', 'CONFLICT_CONCURRENT_LINK');
    END IF;

    RETURN jsonb_build_object(
      'status', 'LINKED',
      'profile', jsonb_build_object(
        'id', v_updated.id,
        'auth_user_id', v_updated.auth_user_id,
        'user_code', v_updated.user_code,
        'name', v_updated.name,
        'email', v_updated.email,
        'phone', v_updated.phone,
        'role', v_updated.role,
        'organization_id', v_updated.organization_id,
        'branch_id', v_updated.branch_id,
        'avatar_url', v_updated.avatar_url,
        'permissions', v_updated.permissions
      )
    );
  END IF;

  -- 3. Strict Verified Email Fallback across ALL organizations (without leaking other tenant data)
  IF v_auth_email IS NULL OR v_auth_email = '' THEN
    RETURN jsonb_build_object('status', 'NOT_FOUND');
  END IF;

  IF NOT COALESCE(v_email_verified, FALSE) THEN
    RETURN jsonb_build_object('status', 'UNVERIFIED_EMAIL');
  END IF;

  SELECT COUNT(*) INTO v_email_count
  FROM public.user_profiles
  WHERE LOWER(TRIM(email)) = v_auth_email
    AND is_active = TRUE;

  IF v_email_count = 0 THEN
    RETURN jsonb_build_object('status', 'NOT_FOUND');
  END IF;

  IF v_email_count > 1 THEN
    RETURN jsonb_build_object('status', 'CONFLICT_DUPLICATE_EMAIL');
  END IF;

  SELECT * INTO v_profile
  FROM public.user_profiles
  WHERE LOWER(TRIM(email)) = v_auth_email
    AND is_active = TRUE
  LIMIT 1;

  IF v_profile.auth_user_id IS NOT NULL AND v_profile.auth_user_id <> v_auth_uid THEN
    RETURN jsonb_build_object('status', 'CONFLICT_CLAIMED');
  END IF;

  UPDATE public.user_profiles
     SET auth_user_id = v_auth_uid,
         updated_at = NOW()
   WHERE id = v_profile.id
     AND auth_user_id IS NULL
     AND is_active = TRUE
     AND NOT EXISTS (SELECT 1 FROM public.user_profiles other WHERE other.auth_user_id = v_auth_uid)
   RETURNING * INTO v_updated;

  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  IF v_row_count <> 1 THEN
    RETURN jsonb_build_object('status', 'CONFLICT_CONCURRENT_LINK');
  END IF;

  RETURN jsonb_build_object(
    'status', 'LINKED',
    'profile', jsonb_build_object(
      'id', v_updated.id,
      'auth_user_id', v_updated.auth_user_id,
      'user_code', v_updated.user_code,
      'name', v_updated.name,
      'email', v_updated.email,
      'phone', v_updated.phone,
      'role', v_updated.role,
      'organization_id', v_updated.organization_id,
      'branch_id', v_updated.branch_id,
      'avatar_url', v_updated.avatar_url,
      'permissions', v_updated.permissions
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_and_link_user_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_and_link_user_profile() TO authenticated, service_role;

-- Harden Auth Trigger consistently in final reconciliation migration
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing_profile_id VARCHAR(64);
  v_active_match_count INT := 0;
BEGIN
  IF NEW.email IS NULL
     OR TRIM(NEW.email) = ''
     OR (NEW.email_confirmed_at IS NULL AND NEW.confirmed_at IS NULL) THEN
    RETURN NEW;
  END IF;

  IF EXISTS (SELECT 1 FROM public.user_profiles WHERE auth_user_id = NEW.id) THEN
    RETURN NEW;
  END IF;

  SELECT COUNT(*) INTO v_active_match_count
  FROM public.user_profiles
  WHERE LOWER(TRIM(email)) = LOWER(TRIM(NEW.email))
    AND is_active = TRUE;

  IF v_active_match_count <> 1 THEN
    RETURN NEW;
  END IF;

  SELECT id INTO v_existing_profile_id
  FROM public.user_profiles
  WHERE LOWER(TRIM(email)) = LOWER(TRIM(NEW.email))
    AND is_active = TRUE
    AND auth_user_id IS NULL
  LIMIT 1;

  IF v_existing_profile_id IS NOT NULL THEN
    UPDATE public.user_profiles
       SET auth_user_id = NEW.id,
           updated_at = NOW()
     WHERE id = v_existing_profile_id
       AND auth_user_id IS NULL
       AND is_active = TRUE
       AND NOT EXISTS (SELECT 1 FROM public.user_profiles other WHERE other.auth_user_id = NEW.id);
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_auth_user() FROM PUBLIC, anon, authenticated;

-- 8. Least-Privilege Grants & PostgREST Schema Cache Reload
GRANT USAGE ON SCHEMA public TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;
GRANT SELECT, INSERT ON TABLE
  public.sales,
  public.sale_items,
  public.payments,
  public.refunds,
  public.stock_movements,
  public.audit_logs,
  public.general_ledger,
  public.financial_audit_logs,
  public.accounting_posting_records
TO authenticated;
REVOKE UPDATE, DELETE ON TABLE
  public.sales,
  public.sale_items,
  public.payments,
  public.refunds,
  public.stock_movements,
  public.audit_logs,
  public.general_ledger,
  public.financial_audit_logs,
  public.accounting_posting_records
FROM anon, authenticated;
GRANT SELECT ON TABLE public.subscription_plans, public.subscription_invoices TO authenticated;
GRANT SELECT, UPDATE ON TABLE public.business_subscriptions, public.user_profiles TO authenticated;
REVOKE DELETE ON TABLE public.user_profiles, public.business_subscriptions FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.subscription_plans, public.subscription_invoices, public.payment_webhook_events FROM anon, authenticated;
REVOKE SELECT ON TABLE public.payment_webhook_events FROM anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
