-- ==============================================================================
-- WHALECY — LIVE PRODUCTION ONLY Six-Sale GL Reconciliation Script
-- Target Organization: org_apex_01
--
-- EXACT AUTHORITATIVE PRODUCTION SALE IDs & INVOICE NUMBERS:
--   1. sale_conv_1797680582134_3tw4m — INV-26-0457 — ₹10,620 — PENDING
--   2. sale_1797680475157_7bs8hit    — INV-26-0456 — ₹7,080   — PAID
--   3. sale_conv_1797662194254_2m8h0 — INV-26-0455 — ₹70,800  — PAID
--   4. sale_conv_1797591772384_jq7ld — INV-26-0454 — ₹3,540   — PAID
--   5. sale_1797594182657_1on15bp    — INV-26-0454 — ₹198,240 — REFUNDED
--   6. sale_conv_1797594066496_hylxb — INV-26-0454 — ₹3,540   — REFUNDED
--
-- SAFETY: STRICTLY READ-ONLY (SELECT statements only). Zero DDL/DML mutations.
-- ZERO MOCK FIXTURES OR HARDCODED SAMPLE IDs. Queries actual live public.sales.
-- ==============================================================================

WITH production_target_sales(seq, sale_id, expected_invoice, expected_total, expected_payment_status) AS (
    VALUES
        (1, 'sale_conv_1797680582134_3tw4m', 'INV-26-0457', 10620.00::NUMERIC(12,2), 'PENDING'),
        (2, 'sale_1797680475157_7bs8hit',    'INV-26-0456',  7080.00::NUMERIC(12,2), 'PAID'),
        (3, 'sale_conv_1797662194254_2m8h0', 'INV-26-0455', 70800.00::NUMERIC(12,2), 'PAID'),
        (4, 'sale_conv_1797591772384_jq7ld', 'INV-26-0454',  3540.00::NUMERIC(12,2), 'PAID'),
        (5, 'sale_1797594182657_1on15bp',    'INV-26-0454', 198240.00::NUMERIC(12,2), 'REFUNDED'),
        (6, 'sale_conv_1797594066496_hylxb', 'INV-26-0454',  3540.00::NUMERIC(12,2), 'REFUNDED')
),
actual_sales AS (
    SELECT
        pts.seq,
        pts.sale_id AS requested_sale_id,
        pts.expected_invoice,
        pts.expected_total,
        pts.expected_payment_status,
        s.id IS NOT NULL AS exists_in_db,
        s.organization_id,
        s.invoice_number AS actual_invoice_number,
        s.grand_total AS actual_grand_total,
        s.payment_status AS actual_payment_status,
        s.created_at
    FROM production_target_sales pts
    LEFT JOIN public.sales s ON s.id = pts.sale_id
),
live_journals AS (
    SELECT
        asls.requested_sale_id,
        je.id AS journal_id,
        je.journal_number,
        je.status AS journal_status,
        je.source_type,
        je.source_id,
        je.reference_number,
        je.total_debit,
        je.total_credit,
        je.reversal_of_journal_id,
        je.reversed_by_journal_id,
        je.reversal_reason,
        je.posted_at
    FROM actual_sales asls
    LEFT JOIN public.journal_entries je
      ON je.organization_id = asls.organization_id
     AND je.source_id = asls.requested_sale_id
     AND je.source_type IN ('SALES_INVOICE', 'SALE')
),
live_refunds AS (
    SELECT
        asls.requested_sale_id,
        COUNT(cr.id) AS credit_note_count,
        COALESCE(SUM(cr.total_credit_amount), 0.00) AS credit_note_total
    FROM actual_sales asls
    LEFT JOIN public.credit_notes cr
      ON cr.organization_id = asls.organization_id
     AND cr.invoice_id = asls.requested_sale_id
    GROUP BY asls.requested_sale_id
)
SELECT
    asls.seq,
    asls.requested_sale_id AS sale_id,
    asls.actual_invoice_number AS invoice_number,
    asls.actual_payment_status AS payment_status,
    asls.actual_grand_total AS grand_total,
    lj.journal_id,
    lj.journal_number,
    lj.journal_status,
    lj.source_type AS journal_source_type,
    lj.total_debit AS debit_total,
    lj.total_credit AS credit_total,
    lj.reversal_of_journal_id,
    lj.reversed_by_journal_id,
    lj.reversal_reason,
    lj.posted_at,
    lr.credit_note_count,
    lr.credit_note_total,
    EXISTS (
        SELECT 1 FROM public.accounting_periods ap
        WHERE ap.organization_id = asls.organization_id
          AND (asls.created_at AT TIME ZONE 'UTC')::DATE BETWEEN ap.start_date AND ap.end_date
          AND (ap.is_locked = TRUE OR ap.status IN ('LOCKED', 'CLOSED'))
    ) AS period_is_locked,
    CASE
        WHEN NOT asls.exists_in_db THEN 'ERROR_SALE_NOT_FOUND_IN_LIVE_DB'
        WHEN lj.journal_id IS NULL THEN 'MISSING_GL_NO_JOURNAL_EXISTS'
        WHEN lj.journal_status = 'POSTED' AND lj.total_debit = lj.total_credit AND lj.total_debit > 0 THEN 'ALREADY_POSTED_VALID'
        WHEN lj.journal_status = 'DRAFT' THEN 'DRAFT_JOURNAL_PENDING_POSTING'
        WHEN lj.journal_status = 'REVERSED' THEN 'REVERSED_JOURNAL_REQUIRES_ACCOUNTANT_REVIEW'
        ELSE 'UNVERIFIED_JOURNAL_STATE'
    END AS actual_recommended_action
FROM actual_sales asls
LEFT JOIN live_journals lj ON lj.requested_sale_id = asls.requested_sale_id
LEFT JOIN live_refunds lr ON lr.requested_sale_id = asls.requested_sale_id
ORDER BY asls.seq;
