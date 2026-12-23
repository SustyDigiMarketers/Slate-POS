-- ============================================================================
-- NON-DESTRUCTIVE ROLLBACK: 20261219000000_document_sequences_and_sale_gl_integrity.down.sql
--
-- Removes public.allocate_document_number RPC and reloads PostgREST schema cache
-- while PRESERVING public.document_sequences, its RLS policy, and all recorded
-- sequence counters so production sequence history is never lost on rollback.
--
-- Safe: does not alter or delete any historical sales, invoices, receipts,
--       payments, refunds, GL entries, or sequence rows.
--
-- If destructive table removal is ever explicitly required after a verified
-- backup, perform it as a separate approved maintenance operation:
--   DROP POLICY IF EXISTS "document_sequences_org_read" ON public.document_sequences;
--   DROP TABLE IF EXISTS public.document_sequences;
-- ============================================================================

DROP FUNCTION IF EXISTS public.allocate_document_number(TEXT, TEXT, TEXT, TEXT, INT);

NOTIFY pgrst, 'reload schema';
