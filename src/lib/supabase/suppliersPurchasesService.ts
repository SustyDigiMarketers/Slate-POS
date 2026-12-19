/**
 * SLATE POS — Suppliers, Expenses, Purchase Orders, Goods Receipts, Bills & Payments Service
 */

import {
  Expense,
  GoodsReceipt,
  PurchaseOrder,
  Supplier,
  SupplierBill,
  SupplierPayment,
} from '../../types';
import { SELECT_COLUMNS } from './columns';
import {
  buildPaginationRange,
  cachedTenantQuery,
  getSupabase,
  handleSchemaTableError,
  invalidateTenantCache,
  isTableMarkedUnavailable,
  PaginatedQueryOptions,
  PaginatedResult,
  sanitizeBranchIdForDb,
} from './core';

function mapSupplierRow(row: any): Supplier {
  return {
    id: row.id,
    name: row.name,
    contactPerson: row.contact_person || '',
    phone: row.phone || '',
    email: row.email || '',
    gstin: row.gstin || undefined,
    address: row.address || undefined,
    city: row.city || undefined,
    state: row.state || 'Karnataka',
    openingBalance: Number(row.opening_balance ?? 0),
    currentPayableBalance: Number(row.current_payable_balance ?? 0),
    outstandingBalance: Number(row.current_payable_balance ?? 0),
    status: row.is_active ? ('ACTIVE' as const) : ('INACTIVE' as const),
    category: row.category || 'Wholesale Distributor',
    purchaseOrdersCount: 0,
    createdAt: row.created_at || new Date().toISOString(),
  };
}

function mapSupplierBillRow(row: any): SupplierBill {
  return {
    id: row.id,
    billNumber: row.bill_number,
    supplierInvoiceNumber: row.supplier_invoice_number || row.notes || row.bill_number,
    organizationId: row.organization_id,
    branchId: row.branch_id || 'ALL',
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    supplierGstin: row.supplier_gstin || undefined,
    purchaseOrderId: row.purchase_order_id || undefined,
    poNumber: row.po_number || undefined,
    billDate: row.bill_date,
    dueDate: row.due_date || row.bill_date,
    subtotal: Number(row.subtotal || 0),
    taxableTotal: Number(row.taxable_total || 0),
    gstTotal: Number(row.gst_total || 0),
    discountTotal: Number(row.discount_total || 0),
    additionalCharges: Number(row.additional_charges || 0),
    totalAmount: Number(row.total_amount || 0),
    paidAmount: Number(row.paid_amount || 0),
    outstandingAmount: Number(row.outstanding_amount || 0),
    status: row.status,
    notes: row.notes || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSupplierPaymentRow(row: any): SupplierPayment {
  return {
    id: row.id,
    paymentNumber: row.payment_number,
    organizationId: row.organization_id,
    branchId: row.branch_id || 'ALL',
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    supplierBillId: row.supplier_bill_id || undefined,
    billNumber: row.bill_number || undefined,
    amount: Number(row.amount || 0),
    paymentMethod: row.payment_method,
    bankAccountId: row.bank_account_id || undefined,
    bankAccountName: row.bank_account_name || undefined,
    paymentDate: row.payment_date,
    referenceNumber: row.reference_number || undefined,
    notes: row.notes || undefined,
    allocatedBills: Array.isArray(row.allocated_bills) ? row.allocated_bills : undefined,
    isAdvance: Boolean(row.is_advance),
    status: row.status === 'REVERSED' ? 'REVERSED' : 'COMPLETED',
    reversalReason: row.reversal_reason || undefined,
    reversedAt: row.reversed_at || undefined,
    reversedBy: row.reversed_by || undefined,
    createdBy: row.created_by,
    createdByName: row.created_by_name || undefined,
    createdAt: row.created_at,
  };
}

export async function fetchSuppliersFromSupabase(
  organizationId?: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<Supplier[] | null> {
  const supabase = getSupabase();
  if (!supabase) return null;

  return cachedTenantQuery({
    namespace: 'suppliers',
    organizationId,
    key: 'all',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        let q = supabase
          .from('suppliers')
          .select(SELECT_COLUMNS.suppliers)
          .is('deleted_at', null)
          .order('name');
        if (organizationId) q = q.eq('organization_id', organizationId);
        const { data, error } = await q;

        if (error || !data) return null;

        return data.filter((row: any) => !row.deleted_at).map(mapSupplierRow);
      } catch {
        return null;
      }
    },
  });
}

export async function fetchSuppliersPaginated(
  options: PaginatedQueryOptions = {}
): Promise<PaginatedResult<Supplier> | null> {
  const supabase = getSupabase();
  if (!supabase) return null;
  const { page, pageSize, from, to } = buildPaginationRange(options.page, options.pageSize);
  const key = `p=${page}&s=${pageSize}&q=${options.search || ''}`;

  return cachedTenantQuery({
    namespace: 'suppliers_paginated',
    organizationId: options.organizationId,
    branchId: options.branchId,
    key,
    forceRefresh: options.forceRefresh,
    signal: options.signal,
    fetcher: async () => {
      try {
        let q = supabase
          .from('suppliers')
          .select(SELECT_COLUMNS.suppliers, { count: 'exact' })
          .is('deleted_at', null);
        if (options.organizationId) q = q.eq('organization_id', options.organizationId);
        if (options.search?.trim()) {
          const safe = options.search.trim().replace(/[,%()]/g, ' ').trim();
          if (safe) q = q.or(`name.ilike.%${safe}%,phone.ilike.%${safe}%,gstin.ilike.%${safe}%`);
        }
        const { data, error, count } = await q.order('name').range(from, to);
        if (error || !data) return null;
        const items = data.map(mapSupplierRow);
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

export async function saveSupplierInSupabase(
  supplier: Supplier,
  organizationId?: string
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };
  const resolvedOrgId = (organizationId || '').trim();
  if (!resolvedOrgId) {
    return { success: false, error: 'Active organization context is required to save suppliers.' };
  }

  try {
    const payload: Record<string, any> = {
      id: supplier.id,
      organization_id: resolvedOrgId,
      name: supplier.name,
      contact_person: supplier.contactPerson || null,
      phone: supplier.phone,
      email: supplier.email || null,
      gstin: supplier.gstin || null,
      address: supplier.address || null,
      city: supplier.city || null,
      state: supplier.state || 'Karnataka',
      opening_balance: Number(supplier.openingBalance ?? 0),
      current_payable_balance: Number(supplier.currentPayableBalance ?? supplier.outstandingBalance ?? 0),
      category: supplier.category || null,
      is_active: supplier.status === 'ACTIVE',
      created_at: supplier.createdAt || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const { error } = await supabase.from('suppliers').upsert(payload, { onConflict: 'id' });
    if (error && error.message?.toLowerCase().includes('opening_balance')) {
      delete payload.opening_balance;
      delete payload.current_payable_balance;
      delete payload.category;
      const { error: fallbackErr } = await supabase.from('suppliers').upsert(payload, { onConflict: 'id' });
      if (fallbackErr) return { success: false, error: fallbackErr.message };
      invalidateTenantCache(resolvedOrgId, 'suppliers');
      invalidateTenantCache(resolvedOrgId, 'suppliers_paginated');
      return { success: true };
    }
    if (error) return { success: false, error: error.message };
    invalidateTenantCache(resolvedOrgId, 'suppliers');
    invalidateTenantCache(resolvedOrgId, 'suppliers_paginated');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function createSupplierInSupabase(
  supplier: Supplier,
  organizationId?: string
): Promise<{ success: boolean; error?: string }> {
  return saveSupplierInSupabase(supplier, organizationId);
}

export async function deleteSupplierInSupabase(
  id: string,
  organizationId?: string
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };

  try {
    const now = new Date().toISOString();
    let softQ = supabase
      .from('suppliers')
      .update({ is_active: false, deleted_at: now, updated_at: now })
      .eq('id', id);
    if (organizationId) softQ = softQ.eq('organization_id', organizationId);
    const { error } = await softQ;

    if (error && error.message?.toLowerCase().includes('deleted_at')) {
      let hardQ = supabase.from('suppliers').delete().eq('id', id);
      if (organizationId) hardQ = hardQ.eq('organization_id', organizationId);
      const { error: delErr } = await hardQ;
      if (delErr) return { success: false, error: delErr.message };
      invalidateTenantCache(organizationId, 'suppliers');
      invalidateTenantCache(organizationId, 'suppliers_paginated');
      return { success: true };
    }
    if (error) return { success: false, error: error.message };
    invalidateTenantCache(organizationId, 'suppliers');
    invalidateTenantCache(organizationId, 'suppliers_paginated');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function fetchExpensesFromSupabase(
  organizationId?: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<Expense[] | null> {
  const supabase = getSupabase();
  if (!supabase) return null;

  return cachedTenantQuery({
    namespace: 'expenses',
    organizationId,
    key: 'all',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        const pageSize = 500;
        const maxRows = 5000;
        const allRows: any[] = [];
        let from = 0;

        while (from < maxRows) {
          let q = supabase
            .from('expenses')
            .select(SELECT_COLUMNS.expenses)
            .is('deleted_at', null)
            .order('date', { ascending: false })
            .range(from, from + pageSize - 1);
          if (organizationId) q = q.eq('organization_id', organizationId);
          const { data, error } = await q;
          if (error || !data) {
            if (allRows.length === 0) return null;
            break;
          }
          allRows.push(...data);
          if (data.length < pageSize) break;
          from += pageSize;
        }

        return allRows
          .filter((row: any) => !row.deleted_at)
          .map((row: any) => ({
            id: row.id,
            organizationId: row.organization_id,
            branchId: row.branch_id,
            category: row.category as any,
            vendor: row.paid_to,
            date: row.date,
            amount: Number(row.amount),
            gstPaid: Number(row.gst_paid ?? 0),
            isGstInputEligible:
              row.is_gst_input_eligible !== undefined ? Boolean(row.is_gst_input_eligible) : true,
            paymentMode: (row.payment_mode as any) || 'UPI',
            invoiceRef: row.receipt_ref || undefined,
            notes: row.notes || undefined,
          }));
      } catch {
        return null;
      }
    },
  });
}

export async function createExpenseInSupabase(
  expense: Expense,
  recordedBy?: string
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };
  const resolvedOrgId = (expense.organizationId || '').trim();
  const resolvedBranchId = (expense.branchId || '').trim();
  if (!resolvedOrgId || !resolvedBranchId) {
    return { success: false, error: 'Active organization and branch context are required to record expenses.' };
  }

  try {
    const payload: Record<string, any> = {
      id: expense.id,
      organization_id: resolvedOrgId,
      branch_id: resolvedBranchId,
      category: expense.category,
      amount: expense.amount,
      gst_paid: Number(expense.gstPaid || 0),
      is_gst_input_eligible: Boolean(expense.isGstInputEligible),
      paid_to: expense.vendor,
      payment_mode: expense.paymentMode,
      receipt_ref: expense.invoiceRef || null,
      notes: expense.notes || null,
      recorded_by: recordedBy || 'Staff',
      date: expense.date,
      created_at: new Date().toISOString(),
    };

    const { error } = await supabase.from('expenses').upsert(payload, { onConflict: 'id' });
    if (error && error.message?.toLowerCase().includes('gst_paid')) {
      delete payload.gst_paid;
      delete payload.is_gst_input_eligible;
      const { error: fallbackErr } = await supabase.from('expenses').upsert(payload, { onConflict: 'id' });
      if (fallbackErr) return { success: false, error: fallbackErr.message };
      invalidateTenantCache(resolvedOrgId, 'expenses');
      return { success: true };
    }
    if (error) return { success: false, error: error.message };
    invalidateTenantCache(resolvedOrgId, 'expenses');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function updateExpenseInSupabase(
  expense: Expense,
  recordedBy?: string
): Promise<{ success: boolean; error?: string }> {
  return createExpenseInSupabase(expense, recordedBy);
}

export async function deleteExpenseInSupabase(
  id: string,
  organizationId?: string
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };

  try {
    const now = new Date().toISOString();
    let softQ = supabase
      .from('expenses')
      .update({ deleted_at: now, updated_at: now })
      .eq('id', id);
    if (organizationId) softQ = softQ.eq('organization_id', organizationId);
    const { error } = await softQ;

    if (error && error.message?.toLowerCase().includes('deleted_at')) {
      let hardQ = supabase.from('expenses').delete().eq('id', id);
      if (organizationId) hardQ = hardQ.eq('organization_id', organizationId);
      const { error: delErr } = await hardQ;
      if (delErr) return { success: false, error: delErr.message };
      invalidateTenantCache(organizationId, 'expenses');
      return { success: true };
    }
    if (error) return { success: false, error: error.message };
    invalidateTenantCache(organizationId, 'expenses');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function fetchPurchaseOrdersFromSupabase(
  organizationId: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<PurchaseOrder[] | null> {
  const supabase = getSupabase();
  if (!supabase || !organizationId || isTableMarkedUnavailable('purchase_orders')) return null;

  return cachedTenantQuery({
    namespace: 'purchase_orders',
    organizationId,
    key: 'all',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        const { data, error } = await supabase
          .from('purchase_orders')
          .select(SELECT_COLUMNS.purchaseOrders)
          .eq('organization_id', organizationId)
          .order('created_at', { ascending: false })
          .limit(200);

        if (error) {
          handleSchemaTableError('purchase_orders', error);
          return null;
        }
        if (!data) return null;

        return data.map((row: any) => ({
          id: row.id,
          poNumber: row.po_number,
          organizationId: row.organization_id,
          branchId: row.branch_id || 'ALL',
          supplierId: row.supplier_id,
          supplierName: row.supplier_name,
          supplierGstin: row.supplier_gstin,
          orderDate: row.order_date,
          expectedDeliveryDate: row.expected_delivery_date,
          subtotal: Number(row.subtotal || 0),
          taxTotal: Number(row.tax_total || 0),
          discountTotal: Number(row.discount_total || 0),
          additionalCharges: Number(row.additional_charges || 0),
          grandTotal: Number(row.grand_total || 0),
          receivedTotal: Number(row.received_total || 0),
          status: row.status,
          notes: row.notes,
          items: (row.purchase_order_items || []).map((i: any) => ({
            id: i.id,
            productId: i.product_id,
            productName: i.product_name,
            orderedQuantity: Number(i.ordered_quantity),
            receivedQuantity: Number(i.received_quantity || 0),
            unitPrice: Number(i.unit_price),
            taxRate: Number(i.tax_rate || 0),
            taxAmount: Number(i.tax_amount || 0),
            total: Number(i.total),
          })),
          createdBy: row.created_by,
          createdByName: row.created_by_name,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }));
      } catch {
        return null;
      }
    },
  });
}

export async function savePurchaseOrderToSupabase(po: PurchaseOrder): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };
  if (isTableMarkedUnavailable('purchase_orders')) {
    return { success: false, error: 'Supabase purchase_orders schema migration pending' };
  }
  try {
    const { error } = await supabase.from('purchase_orders').upsert({
      id: po.id,
      po_number: po.poNumber,
      organization_id: po.organizationId,
      branch_id: sanitizeBranchIdForDb(po.branchId),
      supplier_id: po.supplierId,
      supplier_name: po.supplierName,
      supplier_gstin: po.supplierGstin || null,
      order_date: po.orderDate,
      expected_delivery_date: po.expectedDeliveryDate || null,
      subtotal: Number(po.subtotal || 0),
      tax_total: Number(po.taxTotal || 0),
      discount_total: Number(po.discountTotal || 0),
      additional_charges: Number(po.additionalCharges || 0),
      grand_total: Number(po.grandTotal || 0),
      received_total: Number(po.receivedTotal || 0),
      status: po.status,
      notes: po.notes || null,
      created_by: po.createdBy,
      created_by_name: po.createdByName || null,
      updated_at: new Date().toISOString(),
    });
    if (error) {
      handleSchemaTableError('purchase_orders', error);
      return { success: false, error: error.message };
    }

    if (Array.isArray(po.items) && po.items.length > 0) {
      await supabase.from('purchase_order_items').delete().eq('purchase_order_id', po.id);
      const { error: itemsErr } = await supabase.from('purchase_order_items').insert(
        po.items.map((i, idx) => ({
          id: i.id || `${po.id}_poi_${idx + 1}`,
          purchase_order_id: po.id,
          product_id: i.productId,
          product_name: i.productName,
          ordered_quantity: Number(i.orderedQuantity || 1),
          received_quantity: Number(i.receivedQuantity || 0),
          unit_price: Number(i.unitPrice ?? i.purchasePrice ?? 0),
          tax_rate: Number(i.taxRate ?? i.gstRate ?? 0),
          tax_amount: Number(i.taxAmount || 0),
          total: Number(i.total || 0),
        }))
      );
      if (itemsErr) return { success: false, error: itemsErr.message };
    }
    invalidateTenantCache(po.organizationId, 'purchase_orders');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to save purchase order' };
  }
}

export async function fetchGoodsReceiptsFromSupabase(
  organizationId: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<GoodsReceipt[] | null> {
  const supabase = getSupabase();
  if (!supabase || !organizationId || isTableMarkedUnavailable('goods_receipts')) return null;

  return cachedTenantQuery({
    namespace: 'goods_receipts',
    organizationId,
    key: 'all',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        const { data, error } = await supabase
          .from('goods_receipts')
          .select(SELECT_COLUMNS.goodsReceipts)
          .eq('organization_id', organizationId)
          .order('created_at', { ascending: false })
          .limit(200);
        if (error) {
          handleSchemaTableError('goods_receipts', error);
          return null;
        }
        if (!data) return null;

        return data.map((row: any) => ({
          id: row.id,
          grnNumber: row.grn_number,
          organizationId: row.organization_id,
          branchId: row.branch_id || 'ALL',
          purchaseOrderId: row.purchase_order_id || undefined,
          poNumber: row.po_number || undefined,
          supplierId: row.supplier_id,
          supplierName: row.supplier_name,
          receiptDate: row.received_date,
          receivedDate: row.received_date,
          receivedBy: row.received_by,
          receivedByName: row.received_by_name || undefined,
          notes: row.notes || undefined,
          items: (row.goods_receipt_items || []).map((i: any) => ({
            id: i.id,
            goodsReceiptId: row.id,
            productId: i.product_id,
            productName: i.product_name,
            receivedQuantity: Number(i.quantity_received),
            quantityReceived: Number(i.quantity_received),
            unitPrice: Number(i.unit_price || 0),
            unitCost: Number(i.unit_price || 0),
            batchNumber: i.batch_number || undefined,
            expiryDate: i.expiry_date || undefined,
          })),
          createdAt: row.created_at,
        }));
      } catch {
        return null;
      }
    },
  });
}

export async function saveGoodsReceiptToSupabase(grn: GoodsReceipt): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };
  if (isTableMarkedUnavailable('goods_receipts')) {
    return { success: false, error: 'Supabase goods_receipts schema migration pending' };
  }
  try {
    const { error } = await supabase.from('goods_receipts').upsert({
      id: grn.id,
      grn_number: grn.grnNumber,
      organization_id: grn.organizationId,
      branch_id: sanitizeBranchIdForDb(grn.branchId),
      purchase_order_id: grn.purchaseOrderId || null,
      po_number: grn.poNumber || null,
      supplier_id: grn.supplierId,
      supplier_name: grn.supplierName,
      received_date: grn.receivedDate || grn.receiptDate || new Date().toISOString().slice(0, 10),
      received_by: grn.receivedBy,
      received_by_name: grn.receivedByName || null,
      notes: grn.notes || null,
    });
    if (error) {
      handleSchemaTableError('goods_receipts', error);
      return { success: false, error: error.message };
    }

    if (Array.isArray(grn.items) && grn.items.length > 0) {
      await supabase.from('goods_receipt_items').delete().eq('goods_receipt_id', grn.id);
      const { error: itemsErr } = await supabase.from('goods_receipt_items').insert(
        grn.items.map((i, idx) => ({
          id: i.id || `${grn.id}_gri_${idx + 1}`,
          goods_receipt_id: grn.id,
          product_id: i.productId,
          product_name: i.productName,
          quantity_received: Number(i.quantityReceived ?? i.receivedQuantity ?? 1),
          unit_price: Number(i.unitPrice ?? i.unitCost ?? 0),
          batch_number: i.batchNumber || null,
          expiry_date: i.expiryDate || null,
        }))
      );
      if (itemsErr) return { success: false, error: itemsErr.message };
    }
    invalidateTenantCache(grn.organizationId, 'goods_receipts');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to save goods receipt' };
  }
}

export async function fetchSupplierBillsFromSupabase(
  organizationId: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<SupplierBill[] | null> {
  const supabase = getSupabase();
  if (!supabase || !organizationId || isTableMarkedUnavailable('supplier_bills')) return null;

  return cachedTenantQuery({
    namespace: 'supplier_bills',
    organizationId,
    key: 'all',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        const pageSize = 500;
        const maxRows = 5000;
        const allRows: any[] = [];
        let from = 0;

        while (from < maxRows) {
          const { data, error } = await supabase
            .from('supplier_bills')
            .select(SELECT_COLUMNS.supplierBills)
            .eq('organization_id', organizationId)
            .order('created_at', { ascending: false })
            .range(from, from + pageSize - 1);
          if (error) {
            handleSchemaTableError('supplier_bills', error);
            if (allRows.length === 0) return null;
            break;
          }
          if (!data) break;
          allRows.push(...data);
          if (data.length < pageSize) break;
          from += pageSize;
        }

        return allRows.map(mapSupplierBillRow);
      } catch {
        return null;
      }
    },
  });
}

export async function fetchSupplierBillsPaginated(
  options: PaginatedQueryOptions
): Promise<PaginatedResult<SupplierBill> | null> {
  const supabase = getSupabase();
  if (!supabase || !options.organizationId || isTableMarkedUnavailable('supplier_bills')) return null;
  const { page, pageSize, from, to } = buildPaginationRange(options.page, options.pageSize);
  const key = `p=${page}&s=${pageSize}&st=${options.status || 'ALL'}`;

  return cachedTenantQuery({
    namespace: 'supplier_bills_paginated',
    organizationId: options.organizationId,
    branchId: options.branchId,
    key,
    forceRefresh: options.forceRefresh,
    signal: options.signal,
    fetcher: async () => {
      try {
        let q = supabase
          .from('supplier_bills')
          .select(SELECT_COLUMNS.supplierBills, { count: 'exact' })
          .eq('organization_id', options.organizationId!);
        if (options.status && options.status !== 'ALL') {
          q = q.eq('status', options.status);
        }
        const { data, error, count } = await q.order('created_at', { ascending: false }).range(from, to);
        if (error) {
          handleSchemaTableError('supplier_bills', error);
          return null;
        }
        if (!data) return null;
        const items = data.map(mapSupplierBillRow);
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

export async function saveSupplierBillToSupabase(bill: SupplierBill): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };
  if (isTableMarkedUnavailable('supplier_bills')) {
    return { success: false, error: 'Supabase supplier_bills schema migration pending' };
  }
  try {
    const dbStatus = bill.status === 'UNPAID' ? 'PENDING' : bill.status;
    const { error } = await supabase.from('supplier_bills').upsert({
      id: bill.id,
      bill_number: bill.billNumber,
      organization_id: bill.organizationId,
      branch_id: sanitizeBranchIdForDb(bill.branchId),
      purchase_order_id: bill.purchaseOrderId || null,
      po_number: bill.poNumber || null,
      supplier_id: bill.supplierId,
      supplier_name: bill.supplierName,
      supplier_gstin: bill.supplierGstin || null,
      bill_date: bill.billDate,
      due_date: bill.dueDate || null,
      subtotal: Number(bill.subtotal || 0),
      taxable_total: Number(bill.taxableTotal || 0),
      gst_total: Number(bill.gstTotal || 0),
      discount_total: Number(bill.discountTotal || 0),
      additional_charges: Number(bill.additionalCharges || 0),
      total_amount: Number(bill.totalAmount || 0),
      paid_amount: Number(bill.paidAmount || 0),
      outstanding_amount: Number(bill.outstandingAmount || 0),
      status: dbStatus,
      notes: bill.notes || bill.supplierInvoiceNumber || null,
      updated_at: new Date().toISOString(),
    });
    if (error) {
      handleSchemaTableError('supplier_bills', error);
      return { success: false, error: error.message };
    }
    invalidateTenantCache(bill.organizationId, 'supplier_bills');
    invalidateTenantCache(bill.organizationId, 'supplier_bills_paginated');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to save supplier bill' };
  }
}

export async function fetchSupplierPaymentsFromSupabase(
  organizationId: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<SupplierPayment[] | null> {
  const supabase = getSupabase();
  if (!supabase || !organizationId || isTableMarkedUnavailable('supplier_payments')) return null;

  return cachedTenantQuery({
    namespace: 'supplier_payments',
    organizationId,
    key: 'all',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        const { data, error } = await supabase
          .from('supplier_payments')
          .select(SELECT_COLUMNS.supplierPayments)
          .eq('organization_id', organizationId)
          .order('created_at', { ascending: false })
          .limit(300);
        if (error) {
          handleSchemaTableError('supplier_payments', error);
          return null;
        }
        if (!data) return null;

        return data.map(mapSupplierPaymentRow);
      } catch {
        return null;
      }
    },
  });
}

export async function saveSupplierPaymentToSupabase(
  payment: SupplierPayment
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };
  if (isTableMarkedUnavailable('supplier_payments')) {
    return { success: false, error: 'Supabase supplier_payments schema migration pending' };
  }
  try {
    const rawMethod = String(payment.paymentMethod || 'BANK').toUpperCase();
    const dbMethod = ['CASH', 'UPI', 'CARD', 'BANK', 'CHEQUE', 'NEFT/RTGS'].includes(rawMethod) ? rawMethod : 'BANK';
    const baseRow: Record<string, any> = {
      id: payment.id,
      payment_number: payment.paymentNumber,
      organization_id: payment.organizationId,
      branch_id: sanitizeBranchIdForDb(payment.branchId),
      supplier_id: payment.supplierId,
      supplier_name: payment.supplierName,
      supplier_bill_id: payment.supplierBillId || null,
      bill_number: payment.billNumber || null,
      amount: Number(payment.amount || 0),
      payment_method: dbMethod,
      bank_account_id: payment.bankAccountId || null,
      bank_account_name: payment.bankAccountName || null,
      payment_date: payment.paymentDate,
      reference_number: payment.referenceNumber || null,
      notes: payment.notes || null,
      allocated_bills: Array.isArray(payment.allocatedBills) ? payment.allocatedBills : [],
      is_advance: Boolean(payment.isAdvance),
      status: payment.status === 'REVERSED' ? 'REVERSED' : 'COMPLETED',
      reversal_reason: payment.reversalReason || null,
      reversed_at: payment.reversedAt || null,
      reversed_by: payment.reversedBy || null,
      created_by: payment.createdBy,
      created_by_name: payment.createdByName || null,
    };

    const { error } = await supabase.from('supplier_payments').upsert(baseRow);
    if (error && (error.message?.includes('allocated_bills') || error.message?.includes('is_advance'))) {
      delete baseRow.allocated_bills;
      delete baseRow.is_advance;
      delete baseRow.status;
      delete baseRow.reversal_reason;
      delete baseRow.reversed_at;
      delete baseRow.reversed_by;
      const { error: fallbackErr } = await supabase.from('supplier_payments').upsert(baseRow);
      if (fallbackErr) return { success: false, error: fallbackErr.message };
      invalidateTenantCache(payment.organizationId, 'supplier_payments');
      return { success: true };
    }
    if (error) {
      handleSchemaTableError('supplier_payments', error);
      return { success: false, error: error.message };
    }
    invalidateTenantCache(payment.organizationId, 'supplier_payments');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to save supplier payment' };
  }
}
