/**
 * SLATE POS — Outbox Retry Backoff & Batch Selection Engine
 * Guarantees exponential retry backoff, conflict preservation, and zero silent drops.
 */

import type { SyncEventType, SyncOutboxItem } from '../../types/index.js';

export const MAX_OUTBOX_RETRIES = 5;
export const BASE_RETRY_DELAY_MS = 1500;
export const MAX_RETRY_DELAY_MS = 300_000;
export const MAX_SYNCED_OUTBOX_HISTORY = 100;

export function calculateRetryDelayMs(retryCount: number): number {
  const exponent = Math.max(0, Math.min(12, retryCount));
  return Math.min(MAX_RETRY_DELAY_MS, BASE_RETRY_DELAY_MS * Math.pow(2, exponent));
}

export function isConflictErrorMessage(errorText: string): boolean {
  const lower = String(errorText || '').toLowerCase();
  return lower.includes('conflict') || lower.includes('newer version') || lower.includes('modified on another device');
}

export function isPermanentValidationError(errorText?: string): boolean {
  const lower = String(errorText || '').toLowerCase();
  if (!lower) return false;
  return (
    lower.includes('insufficient stock') ||
    lower.includes('sqlstate 22023') ||
    lower.includes('code: 22023') ||
    lower.includes('(22023)') ||
    lower.includes('is inactive') ||
    lower.includes('inactive product') ||
    lower.includes('has been deleted') ||
    lower.includes('soft-deleted') ||
    lower.includes('queued for deletion') ||
    lower.includes('not found in organization') ||
    (lower.includes('active product') && lower.includes('not found')) ||
    lower.includes('belongs to another organization') ||
    lower.includes('cross-tenant') ||
    lower.includes('item quantity must be positive') ||
    lower.includes('grand total mismatch')
  );
}

export function isUncertainNetworkError(errorText?: string): boolean {
  const lower = String(errorText || '').toLowerCase();
  if (!lower || isPermanentValidationError(lower)) return false;
  return (
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('aborted') ||
    lower.includes('abort') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('enotfound') ||
    lower.includes('socket') ||
    lower.includes('load failed') ||
    lower.includes('502') ||
    lower.includes('503') ||
    lower.includes('504')
  );
}

export function getOutboxDependencyRank(eventType: string): number {
  switch (eventType) {
    case 'PRODUCT_UPSERTED':
    case 'CUSTOMER_CREATED':
    case 'CUSTOMER_UPSERTED':
    case 'SUPPLIER_UPSERTED':
    case 'BANK_ACCOUNT_UPSERTED':
    case 'PREFERENCES_UPSERTED':
    case 'QUOTATION_UPSERTED':
    case 'EXPENSE_UPSERTED':
      return 10;
    case 'STOCK_ADJUSTED':
    case 'PO_UPSERTED':
    case 'GRN_CREATED':
    case 'SUPPLIER_BILL_UPSERTED':
      return 20;
    case 'SALE_CREATED':
      return 30;
    case 'PAYMENT_ALLOCATED':
    case 'CUSTOMER_RECEIPT_CREATED':
    case 'REFUND_RECORDED':
    case 'CREDIT_NOTE_UPSERTED':
    case 'DEBIT_NOTE_UPSERTED':
    case 'BANK_TX_CREATED':
    case 'SUPPLIER_PAYMENT_UPSERTED':
      return 40;
    default:
      return String(eventType || '').endsWith('_DELETED') ? 50 : 35;
  }
}

export function sortOutboxItemsByDependencyOrder<T extends { eventType: string; createdAt?: string }>(
  items: T[]
): T[] {
  return [...items].sort((a, b) => {
    const rankDiff = getOutboxDependencyRank(a.eventType) - getOutboxDependencyRank(b.eventType);
    if (rankDiff !== 0) return rankDiff;
    const timeA = a.createdAt ? Date.parse(a.createdAt) : 0;
    const timeB = b.createdAt ? Date.parse(b.createdAt) : 0;
    if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
      return timeA - timeB;
    }
    return 0;
  });
}

export function selectDueOutboxItems(
  outbox: SyncOutboxItem[],
  forceRetry: boolean,
  nowMs: number = Date.now()
): SyncOutboxItem[] {
  const due = outbox.filter((item) => {
    if (!forceRetry) {
      if (item.status !== 'PENDING') return false;
      if (item.errorMessage && isPermanentValidationError(item.errorMessage)) {
        return false;
      }
      if (item.nextRetryAt) {
        return new Date(item.nextRetryAt).getTime() <= nowMs;
      }
      return true;
    }
    return item.status === 'PENDING' || item.status === 'CONFLICT' || item.status === 'FAILED';
  });
  return sortOutboxItemsByDependencyOrder(due);
}

/**
 * Retains 100% of unsynced/conflicting/failed outbox entries while capping
 * completed SYNCED history to bound localStorage footprint and memory usage.
 */
export function pruneSyncedOutbox(
  outbox: SyncOutboxItem[],
  maxSynced: number = MAX_SYNCED_OUTBOX_HISTORY
): SyncOutboxItem[] {
  if (!Array.isArray(outbox) || outbox.length === 0) return [];
  const cap = Math.max(0, Math.floor(maxSynced));
  let syncedKept = 0;
  const result: SyncOutboxItem[] = [];
  for (let i = 0; i < outbox.length; i++) {
    const item = outbox[i];
    if (!item) continue;
    if (item.status !== 'SYNCED') {
      result.push(item);
    } else if (syncedKept < cap) {
      syncedKept += 1;
      result.push(item);
    }
  }
  return result;
}

export function upsertOutboxRetryEntry(
  outbox: SyncOutboxItem[],
  params: {
    eventType: SyncEventType;
    entityId: string;
    payload: any;
    organizationId: string;
    branchId: string;
    deviceId: string;
    expectedVersion?: number;
    expectedUpdatedAt?: string;
    errorMessage?: string;
    existingIndexHint?: number;
  }
): { nextOutbox: SyncOutboxItem[]; item: SyncOutboxItem } {
  const now = new Date().toISOString();
  const idempotencyKey = `${params.eventType}_${params.entityId}`;
  let existingIdx = -1;
  if (
    params.existingIndexHint !== undefined &&
    params.existingIndexHint >= 0 &&
    params.existingIndexHint < outbox.length
  ) {
    const hinted = outbox[params.existingIndexHint];
    if (
      hinted &&
      hinted.status !== 'SYNCED' &&
      (hinted.idempotencyKey === idempotencyKey || (hinted.eventType === params.eventType && hinted.entityId === params.entityId))
    ) {
      existingIdx = params.existingIndexHint;
    }
  }
  if (existingIdx < 0) {
    existingIdx = outbox.findIndex(
      (i) =>
        (i.idempotencyKey === idempotencyKey || (i.eventType === params.eventType && i.entityId === params.entityId)) &&
        i.status !== 'SYNCED'
    );
  }

  if (existingIdx >= 0) {
    const existing = outbox[existingIdx];
    const nextRetry = existing.retryCount + (params.errorMessage ? 1 : 0);
    const permanent = Boolean(params.errorMessage && isPermanentValidationError(params.errorMessage));
    const backoffMs = calculateRetryDelayMs(nextRetry);
    const updated: SyncOutboxItem = {
      ...existing,
      payload: params.payload,
      expectedVersion: params.expectedVersion ?? existing.expectedVersion,
      expectedUpdatedAt: existing.expectedUpdatedAt ?? params.expectedUpdatedAt,
      retryCount: nextRetry,
      status: permanent || nextRetry >= MAX_OUTBOX_RETRIES ? 'FAILED' : 'PENDING',
      errorMessage: params.errorMessage ?? existing.errorMessage,
      lastAttemptAt: params.errorMessage ? now : existing.lastAttemptAt,
      nextRetryAt: permanent
        ? undefined
        : params.errorMessage
        ? new Date(Date.now() + backoffMs).toISOString()
        : existing.nextRetryAt,
    };
    const nextOutbox = [...outbox];
    nextOutbox[existingIdx] = updated;
    return { nextOutbox, item: updated };
  }

  const uniqueSuffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;
  const permanent = Boolean(params.errorMessage && isPermanentValidationError(params.errorMessage));
  const newItem: SyncOutboxItem = {
    id: `sync_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    eventId: `evt_${uniqueSuffix}`,
    eventType: params.eventType,
    entityId: params.entityId,
    payload: params.payload,
    organizationId: params.organizationId,
    branchId: params.branchId,
    deviceId: params.deviceId,
    idempotencyKey,
    retryCount: params.errorMessage ? 1 : 0,
    status: permanent ? 'FAILED' : 'PENDING',
    errorMessage: params.errorMessage,
    expectedVersion: params.expectedVersion,
    expectedUpdatedAt: params.expectedUpdatedAt,
    lastAttemptAt: params.errorMessage ? now : undefined,
    nextRetryAt: permanent
      ? undefined
      : params.errorMessage
      ? new Date(Date.now() + BASE_RETRY_DELAY_MS).toISOString()
      : undefined,
    createdAt: now,
  };
  return { nextOutbox: [newItem, ...outbox], item: newItem };
}
