import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

async function snapshotState(db: PGlite) {
  const tables = (await db.query(`
    SELECT tablename, rowsecurity
    FROM pg_tables
    WHERE schemaname = 'public'
    ORDER BY tablename;
  `)).rows;

  const policies = (await db.query(`
    SELECT tablename, policyname, permissive, roles::text, cmd, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
    ORDER BY tablename, policyname;
  `)).rows;

  const triggers = (await db.query(`
    SELECT n.nspname AS schema_name, c.relname AS table_name, t.tgname, pg_get_triggerdef(t.oid) AS def
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE NOT t.tgisinternal AND n.nspname IN ('public', 'auth')
    ORDER BY 1, 2, 3;
  `)).rows;

  const procs = (await db.query(`
    SELECT p.proname,
           pg_get_function_identity_arguments(p.oid) AS args,
           p.prosecdef,
           p.proconfig,
           has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
           has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
           has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
           has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec,
           md5(p.prosrc) AS prosrc_md5
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
    ORDER BY p.proname, args;
  `)).rows;

  const grants = (await db.query(`
    SELECT table_name, grantee, string_agg(privilege_type, ',' ORDER BY privilege_type) AS privs
    FROM information_schema.role_table_grants
    WHERE table_schema = 'public'
      AND grantee IN ('PUBLIC', 'anon', 'authenticated', 'service_role')
    GROUP BY table_name, grantee
    ORDER BY table_name, grantee;
  `)).rows;

  const defaultAcls = (await db.query(`
    SELECT pg_get_userbyid(d.defaclrole) AS grantor,
           d.defaclobjtype AS object_type,
           (SELECT string_agg(x, ',' ORDER BY x) FROM unnest(d.defaclacl::text[]) x) AS default_acl
    FROM pg_default_acl d
    JOIN pg_namespace n ON n.oid = d.defaclnamespace
    WHERE n.nspname = 'public'
    ORDER BY 1, 2;
  `)).rows;

  return { tables, policies, triggers, procs, grants, defaultAcls };
}

function diffSnapshots(labelA: string, snapA: any, labelB: string, snapB: any): string[] {
  const diffs: string[] = [];
  const keys = ['tables', 'policies', 'triggers', 'procs', 'grants', 'defaultAcls'] as const;
  for (const key of keys) {
    const aMap = new Map(snapA[key].map((item: any) => [JSON.stringify(Object.values(item).slice(0, 2)), item]));
    const bMap = new Map(snapB[key].map((item: any) => [JSON.stringify(Object.values(item).slice(0, 2)), item]));

    for (const [k, v] of aMap.entries()) {
      if (!bMap.has(k)) {
        diffs.push(`[${key}] Missing in ${labelB}: ${k}`);
      } else if (JSON.stringify(v) !== JSON.stringify(bMap.get(k))) {
        diffs.push(`[${key}] Mismatch on ${k}:\n  ${labelA}: ${JSON.stringify(v)}\n  ${labelB}: ${JSON.stringify(bMap.get(k))}`);
      }
    }
    for (const k of bMap.keys()) {
      if (!aMap.has(k)) {
        diffs.push(`[${key}] Extra in ${labelB}: ${k}`);
      }
    }
  }
  return diffs;
}

async function testRollbackAndParity() {
  console.log('=== Testing Full Migration Rollback & Forward Parity ===');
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

    CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid; $$ LANGUAGE sql STABLE;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS TEXT AS $$ SELECT COALESCE(current_setting('request.jwt.claim.role', true), 'anon'); $$ LANGUAGE sql STABLE;
    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS JSONB AS $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb; $$ LANGUAGE sql STABLE;
    CREATE OR REPLACE FUNCTION uuid_generate_v4() RETURNS UUID AS $$ SELECT gen_random_uuid(); $$ LANGUAGE sql STABLE;
    CREATE OR REPLACE FUNCTION extensions.uuid_generate_v4() RETURNS UUID AS $$ SELECT gen_random_uuid(); $$ LANGUAGE sql STABLE;

    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO PUBLIC, anon, authenticated, service_role;

    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO PUBLIC, anon, authenticated, service_role;
  `);

  const migrationsDir = path.resolve('supabase/migrations');
  const baseFiles = fs.readdirSync(migrationsDir)
    .filter(f => f.endsWith('.sql') && !f.endsWith('.down.sql') && !f.startsWith('20261210000001'))
    .sort();

  for (const f of baseFiles) {
    let sql = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    sql = sql.replace(
      /CREATE\s+EXTENSION\s+(IF\s+NOT\s+EXISTS\s+)?["']?[a-zA-Z0-9_\-]+["']?(\s+WITH\s+SCHEMA\s+[a-zA-Z0-9_]+)?\s*;?/gi,
      '-- [Supabase managed extension]'
    );
    await db.exec(sql);
  }
  console.log(`✓ Applied ${baseFiles.length} baseline migrations (through 20261210000000)`);

  const preUpSnap = await snapshotState(db);
  console.log(`  Snapshot pre-UP: ${preUpSnap.tables.length} tables, ${preUpSnap.policies.length} policies, ${preUpSnap.procs.length} functions, ${preUpSnap.grants.length} grant rows, ${preUpSnap.defaultAcls.length} default ACL rows`);

  // Apply UP migration (20261210000001)
  const upSql = fs.readFileSync(path.join(migrationsDir, '20261210000001_database_privileges_and_auth_remediation.sql'), 'utf8');
  await db.exec(upSql);
  const postUpSnap = await snapshotState(db);
  console.log(`✓ Applied 20261210000001 UP: ${postUpSnap.tables.length} tables, ${postUpSnap.policies.length} policies, ${postUpSnap.grants.length} grant rows`);

  // Apply DOWN migration (supabase/rollbacks/20261210000001.down.sql)
  const rollbacksDir = path.resolve('supabase/rollbacks');
  const downSql = fs.readFileSync(path.join(rollbacksDir, '20261210000001_database_privileges_and_auth_remediation.down.sql'), 'utf8');
  await db.exec(downSql);
  const postDownSnap = await snapshotState(db);
  console.log('✓ Executed 20261210000001 DOWN migration');

  const rollbackDiffs = diffSnapshots('pre-UP (20261210000000)', preUpSnap, 'post-DOWN', postDownSnap);
  if (rollbackDiffs.length > 0) {
    console.error('✗ Rollback parity mismatches detected:\n' + rollbackDiffs.join('\n'));
    process.exit(1);
  }
  console.log('✓ 100% Rollback Parity Verified (0 diffs across tables, policies, triggers, functions/search_path/ACLs, table grants, default ACLs)');

  // Re-apply UP migration
  await db.exec(upSql);
  const reUpSnap = await snapshotState(db);
  const forwardDiffs = diffSnapshots('first-UP', postUpSnap, 're-applied-UP', reUpSnap);
  if (forwardDiffs.length > 0) {
    console.error('✗ Forward re-application parity mismatches detected:\n' + forwardDiffs.join('\n'));
    process.exit(1);
  }
  console.log('✓ 100% Forward Re-Application Parity Verified (0 diffs)');
  console.log('=== Rollback and Forward Parity Test PASSED ===');
}

testRollbackAndParity().catch(err => {
  console.error('Rollback test failed:', err?.message || err);
  process.exit(1);
});
