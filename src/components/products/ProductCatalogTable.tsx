/**
 * SLATE POS — Memoized & Paginated Product & Service Catalogue Table
 */
import React, { useMemo, useState, useEffect } from 'react';
import { Product } from '../../types';
import { formatINR } from '../../lib/formatters';
import { Package, Wrench, AlertTriangle, Pencil, Trash2 } from 'lucide-react';
import { Button } from '../common/Button';

interface ProductRowProps {
  prod: Product;
  canViewCost: boolean;
  canAdjustStock: boolean;
  canEditProduct: boolean;
  isConfirmingDelete: boolean;
  onAdjustStock: (prod: Product) => void;
  onEdit: (prod: Product) => void;
  onRequestDelete: (id: string) => void;
  onConfirmDelete: (id: string) => void;
}

const ProductRow = React.memo<ProductRowProps>(
  ({
    prod,
    canViewCost,
    canAdjustStock,
    canEditProduct,
    isConfirmingDelete,
    onAdjustStock,
    onEdit,
    onRequestDelete,
    onConfirmDelete,
  }) => {
    const isService = prod.itemType === 'SERVICE' || prod.trackInventory === false;
    const isLow = !isService && prod.currentStock <= prod.minStockAlert;

    return (
      <tr className="hover:bg-[#FAF6EC] transition-colors">
        <td className="py-3 px-4">
          <div className="font-bold text-[#111B21] flex items-center gap-1.5">
            <span>{prod.name}</span>
            {!prod.isActive && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-semibold">
                Inactive
              </span>
            )}
          </div>
          <div className="text-[11px] text-[#667781] tabular-nums">
            {prod.sku}
            {prod.brand ? ` · ${prod.brand}` : ''}
          </div>
        </td>
        <td className="py-3 px-4">
          <span
            className={`inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded font-bold ${
              isService
                ? 'bg-[#F5EEDD] text-[#16587B] border border-[#84B3CE]/60'
                : 'bg-[#84B3CE]/20 text-[#16587B]'
            }`}
          >
            {isService ? <Wrench className="w-2.5 h-2.5" /> : <Package className="w-2.5 h-2.5" />}
            {isService ? 'SERVICE' : 'PRODUCT'}
          </span>
        </td>
        <td className="py-3 px-4 tabular-nums text-[#3B4A54] text-[11px] hidden lg:table-cell">
          {prod.barcode || '—'}
        </td>
        <td className="py-3 px-4 tabular-nums text-[#3B4A54] text-[11px] hidden lg:table-cell">
          {isService ? (prod.sacCode ? `SAC ${prod.sacCode}` : '—') : prod.hsn || '—'}
        </td>
        <td className="py-3 px-4 text-[#3B4A54]">{prod.categoryName}</td>
        {canViewCost && (
          <td className="py-3 px-4 text-right tabular-nums text-[#667781]">
            {isService ? '—' : formatINR(prod.costPrice)}
          </td>
        )}
        <td className="py-3 px-4 text-right tabular-nums font-bold text-[#16587B]">
          {formatINR(prod.sellingPrice)}
        </td>
        <td className="py-3 px-4 text-center">
          <span className="tabular-nums text-[11px] bg-[#84B3CE]/25 text-[#16587B] px-2 py-0.5 rounded font-bold border border-[#84B3CE]/60">
            {prod.gstRate}%
          </span>
        </td>
        <td className="py-3 px-4 text-right">
          {isService ? (
            <div className="text-[11px] font-semibold text-[#16587B]">
              Per {prod.unit || 'SERVICE'}
              <span className="block text-[10px] text-[#667781] font-normal">Non-inventory</span>
            </div>
          ) : (
            <>
              <div className="tabular-nums font-bold">
                <span className={isLow ? 'text-amber-800' : 'text-[#111B21]'}>
                  {prod.currentStock} {prod.unit}
                </span>
              </div>
              {isLow && (
                <span className="text-[10px] text-amber-700 font-semibold flex items-center justify-end gap-1">
                  <AlertTriangle className="w-3 h-3 text-amber-600" /> Reorder (&lt;{prod.minStockAlert})
                </span>
              )}
            </>
          )}
        </td>
        {(canAdjustStock || canEditProduct) && (
          <td className="py-3 px-4 text-right">
            <div className="inline-flex items-center justify-end gap-1.5">
              {canAdjustStock && !isService && (
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => onAdjustStock(prod)}
                >
                  Adjust Stock
                </Button>
              )}
              {canEditProduct && (
                <>
                  <Button
                    variant="icon"
                    size="icon-sm"
                    onClick={() => onEdit(prod)}
                    title="Edit item"
                    aria-label={`Edit ${prod.name}`}
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </Button>
                  {isConfirmingDelete ? (
                    <Button
                      variant="destructive"
                      size="xs"
                      onClick={() => onConfirmDelete(prod.id)}
                    >
                      Confirm
                    </Button>
                  ) : (
                    <Button
                      variant="icon"
                      size="icon-sm"
                      onClick={() => onRequestDelete(prod.id)}
                      className="text-rose-600 hover:text-rose-700 hover:bg-rose-50"
                      title="Delete item"
                      aria-label={`Delete ${prod.name}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  )}
                </>
              )}
            </div>
          </td>
        )}
      </tr>
    );
  }
);

ProductRow.displayName = 'ProductRow';

interface ProductCatalogTableProps {
  items: Product[];
  totalCatalogCount: number;
  canViewCost: boolean;
  canAdjustStock: boolean;
  canEditProduct: boolean;
  confirmDeleteId: string | null;
  onAdjustStock: (prod: Product) => void;
  onEdit: (prod: Product) => void;
  onRequestDelete: (id: string) => void;
  onConfirmDelete: (id: string) => void;
}

const PAGE_SIZE = 50;

export const ProductCatalogTable: React.FC<ProductCatalogTableProps> = ({
  items,
  totalCatalogCount,
  canViewCost,
  canAdjustStock,
  canEditProduct,
  confirmDeleteId,
  onAdjustStock,
  onEdit,
  onRequestDelete,
  onConfirmDelete,
}) => {
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
  }, [items.length]);

  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = useMemo(() => {
    if (items.length <= PAGE_SIZE) return items;
    const start = (safePage - 1) * PAGE_SIZE;
    return items.slice(start, start + PAGE_SIZE);
  }, [items, safePage]);

  return (
    <div className="bg-white rounded-lg border border-[#D1D7DB] overflow-hidden shadow-2xs">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#FAF6EC] text-[#3B4A54] border-b border-[#D1D7DB]">
            <tr>
              <th className="py-3 px-4 font-bold">Item Name &amp; Code</th>
              <th className="py-3 px-4 font-bold">Type</th>
              <th className="py-3 px-4 font-bold hidden lg:table-cell">Barcode</th>
              <th className="py-3 px-4 font-bold hidden lg:table-cell">HSN / SAC</th>
              <th className="py-3 px-4 font-bold">Category</th>
              {canViewCost && <th className="py-3 px-4 font-bold text-right">Cost</th>}
              <th className="py-3 px-4 font-bold text-right">Selling Price</th>
              <th className="py-3 px-4 font-bold text-center">GST Slab</th>
              <th className="py-3 px-4 font-bold text-right">Stock / Billing</th>
              {(canAdjustStock || canEditProduct) && (
                <th className="py-3 px-4 font-bold text-right">Actions</th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E9EDEF]">
            {items.length === 0 ? (
              <tr>
                <td
                  colSpan={8 + (canViewCost ? 1 : 0) + (canAdjustStock || canEditProduct ? 1 : 0)}
                  className="py-12 px-4 text-center"
                >
                  <div className="flex flex-col items-center justify-center max-w-sm mx-auto">
                    <div className="w-12 h-12 rounded-full bg-[#FAF6EC] border border-[#D1D7DB] flex items-center justify-center text-[#8696A0] mb-3">
                      <Package className="w-6 h-6" />
                    </div>
                    <h4 className="text-sm font-bold text-[#111B21]">No items found</h4>
                    <p className="text-xs text-[#667781] mt-1">
                      {totalCatalogCount === 0
                        ? 'No products or services have been added yet. Click "+ New" to create your first item.'
                        : 'No catalogue items match the selected search or filter criteria.'}
                    </p>
                  </div>
                </td>
              </tr>
            ) : (
              pageItems.map((prod, idx) => (
                <ProductRow
                  key={`${prod.id}-${idx}`}
                  prod={prod}
                  canViewCost={canViewCost}
                  canAdjustStock={canAdjustStock}
                  canEditProduct={canEditProduct}
                  isConfirmingDelete={confirmDeleteId === prod.id}
                  onAdjustStock={onAdjustStock}
                  onEdit={onEdit}
                  onRequestDelete={onRequestDelete}
                  onConfirmDelete={onConfirmDelete}
                />
              ))
            )}
          </tbody>
        </table>
      </div>

      {items.length > PAGE_SIZE && (
        <div className="px-4 py-2.5 bg-[#FAF6EC] border-t border-[#D1D7DB] flex items-center justify-between text-xs text-[#3B4A54]">
          <span className="tabular-nums">
            Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, items.length)} of {items.length} items
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="xs"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Prev
            </Button>
            <span className="tabular-nums font-bold px-2">
              Page {safePage} / {totalPages}
            </span>
            <Button
              variant="secondary"
              size="xs"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
