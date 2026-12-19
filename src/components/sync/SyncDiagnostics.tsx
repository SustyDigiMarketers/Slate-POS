/**
 * SLATE POS — Durable Outbox Sync & Windows Desktop Diagnostics
 * Queue monitoring, idempotency validation, local SQLite/JSON backup, and offline network simulation
 * Styled with SLATE POS Theme (#056958 / #7FE0C7 / #FFFFFF)
 */

import React, { useState, useEffect } from 'react';
import { SyncOutboxItem } from '../../types';
import { offlineStore } from '../../lib/offlineStore';
import { formatDate } from '../../lib/formatters';
import { THEME } from '../../lib/theme';
import {
  Cloud,
  RefreshCw,
  Wifi,
  WifiOff,
  HardDrive,
  Download,
  AlertTriangle,
  CheckCircle2,
  Code,
  RotateCcw,
  X,
  Database,
} from 'lucide-react';
import { isSupabaseConfigured, getSupabaseConfigStatus } from '../../lib/supabaseClient';
import { evaluateTenantIntegrityReport } from '../../lib/platformIntegrity';
import { resolveApiUrl } from '../../lib/apiUrl';
import { Button } from '../common/Button';

export const SyncDiagnostics: React.FC = () => {
  const [outbox, setOutbox] = useState<SyncOutboxItem[]>(offlineStore.getSyncOutbox());
  const [isOffline, setIsOffline] = useState(offlineStore.isOffline());
  const [lastSyncError, setLastSyncError] = useState<string | null>(offlineStore.getLastSyncError());
  const [isSyncing, setIsSyncing] = useState(false);
  const [isRetryingFailed, setIsRetryingFailed] = useState(false);
  const [isHydrating, setIsHydrating] = useState(false);
  const [isProbingHealth, setIsProbingHealth] = useState(false);
  const [liveHealth, setLiveHealth] = useState<{
    checkedAt: string;
    status: string;
    database: string;
    privilegedServerConfigured: boolean;
    accountingSchemaReady?: boolean;
    financialSchemaReady?: boolean;
    securitySchemaReady?: boolean;
    integritySchemaReady?: boolean;
    missingTables?: string[];
    missingIntegrityTables?: string[];
    error?: string;
  } | null>(null);
  const [selectedPayload, setSelectedPayload] = useState<any | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const dbStatus = getSupabaseConfigStatus();
  const device = offlineStore.getDeviceRegistration();
  const activeOrg = offlineStore.getOrganization();
  const activeUser = offlineStore.getActiveUser();
  const isAdmin =
    activeUser.role === 'SUPER_ADMIN' ||
    activeUser.role === 'ORG_ADMIN' ||
    activeUser.role === 'MANAGER';

  useEffect(() => {
    const unsub = offlineStore.subscribe(() => {
      setOutbox(offlineStore.getSyncOutbox());
      setIsOffline(offlineStore.isOffline());
      setLastSyncError(offlineStore.getLastSyncError());
    });
    return unsub;
  }, []);

  const handleSyncNow = async () => {
    setIsSyncing(true);
    setBanner(null);
    try {
      const result = await offlineStore.synchronizeOutbox();
      setBanner({
        type: result.errors > 0 ? 'error' : 'success',
        text: `Sync completed. Successfully synced: ${result.syncedCount} events. Errors: ${result.errors}`,
      });
    } catch (e: any) {
      setBanner({
        type: 'error',
        text: `Sync error: ${e.message}`,
      });
    } finally {
      setIsSyncing(false);
    }
  };

  const handleFetchCloudData = async () => {
    setIsHydrating(true);
    setBanner(null);
    try {
      const result = await offlineStore.hydrateFromSupabase();
      if (result.success) {
        setBanner({
          type: 'success',
          text: `Successfully fetched and merged ${result.loadedCount} persistent records from Supabase PostgreSQL.`,
        });
      } else {
        setBanner({
          type: 'info',
          text: 'Supabase is not configured, or current terminal is offline.',
        });
      }
    } catch (e: any) {
      setBanner({
        type: 'error',
        text: `Cloud sync error: ${e.message}`,
      });
    } finally {
      setIsHydrating(false);
    }
  };

  const handleExportBackup = () => {
    const dump = offlineStore.exportDatabaseDump();
    const blob = new Blob([dump], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `whalecy_backup_${device.terminalCode}_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleBackupPendingOutbox = () => {
    offlineStore.backupPendingOutbox('manual_download');
    const dump = offlineStore.exportPendingOutboxBackup();
    const blob = new Blob([dump], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `whalecy_pending_outbox_${device.terminalCode}_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setBanner({
      type: 'success',
      text: 'Saved backup snapshot of pending/failed outbox events without modifying queue records.',
    });
  };

  const handleProbeHealth = async () => {
    setIsProbingHealth(true);
    try {
      const resp = await fetch(resolveApiUrl('/api/health?check=readiness'), {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const json = await resp.json().catch(() => ({}));
      setLiveHealth({
        checkedAt: new Date().toISOString(),
        status: json.status || (resp.ok ? 'ready' : 'not_ready'),
        database: json.database || 'error',
        privilegedServerConfigured: Boolean(json.privilegedServerConfigured),
        accountingSchemaReady: json.accountingSchemaReady,
        financialSchemaReady: json.financialSchemaReady,
        securitySchemaReady: json.securitySchemaReady,
        integritySchemaReady: json.integritySchemaReady,
        missingTables: Array.isArray(json.missingTables) ? json.missingTables : [],
        missingIntegrityTables: Array.isArray(json.missingIntegrityTables) ? json.missingIntegrityTables : [],
        error: json.databaseError || json.configurationError,
      });
    } catch (e: any) {
      setLiveHealth({
        checkedAt: new Date().toISOString(),
        status: 'unreachable',
        database: 'error',
        privilegedServerConfigured: false,
        error: e?.message || 'Unable to reach /api/health readiness endpoint.',
      });
    } finally {
      setIsProbingHealth(false);
    }
  };

  const handleRetryFailed = async () => {
    setIsRetryingFailed(true);
    setBanner(null);
    try {
      const result = await offlineStore.retryFailedSync();
      setBanner({
        type: result.errors > 0 ? 'error' : 'success',
        text: `Backed up pending payloads and retried failed events. Synced: ${result.syncedCount}. Remaining errors: ${result.errors}`,
      });
    } catch (e: any) {
      setBanner({
        type: 'error',
        text: `Retry failed: ${e.message}`,
      });
    } finally {
      setIsRetryingFailed(false);
    }
  };

  const handleResetFactory = () => {
    const unsyncedTotal = outbox.filter(
      (i) => i.status === 'PENDING' || i.status === 'CONFLICT' || i.status === 'FAILED' || i.status === 'SYNCING'
    ).length;
    if (unsyncedTotal > 0) {
      setConfirmReset(false);
      setBanner({
        type: 'error',
        text: `Reset blocked: ${unsyncedTotal} unsynchronized transaction(s) remain in the outbox. Back up and resolve them before resetting local cache.`,
      });
      return;
    }
    if (!confirmReset) {
      setConfirmReset(true);
      return;
    }
    offlineStore.backupPendingOutbox('pre_reset');
    offlineStore.resetToFactorySeed();
    setConfirmReset(false);
    setBanner({
      type: 'info',
      text: 'Local workspace cache reset cleanly (zero unsynced records existed).',
    });
  };

  const pendingOnlyCount = outbox.filter((i) => i.status === 'PENDING' || i.status === 'SYNCING').length;
  const failedCount = outbox.filter((i) => i.status === 'FAILED').length;
  const conflictCount = outbox.filter((i) => i.status === 'CONFLICT').length;
  const pendingCount = pendingOnlyCount + failedCount + conflictCount;
  const syncedCount = outbox.filter((i) => i.status === 'SYNCED').length;
  const backupCount = offlineStore.getOutboxBackups().length;
  const salesRecon = offlineStore.getSalesGlReconciliation({
    organizationId: activeOrg.id || undefined,
  });
  const integrityReport = evaluateTenantIntegrityReport({
    organizationId: activeOrg.id || '',
    sales: offlineStore.getSales(),
    outbox,
    journals: offlineStore.getJournalEntries(activeOrg.id || undefined),
    missingGlSaleIds: salesRecon.unpostedSales.map((s) => s.id),
  });

  return (
    <div className="space-y-6">
      {/* Supabase PostgreSQL Integration Status Banner */}
      <div className={`p-4 rounded-lg border flex flex-col md:flex-row md:items-center justify-between gap-3 shadow-2xs ${
        dbStatus.isConfigured
          ? 'bg-[#7FE0C7]/20 border-[#7FE0C7] text-[#0B1D17]'
          : 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
      }`}>
        <div className="flex items-center gap-3">
          <Database className={`w-5 h-5 shrink-0 ${dbStatus.isConfigured ? 'text-[#056958]' : 'text-[#D97706]'}`} />
          <div>
            <div className="text-sm font-bold flex items-center gap-2">
              <span>Database Backend: {dbStatus.isConfigured ? 'Supabase PostgreSQL (Connected)' : 'Local SQLite/Storage (Offline Mode)'}</span>
              <span className={`text-[10px] px-2 py-0.5 rounded font-bold uppercase tracking-wider ${
                dbStatus.isConfigured ? 'bg-[#056958] text-white border border-[#045648]' : 'bg-[#FEF3C7] text-[#92400E] border border-[#FDE68A]'
              }`}>
                {dbStatus.isConfigured ? 'Remote PostgreSQL' : 'Local Durable'}
              </span>
            </div>
            <p className="text-xs opacity-90 mt-0.5">
              {dbStatus.isConfigured
                ? 'All transactions, products, customers, and inventory synchronize atomically with PostgreSQL migrations.'
                : dbStatus.message}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleProbeHealth}
            isLoading={isProbingHealth}
            loadingText="Probing..."
            leftIcon={<Database className="w-3.5 h-3.5" />}
          >
            Check DB Health
          </Button>
          {dbStatus.isConfigured && (
            <Button
              variant="primary"
              size="sm"
              onClick={handleFetchCloudData}
              disabled={isOffline}
              isLoading={isHydrating}
              loadingText="Hydrating..."
              leftIcon={<Download className="w-3.5 h-3.5" />}
            >
              Pull Cloud Database
            </Button>
          )}
        </div>
      </div>

      {/* Live Database Readiness Probe Results */}
      {liveHealth && (
        <div
          className={`p-3.5 rounded-lg border text-xs space-y-1.5 ${
            liveHealth.status === 'ready' && liveHealth.database === 'connected'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <div className="font-bold flex flex-wrap items-center gap-2">
            <span>Live Readiness: {liveHealth.status.toUpperCase()}</span>
            <span>· DB: {liveHealth.database}</span>
            <span>· Privileged Server: {liveHealth.privilegedServerConfigured ? 'OK' : 'MISSING'}</span>
            {typeof liveHealth.integritySchemaReady === 'boolean' && (
              <span>· Integrity Schema: {liveHealth.integritySchemaReady ? 'OK' : 'MISSING'}</span>
            )}
            <span className="text-[10px] opacity-75">Checked {formatDate(liveHealth.checkedAt, true)}</span>
          </div>
          {liveHealth.error && <div className="font-medium break-words">{liveHealth.error}</div>}
          {((liveHealth.missingTables?.length ?? 0) > 0 || (liveHealth.missingIntegrityTables?.length ?? 0) > 0) && (
            <div className="text-[11px] break-words">
              Missing tables:{' '}
              {[...(liveHealth.missingTables || []), ...(liveHealth.missingIntegrityTables || [])].join(', ')}
            </div>
          )}
        </div>
      )}

      {/* Platform-Wide Data Integrity Alerts */}
      {integrityReport.alerts.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 space-y-2 shadow-2xs">
          <div className="flex items-center gap-2 text-xs font-bold text-amber-900 uppercase tracking-wider">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
            <span>Platform Data Integrity Alerts ({integrityReport.alerts.length})</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {integrityReport.alerts.map((alert) => (
              <div
                key={alert.code}
                className={`p-2.5 rounded border text-xs ${
                  alert.severity === 'CRITICAL'
                    ? 'bg-rose-50 border-rose-200 text-rose-900'
                    : 'bg-white border-amber-200 text-amber-900'
                }`}
              >
                <div className="font-bold">{alert.title}</div>
                <div className="text-[11px] opacity-90 mt-0.5">{alert.message}</div>
                {alert.affectedIds.length > 0 && (
                  <div className="text-[10px] tabular-nums opacity-80 mt-1 break-all">
                    IDs: {alert.affectedIds.slice(0, 6).join(', ')}
                    {alert.affectedIds.length > 6 ? ` (+${alert.affectedIds.length - 6} more)` : ''}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Inline Sync Action Banner */}
      {banner && (
        <div
          className={`p-3.5 rounded-lg border text-xs font-semibold flex items-center justify-between gap-3 ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : banner.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-amber-50 border-amber-200 text-amber-800'
          }`}
        >
          <span>{banner.text}</span>
          <Button
            variant="icon"
            size="icon-sm"
            onClick={() => setBanner(null)}
            aria-label="Dismiss banner"
          >
            <X className="w-4 h-4" />
          </Button>
        </div>
      )}

      {/* Last Cloud Sync Error Banner */}
      {lastSyncError && (
        <div className="p-3.5 rounded-lg border bg-rose-50 border-rose-200 text-rose-800 text-xs flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span className="truncate font-semibold">Last Cloud Sync Error: {lastSyncError}</span>
          </div>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => offlineStore.clearLastSyncError()}
            className="shrink-0"
          >
            Dismiss
          </Button>
        </div>
      )}

      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-lg border border-[#CBDAD4] shadow-2xs">
        <div>
          <h1 className="text-xl font-bold text-[#0B1D17] flex items-center gap-2">
            <span>Durable Sync Outbox &amp; Diagnostics</span>
            <span className="text-xs tabular-nums text-[#056958] bg-[#7FE0C7]/25 px-2 py-0.5 rounded font-bold border border-[#7FE0C7]/60">
              {outbox.length} Events Total
            </span>
          </h1>
          <p className="text-xs text-[#5B726B] mt-0.5">
            Idempotent transactional outbox queue, local SQLite storage telemetry, and conflict resolution.
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <Button
            variant="secondary"
            size="sm"
            leftIcon={isOffline ? <WifiOff className="w-4 h-4 text-[#D97706]" /> : <Wifi className="w-4 h-4 text-[#056958]" />}
            onClick={() => offlineStore.toggleSimulatedOffline()}
            className={isOffline ? '!bg-[#FEF3C7] !text-[#92400E] !border-[#FDE68A]' : ''}
          >
            {isOffline ? 'Simulating Offline' : 'Connected (Online)'}
          </Button>

          {isAdmin && (failedCount > 0 || conflictCount > 0) && (
            <Button
              variant="secondary"
              size="sm"
              onClick={handleRetryFailed}
              disabled={isOffline}
              isLoading={isRetryingFailed}
              loadingText="Retrying..."
              leftIcon={<RotateCcw className="w-3.5 h-3.5 text-rose-700" />}
            >
              Backup &amp; Retry Failed ({failedCount + conflictCount})
            </Button>
          )}

          <Button
            variant="primary"
            size="sm"
            onClick={handleSyncNow}
            disabled={isOffline}
            isLoading={isSyncing}
            loadingText="Syncing..."
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            Trigger Sync Now
          </Button>
        </div>
      </div>

      {/* Device Registration & Hardware Identity Strip */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-white p-4 rounded-lg border border-[#CBDAD4] shadow-2xs">
          <div className="text-xs text-[#5B726B] mb-1">Terminal ID &amp; Host</div>
          <div className="text-sm font-bold text-[#0B1D17] tabular-nums">{device.terminalCode}</div>
          <div className="text-[11px] text-[#5B726B] tabular-nums mt-0.5">{device.hostMachine}</div>
        </div>

        <div className="bg-white p-4 rounded-lg border border-[#CBDAD4] shadow-2xs">
          <div className="text-xs text-[#5B726B] mb-1">Operating System Shell</div>
          <div className="text-sm font-bold text-[#0B1D17]">{device.osRelease}</div>
          <div className="text-[11px] text-[#5B726B] tabular-nums mt-0.5">{device.platform}</div>
        </div>

        <div className="bg-white p-4 rounded-lg border border-[#CBDAD4] shadow-2xs">
          <div className="text-xs text-[#5B726B] mb-1">Outbox Queue Status</div>
          <div className="text-sm font-bold text-[#0B1D17] tabular-nums">
            <span className="text-[#92400E] font-extrabold">{pendingOnlyCount}</span> Pending ·{' '}
            <span className="text-rose-700 font-extrabold">{failedCount + conflictCount}</span> Failed/Conflict ·{' '}
            <span className="text-[#056958] font-bold">{syncedCount}</span> Synced
          </div>
          <div className="text-[11px] text-[#5B726B] mt-0.5 tabular-nums">
            Backups: {backupCount} · Last sync:{' '}
            {integrityReport.lastSuccessfulSyncAt
              ? formatDate(integrityReport.lastSuccessfulSyncAt, true)
              : 'Not yet confirmed'}
          </div>
        </div>

        <div className="bg-white p-4 rounded-lg border border-[#CBDAD4] shadow-2xs">
          <div className="text-xs text-[#5B726B] mb-1">Database Backup &amp; Recovery</div>
          {!confirmReset ? (
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              <Button
                variant="secondary"
                size="xs"
                onClick={handleBackupPendingOutbox}
                className="flex-1"
                title="Backup pending/failed outbox payloads without modifying them"
              >
                Backup Pending
              </Button>
              <Button
                variant="secondary"
                size="xs"
                onClick={handleExportBackup}
                className="flex-1"
              >
                Export JSON
              </Button>
              {isAdmin && (
                <Button
                  variant="destructive-outline"
                  size="xs"
                  onClick={handleResetFactory}
                  disabled={pendingCount > 0}
                  title={
                    pendingCount > 0
                      ? 'Disabled while unsynchronized transactions remain in outbox'
                      : 'Reset local workspace cache'
                  }
                >
                  Reset Cache
                </Button>
              )}
            </div>
          ) : (
            <div className="mt-1 space-y-1.5">
              <div className="text-[11px] font-semibold text-rose-700">Clear unsynced local cache?</div>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="destructive"
                  size="xs"
                  onClick={handleResetFactory}
                  className="flex-1"
                >
                  Confirm Reset
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setConfirmReset(false)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Transactional Outbox Events Table */}
      <div className="bg-white rounded-lg border border-[#CBDAD4] overflow-hidden shadow-2xs">
        <div className="px-5 py-3.5 border-b border-[#CBDAD4] bg-[#F4F8F6] flex items-center justify-between">
          <h2 className="text-xs font-bold text-[#0B1D17] uppercase tracking-wider">
            Durable Outbox Queue (Ordered FIFO)
          </h2>
          <span className="text-xs text-[#5B726B] tabular-nums">
            Device Fingerprint: {device.deviceId}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#F4F8F6] text-[#3E564F] border-b border-[#CBDAD4]">
              <tr>
                <th className="py-2.5 px-4 font-bold">Event ID &amp; Type</th>
                <th className="py-2.5 px-4 font-bold">Created At</th>
                <th className="py-2.5 px-4 font-bold">Entity ID</th>
                <th className="py-2.5 px-4 font-bold tabular-nums">Idempotency Key</th>
                <th className="py-2.5 px-4 font-bold text-center">Retries</th>
                <th className="py-2.5 px-4 font-bold text-center">Status</th>
                <th className="py-2.5 px-4 font-bold text-right">Payload</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#DCEAE4]">
              {outbox.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-[#5B726B]">
                    <CheckCircle2 className="w-8 h-8 text-[#056958] mx-auto mb-1 stroke-[1.5]" />
                    <div className="text-[#0B1D17] font-medium">Outbox queue is empty. All local events are fully synchronized.</div>
                  </td>
                </tr>
              ) : (
                outbox.map((item) => (
                  <tr key={item.id} className="hover:bg-[#EDF4F1] transition-colors">
                    <td className="py-2.5 px-4">
                      <div className="font-bold text-[#0B1D17]">{item.eventType}</div>
                      <div className="text-[10px] text-[#5B726B] tabular-nums">{item.eventId}</div>
                    </td>
                    <td className="py-2.5 px-4 tabular-nums text-[#3E564F] text-[11px]">
                      {formatDate(item.createdAt, true)}
                    </td>
                    <td className="py-2.5 px-4 tabular-nums text-[#0B1D17] text-[11px]">
                      <div>{item.entityId}</div>
                      {item.errorMessage && (
                        <div className="text-[10px] text-rose-700 mt-0.5 max-w-xs break-words">
                          {item.errorMessage}
                        </div>
                      )}
                      {item.lastAttemptAt && (
                        <div className="text-[10px] text-[#5B726B] mt-0.5">
                          Last attempt: {formatDate(item.lastAttemptAt, true)}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 tabular-nums text-[#5B726B] text-[11px]">
                      {item.idempotencyKey}
                    </td>
                    <td className="py-2.5 px-4 text-center tabular-nums text-[#0B1D17]">
                      {item.retryCount}
                    </td>
                    <td className="py-2.5 px-4 text-center">
                      <span
                        className={`text-[10px] tabular-nums px-2 py-0.5 rounded font-bold ${
                          item.status === 'SYNCED'
                            ? 'bg-[#7FE0C7]/25 text-[#056958]'
                            : item.status === 'SYNCING'
                            ? 'bg-[#E6F7F2] text-[#0E5A5E] animate-pulse'
                            : item.status === 'FAILED' || item.status === 'CONFLICT'
                            ? 'bg-rose-50 text-rose-700 border border-rose-200'
                            : 'bg-[#FEF3C7] text-[#92400E] border border-[#FDE68A]'
                        }`}
                      >
                        {item.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <Button
                        variant="secondary"
                        size="xs"
                        leftIcon={<Code className="w-3 h-3" />}
                        onClick={() => setSelectedPayload(item.payload)}
                        className="ml-auto"
                      >
                        Inspect
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* JSON PAYLOAD INSPECTOR MODAL */}
      {selectedPayload && (
        <div className="fixed inset-0 bg-[#0F3D36]/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-[#056958] text-white rounded-lg shadow-xl border border-[#0F3D36] w-full max-w-xl p-5 space-y-3 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between pb-2 border-b border-[#0F3D36]">
              <h3 className="text-sm tabular-nums font-bold text-white">Event Payload Inspector</h3>
              <Button
                variant="icon-dark"
                size="icon-sm"
                onClick={() => setSelectedPayload(null)}
                aria-label="Close payload inspector"
              >
                <X className="w-4 h-4" />
              </Button>
            </div>
            <pre className="flex-1 overflow-y-auto tabular-nums text-xs text-white bg-[#0F3D36] p-3 rounded border border-[#045648] leading-relaxed">
              {JSON.stringify(selectedPayload, null, 2)}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};
