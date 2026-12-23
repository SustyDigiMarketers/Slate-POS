/**
 * SLATE POS — Universal Reusable Bulk Import & Export Engine
 * Handles multi-sheet Excel (.xlsx / .xls) & CSV parsing/generation dynamically via `await import('xlsx')`,
 * preserving leading zeros on SKU/Barcode/HSN/SAC/Codes, preventing formula injection,
 * validating rows cleanly, and maintaining tenant isolation.
 */

import type {
  BulkDuplicateMode,
  BulkImportEntityType,
  BulkImportErrorRow,
  Product,
} from '../../types';
import { validateBarcodeValue } from '../subdomain';
import { sanitizeBranchAvailability } from '../productBranchAvailability';
import {
  ALLOWED_GST_SLABS,
  ALLOWED_PRODUCT_UNITS,
  ALLOWED_SERVICE_UNITS,
  BULK_ENTITY_SCHEMAS,
  PRODUCT_CATALOG_FIELDS,
  PRODUCT_SAMPLE_ROW,
  SERVICE_CATALOG_FIELDS,
  SERVICE_SAMPLE_ROW,
  type BulkFieldDefinition,
} from './bulkSchemas';
import {
  formatCsvCell,
  isDangerousFormulaPayload,
  MAX_BULK_ROWS,
  MAX_BULK_FILE_BYTES,
  sanitizeAndBuildSafeRow,
  sanitizeSpreadsheetCell,
  stripTenantOverrideKeys,
  validateBulkFileMetadata,
} from './bulkSecurity';

export type CatalogExportScope = 'ALL' | 'PRODUCT' | 'SERVICE';

export interface ParsedSheetData {
  sheetName: string;
  headers: string[];
  rows: Record<string, any>[];
}

export interface ParsedBulkWorkbook {
  fileName: string;
  sheets: ParsedSheetData[];
  totalRows: number;
}

export interface StagedCatalogItem {
  rowNumber: number;
  sheetName: string;
  action: 'CREATE' | 'UPDATE' | 'SKIP' | 'ERROR';
  itemType: 'PRODUCT' | 'SERVICE';
  existingId?: string;
  normalized?: Omit<Product, 'id' | 'updatedAt'> & { id?: string };
  errors: BulkImportErrorRow[];
  rawPreview: Record<string, any>;
}

export interface CatalogStagingSummary {
  totalRows: number;
  createCount: number;
  updateCount: number;
  skipCount: number;
  errorCount: number;
  staged: StagedCatalogItem[];
  errors: BulkImportErrorRow[];
}

function normalizeHeaderKey(header: string): string {
  return String(header || '')
    .trim()
    .toLowerCase()
    .replace(/[₹()%]/g, '')
    .replace(/[\s/.-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}

/**
 * Parses CSV/TSV text accurately with quoted strings, escaped quotes, and formula-stripped string cells.
 */
export function parseDelimitedText(text: string): ParsedSheetData {
  const cleanText = text.replace(/^\uFEFF/, '');
  const lines: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    const next = cleanText[i + 1];
    if (ch === '"') {
      if (inQuotes && next === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      current += '"';
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && next === '\n') i++;
      if (current.trim().length > 0) lines.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) lines.push(current);
  if (lines.length === 0) return { sheetName: 'CSV', headers: [], rows: [] };

  const delimiter = lines[0].includes('\t') && !lines[0].includes(',') ? '\t' : ',';
  const splitRow = (line: string): string[] => {
    const cells: string[] = [];
    let val = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (quoted && line[i + 1] === '"') {
          val += '"';
          i++;
        } else {
          quoted = !quoted;
        }
      } else if (ch === delimiter && !quoted) {
        cells.push(val.trim());
        val = '';
      } else {
        val += ch;
      }
    }
    cells.push(val.trim());
    return cells;
  };

  const headers = splitRow(lines[0]);
  const rows: Record<string, any>[] = [];
  for (let r = 1; r < lines.length; r++) {
    const vals = splitRow(lines[r]);
    if (vals.every((v) => v === '')) continue;
    const obj: Record<string, any> = {};
    headers.forEach((h, idx) => {
      if (h) obj[h] = vals[idx] ?? '';
    });
    rows.push(stripTenantOverrideKeys(obj));
  }
  return { sheetName: 'CSV', headers, rows };
}

/**
 * Parses an Excel (.xlsx/.xls) ArrayBuffer preserving text & leading zeros (`raw: false`).
 */
export async function parseWorkbookBuffer(
  buffer: ArrayBuffer | Uint8Array,
  fileName: string
): Promise<ParsedBulkWorkbook> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length === 0) {
    throw new Error('Workbook buffer is empty.');
  }
  if (bytes.length > MAX_BULK_FILE_BYTES) {
    throw new Error(`Workbook exceeds maximum file size (${Math.round(MAX_BULK_FILE_BYTES / (1024 * 1024))} MB).`);
  }

  const lowerName = (fileName || '').toLowerCase();
  if (lowerName.endsWith('.xlsx') && (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4B)) {
    throw new Error('Malformed or corrupt spreadsheet file: Invalid OpenXML archive header.');
  }

  const XLSX = await import('xlsx');
  let wb: any;
  try {
    wb = XLSX.read(bytes, {
      type: 'array',
      dense: true,
      cellFormula: false,
      cellHTML: false,
    });
  } catch (err: any) {
    throw new Error(`Malformed or corrupt spreadsheet file: ${err?.message || 'Unable to parse workbook'}`);
  }

  if (!wb || !Array.isArray(wb.SheetNames) || wb.SheetNames.length === 0) {
    throw new Error('Spreadsheet contains no worksheets.');
  }

  const sheets: ParsedSheetData[] = [];
  let totalRows = 0;

  for (const rawSheetName of wb.SheetNames) {
    const sheetName = String(rawSheetName || '').replace(/(__proto__|constructor|prototype)/gi, '').trim() || 'Sheet';
    const ws = wb.Sheets[rawSheetName];
    if (!ws) continue;

    const rawMatrix = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, raw: false });
    if (!rawMatrix || rawMatrix.length === 0) continue;

    const rawHeaders = rawMatrix[0] || [];
    const sheetHeaders = rawHeaders
      .map(String)
      .map((h) => h.replace(/(__proto__|constructor|prototype)/gi, '').trim());

    const rows: Record<string, any>[] = [];
    for (let i = 1; i < rawMatrix.length; i++) {
      const vals = rawMatrix[i];
      if (!vals || vals.every((v) => v === '' || v === undefined || v === null)) continue;
      const rawRow: Record<string, any> = {};
      sheetHeaders.forEach((h, idx) => {
        if (h) rawRow[h] = vals[idx] ?? '';
      });
      rows.push(sanitizeAndBuildSafeRow(rawRow));
      if (rows.length + totalRows > MAX_BULK_ROWS) {
        throw new Error(`Workbook exceeds maximum allowed rows per bulk batch (${MAX_BULK_ROWS}). Please split the file.`);
      }
    }

    totalRows += rows.length;
    sheets.push({
      sheetName,
      headers: sheetHeaders,
      rows,
    });
  }

  if (totalRows > MAX_BULK_ROWS) {
    throw new Error(`Workbook exceeds maximum allowed rows per bulk batch (${MAX_BULK_ROWS}). Please split the file.`);
  }

  return {
    fileName,
    sheets,
    totalRows,
  };
}

export async function parseBulkUploadedFile(file: File): Promise<ParsedBulkWorkbook> {
  const check = validateBulkFileMetadata(file);
  if (!check.valid) {
    throw new Error(check.error || 'Invalid file');
  }
  if (check.kind === 'csv') {
    const text = await file.text();
    const parsed = parseDelimitedText(text);
    if (parsed.rows.length > MAX_BULK_ROWS) {
      throw new Error(`CSV exceeds maximum allowed rows per bulk batch (${MAX_BULK_ROWS}). Please split the file.`);
    }
    return {
      fileName: file.name,
      sheets: [parsed],
      totalRows: parsed.rows.length,
    };
  }
  const buf = await file.arrayBuffer();
  return parseWorkbookBuffer(buf, file.name);
}

/**
 * Auto-maps workbook headers to canonical schema fields via exact header or alias match.
 */
export function buildAutoColumnMapping(
  headers: string[],
  fields: BulkFieldDefinition[]
): Record<string, string> {
  const normalizedHeaders = new Map<string, string>();
  headers.forEach((h) => {
    const nk = normalizeHeaderKey(h);
    if (nk && !normalizedHeaders.has(nk)) normalizedHeaders.set(nk, h);
  });

  const mapping: Record<string, string> = {};
  for (const field of fields) {
    const candidates = [field.key, field.header, ...field.aliases].map(normalizeHeaderKey);
    for (const c of candidates) {
      const hit = normalizedHeaders.get(c);
      if (hit) {
        mapping[field.key] = hit;
        break;
      }
    }
  }
  return mapping;
}

function readFieldValue(
  row: Record<string, any>,
  field: BulkFieldDefinition,
  customColumnMap?: Record<string, string>
): string {
  const stripLeadingApostropheIfNumeric = (raw: string): string => {
    // If Excel/CSV formula neutralization prepended an apostrophe like `'0123`, preserve string without turning into number,
    // only keeping legitimate text codes
    if (raw.startsWith("'") && !raw.startsWith("''")) {
      return raw.slice(1).trim();
    }
    return raw.trim();
  };

  if (customColumnMap && customColumnMap[field.key]) {
    const colName = customColumnMap[field.key];
    if (row[colName] !== undefined) {
      return stripLeadingApostropheIfNumeric(String(row[colName] ?? ''));
    }
  }

  const candidateKeys = [field.header, field.key, ...field.aliases];
  const rowEntries = Object.entries(row);
  for (const cand of candidateKeys) {
    if (row[cand] !== undefined) {
      return stripLeadingApostropheIfNumeric(String(row[cand] ?? ''));
    }
    const normCand = normalizeHeaderKey(cand);
    const match = rowEntries.find(([k]) => normalizeHeaderKey(k) === normCand);
    if (match && match[1] !== undefined) {
      return stripLeadingApostropheIfNumeric(String(match[1] ?? ''));
    }
  }
  return '';
}

function parseBoolFlag(raw: string, defaultValue: boolean): boolean {
  const val = raw.trim().toLowerCase();
  if (!val) return defaultValue;
  if (['false', '0', 'no', 'n', 'inactive', 'archived', 'disabled'].includes(val)) return false;
  if (['true', '1', 'yes', 'y', 'active', 'enabled'].includes(val)) return true;
  return defaultValue;
}

/**
 * Validates and stages combined Products + Services sheets or rows with duplicate handling & strict invariants.
 */
export function validateAndStageCatalogSheets(params: {
  sheets: ParsedSheetData[];
  existingProducts: Product[];
  duplicateMode: BulkDuplicateMode;
  customProductMap?: Record<string, string>;
  customServiceMap?: Record<string, string>;
}): CatalogStagingSummary {
  const { sheets, existingProducts, duplicateMode, customProductMap, customServiceMap } = params;

  const staged: StagedCatalogItem[] = [];
  const allErrors: BulkImportErrorRow[] = [];

  const existingById = new Map<string, Product>(existingProducts.map((p) => [p.id, p]));
  const existingBySku = new Map<string, Product>(
    existingProducts.filter((p) => p.sku).map((p) => [p.sku.trim().toLowerCase(), p])
  );
  const existingByBarcode = new Map<string, Product>(
    existingProducts.filter((p) => p.barcode).map((p) => [p.barcode.trim().toLowerCase(), p])
  );

  const seenSkus = new Set<string>();
  const seenBarcodes = new Set<string>();
  const seenIds = new Set<string>();

  let createCount = 0;
  let updateCount = 0;
  let skipCount = 0;

  for (const sheet of sheets) {
    const sheetLower = sheet.sheetName.trim().toLowerCase();
    const isServiceSheet = sheetLower.includes('service');
    const isProductSheet = sheetLower.includes('product');

    sheet.rows.forEach((rawRow, idx) => {
      const rowNumber = idx + 2;
      const rowErrors: BulkImportErrorRow[] = [];

      // Check every cell for dangerous executable formulas
      for (const [cellKey, cellVal] of Object.entries(rawRow)) {
        if (isDangerousFormulaPayload(cellVal)) {
          rowErrors.push({
            rowNumber,
            field: cellKey,
            message: 'Dangerous spreadsheet formula payload rejected for security.',
            rawValue: String(cellVal).slice(0, 60),
          });
        }
      }

      const rawTypeGuess =
        readFieldValue(rawRow, PRODUCT_CATALOG_FIELDS[0]) ||
        readFieldValue(rawRow, SERVICE_CATALOG_FIELDS[0]);
      const rawSacCandidate = readFieldValue(rawRow, SERVICE_CATALOG_FIELDS[6], customServiceMap);
      const rawHsnCandidate = readFieldValue(rawRow, PRODUCT_CATALOG_FIELDS[9], customProductMap);

      let itemType: 'PRODUCT' | 'SERVICE' = isServiceSheet
        ? 'SERVICE'
        : isProductSheet
        ? 'PRODUCT'
        : rawTypeGuess.trim().toUpperCase() === 'SERVICE'
        ? 'SERVICE'
        : rawSacCandidate && !rawHsnCandidate
        ? 'SERVICE'
        : 'PRODUCT';

      if (rawTypeGuess) {
        const upperType = rawTypeGuess.trim().toUpperCase();
        if (upperType === 'SERVICE' || upperType === 'PRODUCT') {
          itemType = upperType;
        } else {
          rowErrors.push({
            rowNumber,
            field: 'Item Type',
            message: `Invalid Item Type "${rawTypeGuess}". Use PRODUCT or SERVICE.`,
            rawValue: rawTypeGuess,
          });
        }
      }

      const fields = itemType === 'SERVICE' ? SERVICE_CATALOG_FIELDS : PRODUCT_CATALOG_FIELDS;
      const customMap = itemType === 'SERVICE' ? customServiceMap : customProductMap;
      const fMap = Object.fromEntries(fields.map((f) => [f.key, f])) as Record<string, BulkFieldDefinition>;

      const rawId = readFieldValue(rawRow, fMap.id, customMap);
      const sku = readFieldValue(rawRow, fMap.sku, customMap).toUpperCase();
      const name = readFieldValue(rawRow, fMap.name, customMap);
      const description = readFieldValue(rawRow, fMap.description, customMap);
      const categoryName =
        readFieldValue(rawRow, fMap.categoryName, customMap) ||
        (itemType === 'SERVICE' ? 'Services & Consulting' : 'General');
      const rawSellingPrice = readFieldValue(rawRow, fMap.sellingPrice, customMap);
      const rawGstRate = readFieldValue(rawRow, fMap.gstRate, customMap);
      const rawStatus = readFieldValue(rawRow, fMap.status, customMap);
      const isActive = parseBoolFlag(rawStatus, true);

      if (!sku) {
        rowErrors.push({
          rowNumber,
          field: itemType === 'SERVICE' ? 'Service Code / SKU' : 'SKU',
          message: 'SKU / Service Code is required.',
        });
      }
      if (!name) {
        rowErrors.push({
          rowNumber,
          field: itemType === 'SERVICE' ? 'Service Name' : 'Name',
          message: 'Item name is required.',
        });
      }

      const sellingPrice = Number(rawSellingPrice);
      if (!rawSellingPrice || !Number.isFinite(sellingPrice) || sellingPrice < 0) {
        rowErrors.push({
          rowNumber,
          field: itemType === 'SERVICE' ? 'Service Rate (₹)' : 'Selling Price',
          message: 'Selling price must be a valid non-negative number.',
          rawValue: rawSellingPrice,
        });
      }

      const gstRate = rawGstRate === '' ? (itemType === 'SERVICE' ? 18 : 5) : Number(rawGstRate);
      if (!Number.isFinite(gstRate) || !(ALLOWED_GST_SLABS as readonly number[]).includes(gstRate)) {
        rowErrors.push({
          rowNumber,
          field: 'GST Rate (%)',
          message: `GST Rate must be one of ${ALLOWED_GST_SLABS.join(', ')}%.`,
          rawValue: rawGstRate,
        });
      }

      // Duplicate & target lookup resolution
      let matchedExisting: Product | undefined;
      if (duplicateMode === 'UPDATE_BY_ID' && rawId) {
        matchedExisting = existingById.get(rawId);
      } else if (duplicateMode === 'UPDATE_BY_CODE' && sku) {
        matchedExisting = existingBySku.get(sku.toLowerCase());
      } else if (duplicateMode === 'CREATE_ONLY' || duplicateMode === 'SKIP_DUPLICATES') {
        matchedExisting =
          (rawId ? existingById.get(rawId) : undefined) ||
          (sku ? existingBySku.get(sku.toLowerCase()) : undefined);
      }

      if (rawId && seenIds.has(rawId)) {
        rowErrors.push({
          rowNumber,
          field: 'ID',
          message: `Duplicate ID "${rawId}" appears multiple times inside workbook.`,
          rawValue: rawId,
        });
      }
      if (sku && seenSkus.has(sku.toLowerCase())) {
        if (duplicateMode === 'SKIP_DUPLICATES') {
          skipCount++;
          staged.push({
            rowNumber,
            sheetName: sheet.sheetName,
            action: 'SKIP',
            itemType,
            errors: [],
            rawPreview: rawRow,
          });
          return;
        }
        rowErrors.push({
          rowNumber,
          field: 'SKU',
          message: `Duplicate SKU "${sku}" appears multiple times inside workbook.`,
          rawValue: sku,
        });
      }

      if (matchedExisting && duplicateMode === 'SKIP_DUPLICATES') {
        skipCount++;
        staged.push({
          rowNumber,
          sheetName: sheet.sheetName,
          action: 'SKIP',
          itemType,
          existingId: matchedExisting.id,
          errors: [],
          rawPreview: rawRow,
        });
        return;
      }

      if (matchedExisting && duplicateMode === 'CREATE_ONLY') {
        rowErrors.push({
          rowNumber,
          field: 'SKU',
          message: `SKU "${sku}" already exists in catalogue (switch Duplicate Mode to Update or Skip).`,
          rawValue: sku,
        });
      }

      let normalizedItem: (Omit<Product, 'id' | 'updatedAt'> & { id?: string }) | undefined;

      if (itemType === 'SERVICE') {
        const sacCode = readFieldValue(rawRow, fMap.sacCode, customMap);
        const unitRaw = (readFieldValue(rawRow, fMap.unit, customMap) || 'SERVICE').toUpperCase();
        const unit = ((ALLOWED_SERVICE_UNITS as readonly string[]).includes(unitRaw)
          ? unitRaw
          : 'SERVICE') as Product['unit'];

        if (sacCode && !/^\d{4,8}$/.test(sacCode)) {
          rowErrors.push({
            rowNumber,
            field: 'SAC Code',
            message: 'SAC Code must be 4 to 8 digits.',
            rawValue: sacCode,
          });
        }

        if (rowErrors.length === 0) {
          normalizedItem = {
            id: matchedExisting?.id || (rawId || undefined),
            itemType: 'SERVICE',
            sku,
            barcode: '',
            hsn: '',
            sacCode: sacCode || undefined,
            name,
            description: description || undefined,
            categoryId: matchedExisting?.categoryId || 'cat_services',
            categoryName,
            unit,
            costPrice: 0,
            sellingPrice: Math.round(sellingPrice * 100) / 100,
            gstRate,
            currentStock: 0,
            stockLevel: 0,
            minStockAlert: 0,
            reorderLevel: 0,
            trackInventory: false,
            isActive,
          };
        }
      } else {
        const barcode = readFieldValue(rawRow, fMap.barcode, customMap);
        const barcodeTypeRaw = (readFieldValue(rawRow, fMap.barcodeType, customMap) || 'EAN13').toUpperCase();
        const barcodeType = (['EAN13', 'EAN8', 'UPCA', 'UPCE', 'CODE128', 'CODE39', 'QR', 'INTERNAL'].includes(barcodeTypeRaw)
          ? barcodeTypeRaw
          : 'INTERNAL') as Product['barcodeType'];
        const brand = readFieldValue(rawRow, fMap.brand, customMap);
        const hsn = readFieldValue(rawRow, fMap.hsn, customMap);
        const unitRaw = (readFieldValue(rawRow, fMap.unit, customMap) || 'PCS').toUpperCase();
        const unit = ((ALLOWED_PRODUCT_UNITS as readonly string[]).includes(unitRaw)
          ? unitRaw
          : 'PCS') as Product['unit'];
        const rawCost = readFieldValue(rawRow, fMap.costPrice, customMap);
        const costPrice = rawCost === '' ? 0 : Number(rawCost);
        const rawStock = readFieldValue(rawRow, fMap.currentStock, customMap);
        const currentStock = rawStock === '' ? 0 : Number(rawStock);
        const rawMin = readFieldValue(rawRow, fMap.minStockAlert, customMap);
        const minStockAlert = rawMin === '' ? 5 : Number(rawMin);
        const rawReorder = readFieldValue(rawRow, fMap.reorderLevel, customMap);
        const reorderLevel = rawReorder === '' ? minStockAlert : Number(rawReorder);
        const rawTrack = readFieldValue(rawRow, fMap.trackInventory, customMap);
        const trackInventory = parseBoolFlag(rawTrack, true);
        const rawBranches = readFieldValue(rawRow, fMap.branchAvailability, customMap);
        const cleanedBranches = rawBranches
          ? sanitizeBranchAvailability(rawBranches.split(/[;,]/))
          : [];
        const branchAvailability = cleanedBranches.length > 0 ? cleanedBranches : undefined;

        if (!hsn) {
          rowErrors.push({
            rowNumber,
            field: 'HSN Code',
            message: 'HSN Code is required for physical products.',
          });
        }
        if (!Number.isFinite(costPrice) || costPrice < 0) {
          rowErrors.push({
            rowNumber,
            field: 'Cost Price',
            message: 'Cost Price must be a valid non-negative number.',
            rawValue: rawCost,
          });
        }
        if (!Number.isFinite(currentStock) || currentStock < 0) {
          rowErrors.push({
            rowNumber,
            field: 'Opening / Current Stock',
            message: 'Stock must be a valid non-negative number.',
            rawValue: rawStock,
          });
        }
        if (barcode) {
          const bcCheck = validateBarcodeValue(barcode, barcodeType);
          if (!bcCheck.valid) {
            rowErrors.push({
              rowNumber,
              field: 'Barcode',
              message: bcCheck.error || 'Invalid barcode format.',
              rawValue: barcode,
            });
          } else {
            const lowerBc = barcode.toLowerCase();
            if (seenBarcodes.has(lowerBc)) {
              rowErrors.push({
                rowNumber,
                field: 'Barcode',
                message: `Duplicate barcode "${barcode}" inside workbook.`,
                rawValue: barcode,
              });
            } else {
              const dupBcProd = existingByBarcode.get(lowerBc);
              if (dupBcProd && dupBcProd.id !== matchedExisting?.id) {
                rowErrors.push({
                  rowNumber,
                  field: 'Barcode',
                  message: `Barcode "${barcode}" is already assigned to "${dupBcProd.name}" (${dupBcProd.sku}).`,
                  rawValue: barcode,
                });
              }
            }
          }
        }

        if (rowErrors.length === 0) {
          if (barcode) seenBarcodes.add(barcode.toLowerCase());
          normalizedItem = {
            id: matchedExisting?.id || (rawId || undefined),
            itemType: 'PRODUCT',
            sku,
            barcode,
            barcodeType,
            barcodeSource: barcode ? 'MANUAL' : undefined,
            hsn,
            name,
            description: description || undefined,
            brand: brand || undefined,
            categoryId: matchedExisting?.categoryId || 'cat_general',
            categoryName,
            unit,
            costPrice: Math.round(costPrice * 100) / 100,
            sellingPrice: Math.round(sellingPrice * 100) / 100,
            gstRate,
            currentStock,
            stockLevel: currentStock,
            minStockAlert: Math.max(0, minStockAlert),
            reorderLevel: Math.max(0, reorderLevel),
            trackInventory,
            branchAvailability,
            isActive,
          };
        }
      }

      if (rawId) seenIds.add(rawId);
      if (sku) seenSkus.add(sku.toLowerCase());

      if (rowErrors.length > 0 || !normalizedItem) {
        allErrors.push(...rowErrors);
        staged.push({
          rowNumber,
          sheetName: sheet.sheetName,
          action: 'ERROR',
          itemType,
          errors: rowErrors,
          rawPreview: rawRow,
        });
      } else {
        const action = matchedExisting ? 'UPDATE' : 'CREATE';
        if (action === 'UPDATE') updateCount++;
        else createCount++;
        staged.push({
          rowNumber,
          sheetName: sheet.sheetName,
          action,
          itemType,
          existingId: matchedExisting?.id,
          normalized: normalizedItem,
          errors: [],
          rawPreview: rawRow,
        });
      }
    });
  }

  return {
    totalRows: staged.length,
    createCount,
    updateCount,
    skipCount,
    errorCount: staged.filter((s) => s.action === 'ERROR').length,
    staged,
    errors: allErrors,
  };
}

/**
 * Forces text cell type (`t: 's'`, format `@`) on code/identifier columns in an XLSX sheet
 * so Excel never strips leading zeros from SKU, Barcode, HSN, SAC, Phone, or Account numbers.
 */
function buildProtectedWorksheet(
  XLSX: typeof import('xlsx'),
  rows: Record<string, any>[],
  headers: string[],
  textHeaders: Set<string>
) {
  const safeRows = rows.map((row) => {
    const out: Record<string, any> = {};
    for (const h of headers) {
      const val = row[h] ?? '';
      if (textHeaders.has(h)) {
        out[h] = sanitizeSpreadsheetCell(val === '' ? '' : String(val));
      } else {
        out[h] = sanitizeSpreadsheetCell(val);
      }
    }
    return out;
  });

  const ws = XLSX.utils.json_to_sheet(safeRows, { header: headers });

  // Apply explicit string cell formatting for leading-zero code columns
  const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');
  for (let c = range.s.c; c <= range.e.c; c++) {
    const headerName = headers[c];
    if (!textHeaders.has(headerName)) continue;
    for (let r = range.s.r + 1; r <= range.e.r; r++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      if (cell) {
        cell.t = 's';
        cell.v = cell.v === undefined || cell.v === null ? '' : String(cell.v);
        cell.z = '@';
      }
    }
  }

  ws['!cols'] = headers.map((h) => ({ wch: Math.max(h.length + 4, 16) }));
  return ws;
}

function productToProductExportRow(p: Product): Record<string, any> {
  return {
    'Item Type': 'PRODUCT',
    ID: p.id,
    SKU: p.sku || '',
    Barcode: p.barcode || '',
    'Barcode Type': p.barcodeType || 'EAN13',
    Name: p.name,
    Description: p.description || '',
    Brand: p.brand || '',
    Category: p.categoryName || '',
    'HSN Code': p.hsn || '',
    Unit: p.unit || 'PCS',
    'Cost Price': Number(p.costPrice || 0),
    'Selling Price': Number(p.sellingPrice || 0),
    'GST Rate (%)': Number(p.gstRate || 0),
    'Opening / Current Stock': Number(p.currentStock || 0),
    'Min Stock Alert': Number(p.minStockAlert ?? 5),
    'Reorder Level': Number(p.reorderLevel ?? p.minStockAlert ?? 5),
    'Track Inventory': p.trackInventory !== false ? 'TRUE' : 'FALSE',
    Status: p.isActive !== false ? 'ACTIVE' : 'INACTIVE',
    'Branch Availability': Array.isArray(p.branchAvailability) ? p.branchAvailability.join('; ') : '',
    'Updated At': p.updatedAt || '',
  };
}

function serviceToServiceExportRow(p: Product): Record<string, any> {
  return {
    'Item Type': 'SERVICE',
    ID: p.id,
    'Service Code / SKU': p.sku || '',
    'Service Name': p.name,
    Description: p.description || '',
    Category: p.categoryName || 'Services & Consulting',
    'SAC Code': p.sacCode || '',
    'Billing Unit / Basis': p.unit || 'SERVICE',
    'Service Rate (₹)': Number(p.sellingPrice || 0),
    'GST Rate (%)': Number(p.gstRate || 0),
    Status: p.isActive !== false ? 'ACTIVE' : 'INACTIVE',
  };
}

/**
 * Generates an Excel workbook (.xlsx buffer) for Products & Services matching exact filter scope.
 * Worksheet 1: "Products", Worksheet 2: "Services" (no physical inventory columns on Services).
 */
export async function buildCatalogExcelWorkbookBuffer(
  items: Product[],
  scope: CatalogExportScope = 'ALL'
): Promise<{ buffer: Uint8Array; filename: string; productCount: number; serviceCount: number }> {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();

  const productItems = items.filter((i) => i.itemType !== 'SERVICE');
  const serviceItems = items.filter((i) => i.itemType === 'SERVICE');

  const productHeaders = PRODUCT_CATALOG_FIELDS.map((f) => f.header);
  const productTextCols = new Set(PRODUCT_CATALOG_FIELDS.filter((f) => f.isTextCode).map((f) => f.header));

  const serviceHeaders = SERVICE_CATALOG_FIELDS.map((f) => f.header);
  const serviceTextCols = new Set(SERVICE_CATALOG_FIELDS.filter((f) => f.isTextCode).map((f) => f.header));

  if (scope === 'ALL' || scope === 'PRODUCT') {
    const prodWs = buildProtectedWorksheet(
      XLSX,
      productItems.map(productToProductExportRow),
      productHeaders,
      productTextCols
    );
    XLSX.utils.book_append_sheet(wb, prodWs, 'Products');
  }

  if (scope === 'ALL' || scope === 'SERVICE') {
    const svcWs = buildProtectedWorksheet(
      XLSX,
      serviceItems.map(serviceToServiceExportRow),
      serviceHeaders,
      serviceTextCols
    );
    XLSX.utils.book_append_sheet(wb, svcWs, 'Services');
  }

  const dateStamp = new Date().toISOString().slice(0, 10);
  const suffix = scope === 'PRODUCT' ? 'Products_' : scope === 'SERVICE' ? 'Services_' : '';
  const filename = `Whalecy_Catalogue_${suffix}${dateStamp}.xlsx`;

  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return {
    buffer: new Uint8Array(out),
    filename,
    productCount: scope === 'SERVICE' ? 0 : productItems.length,
    serviceCount: scope === 'PRODUCT' ? 0 : serviceItems.length,
  };
}

export function triggerBlobDownload(data: BlobPart, mimeType: string, filename: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([data], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportCatalogToExcel(
  items: Product[],
  scope: CatalogExportScope = 'ALL'
): Promise<{ filename: string; productCount: number; serviceCount: number }> {
  const result = await buildCatalogExcelWorkbookBuffer(items, scope);
  triggerBlobDownload(
    result.buffer as unknown as BlobPart,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    result.filename
  );
  return {
    filename: result.filename,
    productCount: result.productCount,
    serviceCount: result.serviceCount,
  };
}

export function buildCatalogCsvContent(items: Product[], scope: CatalogExportScope = 'ALL'): {
  content: string;
  filename: string;
  count: number;
} {
  const dateStamp = new Date().toISOString().slice(0, 10);
  if (scope === 'SERVICE') {
    const svcs = items.filter((i) => i.itemType === 'SERVICE');
    const headers = SERVICE_CATALOG_FIELDS.map((f) => f.header);
    const lines = [
      headers.map(formatCsvCell).join(','),
      ...svcs.map((s) => {
        const row = serviceToServiceExportRow(s);
        return headers.map((h) => formatCsvCell(row[h])).join(',');
      }),
    ];
    return {
      content: '\uFEFF' + lines.join('\r\n'),
      filename: `Whalecy_Catalogue_Services_${dateStamp}.csv`,
      count: svcs.length,
    };
  }

  const targetItems = scope === 'PRODUCT' ? items.filter((i) => i.itemType !== 'SERVICE') : items;
  const combinedHeaders = [...PRODUCT_CATALOG_FIELDS.map((f) => f.header), 'SAC Code'];
  const lines = [
    combinedHeaders.map(formatCsvCell).join(','),
    ...targetItems.map((item) => {
      if (item.itemType === 'SERVICE') {
        const row = {
          'Item Type': 'SERVICE',
          ID: item.id,
          SKU: item.sku || '',
          Barcode: '',
          'Barcode Type': '',
          Name: item.name,
          Description: item.description || '',
          Brand: '',
          Category: item.categoryName || 'Services & Consulting',
          'HSN Code': '',
          Unit: item.unit || 'SERVICE',
          'Cost Price': 0,
          'Selling Price': Number(item.sellingPrice || 0),
          'GST Rate (%)': Number(item.gstRate || 0),
          'Opening / Current Stock': 0,
          'Min Stock Alert': 0,
          'Reorder Level': 0,
          'Track Inventory': 'FALSE',
          Status: item.isActive !== false ? 'ACTIVE' : 'INACTIVE',
          'Branch Availability': '',
          'Updated At': item.updatedAt || '',
          'SAC Code': item.sacCode || '',
        };
        return combinedHeaders.map((h) => formatCsvCell((row as any)[h])).join(',');
      }
      const row = { ...productToProductExportRow(item), 'SAC Code': '' };
      return combinedHeaders.map((h) => formatCsvCell((row as any)[h])).join(',');
    }),
  ];
  const suffix = scope === 'PRODUCT' ? 'Products_' : '';
  return {
    content: '\uFEFF' + lines.join('\r\n'),
    filename: `Whalecy_Catalogue_${suffix}${dateStamp}.csv`,
    count: targetItems.length,
  };
}

export function exportCatalogToCsv(items: Product[], scope: CatalogExportScope = 'ALL'): {
  filename: string;
  count: number;
} {
  const { content, filename, count } = buildCatalogCsvContent(items, scope);
  triggerBlobDownload(content, 'text/csv;charset=utf-8;', filename);
  return { filename, count };
}

export async function downloadCatalogImportTemplate(format: 'xlsx' | 'csv' = 'xlsx'): Promise<string> {
  if (format === 'csv') {
    const headers = [...PRODUCT_CATALOG_FIELDS.map((f) => f.header), 'SAC Code'];
    const prodRow = { ...PRODUCT_SAMPLE_ROW, 'SAC Code': '' };
    const svcRow = {
      'Item Type': 'SERVICE',
      ID: '',
      SKU: SERVICE_SAMPLE_ROW['Service Code / SKU'],
      Barcode: '',
      'Barcode Type': '',
      Name: SERVICE_SAMPLE_ROW['Service Name'],
      Description: SERVICE_SAMPLE_ROW.Description,
      Brand: '',
      Category: SERVICE_SAMPLE_ROW.Category,
      'HSN Code': '',
      Unit: SERVICE_SAMPLE_ROW['Billing Unit / Basis'],
      'Cost Price': 0,
      'Selling Price': SERVICE_SAMPLE_ROW['Service Rate (₹)'],
      'GST Rate (%)': SERVICE_SAMPLE_ROW['GST Rate (%)'],
      'Opening / Current Stock': 0,
      'Min Stock Alert': 0,
      'Reorder Level': 0,
      'Track Inventory': 'FALSE',
      Status: 'ACTIVE',
      'Branch Availability': '',
      'Updated At': '',
      'SAC Code': SERVICE_SAMPLE_ROW['SAC Code'],
    };
    const csv = [
      headers.map(formatCsvCell).join(','),
      headers.map((h) => formatCsvCell((prodRow as any)[h])).join(','),
      headers.map((h) => formatCsvCell((svcRow as any)[h])).join(','),
    ].join('\r\n');
    const filename = 'Whalecy_Catalogue_Import_Template.csv';
    triggerBlobDownload('\uFEFF' + csv, 'text/csv;charset=utf-8;', filename);
    return filename;
  }

  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  const productHeaders = PRODUCT_CATALOG_FIELDS.map((f) => f.header);
  const productTextCols = new Set(PRODUCT_CATALOG_FIELDS.filter((f) => f.isTextCode).map((f) => f.header));
  const serviceHeaders = SERVICE_CATALOG_FIELDS.map((f) => f.header);
  const serviceTextCols = new Set(SERVICE_CATALOG_FIELDS.filter((f) => f.isTextCode).map((f) => f.header));

  const prodWs = buildProtectedWorksheet(XLSX, [PRODUCT_SAMPLE_ROW], productHeaders, productTextCols);
  const svcWs = buildProtectedWorksheet(XLSX, [SERVICE_SAMPLE_ROW], serviceHeaders, serviceTextCols);
  const guideWs = XLSX.utils.aoa_to_sheet([
    ['Whalecy — Product & Service Catalogue Import Guide'],
    ['Worksheet', 'Purpose', 'Required Fields', 'Important Rules'],
    ['Products', 'Physical inventory items with barcodes & HSN', 'SKU, Name, HSN Code, Selling Price', 'GST Rate must be 0, 5, 12, 18, or 28. Keep leading zeros as Text.'],
    ['Services', 'Non-inventory services with SAC & billing unit', 'Service Code / SKU, Service Name, Service Rate (₹)', 'No stock, barcode, or HSN required. Inventory tracking is disabled automatically.'],
    ['Security', 'Organization isolation & formula protection', 'All columns', 'Workbook organization_id columns are ignored; imports bind strictly to active tenant.'],
  ]);
  guideWs['!cols'] = [{ wch: 16 }, { wch: 42 }, { wch: 40 }, { wch: 64 }];

  XLSX.utils.book_append_sheet(wb, prodWs, 'Products');
  XLSX.utils.book_append_sheet(wb, svcWs, 'Services');
  XLSX.utils.book_append_sheet(wb, guideWs, 'Guide');

  const filename = 'Whalecy_Catalogue_Import_Template.xlsx';
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  triggerBlobDownload(
    new Uint8Array(out) as unknown as BlobPart,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename
  );
  return filename;
}

export async function downloadEntityBulkTemplate(
  entityType: BulkImportEntityType,
  format: 'xlsx' | 'csv' = 'xlsx'
): Promise<string> {
  if (entityType === 'PRODUCTS') {
    return downloadCatalogImportTemplate(format);
  }
  const schema = BULK_ENTITY_SCHEMAS[entityType];
  const headers = schema.fields.map((f) => f.header);
  const textCols = new Set(schema.fields.filter((f) => f.isTextCode).map((f) => f.header));

  if (format === 'csv') {
    const csv = [
      headers.map(formatCsvCell).join(','),
      headers.map((h) => formatCsvCell(schema.sampleRow[h] ?? '')).join(','),
    ].join('\r\n');
    const filename = `Whalecy_${entityType}_Template.csv`;
    triggerBlobDownload('\uFEFF' + csv, 'text/csv;charset=utf-8;', filename);
    return filename;
  }

  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  const ws = buildProtectedWorksheet(XLSX, [schema.sampleRow], headers, textCols);
  XLSX.utils.book_append_sheet(wb, ws, entityType.slice(0, 31));
  const filename = `Whalecy_${entityType}_Template.xlsx`;
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  triggerBlobDownload(
    new Uint8Array(out) as unknown as BlobPart,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename
  );
  return filename;
}

export async function exportEntityRecordsToExcel(params: {
  entityType: BulkImportEntityType;
  rows: Record<string, any>[];
  filenamePrefix: string;
}): Promise<string> {
  const XLSX = await import('xlsx');
  const schema = BULK_ENTITY_SCHEMAS[params.entityType];
  const headers = schema.fields.map((f) => f.header);
  const textCols = new Set(schema.fields.filter((f) => f.isTextCode).map((f) => f.header));

  const mappedRows = params.rows.map((r) => {
    const out: Record<string, any> = {};
    schema.fields.forEach((f) => {
      out[f.header] = r[f.key] ?? r[f.header] ?? '';
    });
    return out;
  });

  const wb = XLSX.utils.book_new();
  const ws = buildProtectedWorksheet(XLSX, mappedRows, headers, textCols);
  XLSX.utils.book_append_sheet(wb, ws, params.entityType.slice(0, 31));
  const dateStamp = new Date().toISOString().slice(0, 10);
  const filename = `${params.filenamePrefix}_${dateStamp}.xlsx`;
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  triggerBlobDownload(
    new Uint8Array(out) as unknown as BlobPart,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename
  );
  return filename;
}

export function buildBulkErrorReportCsv(errors: BulkImportErrorRow[]): string {
  const headers = ['Row Number', 'Field', 'Error Message', 'Raw Value'];
  const lines = [
    headers.map(formatCsvCell).join(','),
    ...errors.map((e) =>
      [e.rowNumber, e.field, e.message, e.rawValue || ''].map(formatCsvCell).join(',')
    ),
  ];
  return '\uFEFF' + lines.join('\r\n');
}
