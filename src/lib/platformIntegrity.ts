/**
 * SLATE POS — Platform-Wide Multi-Tenant Data Integrity Monitor
 *
 * Reusable pure diagnostics module applicable to EVERY organization, branch,
 * and terminal (zero hardcoded organization IDs or user identities).
 * Detects:
 *   - Stale pending/failed/conflicted outbox transactions
 *   - Unconfirmed sales lacking database confirmation
 *   - Missing General Ledger postings (matched strictly by sale ID)
 *   - Unbalanced journal entries (Dr !== Cr)
 *   - Duplicate (organizationId, invoiceNumber) conflicts
 */

import type { JournalEntry, Sale, SyncOutboxItem } from '../types/index.js';

export const DEFAULT_STALE_OUTBOX_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes

export type IntegritySeverity = 'CRITICAL' | 'WARNING';

export interface IntegrityAlert {
  code:
    | 'STALE_PENDING_OUTBOX'
    | 'FAILED_OUTBOX_ITEMS'
    | 'CONFLICT_OUTBOX_ITEMS'
    | 'UNCONFIRMED_SALES'
    | 'MISSING_GL_POSTINGS'
    | 'UNBALANCED_JOURNALS'
    | 'DUPLICATE_INVOICE_NUMBERS';
  severity: IntegritySeverity;
  title: string;
  message: string;
  count: number;
  affectedIds: string[];
}

export interface DuplicateInvoiceGroup {
  organizationId: string;
  invoiceNumber: string;
  saleIds: string[];
  amounts: number[];
}

export interface TenantIntegrityReport {
  organizationId: string;
  checkedAt: string;
  healthy: boolean;
  pendingCount: number;
  failedCount: number;
  conflictCount: number;
  stalePendingIds: string[];
  unconfirmedSaleIds: string[];
  missingGlSaleIds: string[];
  unbalancedJournalIds: string[];
  duplicateInvoiceGroups: DuplicateInvoiceGroup[];
  lastSuccessfulSyncAt: string | null;
  alerts: IntegrityAlert[];
}

export function detectDuplicateInvoiceNumbers(sales: Sale[], organizationId?: string): DuplicateInvoiceGroup[] {
  const buckets = new Map<string, DuplicateInvoiceGroup>();
  for (const s of sales) {
    if (!s || !s.invoiceNumber) continue;
    if (organizationId && s.organizationId && s.organizationId !== organizationId) continue;
    const orgKey = s.organizationId || organizationId || 'UNKNOWN_ORG';
    const key = `${orgKey}::${s.invoiceNumber}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.saleIds.push(s.id);
      existing.amounts.push(Number(s.grandTotal || 0));
    } else {
      buckets.set(key, {
        organizationId: orgKey,
        invoiceNumber: s.invoiceNumber,
        saleIds: [s.id],
        amounts: [Number(s.grandTotal || 0)],
      });
    }
  }
  return Array.from(buckets.values()).filter((g) => g.saleIds.length > 1);
}

export function detectStaleOutboxItems(
  outbox: SyncOutboxItem[],
  thresholdMs: number = DEFAULT_STALE_OUTBOX_THRESHOLD_MS,
  nowMs: number = Date.now()
): SyncOutboxItem[] {
  return outbox.filter((item) => {
    if (!item || item.status === 'SYNCED') return false;
    const ts = item.createdAt ? Date.parse(item.createdAt) : NaN;
    if (!Number.isFinite(ts)) return false;
    return nowMs - ts >= thresholdMs;
  });
}

export function detectUnconfirmedSales(sales: Sale[], organizationId?: string): Sale[] {
  return sales.filter((s) => {
    if (!s) return false;
    if (organizationId && s.organizationId && s.organizationId !== organizationId) return false;
    return s.syncStatus !== 'SYNCED';
  });
}

export function detectUnbalancedJournals(journals: JournalEntry[], organizationId?: string): JournalEntry[] {
  return journals.filter((je) => {
    if (!je || je.status === 'REVERSED' || je.status === 'DRAFT') return false;
    if (organizationId && je.organizationId && je.organizationId !== organizationId) return false;
    const dr = Number(je.totalDebit || 0);
    const cr = Number(je.totalCredit || 0);
    return Math.abs(dr - cr) > 0.01;
  });
}

export function evaluateTenantIntegrityReport(input: {
  organizationId: string;
  sales: Sale[];
  outbox: SyncOutboxItem[];
  journals: JournalEntry[];
  missingGlSaleIds?: string[];
  staleThresholdMs?: number;
  nowMs?: number;
}): TenantIntegrityReport {
  const nowMs = input.nowMs ?? Date.now();
  const orgId = input.organizationId;
  const scopedOutbox = input.outbox.filter(
    (item) => !orgId || !item.organizationId || item.organizationId === orgId
  );

  const pendingCount = scopedOutbox.filter((i) => i.status === 'PENDING' || i.status === 'SYNCING').length;
  const failedItems = scopedOutbox.filter((i) => i.status === 'FAILED');
  const conflictItems = scopedOutbox.filter((i) => i.status === 'CONFLICT');
  const staleItems = detectStaleOutboxItems(scopedOutbox, input.staleThresholdMs, nowMs);
  const unconfirmedSales = detectUnconfirmedSales(input.sales, orgId);
  const unbalancedJournals = detectUnbalancedJournals(input.journals, orgId);
  const duplicateInvoiceGroups = detectDuplicateInvoiceNumbers(input.sales, orgId);
  const missingGlSaleIds = Array.from(new Set(input.missingGlSaleIds || []));

  let lastSuccessfulSyncAt: string | null = null;
  for (const item of scopedOutbox) {
    if (item.status === 'SYNCED') {
      const candidate = item.syncedAt || item.lastAttemptAt || item.createdAt;
      if (candidate && (!lastSuccessfulSyncAt || candidate > lastSuccessfulSyncAt)) {
        lastSuccessfulSyncAt = candidate;
      }
    }
  }

  const alerts: IntegrityAlert[] = [];

  if (failedItems.length > 0) {
    alerts.push({
      code: 'FAILED_OUTBOX_ITEMS',
      severity: 'CRITICAL',
      title: `${failedItems.length} Failed Outbox Transaction(s)`,
      message: 'One or more transactions exceeded retry limits and require backup + administrator review before retrying.',
      count: failedItems.length,
      affectedIds: failedItems.map((i) => i.entityId),
    });
  }

  if (conflictItems.length > 0) {
    alerts.push({
      code: 'CONFLICT_OUTBOX_ITEMS',
      severity: 'CRITICAL',
      title: `${conflictItems.length} Conflicted Outbox Transaction(s)`,
      message: 'Transactions conflicted with remote state and are preserved for safe manual resolution.',
      count: conflictItems.length,
      affectedIds: conflictItems.map((i) => i.entityId),
    });
  }

  if (staleItems.length > 0) {
    alerts.push({
      code: 'STALE_PENDING_OUTBOX',
      severity: 'WARNING',
      title: `${staleItems.length} Transaction(s) Pending Past Threshold`,
      message: 'Queued transactions have been awaiting database confirmation longer than 5 minutes.',
      count: staleItems.length,
      affectedIds: staleItems.map((i) => i.entityId),
    });
  }

  if (unconfirmedSales.length > 0) {
    alerts.push({
      code: 'UNCONFIRMED_SALES',
      severity: 'WARNING',
      title: `${unconfirmedSales.length} Unconfirmed Sale(s)`,
      message: 'These sales are saved locally and have not yet received confirmed PostgreSQL persistence.',
      count: unconfirmedSales.length,
      affectedIds: unconfirmedSales.map((s) => s.id),
    });
  }

  if (missingGlSaleIds.length > 0) {
    alerts.push({
      code: 'MISSING_GL_POSTINGS',
      severity: 'CRITICAL',
      title: `${missingGlSaleIds.length} Sale(s) Missing General Ledger Entry`,
      message: 'Matched strictly by sale ID. Review diagnostic SQL and post via canonical GL routine after approval.',
      count: missingGlSaleIds.length,
      affectedIds: missingGlSaleIds,
    });
  }

  if (unbalancedJournals.length > 0) {
    alerts.push({
      code: 'UNBALANCED_JOURNALS',
      severity: 'CRITICAL',
      title: `${unbalancedJournals.length} Unbalanced Journal Entr(ies)`,
      message: 'Total debit does not equal total credit. Do not close financial period until resolved.',
      count: unbalancedJournals.length,
      affectedIds: unbalancedJournals.map((j) => j.id),
    });
  }

  if (duplicateInvoiceGroups.length > 0) {
    alerts.push({
      code: 'DUPLICATE_INVOICE_NUMBERS',
      severity: 'CRITICAL',
      title: `${duplicateInvoiceGroups.length} Duplicate Invoice Number Group(s)`,
      message: 'Distinct sale records share an invoice number. Investigate before enforcing a unique constraint.',
      count: duplicateInvoiceGroups.length,
      affectedIds: duplicateInvoiceGroups.flatMap((g) => g.saleIds),
    });
  }

  return {
    organizationId: orgId,
    checkedAt: new Date(nowMs).toISOString(),
    healthy: alerts.length === 0,
    pendingCount,
    failedCount: failedItems.length,
    conflictCount: conflictItems.length,
    stalePendingIds: staleItems.map((i) => i.entityId),
    unconfirmedSaleIds: unconfirmedSales.map((s) => s.id),
    missingGlSaleIds,
    unbalancedJournalIds: unbalancedJournals.map((j) => j.id),
    duplicateInvoiceGroups,
    lastSuccessfulSyncAt,
    alerts,
  };
}
