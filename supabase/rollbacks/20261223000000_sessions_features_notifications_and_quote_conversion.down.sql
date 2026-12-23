-- ==============================================================================
-- WHALECY — Non-Destructive Rollback
-- Target: 20261223000000_sessions_features_notifications_and_quote_conversion.sql
--
-- Safety Guarantee:
-- Preserves all tables (user_sessions, organization_features, notifications),
-- columns, historical sales, quotations, audit records, and feature settings.
-- Drops only the newly introduced RPC functions so no financial or audit data
-- can be destroyed.
-- ==============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.convert_quotation_to_invoice_atomic(TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.revoke_user_session(TEXT, TEXT);
DROP FUNCTION IF EXISTS public.validate_user_session(TEXT);
DROP FUNCTION IF EXISTS public.register_user_session(TEXT, TEXT, TEXT, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.check_active_user_session();

COMMIT;

NOTIFY pgrst, 'reload schema';
