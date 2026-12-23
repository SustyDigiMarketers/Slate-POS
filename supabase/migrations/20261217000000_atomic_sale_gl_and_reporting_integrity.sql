-- ==============================================================================
-- SLATE POS — Additive Migration: Atomic Sale ↔ General Ledger Posting &
--             Reporting Integrity Remediation
-- Migration: 20261217000000_atomic_sale_gl_and_reporting_integrity.sql
--
-- Purpose:
--   1. Eliminate split Sale / General Ledger posting where Cashiers could persist
--      sales/sale_items/payments without posting double-entry GL records.
--   2. Post balanced double-entry journal entries, journal lines, general ledger
--      rows, accounting_posting_records, and Chart of Accounts running balances
--      atomically inside public.process_sale_atomic().
--   3. Make ALREADY_EXISTS idempotent replays self-heal missing GL entries and
--      return authoritative canonical sale + journal identifiers.
--   4. Record accounting_posting_records inside post_journal_entry_atomic().
--   5. Provide read-only diagnostic RPC public.find_sales_missing_gl_postings().
--
-- Safety:
--   * Strictly additive / CREATE OR REPLACE only. Zero DROP TABLE / TRUNCATE /
--     historical backfill mutations.
--   * Preserves all RBAC, branch isolation, authoritative pricing, CASH-only
--     immediate verification, and least-privilege table grants.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. INTERNAL HELPER: Ensure Default COA & Post Balanced Sale GL Entry Atomically
--    Strictly revoked from PUBLIC, anon, and authenticated callers.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._post_sale_gl_internal(
    p_sale_id TEXT,
    p_actor_id TEXT DEFAULT 'usr_system',
    p_actor_name TEXT DEFAULT 'System Accounting Engine',
    p_actor_role TEXT DEFAULT 'SYSTEM'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_sale RECORD;
    v_existing_posting RECORD;
    v_existing_journal RECORD;
    v_entry_date DATE;
    v_journal_id TEXT;
    v_journal_number TEXT;
    v_idempotency_key TEXT;
    v_locked_period TEXT;
    v_cash_paid NUMERIC(15, 2) := 0.00;
    v_electronic_paid NUMERIC(15, 2) := 0.00;
    v_credit_note_paid NUMERIC(15, 2) := 0.00;
    v_cash_net NUMERIC(15, 2) := 0.00;
    v_total_settled NUMERIC(15, 2) := 0.00;
    v_unpaid_balance NUMERIC(15, 2) := 0.00;
    v_tax_total NUMERIC(15, 2) := 0.00;
    v_net_revenue NUMERIC(15, 2) := 0.00;
    v_cogs_total NUMERIC(15, 2) := 0.00;
    v_line_order INTEGER := 0;
    v_total_debit NUMERIC(15, 2) := 0.00;
    v_total_credit NUMERIC(15, 2) := 0.00;
    v_diff NUMERIC(15, 2) := 0.00;
    v_line RECORD;
    v_acct public.chart_of_accounts%ROWTYPE;
    v_delta NUMERIC(15, 2);
    v_new_balance NUMERIC(15, 2);
    v_narration TEXT;

    v_cash_acct_id TEXT;
    v_bank_acct_id TEXT;
    v_ar_acct_id TEXT;
    v_credit_acct_id TEXT;
    v_rev_acct_id TEXT;
    v_cgst_acct_id TEXT;
    v_sgst_acct_id TEXT;
    v_igst_acct_id TEXT;
    v_cogs_acct_id TEXT;
    v_inv_acct_id TEXT;
BEGIN
    SELECT * INTO v_sale
    FROM public.sales
    WHERE id = p_sale_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Sale % not found for GL posting', p_sale_id USING ERRCODE = '22023';
    END IF;

    -- Idempotency guard 1: existing accounting_posting_records
    SELECT * INTO v_existing_posting
    FROM public.accounting_posting_records
    WHERE organization_id = v_sale.organization_id
      AND source_type IN ('SALES_INVOICE', 'SALE')
      AND source_id = v_sale.id
    LIMIT 1;

    IF FOUND THEN
        SELECT id, journal_number INTO v_existing_journal
        FROM public.journal_entries
        WHERE id = v_existing_posting.journal_entry_id;

        RETURN jsonb_build_object(
            'gl_posted', TRUE,
            'journal_entry_id', v_existing_posting.journal_entry_id,
            'journal_number', COALESCE(v_existing_journal.journal_number, 'JRN-SALE-' || v_sale.id),
            'deduplicated', TRUE
        );
    END IF;

    -- Idempotency guard 2: existing POSTED journal_entries linked to this sale
    SELECT id, journal_number INTO v_existing_journal
    FROM public.journal_entries
    WHERE organization_id = v_sale.organization_id
      AND source_type IN ('SALES_INVOICE', 'SALE')
      AND source_id = v_sale.id
      AND status = 'POSTED'
    LIMIT 1;

    IF FOUND THEN
        INSERT INTO public.accounting_posting_records (
            id, organization_id, source_type, source_id, journal_entry_id, idempotency_key
        ) VALUES (
            'apr_sale_' || v_sale.id,
            v_sale.organization_id,
            'SALES_INVOICE',
            v_sale.id,
            v_existing_journal.id,
            'gl_sale_' || v_sale.id
        ) ON CONFLICT (organization_id, source_type, source_id) DO NOTHING;

        RETURN jsonb_build_object(
            'gl_posted', TRUE,
            'journal_entry_id', v_existing_journal.id,
            'journal_number', v_existing_journal.journal_number,
            'deduplicated', TRUE
        );
    END IF;

    -- Ensure required system Chart of Accounts exist for tenant (Cashier-safe internal seed)
    INSERT INTO public.chart_of_accounts (
        id, organization_id, branch_id, code, name, account_class, account_group,
        parent_code, normal_balance, tax_applicable, gst_tag, is_system, description
    )
    VALUES
        ('coa_' || v_sale.organization_id || '_1000', v_sale.organization_id, 'ALL', '1000', 'Current Assets', 'ASSET', 'Current Assets', NULL, 'DEBIT', false, NULL, true, 'Parent group for liquid & short-term assets'),
        ('coa_' || v_sale.organization_id || '_1010', v_sale.organization_id, 'ALL', '1010', 'Cash on Hand', 'ASSET', 'Cash & Bank', '1000', 'DEBIT', false, NULL, true, 'Counter cash drawers and petty cash'),
        ('coa_' || v_sale.organization_id || '_1020', v_sale.organization_id, 'ALL', '1020', 'Bank Accounts', 'ASSET', 'Cash & Bank', '1000', 'DEBIT', false, NULL, true, 'Primary operating business bank accounts'),
        ('coa_' || v_sale.organization_id || '_1100', v_sale.organization_id, 'ALL', '1100', 'Accounts Receivable (Sundry Debtors)', 'ASSET', 'Accounts Receivable', '1000', 'DEBIT', false, NULL, true, 'Outstanding balances owed by customers'),
        ('coa_' || v_sale.organization_id || '_1200', v_sale.organization_id, 'ALL', '1200', 'Inventory Asset (Stock-in-Hand)', 'ASSET', 'Inventory', '1000', 'DEBIT', false, NULL, true, 'Merchandise and finished goods held for sale'),
        ('coa_' || v_sale.organization_id || '_2100', v_sale.organization_id, 'ALL', '2100', 'Duties & Taxes Payable (GST Output)', 'LIABILITY', 'Tax Liabilities', NULL, 'CREDIT', false, NULL, true, 'GST collected on sales payable to authorities'),
        ('coa_' || v_sale.organization_id || '_2110', v_sale.organization_id, 'ALL', '2110', 'Output CGST', 'LIABILITY', 'Tax Liabilities', '2100', 'CREDIT', true, 'OUTPUT_CGST', true, 'Central GST Output Tax Liability'),
        ('coa_' || v_sale.organization_id || '_2120', v_sale.organization_id, 'ALL', '2120', 'Output SGST', 'LIABILITY', 'Tax Liabilities', '2100', 'CREDIT', true, 'OUTPUT_SGST', true, 'State GST Output Tax Liability'),
        ('coa_' || v_sale.organization_id || '_2130', v_sale.organization_id, 'ALL', '2130', 'Output IGST', 'LIABILITY', 'Tax Liabilities', '2100', 'CREDIT', true, 'OUTPUT_IGST', true, 'Integrated GST Output Tax Liability'),
        ('coa_' || v_sale.organization_id || '_2200', v_sale.organization_id, 'ALL', '2200', 'Customer Credit Balances & Advances', 'LIABILITY', 'Current Liabilities', NULL, 'CREDIT', false, NULL, true, 'Unapplied customer credit notes and advances'),
        ('coa_' || v_sale.organization_id || '_4000', v_sale.organization_id, 'ALL', '4000', 'Sales Revenue', 'INCOME', 'Direct Income', NULL, 'CREDIT', true, NULL, true, 'Gross retail and wholesale invoice revenue'),
        ('coa_' || v_sale.organization_id || '_5000', v_sale.organization_id, 'ALL', '5000', 'Cost of Goods Sold (COGS)', 'EXPENSE', 'Direct Expenses', NULL, 'DEBIT', false, NULL, true, 'Direct cost of inventory sold to customers')
    ON CONFLICT (organization_id, code) DO NOTHING;

    -- Resolve canonical account IDs by (organization_id, code) so existing custom IDs work
    SELECT id INTO v_cash_acct_id   FROM public.chart_of_accounts WHERE organization_id = v_sale.organization_id AND code = '1010' LIMIT 1;
    SELECT id INTO v_bank_acct_id   FROM public.chart_of_accounts WHERE organization_id = v_sale.organization_id AND code = '1020' LIMIT 1;
    SELECT id INTO v_ar_acct_id     FROM public.chart_of_accounts WHERE organization_id = v_sale.organization_id AND code = '1100' LIMIT 1;
    SELECT id INTO v_inv_acct_id    FROM public.chart_of_accounts WHERE organization_id = v_sale.organization_id AND code = '1200' LIMIT 1;
    SELECT id INTO v_cgst_acct_id   FROM public.chart_of_accounts WHERE organization_id = v_sale.organization_id AND code = '2110' LIMIT 1;
    SELECT id INTO v_sgst_acct_id   FROM public.chart_of_accounts WHERE organization_id = v_sale.organization_id AND code = '2120' LIMIT 1;
    SELECT id INTO v_igst_acct_id   FROM public.chart_of_accounts WHERE organization_id = v_sale.organization_id AND code = '2130' LIMIT 1;
    SELECT id INTO v_credit_acct_id FROM public.chart_of_accounts WHERE organization_id = v_sale.organization_id AND code = '2200' LIMIT 1;
    SELECT id INTO v_rev_acct_id    FROM public.chart_of_accounts WHERE organization_id = v_sale.organization_id AND code = '4000' LIMIT 1;
    SELECT id INTO v_cogs_acct_id   FROM public.chart_of_accounts WHERE organization_id = v_sale.organization_id AND code = '5000' LIMIT 1;

    IF v_cash_acct_id IS NULL OR v_bank_acct_id IS NULL OR v_ar_acct_id IS NULL OR v_rev_acct_id IS NULL THEN
        RAISE EXCEPTION 'Required system Chart of Accounts missing for organization %', v_sale.organization_id USING ERRCODE = '22023';
    END IF;

    v_entry_date := COALESCE((v_sale.created_at AT TIME ZONE 'UTC')::DATE, CURRENT_DATE);

    -- Enforce fiscal period lock protection
    SELECT name INTO v_locked_period
    FROM public.accounting_periods
    WHERE organization_id = v_sale.organization_id
      AND (is_locked = TRUE OR status IN ('LOCKED', 'CLOSED'))
      AND v_entry_date BETWEEN start_date AND end_date
    LIMIT 1;

    IF v_locked_period IS NOT NULL THEN
        RAISE EXCEPTION 'Accounting period "%" is locked for sale date %', v_locked_period, v_entry_date USING ERRCODE = '22023';
    END IF;

    -- Compute tender breakdown from authoritative persisted payments
    SELECT
        COALESCE(SUM(CASE WHEN method = 'CASH' THEN amount ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN method IN ('UPI', 'CARD', 'SPLIT') THEN amount ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN method = 'CREDIT_NOTE' THEN amount ELSE 0 END), 0)
    INTO v_cash_paid, v_electronic_paid, v_credit_note_paid
    FROM public.payments
    WHERE sale_id = v_sale.id;

    v_cash_net := GREATEST(0.00, ROUND(v_cash_paid - COALESCE(v_sale.change_returned, 0.00), 2));
    v_total_settled := ROUND(v_cash_net + v_electronic_paid + v_credit_note_paid, 2);
    v_unpaid_balance := GREATEST(0.00, ROUND(COALESCE(v_sale.grand_total, 0.00) - v_total_settled, 2));

    v_tax_total := ROUND(COALESCE(v_sale.cgst, 0.00) + COALESCE(v_sale.sgst, 0.00) + COALESCE(v_sale.igst, 0.00), 2);
    v_net_revenue := ROUND(GREATEST(0.00, COALESCE(v_sale.grand_total, 0.00) - v_tax_total), 2);

    -- Compute authoritative COGS from physical tracked products
    SELECT COALESCE(SUM(ROUND(COALESCE(p.cost_price, 0.00) * si.quantity, 2)), 0.00)
    INTO v_cogs_total
    FROM public.sale_items si
    JOIN public.products p
      ON p.id = si.product_id
     AND p.organization_id = v_sale.organization_id
    WHERE si.sale_id = v_sale.id
      AND COALESCE(si.item_type, COALESCE(p.item_type, 'PRODUCT')) <> 'SERVICE'
      AND COALESCE(p.track_inventory, TRUE) = TRUE;

    IF COALESCE(v_sale.grand_total, 0.00) <= 0.00 AND COALESCE(v_cogs_total, 0.00) <= 0.00 THEN
        RETURN jsonb_build_object(
            'gl_posted', TRUE,
            'journal_entry_id', NULL,
            'journal_number', NULL,
            'zero_value_sale', TRUE
        );
    END IF;

    v_journal_id := 'je_sale_' || v_sale.id;
    v_journal_number := 'JRN-SALE-' || COALESCE(NULLIF(TRIM(v_sale.invoice_number), ''), v_sale.id);
    -- Ensure unique journal_number in org even if custom invoice_number collides
    IF EXISTS (
        SELECT 1 FROM public.journal_entries
        WHERE organization_id = v_sale.organization_id
          AND journal_number = v_journal_number
          AND id <> v_journal_id
    ) THEN
        v_journal_number := 'JRN-SALE-' || v_sale.id;
    END IF;

    v_idempotency_key := 'gl_sale_' || v_sale.id;
    v_narration := 'Sales Invoice ' || COALESCE(NULLIF(TRIM(v_sale.invoice_number), ''), v_sale.id) ||
                   COALESCE(' — ' || NULLIF(TRIM(v_sale.customer_name), ''), '');

    -- Insert journal header in DRAFT state first, insert validated lines, then post & update GL
    INSERT INTO public.journal_entries (
        id, organization_id, branch_id, journal_number, entry_date, reference_number,
        narration, status, source_type, source_id, idempotency_key,
        total_debit, total_credit, created_by, created_by_name
    ) VALUES (
        v_journal_id,
        v_sale.organization_id,
        v_sale.branch_id,
        v_journal_number,
        v_entry_date,
        COALESCE(NULLIF(TRIM(v_sale.receipt_number), ''), v_sale.invoice_number),
        v_narration,
        'DRAFT',
        'SALES_INVOICE',
        v_sale.id,
        v_idempotency_key,
        0.00,
        0.00,
        COALESCE(NULLIF(TRIM(p_actor_id), ''), v_sale.cashier_id, 'usr_system'),
        COALESCE(NULLIF(TRIM(p_actor_name), ''), v_sale.cashier_name, 'System Accounting Engine')
    )
    ON CONFLICT (id) DO NOTHING;

    -- Helper inserts: Debit legs (Cash / Bank / Credit Note / Accounts Receivable)
    IF v_cash_net > 0 THEN
        v_line_order := v_line_order + 1;
        SELECT * INTO v_acct FROM public.chart_of_accounts WHERE id = v_cash_acct_id;
        INSERT INTO public.journal_entry_lines (
            id, journal_entry_id, organization_id, account_id, account_code, account_name,
            description, debit, credit, party_type, party_id, party_name, line_order
        ) VALUES (
            v_journal_id || '_l' || v_line_order, v_journal_id, v_sale.organization_id,
            v_acct.id, v_acct.code, v_acct.name,
            'Cash receipt on ' || COALESCE(v_sale.invoice_number, v_sale.id),
            v_cash_net, 0.00, 'CUSTOMER', v_sale.customer_id, v_sale.customer_name, v_line_order
        ) ON CONFLICT (id) DO NOTHING;
    END IF;

    IF v_electronic_paid > 0 THEN
        v_line_order := v_line_order + 1;
        SELECT * INTO v_acct FROM public.chart_of_accounts WHERE id = v_bank_acct_id;
        INSERT INTO public.journal_entry_lines (
            id, journal_entry_id, organization_id, account_id, account_code, account_name,
            description, debit, credit, party_type, party_id, party_name, line_order
        ) VALUES (
            v_journal_id || '_l' || v_line_order, v_journal_id, v_sale.organization_id,
            v_acct.id, v_acct.code, v_acct.name,
            'UPI/Card receipt on ' || COALESCE(v_sale.invoice_number, v_sale.id),
            v_electronic_paid, 0.00, 'CUSTOMER', v_sale.customer_id, v_sale.customer_name, v_line_order
        ) ON CONFLICT (id) DO NOTHING;
    END IF;

    IF v_credit_note_paid > 0 THEN
        v_line_order := v_line_order + 1;
        SELECT * INTO v_acct FROM public.chart_of_accounts WHERE id = COALESCE(v_credit_acct_id, v_ar_acct_id);
        INSERT INTO public.journal_entry_lines (
            id, journal_entry_id, organization_id, account_id, account_code, account_name,
            description, debit, credit, party_type, party_id, party_name, line_order
        ) VALUES (
            v_journal_id || '_l' || v_line_order, v_journal_id, v_sale.organization_id,
            v_acct.id, v_acct.code, v_acct.name,
            'Credit note applied on ' || COALESCE(v_sale.invoice_number, v_sale.id),
            v_credit_note_paid, 0.00, 'CUSTOMER', v_sale.customer_id, v_sale.customer_name, v_line_order
        ) ON CONFLICT (id) DO NOTHING;
    END IF;

    IF v_unpaid_balance > 0 THEN
        v_line_order := v_line_order + 1;
        SELECT * INTO v_acct FROM public.chart_of_accounts WHERE id = v_ar_acct_id;
        INSERT INTO public.journal_entry_lines (
            id, journal_entry_id, organization_id, account_id, account_code, account_name,
            description, debit, credit, party_type, party_id, party_name, line_order
        ) VALUES (
            v_journal_id || '_l' || v_line_order, v_journal_id, v_sale.organization_id,
            v_acct.id, v_acct.code, v_acct.name,
            'Accounts Receivable on ' || COALESCE(v_sale.invoice_number, v_sale.id),
            v_unpaid_balance, 0.00, 'CUSTOMER', v_sale.customer_id, v_sale.customer_name, v_line_order
        ) ON CONFLICT (id) DO NOTHING;
    END IF;

    -- Credit legs: Sales Revenue + Output GST
    IF v_net_revenue > 0 THEN
        v_line_order := v_line_order + 1;
        SELECT * INTO v_acct FROM public.chart_of_accounts WHERE id = v_rev_acct_id;
        INSERT INTO public.journal_entry_lines (
            id, journal_entry_id, organization_id, account_id, account_code, account_name,
            description, debit, credit, party_type, party_id, party_name, line_order
        ) VALUES (
            v_journal_id || '_l' || v_line_order, v_journal_id, v_sale.organization_id,
            v_acct.id, v_acct.code, v_acct.name,
            'Sales revenue ' || COALESCE(v_sale.invoice_number, v_sale.id),
            0.00, v_net_revenue, 'CUSTOMER', v_sale.customer_id, v_sale.customer_name, v_line_order
        ) ON CONFLICT (id) DO NOTHING;
    END IF;

    IF COALESCE(v_sale.cgst, 0.00) > 0 AND v_cgst_acct_id IS NOT NULL THEN
        v_line_order := v_line_order + 1;
        SELECT * INTO v_acct FROM public.chart_of_accounts WHERE id = v_cgst_acct_id;
        INSERT INTO public.journal_entry_lines (
            id, journal_entry_id, organization_id, account_id, account_code, account_name,
            description, debit, credit, line_order
        ) VALUES (
            v_journal_id || '_l' || v_line_order, v_journal_id, v_sale.organization_id,
            v_acct.id, v_acct.code, v_acct.name,
            'Output CGST on ' || COALESCE(v_sale.invoice_number, v_sale.id),
            0.00, ROUND(v_sale.cgst, 2), v_line_order
        ) ON CONFLICT (id) DO NOTHING;
    END IF;

    IF COALESCE(v_sale.sgst, 0.00) > 0 AND v_sgst_acct_id IS NOT NULL THEN
        v_line_order := v_line_order + 1;
        SELECT * INTO v_acct FROM public.chart_of_accounts WHERE id = v_sgst_acct_id;
        INSERT INTO public.journal_entry_lines (
            id, journal_entry_id, organization_id, account_id, account_code, account_name,
            description, debit, credit, line_order
        ) VALUES (
            v_journal_id || '_l' || v_line_order, v_journal_id, v_sale.organization_id,
            v_acct.id, v_acct.code, v_acct.name,
            'Output SGST on ' || COALESCE(v_sale.invoice_number, v_sale.id),
            0.00, ROUND(v_sale.sgst, 2), v_line_order
        ) ON CONFLICT (id) DO NOTHING;
    END IF;

    IF COALESCE(v_sale.igst, 0.00) > 0 AND v_igst_acct_id IS NOT NULL THEN
        v_line_order := v_line_order + 1;
        SELECT * INTO v_acct FROM public.chart_of_accounts WHERE id = v_igst_acct_id;
        INSERT INTO public.journal_entry_lines (
            id, journal_entry_id, organization_id, account_id, account_code, account_name,
            description, debit, credit, line_order
        ) VALUES (
            v_journal_id || '_l' || v_line_order, v_journal_id, v_sale.organization_id,
            v_acct.id, v_acct.code, v_acct.name,
            'Output IGST on ' || COALESCE(v_sale.invoice_number, v_sale.id),
            0.00, ROUND(v_sale.igst, 2), v_line_order
        ) ON CONFLICT (id) DO NOTHING;
    END IF;

    -- Balance sub-rupee rounding differences cleanly before adding COGS
    SELECT COALESCE(SUM(debit), 0.00), COALESCE(SUM(credit), 0.00)
    INTO v_total_debit, v_total_credit
    FROM public.journal_entry_lines
    WHERE journal_entry_id = v_journal_id AND organization_id = v_sale.organization_id;

    v_diff := ROUND(v_total_debit - v_total_credit, 2);
    IF ABS(v_diff) > 0.00 AND ABS(v_diff) <= 1.00 THEN
        v_line_order := v_line_order + 1;
        IF v_diff > 0 THEN
            SELECT * INTO v_acct FROM public.chart_of_accounts WHERE id = v_rev_acct_id;
            INSERT INTO public.journal_entry_lines (
                id, journal_entry_id, organization_id, account_id, account_code, account_name,
                description, debit, credit, line_order
            ) VALUES (
                v_journal_id || '_l' || v_line_order, v_journal_id, v_sale.organization_id,
                v_acct.id, v_acct.code, v_acct.name,
                'Rounding adjustment on ' || COALESCE(v_sale.invoice_number, v_sale.id),
                0.00, v_diff, v_line_order
            ) ON CONFLICT (id) DO NOTHING;
        ELSE
            SELECT * INTO v_acct FROM public.chart_of_accounts WHERE id = v_ar_acct_id;
            INSERT INTO public.journal_entry_lines (
                id, journal_entry_id, organization_id, account_id, account_code, account_name,
                description, debit, credit, line_order
            ) VALUES (
                v_journal_id || '_l' || v_line_order, v_journal_id, v_sale.organization_id,
                v_acct.id, v_acct.code, v_acct.name,
                'Rounding adjustment on ' || COALESCE(v_sale.invoice_number, v_sale.id),
                ABS(v_diff), 0.00, v_line_order
            ) ON CONFLICT (id) DO NOTHING;
        END IF;
    END IF;

    -- Cost of Goods Sold (Dr 5000) & Inventory Asset Reduction (Cr 1200)
    IF v_cogs_total > 0 AND v_cogs_acct_id IS NOT NULL AND v_inv_acct_id IS NOT NULL THEN
        v_line_order := v_line_order + 1;
        SELECT * INTO v_acct FROM public.chart_of_accounts WHERE id = v_cogs_acct_id;
        INSERT INTO public.journal_entry_lines (
            id, journal_entry_id, organization_id, account_id, account_code, account_name,
            description, debit, credit, line_order
        ) VALUES (
            v_journal_id || '_l' || v_line_order, v_journal_id, v_sale.organization_id,
            v_acct.id, v_acct.code, v_acct.name,
            'COGS for ' || COALESCE(v_sale.invoice_number, v_sale.id),
            v_cogs_total, 0.00, v_line_order
        ) ON CONFLICT (id) DO NOTHING;

        v_line_order := v_line_order + 1;
        SELECT * INTO v_acct FROM public.chart_of_accounts WHERE id = v_inv_acct_id;
        INSERT INTO public.journal_entry_lines (
            id, journal_entry_id, organization_id, account_id, account_code, account_name,
            description, debit, credit, line_order
        ) VALUES (
            v_journal_id || '_l' || v_line_order, v_journal_id, v_sale.organization_id,
            v_acct.id, v_acct.code, v_acct.name,
            'Inventory reduction for ' || COALESCE(v_sale.invoice_number, v_sale.id),
            0.00, v_cogs_total, v_line_order
        ) ON CONFLICT (id) DO NOTHING;
    END IF;

    -- Validate double-entry balance
    SELECT COALESCE(SUM(debit), 0.00), COALESCE(SUM(credit), 0.00)
    INTO v_total_debit, v_total_credit
    FROM public.journal_entry_lines
    WHERE journal_entry_id = v_journal_id AND organization_id = v_sale.organization_id;

    IF v_total_debit <= 0.00 OR v_total_debit <> v_total_credit THEN
        RAISE EXCEPTION 'Sale GL entry unbalanced for sale % (Dr %, Cr %)', v_sale.id, v_total_debit, v_total_credit USING ERRCODE = '22023';
    END IF;

    -- Transition journal header to POSTED
    UPDATE public.journal_entries
    SET status = 'POSTED',
        total_debit = v_total_debit,
        total_credit = v_total_credit,
        approved_by = COALESCE(NULLIF(TRIM(p_actor_id), ''), v_sale.cashier_id, 'usr_system'),
        approved_by_name = COALESCE(NULLIF(TRIM(p_actor_name), ''), v_sale.cashier_name, 'System Accounting Engine'),
        posted_at = NOW(),
        updated_at = NOW()
    WHERE id = v_journal_id;

    -- Post each line to immutable general_ledger and update chart_of_accounts balances
    FOR v_line IN
        SELECT * FROM public.journal_entry_lines
        WHERE journal_entry_id = v_journal_id AND organization_id = v_sale.organization_id
        ORDER BY line_order ASC
    LOOP
        SELECT * INTO v_acct
        FROM public.chart_of_accounts
        WHERE id = v_line.account_id AND organization_id = v_sale.organization_id
        FOR UPDATE;

        IF v_acct.normal_balance = 'DEBIT' THEN
            v_delta := v_line.debit - v_line.credit;
        ELSE
            v_delta := v_line.credit - v_line.debit;
        END IF;

        v_new_balance := ROUND(COALESCE(v_acct.current_balance, 0.00) + v_delta, 2);

        UPDATE public.chart_of_accounts
        SET current_balance = v_new_balance, updated_at = NOW()
        WHERE id = v_acct.id;

        INSERT INTO public.general_ledger (
            id, organization_id, branch_id, journal_entry_id, journal_number, entry_date,
            account_id, account_code, account_name, account_class,
            debit, credit, running_balance,
            source_type, source_id, reference_number, narration,
            party_type, party_id, party_name
        ) VALUES (
            'gl_' || v_journal_id || '_' || v_line.id,
            v_sale.organization_id,
            v_sale.branch_id,
            v_journal_id,
            v_journal_number,
            v_entry_date,
            v_acct.id,
            v_acct.code,
            v_acct.name,
            v_acct.account_class,
            v_line.debit,
            v_line.credit,
            v_new_balance,
            'SALES_INVOICE',
            v_sale.id,
            COALESCE(NULLIF(TRIM(v_sale.receipt_number), ''), v_sale.invoice_number),
            COALESCE(v_line.description, v_narration),
            v_line.party_type,
            v_line.party_id,
            v_line.party_name
        ) ON CONFLICT (id) DO NOTHING;
    END LOOP;

    INSERT INTO public.accounting_posting_records (
        id, organization_id, source_type, source_id, journal_entry_id, idempotency_key
    ) VALUES (
        'apr_sale_' || v_sale.id,
        v_sale.organization_id,
        'SALES_INVOICE',
        v_sale.id,
        v_journal_id,
        v_idempotency_key
    ) ON CONFLICT (organization_id, source_type, source_id) DO NOTHING;

    INSERT INTO public.financial_audit_logs (
        id, organization_id, branch_id, entity_type, entity_id, action,
        actor_id, actor_name, actor_role, summary
    ) VALUES (
        'faud_sale_' || v_sale.id,
        v_sale.organization_id,
        v_sale.branch_id,
        'JOURNAL_ENTRY',
        v_journal_id,
        'JOURNAL_POSTED',
        COALESCE(NULLIF(TRIM(p_actor_id), ''), v_sale.cashier_id, 'usr_system'),
        COALESCE(NULLIF(TRIM(p_actor_name), ''), v_sale.cashier_name, 'System Accounting Engine'),
        COALESCE(NULLIF(TRIM(p_actor_role), ''), 'CASHIER'),
        format('Auto-posted Sale GL %s for invoice %s (Dr/Cr %s)', v_journal_number, COALESCE(v_sale.invoice_number, v_sale.id), v_total_debit)
    ) ON CONFLICT (id) DO NOTHING;

    RETURN jsonb_build_object(
        'gl_posted', TRUE,
        'journal_entry_id', v_journal_id,
        'journal_number', v_journal_number,
        'total_debit', v_total_debit,
        'total_credit', v_total_credit
    );
END;
$$;

REVOKE ALL ON FUNCTION public._post_sale_gl_internal(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._post_sale_gl_internal(TEXT, TEXT, TEXT, TEXT) TO service_role;

-- ------------------------------------------------------------------------------
-- 2. ATOMIC SALE CHECKOUT & DOUBLE-ENTRY GL POSTING IN ONE TRANSACTION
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
        WHERE id = v_prod_id AND organization_id = v_org_id AND COALESCE(is_active, TRUE) = TRUE
        FOR UPDATE;

        IF v_product IS NULL THEN
            RAISE EXCEPTION 'Active product % not found in organization %', v_prod_id, v_org_id USING ERRCODE = '22023';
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

-- ------------------------------------------------------------------------------
-- 3. HARDEN post_journal_entry_atomic: Record accounting_posting_records cleanly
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
    IF v_journal.source_id IS NOT NULL AND TRIM(v_journal.source_id) <> '' THEN
      INSERT INTO public.accounting_posting_records (
        id, organization_id, source_type, source_id, journal_entry_id, idempotency_key
      ) VALUES (
        'apr_' || v_journal.source_type || '_' || v_journal.source_id,
        v_journal.organization_id,
        v_journal.source_type,
        v_journal.source_id,
        v_journal.id,
        COALESCE(NULLIF(TRIM(v_journal.idempotency_key), ''), 'gl_' || v_journal.source_type || '_' || v_journal.source_id)
      ) ON CONFLICT (organization_id, source_type, source_id) DO NOTHING;
    END IF;
    RETURN jsonb_build_object('status', 'already_posted', 'journal_id', p_journal_id);
  END IF;

  IF v_journal.status = 'REVERSED' THEN
    RAISE EXCEPTION 'Cannot post a reversed journal entry (%)', p_journal_id;
  END IF;

  SELECT name INTO v_locked_period
  FROM public.accounting_periods
  WHERE organization_id = v_journal.organization_id
    AND (is_locked = true OR status IN ('LOCKED', 'CLOSED'))
    AND v_journal.entry_date BETWEEN start_date AND end_date
  LIMIT 1;

  IF v_locked_period IS NOT NULL THEN
    RAISE EXCEPTION 'Accounting period "%" is locked for date %', v_locked_period, v_journal.entry_date;
  END IF;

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

  IF v_journal.source_id IS NOT NULL AND TRIM(v_journal.source_id) <> '' THEN
    INSERT INTO public.accounting_posting_records (
      id, organization_id, source_type, source_id, journal_entry_id, idempotency_key
    ) VALUES (
      'apr_' || v_journal.source_type || '_' || v_journal.source_id,
      v_journal.organization_id,
      v_journal.source_type,
      v_journal.source_id,
      v_journal.id,
      COALESCE(NULLIF(TRIM(v_journal.idempotency_key), ''), 'gl_' || v_journal.source_type || '_' || v_journal.source_id)
    ) ON CONFLICT (organization_id, source_type, source_id) DO NOTHING;
  END IF;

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

-- ------------------------------------------------------------------------------
-- 4. READ-ONLY RECONCILIATION DIAGNOSTIC RPC: Find Sales Missing GL Postings
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.find_sales_missing_gl_postings(
    p_org_id TEXT DEFAULT NULL
)
RETURNS TABLE (
    sale_id VARCHAR,
    invoice_number VARCHAR,
    receipt_number VARCHAR,
    organization_id VARCHAR,
    branch_id VARCHAR,
    grand_total NUMERIC,
    payment_status TEXT,
    created_at TIMESTAMPTZ,
    reason TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_auth_id UUID := auth.uid();
    v_is_service_role BOOLEAN := public.is_trusted_service_role();
    v_caller_profile RECORD;
    v_target_org TEXT;
BEGIN
    IF NOT v_is_service_role THEN
        IF v_caller_auth_id IS NULL THEN
            RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
        END IF;

        SELECT up.id, up.organization_id, up.role
        INTO v_caller_profile
        FROM public.user_profiles up
        WHERE up.auth_user_id = v_caller_auth_id AND up.is_active = TRUE
        LIMIT 1;

        IF v_caller_profile IS NULL OR v_caller_profile.organization_id IS NULL THEN
            RAISE EXCEPTION 'Access Denied: Active organization profile required' USING ERRCODE = '42501';
        END IF;

        IF NOT (public.has_permission('REPORTS_FINANCIAL_VIEW') OR public.has_permission('AUDIT_VIEW')) THEN
            RAISE EXCEPTION 'Access Denied: Financial report or audit permission required' USING ERRCODE = '42501';
        END IF;

        v_target_org := v_caller_profile.organization_id;
    ELSE
        v_target_org := NULLIF(TRIM(p_org_id), '');
    END IF;

    RETURN QUERY
    SELECT
        s.id AS sale_id,
        s.invoice_number,
        s.receipt_number,
        s.organization_id,
        s.branch_id,
        s.grand_total,
        s.payment_status::TEXT AS payment_status,
        s.created_at,
        'MISSING_POSTED_GL_ENTRY'::TEXT AS reason
    FROM public.sales s
    WHERE (v_target_org IS NULL OR s.organization_id = v_target_org)
      AND COALESCE(s.grand_total, 0) > 0
      AND NOT EXISTS (
          SELECT 1
          FROM public.journal_entries je
          WHERE je.organization_id = s.organization_id
            AND je.source_type IN ('SALES_INVOICE', 'SALE')
            AND je.source_id = s.id
            AND je.status = 'POSTED'
      )
      AND NOT EXISTS (
          SELECT 1
          FROM public.accounting_posting_records apr
          WHERE apr.organization_id = s.organization_id
            AND apr.source_type IN ('SALES_INVOICE', 'SALE')
            AND apr.source_id = s.id
      )
    ORDER BY s.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.find_sales_missing_gl_postings(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_sales_missing_gl_postings(TEXT) TO authenticated, service_role;

COMMIT;
