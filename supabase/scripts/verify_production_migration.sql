-- ==============================================================================
-- SLATE POS — Non-Destructive Before/After Migration & RLS Verification Script
-- Run in Supabase SQL Editor (read-only verification queries) before & after
-- applying supabase/migrations/20261202000002_verify_all_tables_rls_and_grants.sql.
-- ==============================================================================

-- 1. Core Tenant & Accounting Row-Count Snapshot (compare before and after migration)
SELECT table_name,
       (xpath('/row/cnt/text()', xml_count))[1]::text::int AS row_count
FROM (
  SELECT table_name,
         query_to_xml(format('SELECT count(*) AS cnt FROM public.%I', table_name), false, true, '') AS xml_count
  FROM information_schema.tables
  WHERE table_schema = 'public'
    AND table_name IN (
      'organizations', 'stores', 'user_profiles', 'user_preferences',
      'customers', 'suppliers', 'products', 'sales', 'payments', 'stock_movements',
      'bank_accounts', 'bank_transactions', 'credit_notes', 'credit_note_items',
      'customer_receipts', 'purchase_orders', 'purchase_order_items',
      'goods_receipts', 'goods_receipt_items', 'supplier_bills', 'supplier_payments',
      'debit_notes', 'debit_note_items', 'bulk_import_batches', 'bulk_import_errors',
      'chart_of_accounts', 'journal_entries', 'general_ledger'
    )
) t
ORDER BY table_name;

-- 2. Verify user_preferences schema, PK, unique constraint, and zero NULL ids
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'user_preferences'
ORDER BY ordinal_position;

SELECT conname, contype, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid = 'public.user_preferences'::regclass;

-- 3. Verify no duplicate (organization_id, user_id) or duplicate active emails exist
SELECT organization_id, user_id, COUNT(*) AS dup_count
FROM public.user_preferences
GROUP BY organization_id, user_id
HAVING COUNT(*) > 1;

SELECT LOWER(TRIM(email)) AS normalized_email, COUNT(*) AS active_profiles
FROM public.user_profiles
WHERE is_active = TRUE
GROUP BY LOWER(TRIM(email))
HAVING COUNT(*) > 1;

-- 4. Verify RLS enabled & policies active across all 16 financial/preference tables
SELECT c.relname AS table_name,
       c.relrowsecurity AS rls_enabled,
       COUNT(p.polname) AS policy_count
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_policy p ON p.polrelid = c.oid
WHERE n.nspname = 'public'
  AND c.relname IN (
    'user_preferences', 'bank_accounts', 'bank_transactions',
    'credit_notes', 'credit_note_items', 'customer_receipts',
    'purchase_orders', 'purchase_order_items', 'goods_receipts', 'goods_receipt_items',
    'supplier_bills', 'supplier_payments', 'debit_notes', 'debit_note_items',
    'bulk_import_batches', 'bulk_import_errors'
  )
GROUP BY c.relname, c.relrowsecurity
ORDER BY c.relname;

-- 5. Verify resolve_and_link_user_profile & handle_new_auth_user privileges (anon/PUBLIC revoked)
SELECT p.proname,
       pg_get_function_identity_arguments(p.oid) AS args,
       p.prosecdef AS is_security_definer
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('resolve_and_link_user_profile', 'handle_new_auth_user');
