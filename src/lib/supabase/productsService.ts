/**
 * SLATE POS — Products, Services, Barcodes & Stock Movements Service
 */

import { Product, StockMovement } from '../../types';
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

function mapDbProductRow(row: any): Product {
  const itemType = row.item_type === 'SERVICE' ? 'SERVICE' : 'PRODUCT';
  const trackInventory =
    itemType === 'SERVICE'
      ? false
      : row.track_inventory !== undefined && row.track_inventory !== null
      ? Boolean(row.track_inventory)
      : true;

  return {
    id: row.id,
    itemType,
    sku: row.sku || '',
    barcode: row.barcode || '',
    hsn: row.hsn || '',
    sacCode: row.sac_code || undefined,
    name: row.name,
    description: row.description || undefined,
    brand: row.brand || undefined,
    categoryId: row.category_id || '',
    categoryName: row.category_name || '',
    unit: row.unit || (itemType === 'SERVICE' ? 'SERVICE' : 'PCS'),
    costPrice: Number(row.cost_price || 0),
    sellingPrice: Number(row.selling_price || 0),
    gstRate: Number(row.gst_rate || 0),
    currentStock: itemType === 'SERVICE' ? 0 : Number(row.current_stock || 0),
    stockLevel: itemType === 'SERVICE' ? 0 : Number(row.current_stock || 0),
    minStockAlert: Number(row.min_stock_alert ?? row.min_stock_threshold ?? 10),
    reorderLevel:
      row.reorder_level !== undefined && row.reorder_level !== null ? Number(row.reorder_level) : undefined,
    barcodeType: row.barcode_type || undefined,
    barcodeSource: row.barcode_source || undefined,
    trackInventory,
    branchAvailability: Array.isArray(row.branch_availability) ? row.branch_availability : undefined,
    imageUrl: row.image_url || undefined,
    isActive: row.is_active !== false,
    updatedAt: row.updated_at || new Date().toISOString(),
  };
}

function classifyProductSupabaseError(err: any): {
  message: string;
  errorCode: 'VALIDATION' | 'CONFLICT' | 'SCHEMA' | 'NETWORK';
} {
  const code = String(err?.code || '');
  const msg = String(err?.message || err?.details || 'Database error');
  const lower = msg.toLowerCase();

  if (code === '23505' || lower.includes('duplicate key') || lower.includes('unique constraint')) {
    if (lower.includes('barcode')) {
      return { message: 'This barcode is already assigned to another item in your organization.', errorCode: 'CONFLICT' };
    }
    if (lower.includes('sku')) {
      return { message: 'This SKU / Item Code already exists in your organization.', errorCode: 'CONFLICT' };
    }
    return { message: msg, errorCode: 'CONFLICT' };
  }
  if (code === '42703' || code === 'PGRST204' || (lower.includes('column') && lower.includes('does not exist'))) {
    return { message: msg, errorCode: 'SCHEMA' };
  }
  if (code === '23503' || code === '23502' || code === '23514' || code === '22P02') {
    return { message: msg, errorCode: 'VALIDATION' };
  }
  return { message: msg, errorCode: 'NETWORK' };
}

export async function fetchProductsFromSupabase(
  organizationId?: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<Product[] | null> {
  const supabase = getSupabase();
  if (!supabase) return null;

  return cachedTenantQuery({
    namespace: 'products',
    organizationId,
    key: 'all',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        let query = supabase
          .from('products')
          .select(SELECT_COLUMNS.products)
          .is('deleted_at', null)
          .order('name');
        if (organizationId) query = query.eq('organization_id', organizationId);
        let { data, error } = await query;

        if (error && (String(error.code) === '42703' || String(error.code) === 'PGRST204')) {
          let legacyQ = supabase.from('products').select(SELECT_COLUMNS.productsLegacy).order('name');
          if (organizationId) legacyQ = legacyQ.eq('organization_id', organizationId);
          const legacyRes = await legacyQ;
          data = legacyRes.data as any;
          error = legacyRes.error;
        }

        if (error || !data) return null;

        return data.filter((row: any) => !row.deleted_at).map(mapDbProductRow);
      } catch {
        return null;
      }
    },
  });
}

export async function fetchProductsPaginated(
  options: PaginatedQueryOptions = {}
): Promise<PaginatedResult<Product> | null> {
  const supabase = getSupabase();
  if (!supabase) return null;
  const { page, pageSize, from, to } = buildPaginationRange(options.page, options.pageSize);
  const key = `p=${page}&s=${pageSize}&t=${options.itemType || 'ALL'}&q=${options.search || ''}`;

  return cachedTenantQuery({
    namespace: 'products_paginated',
    organizationId: options.organizationId,
    branchId: options.branchId,
    key,
    forceRefresh: options.forceRefresh,
    signal: options.signal,
    fetcher: async () => {
      try {
        let q = supabase
          .from('products')
          .select(SELECT_COLUMNS.products, { count: 'exact' })
          .is('deleted_at', null);

        if (options.organizationId) {
          q = q.eq('organization_id', options.organizationId);
        }
        if (options.itemType && options.itemType !== 'ALL') {
          q = q.eq('item_type', options.itemType);
        }
        const searchTerm = options.search?.trim();
        if (searchTerm) {
          const safe = searchTerm.replace(/[,%()]/g, ' ').trim();
          if (safe) {
            q = q.or(`name.ilike.%${safe}%,sku.ilike.%${safe}%,barcode.ilike.%${safe}%`);
          }
        }

        const { data, error, count } = await q.order('name').range(from, to);
        if (error || !data) return null;

        const items = data.map(mapDbProductRow);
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

export async function upsertProductBarcodeInSupabase(params: {
  organizationId: string;
  productId: string;
  barcodeValue: string;
  barcodeType?: string;
  isPrimary?: boolean;
}): Promise<boolean> {
  const supabase = getSupabase();
  const cleanBarcode = String(params.barcodeValue || '').trim();
  if (!supabase || !params.organizationId || !params.productId || !cleanBarcode) return false;
  if (isTableMarkedUnavailable('product_barcodes')) return false;

  try {
    if (params.isPrimary !== false) {
      await supabase
        .from('product_barcodes')
        .update({ is_primary: false })
        .eq('organization_id', params.organizationId)
        .eq('product_id', params.productId)
        .neq('barcode_value', cleanBarcode);
    }

    const { error } = await supabase.from('product_barcodes').upsert(
      {
        organization_id: params.organizationId,
        product_id: params.productId,
        barcode_value: cleanBarcode,
        barcode_type: (params.barcodeType || 'EAN13').toUpperCase(),
        is_primary: params.isPrimary !== false,
      },
      { onConflict: 'organization_id,barcode_value' }
    );
    if (error) {
      handleSchemaTableError('product_barcodes', error);
      return false;
    }
    invalidateTenantCache(params.organizationId, 'barcode_lookup');
    return true;
  } catch {
    return false;
  }
}

export async function fetchProductByBarcodeFromSupabase(
  barcode: string,
  organizationId?: string
): Promise<Product | null> {
  const supabase = getSupabase();
  const cleanCode = String(barcode || '').trim();
  if (!supabase || !cleanCode) return null;

  return cachedTenantQuery({
    namespace: 'barcode_lookup',
    organizationId,
    key: cleanCode,
    ttlMs: 10_000,
    fetcher: async () => {
      try {
        if (organizationId && !isTableMarkedUnavailable('product_barcodes')) {
          const { data: bcRow, error: bcErr } = await supabase
            .from('product_barcodes')
            .select('product_id')
            .eq('organization_id', organizationId)
            .eq('barcode_value', cleanCode)
            .maybeSingle();
          if (bcErr) {
            handleSchemaTableError('product_barcodes', bcErr);
          } else if (bcRow?.product_id) {
            const { data: prodRow } = await supabase
              .from('products')
              .select(SELECT_COLUMNS.products)
              .eq('id', bcRow.product_id)
              .is('deleted_at', null)
              .maybeSingle();
            if (prodRow) return mapDbProductRow(prodRow);
          }
        }

        let q = supabase
          .from('products')
          .select(SELECT_COLUMNS.products)
          .eq('barcode', cleanCode)
          .is('deleted_at', null);
        if (organizationId) q = q.eq('organization_id', organizationId);
        const { data, error } = await q.maybeSingle();
        if (error || !data) return null;
        return mapDbProductRow(data);
      } catch {
        return null;
      }
    },
  });
}

export async function createProductInSupabase(
  product: Product,
  organizationId?: string,
  branchId?: string
): Promise<{ success: boolean; error?: string; errorCode?: 'VALIDATION' | 'CONFLICT' | 'SCHEMA' | 'NETWORK' }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured', errorCode: 'NETWORK' };
  const resolvedOrgId = (organizationId || '').trim();
  const resolvedBranchId = sanitizeBranchIdForDb(branchId) || (branchId || '').trim();
  if (!resolvedOrgId || !resolvedBranchId) {
    return {
      success: false,
      error: 'Active organization and branch context are required to save items.',
      errorCode: 'VALIDATION',
    };
  }

  const isService = product.itemType === 'SERVICE';
  const cleanBarcode = product.barcode ? product.barcode.trim() : '';

  const buildPayload = (includeExtendedCols: boolean, includeCategoryId: boolean): Record<string, any> => {
    const base: Record<string, any> = {
      id: product.id,
      organization_id: resolvedOrgId,
      branch_id: resolvedBranchId,
      sku: product.sku,
      barcode: cleanBarcode || (isService ? null : product.sku),
      hsn: isService ? null : product.hsn || '0000',
      name: product.name,
      category_id: includeCategoryId ? product.categoryId || null : null,
      category_name: product.categoryName || 'General',
      unit: product.unit || (isService ? 'SERVICE' : 'PCS'),
      cost_price: Number(product.costPrice || 0),
      selling_price: Number(product.sellingPrice || 0),
      gst_rate: Number(product.gstRate ?? 0),
      current_stock: isService ? 0 : Number(product.currentStock || 0),
      min_stock_threshold: isService ? 0 : Number(product.minStockAlert ?? 5),
      is_active: product.isActive !== false,
      deleted_at: null,
      updated_at: new Date().toISOString(),
    };

    if (includeExtendedCols) {
      base.item_type = isService ? 'SERVICE' : 'PRODUCT';
      base.description = product.description || null;
      base.brand = product.brand || null;
      base.sac_code = isService ? product.sacCode || product.hsn || null : null;
      base.barcode_type = cleanBarcode ? product.barcodeType || 'EAN13' : null;
      base.barcode_source = cleanBarcode ? product.barcodeSource || 'MANUAL' : null;
      base.track_inventory = isService ? false : product.trackInventory !== false;
      base.reorder_level = isService ? 0 : Number(product.reorderLevel ?? product.minStockAlert ?? 5);
      base.branch_availability = Array.isArray(product.branchAvailability) ? product.branchAvailability : null;
      base.image_url = product.imageUrl || null;
    }
    return base;
  };

  try {
    let payload = buildPayload(true, true);
    let { error } = await supabase.from('products').upsert(payload, { onConflict: 'id' });

    if (error && String(error.code) === '23503' && String(error.message || '').includes('category_id')) {
      payload = buildPayload(true, false);
      const retry = await supabase.from('products').upsert(payload, { onConflict: 'id' });
      error = retry.error;
    }

    if (error && (String(error.code) === '42703' || String(error.code) === 'PGRST204')) {
      if (isService) {
        return {
          success: false,
          error: 'Database migration for Service items (item_type / sac_code) is not yet applied in Supabase.',
          errorCode: 'SCHEMA',
        };
      }
      payload = buildPayload(false, false);
      const retry = await supabase.from('products').upsert(payload, { onConflict: 'id' });
      error = retry.error;
    }

    if (error) {
      const classified = classifyProductSupabaseError(error);
      return { success: false, error: classified.message, errorCode: classified.errorCode };
    }

    if (cleanBarcode) {
      await upsertProductBarcodeInSupabase({
        organizationId: resolvedOrgId,
        productId: product.id,
        barcodeValue: cleanBarcode,
        barcodeType: product.barcodeType || 'EAN13',
        isPrimary: true,
      });
    }

    invalidateTenantCache(resolvedOrgId, 'products');
    invalidateTenantCache(resolvedOrgId, 'products_paginated');
    invalidateTenantCache(resolvedOrgId, 'barcode_lookup');
    return { success: true };
  } catch (err: any) {
    const classified = classifyProductSupabaseError(err);
    return { success: false, error: classified.message, errorCode: classified.errorCode };
  }
}

export async function updateProductInSupabase(
  id: string,
  updates: Partial<Product>,
  organizationId?: string
): Promise<{ success: boolean; error?: string; errorCode?: 'VALIDATION' | 'CONFLICT' | 'SCHEMA' | 'NETWORK' }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured', errorCode: 'NETWORK' };

  try {
    const isService = updates.itemType === 'SERVICE';
    const dbUpdates: Record<string, any> = {
      updated_at: new Date().toISOString(),
    };
    if (updates.itemType !== undefined) dbUpdates.item_type = isService ? 'SERVICE' : 'PRODUCT';
    if (updates.name !== undefined) dbUpdates.name = updates.name;
    if (updates.description !== undefined) dbUpdates.description = updates.description || null;
    if (updates.brand !== undefined) dbUpdates.brand = updates.brand || null;
    if (updates.sku !== undefined) dbUpdates.sku = updates.sku;
    if (updates.barcode !== undefined) dbUpdates.barcode = updates.barcode?.trim() || null;
    if (updates.barcodeType !== undefined) dbUpdates.barcode_type = updates.barcodeType || null;
    if (updates.barcodeSource !== undefined) dbUpdates.barcode_source = updates.barcodeSource || null;
    if (updates.hsn !== undefined) dbUpdates.hsn = isService ? null : updates.hsn || null;
    if (updates.sacCode !== undefined) dbUpdates.sac_code = updates.sacCode || null;
    if (updates.categoryId !== undefined) dbUpdates.category_id = updates.categoryId || null;
    if (updates.categoryName !== undefined) dbUpdates.category_name = updates.categoryName;
    if (updates.unit !== undefined) dbUpdates.unit = updates.unit;
    if (updates.sellingPrice !== undefined) dbUpdates.selling_price = updates.sellingPrice;
    if (updates.costPrice !== undefined) dbUpdates.cost_price = updates.costPrice;
    if (updates.gstRate !== undefined) dbUpdates.gst_rate = updates.gstRate;
    if (updates.trackInventory !== undefined) dbUpdates.track_inventory = isService ? false : updates.trackInventory;
    if (updates.currentStock !== undefined) dbUpdates.current_stock = isService ? 0 : updates.currentStock;
    if (updates.minStockAlert !== undefined) dbUpdates.min_stock_threshold = isService ? 0 : updates.minStockAlert;
    if (updates.reorderLevel !== undefined) dbUpdates.reorder_level = isService ? 0 : updates.reorderLevel;
    if (updates.branchAvailability !== undefined) dbUpdates.branch_availability = updates.branchAvailability;
    if (updates.imageUrl !== undefined) dbUpdates.image_url = updates.imageUrl || null;
    if (updates.isActive !== undefined) dbUpdates.is_active = updates.isActive;

    let { error } = await supabase.from('products').update(dbUpdates).eq('id', id);

    if (error && String(error.code) === '23503' && 'category_id' in dbUpdates) {
      dbUpdates.category_id = null;
      const retry = await supabase.from('products').update(dbUpdates).eq('id', id);
      error = retry.error;
    }

    if (error && (String(error.code) === '42703' || String(error.code) === 'PGRST204')) {
      for (const extKey of [
        'item_type',
        'description',
        'brand',
        'sac_code',
        'barcode_type',
        'barcode_source',
        'track_inventory',
        'reorder_level',
        'branch_availability',
        'image_url',
      ]) {
        delete dbUpdates[extKey];
      }
      const retry = await supabase.from('products').update(dbUpdates).eq('id', id);
      error = retry.error;
    }

    if (error) {
      const classified = classifyProductSupabaseError(error);
      return { success: false, error: classified.message, errorCode: classified.errorCode };
    }

    if (organizationId && updates.barcode?.trim()) {
      await upsertProductBarcodeInSupabase({
        organizationId,
        productId: id,
        barcodeValue: updates.barcode.trim(),
        barcodeType: updates.barcodeType || 'EAN13',
        isPrimary: true,
      });
    }

    invalidateTenantCache(organizationId, 'products');
    invalidateTenantCache(organizationId, 'products_paginated');
    invalidateTenantCache(organizationId, 'barcode_lookup');
    return { success: true };
  } catch (err: any) {
    const classified = classifyProductSupabaseError(err);
    return { success: false, error: classified.message, errorCode: classified.errorCode };
  }
}

export async function deleteProductInSupabase(
  id: string,
  organizationId?: string
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };

  try {
    const now = new Date().toISOString();
    const { error } = await supabase
      .from('products')
      .update({ is_active: false, deleted_at: now, updated_at: now })
      .eq('id', id);

    if (error && error.message?.toLowerCase().includes('deleted_at')) {
      const { error: fallbackErr } = await supabase
        .from('products')
        .update({ is_active: false, updated_at: now })
        .eq('id', id);
      if (fallbackErr) return { success: false, error: fallbackErr.message };
      invalidateTenantCache(organizationId, 'products');
      invalidateTenantCache(organizationId, 'products_paginated');
      invalidateTenantCache(organizationId, 'barcode_lookup');
      return { success: true };
    }
    if (error) return { success: false, error: error.message };
    invalidateTenantCache(organizationId, 'products');
    invalidateTenantCache(organizationId, 'products_paginated');
    invalidateTenantCache(organizationId, 'barcode_lookup');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function syncStockMovementToSupabase(
  movement: StockMovement,
  organizationId: string,
  branchId: string
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Supabase unconfigured' };
  if (!organizationId || !branchId) {
    return { success: false, error: 'Active organization and branch required.' };
  }

  try {
    const dbType = movement.type === 'RECEIPT' ? 'PURCHASE' : movement.type;
    const { error } = await supabase.from('stock_movements').upsert(
      {
        id: movement.id,
        organization_id: organizationId,
        branch_id: branchId,
        product_id: movement.productId,
        product_name: movement.productName,
        sku: movement.sku || 'SKU',
        type: dbType,
        quantity_change: Number(movement.quantityChange || 0),
        new_balance: Number(movement.newBalance ?? movement.newStock ?? 0),
        reference_id: movement.referenceId || null,
        notes: movement.notes || null,
        performed_by: movement.performedBy || 'Staff',
        timestamp: movement.timestamp || new Date().toISOString(),
      },
      { onConflict: 'id', ignoreDuplicates: true }
    );
    if (error) return { success: false, error: error.message };
    invalidateTenantCache(organizationId, 'products');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}
