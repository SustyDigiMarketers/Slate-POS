/**
 * SLATE POS — O(1) In-Memory Barcode & SKU Lookup Index
 * Eliminates linear O(n) scans during rapid USB/Bluetooth HID barcode scanning and catalog duplicate checks.
 */

import { Product } from '../../types';

export class BarcodeLookupIndex {
  private byBarcode = new Map<string, Product>();
  private bySku = new Map<string, Product>();
  private byId = new Map<string, { product: Product; barcodeKey?: string; skuKey?: string }>();

  public rebuild(products: Product[]): void {
    this.byBarcode.clear();
    this.bySku.clear();
    this.byId.clear();
    for (let i = 0; i < products.length; i++) {
      this.upsert(products[i]);
    }
  }

  public upsert(product: Product): void {
    if (!product?.id) return;
    const barcodeKey = product.barcode ? product.barcode.trim().toLowerCase() : undefined;
    const skuKey = product.sku ? product.sku.trim().toLowerCase() : undefined;
    const prev = this.byId.get(product.id);

    if (prev && prev.barcodeKey === barcodeKey && prev.skuKey === skuKey) {
      prev.product = product;
      if (barcodeKey) this.byBarcode.set(barcodeKey, product);
      if (skuKey) this.bySku.set(skuKey, product);
      return;
    }

    // Remove stale keys if updating an existing product's SKU/barcode
    if (prev) {
      if (prev.barcodeKey && this.byBarcode.get(prev.barcodeKey)?.id === product.id) {
        this.byBarcode.delete(prev.barcodeKey);
      }
      if (prev.skuKey && this.bySku.get(prev.skuKey)?.id === product.id) {
        this.bySku.delete(prev.skuKey);
      }
    }

    if (barcodeKey) {
      this.byBarcode.set(barcodeKey, product);
    }
    if (skuKey) {
      this.bySku.set(skuKey, product);
    }
    this.byId.set(product.id, { product, barcodeKey, skuKey });
  }

  public remove(productId: string): void {
    const prev = this.byId.get(productId);
    if (!prev) return;
    if (prev.barcodeKey && this.byBarcode.get(prev.barcodeKey)?.id === productId) {
      this.byBarcode.delete(prev.barcodeKey);
    }
    if (prev.skuKey && this.bySku.get(prev.skuKey)?.id === productId) {
      this.bySku.delete(prev.skuKey);
    }
    this.byId.delete(productId);
  }

  public clear(): void {
    this.byBarcode.clear();
    this.bySku.clear();
    this.byId.clear();
  }

  public getById(productId: string): Product | undefined {
    if (!productId) return undefined;
    return this.byId.get(productId)?.product;
  }

  public hasId(productId: string): boolean {
    return Boolean(productId) && this.byId.has(productId);
  }

  public findByCode(code: string): Product | undefined {
    const clean = String(code || '').trim().toLowerCase();
    if (!clean) return undefined;
    return this.byBarcode.get(clean) || this.bySku.get(clean);
  }

  public findDuplicateBarcode(barcode: string, excludeId?: string): Product | undefined {
    const clean = String(barcode || '').trim().toLowerCase();
    if (!clean) return undefined;
    const hit = this.byBarcode.get(clean);
    if (hit && hit.id !== excludeId) return hit;
    return undefined;
  }

  public findDuplicateSku(sku: string, excludeId?: string): Product | undefined {
    const clean = String(sku || '').trim().toLowerCase();
    if (!clean) return undefined;
    const hit = this.bySku.get(clean);
    if (hit && hit.id !== excludeId) return hit;
    return undefined;
  }

  public getStats(): { products: number; barcodes: number; skus: number } {
    return {
      products: this.byId.size,
      barcodes: this.byBarcode.size,
      skus: this.bySku.size,
    };
  }
}
