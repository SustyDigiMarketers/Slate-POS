-- ============================================================================
-- SLATE POS — Operator-Gated Unique Invoice Index (Post-Deduplication ONLY)
--
-- DO NOT run automatically in migrations! Existing production organizations
-- may contain duplicate (organization_id, invoice_number) rows (e.g. INV-26-0454).
-- Run this script ONLY AFTER reviewing and resolving duplicates with accounting
-- approval. If ANY duplicate exists, this script aborts cleanly without altering
-- any rows or indexes.
-- ============================================================================

BEGIN;

DO $$
DECLARE
    v_dup_count INT := 0;
    v_sample TEXT := '';
BEGIN
    SELECT COUNT(*), COALESCE(string_agg(dup_desc, '; '), '')
    INTO v_dup_count, v_sample
    FROM (
        SELECT format('%s:%s (%s rows)', organization_id, invoice_number, COUNT(*)) AS dup_desc
        FROM public.sales
        GROUP BY organization_id, invoice_number
        HAVING COUNT(*) > 1
        ORDER BY COUNT(*) DESC
        LIMIT 10
    ) d;

    IF v_dup_count > 0 THEN
        RAISE EXCEPTION 'ABORT: % duplicate (organization_id, invoice_number) group(s) remain in public.sales [%]. Resolve or renumber approved duplicates before creating uq_sales_org_invoice_number.', v_dup_count, v_sample;
    END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_sales_org_invoice_number
    ON public.sales (organization_id, invoice_number);

COMMIT;
