/**
 * Whalecy — Organization Feature Configuration Supabase Persistence
 */

import type { OrganizationFeatureConfig } from '../../types';
import { createDefaultFeatureConfig } from '../featureConfig';
import { getSupabase, handleSchemaTableError, isTableMarkedUnavailable } from './core';

function mapFeatureRow(row: any, fallbackOrgId: string): OrganizationFeatureConfig {
  return {
    organizationId: String(row.organization_id || fallbackOrgId),
    quotesEnabled: row.quotes_enabled !== false,
    retainerInvoicesEnabled: row.retainer_invoices_enabled !== false,
    timesheetEnabled: row.timesheet_enabled !== false,
    priceListEnabled: row.price_list_enabled !== false,
    salesOrdersEnabled: Boolean(row.sales_orders_enabled),
    deliveryChallansEnabled: Boolean(row.delivery_challans_enabled),
    purchaseOrdersEnabled: Boolean(row.purchase_orders_enabled),
    inventoryEnabled: row.inventory_enabled !== false,
    inventoryStartDate: row.inventory_start_date ? String(row.inventory_start_date).slice(0, 10) : null,
    updatedBy: row.updated_by || undefined,
    updatedAt: row.updated_at || undefined,
  };
}

export async function fetchOrganizationFeaturesFromSupabase(
  organizationId: string
): Promise<{ success: boolean; config: OrganizationFeatureConfig; source: 'DATABASE' | 'DEFAULT'; error?: string }> {
  const defaults = createDefaultFeatureConfig(organizationId);
  const supabase = getSupabase();
  if (!supabase || !organizationId || isTableMarkedUnavailable('organization_features')) {
    return { success: false, config: defaults, source: 'DEFAULT' };
  }

  try {
    const { data, error } = await supabase
      .from('organization_features')
      .select(
        'organization_id, quotes_enabled, retainer_invoices_enabled, timesheet_enabled, price_list_enabled, sales_orders_enabled, delivery_challans_enabled, purchase_orders_enabled, inventory_enabled, inventory_start_date, updated_by, updated_at'
      )
      .eq('organization_id', organizationId)
      .maybeSingle();

    if (error) {
      handleSchemaTableError('organization_features', error);
      return { success: false, config: defaults, source: 'DEFAULT', error: error.message };
    }

    if (!data) {
      return { success: true, config: defaults, source: 'DEFAULT' };
    }

    return { success: true, config: mapFeatureRow(data, organizationId), source: 'DATABASE' };
  } catch (err: any) {
    return { success: false, config: defaults, source: 'DEFAULT', error: err?.message || 'Network error' };
  }
}

export async function saveOrganizationFeaturesToSupabase(
  config: OrganizationFeatureConfig,
  updatedBy?: string
): Promise<{ success: boolean; config?: OrganizationFeatureConfig; error?: string }> {
  const supabase = getSupabase();
  if (!supabase || !config.organizationId) {
    return { success: false, error: 'Database connection is unavailable.' };
  }

  try {
    const payload = {
      organization_id: config.organizationId,
      quotes_enabled: config.quotesEnabled,
      retainer_invoices_enabled: config.retainerInvoicesEnabled,
      timesheet_enabled: config.timesheetEnabled,
      price_list_enabled: config.priceListEnabled,
      sales_orders_enabled: config.salesOrdersEnabled,
      delivery_challans_enabled: config.deliveryChallansEnabled,
      purchase_orders_enabled: config.purchaseOrdersEnabled,
      inventory_enabled: config.inventoryEnabled,
      inventory_start_date: config.inventoryEnabled ? config.inventoryStartDate : null,
      updated_by: updatedBy || null,
      updated_at: new Date().toISOString(),
    };

    const { data, error } = await supabase
      .from('organization_features')
      .upsert(payload, { onConflict: 'organization_id' })
      .select(
        'organization_id, quotes_enabled, retainer_invoices_enabled, timesheet_enabled, price_list_enabled, sales_orders_enabled, delivery_challans_enabled, purchase_orders_enabled, inventory_enabled, inventory_start_date, updated_by, updated_at'
      )
      .single();

    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true, config: mapFeatureRow(data, config.organizationId) };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to save feature configuration.' };
  }
}
