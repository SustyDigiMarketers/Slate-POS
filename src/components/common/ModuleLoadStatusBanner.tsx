import React, { useEffect, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { offlineStore } from '../../lib/offlineStore';
import { Button } from './Button';

interface ModuleLoadStatusBannerProps {
  scope?: string;
  onReload?: () => void;
  className?: string;
}

export const ModuleLoadStatusBanner: React.FC<ModuleLoadStatusBannerProps> = ({
  scope = 'global',
  onReload,
  className = '',
}) => {
  const [status, setStatus] = useState(() => offlineStore.getModuleLoadStatus(scope));
  const [isRetrying, setIsRetrying] = useState(false);

  useEffect(() => {
    const sync = () => setStatus(offlineStore.getModuleLoadStatus(scope));
    sync();
    return offlineStore.subscribe(sync);
  }, [scope]);

  const handleRetry = async () => {
    if (isRetrying) return;
    setIsRetrying(true);
    try {
      const res = await offlineStore.refreshModuleData(scope);
      if (res.success) {
        onReload?.();
      }
    } finally {
      setIsRetrying(false);
    }
  };

  if (status.state === 'LOADING' || isRetrying) {
    return (
      <div
        role="status"
        aria-live="polite"
        className={`px-3.5 py-2 rounded-lg bg-[#7FE0C7]/15 border border-[#7FE0C7]/50 text-[#056958] text-xs font-medium flex items-center gap-2 ${className}`}
      >
        <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
        <span>Loading latest records from database...</span>
      </div>
    );
  }

  if (status.state === 'ERROR') {
    return (
      <div
        role="alert"
        className={`px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex flex-wrap items-center justify-between gap-2 ${className}`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span className="truncate">
            {status.error || 'Unable to load latest records from database.'}
          </span>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="xs"
          onClick={() => void handleRetry()}
          leftIcon={<RefreshCw className="w-3 h-3" />}
          className="shrink-0 border-rose-300 text-rose-800 hover:bg-rose-100"
        >
          Retry
        </Button>
      </div>
    );
  }

  return null;
};
