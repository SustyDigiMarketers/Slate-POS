-- ==============================================================================
-- WHALECY — PROPOSED Separately Reviewable GL Repair Script (6 Incident Sales)
--
-- !!! DO NOT EXECUTE WITH COMMIT UNTIL EXPLICITLY APPROVED AFTER: !!!
--   1. Reviewing live output of:
--        supabase/scripts/diagnose_six_missing_gl_sales_readonly.sql
--   2. Confirming the exact ID for candidate #3:
--        sale_conv_1797662194254_jq7ld  (vs prior repo record _2m8h0)
--   3. Confirming migration 20261217000000_atomic_sale_gl_and_reporting_integrity.sql
--      is applied (provides public._post_sale_gl_internal).
--   4. Setting v_target_org and populating v_approved_sale_ids ONLY with IDs
--      whose Query 5 recommended_next_action = 'MISSING_GL_ELIGIBLE_FOR_PROPOSED_REPAIR'.
--   5. Executing a dry run first with ROLLBACK; (this script defaults to
--      EMPTY v_approved_sale_ids AND ends with ROLLBACK; so unedited execution
--      makes zero changes).
--
-- Strict safety guarantees:
--   - NEVER manually inserts into journal_entries or journal_entry_lines.
--   - NEVER modifies, deletes, or renumbers public.sales rows.
--   - NEVER bypasses locked/closed accounting periods.
--   - Aborts if ANY journal_entries row (POSTED, DRAFT, PENDING_APPROVAL,
--     or REVERSED under ANY source_type) already links to the sale_id.
--   - Reuses canonical public._post_sale_gl_internal() with post-condition checks
--     for journal balance, general_ledger equality, and Output GST (2110/2120/2130).
-- ==============================================================================

BEGIN;

DO $$
DECLARE
    v_target_org CONSTANT TEXT := 'org_apex_01';
    -- OPERATOR GATE: Defaults to EMPTY array so unedited execution is a safe NO-OP.
    -- Populate ONLY verified, explicitly approved IDs after reviewing Query 5:
    -- Candidate list from incident report (DO NOT uncomment without live verification):
    --   'sale_conv_1797680582134_3tw4m',
    --   'sale_1797680475157_7bs8hit',
    --   'sale_conv_1797662194254_jq7ld',  -- VERIFY exact suffix against public.sales first
    --   'sale_conv_1797591772384_jq7ld',
    --   'sale_1797594182657_1on15bp',
    --   'sale_conv_1797594066496_hylxb'
    v_approved_sale_ids CONSTANT TEXT[] := ARRAY[]::TEXT[];
    v_approver_id CONSTANT TEXT := 'usr_admin_review';
    v_approver_name CONSTANT TEXT := 'Approved Six-Sale GL Repair';
    v_approver_role CONSTANT TEXT := 'ORG_ADMIN';

    v_sale_id TEXT;
    v_sale RECORD;
    v_existing_je RECORD;
    v_expected_tax NUMERIC(15, 2);
    v_header_diff NUMERIC(15, 2);
    v_cash_paid NUMERIC(15, 2);
    v_electronic_paid NUMERIC(15, 2);
    v_credit_note_paid NUMERIC(15, 2);
    v_net_settled NUMERIC(15, 2);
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
        RAISE NOTICE 'NO-OP: v_approved_sale_ids is empty. Run diagnose_six_missing_gl_sales_readonly.sql first and obtain explicit approval before editing.';
        RETURN;
    END IF;

    FOREACH v_sale_id IN ARRAY v_approved_sale_ids
    LOOP
        v_sale_id := NULLIF(TRIM(v_sale_id), '');
        IF v_sale_id IS NULL THEN
            CONTINUE;
        END IF;

        -- 1. Lock sale strictly inside target organization (no updates/deletes/renumbering)
        SELECT * INTO v_sale
        FROM public.sales
        WHERE id = v_sale_id
          AND organization_id = v_target_org
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'ABORT: Sale % not found in organization % (verify exact ID before repairing).', v_sale_id, v_target_org;
        END IF;

        -- 2. Verify active branch belongs to target organization
        IF NOT EXISTS (
            SELECT 1 FROM public.stores
            WHERE id = v_sale.branch_id
              AND organization_id = v_target_org
              AND is_active = TRUE
        ) THEN
            RAISE EXCEPTION 'ABORT: Sale % references missing/inactive branch % in org %.', v_sale.id, v_sale.branch_id, v_target_org;
        END IF;

        -- 3. Check ANY existing journal_entries (every status, every source_type)
        SELECT id, status, source_type INTO v_existing_je
        FROM public.journal_entries
        WHERE organization_id = v_target_org
          AND source_id = v_sale.id
        ORDER BY CASE status WHEN 'POSTED' THEN 1 WHEN 'REVERSED' THEN 2 ELSE 3 END
        LIMIT 1;

        IF FOUND THEN
            IF v_existing_je.status = 'POSTED' THEN
                RAISE NOTICE 'SKIP (already POSTED): sale_id=% journal_id=% source_type=%', v_sale.id, v_existing_je.id, v_existing_je.source_type;
                v_skipped_count := v_skipped_count + 1;
                CONTINUE;
            ELSE
                RAISE EXCEPTION 'ABORT: Sale % already has non-POSTED journal % (status=%, source_type=%). Manual accountant review required.',
                    v_sale.id, v_existing_je.id, v_existing_je.status, v_existing_je.source_type;
            END IF;
        END IF;

        IF EXISTS (
            SELECT 1 FROM public.accounting_posting_records
            WHERE organization_id = v_target_org
              AND source_id = v_sale.id
        ) THEN
            RAISE NOTICE 'SKIP (posting record already exists): sale_id=%', v_sale.id;
            v_skipped_count := v_skipped_count + 1;
            CONTINUE;
        END IF;

        -- 4. Skip non-positive grand_total
        IF COALESCE(v_sale.grand_total, 0.00) <= 0.00 THEN
            RAISE NOTICE 'SKIP (non-positive grand_total): sale_id=% total=%', v_sale.id, v_sale.grand_total;
            v_skipped_count := v_skipped_count + 1;
            CONTINUE;
        END IF;

        -- 5. Never bypass locked/closed accounting periods
        IF EXISTS (
            SELECT 1 FROM public.accounting_periods ap
            WHERE ap.organization_id = v_target_org
              AND (v_sale.created_at AT TIME ZONE 'UTC')::DATE BETWEEN ap.start_date AND ap.end_date
              AND (ap.is_locked = TRUE OR ap.status IN ('LOCKED', 'CLOSED'))
        ) THEN
            RAISE EXCEPTION 'ABORT: Sale % falls inside a locked/closed accounting period on %.', v_sale.id, (v_sale.created_at AT TIME ZONE 'UTC')::DATE;
        END IF;

        -- 6. Validate invoice header arithmetic & tax integrity
        v_expected_tax := ROUND(COALESCE(v_sale.cgst, 0.00) + COALESCE(v_sale.sgst, 0.00) + COALESCE(v_sale.igst, 0.00), 2);
        v_header_diff := ROUND(
            (COALESCE(v_sale.subtotal, 0.00) - COALESCE(v_sale.total_discount, 0.00) + v_expected_tax + COALESCE(v_sale.rounding_adjustment, 0.00))
            - COALESCE(v_sale.grand_total, 0.00),
            2
        );
        IF ABS(v_header_diff) > 0.01 THEN
            RAISE EXCEPTION 'ABORT: Sale % header math mismatch (diff=%). Refusing repair.', v_sale.id, v_header_diff;
        END IF;

        -- 7. Validate settled payments do not exceed grand_total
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
            RAISE EXCEPTION 'ABORT: Sale % net settled payments (%) exceed grand_total (%).', v_sale.id, v_net_settled, v_sale.grand_total;
        END IF;

        -- 8. Post via canonical atomic helper (no manual journal INSERTs)
        v_gl_result := public._post_sale_gl_internal(
            v_sale.id,
            v_approver_id,
            v_approver_name,
            v_approver_role
        );

        IF COALESCE((v_gl_result->>'gl_posted')::BOOLEAN, FALSE) IS NOT TRUE THEN
            RAISE EXCEPTION 'ABORT: _post_sale_gl_internal failed for sale % (result=%).', v_sale.id, v_gl_result;
        END IF;

        v_je_id := v_gl_result->>'journal_entry_id';
        IF v_je_id IS NULL OR TRIM(v_je_id) = '' THEN
            RAISE EXCEPTION 'ABORT: Missing journal_entry_id for sale %.', v_sale.id;
        END IF;

        -- 9. Post-conditions: balanced POSTED journal, GL match, Output GST match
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
            RAISE EXCEPTION 'ABORT: general_ledger sums (Dr=%, Cr=%) != journal header (Dr=%, Cr=%) for %.', v_gl_debit, v_gl_credit, v_je_debit, v_je_credit, v_je_id;
        END IF;

        SELECT COALESCE(SUM(credit - debit), 0.00)
        INTO v_gl_output_tax
        FROM public.general_ledger
        WHERE journal_entry_id = v_je_id
          AND organization_id = v_target_org
          AND account_code IN ('2110', '2120', '2130');

        IF ABS(v_gl_output_tax - v_expected_tax) > 0.01 THEN
            RAISE EXCEPTION 'ABORT: Output GST mismatch on sale % (GL=%, sale=%).', v_sale.id, v_gl_output_tax, v_expected_tax;
        END IF;

        -- 10. Explicit idempotent audit log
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
            format('Backfilled missing GL posting %s for sale %s (%s, total=%s, tax=%s)', v_je_id, v_sale.id, v_sale.invoice_number, v_sale.grand_total, v_expected_tax),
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

-- SAFE DEFAULT: Dry-run ROLLBACK. Change to COMMIT ONLY after explicit approval.
ROLLBACK;
