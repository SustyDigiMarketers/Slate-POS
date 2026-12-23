-- ==============================================================================
-- WHALECY — READ-ONLY Allocator RPC & Schema Cache Verification Script
-- Incident: Could not find public.allocate_document_number(
--             p_doc_type, p_org_id, p_pad, p_prefix, p_year) in schema cache
--
-- SAFETY: STRICTLY READ-ONLY (SELECT statements only). Zero DDL/DML mutations.
-- Safe to run directly in the live SUMNEX Supabase SQL Editor.
--
-- If Query C confirms public.allocate_document_number exists with exact args
-- (p_org_id text, p_doc_type text, p_prefix text, p_year text, p_pad integer),
-- SECURITY DEFINER, and authenticated EXECUTE = true, run separately in SQL Editor:
--   NOTIFY pgrst, 'reload schema';
-- Do NOT create a second overload or an alternate function.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- A. REMOTE MIGRATION HISTORY (20261210000000+)
--    Confirms whether 20261217000000, 20261218000000, and 20261219000000 are
--    recorded as applied in supabase_migrations.schema_migrations.
-- ------------------------------------------------------------------------------
SELECT
    version,
    name,
    CASE
        WHEN version = '20261219000000' THEN 'DOCUMENT_SEQUENCES_AND_ALLOCATOR_RPC'
        WHEN version = '20261218000000' THEN 'PROCESS_SALE_PRODUCT_DIAGNOSTICS'
        WHEN version = '20261217000000' THEN 'ATOMIC_SALE_GL_AND_REPORTING_INTEGRITY'
        ELSE 'OTHER'
    END AS milestone_tag
FROM supabase_migrations.schema_migrations
WHERE version IN ('20261217000000', '20261218000000', '20261219000000')
   OR version >= '20261210000000'
ORDER BY version ASC;

-- ------------------------------------------------------------------------------
-- A2. PREREQUISITE TABLES & COLUMNS REQUIRED BY 20261219000000
--     Confirms public.organizations(id) and
--     public.sales(id, organization_id, invoice_number, receipt_number) exist
--     with compatible data types before running the migration.
-- ------------------------------------------------------------------------------
SELECT
    table_schema,
    table_name,
    column_name,
    data_type,
    udt_name,
    character_maximum_length,
    is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND (
      (table_name = 'organizations' AND column_name = 'id')
      OR (table_name = 'sales' AND column_name IN ('id', 'organization_id', 'invoice_number', 'receipt_number'))
  )
ORDER BY table_name, column_name;

-- ------------------------------------------------------------------------------
-- B. public.document_sequences TABLE EXISTENCE, RLS, POLICIES & GRANTS
-- ------------------------------------------------------------------------------
SELECT
    (to_regclass('public.document_sequences') IS NOT NULL) AS table_exists,
    c.relrowsecurity AS rls_enabled,
    c.relforcerowsecurity AS rls_forced,
    has_table_privilege('anon', 'public.document_sequences', 'SELECT') AS anon_select,
    has_table_privilege('anon', 'public.document_sequences', 'INSERT') AS anon_insert,
    has_table_privilege('authenticated', 'public.document_sequences', 'SELECT') AS auth_select,
    has_table_privilege('authenticated', 'public.document_sequences', 'INSERT') AS auth_insert,
    has_table_privilege('authenticated', 'public.document_sequences', 'UPDATE') AS auth_update,
    has_table_privilege('authenticated', 'public.document_sequences', 'DELETE') AS auth_delete,
    has_table_privilege('service_role', 'public.document_sequences', 'SELECT') AS service_select,
    has_table_privilege('service_role', 'public.document_sequences', 'INSERT') AS service_insert
FROM (SELECT 1) AS seed
LEFT JOIN pg_class c ON c.oid = to_regclass('public.document_sequences');

SELECT
    schemaname,
    tablename,
    policyname,
    permissive,
    roles,
    cmd,
    qual,
    with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename = 'document_sequences'
ORDER BY policyname;

-- ------------------------------------------------------------------------------
-- C. pg_proc CHECK FOR public.allocate_document_number (ALL OVERLOADS)
--    Expected single row:
--      identity_args: p_org_id text, p_doc_type text, p_prefix text, p_year text, p_pad integer
--      return_type:   text
--      is_sec_def:    true
--      proconfig:     {search_path=public, pg_temp}
--      anon_exec:     false
--      auth_exec:     true
--      service_exec:  true
-- ------------------------------------------------------------------------------
SELECT
    n.nspname AS schema_name,
    p.proname AS function_name,
    p.oid AS proc_oid,
    pg_get_function_identity_arguments(p.oid) AS identity_args,
    pg_get_function_arguments(p.oid) AS full_args_with_defaults,
    pg_get_function_result(p.oid) AS return_type,
    l.lanname AS language,
    p.prosecdef AS is_security_definer,
    p.proconfig AS function_config,
    has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
    has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
    has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
    has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec,
    (pg_get_function_identity_arguments(p.oid) = 'p_org_id text, p_doc_type text, p_prefix text, p_year text, p_pad integer') AS matches_frontend_contract
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
JOIN pg_language l ON l.oid = p.prolang
WHERE p.proname = 'allocate_document_number'
ORDER BY n.nspname, p.oid;

-- ------------------------------------------------------------------------------
-- D. AUTHORIZATION HELPER DEPENDENCIES REQUIRED BY allocate_document_number
-- ------------------------------------------------------------------------------
SELECT
    n.nspname AS schema_name,
    p.proname AS helper_name,
    pg_get_function_identity_arguments(p.oid) AS identity_args,
    pg_get_function_result(p.oid) AS return_type,
    p.prosecdef AS is_security_definer
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
      'is_trusted_service_role',
      'current_user_org_id',
      'current_user_role',
      'has_permission'
  )
ORDER BY p.proname;

-- ------------------------------------------------------------------------------
-- E. LIVE SEQUENCE HIGH-WATER MARK
--    Run only after Query B confirms public.document_sequences exists.
-- ------------------------------------------------------------------------------
SELECT
    ds.organization_id,
    ds.doc_type,
    ds.fiscal_year,
    ds.last_value,
    ds.updated_at
FROM public.document_sequences ds
ORDER BY ds.organization_id, ds.doc_type, ds.fiscal_year;
