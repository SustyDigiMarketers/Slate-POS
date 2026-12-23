/**
 * Whalecy — Operational, Inventory, Returns, Journal, Branch & Period Report Views
 *
 * Strictly renders live database-backed records computed via src/lib/reportAnalytics.ts.
 * Zero hardcoded or placeholder figures. Clear empty states and status distinctions.
 */

import React from 'react';
import {
  BranchSummaryRow,
  CashBankCollectionsReport,
  InventoryReportSummary,
  JournalReportSummary,
  PeriodGranularity,
  PeriodSummaryRow,
  PurchasesRegisterSummary,
  ReturnsReportSummary,
  SalesRegisterSummary,
  SupplierOutstandingRow,
} from '../../lib/reportAnalytics';
import type { CreditNote, DebitNote } from '../../types';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';

const fmtINR = (val: number) =>
  `₹${Number(val || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const statusChipClass = (rawStatus: string) => {
  const s = String(rawStatus || '').toUpperCase();
  if (s === 'POSTED' || s === 'PAID' || s === 'ISSUED' || s === 'COMPLETED' || s === 'APPROVED') {
    return 'bg-[#CFF5EA] text-[#056958] border-[#7FE0C7]';
  }
  if (s === 'DRAFT' || s === 'PENDING' || s === 'PENDING_APPROVAL' || s === 'PARTIALLY_PAID') {
    return 'bg-amber-50 text-amber-800 border-amber-200';
  }
  if (s === 'REVERSED' || s === 'REFUNDED' || s === 'CANCELLED' || s === 'VOID' || s === 'REJECTED' || s === 'OVERDUE') {
    return 'bg-rose-50 text-rose-800 border-rose-200';
  }
  return 'bg-[#F4F8F6] text-[#3E564F] border-[#CBDAD4]';
};

export const SalesRegisterSection: React.FC<{ data: SalesRegisterSummary }> = ({ data }) => (
  <div className="space-y-4 text-xs">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Active Sales (excl. Failed/Refunded)</div>
        <div className="text-lg font-bold text-[#056958] tabular-nums mt-1">{fmtINR(data.grossTotal)}</div>
        <div className="text-[10px] text-[#5B726B] mt-0.5">{data.activeCount} invoices</div>
      </div>
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Collected Amount</div>
        <div className="text-lg font-bold text-[#0B1D17] tabular-nums mt-1">{fmtINR(data.collectedTotal)}</div>
      </div>
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Outstanding Due</div>
        <div className="text-lg font-bold text-amber-700 tabular-nums mt-1">{fmtINR(data.outstandingTotal)}</div>
      </div>
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Refunded ({data.refundedCount})</div>
        <div className="text-lg font-bold text-rose-700 tabular-nums mt-1">{fmtINR(data.refundedTotal)}</div>
      </div>
    </div>

    <div className="bg-white rounded-xl border border-[#CBDAD4] overflow-hidden">
      <div className="px-4 py-3 border-b border-[#DCEAE4] flex items-center justify-between">
        <span className="font-bold text-[#0B1D17]">Sales Register ({data.rows.length})</span>
        {data.failedCount > 0 && (
          <span className="text-[11px] font-semibold text-rose-700">
            {data.failedCount} failed attempt(s) excluded
          </span>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-[#F4F8F6] border-b border-[#DCEAE4] text-[11px] font-semibold text-[#5B726B] uppercase">
              <th className="px-4 py-2.5">Date</th>
              <th className="px-4 py-2.5">Invoice #</th>
              <th className="px-4 py-2.5">Customer</th>
              <th className="px-4 py-2.5">Status</th>
              <th className="px-4 py-2.5">GL</th>
              <th className="px-4 py-2.5 text-right">Taxable</th>
              <th className="px-4 py-2.5 text-right">GST</th>
              <th className="px-4 py-2.5 text-right">Grand Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#DCEAE4]">
            {data.rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-[#5B726B]">
                  No sales records found in this date range and branch filter.
                </td>
              </tr>
            ) : (
              data.rows.map((s) => (
                <tr key={s.id}>
                  <td className="px-4 py-2.5 tabular-nums whitespace-nowrap">{(s.date || s.createdAt).slice(0, 10)}</td>
                  <td className="px-4 py-2.5 font-semibold text-[#056958] whitespace-nowrap">{s.invoiceNumber}</td>
                  <td className="px-4 py-2.5">{s.customerName || 'Walk-in Retail'}</td>
                  <td className="px-4 py-2.5">
                    <span className={`inline-block px-2 py-0.5 rounded border text-[10px] font-bold ${statusChipClass(s.paymentStatus)}`}>
                      {s.paymentStatus}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-[10px] font-semibold">
                    {s.glPosted ? <span className="text-[#056958]">POSTED</span> : <span className="text-amber-700">UNVERIFIED</span>}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{fmtINR(s.taxableTotal)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {fmtINR((s.cgstTotal || 0) + (s.sgstTotal || 0) + (s.igstTotal || 0))}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums font-bold">{fmtINR(s.grandTotal)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

export const PurchasesRegisterSection: React.FC<{
  data: PurchasesRegisterSummary;
  supplierSummary: SupplierOutstandingRow[];
}> = ({ data, supplierSummary }) => (
  <div className="space-y-4 text-xs">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Supplier Bills ({data.bills.length})</div>
        <div className="text-lg font-bold text-[#0B1D17] tabular-nums mt-1">{fmtINR(data.totalBills)}</div>
      </div>
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Operating Expenses ({data.expenses.length})</div>
        <div className="text-lg font-bold text-[#0B1D17] tabular-nums mt-1">{fmtINR(data.totalExpenses)}</div>
      </div>
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Eligible Input GST</div>
        <div className="text-lg font-bold text-[#056958] tabular-nums mt-1">{fmtINR(data.totalGstInput)}</div>
      </div>
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Bills Outstanding</div>
        <div className="text-lg font-bold text-rose-700 tabular-nums mt-1">{fmtINR(data.totalOutstanding)}</div>
      </div>
    </div>

    <div className="bg-white rounded-xl border border-[#CBDAD4] overflow-hidden">
      <div className="px-4 py-3 border-b border-[#DCEAE4] font-bold text-[#0B1D17]">
        Supplier Outstanding Summary ({supplierSummary.length})
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-[#F4F8F6] border-b border-[#DCEAE4] text-[11px] font-semibold text-[#5B726B] uppercase">
              <th className="px-4 py-2.5">Supplier</th>
              <th className="px-4 py-2.5">GSTIN</th>
              <th className="px-4 py-2.5 text-right">Bills</th>
              <th className="px-4 py-2.5 text-right">Billed Total</th>
              <th className="px-4 py-2.5 text-right">Paid</th>
              <th className="px-4 py-2.5 text-right">Current Payable</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#DCEAE4]">
            {supplierSummary.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-[#5B726B]">
                  No suppliers found in the selected period.
                </td>
              </tr>
            ) : (
              supplierSummary.map((r) => (
                <tr key={r.supplierId}>
                  <td className="px-4 py-2.5 font-semibold text-[#0B1D17]">{r.supplierName}</td>
                  <td className="px-4 py-2.5 text-[#5B726B]">{r.gstin || '—'}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{r.billCount}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{fmtINR(r.billedTotal)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-[#056958]">{fmtINR(r.paidTotal)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums font-bold text-rose-700">{fmtINR(r.outstandingBalance)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

export const SalesReturnsSection: React.FC<{ data: ReturnsReportSummary<CreditNote> }> = ({ data }) => (
  <div className="bg-white rounded-xl border border-[#CBDAD4] overflow-hidden text-xs">
    <div className="px-4 py-3 border-b border-[#DCEAE4] flex flex-wrap items-center justify-between gap-2">
      <span className="font-bold text-[#0B1D17]">Sales Returns / Credit Notes ({data.totalCount})</span>
      <span className="tabular-nums font-bold text-rose-700">
        Total Credit Value: {fmtINR(data.grandTotal)}
        {data.draftOrPendingCount > 0 && ` · ${data.draftOrPendingCount} Draft/Pending`}
      </span>
    </div>
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="bg-[#F4F8F6] border-b border-[#DCEAE4] text-[11px] font-semibold text-[#5B726B] uppercase">
            <th className="px-4 py-2.5">Date</th>
            <th className="px-4 py-2.5">Credit Note #</th>
            <th className="px-4 py-2.5">Invoice Ref</th>
            <th className="px-4 py-2.5">Customer</th>
            <th className="px-4 py-2.5">Status</th>
            <th className="px-4 py-2.5 text-right">Taxable</th>
            <th className="px-4 py-2.5 text-right">Total</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#DCEAE4]">
          {data.rows.length === 0 ? (
            <tr>
              <td colSpan={7} className="px-4 py-8 text-center text-[#5B726B]">
                No sales returns / credit notes found for this period.
              </td>
            </tr>
          ) : (
            data.rows.map((cn) => (
              <tr key={cn.id}>
                <td className="px-4 py-2.5 tabular-nums">{(cn.issueDate || cn.date || cn.createdAt).slice(0, 10)}</td>
                <td className="px-4 py-2.5 font-semibold text-[#056958]">{cn.creditNoteNumber}</td>
                <td className="px-4 py-2.5 text-[#5B726B]">{cn.invoiceNumber || cn.originalInvoiceNumber || '—'}</td>
                <td className="px-4 py-2.5">{cn.customerName}</td>
                <td className="px-4 py-2.5">
                  <span className={`inline-block px-2 py-0.5 rounded border text-[10px] font-bold ${statusChipClass(cn.status)}`}>
                    {cn.status}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">{fmtINR(cn.taxableTotal)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums font-bold">
                  {fmtINR(Number(cn.totalCreditAmount ?? cn.creditAmount ?? 0))}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  </div>
);

export const PurchaseReturnsSection: React.FC<{ data: ReturnsReportSummary<DebitNote> }> = ({ data }) => (
  <div className="bg-white rounded-xl border border-[#CBDAD4] overflow-hidden text-xs">
    <div className="px-4 py-3 border-b border-[#DCEAE4] flex flex-wrap items-center justify-between gap-2">
      <span className="font-bold text-[#0B1D17]">Purchase Returns / Debit Notes ({data.totalCount})</span>
      <span className="tabular-nums font-bold text-[#056958]">
        Total Debit Value: {fmtINR(data.grandTotal)}
        {data.draftOrPendingCount > 0 && ` · ${data.draftOrPendingCount} Draft/Pending`}
      </span>
    </div>
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="bg-[#F4F8F6] border-b border-[#DCEAE4] text-[11px] font-semibold text-[#5B726B] uppercase">
            <th className="px-4 py-2.5">Date</th>
            <th className="px-4 py-2.5">Debit Note #</th>
            <th className="px-4 py-2.5">Bill Ref</th>
            <th className="px-4 py-2.5">Supplier</th>
            <th className="px-4 py-2.5">Status</th>
            <th className="px-4 py-2.5 text-right">Taxable</th>
            <th className="px-4 py-2.5 text-right">Total</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#DCEAE4]">
          {data.rows.length === 0 ? (
            <tr>
              <td colSpan={7} className="px-4 py-8 text-center text-[#5B726B]">
                No purchase returns / debit notes found for this period.
              </td>
            </tr>
          ) : (
            data.rows.map((dn) => (
              <tr key={dn.id}>
                <td className="px-4 py-2.5 tabular-nums">{(dn.issueDate || dn.createdAt).slice(0, 10)}</td>
                <td className="px-4 py-2.5 font-semibold text-[#056958]">{dn.debitNoteNumber}</td>
                <td className="px-4 py-2.5 text-[#5B726B]">{dn.billNumber || '—'}</td>
                <td className="px-4 py-2.5">{dn.supplierName}</td>
                <td className="px-4 py-2.5">
                  <span className={`inline-block px-2 py-0.5 rounded border text-[10px] font-bold ${statusChipClass(dn.status)}`}>
                    {dn.status}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">{fmtINR(dn.taxableTotal)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums font-bold">{fmtINR(dn.totalAmount)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  </div>
);

export const CashBankSection: React.FC<{ data: CashBankCollectionsReport }> = ({ data }) => (
  <div className="space-y-4 text-xs">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Cash in Hand</div>
        <div className="text-lg font-bold text-[#056958] tabular-nums mt-1">{fmtINR(data.totalCashBalance)}</div>
      </div>
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Bank Balances</div>
        <div className="text-lg font-bold text-[#0B1D17] tabular-nums mt-1">{fmtINR(data.totalBankBalance)}</div>
      </div>
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Customer Collections</div>
        <div className="text-lg font-bold text-[#056958] tabular-nums mt-1">{fmtINR(data.totalCollections)}</div>
        {data.reversedReceiptsCount > 0 && (
          <div className="text-[10px] text-rose-700 mt-0.5">{data.reversedReceiptsCount} reversed excluded</div>
        )}
      </div>
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Supplier Payouts</div>
        <div className="text-lg font-bold text-rose-700 tabular-nums mt-1">{fmtINR(data.totalSupplierPayouts)}</div>
        {data.reversedPaymentsCount > 0 && (
          <div className="text-[10px] text-rose-700 mt-0.5">{data.reversedPaymentsCount} reversed excluded</div>
        )}
      </div>
    </div>

    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div className="bg-white rounded-xl border border-[#CBDAD4] overflow-hidden">
        <div className="px-4 py-3 border-b border-[#DCEAE4] font-bold text-[#0B1D17]">
          Cash &amp; Bank Accounts ({data.accounts.length})
        </div>
        <div className="divide-y divide-[#DCEAE4]">
          {data.accounts.length === 0 ? (
            <div className="px-4 py-8 text-center text-[#5B726B]">No bank or cash accounts configured.</div>
          ) : (
            data.accounts.map((a) => (
              <div key={a.id} className="px-4 py-2.5 flex items-center justify-between">
                <div>
                  <div className="font-semibold text-[#0B1D17]">{a.accountName}</div>
                  <div className="text-[10px] text-[#5B726B]">{a.bankName} · {a.accountType}</div>
                </div>
                <span className="font-bold tabular-nums text-[#056958]">{fmtINR(a.currentBalance)}</span>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="bg-white rounded-xl border border-[#CBDAD4] overflow-hidden">
        <div className="px-4 py-3 border-b border-[#DCEAE4] font-bold text-[#0B1D17]">
          Payment Collections ({data.receipts.length})
        </div>
        <div className="divide-y divide-[#DCEAE4]">
          {data.receipts.length === 0 ? (
            <div className="px-4 py-8 text-center text-[#5B726B]">No customer payment collections in this period.</div>
          ) : (
            data.receipts.slice(0, 25).map((r) => (
              <div key={r.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-[#0B1D17]">{r.receiptNumber} · {r.customerName}</div>
                  <div className="text-[10px] text-[#5B726B]">{r.receiptDate} · {r.paymentMethod}</div>
                </div>
                <div className="text-right">
                  <div className="font-bold tabular-nums">{fmtINR(r.amount)}</div>
                  <span className={`inline-block px-1.5 py-0.2 rounded border text-[9px] font-bold ${statusChipClass(r.status)}`}>
                    {r.status}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  </div>
);

export const InventoryReportSection: React.FC<{ data: InventoryReportSummary }> = ({ data }) => (
  <div className="space-y-4 text-xs">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Active Product SKUs</div>
        <div className="text-lg font-bold text-[#0B1D17] tabular-nums mt-1">{data.totalSkus}</div>
        <div className="text-[10px] text-amber-700 mt-0.5">{data.lowStockCount} low stock</div>
      </div>
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Total Units on Hand</div>
        <div className="text-lg font-bold text-[#056958] tabular-nums mt-1">{data.totalUnits}</div>
      </div>
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Stock Value (Cost)</div>
        <div className="text-lg font-bold text-[#0B1D17] tabular-nums mt-1">{fmtINR(data.stockValueAtCost)}</div>
      </div>
      <div className="bg-white p-4 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Stock Value (Retail)</div>
        <div className="text-lg font-bold text-[#056958] tabular-nums mt-1">{fmtINR(data.stockValueAtRetail)}</div>
      </div>
    </div>

    <div className="bg-white rounded-xl border border-[#CBDAD4] overflow-hidden">
      <div className="px-4 py-3 border-b border-[#DCEAE4] font-bold text-[#0B1D17]">
        Stock Movements in Period ({data.movements.length})
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-[#F4F8F6] border-b border-[#DCEAE4] text-[11px] font-semibold text-[#5B726B] uppercase">
              <th className="px-4 py-2.5">Timestamp</th>
              <th className="px-4 py-2.5">Product / SKU</th>
              <th className="px-4 py-2.5">Type</th>
              <th className="px-4 py-2.5 text-right">Qty Change</th>
              <th className="px-4 py-2.5 text-right">Balance</th>
              <th className="px-4 py-2.5">Ref</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#DCEAE4]">
            {data.movements.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-[#5B726B]">
                  No stock movements recorded in this period.
                </td>
              </tr>
            ) : (
              data.movements.slice(0, 100).map((m) => (
                <tr key={m.id}>
                  <td className="px-4 py-2.5 tabular-nums whitespace-nowrap">{m.timestamp.slice(0, 10)}</td>
                  <td className="px-4 py-2.5 font-medium">{m.productName} <span className="text-[#5B726B]">({m.sku})</span></td>
                  <td className="px-4 py-2.5 font-semibold text-[#056958]">{m.type}</td>
                  <td className={`px-4 py-2.5 text-right tabular-nums font-bold ${m.quantityChange >= 0 ? 'text-[#056958]' : 'text-rose-700'}`}>
                    {m.quantityChange > 0 ? `+${m.quantityChange}` : m.quantityChange}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{m.newBalance}</td>
                  <td className="px-4 py-2.5 text-[#5B726B]">{m.referenceId || '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

export const JournalReportSection: React.FC<{ data: JournalReportSummary }> = ({ data }) => (
  <div className="space-y-4 text-xs">
    <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
      <div className="bg-white p-3.5 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Posted (in GL)</div>
        <div className="text-lg font-bold text-[#056958] tabular-nums">{data.postedCount}</div>
      </div>
      <div className="bg-white p-3.5 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Draft (excluded)</div>
        <div className="text-lg font-bold text-amber-700 tabular-nums">{data.draftCount}</div>
      </div>
      <div className="bg-white p-3.5 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Pending (excluded)</div>
        <div className="text-lg font-bold text-amber-700 tabular-nums">{data.pendingCount}</div>
      </div>
      <div className="bg-white p-3.5 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Reversed</div>
        <div className="text-lg font-bold text-rose-700 tabular-nums">{data.reversedCount}</div>
      </div>
      <div className="bg-white p-3.5 rounded-xl border border-[#CBDAD4]">
        <div className="text-[11px] text-[#5B726B]">Posted Balance</div>
        <div className={`text-xs font-bold flex items-center gap-1 mt-1.5 ${data.isPostedBalanced ? 'text-[#056958]' : 'text-rose-700'}`}>
          {data.isPostedBalanced ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
          <span>{data.isPostedBalanced ? 'Balanced' : 'Variance'}</span>
        </div>
      </div>
    </div>

    <div className="bg-white rounded-xl border border-[#CBDAD4] overflow-hidden">
      <div className="px-4 py-3 border-b border-[#DCEAE4] flex items-center justify-between">
        <span className="font-bold text-[#0B1D17]">Journal Vouchers ({data.entries.length})</span>
        <span className="text-[11px] text-[#5B726B] tabular-nums">
          Posted Dr {fmtINR(data.postedDebitTotal)} · Posted Cr {fmtINR(data.postedCreditTotal)}
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-[#F4F8F6] border-b border-[#DCEAE4] text-[11px] font-semibold text-[#5B726B] uppercase">
              <th className="px-4 py-2.5">Date</th>
              <th className="px-4 py-2.5">Journal #</th>
              <th className="px-4 py-2.5">Source</th>
              <th className="px-4 py-2.5">Status</th>
              <th className="px-4 py-2.5">Narration</th>
              <th className="px-4 py-2.5 text-right">Debit</th>
              <th className="px-4 py-2.5 text-right">Credit</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#DCEAE4]">
            {data.entries.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-[#5B726B]">
                  No journal entries found for this date range and branch filter.
                </td>
              </tr>
            ) : (
              data.entries.map((j) => (
                <tr key={j.id}>
                  <td className="px-4 py-2.5 tabular-nums whitespace-nowrap">{j.entryDate}</td>
                  <td className="px-4 py-2.5 font-semibold text-[#056958] whitespace-nowrap">{j.journalNumber}</td>
                  <td className="px-4 py-2.5 text-[#5B726B]">{j.sourceType}</td>
                  <td className="px-4 py-2.5">
                    <span className={`inline-block px-2 py-0.5 rounded border text-[10px] font-bold ${statusChipClass(j.status)}`}>
                      {j.status}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 max-w-[260px] truncate">{j.narration}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{fmtINR(j.totalDebit)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{fmtINR(j.totalCredit)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

export const BranchReportSection: React.FC<{ rows: BranchSummaryRow[] }> = ({ rows }) => (
  <div className="bg-white rounded-xl border border-[#CBDAD4] overflow-hidden text-xs">
    <div className="px-4 py-3 border-b border-[#DCEAE4] font-bold text-[#0B1D17]">
      Branch-Wise Summary ({rows.length} branches)
    </div>
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="bg-[#F4F8F6] border-b border-[#DCEAE4] text-[11px] font-semibold text-[#5B726B] uppercase">
            <th className="px-4 py-2.5">Branch</th>
            <th className="px-4 py-2.5 text-right">Invoices</th>
            <th className="px-4 py-2.5 text-right">Sales</th>
            <th className="px-4 py-2.5 text-right">Purchases</th>
            <th className="px-4 py-2.5 text-right">Expenses</th>
            <th className="px-4 py-2.5 text-right">Collections</th>
            <th className="px-4 py-2.5 text-right">Net Position</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#DCEAE4]">
          {rows.length === 0 ? (
            <tr>
              <td colSpan={7} className="px-4 py-8 text-center text-[#5B726B]">No branches configured.</td>
            </tr>
          ) : (
            rows.map((r) => (
              <tr key={r.branchId}>
                <td className="px-4 py-2.5 font-semibold text-[#0B1D17]">{r.branchName}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{r.salesCount}</td>
                <td className="px-4 py-2.5 text-right tabular-nums text-[#056958] font-semibold">{fmtINR(r.salesTotal)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{fmtINR(r.purchasesTotal)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{fmtINR(r.expensesTotal)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{fmtINR(r.collectionsTotal)}</td>
                <td className={`px-4 py-2.5 text-right tabular-nums font-bold ${r.netOperatingPosition >= 0 ? 'text-[#056958]' : 'text-rose-700'}`}>
                  {fmtINR(r.netOperatingPosition)}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  </div>
);

export const PeriodSummarySection: React.FC<{
  rows: PeriodSummaryRow[];
  granularity: PeriodGranularity;
  onChangeGranularity: (g: PeriodGranularity) => void;
}> = ({ rows, granularity, onChangeGranularity }) => (
  <div className="bg-white rounded-xl border border-[#CBDAD4] overflow-hidden text-xs">
    <div className="px-4 py-3 border-b border-[#DCEAE4] flex flex-wrap items-center justify-between gap-2">
      <span className="font-bold text-[#0B1D17]">Daily / Monthly / Financial-Year Summary</span>
      <div className="flex items-center gap-1 bg-[#F4F8F6] p-0.5 rounded-lg border border-[#CBDAD4]">
        {(['DAILY', 'MONTHLY', 'FY'] as PeriodGranularity[]).map((g) => (
          <button
            key={g}
            type="button"
            onClick={() => onChangeGranularity(g)}
            className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
              granularity === g ? 'bg-white text-[#056958] shadow-xs' : 'text-[#5B726B]'
            }`}
          >
            {g === 'FY' ? 'Financial Year' : g === 'MONTHLY' ? 'Monthly' : 'Daily'}
          </button>
        ))}
      </div>
    </div>
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="bg-[#F4F8F6] border-b border-[#DCEAE4] text-[11px] font-semibold text-[#5B726B] uppercase">
            <th className="px-4 py-2.5">Period</th>
            <th className="px-4 py-2.5 text-right">Invoices</th>
            <th className="px-4 py-2.5 text-right">Gross Sales</th>
            <th className="px-4 py-2.5 text-right">Returns</th>
            <th className="px-4 py-2.5 text-right">Net Sales</th>
            <th className="px-4 py-2.5 text-right">Sales GST</th>
            <th className="px-4 py-2.5 text-right">Purchases</th>
            <th className="px-4 py-2.5 text-right">Expenses</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#DCEAE4]">
          {rows.length === 0 ? (
            <tr>
              <td colSpan={8} className="px-4 py-8 text-center text-[#5B726B]">
                No transactions found in the selected period.
              </td>
            </tr>
          ) : (
            rows.map((r) => (
              <tr key={r.periodKey}>
                <td className="px-4 py-2.5 font-semibold text-[#056958] whitespace-nowrap">{r.periodKey}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{r.salesCount}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{fmtINR(r.salesTotal)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums text-rose-700">{fmtINR(r.returnsTotal)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums font-bold">{fmtINR(r.netSales)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{fmtINR(r.salesTaxTotal)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{fmtINR(r.purchasesTotal)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{fmtINR(r.expensesTotal)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  </div>
);
