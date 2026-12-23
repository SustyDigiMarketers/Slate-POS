/**
 * SLATE POS — Finance & Accounting Settings Portal
 * Dedicated Organization & Tax Settings, Branches & Terminals, Fiscal Year & Accounting Period Locking,
 * Role & Navigation Governance, and Accounting Module Settings.
 * Styled with SLATE POS Theme (#056958 / #7FE0C7 / #FFFFFF)
 */

import React, { useState, useMemo, useEffect } from 'react';
import { ActiveView } from '../layout/Sidebar';
import { offlineStore } from '../../lib/offlineStore';
import { canAccessView } from '../../lib/roleNavigation';
import { hasPermission } from '../../lib/permissions';
import { AccountingPeriod, Branch, Organization } from '../../types';
import { HardwareSettings } from './HardwareSettings';
import { RoleNavigationManagementModal } from './RoleNavigationManagementModal';
import { ChangePasswordModal } from './ChangePasswordModal';
import { Button, buttonVariants } from '../common/Button';
import { BrandLogo } from '../common/BrandLogo';
import { SaveStatusIndicator, SaveIndicatorState } from '../common/SaveStatusIndicator';
import {
  DEFAULT_BRAND_LOGO_PATH,
  getActiveBrandLogoUrl,
  REQUIRED_LOGO_DIMENSION,
  validatePngLogoFile,
} from '../../lib/branding';
import {
  Search,
  X,
  Building,
  Building2,
  Users,
  CheckSquare,
  Sliders,
  BookOpen,
  LayoutGrid,
  CreditCard,
  ShoppingBag,
  ShoppingCart,
  ChevronRight,
  CheckCircle2,
  Save,
  Printer,
  Lock,
  Unlock,
  Plus,
  Calendar,
  MapPin,
  Landmark,
  Upload,
  RotateCcw,
  Image as ImageIcon,
  AlertCircle,
} from 'lucide-react';

interface AllSettingsPageProps {
  initialSection?: 'OVERVIEW' | 'ORG' | 'BRANCHES' | 'FISCAL';
  onClose: () => void;
  onNavigateToView: (view: ActiveView) => void;
}

interface SettingItem {
  id: string;
  name: string;
  targetView?: ActiveView;
  sectionTarget?: 'ORG' | 'BRANCHES' | 'FISCAL';
  specialAction?: 'HARDWARE_PRINTER' | 'CONFIG_DRAWER' | 'ROLE_NAVIGATION' | 'CHANGE_PASSWORD';
}

interface SettingCategory {
  id: string;
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  items: SettingItem[];
}

export const AllSettingsPage: React.FC<AllSettingsPageProps> = ({
  initialSection = 'OVERVIEW',
  onClose,
  onNavigateToView,
}) => {
  const [activeSection, setActiveSection] = useState<'OVERVIEW' | 'ORG' | 'BRANCHES' | 'FISCAL'>(initialSection);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeModalItem, setActiveModalItem] = useState<{ id: string; name: string; category: string } | null>(null);
  const [showHardwareDrawer, setShowHardwareDrawer] = useState(false);
  const [showRoleNavModal, setShowRoleNavModal] = useState(false);
  const [showChangePasswordModal, setShowChangePasswordModal] = useState(false);
  const [savedSuccessMsg, setSavedSuccessMsg] = useState<string | null>(null);

  // Live store data
  const [activeUser, setActiveUser] = useState(() => offlineStore.getActiveUser());
  const [org, setOrg] = useState<Organization>(() => offlineStore.getOrganization());
  const [branches, setBranches] = useState<Branch[]>(() => offlineStore.getBranches());
  const [activeBranchId, setActiveBranchId] = useState<string>(() => offlineStore.getActiveBranchId());
  const [fiscalYear, setFiscalYear] = useState<string>(() => offlineStore.getFiscalYear());
  const [periods, setPeriods] = useState<AccountingPeriod[]>(() => offlineStore.getAccountingPeriods());

  const canManageOrg = hasPermission(activeUser, 'ORG_SETTINGS_MANAGE');
  const canManageBranches = hasPermission(activeUser, 'BRANCH_MANAGE');
  const canManageFiscal = hasPermission(activeUser, 'FISCAL_MANAGE');
  const canManageRoleNav = hasPermission(activeUser, 'ROLES_MANAGE');

  // Editable Organization & Tax Form
  const [legalName, setLegalName] = useState(org.name);
  const [tradeName, setTradeName] = useState(org.tradeName);
  const [gstin, setGstin] = useState(org.gstin);
  const [pan, setPan] = useState(org.pan);
  const [stateName, setStateName] = useState(org.state);
  const [pincode, setPincode] = useState(org.pincode || '');
  const [address, setAddress] = useState(org.address);
  const [phone, setPhone] = useState(org.phone);
  const [email, setEmail] = useState(org.email);
  const [logoPreviewUrl, setLogoPreviewUrl] = useState<string>(() => getActiveBrandLogoUrl(org));
  const [pendingLogoDataUrl, setPendingLogoDataUrl] = useState<string | undefined>(org.logoUrl);
  const [logoError, setLogoError] = useState<string | null>(null);

  // New Branch Form
  const [newBranchName, setNewBranchName] = useState('');
  const [newBranchCode, setNewBranchCode] = useState('');
  const [newBranchCity, setNewBranchCity] = useState('');
  const [newBranchState, setNewBranchState] = useState(org.state || '');
  const [newBranchAddress, setNewBranchAddress] = useState('');
  const [newBranchPhone, setNewBranchPhone] = useState('');
  const [branchError, setBranchError] = useState<string | null>(null);
  const [orgSaveState, setOrgSaveState] = useState<SaveIndicatorState>('IDLE');
  const [orgSaveError, setOrgSaveError] = useState<string | null>(null);
  const [branchSaveState, setBranchSaveState] = useState<SaveIndicatorState>('IDLE');
  const [branchSaveError, setBranchSaveError] = useState<string | null>(null);

  // Quick parameter drawer fields
  const [invoicePrefix, setInvoicePrefix] = useState('INV-2026-');
  const [paymentTermsDays, setPaymentTermsDays] = useState('30');
  const [msmeUdyam, setMsmeUdyam] = useState('');

  useEffect(() => {
    setActiveSection(initialSection);
  }, [initialSection]);

  useEffect(() => {
    const sync = () => {
      setActiveUser(offlineStore.getActiveUser());
      const currentOrg = offlineStore.getOrganization();
      setOrg(currentOrg);
      setLegalName(currentOrg.name);
      setTradeName(currentOrg.tradeName);
      setGstin(currentOrg.gstin);
      setPan(currentOrg.pan);
      setStateName(currentOrg.state);
      setPincode(currentOrg.pincode || '');
      setAddress(currentOrg.address);
      setPhone(currentOrg.phone);
      setEmail(currentOrg.email);
      setLogoPreviewUrl(getActiveBrandLogoUrl(currentOrg));
      setPendingLogoDataUrl(currentOrg.logoUrl);
      setBranches(offlineStore.getBranches());
      setActiveBranchId(offlineStore.getActiveBranchId());
      setFiscalYear(offlineStore.getFiscalYear());
      setPeriods(offlineStore.getAccountingPeriods());
    };
    const unsub = offlineStore.subscribe(sync);
    return unsub;
  }, []);

  const flashSuccess = (msg: string) => {
    setSavedSuccessMsg(msg);
    setTimeout(() => setSavedSuccessMsg(null), 3500);
  };

  const handleLogoFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setLogoError(null);
    const file = e.target.files?.[0];
    if (!file || !canManageOrg) return;

    const validation = await validatePngLogoFile(file);
    if (!validation.valid || !validation.dataUrl) {
      setLogoError(validation.error || `Logo must be a PNG file measuring ${REQUIRED_LOGO_DIMENSION} × ${REQUIRED_LOGO_DIMENSION} px.`);
      e.target.value = '';
      return;
    }

    setPendingLogoDataUrl(validation.dataUrl);
    setLogoPreviewUrl(validation.dataUrl);
    offlineStore.setOrganization({ logoUrl: validation.dataUrl });
    flashSuccess('Centralized 500 × 500 PNG company logo updated across app header, login, splash, PDFs & favicon.');
    e.target.value = '';
  };

  const handleResetBrandLogo = () => {
    if (!canManageOrg) return;
    setLogoError(null);
    setPendingLogoDataUrl(undefined);
    setLogoPreviewUrl(DEFAULT_BRAND_LOGO_PATH);
    offlineStore.setOrganization({ logoUrl: undefined });
    flashSuccess('Company logo reset to centralized default 500 × 500 PNG asset.');
  };

  const handleSaveOrgSettings = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canManageOrg) return;
    setOrgSaveState('SAVING');
    setOrgSaveError(null);
    const res = await offlineStore.setOrganizationAsync({
      name: legalName.trim() || org.name,
      tradeName: tradeName.trim() || org.tradeName,
      gstin: gstin.trim().toUpperCase(),
      pan: pan.trim().toUpperCase(),
      state: stateName.trim(),
      pincode: pincode.trim(),
      address: address.trim(),
      phone: phone.trim(),
      email: email.trim(),
      logoUrl: pendingLogoDataUrl,
    });
    if (res.success && res.fromCloud) {
      setOrgSaveState('SAVED');
      flashSuccess('Organization profile and GST tax registration saved.');
    } else if (res.success) {
      setOrgSaveState('OFFLINE_QUEUED');
      flashSuccess('Organization profile saved locally (will sync when online).');
    } else {
      setOrgSaveState('FAILED');
      setOrgSaveError(res.error || 'Failed to save organization settings');
    }
  };

  const handleAddBranch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setBranchError(null);
    if (!canManageBranches) return;
    if (!newBranchName.trim() || !newBranchCode.trim()) return;
    setBranchSaveState('SAVING');
    setBranchSaveError(null);
    const res = await offlineStore.addBranchAsync({
      name: newBranchName.trim(),
      code: newBranchCode.trim().toUpperCase(),
      address: newBranchAddress.trim(),
      city: newBranchCity.trim(),
      state: newBranchState.trim() || org.state || '',
      phone: newBranchPhone.trim() || org.phone,
      isMainBranch: false,
      activeTerminalCount: 1,
    });
    if (!res.success && !res.branch) {
      setBranchSaveState('FAILED');
      const msg = res.error || 'Unable to add branch due to subscription or permission limits.';
      setBranchSaveError(msg);
      setBranchError(msg);
      return;
    }
    setNewBranchName('');
    setNewBranchCode('');
    setNewBranchCity('');
    setNewBranchAddress('');
    setNewBranchPhone('');
    if (res.fromCloud) {
      setBranchSaveState('SAVED');
      flashSuccess('New branch terminal added and synced to workspace.');
    } else if (res.success) {
      setBranchSaveState('OFFLINE_QUEUED');
      flashSuccess('Branch added locally (will sync when online).');
    } else {
      setBranchSaveState('FAILED');
      setBranchSaveError(res.error || 'Failed to sync branch to database');
    }
  };

  const handleTogglePeriodLock = (period: AccountingPeriod) => {
    if (!canManageFiscal) return;
    const currentlyLocked = period.status === 'LOCKED' || period.status === 'CLOSED';
    const res = offlineStore.toggleAccountingPeriodLock(period.id, !currentlyLocked);
    if (res.success && res.period) {
      const nowLocked = res.period.status === 'LOCKED' || res.period.status === 'CLOSED';
      flashSuccess(
        nowLocked
          ? `Accounting period "${res.period.name}" locked — backdated journal postings blocked.`
          : `Accounting period "${res.period.name}" unlocked for entries.`
      );
    }
  };

  // ===========================================================================
  // SECTION 1: ORGANIZATION & GOVERNANCE SETTINGS
  // ===========================================================================
  const organizationCategories: SettingCategory[] = [
    {
      id: 'org_main',
      title: 'Organization & Tax',
      icon: Building,
      items: [
        { id: 'org_profile', name: 'Organization Profile & GSTIN', sectionTarget: 'ORG' },
        { id: 'org_features', name: 'Configure Features & Modules', targetView: 'CONFIGURE_FEATURES' },
        { id: 'org_locations', name: 'Branches & Terminals', sectionTarget: 'BRANCHES' },
        { id: 'org_fiscal', name: 'Fiscal Year & Period Locking', sectionTarget: 'FISCAL' },
        { id: 'org_manage_sub', name: 'Manage Subscription', targetView: 'SUBSCRIPTIONS' },
      ],
    },
    {
      id: 'users_roles',
      title: 'Users, Roles & Security',
      icon: Users,
      items: [
        { id: 'ur_role_navigation', name: 'Role & Navigation Management', specialAction: 'ROLE_NAVIGATION' },
        { id: 'ur_users', name: 'Staff Directory & Roles', targetView: 'STAFF' },
        { id: 'ur_change_password', name: 'Change Password & Security', specialAction: 'CHANGE_PASSWORD' },
      ],
    },
    {
      id: 'tasks_compliance',
      title: 'Tax & Statutory Compliance',
      icon: CheckSquare,
      items: [
        { id: 'tc_gst_reports', name: 'GST Filing Summary (GSTR-1 / 3B)', targetView: 'REPORT_GST' },
        { id: 'tc_audit', name: 'Financial Audit Trail', targetView: 'REPORT_AUDIT' },
        { id: 'tc_msme', name: 'MSME / Udyam Registration', specialAction: 'CONFIG_DRAWER' },
      ],
    },
    {
      id: 'setup_configs',
      title: 'Terminals, Print & Sync',
      icon: Sliders,
      items: [
        { id: 'sc_general', name: 'Thermal Printer & Receipt Templates', specialAction: 'HARDWARE_PRINTER' },
        { id: 'sc_sync', name: 'Cloud Sync & Outbox Diagnostics', targetView: 'SYNC' },
        { id: 'sc_payment_terms', name: 'Default Credit & Payment Terms', specialAction: 'CONFIG_DRAWER' },
        { id: 'sc_number_series', name: 'Voucher & Invoice Number Series', specialAction: 'CONFIG_DRAWER' },
      ],
    },
  ];

  // ===========================================================================
  // SECTION 2: ACCOUNTING & FINANCE MODULE SETTINGS
  // ===========================================================================
  const moduleCategories: SettingCategory[] = [
    {
      id: 'mod_accounting',
      title: 'General Ledger & Accounts',
      icon: BookOpen,
      items: [
        { id: 'ma_coa', name: 'Chart of Accounts', targetView: 'CHART_OF_ACCOUNTS' },
        { id: 'ma_journal', name: 'Manual Journal Vouchers', targetView: 'JOURNAL' },
        { id: 'ma_budgets', name: 'Budgets & Variance Tracking', targetView: 'BUDGETS' },
        { id: 'ma_bulk', name: 'Bulk Updates & Opening Balances', targetView: 'BULK_UPDATES' },
        { id: 'ma_tx', name: 'Unified Transactions Register', targetView: 'TRANSACTIONS' },
      ],
    },
    {
      id: 'mod_sales',
      title: 'Sales & Receivables',
      icon: ShoppingBag,
      items: [
        { id: 'ms_customers', name: 'Customers Ledger (AR)', targetView: 'CUSTOMERS' },
        { id: 'ms_quotes', name: 'Quotes & Estimates', targetView: 'QUOTES' },
        { id: 'ms_invoices', name: 'Tax Invoices', targetView: 'SALES' },
        { id: 'ms_payments_recv', name: 'Payments Received', targetView: 'PAYMENTS' },
        { id: 'ms_credit_notes', name: 'Credit Notes & Refunds', targetView: 'CREDIT_NOTES' },
        { id: 'ms_challans', name: 'Delivery Challans', targetView: 'CHALLANS' },
      ],
    },
    {
      id: 'mod_purchases',
      title: 'Purchases, Payables & Banking',
      icon: ShoppingCart,
      items: [
        { id: 'mp_suppliers', name: 'Suppliers Ledger (AP)', targetView: 'SUPPLIERS' },
        { id: 'mp_bills', name: 'Purchase Orders & Supplier Bills', targetView: 'PURCHASES' },
        { id: 'mp_debit', name: 'Debit Notes & Purchase Returns', targetView: 'DEBIT_NOTES' },
        { id: 'mp_expenses', name: 'Operating Expenses', targetView: 'EXPENSES' },
        { id: 'mp_banking', name: 'Banking, Cash & Reconciliation', targetView: 'BANKING' },
        { id: 'mp_products', name: 'Products & Inventory Master', targetView: 'PRODUCTS' },
      ],
    },
    {
      id: 'mod_reports',
      title: 'Financial Statements',
      icon: LayoutGrid,
      items: [
        { id: 'mr_pl', name: 'Profit & Loss Statement', targetView: 'REPORT_PL' },
        { id: 'mr_bs', name: 'Balance Sheet', targetView: 'REPORT_BS' },
        { id: 'mr_cf', name: 'Cash Flow Statement', targetView: 'REPORT_CF' },
        { id: 'mr_tb', name: 'Trial Balance', targetView: 'REPORT_TB' },
        { id: 'mr_gl', name: 'General Ledger Report', targetView: 'REPORT_GL' },
      ],
    },
  ];

  const canShowSettingItem = (item: SettingItem): boolean => {
    if (item.sectionTarget === 'ORG') return canManageOrg;
    if (item.sectionTarget === 'BRANCHES') return canManageBranches;
    if (item.sectionTarget === 'FISCAL') return canManageFiscal;
    if (item.specialAction === 'ROLE_NAVIGATION') return canManageRoleNav;
    if (item.specialAction === 'CHANGE_PASSWORD') return true;
    if (item.targetView) return canAccessView(activeUser.role, item.targetView);
    return canManageOrg;
  };

  const filterCategories = (categories: SettingCategory[]) => {
    const permitted = categories
      .map((category) => ({
        ...category,
        items: category.items.filter(canShowSettingItem),
      }))
      .filter((category) => category.items.length > 0);

    if (!searchQuery.trim()) return permitted;
    const query = searchQuery.toLowerCase().trim();
    return permitted
      .map((category) => {
        if (category.title.toLowerCase().includes(query)) return category;
        const matchingItems = category.items.filter((item) => item.name.toLowerCase().includes(query));
        return matchingItems.length > 0 ? { ...category, items: matchingItems } : null;
      })
      .filter(Boolean) as SettingCategory[];
  };

  const filteredOrgCategories = useMemo(
    () => filterCategories(organizationCategories),
    [searchQuery, activeUser.role]
  );
  const filteredModuleCategories = useMemo(
    () => filterCategories(moduleCategories),
    [searchQuery, activeUser.role]
  );
  const totalMatches = filteredOrgCategories.length + filteredModuleCategories.length;

  const handleItemClick = (item: SettingItem, categoryTitle: string) => {
    if (!canShowSettingItem(item)) return;
    if (item.sectionTarget) {
      setActiveSection(item.sectionTarget);
    } else if (item.specialAction === 'ROLE_NAVIGATION') {
      if (canManageRoleNav) setShowRoleNavModal(true);
    } else if (item.specialAction === 'CHANGE_PASSWORD') {
      setShowChangePasswordModal(true);
    } else if (item.targetView) {
      onNavigateToView(item.targetView);
    } else if (item.specialAction === 'HARDWARE_PRINTER') {
      setShowHardwareDrawer(true);
    } else {
      setActiveModalItem({ id: item.id, name: item.name, category: categoryTitle });
    }
  };

  const handleSaveModalSettings = (e: React.FormEvent) => {
    e.preventDefault();
    flashSuccess(`Configuration updated for ${activeModalItem?.name}`);
    setActiveModalItem(null);
  };

  return (
    <div className="space-y-5 max-w-7xl mx-auto">
      {/* Header */}
      <div className="bg-white p-5 rounded-lg border border-[#CBDAD4] shadow-2xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-[#0B1D17] tracking-tight">Settings &amp; Fiscal Governance</h1>
            <p className="text-xs text-[#5B726B] mt-0.5">
              Organization GST registration, branch terminals, fiscal year period locking, roles, and accounting preferences
            </p>
          </div>
          <div className="flex items-center gap-3">
            {activeSection === 'OVERVIEW' && (
              <div className="relative w-full sm:w-72">
                <Search className="w-4 h-4 text-[#5B726B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search finance settings..."
                  className="w-full pl-9 pr-8 py-1.5 text-xs bg-[#F4F8F6] hover:bg-white focus:bg-white border border-[#CBDAD4] focus:border-[#056958] rounded-md outline-none transition-colors text-[#0B1D17]"
                />
                {searchQuery && (
                  <Button
                    variant="icon"
                    size="icon-sm"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-1 top-1/2 -translate-y-1/2 !min-w-[24px] !min-h-[24px] !p-1"
                    aria-label="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </Button>
                )}
              </div>
            )}
            {canAccessView(activeUser.role, 'CONFIGURE_FEATURES') && (
              <Button
                variant="primary"
                size="sm"
                onClick={() => onNavigateToView('CONFIGURE_FEATURES')}
                leftIcon={<Sliders className="w-3.5 h-3.5" />}
                className="shrink-0"
              >
                <span className="hidden sm:inline">Configure Features</span>
                <span className="sm:hidden">Configure</span>
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={onClose}
              leftIcon={<X className="w-4 h-4" />}
              className="shrink-0"
            >
              <span className="hidden sm:inline">Close</span>
            </Button>
          </div>
        </div>

        {/* Section Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto border-t border-[#DCEAE4] pt-3">
          {[
            { id: 'OVERVIEW', label: 'All Settings', allowed: true },
            { id: 'ORG', label: 'Organization & Tax', allowed: canManageOrg },
            { id: 'BRANCHES', label: `Branches (${branches.length})`, allowed: canManageBranches },
            { id: 'FISCAL', label: 'Fiscal Year & Period Locks', allowed: canManageFiscal },
          ]
            .filter((tab) => tab.allowed)
            .map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveSection(tab.id as any)}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  activeSection === tab.id
                    ? 'bg-[#056958] text-white'
                    : 'text-[#5B726B] hover:bg-[#EDF4F1] hover:text-[#0B1D17]'
                }`}
              >
                {tab.label}
              </button>
            ))}
        </div>
      </div>

      {/* Feedback Toast */}
      {savedSuccessMsg && (
        <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{savedSuccessMsg}</span>
          </div>
          <Button
            variant="icon"
            size="icon-sm"
            onClick={() => setSavedSuccessMsg(null)}
            className="text-emerald-700"
            aria-label="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </Button>
        </div>
      )}

      {/* TAB: ORGANIZATION & GST TAX */}
      {activeSection === 'ORG' && canManageOrg && (
        <form onSubmit={handleSaveOrgSettings} className="bg-white rounded-lg border border-[#CBDAD4] p-5 space-y-4 text-xs">
          <div className="flex items-center justify-between border-b border-[#DCEAE4] pb-3">
            <div className="flex items-center gap-2">
              <Building className="w-4 h-4 text-[#056958]" />
              <h2 className="text-sm font-bold text-[#0B1D17]">Organization Profile &amp; GST Tax Configuration</h2>
            </div>
            <span className="font-mono text-[11px] text-[#5B726B]">Org ID: {org.id}</span>
          </div>

          {/* Centralized 500x500 PNG Brand Logo Manager */}
          <div className="p-4 rounded-xl bg-[#F4F8F6] border border-[#CBDAD4] space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <div className="w-16 h-16 rounded-xl bg-[#056958] border border-[#0F3D36] p-1.5 flex items-center justify-center shrink-0 shadow-xs">
                  <BrandLogo
                    src={logoPreviewUrl}
                    alt="Active Company Logo"
                    className="w-full h-full object-contain rounded-lg"
                  />
                </div>
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 font-bold text-[#0B1D17] text-xs">
                    <ImageIcon className="w-3.5 h-3.5 text-[#056958]" />
                    <span>Centralized Company Logo (500 × 500 PNG)</span>
                  </div>
                  <p className="text-[11px] text-[#5B726B] leading-snug max-w-md">
                    Applied across the header, login, favicon, and new quotations/invoices (stored separately from user profile avatars). Previously issued documents retain their original snapshot logo and identity.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0 flex-wrap">
                <label className={buttonVariants({ variant: 'primary', size: 'sm', className: 'cursor-pointer' })}>
                  <Upload className="w-3.5 h-3.5" />
                  <span>Upload 500×500 PNG</span>
                  <input
                    type="file"
                    accept="image/png,.png"
                    onChange={handleLogoFileSelected}
                    className="sr-only"
                    aria-label="Upload 500x500 PNG company logo"
                  />
                </label>

                {pendingLogoDataUrl && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={handleResetBrandLogo}
                    leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
                  >
                    Reset Default
                  </Button>
                )}
              </div>
            </div>

            {logoError && (
              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[11px] font-medium flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{logoError}</span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block font-bold text-[#0B1D17] mb-1">Registered Legal Name *</label>
              <input
                type="text"
                required
                value={legalName}
                onChange={(e) => setLegalName(e.target.value)}
                className="w-full px-3 py-2 border border-[#CBDAD4] rounded-md focus:border-[#056958] outline-none"
              />
            </div>
            <div>
              <label className="block font-bold text-[#0B1D17] mb-1">Trade / Brand Name *</label>
              <input
                type="text"
                required
                value={tradeName}
                onChange={(e) => setTradeName(e.target.value)}
                className="w-full px-3 py-2 border border-[#CBDAD4] rounded-md focus:border-[#056958] outline-none"
              />
            </div>
            <div>
              <label className="block font-bold text-[#0B1D17] mb-1">GSTIN (15-digit)</label>
              <input
                type="text"
                value={gstin}
                onChange={(e) => setGstin(e.target.value)}
                className="w-full px-3 py-2 border border-[#CBDAD4] rounded-md font-mono uppercase focus:border-[#056958] outline-none"
              />
            </div>
            <div>
              <label className="block font-bold text-[#0B1D17] mb-1">PAN Number</label>
              <input
                type="text"
                value={pan}
                onChange={(e) => setPan(e.target.value)}
                className="w-full px-3 py-2 border border-[#CBDAD4] rounded-md font-mono uppercase focus:border-[#056958] outline-none"
              />
            </div>
            <div>
              <label className="block font-bold text-[#0B1D17] mb-1">Home State (Place of Supply)</label>
              <input
                type="text"
                value={stateName}
                onChange={(e) => setStateName(e.target.value)}
                className="w-full px-3 py-2 border border-[#CBDAD4] rounded-md focus:border-[#056958] outline-none"
              />
            </div>
            <div>
              <label className="block font-bold text-[#0B1D17] mb-1">Registered Pincode (GST Code: {gstin.slice(0, 2) || '29'})</label>
              <input
                type="text"
                value={pincode}
                onChange={(e) => setPincode(e.target.value)}
                className="w-full px-3 py-2 border border-[#CBDAD4] rounded-md font-mono focus:border-[#056958] outline-none"
              />
            </div>
            <div>
              <label className="block font-bold text-[#0B1D17] mb-1">Finance Contact Email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3 py-2 border border-[#CBDAD4] rounded-md focus:border-[#056958] outline-none"
              />
            </div>
            <div>
              <label className="block font-bold text-[#0B1D17] mb-1">Primary Phone</label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full px-3 py-2 border border-[#CBDAD4] rounded-md font-mono focus:border-[#056958] outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block font-bold text-[#0B1D17] mb-1">Registered Office Address</label>
            <textarea
              rows={2}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full px-3 py-2 border border-[#CBDAD4] rounded-md focus:border-[#056958] outline-none"
            />
          </div>

          <div className="pt-3 border-t border-[#DCEAE4] flex items-center justify-between gap-3">
            <SaveStatusIndicator
              variant="inline"
              state={orgSaveState}
              error={orgSaveError}
              onRetry={() => void handleSaveOrgSettings()}
            />
            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={orgSaveState === 'SAVING'}
              leftIcon={<Save className="w-4 h-4" />}
            >
              {orgSaveState === 'SAVING' ? 'Saving...' : 'Save Organization & Tax Settings'}
            </Button>
          </div>
        </form>
      )}

      {/* TAB: BRANCHES & TERMINALS */}
      {activeSection === 'BRANCHES' && canManageBranches && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 text-xs">
          <div className="lg:col-span-2 bg-white rounded-lg border border-[#CBDAD4] p-5 space-y-3">
            <div className="flex items-center justify-between border-b border-[#DCEAE4] pb-3">
              <div className="flex items-center gap-2">
                <Building2 className="w-4 h-4 text-[#056958]" />
                <h2 className="text-sm font-bold text-[#0B1D17]">Configured Branches ({branches.length})</h2>
              </div>
            </div>
            <div className="space-y-2.5">
              {branches.map((b) => {
                const isActive = b.id === activeBranchId;
                return (
                  <div
                    key={b.id}
                    className={`p-3.5 rounded-lg border flex items-center justify-between gap-3 ${
                      isActive ? 'bg-[#7FE0C7]/20 border-[#056958]' : 'bg-[#F4F8F6] border-[#DCEAE4]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-[#0B1D17]">{b.name}</span>
                        <span className="font-mono text-[10px] px-1.5 py-0.5 bg-white border border-[#CBDAD4] rounded text-[#5B726B]">
                          {b.code}
                        </span>
                      </div>
                      <div className="text-[11px] text-[#5B726B] mt-1 flex items-center gap-1">
                        <MapPin className="w-3 h-3 shrink-0" />
                        <span>
                          {b.address}, {b.city}, {b.state}
                        </span>
                      </div>
                    </div>
                    <Button
                      variant={isActive ? 'primary' : 'secondary'}
                      size="xs"
                      onClick={() => {
                        offlineStore.setActiveBranch(b.id);
                        flashSuccess(`Switched active accounting branch to ${b.name}.`);
                      }}
                      className="shrink-0"
                    >
                      {isActive ? 'Active Branch' : 'Switch To'}
                    </Button>
                  </div>
                );
              })}
            </div>
          </div>

          <form onSubmit={handleAddBranch} className="bg-white rounded-lg border border-[#CBDAD4] p-5 space-y-3 h-fit">
            <div className="flex items-center gap-2 border-b border-[#DCEAE4] pb-3">
              <Plus className="w-4 h-4 text-[#056958]" />
              <h3 className="text-sm font-bold text-[#0B1D17]">Add New Branch</h3>
            </div>
            <div>
              <label className="block font-bold text-[#0B1D17] mb-1">Branch Name *</label>
              <input
                type="text"
                required
                placeholder="e.g. Whitefield Accounting Hub"
                value={newBranchName}
                onChange={(e) => setNewBranchName(e.target.value)}
                className="w-full px-3 py-2 border border-[#CBDAD4] rounded-md focus:border-[#056958] outline-none"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-bold text-[#0B1D17] mb-1">Branch Code *</label>
                <input
                  type="text"
                  required
                  placeholder="BLR-WFD"
                  value={newBranchCode}
                  onChange={(e) => setNewBranchCode(e.target.value)}
                  className="w-full px-3 py-2 border border-[#CBDAD4] rounded-md font-mono uppercase focus:border-[#056958] outline-none"
                />
              </div>
              <div>
                <label className="block font-bold text-[#0B1D17] mb-1">City</label>
                <input
                  type="text"
                  placeholder="Bengaluru"
                  value={newBranchCity}
                  onChange={(e) => setNewBranchCity(e.target.value)}
                  className="w-full px-3 py-2 border border-[#CBDAD4] rounded-md focus:border-[#056958] outline-none"
                />
              </div>
            </div>
            <div>
              <label className="block font-bold text-[#0B1D17] mb-1">Address</label>
              <input
                type="text"
                placeholder="Street & landmark"
                value={newBranchAddress}
                onChange={(e) => setNewBranchAddress(e.target.value)}
                className="w-full px-3 py-2 border border-[#CBDAD4] rounded-md focus:border-[#056958] outline-none"
              />
            </div>
            <div>
              <label className="block font-bold text-[#0B1D17] mb-1">Phone</label>
              <input
                type="text"
                placeholder="+91 80 ..."
                value={newBranchPhone}
                onChange={(e) => setNewBranchPhone(e.target.value)}
                className="w-full px-3 py-2 border border-[#CBDAD4] rounded-md font-mono focus:border-[#056958] outline-none"
              />
            </div>
            {branchError && (
              <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-md text-[11px] text-rose-700 font-medium">
                {branchError}
              </div>
            )}
            <div className="flex items-center justify-between gap-2 pt-1">
              <SaveStatusIndicator
                variant="inline"
                state={branchSaveState}
                error={branchSaveError}
                onRetry={() => void handleAddBranch()}
              />
              <Button type="submit" variant="primary" size="md" disabled={branchSaveState === 'SAVING'}>
                {branchSaveState === 'SAVING' ? 'Saving...' : 'Create Branch'}
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* TAB: FISCAL YEAR & ACCOUNTING PERIOD LOCKING */}
      {activeSection === 'FISCAL' && canManageFiscal && (
        <div className="bg-white rounded-lg border border-[#CBDAD4] p-5 space-y-4 text-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#DCEAE4] pb-3">
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4 text-[#056958]" />
              <div>
                <h2 className="text-sm font-bold text-[#0B1D17]">Fiscal Year &amp; Period Lock Controls</h2>
                <p className="text-[11px] text-[#5B726B]">
                  Locked periods strictly reject any new journal postings or reversals dated inside the closed window.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="font-semibold text-[#5B726B]">Active Fiscal Year:</span>
              <select
                value={fiscalYear}
                onChange={(e) => {
                  offlineStore.setFiscalYear(e.target.value);
                  flashSuccess(`Active fiscal year switched to FY ${e.target.value}.`);
                }}
                className="px-3 py-1.5 border border-[#CBDAD4] rounded-md font-bold text-[#056958] bg-white cursor-pointer"
              >
                <option value="2025–2026">FY 2025–2026</option>
                <option value="2026–2027">FY 2026–2027</option>
                <option value="2027–2028">FY 2027–2028</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F4F8F6] text-[#5B726B] border-b border-[#DCEAE4]">
                  <th className="py-2.5 px-3 font-semibold">Period</th>
                  <th className="py-2.5 px-3 font-semibold">Start Date</th>
                  <th className="py-2.5 px-3 font-semibold">End Date</th>
                  <th className="py-2.5 px-3 font-semibold text-center">Lock Status</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#DCEAE4]">
                {periods.map((period) => {
                  const isLocked = period.status === 'LOCKED' || period.status === 'CLOSED';
                  return (
                    <tr key={period.id} className="hover:bg-[#EDF4F1]">
                      <td className="py-2.5 px-3 font-semibold text-[#0B1D17]">{period.name}</td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-[#5B726B]">{period.startDate}</td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-[#5B726B]">{period.endDate}</td>
                      <td className="py-2.5 px-3 text-center">
                        {isLocked ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-bold">
                            <Lock className="w-3 h-3" /> {period.status}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                            <Unlock className="w-3 h-3" /> OPEN
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <Button
                          variant={isLocked ? 'secondary' : 'destructive'}
                          size="xs"
                          onClick={() => handleTogglePeriodLock(period)}
                        >
                          {isLocked ? 'Unlock Period' : 'Lock Period'}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB: OVERVIEW DIRECTORY */}
      {activeSection === 'OVERVIEW' && (
        <>
          {totalMatches === 0 && (
            <div className="bg-white p-12 rounded-lg border border-[#CBDAD4] text-center space-y-3">
              <Search className="w-8 h-8 text-[#5B726B] mx-auto opacity-50" />
              <h2 className="text-sm font-bold text-[#0B1D17]">No settings found matching "{searchQuery}"</h2>
              <Button variant="primary" size="sm" onClick={() => setSearchQuery('')}>
                Clear Search
              </Button>
            </div>
          )}

          {filteredOrgCategories.length > 0 && (
            <div className="space-y-3">
              <h2 className="text-xs font-bold text-[#5B726B] uppercase tracking-wider px-1">
                Organization &amp; Governance
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {filteredOrgCategories.map((category) => {
                  const IconComp = category.icon;
                  return (
                    <div
                      key={category.id}
                      className="bg-white rounded-lg border border-[#CBDAD4] hover:border-[#056958]/60 p-4 transition-all shadow-2xs"
                    >
                      <div className="flex items-center gap-2 pb-2.5 mb-2.5 border-b border-[#DCEAE4]">
                        <div className="p-1.5 rounded-md bg-[#7FE0C7]/25 text-[#056958] border border-[#7FE0C7]/60 shrink-0">
                          <IconComp className="w-4 h-4" />
                        </div>
                        <h3 className="font-bold text-sm text-[#0B1D17] tracking-tight">{category.title}</h3>
                      </div>
                      <ul className="space-y-1">
                        {category.items.map((item) => (
                          <li key={item.id}>
                            <button
                              onClick={() => handleItemClick(item, category.title)}
                              className="w-full text-left py-1 px-1.5 rounded text-xs text-[#3E564F] hover:text-[#056958] hover:bg-[#EDF4F1] font-medium flex items-center justify-between group transition-colors cursor-pointer"
                            >
                              <span className="truncate">{item.name}</span>
                              <ChevronRight className="w-3 h-3 text-[#5B726B] opacity-0 group-hover:opacity-100 shrink-0" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {filteredModuleCategories.length > 0 && (
            <div className="space-y-3 pt-1">
              <h2 className="text-xs font-bold text-[#5B726B] uppercase tracking-wider px-1">
                Finance &amp; Accounting Modules
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {filteredModuleCategories.map((category) => {
                  const IconComp = category.icon;
                  return (
                    <div
                      key={category.id}
                      className="bg-white rounded-lg border border-[#CBDAD4] hover:border-[#056958]/60 p-4 transition-all shadow-2xs"
                    >
                      <div className="flex items-center gap-2 pb-2.5 mb-2.5 border-b border-[#DCEAE4]">
                        <div className="p-1.5 rounded-md bg-[#7FE0C7]/25 text-[#056958] border border-[#7FE0C7]/60 shrink-0">
                          <IconComp className="w-4 h-4" />
                        </div>
                        <h3 className="font-bold text-sm text-[#0B1D17] tracking-tight">{category.title}</h3>
                      </div>
                      <ul className="space-y-1">
                        {category.items.map((item) => (
                          <li key={item.id}>
                            <button
                              onClick={() => handleItemClick(item, category.title)}
                              className="w-full text-left py-1 px-1.5 rounded text-xs text-[#3E564F] hover:text-[#056958] hover:bg-[#EDF4F1] font-medium flex items-center justify-between group transition-colors cursor-pointer"
                            >
                              <span className="truncate">{item.name}</span>
                              <ChevronRight className="w-3 h-3 text-[#5B726B] opacity-0 group-hover:opacity-100 shrink-0" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      {/* HARDWARE & THERMAL PRINTER SETTINGS MODAL */}
      {showHardwareDrawer && (
        <div className="fixed inset-0 bg-[#0F3D36]/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg shadow-2xl border border-[#CBDAD4] w-full max-w-3xl max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#DCEAE4] pb-3">
              <div className="flex items-center gap-2">
                <Printer className="w-5 h-5 text-[#056958]" />
                <h3 className="font-bold text-base text-[#0B1D17]">
                  Hardware, Peripherals &amp; Thermal Printer Configuration
                </h3>
              </div>
              <Button
                variant="icon"
                size="icon-sm"
                onClick={() => setShowHardwareDrawer(false)}
                aria-label="Close hardware settings"
              >
                <X className="w-5 h-5" />
              </Button>
            </div>
            <HardwareSettings />
          </div>
        </div>
      )}

      {/* EDITABLE CONFIGURATION MODAL */}
      {activeModalItem && (
        <div className="fixed inset-0 bg-[#0F3D36]/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg shadow-2xl border border-[#CBDAD4] w-full max-w-lg p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#DCEAE4] pb-3">
              <div>
                <span className="text-[10px] font-bold text-[#056958] uppercase tracking-wider">
                  {activeModalItem.category}
                </span>
                <h3 className="font-bold text-base text-[#0B1D17]">{activeModalItem.name}</h3>
              </div>
              <Button
                variant="icon"
                size="icon-sm"
                onClick={() => setActiveModalItem(null)}
                aria-label="Close settings modal"
              >
                <X className="w-5 h-5" />
              </Button>
            </div>

            <form onSubmit={handleSaveModalSettings} className="space-y-4 text-xs">
              {activeModalItem.id === 'tc_msme' ? (
                <div>
                  <label className="font-bold text-[#0B1D17] block mb-1">Udyam Registration Number</label>
                  <input
                    type="text"
                    value={msmeUdyam}
                    onChange={(e) => setMsmeUdyam(e.target.value)}
                    className="w-full px-3 py-1.5 font-mono border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                  />
                </div>
              ) : activeModalItem.id === 'sc_payment_terms' ? (
                <div>
                  <label className="font-bold text-[#0B1D17] block mb-1">Default Credit Period (Days)</label>
                  <input
                    type="number"
                    value={paymentTermsDays}
                    onChange={(e) => setPaymentTermsDays(e.target.value)}
                    className="w-full px-3 py-1.5 font-mono border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                  />
                </div>
              ) : (
                <div>
                  <label className="font-bold text-[#0B1D17] block mb-1">Tax Invoice Prefix Series</label>
                  <input
                    type="text"
                    value={invoicePrefix}
                    onChange={(e) => setInvoicePrefix(e.target.value)}
                    className="w-full px-3 py-1.5 font-mono border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                  />
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-[#DCEAE4]">
                <Button variant="ghost" size="sm" onClick={() => setActiveModalItem(null)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm" leftIcon={<Save className="w-3.5 h-3.5" />}>
                  Save Settings
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {canManageRoleNav && (
        <RoleNavigationManagementModal
          isOpen={showRoleNavModal}
          onClose={() => setShowRoleNavModal(false)}
        />
      )}

      <ChangePasswordModal
        isOpen={showChangePasswordModal}
        onClose={() => setShowChangePasswordModal(false)}
      />
    </div>
  );
};
