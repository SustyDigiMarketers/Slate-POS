-- ==============================================================================
-- WHALECY — Non-Destructive Rollback
-- Target: 20261222000000_document_snapshots_soft_delete_and_branding.sql
--
-- Safety Guarantee:
-- Preserves document_snapshot, deleted_at, deleted_by, deletion_reason columns
-- and public.document_branding_assets records so no audit history or issued
-- invoice snapshots are ever destroyed. Drops only helper RPC entry points.
-- ==============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.soft_delete_sale(TEXT, TEXT);
DROP FUNCTION IF EXISTS public.soft_delete_quotation(TEXT, TEXT);

COMMIT;

NOTIFY pgrst, 'reload schema';
