-- ============================================================================
-- SLATE POS — Process Sale Product Diagnostics & Soft-Delete Enforcement
-- Target Migration: 20261218000000_process_sale_product_diagnostics.sql
--
-- Additive hardening of public.process_sale_atomic():
--   1. Enforces deleted_at IS NULL alongside COALESCE(is_active, TRUE) = TRUE
--      and organization_id = v_org_id when locking products for sale.
--   2. Distinguishes product failure root causes without weakening RLS or
--      leaking foreign-organization product attributes/names/prices/counts:
--        - Product ID does not exist -> ERRCODE 22023
--        - Product belongs to another organization -> ERRCODE 42501 (no cross-org leakage)
--        - Product is soft-deleted -> ERRCODE 22023
--        - Product is inactive -> ERRCODE 22023
-- ============================================================================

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
    v_actor_role TEXT := 'SERVICE_ROLE';
    v_sale_id VARCHAR(64);
    v_idempotency_key VARCHAR(128);
    v_existing_sale RECORD;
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
    v_product_diag RECORD;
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
    v_invoice_number VARCHAR(64);
    v_receipt_number VARCHAR(64);
    v_gl_result JSONB;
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
        v_actor_role := v_caller_profile.role::TEXT;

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

    -- Cross-tenant idempotency check: reject collisions across organizations; self-heal missing GL on replay
    SELECT id, organization_id, invoice_number, receipt_number, grand_total, amount_paid, change_returned, payment_status
    INTO v_existing_sale
    FROM public.sales
    WHERE id = v_sale_id OR (v_idempotency_key IS NOT NULL AND idempotency_key = v_idempotency_key)
    LIMIT 1;

    IF v_existing_sale.id IS NOT NULL THEN
        IF v_existing_sale.organization_id IS DISTINCT FROM v_org_id THEN
            RAISE EXCEPTION 'Access Denied: Sale idempotency collision across tenant boundary' USING ERRCODE = '42501';
        END IF;
        v_gl_result := public._post_sale_gl_internal(v_existing_sale.id, v_cashier_id, v_cashier_name, v_actor_role);
        RETURN jsonb_build_object(
            'status', 'ALREADY_EXISTS',
            'sale_id', v_existing_sale.id,
            'invoice_number', v_existing_sale.invoice_number,
            'receipt_number', v_existing_sale.receipt_number,
            'grand_total', v_existing_sale.grand_total,
            'amount_paid', v_existing_sale.amount_paid,
            'change_returned', v_existing_sale.change_returned,
            'unpaid_balance', GREATEST(0.00, ROUND(v_existing_sale.grand_total - COALESCE(v_existing_sale.amount_paid, 0.00), 2)),
            'payment_status', v_existing_sale.payment_status,
            'journal_entry_id', v_gl_result->>'journal_entry_id',
            'journal_number', v_gl_result->>'journal_number',
            'gl_posted', COALESCE((v_gl_result->>'gl_posted')::BOOLEAN, FALSE)
        );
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
        WHERE id = v_prod_id
          AND organization_id = v_org_id
          AND COALESCE(is_active, TRUE) = TRUE
          AND deleted_at IS NULL
        FOR UPDATE;

        IF v_product IS NULL THEN
            SELECT organization_id, is_active, deleted_at
            INTO v_product_diag
            FROM public.products
            WHERE id = v_prod_id
            LIMIT 1;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Product % does not exist', v_prod_id USING ERRCODE = '22023';
            ELSIF v_product_diag.organization_id IS DISTINCT FROM v_org_id THEN
                RAISE EXCEPTION 'Access Denied: Product % belongs to another organization and cannot be sold in %', v_prod_id, v_org_id USING ERRCODE = '42501';
            ELSIF v_product_diag.deleted_at IS NOT NULL THEN
                RAISE EXCEPTION 'Product % has been soft-deleted in organization %', v_prod_id, v_org_id USING ERRCODE = '22023';
            ELSIF v_product_diag.is_active = FALSE THEN
                RAISE EXCEPTION 'Product % is inactive in organization %', v_prod_id, v_org_id USING ERRCODE = '22023';
            ELSE
                RAISE EXCEPTION 'Active product % not found in organization %', v_prod_id, v_org_id USING ERRCODE = '22023';
            END IF;
        END IF;

        v_is_service := (COALESCE(v_product.item_type, 'PRODUCT') = 'SERVICE') OR (COALESCE(v_product.track_inventory, TRUE) = FALSE);
        IF NOT v_is_service AND v_product.current_stock < v_qty THEN
            RAISE EXCEPTION 'Insufficient stock for product % (Current: %, Requested: %)', v_product.name, v_product.current_stock, v_qty USING ERRCODE = '22023';
        END IF;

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

    IF v_non_cash_paid > v_calculated_grand_total THEN
        RAISE EXCEPTION 'Non-cash tender amount (%) cannot exceed sale grand total (%). Overpayment change is restricted to CASH.',
            v_non_cash_paid, v_calculated_grand_total USING ERRCODE = '22023';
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

    v_invoice_number := COALESCE(NULLIF(TRIM(p_sale_json->>'invoiceNumber'), ''), 'INV-' || v_sale_id);
    v_receipt_number := COALESCE(NULLIF(TRIM(p_sale_json->>'receiptNumber'), ''), 'RCP-' || v_sale_id);

    -- Step 2: Insert parent Sale Master Record BEFORE payments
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
        v_invoice_number,
        v_receipt_number,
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
        WHERE id = v_prod_id
          AND organization_id = v_org_id
          AND COALESCE(is_active, TRUE) = TRUE
          AND deleted_at IS NULL;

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
                v_receipt_number,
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

    -- Step 6: Atomically post double-entry GL within the exact same DB transaction
    v_gl_result := public._post_sale_gl_internal(v_sale_id, v_cashier_id, v_cashier_name, v_actor_role);

    RETURN jsonb_build_object(
        'status', 'SUCCESS',
        'sale_id', v_sale_id,
        'invoice_number', v_invoice_number,
        'receipt_number', v_receipt_number,
        'grand_total', v_calculated_grand_total,
        'amount_paid', v_amount_paid,
        'change_returned', v_change_returned,
        'unpaid_balance', v_unpaid_balance,
        'payment_status', v_sale_payment_status,
        'journal_entry_id', v_gl_result->>'journal_entry_id',
        'journal_number', v_gl_result->>'journal_number',
        'gl_posted', COALESCE((v_gl_result->>'gl_posted')::BOOLEAN, FALSE)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.process_sale_atomic(JSONB, JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_sale_atomic(JSONB, JSONB, JSONB) TO authenticated, service_role;
