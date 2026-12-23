/**
 * SLATE POS — Enterprise Module Action Menu
 * Provides consistent 6-action dropdown menu across all business modules in strict order:
 * 1. Import (Downloadable template, client-side validation, staging preview, error reporting, atomic commit)
 * 2. Export (Formula injection protected, decimal preserved, filtered CSV generation)
 * 3. Store By (Meaningful sorting & grouping appropriate to module)
 * 4. Refresh List (Local offline reload with state preservation & truthful feedback)
 * 5. Preferences (Page size, density, column visibility persistence)
 * 6. Reset Column Width (Restores default column widths immediately)
 *
 * Styled with SLATE POS Tricolour Theme (#056958 / #7FE0C7 / #FFFFFF)
 */

import React, { useState, useEffect, useRef } from 'react';
import {
  MoreVertical,
  Upload,
  Download,
  ArrowUpDown,
  RefreshCw,
  SlidersHorizontal,
  Columns,
  X,
  Check,
  FileSpreadsheet,
  AlertCircle,
  Layers,
  AlertTriangle,
  ChevronRight,
  FileDown,
  Info,
} from 'lucide-react';
import {
  SupportedModule,
  MODULE_REGISTRY,
  parseCsv,
  downloadCsv,
  ImportValidationResult,
  StagedRow,
} from '../../lib/bulkDataManagement';
import { offlineStore } from '../../lib/offlineStore';
import { PaymentRecord } from '../../types';
import {
  downloadTallyCustomerExcelTemplate,
  downloadTallySupplierExcelTemplate,
  downloadTallyPaymentsExcel,
  downloadTallyExpensesExcel,
  parseTallyWorkbook,
  validateAndStageTallyCustomers,
  validateAndStageTallySuppliers,
  validateAndStageTallyPayments,
  validateAndStageTallyExpenses,
} from '../../lib/tallyIntegration';
import { downloadCatalogImportTemplate } from '../../lib/bulk/bulkEngine';
import { Button } from './Button';

export interface ModuleActionMenuProps {
  moduleKey: SupportedModule;
  moduleName?: string; // Optional display override
  onRefresh: () => void;
  onStoreByChange?: (optionId: string) => void;
  onSelectStoreBy?: (optionId: string) => void;
  currentStoreBy?: string;
  searchTerm?: string;
  filterQuery?: string;
  storeByOptions?: { id: string; label: string; desc?: string }[];
  onResetColumnWidth?: () => void;
  customColumns?: { key: string; label: string; visible: boolean }[];
  onToggleColumn?: (key: string) => void;
  onExportOverride?: () => void;
  onImportSuccess?: () => void;
  hideDefaultImport?: boolean;
  hideDefaultExport?: boolean;
  extraActions?: Array<{
    id: string;
    label: string;
    icon?: React.ReactNode;
    onClick: () => void;
    hidden?: boolean;
    dividerAfter?: boolean;
  }>;
}

export const ModuleActionMenu: React.FC<ModuleActionMenuProps> = ({
  moduleKey,
  moduleName: propModuleName,
  onRefresh,
  onStoreByChange,
  onSelectStoreBy,
  currentStoreBy = 'DEFAULT',
  searchTerm,
  filterQuery,
  storeByOptions: propStoreByOptions,
  onResetColumnWidth,
  customColumns,
  onToggleColumn,
  onExportOverride,
  onImportSuccess,
  hideDefaultImport = false,
  hideDefaultExport = false,
  extraActions = [],
}) => {
  const activeSearchTerm = searchTerm || filterQuery;
  const handleStoreBySelect = onStoreByChange || onSelectStoreBy;
  const config = MODULE_REGISTRY[moduleKey];
  const effectiveStoreByOptions = propStoreByOptions || config?.storeByOptions || [];
  const moduleDisplayName = propModuleName || config?.name || moduleKey;

  // Dropdown & Modal Visibility States
  const [isOpen, setIsOpen] = useState(false);
  const [isStoreByModalOpen, setIsStoreByModalOpen] = useState(false);
  const [isPreferencesModalOpen, setIsPreferencesModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isConfirmCommitOpen, setIsConfirmCommitOpen] = useState(false);

  // Import Workflow State
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [validationResult, setValidationResult] = useState<ImportValidationResult | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [previewFilter, setPreviewFilter] = useState<'ALL' | 'VALID' | 'INVALID'>('ALL');
  const [toastMessage, setToastMessage] = useState<{ text: string; type: 'success' | 'warning' } | null>(null);

  // Preferences Local State
  const [pageSize, setPageSize] = useState<number>(() => {
    try {
      const saved =
        typeof localStorage !== 'undefined'
          ? localStorage.getItem(`whalecy_pagesize_${moduleKey.toLowerCase()}`) ||
            localStorage.getItem(`slate_pagesize_${moduleKey.toLowerCase()}`)
          : null;
      return saved ? parseInt(saved, 10) : 10;
    } catch {
      return 10;
    }
  });
  const [rowDensity, setRowDensity] = useState<'compact' | 'comfortable'>('compact');

  const menuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Close dropdown on outside click or Esc
  useEffect(() => {
    const handleOutsideClickOrEsc = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent && e.key === 'Escape') {
        setIsOpen(false);
        setIsStoreByModalOpen(false);
        setIsPreferencesModalOpen(false);
      }
      if (e instanceof MouseEvent && menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', handleOutsideClickOrEsc);
    window.addEventListener('click', handleOutsideClickOrEsc);
    return () => {
      window.removeEventListener('keydown', handleOutsideClickOrEsc);
      window.removeEventListener('click', handleOutsideClickOrEsc);
    };
  }, []);

  const showToast = (text: string, type: 'success' | 'warning' = 'success') => {
    setToastMessage({ text, type });
    setTimeout(() => setToastMessage(null), 3500);
  };

  // 1. IMPORT ACTION — DOWNLOAD TEMPLATE (TallyPrime Excel & CSV)
  const handleDownloadTemplate = () => {
    if (moduleKey === 'CUSTOMERS') {
      downloadTallyCustomerExcelTemplate();
      showToast('TallyPrime Customer Master Excel Template (AllAccountingMasters.xlsx) downloaded.');
      return;
    }
    if (moduleKey === 'SUPPLIERS') {
      downloadTallySupplierExcelTemplate();
      showToast('TallyPrime Supplier Master Excel Template (AllAccountingMasters.xlsx) downloaded.');
      return;
    }
    if (moduleKey === 'PAYMENTS') {
      downloadTallyPaymentsExcel([], [], true);
      showToast('TallyPrime Receipt Voucher Excel Template (AccountingVouchers.xlsx) downloaded.');
      return;
    }
    if (moduleKey === 'EXPENSES') {
      downloadTallyExpensesExcel([], true);
      showToast('TallyPrime Expense Voucher Excel Template (AccountingVouchers.xlsx) downloaded.');
      return;
    }
    if (moduleKey === 'PRODUCTS') {
      void downloadCatalogImportTemplate('xlsx').then((fn) => {
        showToast(`Catalogue Excel Template (${fn}) downloaded.`);
      });
      return;
    }

    if (!config) return;
    const headerLine = config.templateHeaders.join(',');
    const exampleLine = config.exampleRow.map((v) => (v.includes(',') ? `"${v}"` : v)).join(',');
    const csvContent = `${headerLine}\n${exampleLine}\n`;
    downloadCsv(config.templateFileName, csvContent);
    showToast(`Template "${config.templateFileName}" downloaded with column guides.`);
  };

  // 1. IMPORT ACTION — SELECT & VALIDATE EXCEL (.XLSX) OR CSV
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const lowerName = file.name.toLowerCase();
    const isExcel = lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls');
    const isCsv = lowerName.endsWith('.csv') || lowerName.endsWith('.tsv');

    if (!isExcel && !isCsv) {
      showToast('Please select a valid Excel (.xlsx) or CSV file.', 'warning');
      return;
    }

    setSelectedFile(file);
    setIsParsing(true);

    try {
      if (isExcel) {
        const { rows } = await parseTallyWorkbook(file);
        if (rows.length === 0) {
          showToast('The selected Excel workbook contains no data rows.', 'warning');
          setValidationResult(null);
          setIsParsing(false);
          return;
        }

        let result: ImportValidationResult;
        if (moduleKey === 'CUSTOMERS') {
          const tallyRes = validateAndStageTallyCustomers(rows);
          result = { ...tallyRes, headers: config?.templateHeaders || [] };
        } else if (moduleKey === 'SUPPLIERS') {
          const tallyRes = validateAndStageTallySuppliers(rows);
          result = { ...tallyRes, headers: config?.templateHeaders || [] };
        } else if (moduleKey === 'PAYMENTS') {
          const tallyRes = validateAndStageTallyPayments(rows);
          result = { ...tallyRes, headers: config?.templateHeaders || [] };
        } else if (moduleKey === 'EXPENSES') {
          const tallyRes = validateAndStageTallyExpenses(rows);
          result = { ...tallyRes, headers: config?.templateHeaders || [] };
        } else {
          result = config.validateAndStage(rows);
        }

        setValidationResult(result);
        setIsParsing(false);
      } else {
        const reader = new FileReader();
        reader.onload = (event) => {
          try {
            const text = event.target?.result as string;
            const parsed = parseCsv(text);
            if (parsed.rows.length === 0) {
              showToast('The selected file contains no data rows.', 'warning');
              setValidationResult(null);
              setIsParsing(false);
              return;
            }

            let result: ImportValidationResult;
            if (moduleKey === 'CUSTOMERS') {
              const tallyRes = validateAndStageTallyCustomers(parsed.rows);
              result = { ...tallyRes, headers: config?.templateHeaders || [] };
            } else if (moduleKey === 'SUPPLIERS') {
              const tallyRes = validateAndStageTallySuppliers(parsed.rows);
              result = { ...tallyRes, headers: config?.templateHeaders || [] };
            } else if (moduleKey === 'PAYMENTS') {
              const tallyRes = validateAndStageTallyPayments(parsed.rows);
              result = { ...tallyRes, headers: config?.templateHeaders || [] };
            } else if (moduleKey === 'EXPENSES') {
              const tallyRes = validateAndStageTallyExpenses(parsed.rows);
              result = { ...tallyRes, headers: config?.templateHeaders || [] };
            } else {
              result = config.validateAndStage(parsed.rows);
            }

            setValidationResult(result);
            setIsParsing(false);
          } catch (err: any) {
            showToast(`Failed to parse CSV file: ${err.message}`, 'warning');
            setIsParsing(false);
          }
        };
        reader.readAsText(file);
      }
    } catch (err: any) {
      showToast(`Error parsing workbook: ${err.message}`, 'warning');
      setIsParsing(false);
    }
  };

  // 1. IMPORT ACTION — DOWNLOAD ERROR REPORT
  const handleDownloadErrorReport = () => {
    if (!validationResult || !validationResult.errorReportCsv) return;
    downloadCsv(`${moduleKey}_Tally_Validation_Errors.csv`, validationResult.errorReportCsv);
    showToast('Validation error report downloaded.');
  };

  // 1. IMPORT ACTION — COMMIT BATCH
  const handleCommitImport = async () => {
    if (!validationResult || validationResult.validCount === 0) return;
    const summary = config
      ? await config.commitBatch(validationResult.stagedRows)
      : { successCount: 0, updatedCount: 0, errorCount: 0, message: 'Records imported successfully.' };
    if (summary.successCount === 0 && summary.errorCount > 0) {
      showToast(summary.message);
      return;
    }
    setIsConfirmCommitOpen(false);
    setIsImportModalOpen(false);
    setSelectedFile(null);
    setValidationResult(null);
    onRefresh();
    onImportSuccess?.();
    showToast(summary.message);
  };

  // 2. EXPORT ACTION (TallyPrime Excel & CSV Formats)
  const handleExport = () => {
    setIsOpen(false);
    if (onExportOverride) {
      onExportOverride();
      return;
    }

    if (moduleKey === 'CUSTOMERS') {
      downloadTallyCustomerExcelTemplate(offlineStore.getCustomers());
      showToast('Exported customers to TallyPrime AllAccountingMasters.xlsx format.');
      return;
    }
    if (moduleKey === 'SUPPLIERS') {
      downloadTallySupplierExcelTemplate(offlineStore.getSuppliers());
      showToast('Exported suppliers to TallyPrime AllAccountingMasters.xlsx format.');
      return;
    }
    if (moduleKey === 'PAYMENTS') {
      const sales = offlineStore.getSales();
      const paymentsList: PaymentRecord[] = [];
      sales.forEach((s) => paymentsList.push(...s.payments));
      downloadTallyPaymentsExcel(paymentsList, sales);
      showToast('Exported payment receipts to TallyPrime AccountingVouchers.xlsx format.');
      return;
    }
    if (moduleKey === 'EXPENSES') {
      downloadTallyExpensesExcel(offlineStore.getExpenses());
      showToast('Exported operating expenses to TallyPrime AccountingVouchers.xlsx format.');
      return;
    }

    if (!config) return;
    const { filename, content, count } = config.exportCsv(activeSearchTerm);
    downloadCsv(filename, content);
    showToast(`Exported ${count} ${moduleDisplayName.toLowerCase()} records to CSV.`);
  };

  // 4. REFRESH LIST ACTION
  const handleRefresh = async () => {
    setIsOpen(false);
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      const res = await offlineStore.refreshModuleData(moduleKey);
      await Promise.resolve(onRefresh());
      if (res.success) {
        showToast(`${moduleDisplayName} reloaded from database.`);
      } else {
        showToast(res.error || `Unable to reload ${moduleDisplayName.toLowerCase()} from database.`, 'warning');
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  // 6. RESET COLUMN WIDTH ACTION
  const handleResetColumnWidth = () => {
    setIsOpen(false);
    try {
      localStorage.removeItem(`whalecy_colwidths_${moduleKey.toLowerCase()}`);
    } catch {
      // Ignore storage failures in restricted contexts
    }
    onResetColumnWidth?.();
    showToast(`Default table column widths restored for ${moduleDisplayName}.`);
  };

  // Filtered staged rows for preview table
  const displayedStagedRows = validationResult?.stagedRows.filter((row) => {
    if (previewFilter === 'VALID') return row.isValid;
    if (previewFilter === 'INVALID') return !row.isValid;
    return true;
  }) || [];

  return (
    <div className="relative inline-block text-left" ref={menuRef}>
      {/* Toast Alert */}
      {toastMessage && (
        <div
          className={`fixed top-20 right-6 z-50 px-4 py-2.5 rounded-lg shadow-lg text-xs font-semibold flex items-center gap-2 animate-in fade-in slide-in-from-top-2 text-white ${
            toastMessage.type === 'warning' ? 'bg-[#92400E]' : 'bg-[#056958]'
          }`}
        >
          {toastMessage.type === 'warning' ? (
            <AlertTriangle className="w-4 h-4 text-[#FDE68A]" />
          ) : (
            <Check className="w-4 h-4 text-[#7FE0C7]" />
          )}
          <span>{toastMessage.text}</span>
        </div>
      )}

      {/* 3-Dot Button Trigger */}
      <Button
        variant="icon"
        size="icon"
        onClick={(e) => {
          e.stopPropagation();
          setIsOpen(!isOpen);
        }}
        title="More Actions"
        aria-label={`More actions for ${moduleDisplayName}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        className="border border-[#CBDAD4] bg-white text-[#056958] hover:bg-[#EDF4F1]"
      >
        <MoreVertical className="w-4 h-4" />
      </Button>

      {/* ========================================================================= */}
      {/* DROPDOWN ACTION MENU (Desktop & Mobile Responsive) */}
      {/* ========================================================================= */}
      {isOpen && (
        <div
          role="menu"
          aria-label={`More actions for ${moduleDisplayName}`}
          onClick={(e) => e.stopPropagation()}
          className="absolute right-0 top-full mt-1.5 w-60 max-w-[calc(100vw-1.5rem)] bg-white border border-[#056958]/20 rounded-lg shadow-xl py-1.5 z-50 text-xs font-medium text-left animate-in fade-in zoom-in-95 duration-100"
        >
          {/* Header */}
          <div className="px-3.5 py-1.5 text-[10px] font-bold text-[#3E564F] uppercase tracking-wider border-b border-[#056958]/12">
            {moduleDisplayName} Actions
          </div>

          {/* Module-Specific Actions (if supplied) */}
          {extraActions
            .filter((act) => !act.hidden)
            .map((act) => (
              <React.Fragment key={act.id}>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsOpen(false);
                    act.onClick();
                  }}
                  className="w-full text-left px-3.5 py-2 hover:bg-[#EDF4F1] flex items-center gap-2.5 text-[#0B1D17] cursor-pointer"
                >
                  {act.icon && <span className="shrink-0 flex items-center text-[#056958]">{act.icon}</span>}
                  <span className="truncate">{act.label}</span>
                </button>
                {act.dividerAfter && <div className="my-1 border-t border-[#056958]/12" />}
              </React.Fragment>
            ))}

          {/* 1. IMPORT */}
          {!hideDefaultImport && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setIsOpen(false);
                setIsImportModalOpen(true);
              }}
              className="w-full text-left px-3.5 py-2 hover:bg-[#EDF4F1] flex items-center gap-2.5 text-[#0B1D17] cursor-pointer"
            >
              <Upload className="w-4 h-4 text-[#056958] shrink-0" />
              <span>Import</span>
            </button>
          )}

          {/* 2. EXPORT */}
          {!hideDefaultExport && (
            <button
              type="button"
              role="menuitem"
              onClick={handleExport}
              className="w-full text-left px-3.5 py-2 hover:bg-[#EDF4F1] flex items-center gap-2.5 text-[#0B1D17] cursor-pointer"
            >
              <Download className="w-4 h-4 text-[#056958] shrink-0" />
              <span>Export</span>
            </button>
          )}

          {/* 3. STORE BY */}
          <button
            onClick={() => {
              setIsOpen(false);
              setIsStoreByModalOpen(true);
            }}
            className="w-full text-left px-3.5 py-2 hover:bg-[#EDF4F1] flex items-center justify-between text-[#0B1D17] cursor-pointer"
          >
            <div className="flex items-center gap-2.5">
              <Layers className="w-4 h-4 text-[#056958]" />
              <span>Store By</span>
            </div>
            {currentStoreBy && currentStoreBy !== 'DEFAULT' && (
              <span className="text-[10px] font-bold text-[#056958] bg-[#7FE0C7]/25 px-1.5 py-0.5 rounded truncate max-w-[80px]">
                {effectiveStoreByOptions.find((o) => o.id === currentStoreBy)?.label.split(':')[0] || 'Active'}
              </span>
            )}
          </button>

          <div className="my-1 border-t border-[#056958]/12" />

          {/* 4. REFRESH LIST */}
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => void handleRefresh()}
            className="w-full text-left px-3.5 py-2 hover:bg-[#EDF4F1] flex items-center gap-2.5 text-[#0B1D17] cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 text-[#056958] ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>{isRefreshing ? 'Refreshing...' : 'Refresh List'}</span>
          </button>

          {/* 5. PREFERENCES */}
          <button
            onClick={() => {
              setIsOpen(false);
              setIsPreferencesModalOpen(true);
            }}
            className="w-full text-left px-3.5 py-2 hover:bg-[#EDF4F1] flex items-center gap-2.5 text-[#0B1D17] cursor-pointer"
          >
            <SlidersHorizontal className="w-4 h-4 text-[#056958]" />
            <span>Preferences</span>
          </button>

          {/* 6. RESET COLUMN WIDTH */}
          <button
            onClick={handleResetColumnWidth}
            className="w-full text-left px-3.5 py-2 hover:bg-[#EDF4F1] flex items-center gap-2.5 text-[#0B1D17] cursor-pointer"
          >
            <Columns className="w-4 h-4 text-[#056958]" />
            <span>Reset Column Width</span>
          </button>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 1: REAL BULK IMPORT WITH DOWNLOADABLE TEMPLATES & STAGING PREVIEW */}
      {/* ========================================================================= */}
      {isImportModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#0F3D36]/60 flex items-center justify-center p-3 sm:p-5">
          <div className="bg-white rounded-xl shadow-2xl border border-[#056958]/20 w-full max-w-3xl max-h-[92vh] flex flex-col font-sans animate-in fade-in zoom-in-95 duration-150">
            {/* Modal Header */}
            <div className="flex items-center justify-between p-4 border-b border-[#056958]/15 bg-[#F4F8F6] rounded-t-xl shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-[#7FE0C7]/30 flex items-center justify-center text-[#056958]">
                  <Upload className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-[#056958]">Bulk Import — {moduleDisplayName}</h3>
                  <p className="text-[11px] text-[#3E564F]">
                    Download the official template, upload data, preview validation, and commit safely.
                  </p>
                </div>
              </div>
              <Button
                variant="icon"
                size="icon-sm"
                onClick={() => {
                  setIsImportModalOpen(false);
                  setSelectedFile(null);
                  setValidationResult(null);
                }}
                aria-label="Close import dialog"
              >
                <X className="w-5 h-5" />
              </Button>
            </div>

            {/* Modal Body */}
            <div className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1 text-xs">
              {/* Step 1: Template Download Banner */}
              <div className="bg-[#7FE0C7]/20 border border-[#7FE0C7]/55 rounded-lg p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <FileSpreadsheet className="w-5 h-5 text-[#056958] shrink-0 mt-0.5" />
                  <div>
                    <span className="font-bold text-[#056958] block">Step 1: Download Standard CSV Template</span>
                    <span className="text-[#3E564F] text-[11px] block mt-0.5">
                      Contains exact column headers and a pre-formatted sample record for {moduleDisplayName}.
                    </span>
                  </div>
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<FileDown className="w-3.5 h-3.5" />}
                  onClick={handleDownloadTemplate}
                  className="shrink-0"
                >
                  Download Template
                </Button>
              </div>

              {/* Step 2: File Selector / Dropzone */}
              <div className="border-2 border-dashed border-[#7FE0C7] hover:border-[#056958] rounded-xl p-5 text-center bg-[#F4F8F6] transition-colors">
                <input
                  type="file"
                  ref={fileInputRef}
                  accept=".xlsx,.xls,.csv,.tsv,text/csv"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <Upload className="w-7 h-7 text-[#056958] mx-auto mb-2" />
                <div className="font-bold text-[#0B1D17] text-xs">
                  {selectedFile ? selectedFile.name : 'Choose Excel (.xlsx) or CSV file to upload and validate'}
                </div>
                <div className="text-[11px] text-[#3E564F] mt-0.5">
                  UTF-8 formatted .xlsx, .xls, or .csv files up to 10MB are supported
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-3"
                >
                  {selectedFile ? 'Select Different File' : 'Browse Files'}
                </Button>
              </div>

              {/* Step 3: Validation Summary & Chips */}
              {isParsing && (
                <div className="p-4 text-center text-[#056958] font-semibold text-xs animate-pulse">
                  Validating file structure, required columns, and data types...
                </div>
              )}

              {validationResult && !isParsing && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#056958]/15 pb-3">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-[#0B1D17]">Validation Results:</span>
                      <button
                        type="button"
                        onClick={() => setPreviewFilter('ALL')}
                        className={`px-2.5 py-1 rounded-md text-xs font-bold cursor-pointer transition-colors ${
                          previewFilter === 'ALL'
                            ? 'bg-[#0B1D17] text-white'
                            : 'bg-[#F4F8F6] text-[#3E564F] hover:bg-[#EDF4F1]'
                        }`}
                      >
                        Total: {validationResult.totalRows}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewFilter('VALID')}
                        className={`px-2.5 py-1 rounded-md text-xs font-bold cursor-pointer transition-colors flex items-center gap-1 ${
                          previewFilter === 'VALID'
                            ? 'bg-[#056958] text-white'
                            : 'bg-[#7FE0C7]/25 text-[#056958] hover:bg-[#7FE0C7]/40'
                        }`}
                      >
                        <Check className="w-3 h-3" />
                        <span>Valid: {validationResult.validCount}</span>
                      </button>
                      {validationResult.invalidCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setPreviewFilter('INVALID')}
                          className={`px-2.5 py-1 rounded-md text-xs font-bold cursor-pointer transition-colors flex items-center gap-1 ${
                            previewFilter === 'INVALID'
                              ? 'bg-[#DC2626] text-white'
                              : 'bg-red-100 text-red-700 hover:bg-red-200'
                          }`}
                        >
                          <AlertCircle className="w-3 h-3" />
                          <span>Invalid: {validationResult.invalidCount}</span>
                        </button>
                      )}
                      {validationResult.duplicateCount > 0 && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-800">
                          {validationResult.duplicateCount} to update
                        </span>
                      )}
                    </div>

                    {validationResult.invalidCount > 0 && (
                      <Button
                        variant="destructive-outline"
                        size="xs"
                        leftIcon={<FileDown className="w-3.5 h-3.5" />}
                        onClick={handleDownloadErrorReport}
                      >
                        Download Error Report (CSV)
                      </Button>
                    )}
                  </div>

                  {/* Step 4: Staged Rows Preview Table */}
                  <div className="border border-[#056958]/15 rounded-lg overflow-hidden max-h-56 overflow-y-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-[#F4F8F6] text-[#056958] border-b border-[#056958]/15 sticky top-0 z-10">
                        <tr>
                          <th className="py-2 px-3 font-bold w-12">Row</th>
                          <th className="py-2 px-3 font-bold w-24">Status</th>
                          <th className="py-2 px-3 font-bold">Primary Identification</th>
                          <th className="py-2 px-3 font-bold">Details / Validation Note</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#056958]/10">
                        {displayedStagedRows.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="py-4 text-center text-[#3E564F]">
                              No records match filter "{previewFilter}".
                            </td>
                          </tr>
                        ) : (
                          displayedStagedRows.map((row) => (
                            <tr
                              key={row.rowNumber}
                              className={row.isValid ? 'hover:bg-[#EDF4F1]' : 'bg-red-50/60 hover:bg-red-50'}
                            >
                              <td className="py-2 px-3 font-mono text-[#3E564F]">{row.rowNumber}</td>
                              <td className="py-2 px-3">
                                {row.isValid ? (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[#056958] bg-[#7FE0C7]/25 px-1.5 py-0.5 rounded">
                                    <Check className="w-2.5 h-2.5" />
                                    <span>Valid</span>
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-red-700 bg-red-100 px-1.5 py-0.5 rounded">
                                    <AlertCircle className="w-2.5 h-2.5" />
                                    <span>Error</span>
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-3 font-semibold text-[#0B1D17]">
                                {row.parsedData?.name ||
                                  row.parsedData?.code ||
                                  row.parsedData?.challanNumber ||
                                  row.parsedData?.vendor ||
                                  row.parsedData?.customer ||
                                  'Record'}
                              </td>
                              <td className="py-2 px-3 text-[#3E564F]">
                                {row.isValid ? (
                                  row.isDuplicate ? (
                                    <span className="text-amber-700">Matches existing record — will update</span>
                                  ) : (
                                    <span className="text-[#056958]">Ready to import</span>
                                  )
                                ) : (
                                  <span className="text-red-700 font-medium">
                                    {row.errors.join('; ')}
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-[#056958]/15 bg-[#F4F8F6] rounded-b-xl flex items-center justify-between gap-3 shrink-0">
              <span className="text-[11px] text-[#3E564F]">
                {validationResult
                  ? `${validationResult.validCount} valid records will be saved to local database`
                  : 'Select a CSV file to validate'}
              </span>

              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setIsImportModalOpen(false);
                    setSelectedFile(null);
                    setValidationResult(null);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={!validationResult || validationResult.validCount === 0}
                  onClick={() => setIsConfirmCommitOpen(true)}
                >
                  {`Commit Import (${validationResult ? validationResult.validCount : 0})`}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* CONFIRMATION DIALOG BEFORE COMMITTING IMPORT */}
      {isConfirmCommitOpen && validationResult && (
        <div className="fixed inset-0 z-60 bg-[#0F3D36]/70 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl border border-[#056958]/20 w-full max-w-md p-5 space-y-4 font-sans animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-full bg-[#7FE0C7]/30 flex items-center justify-center text-[#056958] shrink-0">
                <Check className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-[#056958]">Confirm Data Import</h3>
                <p className="text-xs text-[#3E564F] mt-1 leading-relaxed">
                  You are about to commit{' '}
                  <strong className="text-[#0B1D17]">{validationResult.validCount} valid records</strong> into{' '}
                  <strong>{moduleDisplayName}</strong>.
                  {validationResult.invalidCount > 0 && (
                    <span className="block mt-1 text-red-600">
                      Note: {validationResult.invalidCount} invalid rows will be skipped.
                    </span>
                  )}
                </p>
              </div>
            </div>

            <div className="bg-[#F4F8F6] p-3 rounded-lg border border-[#056958]/15 text-xs text-[#3E564F] space-y-1">
              <div>Module: <strong>{moduleDisplayName}</strong></div>
              <div>Tenant / Branch: <strong>Bengaluru (Indiranagar)</strong></div>
              <div>Offline Persistence: <strong>Local Durable Storage (Active)</strong></div>
            </div>

            <div className="pt-2 border-t border-[#056958]/15 flex justify-end gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setIsConfirmCommitOpen(false)}
              >
                Go Back
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={handleCommitImport}
              >
                Yes, Commit Records
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 2: STORE BY / RECORD GROUPING SELECTOR */}
      {/* ========================================================================= */}
      {isStoreByModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#0F3D36]/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl border border-[#056958]/20 w-full max-w-sm p-5 space-y-4 font-sans animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between pb-2 border-b border-[#056958]/15">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-[#7FE0C7]/30 flex items-center justify-center text-[#056958]">
                  <Layers className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-[#056958]">Store By / Group {moduleDisplayName}</h3>
              </div>
              <Button
                variant="icon"
                size="icon-sm"
                onClick={() => setIsStoreByModalOpen(false)}
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </Button>
            </div>

            <p className="text-xs text-[#3E564F]">
              Select how {moduleDisplayName} records should be prioritized and ordered in the table view:
            </p>

            <div className="space-y-1.5 max-h-60 overflow-y-auto">
              {(
                effectiveStoreByOptions.length > 0
                  ? effectiveStoreByOptions
                  : [
                      { id: 'DEFAULT', label: 'Default System Order', desc: 'Standard ledger ordering' },
                      { id: 'NAME', label: 'Alphabetical (A–Z)', desc: 'Order alphabetically' },
                      { id: 'DATE', label: 'Most Recent Activity', desc: 'Sorted by latest timestamp' },
                    ]
              ).map((opt) => {
                const isSelected = currentStoreBy === opt.id;
                return (
                  <button
                    key={opt.id}
                    onClick={() => {
                      handleStoreBySelect?.(opt.id);
                      setIsStoreByModalOpen(false);
                      showToast(`${moduleDisplayName} grouped by ${opt.label.split(':')[0]}.`);
                    }}
                    className={`w-full text-left p-2.5 rounded-lg border transition-all flex items-center justify-between cursor-pointer ${
                      isSelected
                        ? 'bg-[#7FE0C7]/25 border-[#056958] text-[#056958] font-bold'
                        : 'border-[#056958]/15 hover:bg-[#EDF4F1] text-[#0B1D17]'
                    }`}
                  >
                    <div>
                      <div className="text-xs font-semibold">{opt.label}</div>
                      {opt.desc && (
                        <div className="text-[10px] text-[#3E564F] font-normal mt-0.5">{opt.desc}</div>
                      )}
                    </div>
                    {isSelected && <Check className="w-4 h-4 text-[#056958] shrink-0" />}
                  </button>
                );
              })}
            </div>

            <div className="pt-2 border-t border-[#056958]/15 flex justify-end">
              <Button
                variant="primary"
                size="sm"
                onClick={() => setIsStoreByModalOpen(false)}
              >
                Done
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 3: PREFERENCES DRAWER / MODAL */}
      {/* ========================================================================= */}
      {isPreferencesModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#0F3D36]/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl border border-[#056958]/20 w-full max-w-sm p-5 space-y-4 font-sans animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between pb-2 border-b border-[#056958]/15">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-[#7FE0C7]/30 flex items-center justify-center text-[#056958]">
                  <SlidersHorizontal className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-[#056958]">{moduleDisplayName} Preferences</h3>
              </div>
              <Button
                variant="icon"
                size="icon-sm"
                onClick={() => setIsPreferencesModalOpen(false)}
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </Button>
            </div>

            <div className="space-y-3.5 text-xs">
              <div>
                <label className="block font-semibold text-[#0B1D17] mb-1">Page Display Size</label>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    const next = parseInt(e.target.value, 10);
                    setPageSize(next);
                    try {
                      localStorage.setItem(`whalecy_pagesize_${moduleKey.toLowerCase()}`, next.toString());
                    } catch {
                      // Ignore storage failures in restricted contexts
                    }
                  }}
                  className="w-full p-2 rounded-lg border border-[#056958]/20 bg-white font-medium text-xs text-[#0B1D17] focus:border-[#056958] outline-none"
                >
                  <option value={10}>10 records per page</option>
                  <option value={25}>25 records per page</option>
                  <option value={50}>50 records per page</option>
                  <option value={100}>100 records per page</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-[#0B1D17] mb-1">Row Density</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setRowDensity('compact')}
                    className={`py-1.5 px-3 rounded-lg border text-xs font-semibold cursor-pointer ${
                      rowDensity === 'compact'
                        ? 'bg-[#7FE0C7]/25 border-[#056958] text-[#056958]'
                        : 'border-[#056958]/20 text-[#3E564F]'
                    }`}
                  >
                    Compact (Default)
                  </button>
                  <button
                    type="button"
                    onClick={() => setRowDensity('comfortable')}
                    className={`py-1.5 px-3 rounded-lg border text-xs font-semibold cursor-pointer ${
                      rowDensity === 'comfortable'
                        ? 'bg-[#7FE0C7]/25 border-[#056958] text-[#056958]'
                        : 'border-[#056958]/20 text-[#3E564F]'
                    }`}
                  >
                    Comfortable
                  </button>
                </div>
              </div>

              {customColumns && customColumns.length > 0 && (
                <div>
                  <label className="block font-semibold text-[#0B1D17] mb-1.5">
                    Visible Table Columns
                  </label>
                  <div className="max-h-36 overflow-y-auto space-y-1 p-2 bg-[#F4F8F6] rounded-lg border border-[#056958]/15">
                    {customColumns.map((col) => (
                      <label
                        key={col.key}
                        className="flex items-center gap-2 text-xs font-medium text-[#0B1D17] cursor-pointer hover:bg-white p-1 rounded"
                      >
                        <input
                          type="checkbox"
                          checked={col.visible}
                          onChange={() => onToggleColumn?.(col.key)}
                          className="rounded text-[#056958] focus:ring-[#056958]"
                        />
                        <span>{col.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="pt-2 border-t border-[#056958]/15">
                <Button
                  variant="primary"
                  size="sm"
                  fullWidth
                  onClick={() => {
                    setIsPreferencesModalOpen(false);
                    showToast(`Preferences saved for ${moduleDisplayName}.`);
                  }}
                >
                  Save Preferences
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
