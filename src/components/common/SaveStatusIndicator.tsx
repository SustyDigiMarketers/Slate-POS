import React from 'react';
import { Check, AlertCircle, RefreshCw, CloudOff } from 'lucide-react';
import type { SaveLifecycleState } from '../../types';

export type SaveIndicatorState = SaveLifecycleState | 'OFFLINE_QUEUED';

export interface SaveStatusIndicatorProps {
  state: SaveIndicatorState;
  variant?: 'header' | 'inline';
  label?: string;
  error?: string | null;
  lastSavedAt?: string;
  pendingCount?: number;
  isOnline?: boolean;
  onRetry?: () => void;
  className?: string;
}

const CompactProgressRing: React.FC<{ className?: string }> = ({ className = 'text-[#056958]' }) => (
  <svg
    className={`w-3.5 h-3.5 animate-spin shrink-0 ${className}`}
    viewBox="0 0 16 16"
    fill="none"
    aria-hidden="true"
  >
    <circle
      cx="8"
      cy="8"
      r="6"
      stroke="currentColor"
      strokeOpacity="0.22"
      strokeWidth="2"
    />
    <path
      d="M14 8a6 6 0 0 0-6-6"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    />
  </svg>
);

export const SaveStatusIndicator: React.FC<SaveStatusIndicatorProps> = ({
  state,
  variant = 'inline',
  label,
  error,
  lastSavedAt,
  pendingCount = 0,
  isOnline = true,
  onRetry,
  className = '',
}) => {
  const isHeader = variant === 'header';

  if (state === 'IDLE' && pendingCount === 0) {
    return null;
  }

  if (state === 'SAVING') {
    return (
      <div
        role="status"
        aria-live="polite"
        className={`inline-flex items-center gap-1.5 text-[11px] font-medium whitespace-nowrap ${
          isHeader ? 'text-white/90 px-1.5 py-1' : 'text-[#3E564F]'
        } ${className}`}
      >
        <CompactProgressRing className={isHeader ? 'text-[#7FE0C7]' : 'text-[#056958]'} />
        <span>{label || 'Saving...'}</span>
      </div>
    );
  }

  if (state === 'FAILED') {
    return (
      <div
        role="status"
        aria-live="assertive"
        title={error || 'Save failed'}
        className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${
          isHeader
            ? 'text-rose-200 bg-rose-950/60 border border-rose-400/40 px-2 py-1 rounded-md'
            : 'text-rose-700'
        } ${className}`}
      >
        <AlertCircle className={`w-3.5 h-3.5 shrink-0 ${isHeader ? 'text-rose-300' : 'text-rose-600'}`} />
        <span className="whitespace-nowrap">{label || 'Save failed'}</span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className={`inline-flex items-center gap-1 underline font-semibold cursor-pointer whitespace-nowrap ${
              isHeader ? 'text-white hover:text-rose-100 ml-0.5' : 'text-rose-700 hover:text-rose-900 ml-0.5'
            }`}
          >
            <RefreshCw className="w-3 h-3 shrink-0" />
            <span>Retry</span>
          </button>
        )}
      </div>
    );
  }

  if (state === 'OFFLINE_QUEUED' || (isHeader && pendingCount > 0)) {
    return (
      <div
        role="status"
        aria-live="polite"
        title={
          error ||
          (isOnline
            ? `${pendingCount} change${pendingCount === 1 ? '' : 's'} waiting to sync with database`
            : 'Offline — changes queued locally and not yet saved to database')
        }
        className={`inline-flex items-center gap-1.5 text-[11px] font-medium whitespace-nowrap ${
          isHeader
            ? 'bg-[#045648] text-white border border-[#7FE0C7]/40 px-2 py-1 rounded-md'
            : 'text-amber-700'
        } ${className}`}
      >
        <CloudOff className={`w-3.5 h-3.5 shrink-0 ${isHeader ? 'text-[#7FE0C7]' : 'text-amber-600'}`} />
        <span>
          {label || (pendingCount > 0 ? `${pendingCount} pending` : 'Queued offline')}
        </span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className={`inline-flex items-center gap-1 underline font-semibold cursor-pointer ${
              isHeader ? 'text-[#7FE0C7] hover:text-white' : 'text-amber-800 hover:text-amber-950'
            }`}
          >
            <span>Sync</span>
          </button>
        )}
      </div>
    );
  }

  if (state === 'SAVED') {
    const savedTimeTitle = lastSavedAt
      ? `Saved to database at ${new Date(lastSavedAt).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        })}`
      : 'Saved to database';
    return (
      <div
        role="status"
        aria-live="polite"
        title={savedTimeTitle}
        className={`inline-flex items-center gap-1 text-[11px] font-medium whitespace-nowrap ${
          isHeader ? 'text-[#7FE0C7] px-1.5 py-1' : 'text-emerald-700'
        } ${className}`}
      >
        <Check className="w-3.5 h-3.5 shrink-0 stroke-[2.5]" />
        <span>{label || 'Saved'}</span>
      </div>
    );
  }

  return null;
};
