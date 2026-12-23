/**
 * Whalecy — Organization Feature Configuration Defaults, Validation & Navigation Guards
 */

import type { ActiveView, OrganizationFeatureConfig } from '../types';

export function createDefaultFeatureConfig(organizationId: string = ''): OrganizationFeatureConfig {
  return {
    organizationId,
    quotesEnabled: true,
    retainerInvoicesEnabled: true,
    timesheetEnabled: true,
    priceListEnabled: true,
    salesOrdersEnabled: false,
    deliveryChallansEnabled: false,
    purchaseOrdersEnabled: false,
    inventoryEnabled: true,
    inventoryStartDate: new Date().toISOString().slice(0, 10),
  };
}

export interface FeatureValidationResult {
  valid: boolean;
  error?: string;
}

export function validateFeatureConfig(config: OrganizationFeatureConfig): FeatureValidationResult {
  if (config.inventoryEnabled) {
    const raw = String(config.inventoryStartDate || '').trim();
    if (!raw) {
      return { valid: false, error: 'Inventory Start Date is required when Inventory is enabled.' };
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      return { valid: false, error: 'Please select a valid Inventory Start Date.' };
    }
    const parsed = new Date(`${raw}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime())) {
      return { valid: false, error: 'Inventory Start Date is invalid.' };
    }
  }
  return { valid: true };
}

/**
 * Checks whether a given sidebar/navigation view is enabled by the organization's feature configuration.
 */
export function isViewEnabledByFeatures(
  view: ActiveView,
  config?: Partial<OrganizationFeatureConfig> | null
): boolean {
  if (!config) return true;
  if (view === 'QUOTES' && config.quotesEnabled === false) return false;
  if (view === 'CHALLANS' && config.deliveryChallansEnabled === false) return false;
  if (view === 'PURCHASE_ORDERS' && config.purchaseOrdersEnabled === false) return false;
  if ((view === 'PRODUCTS' || view === 'INVENTORY') && config.inventoryEnabled === false) return false;
  return true;
}

export function formatIsoDateForDisplay(isoDate: string | null | undefined): string {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return '';
  const [y, m, d] = isoDate.split('-');
  return `${d}/${m}/${y}`;
}
