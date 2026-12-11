import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

async function main() {
  console.log('=== Running Complete PostgreSQL Migration Stack in Isolated Disposable Engine ===');
  const db = new PGlite();

  // 1. Bootstrap standard Supabase roles and schemas
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE SCHEMA IF NOT EXISTS supabase_migrations;

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN
        CREATE ROLE supabase_admin NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'gateway_status_val') THEN
        CREATE TYPE gateway_status_val AS ENUM ('PENDING', 'SUCCESS', 'FAILED', 'VERIFIED');
      END IF;
    END $$;

    -- Minimal auth schema tables needed by triggers and FKs
    CREATE TABLE IF NOT EXISTS auth.users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email VARCHAR(255) UNIQUE,
      email_confirmed_at TIMESTAMPTZ,
      confirmed_at TIMESTAMPTZ,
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
    -- Minimal extension functions available natively or mapped
    CREATE OR REPLACE FUNCTION uuid_generate_v4() RETURNS UUID AS $$
      SELECT gen_random_uuid();
    $$ LANGUAGE sql STABLE;
    CREATE OR REPLACE FUNCTION extensions.uuid_generate_v4() RETURNS UUID AS $$
      SELECT gen_random_uuid();
    $$ LANGUAGE sql STABLE;
  `);

  console.log('✓ Bootstrapped Supabase emulation environment.');

  const migrationsDir = path.resolve('supabase/migrations');
  const allFiles = fs.readdirSync(migrationsDir).filter(f => f.endsWith('.sql') && !f.endsWith('.down.sql')).sort();

  console.log(`Found ${allFiles.length} migration files in sequence:`);

  for (const f of allFiles) {
    const filePath = path.join(migrationsDir, f);
    let sql = fs.readFileSync(filePath, 'utf8');
    // Supabase platform provides extensions (uuid-ossp, pgcrypto). Strip CREATE EXTENSION for WASM runner
    sql = sql.replace(/CREATE\s+EXTENSION\s+(IF\s+NOT\s+EXISTS\s+)?["']?[a-zA-Z0-9_\-]+["']?(\s+WITH\s+SCHEMA\s+[a-zA-Z0-9_]+)?\s*;?/gi, '-- [Supabase managed extension]');
    try {
      await db.exec(sql);
      console.log(`  ✓ Applied: ${f}`);
    } catch (err: any) {
      console.error(`  ✗ Error in ${f}:`, err.message);
      // Log more context if needed
      process.exit(1);
    }
  }

  // Inspect resulting tables
  const tablesRes = await db.query(`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename;
  `);
  console.log(`\n=== Total Public Tables in Dispatched Database: ${tablesRes.rows.length} ===`);
  console.log(tablesRes.rows.map((r: any) => r.tablename).join(', '));
}

main().catch(console.error);
