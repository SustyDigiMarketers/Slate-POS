import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

async function run() {
  console.log('=== Verifying Complete PostgreSQL Migration Stack & Security Remediation ===');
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

    CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$ LANGUAGE sql STABLE;

    CREATE OR REPLACE FUNCTION auth.role() RETURNS TEXT AS $$
      SELECT COALESCE(current_setting('request.jwt.claim.role', true), 'anon');
    $$ LANGUAGE sql STABLE;

    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS JSONB AS $$
      SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
    $$ LANGUAGE sql STABLE;

    CREATE OR REPLACE FUNCTION uuid_generate_v4() RETURNS UUID AS $$
      SELECT gen_random_uuid();
    $$ LANGUAGE sql STABLE;

    CREATE OR REPLACE FUNCTION extensions.uuid_generate_v4() RETURNS UUID AS $$
      SELECT gen_random_uuid();
    $$ LANGUAGE sql STABLE;

    -- Seed Supabase default privileges before running repository migrations
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO PUBLIC, anon, authenticated, service_role;

    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO PUBLIC, anon, authenticated, service_role;
  `);

  const migrationsDir = path.resolve('supabase/migrations');
  const allFiles = fs.readdirSync(migrationsDir)
    .filter(f => f.endsWith('.sql') && !f.endsWith('.down.sql'))
    .sort();

  let preRemediationDefaultAcls: any[] = [];
  let preRemediationTablePrivs: any[] = [];

  console.log(`Applying ${allFiles.length} migrations in chronological order...`);
  for (const f of allFiles) {
    if (f.startsWith('20261210000001')) {
      const preDef = await db.query(`
        SELECT pg_get_userbyid(d.defaclrole) AS grantor,
               d.defaclobjtype AS object_type,
               d.defaclacl::text AS default_acl
        FROM pg_default_acl d
        JOIN pg_namespace n ON n.oid = d.defaclnamespace
        WHERE n.nspname = 'public'
        ORDER BY 1, 2;
      `);
      preRemediationDefaultAcls = preDef.rows;

      const prePrivs = await db.query(`
        SELECT table_name, grantee, string_agg(privilege_type, ',' ORDER BY privilege_type) AS privs
        FROM information_schema.role_table_grants
        WHERE table_schema = 'public'
          AND grantee IN ('PUBLIC', 'anon', 'authenticated', 'service_role')
        GROUP BY table_name, grantee
        ORDER BY table_name, grantee;
      `);
      preRemediationTablePrivs = prePrivs.rows;
    }

    const filePath = path.join(migrationsDir, f);
    let sql = fs.readFileSync(filePath, 'utf8');
    sql = sql.replace(
      /CREATE\s+EXTENSION\s+(IF\s+NOT\s+EXISTS\s+)?["']?[a-zA-Z0-9_\-]+["']?(\s+WITH\s+SCHEMA\s+[a-zA-Z0-9_]+)?\s*;?/gi,
      '-- [Supabase managed extension]'
    );
    try {
      await db.exec(sql);
      console.log(`  ✓ Applied: ${f}`);
    } catch (err: any) {
      console.error(`  ✗ Error in ${f}:`, err);
      process.exit(1);
    }
  }

  // 1. Tables + RLS flags
  const tablesRes = await db.query(`
    SELECT t.tablename,
           c.relrowsecurity AS rowsecurity,
           c.relforcerowsecurity AS forcerowsecurity
    FROM pg_tables t
    JOIN pg_class c ON c.relname = t.tablename
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = t.schemaname
    WHERE t.schemaname = 'public'
    ORDER BY t.tablename;
  `);

  // 2. Columns
  const columnsRes = await db.query(`
    SELECT table_name, column_name, data_type, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_schema = 'public'
    ORDER BY table_name, ordinal_position;
  `);

  // 3. Indexes
  const indexesRes = await db.query(`
    SELECT tablename, indexname, indexdef
    FROM pg_indexes
    WHERE schemaname = 'public'
    ORDER BY tablename, indexname;
  `);

  // 4. Constraints
  const constraintsRes = await db.query(`
    SELECT conrelid::regclass::text AS table_name,
           conname,
           contype,
           convalidated,
           pg_get_constraintdef(oid) AS definition
    FROM pg_constraint
    WHERE connamespace = 'public'::regnamespace
    ORDER BY 1, 2;
  `);

  // 5. Triggers (public + auth.users)
  const triggersRes = await db.query(`
    SELECT n.nspname AS schema_name,
           c.relname AS table_name,
           t.tgname AS trigger_name,
           pg_get_triggerdef(t.oid) AS definition
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE NOT t.tgisinternal
      AND n.nspname IN ('public', 'auth')
    ORDER BY 1, 2, 3;
  `);

  // 6. Functions + search_path + owners + ACLs
  const functionsRes = await db.query(`
    SELECT p.proname,
           pg_get_function_identity_arguments(p.oid) AS args,
           pg_get_userbyid(p.proowner) AS owner,
           p.prosecdef AS security_definer,
           p.proconfig AS config,
           p.proacl::text AS acl,
           has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
           has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
           has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
    ORDER BY p.proname, args;
  `);

  // 7. Sequences
  const sequencesRes = await db.query(`
    SELECT sequence_schema, sequence_name
    FROM information_schema.sequences
    WHERE sequence_schema = 'public'
    ORDER BY sequence_name;
  `);

  // 8. RLS Policies
  const policiesRes = await db.query(`
    SELECT tablename, policyname, permissive, roles, cmd, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
    ORDER BY tablename, policyname;
  `);

  // 9. Table Privileges
  const privsRes = await db.query(`
    SELECT table_name,
           grantee,
           string_agg(privilege_type, ',' ORDER BY privilege_type) AS privs
    FROM information_schema.role_table_grants
    WHERE table_schema = 'public'
      AND grantee IN ('PUBLIC', 'anon', 'authenticated', 'service_role')
    GROUP BY table_name, grantee
    ORDER BY table_name, grantee;
  `);

  // 10. Post-remediation default privileges
  const defAclRes = await db.query(`
    SELECT pg_get_userbyid(d.defaclrole) AS grantor,
           d.defaclobjtype AS object_type,
           d.defaclacl::text AS default_acl
    FROM pg_default_acl d
    JOIN pg_namespace n ON n.oid = d.defaclnamespace
    WHERE n.nspname = 'public'
    ORDER BY 1, 2;
  `);

  // Assertions
  const tableCount = tablesRes.rows.length;
  const rlsDisabled = tablesRes.rows.filter((r: any) => !r.rowsecurity);
  const anonGrants = privsRes.rows.filter((r: any) => r.grantee === 'anon' || r.grantee === 'PUBLIC');
  const anonFuncs = functionsRes.rows.filter((r: any) => r.anon_exec === true);
  const badSecDef = functionsRes.rows.filter((r: any) => r.security_definer && (!r.config || !r.config.some((c: string) => c.includes('pg_temp'))));
  const badDefAcls = defAclRes.rows.filter((r: any) => /anon=|authenticated=|\{=/.test(r.default_acl || ''));

  console.log(`\n=== Total Public Tables: ${tableCount} ===`);
  console.log(tablesRes.rows.map((r: any) => r.tablename).join(', '));
  console.log(`Total Public Sequences: ${sequencesRes.rows.length}`);
  console.log(`Total Public RLS Policies: ${policiesRes.rows.length}`);
  console.log(`Tables without RLS enabled: ${rlsDisabled.length}`);
  console.log(`Anon/PUBLIC Table Grants Remaining: ${anonGrants.length}`);
  console.log(`Anon Function Executes Remaining: ${anonFuncs.length}`);
  console.log(`SECURITY DEFINER Functions Missing pg_temp: ${badSecDef.length}`);
  console.log(`Default ACLs Containing PUBLIC/anon/authenticated: ${badDefAcls.length}`);

  if (tableCount !== 57) throw new Error(`Expected 57 public tables, got ${tableCount}`);
  if (rlsDisabled.length > 0) throw new Error(`RLS disabled on: ${JSON.stringify(rlsDisabled)}`);
  if (anonGrants.length > 0) throw new Error(`Anon/PUBLIC table grants remain: ${JSON.stringify(anonGrants)}`);
  if (anonFuncs.length > 0) throw new Error(`Anon function executes remain: ${JSON.stringify(anonFuncs)}`);
  if (badSecDef.length > 0) throw new Error(`SECURITY DEFINER functions missing pg_temp: ${JSON.stringify(badSecDef)}`);
  if (badDefAcls.length > 0) throw new Error(`Unsafe default ACLs remain: ${JSON.stringify(badDefAcls)}`);

  // 11. Verify 4 Demo Organizations, Branches, Subscriptions & Profiles
  const demoOrgsRes = await db.query(`SELECT id, name, organization_code, subscription_plan_id, is_active FROM public.organizations ORDER BY id;`);
  const demoStoresRes = await db.query(`SELECT id, organization_id, code, name, is_headquarters, is_active FROM public.stores ORDER BY organization_id, id;`);
  const demoSubsRes = await db.query(`SELECT id, organization_id, plan_id, status, billing_interval FROM public.business_subscriptions ORDER BY organization_id;`);
  const demoProfilesRes = await db.query(`SELECT id, auth_user_id, user_code, organization_id, branch_id, email, role, is_active FROM public.user_profiles ORDER BY organization_id, id;`);

  const expectedOrgIds = ['org_apex_01', 'org_greenmart_01', 'org_slate_billing_01', 'org_slate_crm_01'];
  const foundOrgIds = demoOrgsRes.rows.map((r: any) => r.id);
  for (const orgId of expectedOrgIds) {
    if (!foundOrgIds.includes(orgId)) throw new Error(`Missing demo organization: ${orgId}`);
  }
  const nullAuthProfiles = demoProfilesRes.rows.filter((r: any) => ['sherin@slatepos.com', 'test1@gmail.com'].includes(r.email));
  if (nullAuthProfiles.length !== 2 || nullAuthProfiles.some((r: any) => r.auth_user_id !== null)) {
    throw new Error(`Expected sherin@slatepos.com and test1@gmail.com to have auth_user_id = NULL, got: ${JSON.stringify(nullAuthProfiles)}`);
  }

  const report = {
    totalMigrationsApplied: allFiles.length,
    migrations: allFiles,
    totalTables: tableCount,
    tables: tablesRes.rows,
    totalColumns: columnsRes.rows.length,
    columns: columnsRes.rows,
    totalIndexes: indexesRes.rows.length,
    indexes: indexesRes.rows,
    totalConstraints: constraintsRes.rows.length,
    constraints: constraintsRes.rows,
    triggers: triggersRes.rows,
    functions: functionsRes.rows,
    sequences: sequencesRes.rows,
    totalPolicies: policiesRes.rows.length,
    policies: policiesRes.rows,
    preRemediationTablePrivileges: preRemediationTablePrivs,
    postRemediationTablePrivileges: privsRes.rows,
    preRemediationDefaultAcls,
    postRemediationDefaultAcls: defAclRes.rows,
    demoTenants: {
      organizations: demoOrgsRes.rows,
      stores: demoStoresRes.rows,
      subscriptions: demoSubsRes.rows,
      userProfiles: demoProfilesRes.rows,
    },
  };

  fs.writeFileSync('scripts/schema_audit_output.json', JSON.stringify(report, null, 2));
  console.log(`✓ Demo tenants verified: ${demoOrgsRes.rows.length} orgs, ${demoStoresRes.rows.length} stores, ${demoSubsRes.rows.length} subscriptions, ${demoProfilesRes.rows.length} profiles`);
  console.log('✓ Successfully verified all assertions and wrote scripts/schema_audit_output.json');
}

run().catch(err => {
  console.error('Verification failed:', err);
  process.exit(1);
});
