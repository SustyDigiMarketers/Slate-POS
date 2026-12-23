/**
 * Whalecy — Shared Invoice Persistence Status Badge
 * Renders the canonical SAVED / SAVING / PENDING SYNC / VERIFYING / SAVE FAILED indicator
 * strictly from resolveInvoicePersistenceStatus(), independent of payment and GL status.
 */

import React from 'react';
import {
  CheckCircle2,
  Clock,
  AlertTriangle,
  Loader2,
  ShieldQuestion,
} from 'lucide-react';
import type { Sale } from '../../types';
import {
  resolveInvoicePersistenceStatus,
  type ResolveInvoicePersistenceOptions,
} from '../../lib/invoicePersistenceStatus';

export interface InvoicePersistenceBadgeProps {
  sale: Pick<
    Sale,
    'syncStatus' | 'syncError' | 'paymentStatus' | 'isOfflineCreated' | 'glPosted' | 'dbConfirmedAt'
  >;
  options?: ResolveInvoicePersistenceOptions;
  /** Compact mode renders concise icon + label for table rows; detail mode renders full combined label. */
  variant?: 'compact' | 'detail' | 'header';
  /** Optionally render the GL status chip separately alongside persistence status. */
  showGlBadge?: boolean;
  className?: string;
}

export const InvoicePersistenceBadge: React.FC<InvoicePersistenceBadgeProps> = ({
  sale,
  options,
  variant = 'compact',
  showGlBadge = false,
  className = '',
}) => {
  const resolved = resolveInvoicePersistenceStatus(sale, options);
  const label =
    variant === 'detail'
      ? resolved.combinedLabel
      : resolved.persistenceStatus === 'VERIFYING' && variant === 'header'
      ? 'VERIFYING / CONFIRMATION PENDING'
      : resolved.persistenceLabel;

  const toneClasses =
    variant === 'header'
      ? resolved.tone === 'emerald'
        ? 'bg-[#7FE0C7]/20 text-[#CFF5EA] border-[#7FE0C7]/50'
        : resolved.tone === 'rose'
        ? 'bg-rose-500/25 text-rose-100 border-rose-300/60'
        : resolved.tone === 'sky'
        ? 'bg-sky-500/25 text-sky-100 border-sky-300/60'
        : 'bg-amber-400/20 text-amber-100 border-amber-300/50'
      : resolved.tone === 'emerald'
      ? 'bg-[#E6F7F2] text-[#056958] border-[#7FE0C7]'
      : resolved.tone === 'rose'
      ? 'bg-rose-50 text-rose-800 border-rose-200'
      : resolved.tone === 'sky'
      ? 'bg-sky-50 text-sky-800 border-sky-200'
      : 'bg-amber-50 text-amber-900 border-amber-200';

  const Icon =
    resolved.persistenceStatus === 'SAVED'
      ? CheckCircle2
      : resolved.persistenceStatus === 'SAVING'
      ? Loader2
      : resolved.persistenceStatus === 'SAVE_FAILED'
      ? AlertTriangle
      : resolved.persistenceStatus === 'VERIFYING'
      ? ShieldQuestion
      : Clock;

  const glBadgeClasses =
    variant === 'header'
      ? resolved.glStatus === 'GL_POSTED'
        ? 'bg-white/15 text-[#CFF5EA] border-white/25'
        : resolved.glStatus === 'GL_UNKNOWN'
        ? 'bg-slate-400/20 text-slate-100 border-slate-300/40'
        : 'bg-amber-400/20 text-amber-100 border-amber-300/40'
      : resolved.glStatus === 'GL_POSTED'
      ? 'bg-[#F4F8F6] text-[#0F3D36] border-[#CBDAD4]'
      : resolved.glStatus === 'GL_UNKNOWN'
      ? 'bg-slate-50 text-slate-700 border-slate-300'
      : 'bg-amber-50 text-amber-800 border-amber-200';

  return (
    <span className={`inline-flex items-center gap-1.5 flex-wrap ${className}`}>
      <span
        data-persistence-status={resolved.persistenceStatus}
        title={resolved.persistenceDetail}
        className={`inline-flex items-center gap-1 rounded border font-bold whitespace-nowrap ${
          variant === 'compact' ? 'px-1.5 py-0.5 text-[9px] tracking-wide' : 'px-2 py-0.5 text-[10px] tracking-wide'
        } ${toneClasses}`}
      >
        <Icon
          className={`${variant === 'compact' ? 'w-2.5 h-2.5' : 'w-3 h-3'} shrink-0 ${
            resolved.persistenceStatus === 'SAVING' ? 'animate-spin' : ''
          }`}
          aria-hidden="true"
        />
        <span>{label}</span>
      </span>

      {showGlBadge && (
        <span
          data-gl-status={resolved.glStatus}
          title={
            resolved.glStatus === 'GL_POSTED'
              ? 'General Ledger journal entry is confirmed posted for this invoice'
              : resolved.glStatus === 'GL_UNKNOWN'
              ? 'Invoice is saved in database, but General Ledger posting status has not been independently verified'
              : resolved.glStatus === 'GL_PENDING'
              ? 'Invoice is saved in database; General Ledger posting is pending'
              : 'General Ledger entry is not posted'
          }
          className={`inline-flex items-center rounded border font-semibold whitespace-nowrap ${
            variant === 'compact' ? 'px-1.5 py-0.5 text-[9px]' : 'px-2 py-0.5 text-[10px]'
          } ${glBadgeClasses}`}
        >
          {resolved.glLabel}
        </span>
      )}
    </span>
  );
};
