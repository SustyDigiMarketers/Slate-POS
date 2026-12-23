-- ==============================================================================
-- WHALECY — READ-ONLY Six-Sale Missing GL Reconciliation Script
-- Incident: Six saved invoices reported without posted GL entries
--
-- Exact requested sale IDs (NEVER silently substituted):
--   1. sale_conv_1797680582134_3tw4m
--   2. sale_1797680475157_7bs8hit
--   3. sale_conv_1797662194254_jq7ld  (verify exact suffix; prefix match flagged separately)
--   4. sale_conv_1797591772384_jq7ld
--   5. sale_1797594182657_1on15bp
--   6. sale_conv_1797594066496_hylxb
--
-- SAFETY: STRICTLY READ-ONLY (SELECT statements only). Zero DDL/DML mutations.
-- Does NOT modify, delete, renumber, insert journals, or bypass period locks.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. EXACT LITERAL ID VERIFICATION & SIMILAR-ID MISMATCH CHECK
--    Checks all 6 exact requested IDs AND flags any similar prefix/suffix rows
--    (e.g., sale_conv_1797662194254_2m8h0 vs sale_conv_1797662194254_jq7ld)
--    without substituting an assumed ID.
-- ------------------------------------------------------------------------------
WITH requested(seq, sale_id) AS (
    VALUES
        (1, 'sale_conv_1797680582134_3tw4m'),
        (2, 'sale_1797680475157_7bs8hit'),
        (3, 'sale_conv_1797662194254_jq7ld'),
        (4, 'sale_conv_1797591772384_jq7ld'),
        (5, 'sale_1797594182657_1on15bp'),
        (6, 'sale_conv_1797594066496_hylxb')
)
SELECT
    r.seq,
    r.sale_id AS requested_sale_id,
    (s.id IS NOT NULL) AS exact_id_exists,
    s.organization_id,
    s.branch_id,
    st.is_active AS branch_is_active,
    s.invoice_number,
    s.receipt_number,
    s.grand_total,
    s.subtotal,
    s.total_discount,
    s.cgst,
    s.sgst,
    s.igst,
    s.total_tax,
    s.rounding_adjustment,
    ROUND(
        (COALESCE(s.subtotal, 0) - COALESCE(s.total_discount, 0)
         + COALESCE(s.cgst, 0) + COALESCE(s.sgst, 0) + COALESCE(s.igst, 0)
         + COALESCE(s.rounding_adjustment, 0)) - COALESCE(s.grand_total, 0),
        2
    ) AS header_math_diff,
    s.amount_paid,
    s.change_returned,
    s.payment_status,
    s.sync_status,
    s.is_offline_created,
    s.created_at,
    (
        SELECT ARRAY_AGG(sim.id ORDER BY sim.id)
        FROM public.sales sim
        WHERE s.id IS NULL
          AND (
              sim.id LIKE regexp_replace(r.sale_id, '_[^_]+$', '_%')
              OR sim.id LIKE '%_' || split_part(r.sale_id, '_', array_length(string_to_array(r.sale_id, '_'), 1))
          )
    ) AS similar_existing_sale_ids_for_review
FROM requested r
LEFT JOIN public.sales s ON s.id = r.sale_id
LEFT JOIN public.stores st
  ON st.id = s.branch_id
 AND st.organization_id = s.organization_id
ORDER BY r.seq;

-- ------------------------------------------------------------------------------
-- 2. ALL ASSOCIATED journal_entries (EVERY STATUS & EVERY source_type)
--    Matches direct source_id link AND indirect reference_number / narration
--    matches (in case a journal was posted under another source type/ref).
-- ------------------------------------------------------------------------------
WITH requested(sale_id) AS (
    VALUES
        ('sale_conv_1797680582134_3tw4m'),
        ('sale_1797680475157_7bs8hit'),
        ('sale_conv_1797662194254_jq7ld'),
        ('sale_conv_1797591772384_jq7ld'),
        ('sale_1797594182657_1on15bp'),
        ('sale_conv_1797594066496_hylxb')
),
matched_sales AS (
    SELECT s.*
    FROM public.sales s
    JOIN requested r ON r.sale_id = s.id
)
SELECT
    ms.id AS sale_id,
    ms.invoice_number,
    ms.grand_total AS sale_grand_total,
    je.id AS journal_id,
    je.journal_number,
    je.status AS journal_status,
    je.source_type AS journal_source_type,
    je.source_id AS journal_source_id,
    je.reference_number,
    je.entry_date,
    je.total_debit AS je_header_debit,
    je.total_credit AS je_header_credit,
    je.reversal_of_journal_id,
    je.reversed_by_journal_id,
    je.reversal_reason,
    je.posted_at,
    je.created_at AS je_created_at,
    CASE
        WHEN je.id IS NULL THEN 'NONE'
        WHEN je.source_id = ms.id THEN 'EXACT_SOURCE_ID'
        WHEN je.reference_number = ms.invoice_number THEN 'INVOICE_REFERENCE_MATCH'
        ELSE 'NARRATION_TEXT_MATCH'
    END AS match_basis,
    (SELECT COALESCE(SUM(jl.debit), 0.00) FROM public.journal_entry_lines jl WHERE jl.journal_entry_id = je.id) AS lines_debit_total,
    (SELECT COALESCE(SUM(jl.credit), 0.00) FROM public.journal_entry_lines jl WHERE jl.journal_entry_id = je.id) AS lines_credit_total,
    (SELECT COUNT(*) FROM public.general_ledger gl WHERE gl.journal_entry_id = je.id) AS gl_row_count
FROM matched_sales ms
LEFT JOIN public.journal_entries je
  ON je.organization_id = ms.organization_id
 AND (
     je.source_id = ms.id
     OR (ms.invoice_number IS NOT NULL AND ms.invoice_number <> '' AND je.reference_number = ms.invoice_number)
     OR je.narration ILIKE '%' || ms.id || '%'
     OR (ms.invoice_number IS NOT NULL AND ms.invoice_number <> '' AND je.narration ILIKE '%' || ms.invoice_number || '%')
 )
ORDER BY ms.id, je.created_at NULLS LAST, je.id NULLS LAST;

-- ------------------------------------------------------------------------------
-- 3. journal_entry_lines INSPECTION (ACCOUNT MAPPING, DR/CR, GST POSTINGS)
--    Inspects every line of any journal linked directly or indirectly to the
--    six requested sales.
-- ------------------------------------------------------------------------------
WITH requested(sale_id) AS (
    VALUES
        ('sale_conv_1797680582134_3tw4m'),
        ('sale_1797680475157_7bs8hit'),
        ('sale_conv_1797662194254_jq7ld'),
        ('sale_conv_1797591772384_jq7ld'),
        ('sale_1797594182657_1on15bp'),
        ('sale_conv_1797594066496_hylxb')
),
linked_journals AS (
    SELECT DISTINCT
        ms.id AS sale_id,
        ms.invoice_number,
        ms.cgst AS sale_cgst,
        ms.sgst AS sale_sgst,
        ms.igst AS sale_igst,
        je.id AS journal_id,
        je.status AS journal_status,
        je.source_type AS journal_source_type
    FROM public.sales ms
    JOIN requested r ON r.sale_id = ms.id
    JOIN public.journal_entries je
      ON je.organization_id = ms.organization_id
     AND (
         je.source_id = ms.id
         OR (ms.invoice_number IS NOT NULL AND ms.invoice_number <> '' AND je.reference_number = ms.invoice_number)
         OR je.narration ILIKE '%' || ms.id || '%'
         OR (ms.invoice_number IS NOT NULL AND ms.invoice_number <> '' AND je.narration ILIKE '%' || ms.invoice_number || '%')
     )
)
SELECT
    lj.sale_id,
    lj.invoice_number,
    lj.journal_id,
    lj.journal_status,
    lj.journal_source_type,
    jl.line_order,
    jl.account_code,
    jl.account_name,
    jl.debit,
    jl.credit,
    jl.tax_code,
    jl.party_type,
    jl.party_id,
    (jl.account_code IN ('2110', '2120', '2130')) AS is_output_gst_line,
    ROUND(COALESCE(lj.sale_cgst, 0) + COALESCE(lj.sale_sgst, 0) + COALESCE(lj.sale_igst, 0), 2) AS sale_expected_gst,
    jl.description
FROM linked_journals lj
LEFT JOIN public.journal_entry_lines jl ON jl.journal_entry_id = lj.journal_id
ORDER BY lj.sale_id, lj.journal_id, jl.line_order NULLS LAST;

-- ------------------------------------------------------------------------------
-- 4. ACCOUNTING PERIOD LOCKS, POSTING RECORDS, OUTBOX ERRORS & AUDIT HISTORY
-- ------------------------------------------------------------------------------
WITH requested(sale_id) AS (
    VALUES
        ('sale_conv_1797680582134_3tw4m'),
        ('sale_1797680475157_7bs8hit'),
        ('sale_conv_1797662194254_jq7ld'),
        ('sale_conv_1797591772384_jq7ld'),
        ('sale_1797594182657_1on15bp'),
        ('sale_conv_1797594066496_hylxb')
)
SELECT
    s.id AS sale_id,
    s.invoice_number,
    ap.id AS period_id,
    ap.name AS period_name,
    ap.start_date,
    ap.end_date,
    ap.status AS period_status,
    ap.is_locked AS period_is_locked,
    apr.id AS posting_record_id,
    apr.source_type AS posting_source_type,
    apr.journal_entry_id AS posting_journal_id,
    apr.posted_at AS posting_record_at
FROM requested r
JOIN public.sales s ON s.id = r.sale_id
LEFT JOIN public.accounting_periods ap
  ON ap.organization_id = s.organization_id
 AND (s.created_at AT TIME ZONE 'UTC')::DATE BETWEEN ap.start_date AND ap.end_date
LEFT JOIN public.accounting_posting_records apr
  ON apr.organization_id = s.organization_id
 AND apr.source_id = s.id
ORDER BY s.id;

WITH requested(sale_id) AS (
    VALUES
        ('sale_conv_1797680582134_3tw4m'),
        ('sale_1797680475157_7bs8hit'),
        ('sale_conv_1797662194254_jq7ld'),
        ('sale_conv_1797591772384_jq7ld'),
        ('sale_1797594182657_1on15bp'),
        ('sale_conv_1797594066496_hylxb')
)
SELECT
    r.sale_id,
    oe.id AS outbox_event_id,
    oe.event_type,
    oe.status AS outbox_status,
    oe.error_message,
    oe.ingested_at
FROM requested r
LEFT JOIN public.sync_outbox_events oe ON oe.entity_id = r.sale_id
WHERE oe.id IS NOT NULL
ORDER BY r.sale_id, oe.ingested_at DESC;

WITH requested(sale_id) AS (
    VALUES
        ('sale_conv_1797680582134_3tw4m'),
        ('sale_1797680475157_7bs8hit'),
        ('sale_conv_1797662194254_jq7ld'),
        ('sale_conv_1797591772384_jq7ld'),
        ('sale_1797594182657_1on15bp'),
        ('sale_conv_1797594066496_hylxb')
)
SELECT
    r.sale_id,
    fal.id AS audit_log_id,
    fal.entity_type,
    fal.entity_id,
    fal.action,
    fal.actor_name,
    fal.actor_role,
    fal.summary,
    fal.created_at
FROM requested r
LEFT JOIN public.sales s ON s.id = r.sale_id
JOIN public.financial_audit_logs fal
  ON fal.entity_id = r.sale_id
  OR (s.id IS NOT NULL AND fal.organization_id = s.organization_id AND fal.summary ILIKE '%' || s.id || '%')
  OR (s.invoice_number IS NOT NULL AND fal.organization_id = s.organization_id AND fal.summary ILIKE '%' || s.invoice_number || '%')
ORDER BY r.sale_id, fal.created_at DESC;

-- ------------------------------------------------------------------------------
-- 5. PER-SALE RECONCILIATION SUMMARY REPORT (EXACT 6 REQUESTED IDs)
-- ------------------------------------------------------------------------------
WITH requested(seq, sale_id) AS (
    VALUES
        (1, 'sale_conv_1797680582134_3tw4m'),
        (2, 'sale_1797680475157_7bs8hit'),
        (3, 'sale_conv_1797662194254_jq7ld'),
        (4, 'sale_conv_1797591772384_jq7ld'),
        (5, 'sale_1797594182657_1on15bp'),
        (6, 'sale_conv_1797594066496_hylxb')
),
direct_je AS (
    SELECT
        r.sale_id,
        COUNT(je.id)::INT AS direct_je_count,
        COUNT(je.id) FILTER (WHERE je.status = 'POSTED')::INT AS direct_posted_count,
        COUNT(je.id) FILTER (WHERE je.status = 'REVERSED')::INT AS direct_reversed_count,
        COUNT(je.id) FILTER (WHERE je.status IN ('DRAFT', 'PENDING_APPROVAL'))::INT AS direct_draft_count,
        MAX(je.id) AS sample_journal_id,
        MAX(je.status) AS sample_journal_status,
        MAX(je.source_type) AS sample_source_type,
        COALESCE(SUM(je.total_debit), 0.00) AS debit_total,
        COALESCE(SUM(je.total_credit), 0.00) AS credit_total
    FROM requested r
    LEFT JOIN public.sales s ON s.id = r.sale_id
    LEFT JOIN public.journal_entries je
      ON je.organization_id = s.organization_id
     AND je.source_id = s.id
    GROUP BY r.sale_id
),
indirect_je AS (
    SELECT
        r.sale_id,
        COUNT(je.id)::INT AS indirect_je_count,
        COUNT(je.id) FILTER (WHERE je.status = 'POSTED')::INT AS indirect_posted_count,
        MAX(je.id) AS indirect_journal_id
    FROM requested r
    LEFT JOIN public.sales s ON s.id = r.sale_id
    LEFT JOIN public.journal_entries je
      ON je.organization_id = s.organization_id
     AND je.source_id IS DISTINCT FROM s.id
     AND (
         (s.invoice_number IS NOT NULL AND s.invoice_number <> '' AND je.reference_number = s.invoice_number)
         OR je.narration ILIKE '%' || s.id || '%'
     )
    GROUP BY r.sale_id
),
pay_totals AS (
    SELECT
        s.id AS sale_id,
        GREATEST(0.00, COALESCE(SUM(CASE WHEN py.method = 'CASH' THEN py.amount ELSE 0 END), 0) - COALESCE(s.change_returned, 0))
          + COALESCE(SUM(CASE WHEN py.method IN ('UPI', 'CARD', 'SPLIT', 'CREDIT_NOTE') THEN py.amount ELSE 0 END), 0) AS net_settled
    FROM public.sales s
    JOIN requested r ON r.sale_id = s.id
    LEFT JOIN public.payments py ON py.sale_id = s.id
    GROUP BY s.id, s.change_returned
)
SELECT
    r.seq,
    r.sale_id,
    (s.id IS NOT NULL) AS exists_in_db,
    s.organization_id,
    s.invoice_number,
    s.grand_total AS amount,
    COALESCE(dj.sample_journal_id, ij.indirect_journal_id) AS journal_id,
    COALESCE(
        dj.sample_journal_status,
        CASE WHEN ij.indirect_je_count > 0 THEN 'INDIRECT_REF_MATCH' ELSE 'MISSING' END
    ) AS journal_status,
    dj.sample_source_type AS journal_source_type,
    dj.debit_total,
    dj.credit_total,
    COALESCE(
        (SELECT COUNT(*)::INT FROM public.general_ledger gl WHERE gl.journal_entry_id = dj.sample_journal_id),
        0
    ) AS gl_row_count,
    EXISTS (
        SELECT 1 FROM public.accounting_periods ap
        WHERE ap.organization_id = s.organization_id
          AND (s.created_at AT TIME ZONE 'UTC')::DATE BETWEEN ap.start_date AND ap.end_date
          AND (ap.is_locked = TRUE OR ap.status IN ('LOCKED', 'CLOSED'))
    ) AS period_is_locked,
    CASE
        WHEN s.id IS NULL THEN 'MISSING_SALE_ID_VERIFY_ORIGINAL_LIST'
        WHEN dj.direct_posted_count > 0 AND dj.debit_total = dj.credit_total AND dj.debit_total > 0 THEN 'ALREADY_POSTED_DO_NOT_REPAIR'
        WHEN dj.direct_posted_count > 0 THEN 'UNBALANCED_POSTED_JOURNAL_MANUAL_REVIEW'
        WHEN dj.direct_reversed_count > 0 THEN 'REVERSED_JOURNAL_MANUAL_REVIEW'
        WHEN dj.direct_draft_count > 0 THEN 'DRAFT_OR_PENDING_JOURNAL_MANUAL_REVIEW'
        WHEN ij.indirect_posted_count > 0 THEN 'POSSIBLE_POSTED_UNDER_OTHER_REF_MANUAL_REVIEW'
        WHEN COALESCE(st.is_active, FALSE) IS NOT TRUE THEN 'INACTIVE_BRANCH_BLOCKED'
        WHEN EXISTS (
            SELECT 1 FROM public.accounting_periods ap
            WHERE ap.organization_id = s.organization_id
              AND (s.created_at AT TIME ZONE 'UTC')::DATE BETWEEN ap.start_date AND ap.end_date
              AND (ap.is_locked = TRUE OR ap.status IN ('LOCKED', 'CLOSED'))
        ) THEN 'PERIOD_LOCKED_DO_NOT_BYPASS'
        WHEN ABS(
            (COALESCE(s.subtotal, 0) - COALESCE(s.total_discount, 0)
             + COALESCE(s.cgst, 0) + COALESCE(s.sgst, 0) + COALESCE(s.igst, 0)
             + COALESCE(s.rounding_adjustment, 0)) - COALESCE(s.grand_total, 0)
        ) > 0.01 THEN 'HEADER_MATH_MISMATCH_BLOCKED'
        WHEN COALESCE(pt.net_settled, 0) > ROUND(COALESCE(s.grand_total, 0) + 0.01, 2) THEN 'PAYMENT_EXCEEDS_TOTAL_BLOCKED'
        ELSE 'MISSING_GL_ELIGIBLE_FOR_PROPOSED_REPAIR'
    END AS recommended_next_action
FROM requested r
LEFT JOIN public.sales s ON s.id = r.sale_id
LEFT JOIN public.stores st ON st.id = s.branch_id AND st.organization_id = s.organization_id
LEFT JOIN direct_je dj ON dj.sale_id = r.sale_id
LEFT JOIN indirect_je ij ON ij.sale_id = r.sale_id
LEFT JOIN pay_totals pt ON pt.sale_id = r.sale_id
ORDER BY r.seq;
