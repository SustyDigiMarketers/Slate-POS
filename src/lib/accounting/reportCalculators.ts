/**
 * SLATE POS — Single-Pass Map-Indexed Financial Statement Calculators
 * Optimizes Trial Balance, P&L, Balance Sheet, Cash Flow, GST, and Budget Variance
 * from O(Accounts * GL_Lines) down to O(Accounts + GL_Lines).
 */

import {
  BalanceSheetReport,
  Budget,
  BudgetVarianceRow,
  CashFlowReport,
  ChartOfAccount,
  GeneralLedgerEntry,
  GstReportSummary,
  ProfitAndLossReport,
  TrialBalanceRow,
} from '../../types';
import { roundMoney, sumMoney, SYSTEM_ACCOUNT_CODES } from './constants';

function deduplicateGlRows(glEntries: GeneralLedgerEntry[]): GeneralLedgerEntry[] {
  if (!glEntries || glEntries.length <= 1) return glEntries || [];
  const seen = new Set<string>();
  const out: GeneralLedgerEntry[] = [];
  for (let i = 0; i < glEntries.length; i++) {
    const row = glEntries[i];
    if (row.id) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
    }
    out.push(row);
  }
  return out;
}

export function recalculateAccountBalances(
  accounts: ChartOfAccount[],
  glEntries: GeneralLedgerEntry[]
): ChartOfAccount[] {
  const uniqueEntries = deduplicateGlRows(glEntries);
  const debitSums = new Map<string, number>();
  const creditSums = new Map<string, number>();

  for (let i = 0; i < uniqueEntries.length; i++) {
    const row = uniqueEntries[i];
    debitSums.set(row.accountId, roundMoney((debitSums.get(row.accountId) || 0) + row.debit));
    creditSums.set(row.accountId, roundMoney((creditSums.get(row.accountId) || 0) + row.credit));
  }

  return accounts.map((acc) => {
    const dr = debitSums.get(acc.id) || 0;
    const cr = creditSums.get(acc.id) || 0;
    const movement = acc.normalBalance === 'DEBIT' ? roundMoney(dr - cr) : roundMoney(cr - dr);
    return {
      ...acc,
      currentBalance: roundMoney((acc.openingBalance || 0) + movement),
    };
  });
}

function buildTrialBalanceFromTotals(
  accounts: ChartOfAccount[],
  totalsByAccount: Map<string, { debit: number; credit: number }>,
  orgId?: string
): {
  rows: TrialBalanceRow[];
  totalDebit: number;
  totalCredit: number;
  isBalanced: boolean;
} {
  const rows: TrialBalanceRow[] = [];
  for (let i = 0; i < accounts.length; i++) {
    const acc = accounts[i];
    if (orgId && acc.organizationId !== orgId) continue;

    const agg = totalsByAccount.get(acc.id);
    const periodDebit = agg ? roundMoney(agg.debit) : 0;
    const periodCredit = agg ? roundMoney(agg.credit) : 0;
    const opening = roundMoney(acc.openingBalance || 0);

    if (periodDebit === 0 && periodCredit === 0 && opening === 0) continue;

    const openDr =
      acc.normalBalance === 'DEBIT' && opening > 0
        ? opening
        : acc.normalBalance === 'CREDIT' && opening < 0
          ? Math.abs(opening)
          : 0;
    const openCr =
      acc.normalBalance === 'CREDIT' && opening > 0
        ? opening
        : acc.normalBalance === 'DEBIT' && opening < 0
          ? Math.abs(opening)
          : 0;

    const net = roundMoney(openDr + periodDebit - (openCr + periodCredit));
    const closingDebit = net > 0 ? net : 0;
    const closingCredit = net < 0 ? Math.abs(net) : 0;

    rows.push({
      accountId: acc.id,
      accountCode: acc.code,
      accountName: acc.name,
      accountClass: acc.accountClass,
      accountGroup: acc.accountGroup,
      openingBalance: opening,
      periodDebit,
      periodCredit,
      closingDebit,
      closingCredit,
    });
  }

  rows.sort((a, b) => a.accountCode.localeCompare(b.accountCode));
  let totalDebit = 0;
  let totalCredit = 0;
  for (let i = 0; i < rows.length; i++) {
    totalDebit += rows[i].closingDebit;
    totalCredit += rows[i].closingCredit;
  }
  totalDebit = roundMoney(totalDebit);
  totalCredit = roundMoney(totalCredit);

  return {
    rows,
    totalDebit,
    totalCredit,
    isBalanced: Math.abs(roundMoney(totalDebit - totalCredit)) <= 0.01,
  };
}

export function computeTrialBalance(
  accounts: ChartOfAccount[],
  glEntries: GeneralLedgerEntry[],
  options?: { organizationId?: string; branchId?: string; startDate?: string; endDate?: string }
): {
  rows: TrialBalanceRow[];
  totalDebit: number;
  totalCredit: number;
  isBalanced: boolean;
} {
  const orgId = options?.organizationId;
  const branchId = options?.branchId;
  const startDate = options?.startDate;
  const endDate = options?.endDate;

  // Single-pass aggregation by accountId -> O(GL_Lines), deduplicated by GL entry ID
  const uniqueEntries = deduplicateGlRows(glEntries);
  const totalsByAccount = new Map<string, { debit: number; credit: number }>();
  for (let i = 0; i < uniqueEntries.length; i++) {
    const row = uniqueEntries[i];
    if (orgId && row.organizationId !== orgId) continue;
    if (branchId && branchId !== 'ALL' && row.branchId !== branchId) continue;
    if (startDate && row.entryDate < startDate) continue;
    if (endDate && row.entryDate > endDate) continue;

    let agg = totalsByAccount.get(row.accountId);
    if (!agg) {
      agg = { debit: 0, credit: 0 };
      totalsByAccount.set(row.accountId, agg);
    }
    agg.debit += row.debit;
    agg.credit += row.credit;
  }

  return buildTrialBalanceFromTotals(accounts, totalsByAccount, orgId);
}


function deriveProfitAndLossFromRows(
  rows: TrialBalanceRow[],
  options?: { startDate?: string; endDate?: string }
): ProfitAndLossReport {
  const incomeRows: ProfitAndLossReport['incomeRows'] = [];
  const directExpenseRows: ProfitAndLossReport['directExpenseRows'] = [];
  const operatingExpenseRows: ProfitAndLossReport['operatingExpenseRows'] = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.periodDebit === 0 && r.periodCredit === 0) continue;

    if (r.accountClass === 'INCOME') {
      incomeRows.push({
        accountId: r.accountId,
        accountCode: r.accountCode,
        accountName: r.accountName,
        accountGroup: r.accountGroup,
        amount: roundMoney(r.periodCredit - r.periodDebit),
      });
    } else if (r.accountClass === 'EXPENSE') {
      const target = r.accountGroup === 'Direct Expenses' ? directExpenseRows : operatingExpenseRows;
      target.push({
        accountId: r.accountId,
        accountCode: r.accountCode,
        accountName: r.accountName,
        accountGroup: r.accountGroup,
        amount: roundMoney(r.periodDebit - r.periodCredit),
      });
    }
  }

  const totalIncome = sumMoney(incomeRows.map((r) => r.amount));
  const totalDirectExpenses = sumMoney(directExpenseRows.map((r) => r.amount));
  const grossProfit = roundMoney(totalIncome - totalDirectExpenses);
  const totalOperatingExpenses = sumMoney(operatingExpenseRows.map((r) => r.amount));
  const netProfit = roundMoney(grossProfit - totalOperatingExpenses);

  return {
    startDate: options?.startDate || '2026-04-01',
    endDate: options?.endDate || new Date().toISOString().slice(0, 10),
    incomeRows,
    directExpenseRows,
    operatingExpenseRows,
    totalIncome,
    totalDirectExpenses,
    grossProfit,
    totalOperatingExpenses,
    netProfit,
  };
}

export function computeProfitAndLoss(
  accounts: ChartOfAccount[],
  glEntries: GeneralLedgerEntry[],
  options?: { organizationId?: string; branchId?: string; startDate?: string; endDate?: string }
): ProfitAndLossReport {
  const tb = computeTrialBalance(accounts, glEntries, options);
  return deriveProfitAndLossFromRows(tb.rows, options);
}

function deriveBalanceSheetFromRows(
  tbRows: TrialBalanceRow[],
  pnlNetProfit: number,
  asOfDate?: string
): BalanceSheetReport {
  const assetRows: BalanceSheetReport['assetRows'] = [];
  const liabilityRows: BalanceSheetReport['liabilityRows'] = [];
  const equityRows: BalanceSheetReport['equityRows'] = [];

  for (let i = 0; i < tbRows.length; i++) {
    const r = tbRows[i];
    if (r.accountClass === 'ASSET') {
      assetRows.push({
        accountId: r.accountId,
        accountCode: r.accountCode,
        accountName: r.accountName,
        accountGroup: r.accountGroup,
        amount: roundMoney(r.closingDebit - r.closingCredit),
      });
    } else if (r.accountClass === 'LIABILITY') {
      liabilityRows.push({
        accountId: r.accountId,
        accountCode: r.accountCode,
        accountName: r.accountName,
        accountGroup: r.accountGroup,
        amount: roundMoney(r.closingCredit - r.closingDebit),
      });
    } else if (r.accountClass === 'EQUITY') {
      equityRows.push({
        accountId: r.accountId,
        accountCode: r.accountCode,
        accountName: r.accountName,
        accountGroup: r.accountGroup,
        amount: roundMoney(r.closingCredit - r.closingDebit),
      });
    }
  }

  const totalAssets = sumMoney(assetRows.map((r) => r.amount));
  const totalLiabilities = sumMoney(liabilityRows.map((r) => r.amount));
  const baseEquity = sumMoney(equityRows.map((r) => r.amount));
  const totalEquity = roundMoney(baseEquity + pnlNetProfit);
  const totalLiabilitiesAndEquity = roundMoney(totalLiabilities + totalEquity);

  return {
    asOfDate: asOfDate || new Date().toISOString().slice(0, 10),
    assetRows,
    liabilityRows,
    equityRows,
    currentPeriodNetProfit: pnlNetProfit,
    totalAssets,
    totalLiabilities,
    totalEquity,
    totalLiabilitiesAndEquity,
    isBalanced: Math.abs(roundMoney(totalAssets - totalLiabilitiesAndEquity)) <= 0.01,
  };
}

export function computeBalanceSheet(
  accounts: ChartOfAccount[],
  glEntries: GeneralLedgerEntry[],
  options?: { organizationId?: string; branchId?: string; asOfDate?: string }
): BalanceSheetReport {
  const tb = computeTrialBalance(accounts, glEntries, {
    organizationId: options?.organizationId,
    branchId: options?.branchId,
    endDate: options?.asOfDate,
  });
  const pnl = deriveProfitAndLossFromRows(tb.rows, { endDate: options?.asOfDate });
  return deriveBalanceSheetFromRows(tb.rows, pnl.netProfit, options?.asOfDate);
}

export function computeCashFlowStatement(
  glEntries: GeneralLedgerEntry[],
  options?: { organizationId?: string; branchId?: string; startDate?: string; endDate?: string }
): CashFlowReport {
  const cashCodes = new Set<string>([SYSTEM_ACCOUNT_CODES.CASH, SYSTEM_ACCOUNT_CODES.BANK]);
  let operatingInflows = 0;
  let operatingOutflows = 0;
  let investingInflows = 0;
  let investingOutflows = 0;
  let financingInflows = 0;
  let financingOutflows = 0;

  const uniqueEntries = deduplicateGlRows(glEntries);
  for (let i = 0; i < uniqueEntries.length; i++) {
    const row = uniqueEntries[i];
    if (!cashCodes.has(row.accountCode)) continue;
    if (options?.organizationId && row.organizationId !== options.organizationId) continue;
    if (options?.branchId && options.branchId !== 'ALL' && row.branchId !== options.branchId) continue;
    if (options?.startDate && row.entryDate < options.startDate) continue;
    if (options?.endDate && row.entryDate > options.endDate) continue;

    const net = roundMoney(row.debit - row.credit);
    const descLower = row.description.toLowerCase();
    if (row.sourceType === 'OPENING_BALANCE' || descLower.includes('capital') || descLower.includes('loan')) {
      if (net >= 0) financingInflows = roundMoney(financingInflows + net);
      else financingOutflows = roundMoney(financingOutflows + Math.abs(net));
    } else if (descLower.includes('equipment') || descLower.includes('fixed asset')) {
      if (net >= 0) investingInflows = roundMoney(investingInflows + net);
      else investingOutflows = roundMoney(investingOutflows + Math.abs(net));
    } else {
      if (net >= 0) operatingInflows = roundMoney(operatingInflows + net);
      else operatingOutflows = roundMoney(operatingOutflows + Math.abs(net));
    }
  }

  const netOperating = roundMoney(operatingInflows - operatingOutflows);
  const netInvesting = roundMoney(investingInflows - investingOutflows);
  const netFinancing = roundMoney(financingInflows - financingOutflows);
  const netCashChange = roundMoney(netOperating + netInvesting + netFinancing);

  return {
    startDate: options?.startDate || '2026-04-01',
    endDate: options?.endDate || new Date().toISOString().slice(0, 10),
    operatingInflows,
    operatingOutflows,
    netOperating,
    investingInflows,
    investingOutflows,
    netInvesting,
    financingInflows,
    financingOutflows,
    netFinancing,
    netCashChange,
  };
}

function deriveGstSummaryFromMap(byCode: Map<string, { debit: number; credit: number }>): GstReportSummary {
  const netCredit = (code: string) => {
    const agg = byCode.get(code);
    return agg ? roundMoney(agg.credit - agg.debit) : 0;
  };
  const netDebit = (code: string) => {
    const agg = byCode.get(code);
    return agg ? roundMoney(agg.debit - agg.credit) : 0;
  };

  const outputCgst = netCredit(SYSTEM_ACCOUNT_CODES.OUTPUT_CGST);
  const outputSgst = netCredit(SYSTEM_ACCOUNT_CODES.OUTPUT_SGST);
  const outputIgst = netCredit(SYSTEM_ACCOUNT_CODES.OUTPUT_IGST);
  const totalOutputGst = roundMoney(outputCgst + outputSgst + outputIgst);

  const inputCgst = netDebit(SYSTEM_ACCOUNT_CODES.INPUT_CGST);
  const inputSgst = netDebit(SYSTEM_ACCOUNT_CODES.INPUT_SGST);
  const inputIgst = netDebit(SYSTEM_ACCOUNT_CODES.INPUT_IGST);
  const totalInputGst = roundMoney(inputCgst + inputSgst + inputIgst);

  const netPayableGst = roundMoney(totalOutputGst - totalInputGst);

  return {
    outputCgst,
    outputSgst,
    outputIgst,
    totalOutputGst,
    inputCgst,
    inputSgst,
    inputIgst,
    totalInputGst,
    netPayableGst,
  };
}

export function computeGstReport(
  glEntries: GeneralLedgerEntry[],
  options?: { organizationId?: string; branchId?: string; startDate?: string; endDate?: string }
): GstReportSummary {
  const byCode = new Map<string, { debit: number; credit: number }>();
  const uniqueEntries = deduplicateGlRows(glEntries);

  for (let i = 0; i < uniqueEntries.length; i++) {
    const e = uniqueEntries[i];
    if (options?.organizationId && e.organizationId !== options.organizationId) continue;
    if (options?.branchId && options.branchId !== 'ALL' && e.branchId !== options.branchId) continue;
    if (options?.startDate && e.entryDate < options.startDate) continue;
    if (options?.endDate && e.entryDate > options.endDate) continue;

    let agg = byCode.get(e.accountCode);
    if (!agg) {
      agg = { debit: 0, credit: 0 };
      byCode.set(e.accountCode, agg);
    }
    agg.debit += e.debit;
    agg.credit += e.credit;
  }

  return deriveGstSummaryFromMap(byCode);
}

/**
 * Single-pass O(Accounts + GL_Lines) financial statement snapshot generator.
 * Computes Trial Balance, Profit & Loss, Balance Sheet, Cash Flow, and GST Summary
 * simultaneously without scanning generalLedger 5 separate times.
 */
export function computeFinancialSummarySnapshot(
  accounts: ChartOfAccount[],
  glEntries: GeneralLedgerEntry[],
  options?: { organizationId?: string; branchId?: string; startDate?: string; endDate?: string; asOfDate?: string }
): {
  trialBalance: {
    rows: TrialBalanceRow[];
    totalDebit: number;
    totalCredit: number;
    isBalanced: boolean;
  };
  profitAndLoss: ProfitAndLossReport;
  balanceSheet: BalanceSheetReport;
  cashFlow: CashFlowReport;
  gstSummary: GstReportSummary;
} {
  const orgId = options?.organizationId;
  const branchId = options?.branchId;
  const startDate = options?.startDate;
  const endDate = options?.endDate;
  const asOfDate = options?.asOfDate ?? endDate;

  const periodTotalsByAccount = new Map<string, { debit: number; credit: number }>();
  const asOfSameAsPeriod = !startDate && asOfDate === endDate;
  const asOfTotalsByAccount = asOfSameAsPeriod
    ? periodTotalsByAccount
    : new Map<string, { debit: number; credit: number }>();
  const gstByCode = new Map<string, { debit: number; credit: number }>();
  const cashCodes = new Set<string>([SYSTEM_ACCOUNT_CODES.CASH, SYSTEM_ACCOUNT_CODES.BANK]);

  let operatingInflows = 0;
  let operatingOutflows = 0;
  let investingInflows = 0;
  let investingOutflows = 0;
  let financingInflows = 0;
  let financingOutflows = 0;

  const uniqueEntries = deduplicateGlRows(glEntries);
  for (let i = 0; i < uniqueEntries.length; i++) {
    const row = uniqueEntries[i];
    if (orgId && row.organizationId !== orgId) continue;
    if (branchId && branchId !== 'ALL' && row.branchId !== branchId) continue;

    const inPeriod = (!startDate || row.entryDate >= startDate) && (!endDate || row.entryDate <= endDate);
    const upToAsOf = asOfSameAsPeriod ? inPeriod : !asOfDate || row.entryDate <= asOfDate;

    if (inPeriod) {
      let agg = periodTotalsByAccount.get(row.accountId);
      if (!agg) {
        agg = { debit: 0, credit: 0 };
        periodTotalsByAccount.set(row.accountId, agg);
      }
      agg.debit += row.debit;
      agg.credit += row.credit;

      if (row.accountCode) {
        let gAgg = gstByCode.get(row.accountCode);
        if (!gAgg) {
          gAgg = { debit: 0, credit: 0 };
          gstByCode.set(row.accountCode, gAgg);
        }
        gAgg.debit += row.debit;
        gAgg.credit += row.credit;

        if (cashCodes.has(row.accountCode)) {
          const net = roundMoney(row.debit - row.credit);
          const descLower = row.description.toLowerCase();
          if (row.sourceType === 'OPENING_BALANCE' || descLower.includes('capital') || descLower.includes('loan')) {
            if (net >= 0) financingInflows = roundMoney(financingInflows + net);
            else financingOutflows = roundMoney(financingOutflows + Math.abs(net));
          } else if (descLower.includes('equipment') || descLower.includes('fixed asset')) {
            if (net >= 0) investingInflows = roundMoney(investingInflows + net);
            else investingOutflows = roundMoney(investingOutflows + Math.abs(net));
          } else {
            if (net >= 0) operatingInflows = roundMoney(operatingInflows + net);
            else operatingOutflows = roundMoney(operatingOutflows + Math.abs(net));
          }
        }
      }
    }

    if (!asOfSameAsPeriod && upToAsOf) {
      let bsAgg = asOfTotalsByAccount.get(row.accountId);
      if (!bsAgg) {
        bsAgg = { debit: 0, credit: 0 };
        asOfTotalsByAccount.set(row.accountId, bsAgg);
      }
      bsAgg.debit += row.debit;
      bsAgg.credit += row.credit;
    }
  }

  const trialBalance = buildTrialBalanceFromTotals(accounts, periodTotalsByAccount, orgId);
  const profitAndLoss = deriveProfitAndLossFromRows(trialBalance.rows, options);

  let balanceSheet: BalanceSheetReport;
  if (asOfSameAsPeriod) {
    balanceSheet = deriveBalanceSheetFromRows(trialBalance.rows, profitAndLoss.netProfit, asOfDate);
  } else {
    const asOfTb = buildTrialBalanceFromTotals(accounts, asOfTotalsByAccount, orgId);
    const asOfPnl = deriveProfitAndLossFromRows(asOfTb.rows, { endDate: asOfDate });
    balanceSheet = deriveBalanceSheetFromRows(asOfTb.rows, asOfPnl.netProfit, asOfDate);
  }

  const netOperating = roundMoney(operatingInflows - operatingOutflows);
  const netInvesting = roundMoney(investingInflows - investingOutflows);
  const netFinancing = roundMoney(financingInflows - financingOutflows);

  return {
    trialBalance,
    profitAndLoss,
    balanceSheet,
    cashFlow: {
      startDate: options?.startDate || '2026-04-01',
      endDate: options?.endDate || new Date().toISOString().slice(0, 10),
      operatingInflows,
      operatingOutflows,
      netOperating,
      investingInflows,
      investingOutflows,
      netInvesting,
      financingInflows,
      financingOutflows,
      netFinancing,
      netCashChange: roundMoney(netOperating + netInvesting + netFinancing),
    },
    gstSummary: deriveGstSummaryFromMap(gstByCode),
  };
}

export function computeBudgetVariance(
  budget: Budget,
  glEntries: GeneralLedgerEntry[]
): {
  rows: BudgetVarianceRow[];
  totalPlanned: number;
  totalActual: number;
  totalVariance: number;
  utilizationPercent: number;
} {
  // Single-pass index of net movements by accountId and accountCode
  const byAccountId = new Map<string, { debit: number; credit: number }>();
  const byAccountCode = new Map<string, { debit: number; credit: number }>();

  const uniqueEntries = deduplicateGlRows(glEntries);
  for (let i = 0; i < uniqueEntries.length; i++) {
    const e = uniqueEntries[i];
    if (e.organizationId !== budget.organizationId) continue;
    if (budget.branchId && budget.branchId !== 'ALL' && e.branchId !== budget.branchId) continue;
    if (budget.startDate && e.entryDate < budget.startDate) continue;
    if (budget.endDate && e.entryDate > budget.endDate) continue;

    let aggId = byAccountId.get(e.accountId);
    if (!aggId) {
      aggId = { debit: 0, credit: 0 };
      byAccountId.set(e.accountId, aggId);
    }
    aggId.debit += e.debit;
    aggId.credit += e.credit;

    if (e.accountCode) {
      let aggCode = byAccountCode.get(e.accountCode);
      if (!aggCode) {
        aggCode = { debit: 0, credit: 0 };
        byAccountCode.set(e.accountCode, aggCode);
      }
      aggCode.debit += e.debit;
      aggCode.credit += e.credit;
    }
  }

  const rows: BudgetVarianceRow[] = budget.lines.map((line) => {
    const agg = byAccountId.get(line.accountId) || byAccountCode.get(line.accountCode);
    const actualAmount = agg
      ? line.accountClass === 'INCOME'
        ? roundMoney(agg.credit - agg.debit)
        : roundMoney(agg.debit - agg.credit)
      : 0;

    const variance =
      line.accountClass === 'INCOME'
        ? roundMoney(actualAmount - line.plannedAmount)
        : roundMoney(line.plannedAmount - actualAmount);

    const utilizationPercent =
      line.plannedAmount > 0 ? roundMoney((actualAmount / line.plannedAmount) * 100) : 0;

    return {
      accountId: line.accountId,
      accountCode: line.accountCode,
      accountName: line.accountName,
      accountClass: line.accountClass,
      category: line.category,
      plannedAmount: line.plannedAmount,
      actualAmount,
      variance,
      utilizationPercent,
      isOverBudget: line.accountClass !== 'INCOME' && actualAmount > line.plannedAmount,
    };
  });

  const totalPlanned = sumMoney(rows.map((r) => r.plannedAmount));
  const totalActual = sumMoney(rows.map((r) => r.actualAmount));
  const totalVariance = roundMoney(totalPlanned - totalActual);
  const utilizationPercent = totalPlanned > 0 ? roundMoney((totalActual / totalPlanned) * 100) : 0;

  return {
    rows,
    totalPlanned,
    totalActual,
    totalVariance,
    utilizationPercent,
  };
}
