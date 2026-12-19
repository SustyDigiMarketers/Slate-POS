-- ==============================================================================
-- SLATE POS — Complete Rollback & Forward-Recovery Reference
-- Down Migration for: 20261217000000_atomic_sale_gl_and_reporting_integrity.sql
--
-- Scope (Symmetrical Restore to Pre-20261217000000 / Post-20261210000001 State):
--   1. Drops helper & diagnostic RPCs added in 20261217000000:
--        - public.find_sales_missing_gl_postings(TEXT)
--        - public._post_sale_gl_internal(TEXT, TEXT, TEXT, TEXT)
--   2. Restores exact pre-20261217000000 definition of
--      public.process_sale_atomic(JSONB, JSONB, JSONB) from
--      20261206000002_final_production_reconciliation.sql (with
--      SET search_path = public, pg_temp and authenticated/service_role grants).
--   3. Restores exact pre-20261217000000 definition of
--      public.post_journal_entry_atomic(text, text) from
--      20261121000000_double_entry_accounting_foundation.sql +
--      20261210000001 SET search_path = public, pg_temp and
--      authenticated/service_role grants.
--
-- Data Preservation & Forward-Recovery Notes:
--   * Non-destructive: No tables, columns, or committed rows (sales,
--     sale_items, payments, journal_entries, journal_entry_lines,
--     general_ledger, accounting_posting_records, financial_audit_logs) are
--     dropped or deleted.
--   * Warning on rolled-back runtime behavior: Restoring the pre-Dec-17
--     process_sale_atomic removes in-DB atomic GL posting for POS checkout
--     until 20261217000000 is re-applied. Client checkout / sync guards
--     that enforce gl_posted === true will reject sales created under the
--     rolled-back RPC unless rolled back alongside the DB.
--   * Forward Recovery: To re-enable atomic Sale <-> GL posting after a
--     rollback, re-run 20261217000000_atomic_sale_gl_and_reporting_integrity.sql
--     (strictly idempotent CREATE OR REPLACE) and inspect any interim sales
--     with SELECT * FROM public.find_sales_missing_gl_postings(NULL);
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. DROP FUNCTIONS INTRODUCED BY 20261217000000
-- ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.find_sales_missing_gl_postings(TEXT);
DROP FUNCTION IF EXISTS public._post_sale_gl_internal(TEXT, TEXT, TEXT, TEXT);

-- ------------------------------------------------------------------------------
-- 2. RESTORE PRE-20261217000000 public.process_sale_atomic(JSONB, JSONB, JSONB)
--    (Exact definition from 20261206000002_final_production_reconciliation.sql)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_sale_atomic(
    p_sale_json JSONB,
    p_items_json JSONB,
    p_payments_json JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_auth_id UUID := auth.uid();
    v_is_service_role BOOLEAN := public.is_trusted_service_role();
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
    v_customer_record RECORD;
    v_customer_name VARCHAR(255) := 'Walk-In Customer';
    v_customer_state_code VARCHAR(2);
    v_store_state_code VARCHAR(2);
    v_org_gstin VARCHAR(15);
    v_item JSONB;
    v_payment JSONB;
    v_item_idx INT := 0;
    v_pay_idx INT := 0;
    v_product RECORD;
    v_prod_id VARCHAR(64);
    v_qty NUMERIC(10, 2);
    v_is_service BOOLEAN;
    v_unit_price NUMERIC(12, 2);
    v_discount NUMERIC(12, 2);
    v_tax_rate NUMERIC(5, 2);
    v_line_subtotal NUMERIC(12, 2);
    v_line_cgst NUMERIC(12, 2);
    v_line_sgst NUMERIC(12, 2);
    v_line_igst NUMERIC(12, 2);
    v_line_tax NUMERIC(12, 2);
    v_calculated_subtotal NUMERIC(12, 2) := 0.00;
    v_total_item_discounts NUMERIC(12, 2) := 0.00;
    v_calculated_tax NUMERIC(12, 2) := 0.00;
    v_calculated_cgst NUMERIC(12, 2) := 0.00;
    v_calculated_sgst NUMERIC(12, 2) := 0.00;
    v_calculated_igst NUMERIC(12, 2) := 0.00;
    v_total_discount NUMERIC(12, 2) := 0.00;
    v_rounding_adjustment NUMERIC(12, 2) := 0.00;
    v_calculated_grand_total NUMERIC(12, 2) := 0.00;
    v_client_grand_total NUMERIC(12, 2);
    v_payment_sum NUMERIC(12, 2) := 0.00;
    v_verified_paid NUMERIC(12, 2) := 0.00;
    v_cash_paid NUMERIC(12, 2) := 0.00;
    v_non_cash_paid NUMERIC(12, 2) := 0.00;
    v_credit_note_total NUMERIC(12, 2) := 0.00;
    v_amount_paid NUMERIC(12, 2) := 0.00;
    v_change_returned NUMERIC(12, 2) := 0.00;
    v_unpaid_balance NUMERIC(12, 2) := 0.00;
    v_pay_amount NUMERIC(12, 2);
    v_pay_method_text TEXT;
    v_pay_method payment_method;
    v_primary_method payment_method := NULL;
    v_pay_status VARCHAR(32);
    v_sale_payment_status payment_status;
    v_payment_id TEXT;
    v_payment_idemp TEXT;
    v_existing_payment RECORD;
    v_requested_primary TEXT;
    v_is_interstate BOOLEAN := false;
    v_current_stock NUMERIC(12, 2);
BEGIN
    IF NOT v_is_service_role THEN
        IF v_caller_auth_id IS NULL THEN
            RAISE EXCEPTION 'Authentication required: valid session token must be provided' USING ERRCODE = '42501';
        END IF;

        SELECT id, name, organization_id, branch_id, role
        INTO v_caller_profile
        FROM public.user_profiles
        WHERE auth_user_id = v_caller_auth_id AND is_active = TRUE
        LIMIT 1;

        IF v_caller_profile IS NULL OR v_caller_profile.organization_id IS NULL THEN
            RAISE EXCEPTION 'Access Denied: Caller has no active organization profile' USING ERRCODE = '42501';
        END IF;

        IF v_caller_profile.role NOT IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER', 'CASHIER')
           OR NOT (public.has_permission('POS_CHECKOUT') OR public.has_permission('POS_USE')) THEN
            RAISE EXCEPTION 'Access Denied: Role % is not authorized to process POS checkout sales', v_caller_profile.role USING ERRCODE = '42501';
        END IF;

        v_org_id := v_caller_profile.organization_id;
        v_cashier_id := v_caller_profile.id;
        v_cashier_name := v_caller_profile.name;

        IF v_caller_profile.role IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER') THEN
            v_branch_id := COALESCE(NULLIF(TRIM(p_sale_json->>'branchId'), ''), v_caller_profile.branch_id);
        ELSE
            IF v_caller_profile.branch_id IS NOT NULL
               AND NULLIF(TRIM(p_sale_json->>'branchId'), '') IS NOT NULL
               AND TRIM(p_sale_json->>'branchId') <> v_caller_profile.branch_id THEN
                RAISE EXCEPTION 'Access Denied: Cashier assigned to branch % cannot create sales for branch %',
                    v_caller_profile.branch_id, p_sale_json->>'branchId' USING ERRCODE = '42501';
            END IF;
            v_branch_id := COALESCE(v_caller_profile.branch_id, NULLIF(TRIM(p_sale_json->>'branchId'), ''));
        END IF;
    ELSE
        v_org_id := NULLIF(TRIM(p_sale_json->>'organizationId'), '');
        v_branch_id := NULLIF(TRIM(p_sale_json->>'branchId'), '');
        v_cashier_id := COALESCE(NULLIF(TRIM(p_sale_json->>'cashierId'), ''), 'usr_system');
        v_cashier_name := COALESCE(NULLIF(TRIM(p_sale_json->>'cashierName'), ''), 'System Administrator');
    END IF;

    IF v_org_id IS NULL THEN
        RAISE EXCEPTION 'Organization ID is required for checkout' USING ERRCODE = '22023';
    END IF;

    -- Validate branch assignment against canonical stores table (active store required)
    IF v_branch_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.stores WHERE id = v_branch_id AND organization_id = v_org_id AND is_active = TRUE
    ) THEN
        RAISE EXCEPTION 'Active branch % does not exist in organization %', COALESCE(v_branch_id, 'NULL'), v_org_id USING ERRCODE = '22023';
    END IF;

    SELECT NULLIF(TRIM(o.state_code), ''), NULLIF(TRIM(o.gstin), '')
    INTO v_store_state_code, v_org_gstin
    FROM public.organizations o
    WHERE o.id = v_org_id;

    v_sale_id := NULLIF(TRIM(p_sale_json->>'id'), '');
    IF v_sale_id IS NULL THEN
        RAISE EXCEPTION 'Sale ID must be provided' USING ERRCODE = '22023';
    END IF;

    v_idempotency_key := COALESCE(NULLIF(TRIM(p_sale_json->>'idempotencyKey'), ''), v_sale_id);
    v_customer_id := NULLIF(TRIM(p_sale_json->>'customerId'), '');
    v_client_grand_total := NULLIF((p_sale_json->>'grandTotal')::NUMERIC, NULL);
    v_rounding_adjustment := COALESCE((p_sale_json->>'roundingAdjustment')::NUMERIC, 0.00);

    IF ABS(v_rounding_adjustment) > 10.00 THEN
        RAISE EXCEPTION 'Rounding adjustment % exceeds permitted limit (+/- 10.00)', v_rounding_adjustment USING ERRCODE = '22023';
    END IF;

    -- Cross-tenant idempotency check: reject collisions across organizations
    SELECT id, organization_id INTO v_existing_sale_id, v_existing_org_id
    FROM public.sales
    WHERE id = v_sale_id OR (v_idempotency_key IS NOT NULL AND idempotency_key = v_idempotency_key)
    LIMIT 1;

    IF v_existing_sale_id IS NOT NULL THEN
        IF v_existing_org_id IS DISTINCT FROM v_org_id THEN
            RAISE EXCEPTION 'Access Denied: Sale idempotency collision across tenant boundary' USING ERRCODE = '42501';
        END IF;
        RETURN jsonb_build_object('status', 'ALREADY_EXISTS', 'sale_id', v_existing_sale_id);
    END IF;

    -- Validate line items array presence
    IF p_items_json IS NULL OR jsonb_typeof(p_items_json) <> 'array' OR jsonb_array_length(p_items_json) = 0 THEN
        RAISE EXCEPTION 'Sale must contain at least one line item' USING ERRCODE = '22023';
    END IF;

    IF p_payments_json IS NOT NULL AND jsonb_typeof(p_payments_json) <> 'array' THEN
        RAISE EXCEPTION 'Payments payload must be a JSON array' USING ERRCODE = '22023';
    END IF;

    -- Lock customer record (if provided) for atomic receivable/credit-note balance reconciliation
    IF v_customer_id IS NOT NULL THEN
        SELECT * INTO v_customer_record
        FROM public.customers
        WHERE id = v_customer_id AND organization_id = v_org_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Customer % does not belong to authorized organization %', v_customer_id, v_org_id USING ERRCODE = '42501';
        END IF;
        v_customer_name := COALESCE(NULLIF(TRIM(v_customer_record.name), ''), 'Walk-In Customer');
        v_customer_state_code := NULLIF(TRIM(v_customer_record.state_code), '');
    END IF;

    IF p_sale_json->>'customerGstin' IS NOT NULL AND length(trim(p_sale_json->>'customerGstin')) >= 2 THEN
        v_customer_state_code := LEFT(TRIM(p_sale_json->>'customerGstin'), 2);
    END IF;

    -- Determine interstate tax status from resolved state codes (org.state_code -> org.gstin prefix)
    v_store_state_code := COALESCE(v_store_state_code, NULLIF(LEFT(COALESCE(v_org_gstin, ''), 2), ''));
    IF v_customer_state_code IS NOT NULL AND v_store_state_code IS NOT NULL AND v_customer_state_code <> v_store_state_code THEN
        v_is_interstate := TRUE;
    END IF;

    -- Pass 1 (Items): Lock and validate products; compute totals strictly from authoritative DB selling_price & gst_rate
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items_json)
    LOOP
        v_prod_id := NULLIF(TRIM(v_item->>'productId'), '');
        v_qty := (v_item->>'quantity')::NUMERIC;
        v_discount := COALESCE((v_item->>'discount')::NUMERIC, 0.00);

        IF v_prod_id IS NULL THEN
            RAISE EXCEPTION 'Item productId cannot be NULL or empty' USING ERRCODE = '22023';
        END IF;

        IF v_qty IS NULL OR v_qty <= 0 THEN
            RAISE EXCEPTION 'Item quantity must be greater than zero for product %', v_prod_id USING ERRCODE = '22023';
        END IF;

        IF v_discount < 0 THEN
            RAISE EXCEPTION 'Item discount cannot be negative for product %', v_prod_id USING ERRCODE = '22023';
        END IF;

        SELECT * INTO v_product
        FROM public.products
        WHERE id = v_prod_id AND organization_id = v_org_id AND COALESCE(is_active, TRUE) = TRUE
        FOR UPDATE;

        IF v_product IS NULL THEN
            RAISE EXCEPTION 'Active product % not found in organization %', v_prod_id, v_org_id USING ERRCODE = '22023';
        END IF;

        v_is_service := (COALESCE(v_product.item_type, 'PRODUCT') = 'SERVICE') OR (COALESCE(v_product.track_inventory, TRUE) = FALSE);
        IF NOT v_is_service AND v_product.current_stock < v_qty THEN
            RAISE EXCEPTION 'Insufficient stock for product % (Current: %, Requested: %)', v_product.name, v_product.current_stock, v_qty USING ERRCODE = '22023';
        END IF;

        -- Derive authoritative selling price and GST rate strictly from DB catalog (ignore client price tampering)
        v_unit_price := v_product.selling_price;
        IF v_discount > ROUND(v_qty * v_unit_price, 2) THEN
            RAISE EXCEPTION 'Discount % exceeds gross line value % for product %', v_discount, ROUND(v_qty * v_unit_price, 2), v_product.name USING ERRCODE = '22023';
        END IF;

        v_tax_rate := COALESCE(v_product.gst_rate, 0.00);
        v_line_subtotal := ROUND((v_qty * v_unit_price) - v_discount, 2);

        IF v_is_interstate THEN
            v_line_igst := ROUND(v_line_subtotal * (v_tax_rate / 100.0), 2);
            v_line_cgst := 0.00;
            v_line_sgst := 0.00;
            v_line_tax := v_line_igst;
        ELSE
            v_line_tax := ROUND(v_line_subtotal * (v_tax_rate / 100.0), 2);
            v_line_cgst := ROUND(v_line_tax / 2.0, 2);
            v_line_sgst := v_line_tax - v_line_cgst;
            v_line_igst := 0.00;
        END IF;

        v_calculated_subtotal := v_calculated_subtotal + ROUND(v_qty * v_unit_price, 2);
        v_total_item_discounts := v_total_item_discounts + v_discount;
        v_calculated_cgst := v_calculated_cgst + v_line_cgst;
        v_calculated_sgst := v_calculated_sgst + v_line_sgst;
        v_calculated_igst := v_calculated_igst + v_line_igst;
        v_calculated_tax := v_calculated_tax + v_line_tax;
    END LOOP;

    v_total_discount := v_total_item_discounts;
    v_calculated_grand_total := ROUND((v_calculated_subtotal - v_total_discount) + v_calculated_tax + v_rounding_adjustment, 2);

    IF v_client_grand_total IS NOT NULL AND ABS(v_calculated_grand_total - v_client_grand_total) > 1.00 THEN
        RAISE EXCEPTION 'Grand total mismatch: authoritative server total %, supplied %', v_calculated_grand_total, v_client_grand_total USING ERRCODE = '22023';
    END IF;

    -- Pass 1 (Payments): Pre-validate payment entries & idempotency BEFORE parent sale insert
    IF p_payments_json IS NOT NULL AND jsonb_typeof(p_payments_json) = 'array' THEN
        FOR v_payment IN SELECT * FROM jsonb_array_elements(p_payments_json)
        LOOP
            v_pay_idx := v_pay_idx + 1;
            v_pay_amount := (v_payment->>'amount')::NUMERIC;
            IF v_pay_amount IS NULL OR v_pay_amount <= 0 THEN
                RAISE EXCEPTION 'Payment amount must be greater than zero' USING ERRCODE = '22023';
            END IF;

            v_pay_method_text := UPPER(COALESCE(NULLIF(TRIM(v_payment->>'method'), ''), 'CASH'));
            IF v_pay_method_text = 'CREDIT' THEN
                -- On-account credit tender creates receivable balance without inserting a gateway payment row
                CONTINUE;
            END IF;

            IF v_pay_method_text NOT IN ('CASH', 'UPI', 'CARD', 'CREDIT_NOTE', 'SPLIT') THEN
                RAISE EXCEPTION 'Invalid payment method %', v_pay_method_text USING ERRCODE = '22023';
            END IF;

            v_pay_method := v_pay_method_text::payment_method;
            v_primary_method := COALESCE(v_primary_method, v_pay_method);
            v_payment_idemp := COALESCE(NULLIF(TRIM(v_payment->>'idempotencyKey'), ''), COALESCE(v_idempotency_key, v_sale_id) || '_' || v_pay_method_text || '_' || v_pay_idx);

            SELECT * INTO v_existing_payment
            FROM public.payments
            WHERE idempotency_key = v_payment_idemp;

            IF v_existing_payment IS NOT NULL THEN
                IF v_existing_payment.sale_id <> v_sale_id THEN
                    RAISE EXCEPTION 'Idempotency conflict: payment key % already belongs to another sale %', v_payment_idemp, v_existing_payment.sale_id USING ERRCODE = '23505';
                END IF;
                v_payment_sum := v_payment_sum + v_existing_payment.amount;
                IF v_existing_payment.gateway_status = 'VERIFIED' THEN
                    v_verified_paid := v_verified_paid + v_existing_payment.amount;
                END IF;
                IF v_existing_payment.method = 'CASH' THEN
                    v_cash_paid := v_cash_paid + v_existing_payment.amount;
                ELSE
                    v_non_cash_paid := v_non_cash_paid + v_existing_payment.amount;
                END IF;
            ELSE
                IF v_pay_method = 'CREDIT_NOTE' THEN
                    IF v_customer_id IS NULL THEN
                        RAISE EXCEPTION 'Customer required to apply CREDIT_NOTE payment' USING ERRCODE = '22023';
                    END IF;
                    v_credit_note_total := v_credit_note_total + v_pay_amount;
                    IF v_customer_record.current_receivable_balance < v_credit_note_total THEN
                        RAISE EXCEPTION 'Insufficient credit balance for customer %', v_customer_id USING ERRCODE = '22023';
                    END IF;
                    v_verified_paid := v_verified_paid + v_pay_amount;
                    v_non_cash_paid := v_non_cash_paid + v_pay_amount;
                ELSIF v_pay_method = 'CASH' THEN
                    v_verified_paid := v_verified_paid + v_pay_amount;
                    v_cash_paid := v_cash_paid + v_pay_amount;
                ELSE
                    v_non_cash_paid := v_non_cash_paid + v_pay_amount;
                END IF;
                v_payment_sum := v_payment_sum + v_pay_amount;
            END IF;
        END LOOP;
    END IF;

    -- Restrict change return strictly to CASH tenders (non-cash tenders cannot exceed grand_total)
    IF v_non_cash_paid > v_calculated_grand_total THEN
        RAISE EXCEPTION 'Non-cash tender amount (%) cannot exceed sale grand total (%). Overpayment change is restricted to CASH.',
            v_non_cash_paid, v_calculated_grand_total USING ERRCODE = '22023';
    END IF;

    -- Consistent calculations for amount_paid, change_returned, and unpaid_balance
    IF v_payment_sum > v_calculated_grand_total THEN
        v_change_returned := ROUND(v_payment_sum - v_calculated_grand_total, 2);
        v_amount_paid := v_calculated_grand_total;
    ELSE
        v_change_returned := 0.00;
        v_amount_paid := v_payment_sum;
    END IF;

    v_unpaid_balance := GREATEST(0.00, ROUND(v_calculated_grand_total - v_payment_sum, 2));

    -- Consistent payment_status distinction between verified vs pending gateway payments
    IF v_verified_paid >= v_calculated_grand_total THEN
        v_sale_payment_status := 'PAID';
    ELSIF v_verified_paid > 0 THEN
        v_sale_payment_status := 'PARTIALLY_PAID';
    ELSE
        v_sale_payment_status := 'PENDING';
    END IF;

    v_requested_primary := UPPER(COALESCE(NULLIF(TRIM(p_sale_json->>'primaryPaymentMethod'), ''), ''));
    IF v_requested_primary IN ('CASH', 'UPI', 'CARD', 'CREDIT_NOTE', 'SPLIT') THEN
        v_primary_method := v_requested_primary::payment_method;
    END IF;
    v_primary_method := COALESCE(v_primary_method, 'CASH'::payment_method);

    -- Step 2: Insert parent Sale Master Record BEFORE payments (satisfies payments_sale_id_fkey)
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
        COALESCE(NULLIF(TRIM(p_sale_json->>'invoiceNumber'), ''), 'INV-' || v_sale_id),
        COALESCE(NULLIF(TRIM(p_sale_json->>'receiptNumber'), ''), 'RCP-' || v_sale_id),
        v_org_id,
        v_branch_id,
        v_cashier_id,
        v_cashier_name,
        COALESCE(NULLIF(TRIM(p_sale_json->>'terminalCode'), ''), 'TERM-01'),
        v_customer_id,
        COALESCE(NULLIF(TRIM(p_sale_json->>'customerName'), ''), v_customer_name),
        p_sale_json->>'customerPhone',
        p_sale_json->>'customerGstin',
        v_calculated_subtotal,
        v_total_discount,
        p_sale_json->>'couponCode',
        v_calculated_cgst,
        v_calculated_sgst,
        v_calculated_igst,
        v_calculated_tax,
        v_rounding_adjustment,
        v_calculated_grand_total,
        v_amount_paid,
        v_change_returned,
        v_sale_payment_status,
        v_primary_method,
        'SYNCED',
        COALESCE((p_sale_json->>'isOfflineCreated')::BOOLEAN, false)
    );

    -- Step 3: Insert validated payment entries and debit CREDIT_NOTE balance
    v_pay_idx := 0;
    IF p_payments_json IS NOT NULL AND jsonb_typeof(p_payments_json) = 'array' THEN
        FOR v_payment IN SELECT * FROM jsonb_array_elements(p_payments_json)
        LOOP
            v_pay_idx := v_pay_idx + 1;
            v_pay_amount := (v_payment->>'amount')::NUMERIC;
            v_pay_method_text := UPPER(COALESCE(NULLIF(TRIM(v_payment->>'method'), ''), 'CASH'));

            IF v_pay_method_text = 'CREDIT' THEN
                CONTINUE;
            END IF;

            v_pay_method := v_pay_method_text::payment_method;
            v_payment_id := COALESCE(NULLIF(TRIM(v_payment->>'id'), ''), 'pay_' || v_sale_id || '_' || v_pay_method_text || '_' || v_pay_idx);
            v_payment_idemp := COALESCE(NULLIF(TRIM(v_payment->>'idempotencyKey'), ''), COALESCE(v_idempotency_key, v_sale_id) || '_' || v_pay_method_text || '_' || v_pay_idx);

            IF NOT EXISTS (SELECT 1 FROM public.payments WHERE idempotency_key = v_payment_idemp) THEN
                IF v_pay_method = 'CREDIT_NOTE' THEN
                    UPDATE public.customers
                    SET current_receivable_balance = current_receivable_balance - v_pay_amount,
                        updated_at = NOW()
                    WHERE id = v_customer_id AND organization_id = v_org_id AND current_receivable_balance >= v_pay_amount;
                    IF NOT FOUND THEN
                        RAISE EXCEPTION 'Insufficient credit balance for customer %', v_customer_id USING ERRCODE = '22023';
                    END IF;
                    v_pay_status := 'VERIFIED';
                ELSIF v_pay_method = 'CASH' THEN
                    v_pay_status := 'VERIFIED';
                ELSE
                    -- Electronic gateway payments remain PENDING until authoritative webhook confirmation
                    v_pay_status := 'PENDING';
                END IF;

                INSERT INTO public.payments (
                    id, idempotency_key, sale_id, customer_id,
                    method, amount, utr_or_ref, gateway_status, timestamp
                ) VALUES (
                    v_payment_id,
                    v_payment_idemp,
                    v_sale_id,
                    v_customer_id,
                    v_pay_method,
                    v_pay_amount,
                    v_payment->>'utrOrRef',
                    v_pay_status,
                    COALESCE((v_payment->>'timestamp')::TIMESTAMPTZ, NOW())
                );
            END IF;
        END LOOP;
    END IF;

    -- Step 4: Insert canonical sale_items and decrement product inventory for physical goods
    v_item_idx := 0;
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items_json)
    LOOP
        v_item_idx := v_item_idx + 1;
        v_prod_id := NULLIF(TRIM(v_item->>'productId'), '');
        v_qty := (v_item->>'quantity')::NUMERIC;
        v_discount := COALESCE((v_item->>'discount')::NUMERIC, 0.00);

        SELECT * INTO v_product
        FROM public.products
        WHERE id = v_prod_id AND organization_id = v_org_id;

        v_unit_price := v_product.selling_price;
        v_tax_rate := COALESCE(v_product.gst_rate, 0.00);
        v_line_subtotal := ROUND((v_qty * v_unit_price) - v_discount, 2);

        IF v_is_interstate THEN
            v_line_igst := ROUND(v_line_subtotal * (v_tax_rate / 100.0), 2);
            v_line_cgst := 0.00;
            v_line_sgst := 0.00;
            v_line_tax := v_line_igst;
        ELSE
            v_line_tax := ROUND(v_line_subtotal * (v_tax_rate / 100.0), 2);
            v_line_cgst := ROUND(v_line_tax / 2.0, 2);
            v_line_sgst := v_line_tax - v_line_cgst;
            v_line_igst := 0.00;
        END IF;

        INSERT INTO public.sale_items (
            id, sale_id, product_id, sku, product_name, hsn,
            item_type, sac_code,
            quantity, unit_price, discount, taxable_amount, gst_rate,
            cgst, sgst, igst, total
        ) VALUES (
            COALESCE(NULLIF(TRIM(v_item->>'id'), ''), v_sale_id || '_item_' || v_item_idx),
            v_sale_id,
            v_prod_id,
            v_product.sku,
            v_product.name,
            COALESCE(NULLIF(TRIM(v_product.hsn), ''), NULLIF(TRIM(v_product.sac_code), ''), '9983'),
            COALESCE(v_product.item_type, 'PRODUCT'),
            v_product.sac_code,
            v_qty,
            v_unit_price,
            v_discount,
            v_line_subtotal,
            v_tax_rate,
            v_line_cgst,
            v_line_sgst,
            v_line_igst,
            ROUND(v_line_subtotal + v_line_tax, 2)
        );

        v_is_service := (COALESCE(v_product.item_type, 'PRODUCT') = 'SERVICE') OR (COALESCE(v_product.track_inventory, TRUE) = FALSE);
        IF NOT v_is_service THEN
            UPDATE public.products
            SET current_stock = current_stock - v_qty,
                updated_at = NOW()
            WHERE id = v_prod_id AND organization_id = v_org_id
            RETURNING current_stock INTO v_current_stock;

            INSERT INTO public.stock_movements (
                id, organization_id, branch_id, product_id, product_name, sku,
                type, quantity_change, new_balance, reference_id, notes, performed_by
            ) VALUES (
                'mov_sale_' || v_sale_id || '_' || v_prod_id || '_' || v_item_idx,
                v_org_id,
                v_branch_id,
                v_prod_id,
                v_product.name,
                v_product.sku,
                'SALE',
                -v_qty,
                v_current_stock,
                COALESCE(NULLIF(TRIM(p_sale_json->>'receiptNumber'), ''), 'RCP-' || v_sale_id),
                'POS Sale checkout',
                v_cashier_name
            ) ON CONFLICT (id) DO NOTHING;
        END IF;
    END LOOP;

    -- Step 5: Update customer order statistics and unpaid credit receivable balance
    IF v_customer_id IS NOT NULL THEN
        UPDATE public.customers
        SET total_orders_count = COALESCE(total_orders_count, 0) + 1,
            current_receivable_balance = COALESCE(current_receivable_balance, 0.00) + v_unpaid_balance,
            updated_at = NOW()
        WHERE id = v_customer_id AND organization_id = v_org_id;
    END IF;

    RETURN jsonb_build_object(
        'status', 'SUCCESS',
        'sale_id', v_sale_id,
        'grand_total', v_calculated_grand_total,
        'amount_paid', v_amount_paid,
        'change_returned', v_change_returned,
        'unpaid_balance', v_unpaid_balance,
        'payment_status', v_sale_payment_status
    );
END;
$$;

REVOKE ALL ON FUNCTION public.process_sale_atomic(JSONB, JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_sale_atomic(JSONB, JSONB, JSONB) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 3. RESTORE PRE-20261217000000 public.post_journal_entry_atomic(text, text)
--    (Exact body from 20261121000000 + search_path = public, pg_temp from 20261210000001)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.post_journal_entry_atomic(
  p_journal_id text,
  p_actor_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_auth_id uuid;
  v_is_service_role boolean;
  v_caller_profile RECORD;
  v_actor_id text;
  v_actor_name text;
  v_actor_role text;
  v_journal public.journal_entries%ROWTYPE;
  v_total_debit numeric(15,2);
  v_total_credit numeric(15,2);
  v_line_count integer;
  v_locked_period text;
  v_line RECORD;
  v_acct public.chart_of_accounts%ROWTYPE;
  v_delta numeric(15,2);
  v_new_balance numeric(15,2);
BEGIN
  v_caller_auth_id := auth.uid();
  v_is_service_role := public.is_trusted_service_role();

  IF NOT v_is_service_role THEN
    IF v_caller_auth_id IS NULL THEN
      RAISE EXCEPTION 'Authentication required: valid session token must be provided';
    END IF;

    SELECT id, name, organization_id, role, is_active
    INTO v_caller_profile
    FROM public.user_profiles
    WHERE auth_user_id = v_caller_auth_id AND is_active = TRUE
    LIMIT 1;

    IF v_caller_profile IS NULL OR v_caller_profile.organization_id IS NULL THEN
      RAISE EXCEPTION 'Access Denied: Caller has no active organization profile';
    END IF;

    IF v_caller_profile.role NOT IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER') THEN
      RAISE EXCEPTION 'Access Denied: Role % is not authorized to post journal entries', v_caller_profile.role;
    END IF;
  END IF;

  -- Lock journal header for atomic transition
  SELECT * INTO v_journal
  FROM public.journal_entries
  WHERE id = p_journal_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Journal entry % not found', p_journal_id;
  END IF;

  IF NOT v_is_service_role AND v_journal.organization_id <> v_caller_profile.organization_id THEN
    RAISE EXCEPTION 'Access Denied: Cross-tenant journal posting is forbidden';
  END IF;

  IF v_caller_profile IS NOT NULL THEN
    v_actor_id := v_caller_profile.id;
    v_actor_name := v_caller_profile.name;
    v_actor_role := v_caller_profile.role::text;
  ELSE
    SELECT id, name, role::text INTO v_actor_id, v_actor_name, v_actor_role
    FROM public.user_profiles
    WHERE id = p_actor_id AND organization_id = v_journal.organization_id AND is_active = TRUE
    LIMIT 1;
    v_actor_id := COALESCE(v_actor_id, NULLIF(trim(p_actor_id), ''), 'SYSTEM');
    v_actor_name := COALESCE(v_actor_name, v_actor_id);
    v_actor_role := COALESCE(v_actor_role, 'SERVICE_ROLE');
  END IF;

  IF v_journal.status = 'POSTED' THEN
    RETURN jsonb_build_object('status', 'already_posted', 'journal_id', p_journal_id);
  END IF;

  IF v_journal.status = 'REVERSED' THEN
    RAISE EXCEPTION 'Cannot post a reversed journal entry (%)', p_journal_id;
  END IF;

  -- Check locked or closed accounting period
  SELECT name INTO v_locked_period
  FROM public.accounting_periods
  WHERE organization_id = v_journal.organization_id
    AND (is_locked = true OR status IN ('LOCKED', 'CLOSED'))
    AND v_journal.entry_date BETWEEN start_date AND end_date
  LIMIT 1;

  IF v_locked_period IS NOT NULL THEN
    RAISE EXCEPTION 'Accounting period "%" is locked for date %', v_locked_period, v_journal.entry_date;
  END IF;

  -- Aggregate and validate double-entry invariants
  SELECT
    COALESCE(SUM(debit), 0)::numeric(15,2),
    COALESCE(SUM(credit), 0)::numeric(15,2),
    COUNT(*)
  INTO v_total_debit, v_total_credit, v_line_count
  FROM public.journal_entry_lines
  WHERE journal_entry_id = p_journal_id
    AND organization_id = v_journal.organization_id;

  IF v_line_count < 2 THEN
    RAISE EXCEPTION 'Journal entry must contain at least 2 lines';
  END IF;

  IF v_total_debit <= 0 OR v_total_debit <> v_total_credit THEN
    RAISE EXCEPTION 'Unbalanced journal entry: total_debit (%) <> total_credit (%)', v_total_debit, v_total_credit;
  END IF;

  -- Update journal header status
  UPDATE public.journal_entries
  SET
    status = 'POSTED',
    total_debit = v_total_debit,
    total_credit = v_total_credit,
    approved_by = COALESCE(approved_by, v_actor_id),
    approved_by_name = COALESCE(approved_by_name, v_actor_name),
    posted_at = now(),
    updated_at = now()
  WHERE id = p_journal_id;

  -- Expand lines into immutable general_ledger and update chart_of_accounts balances
  FOR v_line IN
    SELECT * FROM public.journal_entry_lines
    WHERE journal_entry_id = p_journal_id
      AND organization_id = v_journal.organization_id
    ORDER BY line_order ASC
  LOOP
    SELECT * INTO v_acct
    FROM public.chart_of_accounts
    WHERE id = v_line.account_id
      AND organization_id = v_journal.organization_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Account % not found in organization Chart of Accounts', v_line.account_id;
    END IF;

    IF v_acct.normal_balance = 'DEBIT' THEN
      v_delta := v_line.debit - v_line.credit;
    ELSE
      v_delta := v_line.credit - v_line.debit;
    END IF;

    v_new_balance := ROUND(v_acct.current_balance + v_delta, 2);

    UPDATE public.chart_of_accounts
    SET current_balance = v_new_balance, updated_at = now()
    WHERE id = v_acct.id;

    INSERT INTO public.general_ledger (
      id, organization_id, branch_id, journal_entry_id, journal_number, entry_date,
      account_id, account_code, account_name, account_class,
      debit, credit, running_balance,
      source_type, source_id, reference_number, narration,
      party_type, party_id, party_name
    ) VALUES (
      'gl_' || p_journal_id || '_' || v_line.id,
      v_journal.organization_id,
      v_journal.branch_id,
      p_journal_id,
      v_journal.journal_number,
      v_journal.entry_date,
      v_acct.id,
      v_acct.code,
      v_acct.name,
      v_acct.account_class,
      v_line.debit,
      v_line.credit,
      v_new_balance,
      v_journal.source_type,
      v_journal.source_id,
      v_journal.reference_number,
      COALESCE(v_line.description, v_journal.narration),
      v_line.party_type,
      v_line.party_id,
      v_line.party_name
    )
    ON CONFLICT (id) DO NOTHING;
  END LOOP;

  -- Record immutable financial audit log with authoritative caller metadata
  INSERT INTO public.financial_audit_logs (
    id, organization_id, branch_id, entity_type, entity_id, action,
    actor_id, actor_name, actor_role, summary
  ) VALUES (
    'faud_' || extract(epoch from now())::bigint || '_' || substr(md5(p_journal_id), 1, 6),
    v_journal.organization_id,
    v_journal.branch_id,
    'JOURNAL_ENTRY',
    p_journal_id,
    'JOURNAL_POSTED',
    v_actor_id,
    v_actor_name,
    v_actor_role,
    format('Posted %s (%s) — Debits/Credits: %s', v_journal.journal_number, v_journal.narration, v_total_debit)
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN jsonb_build_object(
    'status', 'posted',
    'journal_id', p_journal_id,
    'total_debit', v_total_debit,
    'total_credit', v_total_credit
  );
END;
$$;

REVOKE ALL ON FUNCTION public.post_journal_entry_atomic(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_journal_entry_atomic(text, text) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
