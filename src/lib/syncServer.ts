/**
 * SLATE POS — Authoritative Server-Side Sync Replay & Incremental Pull Engine
 * Shared by Vercel Serverless Functions (/api/sync-push, /api/sync-pull) and Express (server.ts).
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { hasAnyPermission, hasPermission, type GranularPermission } from './permissions.js';
import { validateBarcodeValue } from './subdomain.js';
import { ACCT_COLUMNS, SELECT_COLUMNS } from './supabase/columns.js';
import { isAllowedCorsOrigin } from './cors.js';
import {
  sanitizeBranchAvailability,
  validateBranchAvailabilityForActor,
} from './productBranchAvailability.js';
import { isPermanentValidationError, sortOutboxItemsByDependencyOrder } from './store/outboxEngine.js';

export interface SyncPushItemInput {
  id?: string;
  eventType: string;
  entityId: string;
  payload: any;
  branchId?: string;
  idempotencyKey?: string;
  expectedVersion?: number;
  expectedUpdatedAt?: string;
}

export interface SyncConflictRecord {
  id: string;
  entityId?: string;
  eventType?: string;
  code: 'FORBIDDEN' | 'CONFLICT' | 'VALIDATION_ERROR' | 'DB_ERROR';
  error: string;
  serverRecord?: any;
}

export class SyncPullCursorError extends Error {
  public readonly statusCode = 400;
  public readonly code = 'INVALID_CURSOR';
  constructor(message: string) {
    super(message);
    this.name = 'SyncPullCursorError';
  }
}

export class SyncPullServiceError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly correlationId: string;
  constructor(statusCode: number, code: string, message: string, correlationId: string) {
    super(message);
    this.name = 'SyncPullServiceError';
    this.statusCode = statusCode;
    this.code = code;
    this.correlationId = correlationId;
  }
}

export class SyncPushServiceError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly correlationId: string;
  constructor(statusCode: number, code: string, message: string, correlationId: string) {
    super(message);
    this.name = 'SyncPushServiceError';
    this.statusCode = statusCode;
    this.code = code;
    this.correlationId = correlationId;
  }
}

export function createSyncCorrelationId(prefix: string = 'sync'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

const SYNC_CORE_TABLES = new Set([
  'products',
  'customers',
  'suppliers',
  'quotations',
  'expenses',
  'sales',
]);

function isSyncRelationMissingError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || err.details || '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache') ||
    (msg.includes('relation') && msg.includes('does not exist'))
  );
}

function isSyncColumnMismatchError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const status = Number(err.status || err.statusCode || 0);
  const msg = String(err.message || err.details || '').toLowerCase();
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    status === 400 ||
    msg.includes('does not exist') ||
    msg.includes('could not find the')
  );
}

export function classifySyncFailureStatus(err: any): { status: number; code: string; message: string } {
  const code = String(err?.code || 'DB_ERROR');
  const message = String(err?.message || 'Database error during incremental sync');
  const lower = message.toLowerCase();
  if (isSyncRelationMissingError(err) || isSyncColumnMismatchError(err)) {
    return { status: 503, code, message };
  }
  if (
    lower.includes('fetch failed') ||
    lower.includes('econnrefused') ||
    lower.includes('timeout') ||
    lower.includes('network') ||
    lower.includes('unavailable')
  ) {
    return { status: 503, code, message };
  }
  if (code === '42501' || lower.includes('permission denied') || lower.includes('row-level security')) {
    return { status: 403, code, message };
  }
  return { status: 500, code, message };
}

export function logSyncDiagnostic(
  level: 'warn' | 'error',
  details: {
    correlationId: string;
    operation: string;
    orgId: string;
    table?: string;
    code?: string;
    message: string;
  }
): void {
  const line = JSON.stringify({
    service: 'slate-sync-api',
    timestamp: new Date().toISOString(),
    ...details,
  });
  if (level === 'error') console.error(line);
  else console.warn(line);
}

export function resolveSyncPushHttpStatus(result: {
  processedIds: string[];
  conflicts: SyncConflictRecord[];
}): number {
  if (result.processedIds.length > 0 && result.conflicts.length > 0) {
    return 207;
  }
  if (result.processedIds.length === 0 && result.conflicts.length > 0) {
    if (result.conflicts.every((c) => c.code === 'CONFLICT')) return 409;
    if (result.conflicts.every((c) => c.code === 'VALIDATION_ERROR')) return 400;
    if (result.conflicts.every((c) => c.code === 'FORBIDDEN')) return 403;
    if (result.conflicts.some((c) => c.code === 'DB_ERROR')) {
      const hasSchemaOrConnErr = result.conflicts.some((c) => {
        const msg = String(c.error || '').toLowerCase();
        return (
          msg.includes('schema') ||
          msg.includes('could not find') ||
          msg.includes('fetch') ||
          msg.includes('unavailable') ||
          msg.includes('timeout')
        );
      });
      return hasSchemaOrConnErr ? 503 : 500;
    }
    return 400;
  }
  return 200;
}

const EVENT_PERMISSIONS: Record<string, GranularPermission[]> = {
  SALE_CREATED: ['POS_CHECKOUT', 'INVOICES_CREATE'],
  REFUND_RECORDED: ['REFUNDS_CREATE'],
  PAYMENT_ALLOCATED: ['PAYMENTS_COLLECT'],
  STOCK_ADJUSTED: ['INVENTORY_ADJUST', 'PRODUCTS_EDIT'],
  CUSTOMER_CREATED: ['CUSTOMERS_CREATE', 'CUSTOMERS_EDIT'],
  CUSTOMER_UPSERTED: ['CUSTOMERS_CREATE', 'CUSTOMERS_EDIT'],
  CUSTOMER_DELETED: ['CUSTOMERS_DELETE'],
  SUPPLIER_UPSERTED: ['SUPPLIERS_MANAGE'],
  SUPPLIER_DELETED: ['SUPPLIERS_MANAGE'],
  PRODUCT_UPSERTED: ['PRODUCTS_CREATE', 'PRODUCTS_EDIT'],
  PRODUCT_DELETED: ['PRODUCTS_EDIT'],
  QUOTATION_UPSERTED: ['QUOTES_CREATE', 'QUOTES_EDIT'],
  QUOTATION_DELETED: ['QUOTES_DELETE'],
  EXPENSE_UPSERTED: ['EXPENSES_MANAGE'],
  EXPENSE_DELETED: ['EXPENSES_MANAGE'],
  PREFERENCES_UPSERTED: [],
  CUSTOMER_RECEIPT_CREATED: ['PAYMENTS_COLLECT'],
  CUSTOMER_RECEIPT_REVERSED: ['REFUNDS_APPROVE', 'PAYMENTS_COLLECT'],
  BANK_ACCOUNT_UPSERTED: ['BANKING_MANAGE'],
  BANK_TX_CREATED: ['BANKING_MANAGE'],
  CREDIT_NOTE_UPSERTED: ['CREDIT_NOTES_MANAGE'],
  PO_UPSERTED: ['PURCHASE_ORDERS_MANAGE'],
  GRN_CREATED: ['GOODS_RECEIPTS_MANAGE'],
  SUPPLIER_BILL_UPSERTED: ['SUPPLIER_BILLS_MANAGE'],
  SUPPLIER_PAYMENT_UPSERTED: ['SUPPLIER_BILLS_MANAGE'],
  SUPPLIER_PAYMENT_REVERSED: ['SUPPLIER_BILLS_MANAGE', 'JOURNAL_MANAGE'],
  DEBIT_NOTE_UPSERTED: ['DEBIT_NOTES_MANAGE'],
};

function sanitizeBranchId(raw: string | null | undefined): string | null {
  if (!raw || raw === 'ALL' || raw === 'main-branch') return null;
  return raw;
}

export function isAllowedSyncOrigin(origin: string | undefined): boolean {
  return isAllowedCorsOrigin(origin);
}

const SYNC_TABLE_COLUMNS: Record<string, string> = {
  products: SELECT_COLUMNS.products,
  customers: SELECT_COLUMNS.customers,
  suppliers: SELECT_COLUMNS.suppliers,
  quotations: SELECT_COLUMNS.quotations,
  expenses: SELECT_COLUMNS.expenses,
  sales: SELECT_COLUMNS.sales,
  bank_accounts: SELECT_COLUMNS.bankAccounts,
  bank_transactions: SELECT_COLUMNS.bankTransactions,
  credit_notes: SELECT_COLUMNS.creditNotes,
  purchase_orders: SELECT_COLUMNS.purchaseOrders,
  supplier_bills: SELECT_COLUMNS.supplierBills,
  supplier_payments: SELECT_COLUMNS.supplierPayments,
  customer_receipts: SELECT_COLUMNS.customerReceipts,
  debit_notes: ACCT_COLUMNS.debitNoteHeader,
};

export async function checkOptimisticVersion(
  supabase: SupabaseClient,
  table: string,
  id: string,
  orgId: string,
  expectedVersion?: number,
  expectedUpdatedAt?: string
): Promise<{ conflict: boolean; serverRecord?: any }> {
  if ((!expectedVersion && !expectedUpdatedAt) || !id) return { conflict: false };
  const cols = SYNC_TABLE_COLUMNS[table] || 'id, organization_id, version, updated_at';
  const { data } = await supabase
    .from(table)
    .select(cols)
    .eq('id', id)
    .eq('organization_id', orgId)
    .maybeSingle();

  if (data && typeof (data as any).version === 'number' && expectedVersion && (data as any).version > expectedVersion) {
    return { conflict: true, serverRecord: data };
  }
  if (data && expectedUpdatedAt && typeof (data as any).updated_at === 'string') {
    const serverMs = Date.parse((data as any).updated_at);
    const expectedMs = Date.parse(expectedUpdatedAt);
    if (Number.isFinite(serverMs) && Number.isFinite(expectedMs) && serverMs > expectedMs) {
      return { conflict: true, serverRecord: data };
    }
  }
  return { conflict: false };
}

export async function applySyncPushItems(params: {
  supabase: SupabaseClient;
  orgId: string;
  defaultBranchId: string | null;
  role?: string | null;
  actorId?: string | null;
  actorAuthUserId?: string | null;
  actorName?: string | null;
  deviceId?: string;
  items: SyncPushItemInput[];
}): Promise<{
  processedIds: string[];
  conflicts: SyncConflictRecord[];
  serverTimestamp: string;
  correlationId: string;
  partial: boolean;
  failedCount: number;
}> {
  const {
    supabase,
    orgId,
    defaultBranchId,
    role,
    actorId,
    actorAuthUserId,
    actorName,
    deviceId = 'web_terminal',
    items,
  } = params;

  const correlationId = createSyncCorrelationId('syncp');
  const now = new Date().toISOString();
  const processedIds: string[] = [];
  const conflicts: SyncConflictRecord[] = [];

  const orderedItems = sortOutboxItemsByDependencyOrder(items || []);

  try {
    for (const item of orderedItems) {
    const itemId = item.id || `sync_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const eventType = String(item.eventType || 'GENERIC_EVENT');
    const entityId = String(item.entityId || 'unknown');
    const idempotencyKey = item.idempotencyKey || `${eventType}_${entityId}`;
    const requiredPerms = EVENT_PERMISSIONS[eventType];

    if (requiredPerms && requiredPerms.length > 0 && !hasAnyPermission(role, requiredPerms)) {
      conflicts.push({
        id: itemId,
        entityId,
        eventType,
        code: 'FORBIDDEN',
        error: `Role ${role || 'UNKNOWN'} lacks permission for ${eventType}.`,
      });
      continue;
    }

    try {
      const payload = item.payload || {};
      const scopedBranchId = sanitizeBranchId(payload.branchId || item.branchId || defaultBranchId);

      if (eventType === 'SALE_CREATED' && payload?.id) {
        const mappedItems = (payload.items || []).map((it: any, idx: number) => {
          const itemType = (it.product?.itemType || it.itemType) === 'SERVICE' ? 'SERVICE' : 'PRODUCT';
          return {
            id: it.id || `si_${payload.id}_${idx}`,
            productId: it.product?.id || it.productId,
            sku: it.product?.sku || it.sku || '',
            productName: it.product?.name || it.productName || 'Item',
            itemType,
            hsn: itemType === 'SERVICE' ? '' : (it.product?.hsn || it.hsn || '0000'),
            sacCode: itemType === 'SERVICE' ? (it.product?.sacCode || it.sacCode || null) : null,
            trackInventory: itemType === 'SERVICE' ? false : it.product?.trackInventory !== false,
            quantity: Number(it.quantity || 1),
            unitPrice: Number(it.unitPrice || it.product?.sellingPrice || 0),
            discount: Number(it.discountAmount || 0),
            taxableAmount: Number(it.taxableAmount || 0),
            gstRate: Number(it.product?.gstRate || it.gstRate || 0),
            cgst: Number(it.cgstAmount || 0),
            sgst: Number(it.sgstAmount || 0),
            igst: Number(it.igstAmount || 0),
            total: Number(it.total || 0),
          };
        });
        const paidTotal = (payload.payments || [])
          .filter((p: any) => p.method !== 'CREDIT')
          .reduce((sum: number, p: any) => sum + Number(p.amount || 0), 0);

        const { data: saleData, error: saleErr } = await supabase.rpc('process_sale_atomic', {
          p_sale_json: {
            id: payload.id,
            idempotencyKey: payload.idempotencyKey || idempotencyKey,
            invoiceNumber: payload.invoiceNumber,
            receiptNumber: payload.receiptNumber,
            organizationId: orgId,
            branchId: scopedBranchId,
            cashierId: payload.cashierId || actorId || 'system',
            cashierName: payload.cashierName || actorName || 'Cashier',
            terminalCode: payload.terminalCode || deviceId,
            customerId: payload.customerId || '',
            customerName: payload.customerName || 'Walk-in Customer',
            customerPhone: payload.customerPhone || '',
            customerGstin: payload.customerGstin || '',
            subtotal: Number(payload.subtotal || 0),
            totalDiscount: Number(payload.discountTotal || 0),
            cgst: Number(payload.cgstTotal || 0),
            sgst: Number(payload.sgstTotal || 0),
            igst: Number(payload.igstTotal || 0),
            totalTax: Number((payload.cgstTotal || 0) + (payload.sgstTotal || 0) + (payload.igstTotal || 0)),
            roundingAdjustment: Number(payload.roundOff || 0),
            grandTotal: Number(payload.grandTotal || 0),
            amountPaid: paidTotal,
            paymentStatus: payload.paymentStatus || 'PAID',
            primaryPaymentMethod: payload.payments?.[0]?.method || 'CASH',
            isOfflineCreated: Boolean(payload.isOfflineCreated),
          },
          p_items_json: mappedItems,
          p_payments_json: payload.payments || [],
        });
        if (saleErr) {
          const code =
            String((saleErr as any).code || '') === '22023' || isPermanentValidationError(saleErr.message)
              ? 'VALIDATION_ERROR'
              : 'DB_ERROR';
          conflicts.push({ id: itemId, entityId, eventType, code, error: saleErr.message });
          continue;
        }
        const rpcRes = saleData as Record<string, any> | null;
        const validStatus = rpcRes && (rpcRes.status === 'SUCCESS' || rpcRes.status === 'ALREADY_EXISTS');
        if (!rpcRes || !validStatus || rpcRes.sale_id !== payload.id) {
          conflicts.push({
            id: itemId,
            entityId,
            eventType,
            code: 'DB_ERROR',
            error: `Database sale confirmation mismatch: expected ${payload.id}, got ${rpcRes?.sale_id ?? 'null'}`,
          });
          continue;
        }
        const requiresGl = Number(rpcRes.grand_total ?? payload.grandTotal ?? 0) > 0;
        const hasJournalEntryId =
          typeof rpcRes.journal_entry_id === 'string' && rpcRes.journal_entry_id.trim().length > 0;
        const glConfirmed = rpcRes.gl_posted === true && (!requiresGl || hasJournalEntryId);
        if (!glConfirmed) {
          conflicts.push({
            id: itemId,
            entityId,
            eventType,
            code: 'DB_ERROR',
            error: `Sale ${payload.id} saved without confirmed General Ledger posting (gl_posted=${String(rpcRes.gl_posted)}, journal_entry_id=${String(rpcRes.journal_entry_id ?? 'null')}).`,
          });
          continue;
        }
      } else if (eventType === 'REFUND_RECORDED' && payload?.id) {
        const { error: refErr } = await supabase.rpc('process_refund_atomic', {
          p_refund_json: payload,
        });
        if (refErr) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: refErr.message });
          continue;
        }
      } else if (eventType === 'PAYMENT_ALLOCATED' && payload?.customerId) {
        const { error: payErr } = await supabase.rpc('process_customer_payment_atomic', {
          p_payment_json: {
            ...payload,
            organizationId: orgId,
            idempotencyKey,
          },
        });
        if (payErr) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: payErr.message });
          continue;
        }
      } else if ((eventType === 'CUSTOMER_CREATED' || eventType === 'CUSTOMER_UPSERTED') && payload?.id) {
        const check = await checkOptimisticVersion(supabase, 'customers', payload.id, orgId, item.expectedVersion, item.expectedUpdatedAt);
        if (check.conflict) {
          conflicts.push({
            id: itemId,
            entityId,
            eventType,
            code: 'CONFLICT',
            error: 'Customer was modified on another device.',
            serverRecord: check.serverRecord,
          });
          continue;
        }
        const { error } = await supabase.from('customers').upsert(
          {
            id: payload.id,
            organization_id: orgId,
            branch_id: scopedBranchId,
            name: payload.name,
            company_name: payload.companyName || null,
            phone: payload.phone,
            email: payload.email || null,
            gstin: payload.gstin || null,
            address: payload.address || null,
            shipping_address: payload.shippingAddress || null,
            city: payload.city || null,
            state: payload.state || 'Karnataka',
            credit_limit: Number(payload.creditLimit ?? 25000),
            current_receivable_balance: Number(payload.currentReceivableBalance ?? 0),
            total_orders_count: Number(payload.totalOrdersCount ?? 0),
            deleted_at: null,
          },
          { onConflict: 'id' }
        );
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if (eventType === 'CUSTOMER_DELETED') {
        const { error } = await supabase
          .from('customers')
          .update({ deleted_at: now })
          .eq('id', entityId)
          .eq('organization_id', orgId);
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if (eventType === 'SUPPLIER_UPSERTED' && payload?.id) {
        const check = await checkOptimisticVersion(supabase, 'suppliers', payload.id, orgId, item.expectedVersion, item.expectedUpdatedAt);
        if (check.conflict) {
          conflicts.push({
            id: itemId,
            entityId,
            eventType,
            code: 'CONFLICT',
            error: 'Supplier was modified on another device.',
            serverRecord: check.serverRecord,
          });
          continue;
        }
        const { error } = await supabase.from('suppliers').upsert(
          {
            id: payload.id,
            organization_id: orgId,
            name: payload.name,
            contact_person: payload.contactPerson || null,
            phone: payload.phone,
            email: payload.email || null,
            gstin: payload.gstin || null,
            address: payload.address || null,
            city: payload.city || null,
            state: payload.state || 'Karnataka',
            opening_balance: Number(payload.openingBalance ?? 0),
            current_payable_balance: Number(payload.currentPayableBalance ?? payload.outstandingBalance ?? 0),
            category: payload.category || null,
            is_active: payload.status ? payload.status === 'ACTIVE' : true,
            deleted_at: null,
          },
          { onConflict: 'id' }
        );
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if (eventType === 'SUPPLIER_DELETED') {
        const { error } = await supabase
          .from('suppliers')
          .update({ is_active: false, deleted_at: now })
          .eq('id', entityId)
          .eq('organization_id', orgId);
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if (eventType === 'PRODUCT_UPSERTED' && payload?.id) {
        const itemType: 'PRODUCT' | 'SERVICE' = payload.itemType === 'SERVICE' ? 'SERVICE' : 'PRODUCT';
        const cleanName = String(payload.name || '').trim();
        const cleanSku = String(payload.sku || '').trim();
        const cleanBarcode = payload.barcode ? String(payload.barcode).trim() : '';
        const sellingPrice = Number(payload.sellingPrice ?? 0);
        const costPrice = Number(payload.costPrice ?? 0);
        const gstRate = Number(payload.gstRate ?? 0);

        if (!cleanName || !cleanSku) {
          conflicts.push({
            id: itemId,
            entityId,
            eventType,
            code: 'VALIDATION_ERROR',
            error: 'Item name and SKU/code are required.',
          });
          continue;
        }
        if (Number.isNaN(sellingPrice) || sellingPrice < 0 || Number.isNaN(costPrice) || costPrice < 0 || Number.isNaN(gstRate) || gstRate < 0) {
          conflicts.push({
            id: itemId,
            entityId,
            eventType,
            code: 'VALIDATION_ERROR',
            error: 'Prices and tax rates must be valid non-negative numbers.',
          });
          continue;
        }
        if (cleanBarcode) {
          const bcCheck = validateBarcodeValue(cleanBarcode, payload.barcodeType);
          if (!bcCheck.valid) {
            conflicts.push({
              id: itemId,
              entityId,
              eventType,
              code: 'VALIDATION_ERROR',
              error: bcCheck.error || 'Invalid barcode format.',
            });
            continue;
          }
          // Check organization-scoped barcode uniqueness
          const { data: dupBarcode } = await supabase
            .from('products')
            .select('id, name, sku')
            .eq('organization_id', orgId)
            .eq('barcode', bcCheck.normalized)
            .neq('id', payload.id)
            .is('deleted_at', null)
            .limit(1)
            .maybeSingle();
          if (dupBarcode) {
            conflicts.push({
              id: itemId,
              entityId,
              eventType,
              code: 'CONFLICT',
              error: `Barcode "${bcCheck.normalized}" is already assigned to "${dupBarcode.name}" (${dupBarcode.sku}).`,
              serverRecord: dupBarcode,
            });
            continue;
          }
        }

        const check = await checkOptimisticVersion(supabase, 'products', payload.id, orgId, item.expectedVersion, item.expectedUpdatedAt);
        if (check.conflict) {
          conflicts.push({
            id: itemId,
            entityId,
            eventType,
            code: 'CONFLICT',
            error: 'Product was modified on another device.',
            serverRecord: check.serverRecord,
          });
          continue;
        }

        const isService = itemType === 'SERVICE';
        const sanitizedBranches = sanitizeBranchAvailability(payload.branchAvailability);
        if (sanitizedBranches.length > 0) {
          const { data: orgStores } = await supabase
            .from('stores')
            .select('id, organization_id, is_active')
            .eq('organization_id', orgId);
          const branchValidation = validateBranchAvailabilityForActor({
            branchAvailability: sanitizedBranches,
            organizationId: orgId,
            orgBranches: (orgStores || []).map((s: any) => ({
              id: s.id,
              organizationId: s.organization_id,
              isActive: s.is_active !== false,
            })),
            actor: role ? { role: role as any, branchId: defaultBranchId || '' } : null,
          });
          if (!branchValidation.valid) {
            const errMsg = (branchValidation as { valid: false; error: string }).error;
            conflicts.push({
              id: itemId,
              entityId,
              eventType,
              code: 'VALIDATION_ERROR',
              error: errMsg,
            });
            continue;
          }
        }

        const hasExplicitBranchArray = Array.isArray(payload.branchAvailability);
        const buildProductRow = (includeExtendedCols: boolean, includeCategoryId: boolean): Record<string, any> => {
          const row: Record<string, any> = {
            id: payload.id,
            organization_id: orgId,
            branch_id: scopedBranchId,
            sku: cleanSku,
            barcode: cleanBarcode || (isService ? null : cleanSku),
            hsn: isService ? null : (payload.hsn || '0000'),
            name: cleanName,
            category_id: includeCategoryId ? (payload.categoryId || null) : null,
            category_name: payload.categoryName || 'General',
            unit: payload.unit || (isService ? 'SERVICE' : 'PCS'),
            cost_price: costPrice,
            selling_price: sellingPrice,
            gst_rate: gstRate,
            current_stock: isService ? 0 : Number(payload.currentStock ?? payload.stockLevel ?? 0),
            min_stock_threshold: isService ? 0 : Number(payload.minStockAlert ?? 5),
            is_active: payload.isActive ?? true,
            deleted_at: null,
            updated_at: now,
          };
          if (includeExtendedCols) {
            row.item_type = itemType;
            row.description = payload.description || null;
            row.brand = payload.brand || null;
            row.sac_code = isService ? (payload.sacCode || payload.hsn || null) : null;
            row.barcode_type = cleanBarcode ? (payload.barcodeType || 'EAN13') : null;
            row.barcode_source = cleanBarcode ? (payload.barcodeSource || 'MANUAL') : null;
            row.track_inventory = isService ? false : payload.trackInventory !== false;
            row.reorder_level = isService ? 0 : Number(payload.reorderLevel ?? payload.minStockAlert ?? 5);
            if (hasExplicitBranchArray) {
              row.branch_availability = sanitizedBranches;
            }
            row.image_url = payload.imageUrl || null;
          }
          return row;
        };

        let { error } = await supabase.from('products').upsert(buildProductRow(true, true), { onConflict: 'id' });
        if (error && String(error.code) === '23503' && String(error.message || '').includes('category_id')) {
          const retry = await supabase.from('products').upsert(buildProductRow(true, false), { onConflict: 'id' });
          error = retry.error;
        }
        if (error && (String(error.code) === '42703' || String(error.code) === 'PGRST204') && !isService) {
          const retry = await supabase.from('products').upsert(buildProductRow(false, false), { onConflict: 'id' });
          error = retry.error;
        }
        if (error) {
          const isDup = String(error.code) === '23505';
          const isVal = ['23502', '23503', '23514', '22P02'].includes(String(error.code || ''));
          conflicts.push({
            id: itemId,
            entityId,
            eventType,
            code: isDup ? 'CONFLICT' : isVal ? 'VALIDATION_ERROR' : 'DB_ERROR',
            error: error.message,
          });
          continue;
        }

        if (cleanBarcode) {
          try {
            await supabase
              .from('product_barcodes')
              .update({ is_primary: false })
              .eq('organization_id', orgId)
              .eq('product_id', payload.id)
              .neq('barcode_value', cleanBarcode);
            await supabase.from('product_barcodes').upsert(
              {
                organization_id: orgId,
                product_id: payload.id,
                barcode_value: cleanBarcode,
                barcode_type: (payload.barcodeType || 'EAN13').toUpperCase(),
                is_primary: true,
              },
              { onConflict: 'organization_id,barcode_value' }
            );
          } catch {
            // Ignore if product_barcodes migration hasn't run yet
          }
        }
      } else if (eventType === 'PRODUCT_DELETED') {
        const { error } = await supabase
          .from('products')
          .update({ is_active: false, deleted_at: now })
          .eq('id', entityId)
          .eq('organization_id', orgId);
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if (eventType === 'STOCK_ADJUSTED' && payload?.productId) {
        const { error: prodErr } = await supabase
          .from('products')
          .update({ current_stock: Number(payload.newBalance ?? 0) })
          .eq('id', payload.productId)
          .eq('organization_id', orgId);
        if (prodErr) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: prodErr.message });
          continue;
        }
        if (payload.movement?.id) {
          await supabase.from('stock_movements').upsert(
            {
              id: payload.movement.id,
              organization_id: orgId,
              branch_id: scopedBranchId || 'br_blr_01',
              product_id: payload.productId,
              product_name: payload.movement.productName || 'Product',
              sku: payload.movement.sku || '',
              type: payload.movement.type === 'RECEIPT' ? 'PURCHASE' : payload.movement.type || 'ADJUSTMENT',
              quantity_change: Number(payload.movement.quantityChange || 0),
              new_balance: Number(payload.newBalance ?? 0),
              reference_id: payload.movement.referenceId || 'ADJ',
              notes: payload.movement.notes || '',
              performed_by: payload.movement.performedBy || actorName || 'System',
              idempotency_key: idempotencyKey,
            },
              { onConflict: 'id', ignoreDuplicates: true }
          );
        }
      } else if (eventType === 'QUOTATION_UPSERTED' && payload?.id) {
        const check = await checkOptimisticVersion(supabase, 'quotations', payload.id, orgId, item.expectedVersion, item.expectedUpdatedAt);
        if (check.conflict) {
          conflicts.push({
            id: itemId,
            entityId,
            eventType,
            code: 'CONFLICT',
            error: 'Quotation was modified on another device.',
            serverRecord: check.serverRecord,
          });
          continue;
        }
        const { error } = await supabase.from('quotations').upsert(
          {
            id: payload.id,
            idempotency_key: idempotencyKey,
            quote_number: payload.quoteNumber,
            organization_id: orgId,
            branch_id: scopedBranchId,
            quote_type: payload.quoteType || 'ONE_TIME',
            customer_id: payload.customerId || null,
            customer_name: payload.customerName,
            company_name: payload.companyName || null,
            customer_email: payload.customerEmail || null,
            customer_phone: payload.customerPhone || null,
            customer_gstin: payload.customerGstin || null,
            billing_address: payload.billingAddress || null,
            shipping_address: payload.shippingAddress || null,
            date: payload.date || payload.quoteDate || now.slice(0, 10),
            valid_until: payload.expiryDate || payload.validUntil || now,
            reference_number: payload.referenceNumber || null,
            salesperson: payload.salesperson || null,
            project_name: payload.projectName || null,
            subject: payload.subject || null,
            items: payload.items || [],
            subtotal: Number(payload.subtotal || 0),
            discount_total: Number(payload.discountTotal || 0),
            adjustment: Number(payload.adjustment || 0),
            taxable_total: Number(payload.taxableTotal || payload.subtotal || 0),
            cgst_total: Number(payload.cgstTotal || 0),
            sgst_total: Number(payload.sgstTotal || 0),
            igst_total: Number(payload.igstTotal || 0),
            tax_amount: Number((payload.cgstTotal || 0) + (payload.sgstTotal || 0) + (payload.igstTotal || 0)),
            round_off: Number(payload.roundOff || 0),
            grand_total: Number(payload.grandTotal || 0),
            status: payload.status || 'DRAFT',
            notes: payload.notes || null,
            terms_and_conditions: payload.termsAndConditions || null,
            email_recipients: payload.emailRecipients || [],
            pdf_template: payload.pdfTemplate || null,
            linked_invoice_id: payload.linkedInvoiceId || null,
            linked_invoice_number: payload.linkedInvoiceNumber || null,
            custom_fields: payload.customFields || {},
            activities: payload.activities || [],
            deleted_at: null,
          },
          { onConflict: 'id' }
        );
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if (eventType === 'QUOTATION_DELETED') {
        const { error } = await supabase
          .from('quotations')
          .update({ deleted_at: now })
          .eq('id', entityId)
          .eq('organization_id', orgId);
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if (eventType === 'EXPENSE_UPSERTED' && payload?.id) {
        const check = await checkOptimisticVersion(supabase, 'expenses', payload.id, orgId, item.expectedVersion, item.expectedUpdatedAt);
        if (check.conflict) {
          conflicts.push({
            id: itemId,
            entityId,
            eventType,
            code: 'CONFLICT',
            error: 'Expense was modified on another device.',
            serverRecord: check.serverRecord,
          });
          continue;
        }
        const { error } = await supabase.from('expenses').upsert(
          {
            id: payload.id,
            idempotency_key: idempotencyKey,
            organization_id: orgId,
            branch_id: scopedBranchId,
            category: payload.category,
            amount: Number(payload.amount || 0),
            gst_paid: Number(payload.gstPaid || 0),
            is_gst_input_eligible: Boolean(payload.isGstInputEligible),
            paid_to: payload.vendor,
            payment_mode: payload.paymentMode || 'CASH',
            receipt_ref: payload.invoiceRef || null,
            notes: payload.notes || null,
            recorded_by: actorName || 'Admin',
            date: payload.date || now.slice(0, 10),
            deleted_at: null,
          },
          { onConflict: 'id' }
        );
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if (eventType === 'EXPENSE_DELETED') {
        const { error } = await supabase
          .from('expenses')
          .update({ deleted_at: now })
          .eq('id', entityId)
          .eq('organization_id', orgId);
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if (eventType === 'PREFERENCES_UPSERTED' && payload) {
        const prefUserId = String(payload.userId || actorId || 'default').trim() || 'default';
        const { data: existingPref } = await supabase
          .from('user_preferences')
          .select('id, auth_user_id')
          .eq('organization_id', orgId)
          .eq('user_id', prefUserId)
          .maybeSingle();

        const resolvedAuthUserId = isValidUuid(payload.authUserId)
          ? String(payload.authUserId).trim()
          : isValidUuid(actorAuthUserId)
          ? String(actorAuthUserId).trim()
          : isValidUuid(prefUserId)
          ? prefUserId
          : isValidUuid(existingPref?.auth_user_id)
          ? String(existingPref.auth_user_id).trim()
          : null;

        const prefId =
          String(existingPref?.id || payload.id || `${orgId}_${prefUserId}`).trim() ||
          `${orgId}_${prefUserId}`;

        const { error } = await supabase.from('user_preferences').upsert(
          {
            id: prefId,
            organization_id: orgId,
            auth_user_id: resolvedAuthUserId,
            user_id: prefUserId,
            quote_preferences:
              payload.quotePreferences && typeof payload.quotePreferences === 'object'
                ? payload.quotePreferences
                : {},
            custom_preferences:
              payload.customPreferences && typeof payload.customPreferences === 'object'
                ? payload.customPreferences
                : {},
            drafts: payload.drafts && typeof payload.drafts === 'object' ? payload.drafts : {},
            fiscal_year: payload.fiscalYear ? String(payload.fiscalYear).slice(0, 32) : null,
            updated_at: now,
          },
          { onConflict: 'organization_id,user_id' }
        );
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if (eventType === 'BANK_ACCOUNT_UPSERTED' && payload?.id) {
        const { error } = await supabase.from('bank_accounts').upsert({
          id: payload.id,
          organization_id: orgId,
          branch_id: scopedBranchId,
          account_name: payload.accountName,
          account_holder_name: payload.accountHolderName || payload.accountName,
          account_number: payload.accountNumber || 'CASH',
          bank_name: payload.bankName || 'Cash Drawer',
          ifsc_code: payload.ifscCode || 'CASH',
          branch_name: payload.branchName || null,
          account_type: payload.accountType || 'CURRENT',
          opening_balance: Number(payload.openingBalance || 0),
          current_balance: Number(payload.currentBalance || 0),
          is_primary: Boolean(payload.isPrimary),
          status: payload.status || 'ACTIVE',
          notes: payload.notes || null,
          updated_at: now,
        });
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if (eventType === 'BANK_TX_CREATED' && payload?.id) {
        const rawType = String(payload.type || 'DEPOSIT');
        const dbType: 'DEPOSIT' | 'WITHDRAWAL' | 'TRANSFER' = rawType.includes('TRANSFER')
          ? 'TRANSFER'
          : rawType.includes('WITHDRAWAL') || rawType === 'REVERSAL'
            ? 'WITHDRAWAL'
            : 'DEPOSIT';
        const { error } = await supabase.from('bank_transactions').upsert({
          id: payload.id,
          transaction_number: payload.transactionNumber || payload.id.toUpperCase(),
          organization_id: orgId,
          branch_id: scopedBranchId,
          bank_account_id: payload.bankAccountId || payload.accountId,
          bank_account_name: payload.bankAccountName || payload.accountName || 'Bank Account',
          type: dbType,
          amount: Number(payload.amount || 0),
          balance_before: Number(payload.balanceBefore || 0),
          balance_after: Number(payload.balanceAfter || 0),
          transaction_date: payload.transactionDate || now.slice(0, 10),
          reference_number: payload.referenceNumber || null,
          description: payload.description || null,
          category: payload.category || rawType,
          payee_payer: payload.payeePayer || null,
          status: payload.status === 'REVERSED' ? 'REVERSED' : 'COMPLETED',
          reversal_reason: payload.reversalReason || null,
          reversed_at: payload.reversedAt || null,
          reversal_transaction_id: payload.reversalTransactionId || null,
          transfer_to_account_id: payload.transferToAccountId || null,
          transfer_from_account_id: payload.transferFromAccountId || null,
          initiated_by: payload.initiatedBy || actorName || 'System',
        });
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if ((eventType === 'CUSTOMER_RECEIPT_CREATED' || eventType === 'CUSTOMER_RECEIPT_REVERSED') && payload?.id) {
        const rawMethod = String(payload.paymentMethod || 'CASH').toUpperCase();
        const dbMethod = ['CASH', 'UPI', 'CARD', 'BANK', 'CHEQUE', 'NEFT/RTGS'].includes(rawMethod) ? rawMethod : 'BANK';
        const { error } = await supabase.from('customer_receipts').upsert({
          id: payload.id,
          receipt_number: payload.receiptNumber || payload.id.toUpperCase(),
          organization_id: orgId,
          branch_id: scopedBranchId,
          customer_id: payload.customerId,
          customer_name: payload.customerName,
          amount: Number(payload.amount || 0),
          allocated_amount: Number(payload.allocatedAmount || 0),
          unallocated_advance: Number(payload.unallocatedAdvance || 0),
          payment_method: dbMethod,
          bank_account_id: payload.bankAccountId || null,
          bank_account_name: payload.bankAccountName || null,
          receipt_date: payload.receiptDate || now.slice(0, 10),
          reference_number: payload.referenceNumber || null,
          notes: payload.notes || null,
          allocations: Array.isArray(payload.allocations) ? payload.allocations : [],
          status: payload.status === 'REVERSED' ? 'REVERSED' : 'COMPLETED',
          reversal_reason: payload.reversalReason || null,
          reversed_at: payload.reversedAt || null,
          reversed_by: payload.reversedBy || null,
          journal_entry_id: payload.journalEntryId || null,
          journal_number: payload.journalNumber || null,
          idempotency_key: idempotencyKey,
          created_by: payload.createdBy || actorId || 'system',
          created_by_name: payload.createdByName || actorName || 'Staff',
          updated_at: now,
        });
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if (eventType === 'SUPPLIER_BILL_UPSERTED' && payload?.id) {
        const dbStatus = payload.status === 'UNPAID' ? 'PENDING' : payload.status || 'PENDING';
        const { error } = await supabase.from('supplier_bills').upsert({
          id: payload.id,
          bill_number: payload.billNumber,
          organization_id: orgId,
          branch_id: scopedBranchId,
          purchase_order_id: payload.purchaseOrderId || null,
          po_number: payload.poNumber || null,
          supplier_id: payload.supplierId,
          supplier_name: payload.supplierName,
          supplier_gstin: payload.supplierGstin || null,
          bill_date: payload.billDate || now.slice(0, 10),
          due_date: payload.dueDate || null,
          subtotal: Number(payload.subtotal || 0),
          taxable_total: Number(payload.taxableTotal || 0),
          gst_total: Number(payload.gstTotal || 0),
          discount_total: Number(payload.discountTotal || 0),
          additional_charges: Number(payload.additionalCharges || 0),
          total_amount: Number(payload.totalAmount || 0),
          paid_amount: Number(payload.paidAmount || 0),
          outstanding_amount: Number(payload.outstandingAmount || 0),
          status: dbStatus,
          notes: payload.notes || payload.supplierInvoiceNumber || null,
          idempotency_key: idempotencyKey,
          updated_at: now,
        });
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if ((eventType === 'SUPPLIER_PAYMENT_UPSERTED' || eventType === 'SUPPLIER_PAYMENT_REVERSED') && payload?.id) {
        const rawMethod = String(payload.paymentMethod || 'BANK').toUpperCase();
        const dbMethod = ['CASH', 'UPI', 'CARD', 'BANK', 'CHEQUE', 'NEFT/RTGS'].includes(rawMethod) ? rawMethod : 'BANK';
        const { error } = await supabase.from('supplier_payments').upsert({
          id: payload.id,
          payment_number: payload.paymentNumber,
          organization_id: orgId,
          branch_id: scopedBranchId,
          supplier_id: payload.supplierId,
          supplier_name: payload.supplierName,
          supplier_bill_id: payload.supplierBillId || null,
          bill_number: payload.billNumber || null,
          amount: Number(payload.amount || 0),
          payment_method: dbMethod,
          bank_account_id: payload.bankAccountId || null,
          bank_account_name: payload.bankAccountName || null,
          payment_date: payload.paymentDate || now.slice(0, 10),
          reference_number: payload.referenceNumber || null,
          notes: payload.notes || null,
          allocated_bills: Array.isArray(payload.allocatedBills) ? payload.allocatedBills : [],
          is_advance: Boolean(payload.isAdvance),
          status: payload.status === 'REVERSED' ? 'REVERSED' : 'COMPLETED',
          reversal_reason: payload.reversalReason || null,
          reversed_at: payload.reversedAt || null,
          reversed_by: payload.reversedBy || null,
          idempotency_key: idempotencyKey,
          created_by: payload.createdBy || actorId || 'system',
          created_by_name: payload.createdByName || actorName || 'Staff',
        });
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if (eventType === 'DEBIT_NOTE_UPSERTED' && payload?.id) {
        const cgst = Number(payload.cgstTotal || 0);
        const sgst = Number(payload.sgstTotal || 0);
        const igst = Number(payload.igstTotal || 0);
        const { error } = await supabase.from('debit_notes').upsert({
          id: payload.id,
          debit_note_number: payload.debitNoteNumber,
          organization_id: orgId,
          branch_id: scopedBranchId,
          supplier_id: payload.supplierId,
          supplier_name: payload.supplierName,
          supplier_gstin: payload.supplierGstin || null,
          supplier_bill_id: payload.supplierBillId || null,
          bill_number: payload.billNumber || null,
          subtotal: Number(payload.taxableTotal || 0),
          taxable_total: Number(payload.taxableTotal || 0),
          cgst_total: cgst,
          sgst_total: sgst,
          igst_total: igst,
          gst_total: cgst + sgst + igst,
          total_debit_amount: Number(payload.totalAmount || 0),
          reason: payload.reason || 'Purchase Return',
          notes: payload.notes || null,
          status: payload.status || 'ISSUED',
          reduce_inventory: Boolean(payload.deductInventory),
          issue_date: payload.issueDate || now.slice(0, 10),
          journal_entry_id: payload.journalEntryId || null,
          journal_number: payload.journalNumber || null,
          approved_by: payload.approvedBy || null,
          approved_by_name: payload.approvedByName || null,
          approved_at: payload.approvedAt || null,
          cancelled_by: payload.cancelledBy || null,
          cancelled_at: payload.cancelledAt || null,
          cancel_reason: payload.cancelReason || null,
          idempotency_key: idempotencyKey,
          created_by: payload.createdBy || actorId || 'system',
          created_by_name: payload.createdByName || actorName || 'Staff',
          updated_at: now,
        });
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if (eventType === 'CREDIT_NOTE_UPSERTED' && payload?.id) {
        const { error } = await supabase.from('credit_notes').upsert({
          id: payload.id,
          credit_note_number: payload.creditNoteNumber,
          organization_id: orgId,
          branch_id: scopedBranchId,
          customer_id: payload.customerId,
          customer_name: payload.customerName,
          customer_gstin: payload.customerGstin || null,
          invoice_id: payload.originalSaleId || payload.invoiceId || null,
          invoice_number: payload.originalInvoiceNumber || payload.invoiceNumber || null,
          subtotal: Number(payload.subtotal || 0),
          taxable_total: Number(payload.taxableTotal || 0),
          cgst_total: Number(payload.cgstTotal || 0),
          sgst_total: Number(payload.sgstTotal || 0),
          igst_total: Number(payload.igstTotal || 0),
          total_tax: Number(payload.totalTax || 0),
          total_credit_amount: Number(payload.totalCreditAmount ?? payload.creditAmount ?? 0),
          allocated_amount: Number(payload.allocatedAmount || 0),
          remaining_amount: Number(payload.remainingAmount || 0),
          reason: payload.reason,
          notes: payload.notes || null,
          status: payload.status === 'PENDING_APPROVAL' ? 'DRAFT' : payload.status,
          restock_inventory: payload.restockInventory !== false,
          idempotency_key: idempotencyKey,
          created_by: payload.createdBy || actorId || 'system',
          created_by_name: payload.createdByName || actorName || null,
          issue_date: payload.issueDate || payload.date || null,
          updated_at: now,
        });
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if (eventType === 'PO_UPSERTED' && payload?.id) {
        const { error } = await supabase.from('purchase_orders').upsert({
          id: payload.id,
          po_number: payload.poNumber,
          organization_id: orgId,
          branch_id: scopedBranchId,
          supplier_id: payload.supplierId,
          supplier_name: payload.supplierName,
          supplier_gstin: payload.supplierGstin || null,
          order_date: payload.orderDate || now.slice(0, 10),
          expected_delivery_date: payload.expectedDeliveryDate || null,
          subtotal: Number(payload.subtotal || 0),
          tax_total: Number(payload.taxTotal || 0),
          discount_total: Number(payload.discountTotal || 0),
          additional_charges: Number(payload.additionalCharges || 0),
          grand_total: Number(payload.grandTotal || 0),
          received_total: Number(payload.receivedTotal || 0),
          status: payload.status || 'ORDERED',
          notes: payload.notes || null,
          idempotency_key: idempotencyKey,
          created_by: payload.createdBy || actorId || 'system',
          created_by_name: payload.createdByName || actorName || null,
          updated_at: now,
        });
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      } else if (eventType === 'GRN_CREATED' && payload?.id) {
        const { error } = await supabase.from('goods_receipts').upsert({
          id: payload.id,
          grn_number: payload.grnNumber,
          organization_id: orgId,
          branch_id: scopedBranchId,
          purchase_order_id: payload.purchaseOrderId || null,
          po_number: payload.poNumber || null,
          supplier_id: payload.supplierId,
          supplier_name: payload.supplierName,
          received_date: payload.receivedDate || payload.receiptDate || now.slice(0, 10),
          received_by: payload.receivedBy || actorId || 'system',
          received_by_name: payload.receivedByName || actorName || null,
          notes: payload.notes || null,
        });
        if (error) {
          conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: error.message });
          continue;
        }
      }

      // Record synced event in outbox ledger for cross-device pull telemetry
      const { error: outboxErr } = await supabase.from('sync_outbox_events').upsert(
        {
          id: itemId,
          organization_id: orgId,
          branch_id: scopedBranchId,
          device_id: deviceId,
          idempotency_key: idempotencyKey,
          event_type: eventType,
          entity_id: entityId,
          payload: payload || {},
          status: 'SYNCED',
          ingested_at: now,
        },
        { onConflict: 'organization_id,idempotency_key', ignoreDuplicates: true }
      );

      if (outboxErr) {
        conflicts.push({ id: itemId, entityId, eventType, code: 'DB_ERROR', error: outboxErr.message });
      } else {
        processedIds.push(item.id || itemId);
      }
    } catch (err: any) {
      logSyncDiagnostic('error', {
        correlationId,
        operation: `push:${eventType}`,
        orgId,
        code: String(err?.code || 'DB_ERROR'),
        message: err?.message || 'Unexpected sync ingestion error',
      });
      conflicts.push({
        id: itemId,
        entityId,
        eventType,
        code: 'DB_ERROR',
        error: err?.message || 'Unexpected sync ingestion error',
      });
    }
  }

  if (conflicts.length > 0) {
    logSyncDiagnostic('warn', {
      correlationId,
      operation: 'push:batch_summary',
      orgId,
      code: processedIds.length > 0 ? 'PARTIAL_BATCH' : conflicts[0]?.code || 'SYNC_FAILED',
      message: `processed=${processedIds.length}, failed=${conflicts.length}`,
    });
  }

  return {
    processedIds,
    conflicts,
    serverTimestamp: now,
    correlationId,
    partial: processedIds.length > 0 && conflicts.length > 0,
    failedCount: conflicts.length,
  };
  } catch (outerErr: any) {
    if (outerErr instanceof SyncPushServiceError) throw outerErr;
    const classified = classifySyncFailureStatus(outerErr);
    logSyncDiagnostic('error', {
      correlationId,
      operation: 'push:batch_fatal',
      orgId,
      code: classified.code,
      message: classified.message,
    });
    throw new SyncPushServiceError(
      classified.status,
      classified.code,
      `Outbox sync failed: ${classified.message}`,
      correlationId
    );
  }
}

export async function pullIncrementalSyncData(params: {
  supabase: SupabaseClient;
  orgId: string;
  role?: string | null;
  since?: string;
}): Promise<{
  serverTimestamp: string;
  events: any[];
  entities: Record<string, any[]>;
  partial: boolean;
  cursorAdvanceAllowed: boolean;
  warnings: string[];
  correlationId: string;
}> {
  const { supabase, orgId, role, since } = params;
  const correlationId = createSyncCorrelationId('sync');

  try {

  if (since !== undefined && since !== null && String(since).trim() !== '') {
    const trimmed = String(since).trim();
    const parsedMs = Date.parse(trimmed);
    if (Number.isNaN(parsedMs) || !/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
      throw new SyncPullCursorError('Invalid `since` ISO timestamp parameter.');
    }
  }

  const serverTimestamp = new Date().toISOString();
  const warnings: string[] = [];

  let evQuery = supabase
    .from('sync_outbox_events')
    .select(SELECT_COLUMNS.syncOutboxEvents)
    .eq('organization_id', orgId)
    .order('ingested_at', { ascending: true })
    .limit(500);
  if (since && String(since).trim()) {
    evQuery = evQuery.gt('ingested_at', String(since).trim());
  }

  const { data: events, error: evErr } = await evQuery;
  if (evErr) {
    const classified = classifySyncFailureStatus(evErr);
    logSyncDiagnostic('error', {
      correlationId,
      operation: 'pull:sync_outbox_events',
      orgId,
      table: 'sync_outbox_events',
      code: classified.code,
      message: classified.message,
    });
    throw new SyncPullServiceError(
      classified.status,
      classified.code,
      `Failed to load sync_outbox_events: ${classified.message}`,
      correlationId
    );
  }

  const entities: Record<string, any[]> = {};

  const pullTable = async (
    key: string,
    table: string,
    perm: GranularPermission,
    tsCol: string = 'updated_at'
  ) => {
    if (role && !hasPermission(role, perm)) return;
    const isCore = SYNC_CORE_TABLES.has(table);
    const cols = SYNC_TABLE_COLUMNS[table] || 'id, organization_id, updated_at';

    const runPagedQuery = async (projection: string) => {
      const pageSize = 500;
      const rows: any[] = [];
      let from = 0;

      while (true) {
        let q: any = supabase
          .from(table)
          .select(projection)
          .eq('organization_id', orgId);
        const supportsRange = typeof q.range === 'function';
        if (supportsRange) {
          q = q.range(from, from + pageSize - 1);
        } else if (typeof q.limit === 'function') {
          q = q.limit(pageSize);
        }
        if (since && String(since).trim()) q = q.gt(tsCol, String(since).trim());
        const res = await q;
        if (res.error) return { data: null, error: res.error };
        const batch = Array.isArray(res.data) ? res.data : [];
        rows.push(...batch);
        if (!supportsRange || batch.length < pageSize) break;
        from += pageSize;
      }
      return { data: rows, error: null };
    };

    let { data, error } = await runPagedQuery(cols);

    if (error && table === 'products' && isSyncColumnMismatchError(error) && !isSyncRelationMissingError(error)) {
      warnings.push('products: fell back to legacy projection pending latest schema migration.');
      logSyncDiagnostic('warn', {
        correlationId,
        operation: 'pull:products_legacy_fallback',
        orgId,
        table: 'products',
        code: String(error.code || '42703'),
        message: error.message || 'Retried products sync with legacy projection',
      });
      const fallback = await runPagedQuery(SELECT_COLUMNS.productsLegacy);
      data = fallback.data;
      error = fallback.error;
    }

    if (error) {
      if (!isCore && isSyncRelationMissingError(error)) {
        const code = String(error.code || 'PGRST205');
        warnings.push(`${table}: table unmigrated (${code})`);
        logSyncDiagnostic('warn', {
          correlationId,
          operation: `pull:${table}`,
          orgId,
          table,
          code,
          message: error.message || `Optional sync table "${table}" is missing.`,
        });
        entities[key] = [];
        return;
      }

      const classified = classifySyncFailureStatus(error);
      logSyncDiagnostic('error', {
        correlationId,
        operation: `pull:${table}`,
        orgId,
        table,
        code: classified.code,
        message: classified.message,
      });
      throw new SyncPullServiceError(
        classified.status,
        classified.code,
        `Sync pull failed for "${table}": ${classified.message}`,
        correlationId
      );
    }

    entities[key] = Array.isArray(data) ? data : [];
  };

  await Promise.all([
    pullTable('products', 'products', 'PRODUCTS_VIEW', 'updated_at'),
    pullTable('customers', 'customers', 'CUSTOMERS_VIEW', 'updated_at'),
    pullTable('suppliers', 'suppliers', 'SUPPLIERS_VIEW', 'updated_at'),
    pullTable('quotations', 'quotations', 'QUOTES_VIEW', 'updated_at'),
    pullTable('expenses', 'expenses', 'EXPENSES_VIEW', 'updated_at'),
    pullTable('sales', 'sales', 'SALES_VIEW', 'created_at'),
    pullTable('bankAccounts', 'bank_accounts', 'BANKING_VIEW', 'updated_at'),
    pullTable('bankTransactions', 'bank_transactions', 'BANKING_VIEW', 'created_at'),
    pullTable('creditNotes', 'credit_notes', 'CREDIT_NOTES_MANAGE', 'updated_at'),
    pullTable('purchaseOrders', 'purchase_orders', 'PURCHASE_ORDERS_MANAGE', 'updated_at'),
    pullTable('supplierBills', 'supplier_bills', 'SUPPLIER_BILLS_MANAGE', 'updated_at'),
    pullTable('supplierPayments', 'supplier_payments', 'SUPPLIER_BILLS_MANAGE', 'created_at'),
    pullTable('customerReceipts', 'customer_receipts', 'PAYMENTS_VIEW', 'updated_at'),
    pullTable('debitNotes', 'debit_notes', 'DEBIT_NOTES_MANAGE', 'updated_at'),
  ]);

  return {
    serverTimestamp,
    events: events || [],
    entities,
    partial: warnings.length > 0,
    cursorAdvanceAllowed: warnings.length === 0,
    warnings,
    correlationId,
  };
  } catch (err: any) {
    if (err instanceof SyncPullCursorError || err instanceof SyncPullServiceError) {
      throw err;
    }
    const classified = classifySyncFailureStatus(err);
    logSyncDiagnostic('error', {
      correlationId,
      operation: 'pull:batch_fatal',
      orgId,
      code: classified.code,
      message: classified.message,
    });
    throw new SyncPullServiceError(
      classified.status,
      classified.code,
      `Incremental sync pull failed: ${classified.message}`,
      correlationId
    );
  }
}
