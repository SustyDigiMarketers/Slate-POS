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
  // SUITE 9: ATOMIC SALE -> GENERAL LEDGER & REPORTING INTEGRITY
  // ===========================================================================
  console.log('\n--- SUITE 9: Atomic Sale -> General Ledger & Reporting Integrity ---');
  await resetToSuperuser();

  try {
    const jeRes = await db.query(
      `SELECT id, organization_id, status, total_debit, total_credit, source_type, source_id
       FROM public.journal_entries
       WHERE organization_id = '${orgAlphaId}' AND source_type = 'SALES_INVOICE' AND source_id = 'sale_test_1';`
    );
    const prRes = await db.query(
      `SELECT journal_entry_id FROM public.accounting_posting_records
       WHERE organization_id = '${orgAlphaId}' AND source_type = 'SALES_INVOICE' AND source_id = 'sale_test_1';`
    );
    const linesRes = await db.query(
      `SELECT coa.code, jl.debit, jl.credit
       FROM public.journal_entry_lines jl
       JOIN public.chart_of_accounts coa ON coa.id = jl.account_id
       WHERE jl.journal_entry_id = $1
       ORDER BY coa.code;`,
      [jeRes.rows[0]?.id]
    );
    const glCountRes = await db.query(
      `SELECT COUNT(*)::int AS cnt FROM public.general_ledger WHERE journal_entry_id = $1;`,
      [jeRes.rows[0]?.id]
    );
    const cashCoaRes = await db.query(
      `SELECT current_balance FROM public.chart_of_accounts WHERE organization_id = '${orgAlphaId}' AND code = '1010';`
    );

    const je = jeRes.rows[0];
    const lineByCode = new Map(linesRes.rows.map((r: any) => [r.code, { debit: Number(r.debit), credit: Number(r.credit) }]));
    const glBalancedAndAccurate =
      Boolean(je) &&
      je.status === 'POSTED' &&
      Number(je.total_debit) === 236 &&
      Number(je.total_credit) === 236 &&
      prRes.rows.length === 1 &&
      prRes.rows[0].journal_entry_id === je.id &&
      glCountRes.rows[0].cnt === linesRes.rows.length &&
      lineByCode.get('1010')?.debit === 236 &&
      lineByCode.get('4000')?.credit === 200 &&
      lineByCode.get('2110')?.credit === 18 &&
      lineByCode.get('2120')?.credit === 18 &&
      Number(cashCoaRes.rows[0].current_balance) === 236;

    recordTest(
      'Suite 9: Atomic Sale-GL',
      'CASHIER process_sale_atomic atomically posts balanced GL, lines, posting record & COA balances for sale_test_1',
      'SELECT journal_entries, journal_entry_lines, general_ledger, accounting_posting_records for sale_test_1',
      'POSTED balanced Dr=236/Cr=236, Cash 1010=+236, Rev 4000=200, CGST 2110=18, SGST 2120=18',
      JSON.stringify({ je, lines: linesRes.rows, glCount: glCountRes.rows[0].cnt, cashBal: cashCoaRes.rows[0]?.current_balance }),
      glBalancedAndAccurate
    );
  } catch (err: any) {
    recordTest('Suite 9: Atomic Sale-GL', 'CASHIER process_sale_atomic atomically posts balanced GL', 'Check sale_test_1 GL', 'POSTED balanced GL', err.message, false, err.message);
  }

  try {
    const replayRes = await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `
      SELECT public.process_sale_atomic(
        '{"id":"sale_test_1","invoiceNumber":"INV-001","receiptNumber":"REC-001","branchId":"str_alpha","grandTotal":236,"subtotal":200,"taxTotal":36,"cgstTotal":18,"sgstTotal":18}'::jsonb,
        '[{"productId":"prod_alpha_1","quantity":2,"discount":0}]'::jsonb,
        '[{"id":"pay_test_1","method":"CASH","amount":236,"status":"VERIFIED"}]'::jsonb
      ) AS res;
    `);
    await resetToSuperuser();
    const countRes = await db.query(
      `SELECT COUNT(*)::int AS cnt FROM public.journal_entries WHERE organization_id = '${orgAlphaId}' AND source_type = 'SALES_INVOICE' AND source_id = 'sale_test_1';`
    );
    const r = replayRes.rows[0].res;
    const idempotentOk =
      r.status === 'ALREADY_EXISTS' &&
      r.sale_id === 'sale_test_1' &&
      r.gl_posted === true &&
      Boolean(r.journal_entry_id) &&
      countRes.rows[0].cnt === 1;
    recordTest(
      'Suite 9: Atomic Sale-GL',
      'Idempotent replay returns ALREADY_EXISTS + gl_posted=true with zero duplicate journals',
      'Re-run process_sale_atomic for sale_test_1',
      'status=ALREADY_EXISTS, gl_posted=true, journal count=1',
      `${JSON.stringify(r)} cnt=${countRes.rows[0].cnt}`,
      idempotentOk
    );
  } catch (err: any) {
    recordTest('Suite 9: Atomic Sale-GL', 'Idempotent replay', 'Re-run process_sale_atomic', 'ALREADY_EXISTS + gl_posted=true', err.message, false, err.message);
  }

  try {
    await resetToSuperuser();
    await db.exec(`
      INSERT INTO public.products (id, organization_id, name, selling_price, cost_price, current_stock, sku, barcode, hsn, gst_rate, item_type, track_inventory)
      VALUES ('prod_alpha_cogs', '${orgAlphaId}', 'Alpha Physical COGS Item', 250.00, 120.00, 10, 'SKU-COGS-01', 'BAR-COGS-01', '8471', 18, 'PRODUCT', true)
      ON CONFLICT (id) DO NOTHING;
    `);

    const cogsSaleRes = await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `
      SELECT public.process_sale_atomic(
        '{"id":"sale_test_cogs_1","invoiceNumber":"INV-COGS-1","receiptNumber":"REC-COGS-1","branchId":"str_alpha","grandTotal":590,"subtotal":500,"taxTotal":90,"cgstTotal":45,"sgstTotal":45}'::jsonb,
        '[{"productId":"prod_alpha_cogs","quantity":2,"discount":0}]'::jsonb,
        '[{"id":"pay_cogs_1","method":"CASH","amount":400,"changeReturned":100,"status":"VERIFIED"},{"id":"pay_cogs_credit","method":"CREDIT","amount":290,"status":"PENDING"}]'::jsonb
      ) AS res;
    `);
    await resetToSuperuser();
    const resObj = cogsSaleRes.rows[0].res;
    const cogsJe = await db.query(
      `SELECT id, total_debit, total_credit FROM public.journal_entries WHERE id = $1;`,
      [resObj.journal_entry_id]
    );
    const cogsLines = await db.query(
      `SELECT coa.code, jl.debit, jl.credit
       FROM public.journal_entry_lines jl
       JOIN public.chart_of_accounts coa ON coa.id = jl.account_id
       WHERE jl.journal_entry_id = $1;`,
      [resObj.journal_entry_id]
    );
    const byCode = new Map(cogsLines.rows.map((row: any) => [row.code, { d: Number(row.debit), c: Number(row.credit) }]));
    const okCogs =
      resObj.status === 'SUCCESS' &&
      resObj.gl_posted === true &&
      Number(cogsJe.rows[0].total_debit) === 830 &&
      Number(cogsJe.rows[0].total_credit) === 830 &&
      byCode.get('1010')?.d === 400 &&
      byCode.get('1100')?.d === 190 &&
      byCode.get('4000')?.c === 500 &&
      byCode.get('2110')?.c === 45 &&
      byCode.get('2120')?.c === 45 &&
      byCode.get('5000')?.d === 240 &&
      byCode.get('1200')?.c === 240;

    recordTest(
      'Suite 9: Atomic Sale-GL',
      'Physical item sale posts Cash (400), AR (190, skipping CREDIT as cash), GST, COGS & Inventory atomically',
      'process_sale_atomic(sale_test_cogs_1)',
      'total_debit=830, 1010=400, 1100=190, 4000=500, 2110=45, 2120=45, 5000=240, 1200=240',
      JSON.stringify({ resObj, je: cogsJe.rows[0], lines: cogsLines.rows }),
      okCogs
    );

    const changeSaleRes = await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `
      SELECT public.process_sale_atomic(
        '{"id":"sale_test_change_1","invoiceNumber":"INV-CHG-1","receiptNumber":"REC-CHG-1","branchId":"str_alpha","grandTotal":590,"subtotal":500,"taxTotal":90,"cgstTotal":45,"sgstTotal":45}'::jsonb,
        '[{"productId":"prod_alpha_cogs","quantity":2,"discount":0}]'::jsonb,
        '[{"id":"pay_chg_1","method":"CASH","amount":700,"status":"VERIFIED"}]'::jsonb
      ) AS res;
    `);
    await resetToSuperuser();
    const chgObj = changeSaleRes.rows[0].res;
    const chgLines = await db.query(
      `SELECT coa.code, jl.debit, jl.credit
       FROM public.journal_entry_lines jl
       JOIN public.chart_of_accounts coa ON coa.id = jl.account_id
       WHERE jl.journal_entry_id = $1;`,
      [chgObj.journal_entry_id]
    );
    const chgByCode = new Map(chgLines.rows.map((row: any) => [row.code, { d: Number(row.debit), c: Number(row.credit) }]));
    recordTest(
      'Suite 9: Atomic Sale-GL',
      'Over-tendered CASH sale posts net Cash (590 after 110 change_returned) to GL without AR',
      'process_sale_atomic(sale_test_change_1)',
      'change_returned=110, 1010=590, no 1100 AR line',
      JSON.stringify({ chgObj, lines: chgLines.rows }),
      chgObj.status === 'SUCCESS' &&
        chgObj.gl_posted === true &&
        Number(chgObj.change_returned) === 110 &&
        chgByCode.get('1010')?.d === 590 &&
        !chgByCode.has('1100')
    );
  } catch (err: any) {
    recordTest('Suite 9: Atomic Sale-GL', 'COGS + changeReturned + AR sale posting', 'process_sale_atomic(sale_test_cogs_1)', 'Balanced 830 GL', err.message, false, err.message);
  }

  try {
    await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `
      SELECT * FROM public.find_sales_missing_gl_postings('${orgAlphaId}');
    `);
    recordTest('Suite 9: Atomic Sale-GL', 'CASHIER blocked from find_sales_missing_gl_postings diagnostics RPC', 'find_sales_missing_gl_postings as CASHIER', 'Error 42501', 'Allowed', false);
  } catch (err: any) {
    recordTest('Suite 9: Atomic Sale-GL', 'CASHIER blocked from find_sales_missing_gl_postings diagnostics RPC', 'find_sales_missing_gl_postings as CASHIER', 'Error 42501', err.message, err.code === '42501');
  }

  try {
    await resetToSuperuser();
    await db.exec(`
      INSERT INTO public.sales (id, idempotency_key, organization_id, branch_id, cashier_id, cashier_name, terminal_code, customer_name, invoice_number, receipt_number, subtotal, cgst, sgst, total_tax, grand_total, amount_paid, payment_status)
      VALUES ('sale_orphan_diag', 'idemp_sale_orphan_diag', '${orgAlphaId}', 'str_alpha', 'usr_alpha_cashier', 'Alpha Cashier', 'TERM-01', 'Walk-in Customer', 'INV-ORPHAN', 'REC-ORPHAN', 100, 9, 9, 18, 118, 118, 'PAID')
      ON CONFLICT (id) DO NOTHING;
    `);
    const diagRes = await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, `
      SELECT sale_id FROM public.find_sales_missing_gl_postings('${orgAlphaId}');
    `);
    const detected = diagRes.rows.map((r: any) => r.sale_id);
    const diagOk =
      detected.includes('sale_orphan_diag') &&
      !detected.includes('sale_test_1') &&
      !detected.includes('sale_test_cogs_1');
    recordTest(
      'Suite 9: Atomic Sale-GL',
      'ORG_ADMIN find_sales_missing_gl_postings detects orphan sales while atomic sales are clean',
      'SELECT sale_id FROM find_sales_missing_gl_postings',
      'Contains sale_orphan_diag only',
      JSON.stringify(detected),
      diagOk
    );
  } catch (err: any) {
    recordTest(
      'Suite 9: Atomic Sale-GL',
      'ORG_ADMIN find_sales_missing_gl_postings diagnostics',
      'find_sales_missing_gl_postings',
      'Contains sale_orphan_diag',
      err.message,
      false,
      err.message
    );
  }

  // ===========================================================================
  // SUITE 10: COMPLETE DEC 17 ROLLBACK & FORWARD RECOVERY VERIFICATION
  // ===========================================================================
  console.log('\n--- SUITE 10: Complete Dec 17 Rollback & Forward Recovery ---');

  try {
    await resetToSuperuser();
    const rollbackSql = fs.readFileSync(
      path.resolve('supabase/rollbacks/20261217000000_atomic_sale_gl_and_reporting_integrity.down.sql'),
      'utf8'
    );
    await db.exec(rollbackSql);

    const fnStateRes = await db.query(`
      SELECT
        to_regprocedure('public._post_sale_gl_internal(text,text,text,text)') IS NULL AS helper_dropped,
        to_regprocedure('public.find_sales_missing_gl_postings(text)') IS NULL AS diag_dropped,
        to_regprocedure('public.process_sale_atomic(jsonb,jsonb,jsonb)') IS NOT NULL AS sale_rpc_exists,
        to_regprocedure('public.post_journal_entry_atomic(text,text)') IS NOT NULL AS je_rpc_exists,
        pg_get_functiondef(to_regprocedure('public.process_sale_atomic(jsonb,jsonb,jsonb)')) NOT LIKE '%_post_sale_gl_internal%' AS sale_rpc_restored,
        pg_get_functiondef(to_regprocedure('public.post_journal_entry_atomic(text,text)')) NOT LIKE '%accounting_posting_records%' AS je_rpc_restored,
        has_function_privilege('anon', 'public.process_sale_atomic(jsonb,jsonb,jsonb)', 'EXECUTE') AS anon_sale_exec,
        has_function_privilege('authenticated', 'public.process_sale_atomic(jsonb,jsonb,jsonb)', 'EXECUTE') AS auth_sale_exec,
        has_function_privilege('anon', 'public.post_journal_entry_atomic(text,text)', 'EXECUTE') AS anon_je_exec,
        has_function_privilege('authenticated', 'public.post_journal_entry_atomic(text,text)', 'EXECUTE') AS auth_je_exec;
    `);
    const st = fnStateRes.rows[0];
    const rollbackMetaOk =
      st.helper_dropped === true &&
      st.diag_dropped === true &&
      st.sale_rpc_exists === true &&
      st.je_rpc_exists === true &&
      st.sale_rpc_restored === true &&
      st.je_rpc_restored === true &&
      st.anon_sale_exec === false &&
      st.auth_sale_exec === true &&
      st.anon_je_exec === false &&
      st.auth_je_exec === true;

    recordTest(
      'Suite 10: Rollback & Recovery',
      'Dec 17 down.sql drops new helpers AND restores exact pre-Dec-17 process_sale_atomic & post_journal_entry_atomic with least-privilege ACLs',
      'Execute 20261217000000.down.sql & inspect pg_proc/ACLs',
      'Helpers dropped, prior RPC bodies restored, anon=false, authenticated=true',
      JSON.stringify(st),
      rollbackMetaOk
    );

    const rbSaleRes = await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `
      SELECT public.process_sale_atomic(
        '{"id":"sale_rolled_back_test","invoiceNumber":"INV-RB-1","receiptNumber":"REC-RB-1","branchId":"str_alpha","grandTotal":118,"subtotal":100,"taxTotal":18,"cgstTotal":9,"sgstTotal":9}'::jsonb,
        '[{"productId":"prod_alpha_1","quantity":1,"discount":0}]'::jsonb,
        '[{"id":"pay_rb_1","method":"CASH","amount":118,"status":"VERIFIED"}]'::jsonb
      ) AS res;
    `);
    await resetToSuperuser();
    const rbPayload = rbSaleRes.rows[0].res;
    const preservedRes = await db.query(`
      SELECT
        (SELECT COUNT(*)::int FROM public.sales WHERE id IN ('sale_test_1', 'sale_test_cogs_1')) AS prior_sales,
        (SELECT COUNT(*)::int FROM public.journal_entries WHERE source_id IN ('sale_test_1', 'sale_test_cogs_1') AND status = 'POSTED') AS prior_journals;
    `);
    const rbBehaviorOk =
      rbPayload.status === 'SUCCESS' &&
      rbPayload.sale_id === 'sale_rolled_back_test' &&
      rbPayload.gl_posted === undefined &&
      rbPayload.journal_entry_id === undefined &&
      preservedRes.rows[0].prior_sales === 2 &&
      preservedRes.rows[0].prior_journals === 2;

    recordTest(
      'Suite 10: Rollback & Recovery',
      'Rolled-back process_sale_atomic executes pre-Dec-17 behavior cleanly while preserving prior committed sales & GL rows',
      'process_sale_atomic(sale_rolled_back_test)',
      'status=SUCCESS, gl_posted=undefined, prior_sales=2, prior_journals=2',
      JSON.stringify({ rbPayload, preserved: preservedRes.rows[0] }),
      rbBehaviorOk
    );

    // Forward recovery: re-apply Dec 17 migration idempotently
    const forwardSql = fs.readFileSync(
      path.resolve('supabase/migrations/20261217000000_atomic_sale_gl_and_reporting_integrity.sql'),
      'utf8'
    );
    await db.exec(forwardSql);

    const diagAfterForward = await execAsRole('authenticated', uidAlphaAdmin, { sub: uidAlphaAdmin, role: 'authenticated' }, `
      SELECT sale_id FROM public.find_sales_missing_gl_postings('${orgAlphaId}');
    `);
    const diagIds = diagAfterForward.rows.map((r: any) => r.sale_id);

    const fwdSaleRes = await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `
      SELECT public.process_sale_atomic(
        '{"id":"sale_forward_recovered_1","invoiceNumber":"INV-FWD-1","receiptNumber":"REC-FWD-1","branchId":"str_alpha","grandTotal":118,"subtotal":100,"taxTotal":18,"cgstTotal":9,"sgstTotal":9}'::jsonb,
        '[{"productId":"prod_alpha_1","quantity":1,"discount":0}]'::jsonb,
        '[{"id":"pay_fwd_1","method":"CASH","amount":118,"status":"VERIFIED"}]'::jsonb
      ) AS res;
    `);
    await resetToSuperuser();
    const fwdPayload = fwdSaleRes.rows[0].res;

    recordTest(
      'Suite 10: Rollback & Recovery',
      'Forward recovery re-applies 20261217000000 idempotently, flags interim rolled-back sale, and restores atomic GL posting',
      'Re-apply 20261217000000.sql -> diagnostics -> process_sale_atomic(sale_forward_recovered_1)',
      'diagIds includes sale_rolled_back_test & gl_posted=true with journal_entry_id',
      JSON.stringify({ diagIds, fwdPayload }),
      diagIds.includes('sale_rolled_back_test') &&
        fwdPayload.status === 'SUCCESS' &&
        fwdPayload.gl_posted === true &&
        typeof fwdPayload.journal_entry_id === 'string' &&
        fwdPayload.journal_entry_id.length > 0
    );
  } catch (err: any) {
    await resetToSuperuser();
    recordTest(
      'Suite 10: Rollback & Recovery',
      'Complete Dec 17 rollback and forward recovery',
      'Rollback -> verify pre-Dec-17 RPC -> Forward recover',
      'All rollback and forward recovery checks pass',
      err.message,
      false,
      err.message
    );
  }

  // ===========================================================================
  // SUITE 11: Organization Projections & Process-Sale Product Diagnostics (20261218000000)
  // ===========================================================================
  try {
    await resetToSuperuser();
    // Ensure 20261218000000 is active after Suite 10's forward-recovery of 20261217000000
    const mig20261218Sql = fs.readFileSync(
      path.resolve('supabase/migrations/20261218000000_process_sale_product_diagnostics.sql'),
      'utf8'
    );
    await db.exec(mig20261218Sql);

    // 1. Validate SELECT_COLUMNS.organizations* execute cleanly on real public.organizations with 0 42703 errors
    const { SELECT_COLUMNS } = await import('../src/lib/supabase/columns');
    const projChecks = [
      SELECT_COLUMNS.organizations,
      SELECT_COLUMNS.organizationsLegacy,
      SELECT_COLUMNS.organizationsMinimal,
      SELECT_COLUMNS.organizationsBase,
    ];
    let allProjValid = true;
    for (const cols of projChecks) {
      const qRes = await db.query(`SELECT ${cols} FROM public.organizations WHERE id = $1`, [orgAlphaId]);
      if (!qRes.rows || qRes.rows.length !== 1) allProjValid = false;
    }
    recordTest(
      'Suite 11: Org Schema & Sale Product Diagnostics',
      'All organizations SELECT_COLUMNS projections query real PostgreSQL organizations table without 42703 errors',
      'SELECT <organizations projections> FROM public.organizations',
      'All 4 projections succeed and return 1 row',
      allProjValid ? 'All 4 projections valid' : 'Projection mismatch',
      allProjValid
    );

    // Seed inactive + soft-deleted products inside orgAlpha for diagnostic verification
    await db.exec(`
      INSERT INTO public.products (id, organization_id, branch_id, sku, barcode, hsn, name, cost_price, selling_price, gst_rate, current_stock, is_active, deleted_at)
      VALUES
        ('prod_inactive_18', '${orgAlphaId}', 'str_alpha', 'INACT-18', 'INACT-18', '8517', 'Inactive Test Item', 10, 20, 18, 5, FALSE, NULL),
        ('prod_soft_del_18', '${orgAlphaId}', 'str_alpha', 'DEL-18', 'DEL-18', '8517', 'Deleted Test Item', 10, 20, 18, 5, TRUE, NOW())
      ON CONFLICT (id) DO NOTHING;
    `);

    const captureSaleErr = async (prodId: string, saleSuffix: string) => {
      try {
        await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `
          SELECT public.process_sale_atomic(
            '{"id":"sale_diag_${saleSuffix}","invoiceNumber":"INV-D-${saleSuffix}","receiptNumber":"RCP-D-${saleSuffix}","branchId":"str_alpha","grandTotal":23.6,"subtotal":20,"taxTotal":3.6}'::jsonb,
            '[{"productId":"${prodId}","quantity":1,"discount":0}]'::jsonb,
            '[{"id":"pay_d_${saleSuffix}","method":"CASH","amount":23.6,"status":"VERIFIED"}]'::jsonb
          );
        `);
        await resetToSuperuser();
        return null;
      } catch (err: any) {
        await resetToSuperuser();
        return String(err?.message || err);
      }
    };

    const missingErr = await captureSaleErr('prod_nonexistent_18', 'miss');
    const crossOrgErr = await captureSaleErr('prod_beta_1', 'xorg');
    const deletedErr = await captureSaleErr('prod_soft_del_18', 'del');
    const inactiveErr = await captureSaleErr('prod_inactive_18', 'inact');

    const crossOrgSafe =
      Boolean(crossOrgErr) &&
      crossOrgErr!.includes('belongs to another organization') &&
      !crossOrgErr!.includes('Beta') &&
      !crossOrgErr!.includes('BETA-1');

    const diagPass =
      Boolean(missingErr?.includes('does not exist')) &&
      crossOrgSafe &&
      Boolean(deletedErr?.includes('has been soft-deleted')) &&
      Boolean(inactiveErr?.includes('is inactive'));

    recordTest(
      'Suite 11: Org Schema & Sale Product Diagnostics',
      'process_sale_atomic distinguishes missing, foreign-org (non-leaking), soft-deleted, and inactive products accurately',
      'process_sale_atomic on nonexistent / cross-org / soft-deleted / inactive products',
      'Distinct accurate diagnostic messages and zero cross-org attribute leakage',
      JSON.stringify({ missingErr, crossOrgErr, deletedErr, inactiveErr }),
      diagPass
    );

    // Rollback & Forward Recovery test for 20261218000000
    const down18Sql = fs.readFileSync(
      path.resolve('supabase/rollbacks/20261218000000_process_sale_product_diagnostics.down.sql'),
      'utf8'
    );
    await db.exec(down18Sql);
    const rbCheck = await db.query(`
      SELECT
        pg_get_functiondef(to_regprocedure('public.process_sale_atomic(jsonb,jsonb,jsonb)')) NOT LIKE '%v_product_diag%' AS restored_pre_18,
        has_function_privilege('anon', 'public.process_sale_atomic(jsonb,jsonb,jsonb)', 'EXECUTE') AS anon_exec,
        has_function_privilege('authenticated', 'public.process_sale_atomic(jsonb,jsonb,jsonb)', 'EXECUTE') AS auth_exec;
    `);
    await db.exec(mig20261218Sql);
    const fwd18Check = await db.query(`
      SELECT
        pg_get_functiondef(to_regprocedure('public.process_sale_atomic(jsonb,jsonb,jsonb)')) LIKE '%v_product_diag%' AS recovered_18;
    `);

    const rb18Ok =
      rbCheck.rows[0].restored_pre_18 === true &&
      rbCheck.rows[0].anon_exec === false &&
      rbCheck.rows[0].auth_exec === true &&
      fwd18Check.rows[0].recovered_18 === true;

    recordTest(
      'Suite 11: Org Schema & Sale Product Diagnostics',
      '20261218000000.down.sql restores pre-20261218000000 process_sale_atomic with least-privilege ACLs and re-applies cleanly',
      'Execute 20261218000000.down.sql -> inspect pg_proc/ACLs -> re-apply 20261218000000.sql',
      'restored_pre_18=true, anon_exec=false, auth_exec=true, recovered_18=true',
      JSON.stringify({ rollback: rbCheck.rows[0], forward: fwd18Check.rows[0] }),
      rb18Ok
    );
  } catch (err: any) {
    await resetToSuperuser();
    recordTest(
      'Suite 11: Org Schema & Sale Product Diagnostics',
      'Suite 11 PostgreSQL integration verification',
      'Execute Suite 11',
      'All Suite 11 checks pass',
      err.message,
      false,
      err.message
    );
  }

  // ===========================================================================
  // SUITE 12: Production Incident (org_apex_01) Diagnostic Queries & Repair SQL
  // ===========================================================================
  try {
    await resetToSuperuser();

    // Ensure 20261217000000 & 20261218000000 are active
    await db.exec(`
      INSERT INTO public.sales (
        id, idempotency_key, invoice_number, receipt_number, organization_id, branch_id,
        cashier_id, cashier_name, terminal_code, customer_name, subtotal, total_discount, cgst, sgst, igst,
        total_tax, rounding_adjustment, grand_total, amount_paid, change_returned,
        payment_status, primary_payment_method, sync_status, is_offline_created, created_at
      ) VALUES
        ('sale_inc_0455', 'idem_inc_0455', 'INV-26-0455', 'BLR-2026-0455', '${orgAlphaId}', 'str_alpha', 'usr_alpha_cashier', 'Alpha Cashier', 'TERM-01', 'Client A', 1500.00, 0.00, 0.00, 0.00, 0.00, 0.00, 0.00, 1500.00, 1500.00, 0.00, 'PAID', 'UPI', 'SYNCED', FALSE, '2026-12-18T05:00:00Z'),
        ('sale_inc_0454_1', 'idem_inc_0454_1', 'INV-26-0454', 'BLR-2026-0454A', '${orgAlphaId}', 'str_alpha', 'usr_alpha_cashier', 'Alpha Cashier', 'TERM-01', 'Client B', 168000.00, 0.00, 15120.00, 15120.00, 0.00, 30240.00, 0.00, 198240.00, 198240.00, 0.00, 'PAID', 'UPI', 'SYNCED', FALSE, '2026-12-18T05:05:00Z'),
        ('sale_inc_0454_2', 'idem_inc_0454_2', 'INV-26-0454', 'BLR-2026-0454B', '${orgAlphaId}', 'str_alpha', 'usr_alpha_cashier', 'Alpha Cashier', 'TERM-01', 'Client C', 3000.00, 0.00, 270.00, 270.00, 0.00, 540.00, 0.00, 3540.00, 3540.00, 0.00, 'PAID', 'CASH', 'SYNCED', FALSE, '2026-12-18T05:10:00Z'),
        ('sale_inc_0454_3', 'idem_inc_0454_3', 'INV-26-0454', 'BLR-2026-0454C', '${orgAlphaId}', 'str_alpha', 'usr_alpha_cashier', 'Alpha Cashier', 'TERM-01', 'Client C', 3000.00, 0.00, 270.00, 270.00, 0.00, 540.00, 0.00, 3540.00, 3540.00, 0.00, 'PAID', 'UPI', 'SYNCED', FALSE, '2026-12-18T05:12:00Z'),
        ('sale_inc_unbal', 'idem_inc_unbal', 'INV-26-0459', 'BLR-2026-0459', '${orgAlphaId}', 'str_alpha', 'usr_alpha_cashier', 'Alpha Cashier', 'TERM-01', 'Client D', 1000.00, 0.00, 0.00, 0.00, 0.00, 0.00, 0.00, 1000.00, 1500.00, 0.00, 'PAID', 'UPI', 'SYNCED', FALSE, '2026-12-18T06:00:00Z'),
        ('sale_inc_beta', 'idem_inc_beta', 'INV-26-BETA', 'BLR-2026-BETA', '${orgBetaId}', 'str_beta', 'usr_alpha_cashier', 'Beta Cashier', 'TERM-01', 'Beta Client', 500.00, 0.00, 0.00, 0.00, 0.00, 0.00, 0.00, 500.00, 500.00, 0.00, 'PAID', 'CASH', 'SYNCED', FALSE, '2026-12-18T06:00:00Z')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.payments (id, sale_id, method, amount, gateway_status) VALUES
        ('pay_inc_0455', 'sale_inc_0455', 'UPI', 1500.00, 'VERIFIED'),
        ('pay_inc_0454_1', 'sale_inc_0454_1', 'UPI', 198240.00, 'VERIFIED'),
        ('pay_inc_0454_2', 'sale_inc_0454_2', 'CASH', 3540.00, 'VERIFIED'),
        ('pay_inc_0454_3', 'sale_inc_0454_3', 'UPI', 3540.00, 'VERIFIED'),
        ('pay_inc_unbal', 'sale_inc_unbal', 'UPI', 1500.00, 'VERIFIED'),
        ('pay_inc_beta', 'sale_inc_beta', 'CASH', 500.00, 'VERIFIED')
      ON CONFLICT (id) DO NOTHING;
    `);

    // 1. Verify find_sales_missing_gl_postings detects the exact 4 affected sales (+ unbal)
    const missingBefore = await db.query(
      `SELECT sale_id FROM public.find_sales_missing_gl_postings($1) ORDER BY sale_id`,
      [orgAlphaId]
    );
    const missingBeforeIds = missingBefore.rows.map((r: any) => r.sale_id);
    const detectsAllFour =
      missingBeforeIds.includes('sale_inc_0455') &&
      missingBeforeIds.includes('sale_inc_0454_1') &&
      missingBeforeIds.includes('sale_inc_0454_2') &&
      missingBeforeIds.includes('sale_inc_0454_3');
    recordTest(
      'Suite 12: Incident GL Diagnostics & Repair SQL',
      'find_sales_missing_gl_postings returns all 4 affected colliding/non-colliding sales',
      'SELECT sale_id FROM find_sales_missing_gl_postings(orgAlphaId)',
      'All 4 exact sale IDs returned',
      JSON.stringify(missingBeforeIds),
      detectsAllFour
    );

    // 2. Execute raw diagnostic script queries B-G (skip Supabase-hosted schema_migrations table)
    const rawDiagSql = fs.readFileSync(path.resolve('supabase/scripts/diagnose_org_apex_01_gl_incident.sql'), 'utf8');
    const diagNoSchemaMig = rawDiagSql
      .replace(/SELECT[\s\S]*?FROM supabase_migrations\.schema_migrations[\s\S]*?;/i, 'SELECT 1 AS skipped_schema_migrations;')
      .replaceAll('org_apex_01', orgAlphaId);
    await db.exec(diagNoSchemaMig);
    recordTest(
      'Suite 12: Incident GL Diagnostics & Repair SQL',
      'diagnose_org_apex_01_gl_incident.sql queries A(pg_proc)-G execute cleanly on PostgreSQL',
      'Execute diagnose_org_apex_01_gl_incident.sql against PGlite',
      'Zero SQL syntax or column errors',
      'Executed cleanly',
      true
    );

    // 3. Repair script default (empty v_approved_sale_ids) must be a safe NO-OP
    const rawRepairSql = fs.readFileSync(path.resolve('supabase/scripts/repair_missing_sale_gl_proposed.sql'), 'utf8');
    await db.exec(rawRepairSql.replaceAll('org_apex_01', orgAlphaId));
    const afterNoop = await db.query(
      `SELECT COUNT(*)::int AS cnt FROM public.journal_entries WHERE organization_id = $1 AND source_id IN ('sale_inc_0455','sale_inc_0454_1','sale_inc_0454_2','sale_inc_0454_3')`,
      [orgAlphaId]
    );
    recordTest(
      'Suite 12: Incident GL Diagnostics & Repair SQL',
      'Unedited repair_missing_sale_gl_proposed.sql is a safe NO-OP when v_approved_sale_ids is empty',
      'Execute repair SQL with default empty array',
      '0 journals created',
      String(afterNoop.rows[0].cnt),
      afterNoop.rows[0].cnt === 0
    );

    // 4. Execute approved repair for the 4 valid sales -> balanced journals, GST posted, audit logged, zero uq_journal_org_number collision
    const approvedRepairSql = rawRepairSql
      .replaceAll('org_apex_01', orgAlphaId)
      .replace(
        "v_approved_sale_ids CONSTANT TEXT[] := ARRAY[]::TEXT[];",
        "v_approved_sale_ids CONSTANT TEXT[] := ARRAY['sale_inc_0455','sale_inc_0454_1','sale_inc_0454_2','sale_inc_0454_3']::TEXT[];"
      );
    await db.exec(approvedRepairSql);

    // 5. Re-run repair script to verify strict idempotency
    await db.exec(approvedRepairSql);

    const repairCheck = await db.query(`
      SELECT
        (SELECT COUNT(*)::int FROM public.journal_entries WHERE organization_id = $1 AND source_id IN ('sale_inc_0455','sale_inc_0454_1','sale_inc_0454_2','sale_inc_0454_3') AND status = 'POSTED') AS je_count,
        (SELECT COUNT(*)::int FROM public.accounting_posting_records WHERE organization_id = $1 AND source_id IN ('sale_inc_0455','sale_inc_0454_1','sale_inc_0454_2','sale_inc_0454_3')) AS apr_count,
        (SELECT COUNT(*)::int FROM public.financial_audit_logs WHERE organization_id = $1 AND action = 'GL_REPAIR_APPLIED' AND id IN ('faud_gl_repair_sale_inc_0455','faud_gl_repair_sale_inc_0454_1','faud_gl_repair_sale_inc_0454_2','faud_gl_repair_sale_inc_0454_3')) AS audit_count,
        (SELECT COALESCE(SUM(gl.credit - gl.debit), 0)::numeric(15,2) FROM public.general_ledger gl JOIN public.journal_entries je ON je.id = gl.journal_entry_id WHERE je.organization_id = $1 AND je.source_id IN ('sale_inc_0455','sale_inc_0454_1','sale_inc_0454_2','sale_inc_0454_3') AND gl.account_code IN ('2110','2120','2130')) AS total_output_gst,
        (SELECT COUNT(*)::int FROM public.journal_entries WHERE organization_id = $1 AND source_id IN ('sale_inc_0455','sale_inc_0454_1','sale_inc_0454_2','sale_inc_0454_3') AND total_debit <> total_credit) AS unbalanced_je
    `, [orgAlphaId]);
    const rc = repairCheck.rows[0];
    const missingAfter = await db.query(
      `SELECT sale_id FROM public.find_sales_missing_gl_postings($1) WHERE sale_id IN ('sale_inc_0455','sale_inc_0454_1','sale_inc_0454_2','sale_inc_0454_3')`,
      [orgAlphaId]
    );
    const repairOk =
      rc.je_count === 4 &&
      rc.apr_count === 4 &&
      rc.audit_count === 4 &&
      rc.unbalanced_je === 0 &&
      Number(rc.total_output_gst) === 31320 && // 30240 + 540 + 540
      missingAfter.rows.length === 0;
    recordTest(
      'Suite 12: Incident GL Diagnostics & Repair SQL',
      'Approved repair creates 4 balanced POSTED journals (no INV-26-0454 collision), exact GST, 4 audit logs, and is strictly idempotent',
      'Execute repair SQL twice for 4 incident sales',
      'je=4, apr=4, audit=4, unbalanced=0, output_gst=31320, remaining_missing=0',
      JSON.stringify({ ...rc, remaining_missing: missingAfter.rows.length }),
      repairOk
    );

    // 6. Unbalanced-payment sale aborts cleanly without creating a fake journal
    let unbalAborted = false;
    try {
      await db.exec(
        rawRepairSql
          .replaceAll('org_apex_01', orgAlphaId)
          .replace(
            "v_approved_sale_ids CONSTANT TEXT[] := ARRAY[]::TEXT[];",
            "v_approved_sale_ids CONSTANT TEXT[] := ARRAY['sale_inc_unbal']::TEXT[];"
          )
      );
    } catch (e: any) {
      unbalAborted = String(e?.message || '').includes('exceed grand_total');
      await db.exec('ROLLBACK;');
    }
    const unbalJeCount = await db.query(
      `SELECT COUNT(*)::int AS cnt FROM public.journal_entries WHERE source_id = 'sale_inc_unbal'`
    );
    recordTest(
      'Suite 12: Incident GL Diagnostics & Repair SQL',
      'Repair SQL aborts cleanly when net settled payments exceed grand_total (no fabricated balancing entry)',
      'Execute repair SQL on sale_inc_unbal (paid=1500, grand_total=1000)',
      'Aborts with exceed grand_total and creates 0 journals',
      JSON.stringify({ unbalAborted, jeCount: unbalJeCount.rows[0].cnt }),
      unbalAborted && unbalJeCount.rows[0].cnt === 0
    );

    // 7. Cross-tenant sale_id aborts cleanly (tenant isolation intact)
    let crossTenantAborted = false;
    try {
      await db.exec(
        rawRepairSql
          .replaceAll('org_apex_01', orgAlphaId)
          .replace(
            "v_approved_sale_ids CONSTANT TEXT[] := ARRAY[]::TEXT[];",
            "v_approved_sale_ids CONSTANT TEXT[] := ARRAY['sale_inc_beta']::TEXT[];"
          )
      );
    } catch (e: any) {
      crossTenantAborted = String(e?.message || '').includes('refusing cross-tenant');
      await db.exec('ROLLBACK;');
    }
    recordTest(
      'Suite 12: Incident GL Diagnostics & Repair SQL',
      'Repair SQL refuses cross-tenant sale_id outside target organization',
      'Execute repair SQL targeting orgAlphaId with sale_inc_beta',
      'Aborts with refusing cross-tenant',
      String(crossTenantAborted),
      crossTenantAborted
    );
  } catch (err: any) {
    await resetToSuperuser();
    recordTest(
      'Suite 12: Incident GL Diagnostics & Repair SQL',
      'Suite 12 PostgreSQL integration verification',
      'Execute Suite 12',
      'All Suite 12 checks pass',
      err.message,
      false,
      err.message
    );
  }

  // ===========================================================================
  // SUITE 13: Concurrency-Safe Document Sequences, Dedup Gate & Period Lock
  // ===========================================================================
  try {
    await resetToSuperuser();

    // 1. allocate_document_number seeds above existing INV-26-0454/0455/0459 sales & skips collisions
    const alloc1 = await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' },
      `SELECT public.allocate_document_number('${orgAlphaId}', 'INVOICE', 'INV', '26', 4) AS num;`
    );
    const alloc2 = await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' },
      `SELECT public.allocate_document_number('${orgAlphaId}', 'INVOICE', 'INV', '26', 4) AS num;`
    );
    await resetToSuperuser();
    // Inject a manual future collision INV-26-0462 and verify allocator skips right past it to INV-26-0463
    await db.exec(`
      INSERT INTO public.sales (
        id, idempotency_key, invoice_number, receipt_number, organization_id, branch_id,
        cashier_id, cashier_name, terminal_code, customer_name, subtotal, grand_total, amount_paid, payment_status
      ) VALUES (
        'sale_seq_collide_462', 'idem_seq_462', 'INV-26-0462', 'BLR-2026-00462', '${orgAlphaId}', 'str_alpha',
        'usr_alpha_cashier', 'Alpha Cashier', 'TERM-01', 'Seq Test', 100.00, 100.00, 100.00, 'PAID'
      ) ON CONFLICT (id) DO NOTHING;
    `);
    const alloc3 = await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' },
      `SELECT public.allocate_document_number('${orgAlphaId}', 'INVOICE', 'INV', '26', 4) AS num;`
    );
    await resetToSuperuser();
    const seqOk =
      alloc1.rows[0].num === 'INV-26-0460' &&
      alloc2.rows[0].num === 'INV-26-0461' &&
      alloc3.rows[0].num === 'INV-26-0463';
    recordTest(
      'Suite 13: Document Sequences & Dedup Index Gate',
      'allocate_document_number advances monotonically above existing DB sales and skips colliding invoice numbers',
      'SELECT allocate_document_number(orgAlphaId, INVOICE, INV, 26, 4)',
      'INV-26-0460, INV-26-0461, (skip 0462) -> INV-26-0463',
      JSON.stringify([alloc1.rows[0].num, alloc2.rows[0].num, alloc3.rows[0].num]),
      seqOk
    );

    // 2. Anon rejected & cross-tenant allocation rejected
    let anonRejected = false;
    try {
      await execAsRole('anon', null, { role: 'anon' },
        `SELECT public.allocate_document_number('${orgAlphaId}', 'INVOICE', 'INV', '26', 4);`
      );
    } catch {
      anonRejected = true;
    }
    let crossOrgSeqRejected = false;
    try {
      await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' },
        `SELECT public.allocate_document_number('${orgBetaId}', 'INVOICE', 'INV', '26', 4);`
      );
    } catch (e: any) {
      crossOrgSeqRejected = String(e?.message || '').includes('outside caller organization');
    }
    await resetToSuperuser();
    recordTest(
      'Suite 13: Document Sequences & Dedup Index Gate',
      'allocate_document_number rejects anon callers and cross-tenant org requests',
      'anon & authenticated cross-org calls',
      'Both rejected',
      JSON.stringify({ anonRejected, crossOrgSeqRejected }),
      anonRejected && crossOrgSeqRejected
    );

    // 3. Operator-gated unique index script refuses to run while INV-26-0454 duplicates exist
    const dedupIndexSql = fs.readFileSync(path.resolve('supabase/scripts/add_unique_invoice_index_after_dedup.sql'), 'utf8');
    let dedupBlockedByDuplicates = false;
    try {
      await db.exec(dedupIndexSql);
    } catch (e: any) {
      dedupBlockedByDuplicates = String(e?.message || '').includes('duplicate (organization_id, invoice_number)');
      await db.exec('ROLLBACK;');
    }
    recordTest(
      'Suite 13: Document Sequences & Dedup Index Gate',
      'add_unique_invoice_index_after_dedup.sql safely aborts while duplicate INV-26-0454 rows exist',
      'Execute add_unique_invoice_index_after_dedup.sql with 3 INV-26-0454 rows',
      'Aborts cleanly with duplicate error message',
      String(dedupBlockedByDuplicates),
      dedupBlockedByDuplicates
    );

    // 4. Repair SQL refuses sales inside a locked/closed accounting period
    await db.exec(`
      INSERT INTO public.sales (
        id, idempotency_key, invoice_number, receipt_number, organization_id, branch_id,
        cashier_id, cashier_name, terminal_code, customer_name, subtotal, grand_total, amount_paid, payment_status, created_at
      ) VALUES (
        'sale_inc_locked', 'idem_inc_locked', 'INV-26-0469', 'BLR-2026-00469', '${orgAlphaId}', 'str_alpha',
        'usr_alpha_cashier', 'Alpha Cashier', 'TERM-01', 'Locked Client', 200.00, 200.00, 200.00, 'PAID', '2025-01-15T10:00:00Z'
      ) ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.payments (id, sale_id, method, amount, gateway_status)
      VALUES ('pay_inc_locked', 'sale_inc_locked', 'CASH', 200.00, 'VERIFIED')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.accounting_periods (id, organization_id, fiscal_year, name, start_date, end_date, is_locked, status)
      VALUES ('per_locked_test', '${orgAlphaId}', 'FY24-25', 'Jan 2025 Locked', '2025-01-01', '2025-01-31', TRUE, 'LOCKED')
      ON CONFLICT (id) DO NOTHING;
    `);
    const repairSql = fs.readFileSync(path.resolve('supabase/scripts/repair_missing_sale_gl_proposed.sql'), 'utf8');
    let lockedAborted = false;
    try {
      await db.exec(
        repairSql
          .replaceAll('org_apex_01', orgAlphaId)
          .replace(
            'v_approved_sale_ids CONSTANT TEXT[] := ARRAY[]::TEXT[];',
            "v_approved_sale_ids CONSTANT TEXT[] := ARRAY['sale_inc_locked']::TEXT[];"
          )
      );
    } catch (e: any) {
      lockedAborted = String(e?.message || '').includes('locked/closed accounting period');
      await db.exec('ROLLBACK;');
    }
    recordTest(
      'Suite 13: Document Sequences & Dedup Index Gate',
      'repair_missing_sale_gl_proposed.sql aborts cleanly for sales inside a locked/closed accounting period',
      'Execute repair SQL on sale_inc_locked (2025-01-15, LOCKED period)',
      'Aborts with locked/closed accounting period',
      String(lockedAborted),
      lockedAborted
    );

    // 5. Non-destructive rollback & forward-recovery for 20261219000000
    const down19Sql = fs.readFileSync(path.resolve('supabase/rollbacks/20261219000000_document_sequences_and_sale_gl_integrity.down.sql'), 'utf8');
    const up19Sql = fs.readFileSync(path.resolve('supabase/migrations/20261219000000_document_sequences_and_sale_gl_integrity.sql'), 'utf8');
    const seqBeforeDown = await db.query(`SELECT COUNT(*)::int AS cnt FROM public.document_sequences`);
    await db.exec(down19Sql);
    const afterDown19 = await db.query(`
      SELECT
        to_regclass('public.document_sequences') IS NOT NULL AS table_preserved,
        (SELECT COUNT(*)::int FROM public.document_sequences) AS seq_rows_after,
        to_regprocedure('public.allocate_document_number(text,text,text,text,integer)') IS NULL AS fn_dropped;
    `);
    await db.exec(up19Sql);
    const afterUp19 = await db.query(`
      SELECT
        to_regclass('public.document_sequences') IS NOT NULL AS table_restored,
        (SELECT COUNT(*)::int FROM public.document_sequences) AS seq_rows_restored,
        has_function_privilege('anon', 'public.allocate_document_number(text,text,text,text,integer)', 'EXECUTE') AS anon_exec,
        has_function_privilege('authenticated', 'public.allocate_document_number(text,text,text,text,integer)', 'EXECUTE') AS auth_exec;
    `);
    const rb19Ok =
      afterDown19.rows[0].table_preserved === true &&
      afterDown19.rows[0].seq_rows_after === seqBeforeDown.rows[0].cnt &&
      afterDown19.rows[0].fn_dropped === true &&
      afterUp19.rows[0].table_restored === true &&
      afterUp19.rows[0].seq_rows_restored === seqBeforeDown.rows[0].cnt &&
      afterUp19.rows[0].anon_exec === false &&
      afterUp19.rows[0].auth_exec === true;
    recordTest(
      'Suite 13: Document Sequences & Dedup Index Gate',
      '20261219000000.down.sql performs non-destructive rollback preserving document_sequences and re-applies cleanly with least-privilege ACLs',
      'Execute down.sql -> inspect -> re-apply up.sql',
      'fn dropped, document_sequences & counters preserved, then fn restored with anon=false, auth=true',
      JSON.stringify({ before: seqBeforeDown.rows[0], down: afterDown19.rows[0], up: afterUp19.rows[0] }),
      rb19Ok
    );
  } catch (err: any) {
    await resetToSuperuser();
    recordTest(
      'Suite 13: Document Sequences & Dedup Index Gate',
      'Suite 13 PostgreSQL integration verification',
      'Execute Suite 13',
      'All Suite 13 checks pass',
      err.message,
      false,
      err.message
    );
  }

  // ===========================================================================
  // SUITE 14: Multi-Tenant Concurrency, Failure Isolation & Atomic Safety
  // ===========================================================================
  try {
    await resetToSuperuser();

    // 1. Concurrent allocate_document_number calls inside orgAlpha produce 5 strictly unique numbers
    const concurrentNums = await Promise.all(
      [1, 2, 3, 4, 5].map(() =>
        db.query(`SELECT public.allocate_document_number($1, 'INVOICE', 'INV', '26', 4) AS num`, [orgAlphaId])
      )
    );
    const numValues = concurrentNums.map((r: any) => String(r.rows[0].num));
    const uniqueNums = new Set(numValues);
    recordTest(
      'Suite 14: Multi-Tenant Concurrency & Isolation',
      '5 concurrent allocate_document_number calls in same org return 5 strictly unique numbers',
      'Promise.all(5 x allocate_document_number(orgAlphaId))',
      '5 distinct sequential invoice numbers',
      JSON.stringify(numValues),
      uniqueNums.size === 5
    );

    // 2. Independent orgBeta sequence starts cleanly from 1 without being affected by orgAlpha's 0460+ sequence
    const betaNumRes = await db.query(
      `SELECT public.allocate_document_number($1, 'INVOICE', 'INV', '26', 4) AS num`,
      [orgBetaId]
    );
    const betaNum = String(betaNumRes.rows[0].num);
    recordTest(
      'Suite 14: Multi-Tenant Concurrency & Isolation',
      'Independent tenant sequence allocation is isolated from another organization counter',
      'allocate_document_number(orgBetaId, INVOICE, INV, 26, 4)',
      'INV-26-0001',
      betaNum,
      betaNum === 'INV-26-0001'
    );

    // 3. Cross-tenant RLS read isolation on public.document_sequences
    const rlsSeq = await execAsRole(
      'authenticated',
      uidCashier,
      { sub: uidCashier, role: 'authenticated' },
      `SELECT organization_id FROM public.document_sequences ORDER BY organization_id;`
    );
    await resetToSuperuser();
    const visibleOrgs = Array.from(new Set(rlsSeq.rows.map((r: any) => r.organization_id)));
    recordTest(
      'Suite 14: Multi-Tenant Concurrency & Isolation',
      'RLS on document_sequences restricts authenticated reads strictly to caller organization',
      'SELECT organization_id FROM public.document_sequences as orgAlpha cashier',
      `Only [${orgAlphaId}] visible`,
      JSON.stringify(visibleOrgs),
      visibleOrgs.length === 1 && visibleOrgs[0] === orgAlphaId
    );

    // 4. Partial failure inside process_sale_atomic leaves zero orphan sales or journals
    const beforeOrphan = await db.query(
      `SELECT COUNT(*)::int AS cnt FROM public.sales WHERE id = 'sale_atomic_fail_14'`
    );
    let atomicFailedCleanly = false;
    try {
      await execAsRole(
        'authenticated',
        uidCashier,
        { sub: uidCashier, role: 'authenticated' },
        `SELECT public.process_sale_atomic(
          '{"id":"sale_atomic_fail_14","idempotencyKey":"idem_atomic_fail_14","invoiceNumber":"INV-FAIL-14","receiptNumber":"RCP-FAIL-14","branchId":"str_alpha","grandTotal":100,"subtotal":100,"taxTotal":0}'::jsonb,
          '[{"productId":"prod_does_not_exist_14","quantity":1,"discount":0}]'::jsonb,
          '[{"id":"pay_af_14","method":"CASH","amount":100,"status":"VERIFIED"}]'::jsonb
        );`
      );
    } catch {
      atomicFailedCleanly = true;
    }
    await resetToSuperuser();
    const afterOrphan = await db.query(
      `SELECT
        (SELECT COUNT(*)::int FROM public.sales WHERE id = 'sale_atomic_fail_14') AS sales_cnt,
        (SELECT COUNT(*)::int FROM public.journal_entries WHERE source_id = 'sale_atomic_fail_14') AS je_cnt;`
    );
    recordTest(
      'Suite 14: Multi-Tenant Concurrency & Isolation',
      'Failed process_sale_atomic rolls back atomically with zero orphan sales or journal entries',
      'process_sale_atomic with nonexistent product',
      'Throws error, sales_cnt=0, je_cnt=0',
      JSON.stringify({ before: beforeOrphan.rows[0].cnt, atomicFailedCleanly, after: afterOrphan.rows[0] }),
      atomicFailedCleanly && afterOrphan.rows[0].sales_cnt === 0 && afterOrphan.rows[0].je_cnt === 0
    );

    // 5. Healthy orgBeta sale succeeds immediately even after orgAlpha failure (no cross-tenant blast radius)
    await db.exec(`
      INSERT INTO public.products (id, organization_id, branch_id, sku, barcode, hsn, name, cost_price, selling_price, gst_rate, current_stock, is_active)
      VALUES ('prod_alpha_s14', '${orgAlphaId}', 'str_alpha', 'SKU-S14', 'SKU-S14', '8517', 'S14 Valid Item', 50, 100, 18, 20, TRUE)
      ON CONFLICT (id) DO NOTHING;
    `);
    const validSale1 = await execAsRole(
      'authenticated',
      uidCashier,
      { sub: uidCashier, role: 'authenticated' },
      `SELECT public.process_sale_atomic(
        '{"id":"sale_idem_s14","idempotencyKey":"idem_s14_replay","invoiceNumber":"INV-26-S14","receiptNumber":"RCP-26-S14","branchId":"str_alpha","grandTotal":118,"subtotal":100,"taxTotal":18}'::jsonb,
        '[{"productId":"prod_alpha_s14","quantity":1,"discount":0}]'::jsonb,
        '[{"id":"pay_s14_1","method":"CASH","amount":118,"status":"VERIFIED"}]'::jsonb
      ) AS res;`
    );
    const validSale2 = await execAsRole(
      'authenticated',
      uidCashier,
      { sub: uidCashier, role: 'authenticated' },
      `SELECT public.process_sale_atomic(
        '{"id":"sale_idem_s14","idempotencyKey":"idem_s14_replay","invoiceNumber":"INV-26-S14","receiptNumber":"RCP-26-S14","branchId":"str_alpha","grandTotal":118,"subtotal":100,"taxTotal":18}'::jsonb,
        '[{"productId":"prod_alpha_s14","quantity":1,"discount":0}]'::jsonb,
        '[{"id":"pay_s14_1","method":"CASH","amount":118,"status":"VERIFIED"}]'::jsonb
      ) AS res;`
    );
    await resetToSuperuser();
    const idemCounts = await db.query(`
      SELECT
        (SELECT COUNT(*)::int FROM public.sales WHERE id = 'sale_idem_s14') AS sales_cnt,
        (SELECT COUNT(*)::int FROM public.payments WHERE sale_id = 'sale_idem_s14') AS pay_cnt,
        (SELECT COUNT(*)::int FROM public.journal_entries WHERE source_id = 'sale_idem_s14' AND status = 'POSTED') AS je_cnt,
        (SELECT COUNT(*)::int FROM public.stock_movements WHERE id LIKE 'mov_sale_sale_idem_s14_%') AS mov_cnt;
    `);
    const r1 = validSale1.rows[0].res;
    const r2 = validSale2.rows[0].res;
    const ic = idemCounts.rows[0];
    recordTest(
      'Suite 14: Multi-Tenant Concurrency & Isolation',
      'Repeated submission of identical sale creates zero duplicate sales, payments, stock movements, or GL journals',
      '2 x process_sale_atomic(sale_idem_s14, idem_s14_replay)',
      'status1=SUCCESS, status2=ALREADY_EXISTS, gl_posted=true, sales=1, pay=1, je=1, mov=1',
      JSON.stringify({ s1: r1?.status, s2: r2?.status, gl1: r1?.gl_posted, gl2: r2?.gl_posted, ...ic }),
      r1?.status === 'SUCCESS' &&
        r2?.status === 'ALREADY_EXISTS' &&
        r1?.gl_posted === true &&
        r2?.gl_posted === true &&
        ic.sales_cnt === 1 &&
        ic.pay_cnt === 1 &&
        ic.je_cnt === 1 &&
        ic.mov_cnt === 1
    );
  } catch (err: any) {
    await resetToSuperuser();
    recordTest(
      'Suite 14: Multi-Tenant Concurrency & Isolation',
      'Suite 14 PostgreSQL integration verification',
      'Execute Suite 14',
      'All Suite 14 checks pass',
      err.message,
      false,
      err.message
    );
  }

  // ===========================================================================
  // SUITE 15: Stock Validation, Concurrent Non-Oversell, GL Integrity & Tenant Isolation
  // ===========================================================================
  console.log('\n--- SUITE 15: Dishwasher Stock Validation & Concurrency ---');
  try {
    await resetToSuperuser();

    await db.exec(`
      INSERT INTO public.products (id, organization_id, branch_id, sku, barcode, hsn, name, cost_price, selling_price, gst_rate, current_stock, track_inventory, item_type, is_active)
      VALUES
        ('prod_dishwasher_zero', '${orgAlphaId}', 'str_alpha', 'DISH-00', '890999000001', '8422', 'Dishwasher', 20000, 30000, 18, 0.00, TRUE, 'PRODUCT', TRUE),
        ('prod_dishwasher_ok', '${orgAlphaId}', 'str_alpha', 'DISH-05', '890999000002', '8422', 'Dishwasher Pro', 20000, 30000, 18, 5.00, TRUE, 'PRODUCT', TRUE)
      ON CONFLICT (id) DO UPDATE SET current_stock = EXCLUDED.current_stock, is_active = TRUE, deleted_at = NULL;
    `);

    // 1. Stock = 0 sale rejected with exact insufficient stock error, zero sale, zero movement, zero GL
    let dishErrMsg = '';
    let dishErrCode = '';
    try {
      await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `
        SELECT public.process_sale_atomic(
          '{"id":"sale_dish_zero_1","idempotencyKey":"idem_dish_zero_1","invoiceNumber":"INV-26-D001","receiptNumber":"RCP-26-D001","branchId":"str_alpha","grandTotal":106200,"subtotal":90000,"taxTotal":16200,"cgstTotal":8100,"sgstTotal":8100}'::jsonb,
          '[{"productId":"prod_dishwasher_zero","quantity":3,"discount":0}]'::jsonb,
          '[{"id":"pay_dish_z1","method":"CASH","amount":106200,"status":"VERIFIED"}]'::jsonb
        ) AS res;
      `);
    } catch (e: any) {
      dishErrMsg = String(e?.message || '');
      dishErrCode = String(e?.code || '');
    }
    await resetToSuperuser();
    const afterZeroDish = await db.query(`
      SELECT
        (SELECT COUNT(*)::int FROM public.sales WHERE id = 'sale_dish_zero_1') AS sales_cnt,
        (SELECT COUNT(*)::int FROM public.journal_entries WHERE source_id = 'sale_dish_zero_1') AS je_cnt,
        (SELECT COUNT(*)::int FROM public.stock_movements WHERE id LIKE 'mov_sale_sale_dish_zero_1_%') AS mov_cnt,
        (SELECT current_stock::numeric FROM public.products WHERE id = 'prod_dishwasher_zero') AS stock_after;
    `);
    const zRow = afterZeroDish.rows[0];
    recordTest(
      'Suite 15: Stock & Sale Integrity',
      'Stock=0 sale rejected atomically with insufficient stock error, zero sale, zero movement, and zero GL',
      'process_sale_atomic(Dishwasher, stock=0, qty=3)',
      'SQLSTATE 22023 + Insufficient stock for product Dishwasher (Current: 0.00, Requested: 3.00), sales=0, je=0, mov=0, stock=0',
      JSON.stringify({ dishErrCode, dishErrMsg, ...zRow }),
      dishErrCode === '22023' &&
        dishErrMsg.includes('Insufficient stock for product Dishwasher (Current: 0.00, Requested: 3.00)') &&
        zRow.sales_cnt === 0 &&
        zRow.je_cnt === 0 &&
        zRow.mov_cnt === 0 &&
        Number(zRow.stock_after) === 0
    );

    // 2. Stock >= qty checkout succeeds cleanly, confirms GL, and reduces stock accurately (5 -> 2)
    const okSaleRes = await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `
      SELECT public.process_sale_atomic(
        '{"id":"sale_dish_ok_1","idempotencyKey":"idem_dish_ok_1","invoiceNumber":"INV-26-D002","receiptNumber":"RCP-26-D002","branchId":"str_alpha","grandTotal":106200,"subtotal":90000,"taxTotal":16200,"cgstTotal":8100,"sgstTotal":8100}'::jsonb,
        '[{"productId":"prod_dishwasher_ok","quantity":3,"discount":0}]'::jsonb,
        '[{"id":"pay_dish_ok1","method":"CASH","amount":106200,"status":"VERIFIED"}]'::jsonb
      ) AS res;
    `);
    await resetToSuperuser();
    const okPayload = okSaleRes.rows[0].res;

    // 3. Concurrent/repeated second sale requesting 3 units against remaining 2.00 units must be rejected (no oversell)
    const secondAttemptRes = await (async () => {
      try {
        await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `
          SELECT public.process_sale_atomic(
            '{"id":"sale_dish_oversell_2","idempotencyKey":"idem_dish_oversell_2","invoiceNumber":"INV-26-D003","receiptNumber":"RCP-26-D003","branchId":"str_alpha","grandTotal":106200,"subtotal":90000,"taxTotal":16200,"cgstTotal":8100,"sgstTotal":8100}'::jsonb,
            '[{"productId":"prod_dishwasher_ok","quantity":3,"discount":0}]'::jsonb,
            '[{"id":"pay_dish_ov2","method":"CASH","amount":106200,"status":"VERIFIED"}]'::jsonb
          ) AS res;
        `);
        return { rejected: false, msg: 'ALLOWED' };
      } catch (e: any) {
        return { rejected: true, msg: String(e?.message || '') };
      }
    })();
    await resetToSuperuser();

    // 4. Replay with exact same idempotencyKey returns ALREADY_EXISTS without double-deducting stock or duplicating GL
    const replayDishRes = await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `
      SELECT public.process_sale_atomic(
        '{"id":"sale_dish_ok_1","idempotencyKey":"idem_dish_ok_1","invoiceNumber":"INV-26-D002","receiptNumber":"RCP-26-D002","branchId":"str_alpha","grandTotal":106200,"subtotal":90000,"taxTotal":16200,"cgstTotal":8100,"sgstTotal":8100}'::jsonb,
        '[{"productId":"prod_dishwasher_ok","quantity":3,"discount":0}]'::jsonb,
        '[{"id":"pay_dish_ok1","method":"CASH","amount":106200,"status":"VERIFIED"}]'::jsonb
      ) AS res;
    `);
    await resetToSuperuser();
    const replayPayload = replayDishRes.rows[0].res;

    const dishVerify = await db.query(`
      SELECT
        (SELECT current_stock::numeric FROM public.products WHERE id = 'prod_dishwasher_ok') AS stock_after,
        (SELECT COUNT(*)::int FROM public.sales WHERE id = 'sale_dish_ok_1') AS ok_sales_cnt,
        (SELECT COUNT(*)::int FROM public.sales WHERE id = 'sale_dish_oversell_2') AS ov_sales_cnt,
        (SELECT COUNT(*)::int FROM public.stock_movements WHERE product_id = 'prod_dishwasher_ok' AND id LIKE 'mov_sale_%') AS mov_cnt,
        (SELECT COUNT(*)::int FROM public.journal_entries WHERE source_id = 'sale_dish_ok_1' AND status = 'POSTED') AS je_cnt,
        (SELECT SUM(gl.debit)::numeric FROM public.general_ledger gl JOIN public.journal_entries je ON je.id = gl.journal_entry_id WHERE je.source_id = 'sale_dish_ok_1') AS gl_debit,
        (SELECT SUM(gl.credit)::numeric FROM public.general_ledger gl JOIN public.journal_entries je ON je.id = gl.journal_entry_id WHERE je.source_id = 'sale_dish_ok_1') AS gl_credit;
    `);
    const dv = dishVerify.rows[0];
    recordTest(
      'Suite 15: Stock & Sale Integrity',
      'Valid sale deducts 5->2 stock once, blocks oversell of remaining 2 stock, handles idempotent replay without double deduction, and posts balanced GL',
      'Valid sale (qty=3) -> oversell attempt (qty=3) -> idempotent replay',
      'stock=2, ok_sales=1, ov_sales=0, mov=1, je=1, replay=ALREADY_EXISTS, gl_debit=gl_credit',
      JSON.stringify({ okStatus: okPayload?.status, secondAttemptRes, replayStatus: replayPayload?.status, ...dv }),
      okPayload?.status === 'SUCCESS' &&
        okPayload?.gl_posted === true &&
        secondAttemptRes.rejected === true &&
        secondAttemptRes.msg.includes('Insufficient stock for product Dishwasher Pro (Current: 2.00, Requested: 3.00)') &&
        replayPayload?.status === 'ALREADY_EXISTS' &&
        Number(dv.stock_after) === 2 &&
        dv.ok_sales_cnt === 1 &&
        dv.ov_sales_cnt === 0 &&
        dv.mov_cnt === 1 &&
        dv.je_cnt === 1 &&
        Number(dv.gl_debit) > 0 &&
        Number(dv.gl_debit) === Number(dv.gl_credit)
    );

    // 5. Cross-org stock check rejects foreign product without leaking or deducting Beta stock
    let crossOrgDishErr = '';
    try {
      await execAsRole('authenticated', uidCashier, { sub: uidCashier, role: 'authenticated' }, `
        SELECT public.process_sale_atomic(
          '{"id":"sale_dish_xorg_1","idempotencyKey":"idem_dish_xorg_1","invoiceNumber":"INV-26-DX1","receiptNumber":"RCP-26-DX1","branchId":"str_alpha","grandTotal":352.82,"subtotal":299,"taxTotal":53.82}'::jsonb,
          '[{"productId":"prod_beta_1","quantity":1,"discount":0}]'::jsonb,
          '[{"id":"pay_dx1","method":"CASH","amount":352.82,"status":"VERIFIED"}]'::jsonb
        );
      `);
    } catch (e: any) {
      crossOrgDishErr = String(e?.message || '');
    }
    await resetToSuperuser();
    const betaStockAfter = await db.query(`SELECT current_stock::numeric AS stock FROM public.products WHERE id = 'prod_beta_1'`);
    recordTest(
      'Suite 15: Stock & Sale Integrity',
      'Tenant-isolated stock check prevents cross-org product access and preserves foreign stock',
      'orgAlpha cashier sells prod_beta_1',
      'Rejected with belongs to another organization & Beta stock untouched (15)',
      JSON.stringify({ crossOrgDishErr, betaStock: betaStockAfter.rows[0]?.stock }),
      crossOrgDishErr.includes('belongs to another organization') && Number(betaStockAfter.rows[0]?.stock) === 15
    );
  } catch (err: any) {
    await resetToSuperuser();
    recordTest(
      'Suite 15: Stock & Sale Integrity',
      'Suite 15 PostgreSQL integration verification',
      'Execute Suite 15',
      'All Suite 15 checks pass',
      err.message,
      false,
      err.message
    );
  }

  // ===========================================================================
  // SUITE 16: Read-Only Invoice-Number Collision Reconciliation SQL
  // ===========================================================================
  try {
    await resetToSuperuser();
    const reconcileSql = fs.readFileSync(
      path.resolve('supabase/scripts/reconcile_invoice_number_collisions_readonly.sql'),
      'utf8'
    );
    const hasMutatingStatements = /\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE|MERGE)\b/i.test(
      reconcileSql.replace(/--.*$/gm, '')
    );
    const salesBefore = await db.query(`SELECT COUNT(*)::int AS cnt FROM public.sales`);
    const resultsExec = await db.exec(reconcileSql);
    const salesAfter = await db.query(`SELECT COUNT(*)::int AS cnt FROM public.sales`);

    const dupGroups = (resultsExec[0]?.rows || []) as any[];
    const dupDetails = (resultsExec[1]?.rows || []) as any[];
    const scopeRows = (resultsExec[2]?.rows || []) as any[];
    const inv454Group = dupGroups.find((r) => r.invoice_number === 'INV-26-0454');
    const inv454Details = dupDetails.filter((r) => r.invoice_number === 'INV-26-0454');
    const orgWideScope = scopeRows.find((r) => String(r.scope_candidate).startsWith('ORG_WIDE'));

    recordTest(
      'Suite 16: Collision Reconciliation SQL',
      'Read-only reconcile_invoice_number_collisions_readonly.sql contains zero DDL/DML and identifies all 3 INV-26-0454 duplicates with GL & scope analysis',
      'Execute reconcile_invoice_number_collisions_readonly.sql against PGlite',
      'no mutations, sales count unchanged, INV-26-0454 count=3, 3 detail rows, ORG_WIDE scope detects duplicate',
      JSON.stringify({
        hasMutatingStatements,
        salesBefore: salesBefore.rows[0]?.cnt,
        salesAfter: salesAfter.rows[0]?.cnt,
        inv454Count: inv454Group?.duplicate_count,
        inv454DetailRows: inv454Details.length,
        orgWideDupGroups: orgWideScope?.duplicate_group_count,
      }),
      !hasMutatingStatements &&
        salesBefore.rows[0]?.cnt === salesAfter.rows[0]?.cnt &&
        Number(inv454Group?.duplicate_count) === 3 &&
        inv454Details.length === 3 &&
        Number(orgWideScope?.duplicate_group_count) >= 1
    );
  } catch (err: any) {
    await resetToSuperuser();
    recordTest(
      'Suite 16: Collision Reconciliation SQL',
      'Suite 16 PostgreSQL read-only SQL verification',
      'Execute Suite 16',
      'All Suite 16 checks pass',
      err.message,
      false,
      err.message
    );
  }

  // ===========================================================================
  // SUITE 17: Allocator RPC Verification, Named-Param Concurrency & Six-Sale GL SQL
  // ===========================================================================
  console.log('\n--- SUITE 17: Allocator RPC & Six-Sale GL Reconciliation SQL ---');
  try {
    await resetToSuperuser();

    // 1. Verify verify_allocator_rpc_readonly.sql is strictly read-only and returns exact contract
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS supabase_migrations;
      CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
        version TEXT PRIMARY KEY,
        name TEXT
      );
      INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES
        ('20261217000000', 'atomic_sale_gl_and_reporting_integrity'),
        ('20261218000000', 'process_sale_product_diagnostics'),
        ('20261219000000', 'document_sequences_and_sale_gl_integrity')
      ON CONFLICT (version) DO NOTHING;
    `);
    const verifyAllocSql = fs.readFileSync(
      path.resolve('supabase/scripts/verify_allocator_rpc_readonly.sql'),
      'utf8'
    );
    const allocHasMutating = /\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE|MERGE|NOTIFY|GRANT|REVOKE)\b/i.test(
      verifyAllocSql.replace(/--.*$/gm, '').replace(/'[^']*'/g, "''")
    );
    const allocRes = await db.exec(verifyAllocSql);
    const migRows = (allocRes[0]?.rows || []) as any[];
    const prereqCols = (allocRes[1]?.rows || []) as any[];
    const seqTableRow = (allocRes[2]?.rows || [])[0] as any;
    const procRows = (allocRes[4]?.rows || []) as any[];
    const helperRows = (allocRes[5]?.rows || []) as any[];
    const allocProc = procRows[0];

    recordTest(
      'Suite 17: Allocator RPC & Six-Sale GL',
      'verify_allocator_rpc_readonly.sql is strictly read-only and verifies prerequisite columns, single SECURITY DEFINER signature, and least-privilege grants',
      'Execute verify_allocator_rpc_readonly.sql against PGlite',
      'no mutations, 5 prereq cols, 1 overload, matches_frontend_contract=true, secdef=true, anon_exec=false, auth_exec=true, rls=true, 4 helpers',
      JSON.stringify({
        allocHasMutating,
        migCount: migRows.length,
        prereqColCount: prereqCols.length,
        tableExists: seqTableRow?.table_exists,
        rlsEnabled: seqTableRow?.rls_enabled,
        authInsert: seqTableRow?.auth_insert,
        procCount: procRows.length,
        matchesContract: allocProc?.matches_frontend_contract,
        secDef: allocProc?.is_security_definer,
        anonExec: allocProc?.anon_exec,
        authExec: allocProc?.auth_exec,
        helperCount: helperRows.length,
      }),
      !allocHasMutating &&
        migRows.some((r) => r.version === '20261219000000') &&
        prereqCols.length === 5 &&
        seqTableRow?.table_exists === true &&
        seqTableRow?.rls_enabled === true &&
        seqTableRow?.auth_insert === false &&
        procRows.length === 1 &&
        allocProc?.matches_frontend_contract === true &&
        allocProc?.is_security_definer === true &&
        allocProc?.anon_exec === false &&
        allocProc?.auth_exec === true &&
        helperRows.length === 4
    );

    // 2. Test separate INVOICE & RECEIPT allocations + concurrent allocation using exact frontend named parameters
    const singleInv = await execAsRole(
      'authenticated',
      uidCashier,
      { sub: uidCashier, role: 'authenticated' },
      `SELECT public.allocate_document_number(
        p_org_id := '${orgAlphaId}',
        p_doc_type := 'INVOICE',
        p_prefix := 'INV',
        p_year := '26',
        p_pad := 4
      ) AS num;`
    );
    const singleRec = await execAsRole(
      'authenticated',
      uidCashier,
      { sub: uidCashier, role: 'authenticated' },
      `SELECT public.allocate_document_number(
        p_org_id := '${orgAlphaId}',
        p_doc_type := 'RECEIPT',
        p_prefix := 'BLR',
        p_year := '2026',
        p_pad := 5
      ) AS num;`
    );
    const concurrentInv = await Promise.all(
      Array.from({ length: 4 }, () =>
        execAsRole(
          'authenticated',
          uidCashier,
          { sub: uidCashier, role: 'authenticated' },
          `SELECT public.allocate_document_number(
            p_org_id := '${orgAlphaId}',
            p_doc_type := 'INVOICE',
            p_prefix := 'INV',
            p_year := '26',
            p_pad := 4
          ) AS num;`
        ).then((r) => String(r.rows[0]?.num || ''))
      )
    );
    const concurrentRec = await Promise.all(
      Array.from({ length: 4 }, () =>
        execAsRole(
          'authenticated',
          uidCashier,
          { sub: uidCashier, role: 'authenticated' },
          `SELECT public.allocate_document_number(
            p_org_id := '${orgAlphaId}',
            p_doc_type := 'RECEIPT',
            p_prefix := 'BLR',
            p_year := '2026',
            p_pad := 5
          ) AS num;`
        ).then((r) => String(r.rows[0]?.num || ''))
      )
    );
    await resetToSuperuser();
    const invAll = [String(singleInv.rows[0]?.num || ''), ...concurrentInv];
    const recAll = [String(singleRec.rows[0]?.num || ''), ...concurrentRec];

    recordTest(
      'Suite 17: Allocator RPC & Six-Sale GL',
      'Named-parameter authenticated INVOICE & RECEIPT allocations succeed separately and concurrently with zero duplicates',
      'Separate + 4x concurrent Promise.all calls using p_org_id/p_doc_type/p_prefix/p_year/p_pad',
      '5 unique INV-26-* and 5 unique BLR-2026-* numbers',
      JSON.stringify({ invAll, recAll }),
      new Set(invAll).size === 5 &&
        invAll.every((n) => /^INV-26-\d{4,}$/.test(n)) &&
        new Set(recAll).size === 5 &&
        recAll.every((n) => /^BLR-2026-\d{5,}$/.test(n))
    );

    // 3. Test diagnose_six_missing_gl_sales_readonly.sql (strictly read-only, exact ID check, no silent substitution)
    await db.exec(`
      INSERT INTO public.sales (id, idempotency_key, organization_id, branch_id, cashier_id, cashier_name, terminal_code, customer_name, invoice_number, receipt_number, subtotal, cgst, sgst, igst, total_tax, grand_total, amount_paid, payment_status, sync_status, created_at)
      VALUES
        ('sale_conv_1797680582134_3tw4m', 'idem_s17_1', '${orgAlphaId}', 'str_alpha', 'usr_alpha_cashier', 'Alpha Cashier', 'TERM-01', 'Customer 1', 'INV-26-9001', 'BLR-2026-09001', 1000, 90, 90, 0, 180, 1180, 1180, 'PAID', 'SYNCED', '2026-12-18 10:00:00+00'),
        ('sale_1797680475157_7bs8hit',    'idem_s17_2', '${orgAlphaId}', 'str_alpha', 'usr_alpha_cashier', 'Alpha Cashier', 'TERM-01', 'Customer 2', 'INV-26-9002', 'BLR-2026-09002', 2000, 180, 180, 0, 360, 2360, 2360, 'PAID', 'SYNCED', '2026-12-18 10:05:00+00'),
        ('sale_conv_1797662194254_2m8h0', 'idem_s17_3', '${orgAlphaId}', 'str_alpha', 'usr_alpha_cashier', 'Alpha Cashier', 'TERM-01', 'Customer 3', 'INV-26-9003', 'BLR-2026-09003', 60000, 5400, 5400, 0, 10800, 70800, 70800, 'PAID', 'SYNCED', '2026-12-18 10:10:00+00'),
        ('sale_conv_1797591772384_jq7ld', 'idem_s17_4', '${orgAlphaId}', 'str_alpha', 'usr_alpha_cashier', 'Alpha Cashier', 'TERM-01', 'Customer 4', 'INV-26-9004', 'BLR-2026-09004', 3000, 270, 270, 0, 540, 3540, 3540, 'PAID', 'SYNCED', '2026-12-18 10:15:00+00'),
        ('sale_1797594182657_1on15bp',    'idem_s17_5', '${orgAlphaId}', 'str_alpha', 'usr_alpha_cashier', 'Alpha Cashier', 'TERM-01', 'Customer 5', 'INV-26-9005', 'BLR-2026-09005', 168000, 15120, 15120, 0, 30240, 198240, 198240, 'PAID', 'SYNCED', '2026-12-18 10:20:00+00'),
        ('sale_conv_1797594066496_hylxb', 'idem_s17_6', '${orgAlphaId}', 'str_alpha', 'usr_alpha_cashier', 'Alpha Cashier', 'TERM-01', 'Customer 6', 'INV-26-9006', 'BLR-2026-09006', 3000, 270, 270, 0, 540, 3540, 3540, 'PAID', 'SYNCED', '2026-12-18 10:25:00+00')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.journal_entries (id, organization_id, branch_id, journal_number, entry_date, reference_number, narration, status, source_type, source_id, total_debit, total_credit, created_by)
      VALUES
        ('je_s17_draft', '${orgAlphaId}', 'str_alpha', 'JE-S17-DRAFT', '2026-12-18', 'INV-26-9002', 'Draft JE for sale_1797680475157_7bs8hit', 'DRAFT', 'SALES_INVOICE', 'sale_1797680475157_7bs8hit', 2360, 2360, 'usr_alpha_admin'),
        ('je_s17_rev',   '${orgAlphaId}', 'str_alpha', 'JE-S17-REV',   '2026-12-18', 'INV-26-9004', 'Reversed JE for sale_conv_1797591772384_jq7ld', 'REVERSED', 'SALES_INVOICE', 'sale_conv_1797591772384_jq7ld', 3540, 3540, 'usr_alpha_admin'),
        ('je_s17_post',  '${orgAlphaId}', 'str_alpha', 'JE-S17-POST',  '2026-12-18', 'INV-26-9006', 'Posted JE for sale_conv_1797594066496_hylxb', 'POSTED', 'SALES_INVOICE', 'sale_conv_1797594066496_hylxb', 3540, 3540, 'usr_alpha_admin')
      ON CONFLICT (id) DO NOTHING;
    `);
    const sixDiagSql = fs.readFileSync(
      path.resolve('supabase/scripts/diagnose_six_missing_gl_sales_readonly.sql'),
      'utf8'
    );
    const sixDiagHasMutating = /\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE|MERGE|NOTIFY|GRANT|REVOKE)\b/i.test(
      sixDiagSql.replace(/--.*$/gm, '').replace(/'[^']*'/g, "''")
    );
    const salesCountBefore = await db.query(`SELECT COUNT(*)::int AS cnt FROM public.sales`);
    const sixDiagExec = await db.exec(sixDiagSql);
    const salesCountAfter = await db.query(`SELECT COUNT(*)::int AS cnt FROM public.sales`);
    const idCheckRows = (sixDiagExec[0]?.rows || []) as any[];
    const summaryRows = (sixDiagExec[sixDiagExec.length - 1]?.rows || []) as any[];
    const row3IdCheck = idCheckRows.find((r) => r.requested_sale_id === 'sale_conv_1797662194254_jq7ld');
    const byId = Object.fromEntries(summaryRows.map((r) => [r.sale_id, r.recommended_next_action]));

    recordTest(
      'Suite 17: Allocator RPC & Six-Sale GL',
      'diagnose_six_missing_gl_sales_readonly.sql is strictly read-only, flags _jq7ld vs _2m8h0 without substitution, and classifies every journal status',
      'Execute diagnose_six_missing_gl_sales_readonly.sql against PGlite',
      'no mutations, 6 rows, _jq7ld flagged missing with _2m8h0 suggestion, DRAFT/REVERSED/POSTED/ELIGIBLE classified accurately',
      JSON.stringify({
        sixDiagHasMutating,
        salesUnchanged: salesCountBefore.rows[0]?.cnt === salesCountAfter.rows[0]?.cnt,
        row3Exists: row3IdCheck?.exact_id_exists,
        row3Similar: row3IdCheck?.similar_existing_sale_ids_for_review,
        byId,
      }),
      !sixDiagHasMutating &&
        salesCountBefore.rows[0]?.cnt === salesCountAfter.rows[0]?.cnt &&
        summaryRows.length === 6 &&
        row3IdCheck?.exact_id_exists === false &&
        Array.isArray(row3IdCheck?.similar_existing_sale_ids_for_review) &&
        row3IdCheck.similar_existing_sale_ids_for_review.includes('sale_conv_1797662194254_2m8h0') &&
        byId['sale_conv_1797680582134_3tw4m'] === 'MISSING_GL_ELIGIBLE_FOR_PROPOSED_REPAIR' &&
        byId['sale_1797680475157_7bs8hit'] === 'DRAFT_OR_PENDING_JOURNAL_MANUAL_REVIEW' &&
        byId['sale_conv_1797662194254_jq7ld'] === 'MISSING_SALE_ID_VERIFY_ORIGINAL_LIST' &&
        byId['sale_conv_1797591772384_jq7ld'] === 'REVERSED_JOURNAL_MANUAL_REVIEW' &&
        byId['sale_1797594182657_1on15bp'] === 'MISSING_GL_ELIGIBLE_FOR_PROPOSED_REPAIR' &&
        byId['sale_conv_1797594066496_hylxb'] === 'ALREADY_POSTED_DO_NOT_REPAIR'
    );

    // 4. Verify proposed repair_six_sales_gl_proposed.sql defaults to safe NO-OP + ROLLBACK
    const sixRepairSql = fs.readFileSync(
      path.resolve('supabase/scripts/repair_six_sales_gl_proposed.sql'),
      'utf8'
    );
    const jeCountBefore = await db.query(`SELECT COUNT(*)::int AS cnt FROM public.journal_entries`);
    await db.exec(sixRepairSql);
    const jeCountAfter = await db.query(`SELECT COUNT(*)::int AS cnt FROM public.journal_entries`);
    recordTest(
      'Suite 17: Allocator RPC & Six-Sale GL',
      'Proposed repair_six_sales_gl_proposed.sql defaults to safe NO-OP with ROLLBACK and zero DB mutations',
      'Execute unedited repair_six_sales_gl_proposed.sql',
      'ends with ROLLBACK, empty v_approved_sale_ids, zero journal inserts',
      JSON.stringify({
        endsWithRollback: /ROLLBACK;\s*$/m.test(sixRepairSql),
        emptyDefaultArray: /v_approved_sale_ids CONSTANT TEXT\[\] := ARRAY\[\]::TEXT\[\];/.test(sixRepairSql),
        jeBefore: jeCountBefore.rows[0]?.cnt,
        jeAfter: jeCountAfter.rows[0]?.cnt,
      }),
      /ROLLBACK;\s*$/m.test(sixRepairSql) &&
        /v_approved_sale_ids CONSTANT TEXT\[\] := ARRAY\[\]::TEXT\[\];/.test(sixRepairSql) &&
        jeCountBefore.rows[0]?.cnt === jeCountAfter.rows[0]?.cnt
    );
    // 5. Verify diagnose_six_missing_gl_sales_live_production.sql parses and executes cleanly against real schema (no nonexistent columns)
    const liveSixSql = fs.readFileSync(
      path.resolve('supabase/scripts/diagnose_six_missing_gl_sales_live_production.sql'),
      'utf8'
    );
    const liveSixMutating = /\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE|MERGE|NOTIFY|GRANT|REVOKE)\b/i.test(
      liveSixSql.replace(/--.*$/gm, '').replace(/'[^']*'/g, "''")
    );
    const liveSixExec = await db.exec(liveSixSql);
    const liveSixRows = (liveSixExec[0]?.rows || []) as any[];
    recordTest(
      'Suite 17: Allocator RPC & Six-Sale GL',
      'diagnose_six_missing_gl_sales_live_production.sql is strictly read-only and executes cleanly against real credit_notes/sales/journal_entries schema',
      'Execute diagnose_six_missing_gl_sales_live_production.sql against PGlite',
      'no mutations, 6 rows returned, zero column errors',
      JSON.stringify({ liveSixMutating, rowCount: liveSixRows.length }),
      !liveSixMutating && liveSixRows.length === 6
    );
  } catch (err: any) {
    await resetToSuperuser();
    recordTest(
      'Suite 17: Allocator RPC & Six-Sale GL',
      'Suite 17 PostgreSQL verification',
      'Execute Suite 17',
      'All Suite 17 checks pass',
      err.message,
      false,
      err.message
    );
  }

  // ===========================================================================
  // SUITE 18: Document Snapshots, Soft Delete & Branding Assets Migration
  // ===========================================================================
  console.log('\n[Suite 18] Document Snapshots, Soft Delete & Branding Assets...');
  try {
    await resetToSuperuser();
    const s18MigSql = fs.readFileSync(
      path.resolve('supabase/migrations/20261222000000_document_snapshots_soft_delete_and_branding.sql'),
      'utf8'
    );
    await db.exec(s18MigSql);
    await db.exec(s18MigSql); // Idempotency check

    const s18Cols = await db.query(`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name IN ('sales', 'quotations')
        AND column_name IN ('document_snapshot', 'deleted_at', 'deleted_by', 'deletion_reason');
    `);
    const s18Rls = await db.query(`
      SELECT relrowsecurity AS rls_enabled
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'document_branding_assets';
    `);
    recordTest(
      'Suite 18: Snapshots, Soft Delete & Branding',
      'Additive migration 20261222000000 applies idempotently with snapshot/audit columns and RLS on document_branding_assets',
      'Execute migration twice',
      '8 columns added (4 sales + 4 quotations) and RLS enabled',
      JSON.stringify({ colCount: s18Cols.rows.length, rlsEnabled: s18Rls.rows[0]?.rls_enabled }),
      s18Cols.rows.length === 8 && s18Rls.rows[0]?.rls_enabled === true
    );

    // Branding assets RLS & tenant/role separation
    await execAsRole(
      'authenticated',
      uidAlphaAdmin,
      { sub: uidAlphaAdmin, role: 'authenticated' },
      `INSERT INTO public.document_branding_assets (id, organization_id, asset_scope, storage_path, mime_type, uploaded_by)
       VALUES ('asset_logo_a1', '${orgAlphaId}', 'ORGANIZATION_LOGO', '${orgAlphaId}/logo/v1.png', 'image/png', '${uidAlphaAdmin}');`
    );
    const betaSeeLogo = await execAsRole(
      'authenticated',
      uidBetaAdmin,
      { sub: uidBetaAdmin, role: 'authenticated' },
      `SELECT id FROM public.document_branding_assets WHERE id = 'asset_logo_a1';`
    );
    let betaInsertDenied = false;
    try {
      await execAsRole(
        'authenticated',
        uidBetaAdmin,
        { sub: uidBetaAdmin, role: 'authenticated' },
        `INSERT INTO public.document_branding_assets (id, organization_id, asset_scope, storage_path, mime_type)
         VALUES ('asset_logo_hack', '${orgAlphaId}', 'ORGANIZATION_LOGO', '${orgAlphaId}/logo/hack.png', 'image/png');`
      );
    } catch {
      betaInsertDenied = true;
    }
    let cashierOrgLogoDenied = false;
    try {
      await execAsRole(
        'authenticated',
        uidCashier,
        { sub: uidCashier, role: 'authenticated' },
        `INSERT INTO public.document_branding_assets (id, organization_id, asset_scope, storage_path, mime_type)
         VALUES ('asset_logo_cashier', '${orgAlphaId}', 'ORGANIZATION_LOGO', '${orgAlphaId}/logo/c.png', 'image/png');`
      );
    } catch {
      cashierOrgLogoDenied = true;
    }
    await execAsRole(
      'authenticated',
      uidCashier,
      { sub: uidCashier, role: 'authenticated' },
      `INSERT INTO public.document_branding_assets (id, organization_id, asset_scope, owner_user_id, storage_path, mime_type)
       VALUES ('asset_avatar_c1', '${orgAlphaId}', 'USER_AVATAR', '${uidCashier}', '${orgAlphaId}/avatars/${uidCashier}.png', 'image/png');`
    );
    await resetToSuperuser();
    recordTest(
      'Suite 18: Snapshots, Soft Delete & Branding',
      'document_branding_assets enforces tenant isolation, admin-only org logo, and owner-only user avatar',
      'Insert/select as Alpha admin, Beta admin, and Alpha cashier',
      'Beta sees 0 & denied insert; cashier denied org logo & allowed own avatar',
      JSON.stringify({
        betaVisible: betaSeeLogo.rows.length,
        betaInsertDenied,
        cashierOrgLogoDenied,
      }),
      betaSeeLogo.rows.length === 0 && betaInsertDenied && cashierOrgLogoDenied
    );

    // Seed quotation linked to a sale, plus one draft sale & one paid sale
    const s18BranchRes = await db.query(`SELECT id FROM public.stores WHERE organization_id = '${orgAlphaId}' LIMIT 1;`);
    const s18BranchId = String(s18BranchRes.rows[0]?.id || 'store_alpha_main');
    await db.query(`
      INSERT INTO public.sales (id, idempotency_key, organization_id, branch_id, cashier_id, cashier_name, terminal_code, customer_name, invoice_number, receipt_number, subtotal, cgst, sgst, igst, total_tax, grand_total, amount_paid, payment_status, sync_status, created_at)
      VALUES
        ('sale_s18_linked', 'idem_s18_linked', '${orgAlphaId}', '${s18BranchId}', 'usr_alpha_cashier', 'Alpha Cashier', 'T1', 'Linked Cust', 'INV-26-S18L', 'BLR-2026-90001', 1000, 90, 90, 0, 180, 1180, 1180, 'PAID', 'SYNCED', NOW()),
        ('sale_s18_draft', 'idem_s18_draft', '${orgAlphaId}', '${s18BranchId}', 'usr_alpha_cashier', 'Alpha Cashier', 'T1', 'Draft Cust', 'INV-26-S18D', 'BLR-2026-90002', 500, 45, 45, 0, 90, 590, 0, 'PENDING', 'PENDING', NOW())
      ON CONFLICT (id) DO NOTHING;
    `);
    await db.query(`
      INSERT INTO public.payments (id, sale_id, method, amount, utr_or_ref, gateway_status)
      VALUES ('pay_s18_linked', 'sale_s18_linked', 'UPI', 1180, 'UTR_S18', 'VERIFIED')
      ON CONFLICT (id) DO NOTHING;
    `);
    await db.query(`
      INSERT INTO public.quotations (id, quote_number, organization_id, branch_id, customer_name, valid_until, subtotal, tax_amount, grand_total, status, linked_invoice_id, created_at)
      VALUES ('qt_s18_conv', 'QT-S18-001', '${orgAlphaId}', '${s18BranchId}', 'Linked Cust', NOW() + interval '30 days', 1000, 180, 1180, 'INVOICED', 'sale_s18_linked', NOW())
      ON CONFLICT (id) DO NOTHING;
    `);

    // Soft-delete quotation preserves linked invoice & records audit trail
    const qtDelRes = await execAsRole(
      'authenticated',
      uidAlphaAdmin,
      { sub: uidAlphaAdmin, role: 'authenticated' },
      `SELECT public.soft_delete_quotation('qt_s18_conv', 'Duplicate quote') AS result;`
    );
    await resetToSuperuser();
    const qtAfter = await db.query(`SELECT deleted_at, deleted_by, deletion_reason, linked_invoice_id FROM public.quotations WHERE id = 'qt_s18_conv';`);
    const linkedSaleAfter = await db.query(`SELECT id, deleted_at FROM public.sales WHERE id = 'sale_s18_linked';`);
    recordTest(
      'Suite 18: Snapshots, Soft Delete & Branding',
      'soft_delete_quotation records audit fields and never deletes or unlinks the converted invoice',
      'Call soft_delete_quotation on converted quote',
      'deleted_at/by/reason set, linked_invoice_id preserved, linked sale intact',
      JSON.stringify({
        rpc: qtDelRes.rows[0]?.result,
        qtDeleted: Boolean(qtAfter.rows[0]?.deleted_at),
        reason: qtAfter.rows[0]?.deletion_reason,
        linkedInvoiceId: qtAfter.rows[0]?.linked_invoice_id,
        saleStillActive: linkedSaleAfter.rows.length === 1 && !linkedSaleAfter.rows[0]?.deleted_at,
      }),
      Boolean(qtAfter.rows[0]?.deleted_at) &&
        qtAfter.rows[0]?.deletion_reason === 'Duplicate quote' &&
        qtAfter.rows[0]?.linked_invoice_id === 'sale_s18_linked' &&
        linkedSaleAfter.rows.length === 1 &&
        !linkedSaleAfter.rows[0]?.deleted_at
    );

    // soft_delete_sale blocks paid invoice, blocks cashier on draft, allows admin on unposted unpaid draft
    let paidBlocked = false;
    try {
      await execAsRole(
        'authenticated',
        uidAlphaAdmin,
        { sub: uidAlphaAdmin, role: 'authenticated' },
        `SELECT public.soft_delete_sale('sale_s18_linked', 'Try delete paid');`
      );
    } catch {
      paidBlocked = true;
    }
    let cashierBlocked = false;
    try {
      await execAsRole(
        'authenticated',
        uidCashier,
        { sub: uidCashier, role: 'authenticated' },
        `SELECT public.soft_delete_sale('sale_s18_draft', 'Cashier attempt');`
      );
    } catch {
      cashierBlocked = true;
    }
    const draftDelRes = await execAsRole(
      'authenticated',
      uidAlphaAdmin,
      { sub: uidAlphaAdmin, role: 'authenticated' },
      `SELECT public.soft_delete_sale('sale_s18_draft', 'Entered in error') AS result;`
    );
    await resetToSuperuser();
    const draftAfter = await db.query(`SELECT deleted_at, deletion_reason FROM public.sales WHERE id = 'sale_s18_draft';`);
    recordTest(
      'Suite 18: Snapshots, Soft Delete & Branding',
      'soft_delete_sale blocks paid invoice and unauthorized cashier while soft-deleting unposted draft',
      'Call soft_delete_sale on paid sale, draft as cashier, draft as admin',
      'paidBlocked=true, cashierBlocked=true, draft soft-deleted with audit reason',
      JSON.stringify({
        paidBlocked,
        cashierBlocked,
        draftRpc: draftDelRes.rows[0]?.result,
        draftReason: draftAfter.rows[0]?.deletion_reason,
      }),
      paidBlocked && cashierBlocked && Boolean(draftAfter.rows[0]?.deleted_at) && draftAfter.rows[0]?.deletion_reason === 'Entered in error'
    );

    // Non-destructive rollback drops only RPCs and preserves columns + branding table & rows
    const s18RollbackSql = fs.readFileSync(
      path.resolve('supabase/rollbacks/20261222000000_document_snapshots_soft_delete_and_branding.down.sql'),
      'utf8'
    );
    await db.exec(s18RollbackSql);
    const s18FuncsAfter = await db.query(`
      SELECT
        to_regprocedure('public.soft_delete_sale(text,text)') IS NOT NULL AS has_sale_fn,
        to_regprocedure('public.soft_delete_quotation(text,text)') IS NOT NULL AS has_quote_fn,
        (SELECT COUNT(*)::int FROM public.document_branding_assets) AS asset_count,
        (SELECT COUNT(*)::int FROM public.sales WHERE id = 'sale_s18_draft' AND deleted_at IS NOT NULL) AS preserved_audit;
    `);
    const rbRow = s18FuncsAfter.rows[0];
    recordTest(
      'Suite 18: Snapshots, Soft Delete & Branding',
      'Rollback 20261222000000.down.sql is non-destructive (drops RPCs only, preserves audit history & branding assets)',
      'Execute 20261222000000 rollback SQL',
      'both RPCs removed, asset_count>=2, preserved_audit=1',
      JSON.stringify(rbRow),
      rbRow?.has_sale_fn === false &&
        rbRow?.has_quote_fn === false &&
        Number(rbRow?.asset_count || 0) >= 2 &&
        Number(rbRow?.preserved_audit || 0) === 1
    );
  } catch (err: any) {
    await resetToSuperuser();
    recordTest(
      'Suite 18: Snapshots, Soft Delete & Branding',
      'Suite 18 PostgreSQL verification',
      'Execute Suite 18',
      'All Suite 18 checks pass',
      err.message,
      false,
      err.message
    );
  }

  // ===========================================================================
  // SUITE 19: Sessions, Features, Notifications & Atomic Quote Conversion
  // (Migration 20261223000000 + non-destructive rollback)
  // ===========================================================================
  try {
    console.log('\n--- SUITE 19: Sessions, Features, Notifications & Atomic Quote Conversion ---');
    const s19MigSql = fs.readFileSync(
      path.resolve('supabase/migrations/20261223000000_sessions_features_notifications_and_quote_conversion.sql'),
      'utf8'
    );
    // Apply twice to prove idempotency
    await db.exec(s19MigSql);
    await db.exec(s19MigSql);
    recordTest(
      'Suite 19: Sessions, Features, Notifications & Quote Conversion',
      'Migration 20261223000000 applies idempotently twice with zero errors',
      'Execute 20261223000000 SQL twice',
      'Both executions succeed',
      'OK',
      true
    );

    // Ensure 20261219000000 allocator is active
    const hashA = 'a'.repeat(64);
    const hashB = 'b'.repeat(64);
    const hashC = 'c'.repeat(64);

    // 1. Cross-device single active session: register device A -> conflict on device B -> force replace -> validate A revoked
    const regA = await execAsRole(
      'authenticated',
      uidAlphaAdmin,
      { sub: uidAlphaAdmin, role: 'authenticated' },
      `SELECT public.register_user_session('${hashA}', 'Chrome on Windows', 'Mozilla/5.0', '127.0.0.1', false) AS res;`
    );
    const regARes = regA.rows[0]?.res;

    const regBConflict = await execAsRole(
      'authenticated',
      uidAlphaAdmin,
      { sub: uidAlphaAdmin, role: 'authenticated' },
      `SELECT public.register_user_session('${hashB}', 'Safari on iOS', 'Mozilla/5.0', '127.0.0.2', false) AS res;`
    );
    const conflictRes = regBConflict.rows[0]?.res;

    const regBReplace = await execAsRole(
      'authenticated',
      uidAlphaAdmin,
      { sub: uidAlphaAdmin, role: 'authenticated' },
      `SELECT public.register_user_session('${hashB}', 'Safari on iOS', 'Mozilla/5.0', '127.0.0.2', true) AS res;`
    );
    const replaceRes = regBReplace.rows[0]?.res;

    const valA = await execAsRole(
      'authenticated',
      uidAlphaAdmin,
      { sub: uidAlphaAdmin, role: 'authenticated' },
      `SELECT public.validate_user_session('${hashA}') AS res;`
    );
    const valB = await execAsRole(
      'authenticated',
      uidAlphaAdmin,
      { sub: uidAlphaAdmin, role: 'authenticated' },
      `SELECT public.validate_user_session('${hashB}') AS res;`
    );

    // Cross-user revoke denial: Beta admin cannot revoke Alpha admin's session
    let crossRevokeBlocked = false;
    try {
      await execAsRole(
        'authenticated',
        uidBetaAdmin,
        { sub: uidBetaAdmin, role: 'authenticated' },
        `SELECT public.revoke_user_session('${replaceRes?.sessionId}', 'MALICIOUS');`
      );
    } catch {
      crossRevokeBlocked = true;
    }

    // Own-user session revoke succeeds
    await execAsRole(
      'authenticated',
      uidAlphaAdmin,
      { sub: uidAlphaAdmin, role: 'authenticated' },
      `SELECT public.revoke_user_session('${replaceRes?.sessionId}', 'USER_SIGN_OUT');`
    );
    const valBAfterLogout = await execAsRole(
      'authenticated',
      uidAlphaAdmin,
      { sub: uidAlphaAdmin, role: 'authenticated' },
      `SELECT public.validate_user_session('${hashB}') AS res;`
    );

    // Beta user session stays isolated & unaffected
    await execAsRole(
      'authenticated',
      uidBetaAdmin,
      { sub: uidBetaAdmin, role: 'authenticated' },
      `SELECT public.register_user_session('${hashC}', 'Firefox on Linux', 'Mozilla/5.0', '127.0.0.3', false);`
    );
    const alphaSeeBetaSess = await execAsRole(
      'authenticated',
      uidAlphaAdmin,
      { sub: uidAlphaAdmin, role: 'authenticated' },
      `SELECT COUNT(*)::int AS cnt FROM public.user_sessions WHERE organization_id = '${orgBetaId}';`
    );
    await resetToSuperuser();

    recordTest(
      'Suite 19: Sessions, Features, Notifications & Quote Conversion',
      'user_sessions enforces single active session, conflict modal payload, revocation & cross-user isolation',
      'Register A, conflict B, force replace B, validate A/B, attempt cross-user revoke',
      'A active, B conflict, B replaces A (A revoked), crossRevokeBlocked=true, crossOrg=0',
      JSON.stringify({
        a: regARes?.status,
        bConflict: conflictRes?.status,
        bReplace: replaceRes?.status,
        revokedCount: replaceRes?.revokedCount,
        valA: valA.rows[0]?.res,
        valB: valB.rows[0]?.res,
        valBAfterLogout: valBAfterLogout.rows[0]?.res,
        crossRevokeBlocked,
        alphaSeeBetaSess: alphaSeeBetaSess.rows[0]?.cnt,
      }),
      regARes?.status === 'ACTIVE' &&
        conflictRes?.status === 'CONFLICT' &&
        replaceRes?.status === 'ACTIVE' &&
        Number(replaceRes?.revokedCount) === 1 &&
        valA.rows[0]?.res?.valid === false &&
        valA.rows[0]?.res?.reason === 'SESSION_REVOKED' &&
        valB.rows[0]?.res?.valid === true &&
        valBAfterLogout.rows[0]?.res?.valid === false &&
        crossRevokeBlocked &&
        Number(alphaSeeBetaSess.rows[0]?.cnt) === 0
    );

    // 2. organization_features constraint, admin write, cashier write denied, cross-org isolated
    let missingInvDateBlocked = false;
    try {
      await db.exec(`
        INSERT INTO public.organization_features (organization_id, inventory_enabled, inventory_start_date)
        VALUES ('${orgAlphaId}', TRUE, NULL);
      `);
    } catch {
      missingInvDateBlocked = true;
    }

    await execAsRole(
      'authenticated',
      uidAlphaAdmin,
      { sub: uidAlphaAdmin, role: 'authenticated' },
      `
        INSERT INTO public.organization_features (
          organization_id, quotes_enabled, sales_orders_enabled, inventory_enabled, inventory_start_date
        ) VALUES ('${orgAlphaId}', TRUE, TRUE, TRUE, '2026-11-16')
        ON CONFLICT (organization_id) DO UPDATE SET sales_orders_enabled = EXCLUDED.sales_orders_enabled;
      `
    );

    let cashierFeatureWriteBlocked = false;
    try {
      const cashierUidRes = await db.query(`SELECT auth_user_id FROM public.user_profiles WHERE id = 'usr_alpha_cashier' LIMIT 1;`);
      const cashierUid = cashierUidRes.rows[0]?.auth_user_id;
      if (cashierUid) {
        await execAsRole(
          'authenticated',
          cashierUid,
          { sub: cashierUid, role: 'authenticated' },
          `UPDATE public.organization_features SET quotes_enabled = FALSE WHERE organization_id = '${orgAlphaId}';`
        );
        await resetToSuperuser();
        const checkQ = await db.query(`SELECT quotes_enabled FROM public.organization_features WHERE organization_id = '${orgAlphaId}';`);
        cashierFeatureWriteBlocked = checkQ.rows[0]?.quotes_enabled === true;
      } else {
        cashierFeatureWriteBlocked = true;
      }
    } catch {
      cashierFeatureWriteBlocked = true;
    }

    const betaSeeAlphaFeatures = await execAsRole(
      'authenticated',
      uidBetaAdmin,
      { sub: uidBetaAdmin, role: 'authenticated' },
      `SELECT COUNT(*)::int AS cnt FROM public.organization_features WHERE organization_id = '${orgAlphaId}';`
    );
    await resetToSuperuser();

    recordTest(
      'Suite 19: Sessions, Features, Notifications & Quote Conversion',
      'organization_features enforces Inventory Start Date constraint, admin-only writes & tenant isolation',
      'Insert NULL start date with inventory_enabled=true, admin upsert, cashier update, beta read',
      'missingInvDateBlocked=true, cashierFeatureWriteBlocked=true, betaReads=0',
      JSON.stringify({
        missingInvDateBlocked,
        cashierFeatureWriteBlocked,
        betaReads: betaSeeAlphaFeatures.rows[0]?.cnt,
      }),
      missingInvDateBlocked &&
        cashierFeatureWriteBlocked &&
        Number(betaSeeAlphaFeatures.rows[0]?.cnt) === 0
    );

    // 3. convert_quotation_to_invoice_atomic: real sequence allocation, PENDING status, idempotency, notification
    await db.exec(`
      INSERT INTO public.quotations (
        id, organization_id, branch_id, quote_number, quote_type, customer_id, customer_name,
        date, valid_until, items, subtotal, discount_total, cgst_total, sgst_total, igst_total,
        tax_amount, grand_total, status, created_at
      )
      VALUES (
        'qt_s19_conv_1', '${orgAlphaId}', 'str_alpha', 'QT-S19-001', 'ONE_TIME', NULL, 'S19 Customer',
        CURRENT_DATE, NOW() + INTERVAL '15 days',
        '[{"name":"Consulting Service","sku":"SRV-19","hsn":"9983","quantity":1,"rate":1000,"discountAmount":0,"taxableAmount":1000,"gstRate":18,"cgstAmount":90,"sgstAmount":90,"igstAmount":0,"total":1180}]'::jsonb,
        1000, 0, 90, 90, 0, 180, 1180, 'SENT', NOW()
      )
      ON CONFLICT (id) DO NOTHING;
    `);

    const conv1 = await execAsRole(
      'authenticated',
      uidAlphaAdmin,
      { sub: uidAlphaAdmin, role: 'authenticated' },
      `SELECT public.convert_quotation_to_invoice_atomic('qt_s19_conv_1', 'idem_s19_conv_1', 'str_alpha') AS res;`
    );
    const conv2 = await execAsRole(
      'authenticated',
      uidAlphaAdmin,
      { sub: uidAlphaAdmin, role: 'authenticated' },
      `SELECT public.convert_quotation_to_invoice_atomic('qt_s19_conv_1', 'idem_s19_conv_2', 'str_alpha') AS res;`
    );
    const conv1Res = conv1.rows[0]?.res;
    const conv2Res = conv2.rows[0]?.res;

    const betaSeeAlphaNotifs = await execAsRole(
      'authenticated',
      uidBetaAdmin,
      { sub: uidBetaAdmin, role: 'authenticated' },
      `SELECT COUNT(*)::int AS cnt FROM public.notifications WHERE organization_id = '${orgAlphaId}';`
    );
    await resetToSuperuser();

    const s19SalesCheck = await db.query(`
      SELECT COUNT(*)::int AS cnt, MIN(payment_status::text) AS status, MIN(quote_number) AS qn, MIN(invoice_number) AS inv_num
      FROM public.sales
      WHERE organization_id = '${orgAlphaId}' AND quotation_id = 'qt_s19_conv_1' AND deleted_at IS NULL;
    `);
    const s19NotifCheck = await db.query(`
      SELECT COUNT(*)::int AS cnt FROM public.notifications
      WHERE organization_id = '${orgAlphaId}' AND category = 'QUOTATIONS' AND related_doc_id = '${conv1Res?.saleId}';
    `);

    recordTest(
      'Suite 19: Sessions, Features, Notifications & Quote Conversion',
      'convert_quotation_to_invoice_atomic allocates DB invoice number, sets PENDING, guarantees idempotency & creates notification',
      'Convert qt_s19_conv_1 twice via convert_quotation_to_invoice_atomic',
      '1 sale row (PENDING), INV-YY-XXXX allocated, conv2 alreadyConverted=true, notification=1, betaNotifs=0',
      JSON.stringify({
        conv1: conv1Res,
        conv2AlreadyConverted: conv2Res?.alreadyConverted,
        conv2SameSale: conv2Res?.saleId === conv1Res?.saleId,
        salesRow: s19SalesCheck.rows[0],
        notifCount: s19NotifCheck.rows[0]?.cnt,
        betaNotifs: betaSeeAlphaNotifs.rows[0]?.cnt,
      }),
      conv1Res?.success === true &&
        /^INV-\d{2}-\d{4}$/.test(String(conv1Res?.invoiceNumber || '')) &&
        conv1Res?.paymentStatus === 'PENDING' &&
        conv2Res?.alreadyConverted === true &&
        conv2Res?.saleId === conv1Res?.saleId &&
        Number(s19SalesCheck.rows[0]?.cnt) === 1 &&
        s19SalesCheck.rows[0]?.status === 'PENDING' &&
        s19SalesCheck.rows[0]?.qn === 'QT-S19-001' &&
        Number(s19NotifCheck.rows[0]?.cnt) === 1 &&
        Number(betaSeeAlphaNotifs.rows[0]?.cnt) === 0
    );

    // 4. Non-destructive rollback drops only the 5 new RPCs and preserves tables & data
    const s19RollbackSql = fs.readFileSync(
      path.resolve('supabase/rollbacks/20261223000000_sessions_features_notifications_and_quote_conversion.down.sql'),
      'utf8'
    );
    await db.exec(s19RollbackSql);
    const s19RbCheck = await db.query(`
      SELECT
        to_regprocedure('public.convert_quotation_to_invoice_atomic(text,text,text)') IS NOT NULL AS has_conv_fn,
        to_regprocedure('public.register_user_session(text,text,text,text,boolean)') IS NOT NULL AS has_reg_fn,
        (SELECT COUNT(*)::int FROM public.user_sessions) AS sessions_preserved,
        (SELECT COUNT(*)::int FROM public.organization_features) AS features_preserved,
        (SELECT COUNT(*)::int FROM public.notifications) AS notifs_preserved;
    `);
    const rb19 = s19RbCheck.rows[0];
    recordTest(
      'Suite 19: Sessions, Features, Notifications & Quote Conversion',
      'Rollback 20261223000000.down.sql is non-destructive (drops RPCs only, preserves tables & rows)',
      'Execute 20261223000000 rollback SQL',
      'RPCs removed, sessions/features/notifications rows preserved',
      JSON.stringify(rb19),
      rb19?.has_conv_fn === false &&
        rb19?.has_reg_fn === false &&
        Number(rb19?.sessions_preserved) >= 2 &&
        Number(rb19?.features_preserved) >= 1 &&
        Number(rb19?.notifs_preserved) >= 1
    );
  } catch (err: any) {
    await resetToSuperuser();
    recordTest(
      'Suite 19: Sessions, Features, Notifications & Quote Conversion',
      'Suite 19 PostgreSQL verification',
      'Execute Suite 19',
      'All Suite 19 checks pass',
      err.message,
      false,
      err.message
    );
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
