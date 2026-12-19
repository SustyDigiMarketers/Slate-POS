/**
 * SLATE POS — Liveness & Readiness Probe Evaluation
 * Separates process liveness (HTTP 200 without downstream DB dependencies)
 * from strict readiness (HTTP 200 only when privileged server config is valid,
 * database connectivity is verified independently, and all required operational,
 * accounting, financial, and security tables are confirmed present).
 */

import {
  getPrivilegedServerSupabase,
  getPrivilegedServerSupabaseConfigStatus,
} from './subscriptionServer.js';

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

export const INTEGRITY_SCHEMA_TABLES = [
  'general_ledger',
  'accounting_posting_records',
  'financial_audit_logs',
  'sale_items',
  'sync_outbox_events',
  'document_sequences',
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

function isMissingTableError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || err.details || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('could not find the table') ||
    msg.includes('does not exist')
  );
}

function sanitizeDatabaseProbeError(err: any): string {
  if (!err) return 'Database connectivity check failed.';
  const code = String(err.code || '').toUpperCase();
  const rawMsg = String(err.message || err.details || err || '').toLowerCase();
  const status = Number(err.status || err.statusCode || 0);

  if (
    status === 401 ||
    status === 403 ||
    code === 'PGRST301' ||
    rawMsg.includes('invalid api key') ||
    rawMsg.includes('jwt') ||
    rawMsg.includes('unauthorized') ||
    rawMsg.includes('signature')
  ) {
    return 'Database authentication failed: verify SUPABASE_SERVICE_ROLE_KEY matches the configured Supabase project.';
  }

  if (code === '42501' || rawMsg.includes('permission denied')) {
    return 'Database privilege check failed: server role lacks required table access.';
  }

  if (
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    rawMsg.includes('enotfound') ||
    rawMsg.includes('err_name_not_resolved')
  ) {
    return 'Database DNS resolution failed for the configured Supabase project host.';
  }

  if (
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'ABORT_ERR' ||
    rawMsg.includes('timeout') ||
    rawMsg.includes('timed out') ||
    rawMsg.includes('fetch failed') ||
    rawMsg.includes('network')
  ) {
    return 'Database network connection or timeout error while contacting Supabase.';
  }

  if (status >= 500) {
    return 'Upstream Supabase service returned a temporary server error.';
  }

  return code
    ? `Database connectivity check failed (${code}).`
    : 'Database connectivity check failed.';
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
        service: 'Whalecy Finance & Accounting API',
        version: APP_RELEASE_VERSION,
      },
    };
  }

  const isInjectedClient = options.supabase !== undefined;
  const configStatus = isInjectedClient ? null : getPrivilegedServerSupabaseConfigStatus();
  const privilegedClient = isInjectedClient ? options.supabase : getPrivilegedServerSupabase();
  const hasPrivilegedKey =
    options.hasPrivilegedKey !== undefined ? options.hasPrivilegedKey : Boolean(privilegedClient);

  let databaseStatus: 'connected' | 'unconfigured' | 'error' = 'unconfigured';
  let schemaChecksExecuted = false;
  let accountingSchemaReady = false;
  let financialSchemaReady = false;
  let securitySchemaReady = false;
  let integritySchemaReady = false;
  let configurationError: string | undefined;
  let databaseError: string | undefined;
  const missingTables: string[] = [];
  const missingIntegrityTables: string[] = [];
  const unverifiedTables: string[] = [];

  // 1. Require valid privileged server client before testing DB or schema
  if (!hasPrivilegedKey || !privilegedClient) {
    configurationError =
      configStatus?.reason ||
      'Privileged server configuration is missing: SUPABASE_SERVICE_ROLE_KEY is required.';
    databaseStatus = 'unconfigured';

    return {
      statusCode: 503,
      body: {
        status: 'not_ready',
        mode: 'readiness',
        timestamp,
        service: 'Whalecy Finance & Accounting API',
        version: APP_RELEASE_VERSION,
        database: databaseStatus,
        privilegedServerConfigured: false,
        schemaChecksExecuted: false,
        accountingSchemaReady: false,
        financialSchemaReady: false,
        securitySchemaReady: false,
        missingTables: [],
        unverifiedTables: [],
        configurationError,
        projectConsistent: configStatus ? !configStatus.projectMismatch : true,
      },
    };
  }

  // 2. Test database connectivity independently BEFORE running schema table checks
  const anchorTable = REQUIRED_READINESS_TABLES[0]; // 'organizations'
  let anchorResponse: any;
  try {
    anchorResponse = await privilegedClient
      .from(anchorTable)
      .select('*', { head: true, count: 'exact' })
      .limit(1);
  } catch (err: any) {
    databaseStatus = 'error';
    databaseError = sanitizeDatabaseProbeError(err);
    return {
      statusCode: 503,
      body: {
        status: 'not_ready',
        mode: 'readiness',
        timestamp,
        service: 'Whalecy Finance & Accounting API',
        version: APP_RELEASE_VERSION,
        database: databaseStatus,
        privilegedServerConfigured: hasPrivilegedKey,
        schemaChecksExecuted: false,
        accountingSchemaReady: false,
        financialSchemaReady: false,
        securitySchemaReady: false,
        missingTables: [],
        unverifiedTables: [],
        databaseError,
        projectConsistent: configStatus ? !configStatus.projectMismatch : true,
      },
    };
  }

  if (anchorResponse?.error && !isMissingTableError(anchorResponse.error)) {
    databaseStatus = 'error';
    databaseError = sanitizeDatabaseProbeError(anchorResponse.error);
    return {
      statusCode: 503,
      body: {
        status: 'not_ready',
        mode: 'readiness',
        timestamp,
        service: 'Whalecy Finance & Accounting API',
        version: APP_RELEASE_VERSION,
        database: databaseStatus,
        privilegedServerConfigured: hasPrivilegedKey,
        schemaChecksExecuted: false,
        accountingSchemaReady: false,
        financialSchemaReady: false,
        securitySchemaReady: false,
        missingTables: [],
        unverifiedTables: [],
        databaseError,
        projectConsistent: configStatus ? !configStatus.projectMismatch : true,
      },
    };
  }

  // Connectivity succeeded (PostgreSQL/PostgREST answered). Now inspect required tables.
  if (anchorResponse?.error && isMissingTableError(anchorResponse.error)) {
    missingTables.push(anchorTable);
  }

  const remainingTables = REQUIRED_READINESS_TABLES.slice(1);
  try {
    const checks = await Promise.all(
      remainingTables.map((table) =>
        privilegedClient.from(table).select('*', { head: true, count: 'exact' }).limit(1)
      )
    );

    let hasMidScanError = false;
    remainingTables.forEach((table, idx) => {
      const res = checks[idx];
      if (res?.error) {
        if (isMissingTableError(res.error)) {
          missingTables.push(table);
        } else {
          hasMidScanError = true;
          unverifiedTables.push(table);
          if (!databaseError) {
            databaseError = sanitizeDatabaseProbeError(res.error);
          }
        }
      }
    });

    if (hasMidScanError) {
      databaseStatus = 'error';
      schemaChecksExecuted = false;
    } else {
      databaseStatus = 'connected';
      schemaChecksExecuted = true;
      accountingSchemaReady =
        !missingTables.includes('chart_of_accounts') && !missingTables.includes('journal_entries');
      financialSchemaReady =
        !missingTables.includes('bank_accounts') &&
        !missingTables.includes('supplier_bills') &&
        !missingTables.includes('customer_receipts');
      securitySchemaReady =
        !missingTables.includes('audit_logs') && !missingTables.includes('security_rate_limits');

      // Additive integrity-table probe (reports missing GL/outbox/sequence tables cleanly)
      try {
        const integrityChecks = await Promise.all(
          INTEGRITY_SCHEMA_TABLES.map((table) =>
            privilegedClient.from(table).select('*', { head: true, count: 'exact' }).limit(1)
          )
        );
        INTEGRITY_SCHEMA_TABLES.forEach((table, idx) => {
          const res = integrityChecks[idx];
          if (res?.error && isMissingTableError(res.error)) {
            missingIntegrityTables.push(table);
          }
        });
        integritySchemaReady = missingIntegrityTables.length === 0;
      } catch {
        integritySchemaReady = false;
      }
    }
  } catch (err: any) {
    databaseStatus = 'error';
    schemaChecksExecuted = false;
    databaseError = sanitizeDatabaseProbeError(err);
  }

  const ready =
    databaseStatus === 'connected' &&
    hasPrivilegedKey &&
    schemaChecksExecuted &&
    missingTables.length === 0;

  return {
    statusCode: ready ? 200 : 503,
    body: {
      status: ready ? 'ready' : 'not_ready',
      mode: 'readiness',
      timestamp,
      service: 'Whalecy Finance & Accounting API',
      version: APP_RELEASE_VERSION,
      database: databaseStatus,
      privilegedServerConfigured: hasPrivilegedKey,
      schemaChecksExecuted,
      accountingSchemaReady,
      financialSchemaReady,
      securitySchemaReady,
      integritySchemaReady,
      missingTables,
      missingIntegrityTables,
      unverifiedTables,
      ...(databaseError ? { databaseError } : {}),
      ...(configurationError ? { configurationError } : {}),
      projectConsistent: configStatus ? !configStatus.projectMismatch : true,
    },
  };
}
