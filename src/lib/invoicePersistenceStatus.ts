/**
 * Whalecy — Central Invoice Persistence-Status Resolver
 *
 * Core Rule:
 *   An invoice is displayed as SAVED whenever its record has been successfully
 *   persisted and confirmed in Supabase (`syncStatus === 'SYNCED'`).
 *   Payment status (PAID / PAYMENT PENDING / PARTIALLY PAID / REFUNDED) and
 *   General Ledger posting status (GL Posted / GL Pending / GL Unverified) is
 *   tracked and displayed independently and NEVER inferred from persistence.
 */

import type { Sale } from '../types';

export type InvoicePersistenceStatus =
  | 'SAVED'
  | 'SAVING'
  | 'PENDING_SYNC'
  | 'SAVE_FAILED'
  | 'VERIFYING';

export type InvoicePaymentLabel =
  | 'PAID'
  | 'PAYMENT PENDING'
  | 'PARTIALLY PAID'
  | 'REFUNDED';

export type InvoiceGlDisplayStatus = 'GL_POSTED' | 'GL_PENDING' | 'GL_UNKNOWN' | 'GL_NOT_POSTED';

export type InvoiceBadgeTone = 'emerald' | 'sky' | 'amber' | 'rose';

export interface ResolveInvoicePersistenceOptions {
  /** Whether a journal entry exists for this sale in the store/DB (overrides sale.glPosted when provided). */
  hasPostedGl?: boolean;
  /** Whether an outbox event for this sale is actively in flight (SYNCING). */
  isSubmitting?: boolean;
}

export interface ResolvedInvoiceStatus {
  persistenceStatus: InvoicePersistenceStatus;
  persistenceLabel: 'SAVED' | 'SAVING' | 'PENDING SYNC' | 'SAVE FAILED' | 'VERIFYING';
  persistenceDetail: string;
  paymentLabel: InvoicePaymentLabel;
  /** Explicit status pairing matching Whalecy specification (e.g. "SAVED + PAYMENT PENDING"). */
  combinedLabel: string;
  glStatus: InvoiceGlDisplayStatus;
  glLabel: 'GL Posted' | 'GL Pending' | 'GL Unverified' | 'Not Posted';
  tone: InvoiceBadgeTone;
  /** True strictly when database persistence is confirmed. */
  isPersisted: boolean;
  /** True when the invoice is persisted AND its GL entry is confirmed posted. */
  isConfirmedGlSale: boolean;
}

export function resolveInvoicePaymentLabel(paymentStatus?: Sale['paymentStatus']): InvoicePaymentLabel {
  switch (paymentStatus) {
    case 'PAID':
      return 'PAID';
    case 'REFUNDED':
      return 'REFUNDED';
    case 'PARTIALLY_PAID':
      return 'PARTIALLY PAID';
    case 'OVERDUE':
    default:
      return 'PAYMENT PENDING';
  }
}

export function resolveInvoicePersistenceStatus(
  sale: Pick<Sale, 'syncStatus' | 'syncError' | 'paymentStatus' | 'isOfflineCreated' | 'glPosted' | 'dbConfirmedAt'>,
  options?: ResolveInvoicePersistenceOptions
): ResolvedInvoiceStatus {
  const paymentLabel = resolveInvoicePaymentLabel(sale.paymentStatus);

  // Determine GL status independently of persistence status.
  // NEVER infer GL_POSTED from syncStatus === 'SYNCED' alone.
  let glStatus: InvoiceGlDisplayStatus = 'GL_UNKNOWN';
  if (sale.syncStatus === 'FAILED') {
    glStatus = 'GL_NOT_POSTED';
  } else if (options?.hasPostedGl === true || sale.glPosted === true) {
    glStatus = 'GL_POSTED';
  } else if (options?.hasPostedGl === false || sale.glPosted === false) {
    glStatus = 'GL_PENDING';
  } else if (sale.syncStatus === 'SYNCED') {
    // Database persistence is confirmed, but GL status has not been independently verified
    glStatus = 'GL_UNKNOWN';
  } else {
    glStatus = 'GL_NOT_POSTED';
  }

  const glLabel: ResolvedInvoiceStatus['glLabel'] =
    glStatus === 'GL_POSTED'
      ? 'GL Posted'
      : glStatus === 'GL_PENDING'
      ? 'GL Pending'
      : glStatus === 'GL_UNKNOWN'
      ? 'GL Unverified'
      : 'Not Posted';

  // 1. Database persistence explicitly confirmed -> ALWAYS SAVED (independent of payment/GL)
  if (sale.syncStatus === 'SYNCED') {
    const confirmedHint = sale.dbConfirmedAt
      ? `Confirmed in database (${sale.dbConfirmedAt.slice(0, 19).replace('T', ' ')})`
      : 'Saved and confirmed in database';
    return {
      persistenceStatus: 'SAVED',
      persistenceLabel: 'SAVED',
      persistenceDetail: confirmedHint,
      paymentLabel,
      combinedLabel: `SAVED + ${paymentLabel}`,
      glStatus,
      glLabel,
      tone: 'emerald',
      isPersisted: true,
      isConfirmedGlSale: glStatus === 'GL_POSTED',
    };
  }

  // 2. Actively submitting to database
  if (sale.syncStatus === 'SYNCING' || options?.isSubmitting) {
    return {
      persistenceStatus: 'SAVING',
      persistenceLabel: 'SAVING',
      persistenceDetail: 'Submitting invoice to database for confirmation',
      paymentLabel,
      combinedLabel: 'SAVING',
      glStatus: 'GL_NOT_POSTED',
      glLabel: 'Not Posted',
      tone: 'sky',
      isPersisted: false,
      isConfirmedGlSale: false,
    };
  }

  // 3. Explicit database rejection -> SAVE FAILED
  if (sale.syncStatus === 'FAILED') {
    return {
      persistenceStatus: 'SAVE_FAILED',
      persistenceLabel: 'SAVE FAILED',
      persistenceDetail: sale.syncError || 'Database explicitly rejected this invoice',
      paymentLabel,
      combinedLabel: 'SAVE FAILED',
      glStatus: 'GL_NOT_POSTED',
      glLabel: 'Not Posted',
      tone: 'rose',
      isPersisted: false,
      isConfirmedGlSale: false,
    };
  }

  // 4. Uncertain network outcome -> VERIFYING / CONFIRMATION PENDING
  if (sale.syncStatus === 'VERIFYING') {
    return {
      persistenceStatus: 'VERIFYING',
      persistenceLabel: 'VERIFYING',
      persistenceDetail:
        sale.syncError || 'Network interruption — verifying invoice by idempotency key before retrying',
      paymentLabel,
      combinedLabel: 'VERIFYING / CONFIRMATION PENDING',
      glStatus: 'GL_NOT_POSTED',
      glLabel: 'Not Posted',
      tone: 'amber',
      isPersisted: false,
      isConfirmedGlSale: false,
    };
  }

  // 5. Offline / local-only / conflict awaiting sync -> PENDING SYNC
  return {
    persistenceStatus: 'PENDING_SYNC',
    persistenceLabel: 'PENDING SYNC',
    persistenceDetail:
      sale.syncStatus === 'CONFLICT'
        ? sale.syncError || 'Sync conflict detected — awaiting reconciliation'
        : sale.syncError || 'Stored locally — awaiting database confirmation',
    paymentLabel,
    combinedLabel: 'PENDING SYNC',
    glStatus: 'GL_NOT_POSTED',
    glLabel: 'Not Posted',
    tone: 'amber',
    isPersisted: false,
    isConfirmedGlSale: false,
  };
}
