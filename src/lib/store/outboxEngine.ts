/**
 * SLATE POS — Outbox Retry Backoff & Batch Selection Engine
 * Guarantees exponential retry backoff, conflict preservation, and zero silent drops.
 */

import { SyncEventType, SyncOutboxItem } from '../../types';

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

export function selectDueOutboxItems(
  outbox: SyncOutboxItem[],
  forceRetry: boolean,
  nowMs: number = Date.now()
): SyncOutboxItem[] {
  return outbox.filter((item) => {
    if (item.status !== 'PENDING' && item.status !== 'CONFLICT' && !(forceRetry && item.status === 'FAILED')) {
      return false;
    }
    if (!forceRetry && item.nextRetryAt) {
      return new Date(item.nextRetryAt).getTime() <= nowMs;
    }
    return true;
  });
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
    const backoffMs = calculateRetryDelayMs(nextRetry);
    const updated: SyncOutboxItem = {
      ...existing,
      payload: params.payload,
      expectedVersion: params.expectedVersion ?? existing.expectedVersion,
      retryCount: nextRetry,
      status: nextRetry >= MAX_OUTBOX_RETRIES ? 'FAILED' : 'PENDING',
      errorMessage: params.errorMessage ?? existing.errorMessage,
      lastAttemptAt: params.errorMessage ? now : existing.lastAttemptAt,
      nextRetryAt: params.errorMessage ? new Date(Date.now() + backoffMs).toISOString() : existing.nextRetryAt,
    };
    const nextOutbox = [...outbox];
    nextOutbox[existingIdx] = updated;
    return { nextOutbox, item: updated };
  }

  const newItem: SyncOutboxItem = {
    id: `sync_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    eventId: `evt_${Date.now()}`,
    eventType: params.eventType,
    entityId: params.entityId,
    payload: params.payload,
    organizationId: params.organizationId,
    branchId: params.branchId,
    deviceId: params.deviceId,
    idempotencyKey,
    retryCount: params.errorMessage ? 1 : 0,
    status: 'PENDING',
    errorMessage: params.errorMessage,
    expectedVersion: params.expectedVersion,
    lastAttemptAt: params.errorMessage ? now : undefined,
    nextRetryAt: params.errorMessage ? new Date(Date.now() + BASE_RETRY_DELAY_MS).toISOString() : undefined,
    createdAt: now,
  };
  return { nextOutbox: [newItem, ...outbox], item: newItem };
}
