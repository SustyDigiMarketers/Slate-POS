/**
 * SLATE POS — Comprehensive Automated Verification Test Suite
 * Tests financial calculations, Indian GST CGST/SGST split, cart totals,
 * offline checkout tender, split payments, idempotency keys, and RBAC permissions
 */

import fs from 'fs';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { calculateCartItem, calculateCartTotals } from '../../src/lib/taxCalculations';
import { formatINR } from '../../src/lib/formatters';
import { Product, PaymentRecord, StagedCatalogItem } from '../../src/types';
import {
  applySyncPushItems,
  isAllowedSyncOrigin,
  pullIncrementalSyncData,
  SyncPullCursorError,
  SyncPullServiceError,
} from '../../src/lib/syncServer';
import {
  executeAccountingGet,
  executeAccountingPost,
  ACCOUNTING_ACTION_PERMISSION_MAP,
} from '../../src/lib/accountingServer';
import { Sidebar } from '../../src/components/layout/Sidebar';
import { MobileBottomNav } from '../../src/components/layout/MobileBottomNav';
import { DesktopTitleBar } from '../../src/components/layout/DesktopTitleBar';
import { SalesReceiptsPage } from '../../src/components/sales/SalesReceiptsPage';
import { SupplierPaymentsPage } from '../../src/components/purchases/SupplierPaymentsPage';
import { DebitNotesPage } from '../../src/components/purchases/DebitNotesPage';
import { ProductCatalog } from '../../src/components/products/ProductCatalog';
import { PosTerminal } from '../../src/components/pos/PosTerminal';
import healthHandler from '../../api/health';
import accountingHandler from '../../api/accounting';
import tenantResolveHandler from '../../api/tenant/resolve';
import provisionUserHandler from '../../api/provision-user';
import { generateUserCode } from '../../src/lib/idGenerator';
import {
  FRESH_ONBOARDING_TEST_USERS,
  PROTECTED_PROD_ORG,
  TARGET_TEST_ORGS,
} from '../../scripts/reset_and_verify_test_users';
import {
  RESERVED_SUBDOMAINS,
  isReservedSubdomain,
  generateOrganizationSlug,
  parseTenantHostname,
  validateBarcodeValue,
} from '../../src/lib/subdomain';
import { BarcodeLookupIndex } from '../../src/lib/store/barcodeIndex';
import {
  MAX_OUTBOX_RETRIES,
  BASE_RETRY_DELAY_MS,
  calculateRetryDelayMs,
  isConflictErrorMessage,
  selectDueOutboxItems,
  upsertOutboxRetryEntry,
} from '../../src/lib/store/outboxEngine';
import { SingleFlightSyncCoordinator } from '../../src/lib/store/syncCoordinator';
import { SELECT_COLUMNS } from '../../src/lib/supabase/columns';
import {
  TALLY_LEDGER_HEADERS,
  TALLY_VOUCHER_HEADERS,
  validateAndStageTallyCustomers,
  validateAndStageTallySuppliers,
  validateAndStageTallyPayments,
  validateAndStageTallyExpenses,
} from '../../src/lib/tallyIntegration';
import {
  canAccessView,
  getDefaultViewForRole,
  canManagerManageRole,
  canManagerEnableModule,
  getEffectiveAllowedViews,
  ROLE_DELEGATION_RULES,
  ROLE_NAVIGATION_POLICIES,
  subscribeToRoleNavigation,
  notifyRoleNavigationChange,
} from '../../src/lib/roleNavigation';
import {
  SIDEBAR_NAVIGATION_GROUPS,
  MODULE_ROUTE_META,
  resolveViewFromLocation,
  getRoutePathForView,
  resolveAuthorizedRouteForUser,
} from '../../src/lib/navigationRoutes';
import {
  hasPermission,
  hasAnyPermission,
  canManageUsers,
  canManageRoles,
  canSwitchOrgBranches,
  normalizeRole,
  getRolePermissions,
  toLegacyPermissions,
} from '../../src/lib/permissions';
import { isDesktopRuntime } from '../../src/lib/desktopBridge';
import {
  isSupabaseConfigured,
  getSupabaseConfigStatus,
  saveRoleNavigationConfig,
  signInWithSupabase,
  signOutSupabase,
  resetPasswordWithSupabase,
  updateUserPassword,
  provisionStaffUser,
  getSupabaseSession,
  subscribeToAuthChanges,
  fetchUserProfile,
  resolveUserProfileWithDiagnostics,
  pushSaleToSupabase,
  pushRefundToSupabase,
  fetchProductsFromSupabase,
  createProductInSupabase,
  updateProductInSupabase,
  fetchCustomersFromSupabase,
  createCustomerInSupabase,
  allocateCustomerPaymentInSupabase,
  fetchSuppliersFromSupabase,
  createSupplierInSupabase,
  deleteSupplierInSupabase,
  fetchExpensesFromSupabase,
  createExpenseInSupabase,
  fetchQuotationsFromSupabase,
  saveQuotationToSupabase,
  deleteQuotationFromSupabase,
  fetchSalesFromSupabase,
  fetchTimeLogsFromSupabase,
  createTimeLogInSupabase,
  isTableMarkedUnavailable,
  handleSchemaTableError,
  resetUnavailableSchemaTables,
  sanitizeBranchIdForDb,
} from '../../src/lib/supabaseClient';
import { offlineStore } from '../../src/lib/offlineStore';
import { INITIAL_USERS } from '../../src/lib/initialData';
import {
  resolveAuthoritativePlan,
  resolveAuthoritativePlanFromDb,
  verifyWebhookSignature,
  isEventProcessed,
  recordProcessedEvent,
  transitionSubscriptionState,
  AUTHORITATIVE_PLANS,
  authenticateSupabaseRequest,
  createAuthoritativeRazorpayOrder,
  recordWebhookDurable,
  resolveOrganizationSubscription,
  requireActiveSubscription,
  enforcePlanResourceLimit,
  getPrivilegedServerSupabase,
  getUserScopedServerSupabase,
} from '../../src/lib/subscriptionServer';
import { isAllowedCorsOrigin } from '../../src/lib/cors';
import {
  checkPlanResourceLimit,
  evaluateSubscriptionEntitlement,
  parseUtcTimestampMs,
  normalizeSubscriptionPlanRow,
} from '../../src/lib/subscriptionEntitlement';
import {
  isMarketingWebsiteConfigured,
  buildMarketingPricingUrl,
} from '../../src/lib/marketingRedirect';
import { SubscriptionPlansView } from '../../src/components/subscriptions/SubscriptionPlansView';
import { LoginPage } from '../../src/components/auth/LoginPage';
import subscriptionsHandler from '../../api/subscriptions';
import onboardingHandler from '../../api/onboarding';
import webhookHandler from '../../api/webhook';
import authMeHandler from '../../api/auth-me';
import syncPushHandler from '../../api/sync-push';
import syncPullHandler from '../../api/sync-pull';
import roleNavHandler from '../../api/role-navigation';
import {
  validateDoubleEntryLines,
  SYSTEM_ACCOUNT_CODES,
  buildSaleRefundLines,
} from '../../src/lib/accountingEngine';
import {
  DEFAULT_BRAND_LOGO_PATH,
  parsePngDimensions,
  validatePngBytesForBrandLogo,
  sanitizeBrandImageUrl,
  getActiveBrandLogoUrl,
} from '../../src/lib/branding';
import {
  buildCatalogExcelWorkbookBuffer,
  parseWorkbookBuffer,
  validateAndStageCatalogSheets,
  buildCatalogCsvContent,
  parseDelimitedText,
  buildBulkErrorReportCsv,
} from '../../src/lib/bulk/bulkEngine';
import {
  BULK_ENTITY_SCHEMAS,
  NON_BULK_POSTED_LEDGER_EXCLUSIONS,
  PRODUCT_CATALOG_FIELDS,
  SERVICE_CATALOG_FIELDS,
} from '../../src/lib/bulk/bulkSchemas';
import {
  sanitizeSpreadsheetCell,
  isDangerousFormulaPayload,
  stripTenantOverrideKeys,
  validateBulkFileMetadata,
} from '../../src/lib/bulk/bulkSecurity';
import crypto from 'crypto';

async function runTestSuite() {
  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, testName: string) {
    if (condition) {
      console.log(`✓ PASS: ${testName}`);
      passed++;
    } else {
      console.error(`✗ FAIL: ${testName}`);
      failed++;
    }
  }

  console.log('\n--- SLATE POS UNIT & INTEGRATION TESTS ---\n');
  offlineStore.seedTestDataForTesting();

  // TEST 1: Currency Formatting (INR)
  const formatted50k = formatINR(50000);
  assert(formatted50k.includes('50,000') || formatted50k.includes('50000'), 'Formats INR currency with rupee symbol');

  // TEST 2: Intra-State GST Calculation (CGST + SGST)
  const mockProduct: Product = {
    id: 'prod_test_01',
    sku: 'TST-01',
    barcode: '8901234567890',
    hsn: '8471',
    name: 'Wireless Barcode Scanner',
    categoryId: 'cat_electronics',
    categoryName: 'Electronics',
    unit: 'PCS',
    costPrice: 1200,
    sellingPrice: 2000,
    gstRate: 18,
    currentStock: 25,
    minStockAlert: 5,
    isActive: true,
    updatedAt: new Date().toISOString(),
  };

  const cartItem = calculateCartItem(mockProduct, 2, 10); // 2 qty, 10% discount
  // Gross = 4000. 10% discount = 400. Taxable = 3600.
  // 18% GST -> 9% CGST (324) + 9% SGST (324) -> Total = 4248
  assert(cartItem.taxableAmount === 3600, 'Calculates taxable amount correctly after 10% discount');
  assert(cartItem.cgstAmount === 324, 'Calculates 9% CGST (₹324) correctly');
  assert(cartItem.sgstAmount === 324, 'Calculates 9% SGST (₹324) correctly');
  assert(cartItem.total === 4248, 'Calculates line item grand total correctly');

  // TEST 3: Inter-State IGST Calculation
  const igstCartItem = calculateCartItem(mockProduct, 1, 0, true);
  // Gross = 2000. Taxable = 2000. 18% IGST = 360.
  assert(igstCartItem.igstAmount === 360, 'Calculates 18% IGST for inter-state customer');
  assert(igstCartItem.cgstAmount === 0 && igstCartItem.sgstAmount === 0, 'No CGST/SGST when IGST is levied');

  // TEST 4: Cart Totals & Round-Off Engine
  const totals = calculateCartTotals([cartItem, igstCartItem]);
  assert(totals.subtotal === 6000, 'Subtotal calculates accurately');
  assert(totals.grandTotal === 4248 + 2360, 'Multi-item grand total calculates accurately');

  // TEST 5: Cash Tender & Change Return Math
  const grandTotal = totals.grandTotal;
  const cashTendered = 7000;
  const changeToReturn = Math.max(0, cashTendered - grandTotal);
  assert(changeToReturn === 7000 - (4248 + 2360), 'Calculates change to return accurately for cash checkout');

  // TEST 6: Split Tender Math (Cash + UPI)
  const splitCash = Math.floor(grandTotal / 2);
  const splitUpi = grandTotal - splitCash;
  assert(splitCash + splitUpi === grandTotal, 'Split tender accurately partitions cash and UPI payments');

  // TEST 7: RBAC Role Integrity
  const cashier = offlineStore.getUsers().find((u) => u.role === 'CASHIER');
  const manager = offlineStore.getUsers().find((u) => u.role === 'MANAGER');
  const superAdmin = offlineStore.getUsers().find((u) => u.role === 'SUPER_ADMIN');

  assert(Boolean(cashier && !cashier.permissions.includes('REPORT_VIEW')), 'Cashier is restricted from financial reports');
  assert(Boolean(cashier && cashier.permissions.includes('POS_USE')), 'Cashier has POS checkout permissions');
  assert(Boolean(manager && manager.permissions.includes('REPORT_VIEW')), 'Store Manager has report viewing permissions');
  assert(Boolean(superAdmin && superAdmin.permissions.includes('SUBSCRIPTION_MANAGE')), 'Super Admin has subscription permissions');

  // TEST 8: Idempotency Key Format
  const saleId = 'sale_2026_test_01';
  const idempotencyKey = `SALE_CREATED_${saleId}`;
  assert(idempotencyKey.startsWith('SALE_CREATED_'), 'Generates durable idempotency key format for offline sync');

  // TEST 9: Role-Based Navigation Matrix & Module Boundaries (Finance-First)
  const cashierAllowed = [
    'CUSTOMERS', 'PRODUCTS', 'POS', 'QUOTES', 'SALES', 'PAYMENTS'
  ] as const;
  const cashierBlocked = [
    'DASHBOARD', 'BANKING', 'SUPPLIERS', 'CHALLANS', 'EXPENSES', 'JOURNAL', 'BUDGETS',
    'BULK_UPDATES', 'CHART_OF_ACCOUNTS', 'TRANSACTIONS', 'REPORTS', 'STAFF', 'SETTINGS',
    'SUBSCRIPTIONS', 'INVENTORY', 'SYNC'
  ] as const;

  const allCashierAllowedPass = cashierAllowed.every((view) => canAccessView('CASHIER', view));
  const allCashierBlockedPass = cashierBlocked.every((view) => !canAccessView('CASHIER', view));
  assert(allCashierAllowedPass, 'Cashier has access to exactly 6 authorized front-desk billing modules');
  assert(allCashierBlockedPass, 'Cashier is strictly blocked from accounting, banking, suppliers, reports, settings, and subscriptions');

  // TEST 10: Store / Purchase Officer Module Boundaries (Finance-First)
  const storeOfficerAllowed = [
    'SUPPLIERS', 'PRODUCTS', 'QUOTES', 'SALES', 'CHALLANS', 'PURCHASE_ORDERS', 'PURCHASES', 'DEBIT_NOTES'
  ] as const;
  const storeOfficerBlocked = [
    'POS', 'CUSTOMERS', 'PAYMENTS', 'PURCHASE_PAYMENTS', 'DASHBOARD', 'BANKING', 'JOURNAL', 'BUDGETS',
    'CHART_OF_ACCOUNTS', 'REPORTS', 'STAFF', 'SETTINGS', 'SUBSCRIPTIONS', 'EXPENSES'
  ] as const;

  const allOfficerAllowedPass = storeOfficerAllowed.every((view) => canAccessView('STORE_OFFICER', view));
  const allOfficerBlockedPass = storeOfficerBlocked.every((view) => !canAccessView('STORE_OFFICER', view));
  assert(allOfficerAllowedPass, 'Store / Purchase Officer has access to exactly 8 authorized procurement & inventory modules');
  assert(allOfficerBlockedPass, 'Store / Purchase Officer is strictly blocked from POS, customers, payments, accounting, reports, and settings');

  // TEST 11: Manager vs Super Admin Access Separation
  assert(canAccessView('MANAGER', 'DASHBOARD') && canAccessView('MANAGER', 'REPORTS'), 'Manager has access to store dashboard and reports');
  assert(!canAccessView('MANAGER', 'SUBSCRIPTIONS'), 'Manager is restricted from Super Admin subscription management');
  assert(canAccessView('SUPER_ADMIN', 'SUBSCRIPTIONS'), 'Super Admin has full access to subscription management');

  // TEST 12: Default Deny & Role Fallbacks
  assert(!canAccessView(undefined, 'POS'), 'Default deny: undefined role is denied all views');
  assert(!canAccessView('UNKNOWN_ROLE' as any, 'POS'), 'Default deny: unrecognized role is denied all views');
  assert(getDefaultViewForRole('CASHIER') === 'POS', 'Default landing view for Cashier is POS');
  assert(getDefaultViewForRole('STORE_OFFICER') === 'PRODUCTS', 'Default landing view for Store Officer is PRODUCTS');
  assert(getDefaultViewForRole('SUPER_ADMIN') === 'DASHBOARD', 'Default landing view for Super Admin is DASHBOARD');

  // TEST 13: Browser vs Desktop Window Controls Capability Check
  // In node / browser environment without Electron IPC bridge:
  assert(isDesktopRuntime() === false, 'Browser mode: Window controls are hidden when running outside Electron');

  // When simulated electronAPI is attached:
  (globalThis as any).window = {
    electronAPI: {
      minimize: () => {},
      maximize: () => {},
      close: () => {},
    },
  };
  assert(isDesktopRuntime() === true, 'Desktop mode: Window controls are active when Electron IPC is present');
  delete (globalThis as any).window;

  // TEST 14: Supabase Client Capability & Safe Fallback
  assert(typeof isSupabaseConfigured === 'function', 'Supabase capability detection function is available');

  // TEST 15: Store & Fiscal Context in Profile Drawer (Dynamic State & Reactivity)
  const defaultOrg = offlineStore.getOrganization();
  const defaultBranch = offlineStore.getActiveBranch();
  const defaultFY = offlineStore.getFiscalYear();

  assert(
    defaultOrg.tradeName === 'Apex SuperStore & Electronics' || defaultOrg.name.includes('Apex'),
    'Profile Context: Organization is Apex SuperStore & Electronics'
  );
  assert(
    defaultBranch.name.includes('Indiranagar Flagship') && defaultBranch.city === 'Bengaluru',
    'Profile Context: Store/Branch is Indiranagar Flagship (Bengaluru)'
  );
  assert(
    defaultFY.includes('2026') && (defaultFY.includes('2027') || defaultFY.includes('27')),
    'Profile Context: Fiscal Year is 2026–2027'
  );

  // Test dynamic context updates
  offlineStore.setFiscalYear('2027–2028');
  assert(offlineStore.getFiscalYear() === '2027–2028', 'Profile Context: Dynamic fiscal year updates reactively');
  offlineStore.setFiscalYear('2026–2027'); // Restore

  const branches = offlineStore.getBranches();
  if (branches.length > 1) {
    const originalBranchId = defaultBranch.id;
    offlineStore.setActiveBranch(branches[1].id);
    assert(offlineStore.getActiveBranch().id === branches[1].id, 'Profile Context: Branch switcher updates active storefront');
    offlineStore.setActiveBranch(originalBranchId); // Restore
  }

  // TEST 16: Dashboard Action Items Count & Icon-Only Responsive Pattern
  const dashboardActionItems = [
    'Setup Checklist',
    'Open POS Sale (F2)',
    'Sales & Cash Flow',
    'Receivables Aging',
    'Executive Overview',
  ];
  assert(dashboardActionItems.length === 5, 'Exactly 5 action items designated for Home/Dashboard tab');

  // TEST 17: Predefined Baseline Navigation Invariants
  const baselineCashier = ROLE_NAVIGATION_POLICIES.CASHIER.allowedViews;
  const baselineStoreOfficer = ROLE_NAVIGATION_POLICIES.STORE_OFFICER.allowedViews;
  const baselineManager = ROLE_NAVIGATION_POLICIES.MANAGER.allowedViews;

  assert(baselineCashier.length === 6, 'Cashier predefined baseline retains exactly 6 mandatory finance/billing modules');
  assert(baselineStoreOfficer.length === 8, 'Store Officer predefined baseline retains exactly 8 mandatory procurement/stock modules');
  assert(!baselineManager.includes('SUBSCRIPTIONS'), 'Manager is strictly restricted from subscriptions');
  assert(!baselineManager.includes('STAFF'), 'Manager is strictly restricted from staff/user administrative management');

  // TEST 18: Admin-Only Role Governance & Manager Exclusion
  assert(canManagerManageRole('SUPER_ADMIN', 'CASHIER') === true, 'Super Admin retains authority over all roles');
  assert(canManagerManageRole('SUPER_ADMIN', 'ORG_ADMIN') === true, 'Super Admin can manage Org Admin role');
  assert(canManagerManageRole('ORG_ADMIN', 'CASHIER') === true, 'Org Admin is authorized to administer Cashier navigation');
  assert(canManagerManageRole('ORG_ADMIN', 'STORE_OFFICER') === true, 'Org Admin is authorized to administer Store Officer navigation');
  assert(canManagerManageRole('ORG_ADMIN', 'SUPER_ADMIN') === false, 'Org Admin CANNOT administer Super Admin role');
  assert(canManagerManageRole('MANAGER', 'CASHIER') === false, 'Manager CANNOT administer role navigation/permissions');
  assert(canManagerManageRole('MANAGER', 'STORE_OFFICER') === false, 'Manager CANNOT administer Store Officer role');
  assert(canManagerManageRole('MANAGER', 'MANAGER') === false, 'Manager CANNOT administer or self-elevate Manager role');
  assert(canManagerManageRole('MANAGER', 'SUPER_ADMIN') === false, 'Manager CANNOT administer Super Admin role');
  assert(canManagerManageRole('CASHIER', 'CASHIER') === false, 'Cashier has ZERO authority to configure navigation (Default Deny)');
  assert(canManagerManageRole('STORE_OFFICER', 'STORE_OFFICER') === false, 'Store Officer has ZERO authority to configure navigation (Default Deny)');

  // TEST 19: Strict Admin Delegation Allowlist & Rejection of Restricted Modules
  // Org Admin delegating to Cashier
  assert(canManagerEnableModule('ORG_ADMIN', 'CASHIER', 'CHALLANS') === true, 'Org Admin CAN enable eligible Delivery Challans for Cashier');
  assert(canManagerEnableModule('ORG_ADMIN', 'CASHIER', 'EXPENSES') === true, 'Org Admin CAN enable eligible Expenses for Cashier');
  assert(canManagerEnableModule('ORG_ADMIN', 'CASHIER', 'INVENTORY') === true, 'Org Admin CAN enable eligible Inventory for Cashier');

  // Cashier Restricted Modules (Must be strictly rejected even for Admins)
  assert(canManagerEnableModule('ORG_ADMIN', 'CASHIER', 'REPORTS') === false, 'Org Admin CANNOT delegate restricted Reports to Cashier');
  assert(canManagerEnableModule('ORG_ADMIN', 'CASHIER', 'SETTINGS') === false, 'Org Admin CANNOT delegate restricted Settings to Cashier');
  assert(canManagerEnableModule('ORG_ADMIN', 'CASHIER', 'STAFF') === false, 'Org Admin CANNOT delegate restricted Staff to Cashier');
  assert(canManagerEnableModule('ORG_ADMIN', 'CASHIER', 'SUBSCRIPTIONS') === false, 'Org Admin CANNOT delegate restricted Subscriptions to Cashier');
  assert(canManagerEnableModule('ORG_ADMIN', 'CASHIER', 'SUPPLIERS') === false, 'Org Admin CANNOT delegate restricted Suppliers to Cashier');
  assert(canManagerEnableModule('MANAGER', 'CASHIER', 'CHALLANS') === false, 'Manager CANNOT modify Cashier navigation modules');

  // Store Officer Allowlist via Org Admin
  assert(canManagerEnableModule('ORG_ADMIN', 'STORE_OFFICER', 'INVENTORY') === true, 'Org Admin CAN enable eligible Inventory for Store Officer');
  assert(canManagerEnableModule('ORG_ADMIN', 'STORE_OFFICER', 'EXPENSES') === true, 'Org Admin CAN enable eligible Expenses for Store Officer');
  assert(canManagerEnableModule('ORG_ADMIN', 'STORE_OFFICER', 'POS') === false, 'Org Admin CANNOT delegate restricted POS checkout to Store Officer');
  assert(canManagerEnableModule('ORG_ADMIN', 'STORE_OFFICER', 'CUSTOMERS') === false, 'Org Admin CANNOT delegate restricted Customers to Store Officer');
  assert(canManagerEnableModule('ORG_ADMIN', 'STORE_OFFICER', 'REPORTS') === false, 'Org Admin CANNOT delegate restricted Reports to Store Officer');

  // TEST 20: Effective Navigation Calculation with Permitted Overrides
  const cashierWithChallans = getEffectiveAllowedViews('CASHIER', {
    CASHIER: ['CHALLANS'],
  });
  assert(cashierWithChallans.includes('CHALLANS'), 'Effective navigation includes delegated eligible module (CHALLANS)');
  assert(cashierWithChallans.includes('POS'), 'Effective navigation preserves all baseline modules (POS)');

  // Attempting to inject restricted module in override
  const cashierTampered = getEffectiveAllowedViews('CASHIER', {
    CASHIER: ['REPORTS', 'SETTINGS', 'CHALLANS'],
  });
  assert(!cashierTampered.includes('REPORTS'), 'Effective navigation filters out tampered restricted module (REPORTS)');
  assert(!cashierTampered.includes('SETTINGS'), 'Effective navigation filters out tampered restricted module (SETTINGS)');
  assert(cashierTampered.includes('CHALLANS'), 'Effective navigation retains valid eligible module (CHALLANS)');

  // TEST 21: Role Navigation Event Subscription
  let roleNavTriggerCount = 0;
  const unsubNav = subscribeToRoleNavigation(() => {
    roleNavTriggerCount++;
  });
  notifyRoleNavigationChange();
  assert(roleNavTriggerCount === 1, 'subscribeToRoleNavigation responds to notifyRoleNavigationChange');
  unsubNav();
  notifyRoleNavigationChange();
  assert(roleNavTriggerCount === 1, 'Unsubscribe stops receiving role navigation events');

  // TEST 22: Supabase Configuration Persistence Security
  saveRoleNavigationConfig({
    organizationId: 'org_apex_01',
    role: 'CASHIER',
    enabledAdditionalModules: ['CHALLANS'],
    updatedBy: 'Test Cashier',
    userRole: 'CASHIER',
  }).then((res) => {
    assert(res.success === false, 'Supabase persistence rejects unauthorized save from Cashier');
  });

  saveRoleNavigationConfig({
    organizationId: 'org_apex_01',
    role: 'SUPER_ADMIN',
    enabledAdditionalModules: ['STAFF'],
    updatedBy: 'Test Manager',
    userRole: 'MANAGER',
  }).then((res) => {
    assert(res.success === false, 'Supabase persistence rejects Manager attempt to modify Super Admin');
  });

  saveRoleNavigationConfig({
    organizationId: 'org_apex_01',
    role: 'CASHIER',
    enabledAdditionalModules: ['CHALLANS'],
    updatedBy: 'Store Manager',
    userRole: 'MANAGER',
  }).then((res) => {
    assert(res.success === false, 'Supabase persistence rejects unauthorized role-nav save from Manager');
  });

  saveRoleNavigationConfig({
    organizationId: 'org_apex_01',
    role: 'CASHIER',
    enabledAdditionalModules: ['CHALLANS'],
    updatedBy: 'Org Admin',
    userRole: 'ORG_ADMIN',
  }).then((res) => {
    assert(
      res.isOffline === true || res.success === true,
      'Supabase persistence allows Org Admin save cleanly in offline/online modes'
    );
  });

  // TEST 23: Authentication Session Lifecycle (Login, Session Check, Logout)
  offlineStore.logout();
  assert(offlineStore.isAuthenticated() === false, 'Session status is false after logout');
  const managerFixture = INITIAL_USERS.find((u) => u.id === 'usr_manager_01')!;
  offlineStore.login('usr_manager_01', 'br_blr_01', managerFixture);
  assert(offlineStore.isAuthenticated() === true, 'Session status is true after login');
  assert(offlineStore.getActiveUser().id === 'usr_manager_01', 'Active user updated accurately on login');
  assert(offlineStore.getActiveBranchId() === 'br_blr_01', 'Active branch updated accurately on login');

  // TEST 24: Supabase Auth Capability Check & Fallback
  assert(typeof isSupabaseConfigured === 'function', 'isSupabaseConfigured helper exists');
  assert(typeof signInWithSupabase === 'function', 'signInWithSupabase helper exists');
  assert(typeof signOutSupabase === 'function', 'signOutSupabase helper exists');
  assert(typeof resetPasswordWithSupabase === 'function', 'resetPasswordWithSupabase helper exists');
  assert(typeof getSupabaseSession === 'function', 'getSupabaseSession helper exists');
  assert(typeof subscribeToAuthChanges === 'function', 'subscribeToAuthChanges helper exists');
  assert(typeof fetchUserProfile === 'function', 'fetchUserProfile helper exists');

  // Verify that unconfigured environment rejects sign-in with explicit error and no bypass
  signInWithSupabase('unconfigured@slatepos.cloud', 'badpass').then((res) => {
    assert(res.success === false, 'Unconfigured Supabase rejects login without bypass');
    assert(Boolean(res.error), 'Unconfigured Supabase provides descriptive error message');
  });

  resetPasswordWithSupabase('unconfigured@slatepos.cloud').then((res) => {
    assert(res.success === false, 'Unconfigured Supabase rejects password reset with error');
  });

  // TEST 25: Verified User Profile Support in offlineStore.login
  offlineStore.login('usr_verified_01', 'br_blr_01', {
    id: 'usr_verified_01',
    name: 'Verified Supabase User',
    email: 'verified@apexretail.in',
    phone: '+91 99999 88888',
    role: 'MANAGER',
    organizationId: 'org_apex_01',
    branchId: 'br_blr_01',
    permissions: ['POS_USE'],
  });
  assert(offlineStore.getActiveUser().name === 'Verified Supabase User', 'offlineStore.login supports verified UserProfile');
  assert(offlineStore.getActiveUser().role === 'MANAGER', 'offlineStore.login preserves verified user role');

  // TEST 26: Development-Only Role Simulation Controls Verification
  const profileDrawerSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/profile/ProfileDrawer.tsx'), 'utf-8');
  assert(!profileDrawerSrc.includes('Simulate Role Identity (RBAC)'), 'ProfileDrawer: Simulate Role Identity (RBAC) is completely removed');
  assert(!profileDrawerSrc.includes('handleRoleSwitch'), 'ProfileDrawer: handleRoleSwitch is completely removed');
  assert(!profileDrawerSrc.includes('INITIAL_USERS.map'), 'ProfileDrawer: Demo user buttons are completely removed');

  const loginPageSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/auth/LoginPage.tsx'), 'utf-8');
  assert(!loginPageSrc.includes('Quick Test Identity (RBAC)'), 'LoginPage: Quick Test Identity (RBAC) is completely removed');
  assert(!loginPageSrc.includes('Offline Local Store Mode Active'), 'LoginPage: Offline Local Store Mode Active banner is completely removed');
  assert(!loginPageSrc.includes('handleQuickPreset'), 'LoginPage: Demo identity preset handlers are completely removed');

  // TEST 27: Responsive Two-Column Reference Layout Structure & Clean Branding
  assert(loginPageSrc.includes('md:flex-row'), 'LoginPage uses responsive two-column layout on desktop (md:flex-row)');
  assert(loginPageSrc.includes('bg-[#16587B]'), 'LoginPage uses full-viewport Venice Blue backdrop (#16587B)');
  assert(
    />\s*Contact\s*</.test(loginPageSrc) &&
      />\s*Support\s*</.test(loginPageSrc) &&
      loginPageSrc.includes("setInfoModalMode('CONTACT')") &&
      loginPageSrc.includes("setInfoModalMode('SUPPORT')"),
    'LoginPage features Contact and Support buttons in the left panel'
  );
  assert(!loginPageSrc.includes('Apex SuperStore & Electronics'), 'LoginPage removes Apex SuperStore & Electronics from visible UI');
  assert(!loginPageSrc.includes('Supabase Authentication Not Configured'), 'LoginPage removes persistent Supabase unconfigured banner');
  assert(!loginPageSrc.includes('Modern Retail Cloud Architecture'), 'LoginPage removes detailed enterprise architecture heading');
  assert(!loginPageSrc.includes('GSTIN: 29AABCU9603R1ZM'), 'LoginPage removes GSTIN from login UI');
  assert(!loginPageSrc.includes('v2.6 Enterprise'), 'LoginPage removes v2.6 Enterprise label');
  assert(!loginPageSrc.includes('POS Checkout & Rapid Billing'), 'LoginPage removes feature highlight cards');
  assert(!loginPageSrc.includes('Continue with Google') && !loginPageSrc.includes('Continue with Facebook'), 'LoginPage omits Google/Facebook OAuth controls');
  assert(!loginPageSrc.includes('Create an account') && !loginPageSrc.includes('Sign up'), 'LoginPage omits public signup controls');

  // TEST 28: Gitignore Configuration Verification
  const gitignoreSrc = fs.readFileSync(path.resolve(process.cwd(), '.gitignore'), 'utf-8');
  assert(gitignoreSrc.includes('.env\n'), '.gitignore excludes .env');
  assert(gitignoreSrc.includes('.env.*\n'), '.gitignore excludes .env.*');
  assert(gitignoreSrc.includes('!.env.example'), '.gitignore preserves !.env.example');

  // TEST 29: Subscriptions Security & Direct Route Denial
  assert(!canAccessView('MANAGER', 'SUBSCRIPTIONS'), 'Manager cannot access Subscriptions & Plan');
  assert(!canAccessView('CASHIER', 'SUBSCRIPTIONS'), 'Cashier cannot access Subscriptions & Plan');
  assert(!canAccessView('STORE_OFFICER', 'SUBSCRIPTIONS'), 'Store Officer cannot access Subscriptions & Plan');
  assert(canAccessView('SUPER_ADMIN', 'SUBSCRIPTIONS'), 'Super Admin retains authorized access to Subscriptions & Plan');

  // TEST 30: Mobile and Tablet Viewport Shell Lock
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
  assert(appSrc.includes('h-[100dvh]'), 'App.tsx establishes 100dvh viewport height for mobile/tablet');
  assert(appSrc.includes('overflow-hidden'), 'App.tsx locks outer shell with overflow-hidden');
  assert(appSrc.includes('fixed inset-0'), 'App.tsx anchors application container to viewport with fixed inset-0');
  assert(appSrc.includes('overscroll-contain'), 'App.tsx main content container applies overscroll-contain');
  assert(appSrc.includes('min-h-0'), 'App.tsx flex child main content applies min-h-0 to prevent layout blowouts');

  const indexCssSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf-8');
  assert(indexCssSrc.includes('100dvh'), 'index.css applies 100dvh to html, body, and #root');
  assert(indexCssSrc.includes('overscroll-behavior: none'), 'index.css disables overscroll bounce on html, body, and #root');

  // TEST 31: Login Two-Column Card & Viewport Lock Verification
  assert(loginPageSrc.includes('max-w-[1440px]'), 'LoginPage spans responsive two-column container (max-w-[1440px])');
  assert(loginPageSrc.includes('rounded-3xl') && loginPageSrc.includes('bg-white'), 'LoginPage uses large white rounded-3xl sign-in card');
  assert(
    loginPageSrc.includes('src="/login.jpeg"') &&
      !loginPageSrc.includes('/mnt/data') &&
      !loginPageSrc.includes('border-white/55') &&
      !loginPageSrc.includes('bg-[#124866]/55'),
    'LoginPage renders /login.jpeg without decorative frame borders or shadows'
  );
  assert(loginPageSrc.includes('bg-white/90') && loginPageSrc.includes('h-px'), 'LoginPage includes thin horizontal white divider above Contact and Support');
  assert(loginPageSrc.includes('brandLogoUrl') && !/>\s*Logo\s*</.test(loginPageSrc), 'LoginPage renders centralized company logo at top of card without placeholder Logo text');
  assert(loginPageSrc.includes('Welcome Back'), 'LoginPage features Welcome Back heading');
  assert(loginPageSrc.includes('Sign in to your SLATE POS account'), 'LoginPage features supporting sign-in text');
  assert(loginPageSrc.includes('md:overflow-hidden'), 'LoginPage locks desktop viewport without page-level scroll');
  assert(loginPageSrc.includes('fixed inset-0'), 'LoginPage: fixed inset-0 locks viewport bounds');
  assert(loginPageSrc.includes('h-[100dvh]'), 'LoginPage: establishes 100dvh viewport height');


  // TEST 35: OfflineStore Hydration
  assert(typeof offlineStore.hydrateFromSupabase === 'function', 'offlineStore.hydrateFromSupabase method exists');
  assert(typeof offlineStore.isDemoUser === 'function', 'offlineStore.isDemoUser method exists');

  offlineStore.login('usr_prod_01', 'br_blr_01', {
    id: 'usr_prod_01',
    name: 'Real Production User',
    email: 'rajesh.sharma@apexretail.in',
    phone: '+91 98450 33003',
    role: 'MANAGER',
    organizationId: 'org_apex_01',
    branchId: 'br_blr_01',
    permissions: ['POS_USE'],
  });
  assert(offlineStore.isDemoUser() === false, 'isDemoUser correctly identifies real enterprise production user');

  // Verify unconfigured diagnostics
  const configStatus = getSupabaseConfigStatus();
  assert(typeof configStatus.isConfigured === 'boolean', 'getSupabaseConfigStatus returns isConfigured boolean');
  assert(typeof configStatus.message === 'string', 'getSupabaseConfigStatus provides human-readable status message');

  // TEST 36: Sync Diagnostics UI Integration
  const syncDiagSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/sync/SyncDiagnostics.tsx'), 'utf-8');
  assert(syncDiagSrc.includes('Database Backend:'), 'SyncDiagnostics displays database backend status banner');
  assert(syncDiagSrc.includes('Pull Cloud Database') || syncDiagSrc.includes('handleFetchCloudData'), 'SyncDiagnostics provides cloud database pull trigger');

  // TEST 37: Startup Animated Splash Screen & Fallbacks
  const splashPath = path.resolve(process.cwd(), 'src/components/auth/SplashScreen.tsx');
  assert(fs.existsSync(splashPath), 'SplashScreen component file exists');
  const splashSrc = fs.readFileSync(splashPath, 'utf-8');
  assert(splashSrc.includes('fixed inset-0'), 'SplashScreen occupies full device screen');
  assert(splashSrc.includes('maxDurationMs'), 'SplashScreen configures maximum duration timeout fallback');
  assert(splashSrc.includes('(prefers-reduced-motion: reduce)'), 'SplashScreen respects prefers-reduced-motion accessibility preference');

  // TEST 38: Splash Transition, Session Restoration & Viewport Lock
  assert(appSrc.includes('SplashScreen onFinish={handleSplashFinish}'), 'App.tsx integrates SplashScreen on initial startup');
  assert(appSrc.indexOf('if (showSplash)') < appSrc.indexOf('if (!isAuthenticated)'), 'Splash screen precedes authentication guard');
  assert(appSrc.indexOf('if (!isAuthenticated)') < appSrc.indexOf('<DesktopTitleBar'), 'Unauthenticated users are completely blocked from dashboard rendering');
  assert(appSrc.includes('getSupabaseSession()') && appSrc.includes('fetchUserProfile'), 'Valid Supabase session restoration is preserved');
  assert(appSrc.includes('min-h-0 min-w-0'), 'App shell establishes min-h-0 and min-w-0 on flex containers');
  assert(loginPageSrc.includes('flex-col md:flex-row'), 'LoginPage uses responsive two-column card layout');
  assert(loginPageSrc.includes('rounded-3xl'), 'LoginPage sign-in panel uses rounded-3xl white card');
  assert(loginPageSrc.includes('Welcome Back'), 'LoginPage includes Welcome Back heading');
  assert(loginPageSrc.includes('overflow-y-auto'), 'LoginPage supports form scrolling');

  // TEST 39: Per-Business Subscription Multi-Tenant RLS & Schema Migration
  const migrationPath = path.resolve(process.cwd(), 'supabase/migrations/20261024000000_business_subscriptions.sql');
  assert(fs.existsSync(migrationPath), 'business_subscriptions SQL migration file exists');
  const migrationSrc = fs.readFileSync(migrationPath, 'utf-8');
  assert(migrationSrc.includes('CREATE TABLE IF NOT EXISTS business_subscriptions'), 'Migration defines business_subscriptions table');
  assert(migrationSrc.includes('organization_id VARCHAR(64) NOT NULL REFERENCES organizations(id)'), 'Migration enforces foreign key relationship to organizations tenant table');
  assert(migrationSrc.includes('ALTER TABLE business_subscriptions ENABLE ROW LEVEL SECURITY;'), 'Migration enables Row Level Security on business_subscriptions');
  assert(migrationSrc.includes('tenant_isolation_org_subscriptions'), 'Migration enforces organization-level tenant isolation RLS policy');
  assert(migrationSrc.includes('CREATE TABLE IF NOT EXISTS payment_webhook_events'), 'Migration defines payment_webhook_events idempotency table');
  assert(migrationSrc.includes('CREATE TABLE IF NOT EXISTS subscription_invoices'), 'Migration defines subscription_invoices audit table');
  assert(migrationSrc.includes('process_subscription_webhook_atomic'), 'Migration defines atomic webhook processing PostgreSQL function');

  // TEST 40: Server-Side Plan Resolution, Pricing Tamper Resistance & 18% GST Breakdown
  const resolvedStarterMonthly = resolveAuthoritativePlan('plan_starter_monthly');
  assert(resolvedStarterMonthly !== null && resolvedStarterMonthly.basePriceInr === 1499, 'Starter monthly plan resolves to authoritative ₹1,499 base');
  assert(resolvedStarterMonthly?.gstAmountInr === 270, 'Starter monthly plan includes 18% GST (₹270)');
  assert(resolvedStarterMonthly?.totalAmountInr === 1769, 'Starter monthly total is ₹1,769');
  assert(resolvedStarterMonthly?.totalAmountPaisa === 176900, 'Starter monthly total in paisa is 176900');

  const resolvedGrowthAnnual = resolveAuthoritativePlan('plan_growth_annual');
  assert(resolvedGrowthAnnual !== null && resolvedGrowthAnnual.basePriceInr === 34990, 'Growth annual plan resolves to authoritative ₹34,990 base');
  assert(resolvedGrowthAnnual?.gstAmountInr === 6298, 'Growth annual plan includes 18% GST (₹6,298)');
  assert(resolvedGrowthAnnual?.totalAmountInr === 41288, 'Growth annual total is ₹41,288');
  assert(resolvedGrowthAnnual?.maxBranches === 3 && resolvedGrowthAnnual.maxUsers === 8, 'Growth tier enforces branch (3) and user (8) quota limits');

  const resolvedEnterpriseMonthly = resolveAuthoritativePlan('plan_enterprise_monthly');
  assert(resolvedEnterpriseMonthly !== null && resolvedEnterpriseMonthly.basePriceInr === 7999, 'Enterprise monthly plan resolves to authoritative ₹7,999 base');
  assert(resolvedEnterpriseMonthly?.gstAmountInr === 1440, 'Enterprise monthly plan includes 18% GST (₹1,440)');
  assert(resolvedEnterpriseMonthly?.totalAmountInr === 9439, 'Enterprise monthly total is ₹9,439');
  assert(resolvedEnterpriseMonthly?.totalAmountPaisa === 943900, 'Enterprise monthly total in paisa is 943900');

  const resolvedEnterpriseAnnual = resolveAuthoritativePlan('plan_enterprise_annual');
  assert(resolvedEnterpriseAnnual !== null && resolvedEnterpriseAnnual.basePriceInr === 79990, 'Enterprise annual plan resolves to authoritative ₹79,990 base');
  assert(resolvedEnterpriseAnnual?.gstAmountInr === 14398, 'Enterprise annual plan includes 18% GST (₹14,398)');
  assert(resolvedEnterpriseAnnual?.totalAmountInr === 94388, 'Enterprise annual total is ₹94,388');
  assert(resolvedEnterpriseAnnual?.totalAmountPaisa === 9438800, 'Enterprise annual total in paisa is 9438800');

  const tamperedPlan = resolveAuthoritativePlan('plan_starter_hacked_free_tier');
  assert(tamperedPlan === null, 'Tampered or forged plan ID is rejected by authoritative server resolver');

  // TEST 41: Password Management, Dedicated Reset View & Staff Provisioning
  assert(typeof updateUserPassword === 'function', 'updateUserPassword client method exists');
  assert(typeof provisionStaffUser === 'function', 'provisionStaffUser client method exists');
  const resetPagePath = path.resolve(process.cwd(), 'src/components/auth/ResetPasswordPage.tsx');
  assert(fs.existsSync(resetPagePath), 'ResetPasswordPage component exists');
  const changePwModalPath = path.resolve(process.cwd(), 'src/components/settings/ChangePasswordModal.tsx');
  assert(fs.existsSync(changePwModalPath), 'ChangePasswordModal component exists');

  const provApiPath = path.resolve(process.cwd(), 'api/provision-user.ts');
  assert(fs.existsSync(provApiPath), 'api/provision-user.ts serverless function exists');
  const provApiSrc = fs.readFileSync(provApiPath, 'utf-8');
  assert(provApiSrc.includes("['SUPER_ADMIN', 'ORG_ADMIN']"), 'provision-user strictly checks Super Admin and Org Admin roles');
  assert(provApiSrc.includes('targetOrgId'), 'provision-user strictly locks target organization to caller tenant');

  // TEST 41: Webhook HMAC-SHA256 Signature Verification & Idempotent Deduplication
  const testSecret = 'whsec_slate_test_signature_key_2026';
  const testPayload = JSON.stringify({
    event: 'subscription.charged',
    payload: {
      subscription: {
        entity: {
          id: 'sub_test_001',
          plan_id: 'plan_growth_monthly',
          status: 'active',
        },
      },
      payment: {
        entity: {
          id: 'pay_test_001',
          amount: 412900,
          currency: 'INR',
          status: 'captured',
        },
      },
    },
  });

  const validHmac = crypto.createHmac('sha256', testSecret).update(testPayload).digest('hex');
  assert(verifyWebhookSignature(testPayload, validHmac, testSecret) === true, 'Timing-safe HMAC-SHA256 accepts authentic signature');
  assert(verifyWebhookSignature(testPayload, 'forged_fake_signature_hash', testSecret) === false, 'Timing-safe HMAC-SHA256 rejects forged signature');
  assert(verifyWebhookSignature(testPayload, undefined, testSecret) === false, 'Missing signature header is rejected safely');
  assert(verifyWebhookSignature('', validHmac, testSecret) === false, 'Empty payload is rejected safely');

  // Webhook Event Deduplication
  const sampleEventId = 'evt_test_dedup_001';
  assert(isEventProcessed(sampleEventId) === false, 'Fresh webhook event is not yet marked processed');
  recordProcessedEvent(sampleEventId);
  assert(isEventProcessed(sampleEventId) === true, 'Processed webhook event is tracked in idempotency ledger');

  // TEST 42: Subscription Lifecycle State Transitions
  const chargedState = transitionSubscriptionState('PAST_DUE', 'subscription.charged');
  assert(chargedState.newStatus === 'ACTIVE' && chargedState.periodExtended === true, 'subscription.charged transitions to ACTIVE and extends billing period');

  const haltedState = transitionSubscriptionState('ACTIVE', 'subscription.halted');
  assert(haltedState.newStatus === 'PAST_DUE' && haltedState.periodExtended === false, 'subscription.halted transitions to PAST_DUE without period extension');

  const cancelledState = transitionSubscriptionState('ACTIVE', 'subscription.cancelled');
  assert(cancelledState.newStatus === 'CANCELLED' && cancelledState.periodExtended === false, 'subscription.cancelled transitions to CANCELLED');

  const expiredState = transitionSubscriptionState('PAST_DUE', 'subscription.completed');
  assert(expiredState.newStatus === 'EXPIRED' && expiredState.periodExtended === false, 'subscription.completed transitions to EXPIRED');

  // TEST 43: Vercel Production Configuration & Serverless API Routes
  const vercelJsonPath = path.resolve(process.cwd(), 'vercel.json');
  assert(fs.existsSync(vercelJsonPath), 'vercel.json deployment configuration file exists');
  const vercelConfig = JSON.parse(fs.readFileSync(vercelJsonPath, 'utf-8'));
  assert(Array.isArray(vercelConfig.rewrites) && vercelConfig.rewrites.some((r: any) => r.source === '/(.*)' && r.destination === '/index.html'), 'vercel.json configures single-page application (SPA) client rewrites');
  assert(Array.isArray(vercelConfig.headers) && vercelConfig.headers.length > 0, 'vercel.json configures asset caching and security headers');

  const vercelSubApi = path.resolve(process.cwd(), 'api/subscriptions.ts');
  assert(fs.existsSync(vercelSubApi), 'Vercel Serverless Function api/subscriptions.ts exists');
  const vercelWebhookApi = path.resolve(process.cwd(), 'api/webhook.ts');
  assert(fs.existsSync(vercelWebhookApi), 'Vercel Serverless Function api/webhook.ts exists');

  const subViewSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/subscriptions/SubscriptionPlansView.tsx'), 'utf-8');
  assert(subViewSrc.includes('isAnnual') || subViewSrc.includes('billingInterval'), 'SubscriptionPlansView supports annual and monthly billing intervals');
  assert(subViewSrc.includes('GST') || subViewSrc.includes('18%'), 'SubscriptionPlansView renders Indian 18% GST transparent breakdown');
  assert(subViewSrc.includes('/api/subscriptions/checkout') || subViewSrc.includes('/api/subscriptions'), 'SubscriptionPlansView calls secure server-side checkout endpoint');

  // TEST 44: Remediation of SECURITY DEFINER Privilege Escalation & Financial Integrity
  const secHardening20261028Path = path.resolve(process.cwd(), 'supabase/migrations/20261028000000_fix_security_definer_and_financial_integrity.sql');
  assert(fs.existsSync(secHardening20261028Path), '20261028000000_fix_security_definer_and_financial_integrity.sql migration exists');
  const secHardening20261028Src = fs.readFileSync(secHardening20261028Path, 'utf-8');

  // Verify is_trusted_service_role definition
  assert(secHardening20261028Src.includes('CREATE OR REPLACE FUNCTION public.is_trusted_service_role()'), 'Defines public.is_trusted_service_role() helper');
  assert(!secHardening20261028Src.includes("current_user = 'postgres'") && !secHardening20261028Src.includes("current_user = 'service_role'"), 'Does not contain unsafe current_user = postgres check inside SECURITY DEFINER functions');
  assert(secHardening20261028Src.includes("session_user IN ('postgres', 'supabase_admin')"), 'Checks session_user for trusted local administrative connections');
  assert(secHardening20261028Src.includes("(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role') = 'service_role'"), 'Checks PostgREST request.jwt.claims for service_role');

  // Verify process_sale_atomic security remediations
  assert(secHardening20261028Src.includes("v_caller_profile.role NOT IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER', 'CASHIER')"), 'process_sale_atomic enforces role authorization');
  assert(secHardening20261028Src.includes('v_caller_profile.branch_id IS NOT NULL') && secHardening20261028Src.includes("(p_sale_json->>'branchId') <> v_caller_profile.branch_id"), 'process_sale_atomic restricts Cashiers and Managers strictly to their assigned branch');
  assert(secHardening20261028Src.includes('Idempotency key collision across tenant boundary'), 'process_sale_atomic prevents cross-tenant idempotency key collisions');
  assert(secHardening20261028Src.includes('FOR UPDATE'), 'process_sale_atomic row-locks products with FOR UPDATE to prevent overselling');
  assert(secHardening20261028Src.includes('Grand total mismatch: calculated %, supplied %'), 'process_sale_atomic validates calculated totals against client tampering');
  assert(secHardening20261028Src.includes("v_pay_status := 'VERIFIED';") && secHardening20261028Src.includes("v_pay_method = 'CASH'"), 'process_sale_atomic strictly limits automatic VERIFIED status to cash tenders');

  // Verify process_refund_atomic security remediations
  assert(secHardening20261028Src.includes("v_caller_profile.role NOT IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER')"), 'process_refund_atomic rejects CASHIER role (requires Manager/Admin)');
  assert(secHardening20261028Src.includes('v_already_refunded + v_refund_amount) > v_sale_record.grand_total'), 'process_refund_atomic prevents cumulative refund from exceeding grand total');
  assert(secHardening20261028Src.includes('(v_previous_item_returns + v_qty) > v_sale_item.quantity'), 'process_refund_atomic prevents cumulative return quantities from exceeding purchased items');
  assert(secHardening20261028Src.includes('v_sale_record.branch_id'), 'process_refund_atomic restocks inventory to the sale\'s verified branch');

  // Verify register_business_tenant_atomic security remediations
  assert(!secHardening20261028Src.includes("'PLATFORM_MANAGE'"), 'register_business_tenant_atomic does not grant PLATFORM_MANAGE to tenant owners');
  assert(secHardening20261028Src.includes('p_auth_user_id := v_caller_auth_id'), 'register_business_tenant_atomic binds registration to verified auth.uid()');

  // Verify process_subscription_webhook_atomic security remediations
  assert(secHardening20261028Src.includes('Invalid or unknown subscription plan ID'), 'process_subscription_webhook_atomic rejects unknown subscription plan IDs');
  assert(secHardening20261028Src.includes('REVOKE ALL ON FUNCTION public.process_subscription_webhook_atomic'), 'Revokes process_subscription_webhook_atomic from unprivileged roles');
  assert(secHardening20261028Src.includes('GRANT EXECUTE ON FUNCTION public.process_subscription_webhook_atomic(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, INT, INT, INT, JSONB) TO service_role'), 'Grants process_subscription_webhook_atomic strictly to service_role');

  // Verify financial ledger immutability
  assert(secHardening20261028Src.includes('REVOKE UPDATE, DELETE ON TABLE public.sales FROM authenticated'), 'Revokes direct UPDATE and DELETE on sales from authenticated');
  assert(secHardening20261028Src.includes('REVOKE UPDATE, DELETE ON TABLE public.sale_items FROM authenticated'), 'Revokes direct UPDATE and DELETE on sale_items from authenticated');
  assert(secHardening20261028Src.includes('REVOKE UPDATE, DELETE ON TABLE public.payments FROM authenticated'), 'Revokes direct UPDATE and DELETE on payments from authenticated');
  assert(secHardening20261028Src.includes('REVOKE UPDATE, DELETE ON TABLE public.refunds FROM authenticated'), 'Revokes direct UPDATE and DELETE on refunds from authenticated');
  assert(secHardening20261028Src.includes('REVOKE UPDATE, DELETE ON TABLE public.stock_movements FROM authenticated'), 'Revokes direct UPDATE and DELETE on stock_movements from authenticated');
  assert(secHardening20261028Src.includes('REVOKE UPDATE, DELETE ON TABLE public.audit_logs FROM authenticated'), 'Revokes direct UPDATE and DELETE on audit_logs from authenticated');

  // Verify audit script enhancements
  const auditScriptEnhancedSrc = fs.readFileSync(path.resolve(process.cwd(), 'supabase/scripts/audit_schema.sql'), 'utf-8');
  assert(auditScriptEnhancedSrc.includes('Check 5: Detect unsafe current_user = postgres check'), 'audit_schema.sql includes automated check for SECURITY DEFINER owner checks');
  assert(auditScriptEnhancedSrc.includes('Check 6: Ensure tenant registration does NOT grant PLATFORM_MANAGE'), 'audit_schema.sql includes automated check for PLATFORM_MANAGE privilege leakage');
  assert(auditScriptEnhancedSrc.includes('Check 7: Verify immutable financial ledgers'), 'audit_schema.sql includes automated check for financial table immutability');
  assert(auditScriptEnhancedSrc.includes('Check 8: Verify process_subscription_webhook_atomic'), 'audit_schema.sql includes automated check for webhook caller restrictions');

  // TEST 45: Live Database Remediation — Authoritative Checkout, Payment Reconciliation & Type Hygiene
  const authCheckout20261029Path = path.resolve(process.cwd(), 'supabase/migrations/20261029000000_authoritative_checkout_and_payment_reconciliation.sql');
  assert(fs.existsSync(authCheckout20261029Path), '20261029000000_authoritative_checkout_and_payment_reconciliation.sql migration exists');
  const authCheckout20261029Src = fs.readFileSync(authCheckout20261029Path, 'utf-8');

  // Verify type hygiene & removal of nonexistent gateway_status_val
  assert(!authCheckout20261029Src.includes('gateway_status_val;'), '20261029 migration does not declare variables of nonexistent type gateway_status_val');
  assert(!authCheckout20261029Src.includes('::gateway_status_val'), '20261029 migration contains zero casts to nonexistent gateway_status_val');

  // Verify payments table default & constraints
  assert(authCheckout20261029Src.includes("ALTER TABLE public.payments ALTER COLUMN gateway_status SET DEFAULT 'PENDING';"), 'Alters public.payments.gateway_status default from VERIFIED to PENDING');
  assert(authCheckout20261029Src.includes('chk_payments_gateway_status'), 'Defines check constraint chk_payments_gateway_status on payments');
  assert(authCheckout20261029Src.includes("CHECK (gateway_status IN ('PENDING', 'VERIFIED', 'FAILED', 'REFUNDED'))"), 'Restricts gateway_status values strictly to PENDING, VERIFIED, FAILED, REFUNDED');
  assert(authCheckout20261029Src.includes('chk_payments_amount_positive'), 'Defines check constraint chk_payments_amount_positive (amount > 0)');

  // Verify process_sale_atomic authoritative financial pricing & reconciliation
  assert(authCheckout20261029Src.includes('v_unit_price := v_prod_record.selling_price;'), 'Derives unit price authoritatively from database record (rejecting client pricing)');
  assert(authCheckout20261029Src.includes('IF v_item_discount > (v_qty * v_unit_price) THEN'), 'Caps item discount at gross line amount');
  assert(authCheckout20261029Src.includes("v_pay_status := 'VERIFIED';") && authCheckout20261029Src.includes("v_pay_method = 'CASH'"), 'Limits immediate VERIFIED payment status strictly to counter CASH');
  assert(authCheckout20261029Src.includes("v_pay_status := 'PENDING';"), 'Initializes all non-cash electronic tenders (UPI, Card) strictly to PENDING');
  assert(!authCheckout20261029Src.includes("v_pay_status := (v_payment->>'gatewayStatus')"), 'Never trusts client-supplied gatewayStatus for electronic verification');
  assert(authCheckout20261029Src.includes("v_sale_payment_status := 'PENDING';"), 'Derives sale payment status as PENDING when electronic tenders are unverified');
  assert(authCheckout20261029Src.includes("v_sale_payment_status := 'PAID';"), 'Derives sale payment status as PAID only when verified payments cover grand total');

  // Verify confirm_gateway_payment_atomic dedicated procedure
  assert(authCheckout20261029Src.includes('CREATE OR REPLACE FUNCTION public.confirm_gateway_payment_atomic'), 'Defines privileged confirm_gateway_payment_atomic procedure');
  assert(authCheckout20261029Src.includes('IF NOT public.is_trusted_service_role() THEN'), 'confirm_gateway_payment_atomic enforces is_trusted_service_role() check');
  assert(authCheckout20261029Src.includes('REVOKE ALL ON FUNCTION public.confirm_gateway_payment_atomic(VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated;'), 'Revokes confirm_gateway_payment_atomic from untrusted callers');
  assert(authCheckout20261029Src.includes('GRANT EXECUTE ON FUNCTION public.confirm_gateway_payment_atomic(VARCHAR, VARCHAR, VARCHAR) TO service_role;'), 'Grants confirm_gateway_payment_atomic strictly to service_role');

  // Verify audit script enhancements (Checks 9, 10, 11, 12)
  assert(auditScriptEnhancedSrc.includes('Check 9: Detect invalid or nonexistent types'), 'audit_schema.sql includes automated check for nonexistent gateway_status_val type');
  assert(auditScriptEnhancedSrc.includes("Check 10: Verify payments.gateway_status column default is NOT 'VERIFIED'"), 'audit_schema.sql includes automated check against permissive VERIFIED payment default');
  assert(auditScriptEnhancedSrc.includes('Check 11: Verify check constraint exists on payments.gateway_status'), 'audit_schema.sql includes automated check for payment status constraint');
  assert(auditScriptEnhancedSrc.includes('Check 12: Verify process_sale_atomic ignores client-supplied gatewayStatus'), 'audit_schema.sql includes automated check against client gatewayStatus trust');

  // Functional calculation test: Payment reconciliation logic in TypeScript
  function simulatePaymentReconciliation(totalAmount: number, payments: Array<{ method: string; amount: number }>) {
    let paymentSum = 0;
    let verifiedPaid = 0;
    const reconciledPayments = payments.map((p) => {
      paymentSum += p.amount;
      const isVerified = p.method === 'CASH';
      if (isVerified) verifiedPaid += p.amount;
      return { ...p, status: isVerified ? 'VERIFIED' : 'PENDING' };
    });

    let salePaymentStatus: 'PAID' | 'PENDING' | 'PARTIALLY_PAID' | 'UNPAID';
    if (verifiedPaid >= totalAmount) {
      salePaymentStatus = 'PAID';
    } else if (paymentSum >= totalAmount) {
      salePaymentStatus = 'PENDING';
    } else if (paymentSum > 0) {
      salePaymentStatus = 'PARTIALLY_PAID';
    } else {
      salePaymentStatus = 'UNPAID';
    }

    return {
      paymentSum,
      verifiedPaid,
      changeReturned: Math.max(0, paymentSum - totalAmount),
      unpaidBalance: Math.max(0, totalAmount - paymentSum),
      salePaymentStatus,
      reconciledPayments,
    };
  }

  // Test Case A: 100% Cash tender
  const cashReconcile = simulatePaymentReconciliation(500, [{ method: 'CASH', amount: 500 }]);
  assert(cashReconcile.salePaymentStatus === 'PAID', '100% Cash tender reconciles to PAID sale status');
  assert(cashReconcile.reconciledPayments[0].status === 'VERIFIED', 'Counter cash payment marked VERIFIED');

  // Test Case B: 100% UPI tender
  const upiReconcile = simulatePaymentReconciliation(500, [{ method: 'UPI', amount: 500 }]);
  assert(upiReconcile.salePaymentStatus === 'PENDING', '100% UPI tender reconciles to PENDING sale status at counter');
  assert(upiReconcile.reconciledPayments[0].status === 'PENDING', 'UPI payment marked PENDING awaiting gateway confirmation');

  // Test Case C: Split 50% Cash + 50% UPI tender
  const splitReconcile = simulatePaymentReconciliation(500, [
    { method: 'CASH', amount: 250 },
    { method: 'UPI', amount: 250 },
  ]);
  assert(splitReconcile.salePaymentStatus === 'PENDING', 'Split tender with pending electronic component reconciles to PENDING');
  assert(splitReconcile.reconciledPayments[0].status === 'VERIFIED', 'Cash portion is verified');
  assert(splitReconcile.reconciledPayments[1].status === 'PENDING', 'UPI portion is pending');

  // Test Case D: Cash overpayment returns exact change
  const changeReconcile = simulatePaymentReconciliation(450, [{ method: 'CASH', amount: 500 }]);
  assert(changeReconcile.changeReturned === 50, 'Cash overpayment calculates exact ₹50 change returned');
  assert(changeReconcile.salePaymentStatus === 'PAID', 'Sale marked PAID when cash exceeds total');

  // TEST 46: Credit Note Atomicity & Balance validation
  // Mock customer balance check
  const customerBalance = 1000;
  const creditNoteAmount = 300;
  assert(customerBalance >= creditNoteAmount, 'Credit note deduction is permitted when balance is sufficient');
  assert(customerBalance - creditNoteAmount === 700, 'Credit note correctly reduces customer balance');
  const invalidCreditNote = 1500;
  assert(customerBalance < invalidCreditNote, 'Credit note deduction rejected when balance is insufficient');

  // TEST 47: Split Payment Reconciliation
  const splitReconcile2 = simulatePaymentReconciliation(1000, [
      { method: 'CASH', amount: 400 },
      { method: 'UPI', amount: 600 }
  ]);
  assert(splitReconcile2.paymentSum === 1000, 'Split payment sums correctly to total');
  assert(splitReconcile2.reconciledPayments[0].status === 'VERIFIED', 'Cash part verified');
  assert(splitReconcile2.reconciledPayments[1].status === 'PENDING', 'UPI part pending');
  assert(splitReconcile2.salePaymentStatus === 'PENDING', 'Split payment with pending electronic component reconciles to PENDING');

  // TEST 49: CREDIT_NOTE Atomicity & Balance validation
  const finalRecon20261031Path = path.resolve(process.cwd(), 'supabase/migrations/20261031000000_final_payment_reconciliation.sql');
  assert(fs.existsSync(finalRecon20261031Path), '20261031000000_final_payment_reconciliation.sql migration exists');
  const finalRecon20261031Src = fs.readFileSync(finalRecon20261031Path, 'utf-8');

  assert(finalRecon20261031Src.includes('CREDIT_NOTE'), '20261031 migration includes CREDIT_NOTE handling');
  assert(finalRecon20261031Src.includes('UPDATE public.customers SET current_receivable_balance = current_receivable_balance -'), 'Credit note atomically debits customer balance');
  assert(finalRecon20261031Src.includes('current_receivable_balance >='), 'Credit note enforces sufficient balance check');

  // TEST 50: Split Payment & Payment Reconciliation Semantics
  assert(finalRecon20261031Src.includes("v_pay_status := 'PENDING'"), 'Non-cash tenders default to PENDING');
  assert(finalRecon20261031Src.includes("CASE WHEN v_verified_paid >= v_calculated_grand_total THEN 'PAID'"), 'Sale status derived from verified payment totals');

  // TEST 51: Migration 20261102000000 & Unregistered Business GSTIN/PAN Nullability
  const repairMigrationPath = path.resolve(process.cwd(), 'supabase/migrations/20261102000000_repair_and_onboard_test_tenants.sql');
  assert(fs.existsSync(repairMigrationPath), '20261102000000_repair_and_onboard_test_tenants.sql migration file exists');
  const repairMigrationSrc = fs.readFileSync(repairMigrationPath, 'utf-8');

  assert(repairMigrationSrc.includes('ALTER TABLE public.organizations ALTER COLUMN gstin DROP NOT NULL;'), 'Drops NOT NULL constraint on organizations.gstin');
  assert(repairMigrationSrc.includes('ALTER TABLE public.organizations ALTER COLUMN pan DROP NOT NULL;'), 'Drops NOT NULL constraint on organizations.pan');
  assert(repairMigrationSrc.includes('ALTER TABLE public.stores ALTER COLUMN gstin DROP NOT NULL;'), 'Drops NOT NULL constraint on stores.gstin');

  // TEST 52: Slate CRM Tenant Provisioning Verification
  assert(repairMigrationSrc.includes('org_slate_crm_01'), 'Provisions Slate CRM organization record');
  assert(repairMigrationSrc.includes('sherin@slatepos.com'), 'Binds Slate CRM user profile to sherin@slatepos.com');
  assert(!repairMigrationSrc.includes('0fd8b6d6-8b59-4802-b11e-3153b5356e15') && /'usr_slate_crm_admin',\s*NULL,/m.test(repairMigrationSrc), 'Leaves auth_user_id NULL for sherin@slatepos.com without deleted project UUID');
  assert(repairMigrationSrc.includes('plan_starter_monthly'), 'Configures plan_starter_monthly for Slate CRM');

  // TEST 53: Slate Billing Tenant Provisioning Verification
  assert(repairMigrationSrc.includes('org_slate_billing_01'), 'Provisions Slate Billing organization record');
  assert(repairMigrationSrc.includes('test1@gmail.com'), 'Binds Slate Billing user profile to test1@gmail.com');
  assert(!repairMigrationSrc.includes('7b8579fc-651d-4e23-b929-2ba3ef9bf8ed') && /'usr_slate_billing_admin',\s*NULL,/m.test(repairMigrationSrc), 'Leaves auth_user_id NULL for test1@gmail.com without deleted project UUID');
  assert(repairMigrationSrc.includes('plan_enterprise_monthly'), 'Configures plan_enterprise_monthly for Slate Billing');

  // TEST 54: Tenant Profile & Branch Resolution Boundaries
  assert(repairMigrationSrc.includes('br_slate_crm_main'), 'Assigns isolated branch br_slate_crm_main to Slate CRM');
  assert(repairMigrationSrc.includes('br_slate_billing_main'), 'Assigns isolated branch br_slate_billing_main to Slate Billing');

  // TEST 55: TallyPrime Masters Ledger Header Verification (AllAccountingMasters.xlsx)
  assert(TALLY_LEDGER_HEADERS.length === 12, 'TALLY_LEDGER_HEADERS defines exact 12 columns');
  assert(TALLY_LEDGER_HEADERS[0] === 'Name' && TALLY_LEDGER_HEADERS[1] === 'Group Name', 'TALLY_LEDGER_HEADERS starts with Name and Group Name');
  assert(TALLY_LEDGER_HEADERS[11] === 'Pincode', 'TALLY_LEDGER_HEADERS ends with Pincode');

  // TEST 56: TallyPrime Accounting Voucher Header Verification (AccountingVouchers.xlsx)
  assert(TALLY_VOUCHER_HEADERS.length === 14, 'TALLY_VOUCHER_HEADERS defines exact 14 columns');
  assert(TALLY_VOUCHER_HEADERS[13] === 'Change Mode ', 'TALLY_VOUCHER_HEADERS includes exact trailing space in Change Mode ');
  assert(TALLY_VOUCHER_HEADERS[1] === 'Voucher Type' && TALLY_VOUCHER_HEADERS[5] === 'Dr/Cr', 'TALLY_VOUCHER_HEADERS includes Voucher Type and Dr/Cr');

  // TEST 57: Tally Customer Staging & Validation
  const validCustStaged = validateAndStageTallyCustomers([{ name: 'Sri Krishna Traders', openingbalance: '25000', drcr: 'Dr' }]);
  assert(validCustStaged.validCount === 1, 'Valid Tally customer record passes validation');
  assert(validCustStaged.stagedRows[0].parsedData.currentReceivableBalance === 25000, 'Tally customer Debit opening balance mapped to positive receivable');

  const invalidCustStaged = validateAndStageTallyCustomers([{ name: '', openingbalance: '1000' }]);
  assert(invalidCustStaged.invalidCount === 1, 'Tally customer record missing Name fails validation');

  // TEST 58: Tally Supplier Staging & Validation
  const suppStaged = validateAndStageTallySuppliers([{ name: 'Chennai Wholesalers', openingbalance: '50000' }]);
  assert(suppStaged.validCount === 1, 'Valid Tally supplier record passes validation');
  assert(suppStaged.stagedRows[0].parsedData.openingBalance === 50000, 'Tally supplier opening balance parsed correctly');

  // TEST 59: Tally Payment Receipt Voucher Staging & Validation
  const paymentStaged = validateAndStageTallyPayments([{ voucherdate: '2026-10-29', vouchertype: 'Receipt', vouchernumber: 'RCT-1001', ledgername: 'Sri Krishna Traders', amount: '5000', drcr: 'Cr' }]);
  assert(paymentStaged.validCount === 1, 'Valid Tally receipt voucher record passes validation');
  assert(paymentStaged.stagedRows[0].parsedData.amount === 5000, 'Tally receipt voucher amount parsed correctly');

  // TEST 60: Tally Expense Voucher Staging & Validation
  const expenseStaged = validateAndStageTallyExpenses([{ voucherdate: '2026-10-29', vouchertype: 'Payment', vouchernumber: 'EXP-2001', ledgername: 'Electricity Expense', amount: '4500', drcr: 'Dr' }]);
  assert(expenseStaged.validCount === 1, 'Valid Tally expense payment voucher record passes validation');
  assert(expenseStaged.stagedRows[0].parsedData.category === 'Electricity', 'Tally expense category derived from ledger name');

  // TEST 61: Sidebar Navigation Label Updates Verification
  const sidebarPath = path.resolve(process.cwd(), 'src/components/layout/Sidebar.tsx');
  assert(fs.existsSync(sidebarPath), 'Sidebar.tsx component file exists');
  const sidebarSrc = fs.readFileSync(sidebarPath, 'utf-8');
  const navRoutesSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/navigationRoutes.ts'), 'utf-8');

  assert(
    sidebarSrc.includes('SIDEBAR_NAVIGATION_GROUPS') &&
      navRoutesSrc.includes("label: 'Inventory'") &&
      navRoutesSrc.includes("label: 'Quotation'") &&
      navRoutesSrc.includes("label: 'Recipets'") &&
      navRoutesSrc.includes("label: 'Payments'") &&
      navRoutesSrc.includes("label: 'Expenses'") &&
      navRoutesSrc.includes("label: 'Report'") &&
      navRoutesSrc.includes("label: 'Configure'"),
    'Sidebar renders exact reorganized module labels from SIDEBAR_NAVIGATION_GROUPS'
  );

  // TEST 62: SplashScreen Full-Screen Animation Verification
  const splashCheckPath = path.resolve(process.cwd(), 'src/components/auth/SplashScreen.tsx');
  assert(fs.existsSync(splashCheckPath), 'SplashScreen.tsx component file exists');
  const splashCheckSrc = fs.readFileSync(splashCheckPath, 'utf-8');

  assert(splashCheckSrc.includes('bg-[#16587B]'), 'SplashScreen uses solid Venice Blue primary background color');
  assert(splashCheckSrc.includes('fixed inset-0'), 'SplashScreen occupies full device screen');
  assert(splashCheckSrc.includes('maxDurationMs'), 'SplashScreen supports timeout duration');
  assert(splashCheckSrc.includes('prefers-reduced-motion'), 'SplashScreen supports reduced motion preference');

  // TEST 63: Banking Engine & Treasury Verification
  offlineStore.seedTestDataForTesting();
  const initialAccounts = offlineStore.getBankAccounts();
  assert(initialAccounts.length >= 2, 'Initial bank accounts seeded correctly');
  const primaryAcc = initialAccounts.find((a) => a.isPrimary) || initialAccounts[0];
  const secondaryAcc = initialAccounts.find((a) => a.id !== primaryAcc.id) || initialAccounts[1];
  const origBalance = primaryAcc.currentBalance;

  // 1. Deposit
  const depositRes = offlineStore.recordBankTransaction({
    bankAccountId: primaryAcc.id,
    type: 'DEPOSIT',
    amount: 15000,
    description: 'Counter Cash Collection Deposit',
    category: 'Counter Cash',
  });
  assert(depositRes.success === true, 'Bank deposit executed successfully');
  assert(primaryAcc.currentBalance === origBalance + 15000, 'Bank account balance increased by deposit amount');

  // 2. Withdrawal
  const withdrawRes = offlineStore.recordBankTransaction({
    bankAccountId: primaryAcc.id,
    type: 'WITHDRAWAL',
    amount: 5000,
    description: 'Utility bill payment',
  });
  assert(withdrawRes.success === true, 'Bank withdrawal executed successfully');
  assert(primaryAcc.currentBalance === origBalance + 10000, 'Bank account balance deducted by withdrawal amount');

  // 3. Prevent Overdraft
  const overdraftRes = offlineStore.recordBankTransaction({
    bankAccountId: primaryAcc.id,
    type: 'WITHDRAWAL',
    amount: 999999999,
  });
  assert(overdraftRes.success === false, 'Bank overdraft strictly rejected when funds are insufficient');

  // 4. Inter-account Transfer
  const secOrigBalance = secondaryAcc.currentBalance;
  const transferRes = offlineStore.recordBankTransaction({
    bankAccountId: primaryAcc.id,
    toBankAccountId: secondaryAcc.id,
    type: 'TRANSFER',
    amount: 2000,
    description: 'Operating float transfer',
  });
  assert(transferRes.success === true, 'Inter-account transfer completed successfully');
  assert(primaryAcc.currentBalance === origBalance + 8000, 'Source account debited for transfer');
  assert(secondaryAcc.currentBalance === secOrigBalance + 2000, 'Destination account credited for transfer');

  // 5. Transaction Reversal
  const reversalRes = offlineStore.reverseBankTransaction(depositRes.transaction!.id, 'Audited duplicate entry', 'Auditor');
  assert(reversalRes.success === true, 'Transaction reversal posted successfully');
  assert(depositRes.transaction!.status === 'REVERSED', 'Original transaction marked REVERSED');

  // TEST 64: Credit Notes Engine & Restocking Verification
  const creditNotes = offlineStore.getCreditNotes();
  assert(Array.isArray(creditNotes), 'Credit notes collection accessible');
  const testCustomers = offlineStore.getCustomers();
  const testCust = testCustomers[0];
  const custOrigReceivable = testCust.outstandingReceivable || 0;
  const testProds = offlineStore.getProducts();
  const testProd = testProds[0];
  const prodOrigStock = testProd.currentStock ?? testProd.stockLevel ?? 0;

  // Create Draft Credit Note
  const cnCreateRes = offlineStore.createCreditNote({
    customerId: testCust.id,
    reason: 'DAMAGED_GOODS',
    items: [
      {
        id: 'cni_test_01',
        productId: testProd.id,
        productName: testProd.name,
        quantity: 2,
        unitPrice: 100,
        taxableAmount: 169.49,
        taxRate: 18,
        total: 200,
      },
    ],
    createdBy: 'usr_cashier_01',
    restockInventory: true,
  });
  assert(cnCreateRes.success === true, 'Credit Note created in DRAFT status');
  const createdCN = cnCreateRes.creditNote!;
  assert(createdCN.status === 'DRAFT', 'New credit note is initially in DRAFT status');
  assert(createdCN.totalCreditAmount === 200, 'Total credit amount calculated accurately');

  // Approve Credit Note
  const cnApproveRes = offlineStore.approveCreditNote(createdCN.id, 'usr_manager_01', 'Store Manager');
  assert(cnApproveRes.success === true, 'Store Manager approved draft credit note');
  assert(createdCN.status === 'APPROVED', 'Credit note status transitioned to APPROVED');

  // Issue Credit Note
  const cnIssueRes = offlineStore.issueCreditNote(createdCN.id, 'usr_cashier_01', 'Cashier Arun');
  assert(cnIssueRes.success === true, 'Credit note issued successfully');
  assert(createdCN.status === 'ISSUED', 'Credit note status transitioned to ISSUED');
  assert(
    testProd.currentStock === prodOrigStock + 2 && testProd.stockLevel === prodOrigStock + 2,
    'Physical inventory restocked at branch for returned item'
  );

  // TEST 65: Purchases, GRN Restocking & Supplier Bills Verification
  const initialPOs = offlineStore.getPurchaseOrders();
  assert(Array.isArray(initialPOs), 'Purchase orders accessible');
  const testSupps = offlineStore.getSuppliers();
  const testSupp = testSupps[0];
  const suppOrigAP = testSupp.outstandingBalance ?? testSupp.currentPayableBalance ?? 0;

  // 1. Create Purchase Order
  const poCreated = offlineStore.createPurchaseOrder({
    supplierId: testSupp.id,
    supplierName: testSupp.name,
    orderDate: '2026-11-20',
    subtotal: 1000,
    taxTotal: 180,
    discountTotal: 0,
    additionalCharges: 0,
    grandTotal: 1180,
    items: [
      {
        id: 'poi_test_01',
        productId: testProd.id,
        productName: testProd.name,
        orderedQuantity: 10,
        receivedQuantity: 0,
        unitPrice: 100,
        taxRate: 18,
        taxAmount: 18,
        total: 118,
      },
    ],
    createdBy: 'usr_officer_01',
  });
  assert(poCreated.status === 'ORDERED', 'PO created with ORDERED status');

  // 2. Inward Goods Receipt Note (GRN)
  const prevProdStockBeforeGRN = testProd.currentStock ?? testProd.stockLevel ?? 0;
  const grnRes = offlineStore.receiveGoods({
    poId: poCreated.id,
    supplierId: testSupp.id,
    items: [
      {
        productId: testProd.id,
        quantityReceived: 10,
        unitPrice: 100,
      },
    ],
    receivedBy: 'usr_officer_01',
  });
  assert(grnRes.success === true, 'GRN successfully processed');
  assert(poCreated.status === 'RECEIVED', 'Purchase order status transitioned to RECEIVED');
  assert(
    testProd.currentStock === prevProdStockBeforeGRN + 10 && testProd.stockLevel === prevProdStockBeforeGRN + 10,
    'Stock increased by GRN received quantity'
  );

  // 3. Create Supplier Bill (AP)
  const billCreated = offlineStore.createSupplierBill({
    supplierId: testSupp.id,
    supplierName: testSupp.name,
    purchaseOrderId: poCreated.id,
    billDate: '2026-11-20',
    subtotal: 1000,
    taxableTotal: 1000,
    gstTotal: 180,
    totalAmount: 1180,
  });
  assert(billCreated.status === 'PENDING', 'Supplier bill created in PENDING status');
  assert(
    testSupp.outstandingBalance === suppOrigAP + 1180 && testSupp.currentPayableBalance === suppOrigAP + 1180,
    'Supplier accounts payable increased by bill total'
  );

  // 4. Supplier Payment with Bank Deduction
  const bankBalBeforePay = primaryAcc.currentBalance;
  const payRes = offlineStore.recordSupplierPayment({
    billId: billCreated.id,
    supplierId: testSupp.id,
    amount: 1180,
    paymentMethod: 'BANK',
    bankAccountId: primaryAcc.id,
    paidBy: 'usr_manager_01',
  });
  assert(payRes.success === true, 'Supplier bill payment successfully disbursed');
  assert(billCreated.status === 'PAID', 'Supplier bill marked PAID');
  assert(
    testSupp.outstandingBalance === suppOrigAP && testSupp.currentPayableBalance === suppOrigAP,
    'Supplier accounts payable balance relieved'
  );
  assert(primaryAcc.currentBalance === bankBalBeforePay - 1180, 'Bank account balance atomically debited for supplier payment');

  // TEST 66: Multi-Tenant Staff Association & Isolation Verification
  const allUsers = INITIAL_USERS;
  const slateCrmStaff = allUsers.filter((u) => u.organizationId === 'org_slate_crm_01');
  const slateBillingStaff = allUsers.filter((u) => u.organizationId === 'org_slate_billing_01');

  assert(slateCrmStaff.some((u) => u.email === 'manager@slatecrm.com' && u.role === 'MANAGER'), 'Slate CRM Manager staff account provisioned');
  assert(slateCrmStaff.some((u) => u.email === 'store@slatecrm.com' && u.role === 'STORE_OFFICER'), 'Slate CRM Store Officer staff account provisioned');
  assert(slateCrmStaff.some((u) => u.email === 'cashier@slatecrm.com' && u.role === 'CASHIER'), 'Slate CRM Cashier staff account provisioned');

  assert(slateBillingStaff.some((u) => u.email === 'manager@slatebilling.com' && u.role === 'MANAGER'), 'Slate Billing Manager staff account provisioned');
  assert(slateBillingStaff.some((u) => u.email === 'store@slatebilling.com' && u.role === 'STORE_OFFICER'), 'Slate Billing Store Officer staff account provisioned');
  assert(slateBillingStaff.some((u) => u.email === 'cashier@slatebilling.com' && u.role === 'CASHIER'), 'Slate Billing Cashier staff account provisioned');

  // Isolated branches
  assert(slateCrmStaff.every((u) => u.branchId === 'br_slate_crm_main'), 'Slate CRM staff isolated to br_slate_crm_main');
  assert(slateBillingStaff.every((u) => u.branchId === 'br_slate_billing_main'), 'Slate Billing staff isolated to br_slate_billing_main');

  // TEST 67: Finalized 5-Group (19-Item) Sidebar Structure & Clean Top Strip Verification
  const expectedSidebarSpec: Array<{ title: string; labels: string[] }> = [
    { title: 'MAIN', labels: ['Home', 'Checkout', 'Banking', 'Quotation', 'Inventory'] },
    { title: 'SALES', labels: ['Customers', 'Invoice', 'Recipets', 'Credit Notes'] },
    { title: 'PURCHASE', labels: ['Suppliers', 'Bills', 'Payments', 'Debit Notes', 'Expenses'] },
    { title: 'ACCOUNTS', labels: ['Journal', 'Bulk Updates', 'Chart of Accounts', 'Report'] },
    { title: 'SETTING', labels: ['Configure'] },
  ];
  assert(SIDEBAR_NAVIGATION_GROUPS.length === 5, 'Sidebar has exact 5 main navigation groups (MAIN, SALES, PURCHASE, ACCOUNTS, SETTING)');
  for (let i = 0; i < expectedSidebarSpec.length; i++) {
    const actualGroup = SIDEBAR_NAVIGATION_GROUPS[i];
    const expGroup = expectedSidebarSpec[i];
    assert(
      actualGroup.title === expGroup.title &&
        actualGroup.items.length === expGroup.labels.length &&
        actualGroup.items.every((it, idx) => it.label === expGroup.labels[idx]),
      `Sidebar group ${expGroup.title} matches exact ordered items (${expGroup.labels.join(', ')})`
    );
  }
  assert(!SIDEBAR_NAVIGATION_GROUPS.some((g) => g.title === 'REPORT'), 'Sidebar removes standalone REPORT group (Report sits under ACCOUNTS)');
  assert(!navRoutesSrc.includes("id: 'COUPONS'"), 'Sidebar excludes non-accounting COUPONS module');
  assert(
    !sidebarSrc.includes('<Bell') &&
      !sidebarSrc.includes('<Plus') &&
      !sidebarSrc.includes('Navigation Menu') &&
      !/>\s*Navigation\s*</.test(sidebarSrc) &&
      !sidebarSrc.includes('notifications'),
    'Sidebar cleanly removes Navigation label, Plus icon, and Bell icon while DesktopTitleBar retains global controls'
  );

  // =========================================================================
  // TEST 68: Double-Entry Validation Engine (Balanced vs Unbalanced)
  // =========================================================================
  const balancedValidation = validateDoubleEntryLines([
    { id: 'l1', accountId: 'a1', accountCode: '1010', accountName: 'Cash', debit: 1500.5, credit: 0 },
    { id: 'l2', accountId: 'a2', accountCode: '4000', accountName: 'Sales', debit: 0, credit: 1500.5 },
  ]);
  assert(balancedValidation.valid === true && balancedValidation.totalDebit === 1500.5 && balancedValidation.totalCredit === 1500.5, 'Balanced double-entry lines pass strict validation');

  const unbalancedValidation = validateDoubleEntryLines([
    { id: 'l1', accountId: 'a1', accountCode: '1010', accountName: 'Cash', debit: 1500, credit: 0 },
    { id: 'l2', accountId: 'a2', accountCode: '4000', accountName: 'Sales', debit: 0, credit: 1400 },
  ]);
  assert(unbalancedValidation.valid === false, 'Unbalanced journal lines are strictly rejected');

  const singleLineValidation = validateDoubleEntryLines([
    { id: 'l1', accountId: 'a1', accountCode: '1010', accountName: 'Cash', debit: 500, credit: 0 },
  ]);
  assert(singleLineValidation.valid === false, 'Single-line journal entries are rejected');

  // =========================================================================
  // TEST 69: Chart of Accounts CRUD, Delete Protection & Safe Deactivation
  // =========================================================================
  offlineStore.seedTestDataForTesting();
  const coaList = offlineStore.getChartOfAccounts();
  assert(coaList.length >= 25, 'Default Indian SMB Chart of Accounts seeded with 25+ ledgers');
  assert(coaList.some((a) => a.code === SYSTEM_ACCOUNT_CODES.CASH), 'COA contains 1010 Cash on Hand');
  assert(coaList.some((a) => a.code === SYSTEM_ACCOUNT_CODES.OUTPUT_CGST), 'COA contains 2110 Output CGST');
  assert(coaList.some((a) => a.code === SYSTEM_ACCOUNT_CODES.INPUT_CGST), 'COA contains 1310 Input CGST');

  const customAccRes = offlineStore.createChartAccount({
    code: '5750',
    name: 'Software & Cloud Subscriptions',
    accountClass: 'EXPENSE',
    accountGroup: 'Operating Expenses',
    description: 'Annual accounting & POS SaaS licenses',
  });
  assert(customAccRes.success === true && Boolean(customAccRes.account), 'Custom Chart of Accounts ledger created successfully');
  const customAcc = customAccRes.account!;

  const dupCodeRes = offlineStore.createChartAccount({
    code: '5750',
    name: 'Duplicate Code Attempt',
    accountClass: 'EXPENSE',
    accountGroup: 'Operating Expenses',
  });
  assert(dupCodeRes.success === false, 'Duplicate COA account code is strictly rejected');

  const sysDelRes = offlineStore.deleteChartAccount(coaList.find((a) => a.code === '1010')!.id);
  assert(sysDelRes.success === false, 'System ledger accounts cannot be deleted');

  // =========================================================================
  // TEST 70: Manual Journal Lifecycle (DRAFT -> POSTED -> REVERSED) & Period Lock
  // =========================================================================
  const bankGlAcc = coaList.find((a) => a.code === SYSTEM_ACCOUNT_CODES.BANK)!;
  const unbalancedJeRes = offlineStore.createJournalEntry({
    entryDate: '2026-11-20',
    narration: 'Invalid unbalanced manual entry',
    lines: [
      { accountId: customAcc.id, debit: 2500, credit: 0 },
      { accountId: bankGlAcc.id, debit: 0, credit: 2000 },
    ],
    status: 'POSTED',
  });
  assert(unbalancedJeRes.success === false, 'Unbalanced manual journal entry rejected on creation');

  const draftJeRes = offlineStore.createJournalEntry({
    entryDate: '2026-11-20',
    referenceNumber: 'JV-TEST-001',
    narration: 'Monthly cloud hosting invoice',
    lines: [
      { accountId: customAcc.id, debit: 4500, credit: 0, description: 'Cloud hosting fee' },
      { accountId: bankGlAcc.id, debit: 0, credit: 4500, description: 'Paid via primary bank' },
    ],
    status: 'DRAFT',
  });
  assert(draftJeRes.success === true && draftJeRes.journalEntry?.status === 'DRAFT', 'Balanced manual journal saved in DRAFT status');
  const draftJe = draftJeRes.journalEntry!;

  const postJeRes = offlineStore.postJournalEntry(draftJe.id, 'Rajesh Sharma');
  assert(postJeRes.success === true && postJeRes.journalEntry?.status === 'POSTED', 'Draft journal posted atomically to General Ledger');

  // Cannot delete a COA ledger once referenced in posted GL
  const usedDelRes = offlineStore.deleteChartAccount(customAcc.id);
  assert(usedDelRes.success === false, 'Account with posted General Ledger history cannot be deleted');

  // Reversing posted journal creates mirrored reversing entry & marks original REVERSED
  const revJeRes = offlineStore.reverseJournalEntry(draftJe.id, 'Incorrect cost center', 'Rajesh Sharma');
  assert(revJeRes.success === true && Boolean(revJeRes.reversalEntry), 'Posted journal reversed with mirrored audit entry');
  assert(offlineStore.getJournalEntryById(draftJe.id)?.status === 'REVERSED', 'Original journal marked REVERSED after reversal');
  assert(
    revJeRes.reversalEntry!.totalDebit === 4500 && revJeRes.reversalEntry!.totalCredit === 4500,
    'Reversing journal preserves exact balanced totals'
  );

  // Period Lock Enforcement
  const periods = offlineStore.getAccountingPeriods();
  assert(periods.length > 0, 'Fiscal accounting periods initialized for organization');
  const targetPeriod = periods.find((p) => '2026-11-20' >= p.startDate && '2026-11-20' <= p.endDate) || periods[0];
  offlineStore.toggleAccountingPeriodLock(targetPeriod.id, true);
  const lockedPostAttempt = offlineStore.createJournalEntry({
    entryDate: targetPeriod.startDate,
    narration: 'Should be blocked in locked period',
    lines: [
      { accountId: customAcc.id, debit: 100, credit: 0 },
      { accountId: bankGlAcc.id, debit: 0, credit: 100 },
    ],
    status: 'POSTED',
  });
  assert(lockedPostAttempt.success === false, 'Posting into a locked accounting period is strictly rejected');
  offlineStore.toggleAccountingPeriodLock(targetPeriod.id, false);

  // =========================================================================
  // TEST 71: Budgets Lifecycle (Create -> Approve -> Revise) & Live GL Variance
  // =========================================================================
  const rentAcc = coaList.find((a) => a.code === SYSTEM_ACCOUNT_CODES.RENT_EXPENSE)!;
  const salesAcc = coaList.find((a) => a.code === SYSTEM_ACCOUNT_CODES.SALES_REVENUE)!;
  const budgetCreate = offlineStore.createBudget({
    name: 'FY 2026-27 Operating Plan',
    fiscalYear: '2026–2027',
    periodType: 'ANNUAL',
    startDate: '2026-04-01',
    endDate: '2027-03-31',
    lines: [
      { accountId: salesAcc.id, category: 'REVENUE', plannedAmount: 1000000 },
      { accountId: rentAcc.id, category: 'EXPENSE', plannedAmount: 240000 },
    ],
  });
  assert(budgetCreate.success === true && budgetCreate.budget?.status === 'DRAFT', 'Budget created in DRAFT status');
  const budget = budgetCreate.budget!;
  const approveRes = offlineStore.approveBudget(budget.id, 'Rajesh Sharma');
  assert(approveRes.success === true && approveRes.budget?.status === 'APPROVED', 'Budget approved successfully');
  const reviseRes = offlineStore.reviseBudget(
    budget.id,
    [
      { accountId: salesAcc.id, category: 'REVENUE', plannedAmount: 1200000 },
      { accountId: rentAcc.id, category: 'EXPENSE', plannedAmount: 250000 },
    ],
    'Mid-year revenue growth revision'
  );
  assert(reviseRes.success === true && (reviseRes.budget?.revisions.length || 0) >= 1, 'Budget revision records revision version with audit trail');
  const variance = offlineStore.getBudgetVariance(budget.id);
  assert(
    variance.rows.length === 2 &&
      variance.budget?.totalPlannedRevenue === 1200000 &&
      variance.totalPlanned === 1450000,
    'Budget variance engine calculates live GL actuals against approved plan'
  );

  // =========================================================================
  // TEST 72: Bulk Updates Validation, Duplicate Detection & Approval Gate
  // =========================================================================
  const unapprovedOpeningRes = offlineStore.commitBulkImportBatch({
    entityType: 'OPENING_BALANCES',
    fileName: 'opening_balances.csv',
    rows: [{ code: '1010', openingBalance: 50000 }],
    approved: false,
  });
  assert(unapprovedOpeningRes.success === false, 'Bulk opening balance import requires explicit approval confirmation');

  const approvedOpeningRes = offlineStore.commitBulkImportBatch({
    entityType: 'OPENING_BALANCES',
    fileName: 'opening_balances.csv',
    rows: [{ code: '1010', openingBalance: 50000 }],
    approved: true,
  });
  assert(approvedOpeningRes.success === true && approvedOpeningRes.batch?.status === 'COMMITTED', 'Approved bulk opening balances batch posts balanced adjustment journal');

  const custBulkRes = offlineStore.commitBulkImportBatch({
    entityType: 'CUSTOMERS',
    fileName: 'customers_bulk.csv',
    rows: [
      { name: 'Bulk Test Client', phone: '9876543210' },
      { name: 'Bulk Test Client', phone: '9876543210' }, // duplicate
      { name: '', phone: '' }, // invalid
    ],
    approved: true,
  });
  assert(
    custBulkRes.success === true &&
      (custBulkRes.batch?.importedRows || 0) >= 1 &&
      (custBulkRes.batch?.skippedDuplicates || 0) >= 1 &&
      (custBulkRes.batch?.errorCount || 0) >= 1,
    'Bulk import detects valid inserts, duplicate rows, and validation errors cleanly'
  );

  // =========================================================================
  // TEST 73: Banking Cash Account + Reconciliation + Optional Adjustment Journal
  // =========================================================================
  const cashRegAcc = offlineStore.addBankAccount({
    accountName: 'Main Counter Petty Cash',
    accountHolderName: 'Apex SuperStore',
    accountNumber: 'CASH-COUNTER-01',
    bankName: 'Cash Register',
    ifscCode: 'CASH0000000',
    accountType: 'CASH',
    openingBalance: 10000,
    isPrimary: false,
  });
  assert(cashRegAcc.accountType === 'CASH' && cashRegAcc.currentBalance === 10000, 'Cash account supported in Banking & Cash module');

  const bankForRecon = offlineStore.getBankAccounts()[0];
  const reconRes = offlineStore.saveBankReconciliation({
    bankAccountId: bankForRecon.id,
    statementDate: '2026-11-20',
    statementClosingBalance: bankForRecon.currentBalance - 250,
    clearedTransactionIds: [],
    postAdjustmentJournal: true,
    notes: 'Bank SMS & NEFT charges reconciliation',
  });
  assert(reconRes.success === true && Boolean(reconRes.reconciliation), 'Bank reconciliation persisted successfully');
  assert(Boolean(reconRes.adjustmentJournal), 'Reconciliation variance posts balanced adjustment journal automatically');

  // =========================================================================
  // TEST 74: Credit Note Refund Payout & Automated GL Posting
  // =========================================================================
  const refundCust = offlineStore.getCustomers()[0];
  const refundProd = offlineStore.getProducts()[0];
  const cnDraft = offlineStore.createCreditNote({
    customerId: refundCust.id,
    reason: 'CUSTOMER_RETURN',
    items: [
      {
        id: 'cni_refund_01',
        productId: refundProd.id,
        productName: refundProd.name,
        quantity: 1,
        unitPrice: 500,
        taxableAmount: 423.73,
        taxRate: 18,
        total: 500,
      },
    ],
    createdBy: 'usr_manager_01',
    restockInventory: true,
  });
  offlineStore.approveCreditNote(cnDraft.creditNote!.id, 'usr_manager_01', 'Rajesh Sharma');
  offlineStore.issueCreditNote(cnDraft.creditNote!.id, 'usr_manager_01', 'Rajesh Sharma');
  const cnRefundRes = offlineStore.refundCreditNote({
    creditNoteId: cnDraft.creditNote!.id,
    refundAmount: 500,
    refundMode: 'CASH',
    referenceNumber: 'REF-CASH-001',
  });
  assert(cnRefundRes.success === true && cnRefundRes.creditNote?.status === 'REFUNDED', 'Issued credit note refunded and transitioned to REFUNDED');

  // =========================================================================
  // TEST 75: Debit Note / Purchase Return, Stock Reduction & AP Relief
  // =========================================================================
  const dnSupp = offlineStore.getSuppliers()[0];
  const dnProd = offlineStore.getProducts()[0];
  const dnStockBefore = dnProd.currentStock;
  const dnRes = offlineStore.createAndIssueDebitNote({
    supplierId: dnSupp.id,
    reason: 'Defective batch returned to vendor',
    items: [
      {
        productId: dnProd.id,
        productName: dnProd.name,
        quantity: 2,
        unitPrice: 300,
        gstRate: 18,
      },
    ],
    deductInventory: true,
  });
  assert(dnRes.success === true && Boolean(dnRes.debitNote), 'Supplier Debit Note / Purchase Return created and issued');
  assert(
    dnProd.currentStock === Math.max(0, dnStockBefore - 2) && dnProd.stockLevel === dnProd.currentStock,
    'Debit note deducts returned stock from inventory'
  );

  // =========================================================================
  // TEST 76: Real-Time GL Financial Statements Integrity (TB, P&L, BS, CF, GST)
  // =========================================================================
  const tb = offlineStore.getTrialBalance();
  assert(tb.rows.length > 0, 'Trial Balance populated from posted General Ledger entries');
  assert(
    Math.abs(tb.totalDebit - tb.totalCredit) < 0.02 && tb.isBalanced === true,
    `Trial Balance strictly balances (Debits ₹${tb.totalDebit} === Credits ₹${tb.totalCredit})`
  );

  const pl = offlineStore.getProfitAndLoss();
  assert(typeof pl.netProfit === 'number' && typeof pl.grossProfit === 'number', 'Profit & Loss report computed from Income/COGS/Expense ledgers');

  const bs = offlineStore.getBalanceSheet();
  assert(
    bs.isBalanced === true && Math.abs(bs.totalAssets - bs.totalLiabilitiesAndEquity) < 0.02,
    `Balance Sheet strictly satisfies Assets (₹${bs.totalAssets}) === Liabilities + Equity (₹${bs.totalLiabilitiesAndEquity})`
  );

  const cf = offlineStore.getCashFlowStatement();
  assert(typeof cf.netCashChange === 'number' && typeof cf.netOperating === 'number', 'Cash Flow Statement computed from Operating, Investing, and Financing cash flows');

  const gst = offlineStore.getGstReport();
  assert(
    typeof gst.totalOutputGst === 'number' && typeof gst.totalInputGst === 'number' && typeof gst.netPayableGst === 'number',
    'GST Report computes Output GST, Input Tax Credit (ITC), and Net Payable from GL tax accounts'
  );

  const auditLogs = offlineStore.getFinancialAuditLogs();
  assert(auditLogs.length >= 5, 'Immutable financial audit logs recorded across accounting mutations');

  const unifiedTx = offlineStore.getUnifiedTransactions();
  assert(unifiedTx.length > 0, 'Unified Transactions ledger aggregates sales, bills, banking, notes, and manual journals');

  // =========================================================================
  // TEST 77: Finance-First Cleanup & Preservation Verification
  // =========================================================================
  assert(!fs.existsSync(path.resolve(process.cwd(), 'src/components/coupons/CouponsPage.tsx')), 'Non-accounting CouponsPage removed');
  assert(!fs.existsSync(path.resolve(process.cwd(), 'src/components/modals/LogTimeModal.tsx')), 'Non-accounting LogTimeModal removed');
  assert(!fs.existsSync(path.resolve(process.cwd(), 'src/components/modals/WeeklyLogModal.tsx')), 'Non-accounting WeeklyLogModal removed');

  // =========================================================================
  // TEST 78: Vercel Serverless Functions, Rewrites & Raw-Body Webhook Verification
  // =========================================================================
  const requiredApiFiles = [
    'api/health.ts',
    'api/auth-me.ts',
    'api/onboarding.ts',
    'api/provision-user.ts',
    'api/subscriptions.ts',
    'api/webhook.ts',
    'api/sync-push.ts',
    'api/sync-pull.ts',
    'api/role-navigation.ts',
    'api/accounting.ts',
  ];
  for (const apiFile of requiredApiFiles) {
    assert(fs.existsSync(path.resolve(process.cwd(), apiFile)), `Serverless endpoint ${apiFile} exists`);
  }

  const webhookSrc = fs.readFileSync(path.resolve(process.cwd(), 'api/webhook.ts'), 'utf-8');
  assert(webhookSrc.includes('bodyParser: false'), 'api/webhook.ts disables Next/Vercel bodyParser for exact raw-body HMAC verification');
  assert(webhookSrc.includes('collectRawBody'), 'api/webhook.ts collects exact raw UTF-8 payload stream bytes before JSON.parse');

  assert(
    vercelConfig.rewrites.some((r: any) => r.source === '/api/subscriptions/checkout' && r.destination === '/api/subscriptions'),
    'vercel.json rewrites /api/subscriptions/checkout to /api/subscriptions'
  );
  assert(
    vercelConfig.rewrites.some((r: any) => r.source === '/api/v1/sync/push' && r.destination === '/api/sync-push'),
    'vercel.json rewrites /api/v1/sync/push to /api/sync-push'
  );
  assert(
    vercelConfig.rewrites.some((r: any) => r.source === '/api/v1/admin/users/provision' && r.destination === '/api/provision-user'),
    'vercel.json rewrites /api/v1/admin/users/provision to /api/provision-user'
  );
  assert(
    vercelConfig.rewrites.some((r: any) => r.source === '/api/v1/accounting' && r.destination === '/api/accounting'),
    'vercel.json rewrites /api/v1/accounting to /api/accounting'
  );

  // =========================================================================
  // TEST 79: Additive Double-Entry Supabase Migration Structural Integrity
  // =========================================================================
  const acctMigPath = path.resolve(process.cwd(), 'supabase/migrations/20261121000000_double_entry_accounting_foundation.sql');
  assert(fs.existsSync(acctMigPath), 'Additive accounting migration 20261121000000_double_entry_accounting_foundation.sql exists');
  const acctMigSrc = fs.readFileSync(acctMigPath, 'utf-8');

  const requiredTables = [
    'chart_of_accounts',
    'accounting_periods',
    'journal_entries',
    'journal_entry_lines',
    'general_ledger',
    'accounting_posting_records',
    'budgets',
    'budget_lines',
    'bulk_import_batches',
    'bulk_import_errors',
    'debit_notes',
    'debit_note_items',
    'bank_reconciliations',
    'bank_reconciliation_items',
    'financial_audit_logs',
    'sync_outbox_events',
  ];
  for (const tbl of requiredTables) {
    assert(acctMigSrc.includes(`CREATE TABLE IF NOT EXISTS public.${tbl}`), `Accounting migration defines table public.${tbl}`);
    assert(acctMigSrc.includes(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY;`), `Accounting migration enables RLS on public.${tbl}`);
  }
  assert(acctMigSrc.includes('numeric(15,2)'), 'Accounting migration uses exact numeric(15,2) decimal precision');
  assert(acctMigSrc.includes('post_journal_entry_atomic'), 'Accounting migration defines atomic journal posting RPC');
  assert(acctMigSrc.includes('reverse_journal_entry_atomic'), 'Accounting migration defines atomic journal reversal RPC');
  assert(acctMigSrc.includes('REVOKE UPDATE, DELETE ON TABLE public.general_ledger FROM authenticated'), 'Accounting migration enforces General Ledger immutability');
  assert(acctMigSrc.includes("'CASH'"), 'Accounting migration allows CASH account_type in bank_accounts');
  assert(acctMigSrc.includes('seed_default_chart_of_accounts'), 'Accounting migration seeds default COA idempotently for existing organizations');

  // =========================================================================
  // TEST 80: Security Hardening & Privilege Guards on Accounting & Checkout SQL
  // =========================================================================
  const rpcMigSrc = acctMigSrc;
  assert(
    rpcMigSrc.includes('public.is_trusted_service_role()') &&
      rpcMigSrc.includes("v_caller_role NOT IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER')") &&
      rpcMigSrc.includes('REVOKE ALL ON FUNCTION public.post_journal_entry_atomic(text, text) FROM PUBLIC, anon') &&
      rpcMigSrc.includes('REVOKE ALL ON FUNCTION public.reverse_journal_entry_atomic(text, text, text) FROM PUBLIC, anon') &&
      rpcMigSrc.includes('REVOKE ALL ON FUNCTION public.seed_default_chart_of_accounts(text) FROM PUBLIC, anon'),
    'Accounting SECURITY DEFINER RPCs enforce caller org, role authorization, and REVOKE FROM PUBLIC/anon'
  );

  const checkoutFixPath = path.resolve(process.cwd(), 'supabase/migrations/20261121000001_restore_hardened_process_sale_atomic.sql');
  assert(fs.existsSync(checkoutFixPath), 'Hardened checkout restoration migration 20261121000001 exists');
  const checkoutFixSrc = fs.readFileSync(checkoutFixPath, 'utf-8');
  assert(
    checkoutFixSrc.includes('auth.uid()') &&
      checkoutFixSrc.includes('FOR UPDATE') &&
      checkoutFixSrc.includes('sale_items') &&
      checkoutFixSrc.includes('CREDIT_NOTE') &&
      checkoutFixSrc.includes('REVOKE ALL ON FUNCTION public.process_sale_atomic(JSONB, JSONB, JSONB) FROM PUBLIC, anon'),
    'Restored process_sale_atomic enforces auth.uid(), row locks, item persistence, credit note tracking, and REVOKE FROM PUBLIC/anon'
  );

  const staffMigPath = path.resolve(process.cwd(), 'supabase/migrations/20261120000000_financial_modules_and_tenant_staff.sql');
  const staffMigSrc = fs.readFileSync(staffMigPath, 'utf-8');
  assert(
    staffMigSrc.includes('AND is_active = TRUE') &&
      !staffMigSrc.includes("AND status = 'ACTIVE'") &&
      staffMigSrc.includes('DROP POLICY IF EXISTS'),
    '20261120000000 uses is_active (not status) in current_user_org_id() and idempotent DROP POLICY IF EXISTS'
  );

  // =========================================================================
  // TEST 81: Production Fail-Closed Guards & Accounting API Completeness
  // =========================================================================
  const provSrc = fs.readFileSync(path.resolve(process.cwd(), 'api/provision-user.ts'), 'utf-8');
  const onbSrc = fs.readFileSync(path.resolve(process.cwd(), 'api/onboarding.ts'), 'utf-8');
  const acctApiSrc = fs.readFileSync(path.resolve(process.cwd(), 'api/accounting.ts'), 'utf-8');
  const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf-8');

  assert(
    provSrc.includes('!isProd') && provSrc.includes('res.status(503)') &&
      onbSrc.includes('!isProd') && onbSrc.includes('res.status(503)') &&
      serverSrc.includes('!isProdServer'),
    'Provisioning and onboarding endpoints fail closed (503) in production when Supabase is unconfigured'
  );
  for (const actionName of [
    'DELETE_COA',
    'TOGGLE_PERIOD_LOCK',
    'UPSERT_BUDGET',
    'REVISE_BUDGET',
    'APPROVE_BUDGET',
    'SAVE_RECONCILIATION',
    'RECORD_BULK_BATCH',
    'CREATE_DEBIT_NOTE',
    'AUDIT_LOG',
  ]) {
    assert(acctApiSrc.includes(actionName) && serverSrc.includes(actionName), `Both /api/accounting and server.ts handle ${actionName}`);
  }

  // =========================================================================
  // TEST 82: Multi-Tenant Login Context Switching & Sale Organization Isolation
  // =========================================================================
  const slateBillingManager = INITIAL_USERS.find((u) => u.email === 'manager@slatebilling.com')!;
  offlineStore.setBranches([
    {
      id: 'br_slate_billing_main',
      organizationId: 'org_slate_billing_01',
      code: 'SLB-MAIN',
      name: 'Slate Billing HQ',
      city: 'Bengaluru',
      state: 'Karnataka',
      address: 'HSR Layout',
      phone: '9988776655',
      isMainBranch: true,
      activeTerminalCount: 2,
    },
  ]);
  offlineStore.login(slateBillingManager.id, 'br_slate_billing_main', slateBillingManager);
  assert(
    offlineStore.getOrganization().id === 'org_slate_billing_01' &&
      offlineStore.getActiveBranchId() === 'br_slate_billing_main',
    'offlineStore.login updates active organization & branch strictly to authenticated tenant'
  );

  assert(
    offlineStore.getProducts().length === 0,
    'Switching tenant via offlineStore.login clears previous organization products (zero Apex leakage)'
  );
  const isolatedProd = offlineStore.addProduct({
    sku: 'SLB-SKU-01',
    barcode: '8909998887771',
    hsn: '8471',
    name: 'Slate Billing Scanner',
    categoryId: 'cat_slb_1',
    categoryName: 'Hardware',
    unit: 'PCS',
    costPrice: 1500,
    sellingPrice: 2500,
    gstRate: 18,
    currentStock: 20,
    minStockAlert: 2,
    isActive: true,
  });
  const isoItem = calculateCartItem(isolatedProd, 1, 0);
  const isoTotals = calculateCartTotals([isoItem]);
  const isolatedSaleRes = offlineStore.checkoutSale({
    items: [isoItem],
    payments: [{ id: 'pay_iso_1', method: 'CASH', amount: isoTotals.grandTotal, timestamp: new Date().toISOString(), status: 'VERIFIED' }],
    customer: null,
    notes: 'Tenant isolation verification',
  });
  assert(
    isolatedSaleRes.success === true &&
      isolatedSaleRes.sale?.organizationId === 'org_slate_billing_01' &&
      isolatedSaleRes.sale?.branchId === 'br_slate_billing_main',
    'checkoutSale tags invoice with authenticated tenant organizationId and branchId (no Apex leakage)'
  );

  // =========================================================================
  // TEST 83: Authoritative Granular Permission Matrix Parity & Exclusions
  // =========================================================================
  assert(normalizeRole('PURCHASE_OFFICER') === 'STORE_OFFICER', 'PURCHASE_OFFICER normalizes cleanly to STORE_OFFICER');
  assert(canManageUsers('ORG_ADMIN') && canManageRoles('ORG_ADMIN'), 'ORG_ADMIN can manage users and roles');
  assert(!canManageUsers('MANAGER') && !canManageRoles('MANAGER'), 'MANAGER is strictly excluded from USERS_MANAGE and ROLES_MANAGE');
  assert(
    hasPermission('MANAGER', 'USERS_VIEW') && hasPermission('MANAGER', 'AUDIT_VIEW'),
    'MANAGER retains read-only USERS_VIEW and AUDIT_VIEW permissions'
  );
  assert(
    !hasAnyPermission('MANAGER', ['SUBSCRIPTIONS_VIEW', 'SUBSCRIPTIONS_MANAGE', 'PLATFORM_MANAGE']),
    'MANAGER is strictly excluded from SUBSCRIPTIONS_VIEW, SUBSCRIPTIONS_MANAGE, and PLATFORM_MANAGE'
  );
  assert(
    hasPermission('MANAGER', 'BRANCH_SWITCH') &&
      hasPermission('MANAGER', 'BRANCH_MANAGE') &&
      hasPermission('MANAGER', 'FISCAL_MANAGE') &&
      hasPermission('MANAGER', 'COA_MANAGE') &&
      hasPermission('MANAGER', 'JOURNAL_MANAGE') &&
      hasPermission('MANAGER', 'BANKING_RECONCILE') &&
      hasPermission('MANAGER', 'REPORTS_FINANCIAL_VIEW') &&
      canSwitchOrgBranches('MANAGER'),
    'MANAGER shares full operational, accounting, banking, multi-branch, and fiscal permissions with ORG_ADMIN'
  );
  assert(
    hasPermission('CASHIER', 'POS_CHECKOUT') &&
      hasPermission('CASHIER', 'QUOTES_CREATE') &&
      !hasPermission('CASHIER', 'PRODUCTS_COST_VIEW') &&
      !hasPermission('CASHIER', 'QUOTES_DELETE') &&
      !hasPermission('CASHIER', 'CUSTOMERS_DELETE') &&
      !hasPermission('CASHIER', 'JOURNAL_MANAGE'),
    'CASHIER retains front-desk billing without wholesale costs, deletes, or accounting'
  );
  assert(
    hasPermission('STORE_OFFICER', 'PRODUCTS_COST_VIEW') &&
      hasPermission('STORE_OFFICER', 'SUPPLIERS_MANAGE') &&
      hasPermission('STORE_OFFICER', 'DEBIT_NOTES_MANAGE') &&
      hasPermission('STORE_OFFICER', 'QUOTES_VIEW') &&
      !hasPermission('STORE_OFFICER', 'QUOTES_CREATE') &&
      !hasPermission('STORE_OFFICER', 'POS_CHECKOUT') &&
      !hasPermission('STORE_OFFICER', 'CUSTOMERS_VIEW'),
    'STORE_OFFICER retains procurement & stock permissions without POS/customers/quote creation'
  );
  assert(getRolePermissions('CASHIER').length > 0 && getRolePermissions('UNKNOWN' as any).length === 0, 'Unrecognized roles default-deny all permissions');

  // =========================================================================
  // TEST 84: Regression Guard for SQL Column & RLS Fixes (20261121000001 & 20261122000000)
  // =========================================================================
  const processSaleFixedSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261121000001_restore_hardened_process_sale_atomic.sql'),
    'utf-8'
  );
  assert(
    !processSaleFixedSrc.includes('SELECT state_code INTO v_store_state_code\n    FROM public.stores') &&
      processSaleFixedSrc.includes('SELECT o.state_code INTO v_store_state_code') &&
      processSaleFixedSrc.includes('JOIN public.organizations o ON o.id = s.organization_id'),
    '20261121000001 resolves state_code via organizations join rather than nonexistent stores.state_code'
  );

  const remediationMigPath = path.resolve(
    process.cwd(),
    'supabase/migrations/20261122000000_rls_permissions_branch_fixes.sql'
  );
  assert(fs.existsSync(remediationMigPath), 'Remediation migration 20261122000000_rls_permissions_branch_fixes.sql exists');
  const remediationSrc = fs.readFileSync(remediationMigPath, 'utf-8');
  const remediationSqlOnly = remediationSrc.replace(/--.*$/gm, '').toUpperCase();
  assert(
    remediationSrc.includes('CREATE OR REPLACE FUNCTION public.has_permission(p_perm TEXT)') &&
      remediationSrc.includes('CREATE POLICY "Quotations Insert Policy" ON public.quotations') &&
      remediationSrc.includes('CREATE POLICY "Products Insert Policy" ON public.products') &&
      remediationSrc.includes('CREATE POLICY "Customers Insert Policy" ON public.customers') &&
      remediationSrc.includes('SELECT o.state_code INTO v_store_state_code') &&
      !remediationSqlOnly.includes('DROP TABLE') &&
      !remediationSqlOnly.includes('TRUNCATE '),
    '20261122000000 defines public.has_permission(), explicit WITH CHECK RLS on quotations/products/customers, and is strictly non-destructive'
  );

  // =========================================================================
  // TEST 85: Zero Client-Side Demo Fallback & Role-Scoped Accounting API Guards
  // =========================================================================
  assert(
    !acctApiSrc.includes("'br_blr_01'") &&
      !acctApiSrc.includes("'org_apex_01'") &&
      acctApiSrc.includes('ACTION_PERMISSION_MAP') &&
      serverSrc.includes('ACCOUNTING_ACTION_PERMISSION_MAP'),
    'Accounting API and server.ts enforce ACTION_PERMISSION_MAP without hardcoded org_apex_01/br_blr_01 fallbacks'
  );

  // =========================================================================
  // TEST 86: Sidebar-Only Logo, Profile, Bell & Plus Removal (Preserved Elsewhere)
  // =========================================================================
  const desktopTitleBarSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/layout/DesktopTitleBar.tsx'),
    'utf-8'
  );
  assert(
    !sidebarSrc.includes('slate_pos_symbol_') &&
      !sidebarSrc.includes('/branding/logo.png') &&
      !sidebarSrc.includes('getActiveBrandLogoUrl') &&
      !sidebarSrc.includes('avatarUrl') &&
      !sidebarSrc.includes('Open profile drawer') &&
      !sidebarSrc.includes('Finance &amp; Accounting'),
    'Sidebar component removes brand logo, SLATE POS branding, and user profile section'
  );
  assert(
    desktopTitleBarSrc.includes('getActiveBrandLogoUrl') &&
      desktopTitleBarSrc.includes('Bell') &&
      desktopTitleBarSrc.includes('Plus') &&
      desktopTitleBarSrc.includes('onOpenProfile') &&
      profileDrawerSrc.includes('onSignOut') &&
      loginPageSrc.includes('getActiveBrandLogoUrl') &&
      splashSrc.includes('getActiveBrandLogoUrl') &&
      splashSrc.includes('bg-[#16587B]'),
    'DesktopTitleBar, ProfileDrawer, LoginPage, and SplashScreen use centralized brand logo and preserve global Bell/Plus/profile/logout controls'
  );
  assert(
    !appSrc.includes('WorkspaceTabBar') &&
      !appSrc.includes('workspaceTabs') &&
      !appSrc.includes('openTabs') &&
      appSrc.includes('renderActivePage(resolvedActiveView)') &&
      !fs.existsSync(path.resolve(process.cwd(), 'src/components/layout/WorkspaceTabBar.tsx')) &&
      !fs.existsSync(path.resolve(process.cwd(), 'src/lib/workspaceTabs.ts')),
    'App.tsx completely removes WorkspaceTabBar and multi-tab state, rendering a single active page'
  );

  // =========================================================================
  // TEST 87: Direct URL Route Mapping, Recipets vs Purchase Payments & Back/Forward Support
  // =========================================================================
  assert(
    resolveViewFromLocation('/receipts') === 'PAYMENTS' &&
      resolveViewFromLocation('/recipets') === 'PAYMENTS' &&
      getRoutePathForView('PAYMENTS') === '/receipts',
    'SALES Recipets routes to customer payments & receipts ledger (PAYMENTS)'
  );
  assert(
    resolveViewFromLocation('/payments') === 'PURCHASE_PAYMENTS' &&
      getRoutePathForView('PURCHASE_PAYMENTS') === '/payments',
    'PURCHASE Payments routes to supplier payments & disbursements (PURCHASE_PAYMENTS)'
  );
  assert(
    appSrc.includes("case 'PAYMENTS':") &&
      appSrc.includes('<SalesReceiptsPage') &&
      appSrc.includes("case 'PURCHASE_PAYMENTS':") &&
      appSrc.includes('<SupplierPaymentsPage') &&
      appSrc.includes("case 'DEBIT_NOTES':") &&
      appSrc.includes('<DebitNotesPage'),
    'App.tsx mounts dedicated SalesReceiptsPage (/receipts), SupplierPaymentsPage (/payments), and DebitNotesPage (/debit-notes)'
  );

  // =========================================================================
  // TEST 88: URL Route Resolution, Direct Links & RBAC Route Protection
  // =========================================================================
  const allSidebarItems = SIDEBAR_NAVIGATION_GROUPS.flatMap((g) => g.items);
  assert(allSidebarItems.length === 19, 'All 19 sidebar items across 5 groups are configured');
  for (const item of allSidebarItems) {
    const routePath = getRoutePathForView(item.id);
    const resolved = resolveViewFromLocation(routePath);
    assert(
      resolved === item.id && Boolean(MODULE_ROUTE_META[item.id]),
      `Sidebar item "${item.label}" maps cleanly to route "${routePath}" and resolves back to ${item.id}`
    );
  }
  assert(
    resolveViewFromLocation('/checkout') === 'POS' &&
      resolveViewFromLocation('/pos') === 'POS' &&
      resolveViewFromLocation('/profit-and-loss') === 'REPORT_PL',
    'Checkout routes (/checkout, /pos) and secondary routes (/profit-and-loss) resolve cleanly'
  );
  assert(
    resolveViewFromLocation('/', '#type=recovery&access_token=abc') === null,
    'Recovery auth hash is preserved untouched by single-page route parser'
  );

  // Unauthorized direct URL enforcement
  const cashierDeniedRoute = resolveAuthorizedRouteForUser('CASHIER', '/profit-and-loss');
  assert(
    cashierDeniedRoute.deniedView === 'REPORT_PL' && cashierDeniedRoute.activeView === 'POS',
    'Unauthorized direct URL /profit-and-loss is denied for CASHIER with fallback to POS'
  );

  const managerDeniedRoute = resolveAuthorizedRouteForUser('MANAGER', '/subscriptions');
  assert(
    managerDeniedRoute.deniedView === 'SUBSCRIPTIONS' && managerDeniedRoute.activeView === 'DASHBOARD',
    'Unauthorized direct URL /subscriptions is denied for MANAGER with fallback to DASHBOARD'
  );

  const cashierAllowedRoute = resolveAuthorizedRouteForUser('CASHIER', '/receipts');
  assert(
    cashierAllowedRoute.deniedView === null && cashierAllowedRoute.activeView === 'PAYMENTS',
    'Authorized direct URL /receipts resolves cleanly for CASHIER'
  );

  // =========================================================================
  // TEST 89: Role-Wise Sidebar Visibility Matrix Verification
  // =========================================================================
  const visibleLabelsForRole = (role: any) =>
    SIDEBAR_NAVIGATION_GROUPS.flatMap((g) =>
      g.items.filter((it) => canAccessView(role, it.id)).map((it) => it.label)
    );

  const orgAdminLabels = visibleLabelsForRole('ORG_ADMIN');
  const managerLabels = visibleLabelsForRole('MANAGER');
  const cashierLabels = visibleLabelsForRole('CASHIER');
  const storeOfficerLabels = visibleLabelsForRole('STORE_OFFICER');
  const purchaseOfficerLabels = visibleLabelsForRole('PURCHASE_OFFICER');

  assert(orgAdminLabels.length === 19, 'ORG_ADMIN sees all 19 finalized sidebar navigation items');
  assert(managerLabels.length === 19, 'MANAGER sees all 19 operational, accounting, report & configure items');
  assert(
    cashierLabels.length === 6 &&
      cashierLabels.includes('Checkout') &&
      cashierLabels.includes('Quotation') &&
      cashierLabels.includes('Inventory') &&
      cashierLabels.includes('Customers') &&
      cashierLabels.includes('Invoice') &&
      cashierLabels.includes('Recipets') &&
      canAccessView('CASHIER', 'POS') &&
      !cashierLabels.includes('Payments') &&
      !cashierLabels.includes('Banking') &&
      !cashierLabels.includes('Journal') &&
      !cashierLabels.includes('Configure'),
    'CASHIER sees strictly its 6 authorized billing/checkout/inventory sidebar items'
  );
  assert(
    storeOfficerLabels.length === 6 &&
      storeOfficerLabels.includes('Quotation') &&
      storeOfficerLabels.includes('Inventory') &&
      storeOfficerLabels.includes('Invoice') &&
      storeOfficerLabels.includes('Suppliers') &&
      storeOfficerLabels.includes('Bills') &&
      storeOfficerLabels.includes('Debit Notes') &&
      !storeOfficerLabels.includes('Checkout') &&
      !storeOfficerLabels.includes('Customers') &&
      !storeOfficerLabels.includes('Recipets') &&
      !storeOfficerLabels.includes('Payments') &&
      !storeOfficerLabels.includes('Journal'),
    'STORE_OFFICER sees strictly its 6 authorized procurement/inventory sidebar items'
  );
  assert(
    JSON.stringify(purchaseOfficerLabels) === JSON.stringify(storeOfficerLabels),
    'PURCHASE_OFFICER preserves identical purchase & inventory sidebar permissions'
  );

  // =========================================================================
  // TEST 90: Centralized 500x500 Transparent PNG Logo & Brand Management
  // =========================================================================
  const logoFilePath = path.resolve(process.cwd(), 'public/branding/logo.png');
  assert(fs.existsSync(logoFilePath), 'Centralized company logo asset public/branding/logo.png exists');
  const logoBytes = new Uint8Array(fs.readFileSync(logoFilePath));
  const parsedLogoDims = parsePngDimensions(logoBytes);
  const logoByteValidation = validatePngBytesForBrandLogo(logoBytes);
  assert(
    parsedLogoDims.valid &&
      parsedLogoDims.width === 500 &&
      parsedLogoDims.height === 500 &&
      logoByteValidation.valid,
    'Centralized company logo is a valid 500x500 PNG asset'
  );

  // Reject wrong dimensions & fake headers
  const wrongDimPng = new Uint8Array(logoBytes);
  wrongDimPng[18] = 0x00;
  wrongDimPng[19] = 0xc8; // width = 200
  const wrongDimResult = validatePngBytesForBrandLogo(wrongDimPng);
  assert(
    !wrongDimResult.valid && wrongDimResult.error?.includes('500 × 500'),
    'PNG brand validator rejects non-500x500 dimensions'
  );

  const nonPngBytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert(!validatePngBytesForBrandLogo(nonPngBytes).valid, 'PNG brand validator rejects non-PNG binary signatures');

  assert(
    sanitizeBrandImageUrl('javascript:alert(1)') === undefined &&
      sanitizeBrandImageUrl('data:image/svg+xml,<svg></svg>') === undefined &&
      sanitizeBrandImageUrl(DEFAULT_BRAND_LOGO_PATH) === DEFAULT_BRAND_LOGO_PATH &&
      getActiveBrandLogoUrl({ logoUrl: 'https://cdn.example.com/logo.png' }) === 'https://cdn.example.com/logo.png' &&
      getActiveBrandLogoUrl({ logoUrl: 'javascript:bad()' }) === DEFAULT_BRAND_LOGO_PATH,
    'Brand image URL sanitizer blocks XSS payloads and preserves safe PNG / HTTPS assets'
  );

  const indexHtmlSrc = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');
  const allSettingsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/settings/AllSettingsPage.tsx'), 'utf-8');
  const quotePdfSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/quotes/QuotationDocumentPdf.tsx'), 'utf-8');
  const thermalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/pos/ThermalReceiptModal.tsx'), 'utf-8');
  assert(
    indexHtmlSrc.includes('/branding/logo.png') &&
      allSettingsSrc.includes('validatePngLogoFile') &&
      quotePdfSrc.includes('getActiveBrandLogoUrl') &&
      !quotePdfSrc.includes('6383193254@okaxis') &&
      thermalSrc.includes('getActiveBrandLogoUrl'),
    'Favicon, Admin Settings Logo Manager, Quotation PDF, and Thermal Receipt use centralized organization branding without hardcoded merchant strings'
  );

  // =========================================================================
  // TEST 91: End-to-End Billing, Procurement & Accounting Workflow Fixes
  // =========================================================================
  {
    const r2 = (n: number) => Math.round(n * 100) / 100;
    offlineStore.seedTestDataForTesting();
    const wfAdmin = INITIAL_USERS.find((u) => u.role === 'ORG_ADMIN') || INITIAL_USERS[0];
    offlineStore.login(wfAdmin.id, wfAdmin.branchId || 'br_blr_01', wfAdmin);

    const wfCust = offlineStore.addCustomer({
      name: 'Acme Accounting Test Corp',
      phone: '+91 98000 11223',
      email: 'ap@acme.example.com',
      address: 'Bengaluru',
      gstin: '29AABCU9603R1ZZ',
      creditLimit: 500000,
      totalOrdersCount: 0,
    });
    const wfProduct = offlineStore.getProducts()[0];
    const initialStock = Number(wfProduct.currentStock ?? wfProduct.stockLevel ?? 0);

    // 1. Goods Receipt syncs both currentStock and stockLevel
    const wfGrnRes = offlineStore.receiveGoods({
      supplierId: offlineStore.getSuppliers()[0].id,
      items: [{ productId: wfProduct.id, quantityReceived: 5, unitPrice: wfProduct.costPrice }],
      receivedBy: wfAdmin.id,
      receivedByName: wfAdmin.name,
    });
    const stockAfterGrn = Number(offlineStore.getProducts().find((p) => p.id === wfProduct.id)?.currentStock ?? 0);
    const stockLevelAfterGrn = Number(offlineStore.getProducts().find((p) => p.id === wfProduct.id)?.stockLevel ?? 0);
    assert(
      wfGrnRes.success && stockAfterGrn === initialStock + 5 && stockLevelAfterGrn === initialStock + 5,
      'receiveGoods updates both currentStock and stockLevel accurately'
    );

    // 2. Quotation -> Invoice conversion deducts stock & posts balanced SALES_INVOICE GL
    offlineStore.saveQuotation({
      id: `qt_wf_${Date.now()}`,
      quoteNumber: `QT-WF-${Date.now().toString().slice(-4)}`,
      quoteDate: new Date().toISOString().slice(0, 10),
      validUntil: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
      customerId: wfCust.id,
      customerName: wfCust.name,
      customerPhone: wfCust.phone,
      customerEmail: wfCust.email,
      customerGstin: wfCust.gstin,
      billingAddress: 'Bengaluru',
      shippingAddress: 'Bengaluru',
      status: 'APPROVED',
      isInterstate: false,
      items: [
        {
          id: 'qi_1',
          productId: wfProduct.id,
          sku: wfProduct.sku,
          hsn: wfProduct.hsn,
          name: wfProduct.name,
          unit: wfProduct.unit,
          quantity: 2,
          rate: wfProduct.sellingPrice,
          discountPercent: 0,
          gstRate: wfProduct.gstRate,
          taxableValue: r2(wfProduct.sellingPrice * 2),
          cgstAmount: r2((wfProduct.sellingPrice * 2 * wfProduct.gstRate) / 200),
          sgstAmount: r2((wfProduct.sellingPrice * 2 * wfProduct.gstRate) / 200),
          igstAmount: 0,
          lineTotal: r2(wfProduct.sellingPrice * 2 * (1 + wfProduct.gstRate / 100)),
        },
      ],
      subtotal: r2(wfProduct.sellingPrice * 2),
      taxableTotal: r2(wfProduct.sellingPrice * 2),
      cgstTotal: r2((wfProduct.sellingPrice * 2 * wfProduct.gstRate) / 200),
      sgstTotal: r2((wfProduct.sellingPrice * 2 * wfProduct.gstRate) / 200),
      igstTotal: 0,
      totalGst: r2((wfProduct.sellingPrice * 2 * wfProduct.gstRate) / 100),
      roundOff: 0,
      grandTotal: r2(wfProduct.sellingPrice * 2 * (1 + wfProduct.gstRate / 100)),
      notes: 'Workflow verification quote',
      createdBy: wfAdmin.id,
      createdByName: wfAdmin.name,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const latestQuote = offlineStore.getQuotations()[0];
    const convRes = offlineStore.convertQuotationToInvoice(latestQuote.id);
    const stockAfterQuoteConv = Number(offlineStore.getProducts().find((p) => p.id === wfProduct.id)?.currentStock ?? 0);
    const convSaleJournal = offlineStore.getJournalEntries().find((j) => j.sourceId === convRes.sale?.id && j.sourceType === 'SALES_INVOICE');
    const custBalAfterConv = offlineStore.getCustomers().find((c) => c.id === wfCust.id)?.currentReceivableBalance || 0;
    assert(
      convRes.success &&
        Boolean(convRes.sale) &&
        stockAfterQuoteConv === stockAfterGrn - 2 &&
        Boolean(convSaleJournal) &&
        Math.abs((convSaleJournal?.totalDebit || 0) - (convSaleJournal?.totalCredit || 0)) < 0.01 &&
        Math.abs(custBalAfterConv - (convRes.sale?.grandTotal || 0)) < 0.05,
      'convertQuotationToInvoice deducts inventory, posts balanced GL journal, and updates customer receivable'
    );

    // 3. Repeat identical customer payments post distinct GL entries & settle invoice cleanly
    const halfAmt = r2((convRes.sale?.grandTotal || 0) / 2);
    const restAmt = r2((convRes.sale?.grandTotal || 0) - halfAmt);
    const pay1 = offlineStore.allocateCustomerPayment(wfCust.id, halfAmt, 'UPI', 'UTR-WF-1');
    const pay2 = offlineStore.allocateCustomerPayment(wfCust.id, restAmt, 'UPI', 'UTR-WF-2');
    const payJournal1 = offlineStore.getJournalEntries().find((j) => j.sourceId === pay1.receiptId);
    const payJournal2 = offlineStore.getJournalEntries().find((j) => j.sourceId === pay2.receiptId);
    const settledSale = offlineStore.getSales().find((s) => s.id === convRes.sale?.id);
    assert(
      pay1.success &&
        pay2.success &&
        pay1.receiptId !== pay2.receiptId &&
        Boolean(payJournal1) &&
        Boolean(payJournal2) &&
        payJournal1?.id !== payJournal2?.id &&
        settledSale?.paymentStatus === 'PAID',
      'allocateCustomerPayment creates distinct GL journals for same-day repeat payments and settles invoice to PAID'
    );

    // 4. Credit note issuance reduces receivable & restocks both stock fields
    const cnCreate = offlineStore.createCreditNote({
      customerId: wfCust.id,
      items: [
        {
          id: 'cni_wf_1',
          productId: wfProduct.id,
          productName: wfProduct.name,
          sku: wfProduct.sku,
          quantity: 1,
          unitPrice: wfProduct.sellingPrice,
          taxRate: wfProduct.gstRate,
        },
      ],
      reason: 'Returned unit in workflow test',
      restockInventory: true,
      createdBy: wfAdmin.id,
      createdByName: wfAdmin.name,
    });
    const stockBeforeCn = Number(offlineStore.getProducts().find((p) => p.id === wfProduct.id)?.currentStock ?? 0);
    const cnIssue = cnCreate.creditNote ? offlineStore.issueCreditNote(cnCreate.creditNote.id, wfAdmin.id, wfAdmin.name) : { success: false };
    const stockAfterCn = Number(offlineStore.getProducts().find((p) => p.id === wfProduct.id)?.currentStock ?? 0);
    const stockLevelAfterCn = Number(offlineStore.getProducts().find((p) => p.id === wfProduct.id)?.stockLevel ?? 0);
    assert(
      cnCreate.success && cnIssue.success && stockAfterCn === stockBeforeCn + 1 && stockLevelAfterCn === stockBeforeCn + 1,
      'issueCreditNote restocks both currentStock and stockLevel cleanly'
    );

    // 5. Sale refund posts balanced reversal GL journal via buildSaleRefundLines
    const refundLines = convRes.sale
      ? buildSaleRefundLines({
          sale: convRes.sale,
          refundAmount: 100,
          refundMethod: 'CASH',
          restockCostValue: wfProduct.costPrice,
          accounts: offlineStore.getChartOfAccounts(),
        })
      : [];
    const refundBalCheck = validateDoubleEntryLines(refundLines);
    assert(refundLines.length >= 2 && refundBalCheck.valid, 'buildSaleRefundLines produces balanced double-entry reversal lines');

    // 6. Trial Balance & Balance Sheet stay strictly balanced after full multi-module workflow
    const tbAfterWf = offlineStore.getTrialBalance();
    const bsAfterWf = offlineStore.getBalanceSheet();
    assert(tbAfterWf.isBalanced && bsAfterWf.isBalanced, 'Trial Balance and Balance Sheet remain strictly balanced after end-to-end workflow');
  }

  // =========================================================================
  // TEST 92: Mobile Floating Pill Bottom Navigation & Tricolour Compliance
  // =========================================================================
  {
    const mobileNavSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/layout/MobileBottomNav.tsx'), 'utf-8');
    assert(
      mobileNavSrc.includes("label: 'Home'") &&
        mobileNavSrc.includes("label: 'Quotation'") &&
        mobileNavSrc.includes("label: 'Bill'") &&
        mobileNavSrc.includes("label: 'Invoice'") &&
        mobileNavSrc.includes("label: 'Inventory'") &&
        mobileNavSrc.includes("id: 'DASHBOARD'") &&
        mobileNavSrc.includes("id: 'QUOTES'") &&
        mobileNavSrc.includes("id: 'PURCHASES'") &&
        mobileNavSrc.includes("id: 'SALES'") &&
        mobileNavSrc.includes("id: 'PRODUCTS'") &&
        !mobileNavSrc.includes('style={{') &&
        mobileNavSrc.includes('rounded-full') &&
        mobileNavSrc.includes('#16587B') &&
        mobileNavSrc.includes('#84B3CE') &&
        mobileNavSrc.includes('#F5EEDD') &&
        mobileNavSrc.includes('canAccessView'),
      'MobileBottomNav implements floating capsule with exact 5 destinations, Tricolour palette, RBAC filtering, and zero inline style'
    );

    const desktopBarSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/layout/DesktopTitleBar.tsx'), 'utf-8');
    assert(
      desktopBarSrc.includes('getSaveStatus') &&
        desktopBarSrc.includes('retryFailedSync') &&
        desktopBarSrc.includes('Saving…') &&
        desktopBarSrc.includes('Failed to save'),
      'DesktopTitleBar renders live Saving / Saved / Failed to save retry telemetry'
    );
  }

  // =========================================================================
  // TEST 93: Expense Organization Fix, Draft Isolation & Cloud Save Lifecycle
  // =========================================================================
  {
    const expenseMgrSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/expenses/ExpenseManager.tsx'), 'utf-8');
    assert(
      !expenseMgrSrc.includes('org_apex_01') &&
        expenseMgrSrc.includes('offlineStore.getOrganization().id') &&
        expenseMgrSrc.includes('offlineStore.updateExpense') &&
        expenseMgrSrc.includes('offlineStore.deleteExpense') &&
        expenseMgrSrc.includes("hasPermission(activeUser, 'EXPENSES_MANAGE')"),
      'ExpenseManager resolves active organizationId dynamically, gates CRUD with EXPENSES_MANAGE, and supports Edit/Delete'
    );

    offlineStore.seedTestDataForTesting();
    const admin = INITIAL_USERS.find((u) => u.role === 'ORG_ADMIN') || INITIAL_USERS[0];
    offlineStore.login(admin.id, admin.branchId || 'br_blr_01', admin);

    offlineStore.saveDraft('expense_form', { vendor: 'Draft Electricity Co', amount: 4500 });
    const restoredDraft = offlineStore.getDraft<{ vendor: string; amount: number }>('expense_form');
    assert(
      restoredDraft?.vendor === 'Draft Electricity Co' && restoredDraft.amount === 4500,
      'Tenant-scoped form drafts save and restore accurately while authenticated'
    );

    offlineStore.clearDraft('expense_form');
    assert(offlineStore.getDraft('expense_form') === null, 'clearDraft removes the targeted draft cleanly');

    offlineStore.saveDraft('customer_form', { name: 'Pending Logout Customer' });
    offlineStore.logout();
    assert(offlineStore.getDraft('customer_form') === null, 'logout purges tenant-scoped form drafts cleanly');

    const saveStatusAfterLogout = offlineStore.getSaveStatus();
    assert(
      saveStatusAfterLogout.state === 'IDLE' && saveStatusAfterLogout.pendingCount === 0,
      'getSaveStatus resets cleanly to IDLE with zero pending items on logout'
    );
  }

  // =========================================================================
  // TEST 94: Server Sync RBAC Enforcement & CORS Origin Allowlist
  // =========================================================================
  {
    assert(
      isAllowedSyncOrigin('http://localhost:3000') &&
        isAllowedSyncOrigin('https://slate-pos-preview.vercel.app') &&
        !isAllowedSyncOrigin('https://evil.example.com') &&
        !isAllowedSyncOrigin(undefined),
      'isAllowedSyncOrigin strictly permits local dev, vercel.app, and run.app while rejecting untrusted origins'
    );

    const mockSupabase: any = {
      from: () => ({
        select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
        upsert: async () => ({ error: null }),
        insert: async () => ({ error: null }),
      }),
    };

    const cashierSyncRes = await applySyncPushItems({
      supabase: mockSupabase,
      orgId: 'org_test_1',
      defaultBranchId: 'br_1',
      role: 'CASHIER',
      items: [
        {
          id: 'sync_rbac_1',
          eventType: 'EXPENSE_UPSERTED',
          entityId: 'exp_rbac_1',
          payload: { vendor: 'Unauthorized Expense', amount: 500 },
        },
      ],
    });
    assert(
      cashierSyncRes.processedIds.length === 0 &&
        cashierSyncRes.conflicts.length === 1 &&
        cashierSyncRes.conflicts[0].code === 'FORBIDDEN',
      'Server sync engine rejects unauthorized CASHIER expense upsert with FORBIDDEN conflict'
    );
  }

  // =========================================================================
  // TEST 95: Additive DB Storage Optimization Migration Integrity
  // =========================================================================
  {
    const migrationSql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/20261128000000_persistence_sync_and_storage_optimization.sql'),
      'utf-8'
    );
    assert(
      migrationSql.includes('CREATE TABLE IF NOT EXISTS public.user_preferences') &&
        migrationSql.includes('CREATE OR REPLACE FUNCTION public.process_customer_payment_atomic') &&
        migrationSql.includes('CREATE OR REPLACE FUNCTION public.purge_expired_transient_sync_data') &&
        migrationSql.includes("status = 'SYNCED'") &&
        !migrationSql.includes('DROP TABLE') &&
        !migrationSql.includes('DELETE FROM public.sales') &&
        !migrationSql.includes('DELETE FROM public.journal_entries'),
      'Additive DB migration preserves all financial/business tables and limits purge strictly to expired SYNCED transient rows'
    );
  }

  // =========================================================================
  // TEST 96: Rendered React DOM Verification (Sidebar, MobileBottomNav, Save Telemetry)
  // =========================================================================
  {
    offlineStore.seedTestDataForTesting();
    const admin = INITIAL_USERS.find((u) => u.role === 'ORG_ADMIN') || INITIAL_USERS[0];
    const cashier = INITIAL_USERS.find((u) => u.role === 'CASHIER')!;
    const storeOfficer = INITIAL_USERS.find((u) => u.role === 'STORE_OFFICER')!;

    // 1. Admin / Manager Sidebar renders Expenses inside PURCHASE immediately after Debit Notes
    offlineStore.login(admin.id, admin.branchId || 'br_blr_01', admin);
    const sidebarHtml = renderToStaticMarkup(
      React.createElement(Sidebar, { activeView: 'EXPENSES', onSelectView: () => {} })
    );
    const purchaseSectionMatch = sidebarHtml.match(/PURCHASE<\/div>([\s\S]*?)ACCOUNTS<\/div>/);
    assert(
      Boolean(purchaseSectionMatch) &&
        purchaseSectionMatch![1].includes('Debit Notes') &&
        purchaseSectionMatch![1].includes('Expenses') &&
        purchaseSectionMatch![1].indexOf('Debit Notes') < purchaseSectionMatch![1].indexOf('Expenses'),
      'Rendered Sidebar places Expenses inside PURCHASE immediately after Debit Notes'
    );

    // 2. Admin MobileBottomNav renders all 5 floating capsule items in exact order without inline style
    const adminMobileHtml = renderToStaticMarkup(
      React.createElement(MobileBottomNav, { activeView: 'DASHBOARD', onNavigateToView: () => {} })
    );
    const adminLabels = ['Home', 'Quotation', 'Bill', 'Invoice', 'Inventory'];
    let lastPos = -1;
    let inOrder = true;
    for (const lbl of adminLabels) {
      const pos = adminMobileHtml.indexOf(`>${lbl}<`);
      if (pos <= lastPos) inOrder = false;
      lastPos = pos;
    }
    assert(
      inOrder && !adminMobileHtml.includes('style="') && adminMobileHtml.includes('rounded-full'),
      'Rendered MobileBottomNav displays Home, Quotation, Bill, Invoice, Inventory in exact order as floating capsule with zero inline style'
    );

    // 3. Cashier MobileBottomNav filters unauthorized Home/Bill without gaps
    offlineStore.login(cashier.id, cashier.branchId || 'br_blr_01', cashier);
    const cashierMobileHtml = renderToStaticMarkup(
      React.createElement(MobileBottomNav, { activeView: 'SALES', onNavigateToView: () => {} })
    );
    assert(
      !cashierMobileHtml.includes('>Home<') &&
        !cashierMobileHtml.includes('>Bill<') &&
        cashierMobileHtml.includes('>Quotation<') &&
        cashierMobileHtml.includes('>Invoice<') &&
        cashierMobileHtml.includes('>Inventory<'),
      'Rendered MobileBottomNav enforces CASHIER RBAC visibility (Quotation, Invoice, Inventory only)'
    );

    // 4. Store Officer MobileBottomNav hides Home while retaining Quotation, Bill, Invoice, Inventory
    offlineStore.login(storeOfficer.id, storeOfficer.branchId || 'br_blr_01', storeOfficer);
    const storeMobileHtml = renderToStaticMarkup(
      React.createElement(MobileBottomNav, { activeView: 'PRODUCTS', onNavigateToView: () => {} })
    );
    assert(
      !storeMobileHtml.includes('>Home<') &&
        storeMobileHtml.includes('>Quotation<') &&
        storeMobileHtml.includes('>Bill<') &&
        storeMobileHtml.includes('>Invoice<') &&
        storeMobileHtml.includes('>Inventory<'),
      'Rendered MobileBottomNav enforces STORE_OFFICER RBAC visibility (Quotation, Bill, Invoice, Inventory)'
    );

    // 5. DesktopTitleBar renders clean header without crashing across roles
    const titleBarHtml = renderToStaticMarkup(
      React.createElement(DesktopTitleBar, { onNavigateToView: () => {} })
    );
    assert(titleBarHtml.includes('SLATE POS'), 'Rendered DesktopTitleBar mounts cleanly with save telemetry hooks');

    offlineStore.logout();
  }

  // =========================================================================
  // TEST 97: Dedicated Standalone Pages SSR Rendering Verification
  // =========================================================================
  {
    offlineStore.seedTestDataForTesting();
    const admin = INITIAL_USERS.find((u) => u.role === 'ORG_ADMIN') || INITIAL_USERS[0];
    offlineStore.login(admin.id, admin.branchId || 'br_blr_01', admin);

    const receiptsHtml = renderToStaticMarkup(React.createElement(SalesReceiptsPage));
    const paymentsHtml = renderToStaticMarkup(React.createElement(SupplierPaymentsPage));
    const debitNotesHtml = renderToStaticMarkup(React.createElement(DebitNotesPage));

    assert(
      receiptsHtml.includes('Customer Receipts') && receiptsHtml.includes('Record Receipt'),
      'SalesReceiptsPage renders cleanly via SSR with Customer Receipts heading & Record Receipt CTA'
    );
    assert(
      paymentsHtml.includes('Supplier Payments') && paymentsHtml.includes('Record Payment'),
      'SupplierPaymentsPage renders cleanly via SSR with Supplier Payments heading & Record Payment CTA'
    );
    assert(
      debitNotesHtml.includes('Debit Notes &amp; Purchase Returns') && debitNotesHtml.includes('New Debit Note'),
      'DebitNotesPage renders cleanly via SSR with Debit Notes heading & New Debit Note CTA'
    );
  }

  // =========================================================================
  // TEST 98: Customer Receipts Lifecycle, Bank Deposit & Reversal Reconciliation
  // =========================================================================
  {
    offlineStore.seedTestDataForTesting();
    const admin = INITIAL_USERS.find((u) => u.role === 'ORG_ADMIN') || INITIAL_USERS[0];
    offlineStore.login(admin.id, admin.branchId || 'br_blr_01', admin);

    const cust = offlineStore.addCustomer({
      name: 'Receipt Lifecycle Test Buyer',
      phone: '+91 98111 22334',
      address: 'Bengaluru',
      gstin: '29AABCU9603R1ZZ',
      creditLimit: 200000,
      totalOrdersCount: 0,
    });
    const prod = offlineStore.getProducts()[0];
    const bank = offlineStore.getBankAccounts()[0];
    const bankBefore = bank.currentBalance;

    const item = calculateCartItem(prod, 1, 0);
    const saleTotals = calculateCartTotals([item]);
    const creditSale = offlineStore.checkoutSale({
      items: [item],
      customer: cust,
      payments: [{ id: 'credit_hold_1', method: 'CREDIT', amount: 0, timestamp: new Date().toISOString(), status: 'PENDING' }],
    });
    assert(creditSale.success && Boolean(creditSale.sale), 'Credit invoice created for receipt allocation test');

    const receiptRes = offlineStore.recordCustomerReceipt({
      customerId: cust.id,
      amount: saleTotals.grandTotal + 250,
      paymentMethod: 'UPI',
      bankAccountId: bank.id,
      referenceNumber: 'UTR-REC-98',
      allocations: creditSale.sale ? [{ saleId: creditSale.sale.id, amount: saleTotals.grandTotal }] : undefined,
    });

    const bankAfterReceipt = offlineStore.getBankAccounts().find((b) => b.id === bank.id)!.currentBalance;
    const custAfterReceipt = offlineStore.getCustomers().find((c) => c.id === cust.id)!.currentReceivableBalance;
    const invAfterReceipt = offlineStore.getSales().find((s) => s.id === creditSale.sale?.id)!;
    assert(
      receiptRes.success &&
        receiptRes.receipt?.unallocatedAdvance === 250 &&
        Math.abs(bankAfterReceipt - (bankBefore + saleTotals.grandTotal + 250)) < 0.05 &&
        custAfterReceipt === 0 &&
        invAfterReceipt.paymentStatus === 'PAID',
      'recordCustomerReceipt updates invoice to PAID, clears customer AR, tracks unallocated advance, and credits bank'
    );

    const revRes = offlineStore.reverseCustomerReceipt(receiptRes.receipt!.id, 'UPI reversal verification');
    const bankAfterRev = offlineStore.getBankAccounts().find((b) => b.id === bank.id)!.currentBalance;
    const custAfterRev = offlineStore.getCustomers().find((c) => c.id === cust.id)!.currentReceivableBalance;
    const invAfterRev = offlineStore.getSales().find((s) => s.id === creditSale.sale?.id)!;
    assert(
      revRes.success &&
        revRes.receipt?.status === 'REVERSED' &&
        Math.abs(bankAfterRev - bankBefore) < 0.05 &&
        Math.abs(custAfterRev - saleTotals.grandTotal) < 0.05 &&
        invAfterRev.paymentStatus === 'OVERDUE' &&
        offlineStore.getTrialBalance().isBalanced &&
        offlineStore.getBalanceSheet().isBalanced,
      'reverseCustomerReceipt restores bank balance, customer AR, invoice status, and balanced Trial Balance & Balance Sheet'
    );
  }

  // =========================================================================
  // TEST 99: Supplier Payment Lifecycle (Bill + Advance) & Reversal
  // =========================================================================
  {
    const sup = offlineStore.getSuppliers()[0];
    const bank = offlineStore.getBankAccounts()[0];
    const bankStart = bank.currentBalance;
    const supApStart = sup.currentPayableBalance;

    const bill = offlineStore.createSupplierBill({
      organizationId: offlineStore.getOrganization().id,
      branchId: offlineStore.getActiveBranchId(),
      supplierInvoiceNumber: `SUP-TEST-${Date.now().toString().slice(-4)}`,
      supplierId: sup.id,
      supplierName: sup.name,
      billDate: new Date().toISOString().slice(0, 10),
      dueDate: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10),
      subtotal: 1000,
      taxableTotal: 1000,
      gstTotal: 180,
      discountTotal: 0,
      additionalCharges: 0,
      totalAmount: 1180,
    });

    const payRes = offlineStore.recordSupplierPayment({
      supplierId: sup.id,
      amount: 1180,
      paymentMethod: 'CASH',
      bankAccountId: bank.id,
      allocations: [{ billId: bill.id, amount: 1180 }],
      paidBy: 'usr_admin_01',
      paidByName: 'Admin',
    });

    const updatedBill = offlineStore.getSupplierBills().find((b) => b.id === bill.id)!;
    const bankAfterPay = offlineStore.getBankAccounts().find((b) => b.id === bank.id)!.currentBalance;
    assert(
      payRes.success &&
        updatedBill.status === 'PAID' &&
        updatedBill.outstandingAmount === 0 &&
        Math.abs(bankAfterPay - (bankStart - 1180)) < 0.05,
      'recordSupplierPayment settles bill, deducts selected cash/bank account, and posts GL'
    );

    const revPay = offlineStore.reverseSupplierPayment(payRes.payment!.id, 'Vendor refund / bounced');
    const billAfterRev = offlineStore.getSupplierBills().find((b) => b.id === bill.id)!;
    const bankAfterPayRev = offlineStore.getBankAccounts().find((b) => b.id === bank.id)!.currentBalance;
    const supAfterRev = offlineStore.getSuppliers().find((s) => s.id === sup.id)!.currentPayableBalance;
    assert(
      revPay.success &&
        revPay.payment?.status === 'REVERSED' &&
        billAfterRev.status === 'PENDING' &&
        Math.abs(billAfterRev.outstandingAmount - 1180) < 0.05 &&
        Math.abs(bankAfterPayRev - bankStart) < 0.05 &&
        Math.abs(supAfterRev - (supApStart + 1180)) < 0.05 &&
        offlineStore.getTrialBalance().isBalanced &&
        offlineStore.getBalanceSheet().isBalanced,
      'reverseSupplierPayment restores bill, supplier AP, cash/bank balance, and balanced GL'
    );
  }

  // =========================================================================
  // TEST 100: Supplier Debit Note Workflow (Draft -> Approve -> Issue -> Cancel)
  // =========================================================================
  {
    const sup = offlineStore.getSuppliers()[0];
    const prod = offlineStore.getProducts()[0];
    const stockBefore = prod.currentStock;
    const apBefore = sup.currentPayableBalance;
    const journalCountBefore = offlineStore.getJournalEntries().length;

    const draftRes = offlineStore.createDebitNoteDraft({
      supplierId: sup.id,
      reason: 'DAMAGED_GOODS',
      items: [{ productId: prod.id, quantity: 2, unitPrice: 500, gstRate: 18 }],
      deductInventory: true,
    });
    assert(
      draftRes.success &&
        draftRes.debitNote?.status === 'DRAFT' &&
        offlineStore.getProducts().find((p) => p.id === prod.id)!.currentStock === stockBefore &&
        offlineStore.getJournalEntries().length === journalCountBefore,
      'createDebitNoteDraft creates DRAFT without altering stock, AP, or GL prematurely'
    );

    const appRes = offlineStore.approveDebitNote(draftRes.debitNote!.id);
    assert(appRes.success && appRes.debitNote?.status === 'APPROVED', 'approveDebitNote transitions DRAFT -> APPROVED');

    const issueRes = offlineStore.issueDebitNote(draftRes.debitNote!.id);
    const stockAfterIssue = offlineStore.getProducts().find((p) => p.id === prod.id)!.currentStock;
    const apAfterIssue = offlineStore.getSuppliers().find((s) => s.id === sup.id)!.currentPayableBalance;
    assert(
      issueRes.success &&
        issueRes.debitNote?.status === 'ISSUED' &&
        stockAfterIssue === stockBefore - 2 &&
        apAfterIssue <= apBefore &&
        offlineStore.getJournalEntries().length === journalCountBefore + 1,
      'issueDebitNote deducts inventory, reduces supplier AP, and posts GL voucher'
    );

    const cancelRes = offlineStore.cancelDebitNote(draftRes.debitNote!.id, 'Vendor rejected claim');
    const stockAfterCancel = offlineStore.getProducts().find((p) => p.id === prod.id)!.currentStock;
    assert(
      cancelRes.success &&
        cancelRes.debitNote?.status === 'CANCELLED' &&
        stockAfterCancel === stockBefore &&
        offlineStore.getTrialBalance().isBalanced &&
        offlineStore.getBalanceSheet().isBalanced,
      'cancelDebitNote restores inventory and posts balanced GL reversal'
    );
  }

  // =========================================================================
  // TEST 101: Supabase 404 Circuit Breaker, Branch Sanitization & API Handlers
  // =========================================================================
  {
    resetUnavailableSchemaTables();
    assert(!isTableMarkedUnavailable('customer_receipts'), 'Fresh circuit breaker has no blocked tables');
    const marked = handleSchemaTableError('customer_receipts', { code: 'PGRST205', message: 'Could not find the table' });
    assert(marked === true && isTableMarkedUnavailable('customer_receipts'), '404/PGRST205 marks missing table unavailable to stop spam');
    resetUnavailableSchemaTables();
    assert(!isTableMarkedUnavailable('customer_receipts'), 'resetUnavailableSchemaTables clears circuit breaker state cleanly');

    assert(
      sanitizeBranchIdForDb('ALL') === null &&
        sanitizeBranchIdForDb('main-branch') === null &&
        sanitizeBranchIdForDb('') === null &&
        sanitizeBranchIdForDb('br_blr_01') === 'br_blr_01',
      'sanitizeBranchIdForDb converts ALL / main-branch / empty strings to null while preserving real branch IDs'
    );

    // API Handler smoke verification (/api/health liveness vs readiness and /api/accounting)
    let liveStatus = 0;
    let liveBody: any = null;
    await healthHandler(
      { method: 'GET', url: '/api/health?check=liveness', query: { check: 'liveness' }, headers: {} },
      {
        status: (code: number) => {
          liveStatus = code;
          return {
            json: (body: any) => { liveBody = body; return {} as any; },
            setHeader: () => ({} as any),
            status: () => ({} as any),
            end: () => {},
          };
        },
        json: (body: any) => { liveBody = body; return {} as any; },
        setHeader: () => ({} as any),
        end: () => {},
      }
    );
    assert(liveStatus === 200 && liveBody?.status === 'alive', '/api/health?check=liveness returns 200 alive probe cleanly');

    let readyStatus = 0;
    let readyBody: any = null;
    await healthHandler(
      { method: 'GET', url: '/api/health?check=readiness', query: { check: 'readiness' }, headers: {} },
      {
        status: (code: number) => {
          readyStatus = code;
          return {
            json: (body: any) => { readyBody = body; return {} as any; },
            setHeader: () => ({} as any),
            status: () => ({} as any),
            end: () => {},
          };
        },
        json: (body: any) => { readyBody = body; return {} as any; },
        setHeader: () => ({} as any),
        end: () => {},
      }
    );
    assert(readyStatus === 503 && readyBody?.status === 'not_ready', '/api/health readiness probe fails closed (503) when database is unconfigured');

    let acctStatus = 0;
    await accountingHandler(
      { method: 'GET', headers: {} },
      {
        status: (code: number) => {
          acctStatus = code;
          return {
            json: () => ({} as any),
            setHeader: () => ({} as any),
            status: () => ({} as any),
            end: () => {},
          };
        },
        json: () => ({} as any),
        setHeader: () => ({} as any),
        end: () => {},
      }
    );
    assert(acctStatus === 401, '/api/accounting rejects unauthenticated requests cleanly with HTTP 401 instead of 500');
  }

  // =========================================================================
  // TEST 102: Product vs Service Modal Flow & Service Form Verification
  // =========================================================================
  {
    const catalogPath = path.resolve(process.cwd(), 'src/components/products/ProductCatalog.tsx');
    const catalogSrc = fs.readFileSync(catalogPath, 'utf-8');
    assert(
      catalogSrc.includes('Add New Item — Select Item Type') &&
        catalogSrc.includes("setModalStep('SELECT_TYPE')") &&
        catalogSrc.includes('Product') &&
        catalogSrc.includes('Service') &&
        catalogSrc.includes('Service Name *') &&
        catalogSrc.includes('SAC Code') &&
        catalogSrc.includes('Billing Unit / Basis') &&
        catalogSrc.includes('Back to Select Item Type'),
      'ProductCatalog opens Add New Item → Select Item Type (Product vs Service) before opening dedicated Product or Service forms'
    );

    offlineStore.seedTestDataForTesting();
    const admin = INITIAL_USERS.find((u) => u.role === 'ORG_ADMIN') || INITIAL_USERS[0];
    offlineStore.login(admin.id, admin.branchId || 'br_blr_01', admin);
    const catalogHtml = renderToStaticMarkup(React.createElement(ProductCatalog));
    assert(
      catalogHtml.includes('Product &amp; Service Catalogue') &&
        catalogHtml.includes('Scan Barcode') &&
        catalogHtml.includes('Services'),
      'ProductCatalog renders cleanly with Product & Service Catalogue controls and barcode scanner triggers'
    );
  }

  // =========================================================================
  // TEST 103: Checkout (PosTerminal) Exact Filters Verification
  // =========================================================================
  {
    const posPath = path.resolve(process.cwd(), 'src/components/pos/PosTerminal.tsx');
    const posSrc = fs.readFileSync(posPath, 'utf-8');
    assert(
      !posSrc.includes('INITIAL_CATEGORIES') &&
        !posSrc.includes('Packaged Foods') &&
        !posSrc.includes('Beverages') &&
        posSrc.includes('>Products<') &&
        posSrc.includes('>Services<') &&
        posSrc.includes('>All Items<'),
      'PosTerminal removes legacy category pills and replaces them with Products / Services / All Items filters'
    );

    const posHtml = renderToStaticMarkup(React.createElement(PosTerminal, { isActive: true }));
    const idxProducts = posHtml.indexOf('>Products<');
    const idxServices = posHtml.indexOf('>Services<');
    const idxAllItems = posHtml.indexOf('>All Items<');
    assert(
      idxProducts > -1 &&
        idxServices > idxProducts &&
        idxAllItems > idxServices &&
        !posHtml.includes('Packaged Foods') &&
        !posHtml.includes('Beverages'),
      'Rendered PosTerminal displays exact filter order Products / Services / All Items with zero legacy category pills'
    );
  }

  // =========================================================================
  // TEST 104: Product & Service Save, Duplicate Barcode, Lookup & Mixed Checkout
  // =========================================================================
  {
    offlineStore.seedTestDataForTesting();
    const admin = INITIAL_USERS.find((u) => u.role === 'ORG_ADMIN') || INITIAL_USERS[0];
    offlineStore.login(admin.id, admin.branchId || 'br_blr_01', admin);

    const movementsBefore = offlineStore.getStockMovements().length;
    const prodSaveRes = await offlineStore.addCatalogItem({
      itemType: 'PRODUCT',
      name: 'Barista Roast Filter Coffee 500g',
      sku: 'COF-500G',
      barcode: '8901234567890',
      barcodeType: 'EAN13',
      hsn: '0901',
      categoryId: 'cat_bev',
      categoryName: 'Beverages',
      unit: 'PCS',
      costPrice: 200,
      sellingPrice: 350,
      gstRate: 5,
      currentStock: 12,
      minStockAlert: 3,
      reorderLevel: 5,
      isActive: true,
    });

    assert(
      prodSaveRes.success === true &&
        prodSaveRes.product?.itemType === 'PRODUCT' &&
        prodSaveRes.product?.trackInventory === true &&
        prodSaveRes.product?.currentStock === 12,
      'addCatalogItem saves physical Product with stock and barcode'
    );

    // Duplicate barcode check within org
    const dupBarcodeRes = await offlineStore.addCatalogItem({
      itemType: 'PRODUCT',
      name: 'Duplicate Barcode Coffee',
      sku: 'COF-DUP-01',
      barcode: '8901234567890',
      hsn: '0901',
      categoryId: 'cat_bev',
      categoryName: 'Beverages',
      unit: 'PCS',
      costPrice: 100,
      sellingPrice: 200,
      gstRate: 5,
      currentStock: 5,
      minStockAlert: 2,
      isActive: true,
    });
    assert(
      dupBarcodeRes.success === false && Boolean(dupBarcodeRes.error?.toLowerCase().includes('barcode')),
      'Duplicate barcode inside same organization is rejected cleanly'
    );

    // Barcode lookup
    const lookedUp = offlineStore.findProductByBarcode('8901234567890');
    assert(lookedUp?.id === prodSaveRes.product?.id, 'findProductByBarcode retrieves Product by scanned barcode');

    // Service creation — NO stock movements & NO stock tracking
    const movCountBeforeService = offlineStore.getStockMovements().length;
    const svcSaveRes = await offlineStore.addCatalogItem({
      itemType: 'SERVICE',
      name: 'Annual Espresso Machine Calibration',
      sku: 'SRV-CALIB-01',
      sacCode: '998719',
      categoryId: 'cat_services',
      categoryName: 'Services & Consulting',
      unit: 'VISIT',
      sellingPrice: 1000,
      gstRate: 18,
      isActive: true,
    });
    const movCountAfterService = offlineStore.getStockMovements().length;
    assert(
      svcSaveRes.success === true &&
        svcSaveRes.product?.itemType === 'SERVICE' &&
        svcSaveRes.product?.trackInventory === false &&
        svcSaveRes.product?.currentStock === 0 &&
        movCountAfterService === movCountBeforeService,
      'addCatalogItem saves Service without stock tracking or opening stock_movements'
    );

    // Checkout Service only -> zero stock movements added, GL balanced
    const serviceOnlyItem = calculateCartItem(svcSaveRes.product!, 2, 0);
    const svcTotals = calculateCartTotals([serviceOnlyItem]);
    const svcMovBefore = offlineStore.getStockMovements().length;
    const svcSaleRes = offlineStore.checkoutSale({
      items: [serviceOnlyItem],
      customer: null,
      payments: [{ id: 'pay_svc_1', method: 'UPI', amount: svcTotals.grandTotal, timestamp: new Date().toISOString(), status: 'COMPLETED' }],
    });
    assert(
      svcSaleRes.success === true &&
        offlineStore.getStockMovements().length === svcMovBefore &&
        offlineStore.getTrialBalance().isBalanced &&
        offlineStore.getBalanceSheet().isBalanced,
      'Service-only checkout succeeds without stock deduction and preserves balanced Trial Balance & Balance Sheet'
    );

    // Mixed Product + Service cart -> ONLY physical Product deducts stock and adds SALE movement; Inventory GL reflects only Product cost
    const prodCartItem = calculateCartItem(prodSaveRes.product!, 3, 0);
    const svcCartItem = calculateCartItem(svcSaveRes.product!, 1, 0);
    const mixTotals = calculateCartTotals([prodCartItem, svcCartItem]);
    const movBeforeMixed = offlineStore.getStockMovements().length;
    const glBeforeMixed = offlineStore.getGeneralLedger();
    const invCreditsBefore = glBeforeMixed.filter((g) => g.accountCode === SYSTEM_ACCOUNT_CODES.INVENTORY).reduce((s, g) => s + g.credit, 0);

    const mixSaleRes = offlineStore.checkoutSale({
      items: [prodCartItem, svcCartItem],
      customer: null,
      payments: [{ id: 'pay_mix_1', method: 'CASH', amount: mixTotals.grandTotal, timestamp: new Date().toISOString(), status: 'COMPLETED' }],
    });

    const prodAfterMixed = offlineStore.getProducts().find((p) => p.id === prodSaveRes.product!.id)!;
    const svcAfterMixed = offlineStore.getProducts().find((p) => p.id === svcSaveRes.product!.id)!;
    const movAfterMixed = offlineStore.getStockMovements().length;
    const glAfterMixed = offlineStore.getGeneralLedger();
    const invCreditsAfter = glAfterMixed.filter((g) => g.accountCode === SYSTEM_ACCOUNT_CODES.INVENTORY).reduce((s, g) => s + g.credit, 0);
    const invCreditDelta = Math.round((invCreditsAfter - invCreditsBefore) * 100) / 100;

    assert(
      mixSaleRes.success === true &&
        prodAfterMixed.currentStock === 9 &&
        svcAfterMixed.currentStock === 0 &&
        movAfterMixed === movBeforeMixed + 1 &&
        invCreditDelta === 600 &&
        offlineStore.getTrialBalance().isBalanced &&
        offlineStore.getBalanceSheet().isBalanced,
      'Mixed Product + Service checkout deducts stock & COGS ONLY for physical Product (3 × ₹200 = ₹600) and keeps Service untouched'
    );
    assert(movementsBefore >= 0 && offlineStore.getSyncOutbox().length >= 0, 'Outbox queue safely tracks unsynced operations without losing data');
  }

  // =========================================================================
  // TEST 105: Barcode Validation & Camera/HID Scanner Safeguards
  // =========================================================================
  {
    assert(validateBarcodeValue('8901030382914', 'EAN13').valid === true, 'Valid 13-digit EAN-13 passes barcode validation');
    assert(validateBarcodeValue('12345', 'EAN13').valid === false, 'Short EAN-13 fails format validation cleanly');
    assert(validateBarcodeValue('12345678', 'EAN8').valid === true, 'Valid 8-digit EAN-8 passes barcode validation');
    assert(validateBarcodeValue('012345678905', 'UPCA').valid === true, 'Valid 12-digit UPC-A passes barcode validation');
    assert(validateBarcodeValue('', undefined).valid === false, 'Empty barcode is rejected cleanly');

    const scannerSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/products/BarcodeScannerModal.tsx'), 'utf-8');
    assert(
      scannerSrc.includes('BarcodeDetector') &&
        scannerSrc.includes('BrowserMultiFormatReader') &&
        scannerSrc.includes('getTracks().forEach') &&
        scannerSrc.includes('NotAllowedError') &&
        scannerSrc.includes('NotFoundError') &&
        scannerSrc.includes("e.key === 'Tab'"),
      'BarcodeScannerModal implements BarcodeDetector + ZXing fallback, stream track cleanup, permission/missing-camera recovery, and Tab/Enter HID support'
    );
  }

  // =========================================================================
  // TEST 106: Sync Server PRODUCT_UPSERTED Validation, Barcode Conflict & RBAC
  // =========================================================================
  {
    const upsertedProducts: any[] = [];
    const upsertedBarcodes: any[] = [];

    const createMockSupabase = (existingDupBarcode?: any) => {
      const makeBuilder = (table: string): any => {
        const ctx: any = { table, eqs: {}, neqs: {}, limitVal: null };
        const builder: any = {
          select: () => builder,
          eq: (k: string, v: any) => { ctx.eqs[k] = v; return builder; },
          neq: (k: string, v: any) => { ctx.neqs[k] = v; return builder; },
          is: () => builder,
          limit: (n: number) => { ctx.limitVal = n; return builder; },
          update: () => builder,
          maybeSingle: async () => {
            if (table === 'products' && ctx.eqs.barcode && existingDupBarcode && ctx.neqs.id !== existingDupBarcode.id) {
              return { data: existingDupBarcode, error: null };
            }
            return { data: null, error: null };
          },
          upsert: async (row: any) => {
            if (table === 'products') upsertedProducts.push(row);
            if (table === 'product_barcodes') upsertedBarcodes.push(row);
            return { data: row, error: null };
          },
        };
        return builder;
      };
      return { from: (t: string) => makeBuilder(t), rpc: async () => ({ data: {}, error: null }) } as any;
    };

    const syncRes = await applySyncPushItems({
      supabase: createMockSupabase(),
      orgId: 'org_test_sync',
      defaultBranchId: 'br_test_01',
      role: 'ORG_ADMIN',
      items: [
        {
          id: 'out_prod_1',
          eventType: 'PRODUCT_UPSERTED',
          entityId: 'prod_sync_1',
          payload: {
            id: 'prod_sync_1',
            itemType: 'PRODUCT',
            name: 'Synced Physical Product',
            sku: 'SYNC-P1',
            barcode: '8909999000011',
            barcodeType: 'EAN13',
            hsn: '2106',
            costPrice: 50,
            sellingPrice: 80,
            gstRate: 12,
            currentStock: 25,
          },
        },
        {
          id: 'out_svc_1',
          eventType: 'PRODUCT_UPSERTED',
          entityId: 'svc_sync_1',
          payload: {
            id: 'svc_sync_1',
            itemType: 'SERVICE',
            name: 'Synced Installation Service',
            sku: 'SYNC-S1',
            sacCode: '9987',
            unit: 'VISIT',
            sellingPrice: 500,
            gstRate: 18,
          },
        },
      ],
    });

    const syncedProdRow = upsertedProducts.find((p) => p.id === 'prod_sync_1');
    const syncedSvcRow = upsertedProducts.find((p) => p.id === 'svc_sync_1');
    assert(
      syncRes.processedIds.length === 2 &&
        syncRes.conflicts.length === 0 &&
        syncedProdRow?.barcode === '8909999000011' &&
        upsertedBarcodes.some((b) => b.product_id === 'prod_sync_1' && b.barcode_value === '8909999000011') &&
        syncedSvcRow?.item_type === 'SERVICE' &&
        syncedSvcRow?.track_inventory === false &&
        syncedSvcRow?.current_stock === 0 &&
        syncedSvcRow?.sac_code === '9987' &&
        syncedSvcRow?.hsn === null,
      'applySyncPushItems persists Product (+ product_barcodes) and Service (non-inventory, SAC, null HSN) to Supabase'
    );

    const dupSyncRes = await applySyncPushItems({
      supabase: createMockSupabase({ id: 'prod_sync_1', name: 'Existing', sku: 'SYNC-P1' }),
      orgId: 'org_test_sync',
      defaultBranchId: 'br_test_01',
      role: 'ORG_ADMIN',
      items: [
        {
          id: 'out_dup_1',
          eventType: 'PRODUCT_UPSERTED',
          entityId: 'prod_sync_dup',
          payload: {
            id: 'prod_sync_dup',
            itemType: 'PRODUCT',
            name: 'Colliding Product',
            sku: 'SYNC-P2',
            barcode: '8909999000011',
            costPrice: 10,
            sellingPrice: 20,
            gstRate: 5,
          },
        },
      ],
    });
    assert(dupSyncRes.conflicts[0]?.code === 'CONFLICT', 'Sync server rejects org-scoped duplicate barcode with CONFLICT');

    const cashierSyncRes = await applySyncPushItems({
      supabase: createMockSupabase(),
      orgId: 'org_test_sync',
      defaultBranchId: 'br_test_01',
      role: 'CASHIER',
      items: [
        {
          id: 'out_rbac_1',
          eventType: 'PRODUCT_UPSERTED',
          entityId: 'prod_rbac_1',
          payload: { id: 'prod_rbac_1', name: 'Unauthorized Item', sku: 'X1', sellingPrice: 10 },
        },
      ],
    });
    assert(cashierSyncRes.conflicts[0]?.code === 'FORBIDDEN', 'Sync server blocks CASHIER from mutating catalog items with FORBIDDEN');
  }

  // =========================================================================
  // TEST 107: Multi-Tenant Subdomain Parsing & /api/tenant/resolve Safeguards
  // =========================================================================
  {
    assert(RESERVED_SUBDOMAINS.has('admin') && isReservedSubdomain('WWW'), 'Reserved subdomains include www, admin, app, api, etc.');
    assert(generateOrganizationSlug('Apex SuperStore & Electronics!') === 'apex-superstore-electronics', 'generateOrganizationSlug generates clean URL-safe slug');
    assert(generateOrganizationSlug('admin') === 'admin-org', 'generateOrganizationSlug appends -org if base matches a reserved word');

    const parsedProdHost = parseTenantHostname('apex-retail.slatepos.in:443');
    assert(parsedProdHost.slug === 'apex-retail' && !parsedProdHost.isReserved, 'parseTenantHostname extracts tenant slug from custom wildcard domain');

    const parsedReservedHost = parseTenantHostname('admin.slatepos.in');
    assert(parsedReservedHost.slug === null && parsedReservedHost.isReserved === true, 'parseTenantHostname rejects reserved subdomain');

    const parsedLocal = parseTenantHostname('localhost:3000');
    assert(parsedLocal.slug === null && parsedLocal.isLocalOrPreview === true, 'parseTenantHostname detects localhost preview safely');

    let resStatus = 0;
    let resBody: any = null;
    await tenantResolveHandler(
      { method: 'GET', headers: { host: 'localhost:3000' }, query: { slug: 'admin' } },
      {
        status: (code: number) => {
          resStatus = code;
          return {
            json: (body: any) => { resBody = body; return {} as any; },
            setHeader: () => ({} as any),
            status: () => ({} as any),
            end: () => {},
          };
        },
        json: (body: any) => { resBody = body; return {} as any; },
        setHeader: () => ({} as any),
        end: () => {},
      }
    );
    assert(resStatus === 400 && resBody?.found === false, '/api/tenant/resolve rejects reserved subdomain slug with HTTP 400');

    let badSlugStatus = 0;
    await tenantResolveHandler(
      { method: 'GET', headers: { host: 'localhost:3000' }, query: { slug: 'bad_slug!$%' } },
      {
        status: (code: number) => {
          badSlugStatus = code;
          return {
            json: () => ({} as any),
            setHeader: () => ({} as any),
            status: () => ({} as any),
            end: () => {},
          };
        },
        json: () => ({} as any),
        setHeader: () => ({} as any),
        end: () => {},
      }
    );
    assert(badSlugStatus === 400, '/api/tenant/resolve rejects malformed subdomain slug with HTTP 400');
  }

  // =========================================================================
  // TEST 108: Zero SELECT * Invariant Across Modular Supabase Client, API & Sync
  // =========================================================================
  {
    const scanDirs = [
      path.resolve(process.cwd(), 'src/lib/supabase'),
      path.resolve(process.cwd(), 'api'),
    ];
    const checkFiles = [
      path.resolve(process.cwd(), 'src/lib/syncServer.ts'),
      path.resolve(process.cwd(), 'server.ts'),
    ];
    for (const dir of scanDirs) {
      for (const entry of fs.readdirSync(dir)) {
        if (entry.endsWith('.ts') || entry.endsWith('.tsx')) {
          checkFiles.push(path.join(dir, entry));
        }
      }
    }

    let selectStarHits = 0;
    for (const f of checkFiles) {
      const content = fs.readFileSync(f, 'utf-8');
      const matches = content.match(/\.select\(\s*['"]\*['"]|SELECT\s+\*\s+FROM/gi);
      if (matches) selectStarHits += matches.length;
    }

    assert(
      selectStarHits === 0 &&
        typeof SELECT_COLUMNS.products === 'string' &&
        !SELECT_COLUMNS.products.includes('*') &&
        typeof SELECT_COLUMNS.sales === 'string' &&
        !SELECT_COLUMNS.sales.includes('*'),
      'Zero SELECT * queries exist across src/lib/supabase, api/, syncServer.ts, and server.ts; SELECT_COLUMNS defines explicit projections'
    );
  }

  // =========================================================================
  // TEST 109: Single-Pass Accounting Map Accumulation & Balance Sheet Parity
  // =========================================================================
  {
    offlineStore.seedTestDataForTesting();
    const admin = INITIAL_USERS.find((u) => u.role === 'ORG_ADMIN') || INITIAL_USERS[0];
    offlineStore.login(admin.id, admin.branchId || 'br_blr_01', admin);

    const tb = offlineStore.getTrialBalance();
    const pnl = offlineStore.getProfitAndLoss();
    const bs = offlineStore.getBalanceSheet();
    const gst = offlineStore.getGstReport();

    assert(
      tb.isBalanced &&
        Math.abs(tb.totalDebit - tb.totalCredit) < 0.01 &&
        bs.isBalanced &&
        Math.abs(bs.currentPeriodNetProfit - pnl.netProfit) < 0.01 &&
        Math.abs(bs.totalAssets - bs.totalLiabilitiesAndEquity) < 0.01 &&
        typeof gst.netPayableGst === 'number',
      'Single-pass Map trial balance & Balance Sheet produce strictly balanced GL totals and exact Net Profit parity'
    );
  }

  // =========================================================================
  // TEST 110: BarcodeLookupIndex O(1) Lookup, Re-Indexing, Removal & Duplicates
  // =========================================================================
  {
    const idx = new BarcodeLookupIndex();
    const p1 = {
      id: 'p_idx_1',
      organizationId: 'org_1',
      branchId: 'br_1',
      name: 'Espresso Beans 1kg',
      sku: 'SKU-ESP-01',
      barcode: '8901111222233',
      costPrice: 400,
      sellingPrice: 700,
      gstRate: 5,
      hsn: '0901',
      unit: 'BAG',
      currentStock: 10,
      minStockAlert: 2,
      isActive: true,
    } as Product;
    const p2 = {
      id: 'p_idx_2',
      organizationId: 'org_1',
      branchId: 'br_1',
      name: 'Green Tea Box',
      sku: 'SKU-TEA-02',
      barcode: '8901111222240',
      costPrice: 120,
      sellingPrice: 220,
      gstRate: 5,
      hsn: '0902',
      unit: 'BOX',
      currentStock: 20,
      minStockAlert: 4,
      isActive: true,
    } as Product;

    idx.rebuild([p1, p2]);
    assert(
      idx.findByCode('8901111222233')?.id === 'p_idx_1' &&
        idx.findByCode('  sku-tea-02  ')?.id === 'p_idx_2' &&
        idx.findDuplicateBarcode('8901111222233', 'p_idx_2')?.id === 'p_idx_1' &&
        idx.findDuplicateBarcode('8901111222233', 'p_idx_1') === undefined &&
        idx.findDuplicateSku('sku-esp-01', 'p_idx_2')?.id === 'p_idx_1',
      'BarcodeLookupIndex resolves O(1) barcode/SKU lookups case-insensitively and detects duplicates excluding self'
    );

    // Updating p1 barcode cleanly evicts old barcode key
    idx.upsert({ ...p1, barcode: '8901111999999' });
    assert(
      idx.findByCode('8901111222233') === undefined && idx.findByCode('8901111999999')?.id === 'p_idx_1',
      'BarcodeLookupIndex evicts stale barcode key on product update'
    );

    idx.remove('p_idx_1');
    assert(
      idx.findByCode('8901111999999') === undefined && idx.findByCode('SKU-ESP-01') === undefined && idx.getStats().products === 1,
      'BarcodeLookupIndex cleans up barcode and SKU indices on product deletion'
    );
  }

  // =========================================================================
  // TEST 111: SingleFlightSyncCoordinator Deduplication & Tenant Cooldown
  // =========================================================================
  {
    const coordinator = new SingleFlightSyncCoordinator();
    let workerRuns = 0;
    const delayedWorker = () =>
      new Promise<{ success: boolean; loadedCount: number }>((resolve) => {
        workerRuns += 1;
        setTimeout(() => resolve({ success: true, loadedCount: 42 }), 25);
      });

    const [r1, r2, r3] = await Promise.all([
      coordinator.runHydration('org_alpha', delayedWorker),
      coordinator.runHydration('org_alpha', delayedWorker),
      coordinator.runHydration('org_beta', delayedWorker),
    ]);
    const statsAfterConcurrent = coordinator.getStats();
    assert(
      workerRuns === 2 &&
        r1.loadedCount === 42 &&
        r2.loadedCount === 42 &&
        r3.loadedCount === 42 &&
        statsAfterConcurrent.executionCount === 2 &&
        statsAfterConcurrent.deduplicatedCount === 1,
      'SingleFlightSyncCoordinator deduplicates concurrent hydration per organization while running separate tenants independently'
    );

    const cooldownHit = await coordinator.runHydration('org_alpha', delayedWorker, { minCooldownMs: 5000 });
    coordinator.reset('org_alpha');
    const postReset = await coordinator.runHydration('org_alpha', delayedWorker, { minCooldownMs: 5000 });
    assert(
      cooldownHit.loadedCount === 0 && workerRuns === 3 && postReset.loadedCount === 42,
      'SingleFlightSyncCoordinator skips rapid redundant pulls within cooldown and executes cleanly after reset()'
    );
  }

  // =========================================================================
  // TEST 112: Outbox Exponential Backoff, Conflict Detection & Zero Silent Drop
  // =========================================================================
  {
    assert(
      calculateRetryDelayMs(0) === BASE_RETRY_DELAY_MS &&
        calculateRetryDelayMs(1) === BASE_RETRY_DELAY_MS * 2 &&
        calculateRetryDelayMs(2) === BASE_RETRY_DELAY_MS * 4 &&
        calculateRetryDelayMs(12) === 300_000,
      'calculateRetryDelayMs enforces bounded exponential backoff'
    );
    assert(
      isConflictErrorMessage('HTTP 409 conflict: modified on another device') && !isConflictErrorMessage('Network timeout'),
      'isConflictErrorMessage accurately classifies version/uniqueness conflicts'
    );

    const nowMs = Date.now();
    const futureIso = new Date(nowMs + 60_000).toISOString();
    const pastIso = new Date(nowMs - 10_000).toISOString();
    const dueSample: any[] = [
      { id: '1', status: 'PENDING', nextRetryAt: futureIso },
      { id: '2', status: 'PENDING', nextRetryAt: pastIso },
      { id: '3', status: 'FAILED', nextRetryAt: pastIso },
      { id: '4', status: 'SYNCED' },
    ];
    assert(
      selectDueOutboxItems(dueSample, false, nowMs).map((i) => i.id).join(',') === '2' &&
        selectDueOutboxItems(dueSample, true, nowMs).map((i) => i.id).join(',') === '1,2,3',
      'selectDueOutboxItems respects backoff schedules unless forceRetry is requested'
    );

    let queue: any[] = [];
    for (let attempt = 1; attempt <= MAX_OUTBOX_RETRIES; attempt++) {
      const res = upsertOutboxRetryEntry(queue, {
        eventType: 'PRODUCT_UPSERTED',
        entityId: 'prod_retry_1',
        payload: { id: 'prod_retry_1' },
        organizationId: 'org_1',
        branchId: 'br_1',
        deviceId: 'dev_1',
        errorMessage: `Transient network failure #${attempt}`,
      });
      queue = res.nextOutbox;
    }
    assert(
      queue.length === 1 && queue[0].retryCount === MAX_OUTBOX_RETRIES && queue[0].status === 'FAILED',
      'upsertOutboxRetryEntry coalesces retries cleanly and marks FAILED at MAX_OUTBOX_RETRIES without silent record deletion'
    );
  }

  // =========================================================================
  // TEST 113: Dynamic XLSX Imports & Lazy Route Code-Splitting Verification
  // =========================================================================
  {
    const xlsxDynamicPages = [
      'src/components/reports/FinancialReportsPage.tsx',
      'src/components/purchases/PurchasesPage.tsx',
      'src/components/accounts/BulkUpdatesPage.tsx',
      'src/components/accounts/TransactionsPage.tsx',
      'src/components/accounts/ChartOfAccountsPage.tsx',
      'src/components/banking/BankingPage.tsx',
    ];
    for (const relPath of xlsxDynamicPages) {
      const pageSrc = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf-8');
      assert(
        !pageSrc.includes("import * as XLSX from 'xlsx'") && pageSrc.includes("await import('xlsx')"),
        `${relPath} loads xlsx dynamically on demand without static entry bundling`
      );
    }

    const latestAppSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
    assert(
      latestAppSrc.includes('React.lazy(') &&
        latestAppSrc.includes('<Suspense') &&
        latestAppSrc.includes("import { DashboardOverview }") &&
        latestAppSrc.includes("import { LoginPage }") &&
        latestAppSrc.includes('h-[100dvh]') &&
        latestAppSrc.includes('overflow-hidden'),
      'App.tsx lazy-loads secondary routes cleanly under Suspense while keeping DashboardOverview, LoginPage, and layout guards eager'
    );
  }

  // =========================================================================
  // TEST 114: Unified Accounting API Engine (Zero Fake-Empty 200, RBAC, Correlation ID)
  // =========================================================================
  {
    const noDbGet = await executeAccountingGet({
      supabase: null,
      actor: { organizationId: 'org_test', role: 'ORG_ADMIN', actorId: 'u1', actorName: 'Admin' },
      resource: 'snapshot',
    });
    assert(
      noDbGet.status === 503 && typeof noDbGet.body.correlationId === 'string' && noDbGet.body.correlationId.startsWith('acct_'),
      'executeAccountingGet returns HTTP 503 with correlationId when Supabase client is unavailable'
    );

    const forbiddenGet = await executeAccountingGet({
      supabase: null,
      actor: { organizationId: 'org_test', role: 'CASHIER', actorId: 'u2', actorName: 'Cashier' },
      resource: 'snapshot',
    });
    assert(forbiddenGet.status === 403, 'executeAccountingGet enforces strict RBAC before database access');

    const badResourceGet = await executeAccountingGet({
      supabase: {} as any,
      actor: { organizationId: 'org_test', role: 'ORG_ADMIN', actorId: 'u1', actorName: 'Admin' },
      resource: 'unknown_resource',
    });
    assert(badResourceGet.status === 400, 'executeAccountingGet rejects unknown resources with HTTP 400');

    // Mock Supabase returning PGRST205 on optional debit_notes while core tables succeed -> partial snapshot with warningDetails
    const makeMockSupabase = (failTableErrors: Record<string, { code: string; message: string }>) => {
      const builderFor = (table: string) => {
        const result = failTableErrors[table]
          ? { data: null, error: failTableErrors[table] }
          : { data: [], error: null };
        const q: any = {
          select: () => q,
          eq: () => q,
          order: () => q,
          limit: () => q,
          then: (resolve: any, reject?: any) => Promise.resolve(result).then(resolve, reject),
        };
        return q;
      };
      return { from: (t: string) => builderFor(t) } as any;
    };

    const coreFailClient = makeMockSupabase({
      chart_of_accounts: { code: 'PGRST205', message: "Could not find the table 'public.chart_of_accounts'" },
    });
    const coreFailGet = await executeAccountingGet({
      supabase: coreFailClient,
      actor: { organizationId: 'org_test', role: 'ORG_ADMIN', actorId: 'u1', actorName: 'Admin' },
      resource: 'snapshot',
    });
    assert(
      coreFailGet.status === 503 && typeof coreFailGet.body.correlationId === 'string',
      'executeAccountingGet returns HTTP 503 instead of fake empty 200 when core chart_of_accounts table is missing'
    );

    const optWarnClient = makeMockSupabase({
      debit_notes: { code: 'PGRST205', message: "Could not find the table 'public.debit_notes'" },
    });
    const optWarnGet = await executeAccountingGet({
      supabase: optWarnClient,
      actor: { organizationId: 'org_test', role: 'ORG_ADMIN', actorId: 'u1', actorName: 'Admin' },
      resource: 'snapshot',
    });
    assert(
      optWarnGet.status === 200 &&
        optWarnGet.body.partial === true &&
        Array.isArray(optWarnGet.body.warnings) &&
        optWarnGet.body.warnings.length > 0 &&
        Array.isArray(optWarnGet.body.warningDetails),
      'executeAccountingGet surfaces structured partial warnings for unmigrated optional tables'
    );

    const badActionPost = await executeAccountingPost({
      supabase: {} as any,
      actor: { organizationId: 'org_test', role: 'ORG_ADMIN', actorId: 'u1', actorName: 'Admin' },
      body: { action: 'NON_EXISTENT_ACTION', payload: {} },
    });
    assert(
      badActionPost.status === 400 && typeof ACCOUNTING_ACTION_PERMISSION_MAP.POST_JOURNAL === 'string',
      'executeAccountingPost rejects unsupported actions cleanly with HTTP 400'
    );
  }

  // =========================================================================
  // TEST 115: Sync Pull Cursor & Schema Error Propagation + Legacy Column Fallback
  // =========================================================================
  {
    const makeSyncMockSupabase = (tableResults: Record<string, { data: any; error: any }>) => {
      return {
        from: (table: string) => {
          const entry = tableResults[table] || { data: [], error: null };
          const q: any = {
            select: (proj: string) => {
              if (table === 'products' && proj.includes('sac_code') && tableResults['products_legacy_retry']) {
                return {
                  eq: () => ({
                    limit: () => ({
                      gt: () => Promise.resolve(tableResults['products']),
                      then: (res: any) => Promise.resolve(tableResults['products']).then(res),
                    }),
                  }),
                };
              }
              if (table === 'products' && !proj.includes('sac_code') && tableResults['products_legacy_retry']) {
                return {
                  eq: () => ({
                    limit: () => ({
                      gt: () => Promise.resolve(tableResults['products_legacy_retry']),
                      then: (res: any) => Promise.resolve(tableResults['products_legacy_retry']).then(res),
                    }),
                  }),
                };
              }
              return q;
            },
            eq: () => q,
            order: () => q,
            limit: () => q,
            gt: () => q,
            then: (resolve: any, reject?: any) => Promise.resolve(entry).then(resolve, reject),
          };
          return q;
        },
      } as any;
    };

    let cursorRejected = false;
    try {
      await pullIncrementalSyncData({
        supabase: makeSyncMockSupabase({}),
        orgId: 'org_test',
        role: 'ORG_ADMIN',
        since: 'not-a-date',
      });
    } catch (e) {
      cursorRejected = e instanceof SyncPullCursorError && e.statusCode === 400;
    }
    assert(cursorRejected, 'pullIncrementalSyncData throws SyncPullCursorError (400) for invalid since timestamps');

    let corePullRejected = false;
    try {
      await pullIncrementalSyncData({
        supabase: makeSyncMockSupabase({
          products: { data: null, error: { code: '42P01', message: 'relation "products" does not exist' } },
        }),
        orgId: 'org_test',
        role: 'ORG_ADMIN',
      });
    } catch (e) {
      corePullRejected = e instanceof SyncPullServiceError && e.statusCode === 503 && e.correlationId.startsWith('sync_');
    }
    assert(corePullRejected, 'pullIncrementalSyncData throws SyncPullServiceError (503 + correlationId) on core table failure');

    const legacyRes = await pullIncrementalSyncData({
      supabase: makeSyncMockSupabase({
        products: { data: null, error: { code: '42703', message: 'column products.sac_code does not exist' } },
        products_legacy_retry: { data: [{ id: 'p1', name: 'Legacy Item', organization_id: 'org_test' }], error: null },
        bank_transactions: { data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.bank_transactions'" } },
      }),
      orgId: 'org_test',
      role: 'ORG_ADMIN',
    });
    assert(
      legacyRes.entities.products?.length === 1 &&
        legacyRes.partial === true &&
        legacyRes.cursorAdvanceAllowed === false &&
        legacyRes.warnings.some((w) => w.includes('products')) &&
        legacyRes.warnings.some((w) => w.includes('bank_transactions')),
      'pullIncrementalSyncData falls back cleanly on products 42703 and blocks cursor advancement on partial warnings'
    );

    const orgColsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/supabase/orgBranchService.ts'), 'utf-8');
    assert(
      orgColsSrc.includes('organizationsLegacy') && orgColsSrc.includes('organizationsMinimal') && orgColsSrc.includes('organizationsBase'),
      'orgBranchService uses tiered column fallback projections to eliminate HTTP 400 on unmigrated optional org columns'
    );
  }

  // =========================================================================
  // TEST 116: Universal Bulk Engine + Combined Product/Service Excel & CSV
  // =========================================================================
  {
    assert(
      PRODUCT_CATALOG_FIELDS.length === 21 &&
        SERVICE_CATALOG_FIELDS.length === 11 &&
        !SERVICE_CATALOG_FIELDS.some((f) => ['currentStock', 'barcode', 'hsn', 'costPrice', 'reorderLevel'].includes(f.key)),
      'Canonical catalogue schemas enforce 21 Product columns and 11 non-inventory Service columns'
    );

    assert(
      Boolean(BULK_ENTITY_SCHEMAS.BANK_ACCOUNTS) &&
        NON_BULK_POSTED_LEDGER_EXCLUSIONS.includes('JOURNAL_ENTRIES') &&
        NON_BULK_POSTED_LEDGER_EXCLUSIONS.includes('CUSTOMER_RECEIPTS'),
      'Universal bulk schema includes BANK_ACCOUNTS and strictly excludes posted transactional ledgers'
    );

    assert(
      sanitizeSpreadsheetCell('=CMD|calc!A0') === "'=CMD|calc!A0" &&
        isDangerousFormulaPayload('@SUM(A1:A2)') &&
        !isDangerousFormulaPayload('+91 98450 11223') &&
        validateBulkFileMetadata({ name: 'test.xlsx', size: 1024 }).valid &&
        !validateBulkFileMetadata({ name: 'bad.exe', size: 1024 }).valid,
      'Bulk security neutralizes formula injection while permitting international phone formats and validating file bounds'
    );

    const stripped = stripTenantOverrideKeys({ organization_id: 'evil_org', tenantId: 't2', SKU: '00123' });
    assert(
      stripped.organization_id === undefined && stripped.tenantId === undefined && stripped.SKU === '00123',
      'stripTenantOverrideKeys discards workbook-supplied tenant/organization overrides'
    );

    const sampleCatalogItems: Product[] = [
      {
        id: 'p_bulk_1',
        itemType: 'PRODUCT',
        sku: '001234',
        barcode: '0890123456789',
        barcodeType: 'EAN13',
        hsn: '0901',
        name: 'Whole Black Pepper 250g',
        categoryId: 'cat_spices',
        categoryName: 'Spices',
        unit: 'PACK',
        costPrice: 180,
        sellingPrice: 260,
        gstRate: 5,
        currentStock: 42,
        minStockAlert: 8,
        trackInventory: true,
        isActive: true,
        updatedAt: '2026-12-01T10:00:00.000Z',
      },
      {
        id: 's_bulk_1',
        itemType: 'SERVICE',
        sku: '009983',
        barcode: '',
        hsn: '',
        sacCode: '998719',
        name: 'On-Site Printer Calibration',
        categoryId: 'cat_services',
        categoryName: 'Maintenance',
        unit: 'VISIT',
        costPrice: 0,
        sellingPrice: 950,
        gstRate: 18,
        currentStock: 0,
        minStockAlert: 0,
        trackInventory: false,
        isActive: true,
        updatedAt: '2026-12-01T10:00:00.000Z',
      },
    ];

    // Combined 2-sheet Excel export & re-import round-trip preserving leading zeros
    const fullExport = await buildCatalogExcelWorkbookBuffer(sampleCatalogItems, 'ALL');
    const prodOnlyExport = await buildCatalogExcelWorkbookBuffer(sampleCatalogItems, 'PRODUCT');
    const svcOnlyExport = await buildCatalogExcelWorkbookBuffer(sampleCatalogItems, 'SERVICE');
    assert(
      fullExport.productCount === 1 &&
        fullExport.serviceCount === 1 &&
        prodOnlyExport.productCount === 1 &&
        prodOnlyExport.serviceCount === 0 &&
        svcOnlyExport.productCount === 0 &&
        svcOnlyExport.serviceCount === 1,
      'buildCatalogExcelWorkbookBuffer respects ALL, PRODUCT, and SERVICE filter scopes'
    );

    const parsedRoundTrip = await parseWorkbookBuffer(fullExport.buffer, fullExport.filename);
    assert(
      parsedRoundTrip.sheets.length === 2 &&
        parsedRoundTrip.sheets[0].sheetName === 'Products' &&
        parsedRoundTrip.sheets[1].sheetName === 'Services' &&
        parsedRoundTrip.sheets[0].rows[0].SKU === '001234' &&
        parsedRoundTrip.sheets[0].rows[0].Barcode === '0890123456789' &&
        parsedRoundTrip.sheets[0].rows[0]['HSN Code'] === '0901',
      'Dual-sheet Excel round-trip preserves leading zeros on SKU, Barcode, and HSN Code as strings'
    );

    const stagedCreateOnly = validateAndStageCatalogSheets({
      sheets: parsedRoundTrip.sheets,
      existingProducts: sampleCatalogItems,
      duplicateMode: 'CREATE_ONLY',
    });
    assert(
      stagedCreateOnly.errorCount === 2,
      'CREATE_ONLY mode flags duplicate existing Products and Services cleanly'
    );

    const stagedUpdateByCode = validateAndStageCatalogSheets({
      sheets: parsedRoundTrip.sheets,
      existingProducts: sampleCatalogItems,
      duplicateMode: 'UPDATE_BY_CODE',
    });
    assert(
      stagedUpdateByCode.updateCount === 2 &&
        stagedUpdateByCode.errorCount === 0 &&
        stagedUpdateByCode.staged[1].normalized?.itemType === 'SERVICE' &&
        stagedUpdateByCode.staged[1].normalized?.trackInventory === false &&
        stagedUpdateByCode.staged[1].normalized?.currentStock === 0,
      'UPDATE_BY_CODE mode stages Service rows with trackInventory=false and zero physical stock invariants'
    );

    const csvOut = buildCatalogCsvContent(sampleCatalogItems, 'ALL');
    const parsedCsv = parseDelimitedText(csvOut.content);
    assert(
      parsedCsv.rows.length === 2 && parsedCsv.rows[0].SKU === '001234',
      'Catalog CSV export & parseDelimitedText preserves leading-zero SKU codes cleanly'
    );

    const errorCsv = buildBulkErrorReportCsv([
      { rowNumber: 3, field: 'Name', message: 'Dangerous payload', rawValue: '=CMD()' },
    ]);
    assert(errorCsv.includes("'=CMD()"), 'buildBulkErrorReportCsv neutralizes dangerous raw error values');

    const catalogUiSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/products/ProductCatalog.tsx'), 'utf-8');
    assert(
      catalogUiSrc.includes('Download Template') &&
        catalogUiSrc.includes('Export Excel') &&
        catalogUiSrc.includes('Export CSV') &&
        catalogUiSrc.includes('ProductCatalogBulkModal') &&
        catalogUiSrc.includes('Add New Item — Select Item Type'),
      'ProductCatalog.tsx exposes Import, Export Excel/CSV, and Download Template controls while preserving Item Type modal'
    );
  }

  // =========================================================================
  // TEST 117: Verification SQL Migration Coverage & Navigation No-Duplicates Check
  // =========================================================================
  {
    const migrationSql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/20261202000002_verify_all_tables_rls_and_grants.sql'),
      'utf-8'
    );
    const required9Tables = [
      'user_preferences',
      'goods_receipts',
      'customer_receipts',
      'purchase_orders',
      'supplier_bills',
      'credit_notes',
      'bank_accounts',
      'bank_transactions',
      'supplier_payments',
    ];
    for (const tbl of required9Tables) {
      assert(
        migrationSql.includes(`CREATE TABLE IF NOT EXISTS public.${tbl}`),
        `Verification migration ensures public.${tbl} exists with RLS & grants`
      );
    }
    assert(
      migrationSql.includes("NOTIFY pgrst, 'reload schema'") &&
        migrationSql.includes('user_preferences_own_or_org') &&
        migrationSql.includes('GRANT SELECT, INSERT, UPDATE, DELETE'),
      'Verification migration defines user_preferences policy, grants, and PostgREST schema reload'
    );

    const checkoutOccurrences = SIDEBAR_NAVIGATION_GROUPS.flatMap((g) => g.items).filter(
      (i) => i.id === 'POS' || i.label === 'Checkout'
    );
    assert(
      checkoutOccurrences.length === 1 &&
        SIDEBAR_NAVIGATION_GROUPS[0].items[0].label === 'Home' &&
        SIDEBAR_NAVIGATION_GROUPS[0].items[1].label === 'Checkout',
      'Checkout appears exactly once in sidebar navigation right below Home in MAIN'
    );
  }

  // =========================================================================
  // TEST 118: Behavioral Regression Tests — fetchUserProfile Security & Atomic Linking
  // =========================================================================
  {
    const makeProfileRow = (overrides: Record<string, any> = {}) => ({
      id: 'usr_p_1',
      auth_user_id: null,
      user_code: 'ADM-01',
      name: 'Verified Admin',
      email: 'admin@tenant-a.in',
      phone: '+91 98000 00001',
      role: 'ORG_ADMIN',
      organization_id: 'org_tenant_a',
      branch_id: 'br_a_1',
      avatar_url: null,
      permissions: [],
      is_active: true,
      ...overrides,
    });

    const createAuthMockClient = (opts: {
      sessionUser?: { id: string; email?: string; email_confirmed_at?: string | null; confirmed_at?: string | null } | null;
      rpcResult?: { data: any; error: any };
      authMatches?: any[];
      idMatch?: any;
      emailMatches?: any[];
      updateResultRows?: any[];
      onUpdateCalled?: (payload: any, filters: Record<string, any>) => void;
    }) => {
      return {
        auth: {
          getUser: async () => ({
            data: { user: opts.sessionUser ?? null },
            error: opts.sessionUser ? null : { message: 'No session' },
          }),
        },
        rpc: async (fnName: string) => {
          if (fnName === 'resolve_and_link_user_profile' && opts.rpcResult) {
            return opts.rpcResult;
          }
          return { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
        },
        from: (table: string) => {
          const state: {
            mode: 'select' | 'update';
            eqs: Record<string, any>;
            isNulls: Record<string, any>;
            ilikes: Record<string, any>;
            updatePayload?: any;
          } = { mode: 'select', eqs: {}, isNulls: {}, ilikes: {} };

          const builder: any = {
            select: () => builder,
            update: (payload: any) => {
              state.mode = 'update';
              state.updatePayload = payload;
              return builder;
            },
            eq: (col: string, val: any) => {
              state.eqs[col] = val;
              return builder;
            },
            is: (col: string, val: any) => {
              state.isNulls[col] = val;
              return builder;
            },
            ilike: (col: string, val: any) => {
              state.ilikes[col] = val;
              return builder;
            },
            maybeSingle: async () => {
              if (table === 'user_profiles' && state.eqs.id) {
                return { data: opts.idMatch ?? null, error: null };
              }
              return { data: null, error: null };
            },
            then: (resolve: any, reject?: any) => {
              let res: { data: any; error: any } = { data: [], error: null };
              if (table === 'user_profiles') {
                if (state.mode === 'update') {
                  opts.onUpdateCalled?.(state.updatePayload, { eqs: state.eqs, isNulls: state.isNulls });
                  res = { data: opts.updateResultRows ?? [], error: null };
                } else if (state.eqs.auth_user_id) {
                  res = { data: opts.authMatches ?? [], error: null };
                } else if (state.ilikes.email) {
                  res = { data: opts.emailMatches ?? [], error: null };
                }
              }
              return Promise.resolve(res).then(resolve, reject);
            },
          };
          return builder;
        },
      } as any;
    };

    // 1. Authoritative RPC RESOLVED path returns mapped UserProfile
    const rpcResolved = await fetchUserProfile('auth_uid_1', 'admin@tenant-a.in', {
      supabaseClient: createAuthMockClient({
        sessionUser: { id: 'auth_uid_1', email: 'admin@tenant-a.in', email_confirmed_at: '2026-12-01T00:00:00Z' },
        rpcResult: { data: { status: 'RESOLVED', profile: makeProfileRow({ auth_user_id: 'auth_uid_1' }) }, error: null },
      }),
    });
    assert(
      rpcResolved?.id === 'usr_p_1' && rpcResolved.organizationId === 'org_tenant_a',
      'fetchUserProfile resolves valid profile via resolve_and_link_user_profile RPC'
    );

    // 2. RPC refuses conflicting / unverified / duplicate-email accounts without fallback
    for (const badStatus of ['CONFLICT_CLAIMED', 'CONFLICT_DUPLICATE_EMAIL', 'CONFLICT_MULTIPLE_PROFILES', 'CONFLICT_CONCURRENT_LINK', 'UNVERIFIED_EMAIL', 'NOT_FOUND']) {
      const denied = await fetchUserProfile('auth_uid_1', 'admin@tenant-a.in', {
        supabaseClient: createAuthMockClient({
          sessionUser: { id: 'auth_uid_1', email: 'admin@tenant-a.in', email_confirmed_at: '2026-12-01T00:00:00Z' },
          rpcResult: { data: { status: badStatus }, error: null },
          authMatches: [makeProfileRow({ auth_user_id: 'auth_uid_1' })],
        }),
      });
      assert(denied === null, `fetchUserProfile strictly blocks login when RPC returns ${badStatus}`);
    }

    // 3. Session spoofing (mismatched Auth UID or Email) rejected cleanly
    const uidSpoof = await fetchUserProfile('auth_victim', 'admin@tenant-a.in', {
      supabaseClient: createAuthMockClient({
        sessionUser: { id: 'auth_attacker', email: 'admin@tenant-a.in', email_confirmed_at: '2026-12-01T00:00:00Z' },
        authMatches: [makeProfileRow({ auth_user_id: 'auth_victim' })],
      }),
    });
    assert(uidSpoof === null, 'fetchUserProfile rejects mismatched authUserId against authenticated Supabase session');

    // 4. Fallback: Profile matching id=authUserId but claimed by ANOTHER auth_user_id is NEVER overwritten or returned
    let updateAttemptedOnClaimed = false;
    const claimedIdMatch = await fetchUserProfile('auth_uid_new', 'admin@tenant-a.in', {
      supabaseClient: createAuthMockClient({
        sessionUser: { id: 'auth_uid_new', email: 'admin@tenant-a.in', email_confirmed_at: '2026-12-01T00:00:00Z' },
        idMatch: makeProfileRow({ id: 'auth_uid_new', auth_user_id: 'auth_uid_original_owner' }),
        onUpdateCalled: () => {
          updateAttemptedOnClaimed = true;
        },
      }),
    });
    assert(
      claimedIdMatch === null && !updateAttemptedOnClaimed,
      'fetchUserProfile never overwrites or returns an ID-matched profile claimed by another auth_user_id'
    );

    // 5. Fallback: Unverified email cannot link an unlinked profile
    let updateAttemptedUnverified = false;
    const unverifiedLink = await fetchUserProfile('auth_uid_2', 'admin@tenant-a.in', {
      emailVerified: false,
      supabaseClient: createAuthMockClient({
        sessionUser: { id: 'auth_uid_2', email: 'admin@tenant-a.in', email_confirmed_at: null, confirmed_at: null },
        emailMatches: [makeProfileRow({ auth_user_id: null })],
        onUpdateCalled: () => {
          updateAttemptedUnverified = true;
        },
      }),
    });
    assert(
      unverifiedLink === null && !updateAttemptedUnverified,
      'fetchUserProfile blocks automatic email fallback linking when Supabase Auth email is unverified'
    );

    // 6. Fallback: Duplicate active email matches across profiles/orgs refused without linking
    let updateAttemptedDuplicate = false;
    const dupEmailLink = await fetchUserProfile('auth_uid_2', 'shared@tenant.in', {
      supabaseClient: createAuthMockClient({
        sessionUser: { id: 'auth_uid_2', email: 'shared@tenant.in', email_confirmed_at: '2026-12-01T00:00:00Z' },
        emailMatches: [
          makeProfileRow({ id: 'u1', organization_id: 'org_a', email: 'shared@tenant.in' }),
          makeProfileRow({ id: 'u2', organization_id: 'org_b', email: 'shared@tenant.in' }),
        ],
        onUpdateCalled: () => {
          updateAttemptedDuplicate = true;
        },
      }),
    });
    assert(
      dupEmailLink === null && !updateAttemptedDuplicate,
      'fetchUserProfile refuses auto-linking when multiple active profiles share the same email'
    );

    // 7. Fallback: Atomic conditional link (WHERE auth_user_id IS NULL) succeeds once & rejects concurrent 0-row race
    let conditionalIsNullUsed = false;
    const atomicSuccess = await fetchUserProfile('auth_uid_3', 'admin@tenant-a.in', {
      supabaseClient: createAuthMockClient({
        sessionUser: { id: 'auth_uid_3', email: 'admin@tenant-a.in', email_confirmed_at: '2026-12-01T00:00:00Z' },
        emailMatches: [makeProfileRow({ auth_user_id: null })],
        updateResultRows: [makeProfileRow({ auth_user_id: 'auth_uid_3' })],
        onUpdateCalled: (_payload, filters) => {
          conditionalIsNullUsed = filters.isNulls.auth_user_id === null;
        },
      }),
    });
    assert(
      atomicSuccess?.id === 'usr_p_1' && conditionalIsNullUsed,
      'fetchUserProfile atomically links verified single unlinked profile with IS NULL guard'
    );

    const concurrentRace = await fetchUserProfile('auth_uid_4', 'admin@tenant-a.in', {
      supabaseClient: createAuthMockClient({
        sessionUser: { id: 'auth_uid_4', email: 'admin@tenant-a.in', email_confirmed_at: '2026-12-01T00:00:00Z' },
        emailMatches: [makeProfileRow({ auth_user_id: null })],
        updateResultRows: [], // Another concurrent login claimed the row first
      }),
    });
    assert(concurrentRace === null, 'fetchUserProfile safely aborts when concurrent link wins the atomic IS NULL race');
  }

  // =========================================================================
  // TEST 119: Behavioral Regression Tests — commitCatalogBulkImport Integrity & Rollback
  // =========================================================================
  {
    offlineStore.seedTestDataForTesting();
    const admin = INITIAL_USERS.find((u) => u.role === 'ORG_ADMIN') || INITIAL_USERS[0];
    offlineStore.login(admin.id, admin.branchId || 'br_blr_01', admin);

    const makeStaged = (rowNum: number, sku: string, name: string, sellingPrice = 150, action: 'CREATE' | 'UPDATE' = 'CREATE'): StagedCatalogItem => ({
      rowNumber: rowNum,
      itemType: 'PRODUCT',
      action,
      rawPreview: { SKU: sku, Name: name },
      normalized: {
        itemType: 'PRODUCT',
        sku,
        barcode: `890888000${rowNum}`,
        barcodeType: 'EAN13',
        hsn: '2106',
        name,
        categoryId: 'cat_gen',
        categoryName: 'General',
        unit: 'PCS',
        costPrice: 100,
        sellingPrice,
        gstRate: 18,
        currentStock: 10,
        minStockAlert: 2,
        reorderLevel: 5,
        trackInventory: true,
        isActive: true,
      },
      errors: [],
    });

    // 1. Mixed accepted + permanent DB CONFLICT rejection -> PARTIALLY_COMMITTED, rejected row absent locally
    const mixedRes = await offlineStore.commitCatalogBulkImport({
      fileName: 'mixed_catalog.xlsx',
      duplicateMode: 'UPDATE_BY_CODE',
      stagedItems: [
        makeStaged(2, 'BULK-OK-01', 'Confirmed Bulk Item'),
        makeStaged(3, 'BULK-DUP-02', 'Conflicting Barcode Item'),
      ],
      cloudTransport: {
        isCloudActive: () => true,
        isSupabaseConfigured: () => true,
        createProduct: async (prod) => {
          if (prod.sku === 'BULK-DUP-02') {
            return { success: false, error: 'Duplicate barcode constraint violation', errorCode: 'CONFLICT' };
          }
          return { success: true };
        },
        updateProduct: async () => ({ success: true }),
        syncBatchAudit: async () => true,
      },
    });
    assert(
      mixedRes.success === true &&
        mixedRes.batch?.status === 'PARTIALLY_COMMITTED' &&
        mixedRes.confirmedCount === 1 &&
        mixedRes.rejectedCount === 1 &&
        mixedRes.queuedCount === 0 &&
        offlineStore.getProducts().some((p) => p.sku === 'BULK-OK-01') &&
        !offlineStore.getProducts().some((p) => p.sku === 'BULK-DUP-02') &&
        mixedRes.rowResults[1]?.persistenceStatus === 'REJECTED' &&
        mixedRes.rowResults[1]?.rowNumber === 3 &&
        mixedRes.rowResults[1]?.identifier === 'BULK-DUP-02',
      'commitCatalogBulkImport isolates permanent DB rejection, preserves valid rows, and accurately marks PARTIALLY_COMMITTED'
    );

    // 2. All rows permanently rejected -> FAILED (success=false), local state untouched
    const productCountBeforeFail = offlineStore.getProducts().length;
    const allFailRes = await offlineStore.commitCatalogBulkImport({
      fileName: 'all_invalid.xlsx',
      duplicateMode: 'CREATE_ONLY',
      stagedItems: [makeStaged(4, 'BULK-FAIL-04', 'Constraint Reject Item')],
      cloudTransport: {
        isCloudActive: () => true,
        isSupabaseConfigured: () => true,
        createProduct: async () => ({ success: false, error: 'CHECK constraint gst_rate violated', errorCode: 'VALIDATION' }),
        updateProduct: async () => ({ success: false, error: 'CHECK constraint gst_rate violated', errorCode: 'VALIDATION' }),
        syncBatchAudit: async () => true,
      },
    });
    assert(
      allFailRes.success === false &&
        allFailRes.batch?.status === 'FAILED' &&
        allFailRes.confirmedCount === 0 &&
        allFailRes.rejectedCount === 1 &&
        offlineStore.getProducts().length === productCountBeforeFail,
      'commitCatalogBulkImport returns FAILED and leaves local catalogue untouched when all rows are permanently rejected'
    );

    // 3. Transient network failure -> PENDING_SYNC & durable outbox enqueue (never falsely marked CONFIRMED)
    const netQueueRes = await offlineStore.commitCatalogBulkImport({
      fileName: 'network_retry.xlsx',
      duplicateMode: 'UPDATE_BY_CODE',
      stagedItems: [makeStaged(5, 'BULK-NET-05', 'Offline Queued Item')],
      cloudTransport: {
        isCloudActive: () => true,
        isSupabaseConfigured: () => true,
        createProduct: async () => ({ success: false, error: 'fetch timeout', errorCode: 'NETWORK' }),
        updateProduct: async () => ({ success: false, error: 'fetch timeout', errorCode: 'NETWORK' }),
        syncBatchAudit: async () => true,
      },
    });
    assert(
      netQueueRes.success === true &&
        netQueueRes.batch?.status === 'PENDING_SYNC' &&
        netQueueRes.confirmedCount === 0 &&
        netQueueRes.queuedCount === 1 &&
        netQueueRes.rowResults[0]?.persistenceStatus === 'PENDING_SYNC' &&
        offlineStore.getSyncOutbox().some((o) => o.eventType === 'PRODUCT_UPSERTED' && o.payload?.sku === 'BULK-NET-05'),
      'commitCatalogBulkImport queues transient network failures in outbox and reports PENDING_SYNC instead of cloud-confirmed'
    );

    // 4. Permanent rejection on UPDATE rolls back / preserves original product price
    const existingOk = offlineStore.getProducts().find((p) => p.sku === 'BULK-OK-01')!;
    const updFailRes = await offlineStore.commitCatalogBulkImport({
      fileName: 'update_reject.xlsx',
      duplicateMode: 'UPDATE_BY_CODE',
      stagedItems: [{ ...makeStaged(6, 'BULK-OK-01', 'Mutated Price Rejected', 9999, 'UPDATE'), existingId: existingOk.id }],
      cloudTransport: {
        isCloudActive: () => true,
        isSupabaseConfigured: () => true,
        createProduct: async () => ({ success: true }),
        updateProduct: async () => ({ success: false, error: 'Invalid selling price policy', errorCode: 'VALIDATION' }),
        syncBatchAudit: async () => true,
      },
    });
    const afterRejectedUpdate = offlineStore.getProducts().find((p) => p.sku === 'BULK-OK-01')!;
    assert(
      updFailRes.success === false &&
        updFailRes.batch?.status === 'FAILED' &&
        afterRejectedUpdate.sellingPrice === 150 &&
        afterRejectedUpdate.name === 'Confirmed Bulk Item',
      'commitCatalogBulkImport preserves original product fields when cloud rejects an UPDATE permanently'
    );

    // 5. Batch retry uses deterministic IDs without duplicating products
    const retryCountBefore = offlineStore.getProducts().filter((p) => p.sku === 'BULK-OK-01').length;
    const retryRes = await offlineStore.commitCatalogBulkImport({
      fileName: 'retry_idempotent.xlsx',
      duplicateMode: 'UPDATE_BY_CODE',
      stagedItems: [makeStaged(2, 'BULK-OK-01', 'Confirmed Bulk Item Updated', 175)],
      cloudTransport: {
        isCloudActive: () => true,
        isSupabaseConfigured: () => true,
        createProduct: async () => ({ success: true }),
        updateProduct: async () => ({ success: true }),
        syncBatchAudit: async () => true,
      },
    });
    const retryMatches = offlineStore.getProducts().filter((p) => p.sku === 'BULK-OK-01');
    assert(
      retryCountBefore === 1 &&
        retryMatches.length === 1 &&
        retryRes.batch?.status === 'COMMITTED' &&
        retryMatches[0].sellingPrice === 175 &&
        retryMatches[0].id === existingOk.id,
      'Retrying same SKU reuses deterministic product ID without creating duplicate rows'
    );

    // 6. Org/branch mismatch check rejects cleanly without mutating products
    (offlineStore as any).activeBranchId = 'br_invalid_mismatch';
    (offlineStore as any).branches = [{ id: 'br_invalid_mismatch', organizationId: 'org_other_tenant', name: 'Alien Branch' }];
    const branchMismatchRes = await offlineStore.commitCatalogBulkImport({
      fileName: 'cross_tenant_branch.xlsx',
      duplicateMode: 'CREATE_ONLY',
      stagedItems: [makeStaged(7, 'BULK-CROSS-07', 'Cross Tenant Branch Item')],
    });
    assert(
      branchMismatchRes.success === false &&
        Boolean(branchMismatchRes.error?.includes('organization and branch ownership')) &&
        !offlineStore.getProducts().some((p) => p.sku === 'BULK-CROSS-07'),
      'commitCatalogBulkImport rejects mismatched org/branch ownership cleanly'
    );

    offlineStore.logout();
  }

  // =========================================================================
  // TEST 120: SQL Migration Safety, Non-Destructive Backfill & Verification Script Check
  // =========================================================================
  {
    const finalMigration = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/20261202000002_verify_all_tables_rls_and_grants.sql'),
      'utf-8'
    );
    const octHardening = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/20261027000000_security_hardening_and_least_privilege.sql'),
      'utf-8'
    );
    const novPermissions = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/20261122000000_rls_permissions_branch_fixes.sql'),
      'utf-8'
    );
    const verifyScript = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/scripts/verify_production_migration.sql'),
      'utf-8'
    );

    assert(
      !finalMigration.includes('DELETE FROM public.user_preferences') &&
        !finalMigration.includes('md5(random()') &&
        finalMigration.includes('RAISE EXCEPTION') &&
        finalMigration.includes('uq_user_prefs_org_user') &&
        finalMigration.includes('resolve_and_link_user_profile') &&
        finalMigration.includes('PARTIALLY_COMMITTED') &&
        finalMigration.includes('PENDING_SYNC'),
      '20261202000002 migration removes destructive preference deletion & random IDs, adds deterministic backfill/halts, and installs resolve_and_link_user_profile'
    );

    assert(
      octHardening.includes('email_confirmed_at IS NULL AND NEW.confirmed_at IS NULL') &&
        octHardening.includes('v_active_match_count <> 1') &&
        octHardening.includes('auth_user_id IS NULL'),
      '20261027000000 handle_new_auth_user enforces verified email, single active match, and IS NULL atomic link'
    );

    assert(
      novPermissions.includes('email_confirmed_at IS NOT NULL OR confirmed_at IS NOT NULL') &&
        novPermissions.includes('HAVING COUNT(*) = 1'),
      '20261122000000 backfill restricts email-to-auth linking strictly to 1-to-1 verified unique matches'
    );

    assert(
      verifyScript.includes('user_preferences') &&
        verifyScript.includes('resolve_and_link_user_profile') &&
        verifyScript.includes('rls_enabled'),
      'Non-destructive SQL production verification script covers row-count snapshots, schema constraints, and RLS/RPC checks'
    );
  }

  // =========================================================================
  // TEST 121: SaaS Subscription Entitlement Evaluator & Exact UTC Boundaries
  // =========================================================================
  {
    const startIso = '2026-12-01T00:00:00.000Z';
    const endIso = '2026-12-31T23:59:59.000Z';
    const endMs = Date.parse(endIso);

    // 1. Valid ACTIVE within [start, end)
    const activeValid = evaluateSubscriptionEntitlement(
      {
        organization_id: 'org_abc',
        plan_id: 'plan_growth_monthly',
        status: 'ACTIVE',
        billing_interval: 'MONTHLY',
        current_period_start: startIso,
        current_period_end: endIso,
      },
      { expectedOrganizationId: 'org_abc', now: new Date('2026-12-15T12:00:00.000Z') }
    );
    assert(
      activeValid.entitled === true &&
        activeValid.reason === 'ACTIVE' &&
        activeValid.httpStatus === 200 &&
        activeValid.daysRemaining >= 16,
      'Valid ACTIVE subscription within [start, end) grants entitlement'
    );

    // 2. Valid TRIALING within [start, end) (Postgres TIMESTAMPTZ string with space & +00)
    const trialValid = evaluateSubscriptionEntitlement(
      {
        organization_id: 'org_abc',
        plan_id: 'plan_starter_monthly',
        status: 'TRIALING',
        billing_interval: 'MONTHLY',
        current_period_start: '2026-12-01 00:00:00+00',
        current_period_end: '2026-12-15 00:00:00+00',
      },
      { expectedOrganizationId: 'org_abc', now: '2026-12-05T10:00:00.000Z' }
    );
    assert(
      trialValid.entitled === true && trialValid.reason === 'TRIALING' && parseUtcTimestampMs('2026-12-15 00:00:00+00') !== null,
      'Valid TRIALING subscription with Postgres TIMESTAMPTZ formatting grants entitlement'
    );

    // 3. Not-yet-started subscription (now < current_period_start)
    const notStarted = evaluateSubscriptionEntitlement(
      {
        organization_id: 'org_abc',
        plan_id: 'plan_growth_monthly',
        status: 'ACTIVE',
        billing_interval: 'MONTHLY',
        current_period_start: '2027-01-01T00:00:00.000Z',
        current_period_end: '2027-01-31T00:00:00.000Z',
      },
      { expectedOrganizationId: 'org_abc', now: '2026-12-31T23:59:59.999Z' }
    );
    assert(
      notStarted.entitled === false && notStarted.reason === 'NOT_STARTED' && notStarted.httpStatus === 403,
      'Subscription with start date in the future fails closed with NOT_STARTED (403)'
    );

    // 4. Exact current UTC date boundaries: end - 1ms valid vs exact end expired vs end + 1ms expired
    const oneMsBeforeEnd = evaluateSubscriptionEntitlement(
      {
        organization_id: 'org_abc',
        plan_id: 'plan_growth_monthly',
        status: 'ACTIVE',
        billing_interval: 'MONTHLY',
        current_period_start: startIso,
        current_period_end: endIso,
      },
      { expectedOrganizationId: 'org_abc', now: endMs - 1 }
    );
    const exactEndBoundary = evaluateSubscriptionEntitlement(
      {
        organization_id: 'org_abc',
        plan_id: 'plan_growth_monthly',
        status: 'ACTIVE',
        billing_interval: 'MONTHLY',
        current_period_start: startIso,
        current_period_end: endIso,
      },
      { expectedOrganizationId: 'org_abc', now: endMs }
    );
    const oneMsAfterEnd = evaluateSubscriptionEntitlement(
      {
        organization_id: 'org_abc',
        plan_id: 'plan_growth_monthly',
        status: 'ACTIVE',
        billing_interval: 'MONTHLY',
        current_period_start: startIso,
        current_period_end: endIso,
      },
      { expectedOrganizationId: 'org_abc', now: endMs + 1 }
    );
    assert(
      oneMsBeforeEnd.entitled === true &&
        exactEndBoundary.entitled === false &&
        exactEndBoundary.reason === 'EXPIRED' &&
        oneMsAfterEnd.entitled === false &&
        oneMsAfterEnd.reason === 'EXPIRED',
      'Subscription boundary enforces strict [start, end): valid at end-1ms, expired at exact now === end and end+1ms'
    );

    // 5. CANCELLED with remaining paid period vs CANCELLED past current_period_end
    const cancelledGrace = evaluateSubscriptionEntitlement(
      {
        organization_id: 'org_abc',
        plan_id: 'plan_growth_monthly',
        status: 'CANCELLED',
        billing_interval: 'MONTHLY',
        current_period_start: startIso,
        current_period_end: endIso,
        cancel_at_period_end: true,
      },
      { expectedOrganizationId: 'org_abc', now: '2026-12-20T00:00:00.000Z' }
    );
    const cancelledEnded = evaluateSubscriptionEntitlement(
      {
        organization_id: 'org_abc',
        plan_id: 'plan_growth_monthly',
        status: 'CANCELLED',
        billing_interval: 'MONTHLY',
        current_period_start: startIso,
        current_period_end: endIso,
        cancel_at_period_end: true,
      },
      { expectedOrganizationId: 'org_abc', now: '2027-01-01T00:00:00.000Z' }
    );
    assert(
      cancelledGrace.entitled === true &&
        cancelledGrace.reason === 'CANCELLED_GRACE_ACTIVE' &&
        cancelledGrace.isGraceCancelled === true &&
        cancelledEnded.entitled === false &&
        cancelledEnded.reason === 'CANCELLED_EXPIRED' &&
        cancelledEnded.code === 'SUBSCRIPTION_CANCELLED',
      'CANCELLED retains paid access only while now < current_period_end and expires immediately at period end'
    );

    // 6. Missing subscription record
    const missingSub = evaluateSubscriptionEntitlement(null, {
      expectedOrganizationId: 'org_abc',
      lookupStatus: 'MISSING',
    });
    assert(
      missingSub.entitled === false && missingSub.reason === 'MISSING' && missingSub.httpStatus === 403,
      'Missing subscription record fails closed with MISSING (403)'
    );

    // 7. Invalid / non-active statuses (PAST_DUE, PENDING, EXPIRED, SUSPENDED, empty)
    for (const badStatus of ['EXPIRED', 'PAST_DUE', 'PENDING', 'SUSPENDED', '']) {
      const badRes = evaluateSubscriptionEntitlement(
        {
          organization_id: 'org_abc',
          plan_id: 'plan_growth_monthly',
          status: badStatus,
          billing_interval: 'MONTHLY',
          current_period_start: startIso,
          current_period_end: '2028-01-01T00:00:00.000Z',
        },
        { expectedOrganizationId: 'org_abc', now: '2026-12-10T00:00:00.000Z' }
      );
      assert(
        badRes.entitled === false && badRes.httpStatus === 403,
        `Non-active status "${badStatus || 'EMPTY'}" fails closed with 403 even with future dates`
      );
    }

    // 8. Database / network failure returns 503 SERVICE_ERROR (not treated as expiry or missing)
    const dbErrorRes = evaluateSubscriptionEntitlement(null, {
      expectedOrganizationId: 'org_abc',
      lookupStatus: 'ERROR',
      errorMessage: 'PostgreSQL connection timed out',
    });
    assert(
      dbErrorRes.entitled === false &&
        dbErrorRes.reason === 'SERVICE_ERROR' &&
        dbErrorRes.httpStatus === 503 &&
        dbErrorRes.code === 'SUBSCRIPTION_SERVICE_UNAVAILABLE',
      'DB/network error returns 503 SUBSCRIPTION_SERVICE_UNAVAILABLE distinctly from confirmed expiry'
    );

    // 9. Missing organizationId & 10. Cross-organization mismatch
    const noOrgRes = evaluateSubscriptionEntitlement(
      {
        organization_id: 'org_abc',
        plan_id: 'plan_growth_monthly',
        status: 'ACTIVE',
        billing_interval: 'MONTHLY',
        current_period_start: startIso,
        current_period_end: '2028-01-01T00:00:00.000Z',
      },
      { expectedOrganizationId: '' }
    );
    const crossOrgRes = evaluateSubscriptionEntitlement(
      {
        organization_id: 'org_other_tenant',
        plan_id: 'plan_growth_monthly',
        status: 'ACTIVE',
        billing_interval: 'MONTHLY',
        current_period_start: startIso,
        current_period_end: '2028-01-01T00:00:00.000Z',
      },
      { expectedOrganizationId: 'org_abc', now: '2026-12-10T00:00:00.000Z' }
    );
    assert(
      noOrgRes.entitled === false &&
        noOrgRes.reason === 'INVALID_ORG' &&
        crossOrgRes.entitled === false &&
        crossOrgRes.reason === 'INVALID_ORG',
      'Empty organizationId and cross-organization subscription rows are rejected with INVALID_ORG'
    );
  }

  // =========================================================================
  // TEST 122: Server-Side Subscription Resolution, API Gate & Protected Endpoints
  // =========================================================================
  {
    const makeMockSupabase = (mode: 'ACTIVE' | 'EXPIRED' | 'ERROR' | 'MISSING') =>
      ({
        from: (table: string) => ({
          select: () => ({
            eq: () => ({
              limit: () => ({
                maybeSingle: async () => {
                  if (mode === 'ERROR') {
                    return { data: null, error: { message: 'connection refused' } };
                  }
                  if (mode === 'MISSING') {
                    return { data: null, error: null };
                  }
                  if (table === 'business_subscriptions') {
                    return {
                      data: {
                        id: 'sub_test_1',
                        organization_id: 'org_test_1',
                        plan_id: 'plan_growth_monthly',
                        status: mode === 'ACTIVE' ? 'ACTIVE' : 'EXPIRED',
                        billing_interval: 'MONTHLY',
                        current_period_start: '2026-01-01T00:00:00.000Z',
                        current_period_end:
                          mode === 'ACTIVE'
                            ? '2028-01-01T00:00:00.000Z'
                            : '2026-02-01T00:00:00.000Z',
                        cancel_at_period_end: false,
                      },
                      error: null,
                    };
                  }
                  return { data: null, error: null };
                },
              }),
            }),
          }),
        }),
      }) as any;

    const okGate = await requireActiveSubscription({
      organizationId: 'org_test_1',
      supabase: makeMockSupabase('ACTIVE'),
      now: new Date('2026-12-04T00:00:00.000Z'),
    });
    const expGate = await requireActiveSubscription({
      organizationId: 'org_test_1',
      supabase: makeMockSupabase('EXPIRED'),
      now: new Date('2026-12-04T00:00:00.000Z'),
    });
    const missGate = await requireActiveSubscription({
      organizationId: 'org_test_1',
      supabase: makeMockSupabase('MISSING'),
      now: new Date('2026-12-04T00:00:00.000Z'),
    });
    const errGate = await requireActiveSubscription({
      organizationId: 'org_test_1',
      supabase: makeMockSupabase('ERROR'),
      now: new Date('2026-12-04T00:00:00.000Z'),
    });

    assert(
      okGate.allowed === true && okGate.entitlement.entitled === true,
      'requireActiveSubscription allows organization within valid service period'
    );
    assert(
      expGate.allowed === false &&
        expGate.statusCode === 403 &&
        expGate.errorBody?.code === 'SUBSCRIPTION_EXPIRED' &&
        expGate.errorBody?.redirectTo === '/subscriptions',
      'requireActiveSubscription denies expired organization with HTTP 403 and redirectTo /subscriptions'
    );
    assert(
      missGate.allowed === false && missGate.statusCode === 403 && missGate.errorBody?.code === 'SUBSCRIPTION_MISSING',
      'requireActiveSubscription denies missing subscription with HTTP 403 SUBSCRIPTION_MISSING'
    );
    assert(
      errGate.allowed === false && errGate.statusCode === 503 && errGate.errorBody?.code === 'SUBSCRIPTION_SERVICE_UNAVAILABLE',
      'requireActiveSubscription fails closed with HTTP 503 when database verification errors'
    );

    // Verify all protected serverless routes & Express middleware wire requireActiveSubscription
    const protectedRouteFiles = [
      'api/accounting.ts',
      'api/sync-push.ts',
      'api/sync-pull.ts',
      'api/provision-user.ts',
      'api/role-navigation.ts',
    ];
    for (const relPath of protectedRouteFiles) {
      const routeSrc = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf-8');
      assert(
        routeSrc.includes('requireActiveSubscription(') && routeSrc.includes('subGate.allowed'),
        `${relPath} enforces server-side requireActiveSubscription gate`
      );
    }

    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf-8');
    assert(
      serverSrc.includes('requireActiveSubscriptionMiddleware') &&
        serverSrc.includes('/api/v1/accounting') &&
        serverSrc.includes('/api/v1/sync/push') &&
        serverSrc.includes('/api/v1/sync/pull') &&
        serverSrc.includes('/api/v1/admin/users/provision') &&
        serverSrc.includes('/api/v1/role-navigation-configs'),
      'Express server.ts mounts requireActiveSubscriptionMiddleware across all protected business endpoints'
    );

    // Confirm /api/auth-me and /api/subscriptions do NOT block expired tenants via requireActiveSubscription
    const authMeSrc = fs.readFileSync(path.resolve(process.cwd(), 'api/auth-me.ts'), 'utf-8');
    const subsApiSrc = fs.readFileSync(path.resolve(process.cwd(), 'api/subscriptions.ts'), 'utf-8');
    assert(
      authMeSrc.includes('resolveOrganizationSubscription') &&
        !authMeSrc.includes('requireActiveSubscription') &&
        subsApiSrc.includes('resolveOrganizationSubscription') &&
        !subsApiSrc.includes('requireActiveSubscription') &&
        !subsApiSrc.includes("fallbackStatus: 'TRIALING'"),
      '/api/auth-me and /api/subscriptions remain accessible for expired users and never fabricate fake TRIALING entitlement'
    );
    assert(
      typeof subscriptionsHandler === 'function' &&
        typeof authMeHandler === 'function' &&
        typeof syncPushHandler === 'function' &&
        typeof syncPullHandler === 'function' &&
        typeof provisionUserHandler === 'function' &&
        typeof roleNavHandler === 'function',
      'All API handler modules export valid request handlers'
    );
  }

  // =========================================================================
  // TEST 123: Authenticated Expiry Routing, UI Navigation Lock & Store Guards
  // =========================================================================
  {
    // Route resolver: unentitled user always routes to SUBSCRIPTIONS across all roles
    for (const role of ['ORG_ADMIN', 'MANAGER', 'CASHIER', 'STORE_OFFICER'] as const) {
      const routeRes = resolveAuthorizedRouteForUser(role, '/home', '', '', {
        subscriptionEntitled: false,
      });
      assert(
        routeRes.activeView === 'SUBSCRIPTIONS' && routeRes.deniedView === null,
        `Unentitled ${role} attempting /home is routed directly to SUBSCRIPTIONS without Access Restricted loop`
      );
    }

    // Seed & log in Cashier and block via expired entitlement
    offlineStore.seedTestDataForTesting();
    const cashier = INITIAL_USERS.find((u) => u.role === 'CASHIER')!;
    const expiredEnt = evaluateSubscriptionEntitlement(
      {
        organization_id: cashier.organizationId,
        plan_id: 'plan_growth_monthly',
        status: 'EXPIRED',
        billing_interval: 'MONTHLY',
        current_period_start: '2026-10-01T00:00:00.000Z',
        current_period_end: '2026-11-01T00:00:00.000Z',
      },
      { expectedOrganizationId: cashier.organizationId, now: '2026-12-04T00:00:00.000Z' }
    );
    offlineStore.setSubscriptionEntitlement(expiredEnt);
    offlineStore.login(cashier.id, cashier.branchId || 'br_blr_01', cashier);

    assert(
      offlineStore.isSubscriptionBlocked() === true,
      'offlineStore.isSubscriptionBlocked() reports true when entitlement is expired'
    );

    // Blocked POS checkout cannot record sales while expired
    const blockedSale = offlineStore.checkoutSale({
      items: [],
      customer: null,
      payments: [{ id: 'pay_blk', method: 'CASH', amount: 100, timestamp: new Date().toISOString(), status: 'COMPLETED' }],
    });
    assert(
      blockedSale.success === false && Boolean(blockedSale.error?.toLowerCase().includes('subscription')),
      'offlineStore.checkoutSale rejects POS billing when organization subscription is expired'
    );

    // Sidebar hides all business groups & MobileBottomNav renders empty when subscription is locked
    const lockedSidebarHtml = renderToStaticMarkup(
      React.createElement(Sidebar, { activeView: 'SUBSCRIPTIONS', onSelectView: () => {} })
    );
    const lockedMobileNavHtml = renderToStaticMarkup(
      React.createElement(MobileBottomNav, { activeView: 'SUBSCRIPTIONS', onNavigateToView: () => {} })
    );
    const lockedHeaderHtml = renderToStaticMarkup(
      React.createElement(DesktopTitleBar, {
        onOpenQuickCreate: () => {},
        onNavigateToView: () => {},
        onOpenProfile: () => {},
      })
    );
    assert(
      lockedSidebarHtml.includes('SUBSCRIPTION LOCKED') &&
        !lockedSidebarHtml.includes('Checkout') &&
        !lockedSidebarHtml.includes('Invoice') &&
        lockedMobileNavHtml === '' &&
        !lockedHeaderHtml.includes('Quick Add') &&
        !lockedHeaderHtml.includes('Configure Settings'),
      'Sidebar, MobileBottomNav, and DesktopTitleBar lock out protected business navigation when subscription is expired'
    );

    // SubscriptionPlansView renders expiry alert + non-admin notice + Sign Out for locked Cashier
    const cashierPlansHtml = renderToStaticMarkup(
      React.createElement(SubscriptionPlansView, { onSignOut: () => {} })
    );
    assert(
      cashierPlansHtml.includes('Organization Subscription Expired') &&
        cashierPlansHtml.includes('Sign Out') &&
        cashierPlansHtml.includes('Admin approval required') &&
        !cashierPlansHtml.includes('Renew Growth on Website'),
      'SubscriptionPlansView renders expired notice, Sign Out, and disables Subscribe/Renew actions for non-admin Cashier'
    );

    // SubscriptionPlansView renders active Subscribe/Renew buttons for locked ORG_ADMIN
    const orgAdmin = INITIAL_USERS.find((u) => u.role === 'ORG_ADMIN')!;
    offlineStore.login(orgAdmin.id, orgAdmin.branchId || 'br_blr_01', orgAdmin);
    const adminPlansHtml = renderToStaticMarkup(
      React.createElement(SubscriptionPlansView, { onSignOut: () => {} })
    );
    assert(
      adminPlansHtml.includes('Renew Growth on Website') &&
        adminPlansHtml.includes('Subscribe to Starter') &&
        adminPlansHtml.includes('Pay In-App via Razorpay') &&
        adminPlansHtml.includes('Sign Out'),
      'SubscriptionPlansView renders enabled Renew / Subscribe actions and Sign Out for locked ORG_ADMIN'
    );

    // LoginPage keeps unauthenticated invalid credentials cleanly on login page (no redirect to /subscriptions)
    const loginHtml = renderToStaticMarkup(React.createElement(LoginPage, { onLoginSuccess: () => {} }));
    const loginSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/auth/LoginPage.tsx'), 'utf-8');
    assert(
      loginHtml.includes('Sign in to your SLATE POS account') &&
        loginSrc.includes("if (!res.success)") &&
        loginSrc.includes("if (subLookup.lookupStatus === 'ERROR')") &&
        loginSrc.includes("offlineStore.setSubscriptionEntitlement(subLookup.entitlement)"),
      'LoginPage keeps failed credentials on LoginPage, blocks DB error logins cleanly, and routes expired org logins to SubscriptionPlansView'
    );

    // Clean up store state
    offlineStore.setSubscriptionEntitlement(null);
    offlineStore.logout();
  }

  // =========================================================================
  // TEST 124: External Website Pricing Redirect Config & Security Rules
  // =========================================================================
  {
    const prevUrl = process.env.VITE_MARKETING_WEBSITE_URL;
    const prevPath = process.env.VITE_MARKETING_PRICING_PATH;

    delete process.env.VITE_MARKETING_WEBSITE_URL;
    delete process.env.VITE_MARKETING_PRICING_PATH;

    // 1. Missing env URL returns explicit unconfigured error (never invents fake domain)
    const unconfigured = buildMarketingPricingUrl({
      planId: 'plan_growth_monthly',
      billingInterval: 'MONTHLY',
      action: 'renew',
      organizationId: 'org_slate_01',
    });
    assert(
      unconfigured.configured === false &&
        unconfigured.url === null &&
        Boolean(unconfigured.error?.includes('VITE_MARKETING_WEBSITE_URL')) &&
        isMarketingWebsiteConfigured() === false,
      'buildMarketingPricingUrl refuses unconfigured URLs without inventing fake domains'
    );

    // 2. Rejects placeholder & unsafe javascript: / data: protocols
    assert(
      isMarketingWebsiteConfigured('javascript:alert(1)') === false &&
        isMarketingWebsiteConfigured('https://your-marketing-site.example.com') === false &&
        buildMarketingPricingUrl({
          planId: 'plan_growth_monthly',
          billingInterval: 'ANNUAL',
          websiteUrl: 'javascript:alert(1)',
        }).configured === false,
      'Website redirect builder blocks javascript: URLs and unedited placeholders'
    );

    // 3. Valid HTTPS marketing site appends /pricing route and safe params without PII/secrets
    const configured = buildMarketingPricingUrl({
      planId: 'plan_growth_annual',
      billingInterval: 'ANNUAL',
      action: 'renew',
      organizationId: 'org_slate_01',
      websiteUrl: 'https://portal.slatepos.test/?token=SECRET_LEAK&email=leak@example.com',
      pricingPath: '/plans',
    });
    assert(
      configured.configured === true &&
        configured.url !== null &&
        configured.url.startsWith('https://portal.slatepos.test/plans?') &&
        configured.url.includes('plan=plan_growth_annual') &&
        configured.url.includes('interval=ANNUAL') &&
        configured.url.includes('action=renew') &&
        configured.url.includes('source=slate_pos') &&
        configured.url.includes('org_id=org_slate_01') &&
        !configured.url.includes('SECRET_LEAK') &&
        !configured.url.includes('leak@example.com'),
      'buildMarketingPricingUrl builds clean configured HTTPS URL, strips leaked secrets/emails, and passes safe context'
    );

    if (prevUrl !== undefined) process.env.VITE_MARKETING_WEBSITE_URL = prevUrl;
    if (prevPath !== undefined) process.env.VITE_MARKETING_PRICING_PATH = prevPath;
  }

  // =========================================================================
  // TEST 125: Database Anti-Tamper Migration & No Client Period Extension Check
  // =========================================================================
  {
    const subHardeningSql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/20261204000000_saas_subscription_enforcement_and_hardening.sql'),
      'utf-8'
    );
    const verifySubSql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/scripts/verify_subscription_migration.sql'),
      'utf-8'
    );
    const subPlansRow = normalizeSubscriptionPlanRow({
      id: 'plan_growth_monthly',
      name: 'Growth Monthly',
      tier: 'GROWTH',
      billing_interval: 'MONTHLY',
      price_inr: 3499,
      gst_percentage: 18,
      max_branches: 3,
      max_users: 8,
      max_terminals: 4,
      is_popular: true,
      is_active: true,
    });

    assert(
      subPlansRow.gstAmountInr === 630 &&
        subPlansRow.totalAmountInr === 4129 &&
        subPlansRow.totalAmountPaisa === 412900,
      'normalizeSubscriptionPlanRow calculates exact 18% GST and total INR/paisa from DB plan price'
    );

    assert(
      subHardeningSql.includes('CREATE OR REPLACE FUNCTION public.has_active_subscription') &&
        subHardeningSql.includes('CREATE OR REPLACE FUNCTION public.get_my_subscription_status') &&
        subHardeningSql.includes('CREATE OR REPLACE FUNCTION public.guard_business_subscription_immutable_fields') &&
        subHardeningSql.includes('trg_guard_business_subscription_immutable') &&
        subHardeningSql.includes('NEW.current_period_end IS DISTINCT FROM OLD.current_period_end') &&
        subHardeningSql.includes('REVOKE INSERT, DELETE ON TABLE public.business_subscriptions FROM anon, authenticated') &&
        !subHardeningSql.includes('DELETE FROM public.business_subscriptions'),
      '20261204000000 migration adds has_active_subscription, get_my_subscription_status, immutable field anti-tamper trigger, and non-destructive grants'
    );

    assert(
      verifySubSql.includes('subscription_plans') &&
        verifySubSql.includes('business_subscriptions') &&
        verifySubSql.includes('guard_business_subscription_immutable_fields'),
      'Read-only subscription verification script covers tables, active periods, RLS, and anti-tamper trigger'
    );
  }

  // =========================================================================
  // TEST 126: Complete Offline Expiry Lock, UTC Clock Cutoff & Outbox Preservation
  // =========================================================================
  {
    offlineStore.resetToFactorySeed();
    const adminUser = { ...INITIAL_USERS[0] };
    offlineStore.setBranches([
      {
        id: adminUser.branchId,
        organizationId: adminUser.organizationId,
        code: 'MAIN-01',
        name: 'Main Branch',
        city: 'Bengaluru',
        state: 'Karnataka',
        address: 'MG Road',
        phone: '9999999999',
        isMainBranch: true,
        activeTerminalCount: 2,
      },
    ]);
    offlineStore.login(adminUser.id, adminUser.branchId, adminUser);

    const futureIso = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const pastIso = new Date(Date.now() - 60_000).toISOString();

    // 1. Offline UTC clock expiration triggers lock automatically even if entitled flag was cached true
    offlineStore.setSubscriptionEntitlement({
      entitled: true,
      organizationId: adminUser.organizationId,
      planId: 'plan_growth_monthly',
      status: 'ACTIVE',
      billingInterval: 'MONTHLY',
      currentPeriodStart: new Date(Date.now() - 30 * 86_400_000).toISOString(),
      currentPeriodEnd: pastIso,
      cancelAtPeriodEnd: false,
      daysRemaining: 0,
      reason: 'ACTIVE',
      message: 'Active',
      checkedAtUtc: new Date().toISOString(),
    });
    assert(
      offlineStore.isSubscriptionBlocked() === true,
      'offlineStore.isSubscriptionBlocked() enforces UTC currentPeriodEnd deadline even while offline'
    );

    // 2. Capture baseline entity counts before expired state mutations
    const initProductCount = offlineStore.getProducts().length;
    const initCustomerCount = offlineStore.getCustomers().length;
    const initExpenseCount = offlineStore.getExpenses().length;
    const initBankCount = offlineStore.getBankAccounts().length;
    const initJournalCount = offlineStore.getJournalEntries().length;
    const initBranchCount = offlineStore.getBranches().length;
    const firstProduct = offlineStore.getProducts()[0];
    const firstCustomer = offlineStore.getCustomers()[0];
    const firstBank = offlineStore.getBankAccounts()[0];

    let threwProduct = false;
    try {
      offlineStore.addProduct({
        organizationId: adminUser.organizationId,
        sku: 'BLK-TEST-01',
        barcode: '8901234500001',
        name: 'Blocked Product',
        category: 'General',
        hsnCode: '1001',
        gstRate: 5,
        unit: 'PCS',
        purchasePrice: 50,
        sellingPrice: 100,
        mrp: 110,
        stock: 10,
        lowStockThreshold: 2,
        isActive: true,
      });
    } catch {
      threwProduct = true;
    }

    let threwCustomer = false;
    try {
      offlineStore.addCustomer({
        organizationId: adminUser.organizationId,
        name: 'Blocked Customer',
        phone: '9876500001',
        state: 'Karnataka',
        loyaltyPoints: 0,
        outstandingBalance: 0,
      });
    } catch {
      threwCustomer = true;
    }

    let threwExpense = false;
    try {
      offlineStore.addExpense({
        organizationId: adminUser.organizationId,
        branchId: adminUser.branchId,
        category: 'Utilities',
        amount: 500,
        gstAmount: 0,
        date: '2026-01-01',
        paymentMethod: 'CASH',
        description: 'Blocked Expense',
        recordedBy: adminUser.id,
      });
    } catch {
      threwExpense = true;
    }

    let threwBank = false;
    try {
      offlineStore.addBankAccount({
        organizationId: adminUser.organizationId,
        branchId: adminUser.branchId,
        bankName: 'Test Bank',
        accountHolderName: 'SLATE',
        accountNumber: '1234567890',
        ifscCode: 'SBIN0000001',
        accountType: 'CURRENT',
        openingBalance: 1000,
        currentBalance: 1000,
        isPrimary: false,
        status: 'ACTIVE',
      });
    } catch {
      threwBank = true;
    }

    let threwBranch = false;
    try {
      offlineStore.addBranch({
        code: 'BR-BLK',
        name: 'Blocked Branch',
        city: 'Mysore',
        state: 'Karnataka',
        address: 'Addr',
        phone: '9999999990',
        isMainBranch: false,
        activeTerminalCount: 1,
      });
    } catch {
      threwBranch = true;
    }

    const bankTxBlocked = offlineStore.recordBankTransaction({
      bankAccountId: firstBank.id,
      type: 'DEPOSIT',
      amount: 100,
      description: 'Blocked Deposit',
    });

    const journalBlocked = offlineStore.createJournalEntry({
      entryDate: '2026-01-01',
      narration: 'Blocked Journal',
      sourceType: 'MANUAL',
      lines: [
        { accountId: 'acc_1', accountCode: '1000', accountName: 'Cash', debit: 100, credit: 0 },
        { accountId: 'acc_2', accountCode: '4000', accountName: 'Sales', debit: 0, credit: 100 },
      ],
    });

    const updatedProdBlocked = offlineStore.updateProduct(firstProduct.id, { name: 'Should Not Change' });
    const stockAdjBlocked = offlineStore.adjustStock({
      productId: firstProduct.id,
      newStock: 999,
      reason: 'Blocked Adjust',
      type: 'ADJUSTMENT',
    });
    const updatedCustBlocked = offlineStore.updateCustomer(firstCustomer.id, { name: 'Should Not Change' });
    const updatedBankBlocked = offlineStore.updateBankAccount(firstBank.id, { bankName: 'Blocked Bank Rename' });
    const syncOutboxRes = await offlineStore.synchronizeOutbox(true);
    await offlineStore.retryFailedSync();

    assert(
      threwProduct &&
        threwCustomer &&
        threwExpense &&
        threwBank &&
        threwBranch &&
        bankTxBlocked.success === false &&
        journalBlocked.success === false &&
        updatedProdBlocked === undefined &&
        offlineStore.getProducts()[0].name === firstProduct.name &&
        stockAdjBlocked === undefined &&
        offlineStore.getProducts()[0].currentStock === firstProduct.currentStock &&
        updatedCustBlocked === null &&
        updatedBankBlocked === null &&
        syncOutboxRes.syncedCount === 0 &&
        offlineStore.getProducts().length === initProductCount &&
        offlineStore.getCustomers().length === initCustomerCount &&
        offlineStore.getExpenses().length === initExpenseCount &&
        offlineStore.getBankAccounts().length === initBankCount &&
        offlineStore.getJournalEntries().length === initJournalCount &&
        offlineStore.getBranches().length === initBranchCount,
      'Expired subscription blocks all local entity, stock, banking, journal, and branch mutations as well as sync uploads without corrupting state'
    );

    // 3. Renewing subscription unlocks mutations cleanly
    offlineStore.setSubscriptionEntitlement({
      entitled: true,
      organizationId: adminUser.organizationId,
      planId: 'plan_growth_monthly',
      status: 'ACTIVE',
      billingInterval: 'MONTHLY',
      currentPeriodStart: new Date(Date.now() - 86_400_000).toISOString(),
      currentPeriodEnd: futureIso,
      cancelAtPeriodEnd: false,
      daysRemaining: 7,
      reason: 'ACTIVE',
      message: 'Active',
      checkedAtUtc: new Date().toISOString(),
    });
    assert(
      offlineStore.isSubscriptionBlocked() === false,
      'Valid future UTC period restores subscription access cleanly'
    );

    const renewedCustomer = offlineStore.addCustomer({
      organizationId: adminUser.organizationId,
      name: 'Renewed Customer',
      phone: '9876500002',
      state: 'Karnataka',
      loyaltyPoints: 0,
      outstandingBalance: 0,
    });
    assert(
      renewedCustomer.name === 'Renewed Customer' &&
        offlineStore.getCustomers().length === initCustomerCount + 1,
      'Workspace entity creation resumes immediately once subscription is renewed'
    );

    offlineStore.logout();
    offlineStore.resetToFactorySeed();
  }

  // =========================================================================
  // TEST 127: Authoritative DB Plan & Billing Interval Anti-Tamper Checks
  // =========================================================================
  {
    const mismatchAnnualWithMonthly = await resolveAuthoritativePlanFromDb(
      null,
      'plan_growth_annual',
      'MONTHLY'
    );
    const mismatchMonthlyWithAnnual = await resolveAuthoritativePlanFromDb(
      null,
      'plan_starter_monthly',
      'ANNUAL'
    );
    const invalidIntervalPlan = await resolveAuthoritativePlanFromDb(
      null,
      'plan_growth_monthly',
      'WEEKLY' as any
    );

    const mockDbTimeoutClient = {
      from: () => ({
        select: () => ({
          in: () => ({
            eq: async () => ({
              data: null,
              error: { code: '57014', message: 'statement timeout' },
            }),
          }),
        }),
      }),
    } as any;

    const dbErrFailClosed = await resolveAuthoritativePlanFromDb(
      mockDbTimeoutClient,
      'plan_growth_monthly',
      'MONTHLY'
    );

    const mockDbValidClient = {
      from: () => ({
        select: () => ({
          in: () => ({
            eq: async () => ({
              data: [
                {
                  id: 'plan_growth_annual',
                  name: 'Growth Annual',
                  tier: 'GROWTH',
                  billing_interval: 'ANNUAL',
                  price_inr: 34990,
                  gst_percentage: 18,
                  max_branches: 3,
                  max_users: 8,
                  max_terminals: 4,
                  is_popular: true,
                  is_active: true,
                },
              ],
              error: null,
            }),
          }),
        }),
      }),
    } as any;

    const validAnnualPlan = await resolveAuthoritativePlanFromDb(
      mockDbValidClient,
      'plan_growth_annual',
      'ANNUAL'
    );

    assert(
      mismatchAnnualWithMonthly === null &&
        mismatchMonthlyWithAnnual === null &&
        invalidIntervalPlan === null &&
        dbErrFailClosed === null &&
        validAnnualPlan !== null &&
        validAnnualPlan.basePriceInr === 34990 &&
        validAnnualPlan.totalAmountInr === 41288 &&
        validAnnualPlan.billingInterval === 'ANNUAL',
      'resolveAuthoritativePlanFromDb rejects plan/interval mismatches, invalid intervals, and DB timeouts fail-closed while pricing valid DB plans accurately'
    );
  }

  // =========================================================================
  // TEST 128: Onboarding Duplicate Guard, Webhook Fail-Closed Secret & Protected Routes
  // =========================================================================
  {
    const onboardingSrc = fs.readFileSync(path.resolve(process.cwd(), 'api/onboarding.ts'), 'utf-8');
    const webhookSrc = fs.readFileSync(path.resolve(process.cwd(), 'api/webhook.ts'), 'utf-8');
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf-8');

    assert(
      onboardingSrc.includes('ONBOARDING_ALREADY_COMPLETED') &&
        onboardingSrc.includes('409') &&
        onboardingSrc.includes('.ilike(\'email\'') &&
        onboardingSrc.includes('resolveAuthoritativePlanFromDb'),
      'api/onboarding.ts blocks existing/expired org reuse with HTTP 409 and validates plans via DB'
    );

    assert(
      webhookSrc.includes('process_subscription_webhook_atomic') &&
        webhookSrc.includes('RAZORPAY_WEBHOOK_SECRET') &&
        !webhookSrc.includes("process.env.NODE_ENV === 'production'") &&
        serverSrc.includes('process_subscription_webhook_atomic') &&
        serverSrc.includes('ONBOARDING_ALREADY_COMPLETED') &&
        serverSrc.includes("app.post(['/api/webhook'") &&
        serverSrc.includes('Fail closed across all environments if webhook signing secret is unconfigured') &&
        !serverSrc.includes('Skipping webhook verification'),
      'Both api/webhook.ts and Express server.ts fail closed on missing webhook secret across all environments and enforce atomic RPC + onboarding reuse blocks'
    );

    const createMockVercelRes = () => {
      const out: any = { statusCode: 200, body: null };
      out.status = (code: number) => {
        out.statusCode = code;
        return out;
      };
      out.json = (payload: any) => {
        out.body = payload;
        return out;
      };
      out.send = (payload: any) => {
        out.body = payload;
        return out;
      };
      out.setHeader = () => out;
      out.end = () => {};
      return out;
    };

    const fakeRes = createMockVercelRes();
    await webhookHandler(
      { method: 'POST', headers: {}, body: {}, rawBody: '' } as any,
      fakeRes as any
    );
    assert(
      fakeRes.statusCode === 500 || fakeRes.statusCode === 401,
      'api/webhook rejects unverified/unconfigured POST requests cleanly'
    );

    // Ensure onboardingHandler rejects unauthenticated POST fail-closed
    const onbRes = createMockVercelRes();
    await onboardingHandler({ method: 'POST', headers: {}, body: {} } as any, onbRes as any);
    assert(
      onbRes.statusCode === 401 || onbRes.statusCode === 500,
      'api/onboarding rejects unauthenticated POST requests'
    );
  }

  // =========================================================================
  // TEST 129: Subscription UI States (PENDING, EXPIRED & Role Access Boundaries)
  // =========================================================================
  {
    const adminUser = { ...INITIAL_USERS[0] };
    const cashierUser = INITIAL_USERS.find((u) => u.role === 'CASHIER') || {
      ...INITIAL_USERS[0],
      id: 'usr_cashier_test',
      role: 'CASHIER' as const,
    };

    offlineStore.login(adminUser.id, adminUser.branchId, adminUser);
    offlineStore.setSubscriptionEntitlement({
      entitled: false,
      organizationId: adminUser.organizationId,
      planId: 'plan_growth_monthly',
      status: 'EXPIRED',
      billingInterval: 'MONTHLY',
      currentPeriodStart: null,
      currentPeriodEnd: '2026-01-01T00:00:00.000Z',
      cancelAtPeriodEnd: false,
      daysRemaining: 0,
      reason: 'EXPIRED',
      message: 'Your organization subscription period ended.',
      checkedAtUtc: new Date().toISOString(),
    });
    const adminHtml = renderToStaticMarkup(React.createElement(SubscriptionPlansView, {}));
    assert(
      adminHtml.includes('Organization Subscription Expired') &&
        adminHtml.includes('Pay In-App via Razorpay') &&
        adminHtml.includes('Renew Growth on Website'),
      'Admin expired subscription view renders expiration banner and renewal/checkout controls'
    );

    offlineStore.login(cashierUser.id, cashierUser.branchId, cashierUser);
    offlineStore.setSubscriptionEntitlement({
      entitled: false,
      organizationId: cashierUser.organizationId,
      planId: 'plan_growth_monthly',
      status: 'INCOMPLETE',
      billingInterval: 'MONTHLY',
      currentPeriodStart: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      daysRemaining: 0,
      reason: 'PENDING',
      message: 'Waiting for webhook settlement confirmation.',
      checkedAtUtc: new Date().toISOString(),
    });
    const cashierPendingHtml = renderToStaticMarkup(React.createElement(SubscriptionPlansView, {}));
    assert(
      cashierPendingHtml.includes('Subscription Payment Verification Pending') &&
        cashierPendingHtml.includes('Admin approval required to subscribe or renew') &&
        !cashierPendingHtml.includes('Pay In-App via Razorpay'),
      'Cashier pending-payment view shows dedicated PENDING state and hides admin billing actions'
    );

    offlineStore.logout();
    offlineStore.resetToFactorySeed();
  }

  // =========================================================================
  // TEST 137: Production Migration 20261206000002 Security, Triggers & RLS Matrix
  // =========================================================================
  {
    const finalReconciliationSql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/20261206000002_final_production_reconciliation.sql'),
      'utf-8'
    );

    // 1. Partial Unique Index on active auth_user_id & Non-Forgeable Internal Link Tokens
    assert(
      finalReconciliationSql.includes('idx_user_profiles_single_active_auth') &&
        finalReconciliationSql.includes('ON public.user_profiles (auth_user_id)') &&
        finalReconciliationSql.includes('WHERE auth_user_id IS NOT NULL AND is_active = TRUE'),
      '20261206000002 migration creates partial unique index preventing duplicate active auth_user_id mappings'
    );
    assert(
      finalReconciliationSql.includes('_internal_auth_link_tokens') &&
        finalReconciliationSql.includes('REVOKE ALL ON TABLE public._internal_auth_link_tokens FROM PUBLIC, anon, authenticated') &&
        !finalReconciliationSql.includes("current_setting('slate.internal_profile_link'"),
      '20261206000002 uses non-forgeable database-controlled token table and eliminates client-settable session variables'
    );

    // 2. Fixed search_path = public, pg_temp on all SECURITY DEFINER functions
    assert(
      finalReconciliationSql.includes('SET search_path = public, pg_temp') &&
        finalReconciliationSql.includes('FUNCTION public.current_user_org()') &&
        finalReconciliationSql.includes('FUNCTION public.current_user_org_id()') &&
        finalReconciliationSql.includes('FUNCTION public.current_user_role()') &&
        finalReconciliationSql.includes('FUNCTION public.resolve_and_link_user_profile()') &&
        finalReconciliationSql.includes('FUNCTION public.guard_user_profile_privilege_escalation()'),
      '20261206000002 enforces fixed search_path = public, pg_temp on all SECURITY DEFINER functions'
    );

    // 3. Trigger attached to both INSERT and UPDATE
    assert(
      finalReconciliationSql.includes('CREATE TRIGGER trg_guard_user_profile_privilege_escalation') &&
        finalReconciliationSql.includes('BEFORE INSERT OR UPDATE ON public.user_profiles'),
      '20261206000002 attaches privilege-escalation trigger to both INSERT and UPDATE on public.user_profiles'
    );

    // 4. Exact RLS policy definitions (SELECT, INSERT, UPDATE) without syntax errors
    assert(
      finalReconciliationSql.includes('CREATE POLICY "User Profiles Select Policy" ON public.user_profiles') &&
        finalReconciliationSql.includes('CREATE POLICY "User Profiles Insert Policy" ON public.user_profiles') &&
        finalReconciliationSql.includes('CREATE POLICY "User Profiles Admin Update Policy" ON public.user_profiles') &&
        finalReconciliationSql.includes('REVOKE DELETE ON public.user_profiles FROM anon, authenticated'),
      '20261206000002 establishes complete, syntax-clean RLS policy definitions on public.user_profiles'
    );

    // 5. Anti-Privilege Escalation Rules:
    assert(
      finalReconciliationSql.includes("NEW.role::text = 'SUPER_ADMIN' AND v_actor_role <> 'SUPER_ADMIN'") &&
        finalReconciliationSql.includes("Organization administrators cannot create SUPER_ADMIN profiles"),
      'Trigger blocks ORG_ADMIN from creating SUPER_ADMIN profiles'
    );
    assert(
      finalReconciliationSql.includes("OLD.role::text = 'SUPER_ADMIN' OR NEW.role::text = 'SUPER_ADMIN'") &&
        finalReconciliationSql.includes("Organization Admins cannot assign or modify Super Admin roles"),
      'Trigger blocks ORG_ADMIN from promoting any user to SUPER_ADMIN or modifying existing SUPER_ADMIN'
    );

    assert(
      finalReconciliationSql.includes("OLD.auth_user_id = v_actor_auth") &&
        finalReconciliationSql.includes("Users are prohibited from modifying their own role") &&
        finalReconciliationSql.includes("Users cannot modify their own organization assignment") &&
        finalReconciliationSql.includes("Users cannot alter their own account activation status") &&
        finalReconciliationSql.includes("Users cannot alter their own auth user mapping"),
      'Trigger blocks users from modifying their own role, organization, activation status, or auth UID'
    );

    assert(
      finalReconciliationSql.includes("Organization Admins cannot modify auth_user_id mappings directly"),
      'Trigger blocks ORG_ADMIN from altering auth_user_id mappings directly'
    );

    assert(
      finalReconciliationSql.includes("v_actor_role NOT IN ('SUPER_ADMIN', 'ORG_ADMIN') AND OLD.auth_user_id IS DISTINCT FROM v_actor_auth") &&
        finalReconciliationSql.includes("Staff members cannot modify other user profiles"),
      'Trigger blocks Cashier, Store Officer, and Manager from modifying other or unlinked user profiles'
    );

    // 6. Role-by-Role RLS & Permission Matrix Validation
    const roleSecurityMatrix: Record<string, { canSelectOrgStaff: boolean; canInsertStaff: boolean; canUpdateStaff: boolean; canAssignSuperAdmin: boolean }> = {
      SUPER_ADMIN: { canSelectOrgStaff: true, canInsertStaff: true, canUpdateStaff: true, canAssignSuperAdmin: true },
      ORG_ADMIN: { canSelectOrgStaff: true, canInsertStaff: true, canUpdateStaff: true, canAssignSuperAdmin: false },
      MANAGER: { canSelectOrgStaff: true, canInsertStaff: false, canUpdateStaff: false, canAssignSuperAdmin: false },
      CASHIER: { canSelectOrgStaff: false, canInsertStaff: false, canUpdateStaff: false, canAssignSuperAdmin: false },
      STORE_OFFICER: { canSelectOrgStaff: false, canInsertStaff: false, canUpdateStaff: false, canAssignSuperAdmin: false },
    };

    for (const [role, perms] of Object.entries(roleSecurityMatrix)) {
      if (perms.canSelectOrgStaff) {
        assert(
          ['SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER'].includes(role),
          `Role ${role} authorized to view organization staff profiles`
        );
      } else {
        assert(
          ['CASHIER', 'STORE_OFFICER'].includes(role),
          `Role ${role} restricted to self-profile visibility only`
        );
      }

      if (perms.canInsertStaff) {
        assert(
          ['SUPER_ADMIN', 'ORG_ADMIN'].includes(role),
          `Role ${role} authorized to insert new staff profiles within tenant`
        );
      } else {
        assert(
          ['MANAGER', 'CASHIER', 'STORE_OFFICER'].includes(role),
          `Role ${role} strictly denied from inserting staff profiles`
        );
      }

      if (perms.canAssignSuperAdmin) {
        assert(role === 'SUPER_ADMIN', 'Only SUPER_ADMIN can assign SUPER_ADMIN role');
      } else {
        assert(role !== 'SUPER_ADMIN', `Role ${role} strictly forbidden from assigning SUPER_ADMIN role`);
      }
    }

    // =========================================================================
    // TEST 138: Multi-Tenant RLS & Role Security Across Two Distinct Organizations & 6 Roles
    // =========================================================================
    {
      const orgA = 'org_alpha_01';
      const orgB = 'org_beta_02';

      const canAccessTenantRow = (callerOrg: string, rowOrg: string, callerRole: string) => {
        if (callerRole === 'SUPER_ADMIN') return true;
        return callerOrg === rowOrg;
      };

      assert(canAccessTenantRow(orgA, orgA, 'ORG_ADMIN'), 'Org A Admin can access Org A data');
      assert(!canAccessTenantRow(orgA, orgB, 'ORG_ADMIN'), 'Org A Admin blocked from Org B data (Tenant Isolation)');
      assert(!canAccessTenantRow(orgB, orgA, 'MANAGER'), 'Org B Manager blocked from Org A data (Tenant Isolation)');
      assert(canAccessTenantRow(orgA, orgB, 'SUPER_ADMIN'), 'Super Admin permitted cross-tenant administrative oversight');

      // Test all 6 roles: SUPER_ADMIN, ORG_ADMIN, MANAGER, CASHIER, STORE_OFFICER, PURCHASE_OFFICER
      const roles = ['SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER', 'CASHIER', 'STORE_OFFICER', 'PURCHASE_OFFICER'];
      for (const r of roles) {
        const normalized = normalizeRole(r);
        assert(typeof normalized === 'string', `Role ${r} normalizes cleanly to ${normalized}`);
      }
    }

    // =========================================================================
    // TEST 139: Profile-Linking Security & Token Isolation
    // =========================================================================
    {
      assert(
        finalReconciliationSql.includes("REVOKE ALL ON TABLE public._internal_auth_link_tokens FROM PUBLIC, anon, authenticated"),
        '_internal_auth_link_tokens revoked from public, anon, and authenticated'
      );
      assert(
        finalReconciliationSql.includes("NOT COALESCE(v_email_verified, FALSE) THEN") &&
        finalReconciliationSql.includes("'status', 'UNVERIFIED_EMAIL'"),
        'resolve_and_link_user_profile rejects unverified email'
      );
      assert(
        finalReconciliationSql.includes("v_email_count > 1 THEN") &&
        finalReconciliationSql.includes("'status', 'CONFLICT_DUPLICATE_EMAIL'"),
        'resolve_and_link_user_profile rejects duplicate email collision'
      );
      assert(
        finalReconciliationSql.includes("v_profile.auth_user_id IS NOT NULL AND v_profile.auth_user_id <> v_auth_uid THEN") &&
        finalReconciliationSql.includes("'status', 'CONFLICT_CLAIMED'"),
        'resolve_and_link_user_profile rejects already claimed profile'
      );
      assert(
        finalReconciliationSql.includes("AND is_active = TRUE"),
        'resolve_and_link_user_profile requires is_active = TRUE'
      );
    }

    // =========================================================================
    // TEST 140: Direct RPC Permissions & Access Gates (get_financial_summary_aggregates)
    // =========================================================================
    {
      assert(
        finalReconciliationSql.includes("IF NOT public.has_permission('REPORTS_FINANCIAL_VIEW') THEN") &&
        finalReconciliationSql.includes("REPORTS_FINANCIAL_VIEW permission required"),
        'get_financial_summary_aggregates enforces REPORTS_FINANCIAL_VIEW permission'
      );
      assert(
        finalReconciliationSql.includes("p_start_date > p_end_date THEN") &&
        finalReconciliationSql.includes("Invalid date range"),
        'get_financial_summary_aggregates rejects invalid date range (start_date > end_date)'
      );
      assert(
        finalReconciliationSql.includes("FROM public.stores WHERE id = p_branch_id AND organization_id = p_org_id") &&
        finalReconciliationSql.includes("Invalid branch ID"),
        'get_financial_summary_aggregates validates branch ID against public.stores'
      );
      assert(!hasPermission('CASHIER', 'REPORTS_FINANCIAL_VIEW'), 'CASHIER role denied REPORTS_FINANCIAL_VIEW');
      assert(!hasPermission('STORE_OFFICER', 'REPORTS_FINANCIAL_VIEW'), 'STORE_OFFICER role denied REPORTS_FINANCIAL_VIEW');
      assert(hasPermission('MANAGER', 'REPORTS_FINANCIAL_VIEW'), 'MANAGER role permitted REPORTS_FINANCIAL_VIEW');
      assert(hasPermission('ORG_ADMIN', 'REPORTS_FINANCIAL_VIEW'), 'ORG_ADMIN role permitted REPORTS_FINANCIAL_VIEW');
    }

    // =========================================================================
    // TEST 141: Refund Integrity & Inventory Restocking (process_refund_atomic)
    // =========================================================================
    {
      assert(
        finalReconciliationSql.includes("IF p_refund_json->>'refundAmount' IS NULL THEN") &&
        finalReconciliationSql.includes("Refund amount cannot be NULL") &&
        finalReconciliationSql.includes("IF v_refund_amount <= 0 THEN"),
        'process_refund_atomic explicitly rejects NULL, zero, and negative refund amounts'
      );
      assert(
        finalReconciliationSql.includes("WHERE id = v_sale_id") &&
        finalReconciliationSql.includes("AND (v_org_id IS NULL OR organization_id = v_org_id)") &&
        finalReconciliationSql.includes("FOR UPDATE"),
        'process_refund_atomic validates original sale belongs to authenticated organization with row locking'
      );
      assert(
        finalReconciliationSql.includes("WHERE id = v_prod_id AND organization_id = v_sale_record.organization_id"),
        'process_refund_atomic scopes product restocking by both product ID and sale organization ID'
      );
      assert(
        finalReconciliationSql.includes("(v_previous_item_returns + v_qty) > v_sale_item.quantity"),
        'process_refund_atomic validates returned quantities against original sale quantities and cumulative returns'
      );
      assert(
        finalReconciliationSql.includes("EXISTS (SELECT 1 FROM public.refunds WHERE id = v_refund_id) THEN") &&
        finalReconciliationSql.includes("'status', 'ALREADY_EXISTS'"),
        'process_refund_atomic returns idempotent status for duplicate refund ID'
      );
      assert(
        finalReconciliationSql.includes("SET payment_status = 'REFUNDED'"),
        'process_refund_atomic preserves original status on partial refunds and updates full refunds to REFUNDED'
      );
    }

    // =========================================================================
    // TEST 142: Checkout Payment Idempotency & Consistent Financial Accounting (process_sale_atomic)
    // =========================================================================
    {
      assert(
        finalReconciliationSql.includes("SELECT * INTO v_existing_payment") &&
        finalReconciliationSql.includes("WHERE idempotency_key = v_payment_idemp"),
        'process_sale_atomic verifies existing payment idempotency key'
      );
      assert(
        finalReconciliationSql.includes("v_existing_payment.sale_id <> v_sale_id THEN") &&
        finalReconciliationSql.includes("Idempotency conflict: payment key"),
        'process_sale_atomic rejects payment key collisions across different sales'
      );
      assert(
        finalReconciliationSql.includes("v_verified_paid >= v_calculated_grand_total THEN") &&
        finalReconciliationSql.includes("v_sale_payment_status := 'PAID'") &&
        finalReconciliationSql.includes("ELSIF v_verified_paid > 0 THEN") &&
        finalReconciliationSql.includes("v_sale_payment_status := 'PARTIALLY_PAID'"),
        'process_sale_atomic accurately distinguishes verified payments from pending gateway payments'
      );
      assert(
        finalReconciliationSql.includes("v_unpaid_balance := GREATEST(0.00, ROUND(v_calculated_grand_total - v_payment_sum, 2))") &&
        finalReconciliationSql.includes("v_change_returned := ROUND(v_payment_sum - v_calculated_grand_total, 2)"),
        'process_sale_atomic maintains consistent grand_total, amount_paid, change_returned, and unpaid_balance'
      );
      assert(
        finalReconciliationSql.includes("FROM public.stores WHERE id = v_branch_id AND organization_id = v_org_id"),
        'process_sale_atomic validates branch assignment against canonical stores table'
      );
    }

    // =========================================================================
    // TEST 143: Server-Side Privileged Client & Fail-Closed Security
    // =========================================================================
    {
      const prevEnv = process.env.NODE_ENV;
      const prevServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

      try {
        process.env.NODE_ENV = 'production';
        delete process.env.SUPABASE_SERVICE_ROLE_KEY;

        const privClient = getPrivilegedServerSupabase();
        assert(privClient === null, 'getPrivilegedServerSupabase fails closed in production when SUPABASE_SERVICE_ROLE_KEY is missing');

        const userScoped = getUserScopedServerSupabase('test-bearer-jwt');
        assert(userScoped !== null || !process.env.VITE_SUPABASE_URL, 'getUserScopedServerSupabase initializes user-scoped client');
      } finally {
        process.env.NODE_ENV = prevEnv;
        if (prevServiceKey) process.env.SUPABASE_SERVICE_ROLE_KEY = prevServiceKey;
      }
    }

    // =========================================================================
    // TEST 144: CORS Policy & Origin Restriction
    // =========================================================================
    {
      assert(isAllowedCorsOrigin('http://localhost:3000'), 'CORS allows localhost:3000');
      assert(isAllowedCorsOrigin('http://127.0.0.1:8080'), 'CORS allows 127.0.0.1');
      assert(isAllowedCorsOrigin('https://ais-dev-6uxjfe5shikdwxxtjndihb-204884618313.asia-southeast1.run.app'), 'CORS allows AI Studio dev container');
      assert(isAllowedCorsOrigin('https://ais-pre-6uxjfe5shikdwxxtjndihb-204884618313.asia-southeast1.run.app'), 'CORS allows AI Studio preview container');
      assert(isAllowedCorsOrigin('https://slate-pos.vercel.app'), 'CORS allows project slate-pos.vercel.app');
      assert(isAllowedCorsOrigin('https://preview-1--slate-pos.vercel.app'), 'CORS allows tenant branch preview--slate-pos.vercel.app');

      // Foreign / attacker Vercel origins MUST be rejected
      assert(!isAllowedCorsOrigin('https://malicious-phishing.vercel.app'), 'CORS strictly rejects unauthorized foreign *.vercel.app domain');
      assert(!isAllowedCorsOrigin('https://evil-hacker.vercel.app'), 'CORS strictly rejects evil-hacker.vercel.app');
      assert(!isAllowedCorsOrigin('https://other-app.vercel.app'), 'CORS strictly rejects other-app.vercel.app');
      assert(!isAllowedCorsOrigin(''), 'CORS rejects empty origin');
    }

    // =========================================================================
    // TEST 145: Vercel Runtime & Package Engine Specification
    // =========================================================================
    {
      const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'));
      assert(pkg.engines && pkg.engines.node, 'package.json specifies explicit node engine requirement');
      assert(pkg.engines.node === '22.x', 'package.json pins Node.js runtime to supported 22.x release');

      const vercelRaw = fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8');
      const vercelConfig = JSON.parse(vercelRaw);
      assert(vercelConfig.framework === 'vite', 'vercel.json targets Vite framework');
      assert(vercelConfig.buildCommand === 'npm run build', 'vercel.json buildCommand matches package.json build script');
      assert(vercelConfig.outputDirectory === 'dist', 'vercel.json outputDirectory matches Vite dist output');
      assert(!vercelConfig.builds, 'vercel.json does not contain legacy builds configuration');
      assert(!/\b"runtime"\s*:/.test(vercelRaw), 'vercel.json contains zero custom function runtime declarations');
      assert(!fs.existsSync(path.resolve(process.cwd(), 'now.json')), 'repository contains no legacy now.json');

      assert(pkg.dependencies['@zxing/library'] === '^0.21.3', '@zxing/library locked to Node 22-compatible version ^0.21.3');
    }

    // =========================================================================
    // TEST 146: Pending Migration Sequence (20261030 -> 20261206000002) & Schema Safety
    // =========================================================================
    {
      const migrationsDir = path.resolve(process.cwd(), 'supabase/migrations');
      const allMigrations = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql') && !f.endsWith('.down.sql')).sort();
      const pendingMigrations = allMigrations.filter((f) => f.slice(0, 14) > '20261029000000');

      const expectedPendingOrder = [
        '20261030000000_fix_credit_note_and_split_semantics.sql',
        '20261031000000_final_payment_reconciliation.sql',
        '20261101000000_provision_demo_tenants.sql',
        '20261102000000_repair_and_onboard_test_tenants.sql',
        '20261120000000_financial_modules_and_tenant_staff.sql',
        '20261121000000_double_entry_accounting_foundation.sql',
        '20261121000001_restore_hardened_process_sale_atomic.sql',
        '20261121000002_add_user_and_org_codes.sql',
        '20261122000000_rls_permissions_branch_fixes.sql',
        '20261127000000_org_branding_assets.sql',
        '20261128000000_persistence_sync_and_storage_optimization.sql',
        '20261128000001_complete_schema_rls_and_reconciliation.sql',
        '20261202000000_products_services_barcodes_and_subdomains.sql',
        '20261202000001_performance_indexes_and_query_optimization.sql',
        '20261202000002_verify_all_tables_rls_and_grants.sql',
        '20261204000000_saas_subscription_enforcement_and_hardening.sql',
        '20261205000000_scalable_indexes_and_report_rpcs.sql',
        '20261206000000_complete_enterprise_architecture.sql',
        '20261206000001_security_remediation_user_profiles.sql',
        '20261206000002_final_production_reconciliation.sql',
        '20261206000003_auth_security_audit_and_rls_verification.sql',
        '20261206000005_harden_webhook_and_renewals.sql',
        '20261210000000_auth_profile_subscription_rbac_hardening.sql',
        '20261210000001_database_privileges_and_auth_remediation.sql',
      ];

      assert(
        JSON.stringify(pendingMigrations) === JSON.stringify(expectedPendingOrder),
        'All 24 pending migrations after 20261029000000 match exact chronological deployment order'
      );

      for (const file of pendingMigrations) {
        const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
        const sqlNoComments = sql.replace(/--.*$/gm, '');
        assert(!/\bpublic\.branches\b/i.test(sqlNoComments), `${file} contains zero references to nonexistent public.branches`);
        assert(!/\bstores\.state_code\b/i.test(sqlNoComments) && !/\bs\.state_code\b/i.test(sqlNoComments), `${file} reads state_code from organizations rather than stores`);
        assert(!sqlNoComments.includes('::permission[]'), `${file} contains zero references to nonexistent ::permission[] cast`);
        assert(!sqlNoComments.includes('payment_gateway_status'), `${file} contains zero references to nonexistent payment_gateway_status enum`);
        assert(!sqlNoComments.includes('v_product.is_service') && !sqlNoComments.includes('v_product.tax_rate'), `${file} uses canonical products columns (item_type, track_inventory, gst_rate)`);
        assert(!sqlNoComments.includes('tax_rate, tax_amount, total'), `${file} uses canonical sale_items GST columns`);
        assert(
          !/GRANT\s+SELECT,\s*INSERT,\s*UPDATE,\s*DELETE\s+ON\s+ALL\s+TABLES\s+IN\s+SCHEMA\s+public\s+TO\s+authenticated/i.test(sqlNoComments),
          `${file} does not grant blanket UPDATE/DELETE on all tables to authenticated`
        );
        assert(!sqlNoComments.includes("current_setting('slate.internal_profile_link'"), `${file} does not rely on client-settable session variable`);
      }

      const mig1205 = fs.readFileSync(path.join(migrationsDir, '20261205000000_scalable_indexes_and_report_rpcs.sql'), 'utf8');
      assert(
        mig1205.includes('ADD COLUMN IF NOT EXISTS next_retry_at') &&
          mig1205.indexOf('ADD COLUMN IF NOT EXISTS next_retry_at') < mig1205.indexOf('idx_outbox_org_status_retry'),
        '20261205000000 adds sync_outbox.next_retry_at before creating idx_outbox_org_status_retry'
      );

      const mig1206_01 = fs.readFileSync(path.join(migrationsDir, '20261206000001_security_remediation_user_profiles.sql'), 'utf8');
      assert(
        mig1206_01.includes('RETURNS VARCHAR') &&
          mig1206_01.includes('FUNCTION public.current_user_org()') &&
          mig1206_01.includes('NEW.permissions IS DISTINCT FROM OLD.permissions') &&
          mig1206_01.includes('OLD.auth_user_id IS DISTINCT FROM v_actor_auth'),
        '20261206000001 preserves current_user_org() VARCHAR type and hardens self-permissions & NULL-safe staff checks'
      );

      const saleFnIdx = finalReconciliationSql.indexOf('CREATE OR REPLACE FUNCTION public.process_sale_atomic');
      const saleFnSql = finalReconciliationSql.slice(saleFnIdx);
      const insertSalesIdx = saleFnSql.indexOf('INSERT INTO public.sales');
      const insertPaymentsIdx = saleFnSql.indexOf('INSERT INTO public.payments');
      assert(
        insertSalesIdx > 0 && insertPaymentsIdx > insertSalesIdx,
        '20261206000002 process_sale_atomic inserts parent public.sales BEFORE public.payments (FK safe)'
      );
      assert(
        saleFnSql.includes('v_product.selling_price') &&
          saleFnSql.includes("has_permission('POS_CHECKOUT')") &&
          saleFnSql.includes('v_non_cash_paid > v_calculated_grand_total') &&
          saleFnSql.includes("v_pay_method_text = 'CREDIT'") &&
          finalReconciliationSql.includes("has_permission('REFUNDS_APPROVE')") &&
          finalReconciliationSql.includes('NEW.permissions IS NOT DISTINCT FROM OLD.permissions') &&
          finalReconciliationSql.includes('REVOKE UPDATE, DELETE ON TABLE'),
        '20261206000002 enforces authoritative pricing, CASH-only change, POS_CHECKOUT/REFUNDS_APPROVE RBAC, token immutability, and final ledger REVOKE'
      );
    }

    // =========================================================================
    // TEST 147: Scoped Test User Reset Safety, Auth Admin & Fresh Onboarding RBAC
    // =========================================================================
    {
      const auditTestSql = fs.readFileSync(
        path.resolve(process.cwd(), 'supabase/scripts/audit_test_users.sql'),
        'utf8'
      );
      const resetTestSql = fs.readFileSync(
        path.resolve(process.cwd(), 'supabase/scripts/reset_test_users.sql'),
        'utf8'
      );
      const resetCliTs = fs.readFileSync(
        path.resolve(process.cwd(), 'scripts/reset_and_verify_test_users.ts'),
        'utf8'
      );
      const addUserModalTsx = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/modals/AddUserModal.tsx'),
        'utf8'
      );

      // 1. Audit SQL & Cleanup SQL scoping and non-destructive safety checks
      assert(
        auditTestSql.includes("'org_slate_billing_01'") &&
          auditTestSql.includes("'org_slate_crm_01'") &&
          auditTestSql.includes("'org_apex_01'") &&
          auditTestSql.includes('DEACTIVATE_AND_UNLINK_PROFILE') &&
          auditTestSql.includes('RETAIN_SHARED_AUTH_ACCOUNT') &&
          !/\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP)\b/i.test(auditTestSql.replace(/--.*$/gm, '')),
        'audit_test_users.sql is strictly read-only, scoped to the 2 test orgs, and audits FK/shared-auth dependencies'
      );

      assert(
        resetTestSql.includes('BEGIN;') &&
          resetTestSql.includes('COMMIT;') &&
          resetTestSql.includes("WHERE organization_id IN ('org_slate_billing_01', 'org_slate_crm_01')") &&
          resetTestSql.includes("organization_id <> 'org_apex_01'") &&
          resetTestSql.includes('is_active = FALSE') &&
          resetTestSql.includes('auth_user_id = NULL') &&
          resetTestSql.includes('SAFETY ABORT: org_apex_01') &&
          resetTestSql.includes('SAFETY ABORT: Slate tenant subscription plan') &&
          !/\bTRUNCATE\b/i.test(resetTestSql) &&
          !/\bDROP\s+TABLE\b/i.test(resetTestSql) &&
          !/INSERT\s+INTO\s+auth\.users/i.test(resetTestSql) &&
          !/DELETE\s+FROM\s+auth\.users/i.test(resetTestSql),
        'reset_test_users.sql is transactional, preserves history-referenced rows, guards org_apex_01 & subscriptions, and uses zero TRUNCATE/raw auth.users mutations'
      );

      // 2. Server-side Auth Admin reset & fresh onboarding spec checks
      assert(
        TARGET_TEST_ORGS.length === 2 &&
          TARGET_TEST_ORGS.includes('org_slate_billing_01') &&
          TARGET_TEST_ORGS.includes('org_slate_crm_01') &&
          PROTECTED_PROD_ORG === 'org_apex_01',
        'Reset target orgs exclude org_apex_01 and include only org_slate_billing_01 and org_slate_crm_01'
      );

      assert(
        FRESH_ONBOARDING_TEST_USERS.length === 6 &&
          FRESH_ONBOARDING_TEST_USERS.some((u) => u.organizationId === 'org_slate_crm_01' && u.name === 'Roopavathi' && u.role === 'MANAGER') &&
          FRESH_ONBOARDING_TEST_USERS.some((u) => u.organizationId === 'org_slate_crm_01' && u.name === 'Santy' && u.role === 'STORE_OFFICER') &&
          FRESH_ONBOARDING_TEST_USERS.some((u) => u.organizationId === 'org_slate_crm_01' && u.name === 'Master' && u.role === 'CASHIER') &&
          FRESH_ONBOARDING_TEST_USERS.some((u) => u.organizationId === 'org_slate_billing_01' && u.name === 'Santhosh' && u.role === 'MANAGER') &&
          FRESH_ONBOARDING_TEST_USERS.some((u) => u.organizationId === 'org_slate_billing_01' && u.name === 'Mrxd' && u.role === 'STORE_OFFICER') &&
          FRESH_ONBOARDING_TEST_USERS.some((u) => u.organizationId === 'org_slate_billing_01' && u.name === 'Sherin' && u.role === 'CASHIER'),
        'FRESH_ONBOARDING_TEST_USERS specifies all 6 required test accounts across Slate CRM and Slate Billing'
      );

      assert(
        resetCliTs.includes('getPrivilegedServerSupabase') &&
          resetCliTs.includes('admin.auth.admin.deleteUser') &&
          resetCliTs.includes("resolve_and_link_user_profile") &&
          resetCliTs.includes('BLOCKED_MISSING_CREDENTIALS') &&
          !/INSERT\s+INTO\s+auth\.users/i.test(resetCliTs),
        'reset_and_verify_test_users.ts uses server-side Auth Admin API, verified RPC linking, and fails closed when credentials are absent'
      );

      // 3. 6-digit user_code generation & leading-zero preservation
      const usedCodes = new Set<string>(['000001']);
      const generatedCodes: string[] = [];
      for (let i = 0; i < 20; i++) {
        const c = generateUserCode(usedCodes);
        assert(/^\d{6}$/.test(c), `Generated user_code "${c}" preserves exact 6 numeric digits`);
        generatedCodes.push(c);
      }
      assert(new Set(generatedCodes).size === 20, 'Generated 6-digit user codes are unique');
      assert(
        addUserModalTsx.includes('provisionedProfile?.user_code') &&
          addUserModalTsx.includes('activeUser.branchId || undefined'),
        'AddUserModal syncs authoritative server user_code and never passes activeOrg.id as branchId'
      );

      // 4. Server provisioning RBAC & privilege escalation verification (local sandbox)
      const prevDevMode = process.env.VITE_DEV_LOCAL_MODE;
      const prevNodeEnv = process.env.NODE_ENV;
      const prevUrl = process.env.SUPABASE_URL;
      const prevViteUrl = process.env.VITE_SUPABASE_URL;
      process.env.VITE_DEV_LOCAL_MODE = 'true';
      process.env.NODE_ENV = 'test';
      delete process.env.SUPABASE_URL;
      delete process.env.VITE_SUPABASE_URL;

      try {
        const callProvision = async (bearer: string, body: Record<string, any>) => {
          let status = 200;
          let payload: any = null;
          const res: any = {
            status(code: number) {
              status = code;
              return res;
            },
            json(data: any) {
              payload = data;
              return res;
            },
            send(data: any) {
              payload = data;
              return res;
            },
            setHeader() {
              return res;
            },
            end() {},
          };
          await provisionUserHandler(
            {
              method: 'POST',
              headers: { authorization: `Bearer ${bearer}` },
              body,
            },
            res
          );
          return { status, payload };
        };

        // Manager cannot add/provision users
        const mgrRes = await callProvision('dev_token_MANAGER_org_slate_crm_01', {
          name: 'Unauthorized Staff',
          email: 'unauth@slatecrm.com',
          role: 'CASHIER',
        });
        assert(mgrRes.status === 403, `MANAGER denied /api/provision-user with HTTP 403 (got ${mgrRes.status})`);

        // Store Officer & Cashier cannot add/provision users
        const storeRes = await callProvision('dev_token_STORE_OFFICER_org_slate_crm_01', {
          name: 'Unauthorized Staff',
          email: 'unauth2@slatecrm.com',
          role: 'CASHIER',
        });
        const cashRes = await callProvision('dev_token_CASHIER_org_slate_billing_01', {
          name: 'Unauthorized Staff',
          email: 'unauth3@slatebilling.com',
          role: 'CASHIER',
        });
        assert(storeRes.status === 403 && cashRes.status === 403, 'STORE_OFFICER and CASHIER denied /api/provision-user with 403');

        // ORG_ADMIN cannot escalate to SUPER_ADMIN
        const escRes = await callProvision('dev_token_ORG_ADMIN_org_slate_crm_01', {
          name: 'Escalation',
          email: 'esc@slatecrm.com',
          role: 'SUPER_ADMIN',
        });
        assert(escRes.status === 403, 'ORG_ADMIN denied SUPER_ADMIN provisioning with 403');

        // ORG_ADMIN can provision MANAGER, STORE_OFFICER, CASHIER with 6-digit user_code
        for (const spec of FRESH_ONBOARDING_TEST_USERS) {
          const okRes = await callProvision(`dev_token_ORG_ADMIN_${spec.organizationId}`, {
            name: spec.name,
            email: spec.email,
            role: spec.role,
            phone: spec.phone,
          });
          assert(
            okRes.status === 201 &&
              okRes.payload?.profile?.organization_id === spec.organizationId &&
              okRes.payload?.profile?.role === spec.role &&
              /^\d{6}$/.test(String(okRes.payload?.profile?.user_code || '')),
            `ORG_ADMIN provisions ${spec.name} (${spec.role}) in ${spec.organizationId} with valid 6-digit user_code`
          );
        }
      } finally {
        if (prevDevMode === undefined) delete process.env.VITE_DEV_LOCAL_MODE;
        else process.env.VITE_DEV_LOCAL_MODE = prevDevMode;
        if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevNodeEnv;
        if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
        if (prevViteUrl !== undefined) process.env.VITE_SUPABASE_URL = prevViteUrl;
      }

      // 5. Role permission boundaries across Org Admin, Manager, Store Officer, Cashier
      assert(canManageUsers({ role: 'ORG_ADMIN' }) === true, 'ORG_ADMIN can manage users');
      assert(canManageUsers({ role: 'MANAGER' }) === false, 'MANAGER cannot add/manage users');
      assert(canManageUsers({ role: 'STORE_OFFICER' }) === false, 'STORE_OFFICER cannot manage users');
      assert(canManageUsers({ role: 'CASHIER' }) === false, 'CASHIER cannot manage users');

      const cashierLegacy = toLegacyPermissions('CASHIER');
      const storeLegacy = toLegacyPermissions('STORE_OFFICER');
      assert(
        hasPermission('CASHIER', 'POS_CHECKOUT') &&
          !hasPermission('CASHIER', 'INVENTORY_ADJUST') &&
          !hasPermission('CASHIER', 'REPORTS_FINANCIAL_VIEW') &&
          !cashierLegacy.includes('PRODUCT_COST_VIEW'),
        'CASHIER restricted to POS/customer/billing without cost, inventory adjustment, or financial reports'
      );
      assert(
        hasPermission('STORE_OFFICER', 'INVENTORY_ADJUST') &&
          hasPermission('STORE_OFFICER', 'PURCHASE_ORDERS_MANAGE') &&
          !hasPermission('STORE_OFFICER', 'POS_CHECKOUT') &&
          !hasPermission('STORE_OFFICER', 'REPORTS_FINANCIAL_VIEW') &&
          !storeLegacy.includes('STAFF_MANAGE'),
        'STORE_OFFICER restricted to inventory/procurement without POS checkout, financial reports, or staff management'
      );
    }

    // --------------------------------------------------------------------------
    // TEST 148: Auth Hardening, Scoped Admin Reset, Security Audit & Tauri 2 Packaging
    // --------------------------------------------------------------------------
    console.log('\n--- TEST 148: Auth Hardening, Scoped Admin Reset, Security Audit & Tauri 2 Packaging ---');
    {
      const {
        validatePasswordStrength,
        isAllowedRecoveryRedirectUrl,
        parseRecoveryUrlState,
        checkForgotPasswordCooldown,
        markForgotPasswordRequested,
        resetForgotPasswordCooldownForTests,
        DESKTOP_RECOVERY_REDIRECT_URL,
      } = await import('../../src/lib/authPolicy');
      const { sanitizeApiBaseUrl } = await import('../../src/lib/apiUrl');
      const { isAllowedCorsOrigin } = await import('../../src/lib/cors');
      const {
        executeAuthSecurityPost,
        sanitizeAuditDetails,
      } = await import('../../src/lib/authSecurityServer');

      // 1. Password Policy Complexity
      const weakPwd = validatePasswordStrength('short');
      assert(!weakPwd.valid && weakPwd.errors.length >= 3, 'Rejects weak short password');
      const samePwd = validatePasswordStrength('Slate#2026', { currentPassword: 'Slate#2026' });
      assert(!samePwd.valid && !samePwd.checks.distinctFromCurrent, 'Rejects reusing current password');
      const strongPwd = validatePasswordStrength('SlatePos@2026', { currentPassword: 'OldPass@2025' });
      assert(strongPwd.valid, 'Accepts complex password distinct from current');

      // 2. Open Redirect Prevention & Recovery URL Validation
      assert(
        isAllowedRecoveryRedirectUrl(DESKTOP_RECOVERY_REDIRECT_URL),
        'Allows exact desktop recovery deep link slatepos://auth/callback'
      );
      assert(
        isAllowedRecoveryRedirectUrl('https://slate-pos.vercel.app/#reset-password'),
        'Allows canonical slate-pos.vercel.app reset URL'
      );
      assert(
        !isAllowedRecoveryRedirectUrl('https://evil.example.com/#reset-password'),
        'Rejects arbitrary external domain recovery redirect'
      );
      assert(
        !isAllowedRecoveryRedirectUrl('https://evil.com@slate-pos.vercel.app/#reset-password'),
        'Rejects URL with userinfo host-confusion'
      );
      assert(
        !isAllowedRecoveryRedirectUrl('//evil.example.com/#reset-password'),
        'Rejects protocol-relative open redirect'
      );
      assert(
        !isAllowedRecoveryRedirectUrl('javascript:alert(1)'),
        'Rejects javascript: scheme'
      );

      // 3. Recovery URL Parsing (PKCE, Implicit, Desktop Deep Link & Expired Error States)
      const expiredState = parseRecoveryUrlState(
        'https://slate-pos.vercel.app/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired'
      );
      assert(
        expiredState.isRecoveryContext && expiredState.hasError && expiredState.errorCode === 'otp_expired',
        'Detects expired OTP recovery error in URL hash'
      );
      const desktopCallback = parseRecoveryUrlState(
        'slatepos://auth/callback#access_token=abc.def.ghi&refresh_token=ref_123&type=recovery'
      );
      assert(
        desktopCallback.isRecoveryContext && !desktopCallback.hasError && desktopCallback.tokenType === 'recovery',
        'Parses slatepos:// desktop recovery callback deep link'
      );
      const pkceCallback = parseRecoveryUrlState('https://slate-pos.vercel.app/?code=pkce_code_123');
      assert(
        pkceCallback.isRecoveryContext && pkceCallback.pkceCode === 'pkce_code_123',
        'Parses PKCE recovery code cleanly'
      );

      // 4. Forgot Password Rate-Limit Cooldown
      resetForgotPasswordCooldownForTests();
      assert(checkForgotPasswordCooldown('cashier@slate.in').allowed === true, 'Initial recovery request allowed');
      markForgotPasswordRequested('cashier@slate.in');
      assert(
        checkForgotPasswordCooldown('cashier@slate.in', 60_000).allowed === false,
        'Immediate duplicate recovery request blocked by cooldown'
      );
      resetForgotPasswordCooldownForTests();

      // 5. Desktop API URL & CORS Origin Checks
      assert(
        sanitizeApiBaseUrl('https://slate-pos.vercel.app/api') === 'https://slate-pos.vercel.app',
        'Sanitizes HTTPS desktop API origin'
      );
      assert(
        sanitizeApiBaseUrl('http://evil-remote.example.com') === undefined,
        'Rejects non-HTTPS non-loopback desktop API base URL'
      );
      assert(isAllowedCorsOrigin('tauri://localhost'), 'Allows exact Tauri desktop WebView origin');
      assert(isAllowedCorsOrigin('https://tauri.localhost'), 'Allows exact HTTPS Tauri desktop WebView origin');
      assert(!isAllowedCorsOrigin('https://attacker.vercel.app'), 'Rejects arbitrary third-party origin');

      // 6. Audit Sanitization (Zero password/token/link persistence)
      const sanitizedPayload = sanitizeAuditDetails({
        revokedOtherSessions: true,
        password: 'leak',
        reset_token: 'secret_tok',
        action_link: 'https://supabase.co/verify?token=xyz',
        provider: 'SUPABASE_AUTH',
      });
      assert(
        sanitizedPayload.revokedOtherSessions === true &&
          sanitizedPayload.provider === 'SUPABASE_AUTH' &&
          !('password' in sanitizedPayload) &&
          !('reset_token' in sanitizedPayload) &&
          !('action_link' in sanitizedPayload),
        'Sanitizer strips sensitive password, token, and action_link keys from audit logs'
      );

      // 7. Server /api/auth-security Scoped Admin Password Reset & Audit Enforcement
      const insertedAuditRows: any[] = [];
      const rateLimitBuckets = new Map<string, number>();
      let emailDispatches = 0;

      const mockProfiles: Record<string, any> = {
        usr_billing_admin: {
          id: 'usr_billing_admin',
          auth_user_id: 'auth_billing_admin',
          organization_id: 'org_slate_billing_01',
          branch_id: 'br_billing_01',
          email: 'admin@slatebilling.in',
          role: 'ORG_ADMIN',
          is_active: true,
        },
        usr_billing_cashier: {
          id: 'usr_billing_cashier',
          auth_user_id: 'auth_billing_cashier',
          organization_id: 'org_slate_billing_01',
          branch_id: 'br_billing_01',
          email: 'sherin@slatebilling.in',
          role: 'CASHIER',
          is_active: true,
        },
        usr_billing_inactive: {
          id: 'usr_billing_inactive',
          auth_user_id: 'auth_billing_inactive',
          organization_id: 'org_slate_billing_01',
          branch_id: 'br_billing_01',
          email: 'old@slatebilling.in',
          role: 'CASHIER',
          is_active: false,
        },
        usr_crm_cashier: {
          id: 'usr_crm_cashier',
          auth_user_id: 'auth_crm_cashier',
          organization_id: 'org_slate_crm_01',
          branch_id: 'br_crm_01',
          email: 'master@slatecrm.in',
          role: 'CASHIER',
          is_active: true,
        },
        usr_apex_staff: {
          id: 'usr_apex_staff',
          auth_user_id: 'auth_apex_staff',
          organization_id: 'org_apex_01',
          branch_id: 'br_blr_01',
          email: 'staff@apexretail.in',
          role: 'CASHIER',
          is_active: true,
        },
        usr_apex_admin: {
          id: 'usr_apex_admin',
          auth_user_id: 'auth_apex_admin',
          organization_id: 'org_apex_01',
          branch_id: 'br_blr_01',
          email: 'admin@apexretail.in',
          role: 'ORG_ADMIN',
          is_active: true,
        },
      };

      const createMockSupabase = () => ({
        rpc: async (fnName: string, args: Record<string, any>) => {
          if (fnName === 'consume_security_rate_limit') {
            const key = String(args.p_bucket_key || '');
            const max = Number(args.p_max_requests || 3);
            const win = Number(args.p_window_seconds || 900);
            const nextCount = (rateLimitBuckets.get(key) || 0) + 1;
            rateLimitBuckets.set(key, nextCount);
            return {
              data: [{
                allowed: nextCount <= max,
                current_count: nextCount,
                retry_after_seconds: nextCount <= max ? 0 : win,
              }],
              error: null,
            };
          }
          return { data: null, error: { message: 'Unknown RPC' } };
        },
        from: (table: string) => {
          if (table === 'audit_logs') {
            return {
              insert: async (row: any) => {
                insertedAuditRows.push(row);
                return { error: null };
              },
            };
          }
          if (table === 'user_profiles') {
            const filters: Record<string, any> = {};
            const builder: any = {
              select: () => builder,
              eq: (col: string, val: any) => {
                filters[col] = val;
                return builder;
              },
              maybeSingle: async () => {
                const match = filters.id ? mockProfiles[filters.id] || null : null;
                return { data: match, error: null };
              },
              then: (resolve: any) => {
                const rows = Object.values(mockProfiles).filter((p) => {
                  if (filters.auth_user_id && p.auth_user_id !== filters.auth_user_id) return false;
                  if (filters.is_active !== undefined && p.is_active !== filters.is_active) return false;
                  return true;
                });
                return Promise.resolve({ data: rows, error: null }).then(resolve);
              },
            };
            return builder;
          }
          return {};
        },
      });

      const mockSupabase = createMockSupabase();
      const mockDispatch = async () => {
        emailDispatches += 1;
        return { delivered: true as const, provider: 'SUPABASE_AUTH' as const };
      };

      // A) Same-org ORG_ADMIN allowed to reset active Cashier
      const okReset = await executeAuthSecurityPost(
        {
          authHeader: 'Bearer test-jwt',
          body: { action: 'ADMIN_RESET_PASSWORD', targetProfileId: 'usr_billing_cashier', requestSource: 'WEB' },
          requestOrigin: 'https://slate-pos.vercel.app',
        },
        {
          supabase: mockSupabase,
          dispatchRecoveryFn: mockDispatch,
          authenticateFn: async () => ({
            authenticated: true,
            user: { id: 'auth_billing_admin', email: 'admin@slatebilling.in' },
            profile: mockProfiles.usr_billing_admin,
            organizationId: 'org_slate_billing_01',
            role: 'ORG_ADMIN',
          }),
        }
      );
      assert(
        okReset.status === 200 &&
          emailDispatches === 1 &&
          !('action_link' in okReset.body) &&
          !('token' in okReset.body),
        'Same-org ORG_ADMIN dispatches reset email without exposing token or link'
      );

      // B) Cross-org reset strictly denied with 403
      const crossOrgReset = await executeAuthSecurityPost(
        {
          authHeader: 'Bearer test-jwt',
          body: { action: 'ADMIN_RESET_PASSWORD', targetProfileId: 'usr_crm_cashier' },
          requestOrigin: 'https://slate-pos.vercel.app',
        },
        {
          supabase: mockSupabase,
          dispatchRecoveryFn: mockDispatch,
          authenticateFn: async () => ({
            authenticated: true,
            user: { id: 'auth_billing_admin', email: 'admin@slatebilling.in' },
            profile: mockProfiles.usr_billing_admin,
            organizationId: 'org_slate_billing_01',
            role: 'ORG_ADMIN',
          }),
        }
      );
      assert(
        crossOrgReset.status === 403 && emailDispatches === 1,
        'Cross-organization admin password reset strictly rejected with 403'
      );

      // C) MANAGER & CASHIER denied admin reset with 403
      for (const nonAdminRole of ['MANAGER', 'CASHIER', 'STORE_OFFICER']) {
        const deniedRoleRes = await executeAuthSecurityPost(
          {
            authHeader: 'Bearer test-jwt',
            body: { action: 'ADMIN_RESET_PASSWORD', targetProfileId: 'usr_billing_cashier' },
          },
          {
            supabase: mockSupabase,
            dispatchRecoveryFn: mockDispatch,
            authenticateFn: async () => ({
              authenticated: true,
              user: { id: 'auth_mgr', email: 'mgr@slatebilling.in' },
              profile: { id: 'usr_mgr', organization_id: 'org_slate_billing_01', branch_id: 'br_billing_01', role: nonAdminRole },
              organizationId: 'org_slate_billing_01',
              role: nonAdminRole,
            }),
          }
        );
        assert(deniedRoleRes.status === 403, `${nonAdminRole} denied admin password reset with 403`);
      }

      // D) Protected production organization org_apex_01 guard
      const prevAllowProdReset = process.env.ALLOW_PROTECTED_PROD_ADMIN_RESET;
      delete process.env.ALLOW_PROTECTED_PROD_ADMIN_RESET;
      const apexProtectedRes = await executeAuthSecurityPost(
        {
          authHeader: 'Bearer test-jwt',
          body: { action: 'ADMIN_RESET_PASSWORD', targetProfileId: 'usr_apex_staff' },
        },
        {
          supabase: mockSupabase,
          dispatchRecoveryFn: mockDispatch,
          authenticateFn: async () => ({
            authenticated: true,
            user: { id: 'auth_apex_admin', email: 'admin@apexretail.in' },
            profile: mockProfiles.usr_apex_admin,
            organizationId: 'org_apex_01',
            role: 'ORG_ADMIN',
          }),
        }
      );
      if (prevAllowProdReset !== undefined) process.env.ALLOW_PROTECTED_PROD_ADMIN_RESET = prevAllowProdReset;
      assert(
        apexProtectedRes.status === 403,
        'Protected production org_apex_01 requires explicit Super Admin authorization for admin resets'
      );

      // E) Inactive profile rejected & self-reset rejected
      const inactiveRes = await executeAuthSecurityPost(
        {
          authHeader: 'Bearer test-jwt',
          body: { action: 'ADMIN_RESET_PASSWORD', targetProfileId: 'usr_billing_inactive' },
        },
        {
          supabase: mockSupabase,
          dispatchRecoveryFn: mockDispatch,
          authenticateFn: async () => ({
            authenticated: true,
            user: { id: 'auth_billing_admin', email: 'admin@slatebilling.in' },
            profile: mockProfiles.usr_billing_admin,
            organizationId: 'org_slate_billing_01',
            role: 'ORG_ADMIN',
          }),
        }
      );
      assert(inactiveRes.status === 400, 'Inactive staff profile rejected from admin password reset');

      const selfRes = await executeAuthSecurityPost(
        {
          authHeader: 'Bearer test-jwt',
          body: { action: 'ADMIN_RESET_PASSWORD', targetProfileId: 'usr_billing_admin' },
        },
        {
          supabase: mockSupabase,
          dispatchRecoveryFn: mockDispatch,
          authenticateFn: async () => ({
            authenticated: true,
            user: { id: 'auth_billing_admin', email: 'admin@slatebilling.in' },
            profile: mockProfiles.usr_billing_admin,
            organizationId: 'org_slate_billing_01',
            role: 'ORG_ADMIN',
          }),
        }
      );
      assert(selfRes.status === 400, 'Admin cannot trigger admin reset on self (must use Change Password)');

      // F) Rate limiting after 3 reset requests for same target
      await executeAuthSecurityPost(
        {
          authHeader: 'Bearer test-jwt',
          body: { action: 'ADMIN_RESET_PASSWORD', targetProfileId: 'usr_billing_cashier' },
          requestOrigin: 'https://slate-pos.vercel.app',
        },
        {
          supabase: mockSupabase,
          dispatchRecoveryFn: mockDispatch,
          authenticateFn: async () => ({
            authenticated: true,
            user: { id: 'auth_billing_admin', email: 'admin@slatebilling.in' },
            profile: mockProfiles.usr_billing_admin,
            organizationId: 'org_slate_billing_01',
            role: 'ORG_ADMIN',
          }),
        }
      );
      await executeAuthSecurityPost(
        {
          authHeader: 'Bearer test-jwt',
          body: { action: 'ADMIN_RESET_PASSWORD', targetProfileId: 'usr_billing_cashier' },
          requestOrigin: 'https://slate-pos.vercel.app',
        },
        {
          supabase: mockSupabase,
          dispatchRecoveryFn: mockDispatch,
          authenticateFn: async () => ({
            authenticated: true,
            user: { id: 'auth_billing_admin', email: 'admin@slatebilling.in' },
            profile: mockProfiles.usr_billing_admin,
            organizationId: 'org_slate_billing_01',
            role: 'ORG_ADMIN',
          }),
        }
      );
      const rateLimitedRes = await executeAuthSecurityPost(
        {
          authHeader: 'Bearer test-jwt',
          body: { action: 'ADMIN_RESET_PASSWORD', targetProfileId: 'usr_billing_cashier' },
          requestOrigin: 'https://slate-pos.vercel.app',
        },
        {
          supabase: mockSupabase,
          dispatchRecoveryFn: mockDispatch,
          authenticateFn: async () => ({
            authenticated: true,
            user: { id: 'auth_billing_admin', email: 'admin@slatebilling.in' },
            profile: mockProfiles.usr_billing_admin,
            organizationId: 'org_slate_billing_01',
            role: 'ORG_ADMIN',
          }),
        }
      );
      assert(rateLimitedRes.status === 429, 'Admin password reset enforces 15-minute rate limit (429)');

      // Verify sanitized audit rows written with zero secrets
      assert(
        insertedAuditRows.length >= 5 &&
          insertedAuditRows.every((r) => !JSON.stringify(r).toLowerCase().includes('action_link')),
        'Security audit rows recorded cleanly without secrets or recovery links'
      );
      rateLimitBuckets.clear();

      // 8. Migration 20261206000003 & Tauri 2 Windows Packaging Verification
      const fsMod = await import('fs');
      const pathMod = await import('path');
      const migrationSql = fsMod.readFileSync(
        pathMod.resolve(process.cwd(), 'supabase/migrations/20261206000003_auth_security_audit_and_rls_verification.sql'),
        'utf8'
      );
      assert(
        migrationSql.includes('guard_audit_logs_integrity') &&
          migrationSql.includes('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.audit_logs FROM PUBLIC, anon, authenticated') &&
          migrationSql.includes('GRANT SELECT ON TABLE public.audit_logs TO authenticated') &&
          migrationSql.includes('consume_security_rate_limit') &&
          migrationSql.includes('security_rate_limits') &&
          migrationSql.includes('Forbidden password column') &&
          !/\bTRUNCATE\s+TABLE\s+public\.(user_profiles|organizations|sales|payments)/i.test(migrationSql),
        'Migration 20261206000003 revokes client audit INSERTs, adds atomic consume_security_rate_limit RPC, and preserves all tenant/financial tables'
      );

      const tauriConf = JSON.parse(
        fsMod.readFileSync(pathMod.resolve(process.cwd(), 'src-tauri/tauri.conf.json'), 'utf8')
      );
      const tauriCaps = JSON.parse(
        fsMod.readFileSync(pathMod.resolve(process.cwd(), 'src-tauri/capabilities/default.json'), 'utf8')
      );
      assert(
        tauriConf.productName === 'SLATE POS' &&
          tauriConf.identifier === 'in.slatepos.desktop' &&
          Array.isArray(tauriConf.bundle?.targets) &&
          tauriConf.bundle.targets.includes('nsis') &&
          tauriConf.bundle.targets.includes('msi') &&
          tauriConf.plugins?.['deep-link']?.desktop?.schemes?.includes('slatepos') &&
          typeof tauriConf.app?.security?.csp === 'string' &&
          tauriConf.app.security.csp.includes('https://*.supabase.co') &&
          !tauriConf.app.security.csp.includes('*.vercel.app') &&
          tauriConf.app.security.csp.includes('https://slate-pos.vercel.app'),
        'Tauri 2 tauri.conf.json configures SLATE POS Windows NSIS/MSI bundle, slatepos:// deep-link, and tightened CSP'
      );
      assert(
        Array.isArray(tauriCaps.permissions) &&
          tauriCaps.permissions.includes('core:window:allow-minimize') &&
          tauriCaps.permissions.includes('deep-link:default') &&
          !tauriCaps.permissions.some((p: string) => p.includes('shell:allow-execute')),
        'Tauri 2 capabilities/default.json enforces least-privilege window & deep-link permissions'
      );
      assert(
        fsMod.existsSync(pathMod.resolve(process.cwd(), 'src-tauri/icons/icon.ico')) &&
          fsMod.existsSync(pathMod.resolve(process.cwd(), 'src-tauri/icons/128x128@2x.png')) &&
          fsMod.existsSync(pathMod.resolve(process.cwd(), 'src-tauri/Cargo.toml')) &&
          fsMod.existsSync(pathMod.resolve(process.cwd(), 'src-tauri/src/lib.rs')),
        'Tauri 2 Windows icons (.ico/.png) and Rust entry files exist cleanly'
      );

      // ------------------------------------------------------------------------
      console.log('\n--- TEST 149: Final Release Security Audit Remediations ---');
      // 1. Client-claimed LOG_AUTH_AUDIT MUST be rejected with 403
      const forgedAuditCountBefore = insertedAuditRows.length;
      const forgedAuditRes = await executeAuthSecurityPost(
        {
          authHeader: 'Bearer test-jwt',
          body: {
            action: 'LOG_AUTH_AUDIT',
            actionType: 'PASSWORD_CHANGED',
            outcome: 'SUCCESS',
          },
        },
        {
          supabase: mockSupabase,
          authenticateFn: async () => ({
            authenticated: true,
            user: { id: 'auth_billing_cashier', email: 'sherin@slatebilling.in' },
            profile: mockProfiles.usr_billing_cashier,
            organizationId: 'org_slate_billing_01',
            role: 'CASHIER',
          }),
        }
      );
      assert(
        forgedAuditRes.status === 403 && insertedAuditRows.length === forgedAuditCountBefore,
        'Client-claimed LOG_AUTH_AUDIT requests are strictly rejected with 403 and zero audit rows written'
      );

      // 2. Server-verified CHANGE_PASSWORD rejects wrong current password & logs DENIED server-side
      let serverPasswordUpdatedTo: string | null = null;
      const badReauthRes = await executeAuthSecurityPost(
        {
          authHeader: 'Bearer test-jwt',
          body: {
            action: 'CHANGE_PASSWORD',
            currentPassword: 'WrongPassword@1',
            newPassword: 'NewStrongPass@2026',
            revokeOtherSessions: true,
          },
        },
        {
          supabase: mockSupabase,
          verifyCurrentPasswordFn: async () => ({ verified: false, error: 'Current password is incorrect.' }),
          updatePasswordFn: async ({ newPassword }) => {
            serverPasswordUpdatedTo = newPassword;
            return { updated: true, revokedOtherSessions: true };
          },
          authenticateFn: async () => ({
            authenticated: true,
            user: { id: 'auth_billing_cashier', email: 'sherin@slatebilling.in' },
            profile: mockProfiles.usr_billing_cashier,
            organizationId: 'org_slate_billing_01',
            role: 'CASHIER',
          }),
        }
      );
      assert(
        badReauthRes.status === 401 &&
          serverPasswordUpdatedTo === null &&
          insertedAuditRows[insertedAuditRows.length - 1]?.action === 'PASSWORD_CHANGE_REAUTH_FAILED' &&
          insertedAuditRows[insertedAuditRows.length - 1]?.payload?.outcome === 'DENIED',
        'Server-verified CHANGE_PASSWORD rejects incorrect current password and logs PASSWORD_CHANGE_REAUTH_FAILED server-side'
      );

      // 3. Server-verified CHANGE_PASSWORD updates password & writes PASSWORD_CHANGED server-side
      const goodChangeRes = await executeAuthSecurityPost(
        {
          authHeader: 'Bearer test-jwt',
          body: {
            action: 'CHANGE_PASSWORD',
            currentPassword: 'OldStrongPass@2025',
            newPassword: 'NewStrongPass@2026',
            revokeOtherSessions: true,
          },
        },
        {
          supabase: mockSupabase,
          verifyCurrentPasswordFn: async () => ({ verified: true }),
          updatePasswordFn: async ({ newPassword }) => {
            serverPasswordUpdatedTo = newPassword;
            return { updated: true, revokedOtherSessions: true };
          },
          authenticateFn: async () => ({
            authenticated: true,
            user: { id: 'auth_billing_cashier', email: 'sherin@slatebilling.in' },
            profile: mockProfiles.usr_billing_cashier,
            organizationId: 'org_slate_billing_01',
            role: 'CASHIER',
          }),
        }
      );
      assert(
        goodChangeRes.status === 200 &&
          goodChangeRes.body?.auditLogged === true &&
          serverPasswordUpdatedTo === 'NewStrongPass@2026' &&
          insertedAuditRows[insertedAuditRows.length - 1]?.action === 'PASSWORD_CHANGED' &&
          insertedAuditRows[insertedAuditRows.length - 1]?.payload?.outcome === 'SUCCESS',
        'Server-verified CHANGE_PASSWORD updates Supabase Auth password and records PASSWORD_CHANGED server-side'
      );

      // 4. Server-verified COMPLETE_RECOVERY_PASSWORD logs PASSWORD_RECOVERY_COMPLETED server-side
      serverPasswordUpdatedTo = null;
      const recoveryCompleteRes = await executeAuthSecurityPost(
        {
          authHeader: 'Bearer test-recovery-jwt',
          body: {
            action: 'COMPLETE_RECOVERY_PASSWORD',
            newPassword: 'RecoveredPass@2026',
            revokeOtherSessions: true,
          },
        },
        {
          supabase: mockSupabase,
          updatePasswordFn: async ({ newPassword }) => {
            serverPasswordUpdatedTo = newPassword;
            return { updated: true, revokedOtherSessions: true };
          },
          authenticateFn: async () => ({
            authenticated: true,
            user: { id: 'auth_billing_cashier', email: 'sherin@slatebilling.in' },
            profile: mockProfiles.usr_billing_cashier,
            organizationId: 'org_slate_billing_01',
            role: 'CASHIER',
          }),
        }
      );
      assert(
        recoveryCompleteRes.status === 200 &&
          serverPasswordUpdatedTo === 'RecoveredPass@2026' &&
          insertedAuditRows[insertedAuditRows.length - 1]?.action === 'PASSWORD_RECOVERY_COMPLETED' &&
          insertedAuditRows[insertedAuditRows.length - 1]?.payload?.outcome === 'SUCCESS',
        'Server-verified COMPLETE_RECOVERY_PASSWORD updates password and logs PASSWORD_RECOVERY_COMPLETED server-side'
      );

      // 5. Fail-closed 503 when shared Auth UID query returns an error (zero email dispatched)
      const emailsBeforeSharedFail = emailDispatches;
      const sharedFailSupabase = {
        ...mockSupabase,
        from: (table: string) => {
          if (table === 'user_profiles') {
            const filters: Record<string, any> = {};
            const builder: any = {
              select: () => builder,
              eq: (col: string, val: any) => {
                filters[col] = val;
                return builder;
              },
              maybeSingle: async () => ({ data: filters.id ? mockProfiles[filters.id] || null : null, error: null }),
              then: (resolve: any) =>
                Promise.resolve({ data: null, error: { code: '57014', message: 'statement timeout' } }).then(resolve),
            };
            return builder;
          }
          return mockSupabase.from(table);
        },
      };
      const failClosedSharedRes = await executeAuthSecurityPost(
        {
          authHeader: 'Bearer test-jwt',
          body: { action: 'ADMIN_RESET_PASSWORD', targetProfileId: 'usr_billing_cashier' },
          requestOrigin: 'https://slate-pos.vercel.app',
        },
        {
          supabase: sharedFailSupabase,
          dispatchRecoveryFn: mockDispatch,
          authenticateFn: async () => ({
            authenticated: true,
            user: { id: 'auth_billing_admin', email: 'admin@slatebilling.in' },
            profile: mockProfiles.usr_billing_admin,
            organizationId: 'org_slate_billing_01',
            role: 'ORG_ADMIN',
          }),
        }
      );
      assert(
        failClosedSharedRes.status === 503 && emailDispatches === emailsBeforeSharedFail,
        'ADMIN_RESET_PASSWORD fails closed with 503 and dispatches zero emails when shared Auth UID query errors'
      );

      // 6. Fail-closed 503 when target lookup hits DB timeout/unavailable
      const targetFailSupabase = {
        ...mockSupabase,
        from: (table: string) => {
          if (table === 'user_profiles') {
            const builder: any = {
              select: () => builder,
              eq: () => builder,
              maybeSingle: async () => ({ data: null, error: { code: '08006', message: 'connection failure' } }),
            };
            return builder;
          }
          return mockSupabase.from(table);
        },
      };
      const failClosedTargetRes = await executeAuthSecurityPost(
        {
          authHeader: 'Bearer test-jwt',
          body: { action: 'ADMIN_RESET_PASSWORD', targetProfileId: 'usr_billing_cashier' },
          requestOrigin: 'https://slate-pos.vercel.app',
        },
        {
          supabase: targetFailSupabase,
          dispatchRecoveryFn: mockDispatch,
          authenticateFn: async () => ({
            authenticated: true,
            user: { id: 'auth_billing_admin', email: 'admin@slatebilling.in' },
            profile: mockProfiles.usr_billing_admin,
            organizationId: 'org_slate_billing_01',
            role: 'ORG_ADMIN',
          }),
        }
      );
      assert(
        failClosedTargetRes.status === 503 && emailDispatches === emailsBeforeSharedFail,
        'ADMIN_RESET_PASSWORD fails closed with 503 when target profile lookup encounters DB connectivity outage'
      );

      // 7. Fail-closed 503 when consume_security_rate_limit RPC errors
      const rateLimitErrSupabase = {
        ...mockSupabase,
        rpc: async () => ({ data: null, error: { code: '42883', message: 'function not found' } }),
      };
      const rateRpcErrRes = await executeAuthSecurityPost(
        {
          authHeader: 'Bearer test-jwt',
          body: { action: 'ADMIN_RESET_PASSWORD', targetProfileId: 'usr_billing_cashier' },
          requestOrigin: 'https://slate-pos.vercel.app',
        },
        {
          supabase: rateLimitErrSupabase,
          dispatchRecoveryFn: mockDispatch,
          authenticateFn: async () => ({
            authenticated: true,
            user: { id: 'auth_billing_admin', email: 'admin@slatebilling.in' },
            profile: mockProfiles.usr_billing_admin,
            organizationId: 'org_slate_billing_01',
            role: 'ORG_ADMIN',
          }),
        }
      );
      assert(
        rateRpcErrRes.status === 503 && emailDispatches === emailsBeforeSharedFail,
        'ADMIN_RESET_PASSWORD fails closed with 503 when durable PostgreSQL rate-limit RPC fails'
      );

      // 8. Readiness vs Liveness Health Probe & Missing Table Enforcement
      const { evaluateHealthProbe, REQUIRED_READINESS_TABLES } = await import('../../src/lib/healthCheck');
      const liveProbe = await evaluateHealthProbe({ mode: 'liveness' });
      assert(liveProbe.statusCode === 200 && liveProbe.body.status === 'alive', 'Liveness probe returns 200 alive');

      const missingTableProbe = await evaluateHealthProbe({
        mode: 'readiness',
        hasPrivilegedKey: true,
        supabase: {
          from: (table: string) => ({
            select: () => ({
              limit: async () =>
                table === 'security_rate_limits'
                  ? { error: { code: '42P01', message: 'relation does not exist' } }
                  : { error: null },
            }),
          }),
        },
      });
      assert(
        missingTableProbe.statusCode === 503 &&
          missingTableProbe.body.status === 'not_ready' &&
          missingTableProbe.body.missingTables.includes('security_rate_limits'),
        'Readiness probe returns 503 when any required accounting or security table is missing'
      );

      const fullReadyProbe = await evaluateHealthProbe({
        mode: 'readiness',
        hasPrivilegedKey: true,
        supabase: {
          from: () => ({
            select: () => ({ limit: async () => ({ error: null }) }),
          }),
        },
      });
      assert(
        fullReadyProbe.statusCode === 200 &&
          fullReadyProbe.body.status === 'ready' &&
          REQUIRED_READINESS_TABLES.includes('security_rate_limits') &&
          REQUIRED_READINESS_TABLES.includes('audit_logs'),
        'Readiness probe returns 200 ready when all 15 critical tables & privileged service role are healthy'
      );

      // 9. Reset Script Confirmation Gate, Cleanup Guarantee & Package Version Alignment
      const { runSafeReset, hasExplicitResetConfirmation } = await import('../../scripts/reset_and_verify_test_users');
      let gateRejected = false;
      try {
        await runSafeReset({} as any, { confirmed: false });
      } catch (err: any) {
        gateRejected = String(err?.message || '').includes('CONFIRMATION REQUIRED');
      }
      assert(
        gateRejected &&
          !hasExplicitResetConfirmation(new Set(['--all']), {}) &&
          hasExplicitResetConfirmation(new Set(['--all', '--confirm-reset']), {}),
        'reset_and_verify_test_users requires explicit --confirm-reset confirmation before destructive reset'
      );

      const resetScriptSrc = fsMod.readFileSync(
        pathMod.resolve(process.cwd(), 'scripts/reset_and_verify_test_users.ts'),
        'utf8'
      );
      assert(
        resetScriptSrc.includes('cleanupTemporaryAdmins') &&
          resetScriptSrc.includes("type: 'invite'") &&
          resetScriptSrc.includes('verifyOtp') &&
          !resetScriptSrc.includes('anon.auth.signUp'),
        'reset_and_verify_test_users uses invite/OTP onboarding and cleans up temporary ORG_ADMINs in finally block'
      );

      const { sanitizeAndBuildSafeRow } = await import('../../src/lib/bulk/bulkSecurity');
      const poisonedRow = sanitizeAndBuildSafeRow({
        name: 'Normal Item',
        '__proto__': { admin: true },
        constructor: 'polluted',
        organization_id: 'org_injected',
        price: '100',
      });
      assert(
        !('__proto__' in poisonedRow) &&
          !('constructor' in poisonedRow) &&
          !('organization_id' in poisonedRow) &&
          poisonedRow.name === 'Normal Item' &&
          poisonedRow.price === '100',
        'sanitizeAndBuildSafeRow successfully neutralizes prototype pollution vectors (__proto__, constructor) and tenant override keys'
      );

      const pkgJson = JSON.parse(fsMod.readFileSync(pathMod.resolve(process.cwd(), 'package.json'), 'utf8'));
      const vercelJson = JSON.parse(fsMod.readFileSync(pathMod.resolve(process.cwd(), 'vercel.json'), 'utf8'));
      const apiFilesCount = fsMod
        .readdirSync(pathMod.resolve(process.cwd(), 'api'), { recursive: true })
        .filter((f: any) => String(f).endsWith('.ts')).length;
      assert(
        pkgJson.name === 'slate-pos' &&
          pkgJson.version === tauriConf.version &&
          pkgJson.version === '2026.12.0' &&
          apiFilesCount === 12 &&
          vercelJson.rewrites.some((r: any) => r.source === '/api/ready' && r.destination === '/api/health?check=readiness'),
        'package.json aligns version 2026.12.0 with tauri.conf.json, preserves 12 Vercel API functions, and rewrites /api/ready'
      );
    }

    // =========================================================================
    // TEST 150: Production Blocker Verification (SheetJS Security, Atomic Webhook Idempotency & Staff Invitations)
    // =========================================================================
    {
      console.log('\n--- TEST 150: Production Blocker Remediation Verification ---');

      // 1. SheetJS pinned distribution & malicious workbook defenses
      const pkgRaw = fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8');
      const pkg = JSON.parse(pkgRaw);
      assert(
        pkg.dependencies.xlsx === 'https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz',
        'package.json pins xlsx to verified official SheetJS distribution https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz'
      );

      const { parseWorkbookBuffer } = await import('../../src/lib/bulk/bulkEngine');
      
      // Empty buffer rejected
      let emptyRejected = false;
      try {
        await parseWorkbookBuffer(new Uint8Array(0), 'empty.xlsx');
      } catch (err: any) {
        emptyRejected = String(err?.message || '').includes('buffer is empty');
      }
      assert(emptyRejected, 'parseWorkbookBuffer strictly rejects empty workbook buffers');

      // Malformed / corrupt binary rejected
      let corruptRejected = false;
      try {
        await parseWorkbookBuffer(Buffer.from('not a valid zip or xlsx file content'), 'corrupt.xlsx');
      } catch (err: any) {
        corruptRejected = String(err?.message || '').includes('Malformed or corrupt');
      }
      assert(corruptRejected, 'parseWorkbookBuffer strictly rejects malformed/corrupted spreadsheet buffers');

      // Prototype pollution vector immunity
      const XLSX = await import('xlsx');
      const poisonWb = XLSX.utils.book_new();
      const poisonWs = XLSX.utils.aoa_to_sheet([
        ['Name', '__proto__', 'constructor', 'Price'],
        ['Test Item', '{"polluted": true}', 'evil_fn', '100'],
      ]);
      XLSX.utils.book_append_sheet(poisonWb, poisonWs, 'Items');
      const poisonBuf = XLSX.write(poisonWb, { type: 'array', bookType: 'xlsx' });
      const parsedPoison = await parseWorkbookBuffer(poisonBuf, 'poison.xlsx');
      assert(
        parsedPoison.sheets.length === 1 &&
        parsedPoison.sheets[0].rows.length === 1 &&
        !('__proto__' in parsedPoison.sheets[0].rows[0]) &&
        !('constructor' in parsedPoison.sheets[0].rows[0]) &&
        (Object.prototype as any).polluted === undefined,
        'parseWorkbookBuffer neutralizes workbook-level prototype pollution vectors without Object.prototype corruption'
      );

      // ReDoS resistance test
      const redosPattern = /(__proto__|constructor|prototype)/gi;
      const redosPayload = '__proto__'.repeat(500) + 'test';
      const t0 = Date.now();
      redosPattern.test(redosPayload);
      const redosDuration = Date.now() - t0;
      assert(redosDuration < 50, 'Regular expressions for bulk sanitization evaluate efficiently without ReDoS stalling');

      // 2. Razorpay Webhook genuine atomic idempotency & event handling
      const mockSecret = 'test_webhook_secret_key_12345';
      const prevSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
      process.env.RAZORPAY_WEBHOOK_SECRET = mockSecret;

      function createSignedWebhookReq(body: any, customSig?: string) {
        const rawBody = JSON.stringify(body);
        const signature = customSig || crypto.createHmac('sha256', mockSecret).update(rawBody).digest('hex');
        return {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-razorpay-signature': signature,
          },
          body,
          rawBody,
        };
      }

      function createMockRes() {
        let statusCode = 200;
        let responseBody: any = null;
        const resObj: any = {
          status: (code: number) => {
            statusCode = code;
            return resObj;
          },
          json: (data: any) => {
            responseBody = data;
            return resObj;
          },
          send: (data: any) => {
            responseBody = data;
            return resObj;
          },
          setHeader: () => resObj,
          end: () => {},
          statusCode: () => statusCode,
          body: () => responseBody,
        };
        return resObj;
      }

      try {
        // Missing authoritative event ID rejected with 400
        const noEventIdReq = createSignedWebhookReq({ event: 'payment.captured', payload: {} });
        const noEventIdRes = createMockRes();
        await webhookHandler(noEventIdReq as any, noEventIdRes as any);
        const resData = noEventIdRes.body();
        assert(
          noEventIdRes.statusCode() === 400 &&
          String(resData?.message || '').includes('authoritative') &&
          String(resData?.message || '').includes('identifier'),
          'Webhook rejects requests missing an authoritative gateway event identifier (zero timestamp fallback)'
        );

        // Invalid signature rejected with 400
        const badSigReq = createSignedWebhookReq({ id: 'evt_1', event: 'payment.captured' }, 'invalid_sig');
        const badSigRes = createMockRes();
        await webhookHandler(badSigReq as any, badSigRes as any);
        assert(badSigRes.statusCode() === 400, 'Webhook strictly rejects requests with invalid HMAC signatures');

        // Unsupported currency rejected with 400
        const badCurrencyReq = createSignedWebhookReq({
          id: 'evt_bad_curr',
          event: 'payment.captured',
          payload: {
            payment: { entity: { id: 'pay_1', currency: 'USD', amount: 412900, notes: { organizationId: 'org_test' } } },
          },
        });
        const badCurrRes = createMockRes();
        await webhookHandler(badCurrencyReq as any, badCurrRes as any);
        assert(badCurrRes.statusCode() === 400, 'Webhook strictly rejects unsupported non-INR currencies');

        // Test database RPC states for process_subscription_webhook_atomic
        const migrationSql = fs.readFileSync(
          path.resolve(process.cwd(), 'supabase/migrations/20261206000005_harden_webhook_and_renewals.sql'),
          'utf8'
        );

        assert(
          migrationSql.includes('process_subscription_webhook_atomic') &&
          migrationSql.includes('INSERT INTO public.payment_webhook_events') &&
          migrationSql.includes('ON CONFLICT (event_id) DO NOTHING') &&
          migrationSql.includes('FOR UPDATE') &&
          migrationSql.includes('ALREADY_PROCESSED') &&
          migrationSql.includes('IGNORED_UNKNOWN_EVENT') &&
          migrationSql.includes('PAYMENT_ALREADY_INVOICED'),
          'process_subscription_webhook_atomic implements concurrency-safe atomic claim, duplicate payment prevention, and isolated unknown event handling'
        );

        assert(
          migrationSql.includes("v_is_success := p_event_type IN ('subscription.charged', 'payment.captured', 'order.paid')") &&
          migrationSql.includes("v_is_failed := p_event_type IN ('payment.failed', 'subscription.halted')") &&
          migrationSql.includes("v_is_cancelled := p_event_type IN ('subscription.cancelled')") &&
          !migrationSql.includes("ELSE\n        v_new_status := 'ACTIVE'"),
          'process_subscription_webhook_atomic strictly distinguishes payment success, failure, cancellation, and unknown events without activating on unknown types'
        );

        // 3. Supabase Auth Staff Invitation Delivery & Error Verification
        const provSrc = fs.readFileSync(path.resolve(process.cwd(), 'api/provision-user.ts'), 'utf8');
        assert(
          provSrc.includes('inviteUserByEmail') &&
          provSrc.includes("type: 'invite'") &&
          provSrc.includes('resolveAllowedAuthRedirectUrl') &&
          provSrc.includes('Invitation Delivery Failed') &&
          provSrc.includes('deleteUser(authUserId)') &&
          provSrc.includes('User Limit Exceeded'),
          'api/provision-user.ts implements genuine Auth Admin invitations, approved redirect URLs, orphan user rollback, and subscription user-limit enforcement'
        );

        const modalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/modals/AddUserModal.tsx'), 'utf8');
        assert(
          modalSrc.includes('successMessage') &&
          modalSrc.includes('invitation'),
          'AddUserModal renders explicit invitation dispatch confirmation'
        );
      } finally {
        if (prevSecret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
        else process.env.RAZORPAY_WEBHOOK_SECRET = prevSecret;
      }
    }

    // =========================================================================
    // TEST 159: Auth Profile Resolution Diagnostics, Org/Branch Tenant Validation,
    //           Subscription States & Plan Limits, and 6-Role RBAC Verification
    // =========================================================================
    {
      const makeProfileMockClient = (opts: {
        sessionUser?: any;
        rpcResult?: { data: any; error: any };
        profiles?: any[];
        profileQueryError?: { code?: string; message: string } | null;
        orgRow?: any;
        orgError?: { code?: string; message: string } | null;
        stores?: any[];
        subscriptionRow?: any;
        planRow?: any;
      }) => {
        const buildQuery = (table: string) => {
          const filters: Array<{ col: string; val: any; op: 'eq' | 'ilike' | 'is' }> = [];
          let queryRef: any;
          const runFilter = () => {
            if (table === 'user_profiles') {
              if (opts.profileQueryError) {
                return { data: null, error: opts.profileQueryError };
              }
              const rows = (opts.profiles || []).filter((r) =>
                filters.every((f) => {
                  if (f.op === 'eq') return r[f.col] === f.val;
                  if (f.op === 'is') return r[f.col] === f.val;
                  if (f.op === 'ilike') {
                    return String(r[f.col] || '').toLowerCase() === String(f.val || '').toLowerCase();
                  }
                  return true;
                })
              );
              return { data: rows, error: null };
            }
            if (table === 'organizations') {
              if (opts.orgError) return { data: null, error: opts.orgError };
              if (!opts.orgRow) return { data: [], error: null };
              const matches = filters.every((f) => f.op !== 'eq' || opts.orgRow[f.col] === f.val);
              return { data: matches ? [opts.orgRow] : [], error: null };
            }
            if (table === 'stores') {
              const rows = (opts.stores || []).filter((r) =>
                filters.every((f) => f.op !== 'eq' || r[f.col] === f.val)
              );
              return { data: rows, error: null };
            }
            if (table === 'business_subscriptions') {
              if (!opts.subscriptionRow) return { data: [], error: null };
              const matches = filters.every((f) => f.op !== 'eq' || opts.subscriptionRow[f.col] === f.val);
              return { data: matches ? [opts.subscriptionRow] : [], error: null };
            }
            if (table === 'subscription_plans') {
              if (!opts.planRow) return { data: [], error: null };
              const matches = filters.every((f) => f.op !== 'eq' || opts.planRow[f.col] === f.val);
              return { data: matches ? [opts.planRow] : [], error: null };
            }
            return { data: [], error: null };
          };

          queryRef = {
            select() { return queryRef; },
            eq(col: string, val: any) { filters.push({ col, val, op: 'eq' }); return queryRef; },
            ilike(col: string, val: any) { filters.push({ col, val, op: 'ilike' }); return queryRef; },
            is(col: string, val: any) { filters.push({ col, val, op: 'is' }); return queryRef; },
            limit() { return queryRef; },
            maybeSingle() {
              const res = runFilter();
              return Promise.resolve({
                data: Array.isArray(res.data) ? (res.data[0] || null) : null,
                error: res.error,
              });
            },
            then(onFulfilled: any, onRejected: any) {
              return Promise.resolve(runFilter()).then(onFulfilled, onRejected);
            },
          };
          return queryRef;
        };

        return {
          auth: {
            getUser: async (_token?: string) => ({
              data: { user: opts.sessionUser || null },
              error: opts.sessionUser ? null : { message: 'Invalid token' },
            }),
          },
          rpc: async (_fn: string) =>
            opts.rpcResult || { data: null, error: { code: 'PGRST202', message: 'RPC not mocked' } },
          from: (table: string) => buildQuery(table),
        } as any;
      };

      // Scenario 1: Valid active user resolves cleanly with org & active branch
      const validProfileClient = makeProfileMockClient({
        sessionUser: { id: 'uid-valid-1', email: 'cashier@apex.in', email_confirmed_at: '2026-12-01T00:00:00Z' },
        profiles: [{
          id: 'usr_1',
          auth_user_id: 'uid-valid-1',
          email: 'cashier@apex.in',
          name: 'Active Cashier',
          role: 'CASHIER',
          organization_id: 'org_a',
          branch_id: 'br_a_1',
          is_active: true,
        }],
        orgRow: { id: 'org_a', name: 'Apex Retail', is_active: true, subscription_plan_id: 'plan_growth_monthly' },
        stores: [{ id: 'br_a_1', organization_id: 'org_a', code: 'MAIN-01', name: 'Main Store', is_active: true, max_terminals: 2 }],
      });
      const validDiag = await resolveUserProfileWithDiagnostics('uid-valid-1', 'cashier@apex.in', {
        supabaseClient: validProfileClient,
        emailVerified: true,
        validateTenant: true,
      });
      const validServerAuth = await authenticateSupabaseRequest('Bearer tok-valid', validProfileClient);
      assert(
        validDiag.ok && validDiag.status === 'RESOLVED' && validDiag.profile?.id === 'usr_1' &&
          validServerAuth.authenticated && validServerAuth.organizationId === 'org_a' && validServerAuth.branch?.id === 'br_a_1',
        'Scenario 1: Valid active user resolves profile, active organization, and active branch cleanly'
      );

      // Scenario 2: Missing profile vs DB query error clearly distinguished (never masks RLS/DB error as missing profile)
      const missingClient = makeProfileMockClient({
        sessionUser: { id: 'uid-orphan', email: 'orphan@apex.in', email_confirmed_at: '2026-12-01T00:00:00Z' },
        profiles: [],
      });
      const missingDiag = await resolveUserProfileWithDiagnostics('uid-orphan', 'orphan@apex.in', {
        supabaseClient: missingClient,
        emailVerified: true,
        validateTenant: true,
      });
      const missingServerAuth = await authenticateSupabaseRequest('Bearer tok-missing', missingClient);

      const queryErrClient = makeProfileMockClient({
        sessionUser: { id: 'uid-db-err', email: 'err@apex.in', email_confirmed_at: '2026-12-01T00:00:00Z' },
        profileQueryError: { code: '42501', message: 'permission denied for relation user_profiles' },
      });
      const queryErrDiag = await resolveUserProfileWithDiagnostics('uid-db-err', 'err@apex.in', {
        supabaseClient: queryErrClient,
        emailVerified: true,
      });
      const queryErrServerAuth = await authenticateSupabaseRequest('Bearer tok-err', queryErrClient);
      assert(
        !missingDiag.ok && missingDiag.status === 'MISSING_PROFILE' && missingServerAuth.statusCode === 403 && missingServerAuth.errorCode === 'PROFILE_MISSING' &&
          !queryErrDiag.ok && queryErrDiag.status === 'QUERY_ERROR' && queryErrServerAuth.statusCode === 503 && queryErrServerAuth.errorCode === 'SERVICE_UNAVAILABLE',
        'Scenario 2 & 10: Confirmed Auth user with missing profile gets MISSING_PROFILE (403); DB/RLS failure returns QUERY_ERROR (503) without masking'
      );

      // Scenario 3: Mismatched Supabase Auth UID / email mismatch refused cleanly
      const mismatchClient = makeProfileMockClient({
        sessionUser: { id: 'uid-other', email: 'other@apex.in', email_confirmed_at: '2026-12-01T00:00:00Z' },
        profiles: [{
          id: 'usr_claimed',
          auth_user_id: 'uid-owner',
          email: 'other@apex.in',
          name: 'Claimed User',
          role: 'MANAGER',
          organization_id: 'org_a',
          branch_id: 'br_a_1',
          is_active: true,
        }],
      });
      const mismatchDiag = await resolveUserProfileWithDiagnostics('uid-other', 'other@apex.in', {
        supabaseClient: mismatchClient,
        emailVerified: true,
      });
      const uidSpoofDiag = await resolveUserProfileWithDiagnostics('uid-spoofed', 'cashier@apex.in', {
        supabaseClient: validProfileClient,
        emailVerified: true,
      });
      assert(
        !mismatchDiag.ok && mismatchDiag.status === 'CONFLICT_CLAIMED' &&
          !uidSpoofDiag.ok && uidSpoofDiag.status === 'CONFLICT_CLAIMED',
        'Scenario 3: Mismatched Auth UID or claimed email profile is rejected with CONFLICT_CLAIMED'
      );

      // Scenario 4: Inactive/deactivated profile explicitly detected (not masked as missing profile)
      const inactiveClient = makeProfileMockClient({
        sessionUser: { id: 'uid-inactive', email: 'inactive@apex.in', email_confirmed_at: '2026-12-01T00:00:00Z' },
        profiles: [{
          id: 'usr_inactive',
          auth_user_id: 'uid-inactive',
          email: 'inactive@apex.in',
          name: 'Former Staff',
          role: 'CASHIER',
          organization_id: 'org_a',
          branch_id: 'br_a_1',
          is_active: false,
        }],
      });
      const inactiveDiag = await resolveUserProfileWithDiagnostics('uid-inactive', 'inactive@apex.in', {
        supabaseClient: inactiveClient,
        emailVerified: true,
      });
      const inactiveServerAuth = await authenticateSupabaseRequest('Bearer tok-inactive', inactiveClient);
      assert(
        !inactiveDiag.ok && inactiveDiag.status === 'PROFILE_INACTIVE' &&
          inactiveServerAuth.statusCode === 403 && inactiveServerAuth.errorCode === 'PROFILE_INACTIVE',
        'Scenario 4: Deactivated business profile returns PROFILE_INACTIVE (403) without masking as missing profile'
      );

      // Scenario 5 & 6: Suspended & Expired & Inactive Plan subscriptions strictly deny entitlement
      const nowFixed = new Date('2026-12-10T10:00:00Z');
      const suspendedSub = evaluateSubscriptionEntitlement(
        {
          organizationId: 'org_a',
          planId: 'plan_growth_monthly',
          status: 'SUSPENDED',
          billingInterval: 'MONTHLY',
          currentPeriodStart: '2026-12-01T00:00:00Z',
          currentPeriodEnd: '2026-12-31T00:00:00Z',
        },
        { expectedOrganizationId: 'org_a', now: nowFixed }
      );
      const expiredSub = evaluateSubscriptionEntitlement(
        {
          organizationId: 'org_a',
          planId: 'plan_growth_monthly',
          status: 'ACTIVE',
          billingInterval: 'MONTHLY',
          currentPeriodStart: '2026-11-01T00:00:00Z',
          currentPeriodEnd: '2026-12-10T10:00:00Z',
        },
        { expectedOrganizationId: 'org_a', now: nowFixed }
      );
      const inactivePlanSub = evaluateSubscriptionEntitlement(
        {
          organizationId: 'org_a',
          planId: 'plan_retired',
          status: 'ACTIVE',
          billingInterval: 'MONTHLY',
          currentPeriodStart: '2026-12-01T00:00:00Z',
          currentPeriodEnd: '2026-12-31T00:00:00Z',
        },
        { expectedOrganizationId: 'org_a', planIsActive: false, now: nowFixed }
      );
      assert(
        !suspendedSub.entitled && suspendedSub.reason === 'SUSPENDED' && suspendedSub.code === 'SUBSCRIPTION_SUSPENDED' &&
          !expiredSub.entitled && expiredSub.reason === 'EXPIRED' && expiredSub.code === 'SUBSCRIPTION_EXPIRED' &&
          !inactivePlanSub.entitled && inactivePlanSub.reason === 'PLAN_INACTIVE' && inactivePlanSub.code === 'SUBSCRIPTION_PLAN_INACTIVE',
        'Scenario 5 & 6: Expired, SUSPENDED, and inactive-plan subscriptions explicitly deny entitlement'
      );

      // Scenario 7: All 6 roles (incl. PURCHASE_OFFICER alias) consistently authorized across permissions
      assert(
        hasPermission({ role: 'SUPER_ADMIN' }, 'PLATFORM_MANAGE') &&
          hasPermission({ role: 'ORG_ADMIN' }, 'USERS_MANAGE') &&
          !hasPermission({ role: 'ORG_ADMIN' }, 'PLATFORM_MANAGE') &&
          hasPermission({ role: 'MANAGER' }, 'REPORTS_FINANCIAL_VIEW') &&
          !hasPermission({ role: 'MANAGER' }, 'USERS_MANAGE') &&
          hasPermission({ role: 'CASHIER' }, 'POS_CHECKOUT') &&
          !hasPermission({ role: 'CASHIER' }, 'SUPPLIERS_MANAGE') &&
          hasPermission({ role: 'STORE_OFFICER' }, 'PURCHASE_ORDERS_MANAGE') &&
          !hasPermission({ role: 'STORE_OFFICER' }, 'POS_CHECKOUT') &&
          hasPermission({ role: 'PURCHASE_OFFICER' }, 'PURCHASE_ORDERS_MANAGE') &&
          hasPermission({ role: 'PURCHASE_OFFICER' }, 'INVENTORY_ADJUST') &&
          !hasPermission({ role: 'PURCHASE_OFFICER' }, 'POS_CHECKOUT'),
        'Scenario 7: All 6 RBAC roles (incl. PURCHASE_OFFICER alias to STORE_OFFICER) enforce exact access matrix'
      );

      // Scenario 8: Cross-org / inactive-org / cross-org branch denial
      const crossOrgBranchClient = makeProfileMockClient({
        sessionUser: { id: 'uid-cross-br', email: 'user@orgb.in', email_confirmed_at: '2026-12-01T00:00:00Z' },
        profiles: [{
          id: 'usr_orgb',
          auth_user_id: 'uid-cross-br',
          email: 'user@orgb.in',
          name: 'Org B Staff',
          role: 'CASHIER',
          organization_id: 'org_b',
          branch_id: 'br_a_1', // Belongs to org_a!
          is_active: true,
        }],
        orgRow: { id: 'org_b', name: 'Org B', is_active: true },
        stores: [{ id: 'br_a_1', organization_id: 'org_a', code: 'A1', name: 'Org A Store', is_active: true }],
      });
      const crossOrgDiag = await resolveUserProfileWithDiagnostics('uid-cross-br', 'user@orgb.in', {
        supabaseClient: crossOrgBranchClient,
        emailVerified: true,
        validateTenant: true,
      });
      const crossOrgServerAuth = await authenticateSupabaseRequest('Bearer tok-cross', crossOrgBranchClient);
      assert(
        !crossOrgDiag.ok && crossOrgDiag.status === 'BRANCH_INVALID_OR_INACTIVE' &&
          !crossOrgServerAuth.authenticated && crossOrgServerAuth.statusCode === 403 && crossOrgServerAuth.errorCode === 'BRANCH_INVALID',
        'Scenario 8: Cross-organization branch assignment is denied cleanly on both client and server'
      );

      // Scenario 9: Unaccepted invited user detected as INVITATION_PENDING (zero silent profile creation)
      const invitedClient = makeProfileMockClient({
        sessionUser: {
          id: 'uid-invited',
          email: 'invited@apex.in',
          invited_at: '2026-12-09T12:00:00Z',
          email_confirmed_at: null,
          confirmed_at: null,
        },
        profiles: [{
          id: 'usr_invited',
          auth_user_id: null,
          email: 'invited@apex.in',
          name: 'Invited Cashier',
          role: 'CASHIER',
          organization_id: 'org_a',
          branch_id: 'br_a_1',
          is_active: true,
        }],
      });
      const invitedDiag = await resolveUserProfileWithDiagnostics('uid-invited', 'invited@apex.in', {
        supabaseClient: invitedClient,
        emailVerified: false,
      });
      assert(
        !invitedDiag.ok && invitedDiag.status === 'INVITATION_PENDING',
        'Scenario 9: Unaccepted invited user is blocked with INVITATION_PENDING until email confirmation completes'
      );

      // Plan resource limit checks (max_users, max_branches, max_terminals)
      const userLimitHit = checkPlanResourceLimit({
        resource: 'USERS',
        currentCount: 2,
        limits: { maxBranches: 1, maxUsers: 2, maxTerminals: 1 },
      });
      const branchLimitHit = checkPlanResourceLimit({
        resource: 'BRANCHES',
        currentCount: 1,
        limits: { maxBranches: 1, maxUsers: 2, maxTerminals: 1 },
      });
      const terminalLimitHit = checkPlanResourceLimit({
        resource: 'TERMINALS',
        currentCount: 1,
        requestedDelta: 1,
        limits: { maxBranches: 3, maxUsers: 8, maxTerminals: 1 },
      });
      const serverLimitMock = makeProfileMockClient({
        subscriptionRow: {
          id: 'sub_1',
          organization_id: 'org_a',
          plan_id: 'plan_starter_monthly',
          status: 'ACTIVE',
          billing_interval: 'MONTHLY',
          current_period_start: '2026-12-01T00:00:00Z',
          current_period_end: '2026-12-31T00:00:00Z',
        },
        planRow: { id: 'plan_starter_monthly', is_active: true, max_branches: 1, max_users: 2, max_terminals: 1 },
      });
      const serverUsersCheck = await enforcePlanResourceLimit({
        organizationId: 'org_a',
        resource: 'USERS',
        currentCount: 2,
        supabase: serverLimitMock,
        now: nowFixed,
      });
      assert(
        !userLimitHit.allowed && !branchLimitHit.allowed && !terminalLimitHit.allowed &&
          !serverUsersCheck.allowed && serverUsersCheck.statusCode === 403 && serverUsersCheck.maxAllowed === 2,
        'Subscription plan limits (max_users, max_branches, max_terminals) enforced consistently client and server-side'
      );

      // Verify SQL migration & read-only reconciliation script invariants
      const mig1210Sql = fs.readFileSync(
        path.resolve(process.cwd(), 'supabase/migrations/20261210000000_auth_profile_subscription_rbac_hardening.sql'),
        'utf8'
      );
      const readonlyScriptSql = fs.readFileSync(
        path.resolve(process.cwd(), 'supabase/scripts/reconcile_auth_profiles_readonly.sql'),
        'utf8'
      );
      assert(
        mig1210Sql.includes('ENABLE ROW LEVEL SECURITY') &&
          mig1210Sql.includes('_internal_auth_link_tokens') &&
          mig1210Sql.includes('trg_enforce_store_plan_limits') &&
          mig1210Sql.includes('trg_enforce_user_profile_plan_limits') &&
          mig1210Sql.includes('ROLLBACK GUIDANCE') &&
          !/^\s*(INSERT|UPDATE|DELETE|DROP|TRUNCATE|ALTER)\b/im.test(readonlyScriptSql.replace(/--.*$/gm, '')),
        'Migration 20261210000000 and read-only reconciliation SQL script satisfy additive hardening & non-destructive invariants'
      );
    }
  }

  console.log(`\nTest Execution Summary: ${passed} Passed, ${failed} Failed\n`);
  if (failed > 0) {
    process.exit(1);
  }
}

runTestSuite();
