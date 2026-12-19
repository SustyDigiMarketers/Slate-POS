-- ============================================================================
-- ROLLBACK: 20261219000000_document_sequences_and_sale_gl_integrity.down.sql
-- Removes allocate_document_number RPC and document_sequences table cleanly.
-- Safe: does not alter or delete any historical sales, invoices, or GL entries.
-- ============================================================================

DROP FUNCTION IF EXISTS public.allocate_document_number(TEXT, TEXT, TEXT, TEXT, INT);
DROP POLICY IF EXISTS "document_sequences_org_read" ON public.document_sequences;
DROP TABLE IF EXISTS public.document_sequences;
