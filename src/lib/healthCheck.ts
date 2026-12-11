/**
 * SLATE POS — Liveness & Readiness Probe Evaluation
 * Separates process liveness (HTTP 200 without downstream DB dependencies)
 * from strict readiness (HTTP 200 only when Supabase + privileged service role + all
 * required operational, accounting, and security tables are reachable).
 */

import { getPrivilegedServerSupabase, getServerSupabase } from './subscriptionServer';

export const APP_RELEASE_VERSION = '2026.12.0';

export const REQUIRED_READINESS_TABLES = [
  'organizations',
  'stores',
  'user_profiles',
  'business_subscriptions',
  'subscription_plans',
  'products',
  'sales',
  'payments',
  'chart_of_accounts',
  'journal_entries',
  'bank_accounts',
  'supplier_bills',
  'customer_receipts',
  'audit_logs',
  'security_rate_limits',
] as const;

export type HealthProbeMode = 'liveness' | 'readiness';

export function resolveHealthProbeMode(params: {
  url?: string;
  query?: Record<string, string | string[] | undefined>;
}): HealthProbeMode {
  const rawCheck = params.query?.check ?? params.query?.mode;
  const queryVal = Array.isArray(rawCheck) ? rawCheck[0] : rawCheck;
  if (typeof queryVal === 'string') {
    const normalized = queryVal.trim().toLowerCase();
    if (normalized === 'liveness' || normalized === 'live') return 'liveness';
    if (normalized === 'readiness' || normalized === 'ready') return 'readiness';
  }

  const urlStr = String(params.url || '').toLowerCase();
  if (urlStr.includes('/live') || urlStr.includes('check=liveness') || urlStr.includes('mode=liveness')) {
    return 'liveness';
  }
  if (urlStr.includes('/ready') || urlStr.includes('check=readiness') || urlStr.includes('mode=readiness')) {
    return 'readiness';
  }

  return 'readiness';
}

export async function evaluateHealthProbe(
  options: {
    mode?: HealthProbeMode;
    supabase?: any;
    hasPrivilegedKey?: boolean;
  } = {}
): Promise<{ statusCode: number; body: Record<string, any> }> {
  const mode: HealthProbeMode = options.mode || 'readiness';
  const timestamp = new Date().toISOString();

  if (mode === 'liveness') {
    return {
      statusCode: 200,
      body: {
        status: 'alive',
        mode: 'liveness',
        timestamp,
        service: 'SLATE POS Finance & Accounting API',
        version: APP_RELEASE_VERSION,
      },
    };
  }

  const privilegedClient =
    options.supabase !== undefined ? options.supabase : getPrivilegedServerSupabase();
  const standardClient = options.supabase !== undefined ? options.supabase : getServerSupabase();
  const hasPrivilegedKey =
    options.hasPrivilegedKey !== undefined ? options.hasPrivilegedKey : Boolean(privilegedClient);
  const supabase = privilegedClient || standardClient;

  let databaseStatus: 'connected' | 'unconfigured' | 'error' = 'unconfigured';
  let accountingSchemaReady = false;
  let financialSchemaReady = false;
  let securitySchemaReady = false;
  const missingTables: string[] = [];

  if (supabase) {
    try {
      const checks = await Promise.all(
        REQUIRED_READINESS_TABLES.map((table) =>
          supabase.from(table).select('*', { head: true, count: 'exact' }).limit(1)
        )
      );

      let hasConnectionOrAuthFailure = false;
      REQUIRED_READINESS_TABLES.forEach((table, idx) => {
        const res = checks[idx];
        if (res?.error) {
          const code = String(res.error.code || '').toUpperCase();
          const msg = String(res.error.message || '').toLowerCase();
          if (
            code === '42P01' ||
            code === 'PGRST205' ||
            msg.includes('could not find the table') ||
            msg.includes('does not exist')
          ) {
            missingTables.push(table);
          } else {
            hasConnectionOrAuthFailure = true;
            missingTables.push(table);
          }
        }
      });

      databaseStatus = hasConnectionOrAuthFailure ? 'error' : 'connected';
      accountingSchemaReady =
        !missingTables.includes('chart_of_accounts') && !missingTables.includes('journal_entries');
      financialSchemaReady =
        !missingTables.includes('bank_accounts') &&
        !missingTables.includes('supplier_bills') &&
        !missingTables.includes('customer_receipts');
      securitySchemaReady =
        !missingTables.includes('audit_logs') && !missingTables.includes('security_rate_limits');
    } catch {
      databaseStatus = 'error';
    }
  }

  const ready =
    databaseStatus === 'connected' && hasPrivilegedKey && missingTables.length === 0;

  return {
    statusCode: ready ? 200 : 503,
    body: {
      status: ready ? 'ready' : 'not_ready',
      mode: 'readiness',
      timestamp,
      service: 'SLATE POS Finance & Accounting API',
      version: APP_RELEASE_VERSION,
      database: databaseStatus,
      privilegedServerConfigured: hasPrivilegedKey,
      accountingSchemaReady,
      financialSchemaReady,
      securitySchemaReady,
      missingTables,
    },
  };
}
