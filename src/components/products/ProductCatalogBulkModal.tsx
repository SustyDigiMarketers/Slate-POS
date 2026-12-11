/**
 * SLATE POS — Combined Product & Service Bulk Excel / CSV Import Modal
 * Supports dual-sheet (.xlsx) and unified (.csv) catalogue imports, duplicate mode selection,
 * interactive column mapping override, validation preview staging, downloadable error CSV,
 * and cloud-confirmed + outbox-durable persistence via offlineStore.commitCatalogBulkImport.
 */

import React, { useState, useMemo, useRef } from 'react';
import {
  BulkDuplicateMode,
  BulkImportErrorRow,
  Product,
} from '../../types';
import {
  buildAutoColumnMapping,
  buildBulkErrorReportCsv,
  CatalogStagingSummary,
  downloadCatalogImportTemplate,
  parseBulkUploadedFile,
  ParsedBulkWorkbook,
  triggerBlobDownload,
  validateAndStageCatalogSheets,
} from '../../lib/bulk/bulkEngine';
import {
  PRODUCT_CATALOG_FIELDS,
  SERVICE_CATALOG_FIELDS,
} from '../../lib/bulk/bulkSchemas';
import { offlineStore } from '../../lib/offlineStore';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileUp,
  Layers,
  ShieldCheck,
  X,
} from 'lucide-react';
import { Button } from '../common/Button';

export interface ProductCatalogBulkModalProps {
  isOpen: boolean;
  existingProducts: Product[];
  onClose: () => void;
  onImported: (summary: {
    status: string;
    importedRows: number;
    updatedRows: number;
    skippedDuplicates: number;
    rejectedCount: number;
    errorCount: number;
    confirmedCount: number;
    queuedCount: number;
  }) => void;
}

const DUPLICATE_MODE_OPTIONS: Array<{
  id: BulkDuplicateMode;
  label: string;
  desc: string;
}> = [
  {
    id: 'UPDATE_BY_CODE',
    label: 'Update existing by SKU / Code',
    desc: 'Updates matching SKUs or Service Codes and creates new items',
  },
  {
    id: 'UPDATE_BY_ID',
    label: 'Update existing by ID',
    desc: 'Updates items matching exported IDs and creates rows without matching ID',
  },
  {
    id: 'CREATE_ONLY',
    label: 'Create new only (fail duplicates)',
    desc: 'Rejects any row whose ID, SKU, or Barcode already exists',
  },
  {
    id: 'SKIP_DUPLICATES',
    label: 'Skip duplicates',
    desc: 'Skips rows matching an existing SKU, ID, or Barcode',
  },
];

export const ProductCatalogBulkModal: React.FC<ProductCatalogBulkModalProps> = ({
  isOpen,
  existingProducts,
  onClose,
  onImported,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [parsedWorkbook, setParsedWorkbook] = useState<ParsedBulkWorkbook | null>(null);
  const [duplicateMode, setDuplicateMode] = useState<BulkDuplicateMode>('UPDATE_BY_CODE');
  const [customProductMap, setCustomProductMap] = useState<Record<string, string>>({});
  const [customServiceMap, setCustomServiceMap] = useState<Record<string, string>>({});
  const [showColumnMapper, setShowColumnMapper] = useState(false);
  const [previewTab, setPreviewTab] = useState<'ALL' | 'CREATE' | 'UPDATE' | 'ERROR'>('ALL');
  const [parseError, setParseError] = useState<string | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);

  const primaryHeaders = useMemo(() => {
    if (!parsedWorkbook || parsedWorkbook.sheets.length === 0) return [];
    return parsedWorkbook.sheets[0].headers;
  }, [parsedWorkbook]);

  const staging: CatalogStagingSummary | null = useMemo(() => {
    if (!parsedWorkbook) return null;
    return validateAndStageCatalogSheets({
      sheets: parsedWorkbook.sheets,
      existingProducts,
      duplicateMode,
      customProductMap: Object.keys(customProductMap).length > 0 ? customProductMap : undefined,
      customServiceMap: Object.keys(customServiceMap).length > 0 ? customServiceMap : undefined,
    });
  }, [parsedWorkbook, existingProducts, duplicateMode, customProductMap, customServiceMap]);

  if (!isOpen) return null;

  const handleReset = () => {
    setParsedWorkbook(null);
    setCustomProductMap({});
    setCustomServiceMap({});
    setShowColumnMapper(false);
    setPreviewTab('ALL');
    setParseError(null);
    setIsParsing(false);
    setIsCommitting(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError(null);
    setIsParsing(true);
    try {
      const parsed = await parseBulkUploadedFile(file);
      if (parsed.totalRows === 0) {
        setParseError('The uploaded workbook contains no data rows.');
        setParsedWorkbook(null);
      } else {
        setParsedWorkbook(parsed);
        const prodSheet =
          parsed.sheets.find((s) => s.sheetName.toLowerCase().includes('product')) || parsed.sheets[0];
        const svcSheet =
          parsed.sheets.find((s) => s.sheetName.toLowerCase().includes('service')) || parsed.sheets[0];
        setCustomProductMap(buildAutoColumnMapping(prodSheet?.headers || [], PRODUCT_CATALOG_FIELDS));
        setCustomServiceMap(buildAutoColumnMapping(svcSheet?.headers || [], SERVICE_CATALOG_FIELDS));
      }
    } catch (err: any) {
      setParseError(err?.message || 'Unable to parse uploaded Excel/CSV file.');
      setParsedWorkbook(null);
    } finally {
      setIsParsing(false);
    }
  };

  const handleDownloadErrors = (errors: BulkImportErrorRow[]) => {
    if (errors.length === 0) return;
    const csv = buildBulkErrorReportCsv(errors);
    triggerBlobDownload(
      csv,
      'text/csv;charset=utf-8;',
      `SLATE_POS_Catalogue_Import_Errors_${new Date().toISOString().slice(0, 10)}.csv`
    );
  };

  const handleCommit = async () => {
    if (!parsedWorkbook || !staging) return;
    const actionableCount = staging.createCount + staging.updateCount;
    if (actionableCount === 0) {
      setParseError('No valid rows ready to create or update. Fix errors or choose another duplicate mode.');
      return;
    }

    setIsCommitting(true);
    setParseError(null);
    try {
      const result = await offlineStore.commitCatalogBulkImport({
        fileName: parsedWorkbook.fileName,
        duplicateMode,
        stagedItems: staging.staged,
        errors: staging.errors,
      });

      if (!result.success || !result.batch) {
        setParseError(
          result.error ||
            (result.batch?.errors?.length
              ? result.batch.errors.map((e) => `Row ${e.rowNumber}: ${e.message}`).join('; ')
              : 'Failed to commit catalogue import.')
        );
        setIsCommitting(false);
        return;
      }

      const b = result.batch;
      onImported({
        status: b.status,
        importedRows: b.importedRows,
        updatedRows: b.updatedRows,
        skippedDuplicates: b.skippedDuplicates,
        rejectedCount: result.rejectedCount,
        errorCount: b.errorCount,
        confirmedCount: result.confirmedCount,
        queuedCount: result.queuedCount,
      });
      handleReset();
      onClose();
    } catch (err: any) {
      setParseError(err?.message || 'Unexpected error committing catalogue import.');
      setIsCommitting(false);
    }
  };

  const filteredPreviewRows = (staging?.staged || []).filter((row) => {
    if (previewTab === 'ALL') return true;
    return row.action === previewTab;
  });

  return (
    <div className="fixed inset-0 z-50 bg-[#0F405B]/60 flex items-center justify-center p-3 sm:p-5">
      <div className="bg-white rounded-xl border border-[#D1D7DB] shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="px-5 py-4 bg-[#16587B] text-[#F5EEDD] rounded-t-xl flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <FileSpreadsheet className="w-5 h-5 text-[#84B3CE]" />
            <div>
              <h2 className="text-sm font-bold">Bulk Import Products &amp; Services (Excel / CSV)</h2>
              <p className="text-[11px] text-[#F5EEDD]/80">
                Supports dual-sheet (.xlsx) Products + Services workbooks or single CSV files with leading-zero code preservation.
              </p>
            </div>
          </div>
          <Button
            variant="icon-dark"
            size="icon-sm"
            onClick={() => {
              handleReset();
              onClose();
            }}
            aria-label="Close bulk import modal"
          >
            <X className="w-5 h-5" />
          </Button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1 text-xs">
          {/* Template Download Strip */}
          <div className="bg-[#FAF6EC] border border-[#16587B]/20 rounded-lg p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="font-bold text-[#16587B]">1. Download Official Template Workbook</div>
              <p className="text-[11px] text-[#54656F] mt-0.5">
                Excel (.xlsx) includes separate <strong>Products</strong> and <strong>Services</strong> tabs with HSN/SAC text formatting.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant="primary"
                size="sm"
                leftIcon={<Download className="w-3.5 h-3.5" />}
                onClick={() => void downloadCatalogImportTemplate('xlsx')}
              >
                Excel Template (.xlsx)
              </Button>
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<Download className="w-3.5 h-3.5" />}
                onClick={() => void downloadCatalogImportTemplate('csv')}
              >
                CSV Template
              </Button>
            </div>
          </div>

          {/* Duplicate Mode + Upload Dropzone */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 border border-[#D1D7DB] rounded-lg p-3.5 space-y-2">
              <label className="block font-bold text-[#111B21]">2. Duplicate Handling Mode</label>
              <div className="space-y-1.5">
                {DUPLICATE_MODE_OPTIONS.map((opt) => (
                  <label
                    key={opt.id}
                    className={`flex items-start gap-2 p-2 rounded-md border cursor-pointer ${
                      duplicateMode === opt.id
                        ? 'border-[#16587B] bg-[#84B3CE]/20 text-[#16587B]'
                        : 'border-[#E9EDEF] hover:bg-[#FAF6EC]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="catalogDuplicateMode"
                      value={opt.id}
                      checked={duplicateMode === opt.id}
                      onChange={() => setDuplicateMode(opt.id)}
                      className="mt-0.5 accent-[#16587B]"
                    />
                    <div>
                      <div className="font-semibold text-[11px]">{opt.label}</div>
                      <div className="text-[10px] text-[#667781]">{opt.desc}</div>
                    </div>
                  </label>
                ))}
              </div>
            </div>

            <div className="lg:col-span-7 border-2 border-dashed border-[#84B3CE] rounded-lg p-5 bg-[#FAF6EC]/60 flex flex-col items-center justify-center text-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleFileSelected}
                className="hidden"
              />
              <FileUp className="w-8 h-8 text-[#16587B]" />
              <div className="font-bold text-[#111B21]">
                {parsedWorkbook
                  ? `${parsedWorkbook.fileName} (${parsedWorkbook.totalRows} rows across ${parsedWorkbook.sheets.length} sheet${parsedWorkbook.sheets.length > 1 ? 's' : ''})`
                  : '3. Select Excel (.xlsx / .xls) or CSV File'}
              </div>
              <p className="text-[11px] text-[#667781] max-w-md">
                Up to 2,500 rows / 10 MB per batch. Organization IDs inside files are ignored; items always bind securely to the active tenant.
              </p>
              <div className="flex items-center gap-2 mt-1">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  {parsedWorkbook ? 'Choose Another File' : 'Browse Workbook'}
                </Button>
                {parsedWorkbook && primaryHeaders.length > 0 && (
                  <Button
                    variant="secondary"
                    size="sm"
                    leftIcon={<Layers className="w-3.5 h-3.5" />}
                    onClick={() => setShowColumnMapper((v) => !v)}
                  >
                    {showColumnMapper ? 'Hide Column Map' : 'Adjust Column Map'}
                  </Button>
                )}
              </div>
            </div>
          </div>

          {parseError && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 flex items-center gap-2 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{parseError}</span>
            </div>
          )}

          {isParsing && (
            <div className="p-4 text-center text-[#16587B] font-semibold">
              Parsing workbook sheets and validating SKU/Barcode/HSN/SAC/GST rules...
            </div>
          )}

          {/* Optional Column Mapping Editor */}
          {showColumnMapper && primaryHeaders.length > 0 && (
            <div className="border border-[#D1D7DB] rounded-lg p-3.5 bg-[#FAF6EC]/50 space-y-2.5">
              <div className="font-bold text-[#111B21]">Column Mapping Override (Product Fields)</div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {PRODUCT_CATALOG_FIELDS.filter((f) =>
                  ['itemType', 'sku', 'barcode', 'name', 'hsn', 'categoryName', 'unit', 'sellingPrice', 'costPrice', 'gstRate', 'currentStock'].includes(f.key)
                ).map((field) => (
                  <div key={field.key} className="space-y-1">
                    <label className="block text-[10px] font-semibold text-[#54656F]">{field.header}</label>
                    <select
                      value={customProductMap[field.key] || ''}
                      onChange={(e) =>
                        setCustomProductMap((prev) => ({ ...prev, [field.key]: e.target.value }))
                      }
                      className="w-full px-2 py-1 border border-[#D1D7DB] rounded bg-white text-[11px]"
                    >
                      <option value="">-- Auto / Blank --</option>
                      {primaryHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Staging Summary & Preview */}
          {staging && !isParsing && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E9EDEF] pb-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPreviewTab('ALL')}
                    className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                      previewTab === 'ALL' ? 'bg-[#111B21] text-white' : 'bg-[#FAF6EC] text-[#54656F]'
                    }`}
                  >
                    All: {staging.totalRows}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewTab('CREATE')}
                    className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                      previewTab === 'CREATE' ? 'bg-[#16587B] text-[#F5EEDD]' : 'bg-[#84B3CE]/25 text-[#16587B]'
                    }`}
                  >
                    Create: {staging.createCount}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewTab('UPDATE')}
                    className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                      previewTab === 'UPDATE' ? 'bg-[#16587B] text-[#F5EEDD]' : 'bg-[#84B3CE]/25 text-[#16587B]'
                    }`}
                  >
                    Update: {staging.updateCount}
                  </button>
                  {staging.skipCount > 0 && (
                    <span className="px-2.5 py-1 rounded text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                      Skipped Duplicates: {staging.skipCount}
                    </span>
                  )}
                  {staging.errorCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setPreviewTab('ERROR')}
                      className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                        previewTab === 'ERROR' ? 'bg-rose-700 text-white' : 'bg-rose-50 text-rose-700'
                      }`}
                    >
                      Errors: {staging.errorCount}
                    </button>
                  )}
                </div>

                {staging.errors.length > 0 && (
                  <Button
                    variant="destructive-outline"
                    size="xs"
                    leftIcon={<Download className="w-3.5 h-3.5" />}
                    onClick={() => handleDownloadErrors(staging.errors)}
                  >
                    Download Error Log (.csv)
                  </Button>
                )}
              </div>

              <div className="border border-[#D1D7DB] rounded-lg overflow-auto max-h-60">
                <table className="w-full text-left border-collapse text-[11px]">
                  <thead className="bg-[#FAF6EC] text-[#54656F] border-b border-[#E9EDEF] sticky top-0">
                    <tr>
                      <th className="px-2.5 py-2 font-semibold">Row</th>
                      <th className="px-2.5 py-2 font-semibold">Sheet</th>
                      <th className="px-2.5 py-2 font-semibold">Action</th>
                      <th className="px-2.5 py-2 font-semibold">Type</th>
                      <th className="px-2.5 py-2 font-semibold">Code / SKU</th>
                      <th className="px-2.5 py-2 font-semibold">Item Name</th>
                      <th className="px-2.5 py-2 font-semibold">HSN / SAC</th>
                      <th className="px-2.5 py-2 font-semibold text-right">Rate / Price</th>
                      <th className="px-2.5 py-2 font-semibold">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E9EDEF]">
                    {filteredPreviewRows.slice(0, 100).map((r, i) => (
                      <tr
                        key={`${r.sheetName}_${r.rowNumber}_${i}`}
                        className={r.action === 'ERROR' ? 'bg-rose-50/70' : 'hover:bg-[#FAF6EC]/60'}
                      >
                        <td className="px-2.5 py-1.5 font-mono text-[#667781]">{r.rowNumber}</td>
                        <td className="px-2.5 py-1.5 text-[#667781]">{r.sheetName}</td>
                        <td className="px-2.5 py-1.5 font-bold">
                          {r.action === 'CREATE' && <span className="text-[#16587B]">CREATE</span>}
                          {r.action === 'UPDATE' && <span className="text-[#16587B]">UPDATE</span>}
                          {r.action === 'SKIP' && <span className="text-amber-700">SKIP</span>}
                          {r.action === 'ERROR' && <span className="text-rose-700">ERROR</span>}
                        </td>
                        <td className="px-2.5 py-1.5 font-semibold text-[#111B21]">
                          {r.itemType === 'SERVICE' ? 'Service' : 'Product'}
                        </td>
                        <td className="px-2.5 py-1.5 font-mono">
                          {r.normalized?.sku || String(r.rawPreview.SKU || r.rawPreview['Service Code / SKU'] || '—')}
                        </td>
                        <td className="px-2.5 py-1.5 font-medium text-[#111B21]">
                          {r.normalized?.name || String(r.rawPreview.Name || r.rawPreview['Service Name'] || '—')}
                        </td>
                        <td className="px-2.5 py-1.5 font-mono text-[#54656F]">
                          {r.normalized
                            ? r.itemType === 'SERVICE'
                              ? `SAC ${r.normalized.sacCode || '—'}`
                              : `HSN ${r.normalized.hsn || '—'}`
                            : '—'}
                        </td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums">
                          {r.normalized ? `₹${r.normalized.sellingPrice.toFixed(2)}` : '—'}
                        </td>
                        <td className="px-2.5 py-1.5">
                          {r.action === 'ERROR' ? (
                            <span className="text-rose-700 font-medium">
                              {r.errors.map((e) => `${e.field}: ${e.message}`).join('; ')}
                            </span>
                          ) : r.itemType === 'SERVICE' ? (
                            <span className="text-[#54656F]">Non-inventory service (GST {r.normalized?.gstRate}%)</span>
                          ) : (
                            <span className="text-[#54656F]">
                              Stock {r.normalized?.currentStock} · GST {r.normalized?.gstRate}%
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {filteredPreviewRows.length > 100 && (
                <div className="text-[11px] text-[#667781]">
                  Showing first 100 preview rows out of {filteredPreviewRows.length} matching rows.
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 bg-[#FAF6EC] border-t border-[#D1D7DB] rounded-b-xl flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-[11px] text-[#54656F] flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-[#16587B]" />
            <span>
              {staging
                ? `${staging.createCount + staging.updateCount} item(s) ready to commit (${staging.errorCount} rejected).`
                : 'Select an Excel (.xlsx) or CSV workbook to preview changes.'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                handleReset();
                onClose();
              }}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!staging || staging.createCount + staging.updateCount === 0}
              isLoading={isCommitting}
              loadingText="Saving to Catalogue & Cloud..."
              leftIcon={<ShieldCheck className="w-4 h-4" />}
              onClick={handleCommit}
            >
              {`Commit ${staging ? staging.createCount + staging.updateCount : 0} Items`}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};
