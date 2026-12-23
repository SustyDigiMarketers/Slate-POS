/**
 * SLATE POS — Accounting Constants, Precision Helpers & Default Chart of Accounts
 */

import { AccountClass, ChartOfAccount, Expense } from '../../types';

export const SYSTEM_ACCOUNT_CODES = {
  CASH: '1010',
  BANK: '1020',
  ACCOUNTS_RECEIVABLE: '1100',
  INVENTORY: '1200',
  INPUT_CGST: '1310',
  INPUT_SGST: '1320',
  INPUT_IGST: '1330',
  FIXED_ASSETS: '1500',
  ACCOUNTS_PAYABLE: '2000',
  OUTPUT_CGST: '2110',
  OUTPUT_SGST: '2120',
  OUTPUT_IGST: '2130',
  CUSTOMER_CREDIT: '2200',
  TERM_LOANS: '2500',
  OWNERS_EQUITY: '3000',
  RETAINED_EARNINGS: '3100',
  OPENING_BALANCE_OFFSET: '3200',
  SALES_REVENUE: '4000',
  SALES_RETURNS: '4100',
  OTHER_INCOME: '4200',
  COGS: '5000',
  PURCHASE_RETURNS: '5050',
  RENT_EXPENSE: '5100',
  STAFF_WAGES: '5200',
  UTILITIES_EXPENSE: '5300',
  LOGISTICS_EXPENSE: '5400',
  MAINTENANCE_EXPENSE: '5500',
  OPERATING_EXPENSE_OTHER: '5600',
  BANK_CHARGES: '5900',
} as const;

export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function sumMoney(values: number[]): number {
  let acc = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isFinite(v)) acc += v;
  }
  return roundMoney(acc);
}

export function getNormalBalanceSide(accountClass: AccountClass): 'DEBIT' | 'CREDIT' {
  return accountClass === 'ASSET' || accountClass === 'EXPENSE' ? 'DEBIT' : 'CREDIT';
}

export function createDefaultChartOfAccounts(organizationId: string, branchId = 'ALL'): ChartOfAccount[] {
  const now = '2026-04-01T00:00:00.000Z';
  const defs: Array<{
    code: string;
    name: string;
    accountClass: AccountClass;
    accountGroup: string;
    parentCode?: string;
    taxApplicable?: boolean;
    gstTag?: ChartOfAccount['gstTag'];
    isSystem?: boolean;
    description: string;
  }> = [
    { code: '1000', name: 'Current Assets', accountClass: 'ASSET', accountGroup: 'Current Assets', isSystem: true, description: 'Parent group for liquid & short-term assets' },
    { code: '1010', name: 'Cash on Hand', accountClass: 'ASSET', accountGroup: 'Cash & Bank', parentCode: '1000', isSystem: true, description: 'Counter cash drawers and petty cash' },
    { code: '1020', name: 'Bank Accounts', accountClass: 'ASSET', accountGroup: 'Cash & Bank', parentCode: '1000', isSystem: true, description: 'Primary operating business bank accounts' },
    { code: '1100', name: 'Accounts Receivable (Sundry Debtors)', accountClass: 'ASSET', accountGroup: 'Accounts Receivable', parentCode: '1000', isSystem: true, description: 'Outstanding balances owed by customers' },
    { code: '1200', name: 'Inventory Asset (Stock-in-Hand)', accountClass: 'ASSET', accountGroup: 'Inventory', parentCode: '1000', isSystem: true, description: 'Merchandise and finished goods held for sale' },
    { code: '1300', name: 'Input Tax Credit (GST Input)', accountClass: 'ASSET', accountGroup: 'Tax Assets', parentCode: '1000', isSystem: true, description: 'GST paid on purchases & eligible expenses' },
    { code: '1310', name: 'Input CGST', accountClass: 'ASSET', accountGroup: 'Tax Assets', parentCode: '1300', taxApplicable: true, gstTag: 'INPUT_CGST', isSystem: true, description: 'Central GST Input Tax Credit' },
    { code: '1320', name: 'Input SGST', accountClass: 'ASSET', accountGroup: 'Tax Assets', parentCode: '1300', taxApplicable: true, gstTag: 'INPUT_SGST', isSystem: true, description: 'State GST Input Tax Credit' },
    { code: '1330', name: 'Input IGST', accountClass: 'ASSET', accountGroup: 'Tax Assets', parentCode: '1300', taxApplicable: true, gstTag: 'INPUT_IGST', isSystem: true, description: 'Integrated GST Input Tax Credit' },
    { code: '1500', name: 'Fixed Assets & Equipment', accountClass: 'ASSET', accountGroup: 'Fixed Assets', isSystem: true, description: 'POS hardware, fixtures, computers, and store equipment' },

    { code: '2000', name: 'Accounts Payable (Sundry Creditors)', accountClass: 'LIABILITY', accountGroup: 'Accounts Payable', isSystem: true, description: 'Unpaid supplier bills and trade creditors' },
    { code: '2100', name: 'Duties & Taxes Payable (GST Output)', accountClass: 'LIABILITY', accountGroup: 'Tax Liabilities', isSystem: true, description: 'GST collected on sales payable to authorities' },
    { code: '2110', name: 'Output CGST', accountClass: 'LIABILITY', accountGroup: 'Tax Liabilities', parentCode: '2100', taxApplicable: true, gstTag: 'OUTPUT_CGST', isSystem: true, description: 'Central GST Output Tax Liability' },
    { code: '2120', name: 'Output SGST', accountClass: 'LIABILITY', accountGroup: 'Tax Liabilities', parentCode: '2100', taxApplicable: true, gstTag: 'OUTPUT_SGST', isSystem: true, description: 'State GST Output Tax Liability' },
    { code: '2130', name: 'Output IGST', accountClass: 'LIABILITY', accountGroup: 'Tax Liabilities', parentCode: '2100', taxApplicable: true, gstTag: 'OUTPUT_IGST', isSystem: true, description: 'Integrated GST Output Tax Liability' },
    { code: '2200', name: 'Customer Credit Balances & Advances', accountClass: 'LIABILITY', accountGroup: 'Current Liabilities', isSystem: true, description: 'Unapplied customer credit notes and advances' },
    { code: '2500', name: 'Long-Term Borrowings & Loans', accountClass: 'LIABILITY', accountGroup: 'Long-Term Liabilities', isSystem: true, description: 'Working capital facilities and business term loans' },

    { code: '3000', name: 'Owner Capital / Share Capital', accountClass: 'EQUITY', accountGroup: 'Capital', isSystem: true, description: 'Subscribed capital and owner investments' },
    { code: '3100', name: 'Retained Earnings', accountClass: 'EQUITY', accountGroup: 'Reserves & Surplus', isSystem: true, description: 'Accumulated net profits retained in the business' },
    { code: '3200', name: 'Opening Balance Equity', accountClass: 'EQUITY', accountGroup: 'Opening Adjustments', isSystem: true, description: 'Contra equity account for opening balance migrations' },

    { code: '4000', name: 'Sales Revenue', accountClass: 'INCOME', accountGroup: 'Direct Income', taxApplicable: true, isSystem: true, description: 'Gross retail and wholesale invoice revenue' },
    { code: '4100', name: 'Sales Returns & Allowances', accountClass: 'INCOME', accountGroup: 'Direct Income', parentCode: '4000', isSystem: true, description: 'Contra-revenue account for customer credit notes and returns' },
    { code: '4200', name: 'Other Operating Income', accountClass: 'INCOME', accountGroup: 'Indirect Income', isSystem: true, description: 'Interest received, freight recovered, and miscellaneous income' },

    { code: '5000', name: 'Cost of Goods Sold (COGS)', accountClass: 'EXPENSE', accountGroup: 'Direct Expenses', isSystem: true, description: 'Direct cost of inventory sold to customers' },
    { code: '5050', name: 'Purchase Returns & Rebates', accountClass: 'EXPENSE', accountGroup: 'Direct Expenses', parentCode: '5000', isSystem: true, description: 'Contra-expense for supplier debit notes and purchase returns' },
    { code: '5100', name: 'Store & Office Rent', accountClass: 'EXPENSE', accountGroup: 'Operating Expenses', isSystem: true, description: 'Commercial lease and warehouse rental costs' },
    { code: '5200', name: 'Staff Salaries & Wages', accountClass: 'EXPENSE', accountGroup: 'Operating Expenses', isSystem: true, description: 'Payroll, staff allowances, and store incentives' },
    { code: '5300', name: 'Utilities, Power & Internet', accountClass: 'EXPENSE', accountGroup: 'Operating Expenses', isSystem: true, description: 'Electricity, water, broadband, and telecom expenses' },
    { code: '5400', name: 'Freight & Inventory Logistics', accountClass: 'EXPENSE', accountGroup: 'Operating Expenses', isSystem: true, description: 'Inward/outward courier, transport, and warehousing' },
    { code: '5500', name: 'Repairs & Store Maintenance', accountClass: 'EXPENSE', accountGroup: 'Operating Expenses', isSystem: true, description: 'Equipment servicing, upkeep, and facility repairs' },
    { code: '5600', name: 'General & Administrative Expenses', accountClass: 'EXPENSE', accountGroup: 'Operating Expenses', isSystem: true, description: 'Office supplies, professional fees, and misc expenses' },
    { code: '5900', name: 'Bank Charges & Reconciliation Adjustments', accountClass: 'EXPENSE', accountGroup: 'Financial Charges', isSystem: true, description: 'Payment gateway fees, bank charges, and reconciliation variances' },
  ];

  const byCode = new Map<string, string>();
  const accounts: ChartOfAccount[] = defs.map((def) => {
    const id = `coa_${organizationId}_${def.code}`;
    byCode.set(def.code, id);
    return {
      id,
      organizationId,
      branchId,
      code: def.code,
      name: def.name,
      accountClass: def.accountClass,
      accountGroup: def.accountGroup,
      parentAccountId: undefined,
      parentCode: def.parentCode,
      normalBalance: getNormalBalanceSide(def.accountClass),
      openingBalance: 0,
      currentBalance: 0,
      taxApplicable: Boolean(def.taxApplicable),
      gstTag: def.gstTag,
      isSystem: Boolean(def.isSystem),
      isActive: true,
      description: def.description,
      createdAt: now,
      updatedAt: now,
    };
  });

  return accounts.map((acc) => ({
    ...acc,
    parentAccountId: acc.parentCode ? byCode.get(acc.parentCode) : undefined,
  }));
}

export function findAccountByCode(
  accounts: ChartOfAccount[],
  organizationId: string,
  code: string
): ChartOfAccount | undefined {
  let fallback: ChartOfAccount | undefined;
  for (let i = 0; i < accounts.length; i++) {
    const a = accounts[i];
    if (a.code === code) {
      if (a.organizationId === organizationId) return a;
      if (!fallback) fallback = a;
    }
  }
  return fallback;
}

export function buildAccountCodeLookup(
  accounts: ChartOfAccount[],
  organizationId: string
): Map<string, ChartOfAccount> {
  const map = new Map<string, ChartOfAccount>();
  for (let i = 0; i < accounts.length; i++) {
    const a = accounts[i];
    if (!map.has(a.code) || a.organizationId === organizationId) {
      map.set(a.code, a);
    }
  }
  return map;
}

export function mapExpenseCategoryToAccountCode(category: Expense['category']): string {
  switch (category) {
    case 'Rent':
      return SYSTEM_ACCOUNT_CODES.RENT_EXPENSE;
    case 'Staff Wages':
      return SYSTEM_ACCOUNT_CODES.STAFF_WAGES;
    case 'Utilities & Power':
      return SYSTEM_ACCOUNT_CODES.UTILITIES_EXPENSE;
    case 'Inventory Logistics':
      return SYSTEM_ACCOUNT_CODES.LOGISTICS_EXPENSE;
    case 'Store Maintenance':
      return SYSTEM_ACCOUNT_CODES.MAINTENANCE_EXPENSE;
    default:
      return SYSTEM_ACCOUNT_CODES.OPERATING_EXPENSE_OTHER;
  }
}
