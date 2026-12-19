/**
 * SLATE POS — Customers, Receivables & Customer Receipts Service
 */

import { Customer, CustomerReceipt } from '../../types';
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

function mapCustomerRow(row: any): Customer {
  return {
    id: row.id,
    name: row.name,
    companyName: row.company_name || undefined,
    phone: row.phone,
    email: row.email || undefined,
    gstin: row.gstin || undefined,
    address: row.address || undefined,
    shippingAddress: row.shipping_address || undefined,
    city: row.city || undefined,
    state: row.state || 'Karnataka',
    creditLimit: Number(row.credit_limit || 25000),
    currentReceivableBalance: Number(row.current_receivable_balance || 0),
    totalOrdersCount: Number(row.total_orders_count || 0),
    createdAt: row.created_at || new Date().toISOString(),
  };
}

function mapCustomerReceiptRow(row: any): CustomerReceipt {
  return {
    id: row.id,
    receiptNumber: row.receipt_number,
    organizationId: row.organization_id,
    branchId: row.branch_id || 'ALL',
    customerId: row.customer_id,
    customerName: row.customer_name,
    amount: Number(row.amount || 0),
    allocatedAmount: Number(row.allocated_amount || 0),
    unallocatedAdvance: Number(row.unallocated_advance || 0),
    paymentMethod: row.payment_method,
    bankAccountId: row.bank_account_id || undefined,
    bankAccountName: row.bank_account_name || undefined,
    receiptDate: row.receipt_date,
    referenceNumber: row.reference_number || undefined,
    notes: row.notes || undefined,
    allocations: Array.isArray(row.allocations) ? row.allocations : [],
    status: row.status === 'REVERSED' ? 'REVERSED' : 'COMPLETED',
    reversalReason: row.reversal_reason || undefined,
    reversedAt: row.reversed_at || undefined,
    reversedBy: row.reversed_by || undefined,
    journalEntryId: row.journal_entry_id || undefined,
    journalNumber: row.journal_number || undefined,
    createdBy: row.created_by,
    createdByName: row.created_by_name || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function fetchCustomersFromSupabase(
  organizationId?: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<Customer[] | null> {
  const supabase = getSupabase();
  if (!supabase) return null;

  return cachedTenantQuery({
    namespace: 'customers',
    organizationId,
    key: 'all',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        let q = supabase
          .from('customers')
          .select(SELECT_COLUMNS.customers)
          .is('deleted_at', null)
          .order('name');
        if (organizationId) q = q.eq('organization_id', organizationId);
        const { data, error } = await q;

        if (error || !data) return null;

        return data.filter((row: any) => !row.deleted_at).map(mapCustomerRow);
      } catch {
        return null;
      }
    },
  });
}

export async function fetchCustomersPaginated(
  options: PaginatedQueryOptions = {}
): Promise<PaginatedResult<Customer> | null> {
  const supabase = getSupabase();
  if (!supabase) return null;
  const { page, pageSize, from, to } = buildPaginationRange(options.page, options.pageSize);
  const key = `p=${page}&s=${pageSize}&q=${options.search || ''}`;

  return cachedTenantQuery({
    namespace: 'customers_paginated',
    organizationId: options.organizationId,
    branchId: options.branchId,
    key,
    forceRefresh: options.forceRefresh,
    signal: options.signal,
    fetcher: async () => {
      try {
        let q = supabase
          .from('customers')
          .select(SELECT_COLUMNS.customers, { count: 'exact' })
          .is('deleted_at', null);

        if (options.organizationId) q = q.eq('organization_id', options.organizationId);
        const searchTerm = options.search?.trim();
        if (searchTerm) {
          const safe = searchTerm.replace(/[,%()]/g, ' ').trim();
          if (safe) q = q.or(`name.ilike.%${safe}%,phone.ilike.%${safe}%,gstin.ilike.%${safe}%`);
        }

        const { data, error, count } = await q.order('name').range(from, to);
        if (error || !data) return null;

        const items = data.map(mapCustomerRow);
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

export async function createCustomerInSupabase(
  customer: Customer,
  organizationId?: string,
  branchId?: string
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };
  const resolvedOrgId = (organizationId || '').trim();
  const resolvedBranchId = (branchId || '').trim();
  if (!resolvedOrgId || !resolvedBranchId) {
    return { success: false, error: 'Active organization and branch context are required to create customers.' };
  }

  try {
    const basePayload: Record<string, any> = {
      id: customer.id,
      organization_id: resolvedOrgId,
      branch_id: resolvedBranchId,
      name: customer.name,
      company_name: customer.companyName || null,
      phone: customer.phone,
      email: customer.email || null,
      gstin: customer.gstin || null,
      address: customer.address || null,
      shipping_address: customer.shippingAddress || null,
      city: customer.city || 'Bengaluru',
      state: customer.state || 'Karnataka',
      state_code: '29',
      credit_limit: customer.creditLimit ?? 25000,
      current_receivable_balance: customer.currentReceivableBalance ?? 0,
      total_orders_count: customer.totalOrdersCount ?? 0,
      created_at: customer.createdAt || new Date().toISOString(),
    };
    const { error } = await supabase.from('customers').upsert(basePayload, { onConflict: 'id' });

    if (error && error.message?.toLowerCase().includes('company_name')) {
      delete basePayload.company_name;
      delete basePayload.shipping_address;
      const { error: fallbackErr } = await supabase.from('customers').upsert(basePayload, { onConflict: 'id' });
      if (fallbackErr) return { success: false, error: fallbackErr.message };
      invalidateTenantCache(resolvedOrgId, 'customers');
      invalidateTenantCache(resolvedOrgId, 'customers_paginated');
      return { success: true };
    }
    if (error) return { success: false, error: error.message };
    invalidateTenantCache(resolvedOrgId, 'customers');
    invalidateTenantCache(resolvedOrgId, 'customers_paginated');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function updateCustomerInSupabase(
  id: string,
  updates: Partial<Customer>,
  organizationId?: string
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };

  try {
    const dbUpdates: Record<string, any> = {
      updated_at: new Date().toISOString(),
    };
    if (updates.name !== undefined) dbUpdates.name = updates.name;
    if (updates.companyName !== undefined) dbUpdates.company_name = updates.companyName || null;
    if (updates.phone !== undefined) dbUpdates.phone = updates.phone;
    if (updates.email !== undefined) dbUpdates.email = updates.email || null;
    if (updates.gstin !== undefined) dbUpdates.gstin = updates.gstin || null;
    if (updates.address !== undefined) dbUpdates.address = updates.address || null;
    if (updates.shippingAddress !== undefined) dbUpdates.shipping_address = updates.shippingAddress || null;
    if (updates.city !== undefined) dbUpdates.city = updates.city || null;
    if (updates.state !== undefined) dbUpdates.state = updates.state;
    if (updates.creditLimit !== undefined) dbUpdates.credit_limit = updates.creditLimit;
    if (updates.currentReceivableBalance !== undefined) {
      dbUpdates.current_receivable_balance = updates.currentReceivableBalance;
    }

    let updateQ = supabase.from('customers').update(dbUpdates).eq('id', id);
    if (organizationId) updateQ = updateQ.eq('organization_id', organizationId);
    const { error } = await updateQ;
    if (error) return { success: false, error: error.message };
    invalidateTenantCache(organizationId, 'customers');
    invalidateTenantCache(organizationId, 'customers_paginated');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function deleteCustomerInSupabase(
  id: string,
  organizationId?: string
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };

  try {
    const now = new Date().toISOString();
    let softQ = supabase
      .from('customers')
      .update({ deleted_at: now, updated_at: now })
      .eq('id', id);
    if (organizationId) softQ = softQ.eq('organization_id', organizationId);
    const { error } = await softQ;

    if (error && error.message?.toLowerCase().includes('deleted_at')) {
      let hardQ = supabase.from('customers').delete().eq('id', id);
      if (organizationId) hardQ = hardQ.eq('organization_id', organizationId);
      const { error: delErr } = await hardQ;
      if (delErr) return { success: false, error: delErr.message };
      invalidateTenantCache(organizationId, 'customers');
      invalidateTenantCache(organizationId, 'customers_paginated');
      return { success: true };
    }
    if (error) return { success: false, error: error.message };
    invalidateTenantCache(organizationId, 'customers');
    invalidateTenantCache(organizationId, 'customers_paginated');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function allocateCustomerPaymentInSupabase(
  customerId: string,
  amount: number,
  organizationId?: string,
  method: string = 'CASH',
  utrOrRef?: string,
  idempotencyKey?: string
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };

  try {
    const { error: rpcErr } = await supabase.rpc('process_customer_payment_atomic', {
      p_payment_json: {
        organizationId: organizationId || '',
        customerId,
        amount,
        method,
        utrOrRef: utrOrRef || null,
        idempotencyKey: idempotencyKey || `cpay_${customerId}_${Date.now()}`,
      },
    });
    if (!rpcErr) {
      invalidateTenantCache(organizationId, 'customers');
      invalidateTenantCache(organizationId, 'customers_paginated');
      invalidateTenantCache(organizationId, 'sales');
      return { success: true };
    }
    if (!rpcErr.message?.includes('process_customer_payment_atomic')) {
      return { success: false, error: rpcErr.message };
    }

    const { data: cust, error: fetchErr } = await supabase
      .from('customers')
      .select('current_receivable_balance')
      .eq('id', customerId)
      .single();

    if (fetchErr || !cust) return { success: false, error: fetchErr?.message || 'Customer not found' };

    const newBalance = Math.max(0, Number(cust.current_receivable_balance) - amount);
    const { error } = await supabase
      .from('customers')
      .update({ current_receivable_balance: newBalance, updated_at: new Date().toISOString() })
      .eq('id', customerId);

    if (error) return { success: false, error: error.message };
    invalidateTenantCache(organizationId, 'customers');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function fetchCustomerReceiptsFromSupabase(
  organizationId: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<CustomerReceipt[] | null> {
  const supabase = getSupabase();
  if (!supabase || !organizationId || isTableMarkedUnavailable('customer_receipts')) return null;

  return cachedTenantQuery({
    namespace: 'customer_receipts',
    organizationId,
    key: 'all',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        const { data, error } = await supabase
          .from('customer_receipts')
          .select(SELECT_COLUMNS.customerReceipts)
          .eq('organization_id', organizationId)
          .order('created_at', { ascending: false })
          .limit(300);
        if (error) {
          handleSchemaTableError('customer_receipts', error);
          return null;
        }
        if (!data) return null;

        return data.map(mapCustomerReceiptRow);
      } catch {
        return null;
      }
    },
  });
}

export async function fetchCustomerReceiptsPaginated(
  options: PaginatedQueryOptions
): Promise<PaginatedResult<CustomerReceipt> | null> {
  const supabase = getSupabase();
  if (!supabase || !options.organizationId || isTableMarkedUnavailable('customer_receipts')) return null;
  const { page, pageSize, from, to } = buildPaginationRange(options.page, options.pageSize);
  const key = `p=${page}&s=${pageSize}&q=${options.search || ''}`;

  return cachedTenantQuery({
    namespace: 'customer_receipts_paginated',
    organizationId: options.organizationId,
    branchId: options.branchId,
    key,
    forceRefresh: options.forceRefresh,
    signal: options.signal,
    fetcher: async () => {
      try {
        let q = supabase
          .from('customer_receipts')
          .select(SELECT_COLUMNS.customerReceipts, { count: 'exact' })
          .eq('organization_id', options.organizationId!);
        if (options.search?.trim()) {
          const safe = options.search.trim().replace(/[,%()]/g, ' ').trim();
          if (safe) q = q.or(`receipt_number.ilike.%${safe}%,customer_name.ilike.%${safe}%`);
        }
        const { data, error, count } = await q.order('created_at', { ascending: false }).range(from, to);
        if (error) {
          handleSchemaTableError('customer_receipts', error);
          return null;
        }
        if (!data) return null;
        const items = data.map(mapCustomerReceiptRow);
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

export async function saveCustomerReceiptToSupabase(
  receipt: CustomerReceipt
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };
  if (isTableMarkedUnavailable('customer_receipts')) {
    return { success: false, error: 'Supabase customer_receipts schema migration pending' };
  }
  try {
    const rawMethod = String(receipt.paymentMethod || 'CASH').toUpperCase();
    const dbMethod = ['CASH', 'UPI', 'CARD', 'BANK', 'CHEQUE', 'NEFT/RTGS'].includes(rawMethod) ? rawMethod : 'BANK';
    const { error } = await supabase.from('customer_receipts').upsert({
      id: receipt.id,
      receipt_number: receipt.receiptNumber,
      organization_id: receipt.organizationId,
      branch_id: sanitizeBranchIdForDb(receipt.branchId),
      customer_id: receipt.customerId,
      customer_name: receipt.customerName,
      amount: Number(receipt.amount || 0),
      allocated_amount: Number(receipt.allocatedAmount || 0),
      unallocated_advance: Number(receipt.unallocatedAdvance || 0),
      payment_method: dbMethod,
      bank_account_id: receipt.bankAccountId || null,
      bank_account_name: receipt.bankAccountName || null,
      receipt_date: receipt.receiptDate,
      reference_number: receipt.referenceNumber || null,
      notes: receipt.notes || null,
      allocations: Array.isArray(receipt.allocations) ? receipt.allocations : [],
      status: receipt.status === 'REVERSED' ? 'REVERSED' : 'COMPLETED',
      reversal_reason: receipt.reversalReason || null,
      reversed_at: receipt.reversedAt || null,
      reversed_by: receipt.reversedBy || null,
      journal_entry_id: receipt.journalEntryId || null,
      journal_number: receipt.journalNumber || null,
      created_by: receipt.createdBy,
      created_by_name: receipt.createdByName || null,
      updated_at: new Date().toISOString(),
    });
    if (error) {
      handleSchemaTableError('customer_receipts', error);
      return { success: false, error: error.message };
    }
    invalidateTenantCache(receipt.organizationId, 'customer_receipts');
    invalidateTenantCache(receipt.organizationId, 'customer_receipts_paginated');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to save customer receipt' };
  }
}
