/**
 * SLATE POS — Auditable Bulk Updates & Master Data Import Module
 * Supports Excel/CSV templates, interactive column mapping, validation, duplicate detection,
 * downloadable error logs, approval confirmation for sensitive financial adjustments, and audit trail.
 */

import React, { useState, useEffect, useMemo } from 'react';
import { offlineStore } from '../../lib/offlineStore';
import {
  BulkDuplicateMode,
  BulkImportBatch,
  BulkImportEntityType,
} from '../../types';
import {
  BULK_ENTITY_SCHEMAS,
  NON_BULK_POSTED_LEDGER_EXCLUSIONS,
} from '../../lib/bulk/bulkSchemas';
import {
  buildAutoColumnMapping,
  buildBulkErrorReportCsv,
  downloadEntityBulkTemplate,
  exportCatalogToExcel,
  exportEntityRecordsToExcel,
  parseBulkUploadedFile,
  triggerBlobDownload,
} from '../../lib/bulk/bulkEngine';
import { stripTenantOverrideKeys } from '../../lib/bulk/bulkSecurity';
import {
  FileUp,
  Download,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  Table2,
  X,
  Lock,
} from 'lucide-react';
import { Button, buttonVariants } from '../common/Button';
import { HeaderActionMenu } from '../common/HeaderActionMenu';
import { hasPermission } from '../../lib/permissions';

const ENTITY_LIST = Object.values(BULK_ENTITY_SCHEMAS);

const DUPLICATE_MODE_LABELS: Array<{ id: BulkDuplicateMode; label: string }> = [
  { id: 'UPDATE_BY_CODE', label: 'Update existing by Code / SKU / Phone' },
  { id: 'UPDATE_BY_ID', label: 'Update existing by ID' },
  { id: 'SKIP_DUPLICATES', label: 'Skip Duplicates (Default Safe)' },
  { id: 'CREATE_ONLY', label: 'Create New Only (Error on Duplicate)' },
];

export const BulkUpdatesPage: React.FC = () => {
  const [batches, setBatches] = useState<BulkImportBatch[]>(offlineStore.getBulkImportBatches());
  const [selectedEntity, setSelectedEntity] = useState<BulkImportEntityType>('CUSTOMERS');
  const [duplicateMode, setDuplicateMode] = useState<BulkDuplicateMode>('SKIP_DUPLICATES');
  const [fileName, setFileName] = useState<string>('');
  const [rawHeaders, setRawHeaders] = useState<string[]>([]);
  const [rawRows, setRawRows] = useState<Record<string, any>[]>([]);
  const [columnMap, setColumnMap] = useState<Record<string, string>>({});
  const [approvalChecked, setApprovalChecked] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const unsub = offlineStore.subscribe(() => {
      setBatches(offlineStore.getBulkImportBatches());
    });
    return unsub;
  }, []);

  const schemaDef = useMemo(
    () => BULK_ENTITY_SCHEMAS[selectedEntity] || BULK_ENTITY_SCHEMAS.CUSTOMERS,
    [selectedEntity]
  );

  const expectedColumns = useMemo(
    () => schemaDef.fields.map((f) => f.key),
    [schemaDef]
  );

  const handleDownloadTemplate = async (format: 'xlsx' | 'csv') => {
    const filename = await downloadEntityBulkTemplate(selectedEntity, format);
    setFeedback({ type: 'success', text: `Downloaded ${format.toUpperCase()} template "${filename}".` });
  };

  const handleExportMaster = async () => {
    if (selectedEntity === 'PRODUCTS') {
      const res = await exportCatalogToExcel(offlineStore.getProducts(), 'ALL');
      setFeedback({
        type: 'success',
        text: `Exported ${res.productCount} products & ${res.serviceCount} services to ${res.filename}.`,
      });
      return;
    }

    let rows: Record<string, any>[] = [];
    if (selectedEntity === 'CUSTOMERS') {
      rows = offlineStore.getCustomers();
    } else if (selectedEntity === 'SUPPLIERS') {
      rows = offlineStore.getSuppliers();
    } else if (selectedEntity === 'BANK_ACCOUNTS') {
      rows = offlineStore.getBankAccounts();
    } else if (selectedEntity === 'ACCOUNT_CLASSIFICATIONS' || selectedEntity === 'OPENING_BALANCES') {
      rows = offlineStore.getChartOfAccounts().map((a) => ({
        accountCode: a.code,
        accountGroup: a.accountGroup,
        taxApplicable: a.taxApplicable ? 'true' : 'false',
        description: a.description || a.name,
        debit: 0,
        credit: 0,
      }));
    } else if (selectedEntity === 'TAX_CLASSIFICATIONS' || selectedEntity === 'PRODUCT_PRICING') {
      rows = offlineStore.getProducts();
    }

    const fn = await exportEntityRecordsToExcel({
      entityType: selectedEntity,
      rows,
      filenamePrefix: `Whalecy_${selectedEntity}`,
    });
    setFeedback({ type: 'success', text: `Exported ${rows.length} record(s) to ${fn}.` });
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setFeedback(null);
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);

    try {
      // Dynamic xlsx loader retained for client bundle code-splitting
      await import('xlsx');
      const parsed = await parseBulkUploadedFile(file);
      const firstSheet = parsed.sheets[0];
      if (!firstSheet || firstSheet.rows.length === 0) {
        setFeedback({ type: 'error', text: 'Uploaded file contains no data rows.' });
        return;
      }

      const safeRows = firstSheet.rows.map((r) => stripTenantOverrideKeys(r));
      setRawHeaders(firstSheet.headers);
      setRawRows(safeRows);
      setColumnMap(buildAutoColumnMapping(firstSheet.headers, schemaDef.fields));
      setApprovalChecked(false);
    } catch (err: any) {
      setFeedback({ type: 'error', text: `Unable to parse file: ${err?.message || 'Invalid workbook'}` });
    }
  };

  const mappedPreviewRows = useMemo(() => {
    return rawRows.map((raw) => {
      const mapped: Record<string, any> = {};
      schemaDef.fields.forEach((f) => {
        const sourceCol = columnMap[f.key];
        mapped[f.key] = sourceCol ? raw[sourceCol] : raw[f.key] ?? raw[f.header];
      });
      return mapped;
    });
  }, [rawRows, columnMap, schemaDef]);

  const handleCommitImport = () => {
    setFeedback(null);
    if (mappedPreviewRows.length === 0) {
      setFeedback({ type: 'error', text: 'Upload an Excel/CSV file first.' });
      return;
    }

    const res = offlineStore.commitBulkImportBatch({
      entityType: selectedEntity,
      fileName: fileName || `${selectedEntity}_import.xlsx`,
      rows: mappedPreviewRows,
      duplicateMode,
      requiresApproval: schemaDef.requiresApproval,
      approved: approvalChecked,
    });

    if (!res.success) {
      setFeedback({ type: 'error', text: res.error || 'Bulk import failed.' });
      return;
    }

    const b = res.batch!;
    setFeedback({
      type: 'success',
      text: `Import committed: ${b.importedRows} created, ${b.updatedRows} updated, ${b.skippedDuplicates} duplicates skipped, ${b.errorCount} row errors.`,
    });
    setRawRows([]);
    setRawHeaders([]);
    setFileName('');
    setApprovalChecked(false);
  };

  const handleDownloadErrors = (batch: BulkImportBatch) => {
    if (batch.errors.length === 0) return;
    const csv = buildBulkErrorReportCsv(batch.errors);
    triggerBlobDownload(csv, 'text/csv;charset=utf-8;', `Error_Report_${batch.entityType}_${batch.id}.csv`);
  };

  return (
    <div className="max-w-7xl mx-auto space-y-4">
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4] flex items-start sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg font-bold text-[#0B1D17] flex items-center gap-2">
            <FileUp className="w-5 h-5 text-[#056958] shrink-0" />
            <span>Bulk Updates &amp; Controlled Data Import</span>
          </h1>
          <p className="text-xs text-[#5B726B] mt-0.5">
            Download validated Excel/CSV templates, map columns, choose duplicate mode, and commit auditable updates without altering posted transactions.
          </p>
        </div>
        <HeaderActionMenu
          variant="light"
          menuLabel="Bulk Updates Actions"
          headerTitle="Export &amp; Templates"
          items={[
            {
              id: 'export_current',
              label: 'Export Current (.xlsx)',
              icon: <Download className="w-4 h-4 text-[#056958]" />,
              hidden: !hasPermission(offlineStore.getActiveUser(), 'BULK_UPDATES_MANAGE'),
              onClick: () => void handleExportMaster(),
            },
            {
              id: 'excel_template',
              label: 'Excel Template',
              icon: <Download className="w-4 h-4 text-[#056958]" />,
              hidden: !hasPermission(offlineStore.getActiveUser(), 'BULK_UPDATES_MANAGE'),
              onClick: () => void handleDownloadTemplate('xlsx'),
            },
            {
              id: 'csv_template',
              label: 'CSV Template',
              icon: <Download className="w-4 h-4 text-[#056958]" />,
              hidden: !hasPermission(offlineStore.getActiveUser(), 'BULK_UPDATES_MANAGE'),
              onClick: () => void handleDownloadTemplate('csv'),
            },
          ]}
        />
      </div>

      {feedback && (
        <div
          className={`flex items-center justify-between px-4 py-3 rounded-lg border text-xs font-medium ${
            feedback.type === 'success'
              ? 'bg-[#7FE0C7]/25 border-[#056958]/30 text-[#056958]'
              : 'bg-rose-50 border-rose-200 text-rose-700'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
            <span>{feedback.text}</span>
          </div>
          <Button variant="icon" size="icon-sm" onClick={() => setFeedback(null)} aria-label="Dismiss notification">
            <X className="w-3.5 h-3.5" />
          </Button>
        </div>
      )}

      {/* Step 1: Select Operation & Upload */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-5 bg-white p-4 rounded-xl border border-[#CBDAD4] space-y-3">
          <h2 className="text-xs font-bold text-[#0B1D17] uppercase tracking-wider">1. Choose Bulk Update Target</h2>
          <div className="space-y-1.5">
            {ENTITY_LIST.map((t) => (
              <button
                type="button"
                key={t.entityType}
                onClick={() => {
                  setSelectedEntity(t.entityType);
                  setRawRows([]);
                  setRawHeaders([]);
                  setFileName('');
                  setApprovalChecked(false);
                }}
                className={`w-full text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                  selectedEntity === t.entityType
                    ? 'bg-[#7FE0C7]/25 border-[#056958] text-[#056958]'
                    : 'bg-white border-[#DCEAE4] text-[#0B1D17] hover:bg-[#EDF4F1]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold">{t.label}</span>
                  {t.requiresApproval && (
                    <span className="text-[10px] font-semibold text-amber-700">Approval Required</span>
                  )}
                </div>
                <p className="text-[11px] text-[#5B726B] mt-0.5">{t.description}</p>
              </button>
            ))}
          </div>

          <div className="p-3 rounded-lg bg-[#F4F8F6] border border-[#CBDAD4] text-[11px] text-[#54656F] space-y-1">
            <div className="font-bold text-[#0B1D17] flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-[#056958]" />
              <span>Accounting Integrity Guard</span>
            </div>
            <p>
              Posted transactional ledgers ({NON_BULK_POSTED_LEDGER_EXCLUSIONS.map((e) => e.replace(/_/g, ' ')).join(', ')}) are intentionally excluded from raw bulk overwrite to preserve double-entry audit trails.
            </p>
          </div>
        </div>

        <div className="lg:col-span-7 bg-white p-4 rounded-xl border border-[#CBDAD4] space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <h2 className="text-xs font-bold text-[#0B1D17] uppercase tracking-wider">
              2. Upload File, Map Columns &amp; Preview ({schemaDef.label})
            </h2>
            <select
              value={duplicateMode}
              onChange={(e) => setDuplicateMode(e.target.value as BulkDuplicateMode)}
              className="px-2.5 py-1.5 border border-[#CBDAD4] rounded-md bg-white text-xs text-[#0B1D17]"
              aria-label="Duplicate handling mode"
            >
              {DUPLICATE_MODE_LABELS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="p-4 border border-dashed border-[#056958]/40 rounded-lg bg-[#F4F8F6]/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-[#0B1D17]">
                {fileName ? `Loaded: ${fileName} (${rawRows.length} rows)` : 'Select .xlsx, .xls, or .csv workbook'}
              </div>
              <div className="text-[11px] text-[#5B726B] mt-0.5">
                Expected fields: {expectedColumns.join(', ')}
              </div>
            </div>
            <label className={buttonVariants({ variant: 'primary', size: 'sm', className: 'shrink-0 cursor-pointer' })}>
              <FileUp className="w-3.5 h-3.5" />
              <span>Choose File</span>
              <input type="file" accept=".xlsx,.xls,.csv" onChange={handleFileUpload} className="hidden" />
            </label>
          </div>

          {/* Column Mapping */}
          {rawHeaders.length > 0 && (
            <div className="space-y-3">
              <div className="text-[11px] font-bold text-[#54656F] uppercase">Column Mapping</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {schemaDef.fields.map((field) => (
                  <div key={field.key} className="flex items-center gap-2 text-xs">
                    <span className="w-32 font-medium text-[#0B1D17] truncate">{field.header}</span>
                    <select
                      value={columnMap[field.key] || ''}
                      onChange={(e) => setColumnMap((prev) => ({ ...prev, [field.key]: e.target.value }))}
                      className="flex-1 px-2.5 py-1.5 border border-[#CBDAD4] rounded bg-white text-xs"
                    >
                      <option value="">-- Unmapped --</option>
                      {rawHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>

              {/* Preview Table (first 5 rows) */}
              <div className="border border-[#CBDAD4] rounded-lg overflow-x-auto">
                <table className="w-full text-left border-collapse text-[11px]">
                  <thead>
                    <tr className="bg-[#F4F8F6] border-b border-[#DCEAE4] text-[#5B726B]">
                      {expectedColumns.map((c) => (
                        <th key={c} className="px-2.5 py-2 font-semibold">
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DCEAE4]">
                    {mappedPreviewRows.slice(0, 5).map((r, idx) => (
                      <tr key={idx}>
                        {expectedColumns.map((c) => (
                          <td key={c} className="px-2.5 py-1.5 text-[#0B1D17] whitespace-nowrap">
                            {String(r[c] ?? '')}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {schemaDef.requiresApproval && (
                <label className="flex items-start gap-2.5 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={approvalChecked}
                    onChange={(e) => setApprovalChecked(e.target.checked)}
                    className="mt-0.5 accent-[#056958]"
                  />
                  <span>
                    <strong>Manager / Accountant Approval:</strong> I confirm this sensitive financial bulk update ({schemaDef.label}) has been reviewed. Opening balance imports post a balanced adjustment journal without altering historical posted vouchers.
                  </span>
                </label>
              )}

              <div className="flex justify-end">
                <Button
                  variant="primary"
                  size="md"
                  onClick={handleCommitImport}
                  disabled={schemaDef.requiresApproval && !approvalChecked}
                  leftIcon={<ShieldCheck className="w-4 h-4" />}
                >
                  Validate &amp; Commit {rawRows.length} Rows
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Audit History of Bulk Batches */}
      <div className="bg-white rounded-xl border border-[#CBDAD4] overflow-hidden">
        <div className="px-4 py-3 border-b border-[#DCEAE4] flex items-center gap-2">
          <Table2 className="w-4 h-4 text-[#056958]" />
          <h2 className="text-xs font-bold text-[#0B1D17]">Bulk Import History &amp; Audit Log</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F4F8F6] border-b border-[#DCEAE4] text-[11px] font-semibold text-[#5B726B] uppercase">
                <th className="px-4 py-2.5">Timestamp</th>
                <th className="px-4 py-2.5">Target</th>
                <th className="px-4 py-2.5">File</th>
                <th className="px-4 py-2.5 text-right">Created</th>
                <th className="px-4 py-2.5 text-right">Updated</th>
                <th className="px-4 py-2.5 text-right">Duplicates</th>
                <th className="px-4 py-2.5 text-right">Errors</th>
                <th className="px-4 py-2.5">Performed By</th>
                <th className="px-4 py-2.5 text-right">Report</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#DCEAE4]">
              {batches.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-[#5B726B]">
                    No bulk update batches have been executed yet.
                  </td>
                </tr>
              ) : (
                batches.map((b) => (
                  <tr key={b.id} className="hover:bg-[#EDF4F1]">
                    <td className="px-4 py-2.5 tabular-nums text-[#54656F]">
                      {new Date(b.createdAt).toLocaleString('en-IN')}
                    </td>
                    <td className="px-4 py-2.5 font-semibold text-[#056958]">{b.entityType.replace(/_/g, ' ')}</td>
                    <td className="px-4 py-2.5 text-[#0B1D17]">{b.fileName}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums font-semibold text-[#056958]">{b.importedRows}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{b.updatedRows}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-[#5B726B]">{b.skippedDuplicates}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums font-semibold text-rose-700">{b.errorCount}</td>
                    <td className="px-4 py-2.5 text-[#54656F]">{b.performedByName}</td>
                    <td className="px-4 py-2.5 text-right">
                      {b.errorCount > 0 ? (
                        <Button
                          variant="destructive-outline"
                          size="xs"
                          onClick={() => handleDownloadErrors(b)}
                        >
                          Download Errors
                        </Button>
                      ) : (
                        <span className="text-[11px] text-[#056958] font-semibold">Clean</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
