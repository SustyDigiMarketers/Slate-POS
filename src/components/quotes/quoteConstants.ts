/**
 * SLATE POS — Quotes Filter Constants & Payment Status Badge Resolver
 */
import { Quotation, Sale } from '../../types';

export const QUOTE_STATUS_OPTIONS = [
  { id: 'ALL', label: 'All Quotes', category: 'STATUS' },
  { id: 'DRAFT', label: 'Draft', category: 'STATUS' },
  { id: 'PENDING_APPROVAL', label: 'Pending Approval', category: 'STATUS' },
  { id: 'APPROVED', label: 'Approved', category: 'STATUS' },
  { id: 'SENT', label: 'Sent', category: 'STATUS' },
  { id: 'VIEWED', label: 'Customer Viewed', category: 'STATUS' },
  { id: 'ACCEPTED', label: 'Accepted', category: 'STATUS' },
  { id: 'INVOICED', label: 'Invoiced', category: 'STATUS' },
  { id: 'DECLINED', label: 'Declined', category: 'STATUS' },
  { id: 'EXPIRED', label: 'Expired', category: 'STATUS' },
  { id: 'TYPE_ONE_TIME', label: 'Quotes Created for One-Time Invoice', category: 'TYPE' },
  { id: 'TYPE_NEW_SUB', label: 'Quotes Created for New Subscription', category: 'TYPE' },
  { id: 'TYPE_SUB_UPDATE', label: 'Quotes Created for Subscription Update', category: 'TYPE' },
  { id: 'TYPE_ONE_TIME_ADDON', label: 'Quotes Created for One-Time Add-on', category: 'TYPE' },
] as const;

export function getDerivedQuotePaymentStatus(
  quote: Quotation,
  salesById: Map<string, Sale>,
  salesByInvoiceNumber: Map<string, Sale>
) {
  if (quote.linkedInvoiceId) {
    const linkedSale =
      salesById.get(quote.linkedInvoiceId) ||
      (quote.linkedInvoiceNumber ? salesByInvoiceNumber.get(quote.linkedInvoiceNumber) : undefined);
    if (linkedSale) {
      if (linkedSale.paymentStatus === 'PAID') {
        return { label: 'Paid', bg: 'bg-[#84B3CE]/25', text: 'text-[#16587B]', border: 'border-[#84B3CE]/60' };
      }
      if (linkedSale.paymentStatus === 'PARTIALLY_PAID') {
        return { label: 'Partially Paid', bg: 'bg-[#FEF3C7]', text: 'text-[#92400E]', border: 'border-[#FDE68A]' };
      }
      if (linkedSale.paymentStatus === 'OVERDUE') {
        return { label: 'Overdue', bg: 'bg-[#FEE2E2]', text: 'text-[#B91C1C]', border: 'border-[#FECACA]' };
      }
      return { label: 'Pending', bg: 'bg-amber-50', text: 'text-amber-800', border: 'border-amber-200' };
    }
    return { label: 'Invoiced', bg: 'bg-blue-50', text: 'text-blue-700', border: 'border-blue-200' };
  }
  if (quote.status === 'DECLINED') {
    return { label: 'Declined', bg: 'bg-rose-50', text: 'text-rose-700', border: 'border-rose-200' };
  }
  if (quote.status === 'EXPIRED') {
    return { label: 'Expired', bg: 'bg-slate-100', text: 'text-slate-600', border: 'border-slate-200' };
  }
  return { label: 'Pending', bg: 'bg-amber-50', text: 'text-amber-800', border: 'border-amber-200' };
}
