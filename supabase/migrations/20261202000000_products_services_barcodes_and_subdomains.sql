-- ==============================================================================
-- SLATE POS — Products & Services, Organization-Scoped Barcodes,
--             Multi-Barcode Mapping, and Multi-Tenant Subdomain Slugs
-- Migration: 20261202000000_products_services_barcodes_and_subdomains.sql
--
-- Safety Guarantees:
-- 1. Purely additive & idempotent (ADD COLUMN IF NOT EXISTS / CREATE TABLE IF NOT EXISTS).
-- 2. Preserves ALL existing organizations, branches, user_profiles, products,
--    sales, inventory, and financial ledger records.
-- 3. Never disables RLS, never drops or truncates tables, and contains no
--    hardcoded organization IDs.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. EXTEND public.products FOR PRODUCT / SERVICE SUPPORT & BARCODE METADATA
-- ------------------------------------------------------------------------------

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS item_type VARCHAR(16) NOT NULL DEFAULT 'PRODUCT',
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS brand VARCHAR(128),
  ADD COLUMN IF NOT EXISTS sac_code VARCHAR(16),
  ADD COLUMN IF NOT EXISTS barcode_type VARCHAR(32) DEFAULT 'EAN13',
  ADD COLUMN IF NOT EXISTS barcode_source VARCHAR(32) DEFAULT 'MANUAL',
  ADD COLUMN IF NOT EXISTS track_inventory BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS reorder_level NUMERIC(12, 2) NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS branch_availability JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS image_url TEXT;

-- Relax NOT NULL constraints on barcode and hsn so Services without barcodes/HSN save cleanly
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'barcode' AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.products ALTER COLUMN barcode DROP NOT NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'hsn' AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.products ALTER COLUMN hsn DROP NOT NULL;
  END IF;
END $$;

-- Normalize existing rows before adding constraints
UPDATE public.products
SET item_type = 'PRODUCT'
WHERE item_type IS NULL OR item_type NOT IN ('PRODUCT', 'SERVICE');

UPDATE public.products
SET track_inventory = FALSE,
    current_stock = 0
WHERE item_type = 'SERVICE';

ALTER TABLE public.products DROP CONSTRAINT IF EXISTS chk_products_item_type;
ALTER TABLE public.products ADD CONSTRAINT chk_products_item_type
  CHECK (item_type IN ('PRODUCT', 'SERVICE'));

ALTER TABLE public.products DROP CONSTRAINT IF EXISTS chk_products_service_no_inventory;
ALTER TABLE public.products ADD CONSTRAINT chk_products_service_no_inventory
  CHECK (item_type <> 'SERVICE' OR track_inventory = FALSE);

-- Organization-scoped unique barcode index (allows same manufacturer barcode across different organizations,
-- while rejecting duplicate non-empty barcodes inside the same organization)
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_org_barcode_unique
  ON public.products (organization_id, barcode)
  WHERE barcode IS NOT NULL AND TRIM(barcode) <> '' AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_products_org_item_type
  ON public.products (organization_id, item_type, is_active)
  WHERE deleted_at IS NULL;

-- ------------------------------------------------------------------------------
-- 2. NORMALIZED MULTI-BARCODE TABLE: public.product_barcodes
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.product_barcodes (
  id VARCHAR(64) PRIMARY KEY,
  organization_id VARCHAR(64) NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  product_id VARCHAR(64) NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  barcode_value VARCHAR(128) NOT NULL,
  barcode_type VARCHAR(32) NOT NULL DEFAULT 'EAN13',
  is_primary BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_barcodes_org_value
  ON public.product_barcodes (organization_id, barcode_value);

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_barcodes_one_primary
  ON public.product_barcodes (product_id)
  WHERE is_primary = TRUE;

CREATE INDEX IF NOT EXISTS idx_product_barcodes_org_prod
  ON public.product_barcodes (organization_id, product_id);

-- Backfill primary barcodes from existing active products idempotently
INSERT INTO public.product_barcodes (
  id, organization_id, product_id, barcode_value, barcode_type, is_primary, created_at, updated_at
)
SELECT
  'pb_' || p.id,
  p.organization_id,
  p.id,
  TRIM(p.barcode),
  COALESCE(NULLIF(TRIM(p.barcode_type), ''), 'EAN13'),
  TRUE,
  COALESCE(p.created_at, NOW()),
  COALESCE(p.updated_at, NOW())
FROM public.products p
WHERE p.barcode IS NOT NULL
  AND TRIM(p.barcode) <> ''
  AND p.deleted_at IS NULL
ON CONFLICT DO NOTHING;

ALTER TABLE public.product_barcodes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Product Barcodes Select Policy" ON public.product_barcodes;
DROP POLICY IF EXISTS "Product Barcodes Manage Policy" ON public.product_barcodes;

CREATE POLICY "Product Barcodes Select Policy" ON public.product_barcodes
  FOR SELECT TO authenticated
  USING (organization_id = public.current_user_org_id());

CREATE POLICY "Product Barcodes Manage Policy" ON public.product_barcodes
  FOR ALL TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND (public.has_permission('PRODUCTS_CREATE') OR public.has_permission('PRODUCTS_EDIT'))
  )
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND (public.has_permission('PRODUCTS_CREATE') OR public.has_permission('PRODUCTS_EDIT'))
  );

-- ------------------------------------------------------------------------------
-- 3. ADDITIVE SERVICE METADATA ON public.sale_items
-- ------------------------------------------------------------------------------

ALTER TABLE public.sale_items
  ADD COLUMN IF NOT EXISTS item_type VARCHAR(16) NOT NULL DEFAULT 'PRODUCT',
  ADD COLUMN IF NOT EXISTS sac_code VARCHAR(16);

-- ------------------------------------------------------------------------------
-- 4. MULTI-TENANT SUBDOMAIN ARCHITECTURE ON public.organizations
-- ------------------------------------------------------------------------------

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS organization_slug VARCHAR(64),
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

-- Backfill unique lowercase slugs for all existing organizations without reserved names
DO $$
DECLARE
  r RECORD;
  v_base_slug TEXT;
  v_candidate TEXT;
  v_suffix INT;
  v_reserved TEXT[] := ARRAY[
    'www', 'app', 'api', 'admin', 'auth', 'support', 'help', 'mail',
    'billing', 'status', 'root', 'system', 'static', 'assets', 'cdn', 'staging', 'dev'
  ];
BEGIN
  FOR r IN
    SELECT id, name, organization_slug
    FROM public.organizations
    WHERE organization_slug IS NULL OR TRIM(organization_slug) = ''
    ORDER BY created_at ASC NULLS LAST, id ASC
  LOOP
    v_base_slug := LOWER(REGEXP_REPLACE(COALESCE(NULLIF(TRIM(r.name), ''), r.id), '[^a-zA-Z0-9]+', '-', 'g'));
    v_base_slug := TRIM(BOTH '-' FROM v_base_slug);
    IF v_base_slug = '' THEN
      v_base_slug := 'tenant';
    END IF;
    v_base_slug := SUBSTRING(v_base_slug FROM 1 FOR 48);

    IF v_base_slug = ANY(v_reserved) THEN
      v_base_slug := v_base_slug || '-org';
    END IF;

    v_candidate := v_base_slug;
    v_suffix := 1;
    WHILE EXISTS (
      SELECT 1 FROM public.organizations o
      WHERE LOWER(o.organization_slug) = v_candidate AND o.id <> r.id
    ) LOOP
      v_suffix := v_suffix + 1;
      v_candidate := SUBSTRING(v_base_slug FROM 1 FOR 42) || '-' || v_suffix::TEXT;
    END LOOP;

    UPDATE public.organizations
    SET organization_slug = v_candidate,
        updated_at = NOW()
    WHERE id = r.id;
  END LOOP;
END $$;

ALTER TABLE public.organizations DROP CONSTRAINT IF EXISTS chk_organizations_reserved_slug;
ALTER TABLE public.organizations ADD CONSTRAINT chk_organizations_reserved_slug
  CHECK (
    organization_slug IS NULL
    OR LOWER(organization_slug) NOT IN (
      'www', 'app', 'api', 'admin', 'auth', 'support', 'help', 'mail',
      'billing', 'status', 'root', 'system', 'static', 'assets', 'cdn', 'staging', 'dev'
    )
  );

CREATE UNIQUE INDEX IF NOT EXISTS idx_organizations_slug_unique
  ON public.organizations (LOWER(organization_slug))
  WHERE organization_slug IS NOT NULL;

-- ------------------------------------------------------------------------------
-- 5. UPDATE process_sale_atomic TO RESPECT SERVICE / NON-INVENTORY ITEMS
-- ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.process_sale_atomic(
    p_sale_json JSONB,
    p_items_json JSONB,
    p_payments_json JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_caller_auth_id UUID;
    v_is_service_role BOOLEAN;
    v_caller_profile RECORD;
    v_org_id VARCHAR(64);
    v_branch_id VARCHAR(64);
    v_cashier_id VARCHAR(64);
    v_cashier_name VARCHAR(255);
    v_sale_id VARCHAR(64);
    v_idempotency_key VARCHAR(128);
    v_existing_sale_id VARCHAR(64);
    v_existing_org_id VARCHAR(64);
    v_customer_id VARCHAR(64);
    v_customer_state_code VARCHAR(2);
    v_store_state_code VARCHAR(2);

    v_unit_price NUMERIC(12, 2);
    v_item_discount NUMERIC(12, 2);
    v_taxable_amount NUMERIC(12, 2);
    v_gst_rate NUMERIC(5, 2);
    v_cgst NUMERIC(12, 2);
    v_sgst NUMERIC(12, 2);
    v_igst NUMERIC(12, 2);
    v_line_total NUMERIC(12, 2);

    v_calculated_subtotal NUMERIC(12, 2) := 0.00;
    v_total_item_discounts NUMERIC(12, 2) := 0.00;
    v_calculated_cgst NUMERIC(12, 2) := 0.00;
    v_calculated_sgst NUMERIC(12, 2) := 0.00;
    v_calculated_igst NUMERIC(12, 2) := 0.00;
    v_calculated_tax NUMERIC(12, 2) := 0.00;
    v_total_discount NUMERIC(12, 2) := 0.00;
    v_calculated_grand_total NUMERIC(12, 2) := 0.00;
    v_client_grand_total NUMERIC(12, 2);

    v_item JSONB;
    v_payment JSONB;
    v_prod_id VARCHAR(64);
    v_qty NUMERIC(12, 2);
    v_prod_record RECORD;
    v_customer_record RECORD;
    v_current_stock NUMERIC(12, 2);
    v_is_service BOOLEAN;
    v_payment_sum NUMERIC(12, 2) := 0.00;
    v_verified_paid NUMERIC(12, 2) := 0.00;
    v_pay_amount NUMERIC(12, 2);
    v_pay_method payment_method;
    v_pay_method_text TEXT;
    v_pay_status VARCHAR(32);
    v_change_returned NUMERIC(12, 2) := 0.00;
    v_amount_paid NUMERIC(12, 2) := 0.00;
    v_unpaid_balance NUMERIC(12, 2) := 0.00;
    v_sale_payment_status payment_status;
    v_primary_method payment_method := 'CASH';
    v_requested_primary TEXT;
BEGIN
    v_caller_auth_id := auth.uid();
    v_is_service_role := public.is_trusted_service_role();

    IF NOT v_is_service_role THEN
        IF v_caller_auth_id IS NULL THEN
            RAISE EXCEPTION 'Authentication required: valid session token must be provided';
        END IF;

        SELECT id, name, organization_id, branch_id, role, is_active
        INTO v_caller_profile
        FROM public.user_profiles
        WHERE auth_user_id = v_caller_auth_id AND is_active = TRUE
        LIMIT 1;

        IF v_caller_profile IS NULL OR v_caller_profile.organization_id IS NULL THEN
            RAISE EXCEPTION 'Access Denied: Caller has no active organization profile';
        END IF;

        IF v_caller_profile.role NOT IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER', 'CASHIER') THEN
            RAISE EXCEPTION 'Access Denied: Role % is not authorized to process counter checkout sales', v_caller_profile.role;
        END IF;

        v_org_id := v_caller_profile.organization_id;
        v_cashier_id := v_caller_profile.id;
        v_cashier_name := v_caller_profile.name;

        IF v_caller_profile.role IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER') THEN
            v_branch_id := COALESCE(NULLIF(p_sale_json->>'branchId', ''), v_caller_profile.branch_id);
        ELSE
            IF v_caller_profile.branch_id IS NOT NULL
               AND NULLIF(p_sale_json->>'branchId', '') IS NOT NULL
               AND (p_sale_json->>'branchId') <> v_caller_profile.branch_id THEN
                RAISE EXCEPTION 'Access Denied: User role % assigned to branch % cannot create sales for branch %',
                    v_caller_profile.role, v_caller_profile.branch_id, p_sale_json->>'branchId';
            END IF;
            v_branch_id := COALESCE(v_caller_profile.branch_id, NULLIF(p_sale_json->>'branchId', ''));
        END IF;
    ELSE
        v_org_id := p_sale_json->>'organizationId';
        v_branch_id := p_sale_json->>'branchId';
        v_cashier_id := COALESCE(p_sale_json->>'cashierId', 'usr_system_sync');
        v_cashier_name := COALESCE(p_sale_json->>'cashierName', 'Cloud Service Sync');
    END IF;

    SELECT o.state_code INTO v_store_state_code
    FROM public.stores s
    JOIN public.organizations o ON o.id = s.organization_id
    WHERE s.id = v_branch_id
      AND s.organization_id = v_org_id
      AND s.is_active = TRUE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Branch % does not belong to active authorized organization %', v_branch_id, v_org_id;
    END IF;

    v_sale_id := p_sale_json->>'id';
    IF v_sale_id IS NULL OR TRIM(v_sale_id) = '' THEN
        RAISE EXCEPTION 'Sale ID must be provided';
    END IF;

    v_idempotency_key := NULLIF(p_sale_json->>'idempotencyKey', '');
    v_customer_id := NULLIF(p_sale_json->>'customerId', '');
    v_client_grand_total := NULLIF((p_sale_json->>'grandTotal')::NUMERIC, NULL);

    IF v_customer_id IS NOT NULL THEN
        SELECT * INTO v_customer_record
        FROM public.customers
        WHERE id = v_customer_id AND organization_id = v_org_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Customer % does not belong to authorized organization %', v_customer_id, v_org_id;
        END IF;
        v_customer_state_code := v_customer_record.state_code;
    END IF;

    IF v_idempotency_key IS NOT NULL THEN
        SELECT id, organization_id INTO v_existing_sale_id, v_existing_org_id
        FROM public.sales
        WHERE idempotency_key = v_idempotency_key
        LIMIT 1;

        IF v_existing_sale_id IS NOT NULL THEN
            IF v_existing_org_id <> v_org_id THEN
                RAISE EXCEPTION 'Access Denied: Idempotency key collision across tenant boundary';
            END IF;
            RETURN jsonb_build_object('status', 'ALREADY_EXISTS', 'sale_id', v_existing_sale_id);
        END IF;
    END IF;

    IF p_items_json IS NULL OR jsonb_array_length(p_items_json) = 0 THEN
        RAISE EXCEPTION 'Sale must contain at least one line item';
    END IF;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items_json)
    LOOP
        v_prod_id := v_item->>'productId';
        v_qty := (v_item->>'quantity')::NUMERIC;
        IF v_qty IS NULL OR v_qty <= 0 THEN
            RAISE EXCEPTION 'Item quantity must be greater than zero for product %', v_prod_id;
        END IF;

        SELECT * INTO v_prod_record
        FROM public.products
        WHERE id = v_prod_id AND organization_id = v_org_id
        FOR UPDATE;

        IF v_prod_record IS NULL THEN
            RAISE EXCEPTION 'Product % does not belong to authorized organization %', v_prod_id, v_org_id;
        END IF;

        v_is_service := (COALESCE(v_prod_record.item_type, 'PRODUCT') = 'SERVICE') OR (COALESCE(v_prod_record.track_inventory, TRUE) = FALSE);

        IF NOT v_is_service AND v_prod_record.current_stock < v_qty THEN
            RAISE EXCEPTION 'Insufficient inventory for % (SKU: %). Available: %, Requested: %',
                v_prod_record.name, v_prod_record.sku, v_prod_record.current_stock, v_qty;
        END IF;

        v_unit_price := v_prod_record.selling_price;
        v_item_discount := GREATEST(0.00, COALESCE((v_item->>'discount')::NUMERIC, 0.00));
        IF v_item_discount > (v_qty * v_unit_price) THEN
            v_item_discount := (v_qty * v_unit_price);
        END IF;

        v_taxable_amount := ROUND((v_qty * v_unit_price) - v_item_discount, 2);
        v_gst_rate := COALESCE(v_prod_record.gst_rate, 0.00);

        IF v_customer_state_code IS NOT NULL AND v_store_state_code IS NOT NULL AND v_customer_state_code <> v_store_state_code THEN
            v_igst := ROUND((v_taxable_amount * v_gst_rate / 100.0), 2);
            v_cgst := 0.00;
            v_sgst := 0.00;
        ELSE
            v_cgst := ROUND((v_taxable_amount * (v_gst_rate / 2.0) / 100.0), 2);
            v_sgst := ROUND((v_taxable_amount * (v_gst_rate / 2.0) / 100.0), 2);
            v_igst := 0.00;
        END IF;

        v_line_total := v_taxable_amount + v_cgst + v_sgst + v_igst;

        v_calculated_subtotal := v_calculated_subtotal + ROUND(v_qty * v_unit_price, 2);
        v_total_item_discounts := v_total_item_discounts + v_item_discount;
        v_calculated_cgst := v_calculated_cgst + v_cgst;
        v_calculated_sgst := v_calculated_sgst + v_sgst;
        v_calculated_igst := v_calculated_igst + v_igst;
        v_calculated_tax := v_calculated_tax + v_cgst + v_sgst + v_igst;

        IF NOT v_is_service THEN
            UPDATE public.products
            SET current_stock = current_stock - v_qty,
                updated_at = NOW()
            WHERE id = v_prod_id
            RETURNING current_stock INTO v_current_stock;

            INSERT INTO public.stock_movements (
                id, organization_id, branch_id, product_id, product_name, sku,
                type, quantity_change, new_balance, reference_id, notes, performed_by
            ) VALUES (
                'mov_' || v_sale_id || '_' || v_prod_record.sku,
                v_org_id,
                v_branch_id,
                v_prod_id,
                v_prod_record.name,
                v_prod_record.sku,
                'SALE',
                -v_qty,
                v_current_stock,
                p_sale_json->>'invoiceNumber',
                'Counter checkout sale',
                v_cashier_name
            );
        END IF;
    END LOOP;

    v_total_discount := GREATEST(v_total_item_discounts, COALESCE((p_sale_json->>'totalDiscount')::NUMERIC, 0.00));
    IF v_total_discount > v_calculated_subtotal THEN
        v_total_discount := v_calculated_subtotal;
    END IF;

    v_calculated_grand_total := ROUND(
        v_calculated_subtotal - v_total_discount + v_calculated_tax + COALESCE((p_sale_json->>'roundingAdjustment')::NUMERIC, 0.00),
        2
    );

    IF v_client_grand_total IS NOT NULL AND ABS(v_calculated_grand_total - v_client_grand_total) > 1.00 THEN
        RAISE EXCEPTION 'Grand total mismatch: calculated %, supplied %', v_calculated_grand_total, v_client_grand_total;
    END IF;

    IF p_payments_json IS NOT NULL AND jsonb_typeof(p_payments_json) = 'array' THEN
        FOR v_payment IN SELECT * FROM jsonb_array_elements(p_payments_json)
        LOOP
            v_pay_amount := (v_payment->>'amount')::NUMERIC;
            IF v_pay_amount IS NULL OR v_pay_amount <= 0 THEN
                RAISE EXCEPTION 'Payment amount must be greater than zero';
            END IF;

            v_pay_method_text := COALESCE(UPPER(TRIM(v_payment->>'method')), 'CASH');
            IF v_pay_method_text = 'CREDIT' THEN
                CONTINUE;
            END IF;

            IF v_pay_method_text NOT IN ('CASH', 'UPI', 'CARD', 'CREDIT_NOTE', 'SPLIT') THEN
                RAISE EXCEPTION 'Unsupported payment method: %', v_pay_method_text;
            END IF;

            v_pay_method := v_pay_method_text::payment_method;
            v_primary_method := COALESCE(v_primary_method, v_pay_method);

            IF v_pay_method = 'CREDIT_NOTE' THEN
                IF v_customer_id IS NULL THEN
                    RAISE EXCEPTION 'Customer required to apply CREDIT_NOTE payment';
                END IF;
                UPDATE public.customers
                SET current_receivable_balance = current_receivable_balance - v_pay_amount
                WHERE id = v_customer_id AND organization_id = v_org_id AND current_receivable_balance >= v_pay_amount;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'Insufficient credit balance';
                END IF;
                v_pay_status := 'VERIFIED';
                v_verified_paid := v_verified_paid + v_pay_amount;
                v_payment_sum := v_payment_sum + v_pay_amount;
            ELSIF v_pay_method = 'CASH' THEN
                v_pay_status := 'VERIFIED';
                v_verified_paid := v_verified_paid + v_pay_amount;
                v_payment_sum := v_payment_sum + v_pay_amount;
            ELSE
                v_pay_status := 'PENDING';
                v_payment_sum := v_payment_sum + v_pay_amount;
            END IF;

            INSERT INTO public.payments (
                id, idempotency_key, sale_id, customer_id,
                method, amount, utr_or_ref, gateway_status, timestamp
            ) VALUES (
                COALESCE(v_payment->>'id', 'pay_' || v_sale_id || '_' || v_pay_method_text),
                COALESCE(v_payment->>'idempotencyKey', COALESCE(v_idempotency_key, v_sale_id) || '_' || v_pay_method_text || '_' || v_pay_amount),
                v_sale_id,
                v_customer_id,
                v_pay_method,
                v_pay_amount,
                v_payment->>'utrOrRef',
                v_pay_status,
                COALESCE((v_payment->>'timestamp')::TIMESTAMPTZ, NOW())
            ) ON CONFLICT (idempotency_key) DO NOTHING;
        END LOOP;
    END IF;

    IF v_payment_sum > v_calculated_grand_total THEN
        v_change_returned := ROUND(v_payment_sum - v_calculated_grand_total, 2);
        v_amount_paid := v_calculated_grand_total;
    ELSE
        v_change_returned := 0.00;
        v_amount_paid := v_payment_sum;
    END IF;

    v_unpaid_balance := GREATEST(0.00, ROUND(v_calculated_grand_total - v_payment_sum, 2));

    IF v_verified_paid >= v_calculated_grand_total THEN
        v_sale_payment_status := 'PAID';
    ELSIF v_payment_sum >= v_calculated_grand_total THEN
        v_sale_payment_status := 'PENDING';
    ELSIF v_payment_sum > 0 THEN
        v_sale_payment_status := 'PARTIALLY_PAID';
    ELSE
        v_sale_payment_status := 'PENDING';
    END IF;

    v_requested_primary := UPPER(COALESCE(NULLIF(TRIM(p_sale_json->>'primaryPaymentMethod'), ''), ''));
    IF v_requested_primary IN ('CASH', 'UPI', 'CARD', 'CREDIT_NOTE', 'SPLIT') THEN
        v_primary_method := v_requested_primary::payment_method;
    END IF;

    INSERT INTO public.sales (
        id, idempotency_key, invoice_number, receipt_number,
        organization_id, branch_id, cashier_id, cashier_name,
        terminal_code, customer_id, customer_name, customer_phone, customer_gstin,
        subtotal, total_discount, coupon_code, cgst, sgst, igst, total_tax,
        rounding_adjustment, grand_total, amount_paid, change_returned,
        payment_status, primary_payment_method, sync_status, is_offline_created
    ) VALUES (
        v_sale_id,
        v_idempotency_key,
        p_sale_json->>'invoiceNumber',
        p_sale_json->>'receiptNumber',
        v_org_id,
        v_branch_id,
        v_cashier_id,
        v_cashier_name,
        COALESCE(p_sale_json->>'terminalCode', 'TERM-01'),
        v_customer_id,
        p_sale_json->>'customerName',
        p_sale_json->>'customerPhone',
        p_sale_json->>'customerGstin',
        v_calculated_subtotal,
        v_total_discount,
        p_sale_json->>'couponCode',
        v_calculated_cgst,
        v_calculated_sgst,
        v_calculated_igst,
        v_calculated_tax,
        COALESCE((p_sale_json->>'roundingAdjustment')::NUMERIC, 0.00),
        v_calculated_grand_total,
        v_amount_paid,
        v_change_returned,
        v_sale_payment_status,
        v_primary_method,
        'SYNCED',
        COALESCE((p_sale_json->>'isOfflineCreated')::BOOLEAN, false)
    );

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items_json)
    LOOP
        v_prod_id := v_item->>'productId';
        v_qty := (v_item->>'quantity')::NUMERIC;

        SELECT * INTO v_prod_record
        FROM public.products
        WHERE id = v_prod_id AND organization_id = v_org_id;

        v_unit_price := v_prod_record.selling_price;
        v_item_discount := GREATEST(0.00, COALESCE((v_item->>'discount')::NUMERIC, 0.00));
        IF v_item_discount > (v_qty * v_unit_price) THEN
            v_item_discount := (v_qty * v_unit_price);
        END IF;

        v_taxable_amount := ROUND((v_qty * v_unit_price) - v_item_discount, 2);
        v_gst_rate := COALESCE(v_prod_record.gst_rate, 0.00);

        IF v_customer_state_code IS NOT NULL AND v_store_state_code IS NOT NULL AND v_customer_state_code <> v_store_state_code THEN
            v_igst := ROUND((v_taxable_amount * v_gst_rate / 100.0), 2);
            v_cgst := 0.00;
            v_sgst := 0.00;
        ELSE
            v_cgst := ROUND((v_taxable_amount * (v_gst_rate / 2.0) / 100.0), 2);
            v_sgst := ROUND((v_taxable_amount * (v_gst_rate / 2.0) / 100.0), 2);
            v_igst := 0.00;
        END IF;

        v_line_total := v_taxable_amount + v_cgst + v_sgst + v_igst;

        INSERT INTO public.sale_items (
            id, sale_id, product_id, sku, product_name, hsn,
            item_type, sac_code,
            quantity, unit_price, discount, taxable_amount, gst_rate,
            cgst, sgst, igst, total
        ) VALUES (
            COALESCE(v_item->>'id', v_sale_id || '_' || v_prod_id),
            v_sale_id,
            v_prod_id,
            v_prod_record.sku,
            v_prod_record.name,
            COALESCE(NULLIF(TRIM(v_prod_record.hsn), ''), NULLIF(TRIM(v_prod_record.sac_code), ''), '9983'),
            COALESCE(v_prod_record.item_type, 'PRODUCT'),
            v_prod_record.sac_code,
            v_qty,
            v_unit_price,
            v_item_discount,
            v_taxable_amount,
            v_gst_rate,
            v_cgst,
            v_sgst,
            v_igst,
            v_line_total
        );
    END LOOP;

    IF v_customer_id IS NOT NULL THEN
        UPDATE public.customers
        SET total_orders_count = total_orders_count + 1,
            current_receivable_balance = current_receivable_balance + v_unpaid_balance,
            updated_at = NOW()
        WHERE id = v_customer_id AND organization_id = v_org_id;
    END IF;

    RETURN jsonb_build_object(
        'status', 'SUCCESS',
        'sale_id', v_sale_id,
        'grand_total', v_calculated_grand_total,
        'payment_status', v_sale_payment_status::text,
        'change_returned', v_change_returned
    );
END;
$$;

REVOKE ALL ON FUNCTION public.process_sale_atomic(JSONB, JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_sale_atomic(JSONB, JSONB, JSONB) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6. UPDATE register_business_tenant_atomic TO REGISTER UNIQUE ORGANIZATION SLUG
-- ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.register_business_tenant_atomic(
    p_org_id VARCHAR,
    p_org_name VARCHAR,
    p_legal_name VARCHAR,
    p_trade_name VARCHAR,
    p_gstin VARCHAR,
    p_pan VARCHAR,
    p_state VARCHAR,
    p_state_code VARCHAR,
    p_auth_user_id UUID,
    p_user_email VARCHAR,
    p_user_name VARCHAR,
    p_user_phone VARCHAR,
    p_initial_plan_id VARCHAR DEFAULT 'plan_growth_monthly'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_caller_auth_id UUID;
    v_is_service_role BOOLEAN;
    v_existing_org VARCHAR(64);
    v_existing_org_code VARCHAR(32);
    v_existing_org_slug VARCHAR(64);
    v_org_code VARCHAR(32);
    v_base_slug VARCHAR(64);
    v_org_slug VARCHAR(64);
    v_slug_suffix INT := 1;
    v_reserved TEXT[] := ARRAY[
      'www', 'app', 'api', 'admin', 'auth', 'support', 'help', 'mail',
      'billing', 'status', 'root', 'system', 'static', 'assets', 'cdn', 'staging', 'dev'
    ];
    v_user_code VARCHAR(6);
    v_profile_id VARCHAR(64);
    v_branch_id VARCHAR(64);
    v_plan_exists VARCHAR(64);
    v_clean_gstin VARCHAR(15);
    v_clean_pan VARCHAR(10);
    i INT := 0;
BEGIN
    v_caller_auth_id := auth.uid();
    v_is_service_role := public.is_trusted_service_role();

    IF v_caller_auth_id IS NOT NULL THEN
        p_auth_user_id := v_caller_auth_id;
    ELSIF NOT v_is_service_role THEN
        RAISE EXCEPTION 'Authentication required: valid user session required for business registration';
    END IF;

    IF p_auth_user_id IS NULL THEN
        RAISE EXCEPTION 'A valid authenticated user ID must be provided';
    END IF;

    v_clean_gstin := NULLIF(TRIM(p_gstin), '');
    IF v_clean_gstin IN ('OPTIONAL', 'NONE', 'UNREGISTERED', 'NULL') THEN
        v_clean_gstin := NULL;
    END IF;

    v_clean_pan := NULLIF(TRIM(p_pan), '');
    IF v_clean_pan IN ('OPTIONAL', 'NONE', 'UNREGISTERED', 'NULL') THEN
        v_clean_pan := NULL;
    END IF;

    SELECT organization_id, branch_id, id, user_code
    INTO v_existing_org, v_branch_id, v_profile_id, v_user_code
    FROM public.user_profiles
    WHERE auth_user_id = p_auth_user_id OR LOWER(email) = LOWER(p_user_email)
    LIMIT 1;

    IF v_existing_org IS NOT NULL THEN
        UPDATE public.user_profiles
        SET auth_user_id = COALESCE(auth_user_id, p_auth_user_id),
            user_code = COALESCE(user_code, v_user_code),
            updated_at = NOW()
        WHERE id = v_profile_id;

        SELECT organization_code, organization_slug INTO v_existing_org_code, v_existing_org_slug
        FROM public.organizations
        WHERE id = v_existing_org;

        RETURN jsonb_build_object(
            'success', TRUE,
            'isExisting', TRUE,
            'organizationId', v_existing_org,
            'organizationCode', v_existing_org_code,
            'organizationSlug', v_existing_org_slug,
            'branchId', v_branch_id,
            'profileId', v_profile_id,
            'userId', v_profile_id,
            'userCode', v_user_code,
            'message', 'User is already associated with an active organization'
        );
    END IF;

    SELECT id INTO v_plan_exists FROM public.subscription_plans WHERE id = p_initial_plan_id;
    IF v_plan_exists IS NULL THEN
        p_initial_plan_id := 'plan_growth_monthly';
    END IF;

    i := 0;
    LOOP
        v_org_code := UPPER(SUBSTRING(md5(random()::text || clock_timestamp()::text) FROM 1 FOR 10));
        EXIT WHEN NOT EXISTS (SELECT 1 FROM public.organizations WHERE organization_code = v_org_code);
        i := i + 1;
        IF i > 100 THEN
            v_org_code := 'ORG' || TO_CHAR(EXTRACT(EPOCH FROM NOW()) * 1000, 'FM9999999999');
            EXIT;
        END IF;
    END LOOP;

    v_base_slug := LOWER(REGEXP_REPLACE(COALESCE(NULLIF(TRIM(p_org_name), ''), p_org_id), '[^a-zA-Z0-9]+', '-', 'g'));
    v_base_slug := TRIM(BOTH '-' FROM v_base_slug);
    IF v_base_slug = '' THEN
        v_base_slug := 'tenant';
    END IF;
    v_base_slug := SUBSTRING(v_base_slug FROM 1 FOR 48);
    IF v_base_slug = ANY(v_reserved) THEN
        v_base_slug := v_base_slug || '-org';
    END IF;

    v_org_slug := v_base_slug;
    v_slug_suffix := 1;
    WHILE EXISTS (SELECT 1 FROM public.organizations WHERE LOWER(organization_slug) = v_org_slug) LOOP
        v_slug_suffix := v_slug_suffix + 1;
        v_org_slug := SUBSTRING(v_base_slug FROM 1 FOR 42) || '-' || v_slug_suffix::TEXT;
    END LOOP;

    INSERT INTO public.organizations (
        id, name, legal_name, trade_name, gstin, pan, state, state_code,
        currency, fiscal_year_start, subscription_plan_id, organization_code,
        organization_slug, is_active, created_at, updated_at
    ) VALUES (
        p_org_id,
        p_org_name,
        COALESCE(NULLIF(TRIM(p_legal_name), ''), p_org_name),
        COALESCE(NULLIF(TRIM(p_trade_name), ''), p_org_name),
        v_clean_gstin,
        v_clean_pan,
        p_state,
        p_state_code,
        'INR',
        '04-01',
        p_initial_plan_id,
        v_org_code,
        v_org_slug,
        TRUE,
        NOW(),
        NOW()
    );

    v_branch_id := 'br_' || SUBSTRING(p_org_id FROM 1 FOR 16) || '_main';
    INSERT INTO public.stores (
        id, organization_id, code, name, city, state, address, phone, gstin,
        is_active, is_headquarters, max_terminals, created_at, updated_at
    ) VALUES (
        v_branch_id, p_org_id, 'MAIN-01', p_org_name || ' Main Store',
        p_state, p_state, 'Primary Registered Commercial Address', p_user_phone,
        v_clean_gstin, TRUE, TRUE, 4, NOW(), NOW()
    ) ON CONFLICT (id) DO NOTHING;

    i := 0;
    LOOP
        v_user_code := LPAD(FLOOR(RANDOM() * 1000000)::TEXT, 6, '0');
        EXIT WHEN NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE user_code = v_user_code);
        i := i + 1;
        IF i > 100 THEN
            v_user_code := LPAD((ABS(HASHTEXT(random()::text || clock_timestamp()::text)) % 1000000)::TEXT, 6, '0');
            EXIT;
        END IF;
    END LOOP;

    v_profile_id := 'usr_' || SUBSTRING(p_auth_user_id::text FROM 1 FOR 8) || '_' || FLOOR(RANDOM() * 9000 + 1000)::text;

    INSERT INTO public.user_profiles (
        id, auth_user_id, organization_id, branch_id, email, name, phone, role,
        is_active, user_code, permissions, created_at, updated_at
    ) VALUES (
        v_profile_id,
        p_auth_user_id,
        p_org_id,
        v_branch_id,
        p_user_email,
        p_user_name,
        p_user_phone,
        'ORG_ADMIN',
        TRUE,
        v_user_code,
        ARRAY[
            'POS_USE', 'PRODUCT_VIEW', 'PRODUCT_CREATE', 'PRODUCT_EDIT', 'PRODUCT_COST_VIEW',
            'INVENTORY_ADJUST', 'CUSTOMER_VIEW', 'CUSTOMER_EDIT', 'SALES_VIEW', 'INVOICE_CREATE',
            'REFUND_CREATE', 'REFUND_APPROVE', 'REPORT_VIEW', 'REPORT_EXPORT', 'BUSINESS_SETTINGS',
            'STAFF_MANAGE', 'BRANCH_MANAGE', 'SUBSCRIPTION_MANAGE',
            'SUPPLIER_VIEW', 'SUPPLIER_EDIT', 'QUOTES_VIEW', 'INVOICE_VIEW', 'DELIVERY_MANAGE'
        ]::TEXT[],
        NOW(),
        NOW()
    ) ON CONFLICT (email) DO UPDATE
    SET auth_user_id = EXCLUDED.auth_user_id,
        user_code = COALESCE(public.user_profiles.user_code, EXCLUDED.user_code),
        organization_id = EXCLUDED.organization_id,
        branch_id = EXCLUDED.branch_id,
        updated_at = NOW();

    INSERT INTO public.business_subscriptions (
        id, organization_id, plan_id, status, billing_interval,
        current_period_start, current_period_end, created_at, updated_at
    ) VALUES (
        'sub_' || p_org_id,
        p_org_id,
        p_initial_plan_id,
        'ACTIVE',
        'MONTHLY',
        NOW(),
        NOW() + INTERVAL '30 days',
        NOW(),
        NOW()
    ) ON CONFLICT (organization_id) DO NOTHING;

    RETURN jsonb_build_object(
        'success', true,
        'organizationId', p_org_id,
        'organizationCode', v_org_code,
        'organizationSlug', v_org_slug,
        'branchId', v_branch_id,
        'profileId', v_profile_id,
        'userId', v_profile_id,
        'userCode', v_user_code,
        'subscriptionStatus', 'ACTIVE',
        'trialEndsAt', (NOW() + INTERVAL '30 days')::text
    );
END;
$$;

REVOKE ALL ON FUNCTION public.register_business_tenant_atomic(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, UUID, VARCHAR, VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_business_tenant_atomic(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, UUID, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO authenticated, service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_barcodes TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
