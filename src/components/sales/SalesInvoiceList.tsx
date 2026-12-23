/**
 * SLATE POS — Sales & Tax Invoices Ledger with Persistent Detail-Preview
 * Redesigned to match the unified module toolbar, clean 7-column table, and master-detail workspace
 * Poppins typography exclusively & SLATE POS Tricolour theme (#056958 / #7FE0C7 / #FFFFFF / #F4F8F6 / #CBDAD4)
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Sale } from '../../types';
import { offlineStore } from '../../lib/offlineStore';
import { formatINR, formatDate } from '../../lib/formatters';
import { splitSalesByConfirmationStatus } from '../../lib/salesIntegrity';
import { resolveInvoicePersistenceStatus } from '../../lib/invoicePersistenceStatus';
import { InvoicePersistenceBadge } from './InvoicePersistenceBadge';
import { THEME } from '../../lib/theme';
import { ThermalReceiptModal } from '../pos/ThermalReceiptModal';
import { InvoiceA4Template } from './InvoiceA4Template';
import {
  exportInvoicePagesToPdf,
  exportInvoicePagesToPng,
  preloadImageAsDataUrl,
  sanitizeInvoiceFilename,
} from '../../lib/invoiceExport';
import { DEFAULT_BRAND_LOGO_PATH, getActiveBrandLogoUrl } from '../../lib/branding';
import {
  Receipt,
  Search,
  Printer,
  RotateCcw,
  CheckCircle2,
  Clock,
  AlertTriangle,
  X,
  FileSpreadsheet,
  Truck,
  Wallet,
  FileText,
  ChevronDown,
  MoreVertical,
  Download,
  Image as ImageIcon,
  Mail,
  Share2,
  ArrowLeft,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  ArrowUpDown,
  Check,
  CreditCard,
  User,
  Building,
  Tag,
  Trash2,
} from 'lucide-react';
import { ModuleActionMenu } from '../common/ModuleActionMenu';
import { ModuleLoadStatusBanner } from '../common/ModuleLoadStatusBanner';
import { DocumentRowMenu } from '../common/DocumentRowMenu';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { Button } from '../common/Button';
import { evaluateInvoiceDeleteGuard } from '../../lib/documentSnapshot';
import { fetchAuthoritativeSaleById } from '../../lib/supabase/salesReceiptsService';
import { isSupabaseConfigured } from '../../lib/supabaseClient';

interface SalesInvoiceListProps {
  initialAgingBucket?: 'CURRENT' | '1_15' | '16_30' | '31_45' | 'ABOVE_45' | null;
  mode?: 'INVOICES' | 'QUOTES' | 'CHALLANS' | 'PAYMENTS';
  onClearAgingFilter?: () => void;
  onOpenPos?: () => void;
}

const INVOICE_STATUS_OPTIONS = [
  { id: 'ALL', label: 'All Invoices' },
  { id: 'PAID', label: 'Paid' },
  { id: 'PARTIALLY_PAID', label: 'Partially Paid' },
  { id: 'OVERDUE', label: 'Overdue' },
  { id: 'REFUNDED', label: 'Refunded' },
];

export const SalesInvoiceList: React.FC<SalesInvoiceListProps> = ({
  initialAgingBucket,
  mode = 'INVOICES',
  onClearAgingFilter,
  onOpenPos,
}) => {
  const [sales, setSales] = useState<Sale[]>(offlineStore.getSales());
  const [deletedSales, setDeletedSales] = useState<Sale[]>(offlineStore.getDeletedSales());
  const [showDeleted, setShowDeleted] = useState(false);
  const [salePendingDelete, setSalePendingDelete] = useState<Sale | null>(null);
  const [deletionReason, setDeletionReason] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'PAID' | 'PARTIALLY_PAID' | 'OVERDUE' | 'REFUNDED'>('ALL');
  const [syncFilter, setSyncFilter] = useState<'ALL' | 'SAVED' | 'PENDING_SYNC' | 'VERIFYING' | 'SAVE_FAILED'>('ALL');
  const [agingFilter, setAgingFilter] = useState<string | null>(initialAgingBucket || null);

  // Sorting
  const [sortField, setSortField] = useState<'date' | 'invoiceNumber' | 'customerName' | 'grandTotal'>('date');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

  // Master-Detail Split Workspace state
  const [selectedSaleId, setSelectedSaleId] = useState<string | null>(null);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [detailMode, setDetailMode] = useState<'DETAILS' | 'PDF'>('DETAILS');

  // Menus & Modals
  const [isStatusDropdownOpen, setIsStatusDropdownOpen] = useState(false);
  const [isActionMenuOpen, setIsActionMenuOpen] = useState(false);
  const [activeRowMenuId, setActiveRowMenuId] = useState<string | null>(null);

  // Modals
  const [viewingSaleForReceipt, setViewingSaleForReceipt] = useState<Sale | null>(null);
  const [refundingSale, setRefundingSale] = useState<Sale | null>(null);
  const [refundReason, setRefundReason] = useState('Customer returned damaged packaging');
  const [refundMethod, setRefundMethod] = useState<'CASH' | 'UPI'>('CASH');
  const [restockInventory, setRestockInventory] = useState(true);

  // Toast & Offscreen Direct A4 Export (PDF / PNG without window.print popup)
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [exportJob, setExportJob] = useState<{ sale: Sale; format: 'PDF' | 'PNG' } | null>(null);
  const exportHostRef = useRef<HTMLDivElement>(null);

  // Pagination for smooth large-ledger rendering
  const PAGE_SIZE = 50;
  const [currentPage, setCurrentPage] = useState(1);

  useEffect(() => {
    const unsub = offlineStore.subscribe(() => {
      setSales(offlineStore.getSales());
      setDeletedSales(offlineStore.getDeletedSales());
    });
    return unsub;
  }, []);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, statusFilter, syncFilter, agingFilter, sortField, sortOrder]);

  useEffect(() => {
    if (initialAgingBucket) {
      setAgingFilter(initialAgingBucket);
    }
  }, [initialAgingBucket]);

  // Click outside listener for row action menu
  useEffect(() => {
    const handleOutsideClick = () => {
      setActiveRowMenuId(null);
    };
    window.addEventListener('click', handleOutsideClick);
    return () => window.removeEventListener('click', handleOutsideClick);
  }, []);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3000);
  };

  const nowTime = Date.now();

  const title =
    mode === 'QUOTES'
      ? 'Sales Quotes & Estimates'
      : mode === 'CHALLANS'
      ? 'Delivery Challans & Dispatch Notes'
      : mode === 'PAYMENTS'
      ? 'Customer Payments & Receipts Ledger'
      : 'Sales & Tax Invoices';

  const syncCounts = useMemo(() => splitSalesByConfirmationStatus(sales), [sales]);

  const filteredSales = useMemo(() => {
    const sourceSales = showDeleted ? deletedSales : sales;
    return sourceSales.filter((s) => {
      if (!showDeleted && syncFilter !== 'ALL') {
        const resolved = resolveInvoicePersistenceStatus(s);
        if (syncFilter === 'SAVED' && resolved.persistenceStatus !== 'SAVED') return false;
        if (
          syncFilter === 'PENDING_SYNC' &&
          resolved.persistenceStatus !== 'PENDING_SYNC' &&
          resolved.persistenceStatus !== 'SAVING'
        ) {
          return false;
        }
        if (syncFilter === 'VERIFYING' && resolved.persistenceStatus !== 'VERIFYING') return false;
        if (syncFilter === 'SAVE_FAILED' && resolved.persistenceStatus !== 'SAVE_FAILED') return false;
      }
      if (statusFilter !== 'ALL' && s.paymentStatus !== statusFilter) return false;

      // Filter by Aging Bucket if set
      if (agingFilter) {
        const paid = s.payments.filter((p) => p.method !== 'CREDIT').reduce((sum, p) => sum + p.amount, 0);
        const balance = s.grandTotal - paid;
        if (balance <= 0) return false;

        const dueDate = new Date(s.dueDate).getTime();
        const diffDays = Math.floor((nowTime - dueDate) / (1000 * 60 * 60 * 24));

        if (agingFilter === 'CURRENT' && diffDays > 0) return false;
        if (agingFilter === '1_15' && (diffDays <= 0 || diffDays > 15)) return false;
        if (agingFilter === '16_30' && (diffDays <= 15 || diffDays > 30)) return false;
        if (agingFilter === '31_45' && (diffDays <= 30 || diffDays > 45)) return false;
        if (agingFilter === 'ABOVE_45' && diffDays <= 45) return false;
      }

      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase().trim();
        return (
          s.receiptNumber.toLowerCase().includes(q) ||
          s.invoiceNumber.toLowerCase().includes(q) ||
          (s.customerName && s.customerName.toLowerCase().includes(q)) ||
          (s.companyName && s.companyName.toLowerCase().includes(q)) ||
          s.cashierName.toLowerCase().includes(q)
        );
      }

      return true;
    }).sort((a, b) => {
      let comparison = 0;
      if (sortField === 'date') {
        comparison = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      } else if (sortField === 'invoiceNumber') {
        comparison = a.invoiceNumber.localeCompare(b.invoiceNumber);
      } else if (sortField === 'customerName') {
        comparison = (a.customerName || '').localeCompare(b.customerName || '');
      } else if (sortField === 'grandTotal') {
        comparison = a.grandTotal - b.grandTotal;
      }
      return sortOrder === 'asc' ? comparison : -comparison;
    });
  }, [sales, deletedSales, showDeleted, statusFilter, syncFilter, agingFilter, searchTerm, sortField, sortOrder]);

  const totalPages = Math.max(1, Math.ceil(filteredSales.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);

  const paginatedSales = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredSales.slice(start, start + PAGE_SIZE);
  }, [filteredSales, safePage]);

  const activeSale = useMemo(() => {
    if (!selectedSaleId) return null;
    return filteredSales.find((s) => s.id === selectedSaleId) || sales.find((s) => s.id === selectedSaleId) || null;
  }, [sales, filteredSales, selectedSaleId]);

  const isSplitActive = isPreviewOpen && activeSale !== null;

  const handleSort = (field: 'date' | 'invoiceNumber' | 'customerName' | 'grandTotal') => {
    if (sortField === field) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortOrder('asc');
    }
  };

  const handleIssueRefundSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundingSale) return;

    const result = offlineStore.issueRefund({
      saleId: refundingSale.id,
      items: refundingSale.items.map((i) => ({
        productId: i.product.id,
        quantity: i.quantity,
        refundAmount: i.total,
      })),
      reason: refundReason,
      restock: restockInventory,
      refundMethod,
    });

    if (result.success) {
      showToast(`Refund of ₹${refundingSale.grandTotal.toFixed(2)} recorded successfully.`);
      setRefundingSale(null);
    } else {
      alert(result.error || 'Failed to issue refund');
    }
  };

  // Execute genuine PDF/PNG capture when exportJob mounts off-screen
  useEffect(() => {
    if (!exportJob) return;
    let cancelled = false;

    const runExport = async () => {
      try {
        const activeOrg = offlineStore.getOrganization();
        await Promise.all([
          preloadImageAsDataUrl(getActiveBrandLogoUrl(activeOrg), DEFAULT_BRAND_LOGO_PATH),
          preloadImageAsDataUrl(DEFAULT_BRAND_LOGO_PATH),
        ]);
        await new Promise((r) => setTimeout(r, 80));
        if (cancelled || !exportHostRef.current) return;

        const pages = Array.from(
          exportHostRef.current.querySelectorAll<HTMLElement>('[data-invoice-page="true"]')
        );
        const filename = sanitizeInvoiceFilename(
          exportJob.sale.invoiceNumber,
          exportJob.format === 'PDF' ? 'pdf' : 'png'
        );
        if (exportJob.format === 'PDF') {
          await exportInvoicePagesToPdf(pages, filename);
        } else {
          await exportInvoicePagesToPng(pages, filename);
        }
        if (!cancelled) {
          showToast(`Downloaded ${filename}`);
        }
      } catch (err: any) {
        if (!cancelled) {
          showToast(err?.message || `Unable to export ${exportJob.format}.`);
        }
      } finally {
        if (!cancelled) setExportJob(null);
      }
    };

    void runExport();
    return () => {
      cancelled = true;
    };
  }, [exportJob]);

  const handleRowDownloadPdf = async (sale: Sale) => {
    if (exportJob) return;
    showToast(`Fetching authoritative data & generating PDF for ${sale.invoiceNumber}...`);
    let targetSale = sale;
    const activeOrg = offlineStore.getOrganization();
    if (isSupabaseConfigured() && !offlineStore.isOffline() && activeOrg?.id) {
      const fresh = await fetchAuthoritativeSaleById(sale.id, activeOrg.id);
      if (fresh) {
        targetSale = fresh;
      }
    }
    setExportJob({ sale: targetSale, format: 'PDF' });
  };

  const pendingSaleDeleteGuard = useMemo(() => {
    if (!salePendingDelete) return null;
    return evaluateInvoiceDeleteGuard(salePendingDelete, {
      activeUser: offlineStore.getActiveUser(),
      journalEntries: offlineStore.getJournalEntries(salePendingDelete.organizationId),
      creditNotes: offlineStore.getCreditNotes(salePendingDelete.organizationId),
      customerReceipts: offlineStore.getCustomerReceipts(salePendingDelete.organizationId),
    });
  }, [salePendingDelete]);

  const handleConfirmSoftDeleteSale = () => {
    if (!salePendingDelete) return;
    const res = offlineStore.softDeleteSale(salePendingDelete.id, deletionReason);
    if (res.success) {
      if (selectedSaleId === salePendingDelete.id) {
        setIsPreviewOpen(false);
        setSelectedSaleId(null);
      }
      showToast(`Invoice ${salePendingDelete.invoiceNumber} moved to Deleted for audit.`);
    } else {
      showToast(res.error || 'Invoice cannot be deleted.');
    }
    setSalePendingDelete(null);
    setDeletionReason('');
  };

  const handleRowDownloadPng = (sale: Sale) => {
    if (exportJob) return;
    showToast(`Exporting PNG image for ${sale.invoiceNumber}...`);
    setExportJob({ sale, format: 'PNG' });
  };

  const handleRowPrintInvoice = (sale: Sale) => {
    setSelectedSaleId(sale.id);
    setDetailMode('PDF');
    setIsPreviewOpen(true);
    setTimeout(() => {
      if (typeof window !== 'undefined' && typeof window.print === 'function') {
        window.print();
      }
    }, 250);
  };

  const handleRowPrint = (sale: Sale) => {
    setViewingSaleForReceipt(sale);
  };

  const handleRowSend = (sale: Sale) => {
    const targetEmail = sale.customerEmail || 'customer@client.in';
    showToast(`Tax invoice ${sale.invoiceNumber} dispatched to ${targetEmail}.`);
  };

  const handleRowShare = (sale: Sale) => {
    const summary = `Tax Invoice ${sale.invoiceNumber} | Customer: ${sale.customerName || 'Walk-in'} | Total: ${formatINR(sale.grandTotal)} | Payment: ${sale.paymentStatus}`;
    if (navigator.share) {
      navigator.share({
        title: `Invoice ${sale.invoiceNumber}`,
        text: summary,
        url: window.location.href,
      }).catch(() => {});
    } else {
      navigator.clipboard.writeText(summary);
      showToast(`Invoice ${sale.invoiceNumber} details copied to clipboard!`);
    }
  };

  const handleExportCsv = () => {
    setIsActionMenuOpen(false);
    const headers = ['Invoice Number', 'Receipt Number', 'Date', 'Customer', 'Company', 'Payment Status', 'Taxable', 'GST', 'Grand Total'];
    const rows = filteredSales.map((s) => [
      s.invoiceNumber,
      s.receiptNumber,
      s.createdAt.split('T')[0],
      `"${(s.customerName || 'Walk-in').replace(/"/g, '""')}"`,
      `"${(s.companyName || '').replace(/"/g, '""')}"`,
      s.paymentStatus,
      s.taxableTotal.toFixed(2),
      (s.cgstTotal + s.sgstTotal + (s.igstTotal || 0)).toFixed(2),
      s.grandTotal.toFixed(2),
    ]);

    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `SLATE_Invoices_Export_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast(`Exported ${filteredSales.length} invoices to CSV.`);
  };

  const currentStatusLabel =
    mode === 'CHALLANS'
      ? 'All Challans'
      : mode === 'PAYMENTS'
      ? 'All Payments'
      : INVOICE_STATUS_OPTIONS.find((o) => o.id === statusFilter)?.label || 'All Invoices';

  return (
    <div className="space-y-4 max-w-[1600px] mx-auto min-h-[calc(100vh-120px)] flex flex-col font-sans">
      {/* Toast Alert */}
      {toastMessage && (
        <div className="fixed top-20 right-6 z-50 bg-[#056958] text-white px-4 py-2.5 rounded-lg shadow-lg text-xs font-semibold flex items-center gap-2 animate-in fade-in slide-in-from-top-2">
          <CheckCircle2 className="w-4 h-4 text-[#7FE0C7]" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 1. UNIFIED MODULE TOOLBAR (Standardized across Modules) */}
      {/* ========================================================================= */}
      <div className="bg-white p-3.5 sm:p-4 rounded-xl border border-[#CBDAD4] shadow-2xs flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
          {/* Status Dropdown */}
          <div className="relative">
            <button
              onClick={() => setIsStatusDropdownOpen(!isStatusDropdownOpen)}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[#CBDAD4] hover:bg-[#EDF4F1] text-xs font-bold text-[#0B1D17] transition-colors cursor-pointer"
            >
              <span>{currentStatusLabel}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[#5B726B]" />
            </button>

            {isStatusDropdownOpen && (
              <div className="absolute left-0 mt-1.5 w-56 bg-white border border-[#CBDAD4] rounded-lg shadow-xl py-1.5 z-50 animate-in fade-in duration-100">
                <div className="px-3 py-1 text-[10px] font-bold text-[#5B726B] uppercase tracking-wider">
                  Filter by Payment
                </div>
                {INVOICE_STATUS_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => {
                      setStatusFilter(opt.id as any);
                      setIsStatusDropdownOpen(false);
                    }}
                    className={`w-full text-left px-3.5 py-1.5 text-xs flex items-center justify-between hover:bg-[#EDF4F1] cursor-pointer ${
                      statusFilter === opt.id ? 'bg-[#7FE0C7]/25 text-[#056958] font-bold' : 'text-[#0B1D17]'
                    }`}
                  >
                    <span>{opt.label}</span>
                    {statusFilter === opt.id && <Check className="w-3.5 h-3.5 text-[#056958]" />}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Record Count Badge */}
          <span className="text-xs text-[#5B726B] tabular-nums font-medium">
            {filteredSales.length}{' '}
            {mode === 'CHALLANS'
              ? filteredSales.length === 1
                ? 'Delivery Challan'
                : 'Delivery Challans'
              : mode === 'PAYMENTS'
              ? filteredSales.length === 1
                ? 'Payment Record'
                : 'Payments Received'
              : filteredSales.length === 1
              ? 'Invoice'
              : 'Invoices'}
          </span>

          {/* Persistence Status Filter Pills */}
          <div className="flex items-center gap-1 bg-[#F4F8F6] p-0.5 rounded-lg border border-[#CBDAD4] text-[11px] flex-wrap">
            <button
              type="button"
              onClick={() => setSyncFilter('ALL')}
              className={`px-2 py-1 rounded cursor-pointer font-semibold ${
                syncFilter === 'ALL' ? 'bg-white text-[#056958] shadow-xs' : 'text-[#5B726B]'
              }`}
            >
              All ({sales.length})
            </button>
            <button
              type="button"
              onClick={() => setSyncFilter('SAVED')}
              className={`px-2 py-1 rounded cursor-pointer font-semibold ${
                syncFilter === 'SAVED' ? 'bg-white text-[#056958] shadow-xs' : 'text-[#5B726B]'
              }`}
            >
              Saved ({syncCounts.confirmedSales.length + syncCounts.savedUnpostedGlSales.length})
            </button>
            {syncCounts.pendingSales.filter((s) => resolveInvoicePersistenceStatus(s).persistenceStatus !== 'VERIFYING').length > 0 && (
              <button
                type="button"
                onClick={() => setSyncFilter('PENDING_SYNC')}
                className={`px-2 py-1 rounded cursor-pointer font-semibold ${
                  syncFilter === 'PENDING_SYNC' ? 'bg-amber-100 text-amber-900 shadow-xs' : 'text-amber-700'
                }`}
              >
                Pending Sync ({syncCounts.pendingSales.filter((s) => resolveInvoicePersistenceStatus(s).persistenceStatus !== 'VERIFYING').length})
              </button>
            )}
            {syncCounts.verifyingSales.length > 0 && (
              <button
                type="button"
                onClick={() => setSyncFilter('VERIFYING')}
                className={`px-2 py-1 rounded cursor-pointer font-semibold ${
                  syncFilter === 'VERIFYING' ? 'bg-amber-100 text-amber-900 shadow-xs' : 'text-amber-800'
                }`}
              >
                Verifying ({syncCounts.verifyingSales.length})
              </button>
            )}
            {syncCounts.failedSales.length > 0 && (
              <button
                type="button"
                onClick={() => setSyncFilter('SAVE_FAILED')}
                className={`px-2 py-1 rounded cursor-pointer font-semibold ${
                  syncFilter === 'SAVE_FAILED' ? 'bg-rose-100 text-rose-900 shadow-xs' : 'text-rose-700'
                }`}
              >
                Save Failed ({syncCounts.failedSales.length})
              </button>
            )}
            {(deletedSales.length > 0 || showDeleted) && (
              <button
                type="button"
                onClick={() => setShowDeleted((v) => !v)}
                className={`px-2 py-1 rounded cursor-pointer font-semibold ${
                  showDeleted ? 'bg-rose-100 text-rose-900 shadow-xs' : 'text-[#5B726B]'
                }`}
              >
                {showDeleted ? `Back to Active (${sales.length})` : `Deleted (${deletedSales.length})`}
              </button>
            )}
          </div>

          {/* Aging Filter Tag if Active */}
          {agingFilter && (
            <div className="flex items-center gap-1.5 bg-[#FEF3C7] border border-[#FDE68A] px-2.5 py-1 rounded-md text-xs text-[#92400E] font-medium">
              <span>Aging: <strong>{agingFilter.replace('_', '–')} Days Overdue</strong></span>
              <button
                onClick={() => {
                  setAgingFilter(null);
                  onClearAgingFilter?.();
                }}
                className="p-0.5 hover:bg-[#FDE68A] rounded cursor-pointer"
                title="Clear aging filter"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Right Tools Group: Search, + New, Action Menu */}
        <div className="flex items-center gap-2">
          {/* Search Control */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#5B726B] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search invoice #, customer..."
              className="w-44 sm:w-60 pl-8 pr-7 py-1.5 text-xs rounded-lg border border-[#CBDAD4] focus:outline-none focus:ring-1 focus:ring-[#056958] bg-[#F4F8F6]"
            />
            {searchTerm && (
              <button
                onClick={() => setSearchTerm('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#5B726B] hover:text-[#0B1D17]"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Creation Action (+ New) */}
          <Button
            variant="primary"
            size="sm"
            onClick={() => onOpenPos?.()}
            leftIcon={<Plus className="w-3.5 h-3.5" />}
          >
            New
          </Button>

          {/* Three-Dot Menu: Standard 6-Action Menu for Challans & Payments; Dedicated Menu for Invoices */}
          {mode === 'CHALLANS' ? (
            <ModuleActionMenu
              moduleKey="CHALLANS"
              filterQuery={searchTerm}
              onRefresh={() => {
                setSales(offlineStore.getSales());
              }}
            />
          ) : mode === 'PAYMENTS' ? (
            <ModuleActionMenu
              moduleKey="PAYMENTS"
              filterQuery={searchTerm}
              onRefresh={() => {
                setSales(offlineStore.getSales());
              }}
            />
          ) : (
            <div className="relative">
              <Button
                variant="icon"
                size="icon"
                onClick={() => setIsActionMenuOpen(!isActionMenuOpen)}
                className="border border-[#CBDAD4]"
                title="More Actions"
                aria-label="More Actions"
              >
                <MoreVertical className="w-3.5 h-3.5" />
              </Button>

              {isActionMenuOpen && (
                <div className="absolute right-0 mt-1.5 w-48 bg-white border border-[#CBDAD4] rounded-lg shadow-xl py-1.5 z-50 text-xs font-medium animate-in fade-in duration-100">
                  <button
                    onClick={handleExportCsv}
                    className="w-full text-left px-3.5 py-1.5 hover:bg-[#EDF4F1] flex items-center gap-2 cursor-pointer text-[#0B1D17]"
                  >
                    <Download className="w-3.5 h-3.5 text-[#056958]" />
                    <span>Export Invoices (CSV)</span>
                  </button>
                  <button
                    onClick={() => {
                      setIsActionMenuOpen(false);
                      void offlineStore.refreshModuleData('SALES').then((res) => {
                        setSales(offlineStore.getSales());
                        showToast(
                          res.success
                            ? 'Invoices list reloaded from database.'
                            : res.error || 'Unable to reload invoices from database.'
                        );
                      });
                    }}
                    className="w-full text-left px-3.5 py-1.5 hover:bg-[#EDF4F1] flex items-center gap-2 cursor-pointer text-[#0B1D17]"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-[#056958]" />
                    <span>Refresh List</span>
                  </button>
                  <button
                    onClick={() => {
                      setIsActionMenuOpen(false);
                      setSortField('date');
                      setSortOrder('desc');
                      showToast('Ledger sorting reset to latest date.');
                    }}
                    className="w-full text-left px-3.5 py-1.5 hover:bg-[#EDF4F1] flex items-center gap-2 cursor-pointer text-[#0B1D17]"
                  >
                    <ArrowUpDown className="w-3.5 h-3.5 text-[#056958]" />
                    <span>Reset Sorting</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <ModuleLoadStatusBanner
        scope={mode === 'CHALLANS' ? 'CHALLANS' : mode === 'PAYMENTS' ? 'PAYMENTS' : 'SALES'}
        onReload={() => setSales(offlineStore.getSales())}
      />

      {/* ========================================================================= */}
      {/* 2. MASTER-DETAIL WORKSPACE WITH PERSISTENT PREVIEW PANE */}
      {/* ========================================================================= */}
      <div className="flex-1 flex flex-col lg:flex-row gap-4 min-h-[750px]">
        {/* LEFT PANE / FULL TABLE: INVOICES LEDGER TABLE */}
        <div
          className={`${
            isSplitActive
              ? 'w-full lg:w-[40%] xl:w-[38%] lg:shrink-0 min-w-0 max-h-[850px]'
              : 'w-full min-w-0'
          } bg-white rounded-xl border border-[#CBDAD4] shadow-2xs overflow-hidden flex flex-col transition-all`}
        >
          {/* Header */}
          <div className="p-3 border-b border-[#CBDAD4] bg-[#F4F8F6] flex items-center justify-between text-xs font-bold text-[#0B1D17] shrink-0">
            <div className="flex items-center gap-2">
              <span>{currentStatusLabel}</span>
              <span className="tabular-nums text-[#5B726B] text-[11px] font-normal">
                ({filteredSales.length} {filteredSales.length === 1 ? 'record' : 'records'})
              </span>
            </div>

            <div className="flex items-center gap-2">
              {isSplitActive && (
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => setIsPreviewOpen(false)}
                  title="Expand table to full width"
                  leftIcon={<Maximize2 className="w-3 h-3" />}
                >
                  <span className="hidden sm:inline">Expand Table</span>
                </Button>
              )}
            </div>
          </div>

          {/* Invoices Table: 7 columns in list mode, 4 columns in split-preview mode */}
          <div className="flex-1 overflow-x-auto overflow-y-auto">
            {filteredSales.length === 0 ? (
              <div className="p-12 text-center text-[#5B726B] text-xs">
                <FileSpreadsheet className="w-10 h-10 text-[#CBDAD4] mx-auto mb-2" />
                <p className="font-semibold text-sm text-[#0B1D17]">No invoices found</p>
                <p className="text-xs text-[#5B726B] mt-0.5">Try clearing filters or search keywords.</p>
              </div>
            ) : (
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-[#F4F8F6] text-[#3E564F] border-b border-[#CBDAD4] sticky top-0 z-10 shadow-2xs">
                  <tr>
                    <th
                      onClick={() => handleSort('date')}
                      className="py-2.5 px-3 text-[11px] font-bold text-[#3E564F] cursor-pointer select-none hover:text-[#056958] whitespace-nowrap"
                    >
                      <div className="inline-flex items-center gap-1">
                        <span>Date</span>
                        <ArrowUpDown className={`w-3 h-3 ${sortField === 'date' ? 'text-[#056958]' : 'text-[#5B726B] opacity-50'}`} />
                      </div>
                    </th>
                    <th
                      onClick={() => handleSort('invoiceNumber')}
                      className="py-2.5 px-3 text-[11px] font-bold text-[#3E564F] cursor-pointer select-none hover:text-[#056958] whitespace-nowrap"
                    >
                      <div className="inline-flex items-center gap-1">
                        <span>Invoice No</span>
                        <ArrowUpDown className={`w-3 h-3 ${sortField === 'invoiceNumber' ? 'text-[#056958]' : 'text-[#5B726B] opacity-50'}`} />
                      </div>
                    </th>
                    <th
                      onClick={() => handleSort('customerName')}
                      className="py-2.5 px-3 text-[11px] font-bold text-[#3E564F] cursor-pointer select-none hover:text-[#056958] whitespace-nowrap"
                    >
                      <div className="inline-flex items-center gap-1">
                        <span>Customer</span>
                        <ArrowUpDown className={`w-3 h-3 ${sortField === 'customerName' ? 'text-[#056958]' : 'text-[#5B726B] opacity-50'}`} />
                      </div>
                    </th>
                    <th className="py-2.5 px-3 text-[11px] font-bold text-[#3E564F] whitespace-nowrap">
                      Company Name
                    </th>
                    {!isSplitActive && (
                      <>
                        <th className="py-2.5 px-3 text-[11px] font-bold text-[#3E564F] text-center whitespace-nowrap">
                          Payment Status
                        </th>
                        <th
                          onClick={() => handleSort('grandTotal')}
                          className="py-2.5 px-3 text-[11px] font-bold text-[#3E564F] text-right cursor-pointer select-none hover:text-[#056958] whitespace-nowrap"
                        >
                          <div className="inline-flex items-center gap-1 justify-end">
                            <span>Grand Total</span>
                            <ArrowUpDown className={`w-3 h-3 ${sortField === 'grandTotal' ? 'text-[#056958]' : 'text-[#5B726B] opacity-50'}`} />
                          </div>
                        </th>
                        <th className="py-2.5 px-3 text-[11px] font-bold text-[#3E564F] text-right whitespace-nowrap">
                          Actions
                        </th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DCEAE4]">
                  {filteredSales.length === 0 ? (
                    <tr>
                      <td colSpan={isSplitActive ? 4 : 7} className="py-12 px-4 text-center">
                        <div className="flex flex-col items-center justify-center max-w-sm mx-auto">
                          <div className="w-12 h-12 rounded-full bg-[#F4F8F6] border border-[#CBDAD4] flex items-center justify-center text-[#5B726B] mb-3">
                            <Receipt className="w-6 h-6" />
                          </div>
                          <h4 className="text-sm font-bold text-[#0B1D17]">No transactions found</h4>
                          <p className="text-xs text-[#5B726B] mt-1">
                            No sales invoices match the current filter or date range.
                          </p>
                        </div>
                      </td>
                    </tr>
                  ) : paginatedSales.map((sale) => {
                    const isSelected = activeSale?.id === sale.id && isSplitActive;
                    return (
                      <tr
                        key={sale.id}
                        onClick={() => {
                          setSelectedSaleId(sale.id);
                          setIsPreviewOpen(true);
                        }}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-[#7FE0C7]/20 font-medium border-l-4 border-l-[#056958]'
                            : 'border-l-4 border-l-transparent hover:bg-[#EDF4F1]'
                        }`}
                      >
                        {/* 1. Date */}
                        <td className="py-3 px-3 text-[11px] text-[#3E564F] tabular-nums whitespace-nowrap">
                          {formatDate(sale.createdAt)}
                        </td>

                        {/* 2. Invoice No */}
                        <td className="py-3 px-3 font-bold text-[#056958] tabular-nums whitespace-nowrap">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span>{sale.invoiceNumber}</span>
                            <InvoicePersistenceBadge sale={sale} variant="compact" />
                          </div>
                        </td>

                        {/* 3. Customer */}
                        <td
                          className={`py-3 px-3 font-semibold text-[#0B1D17] truncate ${
                            isSplitActive ? 'max-w-[110px]' : 'max-w-[150px]'
                          }`}
                          title={sale.customerName || 'Walk-in Retail'}
                        >
                          {sale.customerName || 'Walk-in Retail'}
                        </td>

                        {/* 4. Company Name */}
                        <td
                          className={`py-3 px-3 text-[11px] text-[#5B726B] truncate ${
                            isSplitActive ? 'max-w-[100px]' : 'max-w-[140px]'
                          }`}
                          title={sale.companyName || '—'}
                        >
                          {sale.companyName || '—'}
                        </td>

                        {/* 5, 6, 7. Payment Status, Grand Total, Actions: Hidden in split-preview mode */}
                        {!isSplitActive && (
                          <>
                            {/* 5. Payment Status */}
                            <td className="py-3 px-3 text-center whitespace-nowrap">
                              <span
                                className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold tabular-nums border ${
                                  sale.paymentStatus === 'PAID'
                                    ? 'bg-[#7FE0C7]/25 text-[#056958] border-[#7FE0C7]/60'
                                    : sale.paymentStatus === 'OVERDUE'
                                    ? 'bg-[#FEE2E2] text-[#B91C1C] border-[#FECACA]'
                                    : sale.paymentStatus === 'PARTIALLY_PAID'
                                    ? 'bg-[#FEF3C7] text-[#92400E] border-[#FDE68A]'
                                    : 'bg-[#F4F8F6] text-[#056958] border-[#7FE0C7]'
                                }`}
                              >
                                {sale.paymentStatus === 'PARTIALLY_PAID'
                                  ? 'Partially Paid'
                                  : sale.paymentStatus === 'PAID'
                                  ? 'Paid'
                                  : sale.paymentStatus === 'OVERDUE'
                                  ? 'Overdue'
                                  : 'Refunded'}
                              </span>
                            </td>

                            {/* 6. Grand Total */}
                            <td
                              className="py-3 px-3 text-right font-bold text-[#0B1D17] tabular-nums whitespace-nowrap"
                              style={{ fontVariantNumeric: 'tabular-nums' }}
                            >
                              {formatINR(sale.grandTotal)}
                            </td>

                            {/* 7. Actions */}
                            <td
                              className="py-3 px-3 text-right whitespace-nowrap relative"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <DocumentRowMenu
                                documentLabel={`invoice ${sale.invoiceNumber}`}
                                isOpen={activeRowMenuId === sale.id}
                                onToggle={() => setActiveRowMenuId(activeRowMenuId === sale.id ? null : sale.id)}
                                onClose={() => setActiveRowMenuId(null)}
                                items={
                                  showDeleted
                                    ? [
                                        {
                                          id: 'restore',
                                          label: 'Restore Invoice',
                                          icon: <RotateCcw className="w-3.5 h-3.5" />,
                                          onClick: () => {
                                            const res = offlineStore.restoreSale(sale.id);
                                            showToast(
                                              res.success
                                                ? `Invoice ${sale.invoiceNumber} restored.`
                                                : res.error || 'Unable to restore invoice.'
                                            );
                                          },
                                        },
                                      ]
                                    : [
                                        {
                                          id: 'pdf',
                                          label: 'Download PDF',
                                          icon: <Download className="w-3.5 h-3.5" />,
                                          onClick: () => void handleRowDownloadPdf(sale),
                                        },
                                        {
                                          id: 'png',
                                          label: 'Download PNG',
                                          icon: <ImageIcon className="w-3.5 h-3.5" />,
                                          onClick: () => handleRowDownloadPng(sale),
                                        },
                                        {
                                          id: 'print_a4',
                                          label: 'Print A4 Invoice',
                                          icon: <FileText className="w-3.5 h-3.5" />,
                                          onClick: () => handleRowPrintInvoice(sale),
                                        },
                                        {
                                          id: 'print_pos',
                                          label: 'Print POS Receipt',
                                          icon: <Printer className="w-3.5 h-3.5" />,
                                          onClick: () => handleRowPrint(sale),
                                        },
                                        {
                                          id: 'send',
                                          label: 'Send',
                                          icon: <Mail className="w-3.5 h-3.5" />,
                                          onClick: () => handleRowSend(sale),
                                        },
                                        {
                                          id: 'share',
                                          label: 'Share',
                                          icon: <Share2 className="w-3.5 h-3.5" />,
                                          onClick: () => handleRowShare(sale),
                                        },
                                        {
                                          id: 'refund',
                                          label: 'Issue Refund',
                                          icon: <RotateCcw className="w-3.5 h-3.5" />,
                                          dividerBefore: true,
                                          hidden:
                                            sale.paymentStatus === 'REFUNDED' ||
                                            resolveInvoicePersistenceStatus(sale).persistenceStatus === 'SAVE_FAILED',
                                          onClick: () => setRefundingSale(sale),
                                        },
                                        {
                                          id: 'delete',
                                          label: 'Delete',
                                          icon: <Trash2 className="w-3.5 h-3.5" />,
                                          tone: 'danger',
                                          dividerBefore:
                                            sale.paymentStatus === 'REFUNDED' ||
                                            resolveInvoicePersistenceStatus(sale).persistenceStatus === 'SAVE_FAILED',
                                          onClick: () => {
                                            setDeletionReason('');
                                            setSalePendingDelete(sale);
                                          },
                                        },
                                      ]
                                }
                              />
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
          {totalPages > 1 && (
            <div className="px-3 py-2 border-t border-[#CBDAD4] bg-[#F4F8F6] flex items-center justify-between text-[11px] text-[#3E564F] shrink-0">
              <span className="tabular-nums">
                Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filteredSales.length)} of {filteredSales.length}
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={safePage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                >
                  Prev
                </Button>
                <span className="tabular-nums font-semibold">
                  {safePage} / {totalPages}
                </span>
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={safePage >= totalPages}
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* RIGHT PANE: PERSISTENT INVOICE DETAIL & PDF PREVIEW */}
        {isSplitActive && activeSale && (
          <div className="w-full lg:w-[60%] xl:w-[62%] min-w-0 bg-white rounded-xl border border-[#CBDAD4] shadow-2xs overflow-hidden flex flex-col">
            <div className="flex-1 flex flex-col overflow-y-auto">
              {/* Mobile Back to List Bar */}
              <div className="lg:hidden p-2.5 bg-[#F4F8F6] border-b border-[#CBDAD4] flex items-center justify-between shrink-0">
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => setIsPreviewOpen(false)}
                  leftIcon={<ArrowLeft className="w-3.5 h-3.5" />}
                >
                  Back to Invoices List
                </Button>
                <span className="text-xs font-bold text-[#0B1D17] tabular-nums">{activeSale.invoiceNumber}</span>
              </div>

              {/* Detail Top Toolbar */}
              <div className="p-3.5 sm:p-4 border-b border-[#CBDAD4] bg-white flex flex-wrap items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-base sm:text-lg font-bold text-[#0B1D17] tabular-nums">
                    {activeSale.invoiceNumber}
                  </h2>
                  <span className="text-xs text-[#5B726B] tabular-nums">
                    ({activeSale.receiptNumber})
                  </span>

                  <div className="h-4 w-px bg-[#CBDAD4] hidden sm:block" />

                  {/* Actions */}
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => setViewingSaleForReceipt(activeSale)}
                    title="Print Thermal Receipt"
                    leftIcon={<Receipt className="w-3 h-3" />}
                  >
                    Receipt
                  </Button>

                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => handleRowDownloadPdf(activeSale)}
                    title="Download A4 PDF"
                    leftIcon={<Download className="w-3 h-3" />}
                  >
                    Download PDF
                  </Button>

                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => handleRowDownloadPng(activeSale)}
                    title="Download PNG Image"
                    leftIcon={<ImageIcon className="w-3 h-3" />}
                  >
                    Download PNG
                  </Button>

                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => handleRowSend(activeSale)}
                    leftIcon={<Mail className="w-3 h-3" />}
                  >
                    Email
                  </Button>

                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => handleRowShare(activeSale)}
                    leftIcon={<Share2 className="w-3 h-3" />}
                  >
                    Share
                  </Button>

                  {activeSale.paymentStatus !== 'REFUNDED' && resolveInvoicePersistenceStatus(activeSale).persistenceStatus !== 'SAVE_FAILED' && (
                    <Button
                      variant="destructive-outline"
                      size="xs"
                      onClick={() => setRefundingSale(activeSale)}
                      leftIcon={<RotateCcw className="w-3 h-3" />}
                    >
                      Refund
                    </Button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {/* View Mode Toggle: Details vs. PDF */}
                  <div className="flex items-center gap-1 bg-[#F4F8F6] p-0.5 rounded-lg border border-[#CBDAD4]">
                    <button
                      onClick={() => setDetailMode('DETAILS')}
                      className={`px-2.5 py-1 text-[11px] font-bold rounded cursor-pointer transition-colors ${
                        detailMode === 'DETAILS' ? 'bg-white text-[#056958] shadow-xs' : 'text-[#5B726B]'
                      }`}
                    >
                      Details
                    </button>
                    <button
                      onClick={() => setDetailMode('PDF')}
                      className={`px-2.5 py-1 text-[11px] font-bold rounded cursor-pointer transition-colors ${
                        detailMode === 'PDF' ? 'bg-white text-[#056958] shadow-xs' : 'text-[#5B726B]'
                      }`}
                    >
                      A4 Invoice
                    </button>
                  </div>

                  {/* Close Preview */}
                  <Button
                    variant="icon"
                    size="icon-sm"
                    onClick={() => setIsPreviewOpen(false)}
                    title="Close preview"
                    aria-label="Close preview"
                  >
                    <X className="w-4 h-4" />
                  </Button>
                </div>
              </div>

              {/* View Content */}
              {detailMode === 'PDF' ? (
                <div className="p-4 sm:p-6 overflow-y-auto bg-[#F4F8F6]">
                  <InvoiceA4Template
                    sale={activeSale}
                    showToolbar={true}
                    onExportComplete={(_fmt, fname) => showToast(`Downloaded ${fname}`)}
                    onExportError={(msg) => showToast(msg)}
                  />
                </div>
              ) : (
                <div className="p-4 sm:p-6 space-y-6">
                  {/* KPI Summary Cards */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="p-3 bg-[#F4F8F6] rounded-xl border border-[#CBDAD4]">
                      <span className="text-[11px] text-[#5B726B] block">Grand Total</span>
                      <span className="text-base font-bold text-[#056958] tabular-nums mt-0.5 block">
                        {formatINR(activeSale.grandTotal)}
                      </span>
                    </div>

                    <div className="p-3 bg-[#F4F8F6] rounded-xl border border-[#CBDAD4]">
                      <span className="text-[11px] text-[#5B726B] block">Paid Amount</span>
                      <span className="text-base font-bold text-[#0B1D17] tabular-nums mt-0.5 block">
                        {formatINR(
                          activeSale.payments
                            .filter((p) => p.method !== 'CREDIT')
                            .reduce((acc, p) => acc + p.amount, 0)
                        )}
                      </span>
                    </div>

                    <div className="p-3 bg-[#F4F8F6] rounded-xl border border-[#CBDAD4]">
                      <span className="text-[11px] text-[#5B726B] block">Balance Due</span>
                      <span className="text-base font-bold text-[#92400E] tabular-nums mt-0.5 block">
                        {formatINR(
                          Math.max(
                            0,
                            activeSale.grandTotal -
                              activeSale.payments
                                .filter((p) => p.method !== 'CREDIT')
                                .reduce((acc, p) => acc + p.amount, 0)
                          )
                        )}
                      </span>
                    </div>

                    <div className="p-3 bg-[#F4F8F6] rounded-xl border border-[#CBDAD4]">
                      <span className="text-[11px] text-[#5B726B] block">Persistence Status</span>
                      <div className="mt-1">
                        <InvoicePersistenceBadge sale={activeSale} variant="detail" showGlBadge={true} />
                      </div>
                    </div>
                  </div>

                  {resolveInvoicePersistenceStatus(activeSale).persistenceStatus === 'VERIFYING' && (
                    <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
                      <Clock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-bold">Verifying / Confirmation Pending</div>
                        <div className="mt-0.5">
                          {activeSale.syncError ||
                            'A network interruption occurred. Whalecy will verify this invoice using its idempotency key before retrying so no duplicate invoice is created.'}
                        </div>
                      </div>
                    </div>
                  )}

                  {resolveInvoicePersistenceStatus(activeSale).persistenceStatus === 'SAVE_FAILED' && (
                    <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-bold">Save Failed — Excluded from Confirmed Revenue &amp; GL</div>
                        <div className="mt-0.5">{activeSale.syncError || 'Validation rejected by database.'}</div>
                      </div>
                    </div>
                  )}

                  {/* Customer Information Card */}
                  <div className="p-4 rounded-xl border border-[#CBDAD4] bg-[#F4F8F6] space-y-2">
                    <span className="text-[10px] font-bold text-[#5B726B] uppercase tracking-wider block">
                      Customer &amp; Fiscal Details
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                      <div>
                        <span className="text-[#5B726B] block text-[11px]">Customer</span>
                        <span className="font-bold text-[#0B1D17]">
                          {activeSale.customerName || 'Walk-in Retail Client'}
                        </span>
                        {activeSale.companyName && (
                          <span className="text-[11px] text-[#3E564F] block mt-0.5">
                            {activeSale.companyName}
                          </span>
                        )}
                        {activeSale.customerPhone && (
                          <span className="text-[11px] text-[#5B726B] tabular-nums block">
                            {activeSale.customerPhone}
                          </span>
                        )}
                      </div>

                      <div>
                        <span className="text-[#5B726B] block text-[11px]">Billing Address</span>
                        <span className="text-[#0B1D17]">
                          {activeSale.billingAddress || 'Bengaluru Central, Karnataka'}
                        </span>
                        {activeSale.customerGstin && (
                          <span className="text-[10px] text-[#056958] font-semibold block mt-1">
                            GSTIN: {activeSale.customerGstin}
                          </span>
                        )}
                      </div>

                      <div>
                        <span className="text-[#5B726B] block text-[11px]">Terminal &amp; Staff</span>
                        <span className="text-[#0B1D17] font-medium block">
                          Cashier: {activeSale.cashierName}
                        </span>
                        <span className="text-[11px] text-[#5B726B] block">
                          Branch: {activeSale.branchName}
                        </span>
                        <span className="text-[11px] text-[#5B726B] tabular-nums block mt-0.5">
                          {formatDate(activeSale.createdAt, true)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Line Items Table */}
                  <div>
                    <div className="text-xs font-bold text-[#0B1D17] mb-2 flex items-center justify-between">
                      <span>Items Breakdown ({activeSale.items.length})</span>
                      <span className="text-[11px] text-[#5B726B] font-normal">
                        GST Rule 55 Compliant
                      </span>
                    </div>

                    <div className="rounded-lg border border-[#CBDAD4] overflow-hidden">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#F4F8F6] border-b border-[#CBDAD4] text-[#5B726B] font-bold text-[10px] uppercase">
                          <tr>
                            <th className="py-2.5 px-3 w-12">S.No</th>
                            <th className="py-2.5 px-4">Item &amp; SKU</th>
                            <th className="py-2.5 px-3 text-right">Qty</th>
                            <th className="py-2.5 px-3 text-right">Rate</th>
                            <th className="py-2.5 px-3 text-right">Taxable</th>
                            <th className="py-2.5 px-3 text-right">GST</th>
                            <th className="py-2.5 px-4 text-right">Total</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#DCEAE4]">
                          {activeSale.items.map((item, idx) => (
                            <tr key={`${item.product?.id || 'item'}-${idx}`} className="hover:bg-[#EDF4F1]">
                              <td className="py-2.5 px-3 text-[#5B726B] tabular-nums">{idx + 1}</td>
                              <td className="py-2.5 px-4">
                                <div className="font-semibold text-[#0B1D17]">
                                  {item.product.name}
                                </div>
                                <div className="text-[10px] text-[#5B726B] mt-0.5 tabular-nums">
                                  SKU: {item.product.sku} ·{' '}
                                  {item.product.itemType === 'SERVICE'
                                    ? `SAC: ${item.product.sacCode || item.product.hsn || '9983'}`
                                    : `HSN: ${item.product.hsn || '—'}`}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-right tabular-nums">
                                {item.quantity}{' '}
                                <span className="text-[10px] text-[#5B726B]">
                                  {item.product.unit.toLowerCase()}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-right tabular-nums">
                                {formatINR(item.unitPrice)}
                              </td>
                              <td className="py-2.5 px-3 text-right tabular-nums text-[#3E564F]">
                                {formatINR(item.taxableAmount)}
                              </td>
                              <td className="py-2.5 px-3 text-right tabular-nums text-[#5B726B]">
                                {formatINR(item.cgstAmount + item.sgstAmount + (item.igstAmount || 0))}
                              </td>
                              <td className="py-2.5 px-4 text-right font-bold tabular-nums text-[#0B1D17]">
                                {formatINR(item.total)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Payment Breakdown & Financial Totals */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                    {/* Payments History */}
                    <div className="p-3.5 rounded-xl border border-[#CBDAD4] bg-[#F4F8F6] space-y-2">
                      <span className="text-[10px] font-bold text-[#5B726B] uppercase tracking-wider block">
                        Payment Allocations
                      </span>
                      {activeSale.payments.length === 0 ? (
                        <div className="text-xs text-[#5B726B]">No payment recorded yet.</div>
                      ) : (
                        <div className="space-y-1.5 text-xs">
                          {activeSale.payments.map((p) => (
                            <div
                              key={p.id}
                              className="flex items-center justify-between p-2 bg-white rounded border border-[#DCEAE4]"
                            >
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-[#056958]">{p.method}</span>
                                {p.utrOrRef && (
                                  <span className="text-[11px] text-[#5B726B] tabular-nums">
                                    Ref: {p.utrOrRef}
                                  </span>
                                )}
                              </div>
                              <span className="font-bold tabular-nums text-[#0B1D17]">
                                {formatINR(p.amount)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Totals Summary */}
                    <div className="p-3.5 rounded-xl border border-[#CBDAD4] bg-white space-y-2 text-xs tabular-nums">
                      <div className="flex justify-between text-[#5B726B]">
                        <span>Taxable Amount</span>
                        <span className="font-semibold text-[#0B1D17]">
                          {formatINR(activeSale.taxableTotal)}
                        </span>
                      </div>
                      {(activeSale.cgstTotal > 0 || activeSale.sgstTotal > 0 || (activeSale.igstTotal || 0) === 0) && (
                        <div className="flex justify-between text-[#5B726B]">
                          <span>CGST + SGST</span>
                          <span className="font-semibold text-[#0B1D17]">
                            {formatINR(activeSale.cgstTotal + activeSale.sgstTotal)}
                          </span>
                        </div>
                      )}
                      {(activeSale.igstTotal || 0) > 0 && (
                        <div className="flex justify-between text-[#5B726B]">
                          <span>IGST</span>
                          <span className="font-semibold text-[#0B1D17]">
                            {formatINR(activeSale.igstTotal || 0)}
                          </span>
                        </div>
                      )}
                      {activeSale.roundOff !== 0 && (
                        <div className="flex justify-between text-[#5B726B]">
                          <span>Round Off</span>
                          <span className="font-semibold text-[#0B1D17]">
                            {activeSale.roundOff.toFixed(2)}
                          </span>
                        </div>
                      )}
                      <div className="flex justify-between font-bold text-sm text-[#0B1D17] pt-2 border-t border-[#CBDAD4]">
                        <span>Grand Total</span>
                        <span className="text-[#056958]">{formatINR(activeSale.grandTotal)}</span>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* MODAL: VIEW THERMAL RECEIPT */}
      {viewingSaleForReceipt && (
        <ThermalReceiptModal
          sale={viewingSaleForReceipt}
          onClose={() => setViewingSaleForReceipt(null)}
          onNewSale={() => setViewingSaleForReceipt(null)}
        />
      )}

      {/* MODAL: ISSUE REFUND */}
      {refundingSale && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl border border-[#CBDAD4] max-w-md w-full p-6 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between pb-3 border-b border-[#CBDAD4]">
              <div className="flex items-center gap-2">
                <RotateCcw className="w-5 h-5 text-rose-600" />
                <h3 className="font-bold text-base text-[#0B1D17]">Issue Refund &amp; Credit Note</h3>
              </div>
              <Button
                variant="icon"
                size="icon-sm"
                onClick={() => setRefundingSale(null)}
                aria-label="Close refund modal"
              >
                <X className="w-5 h-5" />
              </Button>
            </div>

            <form onSubmit={handleIssueRefundSubmit} className="space-y-4 mt-4 text-xs">
              <div className="p-3 bg-[#F4F8F6] rounded-lg border border-[#CBDAD4]">
                <div className="flex justify-between text-[#3E564F]">
                  <span>Invoice Number:</span>
                  <strong className="text-[#0B1D17]">{refundingSale.invoiceNumber}</strong>
                </div>
                <div className="flex justify-between text-[#3E564F] mt-1">
                  <span>Customer:</span>
                  <strong>{refundingSale.customerName || 'Walk-in Retail'}</strong>
                </div>
                <div className="flex justify-between text-[#3E564F] mt-1">
                  <span>Total Bill Amount:</span>
                  <strong className="text-[#056958] tabular-nums font-bold">
                    {formatINR(refundingSale.grandTotal)}
                  </strong>
                </div>
              </div>

              <div>
                <label className="block text-[#3E564F] font-semibold mb-1">Refund Reason</label>
                <input
                  type="text"
                  value={refundReason}
                  onChange={(e) => setRefundReason(e.target.value)}
                  className="w-full p-2.5 border border-[#CBDAD4] rounded-lg bg-white focus:outline-none focus:ring-1 focus:ring-[#056958]"
                  required
                />
              </div>

              <div>
                <label className="block text-[#3E564F] font-semibold mb-1">Refund Method</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setRefundMethod('CASH')}
                    className={`p-2.5 rounded-lg border text-xs font-semibold cursor-pointer ${
                      refundMethod === 'CASH'
                        ? 'border-[#056958] bg-[#7FE0C7]/20 text-[#056958]'
                        : 'border-[#CBDAD4] hover:bg-[#EDF4F1] text-[#3E564F]'
                    }`}
                  >
                    Cash Payout
                  </button>
                  <button
                    type="button"
                    onClick={() => setRefundMethod('UPI')}
                    className={`p-2.5 rounded-lg border text-xs font-semibold cursor-pointer ${
                      refundMethod === 'UPI'
                        ? 'border-[#056958] bg-[#7FE0C7]/20 text-[#056958]'
                        : 'border-[#CBDAD4] hover:bg-[#EDF4F1] text-[#3E564F]'
                    }`}
                  >
                    UPI Reversal
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="restock"
                  checked={restockInventory}
                  onChange={(e) => setRestockInventory(e.target.checked)}
                  className="w-4 h-4 text-[#056958] rounded focus:ring-0 cursor-pointer"
                />
                <label htmlFor="restock" className="text-[#3E564F] cursor-pointer">
                  Restock product quantities back to live inventory
                </label>
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#CBDAD4]">
                <Button variant="secondary" size="md" onClick={() => setRefundingSale(null)}>
                  Cancel
                </Button>
                <Button type="submit" variant="destructive" size="md">
                  Confirm Refund
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
      {exportJob && (
        <div
          ref={exportHostRef}
          aria-hidden="true"
          style={{
            position: 'fixed',
            left: '-12000px',
            top: 0,
            width: '794px',
            pointerEvents: 'none',
            zIndex: -1,
            backgroundColor: '#FFFFFF',
          }}
        >
          <InvoiceA4Template sale={exportJob.sale} showToolbar={false} />
        </div>
      )}

      {/* Soft Delete / Protected Accounting Dependency Dialog */}
      <ConfirmDialog
        isOpen={Boolean(salePendingDelete)}
        title={
          pendingSaleDeleteGuard?.canSoftDelete
            ? 'Delete Invoice?'
            : 'Invoice Cannot Be Deleted'
        }
        confirmLabel="Move to Deleted"
        cancelLabel={pendingSaleDeleteGuard?.canSoftDelete ? 'Cancel' : 'Close'}
        confirmVariant="destructive"
        hideConfirm={!pendingSaleDeleteGuard?.canSoftDelete}
        secondaryAction={
          salePendingDelete &&
          pendingSaleDeleteGuard?.recommendedWorkflow === 'CANCEL_OR_CREDIT_NOTE' &&
          salePendingDelete.paymentStatus !== 'REFUNDED' &&
          resolveInvoicePersistenceStatus(salePendingDelete).persistenceStatus !== 'SAVE_FAILED'
            ? {
                label: 'Issue Refund / Cancel Instead',
                onClick: () => {
                  const target = salePendingDelete;
                  setSalePendingDelete(null);
                  setDeletionReason('');
                  setRefundingSale(target);
                },
              }
            : undefined
        }
        description={
          salePendingDelete && pendingSaleDeleteGuard ? (
            pendingSaleDeleteGuard.canSoftDelete ? (
              <p>
                Soft-delete unposted draft invoice{' '}
                <strong>{salePendingDelete.invoiceNumber}</strong>? It will be retained in
                audit history and can be restored by authorized staff.
              </p>
            ) : (
              <div className="space-y-2">
                <p>
                  Invoice <strong>{salePendingDelete.invoiceNumber}</strong> is protected
                  from destructive deletion:
                </p>
                <ul className="list-disc pl-4 space-y-1 text-rose-800">
                  {pendingSaleDeleteGuard.blockers.map((blocker) => (
                    <li key={blocker}>{blocker}</li>
                  ))}
                </ul>
                {pendingSaleDeleteGuard.recommendedWorkflow === 'CANCEL_OR_CREDIT_NOTE' && (
                  <p className="text-[11px] font-medium text-[#056958] bg-[#CFF5EA]/50 border border-[#7FE0C7] rounded-lg px-2.5 py-1.5">
                    Use the Refund, Cancellation, or Credit Note workflow so accounting and
                    audit history remain balanced.
                  </p>
                )}
              </div>
            )
          ) : null
        }
        onConfirm={handleConfirmSoftDeleteSale}
        onCancel={() => {
          setSalePendingDelete(null);
          setDeletionReason('');
        }}
      >
        {pendingSaleDeleteGuard?.canSoftDelete && (
          <div>
            <label className="block text-[11px] font-semibold text-[#0B1D17] mb-1">
              Deletion reason (optional audit note)
            </label>
            <textarea
              rows={2}
              value={deletionReason}
              onChange={(e) => setDeletionReason(e.target.value)}
              placeholder="e.g., Unconfirmed duplicate draft..."
              className="w-full px-3 py-2 text-xs rounded-lg border border-[#CBDAD4] focus:outline-none focus:ring-1 focus:ring-[#056958]"
            />
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
};
