/**
 * Whalecy — Database-Backed Operational & Analytical Report Aggregators
 *
 * Strictly computes report figures from real persisted records:
 * - Excludes soft-deleted documents and failed/rejected sales from confirmed totals
 * - Explicitly distinguishes Draft / Pending / Rejected / Reversed / Posted statuses
 * - Keeps financial statements strictly on POSTED journal entries
 * - Supports organization, branch, date-range, and Daily / Monthly / Financial-Year (Apr–Mar) slicing
 */

import type {
  BankAccount,
  BankTransaction,
  Branch,
  CreditNote,
  Customer,
  CustomerReceipt,
  DebitNote,
  Expense,
  JournalEntry,
  Product,
  Sale,
  StockMovement,
  Supplier,
  SupplierBill,
  SupplierPayment,
} from '../types';
import { splitSalesByConfirmationStatus } from './salesIntegrity';
import { roundToPaise } from './taxCalculations';

export type PeriodGranularity = 'DAILY' | 'MONTHLY' | 'FY';

export interface ReportFilterOptions {
  branchId?: string;
  startDate?: string;
  endDate?: string;
}

function inDateRange(rawDate: string | undefined, startDate?: string, endDate?: string): boolean {
  const d = (rawDate || '').slice(0, 10);
  if (!d) return false;
  if (startDate && d < startDate) return false;
  if (endDate && d > endDate) return false;
  return true;
}

function matchesBranch(itemBranchId: string | undefined, branchId?: string): boolean {
  if (!branchId || branchId === 'ALL') return true;
  return itemBranchId === branchId;
}

export function getIndianFiscalYearLabel(dateStr: string): string {
  const clean = (dateStr || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return 'Unknown FY';
  const year = parseInt(clean.slice(0, 4), 10);
  const month = parseInt(clean.slice(5, 7), 10);
  const fyStart = month >= 4 ? year : year - 1;
  return `FY ${fyStart}-${String(fyStart + 1).slice(-2)}`;
}

export function bucketDateKey(dateStr: string, granularity: PeriodGranularity): string {
  const clean = (dateStr || '').slice(0, 10);
  if (!clean) return 'Unknown';
  if (granularity === 'DAILY') return clean;
  if (granularity === 'MONTHLY') return clean.slice(0, 7);
  return getIndianFiscalYearLabel(clean);
}

export interface SalesRegisterSummary {
  rows: Sale[];
  activeCount: number;
  failedCount: number;
  refundedCount: number;
  grossTotal: number;
  taxableTotal: number;
  taxTotal: number;
  refundedTotal: number;
  collectedTotal: number;
  outstandingTotal: number;
}

export function buildSalesRegisterReport(
  sales: Sale[],
  opts: ReportFilterOptions
): SalesRegisterSummary {
  const scoped = sales.filter(
    (s) =>
      !s.deletedAt &&
      matchesBranch(s.branchId, opts.branchId) &&
      inDateRange(s.date || s.createdAt, opts.startDate, opts.endDate)
  );
  const split = splitSalesByConfirmationStatus(scoped);
  const validRows = scoped.filter(
    (s) => !split.failedSales.some((f) => f.id === s.id)
  );

  let grossTotal = 0;
  let taxableTotal = 0;
  let taxTotal = 0;
  let refundedTotal = 0;
  let collectedTotal = 0;
  let outstandingTotal = 0;
  let refundedCount = 0;

  for (const s of validRows) {
    const gt = Number(s.grandTotal || 0);
    const tx = Number(s.cgstTotal || 0) + Number(s.sgstTotal || 0) + Number(s.igstTotal || 0);
    const paid = (s.payments || [])
      .filter((p) => p.method !== 'CREDIT')
      .reduce((acc, p) => acc + Number(p.amount || 0), 0);

    if (s.paymentStatus === 'REFUNDED') {
      refundedCount += 1;
      refundedTotal += gt;
    } else {
      grossTotal += gt;
      taxableTotal += Number(s.taxableTotal || 0);
      taxTotal += tx;
      collectedTotal += Math.min(gt, paid);
      outstandingTotal += Math.max(0, gt - paid);
    }
  }

  return {
    rows: validRows.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')),
    activeCount: validRows.length - refundedCount,
    failedCount: split.failedSales.length,
    refundedCount,
    grossTotal: roundToPaise(grossTotal),
    taxableTotal: roundToPaise(taxableTotal),
    taxTotal: roundToPaise(taxTotal),
    refundedTotal: roundToPaise(refundedTotal),
    collectedTotal: roundToPaise(collectedTotal),
    outstandingTotal: roundToPaise(outstandingTotal),
  };
}

export interface PurchasesRegisterSummary {
  bills: SupplierBill[];
  expenses: Expense[];
  totalBills: number;
  totalGstInput: number;
  totalPaid: number;
  totalOutstanding: number;
  totalExpenses: number;
}

export function buildPurchasesRegisterReport(
  bills: SupplierBill[],
  expenses: Expense[],
  opts: ReportFilterOptions
): PurchasesRegisterSummary {
  const filteredBills = bills.filter(
    (b) =>
      matchesBranch(b.branchId, opts.branchId) &&
      inDateRange(b.billDate || b.createdAt, opts.startDate, opts.endDate)
  );
  const filteredExpenses = expenses.filter(
    (e) =>
      matchesBranch(e.branchId, opts.branchId) &&
      inDateRange(e.date, opts.startDate, opts.endDate)
  );

  return {
    bills: filteredBills,
    expenses: filteredExpenses,
    totalBills: roundToPaise(filteredBills.reduce((s, b) => s + Number(b.totalAmount || 0), 0)),
    totalGstInput: roundToPaise(
      filteredBills.reduce((s, b) => s + Number(b.gstTotal || 0), 0) +
        filteredExpenses
          .filter((e) => e.isGstInputEligible)
          .reduce((s, e) => s + Number(e.gstPaid || 0), 0)
    ),
    totalPaid: roundToPaise(filteredBills.reduce((s, b) => s + Number(b.paidAmount || 0), 0)),
    totalOutstanding: roundToPaise(
      filteredBills.reduce((s, b) => s + Number(b.outstandingAmount || 0), 0)
    ),
    totalExpenses: roundToPaise(filteredExpenses.reduce((s, e) => s + Number(e.amount || 0), 0)),
  };
}

export interface ReturnsReportSummary<T> {
  rows: T[];
  totalCount: number;
  taxableTotal: number;
  taxTotal: number;
  grandTotal: number;
  draftOrPendingCount: number;
}

export function buildSalesReturnsReport(
  creditNotes: CreditNote[],
  opts: ReportFilterOptions
): ReturnsReportSummary<CreditNote> {
  const rows = creditNotes.filter(
    (cn) =>
      matchesBranch(cn.branchId, opts.branchId) &&
      inDateRange(cn.issueDate || cn.date || cn.createdAt, opts.startDate, opts.endDate)
  );
  let taxableTotal = 0;
  let taxTotal = 0;
  let grandTotal = 0;
  let draftOrPendingCount = 0;

  for (const cn of rows) {
    const status = String(cn.status || '').toUpperCase();
    if (status === 'DRAFT' || status === 'PENDING' || status === 'PENDING_APPROVAL') {
      draftOrPendingCount += 1;
    }
    if (status === 'CANCELLED' || status === 'VOID' || status === 'REJECTED') continue;
    taxableTotal += Number(cn.taxableTotal || 0);
    taxTotal +=
      Number(cn.totalTax ?? (Number(cn.cgstTotal || 0) + Number(cn.sgstTotal || 0) + Number(cn.igstTotal || 0)));
    grandTotal += Number(cn.totalCreditAmount ?? cn.creditAmount ?? 0);
  }

  return {
    rows,
    totalCount: rows.length,
    taxableTotal: roundToPaise(taxableTotal),
    taxTotal: roundToPaise(taxTotal),
    grandTotal: roundToPaise(grandTotal),
    draftOrPendingCount,
  };
}

export function buildPurchaseReturnsReport(
  debitNotes: DebitNote[],
  opts: ReportFilterOptions
): ReturnsReportSummary<DebitNote> {
  const rows = debitNotes.filter(
    (dn) =>
      matchesBranch(dn.branchId, opts.branchId) &&
      inDateRange(dn.issueDate || dn.createdAt, opts.startDate, opts.endDate)
  );
  let taxableTotal = 0;
  let taxTotal = 0;
  let grandTotal = 0;
  let draftOrPendingCount = 0;

  for (const dn of rows) {
    const status = String(dn.status || '').toUpperCase();
    if (status === 'DRAFT' || status === 'PENDING' || status === 'PENDING_APPROVAL') {
      draftOrPendingCount += 1;
    }
    if (status === 'CANCELLED' || status === 'REJECTED') continue;
    taxableTotal += Number(dn.taxableTotal || 0);
    taxTotal +=
      Number(dn.cgstTotal || 0) + Number(dn.sgstTotal || 0) + Number(dn.igstTotal || 0);
    grandTotal += Number(dn.totalAmount || 0);
  }

  return {
    rows,
    totalCount: rows.length,
    taxableTotal: roundToPaise(taxableTotal),
    taxTotal: roundToPaise(taxTotal),
    grandTotal: roundToPaise(grandTotal),
    draftOrPendingCount,
  };
}

export interface CashBankCollectionsReport {
  accounts: BankAccount[];
  receipts: CustomerReceipt[];
  supplierPayments: SupplierPayment[];
  bankTransactions: BankTransaction[];
  totalCashBalance: number;
  totalBankBalance: number;
  totalCollections: number;
  totalSupplierPayouts: number;
  reversedReceiptsCount: number;
  reversedPaymentsCount: number;
}

export function buildCashBankCollectionsReport(
  accounts: BankAccount[],
  bankTransactions: BankTransaction[],
  receipts: CustomerReceipt[],
  supplierPayments: SupplierPayment[],
  opts: ReportFilterOptions
): CashBankCollectionsReport {
  const scopedAccounts = accounts.filter(
    (a) => a.isActive !== false && matchesBranch(a.branchId, opts.branchId)
  );
  const scopedReceipts = receipts.filter(
    (r) =>
      matchesBranch(r.branchId, opts.branchId) &&
      inDateRange(r.receiptDate || r.createdAt, opts.startDate, opts.endDate)
  );
  const scopedPayments = supplierPayments.filter(
    (p) =>
      matchesBranch(p.branchId, opts.branchId) &&
      inDateRange(p.paymentDate || p.createdAt, opts.startDate, opts.endDate)
  );
  const scopedBankTxns = bankTransactions.filter(
    (t) =>
      matchesBranch(t.branchId, opts.branchId) &&
      inDateRange(t.transactionDate || t.createdAt, opts.startDate, opts.endDate)
  );

  const totalCashBalance = scopedAccounts
    .filter((a) => a.accountType === 'CASH')
    .reduce((s, a) => s + Number(a.currentBalance || 0), 0);
  const totalBankBalance = scopedAccounts
    .filter((a) => a.accountType !== 'CASH')
    .reduce((s, a) => s + Number(a.currentBalance || 0), 0);

  const validReceipts = scopedReceipts.filter((r) => r.status !== 'REVERSED');
  const validPayments = scopedPayments.filter((p) => p.status !== 'REVERSED');

  return {
    accounts: scopedAccounts,
    receipts: scopedReceipts,
    supplierPayments: scopedPayments,
    bankTransactions: scopedBankTxns,
    totalCashBalance: roundToPaise(totalCashBalance),
    totalBankBalance: roundToPaise(totalBankBalance),
    totalCollections: roundToPaise(validReceipts.reduce((s, r) => s + Number(r.amount || 0), 0)),
    totalSupplierPayouts: roundToPaise(validPayments.reduce((s, p) => s + Number(p.amount || 0), 0)),
    reversedReceiptsCount: scopedReceipts.length - validReceipts.length,
    reversedPaymentsCount: scopedPayments.length - validPayments.length,
  };
}

export interface InventoryReportSummary {
  products: Product[];
  movements: StockMovement[];
  totalSkus: number;
  lowStockCount: number;
  totalUnits: number;
  stockValueAtCost: number;
  stockValueAtRetail: number;
}

export function buildInventoryReport(
  products: Product[],
  movements: StockMovement[],
  opts: ReportFilterOptions
): InventoryReportSummary {
  const activeProducts = products.filter((p) => p.isActive !== false && p.itemType !== 'SERVICE');
  const filteredMovements = movements.filter(
    (m) =>
      matchesBranch(m.branchId, opts.branchId) &&
      inDateRange(m.timestamp, opts.startDate, opts.endDate)
  );

  let totalUnits = 0;
  let stockValueAtCost = 0;
  let stockValueAtRetail = 0;
  let lowStockCount = 0;

  for (const p of activeProducts) {
    const qty = Number(p.currentStock || 0);
    totalUnits += qty;
    stockValueAtCost += qty * Number(p.costPrice || 0);
    stockValueAtRetail += qty * Number(p.sellingPrice || 0);
    if (qty <= Number(p.minStockAlert || 0)) {
      lowStockCount += 1;
    }
  }

  return {
    products: activeProducts,
    movements: filteredMovements,
    totalSkus: activeProducts.length,
    lowStockCount,
    totalUnits: roundToPaise(totalUnits),
    stockValueAtCost: roundToPaise(stockValueAtCost),
    stockValueAtRetail: roundToPaise(stockValueAtRetail),
  };
}

export interface JournalReportSummary {
  entries: JournalEntry[];
  postedCount: number;
  draftCount: number;
  pendingCount: number;
  reversedCount: number;
  postedDebitTotal: number;
  postedCreditTotal: number;
  isPostedBalanced: boolean;
}

export function buildJournalStatusReport(
  entries: JournalEntry[],
  opts: ReportFilterOptions
): JournalReportSummary {
  const filtered = entries.filter(
    (j) =>
      matchesBranch(j.branchId, opts.branchId) &&
      inDateRange(j.entryDate || j.createdAt, opts.startDate, opts.endDate)
  );

  let postedCount = 0;
  let draftCount = 0;
  let pendingCount = 0;
  let reversedCount = 0;
  let postedDebitTotal = 0;
  let postedCreditTotal = 0;

  for (const j of filtered) {
    const st = String(j.status || '').toUpperCase();
    if (st === 'POSTED') {
      postedCount += 1;
      postedDebitTotal += Number(j.totalDebit || 0);
      postedCreditTotal += Number(j.totalCredit || 0);
    } else if (st === 'DRAFT') {
      draftCount += 1;
    } else if (st === 'REVERSED') {
      reversedCount += 1;
    } else {
      pendingCount += 1;
    }
  }

  const rDeb = roundToPaise(postedDebitTotal);
  const rCred = roundToPaise(postedCreditTotal);
  return {
    entries: filtered,
    postedCount,
    draftCount,
    pendingCount,
    reversedCount,
    postedDebitTotal: rDeb,
    postedCreditTotal: rCred,
    isPostedBalanced: Math.abs(rDeb - rCred) < 0.01,
  };
}

export interface BranchSummaryRow {
  branchId: string;
  branchName: string;
  salesCount: number;
  salesTotal: number;
  purchasesTotal: number;
  expensesTotal: number;
  collectionsTotal: number;
  netOperatingPosition: number;
}

export function buildBranchSummaryReport(
  branches: Branch[],
  sales: Sale[],
  bills: SupplierBill[],
  expenses: Expense[],
  receipts: CustomerReceipt[],
  opts: Pick<ReportFilterOptions, 'startDate' | 'endDate'>
): BranchSummaryRow[] {
  const split = splitSalesByConfirmationStatus(sales);
  const validSales = sales.filter(
    (s) =>
      !s.deletedAt &&
      s.paymentStatus !== 'REFUNDED' &&
      !split.failedSales.some((f) => f.id === s.id) &&
      inDateRange(s.date || s.createdAt, opts.startDate, opts.endDate)
  );

  return branches.map((branch) => {
    const bSales = validSales.filter((s) => s.branchId === branch.id);
    const bBills = bills.filter(
      (b) => b.branchId === branch.id && inDateRange(b.billDate || b.createdAt, opts.startDate, opts.endDate)
    );
    const bExpenses = expenses.filter(
      (e) => e.branchId === branch.id && inDateRange(e.date, opts.startDate, opts.endDate)
    );
    const bReceipts = receipts.filter(
      (r) =>
        r.branchId === branch.id &&
        r.status !== 'REVERSED' &&
        inDateRange(r.receiptDate || r.createdAt, opts.startDate, opts.endDate)
    );

    const salesTotal = roundToPaise(bSales.reduce((s, x) => s + Number(x.grandTotal || 0), 0));
    const purchasesTotal = roundToPaise(bBills.reduce((s, x) => s + Number(x.totalAmount || 0), 0));
    const expensesTotal = roundToPaise(bExpenses.reduce((s, x) => s + Number(x.amount || 0), 0));
    const collectionsTotal = roundToPaise(bReceipts.reduce((s, x) => s + Number(x.amount || 0), 0));

    return {
      branchId: branch.id,
      branchName: branch.name,
      salesCount: bSales.length,
      salesTotal,
      purchasesTotal,
      expensesTotal,
      collectionsTotal,
      netOperatingPosition: roundToPaise(salesTotal - purchasesTotal - expensesTotal),
    };
  });
}

export interface PeriodSummaryRow {
  periodKey: string;
  salesCount: number;
  salesTotal: number;
  salesTaxTotal: number;
  purchasesTotal: number;
  expensesTotal: number;
  returnsTotal: number;
  netSales: number;
}

export function buildPeriodSummaryReport(
  sales: Sale[],
  bills: SupplierBill[],
  expenses: Expense[],
  creditNotes: CreditNote[],
  granularity: PeriodGranularity,
  opts: ReportFilterOptions
): PeriodSummaryRow[] {
  const map = new Map<string, PeriodSummaryRow>();
  const ensure = (key: string): PeriodSummaryRow => {
    let row = map.get(key);
    if (!row) {
      row = {
        periodKey: key,
        salesCount: 0,
        salesTotal: 0,
        salesTaxTotal: 0,
        purchasesTotal: 0,
        expensesTotal: 0,
        returnsTotal: 0,
        netSales: 0,
      };
      map.set(key, row);
    }
    return row;
  };

  const split = splitSalesByConfirmationStatus(sales);
  const failedIds = new Set(split.failedSales.map((f) => f.id));

  for (const s of sales) {
    if (s.deletedAt || failedIds.has(s.id) || s.paymentStatus === 'REFUNDED') continue;
    if (!matchesBranch(s.branchId, opts.branchId)) continue;
    const d = s.date || s.createdAt;
    if (!inDateRange(d, opts.startDate, opts.endDate)) continue;
    const row = ensure(bucketDateKey(d, granularity));
    row.salesCount += 1;
    row.salesTotal += Number(s.grandTotal || 0);
    row.salesTaxTotal += Number(s.cgstTotal || 0) + Number(s.sgstTotal || 0) + Number(s.igstTotal || 0);
  }

  for (const b of bills) {
    if (!matchesBranch(b.branchId, opts.branchId)) continue;
    const d = b.billDate || b.createdAt;
    if (!inDateRange(d, opts.startDate, opts.endDate)) continue;
    ensure(bucketDateKey(d, granularity)).purchasesTotal += Number(b.totalAmount || 0);
  }

  for (const e of expenses) {
    if (!matchesBranch(e.branchId, opts.branchId)) continue;
    if (!inDateRange(e.date, opts.startDate, opts.endDate)) continue;
    ensure(bucketDateKey(e.date, granularity)).expensesTotal += Number(e.amount || 0);
  }

  for (const cn of creditNotes) {
    const st = String(cn.status || '').toUpperCase();
    if (st === 'CANCELLED' || st === 'VOID' || st === 'REJECTED') continue;
    if (!matchesBranch(cn.branchId, opts.branchId)) continue;
    const d = cn.issueDate || cn.date || cn.createdAt;
    if (!inDateRange(d, opts.startDate, opts.endDate)) continue;
    ensure(bucketDateKey(d, granularity)).returnsTotal += Number(cn.totalCreditAmount ?? cn.creditAmount ?? 0);
  }

  return Array.from(map.values())
    .map((r) => ({
      ...r,
      salesTotal: roundToPaise(r.salesTotal),
      salesTaxTotal: roundToPaise(r.salesTaxTotal),
      purchasesTotal: roundToPaise(r.purchasesTotal),
      expensesTotal: roundToPaise(r.expensesTotal),
      returnsTotal: roundToPaise(r.returnsTotal),
      netSales: roundToPaise(r.salesTotal - r.returnsTotal),
    }))
    .sort((a, b) => b.periodKey.localeCompare(a.periodKey));
}

export interface SupplierOutstandingRow {
  supplierId: string;
  supplierName: string;
  gstin?: string;
  billCount: number;
  billedTotal: number;
  paidTotal: number;
  outstandingBalance: number;
}

export function buildSupplierOutstandingRows(
  suppliers: Supplier[],
  bills: SupplierBill[],
  opts: ReportFilterOptions
): SupplierOutstandingRow[] {
  return suppliers.map((sup) => {
    const sBills = bills.filter(
      (b) =>
        b.supplierId === sup.id &&
        matchesBranch(b.branchId, opts.branchId) &&
        inDateRange(b.billDate || b.createdAt, opts.startDate, opts.endDate)
    );
    const billedTotal = roundToPaise(sBills.reduce((s, b) => s + Number(b.totalAmount || 0), 0));
    const paidTotal = roundToPaise(sBills.reduce((s, b) => s + Number(b.paidAmount || 0), 0));
    return {
      supplierId: sup.id,
      supplierName: sup.name,
      gstin: sup.gstin,
      billCount: sBills.length,
      billedTotal,
      paidTotal,
      outstandingBalance: roundToPaise(Number(sup.currentPayableBalance || 0)),
    };
  });
}

export interface CustomerOutstandingRow {
  customerId: string;
  customerName: string;
  phone: string;
  gstin?: string;
  invoiceCount: number;
  creditLimit: number;
  outstandingBalance: number;
}

export function buildCustomerOutstandingRows(
  customers: Customer[],
  sales: Sale[],
  opts: ReportFilterOptions
): CustomerOutstandingRow[] {
  return customers.map((c) => {
    const cSales = sales.filter(
      (s) =>
        !s.deletedAt &&
        s.customerId === c.id &&
        matchesBranch(s.branchId, opts.branchId) &&
        inDateRange(s.date || s.createdAt, opts.startDate, opts.endDate)
    );
    return {
      customerId: c.id,
      customerName: c.name,
      phone: c.phone,
      gstin: c.gstin,
      invoiceCount: cSales.length,
      creditLimit: Number(c.creditLimit || 0),
      outstandingBalance: roundToPaise(Number(c.currentReceivableBalance || 0)),
    };
  });
}
