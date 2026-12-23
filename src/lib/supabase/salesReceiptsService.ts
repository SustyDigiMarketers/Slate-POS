/**
 * SLATE POS — Sales, Quotations, Credit Notes, Sync Outbox & Realtime Service
 */

import { CreditNote, Quotation, RefundRecord, Sale, SyncOutboxItem } from '../../types';
import { SELECT_COLUMNS } from './columns';
import { resolveApiUrl } from '../apiUrl';
import { isPermanentValidationError, isUncertainNetworkError } from '../store/outboxEngine';
import {
  buildPaginationRange,
  cachedTenantQuery,
  getSupabase,
  getSupabaseSession,
  handleSchemaTableError,
  invalidateTenantCache,
  isTableMarkedUnavailable,
  PaginatedQueryOptions,
  PaginatedResult,
  sanitizeBranchIdForDb,
} from './core';
import { checkResponseForSessionRevocation, getSessionTokenHeader } from './sessionService';

function mapDbSaleRow(row: any): Sale {
  const subtotal = Number(row.subtotal || 0);
  const discountTotal = Number(row.total_discount || 0);
  return {
    id: row.id,
    receiptNumber: row.receipt_number,
    invoiceNumber: row.invoice_number,
    organizationId: row.organization_id,
    branchId: row.branch_id,
    branchName: row.branch_name || row.branch_id || 'Main Branch',
    cashierId: row.cashier_id,
    cashierName: row.cashier_name,
    customerId: row.customer_id || undefined,
    customerName: row.customer_name || undefined,
    customerPhone: row.customer_phone || undefined,
    customerGstin: row.customer_gstin || undefined,
    subtotal,
    discountTotal,
    taxableTotal: Math.round((subtotal - discountTotal) * 100) / 100,
    cgstTotal: Number(row.cgst || 0),
    sgstTotal: Number(row.sgst || 0),
    igstTotal: Number(row.igst || 0),
    roundOff: Number(row.rounding_adjustment || 0),
    grandTotal: Number(row.grand_total || 0),
    paymentStatus: row.payment_status,
    dueDate: new Date(new Date(row.created_at).getTime() + 15 * 86400000).toISOString().split('T')[0],
    date: row.created_at ? String(row.created_at).slice(0, 10) : undefined,
    isOfflineCreated: Boolean(row.is_offline_created),
    syncStatus: (row.sync_status as any) || 'SYNCED',
    idempotencyKey: row.idempotency_key || undefined,
    dbConfirmedAt: row.created_at || new Date().toISOString(),
    documentSnapshot: row.document_snapshot || undefined,
    deletedAt: row.deleted_at || undefined,
    deletedBy: row.deleted_by || undefined,
    deletionReason: row.deletion_reason || undefined,
    createdAt: row.created_at,
    items: (row.sale_items || []).map((item: any) => ({
      product: {
        id: item.product_id,
        itemType: item.item_type === 'SERVICE' ? 'SERVICE' : 'PRODUCT',
        sku: item.sku,
        barcode: '',
        hsn: item.hsn,
        sacCode: item.sac_code || undefined,
        name: item.product_name,
        categoryId: '',
        categoryName: '',
        unit: item.item_type === 'SERVICE' ? 'SERVICE' : ('PCS' as const),
        costPrice: 0,
        sellingPrice: Number(item.unit_price),
        gstRate: Number(item.gst_rate),
        currentStock: 0,
        minStockAlert: 10,
        trackInventory: item.item_type !== 'SERVICE',
        isActive: true,
        updatedAt: row.created_at,
      },
      quantity: Number(item.quantity),
      unitPrice: Number(item.unit_price),
      discountPercent: 0,
      discountAmount: Number(item.discount || 0),
      taxableAmount: Number(item.taxable_amount || 0),
      cgstAmount: Number(item.cgst || 0),
      sgstAmount: Number(item.sgst || 0),
      igstAmount: Number(item.igst || 0),
      total: Number(item.total),
    })),
    payments: (row.payments || []).map((pay: any) => ({
      id: pay.id,
      saleId: row.id,
      method: pay.method,
      amount: Number(pay.amount),
      utrOrRef: pay.utr_or_ref,
      gatewayStatus: (pay.gateway_status as any) || 'VERIFIED',
      timestamp: pay.timestamp,
    })),
  };
}

function mapDbQuotationRow(row: any): Quotation {
  return {
    id: row.id,
    organizationId: row.organization_id,
    branchId: row.branch_id,
    quoteNumber: row.quote_number,
    quoteType: (row.quote_type as any) || 'ONE_TIME',
    customerId: row.customer_id || 'cust_001',
    customerName: row.customer_name,
    companyName: row.company_name || undefined,
    customerEmail: row.customer_email || undefined,
    customerPhone: row.customer_phone || undefined,
    customerGstin: row.customer_gstin || undefined,
    billingAddress: row.billing_address || undefined,
    shippingAddress: row.shipping_address || undefined,
    date: row.date || (row.created_at || new Date().toISOString()).split('T')[0],
    expiryDate: (row.valid_until || new Date().toISOString()).split('T')[0],
    referenceNumber: row.reference_number || undefined,
    salesperson: row.salesperson || undefined,
    projectName: row.project_name || undefined,
    subject: row.subject || undefined,
    items: Array.isArray(row.items) ? row.items : [],
    subtotal: Number(row.subtotal || 0),
    discountTotal: Number(row.discount_total || 0),
    adjustment: Number(row.adjustment || 0),
    taxableTotal: Number(row.taxable_total ?? row.subtotal ?? 0),
    cgstTotal: Number(row.cgst_total ?? Number(row.tax_amount || 0) / 2),
    sgstTotal: Number(row.sgst_total ?? Number(row.tax_amount || 0) / 2),
    igstTotal: Number(row.igst_total || 0),
    roundOff: Number(row.round_off || 0),
    grandTotal: Number(row.grand_total || 0),
    status: (row.status as any) || 'DRAFT',
    notes: row.notes || undefined,
    termsAndConditions: row.terms_and_conditions || undefined,
    emailRecipients: Array.isArray(row.email_recipients) ? row.email_recipients : [],
    pdfTemplate: row.pdf_template || undefined,
    linkedInvoiceId: row.linked_invoice_id || undefined,
    linkedInvoiceNumber: row.linked_invoice_number || undefined,
    customFields: row.custom_fields || undefined,
    activities: Array.isArray(row.activities) ? row.activities : [],
    documentSnapshot: row.document_snapshot || undefined,
    deletedAt: row.deleted_at || undefined,
    deletedBy: row.deleted_by || undefined,
    deletionReason: row.deletion_reason || undefined,
    createdAt: row.created_at || new Date().toISOString(),
    updatedAt: row.updated_at || row.created_at || new Date().toISOString(),
  };
}

export interface PushSaleRpcResult {
  success: boolean;
  error?: string;
  fromCloud?: boolean;
  dbPersisted?: boolean;
  uncertainOutcome?: boolean;
  saleId?: string;
  idempotencyKey?: string;
  invoiceNumber?: string;
  receiptNumber?: string;
  grandTotal?: number;
  paymentStatus?: string;
  journalEntryId?: string;
  journalNumber?: string;
  glPosted?: boolean;
  permanentFailure?: boolean;
}

export interface VerifySalePersistenceResult {
  checked: boolean;
  found: boolean;
  sale?: Sale;
  error?: string;
}

/**
 * Authoritatively checks Supabase for an existing sale by idempotency_key (preferred)
 * or primary sale id within the organization before retrying an uncertain submission.
 */
export async function verifySalePersistenceInSupabase(params: {
  organizationId: string;
  idempotencyKey?: string;
  saleId?: string;
  clientOverride?: any;
}): Promise<VerifySalePersistenceResult> {
  const supabase = params.clientOverride ?? getSupabase();
  if (!supabase || !params.organizationId) {
    return { checked: false, found: false, error: 'Database client or organization unavailable' };
  }
  const key = (params.idempotencyKey || '').trim();
  const id = (params.saleId || '').trim();
  if (!key && !id) {
    return { checked: false, found: false, error: 'Missing idempotencyKey and saleId for verification' };
  }

  try {
    const queryByField = async (field: 'idempotency_key' | 'id', value: string) => {
      return supabase
        .from('sales')
        .select(SELECT_COLUMNS.sales)
        .eq('organization_id', params.organizationId)
        .eq(field, value)
        .limit(1);
    };

    let res = key ? await queryByField('idempotency_key', key) : await queryByField('id', id);
    if (res.error) {
      return { checked: false, found: false, error: res.error.message || 'Verification query failed' };
    }
    if ((!res.data || res.data.length === 0) && key && id) {
      res = await queryByField('id', id);
      if (res.error) {
        return { checked: false, found: false, error: res.error.message || 'Verification fallback query failed' };
      }
    }

    if (res.data && res.data.length > 0) {
      const mapped = mapDbSaleRow(res.data[0]);
      return {
        checked: true,
        found: true,
        sale: {
          ...mapped,
          syncStatus: 'SYNCED',
          dbConfirmedAt: mapped.dbConfirmedAt || new Date().toISOString(),
        },
      };
    }

    return { checked: true, found: false };
  } catch (err: any) {
    return {
      checked: false,
      found: false,
      error: err?.message || 'Network error while verifying invoice persistence',
    };
  }
}

export interface AllocateDocumentNumberResult {
  success: boolean;
  fromCloud: boolean;
  documentNumber?: string;
  error?: string;
}

export async function allocateDocumentNumberFromSupabase(
  organizationId: string,
  docType: 'INVOICE' | 'RECEIPT',
  options?: { prefix?: string; year?: string; pad?: number }
): Promise<AllocateDocumentNumberResult> {
  const supabase = getSupabase();
  if (!supabase || !organizationId) {
    return { success: false, fromCloud: false };
  }
  try {
    const { data, error } = await supabase.rpc('allocate_document_number', {
      p_org_id: organizationId,
      p_doc_type: docType,
      p_prefix: options?.prefix ?? (docType === 'INVOICE' ? 'INV' : 'BLR'),
      p_year:
        options?.year ??
        (docType === 'INVOICE'
          ? new Date().getFullYear().toString().slice(-2)
          : new Date().getFullYear().toString()),
      p_pad: options?.pad ?? (docType === 'INVOICE' ? 4 : 5),
    });
    if (error || typeof data !== 'string' || !data.trim()) {
      return {
        success: false,
        fromCloud: true,
        error: error?.message || 'Database returned empty document number',
      };
    }
    return { success: true, fromCloud: true, documentNumber: data.trim() };
  } catch (err: any) {
    return {
      success: false,
      fromCloud: true,
      error: err?.message || 'Failed to allocate document number from database',
    };
  }
}

export async function pushSaleToSupabase(
  sale: Sale,
  idempotencyKey: string
): Promise<PushSaleRpcResult> {
  const supabase = getSupabase();
  if (!supabase) {
    return { success: true, fromCloud: false };
  }

  try {
    const { data, error } = await supabase.rpc('process_sale_atomic', {
      p_sale_json: {
        id: sale.id,
        idempotencyKey,
        invoiceNumber: sale.invoiceNumber,
        receiptNumber: sale.receiptNumber,
        organizationId: sale.organizationId,
        branchId: sale.branchId,
        cashierId: sale.cashierId,
        cashierName: sale.cashierName,
        terminalCode: (sale as any).terminalCode || 'TERM-01',
        customerId: sale.customerId,
        customerName: sale.customerName,
        customerPhone: sale.customerPhone,
        customerGstin: sale.customerGstin,
        subtotal: sale.subtotal,
        totalDiscount: sale.discountTotal,
        couponCode: (sale as any).couponCode,
        cgst: sale.cgstTotal,
        sgst: sale.sgstTotal,
        igst: sale.igstTotal,
        totalTax: sale.cgstTotal + sale.sgstTotal + sale.igstTotal,
        roundingAdjustment: sale.roundOff,
        grandTotal: sale.grandTotal,
        amountPaid: sale.payments
          .filter((p) => p.method !== 'CREDIT')
          .reduce((sum, p) => sum + p.amount, 0),
        changeReturned: sale.payments[0]?.changeReturned || 0,
        paymentStatus: sale.paymentStatus,
        primaryPaymentMethod: sale.payments[0]?.method || 'CASH',
        isOfflineCreated: sale.isOfflineCreated,
      },
      p_items_json: sale.items.map((item, idx) => ({
        id: `${sale.id}_item_${idx}`,
        productId: item.product.id,
        sku: item.product.sku,
        productName: item.product.name,
        itemType: item.product.itemType || 'PRODUCT',
        hsn: item.product.hsn || '',
        sacCode: item.product.sacCode || null,
        trackInventory: item.product.itemType === 'SERVICE' ? false : item.product.trackInventory !== false,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        discount: item.discountAmount,
        taxableAmount: item.taxableAmount,
        gstRate: item.product.gstRate,
        cgst: item.cgstAmount,
        sgst: item.sgstAmount,
        igst: item.igstAmount,
        total: item.total,
      })),
      p_payments_json: sale.payments,
    });

    if (error) {
      console.warn('Supabase sale push failed:', error.message);
      const permanentFailure =
        String((error as any).code || '') === '22023' || isPermanentValidationError(error.message);
      const uncertainOutcome = !permanentFailure && isUncertainNetworkError(error.message);
      return {
        success: false,
        fromCloud: false,
        dbPersisted: false,
        uncertainOutcome,
        idempotencyKey,
        error: error.message,
        permanentFailure,
      };
    }

    const rpcRes = data as Record<string, any> | null;
    const validStatus = rpcRes && (rpcRes.status === 'SUCCESS' || rpcRes.status === 'ALREADY_EXISTS');
    if (!rpcRes || !validStatus || rpcRes.sale_id !== sale.id) {
      const msg = `Database sale confirmation mismatch: expected sale_id=${sale.id}, received ${rpcRes?.sale_id ?? 'null'}`;
      console.warn(msg);
      return {
        success: false,
        fromCloud: false,
        dbPersisted: false,
        uncertainOutcome: true,
        idempotencyKey,
        error: msg,
      };
    }

    const requiresGl = Number(rpcRes.grand_total ?? sale.grandTotal ?? 0) > 0;
    const hasJournalEntryId =
      typeof rpcRes.journal_entry_id === 'string' && rpcRes.journal_entry_id.trim().length > 0;
    const glPosted = rpcRes.gl_posted === true && (!requiresGl || hasJournalEntryId);

    invalidateTenantCache(sale.organizationId, 'sales');
    invalidateTenantCache(sale.organizationId, 'sales_paginated');
    invalidateTenantCache(sale.organizationId, 'products');
    invalidateTenantCache(sale.organizationId, 'customers');

    // Invoice DB persistence is CONFIRMED (SAVED) whenever process_sale_atomic commits the sale record.
    // GL posting status is returned independently and NEVER suppresses SAVED persistence status.
    return {
      success: true,
      fromCloud: true,
      dbPersisted: true,
      saleId: rpcRes.sale_id,
      idempotencyKey,
      invoiceNumber: rpcRes.invoice_number || sale.invoiceNumber,
      receiptNumber: rpcRes.receipt_number || sale.receiptNumber,
      grandTotal: typeof rpcRes.grand_total === 'number' ? rpcRes.grand_total : Number(rpcRes.grand_total ?? sale.grandTotal),
      paymentStatus: rpcRes.payment_status || sale.paymentStatus,
      journalEntryId: rpcRes.journal_entry_id || undefined,
      journalNumber: rpcRes.journal_number || undefined,
      glPosted,
      error: glPosted ? undefined : 'Invoice saved in database; General Ledger posting pending confirmation.',
    };
  } catch (err: any) {
    const msg = err?.message || 'Network error';
    console.warn('Network exception while contacting Supabase:', msg);
    return {
      success: false,
      fromCloud: false,
      dbPersisted: false,
      uncertainOutcome: true,
      idempotencyKey,
      error: msg,
    };
  }
}

export async function pushRefundToSupabase(refund: RefundRecord): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };

  try {
    const { error } = await supabase.rpc('process_refund_atomic', {
      p_refund_json: {
        id: refund.id,
        saleId: refund.saleId,
        receiptNumber: refund.receiptNumber,
        refundAmount: refund.refundAmount,
        items: refund.items,
        reason: refund.reason,
        approvedBy: refund.approvedBy,
        refundMethod: refund.refundMethod,
      },
    });

    if (error) {
      return { success: false, error: error.message };
    }
    invalidateTenantCache(undefined, 'sales');
    invalidateTenantCache(undefined, 'sales_paginated');
    invalidateTenantCache(undefined, 'products');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || 'Refund sync error' };
  }
}

export async function fetchSalesFromSupabase(
  organizationId?: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal; clientOverride?: any; pageSize?: number; maxRows?: number }
): Promise<Sale[] | null> {
  const supabase = options?.clientOverride ?? getSupabase();
  if (!supabase) return null;

  const pageSize = Math.max(1, options?.pageSize ?? 500);
  const maxRows = options?.maxRows !== undefined ? Math.max(1, options.maxRows) : Infinity;

  return cachedTenantQuery({
    namespace: 'sales',
    organizationId,
    key: Number.isFinite(maxRows) ? `all_paginated_cap_${maxRows}` : 'all_paginated',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        const allRows: any[] = [];
        let from = 0;

        while (true) {
          let q = supabase
            .from('sales')
            .select(SELECT_COLUMNS.sales);
          if (organizationId) q = q.eq('organization_id', organizationId);
          const { data: salesData, error: salesError } = await q
            .order('created_at', { ascending: false })
            .range(from, from + pageSize - 1);

          // Fail closed if any page errors so reports never treat a partial fetch as complete.
          if (salesError || !salesData) {
            return null;
          }
          allRows.push(...salesData);
          if (salesData.length < pageSize) break;
          from += pageSize;
          if (Number.isFinite(maxRows) && from >= maxRows) {
            // Never return silently truncated rows as a complete Sales report.
            console.warn(`fetchSalesFromSupabase aborted: exceeded explicit maxRows ceiling (${maxRows}) without reaching final page.`);
            return null;
          }
        }

        return allRows.map(mapDbSaleRow);
      } catch {
        return null;
      }
    },
  });
}

export async function fetchSalesPaginated(
  options: PaginatedQueryOptions = {}
): Promise<PaginatedResult<Sale> | null> {
  const supabase = getSupabase();
  if (!supabase) return null;
  const { page, pageSize, from, to } = buildPaginationRange(options.page, options.pageSize);
  const key = `p=${page}&s=${pageSize}&st=${options.status || 'ALL'}&q=${options.search || ''}`;

  return cachedTenantQuery({
    namespace: 'sales_paginated',
    organizationId: options.organizationId,
    branchId: options.branchId,
    key,
    forceRefresh: options.forceRefresh,
    signal: options.signal,
    fetcher: async () => {
      try {
        let q = supabase.from('sales').select(SELECT_COLUMNS.sales, { count: 'exact' });
        if (options.organizationId) q = q.eq('organization_id', options.organizationId);
        if (options.branchId && options.branchId !== 'ALL') q = q.eq('branch_id', options.branchId);
        if (options.status && options.status !== 'ALL') q = q.eq('payment_status', options.status);
        if (options.search?.trim()) {
          const safe = options.search.trim().replace(/[,%()]/g, ' ').trim();
          if (safe) {
            q = q.or(`invoice_number.ilike.%${safe}%,receipt_number.ilike.%${safe}%,customer_name.ilike.%${safe}%`);
          }
        }
        const { data, error, count } = await q.order('created_at', { ascending: false }).range(from, to);
        if (error || !data) return null;
        const items = data.map(mapDbSaleRow);
        const totalCount = typeof count === 'number' ? count : items.length;
        return {
          items,
          totalCount,
          page,
          pageSize,
          hasMore: from + items.length < totalCount,
        };
      } catch {
        return null;
      }
    },
  });
}

export async function fetchQuotationsFromSupabase(
  organizationId?: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<Quotation[] | null> {
  const supabase = getSupabase();
  if (!supabase) return null;

  return cachedTenantQuery({
    namespace: 'quotations',
    organizationId,
    key: 'all',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        let q = supabase
          .from('quotations')
          .select(SELECT_COLUMNS.quotations)
          .is('deleted_at', null)
          .order('created_at', { ascending: false })
          .limit(250);
        if (organizationId) q = q.eq('organization_id', organizationId);
        const { data, error } = await q;

        if (error || !data) return null;

        return data.filter((row: any) => !row.deleted_at).map(mapDbQuotationRow);
      } catch {
        return null;
      }
    },
  });
}

export async function fetchQuotationsPaginated(
  options: PaginatedQueryOptions = {}
): Promise<PaginatedResult<Quotation> | null> {
  const supabase = getSupabase();
  if (!supabase) return null;
  const { page, pageSize, from, to } = buildPaginationRange(options.page, options.pageSize);
  const key = `p=${page}&s=${pageSize}&st=${options.status || 'ALL'}&q=${options.search || ''}`;

  return cachedTenantQuery({
    namespace: 'quotations_paginated',
    organizationId: options.organizationId,
    branchId: options.branchId,
    key,
    forceRefresh: options.forceRefresh,
    signal: options.signal,
    fetcher: async () => {
      try {
        let q = supabase
          .from('quotations')
          .select(SELECT_COLUMNS.quotations, { count: 'exact' })
          .is('deleted_at', null);
        if (options.organizationId) q = q.eq('organization_id', options.organizationId);
        if (options.status && options.status !== 'ALL') q = q.eq('status', options.status);
        if (options.search?.trim()) {
          const safe = options.search.trim().replace(/[,%()]/g, ' ').trim();
          if (safe) q = q.or(`quote_number.ilike.%${safe}%,customer_name.ilike.%${safe}%`);
        }
        const { data, error, count } = await q.order('created_at', { ascending: false }).range(from, to);
        if (error || !data) return null;
        const items = data.map(mapDbQuotationRow);
        const totalCount = typeof count === 'number' ? count : items.length;
        return {
          items,
          totalCount,
          page,
          pageSize,
          hasMore: from + items.length < totalCount,
        };
      } catch {
        return null;
      }
    },
  });
}

export async function saveQuotationToSupabase(
  quote: Quotation,
  organizationId?: string,
  branchId?: string
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };
  const resolvedOrgId = (quote.organizationId || organizationId || '').trim();
  const resolvedBranchId = (quote.branchId || branchId || '').trim();
  if (!resolvedOrgId || !resolvedBranchId) {
    return { success: false, error: 'Active organization and branch context are required to save quotations.' };
  }

  try {
    const corePayload: Record<string, any> = {
      id: quote.id,
      quote_number: quote.quoteNumber,
      organization_id: resolvedOrgId,
      branch_id: resolvedBranchId,
      customer_id: quote.customerId || null,
      customer_name: quote.customerName,
      company_name: quote.companyName || null,
      valid_until: quote.expiryDate,
      subtotal: quote.subtotal,
      tax_amount: (quote.cgstTotal || 0) + (quote.sgstTotal || 0) + (quote.igstTotal || 0),
      grand_total: quote.grandTotal,
      status: quote.status,
      notes: quote.notes || null,
      created_at: quote.createdAt || new Date().toISOString(),
    };

    const fullPayload: Record<string, any> = {
      ...corePayload,
      quote_type: quote.quoteType || 'ONE_TIME',
      customer_email: quote.customerEmail || null,
      customer_phone: quote.customerPhone || null,
      customer_gstin: quote.customerGstin || null,
      billing_address: quote.billingAddress || null,
      shipping_address: quote.shippingAddress || null,
      date: quote.date || (quote.createdAt || new Date().toISOString()).slice(0, 10),
      reference_number: quote.referenceNumber || null,
      salesperson: quote.salesperson || null,
      project_name: quote.projectName || null,
      subject: quote.subject || null,
      items: quote.items || [],
      discount_total: Number(quote.discountTotal || 0),
      adjustment: Number(quote.adjustment || 0),
      taxable_total: Number(quote.taxableTotal || quote.subtotal || 0),
      cgst_total: Number(quote.cgstTotal || 0),
      sgst_total: Number(quote.sgstTotal || 0),
      igst_total: Number(quote.igstTotal || 0),
      round_off: Number(quote.roundOff || 0),
      terms_and_conditions: quote.termsAndConditions || null,
      email_recipients: quote.emailRecipients || [],
      pdf_template: quote.pdfTemplate || null,
      linked_invoice_id: quote.linkedInvoiceId || null,
      linked_invoice_number: quote.linkedInvoiceNumber || null,
      custom_fields: quote.customFields || {},
      activities: quote.activities || [],
      ...(quote.documentSnapshot ? { document_snapshot: quote.documentSnapshot } : {}),
      updated_at: quote.updatedAt || new Date().toISOString(),
    };

    let { error } = await supabase.from('quotations').upsert(fullPayload, { onConflict: 'id' });
    if (error && error.message?.toLowerCase().includes('document_snapshot')) {
      const withoutSnapshot = { ...fullPayload };
      delete withoutSnapshot.document_snapshot;
      const retry = await supabase.from('quotations').upsert(withoutSnapshot, { onConflict: 'id' });
      error = retry.error;
    }
    if (error && (error.message?.includes('items') || error.message?.includes('quote_type') || error.message?.includes('column'))) {
      const { error: fallbackErr } = await supabase.from('quotations').upsert(corePayload, { onConflict: 'id' });
      if (fallbackErr) return { success: false, error: fallbackErr.message };
      invalidateTenantCache(resolvedOrgId, 'quotations');
      invalidateTenantCache(resolvedOrgId, 'quotations_paginated');
      return { success: true };
    }
    if (error) return { success: false, error: error.message };
    invalidateTenantCache(resolvedOrgId, 'quotations');
    invalidateTenantCache(resolvedOrgId, 'quotations_paginated');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function deleteQuotationFromSupabase(
  id: string,
  organizationId?: string,
  options?: { reason?: string; deletedBy?: string }
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };

  try {
    // Prefer audited soft_delete_quotation RPC when deployed
    const rpcRes = await supabase.rpc('soft_delete_quotation', {
      p_quote_id: id,
      p_reason: options?.reason?.trim() || null,
    });
    if (!rpcRes.error) {
      invalidateTenantCache(organizationId, 'quotations');
      invalidateTenantCache(organizationId, 'quotations_paginated');
      return { success: true };
    }

    const rpcErrMsg = (rpcRes.error.message || '').toLowerCase();
    const rpcMissing =
      rpcErrMsg.includes('could not find the function') ||
      rpcErrMsg.includes('does not exist') ||
      rpcErrMsg.includes('schema cache');

    if (!rpcMissing) {
      return { success: false, error: rpcRes.error.message };
    }

    const now = new Date().toISOString();
    const auditPatch: Record<string, any> = {
      deleted_at: now,
      updated_at: now,
      deleted_by: options?.deletedBy || null,
      deletion_reason: options?.reason?.trim() || null,
    };
    let softQ = supabase.from('quotations').update(auditPatch).eq('id', id);
    if (organizationId) softQ = softQ.eq('organization_id', organizationId);
    let { error } = await softQ;

    if (error && (error.message?.toLowerCase().includes('deleted_by') || error.message?.toLowerCase().includes('deletion_reason'))) {
      let minimalSoftQ = supabase
        .from('quotations')
        .update({ deleted_at: now, updated_at: now })
        .eq('id', id);
      if (organizationId) minimalSoftQ = minimalSoftQ.eq('organization_id', organizationId);
      const retry = await minimalSoftQ;
      error = retry.error;
    }

    if (error) return { success: false, error: error.message };
    invalidateTenantCache(organizationId, 'quotations');
    invalidateTenantCache(organizationId, 'quotations_paginated');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function softDeleteSaleInSupabase(
  id: string,
  organizationId?: string,
  options?: { reason?: string; deletedBy?: string }
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };

  try {
    const rpcRes = await supabase.rpc('soft_delete_sale', {
      p_sale_id: id,
      p_reason: options?.reason?.trim() || null,
    });
    if (!rpcRes.error) {
      invalidateTenantCache(organizationId, 'sales');
      invalidateTenantCache(organizationId, 'sales_paginated');
      return { success: true };
    }

    const rpcErrMsg = (rpcRes.error.message || '').toLowerCase();
    const rpcMissing =
      rpcErrMsg.includes('could not find the function') ||
      rpcErrMsg.includes('does not exist') ||
      rpcErrMsg.includes('schema cache');

    if (!rpcMissing) {
      return { success: false, error: rpcRes.error.message };
    }

    const now = new Date().toISOString();
    let softQ = supabase
      .from('sales')
      .update({
        deleted_at: now,
        deleted_by: options?.deletedBy || null,
        deletion_reason: options?.reason?.trim() || null,
      })
      .eq('id', id);
    if (organizationId) softQ = softQ.eq('organization_id', organizationId);
    const { error } = await softQ;
    if (error) return { success: false, error: error.message };
    invalidateTenantCache(organizationId, 'sales');
    invalidateTenantCache(organizationId, 'sales_paginated');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function fetchAuthoritativeSaleById(
  id: string,
  organizationId?: string
): Promise<Sale | null> {
  const supabase = getSupabase();
  if (!supabase || !id) return null;
  try {
    let q = supabase
      .from('sales')
      .select(`${SELECT_COLUMNS.sales}, document_snapshot, deleted_at, deleted_by, deletion_reason`)
      .eq('id', id);
    if (organizationId) q = q.eq('organization_id', organizationId);
    const primary = await q.maybeSingle();
    let data: any = primary.data;
    let error: any = primary.error;
    if (error && (error.message?.toLowerCase().includes('document_snapshot') || error.message?.toLowerCase().includes('deleted_'))) {
      let fallbackQ = supabase.from('sales').select(SELECT_COLUMNS.sales).eq('id', id);
      if (organizationId) fallbackQ = fallbackQ.eq('organization_id', organizationId);
      const retry = await fallbackQ.maybeSingle();
      data = retry.data;
      error = retry.error;
    }
    if (error || !data) return null;
    return mapDbSaleRow(data);
  } catch {
    return null;
  }
}

export async function fetchAuthoritativeQuotationById(
  id: string,
  organizationId?: string
): Promise<Quotation | null> {
  const supabase = getSupabase();
  if (!supabase || !id) return null;
  try {
    let q = supabase
      .from('quotations')
      .select(`${SELECT_COLUMNS.quotations}, document_snapshot, deleted_by, deletion_reason`)
      .eq('id', id);
    if (organizationId) q = q.eq('organization_id', organizationId);
    const primary = await q.maybeSingle();
    let data: any = primary.data;
    let error: any = primary.error;
    if (error && (error.message?.toLowerCase().includes('document_snapshot') || error.message?.toLowerCase().includes('deleted_'))) {
      let fallbackQ = supabase.from('quotations').select(SELECT_COLUMNS.quotations).eq('id', id);
      if (organizationId) fallbackQ = fallbackQ.eq('organization_id', organizationId);
      const retry = await fallbackQ.maybeSingle();
      data = retry.data;
      error = retry.error;
    }
    if (error || !data) return null;
    return mapDbQuotationRow(data);
  } catch {
    return null;
  }
}

export async function fetchCreditNotesFromSupabase(
  organizationId: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<CreditNote[] | null> {
  const supabase = getSupabase();
  if (!supabase || !organizationId || isTableMarkedUnavailable('credit_notes')) return null;

  return cachedTenantQuery({
    namespace: 'credit_notes',
    organizationId,
    key: 'all',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        const { data, error } = await supabase
          .from('credit_notes')
          .select(SELECT_COLUMNS.creditNotes)
          .eq('organization_id', organizationId)
          .order('created_at', { ascending: false })
          .limit(200);

        if (error) {
          handleSchemaTableError('credit_notes', error);
          return null;
        }
        if (!data) return null;

        return data.map((row: any) => ({
          id: row.id,
          creditNoteNumber: row.credit_note_number,
          organizationId: row.organization_id,
          branchId: row.branch_id || 'ALL',
          customerId: row.customer_id,
          customerName: row.customer_name,
          customerGstin: row.customer_gstin,
          invoiceId: row.invoice_id,
          invoiceNumber: row.invoice_number,
          subtotal: Number(row.subtotal || 0),
          taxableTotal: Number(row.taxable_total || 0),
          cgstTotal: Number(row.cgst_total || 0),
          sgstTotal: Number(row.sgst_total || 0),
          igstTotal: Number(row.igst_total || 0),
          totalTax: Number(row.total_tax || 0),
          totalCreditAmount: Number(row.total_credit_amount || 0),
          allocatedAmount: Number(row.allocated_amount || 0),
          remainingAmount: Number(row.remaining_amount || 0),
          reason: row.reason,
          notes: row.notes,
          status: row.status,
          restockInventory: Boolean(row.restock_inventory),
          items: (row.credit_note_items || []).map((i: any) => ({
            id: i.id,
            productId: i.product_id,
            productName: i.product_name,
            quantity: Number(i.quantity),
            unitPrice: Number(i.unit_price),
            taxableAmount: Number(i.taxable_amount),
            taxRate: Number(i.tax_rate),
            cgstRate: Number(i.cgst_rate || 0),
            cgstAmount: Number(i.cgst_amount || 0),
            sgstRate: Number(i.sgst_rate || 0),
            sgstAmount: Number(i.sgst_amount || 0),
            igstRate: Number(i.igst_rate || 0),
            igstAmount: Number(i.igst_amount || 0),
            total: Number(i.total),
          })),
          createdBy: row.created_by,
          createdByName: row.created_by_name,
          approvedBy: row.approved_by,
          approvedByName: row.approved_by_name,
          approvedAt: row.approved_at,
          issuedBy: row.issued_by,
          issuedByName: row.issued_by_name,
          issueDate: row.issue_date,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }));
      } catch {
        return null;
      }
    },
  });
}

export async function saveCreditNoteToSupabase(cn: CreditNote): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };
  if (isTableMarkedUnavailable('credit_notes')) {
    return { success: false, error: 'Supabase credit_notes schema migration pending' };
  }
  try {
    const { error } = await supabase.from('credit_notes').upsert({
      id: cn.id,
      credit_note_number: cn.creditNoteNumber,
      organization_id: cn.organizationId,
      branch_id: sanitizeBranchIdForDb(cn.branchId),
      customer_id: cn.customerId,
      customer_name: cn.customerName,
      customer_gstin: cn.customerGstin || null,
      invoice_id: cn.originalSaleId || cn.invoiceId || null,
      invoice_number: cn.originalInvoiceNumber || cn.invoiceNumber || null,
      subtotal: Number(cn.subtotal || 0),
      taxable_total: Number(cn.taxableTotal || 0),
      cgst_total: Number(cn.cgstTotal || 0),
      sgst_total: Number(cn.sgstTotal || 0),
      igst_total: Number(cn.igstTotal || 0),
      total_tax: Number(cn.totalTax || 0),
      total_credit_amount: Number(cn.totalCreditAmount ?? cn.creditAmount ?? 0),
      allocated_amount: Number(cn.allocatedAmount || 0),
      remaining_amount: Number(cn.remainingAmount || 0),
      reason: cn.reason,
      notes: cn.notes || null,
      status: cn.status === 'PENDING_APPROVAL' ? 'DRAFT' : cn.status,
      restock_inventory: cn.restockInventory !== false,
      created_by: cn.createdBy,
      created_by_name: cn.createdByName || null,
      approved_by: cn.approvedBy || null,
      approved_by_name: cn.approvedByName || null,
      approved_at: cn.approvedAt || null,
      issued_by: cn.issuedBy || null,
      issued_by_name: cn.issuedByName || null,
      issue_date: cn.issueDate || cn.date || null,
      updated_at: new Date().toISOString(),
    });
    if (error) {
      handleSchemaTableError('credit_notes', error);
      return { success: false, error: error.message };
    }

    if (Array.isArray(cn.items) && cn.items.length > 0) {
      await supabase.from('credit_note_items').delete().eq('credit_note_id', cn.id);
      const { error: itemsErr } = await supabase.from('credit_note_items').insert(
        cn.items.map((i, idx) => ({
          id: i.id || `${cn.id}_cni_${idx + 1}`,
          credit_note_id: cn.id,
          product_id: i.productId,
          product_name: i.productName,
          quantity: Number(i.returnedQuantity ?? i.quantity ?? 1),
          unit_price: Number(i.unitPrice || 0),
          taxable_amount: Number(i.taxableAmount || 0),
          tax_rate: Number(i.gstRate ?? i.taxRate ?? 0),
          cgst_rate: Number(i.cgstRate || 0),
          cgst_amount: Number(i.cgstAmount || 0),
          sgst_rate: Number(i.sgstRate || 0),
          sgst_amount: Number(i.sgstAmount || 0),
          igst_rate: Number(i.igstRate || 0),
          igst_amount: Number(i.igstAmount || 0),
          total: Number(i.total || 0),
        }))
      );
      if (itemsErr) return { success: false, error: itemsErr.message };
    }
    invalidateTenantCache(cn.organizationId, 'credit_notes');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to save credit note' };
  }
}

export async function pushSyncOutboxBatch(
  deviceId: string,
  items: SyncOutboxItem[]
): Promise<{ processedIds: string[]; errors: Array<{ id: string; error: string }> }> {
  try {
    const { session } = await getSupabaseSession();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...getSessionTokenHeader(),
    };
    if (session?.access_token) {
      headers['Authorization'] = `Bearer ${session.access_token}`;
    }

    const res = await fetch(resolveApiUrl('/api/sync-push'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ deviceId, items }),
    });
    await checkResponseForSessionRevocation(res);

    if (res.ok) {
      const data = await res.json();
      const orgId = items[0]?.organizationId;
      if (orgId) invalidateTenantCache(orgId);
      return {
        processedIds: Array.isArray(data.processedIds) ? data.processedIds : [],
        errors: Array.isArray(data.conflicts) ? data.conflicts : [],
      };
    }

    const errBody = await res.json().catch(() => ({}));
    if (Array.isArray(errBody.conflicts) && errBody.conflicts.length > 0) {
      return {
        processedIds: Array.isArray(errBody.processedIds) ? errBody.processedIds : [],
        errors: errBody.conflicts,
      };
    }
    return {
      processedIds: Array.isArray(errBody.processedIds) ? errBody.processedIds : [],
      errors: items.map((i) => ({
        id: i.id,
        error: errBody?.message || errBody?.error || `Sync failed with HTTP ${res.status}`,
      })),
    };
  } catch (err: any) {
    console.warn('API sync endpoint unreachable, testing direct Supabase fallback:', err);
  }

  const supabase = getSupabase();
  if (supabase) {
    const processedIds: string[] = [];
    const errors: Array<{ id: string; error: string }> = [];

    for (const item of items) {
      try {
        const itemOrgId = (item.organizationId || (item.payload as any)?.organizationId || '').trim();
        if (!itemOrgId) {
          errors.push({ id: item.id, error: 'Missing organizationId on outbox item' });
          continue;
        }
        const { error } = await supabase.from('sync_outbox_events').upsert({
          id: item.id,
          organization_id: itemOrgId,
          branch_id: item.branchId || (item.payload as any)?.branchId || null,
          idempotency_key: item.idempotencyKey,
          device_id: deviceId,
          event_type: item.eventType,
          entity_id: item.entityId,
          payload: item.payload,
          status: 'SYNCED',
          ingested_at: new Date().toISOString(),
        }, { onConflict: 'id', ignoreDuplicates: true });

        if (!error) {
          processedIds.push(item.id);
        } else {
          errors.push({ id: item.id, error: error.message });
        }
      } catch (e: any) {
        errors.push({ id: item.id, error: e.message });
      }
    }

    return { processedIds, errors };
  }

  return {
    processedIds: [],
    errors: items.map((i) => ({ id: i.id, error: 'Database unreachable or offline' })),
  };
}

export async function pullIncrementalUpdatesFromSupabase(since?: string): Promise<{
  serverTimestamp: string;
  events: any[];
  entities: Record<string, any[]>;
  partial?: boolean;
  cursorAdvanceAllowed?: boolean;
  warnings?: string[];
} | null> {
  try {
    const { session } = await getSupabaseSession();
    if (!session?.access_token) return null;
    const url = since ? `/api/sync-pull?since=${encodeURIComponent(since)}` : '/api/sync-pull';
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${session.access_token}` },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export interface ConvertQuotationRpcResult {
  supported: boolean;
  success: boolean;
  alreadyConverted?: boolean;
  saleId?: string;
  invoiceNumber?: string;
  receiptNumber?: string;
  paymentStatus?: string;
  grandTotal?: number;
  syncStatus?: string;
  glPosted?: boolean;
  journalEntryId?: string;
  error?: string;
}

export async function convertQuotationToInvoiceAtomicInSupabase(
  quoteId: string,
  organizationId: string,
  options?: { idempotencyKey?: string; branchId?: string }
): Promise<ConvertQuotationRpcResult> {
  const supabase = getSupabase();
  if (!supabase || !quoteId || !organizationId) {
    return { supported: false, success: false, error: 'Database client unavailable.' };
  }
  try {
    const { data, error } = await supabase.rpc('convert_quotation_to_invoice_atomic', {
      p_quote_id: quoteId,
      p_idempotency_key: options?.idempotencyKey || `qconv_${quoteId}`,
      p_branch_id: options?.branchId || null,
    });

    if (error) {
      const code = String((error as any).code || '');
      const msg = String(error.message || '').toLowerCase();
      if (
        code === 'PGRST202' ||
        code === '42883' ||
        (msg.includes('could not find the function') && msg.includes('convert_quotation_to_invoice_atomic'))
      ) {
        return { supported: false, success: false, error: error.message };
      }
      return { supported: true, success: false, error: error.message || 'Quotation conversion failed.' };
    }

    if (!data || data.success !== true) {
      return {
        supported: true,
        success: false,
        error: data?.error || 'Quotation conversion did not return confirmation.',
      };
    }

    invalidateTenantCache(organizationId, 'sales');
    invalidateTenantCache(organizationId, 'sales_paginated');
    invalidateTenantCache(organizationId, 'quotations');
    invalidateTenantCache(organizationId, 'products');

    return {
      supported: true,
      success: true,
      alreadyConverted: Boolean(data.alreadyConverted),
      saleId: String(data.saleId || ''),
      invoiceNumber: String(data.invoiceNumber || ''),
      receiptNumber: String(data.receiptNumber || ''),
      paymentStatus: String(data.paymentStatus || 'PENDING'),
      grandTotal: Number(data.grandTotal || 0),
      syncStatus: String(data.syncStatus || 'SYNCED'),
      glPosted: typeof data.glPosted === 'boolean' ? data.glPosted : undefined,
      journalEntryId: data.journalEntryId ? String(data.journalEntryId) : undefined,
    };
  } catch (err: any) {
    return { supported: true, success: false, error: err?.message || 'Network error during quotation conversion.' };
  }
}

export function subscribeToOrganizationRealtime(
  organizationId: string,
  onTableChange: (table: string, payload: any) => void
): () => void {
  const supabase = getSupabase();
  if (!supabase || !organizationId) return () => {};

  const tables = [
    'products',
    'customers',
    'suppliers',
    'quotations',
    'sales',
    'expenses',
    'bank_accounts',
    'bank_transactions',
    'credit_notes',
    'purchase_orders',
    'supplier_bills',
    'supplier_payments',
    'customer_receipts',
    'debit_notes',
    'journal_entries',
    'user_preferences',
    'notifications',
    'organization_features',
  ];

  try {
    const channel = supabase.channel(`org-sync-${organizationId}`);
    for (const tbl of tables) {
      channel.on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: tbl,
          filter: `organization_id=eq.${organizationId}`,
        },
        (payload) => {
          invalidateTenantCache(organizationId, tbl);
          onTableChange(tbl, payload);
        }
      );
    }
    channel.subscribe();
    return () => {
      try {
        supabase.removeChannel(channel);
      } catch {
        // ignore cleanup error
      }
    };
  } catch {
    return () => {};
  }
}
