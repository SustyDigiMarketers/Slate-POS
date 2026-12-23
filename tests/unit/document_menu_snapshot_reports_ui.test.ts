/**
 * Whalecy — Unit Tests for:
 * 1. Top-bar cleanup & enlarged Whalecy branding / header dimensions
 * 2. WhatsApp-style single active section navigation confirmation guard
 * 3. Shared Quote & Invoice DocumentRowMenu + Soft-delete guards & audit trail
 * 4. Structured document snapshots & historical org identity/logo preservation
 * 5. Operational, Returns, Cash/Bank, Inventory, Journal, Branch & Period Reports
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { evaluateSectionSwitch } from '../../src/lib/sectionNavigationGuard';
import {
  buildQuotationDocumentSnapshot,
  buildSaleDocumentSnapshot,
  evaluateInvoiceDeleteGuard,
  evaluateQuotationDeleteGuard,
  resolveOrganizationForDocument,
} from '../../src/lib/documentSnapshot';
import {
  buildBranchSummaryReport,
  buildCashBankCollectionsReport,
  buildInventoryReport,
  buildJournalStatusReport,
  buildPeriodSummaryReport,
  buildPurchaseReturnsReport,
  buildPurchasesRegisterReport,
  buildSalesRegisterReport,
  buildSalesReturnsReport,
  getIndianFiscalYearLabel,
} from '../../src/lib/reportAnalytics';
import type {
  BankAccount,
  Branch,
  CreditNote,
  CustomerReceipt,
  DebitNote,
  Expense,
  JournalEntry,
  Organization,
  Product,
  Quotation,
  Sale,
  StockMovement,
  SupplierBill,
  SupplierPayment,
} from '../../src/types';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

console.log('Running Document Menu, Snapshot, Reports & Top-Bar UI Unit Tests...');

// 1. Top-Bar Cleanup & Branding Size
test('DesktopTitleBar removes org name, subtitle, visible user name/role, and enlarges header & logo', () => {
  const src = fs.readFileSync('src/components/layout/DesktopTitleBar.tsx', 'utf8');
  assert.ok(!src.includes('Finance &amp; Business Management'), 'Subtitle must be removed from top bar');
  assert.ok(!src.includes('Finance & Business Management'), 'Plain subtitle must be removed from top bar');
  assert.ok(!src.includes('{currentOrg.name'), 'Org name must be removed from top bar');
  assert.ok(!src.includes('{activeUser.name}\n'), 'Visible user name span must be removed from top bar');
  assert.ok(!src.includes('{activeUser.role}'), 'Visible user role must be removed from top bar');
  assert.ok(src.includes('md:h-[72px]'), 'Tablet/desktop top-bar height must be increased to 72px');
  assert.ok(src.includes('md:w-11 md:h-11') || src.includes('w-11 h-11'), 'Logo must be enlarged on tablet/desktop');
  assert.ok(src.includes('text-2xl'), 'Whalecy brand name must be enlarged on tablet/desktop');
  assert.ok(src.includes('aria-label="Account & Profile"'), 'Profile button must use neutral label');
});

// 2. Unified Quote & Invoice Menu Reuse
test('QuotesPage and SalesInvoiceList both reuse DocumentRowMenu and expose Delete action', () => {
  const quotesSrc = fs.readFileSync('src/components/quotes/QuotesPage.tsx', 'utf8');
  const salesSrc = fs.readFileSync('src/components/sales/SalesInvoiceList.tsx', 'utf8');
  assert.ok(quotesSrc.includes('<DocumentRowMenu'), 'QuotesPage must reuse DocumentRowMenu');
  assert.ok(salesSrc.includes('<DocumentRowMenu'), 'SalesInvoiceList must reuse DocumentRowMenu');
  assert.ok(quotesSrc.includes("id: 'delete'"), 'QuotesPage menu must include Delete');
  assert.ok(salesSrc.includes("id: 'delete'"), 'SalesInvoiceList menu must include Delete');
  assert.ok(quotesSrc.includes('fetchAuthoritativeQuotationById'), 'QuotesPage PDF download must hydrate authoritative DB quote');
  assert.ok(salesSrc.includes('fetchAuthoritativeSaleById'), 'SalesInvoiceList PDF download must hydrate authoritative DB sale');
});

// 3. WhatsApp-Style Single Active Section Guard
test('evaluateSectionSwitch prompts confirmation only when changing active section', () => {
  const same = evaluateSectionSwitch('DASHBOARD', 'DASHBOARD');
  assert.equal(same.requiresConfirmation, false);

  const locked = evaluateSectionSwitch('DASHBOARD', 'SALES', { subscriptionBlocked: true });
  assert.equal(locked.requiresConfirmation, false);

  const changed = evaluateSectionSwitch('DASHBOARD', 'SALES');
  assert.equal(changed.requiresConfirmation, true);
  assert.equal(changed.currentTitle, 'Home');
  assert.equal(changed.targetTitle, 'Invoice');
  assert.ok(changed.message.includes('Close "Home" and open "Invoice"'));
});

// 4. Structured Document Snapshots & Historical Identity Preservation
const orgV1: Organization = {
  id: 'org_1',
  name: 'Original Legal Name Pvt Ltd',
  tradeName: 'Original Store',
  gstin: '29ABCDE1234F1Z5',
  pan: 'ABCDE1234F',
  state: 'Karnataka',
  stateCode: '29',
  address: '100 Old MG Road',
  phone: '9000000001',
  email: 'old@example.com',
  currency: 'INR',
  logoUrl: 'https://cdn.example.com/logo-v1.png',
};

const orgV2: Organization = {
  ...orgV1,
  name: 'Renamed Legal Name Pvt Ltd',
  address: '999 New Outer Ring Road',
  logoUrl: 'https://cdn.example.com/logo-v2.png',
};

const sampleSale: Sale = {
  id: 'sale_draft_1',
  receiptNumber: 'BLR-2026-00001',
  invoiceNumber: 'INV-26-0001',
  organizationId: 'org_1',
  branchId: 'br_1',
  branchName: 'Main Branch',
  cashierId: 'u_1',
  cashierName: 'Alice',
  customerName: 'Acme Corp',
  items: [],
  subtotal: 1000,
  discountTotal: 0,
  taxableTotal: 1000,
  cgstTotal: 90,
  sgstTotal: 90,
  igstTotal: 0,
  roundOff: 0,
  grandTotal: 1180,
  paymentStatus: 'PARTIALLY_PAID',
  dueDate: '2026-05-15',
  date: '2026-05-01',
  payments: [],
  isOfflineCreated: true,
  syncStatus: 'PENDING',
  createdAt: '2026-05-01T10:00:00Z',
};

test('Document snapshots capture structured org/customer/item/total data and preserve issued identity after org edits', () => {
  const saleSnap = buildSaleDocumentSnapshot(sampleSale, orgV1, { id: 'br_1', name: 'Main Branch' }, null);
  assert.equal(saleSnap.organization.name, 'Original Legal Name Pvt Ltd');
  assert.equal(saleSnap.organization.logoUrl, 'https://cdn.example.com/logo-v1.png');

  const resolvedAfterOrgRename = resolveOrganizationForDocument(saleSnap, orgV2);
  assert.equal(resolvedAfterOrgRename.name, 'Original Legal Name Pvt Ltd');
  assert.equal(resolvedAfterOrgRename.address, '100 Old MG Road');
  assert.equal(resolvedAfterOrgRename.logoUrl, 'https://cdn.example.com/logo-v1.png');

  const quote: Quotation = {
    id: 'qt_1',
    organizationId: 'org_1',
    branchId: 'br_1',
    quoteNumber: 'QT-000001',
    quoteType: 'ONE_TIME',
    customerId: 'c_1',
    customerName: 'Beta Customer',
    date: '2026-05-01',
    expiryDate: '2026-05-31',
    items: [],
    subtotal: 500,
    discountTotal: 0,
    adjustment: 0,
    taxableTotal: 500,
    cgstTotal: 45,
    sgstTotal: 45,
    igstTotal: 0,
    roundOff: 0,
    grandTotal: 590,
    status: 'DRAFT',
    emailRecipients: [],
    activities: [],
    linkedInvoiceId: 'sale_conv_1',
    linkedInvoiceNumber: 'INV-26-0099',
    createdAt: '2026-05-01T10:00:00Z',
    updatedAt: '2026-05-01T10:00:00Z',
  };
  const quoteSnap = buildQuotationDocumentSnapshot(quote, orgV1);
  assert.equal(quoteSnap.documentType, 'QUOTATION');
  assert.equal(quoteSnap.organization.gstin, '29ABCDE1234F1Z5');
});

// 5. Soft-Delete Guards
test('Invoice delete guard allows unposted draft for ORG_ADMIN and blocks posted/paid/credit-noted/cashier deletes', () => {
  const admin = { role: 'ORG_ADMIN' as const, organizationId: 'org_1' };
  const cashier = { role: 'CASHIER' as const, organizationId: 'org_1' };
  const otherOrgAdmin = { role: 'ORG_ADMIN' as const, organizationId: 'org_2' };

  assert.equal(evaluateInvoiceDeleteGuard(sampleSale, { activeUser: admin }).canSoftDelete, true);
  assert.equal(evaluateInvoiceDeleteGuard(sampleSale, { activeUser: cashier }).canSoftDelete, false);
  assert.equal(evaluateInvoiceDeleteGuard(sampleSale, { activeUser: otherOrgAdmin }).canSoftDelete, false);

  const postedSale: Sale = { ...sampleSale, glPosted: true, journalEntryId: 'je_1' };
  const postedGuard = evaluateInvoiceDeleteGuard(postedSale, { activeUser: admin });
  assert.equal(postedGuard.canSoftDelete, false);
  assert.equal(postedGuard.recommendedWorkflow, 'CANCEL_OR_CREDIT_NOTE');

  const paidSale: Sale = {
    ...sampleSale,
    payments: [{ id: 'p_1', saleId: 'sale_draft_1', method: 'UPI', amount: 1180, utrOrRef: 'UTR1', gatewayStatus: 'VERIFIED', timestamp: '2026-05-01T10:05:00Z' }],
  };
  assert.equal(evaluateInvoiceDeleteGuard(paidSale, { activeUser: admin }).canSoftDelete, false);

  const creditNotedSale: Sale = { ...sampleSale };
  const cn: CreditNote = {
    id: 'cn_1',
    creditNoteNumber: 'CN-1',
    organizationId: 'org_1',
    branchId: 'br_1',
    customerId: 'c_1',
    customerName: 'Acme',
    invoiceId: 'sale_draft_1',
    status: 'ISSUED',
    reason: 'Return',
    items: [],
    subtotal: 100,
    taxableTotal: 100,
    totalCreditAmount: 118,
    createdBy: 'u_1',
    createdAt: '2026-05-02T10:00:00Z',
  };
  assert.equal(evaluateInvoiceDeleteGuard(creditNotedSale, { activeUser: admin, creditNotes: [cn] }).canSoftDelete, false);

  const quoteGuardAdmin = evaluateQuotationDeleteGuard(
    {
      id: 'qt_1',
      organizationId: 'org_1',
      quoteNumber: 'QT-1',
      quoteType: 'ONE_TIME',
      customerId: 'c_1',
      customerName: 'Beta',
      date: '2026-05-01',
      expiryDate: '2026-05-31',
      items: [],
      subtotal: 100,
      discountTotal: 0,
      adjustment: 0,
      taxableTotal: 100,
      cgstTotal: 0,
      sgstTotal: 0,
      igstTotal: 0,
      roundOff: 0,
      grandTotal: 100,
      status: 'INVOICED',
      emailRecipients: [],
      activities: [],
      linkedInvoiceId: 'sale_99',
      createdAt: '2026-05-01T00:00:00Z',
      updatedAt: '2026-05-01T00:00:00Z',
    },
    { activeUser: admin }
  );
  assert.equal(quoteGuardAdmin.canSoftDelete, true);
  assert.equal(evaluateQuotationDeleteGuard({ ...({ organizationId: 'org_2' } as Quotation) }, { activeUser: admin }).canSoftDelete, false);
});

// 6. Reports Analytics Verification
test('Report analytics exclude deleted/failed sales, reversed receipts, and unposted journals from financial totals', () => {
  const sales: Sale[] = [
    sampleSale,
    { ...sampleSale, id: 'sale_deleted', deletedAt: '2026-05-02T00:00:00Z', grandTotal: 9999 },
    { ...sampleSale, id: 'sale_failed', syncStatus: 'FAILED', grandTotal: 8888 },
    { ...sampleSale, id: 'sale_refunded', paymentStatus: 'REFUNDED', grandTotal: 500 },
  ];
  const salesRep = buildSalesRegisterReport(sales, { branchId: 'br_1', startDate: '2026-04-01', endDate: '2026-06-30' });
  assert.equal(salesRep.activeCount, 1);
  assert.equal(salesRep.failedCount, 1);
  assert.equal(salesRep.refundedCount, 1);
  assert.equal(salesRep.grossTotal, 1180);
  assert.equal(salesRep.refundedTotal, 500);

  const bills: SupplierBill[] = [
    {
      id: 'b_1',
      billNumber: 'BILL-1',
      supplierInvoiceNumber: 'S-1',
      organizationId: 'org_1',
      branchId: 'br_1',
      supplierId: 'sup_1',
      supplierName: 'Vendor A',
      billDate: '2026-05-03',
      dueDate: '2026-05-18',
      subtotal: 400,
      taxableTotal: 400,
      gstTotal: 72,
      discountTotal: 0,
      additionalCharges: 0,
      totalAmount: 472,
      paidAmount: 200,
      outstandingAmount: 272,
      status: 'PARTIALLY_PAID',
      createdAt: '2026-05-03T00:00:00Z',
    },
  ];
  const expenses: Expense[] = [
    {
      id: 'e_1',
      organizationId: 'org_1',
      branchId: 'br_1',
      category: 'Rent',
      vendor: 'Landlord',
      date: '2026-05-05',
      amount: 1000,
      gstPaid: 180,
      isGstInputEligible: true,
      paymentMode: 'NEFT/RTGS',
    },
  ];
  const purRep = buildPurchasesRegisterReport(bills, expenses, { branchId: 'br_1', startDate: '2026-04-01', endDate: '2026-06-30' });
  assert.equal(purRep.totalBills, 472);
  assert.equal(purRep.totalGstInput, 252);

  const cns: CreditNote[] = [
    {
      id: 'cn_ok',
      creditNoteNumber: 'CN-1',
      organizationId: 'org_1',
      branchId: 'br_1',
      customerId: 'c_1',
      customerName: 'Acme',
      status: 'ISSUED',
      issueDate: '2026-05-10',
      reason: 'Damaged',
      items: [],
      subtotal: 100,
      taxableTotal: 100,
      totalCreditAmount: 118,
      createdBy: 'u_1',
      createdAt: '2026-05-10T00:00:00Z',
    },
    {
      id: 'cn_draft',
      creditNoteNumber: 'CN-2',
      organizationId: 'org_1',
      branchId: 'br_1',
      customerId: 'c_1',
      customerName: 'Acme',
      status: 'DRAFT',
      issueDate: '2026-05-11',
      reason: 'Pending',
      items: [],
      subtotal: 50,
      taxableTotal: 50,
      totalCreditAmount: 59,
      createdBy: 'u_1',
      createdAt: '2026-05-11T00:00:00Z',
    },
  ];
  const srRep = buildSalesReturnsReport(cns, { branchId: 'br_1', startDate: '2026-04-01', endDate: '2026-06-30' });
  assert.equal(srRep.draftOrPendingCount, 1);
  assert.equal(srRep.grandTotal, 177);

  const dns: DebitNote[] = [
    {
      id: 'dn_1',
      debitNoteNumber: 'DN-1',
      organizationId: 'org_1',
      branchId: 'br_1',
      supplierId: 'sup_1',
      supplierName: 'Vendor A',
      issueDate: '2026-05-12',
      reason: 'Short receipt',
      status: 'CANCELLED',
      items: [],
      taxableTotal: 200,
      cgstTotal: 18,
      sgstTotal: 18,
      igstTotal: 0,
      totalAmount: 236,
      deductInventory: false,
      createdBy: 'u_1',
      createdAt: '2026-05-12T00:00:00Z',
    },
  ];
  const prRep = buildPurchaseReturnsReport(dns, { branchId: 'br_1', startDate: '2026-04-01', endDate: '2026-06-30' });
  assert.equal(prRep.grandTotal, 0, 'Cancelled debit notes must not inflate return totals');

  const bankAccounts: BankAccount[] = [
    {
      id: 'ba_cash',
      organizationId: 'org_1',
      branchId: 'br_1',
      accountName: 'Store Cash',
      bankName: 'Cash',
      accountNumber: 'CASH',
      ifscCode: '',
      accountType: 'CASH',
      openingBalance: 0,
      currentBalance: 5000,
      createdAt: '2026-04-01T00:00:00Z',
    },
  ];
  const receipts: CustomerReceipt[] = [
    {
      id: 'r_1',
      receiptNumber: 'RCPT-1',
      organizationId: 'org_1',
      branchId: 'br_1',
      customerId: 'c_1',
      customerName: 'Acme',
      amount: 1000,
      allocatedAmount: 1000,
      unallocatedAdvance: 0,
      paymentMethod: 'UPI',
      receiptDate: '2026-05-02',
      allocations: [],
      status: 'COMPLETED',
      createdBy: 'u_1',
      createdAt: '2026-05-02T00:00:00Z',
    },
    {
      id: 'r_rev',
      receiptNumber: 'RCPT-2',
      organizationId: 'org_1',
      branchId: 'br_1',
      customerId: 'c_1',
      customerName: 'Acme',
      amount: 700,
      allocatedAmount: 0,
      unallocatedAdvance: 700,
      paymentMethod: 'UPI',
      receiptDate: '2026-05-03',
      allocations: [],
      status: 'REVERSED',
      createdBy: 'u_1',
      createdAt: '2026-05-03T00:00:00Z',
    },
  ];
  const supPays: SupplierPayment[] = [];
  const cbRep = buildCashBankCollectionsReport(bankAccounts, [], receipts, supPays, {
    branchId: 'br_1',
    startDate: '2026-04-01',
    endDate: '2026-06-30',
  });
  assert.equal(cbRep.totalCashBalance, 5000);
  assert.equal(cbRep.totalCollections, 1000);
  assert.equal(cbRep.reversedReceiptsCount, 1);

  const products: Product[] = [
    {
      id: 'p_1',
      sku: 'SKU-1',
      barcode: '111',
      hsn: '1001',
      name: 'Item 1',
      categoryId: 'cat_1',
      categoryName: 'General',
      unit: 'PCS',
      costPrice: 50,
      sellingPrice: 100,
      gstRate: 18,
      currentStock: 5,
      minStockAlert: 10,
      isActive: true,
      updatedAt: '2026-05-01T00:00:00Z',
    },
  ];
  const movements: StockMovement[] = [];
  const invRep = buildInventoryReport(products, movements, { branchId: 'br_1', startDate: '2026-04-01', endDate: '2026-06-30' });
  assert.equal(invRep.lowStockCount, 1);
  assert.equal(invRep.stockValueAtCost, 250);
  assert.equal(invRep.stockValueAtRetail, 500);

  const journals: JournalEntry[] = [
    {
      id: 'j_posted',
      organizationId: 'org_1',
      branchId: 'br_1',
      journalNumber: 'JV-1',
      entryDate: '2026-05-01',
      narration: 'Sale',
      status: 'POSTED',
      sourceType: 'SALE',
      totalDebit: 1180,
      totalCredit: 1180,
      lines: [],
      createdBy: 'u_1',
      createdAt: '2026-05-01T00:00:00Z',
    },
    {
      id: 'j_draft',
      organizationId: 'org_1',
      branchId: 'br_1',
      journalNumber: 'JV-2',
      entryDate: '2026-05-02',
      narration: 'Draft',
      status: 'DRAFT',
      sourceType: 'MANUAL',
      totalDebit: 9999,
      totalCredit: 9999,
      lines: [],
      createdBy: 'u_1',
      createdAt: '2026-05-02T00:00:00Z',
    },
  ];
  const jRep = buildJournalStatusReport(journals, { branchId: 'br_1', startDate: '2026-04-01', endDate: '2026-06-30' });
  assert.equal(jRep.postedCount, 1);
  assert.equal(jRep.draftCount, 1);
  assert.equal(jRep.postedDebitTotal, 1180);
  assert.equal(jRep.isPostedBalanced, true);

  const branches: Branch[] = [
    { id: 'br_1', organizationId: 'org_1', name: 'Main Branch', code: 'MAIN', city: 'Bengaluru', state: 'Karnataka', address: '', phone: '', isActive: true },
  ];
  const bRows = buildBranchSummaryReport(branches, sales, bills, expenses, receipts, {
    startDate: '2026-04-01',
    endDate: '2026-06-30',
  });
  assert.equal(bRows[0].salesTotal, 1180);
  assert.equal(bRows[0].collectionsTotal, 1000);

  assert.equal(getIndianFiscalYearLabel('2026-03-31'), 'FY 2025-26');
  assert.equal(getIndianFiscalYearLabel('2026-04-01'), 'FY 2026-27');

  const pRows = buildPeriodSummaryReport(sales, bills, expenses, cns, 'FY', {
    branchId: 'br_1',
    startDate: '2026-04-01',
    endDate: '2026-06-30',
  });
  assert.equal(pRows[0].periodKey, 'FY 2026-27');
  assert.equal(pRows[0].salesTotal, 1180);
});

console.log(`\nALL ${passed} Document Menu, Snapshot, Reports & Top-Bar UI Unit Tests PASSED!`);
