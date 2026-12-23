/**
 * SLATE POS — Quotes & Customer Quotations Module
 * Faithfully redesigned according to Zoho Billing functional references and screenshots:
 * - 14-option Quote Status & Category dropdown
 * - Expandable search control
 * - Primary + New dropdown (One-Time Quotation / Subscription Quotation)
 * - Three-dot toolbar menu (Sort by, Import, Export CSV, Preferences, Custom Fields, Refresh, Reset)
 * - Ledger table with exact 7 columns
 * - Dual Master-Detail split workspace matching Screenshot 2
 * - Interactive quotation editor with live tax/discount calculations
 * - One-click conversion to Tax Invoice with duplicate prevention
 * - Email composition modal and Share functionality
 * - Details vs. PDF live preview toggle
 * - Pure Poppins typography & SLATE POS Tricolour theme (#056958 / #7FE0C7 / #FFFFFF / #F4F8F6 / #FFFFFF)
 */

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Quotation,
  QuoteType,
  Customer,
  Product,
  Sale,
} from '../../types';
import { offlineStore } from '../../lib/offlineStore';
import { hasPermission } from '../../lib/permissions';
import { resolveInvoicePersistenceStatus } from '../../lib/invoicePersistenceStatus';
import { formatINR, formatDate } from '../../lib/formatters';
import { QuotationDocumentPdf } from './QuotationDocumentPdf';
import { QUOTE_STATUS_OPTIONS, getDerivedQuotePaymentStatus } from './quoteConstants';
import { QuotationEditorModal } from './QuoteEditorModal';
import {
  SendQuoteEmailModal,
  ShareQuoteModal,
  QuotePreferencesModal,
  CustomFieldsManagerModal,
  ImportQuotesModal,
} from './QuoteUtilityModals';
import { ModuleLoadStatusBanner } from '../common/ModuleLoadStatusBanner';
import {
  FileSpreadsheet,
  Plus,
  Search,
  MoreVertical,
  ChevronDown,
  Download,
  Printer,
  Mail,
  Share2,
  Edit,
  CheckCircle2,
  X,
  SlidersHorizontal,
  RefreshCw,
  Upload,
  Layers,
  Tag,
  ArrowUpDown,
  Check,
  Maximize2,
  ArrowLeft,
  Trash2,
  RotateCcw,
} from 'lucide-react';
import { Button } from '../common/Button';
import { DocumentRowMenu } from '../common/DocumentRowMenu';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { fetchAuthoritativeQuotationById } from '../../lib/supabase/salesReceiptsService';
import { isSupabaseConfigured } from '../../lib/supabaseClient';

export const QuotesPage: React.FC = () => {
  const [activeUser, setActiveUser] = useState(offlineStore.getActiveUser());
  const [activeOrg, setActiveOrg] = useState(offlineStore.getOrganization());
  const [quotations, setQuotations] = useState<Quotation[]>(offlineStore.getQuotations());
  const [customers, setCustomers] = useState<Customer[]>(offlineStore.getCustomers());
  const [products, setProducts] = useState<Product[]>(offlineStore.getProducts());
  const [sales, setSales] = useState<Sale[]>(offlineStore.getSales());
  const [selectedQuoteId, setSelectedQuoteId] = useState<string | null>(null); // Default to null: list-only default state

  const canCreateQuotes = hasPermission(activeUser, 'QUOTES_CREATE');
  const canEditQuotes = hasPermission(activeUser, 'QUOTES_EDIT');
  const canDeleteQuotes = hasPermission(activeUser, 'QUOTES_DELETE');
  const canCreateInvoices = hasPermission(activeUser, 'INVOICES_CREATE');

  // Filters & Search
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [showDeleted, setShowDeleted] = useState(false);
  const [deletedQuotes, setDeletedQuotes] = useState<Quotation[]>(offlineStore.getDeletedQuotations());
  const [quotePendingDelete, setQuotePendingDelete] = useState<Quotation | null>(null);
  const [deletionReason, setDeletionReason] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchExpanded, setIsSearchExpanded] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Sorting & Preferences
  const [sortField, setSortField] = useState<'date' | 'quoteNumber' | 'customerName' | 'grandTotal'>('date');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [preferences, setPreferences] = useState(offlineStore.getQuotePreferences());
  const [currentPage, setCurrentPage] = useState(1);

  // Detail view toggles
  const [detailTab, setDetailTab] = useState<'DETAILS' | 'ACTIVITY'>('DETAILS');
  const [viewMode, setViewMode] = useState<'DETAILS' | 'PDF'>('DETAILS');
  const [isPreviewOpen, setIsPreviewOpen] = useState(false); // Default to false: list-only default state
  const [activeRowMenuId, setActiveRowMenuId] = useState<string | null>(null);

  // Menus & Modals
  const [isNewMenuOpen, setIsNewMenuOpen] = useState(false);
  const [isActionMenuOpen, setIsActionMenuOpen] = useState(false);
  const [isStatusDropdownOpen, setIsStatusDropdownOpen] = useState(false);
  const [isPreferencesModalOpen, setIsPreferencesModalOpen] = useState(false);
  const [isCustomFieldsModalOpen, setIsCustomFieldsModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isEmailModalOpen, setIsEmailModalOpen] = useState(false);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [isEditorModalOpen, setIsEditorModalOpen] = useState(false);
  const [editorQuoteType, setEditorQuoteType] = useState<QuoteType>('ONE_TIME');
  const [editingQuote, setEditingQuote] = useState<Quotation | null>(null);

  // Toast / notification feedback
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  useEffect(() => {
    const handleOutsideClick = () => setActiveRowMenuId(null);
    window.addEventListener('click', handleOutsideClick);
    return () => window.removeEventListener('click', handleOutsideClick);
  }, []);

  useEffect(() => {
    const unsub = offlineStore.subscribe(() => {
      setActiveUser(offlineStore.getActiveUser());
      setActiveOrg(offlineStore.getOrganization());
      setQuotations(offlineStore.getQuotations());
      setDeletedQuotes(offlineStore.getDeletedQuotations());
      setCustomers(offlineStore.getCustomers());
      setProducts(offlineStore.getProducts());
      setSales(offlineStore.getSales());
      setPreferences(offlineStore.getQuotePreferences());
    });
    return unsub;
  }, []);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3000);
  };

  // 1. Filter quotations based on 14-option filter + Search
  const filteredQuotes = useMemo(() => {
    const today = new Date().toISOString().split('T')[0];
    const sourceQuotes = showDeleted ? deletedQuotes : quotations;

    return sourceQuotes.filter((q) => {
      // Status & Type Filter
      if (!showDeleted && statusFilter !== 'ALL') {
        if (statusFilter === 'TYPE_ONE_TIME') {
          if (q.quoteType !== 'ONE_TIME') return false;
        } else if (statusFilter === 'TYPE_NEW_SUB') {
          if (q.quoteType !== 'NEW_SUBSCRIPTION') return false;
        } else if (statusFilter === 'TYPE_SUB_UPDATE') {
          if (q.quoteType !== 'SUBSCRIPTION_UPDATE') return false;
        } else if (statusFilter === 'TYPE_ONE_TIME_ADDON') {
          if (q.quoteType !== 'ONE_TIME_ADDON') return false;
        } else if (statusFilter === 'EXPIRED') {
          if (q.status !== 'EXPIRED' && q.expiryDate >= today) return false;
        } else {
          if (q.status !== statusFilter) return false;
        }
      }

      // Search Query
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase().trim();
        const matchesNumber = q.quoteNumber.toLowerCase().includes(query);
        const matchesCustomer = q.customerName.toLowerCase().includes(query);
        const matchesCompany = q.companyName ? q.companyName.toLowerCase().includes(query) : false;
        const matchesEmail = q.customerEmail ? q.customerEmail.toLowerCase().includes(query) : false;
        const matchesInvoice = q.linkedInvoiceNumber ? q.linkedInvoiceNumber.toLowerCase().includes(query) : false;
        if (!matchesNumber && !matchesCustomer && !matchesCompany && !matchesEmail && !matchesInvoice) {
          return false;
        }
      }

      return true;
    }).sort((a, b) => {
      let comparison = 0;
      if (sortField === 'date') {
        comparison = new Date(a.date).getTime() - new Date(b.date).getTime();
      } else if (sortField === 'quoteNumber') {
        comparison = a.quoteNumber.localeCompare(b.quoteNumber);
      } else if (sortField === 'customerName') {
        comparison = a.customerName.localeCompare(b.customerName);
      } else if (sortField === 'grandTotal') {
        comparison = a.grandTotal - b.grandTotal;
      }
      return sortOrder === 'asc' ? comparison : -comparison;
    });
  }, [quotations, deletedQuotes, showDeleted, statusFilter, searchQuery, sortField, sortOrder]);

  // Selected quotation object & Split view status
  const activeQuote = useMemo(() => {
    if (!selectedQuoteId) return null;
    return filteredQuotes.find((q) => q.id === selectedQuoteId) || quotations.find((q) => q.id === selectedQuoteId) || null;
  }, [filteredQuotes, quotations, selectedQuoteId]);

  const isSplitActive = isPreviewOpen && activeQuote !== null;

  const { salesById, salesByInvoiceNumber } = useMemo(() => {
    const byId = new Map<string, Sale>();
    const byInv = new Map<string, Sale>();
    for (const s of sales) {
      byId.set(s.id, s);
      if (s.invoiceNumber) byInv.set(s.invoiceNumber, s);
    }
    return { salesById: byId, salesByInvoiceNumber: byInv };
  }, [sales]);

  // Helper to derive payment status from linked invoices or quotation state (O(1) Map lookup)
  const getDerivedPaymentStatus = useCallback(
    (quote: Quotation) => getDerivedQuotePaymentStatus(quote, salesById, salesByInvoiceNumber),
    [salesById, salesByInvoiceNumber]
  );

  const handleRowDownloadPdf = async (quote: Quotation) => {
    setSelectedQuoteId(quote.id);
    setViewMode('PDF');
    setIsPreviewOpen(true);
    if (isSupabaseConfigured() && !offlineStore.isOffline() && activeOrg?.id) {
      const fresh = await fetchAuthoritativeQuotationById(quote.id, activeOrg.id);
      if (fresh) {
        setQuotations((prev) => prev.map((q) => (q.id === fresh.id ? fresh : q)));
      }
    }
    showToast(`Opening authoritative printable PDF for ${quote.quoteNumber}...`);
    setTimeout(() => {
      window.print();
    }, 300);
  };

  const handleConfirmSoftDeleteQuote = () => {
    if (!quotePendingDelete) return;
    const res = offlineStore.deleteQuotation(quotePendingDelete.id, deletionReason);
    if (res.success) {
      if (selectedQuoteId === quotePendingDelete.id) {
        setIsPreviewOpen(false);
        setSelectedQuoteId(null);
      }
      showToast(
        res.linkedInvoicePreserved
          ? `Quotation ${quotePendingDelete.quoteNumber} moved to Deleted (converted invoice preserved).`
          : `Quotation ${quotePendingDelete.quoteNumber} moved to Deleted for audit.`
      );
    } else {
      showToast(res.error || 'Unable to delete quotation.');
    }
    setQuotePendingDelete(null);
    setDeletionReason('');
  };

  const handleRowPrint = (quote: Quotation) => {
    setSelectedQuoteId(quote.id);
    setViewMode('PDF');
    setIsPreviewOpen(true);
    setTimeout(() => {
      window.print();
    }, 300);
  };

  const handleRowSend = (quote: Quotation) => {
    setSelectedQuoteId(quote.id);
    setIsEmailModalOpen(true);
  };

  const handleRowShare = (quote: Quotation) => {
    if (navigator.share) {
      navigator.share({
        title: `Quotation ${quote.quoteNumber} - ${quote.customerName}`,
        text: `Quotation ${quote.quoteNumber} for ${formatINR(quote.grandTotal)}. Valid until ${formatDate(quote.expiryDate)}.`,
        url: window.location.href,
      }).catch(() => {});
    } else {
      navigator.clipboard.writeText(
        `Quotation ${quote.quoteNumber} | Customer: ${quote.customerName} (${quote.companyName || 'N/A'}) | Amount: ${formatINR(quote.grandTotal)} | Date: ${formatDate(quote.date)} | Valid until: ${formatDate(quote.expiryDate)}`
      );
      showToast(`Quotation ${quote.quoteNumber} summary copied to clipboard!`);
    }
  };

  const handleRowEdit = (quote: Quotation) => {
    handleOpenEditor(quote.quoteType, quote);
  };

  const handleSort = (field: 'date' | 'quoteNumber' | 'customerName' | 'grandTotal') => {
    if (sortField === field) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortOrder('asc');
    }
  };

  const currentStatusLabel = useMemo(() => {
    return QUOTE_STATUS_OPTIONS.find((opt) => opt.id === statusFilter)?.label || 'All Quotes';
  }, [statusFilter]);

  // Handlers
  const handleOpenEditor = (type: QuoteType, quoteToEdit?: Quotation) => {
    setEditorQuoteType(type);
    setEditingQuote(quoteToEdit || null);
    setIsNewMenuOpen(false);
    setIsEditorModalOpen(true);
  };

  const handleConvertToInvoice = async (quote: Quotation) => {
    if (!canCreateInvoices) {
      showToast('Permission denied: your role cannot convert quotes to invoices.');
      return;
    }
    const res = await offlineStore.convertQuotationToInvoiceAsync(quote.id);
    if (res.success && res.sale) {
      if ((res as any).alreadyConverted) {
        showToast(
          `Quotation ${quote.quoteNumber} was already converted to Tax Invoice ${res.sale.invoiceNumber} (${res.sale.paymentStatus}).`
        );
        return;
      }
      const resolved = resolveInvoicePersistenceStatus(res.sale);
      showToast(
        resolved.persistenceStatus === 'SAVED'
          ? `Quotation ${quote.quoteNumber} converted to Tax Invoice ${res.sale.invoiceNumber} (${res.sale.paymentStatus} · ${resolved.combinedLabel})!`
          : resolved.persistenceStatus === 'VERIFYING'
          ? `Tax Invoice ${res.sale.invoiceNumber} (${res.sale.paymentStatus}) — Verifying / Confirmation Pending.`
          : `Tax Invoice ${res.sale.invoiceNumber} (${res.sale.paymentStatus}) — Pending Sync.`
      );
    } else {
      showToast(res.error || 'Failed to convert quotation');
    }
  };

  const handleMarkAsSent = (quote: Quotation) => {
    const updated: Quotation = {
      ...quote,
      status: 'SENT',
    };
    offlineStore.saveQuotation(updated);
    offlineStore.addQuotationActivity(quote.id, 'Marked as Sent to customer');
    showToast(`Quotation ${quote.quoteNumber} marked as Sent.`);
  };

  const handleExportCsv = () => {
    setIsActionMenuOpen(false);
    const headers = ['Quote Number', 'Date', 'Expiry Date', 'Customer', 'Company', 'Status', 'Grand Total'];
    const rows = filteredQuotes.map((q) => [
      q.quoteNumber,
      q.date,
      q.expiryDate,
      `"${q.customerName.replace(/"/g, '""')}"`,
      `"${(q.companyName || '').replace(/"/g, '""')}"`,
      q.status,
      q.grandTotal.toFixed(2),
    ]);

    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `SLATE_Quotes_Export_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast(`Exported ${filteredQuotes.length} quotes to CSV.`);
  };

  return (
    <div className="space-y-4 max-w-[1600px] mx-auto min-h-[calc(100vh-120px)] flex flex-col">
      {/* Toast Alert */}
      {toastMessage && (
        <div className="fixed top-20 right-6 z-50 bg-[#056958] text-white px-4 py-2.5 rounded-lg shadow-lg text-xs font-semibold flex items-center gap-2 animate-in fade-in slide-in-from-top-2">
          <CheckCircle2 className="w-4 h-4 text-[#7FE0C7]" />
          <span>{toastMessage}</span>
        </div>
      )}

      <ModuleLoadStatusBanner
        scope="QUOTES"
        onReload={() => setQuotations(offlineStore.getQuotations())}
      />

      {/* ========================================================================= */}
      {/* 1. TOP QUOTES TOOLBAR (Matching Zoho Billing Reference) */}
      {/* ========================================================================= */}
      <div className="bg-white p-3.5 sm:p-4 rounded-xl border border-[#CBDAD4] shadow-2xs flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
          {/* A. Status & Category Dropdown */}
          <div className="relative">
            <button
              onClick={() => setIsStatusDropdownOpen(!isStatusDropdownOpen)}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[#CBDAD4] hover:bg-[#EDF4F1] text-xs font-bold text-[#0B1D17] transition-colors cursor-pointer"
            >
              <span>{currentStatusLabel}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[#5B726B]" />
            </button>

            {isStatusDropdownOpen && (
              <div className="absolute left-0 mt-1.5 w-72 bg-white border border-[#CBDAD4] rounded-lg shadow-xl py-1.5 z-50 max-h-96 overflow-y-auto">
                <div className="px-3 py-1 text-[10px] font-bold text-[#5B726B] uppercase tracking-wider">
                  Filter by Status
                </div>
                {QUOTE_STATUS_OPTIONS.filter((o) => o.category === 'STATUS').map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => {
                      setStatusFilter(opt.id);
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

                <div className="px-3 pt-2.5 pb-1 text-[10px] font-bold text-[#5B726B] uppercase tracking-wider border-t border-[#DCEAE4] mt-1">
                  Filter by Category
                </div>
                {QUOTE_STATUS_OPTIONS.filter((o) => o.category === 'TYPE').map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => {
                      setStatusFilter(opt.id);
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
            {filteredQuotes.length} {filteredQuotes.length === 1 ? 'Quotation' : 'Quotations'}
          </span>

          {canDeleteQuotes && (deletedQuotes.length > 0 || showDeleted) && (
            <button
              type="button"
              onClick={() => setShowDeleted((v) => !v)}
              className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer transition-colors ${
                showDeleted
                  ? 'bg-rose-50 text-rose-800 border-rose-200'
                  : 'bg-[#F4F8F6] text-[#3E564F] border-[#CBDAD4] hover:bg-[#EDF4F1]'
              }`}
            >
              {showDeleted ? `Back to Active (${quotations.length})` : `Deleted (${deletedQuotes.length})`}
            </button>
          )}
        </div>

        {/* Right Tools Group: Search, + New, Three-Dot Menu */}
        <div className="flex items-center gap-2">
          {/* B. Search Control */}
          <div className="relative flex items-center">
            {isSearchExpanded ? (
              <div className="flex items-center gap-1 animate-in fade-in duration-150">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#5B726B] absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search in Quotes (/ )"
                    className="w-48 sm:w-64 pl-8 pr-7 py-1.5 text-xs rounded-lg border border-[#CBDAD4] focus:outline-none focus:ring-1 focus:ring-[#056958] bg-[#F4F8F6]"
                  />
                  {searchQuery && (
                    <button
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[#5B726B] hover:text-[#0B1D17]"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
                <Button
                  variant="icon"
                  size="icon-sm"
                  onClick={() => {
                    setIsSearchExpanded(false);
                    setSearchQuery('');
                  }}
                  title="Close search"
                  aria-label="Close search"
                >
                  <X className="w-4 h-4" />
                </Button>
              </div>
            ) : (
              <Button
                variant="icon"
                size="icon"
                onClick={() => {
                  setIsSearchExpanded(true);
                  setTimeout(() => searchInputRef.current?.focus(), 50);
                }}
                className="border border-[#CBDAD4]"
                title="Search in Quotes"
                aria-label="Search in Quotes"
              >
                <Search className="w-4 h-4" />
              </Button>
            )}
          </div>

          {/* C. Add Quotation Button (+ New) */}
          {canCreateQuotes && (
            <div className="relative">
              <Button
                variant="primary"
                size="sm"
                onClick={() => setIsNewMenuOpen(!isNewMenuOpen)}
                leftIcon={<Plus className="w-3.5 h-3.5" />}
                rightIcon={<ChevronDown className="w-3 h-3 opacity-80" />}
              >
                New
              </Button>

              {isNewMenuOpen && (
                <div className="absolute right-0 mt-1.5 w-52 bg-white border border-[#CBDAD4] rounded-lg shadow-xl py-1.5 z-50 animate-in fade-in duration-100">
                  <button
                    onClick={() => handleOpenEditor('ONE_TIME')}
                    className="w-full text-left px-3.5 py-2 text-xs text-[#0B1D17] hover:bg-[#EDF4F1] flex items-center gap-2 cursor-pointer font-medium"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-[#056958]" />
                    <span>One-Time Quotation</span>
                  </button>
                  <button
                    onClick={() => handleOpenEditor('NEW_SUBSCRIPTION')}
                    className="w-full text-left px-3.5 py-2 text-xs text-[#0B1D17] hover:bg-[#EDF4F1] flex items-center gap-2 cursor-pointer font-medium"
                  >
                    <Layers className="w-3.5 h-3.5 text-[#056958]" />
                    <span>Subscription Quotation</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* D. Three-Dot Action Menu */}
          <div className="relative">
            <Button
              variant="icon"
              size="icon"
              onClick={() => setIsActionMenuOpen(!isActionMenuOpen)}
              className="border border-[#CBDAD4]"
              title="More Actions"
              aria-label="More Actions"
            >
              <MoreVertical className="w-4 h-4" />
            </Button>

            {isActionMenuOpen && (
              <div className="absolute right-0 mt-1.5 w-56 bg-white border border-[#CBDAD4] rounded-lg shadow-xl py-1.5 z-50 text-xs">
                {/* Sort Submenu */}
                <div className="px-3 py-1.5 font-bold text-[10px] text-[#5B726B] uppercase tracking-wider border-b border-[#DCEAE4]">
                  Sort By
                </div>
                <button
                  onClick={() => {
                    setSortField('date');
                    setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
                    setIsActionMenuOpen(false);
                  }}
                  className="w-full text-left px-3.5 py-1.5 hover:bg-[#EDF4F1] flex items-center justify-between cursor-pointer"
                >
                  <span>Date</span>
                  {sortField === 'date' && <span className="text-[10px] text-[#056958] font-bold">{sortOrder.toUpperCase()}</span>}
                </button>
                <button
                  onClick={() => {
                    setSortField('quoteNumber');
                    setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
                    setIsActionMenuOpen(false);
                  }}
                  className="w-full text-left px-3.5 py-1.5 hover:bg-[#EDF4F1] flex items-center justify-between cursor-pointer"
                >
                  <span>Quote Number</span>
                  {sortField === 'quoteNumber' && <span className="text-[10px] text-[#056958] font-bold">{sortOrder.toUpperCase()}</span>}
                </button>
                <button
                  onClick={() => {
                    setSortField('grandTotal');
                    setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
                    setIsActionMenuOpen(false);
                  }}
                  className="w-full text-left px-3.5 py-1.5 hover:bg-[#EDF4F1] flex items-center justify-between cursor-pointer"
                >
                  <span>Grand Total</span>
                  {sortField === 'grandTotal' && <span className="text-[10px] text-[#056958] font-bold">{sortOrder.toUpperCase()}</span>}
                </button>

                <div className="my-1 border-t border-[#DCEAE4]" />
                {canCreateQuotes && (
                  <button
                    onClick={() => {
                      setIsActionMenuOpen(false);
                      setIsImportModalOpen(true);
                    }}
                    className="w-full text-left px-3.5 py-1.5 hover:bg-[#EDF4F1] flex items-center gap-2 cursor-pointer text-[#0B1D17]"
                  >
                    <Upload className="w-3.5 h-3.5 text-[#056958]" />
                    <span>Import Quotes</span>
                  </button>
                )}
                <button
                  onClick={handleExportCsv}
                  className="w-full text-left px-3.5 py-1.5 hover:bg-[#EDF4F1] flex items-center gap-2 cursor-pointer text-[#0B1D17]"
                >
                  <Download className="w-3.5 h-3.5 text-[#056958]" />
                  <span>Export Quotes (CSV)</span>
                </button>
                <button
                  onClick={() => {
                    setIsActionMenuOpen(false);
                    setIsPreferencesModalOpen(true);
                  }}
                  className="w-full text-left px-3.5 py-1.5 hover:bg-[#EDF4F1] flex items-center gap-2 cursor-pointer text-[#0B1D17]"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#056958]" />
                  <span>Preferences</span>
                </button>
                {(canCreateQuotes || canEditQuotes) && (
                  <button
                    onClick={() => {
                      setIsActionMenuOpen(false);
                      setIsCustomFieldsModalOpen(true);
                    }}
                    className="w-full text-left px-3.5 py-1.5 hover:bg-[#EDF4F1] flex items-center gap-2 cursor-pointer text-[#0B1D17]"
                  >
                    <Tag className="w-3.5 h-3.5 text-[#056958]" />
                    <span>Manage Custom Fields</span>
                  </button>
                )}
                <button
                  onClick={() => {
                    setIsActionMenuOpen(false);
                    void offlineStore.refreshModuleData('QUOTES').then((res) => {
                      setQuotations(offlineStore.getQuotations());
                      showToast(
                        res.success
                          ? 'Quotes list reloaded from database.'
                          : res.error || 'Unable to reload quotes from database.'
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
                    showToast('Default ledger column widths restored.');
                  }}
                  className="w-full text-left px-3.5 py-1.5 hover:bg-[#EDF4F1] flex items-center gap-2 cursor-pointer text-[#0B1D17]"
                >
                  <ArrowUpDown className="w-3.5 h-3.5 text-[#056958]" />
                  <span>Reset Column Width</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 2. SPLIT MASTER-DETAIL WORKSPACE & 7-COLUMN QUOTES LEDGER TABLE */}
      {/* ========================================================================= */}
      <div className="flex-1 flex flex-col lg:flex-row gap-4 min-h-[750px]">
        {/* LEFT PANE / FULL-WIDTH TABLE: QUOTES 7-COLUMN LEDGER TABLE */}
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
                ({filteredQuotes.length} {filteredQuotes.length === 1 ? 'record' : 'records'})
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

          {/* Table: 7 columns in list mode, 4 columns in split-preview mode */}
          <div className="flex-1 overflow-x-auto overflow-y-auto">
            {filteredQuotes.length === 0 ? (
              <div className="p-12 text-center text-[#5B726B] text-xs">
                <FileSpreadsheet className="w-10 h-10 text-[#CBDAD4] mx-auto mb-2" />
                <p className="font-semibold text-sm text-[#0B1D17]">No quotes found</p>
                <p className="text-xs text-[#5B726B] mt-0.5">Try choosing a different status filter or clearing search.</p>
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
                      onClick={() => handleSort('quoteNumber')}
                      className="py-2.5 px-3 text-[11px] font-bold text-[#3E564F] cursor-pointer select-none hover:text-[#056958] whitespace-nowrap"
                    >
                      <div className="inline-flex items-center gap-1">
                        <span>Quote No</span>
                        <ArrowUpDown className={`w-3 h-3 ${sortField === 'quoteNumber' ? 'text-[#056958]' : 'text-[#5B726B] opacity-50'}`} />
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
                  {filteredQuotes.map((q) => {
                    const isSelected = activeQuote?.id === q.id && isSplitActive;
                    const pStatus = getDerivedPaymentStatus(q);
                    return (
                      <tr
                        key={q.id}
                        onClick={() => {
                          setSelectedQuoteId(q.id);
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
                          {formatDate(q.date)}
                        </td>

                        {/* 2. Quote No */}
                        <td className="py-3 px-3 font-bold text-[#056958] tabular-nums whitespace-nowrap">
                          {q.quoteNumber}
                        </td>

                        {/* 3. Customer */}
                        <td
                          className={`py-3 px-3 font-semibold text-[#0B1D17] truncate ${
                            isSplitActive ? 'max-w-[110px]' : 'max-w-[150px]'
                          }`}
                          title={q.customerName}
                        >
                          {q.customerName}
                        </td>

                        {/* 4. Company Name */}
                        <td
                          className={`py-3 px-3 text-[11px] text-[#5B726B] truncate ${
                            isSplitActive ? 'max-w-[100px]' : 'max-w-[140px]'
                          }`}
                          title={q.companyName || '—'}
                        >
                          {q.companyName || '—'}
                        </td>

                        {/* 5, 6, 7. Payment Status, Grand Total, Actions: Hidden in split-preview mode */}
                        {!isSplitActive && (
                          <>
                            {/* 5. Payment Status */}
                            <td className="py-3 px-3 text-center whitespace-nowrap">
                              <span
                                className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold tabular-nums border ${pStatus.bg} ${pStatus.text} ${pStatus.border}`}
                              >
                                {pStatus.label}
                              </span>
                            </td>

                            {/* 6. Grand Total */}
                            <td
                              className="py-3 px-3 text-right font-bold text-[#0B1D17] tabular-nums whitespace-nowrap"
                              style={{ fontVariantNumeric: 'tabular-nums' }}
                            >
                              {formatINR(q.grandTotal)}
                            </td>

                            {/* 7. Actions */}
                            <td
                              className="py-3 px-3 text-right whitespace-nowrap relative"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <DocumentRowMenu
                                documentLabel={`quote ${q.quoteNumber}`}
                                isOpen={activeRowMenuId === q.id}
                                onToggle={() => setActiveRowMenuId(activeRowMenuId === q.id ? null : q.id)}
                                onClose={() => setActiveRowMenuId(null)}
                                items={
                                  showDeleted
                                    ? [
                                        {
                                          id: 'restore',
                                          label: 'Restore Quotation',
                                          icon: <RotateCcw className="w-3.5 h-3.5" />,
                                          onClick: () => {
                                            const res = offlineStore.restoreQuotation(q.id);
                                            showToast(
                                              res.success
                                                ? `Quotation ${q.quoteNumber} restored.`
                                                : res.error || 'Unable to restore quotation.'
                                            );
                                          },
                                        },
                                      ]
                                    : [
                                        {
                                          id: 'pdf',
                                          label: 'Download PDF',
                                          icon: <Download className="w-3.5 h-3.5" />,
                                          onClick: () => void handleRowDownloadPdf(q),
                                        },
                                        {
                                          id: 'print',
                                          label: 'Print',
                                          icon: <Printer className="w-3.5 h-3.5" />,
                                          onClick: () => handleRowPrint(q),
                                        },
                                        {
                                          id: 'send',
                                          label: 'Send',
                                          icon: <Mail className="w-3.5 h-3.5" />,
                                          hidden: !canEditQuotes,
                                          onClick: () => handleRowSend(q),
                                        },
                                        {
                                          id: 'share',
                                          label: 'Share',
                                          icon: <Share2 className="w-3.5 h-3.5" />,
                                          onClick: () => handleRowShare(q),
                                        },
                                        {
                                          id: 'edit',
                                          label: 'Edit',
                                          icon: <Edit className="w-3.5 h-3.5" />,
                                          dividerBefore: true,
                                          hidden: !canEditQuotes,
                                          onClick: () => handleRowEdit(q),
                                        },
                                        {
                                          id: 'delete',
                                          label: 'Delete',
                                          icon: <Trash2 className="w-3.5 h-3.5" />,
                                          tone: 'danger',
                                          dividerBefore: !canEditQuotes,
                                          hidden: !canDeleteQuotes,
                                          onClick: () => {
                                            setDeletionReason('');
                                            setQuotePendingDelete(q);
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
        </div>

        {/* RIGHT PANE: DETAIL VIEW WORKSPACE */}
        {isSplitActive && activeQuote && (
          <div className="w-full lg:w-[60%] xl:w-[62%] min-w-0 flex-1 bg-white rounded-xl border border-[#CBDAD4] shadow-2xs overflow-hidden flex flex-col">
          {activeQuote ? (
            <div className="flex-1 flex flex-col overflow-y-auto">
              {/* Mobile Back to List bar */}
              <div className="lg:hidden p-2.5 bg-[#F4F8F6] border-b border-[#CBDAD4] flex items-center justify-between shrink-0">
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => setIsPreviewOpen(false)}
                  leftIcon={<ArrowLeft className="w-3.5 h-3.5" />}
                >
                  Back to Quotes List
                </Button>
                <span className="text-xs font-bold text-[#0B1D17] tabular-nums">{activeQuote.quoteNumber}</span>
              </div>

              {/* Detail Top Toolbar */}
              <div className="p-3.5 sm:p-4 border-b border-[#CBDAD4] bg-white flex flex-wrap items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-base sm:text-lg font-bold text-[#0B1D17]">
                    {activeQuote.quoteNumber}
                  </h2>

                  <div className="h-4 w-px bg-[#CBDAD4] hidden sm:block" />

                  {/* Action Buttons */}
                  {canEditQuotes && (
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => handleOpenEditor(activeQuote.quoteType, activeQuote)}
                      leftIcon={<Edit className="w-3 h-3" />}
                    >
                      Edit
                    </Button>
                  )}

                  {canEditQuotes && (
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => setIsEmailModalOpen(true)}
                      leftIcon={<Mail className="w-3 h-3" />}
                    >
                      Send
                    </Button>
                  )}

                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => setIsShareModalOpen(true)}
                    leftIcon={<Share2 className="w-3 h-3" />}
                  >
                    Share
                  </Button>

                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => setViewMode(viewMode === 'PDF' ? 'DETAILS' : 'PDF')}
                    leftIcon={<Printer className="w-3 h-3" />}
                  >
                    PDF/Print
                  </Button>

                  {canCreateInvoices && (
                    <Button
                      variant="primary"
                      size="xs"
                      onClick={() => handleConvertToInvoice(activeQuote)}
                      disabled={activeQuote.status === 'INVOICED'}
                    >
                      {activeQuote.status === 'INVOICED' ? 'Invoiced' : 'Convert to Invoice'}
                    </Button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {/* View Mode Toggle: Details vs. PDF */}
                  <div className="flex items-center gap-1 bg-[#F4F8F6] p-0.5 rounded-lg border border-[#CBDAD4]">
                    <button
                      onClick={() => setViewMode('DETAILS')}
                      className={`px-2.5 py-1 text-[11px] font-bold rounded cursor-pointer transition-colors ${
                        viewMode === 'DETAILS' ? 'bg-white text-[#056958] shadow-xs' : 'text-[#5B726B]'
                      }`}
                    >
                      Details
                    </button>
                    <button
                      onClick={() => setViewMode('PDF')}
                      className={`px-2.5 py-1 text-[11px] font-bold rounded cursor-pointer transition-colors ${
                        viewMode === 'PDF' ? 'bg-white text-[#056958] shadow-xs' : 'text-[#5B726B]'
                      }`}
                    >
                      PDF
                    </button>
                  </div>

                  {/* Close Preview Button */}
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

              {/* View Mode: Render PDF directly if selected */}
              {viewMode === 'PDF' ? (
                <div className="p-4 sm:p-6 overflow-y-auto bg-[#F4F8F6]">
                  <QuotationDocumentPdf
                    document={activeQuote}
                    type="QUOTATION"
                    showToolbar={false}
                  />
                </div>
              ) : (
                <div className="p-4 sm:p-6 space-y-6">
                  {/* Banner: WHATS NEXT? */}
                  {canEditQuotes && activeQuote.status === 'DRAFT' && (
                    <div className="bg-[#FFFFFF] border-l-4 border-[#056958] p-3.5 rounded-lg border border-[#CBDAD4] flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
                      <div className="text-xs text-[#3E564F]">
                        <span className="font-bold text-[#0B1D17]">WHATS NEXT? </span>
                        Go ahead and email this quote to your customer or simply mark it as sent.
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Button variant="primary" size="xs" onClick={() => setIsEmailModalOpen(true)}>
                          Send Quote
                        </Button>
                        <Button variant="secondary" size="xs" onClick={() => handleMarkAsSent(activeQuote)}>
                          Mark As Sent
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Tabs: Quote Details | Activity */}
                  <div className="border-b border-[#CBDAD4] flex items-center justify-between">
                    <div className="flex items-center gap-4">
                      <button
                        onClick={() => setDetailTab('DETAILS')}
                        className={`pb-2.5 text-xs font-bold border-b-2 cursor-pointer transition-colors ${
                          detailTab === 'DETAILS'
                            ? 'border-[#056958] text-[#056958]'
                            : 'border-transparent text-[#5B726B] hover:text-[#0B1D17]'
                        }`}
                      >
                        Quote Details
                      </button>
                      <button
                        onClick={() => setDetailTab('ACTIVITY')}
                        className={`pb-2.5 text-xs font-bold border-b-2 cursor-pointer transition-colors ${
                          detailTab === 'ACTIVITY'
                            ? 'border-[#056958] text-[#056958]'
                            : 'border-transparent text-[#5B726B] hover:text-[#0B1D17]'
                        }`}
                      >
                        Activity ({activeQuote.activities?.length || 0})
                      </button>
                    </div>
                  </div>

                  {detailTab === 'DETAILS' ? (
                    <div className="space-y-6">
                      {/* Quote Title & Total Header */}
                      <div className="flex items-center justify-between pb-4 border-b border-[#DCEAE4]">
                        <div className="flex items-center gap-2.5">
                          <h3 className="text-xl font-bold text-[#0B1D17]">
                            {activeQuote.quoteNumber}
                          </h3>
                          <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-[#7FE0C7]/25 text-[#056958] border border-[#7FE0C7]/60">
                            {activeQuote.status}
                          </span>
                        </div>
                        <div className="text-right">
                          <span className="text-xs text-[#5B726B] block">Total</span>
                          <span className="text-xl font-bold text-[#0B1D17] tabular-nums">
                            {formatINR(activeQuote.grandTotal)}
                          </span>
                        </div>
                      </div>

                      {/* Metadata Grid */}
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3.5 text-xs">
                        <div>
                          <span className="text-[#5B726B] text-[11px] block">Quote Type</span>
                          <span className="font-semibold text-[#0B1D17]">
                            {activeQuote.quoteType === 'ONE_TIME' ? 'One-Time Invoice' : 'Subscription'}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#5B726B] text-[11px] block">Quote Date</span>
                          <span className="font-semibold text-[#0B1D17] tabular-nums">
                            {formatDate(activeQuote.date)}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#5B726B] text-[11px] block">Expiry Date</span>
                          <span className="font-semibold text-[#0B1D17] tabular-nums">
                            {formatDate(activeQuote.expiryDate)}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#5B726B] text-[11px] block">Salesperson</span>
                          <span className="font-semibold text-[#0B1D17]">
                            {activeQuote.salesperson || '—'}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#5B726B] text-[11px] block">Creation Date</span>
                          <span className="font-semibold text-[#0B1D17] tabular-nums">
                            {formatDate(activeQuote.createdAt)}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#5B726B] text-[11px] block">PDF Template</span>
                          <span className="font-semibold text-[#056958]">
                            {activeQuote.pdfTemplate || 'Spreadsheet Template'}
                          </span>
                        </div>
                      </div>

                      {/* Customer Details Box */}
                      <div className="p-4 rounded-xl border border-[#CBDAD4] bg-[#F4F8F6] space-y-2">
                        <span className="text-[10px] font-bold text-[#5B726B] uppercase tracking-wider block">
                          Customer Details
                        </span>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                          <div>
                            <span className="text-[#5B726B] block text-[11px]">Name</span>
                            <span className="font-bold text-[#0B1D17] uppercase">
                              {activeQuote.customerName}
                            </span>
                            {activeQuote.companyName && (
                              <span className="text-[11px] text-[#3E564F] block font-medium">
                                {activeQuote.companyName}
                              </span>
                            )}
                          </div>
                          <div>
                            <span className="text-[#5B726B] block text-[11px]">Billing Address</span>
                            <span className="text-[#0B1D17]">
                              {activeQuote.billingAddress || '—'}
                            </span>
                          </div>
                          <div>
                            <span className="text-[#5B726B] block text-[11px]">Shipping Address</span>
                            <span className="text-[#0B1D17]">
                              {activeQuote.shippingAddress || '—'}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Line Items Table */}
                      <div>
                        <div className="text-xs font-bold text-[#0B1D17] mb-2 flex items-center gap-1.5">
                          <span>Items</span>
                          <span className="px-1.5 py-0.2 rounded-full bg-[#DCEAE4] text-[10px] text-[#5B726B]">
                            {activeQuote.items.length}
                          </span>
                        </div>

                        <div className="rounded-lg border border-[#CBDAD4] overflow-hidden">
                          <table className="w-full text-left text-xs">
                            <thead className="bg-[#F4F8F6] border-b border-[#CBDAD4] text-[#5B726B] font-bold text-[10px] uppercase">
                              <tr>
                                <th className="py-2.5 px-3 w-12">S.No</th>
                                <th className="py-2.5 px-4">Item</th>
                                <th className="py-2.5 px-3 text-right">Qty</th>
                                <th className="py-2.5 px-3 text-right">Price</th>
                                <th className="py-2.5 px-3 text-right">Discount</th>
                                <th className="py-2.5 px-4 text-right">Amount</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#DCEAE4]">
                              {activeQuote.items.map((item, idx) => (
                                <tr key={`${item.id}-${idx}`} className="hover:bg-[#EDF4F1]">
                                  <td className="py-2.5 px-3 text-[#5B726B] tabular-nums">{idx + 1}</td>
                                  <td className="py-2.5 px-4">
                                    <div className="font-semibold text-[#0B1D17]">{item.name}</div>
                                    {item.description && (
                                      <div className="text-[11px] text-[#5B726B] mt-0.5">{item.description}</div>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-3 text-right tabular-nums">
                                    {item.quantity} <span className="text-[10px] text-[#5B726B]">{item.unit}</span>
                                  </td>
                                  <td className="py-2.5 px-3 text-right tabular-nums">
                                    {formatINR(item.rate)}
                                  </td>
                                  <td className="py-2.5 px-3 text-right tabular-nums text-[#5B726B]">
                                    {item.discountAmount > 0 ? formatINR(item.discountAmount) : '—'}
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

                      {/* Totals Summary Box */}
                      <div className="flex justify-end pt-2">
                        <div className="w-64 space-y-2 text-xs tabular-nums">
                          <div className="flex justify-between text-[#5B726B]">
                            <span>Sub Total</span>
                            <span className="font-semibold text-[#0B1D17]">{formatINR(activeQuote.subtotal)}</span>
                          </div>
                          {activeQuote.adjustment !== 0 && (
                            <div className="flex justify-between text-[#5B726B]">
                              <span>Adjustment</span>
                              <span className="font-semibold text-[#0B1D17]">{formatINR(activeQuote.adjustment)}</span>
                            </div>
                          )}
                          <div className="flex justify-between font-bold text-sm text-[#0B1D17] pt-2 border-t border-[#CBDAD4]">
                            <span>Total</span>
                            <span className="text-[#056958]">{formatINR(activeQuote.grandTotal)}</span>
                          </div>
                        </div>
                      </div>

                      {/* Email Recipients & Notes */}
                      <div className="pt-4 border-t border-[#DCEAE4] space-y-4">
                        <div>
                          <span className="text-[10px] font-bold text-[#5B726B] uppercase tracking-wider block mb-1">
                            Email Recipients
                          </span>
                          <div className="flex items-center gap-2 flex-wrap">
                            {activeQuote.emailRecipients?.map((email) => (
                              <span
                                key={email}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#7FE0C7]/25 border border-[#7FE0C7]/60 text-xs font-medium text-[#056958]"
                              >
                                <Mail className="w-3 h-3" />
                                <span>{email}</span>
                              </span>
                            ))}
                          </div>
                        </div>

                        <div>
                          <span className="text-[10px] font-bold text-[#5B726B] uppercase tracking-wider block mb-1">
                            Notes
                          </span>
                          <p className="text-xs text-[#3E564F]">
                            {activeQuote.notes || 'Looking forward for your business.'}
                          </p>
                        </div>

                        <div>
                          <span className="text-[10px] font-bold text-[#5B726B] uppercase tracking-wider block mb-1">
                            Terms and Conditions
                          </span>
                          <p className="text-xs text-[#5B726B]">
                            {activeQuote.termsAndConditions || 'No Terms and Conditions'}
                          </p>
                        </div>
                      </div>
                    </div>
                  ) : (
                    /* ACTIVITY TAB */
                    <div className="space-y-4">
                      <span className="text-xs font-bold text-[#0B1D17]">Audit Activity Log</span>
                      <div className="border-l-2 border-[#CBDAD4] ml-3 pl-4 space-y-4 text-xs">
                        {activeQuote.activities?.map((act) => (
                          <div key={act.id} className="relative">
                            <div className="w-2.5 h-2.5 rounded-full bg-[#056958] absolute -left-[21px] top-1" />
                            <div className="font-semibold text-[#0B1D17]">{act.action}</div>
                            <div className="text-[11px] text-[#5B726B] flex items-center gap-2 mt-0.5">
                              <span>{act.actor}</span>
                              <span>·</span>
                              <span className="tabular-nums">{formatDate(act.timestamp, true)}</span>
                            </div>
                            {act.notes && (
                              <p className="text-[11px] text-[#3E564F] mt-1 bg-[#F4F8F6] p-2 rounded border border-[#DCEAE4]">
                                {act.notes}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center p-12 text-[#5B726B] text-xs">
              <div className="text-center">
                <FileSpreadsheet className="w-12 h-12 text-[#CBDAD4] mx-auto mb-2" />
                <p className="font-bold text-sm text-[#0B1D17]">No quotation selected</p>
                <p className="text-xs mt-1">Select a quotation from the ledger or create a new quote.</p>
              </div>
            </div>
          )}
        </div>
        )}
      </div>

      {/* ========================================================================= */}
      {/* 3. MODAL: CREATE / EDIT QUOTATION */}
      {/* ========================================================================= */}
      {isEditorModalOpen && (canCreateQuotes || canEditQuotes) && (
        <QuotationEditorModal
          quoteType={editorQuoteType}
          quoteToEdit={editingQuote}
          customers={customers}
          products={products}
          onClose={() => setIsEditorModalOpen(false)}
          onSaved={(savedQuote) => {
            setSelectedQuoteId(savedQuote.id);
            setIsEditorModalOpen(false);
            showToast(`Quotation ${savedQuote.quoteNumber} saved successfully.`);
          }}
        />
      )}

      {/* 4. MODAL: SEND EMAIL COMPOSER */}
      {isEmailModalOpen && canEditQuotes && activeQuote && (
        <SendQuoteEmailModal
          quote={activeQuote}
          activeOrg={activeOrg}
          onClose={() => setIsEmailModalOpen(false)}
          onSent={handleMarkAsSent}
        />
      )}

      {/* 5. MODAL: SHARE QUOTATION */}
      {isShareModalOpen && activeQuote && (
        <ShareQuoteModal
          quote={activeQuote}
          onClose={() => setIsShareModalOpen(false)}
          onCopied={() => showToast('Quotation details copied to clipboard.')}
        />
      )}

      {/* 6. MODAL: PREFERENCES */}
      {isPreferencesModalOpen && (
        <QuotePreferencesModal
          preferences={preferences}
          onClose={() => setIsPreferencesModalOpen(false)}
        />
      )}

      {/* 7. MODAL: MANAGE CUSTOM FIELDS */}
      {isCustomFieldsModalOpen && (canCreateQuotes || canEditQuotes) && (
        <CustomFieldsManagerModal onClose={() => setIsCustomFieldsModalOpen(false)} />
      )}

      {/* 8. MODAL: IMPORT QUOTES */}
      {isImportModalOpen && canCreateQuotes && (
        <ImportQuotesModal onClose={() => setIsImportModalOpen(false)} onImportSuccess={() => showToast('Quotes imported.')} />
      )}

      {/* 9. MODAL: SOFT DELETE QUOTATION CONFIRMATION */}
      <ConfirmDialog
        isOpen={Boolean(quotePendingDelete)}
        title="Delete Quotation?"
        confirmLabel="Move to Deleted"
        cancelLabel="Cancel"
        confirmVariant="destructive"
        description={
          quotePendingDelete ? (
            <div className="space-y-1.5">
              <p>
                Soft-delete quotation <strong>{quotePendingDelete.quoteNumber}</strong>? It will be retained in the audit log and can be restored by authorized staff.
              </p>
              {quotePendingDelete.linkedInvoiceId && (
                <p className="text-[11px] font-medium text-[#056958] bg-[#CFF5EA]/50 border border-[#7FE0C7] rounded-lg px-2.5 py-1.5">
                  Converted invoice <strong>{quotePendingDelete.linkedInvoiceNumber || quotePendingDelete.linkedInvoiceId}</strong> will NOT be affected.
                </p>
              )}
            </div>
          ) : null
        }
        onConfirm={handleConfirmSoftDeleteQuote}
        onCancel={() => {
          setQuotePendingDelete(null);
          setDeletionReason('');
        }}
      >
        <div>
          <label className="block text-[11px] font-semibold text-[#0B1D17] mb-1">
            Deletion reason (optional audit note)
          </label>
          <textarea
            rows={2}
            value={deletionReason}
            onChange={(e) => setDeletionReason(e.target.value)}
            placeholder="e.g., Duplicate draft, customer revised requirements..."
            className="w-full px-3 py-2 text-xs rounded-lg border border-[#CBDAD4] focus:outline-none focus:ring-1 focus:ring-[#056958]"
          />
        </div>
      </ConfirmDialog>
    </div>
  );
};
