-- ==============================================================================
-- SLATE POS — READ-ONLY Production Incident Diagnostic Script
-- Incident: Pending Transaction & Missing General Ledger Entries (org_apex_01)
-- Date: 2026-12-18
--
-- SAFETY: STRICTLY READ-ONLY (SELECT statements only). Zero mutations.
-- Safe to execute directly in the Supabase SQL Editor against production.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- A. REMOTE MIGRATION HISTORY & RPC DEPENDENCY VERIFICATION
--    Critical check: 20261218000000 calls public._post_sale_gl_internal(),
--    which is created by 20261217000000. Both must be verified before deploy.
-- ------------------------------------------------------------------------------
SELECT
    version,
    name
FROM supabase_migrations.schema_migrations
WHERE version IN ('20261210000001', '20261217000000', '20261218000000')
   OR version >= '20261206000000'
ORDER BY version ASC;

SELECT
    p.proname AS function_name,
    pg_get_function_identity_arguments(p.oid) AS signature,
    p.prosecdef AS is_security_definer,
    has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
    has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
    has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_exec,
    (pg_get_functiondef(p.oid) ILIKE '%_post_sale_gl_internal%') AS calls_gl_internal,
    (pg_get_functiondef(p.oid) ILIKE '%deleted_at IS NULL%') AS enforces_soft_delete,
    (pg_get_functiondef(p.oid) ILIKE '%belongs to another organization%') AS has_20261218_diagnostics
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
      '_post_sale_gl_internal',
      'process_sale_atomic',
      'post_journal_entry_atomic',
      'find_sales_missing_gl_postings'
  )
ORDER BY p.proname;

-- ------------------------------------------------------------------------------
-- B. EXACT SALES ROWS FOR AFFECTED INVOICES & INCIDENT DATE (org_apex_01)
-- ------------------------------------------------------------------------------
SELECT
    s.id AS sale_id,
    s.idempotency_key,
    s.invoice_number,
    s.receipt_number,
    s.organization_id,
    s.branch_id,
    s.cashier_id,
    s.cashier_name,
    s.customer_id,
    s.customer_name,
    s.subtotal,
    s.total_discount,
    s.cgst,
    s.sgst,
    s.igst,
    s.total_tax,
    s.rounding_adjustment,
    s.grand_total,
    ROUND((s.subtotal - COALESCE(s.total_discount, 0) + COALESCE(s.cgst, 0) + COALESCE(s.sgst, 0) + COALESCE(s.igst, 0) + COALESCE(s.rounding_adjustment, 0)) - s.grand_total, 2) AS header_math_diff,
    s.amount_paid,
    s.change_returned,
    s.payment_status,
    s.primary_payment_method,
    s.sync_status,
    s.is_offline_created,
    s.created_at
FROM public.sales s
WHERE s.organization_id = 'org_apex_01'
  AND (
      s.invoice_number IN ('INV-26-0454', 'INV-26-0455')
      OR (s.created_at AT TIME ZONE 'UTC')::DATE = DATE '2026-12-18'
  )
ORDER BY s.invoice_number, s.created_at ASC, s.id ASC;

-- ------------------------------------------------------------------------------
-- C. DUPLICATE INVOICE NUMBER / IDEMPOTENCY KEY / NEAR-DUPLICATE SALE AUDIT
-- ------------------------------------------------------------------------------
SELECT
    s.organization_id,
    s.invoice_number,
    COUNT(*) AS row_count,
    ARRAY_AGG(s.id ORDER BY s.created_at, s.id) AS sale_ids,
    ARRAY_AGG(s.grand_total ORDER BY s.created_at, s.id) AS amounts,
    ARRAY_AGG(s.created_at ORDER BY s.created_at, s.id) AS created_timestamps,
    ARRAY_AGG(s.customer_name ORDER BY s.created_at, s.id) AS customers
FROM public.sales s
WHERE s.organization_id = 'org_apex_01'
GROUP BY s.organization_id, s.invoice_number
HAVING COUNT(*) > 1
ORDER BY MAX(s.created_at) DESC;

SELECT
    a.id AS sale_id_a,
    b.id AS sale_id_b,
    a.invoice_number,
    a.grand_total,
    a.customer_id,
    a.created_at AS created_a,
    b.created_at AS created_b,
    EXTRACT(EPOCH FROM (b.created_at - a.created_at)) AS seconds_apart
FROM public.sales a
JOIN public.sales b
  ON a.organization_id = b.organization_id
 AND a.id < b.id
 AND a.grand_total = b.grand_total
 AND COALESCE(a.customer_id, '') = COALESCE(b.customer_id, '')
 AND ABS(EXTRACT(EPOCH FROM (b.created_at - a.created_at))) <= 600
WHERE a.organization_id = 'org_apex_01'
  AND (
      a.invoice_number IN ('INV-26-0454', 'INV-26-0455')
      OR (a.created_at AT TIME ZONE 'UTC')::DATE = DATE '2026-12-18'
  )
ORDER BY a.created_at ASC;

-- ------------------------------------------------------------------------------
-- D. LINE ITEMS & PRODUCT STATE (including prod_1797502614274_d7ku / SKU 9965)
-- ------------------------------------------------------------------------------
SELECT
    p.id,
    p.organization_id,
    p.branch_id,
    p.sku,
    p.name,
    p.item_type,
    p.track_inventory,
    p.cost_price,
    p.selling_price,
    p.gst_rate,
    p.current_stock,
    p.is_active,
    p.deleted_at,
    p.updated_at
FROM public.products p
WHERE p.id = 'prod_1797502614274_d7ku'
   OR (p.organization_id = 'org_apex_01' AND p.sku = '9965');

SELECT
    s.id AS sale_id,
    s.invoice_number,
    si.id AS sale_item_id,
    si.product_id,
    si.sku,
    si.product_name,
    si.item_type,
    si.quantity,
    si.unit_price,
    si.discount,
    si.taxable_amount,
    si.gst_rate,
    si.cgst,
    si.sgst,
    si.igst,
    si.total,
    p.organization_id AS product_org_id,
    p.is_active AS product_is_active,
    p.deleted_at AS product_deleted_at,
    p.track_inventory AS product_track_inventory,
    p.cost_price AS product_cost_price
FROM public.sales s
LEFT JOIN public.sale_items si ON si.sale_id = s.id
LEFT JOIN public.products p ON p.id = si.product_id
WHERE s.organization_id = 'org_apex_01'
  AND (
      s.invoice_number IN ('INV-26-0454', 'INV-26-0455')
      OR (s.created_at AT TIME ZONE 'UTC')::DATE = DATE '2026-12-18'
  )
ORDER BY s.invoice_number, s.created_at, si.id;

-- ------------------------------------------------------------------------------
-- E. PAYMENTS RECONCILIATION PER SALE (verifies _post_sale_gl_internal balance)
-- ------------------------------------------------------------------------------
SELECT
    s.id AS sale_id,
    s.invoice_number,
    s.grand_total,
    s.amount_paid AS sale_amount_paid,
    s.change_returned,
    COALESCE(SUM(CASE WHEN py.method = 'CASH' THEN py.amount ELSE 0 END), 0) AS cash_payments,
    COALESCE(SUM(CASE WHEN py.method IN ('UPI', 'CARD', 'SPLIT') THEN py.amount ELSE 0 END), 0) AS electronic_payments,
    COALESCE(SUM(CASE WHEN py.method = 'CREDIT_NOTE' THEN py.amount ELSE 0 END), 0) AS credit_note_payments,
    COALESCE(SUM(py.amount), 0) AS raw_payments_sum,
    GREATEST(0, COALESCE(SUM(CASE WHEN py.method = 'CASH' THEN py.amount ELSE 0 END), 0) - COALESCE(s.change_returned, 0))
      + COALESCE(SUM(CASE WHEN py.method IN ('UPI', 'CARD', 'SPLIT') THEN py.amount ELSE 0 END), 0)
      + COALESCE(SUM(CASE WHEN py.method = 'CREDIT_NOTE' THEN py.amount ELSE 0 END), 0) AS net_settled_for_gl,
    COUNT(py.id) AS payment_rows
FROM public.sales s
LEFT JOIN public.payments py ON py.sale_id = s.id
WHERE s.organization_id = 'org_apex_01'
  AND (
      s.invoice_number IN ('INV-26-0454', 'INV-26-0455')
      OR (s.created_at AT TIME ZONE 'UTC')::DATE = DATE '2026-12-18'
  )
GROUP BY s.id, s.invoice_number, s.grand_total, s.amount_paid, s.change_returned
ORDER BY s.invoice_number, s.id;

-- ------------------------------------------------------------------------------
-- F. JOURNAL ENTRIES, GENERAL LEDGER & POSTING RECORDS (ANY STATUS)
-- ------------------------------------------------------------------------------
SELECT
    s.id AS sale_id,
    s.invoice_number,
    s.grand_total,
    je.id AS journal_entry_id,
    je.journal_number,
    je.status AS journal_status,
    je.source_type AS journal_source_type,
    je.total_debit AS je_total_debit,
    je.total_credit AS je_total_credit,
    (SELECT COALESCE(SUM(jl.debit), 0) FROM public.journal_entry_lines jl WHERE jl.journal_entry_id = je.id) AS lines_debit,
    (SELECT COALESCE(SUM(jl.credit), 0) FROM public.journal_entry_lines jl WHERE jl.journal_entry_id = je.id) AS lines_credit,
    (SELECT COUNT(*) FROM public.general_ledger gl WHERE gl.journal_entry_id = je.id) AS gl_row_count,
    (SELECT COALESCE(SUM(gl.debit), 0) FROM public.general_ledger gl WHERE gl.journal_entry_id = je.id) AS gl_debit,
    (SELECT COALESCE(SUM(gl.credit), 0) FROM public.general_ledger gl WHERE gl.journal_entry_id = je.id) AS gl_credit,
    apr.id AS posting_record_id,
    apr.journal_entry_id AS posting_journal_id
FROM public.sales s
LEFT JOIN public.journal_entries je
  ON je.organization_id = s.organization_id
 AND je.source_id = s.id
 AND je.source_type IN ('SALES_INVOICE', 'SALE')
LEFT JOIN public.accounting_posting_records apr
  ON apr.organization_id = s.organization_id
 AND apr.source_id = s.id
 AND apr.source_type IN ('SALES_INVOICE', 'SALE')
WHERE s.organization_id = 'org_apex_01'
  AND (
      s.invoice_number IN ('INV-26-0454', 'INV-26-0455')
      OR (s.created_at AT TIME ZONE 'UTC')::DATE = DATE '2026-12-18'
  )
ORDER BY s.invoice_number, s.created_at, s.id;

-- Check for any mislinked/orphan journal entries referencing INV-26-0454 or INV-26-0455 by text
SELECT
    je.id,
    je.journal_number,
    je.status,
    je.source_type,
    je.source_id,
    je.reference_number,
    je.narration,
    je.total_debit,
    je.total_credit,
    je.created_at
FROM public.journal_entries je
WHERE je.organization_id = 'org_apex_01'
  AND (
      je.journal_number ILIKE '%0454%'
      OR je.journal_number ILIKE '%0455%'
      OR je.narration ILIKE '%INV-26-0454%'
      OR je.narration ILIKE '%INV-26-0455%'
      OR je.reference_number ILIKE '%INV-26-0454%'
      OR je.reference_number ILIKE '%INV-26-0455%'
  )
ORDER BY je.created_at ASC;

-- Check duplicate posting records or duplicate posted sale journals across org_apex_01
SELECT organization_id, source_type, source_id, COUNT(*) AS cnt
FROM public.journal_entries
WHERE organization_id = 'org_apex_01'
  AND source_type IN ('SALES_INVOICE', 'SALE')
  AND status = 'POSTED'
GROUP BY organization_id, source_type, source_id
HAVING COUNT(*) > 1;

-- ------------------------------------------------------------------------------
-- G. ACCOUNTING PERIOD LOCKS, SYNC OUTBOX EVENTS & BRANCH VALIDITY
-- ------------------------------------------------------------------------------
SELECT id, name, start_date, end_date, status, is_locked
FROM public.accounting_periods
WHERE organization_id = 'org_apex_01'
  AND DATE '2026-12-18' BETWEEN start_date AND end_date;

SELECT id, organization_id, branch_id, device_id, event_type, entity_id, idempotency_key, status, error_message, ingested_at
FROM public.sync_outbox_events
WHERE organization_id = 'org_apex_01'
  AND (
      status <> 'SYNCED'
      OR entity_id LIKE '%sale%'
      OR ingested_at >= TIMESTAMPTZ '2026-12-17 00:00:00+00'
  )
ORDER BY ingested_at DESC
LIMIT 50;

-- Check canonical stores rows for org_apex_01 (verifies branch validity before repair)
SELECT id, organization_id, name, is_headquarters, is_active
FROM public.stores
WHERE organization_id = 'org_apex_01'
ORDER BY is_headquarters DESC, id ASC;

-- ------------------------------------------------------------------------------
-- H. EXACT 4 INCIDENT SALE IDs PRE-FLIGHT ELIGIBILITY MATRIX
--    (Strictly read-only; verifies existence, items, GST, payments, open period,
--     existing journals, and active branch before any repair is approved)
-- ------------------------------------------------------------------------------
WITH target_sales(sale_id, expected_invoice, expected_total) AS (
    VALUES
        ('sale_conv_1797662194254_2m8h0', 'INV-26-0455', 70800.00::NUMERIC(12,2)),
        ('sale_conv_1797591772384_jq7ld', 'INV-26-0454',  3540.00::NUMERIC(12,2)),
        ('sale_1797594182657_1on15bp',    'INV-26-0454', 198240.00::NUMERIC(12,2)),
        ('sale_conv_1797594066496_hylxb', 'INV-26-0454',  3540.00::NUMERIC(12,2))
)
SELECT
    ts.sale_id AS requested_sale_id,
    (s.id IS NOT NULL) AS exists_in_db,
    s.organization_id,
    s.branch_id,
    st.is_active AS branch_is_active,
    s.invoice_number,
    ts.expected_invoice,
    s.grand_total,
    ts.expected_total,
    s.subtotal,
    s.total_discount,
    s.cgst,
    s.sgst,
    s.igst,
    s.total_tax,
    s.rounding_adjustment,
    ROUND((COALESCE(s.subtotal,0) - COALESCE(s.total_discount,0) + COALESCE(s.cgst,0) + COALESCE(s.sgst,0) + COALESCE(s.igst,0) + COALESCE(s.rounding_adjustment,0)) - COALESCE(s.grand_total,0), 2) AS header_math_diff,
    (SELECT COALESCE(SUM(si.total), 0) FROM public.sale_items si WHERE si.sale_id = s.id) AS items_total_sum,
    (SELECT COUNT(*) FROM public.sale_items si WHERE si.sale_id = s.id) AS item_count,
    s.amount_paid,
    s.change_returned,
    (SELECT COALESCE(SUM(py.amount), 0) FROM public.payments py WHERE py.sale_id = s.id) AS payments_sum,
    (SELECT COUNT(*) FROM public.journal_entries je WHERE je.organization_id = s.organization_id AND je.source_id = s.id AND je.source_type IN ('SALES_INVOICE','SALE')) AS any_journal_count,
    (SELECT COUNT(*) FROM public.accounting_posting_records apr WHERE apr.organization_id = s.organization_id AND apr.source_id = s.id AND apr.source_type IN ('SALES_INVOICE','SALE')) AS posting_record_count,
    EXISTS (
        SELECT 1 FROM public.accounting_periods ap
        WHERE ap.organization_id = s.organization_id
          AND (s.created_at AT TIME ZONE 'UTC')::DATE BETWEEN ap.start_date AND ap.end_date
          AND (ap.is_locked = TRUE OR ap.status IN ('LOCKED','CLOSED'))
    ) AS period_is_locked,
    CASE
        WHEN s.id IS NULL THEN 'MISSING_SALE'
        WHEN s.organization_id <> 'org_apex_01' THEN 'WRONG_ORG'
        WHEN COALESCE(st.is_active, FALSE) IS NOT TRUE THEN 'INACTIVE_BRANCH'
        WHEN EXISTS (SELECT 1 FROM public.journal_entries je WHERE je.organization_id = s.organization_id AND je.source_id = s.id AND je.source_type IN ('SALES_INVOICE','SALE') AND je.status = 'POSTED') THEN 'ALREADY_POSTED'
        WHEN EXISTS (SELECT 1 FROM public.journal_entries je WHERE je.organization_id = s.organization_id AND je.source_id = s.id AND je.source_type IN ('SALES_INVOICE','SALE') AND je.status = 'REVERSED') THEN 'REVERSED_NEEDS_REVIEW'
        WHEN ABS((COALESCE(s.subtotal,0) - COALESCE(s.total_discount,0) + COALESCE(s.cgst,0) + COALESCE(s.sgst,0) + COALESCE(s.igst,0) + COALESCE(s.rounding_adjustment,0)) - COALESCE(s.grand_total,0)) > 0.01 THEN 'HEADER_MATH_MISMATCH'
        WHEN EXISTS (SELECT 1 FROM public.accounting_periods ap WHERE ap.organization_id = s.organization_id AND (s.created_at AT TIME ZONE 'UTC')::DATE BETWEEN ap.start_date AND ap.end_date AND (ap.is_locked = TRUE OR ap.status IN ('LOCKED','CLOSED'))) THEN 'PERIOD_LOCKED'
        ELSE 'ELIGIBLE_FOR_REPAIR'
    END AS eligibility_verdict
FROM target_sales ts
LEFT JOIN public.sales s ON s.id = ts.sale_id
LEFT JOIN public.stores st ON st.id = s.branch_id AND st.organization_id = s.organization_id
ORDER BY ts.expected_invoice, ts.sale_id;

-- Once Query A confirms public.find_sales_missing_gl_postings(text) exists, run:
-- SELECT * FROM public.find_sales_missing_gl_postings('org_apex_01');
