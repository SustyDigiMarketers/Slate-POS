/**
 * SLATE POS — Double-Entry Validation Engine (Map-indexed O(L + A))
 */

import { ChartOfAccount } from '../../types';
import { roundMoney } from './constants';

export interface DoubleEntryValidationResult {
  valid: boolean;
  totalDebit: number;
  totalCredit: number;
  difference: number;
  error?: string;
}

export function validateDoubleEntryLines(
  lines: Array<{ accountId: string; debit: number; credit: number }>,
  accounts?: ChartOfAccount[]
): DoubleEntryValidationResult {
  if (!Array.isArray(lines) || lines.length < 2) {
    return {
      valid: false,
      totalDebit: 0,
      totalCredit: 0,
      difference: 0,
      error: 'A journal entry must contain at least two lines (debit and credit).',
    };
  }

  let accountMap: Map<string, ChartOfAccount> | undefined;
  if (accounts) {
    accountMap = new Map<string, ChartOfAccount>();
    for (let i = 0; i < accounts.length; i++) {
      accountMap.set(accounts[i].id, accounts[i]);
    }
  }

  let totalDebit = 0;
  let totalCredit = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const dr = roundMoney(Number(line.debit || 0));
    const cr = roundMoney(Number(line.credit || 0));

    if (!line.accountId) {
      return {
        valid: false,
        totalDebit,
        totalCredit,
        difference: roundMoney(totalDebit - totalCredit),
        error: `Line ${i + 1}: Account selection is required.`,
      };
    }

    if (accountMap) {
      const account = accountMap.get(line.accountId);
      if (!account) {
        return {
          valid: false,
          totalDebit,
          totalCredit,
          difference: roundMoney(totalDebit - totalCredit),
          error: `Line ${i + 1}: Selected account does not exist in Chart of Accounts.`,
        };
      }
      if (!account.isActive) {
        return {
          valid: false,
          totalDebit,
          totalCredit,
          difference: roundMoney(totalDebit - totalCredit),
          error: `Line ${i + 1}: Account "${account.code} ${account.name}" is inactive and cannot accept postings.`,
        };
      }
    }

    if (dr < 0 || cr < 0) {
      return {
        valid: false,
        totalDebit,
        totalCredit,
        difference: roundMoney(totalDebit - totalCredit),
        error: `Line ${i + 1}: Debit and credit amounts cannot be negative.`,
      };
    }

    if (dr === 0 && cr === 0) {
      return {
        valid: false,
        totalDebit,
        totalCredit,
        difference: roundMoney(totalDebit - totalCredit),
        error: `Line ${i + 1}: Line must have either a positive debit or credit amount.`,
      };
    }

    if (dr > 0 && cr > 0) {
      return {
        valid: false,
        totalDebit,
        totalCredit,
        difference: roundMoney(totalDebit - totalCredit),
        error: `Line ${i + 1}: A single line cannot contain both debit and credit values.`,
      };
    }

    totalDebit = roundMoney(totalDebit + dr);
    totalCredit = roundMoney(totalCredit + cr);
  }

  const difference = roundMoney(Math.abs(totalDebit - totalCredit));
  if (totalDebit <= 0 || difference > 0.01) {
    return {
      valid: false,
      totalDebit,
      totalCredit,
      difference,
      error: `Unbalanced entry: Total Debits (₹${totalDebit.toFixed(2)}) must equal Total Credits (₹${totalCredit.toFixed(2)}). Difference: ₹${difference.toFixed(2)}.`,
    };
  }

  return {
    valid: true,
    totalDebit,
    totalCredit,
    difference: 0,
  };
}
