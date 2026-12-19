import type { Product, Sale } from '../types';
import { resolveInvoicePersistenceStatus } from './invoicePersistenceStatus';

export function isConfirmedGlSale(sale: Sale): boolean {
  return resolveInvoicePersistenceStatus(sale).isConfirmedGlSale;
}

export function isPendingSyncSale(sale: Sale): boolean {
  const status = resolveInvoicePersistenceStatus(sale).persistenceStatus;
  return status === 'PENDING_SYNC' || status === 'SAVING' || status === 'VERIFYING';
}

export function isVerifyingSale(sale: Sale): boolean {
  return resolveInvoicePersistenceStatus(sale).persistenceStatus === 'VERIFYING';
}

export function isFailedSale(sale: Sale): boolean {
  return resolveInvoicePersistenceStatus(sale).persistenceStatus === 'SAVE_FAILED';
}

export function splitSalesByConfirmationStatus(sales: Sale[]): {
  confirmedSales: Sale[];
  savedUnpostedGlSales: Sale[];
  pendingSales: Sale[];
  verifyingSales: Sale[];
  failedSales: Sale[];
} {
  const confirmedSales: Sale[] = [];
  const savedUnpostedGlSales: Sale[] = [];
  const pendingSales: Sale[] = [];
  const verifyingSales: Sale[] = [];
  const failedSales: Sale[] = [];

  for (const s of sales || []) {
    if (!s) continue;
    const resolved = resolveInvoicePersistenceStatus(s);
    if (resolved.persistenceStatus === 'SAVE_FAILED') {
      failedSales.push(s);
    } else if (resolved.persistenceStatus === 'SAVED') {
      if (resolved.isConfirmedGlSale) {
        confirmedSales.push(s);
      } else {
        savedUnpostedGlSales.push(s);
      }
    } else if (resolved.persistenceStatus === 'VERIFYING') {
      verifyingSales.push(s);
      pendingSales.push(s);
    } else {
      pendingSales.push(s);
    }
  }

  return { confirmedSales, savedUnpostedGlSales, pendingSales, verifyingSales, failedSales };
}

/**
 * Aggregates quantities per tracked catalog product and validates stock & active status
 * before allowing POS checkout or invoice conversion to proceed.
 */
export function validateCatalogStockForItems(
  items: Array<{ product: Product; quantity: number }>,
  catalogProducts: Product[]
): { valid: boolean; error?: string; productId?: string } {
  const requestedByProduct = new Map<string, { name: string; qty: number; product: Product }>();

  for (const item of items || []) {
    const prod = item?.product;
    if (!prod || !prod.id) continue;
    const liveProd = catalogProducts.find((p) => p.id === prod.id) || prod;
    if (liveProd.itemType === 'SERVICE' || liveProd.trackInventory === false) {
      continue;
    }

    const qty = Number(item.quantity || 0);
    if (!Number.isFinite(qty) || qty <= 0) {
      return {
        valid: false,
        productId: liveProd.id,
        error: `Invalid quantity (${item.quantity}) for product ${liveProd.name}.`,
      };
    }

    if (liveProd.isActive === false) {
      return {
        valid: false,
        productId: liveProd.id,
        error: `Product "${liveProd.name}" is inactive and cannot be billed.`,
      };
    }

    const prev = requestedByProduct.get(liveProd.id);
    requestedByProduct.set(liveProd.id, {
      name: liveProd.name,
      qty: (prev?.qty || 0) + qty,
      product: liveProd,
    });
  }

  for (const [productId, req] of requestedByProduct.entries()) {
    const currentStock = Number(req.product.currentStock ?? req.product.stockLevel ?? 0);
    if (currentStock < req.qty) {
      return {
        valid: false,
        productId,
        error: `Insufficient stock for product ${req.name} (Current: ${currentStock.toFixed(2)}, Requested: ${req.qty.toFixed(2)})`,
      };
    }
  }

  return { valid: true };
}
