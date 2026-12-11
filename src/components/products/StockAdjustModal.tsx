/**
 * SLATE POS — Stock Adjustment Modal
 */
import React from 'react';
import { Product } from '../../types';
import { Button } from '../common/Button';

interface StockAdjustModalProps {
  product: Product;
  adjustmentQty: number;
  adjustmentReason: string;
  onChangeQty: (qty: number) => void;
  onChangeReason: (reason: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}

export const StockAdjustModal: React.FC<StockAdjustModalProps> = ({
  product,
  adjustmentQty,
  adjustmentReason,
  onChangeQty,
  onChangeReason,
  onSubmit,
  onClose,
}) => (
  <div className="fixed inset-0 bg-[#0F405B]/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
    <div className="bg-white rounded-lg shadow-xl border border-[#D1D7DB] w-full max-w-sm p-5 space-y-4">
      <h3 className="text-sm font-bold text-[#111B21]">Adjust Stock: {product.name}</h3>
      <div className="text-xs text-[#667781]">
        Current recorded balance:{' '}
        <span className="font-bold text-[#111B21]">
          {product.currentStock} {product.unit}
        </span>
      </div>

      <form onSubmit={onSubmit} className="space-y-3 text-xs">
        <div>
          <label className="font-semibold text-[#111B21] block mb-1">New Verified Physical Count</label>
          <input
            type="number"
            required
            value={adjustmentQty}
            onChange={(e) => onChangeQty(parseFloat(e.target.value) || 0)}
            className="w-full px-3 py-1.5 tabular-nums text-base font-bold border border-[#D1D7DB] rounded focus:border-[#16587B] outline-none"
          />
        </div>

        <div>
          <label className="font-semibold text-[#111B21] block mb-1">Reason for Adjustment</label>
          <select
            value={adjustmentReason}
            onChange={(e) => onChangeReason(e.target.value)}
            className="w-full px-3 py-1.5 bg-white border border-[#D1D7DB] rounded focus:border-[#16587B] outline-none"
          >
            <option value="Physical stock count audit reconciliation">Physical stock count audit</option>
            <option value="Received supplier batch delivery">Received supplier batch</option>
            <option value="Damaged or expired goods written off">Damaged / Expired stock</option>
            <option value="Internal counter sample / usage">Store counter sample</option>
          </select>
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-[#D1D7DB]">
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="sm">
            Commit Adjustment
          </Button>
        </div>
      </form>
    </div>
  </div>
);
