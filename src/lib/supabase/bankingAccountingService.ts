/**
 * SLATE POS — Banking, Accounting APIs, Coupons, Time Logs, Custom Fields, Printers & User Preferences Service
 */

import {
  AccountingPeriod,
  BankAccount,
  BankReconciliation,
  BankTransaction,
  Budget,
  BulkImportBatch,
  ChartOfAccount,
  Coupon,
  CustomFieldDefinition,
  DebitNote,
  FinancialAuditLog,
  HardwarePrinterConfig,
  JournalEntry,
  TimeLog,
} from '../../types';
import { SELECT_COLUMNS } from './columns';
import { resolveApiUrl } from '../apiUrl';
import {
  cachedTenantQuery,
  getSupabase,
  getSupabaseSession,
  handleSchemaTableError,
  invalidateTenantCache,
  isTableMarkedUnavailable,
  sanitizeBranchIdForDb,
} from './core';
import { checkResponseForSessionRevocation, getSessionTokenHeader } from './sessionService';

export async function fetchTimeLogsFromSupabase(
  organizationId?: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<TimeLog[] | null> {
  const supabase = getSupabase();
  if (!supabase) return null;

  return cachedTenantQuery({
    namespace: 'time_logs',
    organizationId,
    key: 'all',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        let q = supabase.from('time_logs').select(SELECT_COLUMNS.timeLogs).order('date', { ascending: false }).limit(200);
        if (organizationId) q = q.eq('organization_id', organizationId);
        const { data, error } = await q;

        if (error || !data) return null;

        return data.map((row: any) => ({
          id: row.id,
          userId: row.user_id,
          userName: row.user_name,
          date: row.date,
          hours: Number(row.hours),
          project: row.project,
          task: row.task,
          notes: row.notes || undefined,
          billable: Boolean(row.billable),
          createdAt: row.created_at,
        }));
      } catch {
        return null;
      }
    },
  });
}

export async function createTimeLogInSupabase(
  log: TimeLog,
  organizationId?: string,
  branchId?: string
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };
  const resolvedOrgId = (organizationId || '').trim();
  const resolvedBranchId = (branchId || '').trim();
  if (!resolvedOrgId || !resolvedBranchId) {
    return { success: false, error: 'Active organization and branch context are required to log time.' };
  }

  try {
    const { error } = await supabase.from('time_logs').insert({
      id: log.id,
      organization_id: resolvedOrgId,
      branch_id: resolvedBranchId,
      user_id: log.userId,
      user_name: log.userName,
      date: log.date,
      hours: log.hours,
      project: log.project,
      task: log.task,
      notes: log.notes || null,
      billable: log.billable,
      created_at: log.createdAt || new Date().toISOString(),
    });

    if (error) return { success: false, error: error.message };
    invalidateTenantCache(resolvedOrgId, 'time_logs');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function fetchCouponsFromSupabase(
  organizationId?: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<Coupon[] | null> {
  const supabase = getSupabase();
  if (!supabase) return null;

  return cachedTenantQuery({
    namespace: 'coupons',
    organizationId,
    key: 'all',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        let q = supabase.from('coupons').select(SELECT_COLUMNS.coupons);
        if (organizationId) q = q.eq('organization_id', organizationId);
        const { data, error } = await q;
        if (error || !data) return null;

        return data.map((row: any) => ({
          id: row.id,
          code: row.code,
          title: row.description || row.code,
          description: row.description,
          discountType: row.discount_type === 'PERCENTAGE' ? 'PERCENTAGE' : 'FIXED_AMOUNT',
          discountValue: Number(row.discount_value),
          minOrderValue: Number(row.min_order_value || 0),
          maxDiscountCap: row.max_discount_cap ? Number(row.max_discount_cap) : undefined,
          usageLimit: row.usage_limit || 1000,
          redemptionCount: row.times_used || 0,
          validFrom: row.valid_from || new Date().toISOString(),
          validUntil: row.valid_until || new Date(Date.now() + 365 * 86400000).toISOString(),
          isActive: Boolean(row.is_active),
          createdAt: row.created_at || new Date().toISOString(),
        }));
      } catch {
        return null;
      }
    },
  });
}

export async function saveCouponToSupabase(coupon: Coupon, organizationId: string): Promise<boolean> {
  const supabase = getSupabase();
  if (!supabase || !organizationId) return false;
  try {
    const { error } = await supabase.from('coupons').upsert(
      {
        id: coupon.id,
        organization_id: organizationId,
        code: coupon.code,
        description: coupon.description || coupon.title,
        discount_type: coupon.discountType === 'PERCENTAGE' ? 'PERCENTAGE' : 'FIXED',
        discount_value: Number(coupon.discountValue || 0),
        min_order_value: Number(coupon.minOrderValue || 0),
        max_discount_cap: coupon.maxDiscountCap ?? null,
        usage_limit: coupon.usageLimit ?? null,
        times_used: Number(coupon.redemptionCount || 0),
        valid_from: coupon.validFrom || new Date().toISOString(),
        valid_until: coupon.validUntil || null,
        is_active: coupon.isActive !== false,
      },
      { onConflict: 'id' }
    );
    if (!error) invalidateTenantCache(organizationId, 'coupons');
    return !error;
  } catch {
    return false;
  }
}

export async function deleteCouponInSupabase(id: string, organizationId?: string): Promise<boolean> {
  const supabase = getSupabase();
  if (!supabase) return false;
  try {
    let q = supabase.from('coupons').delete().eq('id', id);
    if (organizationId) q = q.eq('organization_id', organizationId);
    const { error } = await q;
    if (!error) invalidateTenantCache(organizationId, 'coupons');
    return !error;
  } catch {
    return false;
  }
}

export async function fetchBankAccountsFromSupabase(
  organizationId: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<BankAccount[] | null> {
  const supabase = getSupabase();
  if (!supabase || !organizationId || isTableMarkedUnavailable('bank_accounts')) return null;

  return cachedTenantQuery({
    namespace: 'bank_accounts',
    organizationId,
    key: 'all',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        const { data, error } = await supabase
          .from('bank_accounts')
          .select(SELECT_COLUMNS.bankAccounts)
          .eq('organization_id', organizationId)
          .is('deleted_at', null)
          .order('account_name', { ascending: true });

        if (error) {
          handleSchemaTableError('bank_accounts', error);
          return null;
        }
        if (!data) return null;

        return data
          .filter((row: any) => !row.deleted_at)
          .map((row: any) => ({
            id: row.id,
            organizationId: row.organization_id,
            branchId: row.branch_id || 'ALL',
            accountName: row.account_name,
            accountHolderName: row.account_holder_name || row.account_name,
            accountNumber: row.account_number,
            bankName: row.bank_name,
            ifscCode: row.ifsc_code,
            branchName: row.branch_name,
            accountType: row.account_type || 'CURRENT',
            openingBalance: Number(row.opening_balance || 0),
            currentBalance: Number(row.current_balance || 0),
            isPrimary: Boolean(row.is_primary),
            status: row.status || 'ACTIVE',
            notes: row.notes,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
          }));
      } catch {
        return null;
      }
    },
  });
}

export async function saveBankAccountToSupabase(account: BankAccount): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };
  if (isTableMarkedUnavailable('bank_accounts')) {
    return { success: false, error: 'Supabase bank_accounts schema migration pending' };
  }

  try {
    const { error } = await supabase.from('bank_accounts').upsert({
      id: account.id,
      organization_id: account.organizationId,
      branch_id: sanitizeBranchIdForDb(account.branchId),
      account_name: account.accountName,
      account_holder_name: account.accountHolderName || account.accountName,
      account_number: account.accountNumber || 'CASH',
      bank_name: account.bankName || 'Cash Drawer',
      ifsc_code: account.ifscCode || 'CASH',
      branch_name: account.branchName || null,
      account_type: account.accountType || 'CURRENT',
      opening_balance: Number(account.openingBalance || 0),
      current_balance: Number(account.currentBalance || 0),
      is_primary: Boolean(account.isPrimary),
      status: account.status || 'ACTIVE',
      notes: account.notes || null,
      updated_at: new Date().toISOString(),
    });
    if (error) {
      handleSchemaTableError('bank_accounts', error);
      return { success: false, error: error.message };
    }
    invalidateTenantCache(account.organizationId, 'bank_accounts');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to save bank account' };
  }
}

export async function fetchBankTransactionsFromSupabase(
  organizationId: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<BankTransaction[] | null> {
  const supabase = getSupabase();
  if (!supabase || !organizationId || isTableMarkedUnavailable('bank_transactions')) return null;

  return cachedTenantQuery({
    namespace: 'bank_transactions',
    organizationId,
    key: 'recent_300',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        const { data, error } = await supabase
          .from('bank_transactions')
          .select(SELECT_COLUMNS.bankTransactions)
          .eq('organization_id', organizationId)
          .order('created_at', { ascending: false })
          .limit(300);
        if (error) {
          handleSchemaTableError('bank_transactions', error);
          return null;
        }
        if (!data) return null;

        return data.map((row: any) => ({
          id: row.id,
          organizationId: row.organization_id,
          branchId: row.branch_id || 'ALL',
          accountId: row.bank_account_id,
          accountName: row.bank_account_name,
          bankAccountId: row.bank_account_id,
          bankAccountName: row.bank_account_name,
          transactionNumber: row.transaction_number,
          category: row.category || 'General',
          payeePayer: row.payee_payer || undefined,
          type: (row.category &&
          (row.category.startsWith('CASH_') ||
            row.category.startsWith('BANK_') ||
            row.category.startsWith('TRANSFER_'))
            ? row.category
            : row.type) as any,
          amount: Number(row.amount || 0),
          balanceBefore: Number(row.balance_before || 0),
          balanceAfter: Number(row.balance_after || 0),
          referenceNumber: row.reference_number || '',
          transactionDate: row.transaction_date,
          description: row.description || '',
          transferToAccountId: row.transfer_to_account_id || undefined,
          transferFromAccountId: row.transfer_from_account_id || undefined,
          reversalTransactionId: row.reversal_transaction_id || undefined,
          reversalReason: row.reversal_reason || undefined,
          reversedAt: row.reversed_at || undefined,
          status: row.status === 'REVERSED' ? 'REVERSED' : 'COMPLETED',
          initiatedBy: row.initiated_by,
          createdByName: row.initiated_by,
          createdAt: row.created_at,
        }));
      } catch {
        return null;
      }
    },
  });
}

export async function saveBankTransactionToSupabase(
  tx: BankTransaction
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };
  if (isTableMarkedUnavailable('bank_transactions')) {
    return { success: false, error: 'Supabase bank_transactions schema migration pending' };
  }
  try {
    const rawType = String(tx.type || 'DEPOSIT');
    const dbType: 'DEPOSIT' | 'WITHDRAWAL' | 'TRANSFER' = rawType.includes('TRANSFER')
      ? 'TRANSFER'
      : rawType.includes('WITHDRAWAL') || rawType === 'REVERSAL'
      ? 'WITHDRAWAL'
      : 'DEPOSIT';

    const accountId = tx.bankAccountId || tx.accountId;
    if (!accountId) return { success: false, error: 'Bank account ID is required for transaction persistence.' };

    const { error } = await supabase.from('bank_transactions').upsert({
      id: tx.id,
      transaction_number: tx.transactionNumber || tx.id.toUpperCase(),
      organization_id: tx.organizationId,
      branch_id: sanitizeBranchIdForDb(tx.branchId),
      bank_account_id: accountId,
      bank_account_name: tx.bankAccountName || tx.accountName || 'Bank Account',
      type: dbType,
      amount: Number(tx.amount || 0),
      balance_before: Number(tx.balanceBefore || 0),
      balance_after: Number(tx.balanceAfter || 0),
      transaction_date: tx.transactionDate || new Date().toISOString().slice(0, 10),
      reference_number: tx.referenceNumber || null,
      description: tx.description || null,
      category: tx.category || rawType,
      payee_payer: tx.payeePayer || null,
      status: tx.status === 'REVERSED' ? 'REVERSED' : 'COMPLETED',
      reversal_reason: tx.reversalReason || null,
      reversed_at: tx.reversedAt || null,
      reversal_transaction_id: tx.reversalTransactionId || null,
      transfer_to_account_id: tx.transferToAccountId || null,
      transfer_from_account_id: tx.transferFromAccountId || null,
      initiated_by: tx.initiatedBy || tx.createdByName || tx.createdBy || 'System',
    });
    if (error) {
      handleSchemaTableError('bank_transactions', error);
      return { success: false, error: error.message };
    }
    invalidateTenantCache(tx.organizationId, 'bank_transactions');
    invalidateTenantCache(tx.organizationId, 'bank_accounts');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to save bank transaction' };
  }
}

export async function fetchAccountingSnapshotFromSupabase(
  organizationId?: string,
  options?: { forceRefresh?: boolean }
): Promise<any | null> {
  return cachedTenantQuery({
    namespace: 'accounting_snapshot',
    organizationId,
    key: 'snapshot',
    forceRefresh: options?.forceRefresh,
    fetcher: async () => {
      try {
        const { session } = await getSupabaseSession();
        if (!session?.access_token) return null;

        const res = await fetch(resolveApiUrl('/api/accounting'), {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            ...getSessionTokenHeader(),
          },
        });
        await checkResponseForSessionRevocation(res);
        if (!res.ok) return null;
        const payload = await res.json();
        return payload.data || null;
      } catch {
        return null;
      }
    },
  });
}

export async function syncChartOfAccountToSupabase(account: ChartOfAccount): Promise<boolean> {
  try {
    const { session } = await getSupabaseSession();
    if (!session?.access_token) return false;
    const res = await fetch(resolveApiUrl('/api/accounting'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
        ...getSessionTokenHeader(),
      },
      body: JSON.stringify({ action: 'UPSERT_COA', payload: account }),
    });
    await checkResponseForSessionRevocation(res);
    if (res.ok) invalidateTenantCache(account.organizationId, 'accounting_snapshot');
    return res.ok;
  } catch {
    return false;
  }
}

export async function syncJournalEntryToSupabase(
  entry: JournalEntry,
  postImmediately = false
): Promise<{ success: boolean; error?: string }> {
  try {
    const { session } = await getSupabaseSession();
    if (!session?.access_token) return { success: false, error: 'Not authenticated' };
    const res = await fetch(resolveApiUrl('/api/accounting'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
        ...getSessionTokenHeader(),
      },
      body: JSON.stringify({
        action: 'CREATE_JOURNAL',
        payload: { ...entry, postImmediately },
      }),
    });
    await checkResponseForSessionRevocation(res);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return { success: false, error: err.message || 'Journal sync failed' };
    }
    invalidateTenantCache(entry.organizationId, 'accounting_snapshot');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Network error' };
  }
}

async function postAccountingAction(
  action: string,
  payload: any
): Promise<{ success: boolean; data?: any; error?: string }> {
  try {
    const { session } = await getSupabaseSession();
    if (!session?.access_token) return { success: false, error: 'Not authenticated' };
    const res = await fetch(resolveApiUrl('/api/accounting'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
        ...getSessionTokenHeader(),
      },
      body: JSON.stringify({ action, payload }),
    });
    await checkResponseForSessionRevocation(res);
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return { success: false, error: json.message || json.error || `${action} failed` };
    invalidateTenantCache(undefined, 'accounting_snapshot');
    return { success: true, data: json.data };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Network error' };
  }
}

export async function deleteChartOfAccountInSupabase(accountId: string): Promise<boolean> {
  const res = await postAccountingAction('DELETE_COA', { accountId });
  return res.success;
}

export async function postJournalEntryInSupabase(journalId: string): Promise<boolean> {
  const res = await postAccountingAction('POST_JOURNAL', { journalId });
  return res.success;
}

export async function reverseJournalEntryInSupabase(journalId: string, reason: string): Promise<boolean> {
  const res = await postAccountingAction('REVERSE_JOURNAL', { journalId, reason });
  return res.success;
}

export async function syncAccountingPeriodLockToSupabase(
  period: Partial<AccountingPeriod> & { periodId?: string; lock: boolean }
): Promise<boolean> {
  const res = await postAccountingAction('TOGGLE_PERIOD_LOCK', {
    periodId: period.periodId || period.id,
    fiscalYear: period.fiscalYear,
    name: period.name,
    startDate: period.startDate,
    endDate: period.endDate,
    lock: period.lock,
  });
  return res.success;
}

export async function syncBudgetToSupabase(budget: Budget, isRevision = false): Promise<boolean> {
  const res = await postAccountingAction(isRevision ? 'REVISE_BUDGET' : 'UPSERT_BUDGET', budget);
  return res.success;
}

export async function approveBudgetInSupabase(budgetId: string): Promise<boolean> {
  const res = await postAccountingAction('APPROVE_BUDGET', { budgetId });
  return res.success;
}

export async function syncBankReconciliationToSupabase(recon: BankReconciliation): Promise<boolean> {
  const res = await postAccountingAction('SAVE_RECONCILIATION', recon);
  return res.success;
}

export async function syncBulkImportBatchToSupabase(batch: BulkImportBatch): Promise<boolean> {
  const res = await postAccountingAction('RECORD_BULK_BATCH', batch);
  return res.success;
}

export async function syncDebitNoteToSupabase(dn: DebitNote): Promise<{ success: boolean; error?: string }> {
  return postAccountingAction('CREATE_DEBIT_NOTE', dn);
}

export async function approveDebitNoteInSupabase(debitNoteId: string): Promise<{ success: boolean; error?: string }> {
  return postAccountingAction('APPROVE_DEBIT_NOTE', { debitNoteId });
}

export async function cancelDebitNoteInSupabase(
  debitNoteId: string,
  reason: string
): Promise<{ success: boolean; error?: string }> {
  return postAccountingAction('CANCEL_DEBIT_NOTE', { debitNoteId, reason });
}

export async function recordFinancialAuditLogInSupabase(entry: Partial<FinancialAuditLog>): Promise<boolean> {
  const res = await postAccountingAction('AUDIT_LOG', entry);
  return res.success;
}

export async function fetchCustomFieldsFromSupabase(
  organizationId: string
): Promise<CustomFieldDefinition[] | null> {
  const supabase = getSupabase();
  if (!supabase || !organizationId) return null;

  return cachedTenantQuery({
    namespace: 'custom_fields',
    organizationId,
    fetcher: async () => {
      try {
        const { data, error } = await supabase
          .from('custom_field_definitions')
          .select(SELECT_COLUMNS.customFields)
          .eq('organization_id', organizationId)
          .order('created_at', { ascending: true });
        if (error || !data) return null;
        return data.map((row: any) => ({
          id: row.id,
          module: row.module,
          name: row.name,
          label: row.label,
          type: row.type,
          defaultValue: row.default_value || undefined,
          options: Array.isArray(row.options) ? row.options : undefined,
        }));
      } catch {
        return null;
      }
    },
  });
}

export async function saveCustomFieldToSupabase(
  field: CustomFieldDefinition,
  organizationId: string
): Promise<boolean> {
  const supabase = getSupabase();
  if (!supabase || !organizationId) return false;
  try {
    const { error } = await supabase.from('custom_field_definitions').upsert(
      {
        id: field.id,
        organization_id: organizationId,
        module: field.module,
        name: field.name,
        label: field.label,
        type: field.type,
        default_value: field.defaultValue || null,
        options: field.options || null,
      },
      { onConflict: 'id' }
    );
    if (!error) invalidateTenantCache(organizationId, 'custom_fields');
    return !error;
  } catch {
    return false;
  }
}

export async function deleteCustomFieldInSupabase(id: string, organizationId?: string): Promise<boolean> {
  const supabase = getSupabase();
  if (!supabase) return false;
  try {
    let q = supabase.from('custom_field_definitions').delete().eq('id', id);
    if (organizationId) q = q.eq('organization_id', organizationId);
    const { error } = await q;
    if (!error) invalidateTenantCache(organizationId, 'custom_fields');
    return !error;
  } catch {
    return false;
  }
}

export async function fetchPrinterConfigFromSupabase(
  organizationId: string,
  branchId?: string
): Promise<HardwarePrinterConfig | null> {
  const supabase = getSupabase();
  if (!supabase || !organizationId) return null;

  return cachedTenantQuery({
    namespace: 'hardware_printers',
    organizationId,
    branchId,
    fetcher: async () => {
      try {
        let q = supabase
          .from('hardware_printers')
          .select(SELECT_COLUMNS.hardwarePrinters)
          .eq('organization_id', organizationId);
        if (branchId) q = q.eq('branch_id', branchId);
        const { data, error } = await q.limit(1).maybeSingle();
        if (error || !data) return null;
        return {
          printerType: data.printer_type || 'THERMAL_80MM',
          storeHeader: data.store_header || '',
          addressLine: data.address_line || '',
          gstinLine: data.gstin_line || '',
          fssaiLine: data.fssai_line || undefined,
          phoneLine: data.phone_line || '',
          footerGreeting: data.footer_greeting || '',
          autoCutPaper: Boolean(data.auto_cut_paper),
          kickCashDrawer: Boolean(data.kick_cash_drawer),
          showHsnSummary: Boolean(data.show_hsn_summary),
        };
      } catch {
        return null;
      }
    },
  });
}

export async function savePrinterConfigToSupabase(
  config: HardwarePrinterConfig,
  organizationId: string,
  branchId: string
): Promise<boolean> {
  const supabase = getSupabase();
  if (!supabase || !organizationId) return false;
  try {
    const { error } = await supabase.from('hardware_printers').upsert(
      {
        id: `prt_${organizationId}_${branchId || 'main'}`,
        organization_id: organizationId,
        branch_id: branchId || null,
        printer_type: config.printerType,
        store_header: config.storeHeader,
        address_line: config.addressLine,
        gstin_line: config.gstinLine,
        fssai_line: config.fssaiLine || null,
        phone_line: config.phoneLine,
        footer_greeting: config.footerGreeting,
        auto_cut_paper: config.autoCutPaper,
        kick_cash_drawer: config.kickCashDrawer,
        show_hsn_summary: config.showHsnSummary,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'id' }
    );
    if (!error) invalidateTenantCache(organizationId, 'hardware_printers');
    return !error;
  } catch {
    return false;
  }
}

export async function fetchUserPreferencesFromSupabase(
  organizationId: string,
  userId: string
): Promise<{
  quotePreferences?: Record<string, any>;
  customPreferences?: Record<string, any>;
  drafts?: Record<string, any>;
  fiscalYear?: string;
} | null> {
  const supabase = getSupabase();
  if (!supabase || !organizationId || !userId || isTableMarkedUnavailable('user_preferences')) return null;
  try {
    const { data, error } = await supabase
      .from('user_preferences')
      .select(SELECT_COLUMNS.userPreferences)
      .eq('organization_id', organizationId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) {
      handleSchemaTableError('user_preferences', error);
      return null;
    }
    if (!data) return null;
    return {
      quotePreferences: data.quote_preferences || undefined,
      customPreferences: data.custom_preferences || undefined,
      drafts: data.drafts || undefined,
      fiscalYear: data.fiscal_year || undefined,
    };
  } catch {
    return null;
  }
}

export async function saveUserPreferencesToSupabase(params: {
  organizationId: string;
  userId: string;
  authUserId?: string;
  quotePreferences?: Record<string, any>;
  customPreferences?: Record<string, any>;
  drafts?: Record<string, any>;
  fiscalYear?: string;
}): Promise<boolean> {
  const supabase = getSupabase();
  if (!supabase || !params.organizationId || !params.userId || isTableMarkedUnavailable('user_preferences')) return false;
  try {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const { data: sessionData } = await supabase.auth.getSession();
    const candidateAuthUid = params.authUserId || sessionData?.session?.user?.id || null;
    const authUid =
      typeof candidateAuthUid === 'string' && uuidRegex.test(candidateAuthUid.trim())
        ? candidateAuthUid.trim()
        : null;

    const { data: existingPref } = await supabase
      .from('user_preferences')
      .select('id, auth_user_id')
      .eq('organization_id', params.organizationId)
      .eq('user_id', params.userId)
      .maybeSingle();

    const resolvedId = String(existingPref?.id || `${params.organizationId}_${params.userId}`).trim();
    const resolvedAuthUid =
      authUid ||
      (typeof existingPref?.auth_user_id === 'string' && uuidRegex.test(existingPref.auth_user_id)
        ? existingPref.auth_user_id
        : null);

    const { error } = await supabase.from('user_preferences').upsert(
      {
        id: resolvedId,
        organization_id: params.organizationId,
        auth_user_id: resolvedAuthUid,
        user_id: params.userId,
        quote_preferences: params.quotePreferences || {},
        custom_preferences: params.customPreferences || {},
        drafts: params.drafts || {},
        fiscal_year: params.fiscalYear || null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'organization_id,user_id' }
    );
    if (error) {
      handleSchemaTableError('user_preferences', error);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
