-- ============================================================================
-- Whalecy — READ-ONLY Invoice-Number Collision Reconciliation Report
-- Purpose: Inspect duplicate invoice numbers (e.g., INV-26-0454 x 3), origin
--          (POS vs quote conversion vs direct invoice), GL link status,
--          document_sequences alignment, and uniqueness-scope evaluation.
-- Safety:  STRICTLY READ-ONLY (SELECT statements only; zero DDL/DML mutations).
--          Do NOT delete, overwrite, or renumber production rows.
-- ============================================================================

-- 1. Duplicate (organization_id, invoice_number) groups across all organizations
SELECT
    s.organization_id,
    s.invoice_number,
    COUNT(*) AS duplicate_count,
    COUNT(DISTINCT s.branch_id) AS distinct_branches,
    MIN(s.created_at) AS first_created_at,
    MAX(s.created_at) AS last_created_at,
    SUM(s.grand_total)::NUMERIC(14, 2) AS combined_grand_total
FROM public.sales s
GROUP BY s.organization_id, s.invoice_number
HAVING COUNT(*) > 1
ORDER BY duplicate_count DESC, s.organization_id, s.invoice_number;

-- 2. Detailed row inspection for every colliding invoice number
WITH duplicate_keys AS (
    SELECT organization_id, invoice_number
    FROM public.sales
    GROUP BY organization_id, invoice_number
    HAVING COUNT(*) > 1
)
SELECT
    s.organization_id,
    s.branch_id,
    s.invoice_number,
    s.receipt_number,
    s.id AS sale_id,
    s.idempotency_key,
    CASE
        WHEN s.id LIKE 'sale_conv_%' THEN 'QUOTE_CONVERSION'
        WHEN s.id LIKE 'sale_%' THEN 'POS_OR_DIRECT'
        ELSE 'OTHER'
    END AS inferred_origin,
    s.customer_name,
    s.grand_total,
    s.amount_paid,
    s.payment_status,
    s.sync_status,
    s.is_offline_created,
    s.created_at,
    je.id AS posted_journal_id,
    je.journal_number AS posted_journal_number,
    CASE
        WHEN je.id IS NOT NULL THEN 'GL_POSTED'
        ELSE 'GL_PENDING'
    END AS gl_status
FROM public.sales s
INNER JOIN duplicate_keys dk
    ON dk.organization_id = s.organization_id
   AND dk.invoice_number = s.invoice_number
LEFT JOIN LATERAL (
    SELECT j.id, j.journal_number
    FROM public.journal_entries j
    WHERE j.organization_id = s.organization_id
      AND j.source_id = s.id
      AND j.source_type IN ('SALES_INVOICE', 'SALE')
      AND j.status = 'POSTED'
    ORDER BY j.posted_at DESC NULLS LAST, j.created_at DESC
    LIMIT 1
) je ON TRUE
ORDER BY s.organization_id, s.invoice_number, s.created_at ASC, s.id ASC;

-- 3. Uniqueness-scope comparison: org-wide vs org+branch
SELECT
    'ORG_WIDE (organization_id, invoice_number)' AS scope_candidate,
    COUNT(*) AS duplicate_group_count,
    COALESCE(SUM(grp_cnt), 0) AS affected_rows
FROM (
    SELECT organization_id, invoice_number, COUNT(*) AS grp_cnt
    FROM public.sales
    GROUP BY organization_id, invoice_number
    HAVING COUNT(*) > 1
) org_dups
UNION ALL
SELECT
    'ORG_BRANCH (organization_id, branch_id, invoice_number)' AS scope_candidate,
    COUNT(*) AS duplicate_group_count,
    COALESCE(SUM(grp_cnt), 0) AS affected_rows
FROM (
    SELECT organization_id, branch_id, invoice_number, COUNT(*) AS grp_cnt
    FROM public.sales
    GROUP BY organization_id, branch_id, invoice_number
    HAVING COUNT(*) > 1
) branch_dups;

-- 4. Current document_sequences alignment vs highest numeric INV-YY-NNNN per org
WITH sales_max AS (
    SELECT
        organization_id,
        '20' || substring(invoice_number FROM '^INV-([0-9]{2})-[0-9]+$') AS two_digit_hint,
        substring(invoice_number FROM '^INV-([0-9]{2})-[0-9]+$') AS fiscal_year,
        MAX((substring(invoice_number FROM '^INV-[0-9]{2}-([0-9]+)$'))::BIGINT) AS max_sales_seq
    FROM public.sales
    WHERE invoice_number ~ '^INV-[0-9]{2}-[0-9]+$'
    GROUP BY organization_id, substring(invoice_number FROM '^INV-([0-9]{2})-[0-9]+$')
)
SELECT
    COALESCE(ds.organization_id, sm.organization_id) AS organization_id,
    'INVOICE' AS doc_type,
    COALESCE(ds.fiscal_year, sm.fiscal_year) AS fiscal_year,
    COALESCE(ds.last_value, 0) AS sequence_last_value,
    COALESCE(sm.max_sales_seq, 0) AS max_sales_invoice_seq,
    CASE
        WHEN COALESCE(ds.last_value, 0) < COALESCE(sm.max_sales_seq, 0) THEN 'BEHIND_SALES_MAX'
        ELSE 'ALIGNED'
    END AS alignment_status,
    ds.updated_at AS sequence_updated_at
FROM public.document_sequences ds
FULL OUTER JOIN sales_max sm
    ON sm.organization_id = ds.organization_id
   AND ds.doc_type = 'INVOICE'
   AND ds.fiscal_year = sm.fiscal_year
WHERE ds.doc_type = 'INVOICE' OR ds.doc_type IS NULL
ORDER BY organization_id, fiscal_year;
