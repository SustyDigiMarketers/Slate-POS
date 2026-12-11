/**
 * SLATE POS — Bulk Import/Export Security & Tenant Isolation Guards
 * Enforces spreadsheet formula injection neutralization, file/row/cell bounds,
 * and strict removal of client-supplied organization/tenant overrides.
 */

export const MAX_BULK_FILE_BYTES = 10 * 1024 * 1024; // 10 MB hard limit
export const MAX_BULK_ROWS = 2500;
export const MAX_CELL_LENGTH = 500;

const FORMULA_LEAD_REGEX = /^[\t\r\n ]*[=+\-@]/;

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) in exported strings.
 * Numeric primitives pass through cleanly as numbers; leading-zero codes (SKU/Barcode/HSN/SAC/Phone)
 * stay strings and receive a leading single-quote escape if they begin with formula triggers.
 */
export function sanitizeSpreadsheetCell(value: unknown): string | number | boolean {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  const str = String(value);
  if (str.length === 0) return '';

  // Allow plain negative number literals only when truly numeric formatting is not a formula expression
  if (/^-\d+(?:\.\d+)?$/.test(str)) {
    return `'${str}`;
  }
  if (FORMULA_LEAD_REGEX.test(str)) {
    return `'${str}`;
  }
  return str.length > 2000 ? str.slice(0, 2000) : str;
}

/**
 * Formats a CSV cell safely with formula neutralization and RFC 4180 quoting.
 */
export function formatCsvCell(value: unknown): string {
  const safe = sanitizeSpreadsheetCell(value);
  const str = String(safe);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Detects dangerous formula payloads inside imported spreadsheets.
 * Allows valid international phone numbers like "+91 98450 11223" while rejecting
 * executable payloads like "=CMD|...", "@SUM(...)", "+1+1", "-CMD(...)".
 */
export function isDangerousFormulaPayload(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trimStart();
  if (!trimmed) return false;
  if (trimmed.startsWith('=') || trimmed.startsWith('@') || raw.startsWith('\t=') || raw.startsWith('\r=')) {
    return true;
  }
  if (trimmed.startsWith('+')) {
    // Allow simple phone strings like "+91 98450 11223" or "+91-9845011223"
    return !/^\+\d[\d\s\-()]{3,20}$/.test(trimmed);
  }
  if (trimmed.startsWith('-')) {
    // Reject "-CMD..." or arithmetic formulas, allow plain negative decimals only if validated downstream
    return !/^-\d+(?:\.\d+)?$/.test(trimmed);
  }
  return false;
}

/**
 * Strips prototype pollution keys and tenant override keys from imported spreadsheet rows.
 */
export function sanitizeAndBuildSafeRow(row: Record<string, unknown>): Record<string, unknown> {
  const forbiddenKeys = new Set([
    'organization_id',
    'organizationid',
    'org_id',
    'orgid',
    'tenant_id',
    'tenantid',
    '__proto__',
    'constructor',
    'prototype',
    '__definegetter__',
    '__definesetter__',
    '__lookupgetter__',
    '__lookupsetter__',
  ]);

  const clean: Record<string, unknown> = Object.create(null);
  for (const [k, v] of Object.entries(row || {})) {
    const cleanKey = k.trim().toLowerCase().replace(/\s+/g, '_');
    if (forbiddenKeys.has(cleanKey)) {
      continue;
    }
    // Prevent prototype pollution via key names
    if (cleanKey.includes('proto') || cleanKey.includes('constructor') || cleanKey.includes('prototype')) {
      continue;
    }
    const safeVal =
      typeof v === 'string'
        ? v.length > MAX_CELL_LENGTH
          ? v.slice(0, MAX_CELL_LENGTH)
          : v
        : v;
    clean[k] = safeVal;
  }
  return clean;
}

export function stripTenantOverrideKeys(row: Record<string, unknown>): Record<string, unknown> {
  return sanitizeAndBuildSafeRow(row);
}

export function validateBulkFileMetadata(file: { name: string; size: number }): {
  valid: boolean;
  kind?: 'xlsx' | 'csv';
  error?: string;
} {
  const lower = (file.name || '').toLowerCase();
  const isExcel = lower.endsWith('.xlsx') || lower.endsWith('.xls');
  const isCsv = lower.endsWith('.csv') || lower.endsWith('.tsv');
  if (!isExcel && !isCsv) {
    return {
      valid: false,
      error: 'Unsupported file format. Please upload an Excel (.xlsx, .xls) or CSV (.csv) file.',
    };
  }
  if (file.size <= 0) {
    return { valid: false, error: 'Uploaded file is empty.' };
  }
  if (file.size > MAX_BULK_FILE_BYTES) {
    return {
      valid: false,
      error: `File exceeds maximum allowed bulk upload limit (${Math.round(MAX_BULK_FILE_BYTES / (1024 * 1024))} MB).`,
    };
  }
  return { valid: true, kind: isExcel ? 'xlsx' : 'csv' };
}
