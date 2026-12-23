/**
 * SLATE POS — Authoritative Server-Side Accounting API Engine
 * Shared by Vercel Serverless Function (/api/accounting) and Express Dev/Node Server (server.ts).
 * Zero silent fake-empty data returns on failures; emits structured diagnostics with correlationId.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { hasAnyPermission, hasPermission, type GranularPermission } from './permissions.js';
import { ACCT_COLUMNS, ACCT_NESTED_COLUMNS } from './supabase/columns.js';

export const ACCOUNTING_ACTION_PERMISSION_MAP: Record<string, GranularPermission> = {
  POST_JOURNAL: 'JOURNAL_MANAGE',
  REVERSE_JOURNAL: 'JOURNAL_MANAGE',
  CREATE_JOURNAL: 'JOURNAL_MANAGE',
  UPSERT_COA: 'COA_MANAGE',
  DELETE_COA: 'COA_MANAGE',
  TOGGLE_PERIOD_LOCK: 'FISCAL_MANAGE',
  UPSERT_BUDGET: 'BUDGETS_MANAGE',
  REVISE_BUDGET: 'BUDGETS_MANAGE',
  APPROVE_BUDGET: 'BUDGETS_APPROVE',
  SAVE_RECONCILIATION: 'BANKING_RECONCILE',
  RECORD_BULK_BATCH: 'BULK_UPDATES_MANAGE',
  CREATE_DEBIT_NOTE: 'DEBIT_NOTES_MANAGE',
  APPROVE_DEBIT_NOTE: 'DEBIT_NOTES_MANAGE',
  CANCEL_DEBIT_NOTE: 'DEBIT_NOTES_MANAGE',
};

export interface AccountingWarningDetail {
  resource: string;
  code: string;
  message: string;
  correlationId: string;
}

export interface AccountingActorContext {
  organizationId: string;
  role: string;
  actorId: string;
  actorName: string;
  actorBranchId?: string | null;
}

export interface AccountingResponseEnvelope {
  status: number;
  body: Record<string, any>;
}

export function createAccountingCorrelationId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `acct_${Date.now().toString(36)}_${rand}`;
}

export function isRelationMissingError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || err.details || '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache') ||
    (msg.includes('relation') && msg.includes('does not exist'))
  );
}

export function isSchemaMissingError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || err.details || '').toLowerCase();
  return (
    isRelationMissingError(err) ||
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the')
  );
}

export function mapPgErrorResponse(
  err: any,
  fallbackMessage: string
): { status: number; error: string; message: string; code: string } {
  const code = String(err?.code || 'INTERNAL_ERROR');
  const msg = String(err?.message || fallbackMessage);
  const lower = msg.toLowerCase();
  if (isSchemaMissingError(err)) {
    return { status: 503, error: 'Schema Migration Pending', message: msg, code };
  }
  if (
    lower.includes('fetch failed') ||
    lower.includes('econnrefused') ||
    lower.includes('timeout') ||
    lower.includes('network') ||
    lower.includes('unavailable')
  ) {
    return { status: 503, error: 'Database Unavailable', message: msg, code };
  }
  if (code === '42501' || lower.includes('row-level security') || lower.includes('permission denied')) {
    return { status: 403, error: 'Forbidden', message: msg, code };
  }
  if (code === '23505') {
    return { status: 409, error: 'Duplicate Entry', message: msg, code };
  }
  if (code === '23503' || code === '23502' || code === '23514' || code === '22P02') {
    return { status: 400, error: 'Validation Error', message: msg, code };
  }
  return { status: 500, error: 'Accounting Error', message: msg, code };
}

function logAccountingDiagnostic(
  level: 'warn' | 'error',
  entry: {
    correlationId: string;
    method: string;
    resource?: string;
    action?: string;
    organizationId: string;
    operation: string;
    code?: string;
    message: string;
  }
): void {
  const payload = JSON.stringify({
    service: 'slate-accounting-api',
    timestamp: new Date().toISOString(),
    ...entry,
  });
  if (level === 'error') {
    console.error(payload);
  } else {
    console.warn(payload);
  }
}

async function executeAccountingSelect(params: {
  promise: PromiseLike<{ data: any; error: any }>;
  resource: string;
  required: boolean;
  organizationId: string;
  correlationId: string;
  warnings: string[];
  warningDetails: AccountingWarningDetail[];
}): Promise<any[]> {
  const { promise, resource, required, organizationId, correlationId, warnings, warningDetails } = params;
  const res = await promise;
  if (res?.error) {
    if (!required && isRelationMissingError(res.error)) {
      const code = String(res.error.code || 'PGRST205');
      const warnMsg = `${resource}: table or relationship unmigrated (${code})`;
      warnings.push(warnMsg);
      warningDetails.push({
        resource,
        code,
        message: res.error.message || warnMsg,
        correlationId,
      });
      logAccountingDiagnostic('warn', {
        correlationId,
        method: 'GET',
        resource,
        organizationId,
        operation: `select:${resource}`,
        code,
        message: res.error.message || warnMsg,
      });
      return [];
    }
    logAccountingDiagnostic('error', {
      correlationId,
      method: 'GET',
      resource,
      organizationId,
      operation: `select:${resource}`,
      code: String(res.error.code || 'QUERY_ERROR'),
      message: res.error.message || `Failed to load ${resource}`,
    });
    throw res.error;
  }
  return Array.isArray(res?.data) ? res.data : [];
}

async function executeAccountingSelectAll(params: {
  buildQuery: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: any }> | { data: any[] | null; error: any };
  resource: string;
  required: boolean;
  organizationId: string;
  correlationId: string;
  warnings: string[];
  warningDetails: AccountingWarningDetail[];
  pageSize?: number;
  maxRows?: number;
}): Promise<any[]> {
  const pageSize = Math.max(1, params.pageSize ?? 1000);
  const maxRows = params.maxRows !== undefined ? Math.max(1, params.maxRows) : Infinity;
  const rows: any[] = [];
  let from = 0;

  while (true) {
    const chunk = await executeAccountingSelect({
      promise: Promise.resolve(params.buildQuery(from, from + pageSize - 1)),
      resource: params.resource,
      required: params.required,
      organizationId: params.organizationId,
      correlationId: params.correlationId,
      warnings: params.warnings,
      warningDetails: params.warningDetails,
    });
    rows.push(...chunk);
    if (chunk.length < pageSize) break;
    from += pageSize;
    if (Number.isFinite(maxRows) && from >= maxRows) {
      throw new Error(
        `Accounting dataset "${params.resource}" exceeded configured safety ceiling (${maxRows} rows); refusing truncated response.`
      );
    }
  }

  return rows;
}

async function validateTenantBranch(
  supabase: SupabaseClient,
  orgId: string,
  branchId: string | null | undefined
): Promise<boolean> {
  if (!branchId || branchId === 'ALL' || branchId === 'main-branch') return true;
  const { data, error } = await supabase
    .from('stores')
    .select('id, is_active')
    .eq('id', branchId)
    .eq('organization_id', orgId)
    .maybeSingle();
  if (error) throw error;
  return Boolean(data && data.is_active !== false);
}

const VALID_GET_RESOURCES = new Set([
  'snapshot',
  'coa',
  'journals',
  'gl',
  'periods',
  'budgets',
  'reconciliations',
  'audit_logs',
  'debit_notes',
  'bulk_batches',
]);

export function hasAnyAccountingAccess(role: string | null | undefined): boolean {
  return hasAnyPermission(role, [
    'COA_MANAGE',
    'JOURNAL_MANAGE',
    'BUDGETS_MANAGE',
    'REPORTS_FINANCIAL_VIEW',
    'AUDIT_VIEW',
    'BANKING_RECONCILE',
    'BULK_UPDATES_MANAGE',
    'DEBIT_NOTES_MANAGE',
    'FISCAL_MANAGE',
    'TRANSACTIONS_VIEW',
  ]);
}

export async function executeAccountingGet(params: {
  supabase: SupabaseClient | null;
  actor: AccountingActorContext;
  resource?: string;
}): Promise<AccountingResponseEnvelope> {
  const correlationId = createAccountingCorrelationId();
  const { supabase, actor } = params;
  const resource = (params.resource || 'snapshot').trim() || 'snapshot';
  const orgId = actor.organizationId;

  if (!hasAnyAccountingAccess(actor.role)) {
    return {
      status: 403,
      body: {
        error: 'Forbidden',
        message: `Role ${actor.role} is unauthorized to access accounting endpoints.`,
        correlationId,
      },
    };
  }

  if (!supabase || !orgId) {
    return {
      status: 503,
      body: {
        error: 'Database Unavailable',
        message: 'Supabase service client is not configured on the server.',
        correlationId,
      },
    };
  }

  if (!VALID_GET_RESOURCES.has(resource)) {
    return {
      status: 400,
      body: {
        error: 'Validation Error',
        message: `Unsupported accounting resource "${resource}".`,
        correlationId,
      },
    };
  }

  const warnings: string[] = [];
  const warningDetails: AccountingWarningDetail[] = [];

  try {
    if (resource === 'coa') {
      if (!hasAnyPermission(actor.role, ['COA_MANAGE', 'JOURNAL_MANAGE', 'REPORTS_FINANCIAL_VIEW'])) {
        return { status: 403, body: { error: 'Forbidden', message: 'Missing Chart of Accounts permission.', correlationId } };
      }
      const data = await executeAccountingSelect({
        promise: supabase.from('chart_of_accounts').select(ACCT_COLUMNS.chartOfAccounts).eq('organization_id', orgId).order('code', { ascending: true }),
        resource: 'chart_of_accounts',
        required: true,
        organizationId: orgId,
        correlationId,
        warnings,
        warningDetails,
      });
      return { status: 200, body: { status: 'success', data, warnings, warningDetails, correlationId } };
    }

    if (resource === 'journals') {
      if (!hasAnyPermission(actor.role, ['JOURNAL_MANAGE', 'REPORTS_FINANCIAL_VIEW', 'TRANSACTIONS_VIEW'])) {
        return { status: 403, body: { error: 'Forbidden', message: 'Missing Journal view permission.', correlationId } };
      }
      const data = await executeAccountingSelectAll({
        buildQuery: (from, to) =>
          supabase
            .from('journal_entries')
            .select(ACCT_NESTED_COLUMNS.journalsWithLines)
            .eq('organization_id', orgId)
            .order('entry_date', { ascending: false })
            .order('created_at', { ascending: false })
            .range(from, to),
        resource: 'journal_entries',
        required: true,
        organizationId: orgId,
        correlationId,
        warnings,
        warningDetails,
      });
      return { status: 200, body: { status: 'success', data, warnings, warningDetails, correlationId } };
    }

    if (resource === 'gl') {
      if (!hasAnyPermission(actor.role, ['JOURNAL_MANAGE', 'REPORTS_FINANCIAL_VIEW', 'TRANSACTIONS_VIEW'])) {
        return { status: 403, body: { error: 'Forbidden', message: 'Missing General Ledger view permission.', correlationId } };
      }
      const data = await executeAccountingSelectAll({
        buildQuery: (from, to) =>
          supabase
            .from('general_ledger')
            .select(ACCT_COLUMNS.generalLedger)
            .eq('organization_id', orgId)
            .order('entry_date', { ascending: false })
            .order('created_at', { ascending: false })
            .range(from, to),
        resource: 'general_ledger',
        required: true,
        organizationId: orgId,
        correlationId,
        warnings,
        warningDetails,
      });
      return { status: 200, body: { status: 'success', data, warnings, warningDetails, correlationId } };
    }

    if (resource === 'periods') {
      if (!hasAnyPermission(actor.role, ['COA_MANAGE', 'JOURNAL_MANAGE', 'REPORTS_FINANCIAL_VIEW', 'FISCAL_MANAGE'])) {
        return { status: 403, body: { error: 'Forbidden', message: 'Missing Fiscal Periods view permission.', correlationId } };
      }
      const data = await executeAccountingSelect({
        promise: supabase.from('accounting_periods').select(ACCT_COLUMNS.accountingPeriods).eq('organization_id', orgId).order('start_date'),
        resource: 'accounting_periods',
        required: true,
        organizationId: orgId,
        correlationId,
        warnings,
        warningDetails,
      });
      return { status: 200, body: { status: 'success', data, warnings, warningDetails, correlationId } };
    }

    if (resource === 'budgets') {
      if (!hasAnyPermission(actor.role, ['BUDGETS_MANAGE', 'REPORTS_FINANCIAL_VIEW'])) {
        return { status: 403, body: { error: 'Forbidden', message: 'Missing Budgets permission.', correlationId } };
      }
      const data = await executeAccountingSelect({
        promise: supabase.from('budgets').select(ACCT_NESTED_COLUMNS.budgetsWithLines).eq('organization_id', orgId).order('created_at', { ascending: false }),
        resource: 'budgets',
        required: true,
        organizationId: orgId,
        correlationId,
        warnings,
        warningDetails,
      });
      return { status: 200, body: { status: 'success', data, warnings, warningDetails, correlationId } };
    }

    if (resource === 'reconciliations') {
      if (!hasPermission(actor.role, 'BANKING_RECONCILE')) {
        return { status: 403, body: { error: 'Forbidden', message: 'Missing Bank Reconciliation permission.', correlationId } };
      }
      const data = await executeAccountingSelect({
        promise: supabase.from('bank_reconciliations').select(ACCT_COLUMNS.bankReconciliation).eq('organization_id', orgId).order('statement_date', { ascending: false }).limit(50),
        resource: 'bank_reconciliations',
        required: true,
        organizationId: orgId,
        correlationId,
        warnings,
        warningDetails,
      });
      return { status: 200, body: { status: 'success', data, warnings, warningDetails, correlationId } };
    }

    if (resource === 'audit_logs') {
      if (!hasPermission(actor.role, 'AUDIT_VIEW')) {
        return { status: 403, body: { error: 'Forbidden', message: 'Missing Audit Logs permission.', correlationId } };
      }
      const data = await executeAccountingSelect({
        promise: supabase.from('financial_audit_logs').select(ACCT_COLUMNS.financialAuditLog).eq('organization_id', orgId).order('created_at', { ascending: false }).limit(150),
        resource: 'financial_audit_logs',
        required: true,
        organizationId: orgId,
        correlationId,
        warnings,
        warningDetails,
      });
      return { status: 200, body: { status: 'success', data, warnings, warningDetails, correlationId } };
    }

    if (resource === 'debit_notes') {
      if (!hasPermission(actor.role, 'DEBIT_NOTES_MANAGE')) {
        return { status: 403, body: { error: 'Forbidden', message: 'Missing Debit Notes permission.', correlationId } };
      }
      const data = await executeAccountingSelectAll({
        buildQuery: (from, to) =>
          supabase
            .from('debit_notes')
            .select(ACCT_NESTED_COLUMNS.debitNotesWithItems)
            .eq('organization_id', orgId)
            .order('created_at', { ascending: false })
            .range(from, to),
        resource: 'debit_notes',
        required: true,
        organizationId: orgId,
        correlationId,
        warnings,
        warningDetails,
      });
      return { status: 200, body: { status: 'success', data, warnings, warningDetails, correlationId } };
    }

    if (resource === 'bulk_batches') {
      if (!hasPermission(actor.role, 'BULK_UPDATES_MANAGE')) {
        return { status: 403, body: { error: 'Forbidden', message: 'Missing Bulk Updates permission.', correlationId } };
      }
      const data = await executeAccountingSelect({
        promise: supabase.from('bulk_import_batches').select(ACCT_NESTED_COLUMNS.bulkBatchesWithErrors).eq('organization_id', orgId).order('created_at', { ascending: false }).limit(100),
        resource: 'bulk_import_batches',
        required: true,
        organizationId: orgId,
        correlationId,
        warnings,
        warningDetails,
      });
      return { status: 200, body: { status: 'success', data, warnings, warningDetails, correlationId } };
    }

    // Default composite snapshot: core double-entry tables are REQUIRED; secondary tables warn if unmigrated
    const canReadFinance = hasAnyPermission(actor.role, ['COA_MANAGE', 'JOURNAL_MANAGE', 'REPORTS_FINANCIAL_VIEW', 'TRANSACTIONS_VIEW']);
    const canReadBudgets = hasAnyPermission(actor.role, ['BUDGETS_MANAGE', 'REPORTS_FINANCIAL_VIEW']);
    const canReadRecon = hasPermission(actor.role, 'BANKING_RECONCILE');
    const canReadAudit = hasPermission(actor.role, 'AUDIT_VIEW');
    const canReadDebitNotes = hasPermission(actor.role, 'DEBIT_NOTES_MANAGE');
    const canReadBulk = hasPermission(actor.role, 'BULK_UPDATES_MANAGE');

    const [
      chartOfAccounts,
      accountingPeriods,
      journalEntries,
      generalLedger,
      budgets,
      bankReconciliations,
      financialAuditLogs,
      debitNotes,
      bulkImportBatches,
    ] = await Promise.all([
      canReadFinance
        ? executeAccountingSelect({
            promise: supabase.from('chart_of_accounts').select(ACCT_COLUMNS.chartOfAccounts).eq('organization_id', orgId).order('code'),
            resource: 'chart_of_accounts',
            required: true,
            organizationId: orgId,
            correlationId,
            warnings,
            warningDetails,
          })
        : Promise.resolve([]),
      canReadFinance || hasPermission(actor.role, 'FISCAL_MANAGE')
        ? executeAccountingSelect({
            promise: supabase.from('accounting_periods').select(ACCT_COLUMNS.accountingPeriods).eq('organization_id', orgId).order('start_date'),
            resource: 'accounting_periods',
            required: false,
            organizationId: orgId,
            correlationId,
            warnings,
            warningDetails,
          })
        : Promise.resolve([]),
      canReadFinance
        ? executeAccountingSelectAll({
            buildQuery: (from, to) =>
              supabase
                .from('journal_entries')
                .select(ACCT_NESTED_COLUMNS.journalsWithLines)
                .eq('organization_id', orgId)
                .order('entry_date', { ascending: false })
                .order('created_at', { ascending: false })
                .range(from, to),
            resource: 'journal_entries',
            required: true,
            organizationId: orgId,
            correlationId,
            warnings,
            warningDetails,
          })
        : Promise.resolve([]),
      canReadFinance
        ? executeAccountingSelectAll({
            buildQuery: (from, to) =>
              supabase
                .from('general_ledger')
                .select(ACCT_COLUMNS.generalLedger)
                .eq('organization_id', orgId)
                .order('entry_date', { ascending: false })
                .order('created_at', { ascending: false })
                .range(from, to),
            resource: 'general_ledger',
            required: true,
            organizationId: orgId,
            correlationId,
            warnings,
            warningDetails,
          })
        : Promise.resolve([]),
      canReadBudgets
        ? executeAccountingSelect({
            promise: supabase.from('budgets').select(ACCT_NESTED_COLUMNS.budgetsWithLines).eq('organization_id', orgId).order('created_at', { ascending: false }),
            resource: 'budgets',
            required: false,
            organizationId: orgId,
            correlationId,
            warnings,
            warningDetails,
          })
        : Promise.resolve([]),
      canReadRecon
        ? executeAccountingSelect({
            promise: supabase.from('bank_reconciliations').select(ACCT_COLUMNS.bankReconciliation).eq('organization_id', orgId).order('statement_date', { ascending: false }).limit(50),
            resource: 'bank_reconciliations',
            required: false,
            organizationId: orgId,
            correlationId,
            warnings,
            warningDetails,
          })
        : Promise.resolve([]),
      canReadAudit
        ? executeAccountingSelect({
            promise: supabase.from('financial_audit_logs').select(ACCT_COLUMNS.financialAuditLog).eq('organization_id', orgId).order('created_at', { ascending: false }).limit(150),
            resource: 'financial_audit_logs',
            required: false,
            organizationId: orgId,
            correlationId,
            warnings,
            warningDetails,
          })
        : Promise.resolve([]),
      canReadDebitNotes
        ? executeAccountingSelectAll({
            buildQuery: (from, to) =>
              supabase
                .from('debit_notes')
                .select(ACCT_NESTED_COLUMNS.debitNotesWithItems)
                .eq('organization_id', orgId)
                .order('created_at', { ascending: false })
                .range(from, to),
            resource: 'debit_notes',
            required: false,
            organizationId: orgId,
            correlationId,
            warnings,
            warningDetails,
          })
        : Promise.resolve([]),
      canReadBulk
        ? executeAccountingSelect({
            promise: supabase.from('bulk_import_batches').select(ACCT_NESTED_COLUMNS.bulkBatchesWithErrors).eq('organization_id', orgId).order('created_at', { ascending: false }).limit(100),
            resource: 'bulk_import_batches',
            required: false,
            organizationId: orgId,
            correlationId,
            warnings,
            warningDetails,
          })
        : Promise.resolve([]),
    ]);

    return {
      status: 200,
      body: {
        status: warnings.length > 0 ? 'partial' : 'success',
        partial: warnings.length > 0,
        correlationId,
        data: {
          chartOfAccounts,
          accountingPeriods,
          journalEntries,
          generalLedger,
          budgets,
          bankReconciliations,
          financialAuditLogs,
          debitNotes,
          bulkImportBatches,
        },
        warnings,
        warningDetails,
      },
    };
  } catch (err: any) {
    const mapped = mapPgErrorResponse(err, 'Unable to load accounting snapshot.');
    logAccountingDiagnostic('error', {
      correlationId,
      method: 'GET',
      resource,
      organizationId: orgId,
      operation: `get:${resource}`,
      code: mapped.code,
      message: mapped.message,
    });
    return {
      status: mapped.status,
      body: {
        error: mapped.error,
        message: mapped.message,
        code: mapped.code,
        correlationId,
      },
    };
  }
}

export async function executeAccountingPost(params: {
  supabase: SupabaseClient | null;
  actor: AccountingActorContext;
  body: any;
}): Promise<AccountingResponseEnvelope> {
  const correlationId = createAccountingCorrelationId();
  const { supabase, actor, body } = params;
  const orgId = actor.organizationId;
  const actorId = actor.actorId || 'system';
  const actorName = actor.actorName || 'Accountant';

  if (!hasAnyAccountingAccess(actor.role)) {
    return {
      status: 403,
      body: {
        error: 'Forbidden',
        message: `Role ${actor.role} is unauthorized to access accounting endpoints.`,
        correlationId,
      },
    };
  }

  if (!supabase || !orgId) {
    return {
      status: 503,
      body: {
        error: 'Database Unavailable',
        message: 'Supabase service client is not configured on the server.',
        correlationId,
      },
    };
  }

  const { action, payload } = body || {};
  if (!action || typeof action !== 'string') {
    return {
      status: 400,
      body: { error: 'Validation Error', message: 'Action is required.', correlationId },
    };
  }

  if (action === 'AUDIT_LOG') {
    if (
      !hasAnyPermission(actor.role, [
        'AUDIT_VIEW',
        'JOURNAL_MANAGE',
        'COA_MANAGE',
        'BUDGETS_MANAGE',
        'DEBIT_NOTES_MANAGE',
        'BANKING_RECONCILE',
        'BULK_UPDATES_MANAGE',
        'FISCAL_MANAGE',
      ])
    ) {
      return {
        status: 403,
        body: { error: 'Forbidden', message: `Role ${actor.role} cannot write financial audit logs.`, correlationId },
      };
    }
  } else if (ACCOUNTING_ACTION_PERMISSION_MAP[action]) {
    if (!hasPermission(actor.role, ACCOUNTING_ACTION_PERMISSION_MAP[action])) {
      return {
        status: 403,
        body: {
          error: 'Forbidden',
          message: `Role ${actor.role} lacks required permission (${ACCOUNTING_ACTION_PERMISSION_MAP[action]}) for ${action}.`,
          correlationId,
        },
      };
    }
  } else {
    return {
      status: 400,
      body: { error: 'Unsupported Action', message: `Unknown accounting action: ${action}`, correlationId },
    };
  }

  const safeBranchOrNull = (raw: string | null | undefined) =>
    raw && raw !== 'ALL' && raw !== 'main-branch' ? raw : null;

  try {
    if (payload?.branchId && payload.branchId !== 'ALL' && payload.branchId !== 'main-branch') {
      const validBranch = await validateTenantBranch(supabase, orgId, payload.branchId);
      if (!validBranch) {
        return {
          status: 400,
          body: {
            error: 'Validation Error',
            message: `Branch ${payload.branchId} does not belong to organization ${orgId} or is inactive.`,
            correlationId,
          },
        };
      }
    }

    if (action === 'POST_JOURNAL') {
      const journalId = payload?.journalId;
      if (!journalId) {
        return { status: 400, body: { error: 'Validation Error', message: 'journalId is required.', correlationId } };
      }

      const { data: existing, error: checkErr } = await supabase
        .from('journal_entries')
        .select('id, organization_id')
        .eq('id', journalId)
        .eq('organization_id', orgId)
        .maybeSingle();

      if (checkErr) throw checkErr;
      if (!existing) {
        return { status: 404, body: { error: 'Not Found', message: 'Journal entry not found for this organization.', correlationId } };
      }

      const { data, error } = await supabase.rpc('post_journal_entry_atomic', {
        p_journal_id: journalId,
        p_actor_id: actorId,
      });
      if (error) {
        return { status: 400, body: { error: 'Posting Rejected', message: error.message, correlationId } };
      }
      return { status: 200, body: { status: 'success', data, correlationId } };
    }

    if (action === 'REVERSE_JOURNAL') {
      const journalId = payload?.journalId;
      const reason = payload?.reason || 'Reversal posted via API';
      if (!journalId) {
        return { status: 400, body: { error: 'Validation Error', message: 'journalId is required.', correlationId } };
      }

      const { data: existing, error: checkErr } = await supabase
        .from('journal_entries')
        .select('id, organization_id')
        .eq('id', journalId)
        .eq('organization_id', orgId)
        .maybeSingle();

      if (checkErr) throw checkErr;
      if (!existing) {
        return { status: 404, body: { error: 'Not Found', message: 'Journal entry not found for this organization.', correlationId } };
      }

      const { data, error } = await supabase.rpc('reverse_journal_entry_atomic', {
        p_journal_id: journalId,
        p_reason: reason,
        p_actor_id: actorId,
      });
      if (error) {
        return { status: 400, body: { error: 'Reversal Rejected', message: error.message, correlationId } };
      }
      return { status: 200, body: { status: 'success', data, correlationId } };
    }

    if (action === 'UPSERT_COA') {
      const acct = payload;
      if (!acct?.id || !acct?.code || !acct?.name || !acct?.accountClass) {
        return {
          status: 400,
          body: { error: 'Validation Error', message: 'Missing required Chart of Accounts fields.', correlationId },
        };
      }
      const { data, error } = await supabase
        .from('chart_of_accounts')
        .upsert({
          id: acct.id,
          organization_id: orgId,
          branch_id: acct.branchId || 'ALL',
          code: acct.code,
          name: acct.name,
          account_class: acct.accountClass,
          account_group: acct.accountGroup || 'General',
          parent_account_id: acct.parentAccountId || null,
          parent_code: acct.parentCode || null,
          normal_balance: acct.normalBalance || (acct.accountClass === 'ASSET' || acct.accountClass === 'EXPENSE' ? 'DEBIT' : 'CREDIT'),
          opening_balance: Number(acct.openingBalance || 0),
          current_balance: Number(acct.currentBalance || 0),
          tax_applicable: Boolean(acct.taxApplicable),
          gst_tag: acct.gstTag && acct.gstTag !== 'NONE' ? acct.gstTag : null,
          is_system: Boolean(acct.isSystem),
          is_active: acct.isActive !== false,
          description: acct.description || null,
          updated_at: new Date().toISOString(),
        })
        .select(ACCT_COLUMNS.chartOfAccounts)
        .single();

      if (error) throw error;
      return { status: 200, body: { status: 'success', data, correlationId } };
    }

    if (action === 'DELETE_COA') {
      const accountId = payload?.accountId;
      if (!accountId) {
        return { status: 400, body: { error: 'Validation Error', message: 'accountId is required.', correlationId } };
      }
      const { data: acct, error: fetchErr } = await supabase
        .from('chart_of_accounts')
        .select('id, is_system')
        .eq('id', accountId)
        .eq('organization_id', orgId)
        .maybeSingle();

      if (fetchErr) throw fetchErr;
      if (!acct) {
        return { status: 404, body: { error: 'Not Found', message: 'Ledger account not found for this organization.', correlationId } };
      }
      if (acct.is_system) {
        return { status: 400, body: { error: 'Protected Account', message: 'System control accounts cannot be deleted.', correlationId } };
      }

      const { count: glCount, error: glCountErr } = await supabase
        .from('general_ledger')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .eq('account_id', accountId);
      if (glCountErr) throw glCountErr;

      if ((glCount || 0) > 0) {
        return {
          status: 409,
          body: {
            error: 'Account In Use',
            message: 'Cannot delete ledger account with posted general ledger entries.',
            correlationId,
          },
        };
      }

      const { error: delErr } = await supabase
        .from('chart_of_accounts')
        .delete()
        .eq('id', accountId)
        .eq('organization_id', orgId);

      if (delErr) throw delErr;
      return { status: 200, body: { status: 'success', data: { deletedId: accountId }, correlationId } };
    }

    if (action === 'CREATE_JOURNAL') {
      const je = payload;
      if (!je?.id || !je?.journalNumber || !Array.isArray(je?.lines) || je.lines.length < 2) {
        return {
          status: 400,
          body: { error: 'Validation Error', message: 'Journal entry requires id, journalNumber, and at least 2 lines.', correlationId },
        };
      }
      const totalDebit = Math.round(je.lines.reduce((s: number, l: any) => s + Number(l.debit || 0), 0) * 100) / 100;
      const totalCredit = Math.round(je.lines.reduce((s: number, l: any) => s + Number(l.credit || 0), 0) * 100) / 100;
      if (totalDebit <= 0 || Math.abs(totalDebit - totalCredit) > 0.009) {
        return {
          status: 400,
          body: {
            error: 'Unbalanced Journal',
            message: `Debits (${totalDebit}) must equal Credits (${totalCredit}) and be greater than zero.`,
            correlationId,
          },
        };
      }

      const safeBranchId = safeBranchOrNull(je.branchId) || safeBranchOrNull(actor.actorBranchId);

      const { error: jeErr } = await supabase.from('journal_entries').upsert({
        id: je.id,
        organization_id: orgId,
        branch_id: safeBranchId,
        journal_number: je.journalNumber,
        entry_date: je.entryDate || new Date().toISOString().slice(0, 10),
        reference_number: je.referenceNumber || null,
        narration: je.narration || 'Manual Journal Entry',
        status: 'DRAFT',
        source_type: je.sourceType || 'MANUAL_JOURNAL',
        source_id: je.sourceId || null,
        idempotency_key: je.idempotencyKey || null,
        total_debit: totalDebit,
        total_credit: totalCredit,
        created_by: actorId,
        created_by_name: actorName,
        updated_at: new Date().toISOString(),
      });
      if (jeErr) throw jeErr;

      const { error: delLinesErr } = await supabase.from('journal_entry_lines').delete().eq('journal_entry_id', je.id);
      if (delLinesErr) throw delLinesErr;

      const lineRows = je.lines.map((l: any, idx: number) => ({
        id: l.id || `${je.id}_l${idx + 1}`,
        journal_entry_id: je.id,
        organization_id: orgId,
        account_id: l.accountId,
        account_code: l.accountCode,
        account_name: l.accountName,
        description: l.description || null,
        debit: Number(l.debit || 0),
        credit: Number(l.credit || 0),
        party_type: l.partyType || null,
        party_id: l.partyId || null,
        party_name: l.partyName || null,
        tax_code: l.taxCode || null,
        line_order: idx + 1,
      }));
      const { error: lineErr } = await supabase.from('journal_entry_lines').insert(lineRows);
      if (lineErr) throw lineErr;

      if (je.postImmediately) {
        const { data: posted, error: postErr } = await supabase.rpc('post_journal_entry_atomic', {
          p_journal_id: je.id,
          p_actor_id: actorId,
        });
        if (postErr) {
          return { status: 400, body: { error: 'Posting Rejected', message: postErr.message, correlationId } };
        }
        return { status: 201, body: { status: 'success', data: posted, correlationId } };
      }

      return { status: 201, body: { status: 'success', data: { journalId: je.id, status: 'DRAFT' }, correlationId } };
    }

    if (action === 'TOGGLE_PERIOD_LOCK') {
      const { periodId, fiscalYear, name, startDate, endDate, lock } = payload || {};
      if (!periodId) {
        return { status: 400, body: { error: 'Validation Error', message: 'periodId is required.', correlationId } };
      }
      const now = new Date().toISOString();
      const isLocked = Boolean(lock);

      if (fiscalYear && name && startDate && endDate) {
        const { data, error } = await supabase
          .from('accounting_periods')
          .upsert({
            id: periodId,
            organization_id: orgId,
            fiscal_year: fiscalYear,
            name,
            start_date: startDate,
            end_date: endDate,
            is_locked: isLocked,
            status: isLocked ? 'LOCKED' : 'OPEN',
            locked_by: isLocked ? actorId : null,
            locked_at: isLocked ? now : null,
            updated_at: now,
          })
          .select(ACCT_COLUMNS.accountingPeriods)
          .single();
        if (error) throw error;
        return { status: 200, body: { status: 'success', data, correlationId } };
      }

      const { data, error } = await supabase
        .from('accounting_periods')
        .update({
          is_locked: isLocked,
          status: isLocked ? 'LOCKED' : 'OPEN',
          locked_by: isLocked ? actorId : null,
          locked_at: isLocked ? now : null,
          updated_at: now,
        })
        .eq('id', periodId)
        .eq('organization_id', orgId)
        .select(ACCT_COLUMNS.accountingPeriods)
        .maybeSingle();

      if (error) throw error;
      return { status: 200, body: { status: 'success', data, correlationId } };
    }

    if (action === 'UPSERT_BUDGET' || action === 'REVISE_BUDGET') {
      const b = payload;
      if (!b?.id || !b?.name || !b?.fiscalYear || !b?.startDate || !b?.endDate) {
        return {
          status: 400,
          body: { error: 'Validation Error', message: 'Budget id, name, fiscalYear, startDate, and endDate are required.', correlationId },
        };
      }
      const now = new Date().toISOString();
      const { data: savedBudget, error: bErr } = await supabase
        .from('budgets')
        .upsert({
          id: b.id,
          organization_id: orgId,
          branch_id: b.branchId || 'ALL',
          name: b.name,
          fiscal_year: b.fiscalYear,
          period_type: b.periodType || 'ANNUAL',
          start_date: b.startDate,
          end_date: b.endDate,
          status: action === 'REVISE_BUDGET' ? 'REVISED' : (b.status || 'DRAFT'),
          version: Array.isArray(b.revisions) ? b.revisions.length + 1 : 1,
          total_planned_revenue: Number(b.totalPlannedRevenue || 0),
          total_planned_expense: Number(b.totalPlannedExpense || 0),
          total_planned_capex: Number(b.totalPlannedCapex || 0),
          revisions: Array.isArray(b.revisions) ? b.revisions : [],
          created_by: b.createdBy || actorId,
          created_by_name: actorName,
          approved_by: b.approvedBy || null,
          approved_at: b.approvedAt || null,
          updated_at: now,
        })
        .select(ACCT_COLUMNS.budgetHeader)
        .single();
      if (bErr) throw bErr;

      const { error: delBudgetLinesErr } = await supabase.from('budget_lines').delete().eq('budget_id', b.id).eq('organization_id', orgId);
      if (delBudgetLinesErr) throw delBudgetLinesErr;

      if (Array.isArray(b.lines) && b.lines.length > 0) {
        const rows = b.lines.map((l: any, idx: number) => ({
          id: l.id || `${b.id}_bl_${idx + 1}`,
          budget_id: b.id,
          organization_id: orgId,
          account_id: l.accountId,
          account_code: l.accountCode,
          account_name: l.accountName,
          account_class: l.accountClass,
          category: l.category || 'EXPENSE',
          period_label: b.periodType || 'ANNUAL',
          planned_amount: Number(l.plannedAmount || 0),
          notes: l.notes || null,
        }));
        const { error: blErr } = await supabase.from('budget_lines').insert(rows);
        if (blErr) throw blErr;
      }

      return { status: 200, body: { status: 'success', data: savedBudget, correlationId } };
    }

    if (action === 'APPROVE_BUDGET') {
      const budgetId = payload?.budgetId;
      if (!budgetId) {
        return { status: 400, body: { error: 'Validation Error', message: 'budgetId is required.', correlationId } };
      }
      const now = new Date().toISOString();
      const { data, error } = await supabase
        .from('budgets')
        .update({
          status: 'APPROVED',
          approved_by: actorId,
          approved_by_name: actorName,
          approved_at: now,
          updated_at: now,
        })
        .eq('id', budgetId)
        .eq('organization_id', orgId)
        .select(ACCT_COLUMNS.budgetHeader)
        .maybeSingle();

      if (error) throw error;
      return { status: 200, body: { status: 'success', data, correlationId } };
    }

    if (action === 'SAVE_RECONCILIATION') {
      const r = payload;
      if (!r?.id || !r?.bankAccountId || !r?.statementDate) {
        return {
          status: 400,
          body: { error: 'Validation Error', message: 'Reconciliation id, bankAccountId, and statementDate are required.', correlationId },
        };
      }
      const { data, error } = await supabase
        .from('bank_reconciliations')
        .upsert({
          id: r.id,
          organization_id: orgId,
          branch_id: safeBranchOrNull(r.branchId),
          bank_account_id: r.bankAccountId,
          bank_account_name: r.bankAccountName || 'Bank Account',
          statement_date: r.statementDate,
          statement_closing_balance: Number(r.statementClosingBalance || 0),
          book_closing_balance: Number(r.bookBalance ?? r.bookClosingBalance ?? 0),
          cleared_balance: Number(r.clearedBalance || 0),
          difference: Number(r.variance ?? r.difference ?? 0),
          matched_transaction_ids: Array.isArray(r.clearedTransactionIds) ? r.clearedTransactionIds : [],
          adjustment_journal_id: r.adjustmentJournalId || null,
          status: r.status || 'RECONCILED',
          notes: r.notes || null,
          reconciled_by: actorId,
          reconciled_by_name: actorName,
        })
        .select(ACCT_COLUMNS.bankReconciliation)
        .single();

      if (error) throw error;
      return { status: 200, body: { status: 'success', data, correlationId } };
    }

    if (action === 'RECORD_BULK_BATCH') {
      const b = payload;
      if (!b?.id || !b?.entityType || !b?.fileName) {
        return {
          status: 400,
          body: { error: 'Validation Error', message: 'Batch id, entityType, and fileName are required.', correlationId },
        };
      }
      const { data: savedBatch, error: batchErr } = await supabase
        .from('bulk_import_batches')
        .upsert({
          id: b.id,
          organization_id: orgId,
          branch_id: safeBranchOrNull(b.branchId),
          target: b.entityType,
          file_name: b.fileName,
          total_rows: Number(b.totalRows || 0),
          valid_rows: Number(b.validRows || 0),
          error_rows: Number(b.errorCount || 0),
          imported_rows: Number(b.importedRows || 0),
          updated_rows: Number(b.updatedRows || 0),
          skipped_duplicates: Number(b.skippedDuplicates || 0),
          status: b.status || 'COMMITTED',
          requires_approval: Boolean(b.requiresApproval),
          journal_entry_id: b.journalEntryId || null,
          created_by: actorId,
          created_by_name: actorName,
          approved_by: b.approvedBy || null,
          completed_at: new Date().toISOString(),
        })
        .select(ACCT_COLUMNS.bulkBatchHeader)
        .single();
      if (batchErr) throw batchErr;

      if (Array.isArray(b.errors) && b.errors.length > 0) {
        const { error: delErrRows } = await supabase.from('bulk_import_errors').delete().eq('batch_id', b.id).eq('organization_id', orgId);
        if (delErrRows) throw delErrRows;
        const errorRows = b.errors.slice(0, 200).map((errItem: any, idx: number) => ({
          id: `${b.id}_err_${idx + 1}`,
          batch_id: b.id,
          organization_id: orgId,
          row_number: Number(errItem.rowNumber || 0),
          field: errItem.field || 'unknown',
          message: errItem.message || 'Validation error',
          raw_value: errItem.rawValue || null,
        }));
        const { error: errIns } = await supabase.from('bulk_import_errors').insert(errorRows);
        if (errIns) throw errIns;
      }

      return { status: 201, body: { status: 'success', data: savedBatch, correlationId } };
    }

    if (action === 'CREATE_DEBIT_NOTE') {
      const dn = payload;
      if (!dn?.id || !dn?.debitNoteNumber || !dn?.supplierId || !dn?.supplierName) {
        return {
          status: 400,
          body: {
            error: 'Validation Error',
            message: 'Debit note id, debitNoteNumber, supplierId, and supplierName are required.',
            correlationId,
          },
        };
      }
      const cgst = Number(dn.cgstTotal || 0);
      const sgst = Number(dn.sgstTotal || 0);
      const igst = Number(dn.igstTotal || 0);
      const { data: savedDn, error: dnErr } = await supabase
        .from('debit_notes')
        .upsert({
          id: dn.id,
          debit_note_number: dn.debitNoteNumber,
          organization_id: orgId,
          branch_id: safeBranchOrNull(dn.branchId),
          supplier_id: dn.supplierId,
          supplier_name: dn.supplierName,
          supplier_gstin: dn.supplierGstin || null,
          supplier_bill_id: dn.supplierBillId || null,
          bill_number: dn.billNumber || null,
          subtotal: Number(dn.taxableTotal || 0),
          taxable_total: Number(dn.taxableTotal || 0),
          cgst_total: cgst,
          sgst_total: sgst,
          igst_total: igst,
          gst_total: cgst + sgst + igst,
          total_debit_amount: Number(dn.totalAmount || 0),
          reason: dn.reason || 'Purchase Return',
          notes: dn.notes || null,
          status: dn.status || 'ISSUED',
          reduce_inventory: Boolean(dn.deductInventory),
          issue_date: dn.issueDate || new Date().toISOString().slice(0, 10),
          journal_entry_id: dn.journalEntryId || null,
          journal_number: dn.journalNumber || null,
          created_by: actorId,
          created_by_name: actorName,
          approved_by: dn.approvedBy || null,
          approved_by_name: dn.approvedByName || null,
          approved_at: dn.approvedAt || null,
          cancelled_by: dn.cancelledBy || null,
          cancelled_at: dn.cancelledAt || null,
          cancel_reason: dn.cancelReason || null,
          updated_at: new Date().toISOString(),
        })
        .select(ACCT_COLUMNS.debitNoteHeader)
        .single();
      if (dnErr) throw dnErr;

      if (Array.isArray(dn.items) && dn.items.length > 0) {
        const { error: delDnErr } = await supabase.from('debit_note_items').delete().eq('debit_note_id', dn.id).eq('organization_id', orgId);
        if (delDnErr) throw delDnErr;
        const itemRows = dn.items.map((item: any, idx: number) => ({
          id: item.id || `${dn.id}_dni_${idx + 1}`,
          debit_note_id: dn.id,
          organization_id: orgId,
          product_id: item.productId,
          product_name: item.productName,
          sku: item.sku || null,
          hsn: item.hsn || null,
          quantity: Number(item.quantity || 1),
          unit_price: Number(item.unitPrice || 0),
          taxable_amount: Number(item.taxableAmount || 0),
          tax_rate: Number(item.gstRate || 0),
          cgst_amount: Number(item.cgstAmount || 0),
          sgst_amount: Number(item.sgstAmount || 0),
          igst_amount: Number(item.igstAmount || 0),
          tax_amount: Number(item.cgstAmount || 0) + Number(item.sgstAmount || 0) + Number(item.igstAmount || 0),
          total: Number(item.total || 0),
        }));
        const { error: itemErr } = await supabase.from('debit_note_items').insert(itemRows);
        if (itemErr) throw itemErr;
      }

      return { status: 201, body: { status: 'success', data: savedDn, correlationId } };
    }

    if (action === 'APPROVE_DEBIT_NOTE') {
      const debitNoteId = payload?.debitNoteId;
      if (!debitNoteId) {
        return { status: 400, body: { error: 'Validation Error', message: 'debitNoteId is required.', correlationId } };
      }
      const now = new Date().toISOString();
      const { data, error } = await supabase
        .from('debit_notes')
        .update({
          status: 'APPROVED',
          approved_by: actorId,
          approved_by_name: actorName,
          approved_at: now,
          updated_at: now,
        })
        .eq('id', debitNoteId)
        .eq('organization_id', orgId)
        .select(ACCT_COLUMNS.debitNoteHeader)
        .maybeSingle();
      if (error) throw error;
      return { status: 200, body: { status: 'success', data, correlationId } };
    }

    if (action === 'CANCEL_DEBIT_NOTE') {
      const debitNoteId = payload?.debitNoteId;
      const reason = payload?.reason || 'Cancelled';
      if (!debitNoteId) {
        return { status: 400, body: { error: 'Validation Error', message: 'debitNoteId is required.', correlationId } };
      }
      const now = new Date().toISOString();
      const { data, error } = await supabase
        .from('debit_notes')
        .update({
          status: 'CANCELLED',
          cancelled_by: actorId,
          cancelled_at: now,
          cancel_reason: reason,
          updated_at: now,
        })
        .eq('id', debitNoteId)
        .eq('organization_id', orgId)
        .select(ACCT_COLUMNS.debitNoteHeader)
        .maybeSingle();
      if (error) throw error;
      return { status: 200, body: { status: 'success', data, correlationId } };
    }

    if (action === 'AUDIT_LOG') {
      const entry = payload;
      if (!entry?.entityType || !entry?.entityId || !entry?.action || !entry?.summary) {
        return {
          status: 400,
          body: { error: 'Validation Error', message: 'entityType, entityId, action, and summary are required.', correlationId },
        };
      }
      const { data, error } = await supabase
        .from('financial_audit_logs')
        .insert({
          id: entry.id || `fal_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 6)}`,
          organization_id: orgId,
          branch_id: safeBranchOrNull(entry.branchId) || safeBranchOrNull(actor.actorBranchId),
          entity_type: entry.entityType,
          entity_id: entry.entityId,
          action: entry.action,
          actor_id: actorId,
          actor_name: actorName,
          actor_role: actor.role,
          summary: entry.summary,
          before_snapshot: entry.beforeSnapshot || null,
          after_snapshot: entry.afterSnapshot || null,
        })
        .select(ACCT_COLUMNS.financialAuditLog)
        .single();
      if (error) throw error;
      return { status: 201, body: { status: 'success', data, correlationId } };
    }

    return {
      status: 400,
      body: { error: 'Unsupported Action', message: `Unknown accounting action: ${action}`, correlationId },
    };
  } catch (err: any) {
    const mapped = mapPgErrorResponse(err, 'Failed to process accounting action.');
    logAccountingDiagnostic('error', {
      correlationId,
      method: 'POST',
      action,
      organizationId: orgId,
      operation: `post:${action}`,
      code: mapped.code,
      message: mapped.message,
    });
    return {
      status: mapped.status,
      body: {
        error: mapped.error,
        message: mapped.message,
        code: mapped.code,
        correlationId,
      },
    };
  }
}
