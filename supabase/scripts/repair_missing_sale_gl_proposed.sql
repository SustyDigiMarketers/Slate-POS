-- ==============================================================================
-- SLATE POS — PROPOSED Idempotent Sale -> General Ledger Repair Script
-- Organization: Apex Retail (org_apex_01)
-- Incident Date: 2026-12-18
--
-- !!! DO NOT EXECUTE IN PRODUCTION UNTIL: !!!
--   1. diagnose_org_apex_01_gl_incident.sql results have been reviewed.
--   2. Migration 20261217000000_atomic_sale_gl_and_reporting_integrity.sql is
--      confirmed applied on remote (provides public._post_sale_gl_internal).
--   3. Migration 20261218000000_process_sale_product_diagnostics.sql is
--      applied AFTER 20261217000000 (not before).
--   4. You replace v_approved_sale_ids below with the EXACT reviewed sale_ids
--      (this script defaults to an EMPTY array so unedited runs are safe no-ops).
--   5. For a dry-run first, change COMMIT; at the bottom to ROLLBACK;.
--
-- Guarantees:
--   - Never creates a second sale or invoice.
--   - Never posts a second journal entry if one already exists.
--   - Reuses canonical public._post_sale_gl_internal() — zero fabricated lines.
--   - Enforces org, active branch, header math, payment balance, and period lock.
--   - Writes an explicit GL_REPAIR_APPLIED record to public.financial_audit_logs.
-- ==============================================================================

BEGIN;

DO $$
DECLARE
    v_target_org CONSTANT TEXT := 'org_apex_01';
    -- OPERATOR GATE: Populate ONLY verified, approved sale IDs after reviewing diagnose_org_apex_01_gl_incident.sql Query H.
    -- Candidate 4 reported org_apex_01 sale IDs (uncomment ONLY those returning eligibility_verdict = 'ELIGIBLE_FOR_REPAIR'):
    -- v_approved_sale_ids CONSTANT TEXT[] := ARRAY[
    --     'sale_conv_1797662194254_2m8h0', -- INV-26-0455  (INR 70,800.00)
    --     'sale_conv_1797591772384_jq7ld', -- INV-26-0454  (INR  3,540.00)
    --     'sale_1797594182657_1on15bp',    -- INV-26-0454  (INR 1,98,240.00)
    --     'sale_conv_1797594066496_hylxb'  -- INV-26-0454  (INR  3,540.00)
    -- ]::TEXT[];
    v_approved_sale_ids CONSTANT TEXT[] := ARRAY[]::TEXT[];
    v_approver_id CONSTANT TEXT := 'usr_admin_review';
    v_approver_name CONSTANT TEXT := 'Approved Production GL Repair';
    v_approver_role CONSTANT TEXT := 'ORG_ADMIN';

    v_sale_id TEXT;
    v_sale RECORD;
    v_header_diff NUMERIC(15, 2);
    v_cash_paid NUMERIC(15, 2);
    v_electronic_paid NUMERIC(15, 2);
    v_credit_note_paid NUMERIC(15, 2);
    v_net_settled NUMERIC(15, 2);
    v_expected_tax NUMERIC(15, 2);
    v_gl_result JSONB;
    v_je_id TEXT;
    v_je_debit NUMERIC(15, 2);
    v_je_credit NUMERIC(15, 2);
    v_gl_debit NUMERIC(15, 2);
    v_gl_credit NUMERIC(15, 2);
    v_gl_output_tax NUMERIC(15, 2);
    v_repaired_count INT := 0;
    v_skipped_count INT := 0;
BEGIN
    IF to_regprocedure('public._post_sale_gl_internal(text,text,text,text)') IS NULL THEN
        RAISE EXCEPTION 'ABORT: public._post_sale_gl_internal is missing. Apply 20261217000000_atomic_sale_gl_and_reporting_integrity.sql first.';
    END IF;

    IF array_length(v_approved_sale_ids, 1) IS NULL THEN
        RAISE NOTICE 'NO-OP: v_approved_sale_ids is empty. Review diagnostics and list exact sale_ids before running repair.';
        RETURN;
    END IF;

    FOREACH v_sale_id IN ARRAY v_approved_sale_ids
    LOOP
        v_sale_id := NULLIF(TRIM(v_sale_id), '');
        IF v_sale_id IS NULL THEN
            CONTINUE;
        END IF;

        -- 1. Lock sale strictly inside target organization
        SELECT * INTO v_sale
        FROM public.sales
        WHERE id = v_sale_id
          AND organization_id = v_target_org
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'ABORT: Sale % not found in organization % (refusing cross-tenant or missing repair).', v_sale_id, v_target_org;
        END IF;

        -- 2. Verify active branch belongs to org_apex_01
        IF NOT EXISTS (
            SELECT 1 FROM public.stores
            WHERE id = v_sale.branch_id
              AND organization_id = v_target_org
              AND is_active = TRUE
        ) THEN
            RAISE EXCEPTION 'ABORT: Sale % references missing/inactive branch % in organization %.', v_sale.id, v_sale.branch_id, v_target_org;
        END IF;

        -- 3. Skip cleanly if already posted or posting record exists (strict idempotency)
        IF EXISTS (
            SELECT 1 FROM public.accounting_posting_records
            WHERE organization_id = v_target_org
              AND source_type IN ('SALES_INVOICE', 'SALE')
              AND source_id = v_sale.id
        ) OR EXISTS (
            SELECT 1 FROM public.journal_entries
            WHERE organization_id = v_target_org
              AND source_type IN ('SALES_INVOICE', 'SALE')
              AND source_id = v_sale.id
              AND status = 'POSTED'
        ) THEN
            RAISE NOTICE 'SKIP (already posted): sale_id=% invoice=%', v_sale.id, v_sale.invoice_number;
            v_skipped_count := v_skipped_count + 1;
            CONTINUE;
        END IF;

        -- 4. Refuse automatic repair if a REVERSED journal exists for this sale
        IF EXISTS (
            SELECT 1 FROM public.journal_entries
            WHERE organization_id = v_target_org
              AND source_type IN ('SALES_INVOICE', 'SALE')
              AND source_id = v_sale.id
              AND status = 'REVERSED'
        ) THEN
            RAISE EXCEPTION 'ABORT: Sale % already has a REVERSED journal entry; manual accountant review required.', v_sale.id;
        END IF;

        -- 5. Skip zero/negative total sales
        IF COALESCE(v_sale.grand_total, 0.00) <= 0.00 THEN
            RAISE NOTICE 'SKIP (non-positive grand_total): sale_id=% total=%', v_sale.id, v_sale.grand_total;
            v_skipped_count := v_skipped_count + 1;
            CONTINUE;
        END IF;

        -- 5b. Refuse repair if the sale date falls in a locked/closed accounting period
        IF EXISTS (
            SELECT 1 FROM public.accounting_periods ap
            WHERE ap.organization_id = v_target_org
              AND (v_sale.created_at AT TIME ZONE 'UTC')::DATE BETWEEN ap.start_date AND ap.end_date
              AND (ap.is_locked = TRUE OR ap.status IN ('LOCKED', 'CLOSED'))
        ) THEN
            RAISE EXCEPTION 'ABORT: Sale % falls inside a locked/closed accounting period on %.', v_sale.id, (v_sale.created_at AT TIME ZONE 'UTC')::DATE;
        END IF;

        -- 6. Validate invoice arithmetic & tax integrity before posting
        v_expected_tax := ROUND(COALESCE(v_sale.cgst, 0.00) + COALESCE(v_sale.sgst, 0.00) + COALESCE(v_sale.igst, 0.00), 2);
        v_header_diff := ROUND(
            (COALESCE(v_sale.subtotal, 0.00) - COALESCE(v_sale.total_discount, 0.00) + v_expected_tax + COALESCE(v_sale.rounding_adjustment, 0.00))
            - COALESCE(v_sale.grand_total, 0.00),
            2
        );
        IF ABS(v_header_diff) > 0.01 THEN
            RAISE EXCEPTION 'ABORT: Sale % header math mismatch (diff=%). Refusing to fabricate balancing entry.', v_sale.id, v_header_diff;
        END IF;

        -- 7. Validate payments do not exceed grand_total after change_returned
        SELECT
            COALESCE(SUM(CASE WHEN method = 'CASH' THEN amount ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN method IN ('UPI', 'CARD', 'SPLIT') THEN amount ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN method = 'CREDIT_NOTE' THEN amount ELSE 0 END), 0)
        INTO v_cash_paid, v_electronic_paid, v_credit_note_paid
        FROM public.payments
        WHERE sale_id = v_sale.id;

        v_net_settled := ROUND(
            GREATEST(0.00, v_cash_paid - COALESCE(v_sale.change_returned, 0.00))
            + v_electronic_paid
            + v_credit_note_paid,
            2
        );
        IF v_net_settled > ROUND(v_sale.grand_total + 0.01, 2) THEN
            RAISE EXCEPTION 'ABORT: Sale % net settled payments (%) exceed grand_total (%). Refusing unbalanced repair.', v_sale.id, v_net_settled, v_sale.grand_total;
        END IF;

        -- 8. Post via canonical atomic GL-posting helper (enforces period lock, COA, Dr=Cr balance, GL lines, posting record)
        v_gl_result := public._post_sale_gl_internal(
            v_sale.id,
            v_approver_id,
            v_approver_name,
            v_approver_role
        );

        IF COALESCE((v_gl_result->>'gl_posted')::BOOLEAN, FALSE) IS NOT TRUE THEN
            RAISE EXCEPTION 'ABORT: _post_sale_gl_internal did not confirm gl_posted=true for sale % (result=%).', v_sale.id, v_gl_result;
        END IF;

        v_je_id := v_gl_result->>'journal_entry_id';
        IF v_je_id IS NULL OR TRIM(v_je_id) = '' THEN
            RAISE EXCEPTION 'ABORT: Missing journal_entry_id after GL posting for sale %.', v_sale.id;
        END IF;

        -- 9. Post-condition checks: journal balance, GL line balance, Output GST completeness
        SELECT total_debit, total_credit
        INTO v_je_debit, v_je_credit
        FROM public.journal_entries
        WHERE id = v_je_id AND organization_id = v_target_org AND status = 'POSTED';

        IF NOT FOUND OR v_je_debit <= 0 OR v_je_debit <> v_je_credit THEN
            RAISE EXCEPTION 'ABORT: Journal % for sale % is not POSTED and balanced (Dr=%, Cr=%).', v_je_id, v_sale.id, v_je_debit, v_je_credit;
        END IF;

        SELECT COALESCE(SUM(debit), 0.00), COALESCE(SUM(credit), 0.00)
        INTO v_gl_debit, v_gl_credit
        FROM public.general_ledger
        WHERE journal_entry_id = v_je_id AND organization_id = v_target_org;

        IF v_gl_debit <> v_je_debit OR v_gl_credit <> v_je_credit THEN
            RAISE EXCEPTION 'ABORT: general_ledger sums (Dr=%, Cr=%) do not match journal header (Dr=%, Cr=%) for %.', v_gl_debit, v_gl_credit, v_je_debit, v_je_credit, v_je_id;
        END IF;

        SELECT COALESCE(SUM(credit - debit), 0.00)
        INTO v_gl_output_tax
        FROM public.general_ledger
        WHERE journal_entry_id = v_je_id
          AND organization_id = v_target_org
          AND account_code IN ('2110', '2120', '2130');

        IF ABS(v_gl_output_tax - v_expected_tax) > 0.01 THEN
            RAISE EXCEPTION 'ABORT: Output GST posting mismatch on sale % (GL=%, sale=%).', v_sale.id, v_gl_output_tax, v_expected_tax;
        END IF;

        -- 10. Record explicit repair audit trail (idempotent deterministic ID)
        INSERT INTO public.financial_audit_logs (
            id, organization_id, branch_id, entity_type, entity_id, action,
            actor_id, actor_name, actor_role, summary, after_snapshot
        ) VALUES (
            'faud_gl_repair_' || v_sale.id,
            v_target_org,
            v_sale.branch_id,
            'JOURNAL_ENTRY',
            v_je_id,
            'GL_REPAIR_APPLIED',
            v_approver_id,
            v_approver_name,
            v_approver_role,
            format('Backfilled missing GL posting %s for historical sale %s (%s, total=%s, tax=%s)', v_je_id, v_sale.id, v_sale.invoice_number, v_sale.grand_total, v_expected_tax),
            jsonb_build_object(
                'sale_id', v_sale.id,
                'invoice_number', v_sale.invoice_number,
                'journal_entry_id', v_je_id,
                'journal_number', v_gl_result->>'journal_number',
                'grand_total', v_sale.grand_total,
                'tax_total', v_expected_tax,
                'total_debit', v_je_debit,
                'total_credit', v_je_credit,
                'deduplicated', COALESCE((v_gl_result->>'deduplicated')::BOOLEAN, FALSE)
            )
        ) ON CONFLICT (id) DO NOTHING;

        v_repaired_count := v_repaired_count + 1;
        RAISE NOTICE 'REPAIRED: sale_id=% invoice=% journal_id=% Dr/Cr=%', v_sale.id, v_sale.invoice_number, v_je_id, v_je_debit;
    END LOOP;

    RAISE NOTICE 'SUMMARY: repaired=%, skipped=%', v_repaired_count, v_skipped_count;
END;
$$;

-- For dry-run verification, replace COMMIT with ROLLBACK before executing.
COMMIT;

-- ------------------------------------------------------------------------------
-- POST-REPAIR EVIDENCE VERIFICATION (run after approval & execution)
-- ------------------------------------------------------------------------------
-- 1. Confirm zero missing GL postings remain:
-- SELECT * FROM public.find_sales_missing_gl_postings('org_apex_01');
--
-- 2. Return exact journal IDs, journal numbers, Dr/Cr balance, Output GST & audit log IDs:
-- SELECT
--     s.id AS sale_id,
--     s.invoice_number,
--     s.grand_total,
--     je.id AS journal_entry_id,
--     je.journal_number,
--     je.status AS journal_status,
--     je.total_debit,
--     je.total_credit,
--     (SELECT COALESCE(SUM(gl.credit - gl.debit), 0) FROM public.general_ledger gl WHERE gl.journal_entry_id = je.id AND gl.account_code IN ('2110','2120','2130')) AS gl_output_gst,
--     ROUND(COALESCE(s.cgst,0) + COALESCE(s.sgst,0) + COALESCE(s.igst,0), 2) AS sale_tax_total,
--     fal.id AS audit_log_id,
--     fal.action AS audit_action
-- FROM public.sales s
-- LEFT JOIN public.journal_entries je ON je.organization_id = s.organization_id AND je.source_id = s.id AND je.source_type IN ('SALES_INVOICE','SALE')
-- LEFT JOIN public.financial_audit_logs fal ON fal.id = 'faud_gl_repair_' || s.id
-- WHERE s.organization_id = 'org_apex_01'
--   AND s.id IN (
--       'sale_conv_1797662194254_2m8h0',
--       'sale_conv_1797591772384_jq7ld',
--       'sale_1797594182657_1on15bp',
--       'sale_conv_1797594066496_hylxb'
--   )
-- ORDER BY s.invoice_number, s.id;
--
-- 3. Confirm zero duplicate posting records:
-- SELECT organization_id, source_type, source_id, COUNT(*) AS posting_count
-- FROM public.accounting_posting_records
-- WHERE organization_id = 'org_apex_01' AND source_type IN ('SALES_INVOICE', 'SALE')
-- GROUP BY organization_id, source_type, source_id
-- HAVING COUNT(*) > 1;
