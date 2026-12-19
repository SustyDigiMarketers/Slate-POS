/**
 * SLATE POS — Automated Double-Entry Journal Line & General Ledger Builders
 */

import {
  BankTransaction,
  ChartOfAccount,
  CreditNote,
  DebitNote,
  Expense,
  GeneralLedgerEntry,
  JournalEntry,
  JournalEntryLine,
  Sale,
  SupplierBill,
  SupplierPayment,
} from '../../types';
import {
  buildAccountCodeLookup,
  mapExpenseCategoryToAccountCode,
  roundMoney,
  sumMoney,
  SYSTEM_ACCOUNT_CODES,
} from './constants';

function makeLine(
  account: ChartOfAccount,
  debit: number,
  credit: number,
  description: string,
  partyType?: JournalEntryLine['partyType'],
  partyId?: string,
  partyName?: string
): JournalEntryLine {
  return {
    id: `jl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    accountId: account.id,
    accountCode: account.code,
    accountName: account.name,
    accountClass: account.accountClass,
    debit: roundMoney(debit),
    credit: roundMoney(credit),
    description,
    partyType,
    partyId,
    partyName,
  };
}

export function buildSaleJournalLines(sale: Sale, accounts: ChartOfAccount[]): JournalEntryLine[] {
  const byCode = buildAccountCodeLookup(accounts, sale.organizationId);
  const cashAcc = byCode.get(SYSTEM_ACCOUNT_CODES.CASH);
  const bankAcc = byCode.get(SYSTEM_ACCOUNT_CODES.BANK);
  const arAcc = byCode.get(SYSTEM_ACCOUNT_CODES.ACCOUNTS_RECEIVABLE);
  const creditNoteAcc = byCode.get(SYSTEM_ACCOUNT_CODES.CUSTOMER_CREDIT);
  const revAcc = byCode.get(SYSTEM_ACCOUNT_CODES.SALES_REVENUE);
  const cgstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.OUTPUT_CGST);
  const sgstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.OUTPUT_SGST);
  const igstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.OUTPUT_IGST);
  const cogsAcc = byCode.get(SYSTEM_ACCOUNT_CODES.COGS);
  const invAcc = byCode.get(SYSTEM_ACCOUNT_CODES.INVENTORY);

  if (!cashAcc || !bankAcc || !arAcc || !revAcc) return [];

  const lines: JournalEntryLine[] = [];
  let cashPaid = 0;
  let bankPaid = 0;
  let creditNotePaid = 0;
  let explicitChangeReturned = 0;
  for (let i = 0; i < (sale.payments || []).length; i++) {
    const p = sale.payments[i];
    const payMethod = String(p.method || '').toUpperCase();
    if (payMethod === 'CREDIT') continue;
    const amt = Number.isFinite(p.amount) ? p.amount : 0;
    if (amt <= 0) continue;
    if (p.changeReturned && Number.isFinite(p.changeReturned)) {
      explicitChangeReturned += p.changeReturned;
    }
    if (payMethod === 'CASH') cashPaid += amt;
    else if (payMethod === 'CREDIT_NOTE') creditNotePaid += amt;
    else if (payMethod === 'UPI' || payMethod === 'CARD' || payMethod === 'SPLIT') bankPaid += amt;
  }
  cashPaid = roundMoney(cashPaid);
  bankPaid = roundMoney(bankPaid);
  creditNotePaid = roundMoney(creditNotePaid);
  const cashCap = roundMoney(Math.max(0, sale.grandTotal - bankPaid - creditNotePaid));
  const netCash = roundMoney(
    Math.min(cashPaid, Math.max(0, cashPaid - explicitChangeReturned), cashCap)
  );

  const totalCollected = roundMoney(netCash + bankPaid + creditNotePaid);
  const receivablePortion = roundMoney(Math.max(0, sale.grandTotal - totalCollected));

  if (netCash > 0) {
    lines.push(makeLine(cashAcc, netCash, 0, `Cash receipt on ${sale.invoiceNumber}`, 'CUSTOMER', sale.customerId, sale.customerName));
  }
  if (bankPaid > 0) {
    lines.push(makeLine(bankAcc, bankPaid, 0, `UPI/Card receipt on ${sale.invoiceNumber}`, 'CUSTOMER', sale.customerId, sale.customerName));
  }
  if (creditNotePaid > 0) {
    lines.push(
      makeLine(
        creditNoteAcc || arAcc,
        creditNotePaid,
        0,
        `Credit note applied on ${sale.invoiceNumber}`,
        'CUSTOMER',
        sale.customerId,
        sale.customerName
      )
    );
  }
  if (receivablePortion > 0) {
    lines.push(makeLine(arAcc, receivablePortion, 0, `Accounts Receivable on ${sale.invoiceNumber}`, 'CUSTOMER', sale.customerId, sale.customerName));
  }

  const taxSum = roundMoney((sale.cgstTotal || 0) + (sale.sgstTotal || 0) + (sale.igstTotal || 0));
  const revenueCredit = roundMoney(Math.max(0, sale.grandTotal - taxSum));

  if (revenueCredit > 0) {
    lines.push(makeLine(revAcc, 0, revenueCredit, `Sales revenue ${sale.invoiceNumber}`, 'CUSTOMER', sale.customerId, sale.customerName));
  }
  if ((sale.cgstTotal || 0) > 0 && cgstAcc) {
    lines.push(makeLine(cgstAcc, 0, sale.cgstTotal, `Output CGST on ${sale.invoiceNumber}`));
  }
  if ((sale.sgstTotal || 0) > 0 && sgstAcc) {
    lines.push(makeLine(sgstAcc, 0, sale.sgstTotal, `Output SGST on ${sale.invoiceNumber}`));
  }
  if ((sale.igstTotal || 0) > 0 && igstAcc) {
    lines.push(makeLine(igstAcc, 0, sale.igstTotal, `Output IGST on ${sale.invoiceNumber}`));
  }

  const debitTotal = sumMoney(lines.map((l) => l.debit));
  const creditTotal = sumMoney(lines.map((l) => l.credit));
  const diff = roundMoney(debitTotal - creditTotal);
  if (Math.abs(diff) > 0 && Math.abs(diff) <= 1) {
    if (diff > 0) {
      lines.push(makeLine(revAcc, 0, diff, `Rounding adjustment on ${sale.invoiceNumber}`));
    } else {
      lines.push(makeLine(arAcc, Math.abs(diff), 0, `Rounding adjustment on ${sale.invoiceNumber}`));
    }
  }

  let cogsSum = 0;
  for (let i = 0; i < (sale.items || []).length; i++) {
    const item = sale.items[i];
    if (item.product?.itemType !== 'SERVICE' && item.product?.trackInventory !== false) {
      cogsSum += roundMoney((item.product?.costPrice || 0) * (item.quantity || 0));
    }
  }
  const cogsTotal = roundMoney(cogsSum);
  if (cogsTotal > 0 && cogsAcc && invAcc) {
    lines.push(makeLine(cogsAcc, cogsTotal, 0, `COGS for ${sale.invoiceNumber}`));
    lines.push(makeLine(invAcc, 0, cogsTotal, `Inventory reduction for ${sale.invoiceNumber}`));
  }

  return lines;
}

export function buildSaleRefundLines(params: {
  sale: Sale;
  refundAmount: number;
  refundMethod: 'CASH' | 'UPI' | 'BANK';
  restockCostValue?: number;
  accounts: ChartOfAccount[];
}): JournalEntryLine[] {
  const { sale, refundAmount, refundMethod, restockCostValue = 0, accounts } = params;
  const byCode = buildAccountCodeLookup(accounts, sale.organizationId);
  const salesRetAcc = byCode.get(SYSTEM_ACCOUNT_CODES.SALES_RETURNS);
  const cashAcc = byCode.get(SYSTEM_ACCOUNT_CODES.CASH);
  const bankAcc = byCode.get(SYSTEM_ACCOUNT_CODES.BANK);
  const arAcc = byCode.get(SYSTEM_ACCOUNT_CODES.ACCOUNTS_RECEIVABLE);
  const cgstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.OUTPUT_CGST);
  const sgstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.OUTPUT_SGST);
  const igstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.OUTPUT_IGST);
  const invAcc = byCode.get(SYSTEM_ACCOUNT_CODES.INVENTORY);
  const cogsAcc = byCode.get(SYSTEM_ACCOUNT_CODES.COGS);

  const amt = roundMoney(refundAmount);
  if (!salesRetAcc || amt <= 0) return [];

  const ratio = sale.grandTotal > 0 ? Math.min(1, amt / sale.grandTotal) : 1;
  const cgstRev = roundMoney((sale.cgstTotal || 0) * ratio);
  const sgstRev = roundMoney((sale.sgstTotal || 0) * ratio);
  const igstRev = roundMoney((sale.igstTotal || 0) * ratio);
  const netReturn = roundMoney(Math.max(0, amt - cgstRev - sgstRev - igstRev));

  const lines: JournalEntryLine[] = [];
  if (netReturn > 0) {
    lines.push(makeLine(salesRetAcc, netReturn, 0, `Sales refund on ${sale.invoiceNumber}`, 'CUSTOMER', sale.customerId, sale.customerName));
  }
  if (cgstRev > 0 && cgstAcc) {
    lines.push(makeLine(cgstAcc, cgstRev, 0, `Output CGST refund on ${sale.invoiceNumber}`));
  }
  if (sgstRev > 0 && sgstAcc) {
    lines.push(makeLine(sgstAcc, sgstRev, 0, `Output SGST refund on ${sale.invoiceNumber}`));
  }
  if (igstRev > 0 && igstAcc) {
    lines.push(makeLine(igstAcc, igstRev, 0, `Output IGST refund on ${sale.invoiceNumber}`));
  }

  const paidTotal = sumMoney((sale.payments || []).map((p) => p.amount));
  const settlementAcc =
    paidTotal <= 0 && arAcc
      ? arAcc
      : refundMethod === 'CASH'
        ? cashAcc
        : bankAcc;

  if (!settlementAcc) return [];
  const totalDr = sumMoney(lines.map((l) => l.debit));
  lines.push(makeLine(settlementAcc, 0, totalDr, `Refund payout (${paidTotal <= 0 ? 'AR Credit' : refundMethod}) on ${sale.invoiceNumber}`, 'CUSTOMER', sale.customerId, sale.customerName));

  const restockCost = roundMoney(restockCostValue);
  if (restockCost > 0 && invAcc && cogsAcc) {
    lines.push(makeLine(invAcc, restockCost, 0, `Inventory restock from ${sale.invoiceNumber} refund`));
    lines.push(makeLine(cogsAcc, 0, restockCost, `COGS reversal on ${sale.invoiceNumber} refund`));
  }

  return lines;
}

export function buildCustomerPaymentLines(params: {
  organizationId: string;
  customerId: string;
  customerName: string;
  amount: number;
  allocatedToInvoices?: number;
  unallocatedAdvance?: number;
  method: string;
  reference: string;
  accounts: ChartOfAccount[];
}): JournalEntryLine[] {
  const {
    organizationId,
    customerId,
    customerName,
    amount,
    allocatedToInvoices,
    unallocatedAdvance,
    method,
    reference,
    accounts,
  } = params;
  const byCode = buildAccountCodeLookup(accounts, organizationId);
  const settlementCode = method === 'CASH' ? SYSTEM_ACCOUNT_CODES.CASH : SYSTEM_ACCOUNT_CODES.BANK;
  const settlementAcc = byCode.get(settlementCode);
  const arAcc = byCode.get(SYSTEM_ACCOUNT_CODES.ACCOUNTS_RECEIVABLE);
  const advanceAcc = byCode.get(SYSTEM_ACCOUNT_CODES.CUSTOMER_CREDIT);
  const totalAmt = roundMoney(amount);
  if (!settlementAcc || !arAcc || totalAmt <= 0) return [];

  const advAmt = roundMoney(Math.max(0, Math.min(totalAmt, unallocatedAdvance ?? 0)));
  const arAmt = roundMoney(
    allocatedToInvoices !== undefined
      ? Math.max(0, Math.min(totalAmt, allocatedToInvoices))
      : Math.max(0, totalAmt - advAmt)
  );
  const remaining = roundMoney(Math.max(0, totalAmt - arAmt));

  const lines: JournalEntryLine[] = [
    makeLine(settlementAcc, totalAmt, 0, `Customer receipt (${method}) ref ${reference}`, 'CUSTOMER', customerId, customerName),
  ];

  if (arAmt > 0) {
    lines.push(makeLine(arAcc, 0, arAmt, `AR settlement from ${customerName} (${reference})`, 'CUSTOMER', customerId, customerName));
  }
  if (remaining > 0) {
    const targetAdvanceAcc = advanceAcc || arAcc;
    lines.push(
      makeLine(
        targetAdvanceAcc,
        0,
        remaining,
        `Customer advance / unallocated credit from ${customerName} (${reference})`,
        'CUSTOMER',
        customerId,
        customerName
      )
    );
  }

  return lines;
}

export function buildReversalJournalLines(
  originalLines: JournalEntryLine[],
  reason: string
): JournalEntryLine[] {
  return (originalLines || []).map((line) => ({
    id: `jl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    accountId: line.accountId,
    accountCode: line.accountCode,
    accountName: line.accountName,
    accountClass: line.accountClass,
    debit: roundMoney(line.credit),
    credit: roundMoney(line.debit),
    description: `Reversal (${reason}): ${line.description || line.accountName}`,
    partyType: line.partyType,
    partyId: line.partyId,
    partyName: line.partyName,
  }));
}

export function buildCreditNoteLines(
  creditNote: CreditNote,
  accounts: ChartOfAccount[],
  productCostLookup: (productId: string) => number
): JournalEntryLine[] {
  const byCode = buildAccountCodeLookup(accounts, creditNote.organizationId);
  const salesRetAcc = byCode.get(SYSTEM_ACCOUNT_CODES.SALES_RETURNS);
  const arAcc = byCode.get(SYSTEM_ACCOUNT_CODES.ACCOUNTS_RECEIVABLE);
  const cgstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.OUTPUT_CGST);
  const sgstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.OUTPUT_SGST);
  const igstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.OUTPUT_IGST);
  const invAcc = byCode.get(SYSTEM_ACCOUNT_CODES.INVENTORY);
  const cogsAcc = byCode.get(SYSTEM_ACCOUNT_CODES.COGS);

  const totalCredit = roundMoney(creditNote.totalCreditAmount ?? creditNote.creditAmount ?? 0);
  if (!salesRetAcc || !arAcc || totalCredit <= 0) return [];

  const cgst = roundMoney(creditNote.cgstTotal || 0);
  const sgst = roundMoney(creditNote.sgstTotal || 0);
  const igst = roundMoney(creditNote.igstTotal || 0);
  const netReturn = roundMoney(Math.max(0, totalCredit - cgst - sgst - igst));

  const lines: JournalEntryLine[] = [];
  if (netReturn > 0) {
    lines.push(makeLine(salesRetAcc, netReturn, 0, `Sales return ${creditNote.creditNoteNumber}`, 'CUSTOMER', creditNote.customerId, creditNote.customerName));
  }
  if (cgst > 0 && cgstAcc) {
    lines.push(makeLine(cgstAcc, cgst, 0, `Output CGST reversal on ${creditNote.creditNoteNumber}`));
  }
  if (sgst > 0 && sgstAcc) {
    lines.push(makeLine(sgstAcc, sgst, 0, `Output SGST reversal on ${creditNote.creditNoteNumber}`));
  }
  if (igst > 0 && igstAcc) {
    lines.push(makeLine(igstAcc, igst, 0, `Output IGST reversal on ${creditNote.creditNoteNumber}`));
  }

  const totalDebits = sumMoney(lines.map((l) => l.debit));
  lines.push(makeLine(arAcc, 0, totalDebits, `Credit note applied to ${creditNote.customerName}`, 'CUSTOMER', creditNote.customerId, creditNote.customerName));

  if (creditNote.restockInventory !== false && invAcc && cogsAcc) {
    let restockSum = 0;
    for (let i = 0; i < (creditNote.items || []).length; i++) {
      const item = creditNote.items[i];
      const qty = item.quantity || item.returnedQuantity || 0;
      restockSum += roundMoney(productCostLookup(item.productId) * qty);
    }
    const restockValue = roundMoney(restockSum);
    if (restockValue > 0) {
      lines.push(makeLine(invAcc, restockValue, 0, `Inventory restock from ${creditNote.creditNoteNumber}`));
      lines.push(makeLine(cogsAcc, 0, restockValue, `COGS reversal for ${creditNote.creditNoteNumber}`));
    }
  }

  return lines;
}

export function buildCreditNoteRefundLines(params: {
  creditNote: CreditNote;
  refundAmount: number;
  refundMode: 'CASH' | 'BANK' | 'UPI';
  accounts: ChartOfAccount[];
}): JournalEntryLine[] {
  const { creditNote, refundAmount, refundMode, accounts } = params;
  const byCode = buildAccountCodeLookup(accounts, creditNote.organizationId);
  const arAcc = byCode.get(SYSTEM_ACCOUNT_CODES.ACCOUNTS_RECEIVABLE);
  const payAcc = byCode.get(refundMode === 'CASH' ? SYSTEM_ACCOUNT_CODES.CASH : SYSTEM_ACCOUNT_CODES.BANK);
  if (!arAcc || !payAcc || refundAmount <= 0) return [];

  return [
    makeLine(arAcc, refundAmount, 0, `Refund payout settlement for ${creditNote.creditNoteNumber}`, 'CUSTOMER', creditNote.customerId, creditNote.customerName),
    makeLine(payAcc, 0, refundAmount, `Cash/Bank refund for ${creditNote.creditNoteNumber}`, 'CUSTOMER', creditNote.customerId, creditNote.customerName),
  ];
}

export function buildSupplierBillLines(
  bill: SupplierBill,
  accounts: ChartOfAccount[],
  options?: { orgStateCode?: string; supplierStateCode?: string; isInterstate?: boolean }
): JournalEntryLine[] {
  const byCode = buildAccountCodeLookup(accounts, bill.organizationId);
  const invAcc = byCode.get(SYSTEM_ACCOUNT_CODES.INVENTORY);
  const apAcc = byCode.get(SYSTEM_ACCOUNT_CODES.ACCOUNTS_PAYABLE);
  const inCgstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.INPUT_CGST);
  const inSgstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.INPUT_SGST);
  const inIgstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.INPUT_IGST);

  if (!invAcc || !apAcc || bill.totalAmount <= 0) return [];

  const gst = roundMoney(bill.gstTotal || 0);
  const billAny = bill as any;
  const explicitIgst = Number(billAny.igstTotal || 0);
  const explicitCgst = Number(billAny.cgstTotal || 0);
  const explicitSgst = Number(billAny.sgstTotal || 0);
  const supplierState =
    options?.supplierStateCode ||
    (bill.supplierGstin && bill.supplierGstin.trim().length >= 2 ? bill.supplierGstin.trim().slice(0, 2) : undefined);
  const orgState = options?.orgStateCode?.trim().slice(0, 2) || undefined;
  const isInterstate =
    options?.isInterstate === true ||
    (explicitIgst > 0 && explicitCgst === 0 && explicitSgst === 0) ||
    Boolean(supplierState && orgState && supplierState !== orgState);

  const netPurchase = roundMoney(Math.max(0, bill.totalAmount - gst));

  const lines: JournalEntryLine[] = [];
  if (netPurchase > 0) {
    lines.push(makeLine(invAcc, netPurchase, 0, `Inventory purchase ${bill.billNumber} (${bill.supplierInvoiceNumber})`, 'SUPPLIER', bill.supplierId, bill.supplierName));
  }
  if (gst > 0) {
    if (isInterstate && inIgstAcc) {
      const igstAmt = explicitIgst > 0 ? roundMoney(explicitIgst) : gst;
      if (igstAmt > 0) {
        lines.push(makeLine(inIgstAcc, igstAmt, 0, `Input IGST on ${bill.billNumber}`));
      }
    } else {
      const cgstAmt = explicitCgst > 0 || explicitSgst > 0 ? roundMoney(explicitCgst) : roundMoney(gst / 2);
      const sgstAmt = explicitCgst > 0 || explicitSgst > 0 ? roundMoney(explicitSgst) : roundMoney(gst - cgstAmt);
      if (cgstAmt > 0 && inCgstAcc) {
        lines.push(makeLine(inCgstAcc, cgstAmt, 0, `Input CGST on ${bill.billNumber}`));
      }
      if (sgstAmt > 0 && inSgstAcc) {
        lines.push(makeLine(inSgstAcc, sgstAmt, 0, `Input SGST on ${bill.billNumber}`));
      }
    }
  }

  const debitTotal = sumMoney(lines.map((l) => l.debit));
  lines.push(makeLine(apAcc, 0, debitTotal, `Accounts Payable to ${bill.supplierName} (${bill.billNumber})`, 'SUPPLIER', bill.supplierId, bill.supplierName));
  return lines;
}

export function buildSupplierPaymentLines(payment: SupplierPayment, accounts: ChartOfAccount[]): JournalEntryLine[] {
  const byCode = buildAccountCodeLookup(accounts, payment.organizationId);
  const apAcc = byCode.get(SYSTEM_ACCOUNT_CODES.ACCOUNTS_PAYABLE);
  const payCode = payment.paymentMethod === 'CASH' ? SYSTEM_ACCOUNT_CODES.CASH : SYSTEM_ACCOUNT_CODES.BANK;
  const payAcc = byCode.get(payCode);
  if (!apAcc || !payAcc || payment.amount <= 0) return [];

  return [
    makeLine(apAcc, payment.amount, 0, `AP settlement ${payment.paymentNumber} (${payment.billNumber || ''})`, 'SUPPLIER', payment.supplierId, payment.supplierName),
    makeLine(payAcc, 0, payment.amount, `Payment disbursed via ${payment.paymentMethod} to ${payment.supplierName}`, 'SUPPLIER', payment.supplierId, payment.supplierName),
  ];
}

export function buildDebitNoteLines(debitNote: DebitNote, accounts: ChartOfAccount[]): JournalEntryLine[] {
  const byCode = buildAccountCodeLookup(accounts, debitNote.organizationId);
  const apAcc = byCode.get(SYSTEM_ACCOUNT_CODES.ACCOUNTS_PAYABLE);
  const invAcc = byCode.get(SYSTEM_ACCOUNT_CODES.INVENTORY);
  const inCgstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.INPUT_CGST);
  const inSgstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.INPUT_SGST);
  const inIgstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.INPUT_IGST);

  if (!apAcc || !invAcc || debitNote.totalAmount <= 0) return [];

  const cgst = roundMoney(debitNote.cgstTotal || 0);
  const sgst = roundMoney(debitNote.sgstTotal || 0);
  const igst = roundMoney(debitNote.igstTotal || 0);
  const netReturn = roundMoney(Math.max(0, debitNote.totalAmount - cgst - sgst - igst));

  const lines: JournalEntryLine[] = [
    makeLine(apAcc, debitNote.totalAmount, 0, `AP reduction via Debit Note ${debitNote.debitNoteNumber}`, 'SUPPLIER', debitNote.supplierId, debitNote.supplierName),
  ];
  if (netReturn > 0) {
    lines.push(makeLine(invAcc, 0, netReturn, `Purchase return stock reduction ${debitNote.debitNoteNumber}`, 'SUPPLIER', debitNote.supplierId, debitNote.supplierName));
  }
  if (cgst > 0 && inCgstAcc) {
    lines.push(makeLine(inCgstAcc, 0, cgst, `Input CGST reversal ${debitNote.debitNoteNumber}`));
  }
  if (sgst > 0 && inSgstAcc) {
    lines.push(makeLine(inSgstAcc, 0, sgst, `Input SGST reversal ${debitNote.debitNoteNumber}`));
  }
  if (igst > 0 && inIgstAcc) {
    lines.push(makeLine(inIgstAcc, 0, igst, `Input IGST reversal ${debitNote.debitNoteNumber}`));
  }

  return lines;
}

export function buildExpenseJournalLines(expense: Expense, accounts: ChartOfAccount[]): JournalEntryLine[] {
  const byCode = buildAccountCodeLookup(accounts, expense.organizationId);
  const expCode = mapExpenseCategoryToAccountCode(expense.category);
  const expAcc = byCode.get(expCode) || byCode.get(SYSTEM_ACCOUNT_CODES.OPERATING_EXPENSE_OTHER);
  const payAcc = byCode.get(
    expense.paymentMode === 'CASH' ? SYSTEM_ACCOUNT_CODES.CASH : SYSTEM_ACCOUNT_CODES.BANK
  );
  const inCgstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.INPUT_CGST);
  const inSgstAcc = byCode.get(SYSTEM_ACCOUNT_CODES.INPUT_SGST);

  if (!expAcc || !payAcc || expense.amount <= 0) return [];

  const gstInput = expense.isGstInputEligible ? roundMoney(expense.gstPaid || 0) : 0;
  const totalOutflow = roundMoney(expense.amount + gstInput);
  const halfGst = roundMoney(gstInput / 2);
  const remGst = roundMoney(gstInput - halfGst);

  const lines: JournalEntryLine[] = [
    makeLine(expAcc, expense.amount, 0, `${expense.category} — ${expense.vendor}`),
  ];
  if (halfGst > 0 && inCgstAcc) {
    lines.push(makeLine(inCgstAcc, halfGst, 0, `Input CGST on ${expense.vendor}`));
  }
  if (remGst > 0 && inSgstAcc) {
    lines.push(makeLine(inSgstAcc, remGst, 0, `Input SGST on ${expense.vendor}`));
  }
  lines.push(makeLine(payAcc, 0, totalOutflow, `Paid via ${expense.paymentMode} to ${expense.vendor}`));
  return lines;
}

export function buildBankTransactionLines(
  tx: BankTransaction,
  accounts: ChartOfAccount[],
  isCashAccount = false
): JournalEntryLine[] {
  const byCode = buildAccountCodeLookup(accounts, tx.organizationId);
  const bankAcc = byCode.get(isCashAccount ? SYSTEM_ACCOUNT_CODES.CASH : SYSTEM_ACCOUNT_CODES.BANK);
  const cashAcc = byCode.get(SYSTEM_ACCOUNT_CODES.CASH);
  const bankMainAcc = byCode.get(SYSTEM_ACCOUNT_CODES.BANK);
  const openingEqAcc = byCode.get(SYSTEM_ACCOUNT_CODES.OPENING_BALANCE_OFFSET);
  const otherIncAcc = byCode.get(SYSTEM_ACCOUNT_CODES.OTHER_INCOME);
  const otherExpAcc = byCode.get(SYSTEM_ACCOUNT_CODES.OPERATING_EXPENSE_OTHER);

  if (!bankAcc || !cashAcc || !bankMainAcc || tx.amount <= 0) return [];

  if (tx.category === 'Opening Balance' && openingEqAcc) {
    return [
      makeLine(bankAcc, tx.amount, 0, `Opening balance for ${tx.bankAccountName || 'Account'}`),
      makeLine(openingEqAcc, 0, tx.amount, `Opening balance equity offset`),
    ];
  }

  if (tx.type === 'TRANSFER' || tx.type === 'TRANSFER_OUT') {
    const destAcc = isCashAccount ? bankMainAcc : cashAcc;
    return [
      makeLine(destAcc, tx.amount, 0, `Transfer in: ${tx.description}`),
      makeLine(bankAcc, 0, tx.amount, `Transfer out: ${tx.description}`),
    ];
  }

  if (tx.type === 'DEPOSIT' || tx.type === 'CASH_DEPOSIT' || tx.type === 'BANK_DEPOSIT') {
    const counterAcc = tx.category === 'Cash Deposit' ? cashAcc : otherIncAcc || openingEqAcc!;
    return [
      makeLine(bankAcc, tx.amount, 0, tx.description),
      makeLine(counterAcc, 0, tx.amount, `Counter entry for ${tx.transactionNumber || tx.referenceNumber}`),
    ];
  }

  if (tx.type === 'WITHDRAWAL' || tx.type === 'CASH_WITHDRAWAL' || tx.type === 'BANK_WITHDRAWAL') {
    const counterAcc = tx.category === 'Cash Withdrawal' ? cashAcc : otherExpAcc || bankMainAcc;
    return [
      makeLine(counterAcc, tx.amount, 0, tx.description),
      makeLine(bankAcc, 0, tx.amount, `Outflow ${tx.transactionNumber || tx.referenceNumber}`),
    ];
  }

  return [];
}

export function expandJournalToGeneralLedger(entry: JournalEntry): GeneralLedgerEntry[] {
  return entry.lines.map((line, index) => ({
    id: `gl_${entry.id}_${index + 1}`,
    organizationId: entry.organizationId,
    branchId: entry.branchId,
    journalEntryId: entry.id,
    journalNumber: entry.journalNumber,
    entryDate: entry.entryDate,
    accountId: line.accountId,
    accountCode: line.accountCode,
    accountName: line.accountName,
    accountClass: line.accountClass,
    debit: roundMoney(line.debit),
    credit: roundMoney(line.credit),
    description: line.description || entry.narration,
    sourceType: entry.sourceType,
    sourceId: entry.sourceId,
    sourceNumber: entry.sourceNumber || entry.referenceNumber,
    partyType: line.partyType,
    partyId: line.partyId,
    partyName: line.partyName,
    postedBy: entry.postedBy || entry.createdBy,
    postedAt: entry.postedAt || entry.createdAt,
  }));
}
