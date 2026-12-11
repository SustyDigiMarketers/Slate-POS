/**
 * SLATE POS — Auditable Stock Movement Logs Modal
 */
import React from 'react';
import { StockMovement } from '../../types';
import { History, X } from 'lucide-react';
import { Button } from '../common/Button';

interface StockMovementsModalProps {
  stockMovements: StockMovement[];
  onClose: () => void;
}

export const StockMovementsModal: React.FC<StockMovementsModalProps> = ({ stockMovements, onClose }) => (
  <div className="fixed inset-0 bg-[#0F405B]/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
    <div className="bg-white rounded-lg shadow-xl border border-[#D1D7DB] w-full max-w-2xl p-6 space-y-4 max-h-[85vh] flex flex-col">
      <div className="flex items-center justify-between pb-2 border-b border-[#D1D7DB]">
        <h3 className="text-sm font-bold text-[#111B21] flex items-center gap-2">
          <History className="w-4 h-4 text-[#16587B]" />
          <span>Auditable Stock Movement Logs</span>
        </h3>
        <Button
          variant="icon"
          size="icon-sm"
          onClick={onClose}
          aria-label="Close stock movement logs"
        >
          <X className="w-4 h-4" />
        </Button>
      </div>

      <div className="flex-1 overflow-y-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#FAF6EC] text-[#3B4A54] border-b border-[#D1D7DB]">
            <tr>
              <th className="py-2.5 px-3 font-bold">Timestamp</th>
              <th className="py-2.5 px-3 font-bold">Product</th>
              <th className="py-2.5 px-3 font-bold">Type</th>
              <th className="py-2.5 px-3 font-bold text-right">Change</th>
              <th className="py-2.5 px-3 font-bold text-right">New Balance</th>
              <th className="py-2.5 px-3 font-bold">Reference</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E9EDEF]">
            {stockMovements.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-6 text-center text-[#8696A0]">
                  No movement records yet.
                </td>
              </tr>
            ) : (
              stockMovements.slice(0, 200).map((mov) => (
                <tr key={mov.id} className="hover:bg-[#FAF6EC]">
                  <td className="py-2.5 px-3 tabular-nums text-[#667781] text-[11px]">
                    {mov.timestamp.split('T')[1]?.slice(0, 5) || mov.timestamp}
                  </td>
                  <td className="py-2.5 px-3 font-bold text-[#111B21]">{mov.productName}</td>
                  <td className="py-2.5 px-3">
                    <span
                      className={`tabular-nums text-[10px] px-1.5 py-0.5 rounded font-bold ${
                        mov.type === 'SALE'
                          ? 'bg-[#FEE2E2] text-[#B91C1C]'
                          : mov.type === 'RETURN'
                          ? 'bg-[#84B3CE]/25 text-[#16587B]'
                          : 'bg-[#E0F2FE] text-[#0369A1]'
                      }`}
                    >
                      {mov.type}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 text-right tabular-nums font-bold">
                    <span className={mov.quantityChange < 0 ? 'text-[#B91C1C]' : 'text-[#16587B]'}>
                      {mov.quantityChange > 0 ? `+${mov.quantityChange}` : mov.quantityChange}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 text-right tabular-nums text-[#111B21] font-semibold">
                    {mov.newBalance}
                  </td>
                  <td className="py-2.5 px-3 text-[#667781] text-[11px]">{mov.referenceId}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);
