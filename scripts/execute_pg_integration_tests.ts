import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

interface TestResult {
  suite: string;
  testName: string;
  passed: boolean;
  query: string;
  expected: string;
  actual: string;
  error?: string;
}

const results: TestResult[] = [];

function recordTest(suite: string, testName: string, query: string, expected: string, actual: string, passed: boolean, error?: string) {
  results.push({ suite, testName, query: query.trim(), expected, actual, passed, error });
  const icon = passed ? '✓' : '✗';
  console.log(`${icon} [${suite}] ${testName}`);
  if (!passed) {
    console.error(`    Expected: ${expected}`);
    console.error(`    Actual:   ${actual}`);
    if (error) console.error(`    Error:    ${error}`);
  }
}

async function runRealPostgreSqlIntegrationTests() {
  console.log('======================================================================');
  console.log('SLATE POS — Real PostgreSQL Integration Security Suite (PGlite)');
  console.log('======================================================================\n');

  const db = new PGlite();

  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE SCHEMA IF NOT EXISTS supabase_migrations;

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN CREATE ROLE supabase_admin NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN CREATE ROLE supabase_auth_admin NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'gateway_status_val') THEN
        CREATE TYPE gateway_status_val AS ENUM ('PENDING', 'SUCCESS', 'FAILED', 'VERIFIED');
      END IF;
    END $$;

    CREATE TABLE IF NOT EXISTS auth.users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email VARCHAR(255) UNIQUE,
      email_confirmed_at TIMESTAMPTZ,
      confirmed_at TIMESTAMPTZ,
      invited_at TIMESTAMPTZ,
      raw_app_meta_data JSONB DEFAULT '{}'::jsonb,
      raw_user_meta_data JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    );

    GRANT USAGE ON SCHEMA auth TO supabase_auth_admin, postgres, service_role;
    GRANT ALL ON TABLE auth.users TO supabase_auth_admin, postgres, service_role;

    CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$ LANGUAGE sql STABLE;

    CREATE OR REPLACE FUNCTION auth.role() RETURNS TEXT AS $$
      SELECT COALESCE(current_setting('request.jwt.claim.role', true), 'anon');
    $$ LANGUAGE sql STABLE;

    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS JSONB AS $$
      SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
    $$ LANGUAGE sql STABLE;

    CREATE OR REPLACE FUNCTION uuid_generate_v4() RETURNS UUID AS $$ SELECT gen_random_uuid(); $$ LANGUAGE sql STABLE;
    CREATE OR REPLACE FUNCTION extensions.uuid_generate_v4() RETURNS UUID AS $$ SELECT gen_random_uuid(); $$ LANGUAGE sql STABLE;

    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO PUBLIC, anon, authenticated, service_role;
  `);

  const migrationsDir = path.resolve('supabase/migrations');
  const allFiles = fs.readdirSync(migrationsDir)
    .filter(f => f.endsWith('.sql') && !f.endsWith('.down.sql'))
    .sort();

  for (const f of allFiles) {
    let sql = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    sql = sql.replace(
      /CREATE\s+EXTENSION\s+(IF\s+NOT\s+EXISTS\s+)?["']?[a-zA-Z0-9_\-]+["']?(\s+WITH\s+SCHEMA\s+[a-zA-Z0-9_]+)?\s*;?/gi,
      '-- [Supabase managed extension]'
    );
    await db.exec(sql);
  }
  console.log(`✓ Successfully bootstrapped and applied ${allFiles.length} migrations.\n`);

  async function execAsRole(roleName: 'anon' | 'authenticated' | 'service_role', sub: string | null, claims: Record<string, any>, sql: string) {
    await db.exec(`
      RESET ROLE;
      SET SESSION ROLE ${roleName};
      SELECT set_config('request.jwt.claim.role', '${roleName}', false);
      SELECT set_config('request.jwt.claim.sub', '${sub || ''}', false);
      SELECT set_config('request.jwt.claims', '${JSON.stringify(claims)}', false);
    `);
    return await db.query(sql);
  }

  async function resetToSuperuser() {
    await db.exec(`
      RESET ROLE;
      SELECT set_config('request.jwt.claim.role', 'service_role', false);
      SELECT set_config('request.jwt.claim.sub', '', false);
      SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);
    `);
  }

  // ===========================================================================
  // SUITE 1: ANONYMOUS ACCESS & RPC REJECTIONS (42501)
  // ===========================================================================
  console.log('--- SUITE 1: Anonymous Access & RPC Rejections ---');

  const anonDenyCases = [
    { name: 'Anon SELECT products rejected', q: 'SELECT * FROM public.products;' },
    { name: 'Anon SELECT stores rejected', q: 'SELECT * FROM public.stores;' },
    { name: 'Anon SELECT user_profiles rejected', q: 'SELECT * FROM public.user_profiles;' },
    { name: 'Anon SELECT business_subscriptions rejected', q: 'SELECT * FROM public.business_subscriptions;' },
    { name: 'Anon SELECT _internal_auth_link_tokens rejected', q: 'SELECT * FROM public._internal_auth_link_tokens;' },
    { name: 'Anon SELECT payment_webhook_events rejected', q: 'SELECT * FROM public.payment_webhook_events;' },
    { name: 'Anon SELECT security_rate_limits rejected', q: 'SELECT * FROM public.security_rate_limits;' },
    { name: 'Anon INSERT sales rejected', q: `INSERT INTO public.sales (id, organization_id, grand_total) VALUES ('sale_hack', 'org_apex_01', 100);` },
    { name: 'Anon EXECUTE resolve_and_link_user_profile rejected', q: `SELECT public.resolve_and_link_user_profile();` },
    { name: 'Anon EXECUTE process_sale_atomic rejected', q: `SELECT public.process_sale_atomic('{}'::jsonb, '[]'::jsonb, '[]'::jsonb);` },
    { name: 'Anon EXECUTE get_financial_summary_aggregates rejected', q: `SELECT * FROM public.get_financial_summary_aggregates('org_apex_01');` },
    { name: 'Anon EXECUTE consume_security_rate_limit rejected', q: `SELECT * FROM public.consume_security_rate_limit('test', 5, 60);` },
  ];

  for (const tc of anonDenyCases) {
    try {
      await execAsRole('anon', null, { role: 'anon' }, tc.q);
      recordTest('Suite 1: Anon Rejections', tc.name, tc.q, 'Error 42501: permission denied', 'Allowed', false);
    } catch (err: any) {
      const isDenied = err.message.includes('permission denied') || err.code === '42501';
      recordTest('Suite 1: Anon Rejections', tc.name, tc.q, 'Error 42501: permission denied', err.message, isDenied);
    }
  }

  // ===========================================================================
  // SEED TWO ISOLATED TEST ORGANIZATIONS & ALL 6 ROLES
  // ===========================================================================
  await resetToSuperuser();
  const orgAlphaId = 'org_test_alpha';
  const orgBetaId = 'org_test_beta';
  const orgInactiveId = 'org_test_inactive';

  const uidAlphaAdmin = '11111111-1111-1111-1111-111111111111';
  const uidBetaAdmin = '22222222-2222-2222-2222-222222222222';
  const uidCashier = '33333333-3333-3333-3333-333333333333';
  const uidManager = '44444444-4444-4444-4444-444444444444';
  const uidStoreOfficer = '77777777-7777-7777-7777-777777777777';
  const uidPurchaseOfficer = '88888888-8888-8888-8888-888888888888';

  await db.exec(`
    INSERT INTO public.organizations (id, name, legal_name, gstin, pan, state, state_code, subscription_plan_id, organization_code, is_active) VALUES
      ('${orgAlphaId}', 'Alpha Corp', 'Alpha Retail Pvt Ltd', '29ABCDE1234F1Z5', 'ABCDE1234F', 'Karnataka', '29', 'plan_enterprise_annual', 'ORG-ALPHA', true),
      ('${orgBetaId}', 'Beta Enterprises', 'Beta Retail LLP', '27ABCDE5678F1Z2', 'ABCDE5678F', 'Maharashtra', '27', 'plan_growth_monthly', 'ORG-BETA', true),
      ('${orgInactiveId}', 'Inactive Org', 'Inactive Org Ltd', '29INACT1234F1Z5', 'INACT1234F', 'Karnataka', '29', 'plan_growth_monthly', 'ORG-INACT', false)
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.business_subscriptions (id, organization_id, plan_id, status, billing_interval, current_period_start, current_period_end) VALUES
      ('sub_alpha', '${orgAlphaId}', 'plan_enterprise_annual', 'ACTIVE', 'ANNUAL', now() - interval '1 day', now() + interval '364 days'),
      ('sub_beta', '${orgBetaId}', 'plan_growth_monthly', 'ACTIVE', 'MONTHLY', now() - interval '1 day', now() + interval '29 days')
    ON CONFLICT (organization_id) DO NOTHING;

    INSERT INTO public.subscription_invoices (id, organization_id, subscription_id, amount_paid, tax_amount, currency, status, paid_at) VALUES
      ('inv_alpha_1', '${orgAlphaId}', 'sub_alpha', 19999, 3599, 'INR', 'PAID', now()),
      ('inv_beta_1', '${orgBetaId}', 'sub_beta', 999, 179, 'INR', 'PAID', now())
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.stores (id, organization_id, name, code, city, state, address, phone, is_active) VALUES
      ('str_alpha', '${orgAlphaId}', 'Alpha Main Store', 'STR-A1', 'Bengaluru', 'Karnataka', '100 MG Road', '+919876543201', true),
      ('str_alpha_inactive', '${orgAlphaId}', 'Alpha Closed Store', 'STR-A0', 'Bengaluru', 'Karnataka', '99 Old Rd', '+919876543200', false),
      ('str_beta', '${orgBetaId}', 'Beta Main Store', 'STR-B1', 'Mumbai', 'Maharashtra', '200 Nariman Pt', '+919876543202', true),
      ('str_inact', '${orgInactiveId}', 'Inactive Branch', 'STR-I1', 'Bengaluru', 'Karnataka', '1 Rd', '+919876543209', true)
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
      ('${uidAlphaAdmin}', 'admin@alpha.com', now()),
      ('${uidBetaAdmin}', 'admin@beta.com', now()),
      ('${uidCashier}', 'cashier@alpha.com', now()),
      ('${uidManager}', 'manager@alpha.com', now()),
      ('${uidStoreOfficer}', 'store@alpha.com', now()),
      ('${uidPurchaseOfficer}', 'purchase@alpha.com', now())
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.user_profiles (id, auth_user_id, user_code, email, name, role, organization_id, branch_id, is_active) VALUES
      ('usr_alpha_admin', '${uidAlphaAdmin}', '910001', 'admin@alpha.com', 'Alpha Admin', 'ORG_ADMIN', '${orgAlphaId}', 'str_alpha', true),
      ('usr_beta_admin', '${uidBetaAdmin}', '910002', 'admin@beta.com', 'Beta Admin', 'ORG_ADMIN', '${orgBetaId}', 'str_beta', true),
      ('usr_alpha_cashier', '${uidCashier}', '910003', 'cashier@alpha.com', 'Alpha Cashier', 'CASHIER', '${orgAlphaId}', 'str_alpha', true),
      ('usr_alpha_mgr', '${uidManager}', '910004', 'manager@alpha.com', 'Alpha Manager', 'MANAGER', '${orgAlphaId}', 'str_alpha', true),
      ('usr_alpha_store', '${uidStoreOfficer}', '910005', 'store@alpha.com', 'Alpha Store Officer', 'STORE_OFFICER', '${orgAlphaId}', 'str_alpha', true),
      ('usr_alpha_purchase', '${uidPurchaseOfficer}', '910006', 'purchase@alpha.com', 'Alpha Purchase Officer', 'PURCHASE_OFFICER', '${orgAlphaId}', 'str_alpha', true)
    ON CONFLICT (id) DO UPDATE SET auth_user_id = EXCLUDED.auth_user_id, organization_id = EXCLUDED.organization_id;

    INSERT INTO public.products (id, organization_id, name, selling_price, current_stock, sku, barcode, hsn, gst_rate) VALUES
      ('prod_alpha_1', '${orgAlphaId}', 'Alpha Widget', 100.00, 20, 'SKU-A-01', 'BAR-A-01', '8471', 18),
      ('prod_alpha_del', '${orgAlphaId}', 'Alpha Deletable', 50.00, 5, 'SKU-A-02', 'BAR-A-02', '8471', 18),
      ('prod_beta_1', '${orgBetaId}', 'Beta Gadget', 299.00, 15, 'SKU-B-01', 'BAR-B-01', '8471', 18)
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.customers (id, organization_id, name, phone, state, state_code) VALUES
      ('cust_alpha_1', '${orgAlphaId}', 'Customer Alpha', '+919876543210', 'Karnataka', '29'),
      ('cust_beta_1', '${orgBetaId}', 'Customer Beta', '+919876543211', 'Maharashtra', '27')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.chart_of_accounts (id, organization_id, code, name, account_class, account_group, normal_balance) VALUES
      ('coa_alpha_1010', '${orgAlphaId}', '1010', 'Alpha Cash', 'ASSET', 'Cash & Bank', 'DEBIT'),
      ('coa_beta_1010', '${orgBetaId}', '1010', 'Beta Cash', 'ASSET', 'Cash & Bank', 'DEBIT')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.bank_accounts (id, organization_id, account_name, account_holder_name, account_number, bank_name, ifsc_code) VALUES
      ('ba_alpha_1', '${orgAlphaId}', 'Alpha HDFC', 'Alpha Retail Pvt Ltd', '50100012345678', 'HDFC', 'HDFC0000123'),
      ('ba_beta_1', '${orgBetaId}', 'Beta ICICI', 'Beta Retail LLP', '60200087654321', 'ICICI', 'ICIC0000456')
    ON CONFLICT (id) DO NOTHING;
  `);

  // ===========================================================================
  // SUITE 2: MULTI-TENANT ISOLATION UNDER RLS & RPCs
  // ===========================================================================
  console.log('\n--- SUITE 2: Multi-Tenant Isolation Under RLS & RPCs ---');

  const prodIso = await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, 'SELECT id FROM public.products ORDER BY id;');
  recordTest(
    'Suite 2: Multi-Tenant Isolation',
    'Alpha user sees only Alpha products',
    'SELECT id FROM public.products;',
    'Only Alpha products, no prod_beta_1',
    JSON.stringify(prodIso.rows.map((r: any) => r.id)),
    prodIso.rows.some((r: any) => r.id === 'prod_alpha_1') && !prodIso.rows.some((r: any) => r.id === 'prod_beta_1')
  );

  const custIso = await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, 'SELECT id FROM public.customers;');
  recordTest(
    'Suite 2: Multi-Tenant Isolation',
    'Alpha user sees only Alpha customers',
    'SELECT id FROM public.customers;',
    'Only cust_alpha_1',
    JSON.stringify(custIso.rows.map((r: any) => r.id)),
    custIso.rows.length === 1 && custIso.rows[0].id === 'cust_alpha_1'
  );

  const coaIso = await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, 'SELECT id FROM public.chart_of_accounts;');
  recordTest(
    'Suite 2: Multi-Tenant Isolation',
    'Alpha user sees only Alpha chart_of_accounts',
    'SELECT id FROM public.chart_of_accounts;',
    'Only coa_alpha_1010',
    JSON.stringify(coaIso.rows.map((r: any) => r.id)),
    coaIso.rows.length === 1 && coaIso.rows[0].id === 'coa_alpha_1010'
  );

  const updBeta = await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, `UPDATE public.products SET selling_price = 999 WHERE id = 'prod_beta_1';`);
  recordTest(
    'Suite 2: Multi-Tenant Isolation',
    'Alpha user cannot update Beta product (0 rows)',
    `UPDATE public.products SET selling_price = 999 WHERE id = 'prod_beta_1';`,
    'affectedRows = 0',
    `affectedRows = ${(updBeta as any).affectedRows}`,
    (updBeta as any).affectedRows === 0
  );

  try {
    await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, `SELECT * FROM public.get_financial_summary_aggregates('${orgBetaId}');`);
    recordTest('Suite 2: Multi-Tenant Isolation', 'Cross-org financial summary RPC rejected', 'get_financial_summary_aggregates(orgBetaId)', 'Error 42501', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 2: Multi-Tenant Isolation', 'Cross-org financial summary RPC rejected', 'get_financial_summary_aggregates(orgBetaId)', 'Error 42501', err.message, err.code === '42501' || err.message.includes('Access Denied'));
  }

  // ===========================================================================
  // SUITE 3: ROLE BOUNDARIES ACROSS ALL 6 ROLES
  // ===========================================================================
  console.log('\n--- SUITE 3: Role Boundaries Enforcement ---');

  // 3.1 Cashier cannot alter product prices
  const cashierProdUpd = await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `UPDATE public.products SET selling_price = 1.00 WHERE id = 'prod_alpha_1';`);
  recordTest('Suite 3: Role Boundaries', 'Cashier blocked from altering product prices (0 rows)', 'UPDATE products SET selling_price = 1.00', 'affectedRows = 0', `affectedRows = ${(cashierProdUpd as any).affectedRows}`, (cashierProdUpd as any).affectedRows === 0);

  // 3.2 STORE_OFFICER cannot DELETE products, MANAGER can DELETE products
  const soDelProd = await execAsRole('authenticated', uidStoreOfficer, { sub: uidStoreOfficer, role: 'authenticated' }, `DELETE FROM public.products WHERE id = 'prod_alpha_del';`);
  recordTest('Suite 3: Role Boundaries', 'STORE_OFFICER blocked from deleting products (0 rows)', 'DELETE FROM products', 'affectedRows = 0', `affectedRows = ${(soDelProd as any).affectedRows}`, (soDelProd as any).affectedRows === 0);

  const mgrDelProd = await execAsRole('authenticated', uidManager, { sub: uidManager, role: 'authenticated' }, `DELETE FROM public.products WHERE id = 'prod_alpha_del';`);
  recordTest('Suite 3: Role Boundaries', 'MANAGER allowed to delete products in own org', 'DELETE FROM products', 'affectedRows = 1', `affectedRows = ${(mgrDelProd as any).affectedRows}`, (mgrDelProd as any).affectedRows === 1);

  // 3.3 role_navigation_configs: MANAGER read-only (rejected 42501), ORG_ADMIN writes allowed for CASHIER/PURCHASE_OFFICER, rejected for SUPER_ADMIN
  try {
    await execAsRole('authenticated', uidManager, { sub: uidManager, role: 'authenticated' }, `
      INSERT INTO public.role_navigation_configs (organization_id, role, enabled_additional_modules, disabled_modules, updated_by)
      VALUES ('${orgAlphaId}', 'CASHIER', '{"CHALLANS"}', '{}', 'usr_alpha_mgr');
    `);
    recordTest('Suite 3: Role Boundaries', 'MANAGER blocked from writing role_navigation_configs', 'INSERT role_navigation_configs as MANAGER', 'Error 42501 RLS violation', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 3: Role Boundaries', 'MANAGER blocked from writing role_navigation_configs', 'INSERT role_navigation_configs as MANAGER', 'Error 42501 RLS violation', err.message, err.code === '42501' || err.message.includes('row-level security'));
  }

  try {
    await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, `
      INSERT INTO public.role_navigation_configs (organization_id, role, enabled_additional_modules, disabled_modules, updated_by)
      VALUES ('${orgAlphaId}', 'PURCHASE_OFFICER', '{"QUOTES"}', '{}', 'usr_alpha_admin')
      ON CONFLICT (organization_id, role) DO UPDATE SET enabled_additional_modules = EXCLUDED.enabled_additional_modules;
    `);
    recordTest('Suite 3: Role Boundaries', 'ORG_ADMIN allowed to update role_navigation_configs for PURCHASE_OFFICER', 'INSERT/UPDATE role_navigation_configs as ORG_ADMIN', 'Permitted', 'Permitted', true);
  } catch (err: any) {
    recordTest('Suite 3: Role Boundaries', 'ORG_ADMIN allowed to update role_navigation_configs for PURCHASE_OFFICER', 'INSERT/UPDATE role_navigation_configs as ORG_ADMIN', 'Permitted', err.message, false, err.message);
  }

  try {
    await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, `
      INSERT INTO public.role_navigation_configs (organization_id, role, enabled_additional_modules, disabled_modules, updated_by)
      VALUES ('${orgAlphaId}', 'SUPER_ADMIN', '{"ALL"}', '{}', 'usr_alpha_admin');
    `);
    recordTest('Suite 3: Role Boundaries', 'ORG_ADMIN blocked from configuring SUPER_ADMIN nav', 'INSERT role_navigation_configs SUPER_ADMIN', 'Error 42501 RLS violation', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 3: Role Boundaries', 'ORG_ADMIN blocked from configuring SUPER_ADMIN nav', 'INSERT role_navigation_configs SUPER_ADMIN', 'Error 42501 RLS violation', err.message, err.code === '42501' || err.message.includes('row-level security'));
  }

  // 3.4 business_subscriptions & subscription_invoices: ORG_ADMIN reads, MANAGER/CASHIER blocked from direct table SELECT, CASHIER allowed via get_my_subscription_status() RPC, ORG_ADMIN UPDATE revoked
  const mgrSub = await execAsRole('authenticated', uidManager, { sub: uidManager, role: 'authenticated' }, `SELECT id FROM public.business_subscriptions;`);
  recordTest('Suite 3: Role Boundaries', 'MANAGER denied direct SELECT on business_subscriptions', 'SELECT business_subscriptions as MANAGER', '0 rows', `${mgrSub.rows.length} rows`, mgrSub.rows.length === 0);

  const adminSub = await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, `SELECT id, status FROM public.business_subscriptions;`);
  recordTest('Suite 3: Role Boundaries', 'ORG_ADMIN allowed SELECT on own business_subscriptions', 'SELECT business_subscriptions as ORG_ADMIN', '1 row (sub_alpha)', `${adminSub.rows.length} rows`, adminSub.rows.length === 1 && adminSub.rows[0].id === 'sub_alpha');

  const cashierSubRpc = await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `SELECT status FROM public.get_my_subscription_status();`);
  recordTest('Suite 3: Role Boundaries', 'CASHIER allowed get_my_subscription_status() RPC', 'SELECT get_my_subscription_status() as CASHIER', 'ACTIVE', JSON.stringify(cashierSubRpc.rows), cashierSubRpc.rows.length === 1 && cashierSubRpc.rows[0].status === 'ACTIVE');

  try {
    await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, `UPDATE public.business_subscriptions SET status = 'ACTIVE' WHERE id = 'sub_alpha';`);
    recordTest('Suite 3: Role Boundaries', 'ORG_ADMIN blocked from direct UPDATE on business_subscriptions (grant revoked)', 'UPDATE business_subscriptions', 'Error 42501: permission denied', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 3: Role Boundaries', 'ORG_ADMIN blocked from direct UPDATE on business_subscriptions (grant revoked)', 'UPDATE business_subscriptions', 'Error 42501: permission denied', err.message, err.code === '42501' || err.message.includes('permission denied'));
  }

  // 3.5 Accounting: CASHIER blocked from chart_of_accounts, MANAGER allowed COA insert, MANAGER blocked from direct general_ledger insert
  const cashierCoa = await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `SELECT id FROM public.chart_of_accounts;`);
  recordTest('Suite 3: Role Boundaries', 'CASHIER blocked from reading chart_of_accounts (0 rows)', 'SELECT chart_of_accounts as CASHIER', '0 rows', `${cashierCoa.rows.length} rows`, cashierCoa.rows.length === 0);

  try {
    await execAsRole('authenticated', uidManager, { sub: uidManager, role: 'authenticated' }, `INSERT INTO public.general_ledger (id, organization_id, journal_entry_id, journal_number, entry_date, account_id, account_code, account_name, account_class, source_type) VALUES ('gl_hack', '${orgAlphaId}', 'je_1', 'JE-1', current_date, 'coa_alpha_1010', '1010', 'Cash', 'ASSET', 'MANUAL');`);
    recordTest('Suite 3: Role Boundaries', 'MANAGER blocked from direct INSERT into general_ledger (revoked)', 'INSERT general_ledger as MANAGER', 'Error 42501: permission denied', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 3: Role Boundaries', 'MANAGER blocked from direct INSERT into general_ledger (revoked)', 'INSERT general_ledger as MANAGER', 'Error 42501: permission denied', err.message, err.code === '42501' || err.message.includes('permission denied'));
  }

  // 3.6 Custom fields / hardware printers / time logs role scoping
  try {
    await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `INSERT INTO public.hardware_printers (id, organization_id, printer_type, store_header) VALUES ('prt_hack', '${orgAlphaId}', 'THERMAL_80MM', 'Fake Printer');`);
    recordTest('Suite 3: Role Boundaries', 'CASHIER blocked from inserting hardware_printers', 'INSERT hardware_printers as CASHIER', 'Error 42501 RLS violation', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 3: Role Boundaries', 'CASHIER blocked from inserting hardware_printers', 'INSERT hardware_printers as CASHIER', 'Error 42501 RLS violation', err.message, err.code === '42501' || err.message.includes('row-level security'));
  }

  // ===========================================================================
  // SUITE 4: USER_PROFILES ESCALATION & SELF-UPDATE LOCK
  // ===========================================================================
  console.log('\n--- SUITE 4: user_profiles Escalation & Self-Update Lock ---');

  try {
    await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `UPDATE public.user_profiles SET role = 'SUPER_ADMIN' WHERE auth_user_id = '${uidCashier}';`);
    recordTest('Suite 4: Profile Escalation Lock', 'Cashier self-promotion to SUPER_ADMIN rejected', 'UPDATE user_profiles SET role = SUPER_ADMIN', 'Error 42501', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 4: Profile Escalation Lock', 'Cashier self-promotion to SUPER_ADMIN rejected', 'UPDATE user_profiles SET role = SUPER_ADMIN', 'Error 42501', err.message, err.code === '42501');
  }

  try {
    await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `UPDATE public.user_profiles SET is_active = false WHERE auth_user_id = '${uidCashier}';`);
    recordTest('Suite 4: Profile Escalation Lock', 'Cashier self-deactivation rejected', 'UPDATE user_profiles SET is_active = false', 'Error 42501', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 4: Profile Escalation Lock', 'Cashier self-deactivation rejected', 'UPDATE user_profiles SET is_active = false', 'Error 42501', err.message, err.code === '42501');
  }

  try {
    await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `UPDATE public.user_profiles SET name = 'Alpha Cashier Renamed' WHERE auth_user_id = '${uidCashier}';`);
    recordTest('Suite 4: Profile Escalation Lock', 'Cashier allowed to update own display name', 'UPDATE user_profiles SET name = ...', 'Permitted', 'Permitted', true);
  } catch (err: any) {
    recordTest('Suite 4: Profile Escalation Lock', 'Cashier allowed to update own display name', 'UPDATE user_profiles SET name = ...', 'Permitted', err.message, false, err.message);
  }

  try {
    await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, `UPDATE public.user_profiles SET role = 'SUPER_ADMIN' WHERE id = 'usr_alpha_cashier';`);
    recordTest('Suite 4: Profile Escalation Lock', 'ORG_ADMIN blocked from promoting user to SUPER_ADMIN', 'ORG_ADMIN UPDATE role = SUPER_ADMIN', 'Error 42501', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 4: Profile Escalation Lock', 'ORG_ADMIN blocked from promoting user to SUPER_ADMIN', 'ORG_ADMIN UPDATE role = SUPER_ADMIN', 'Error 42501', err.message, err.code === '42501');
  }

  // ===========================================================================
  // SUITE 5: handle_new_auth_user() & resolve_and_link_user_profile()
  // ===========================================================================
  console.log('\n--- SUITE 5: Auth Trigger & Atomic Profile Linking Edge Cases ---');
  await resetToSuperuser();

  const uidUnconf = '55555555-5555-5555-5555-555555555555';
  const uidConf = '66666666-6666-6666-6666-666666666666';
  const uidInvited = '99999999-9999-9999-9999-999999999999';
  const uidInactive = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const uidDup = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const uidInactOrg = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

  await db.exec(`
    INSERT INTO public.user_profiles (id, user_code, email, name, role, organization_id, branch_id, is_active) VALUES
      ('usr_unconfirmed_test', '920001', 'unconfirmed@test.com', 'Unconfirmed User', 'CASHIER', '${orgAlphaId}', 'str_alpha', true),
      ('usr_confirmed_test', '920002', 'confirmed@test.com', 'Confirmed User', 'CASHIER', '${orgAlphaId}', 'str_alpha', true),
      ('usr_invited_test', '920003', 'invited@test.com', 'Invited User', 'CASHIER', '${orgAlphaId}', 'str_alpha', true),
      ('usr_inactive_test', '920004', 'inactive@test.com', 'Inactive User', 'CASHIER', '${orgAlphaId}', 'str_alpha', false),
      ('usr_dup_1', '920005', 'dup@test.com', 'Dup One', 'CASHIER', '${orgAlphaId}', 'str_alpha', true),
      ('usr_inact_org', '920007', 'inactorg@test.com', 'Inactive Org User', 'CASHIER', '${orgInactiveId}', 'str_inact', true)
    ON CONFLICT (id) DO NOTHING;
  `);

  // 5.1 Unconfirmed email -> NOT linked by trigger & RPC returns UNVERIFIED_EMAIL
  await db.exec(`INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('${uidUnconf}', 'unconfirmed@test.com', NULL);`);
  const unconfRow = await db.query(`SELECT auth_user_id FROM public.user_profiles WHERE id = 'usr_unconfirmed_test';`);
  const unconfRpc = await execAsRole('authenticated', uidUnconf, { sub: uidUnconf, role: 'authenticated' }, `SELECT public.resolve_and_link_user_profile() AS res;`);
  recordTest('Suite 5: Auth Linking', 'Unconfirmed email NOT linked by trigger & RPC returns UNVERIFIED_EMAIL', 'INSERT unconfirmed auth.users + RPC', 'NULL & UNVERIFIED_EMAIL', `${unconfRow.rows[0].auth_user_id} & ${unconfRpc.rows[0].res.status}`, unconfRow.rows[0].auth_user_id === null && unconfRpc.rows[0].res.status === 'UNVERIFIED_EMAIL');

  // 5.2 Invited pending user -> NOT linked & RPC returns INVITATION_PENDING
  await resetToSuperuser();
  await db.exec(`INSERT INTO auth.users (id, email, invited_at, email_confirmed_at) VALUES ('${uidInvited}', 'invited@test.com', now(), NULL);`);
  const invRpc = await execAsRole('authenticated', uidInvited, { sub: uidInvited, role: 'authenticated' }, `SELECT public.resolve_and_link_user_profile() AS res;`);
  recordTest('Suite 5: Auth Linking', 'Pending invitation returns INVITATION_PENDING without linking', 'INSERT invited auth.users + RPC', 'INVITATION_PENDING', invRpc.rows[0].res.status, invRpc.rows[0].res.status === 'INVITATION_PENDING');

  // 5.3 Non-superuser supabase_auth_admin confirms email on INSERT -> trigger links via _internal_auth_link_tokens
  await resetToSuperuser();
  await db.exec(`
    SET SESSION ROLE supabase_auth_admin;
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('${uidConf}', 'CONFIRMED@test.com ', now());
    RESET ROLE;
  `);
  const confRow = await db.query(`SELECT auth_user_id FROM public.user_profiles WHERE id = 'usr_confirmed_test';`);
  recordTest('Suite 5: Auth Linking', 'Non-superuser supabase_auth_admin trigger links confirmed normalized email', 'INSERT confirmed auth.users as supabase_auth_admin', uidConf, String(confRow.rows[0].auth_user_id), confRow.rows[0].auth_user_id === uidConf);

  // 5.4 Invited user accepts invite (UPDATE email_confirmed_at) -> UPDATE trigger links cleanly!
  await db.exec(`
    SET SESSION ROLE supabase_auth_admin;
    UPDATE auth.users SET email_confirmed_at = now() WHERE id = '${uidInvited}';
    RESET ROLE;
  `);
  const invAfter = await db.query(`SELECT auth_user_id FROM public.user_profiles WHERE id = 'usr_invited_test';`);
  recordTest('Suite 5: Auth Linking', 'Confirming pending user UPDATE fires trigger and links profile', 'UPDATE auth.users SET email_confirmed_at = now()', uidInvited, String(invAfter.rows[0].auth_user_id), invAfter.rows[0].auth_user_id === uidInvited);

  // 5.5a DB unique index enforces single active normalized email (rejects 'DUP@test.com ')
  try {
    await db.exec(`
      INSERT INTO public.user_profiles (id, user_code, email, name, role, organization_id, branch_id, is_active)
      VALUES ('usr_dup_2', '920006', 'DUP@test.com ', 'Dup Two', 'CASHIER', '${orgBetaId}', 'str_beta', true);
    `);
    recordTest('Suite 5: Auth Linking', 'Unique index idx_user_profiles_single_active_email blocks case/space duplicate', 'INSERT DUP@test.com active', 'Error 23505 unique_violation', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 5: Auth Linking', 'Unique index idx_user_profiles_single_active_email blocks case/space duplicate', 'INSERT DUP@test.com active', 'Error 23505 unique_violation', err.message, err.code === '23505');
  }

  // 5.5b Runtime CONFLICT_DUPLICATE_EMAIL guard also rejects duplicate active normalized emails if legacy index absent
  await db.exec(`
    BEGIN;
    DROP INDEX public.idx_user_profiles_single_active_email;
    INSERT INTO public.user_profiles (id, user_code, email, name, role, organization_id, branch_id, is_active)
    VALUES ('usr_dup_2', '920006', 'DUP@test.com ', 'Dup Two', 'CASHIER', '${orgBetaId}', 'str_beta', true);
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('${uidDup}', 'dup@test.com', now());
  `);
  const dup1Row = await db.query(`SELECT auth_user_id FROM public.user_profiles WHERE id = 'usr_dup_1';`);
  const dupRpc = await execAsRole('authenticated', uidDup, { sub: uidDup, role: 'authenticated' }, `SELECT public.resolve_and_link_user_profile() AS res;`);
  await resetToSuperuser();
  await db.exec(`ROLLBACK;`);
  recordTest('Suite 5: Auth Linking', 'Duplicate active email profiles rejected by trigger & RPC (CONFLICT_DUPLICATE_EMAIL)', 'INSERT dup auth.users + RPC (legacy no-index sim)', 'NULL & CONFLICT_DUPLICATE_EMAIL', `${dup1Row.rows[0].auth_user_id} & ${dupRpc.rows[0].res.status}`, dup1Row.rows[0].auth_user_id === null && dupRpc.rows[0].res.status === 'CONFLICT_DUPLICATE_EMAIL');

  // 5.6 Inactive profile -> NOT linked & RPC returns PROFILE_INACTIVE
  await resetToSuperuser();
  await db.exec(`INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('${uidInactive}', 'inactive@test.com', now());`);
  const inactRpc = await execAsRole('authenticated', uidInactive, { sub: uidInactive, role: 'authenticated' }, `SELECT public.resolve_and_link_user_profile() AS res;`);
  recordTest('Suite 5: Auth Linking', 'Inactive profile rejected (PROFILE_INACTIVE)', 'INSERT inactive auth.users + RPC', 'PROFILE_INACTIVE', inactRpc.rows[0].res.status, inactRpc.rows[0].res.status === 'PROFILE_INACTIVE');

  // 5.7 Inactive organization -> trigger skips linking & RPC returns ORG_INACTIVE_OR_MISSING
  await resetToSuperuser();
  await db.exec(`INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('${uidInactOrg}', 'inactorg@test.com', now());`);
  const inactOrgRow = await db.query(`SELECT auth_user_id FROM public.user_profiles WHERE id = 'usr_inact_org';`);
  const inactOrgRpc = await execAsRole('authenticated', uidInactOrg, { sub: uidInactOrg, role: 'authenticated' }, `SELECT public.resolve_and_link_user_profile() AS res;`);
  recordTest('Suite 5: Auth Linking', 'Inactive organization rejected (ORG_INACTIVE_OR_MISSING)', 'INSERT auth.users for inactive org + RPC', 'NULL & ORG_INACTIVE_OR_MISSING', `${inactOrgRow.rows[0].auth_user_id} & ${inactOrgRpc.rows[0].res.status}`, inactOrgRow.rows[0].auth_user_id === null && inactOrgRpc.rows[0].res.status === 'ORG_INACTIVE_OR_MISSING');

  // 5.8 Direct auth_user_id tampering & expired token rejected
  await resetToSuperuser();
  const cashierOtherTarget = await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `UPDATE public.user_profiles SET auth_user_id = '${uidUnconf}' WHERE id = 'usr_unconfirmed_test';`);
  recordTest('Suite 5: Auth Linking', 'Cashier updating other profile auth_user_id blocked by RLS (0 rows)', 'UPDATE other user auth_user_id as CASHIER', 'affectedRows = 0', `affectedRows = ${(cashierOtherTarget as any).affectedRows}`, (cashierOtherTarget as any).affectedRows === 0);

  try {
    await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `UPDATE public.user_profiles SET auth_user_id = '${uidUnconf}' WHERE auth_user_id = '${uidCashier}';`);
    recordTest('Suite 5: Auth Linking', 'Cashier changing own auth_user_id rejected (42501)', 'UPDATE own auth_user_id as CASHIER', 'Error 42501', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 5: Auth Linking', 'Cashier changing own auth_user_id rejected (42501)', 'UPDATE own auth_user_id as CASHIER', 'Error 42501', err.message, err.code === '42501');
  }

  try {
    await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, `UPDATE public.user_profiles SET auth_user_id = '${uidUnconf}' WHERE id = 'usr_unconfirmed_test';`);
    recordTest('Suite 5: Auth Linking', 'ORG_ADMIN direct auth_user_id update without token rejected (42501)', 'UPDATE auth_user_id directly as ORG_ADMIN', 'Error 42501', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 5: Auth Linking', 'ORG_ADMIN direct auth_user_id update without token rejected (42501)', 'UPDATE auth_user_id directly as ORG_ADMIN', 'Error 42501', err.message, err.code === '42501');
  }

  await resetToSuperuser();
  await db.exec(`
    INSERT INTO public._internal_auth_link_tokens (profile_id, auth_uid, expires_at)
    VALUES ('usr_unconfirmed_test', '${uidUnconf}', clock_timestamp() - interval '10 seconds')
    ON CONFLICT (profile_id) DO UPDATE SET expires_at = EXCLUDED.expires_at;
  `);
  try {
    await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, `UPDATE public.user_profiles SET auth_user_id = '${uidUnconf}' WHERE id = 'usr_unconfirmed_test';`);
    recordTest('Suite 5: Auth Linking', 'Expired link token rejected (42501)', 'UPDATE auth_user_id with expired token', 'Error 42501', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 5: Auth Linking', 'Expired link token rejected (42501)', 'UPDATE auth_user_id with expired token', 'Error 42501', err.message, err.code === '42501');
  }

  // 5.9 Already-linked Auth UID + email change does NOT steal another unclaimed profile & flags CONFLICT_CLAIMED
  await resetToSuperuser();
  await db.exec(`
    INSERT INTO public.user_profiles (id, user_code, email, name, role, organization_id, branch_id, is_active)
    VALUES ('usr_target_other', '920008', 'newmail@test.com', 'Other Unclaimed', 'CASHIER', '${orgAlphaId}', 'str_alpha', true)
    ON CONFLICT (id) DO NOTHING;

    SET SESSION ROLE supabase_auth_admin;
    UPDATE auth.users SET email = 'newmail@test.com' WHERE id = '${uidConf}';
    RESET ROLE;
  `);
  const otherTargetRow = await db.query(`SELECT auth_user_id FROM public.user_profiles WHERE id = 'usr_target_other';`);
  const emailChangeRpc = await execAsRole('authenticated', uidConf, { sub: uidConf, role: 'authenticated' }, `SELECT public.resolve_and_link_user_profile() AS res;`);
  recordTest(
    'Suite 5: Auth Linking',
    'Already-linked UID email change blocks relinking & flags CONFLICT_CLAIMED',
    'UPDATE auth.users SET email = newmail@test.com + RPC',
    'NULL target & CONFLICT_CLAIMED',
    `${otherTargetRow.rows[0].auth_user_id} & ${emailChangeRpc.rows[0].res.status}`,
    otherTargetRow.rows[0].auth_user_id === null && emailChangeRpc.rows[0].res.status === 'CONFLICT_CLAIMED'
  );
  // Restore email on uidConf cleanly
  await resetToSuperuser();
  await db.exec(`UPDATE auth.users SET email = 'CONFIRMED@test.com ' WHERE id = '${uidConf}';`);

  // ===========================================================================
  // SUITE 6: STORES CREATION & UPDATE RESTRICTIONS
  // ===========================================================================
  console.log('\n--- SUITE 6: Stores Creation & Update Restrictions ---');
  await resetToSuperuser();

  try {
    await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `INSERT INTO public.stores (id, organization_id, name, code, city, state, address, phone) VALUES ('str_hack_1', '${orgAlphaId}', 'Cashier Store', 'STR-H1', 'Bengaluru', 'Karnataka', 'Road', '+919876543200');`);
    recordTest('Suite 6: Stores Security', 'Cashier inserting store rejected by RLS', 'INSERT stores as CASHIER', 'Error 42501', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 6: Stores Security', 'Cashier inserting store rejected by RLS', 'INSERT stores as CASHIER', 'Error 42501', err.message, err.code === '42501' || err.message.includes('row-level security'));
  }

  try {
    await execAsRole('authenticated', uidStoreOfficer, { sub: uidStoreOfficer, role: 'authenticated' }, `INSERT INTO public.stores (id, organization_id, name, code, city, state, address, phone) VALUES ('str_hack_2', '${orgAlphaId}', 'SO Store', 'STR-H2', 'Bengaluru', 'Karnataka', 'Road', '+919876543200');`);
    recordTest('Suite 6: Stores Security', 'STORE_OFFICER inserting store rejected by RLS', 'INSERT stores as STORE_OFFICER', 'Error 42501', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 6: Stores Security', 'STORE_OFFICER inserting store rejected by RLS', 'INSERT stores as STORE_OFFICER', 'Error 42501', err.message, err.code === '42501' || err.message.includes('row-level security'));
  }

  try {
    await execAsRole('authenticated', uidManager, { sub: uidManager, role: 'authenticated' }, `INSERT INTO public.stores (id, organization_id, name, code, city, state, address, phone) VALUES ('str_alpha_2', '${orgAlphaId}', 'Alpha West Branch', 'STR-A2', 'Bengaluru', 'Karnataka', 'Road 2', '+919876543203');`);
    recordTest('Suite 6: Stores Security', 'MANAGER inserting store in own org permitted (BRANCH_MANAGE)', 'INSERT stores as MANAGER', 'Permitted', 'Permitted', true);
  } catch (err: any) {
    recordTest('Suite 6: Stores Security', 'MANAGER inserting store in own org permitted (BRANCH_MANAGE)', 'INSERT stores as MANAGER', 'Permitted', err.message, false, err.message);
  }

  try {
    await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, `INSERT INTO public.stores (id, organization_id, name, code, city, state, address, phone) VALUES ('str_beta_hack', '${orgBetaId}', 'Cross Org Store', 'STR-X1', 'Mumbai', 'Maharashtra', 'Road 3', '+919876543204');`);
    recordTest('Suite 6: Stores Security', 'ORG_ADMIN cross-org store insertion rejected', 'INSERT stores cross-org', 'Error 42501', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 6: Stores Security', 'ORG_ADMIN cross-org store insertion rejected', 'INSERT stores cross-org', 'Error 42501', err.message, err.code === '42501' || err.message.includes('row-level security'));
  }

  try {
    await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, `DELETE FROM public.stores WHERE id = 'str_alpha_2';`);
    recordTest('Suite 6: Stores Security', 'Authenticated DELETE on stores rejected (revoked)', 'DELETE FROM stores', 'Error 42501: permission denied', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 6: Stores Security', 'Authenticated DELETE on stores rejected (revoked)', 'DELETE FROM stores', 'Error 42501: permission denied', err.message, err.code === '42501' || err.message.includes('permission denied'));
  }

  // ===========================================================================
  // SUITE 7: AUDIT-LOG INTEGRITY & SERVICE-ROLE WRITES
  // ===========================================================================
  console.log('\n--- SUITE 7: Audit-Log Integrity & Service-Role Writes ---');
  await resetToSuperuser();

  try {
    await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, `INSERT INTO public.audit_logs (id, organization_id, user_id, action, entity_type, entity_id) VALUES ('aud_hack', '${orgAlphaId}', 'usr_alpha_admin', 'TAMPER', 'USER', 'usr_alpha_admin');`);
    recordTest('Suite 7: Audit Logs', 'Authenticated INSERT into audit_logs rejected', 'INSERT audit_logs as ORG_ADMIN', 'Error 42501: permission denied', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 7: Audit Logs', 'Authenticated INSERT into audit_logs rejected', 'INSERT audit_logs as ORG_ADMIN', 'Error 42501: permission denied', err.message, err.code === '42501' || err.message.includes('permission denied'));
  }

  try {
    await execAsRole('service_role', null, { role: 'service_role' }, `INSERT INTO public.audit_logs (id, organization_id, user_id, action, entity_type, entity_id) VALUES ('aud_valid_1', '${orgAlphaId}', 'usr_alpha_admin', 'AUTH_LOGIN', 'USER', 'usr_alpha_admin');`);
    recordTest('Suite 7: Audit Logs', 'service_role INSERT into audit_logs permitted', 'INSERT audit_logs as service_role', 'Permitted', 'Permitted', true);
  } catch (err: any) {
    recordTest('Suite 7: Audit Logs', 'service_role INSERT into audit_logs permitted', 'INSERT audit_logs as service_role', 'Permitted', err.message, false, err.message);
  }

  const mgrAudit = await execAsRole('authenticated', uidManager, { sub: uidManager, role: 'authenticated' }, `SELECT id FROM public.audit_logs WHERE organization_id = '${orgAlphaId}';`);
  recordTest('Suite 7: Audit Logs', 'MANAGER reading own org audit_logs permitted', 'SELECT audit_logs as MANAGER', '1 row', `${mgrAudit.rows.length} rows`, mgrAudit.rows.length === 1);

  const cashierAudit = await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `SELECT id FROM public.audit_logs;`);
  recordTest('Suite 7: Audit Logs', 'CASHIER denied reading audit_logs (0 rows)', 'SELECT audit_logs as CASHIER', '0 rows', `${cashierAudit.rows.length} rows`, cashierAudit.rows.length === 0);

  // ===========================================================================
  // SUITE 8: ATOMIC CHECKOUT & REFUND RPC SECURITY
  // ===========================================================================
  console.log('\n--- SUITE 8: Atomic Checkout & Refund RPCs ---');
  await resetToSuperuser();

  try {
    const saleRes = await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `
      SELECT public.process_sale_atomic(
        '{"id":"sale_test_1","receiptNumber":"REC-001","branchId":"str_alpha","grandTotal":236}'::jsonb,
        '[{"productId":"prod_alpha_1","quantity":2,"discount":0}]'::jsonb,
        '[{"id":"pay_test_1","method":"CASH","amount":236,"status":"VERIFIED"}]'::jsonb
      ) AS res;
    `);
    const ok = saleRes.rows[0].res.status === 'SUCCESS';
    recordTest('Suite 8: Atomic RPCs', 'CASHIER checkout via process_sale_atomic succeeds with server pricing', 'process_sale_atomic(...)', 'status=SUCCESS', JSON.stringify(saleRes.rows[0].res), ok);
  } catch (err: any) {
    recordTest('Suite 8: Atomic RPCs', 'CASHIER checkout via process_sale_atomic succeeds with server pricing', 'process_sale_atomic(...)', 'status=SUCCESS', err.message, false, err.message);
  }

  try {
    await execAsRole('authenticated', uidStoreOfficer, { sub: uidStoreOfficer, role: 'authenticated' }, `
      SELECT public.process_sale_atomic(
        '{"id":"sale_test_hack","receiptNumber":"REC-002","branchId":"str_alpha","grandTotal":118}'::jsonb,
        '[{"productId":"prod_alpha_1","quantity":1,"discount":0}]'::jsonb,
        '[{"id":"pay_test_2","method":"CASH","amount":118,"status":"VERIFIED"}]'::jsonb
      );
    `);
    recordTest('Suite 8: Atomic RPCs', 'STORE_OFFICER blocked from process_sale_atomic', 'process_sale_atomic as STORE_OFFICER', 'Error 42501', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 8: Atomic RPCs', 'STORE_OFFICER blocked from process_sale_atomic', 'process_sale_atomic as STORE_OFFICER', 'Error 42501', err.message, err.code === '42501');
  }

  try {
    await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `
      SELECT public.process_refund_atomic('{"id":"ref_hack_1","saleId":"sale_test_1","refundAmount":100}'::jsonb);
    `);
    recordTest('Suite 8: Atomic RPCs', 'CASHIER blocked from approving refund via process_refund_atomic', 'process_refund_atomic as CASHIER', 'Error 42501', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 8: Atomic RPCs', 'CASHIER blocked from approving refund via process_refund_atomic', 'process_refund_atomic as CASHIER', 'Error 42501', err.message, err.code === '42501');
  }

  try {
    const refRes = await execAsRole('authenticated', uidManager, { sub: uidManager, role: 'authenticated' }, `
      SELECT public.process_refund_atomic('{"id":"ref_mgr_1","saleId":"sale_test_1","refundAmount":118,"items":[{"productId":"prod_alpha_1","quantity":1,"restockInventory":true}]}'::jsonb) AS res;
    `);
    await resetToSuperuser();
    const prodStock = await db.query(`SELECT current_stock FROM public.products WHERE id = 'prod_alpha_1';`);
    const stockOk = Number(prodStock.rows[0].current_stock) === 19;
    recordTest('Suite 8: Atomic RPCs', 'MANAGER refund via process_refund_atomic succeeds & restocks stock (20->18->19)', 'process_refund_atomic as MANAGER', 'status=SUCCESS & current_stock=19', `${JSON.stringify(refRes.rows[0].res)} stock=${prodStock.rows[0].current_stock}`, refRes.rows[0].res.status === 'SUCCESS' && stockOk);
  } catch (err: any) {
    recordTest('Suite 8: Atomic RPCs', 'MANAGER refund via process_refund_atomic succeeds & restocks stock (20->18->19)', 'process_refund_atomic as MANAGER', 'status=SUCCESS & current_stock=19', err.message, false, err.message);
  }

  // ===========================================================================
  // SUMMARY
  // ===========================================================================
  const total = results.length;
  const passedCount = results.filter(r => r.passed).length;
  const failedCount = total - passedCount;

  console.log('\n======================================================================');
  console.log(`SUMMARY: ${passedCount}/${total} Real PostgreSQL Integration Tests PASSED (${failedCount} failed)`);
  console.log('======================================================================\n');

  fs.writeFileSync('scripts/integration_test_results.json', JSON.stringify({ total, passedCount, failedCount, results }, null, 2));

  if (failedCount > 0) {
    process.exit(1);
  }
}

runRealPostgreSqlIntegrationTests().catch(err => {
  console.error('Fatal execution error:', err);
  process.exit(1);
});
