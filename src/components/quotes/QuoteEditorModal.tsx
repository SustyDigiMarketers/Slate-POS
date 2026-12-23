/**
 * SLATE POS — Quotation Create / Edit Interactive Editor Modal
 */
import React, { useState, useEffect, useMemo } from 'react';
import {
  Quotation,
  QuoteStatus,
  QuoteType,
  QuoteLineItem,
  Customer,
  Product,
} from '../../types';
import { offlineStore } from '../../lib/offlineStore';
import { formatINR } from '../../lib/formatters';
import { FileSpreadsheet, Plus, AlertCircle, X, Trash2 } from 'lucide-react';
import { Button } from '../common/Button';
import { SaveStatusIndicator, SaveIndicatorState } from '../common/SaveStatusIndicator';

interface QuotationEditorModalProps {
  quoteType: QuoteType;
  quoteToEdit?: Quotation | null;
  customers: Customer[];
  products: Product[];
  onClose: () => void;
  onSaved: (savedQuote: Quotation) => void;
}

export const QuotationEditorModal: React.FC<QuotationEditorModalProps> = ({
  quoteType,
  quoteToEdit,
  customers,
  products,
  onClose,
  onSaved,
}) => {
  const initialDraft = !quoteToEdit ? offlineStore.getDraft<Record<string, any>>('quote_form_new') : null;

  const [selectedCustomerId, setSelectedCustomerId] = useState<string>(
    quoteToEdit?.customerId || initialDraft?.selectedCustomerId || (customers.length > 0 ? customers[0].id : '')
  );

  const selectedCustomer = useMemo(() => {
    return customers.find((c) => c.id === selectedCustomerId) || customers[0] || null;
  }, [customers, selectedCustomerId]);

  const [quoteNumber, setQuoteNumber] = useState(
    quoteToEdit ? quoteToEdit.quoteNumber : initialDraft?.quoteNumber || offlineStore.getNextQuoteNumber()
  );
  const [quoteDate, setQuoteDate] = useState(
    quoteToEdit?.date || initialDraft?.quoteDate || new Date().toISOString().split('T')[0]
  );
  const [expiryDate, setExpiryDate] = useState(
    quoteToEdit?.expiryDate || initialDraft?.expiryDate || new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0]
  );
  const [referenceNumber, setReferenceNumber] = useState(quoteToEdit?.referenceNumber || initialDraft?.referenceNumber || '');
  const [salesperson, setSalesperson] = useState(quoteToEdit?.salesperson || initialDraft?.salesperson || offlineStore.getActiveUser().name || '');
  const [formError, setFormError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveIndicatorState>('IDLE');
  const [projectName] = useState(quoteToEdit?.projectName || initialDraft?.projectName || '');
  const [subject] = useState(quoteToEdit?.subject || initialDraft?.subject || '');
  const [notes, setNotes] = useState(quoteToEdit?.notes || initialDraft?.notes || 'Looking forward for your business.');
  const [terms, setTerms] = useState(quoteToEdit?.termsAndConditions || initialDraft?.terms || 'Payment due within 15 days.');
  const [adjustment, setAdjustment] = useState<string>(String(quoteToEdit?.adjustment ?? initialDraft?.adjustment ?? '0'));

  const [lineItems, setLineItems] = useState<QuoteLineItem[]>(
    quoteToEdit?.items ||
      (Array.isArray(initialDraft?.lineItems) && initialDraft.lineItems.length > 0 ? initialDraft.lineItems : null) || [
        {
          id: `item_${Date.now()}`,
          productId: products[0]?.id,
          name: products[0]?.name || 'Catalog Item',
          description: products[0]?.categoryName || '',
          sku: products[0]?.sku || 'SKU-001',
          hsn: (products[0]?.itemType === 'SERVICE' ? products[0]?.sacCode : products[0]?.hsn) || products[0]?.hsn || products[0]?.sacCode || '9983',
          quantity: 1,
          unit: 'pcs',
          rate: products[0]?.sellingPrice || 12,
          discountPercent: 0,
          discountAmount: 0,
          gstRate: products[0]?.gstRate || 0,
          taxableAmount: products[0]?.sellingPrice || 12,
          cgstAmount: 0,
          sgstAmount: 0,
          igstAmount: 0,
          total: products[0]?.sellingPrice || 12,
        },
      ]
  );

  useEffect(() => {
    if (quoteToEdit) return;
    const timer = setTimeout(() => {
      offlineStore.saveDraft('quote_form_new', {
        selectedCustomerId,
        quoteNumber,
        quoteDate,
        expiryDate,
        referenceNumber,
        salesperson,
        projectName,
        subject,
        notes,
        terms,
        adjustment,
        lineItems,
      });
    }, 400);
    return () => clearTimeout(timer);
  }, [quoteToEdit, selectedCustomerId, quoteNumber, quoteDate, expiryDate, referenceNumber, salesperson, projectName, subject, notes, terms, adjustment, lineItems]);

  const recalculateItem = (item: QuoteLineItem): QuoteLineItem => {
    const gross = item.quantity * item.rate;
    const discountAmt = Math.round((gross * item.discountPercent) / 100 * 100) / 100;
    const taxable = Math.max(0, gross - discountAmt);
    const taxAmt = Math.round((taxable * item.gstRate) / 100 * 100) / 100;
    const total = Math.round((taxable + taxAmt) * 100) / 100;

    return {
      ...item,
      discountAmount: discountAmt,
      taxableAmount: taxable,
      cgstAmount: taxAmt / 2,
      sgstAmount: taxAmt / 2,
      igstAmount: 0,
      total,
    };
  };

  const handleAddItem = () => {
    const defaultProd = products[0];
    const newItem: QuoteLineItem = {
      id: `item_${Date.now()}`,
      productId: defaultProd?.id,
      name: defaultProd?.name || 'New Item',
      description: defaultProd?.categoryName || '',
      sku: defaultProd?.sku || '',
      hsn: (defaultProd?.itemType === 'SERVICE' ? defaultProd?.sacCode : defaultProd?.hsn) || defaultProd?.hsn || defaultProd?.sacCode || '9983',
      quantity: 1,
      unit: 'pcs',
      rate: defaultProd?.sellingPrice || 10,
      discountPercent: 0,
      discountAmount: 0,
      gstRate: defaultProd?.gstRate || 0,
      taxableAmount: defaultProd?.sellingPrice || 10,
      cgstAmount: 0,
      sgstAmount: 0,
      igstAmount: 0,
      total: defaultProd?.sellingPrice || 10,
    };
    setLineItems([...lineItems, newItem]);
  };

  const handleRemoveItem = (id: string) => {
    if (lineItems.length <= 1) return;
    setLineItems(lineItems.filter((i) => i.id !== id));
  };

  const handleUpdateItem = (id: string, updates: Partial<QuoteLineItem>) => {
    setLineItems(
      lineItems.map((item) => {
        if (item.id === id) {
          const merged = { ...item, ...updates };
          return recalculateItem(merged);
        }
        return item;
      })
    );
  };

  const { subtotal, discountTotal, taxableTotal, cgstTotal, sgstTotal, adjNum, grandTotal } = useMemo(() => {
    let sub = 0;
    let disc = 0;
    let taxable = 0;
    let cgst = 0;
    let sgst = 0;
    for (const item of lineItems) {
      sub += item.quantity * item.rate;
      disc += item.discountAmount;
      taxable += item.taxableAmount;
      cgst += item.cgstAmount;
      sgst += item.sgstAmount;
    }
    const adj = parseFloat(adjustment) || 0;
    return {
      subtotal: sub,
      discountTotal: disc,
      taxableTotal: taxable,
      cgstTotal: cgst,
      sgstTotal: sgst,
      adjNum: adj,
      grandTotal: Math.max(0, taxable + cgst + sgst + adj),
    };
  }, [lineItems, adjustment]);

  const handleSave = async (statusToSave: QuoteStatus = 'DRAFT') => {
    setFormError(null);
    if (!selectedCustomer) {
      setFormError('Please select a customer before saving.');
      return;
    }

    const payload: Quotation = {
      id: quoteToEdit ? quoteToEdit.id : `qt_${Date.now()}`,
      quoteNumber: quoteNumber.trim() || offlineStore.getNextQuoteNumber(),
      quoteType,
      customerId: selectedCustomer.id,
      customerName: selectedCustomer.name,
      companyName: selectedCustomer.companyName,
      customerEmail: selectedCustomer.email,
      customerPhone: selectedCustomer.phone,
      customerGstin: selectedCustomer.gstin,
      billingAddress: selectedCustomer.address,
      shippingAddress: selectedCustomer.shippingAddress || selectedCustomer.address,
      date: quoteDate,
      expiryDate,
      referenceNumber: referenceNumber.trim() || undefined,
      salesperson,
      projectName: projectName.trim() || undefined,
      subject: subject.trim() || undefined,
      items: lineItems,
      subtotal,
      discountTotal,
      adjustment: adjNum,
      taxableTotal,
      cgstTotal,
      sgstTotal,
      igstTotal: 0,
      roundOff: 0,
      grandTotal,
      status: quoteToEdit ? quoteToEdit.status : statusToSave,
      notes,
      termsAndConditions: terms,
      emailRecipients: selectedCustomer.email ? [selectedCustomer.email] : [],
      pdfTemplate: 'Spreadsheet Template',
      activities: quoteToEdit?.activities || [
        {
          id: `act_${Date.now()}`,
          timestamp: new Date().toISOString(),
          action: `Created ${quoteType === 'ONE_TIME' ? 'One-Time' : 'Subscription'} Quotation ${quoteNumber}`,
          actor: salesperson,
        },
      ],
      createdAt: quoteToEdit?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    setSaveState('SAVING');
    const res = await offlineStore.saveQuotationAsync(payload);
    if (!res.success) {
      setSaveState('FAILED');
      setFormError(res.error || 'Failed to save quotation to database.');
      return;
    }

    setSaveState(res.fromCloud ? 'SAVED' : 'OFFLINE_QUEUED');
    if (!quoteToEdit) {
      offlineStore.clearDraft('quote_form_new');
    }
    onSaved(res.quotation || payload);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-black/60 backdrop-blur-2xs animate-in fade-in">
      <div className="bg-white rounded-xl shadow-2xl border border-[#CBDAD4] w-full max-w-4xl overflow-hidden flex flex-col max-h-[95vh]">
        <div className="p-4 bg-[#F4F8F6] border-b border-[#CBDAD4] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="w-4 h-4 text-[#056958]" />
            <h3 className="text-sm font-bold text-[#0B1D17]">
              {quoteToEdit ? `Edit Quotation ${quoteToEdit.quoteNumber}` : `New ${quoteType === 'ONE_TIME' ? 'One-Time' : 'Subscription'} Quotation`}
            </h3>
          </div>
          <Button variant="icon" size="icon-sm" onClick={onClose} aria-label="Close modal">
            <X className="w-4 h-4" />
          </Button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {formError && (
            <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-700 font-semibold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-xs font-semibold text-[#0B1D17] mb-1">
                Select Customer <span className="text-red-500">*</span>
              </label>
              <select
                value={selectedCustomerId}
                onChange={(e) => setSelectedCustomerId(e.target.value)}
                className="w-full text-xs p-2.5 rounded-lg border border-[#CBDAD4] bg-white font-medium focus:ring-1 focus:ring-[#056958] focus:outline-none"
              >
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} {c.companyName ? `(${c.companyName})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0B1D17] mb-1">
                Quotation Number
              </label>
              <input
                type="text"
                value={quoteNumber}
                onChange={(e) => setQuoteNumber(e.target.value)}
                className="w-full text-xs p-2.5 rounded-lg border border-[#CBDAD4] focus:ring-1 focus:ring-[#056958] focus:outline-none font-semibold text-[#056958]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0B1D17] mb-1">
                Reference / PO #
              </label>
              <input
                type="text"
                value={referenceNumber}
                onChange={(e) => setReferenceNumber(e.target.value)}
                placeholder="e.g. PO-2026-001"
                className="w-full text-xs p-2.5 rounded-lg border border-[#CBDAD4] focus:ring-1 focus:ring-[#056958] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-xs font-semibold text-[#0B1D17] mb-1">Quotation Date</label>
              <input
                type="date"
                value={quoteDate}
                onChange={(e) => setQuoteDate(e.target.value)}
                className="w-full text-xs p-2.5 rounded-lg border border-[#CBDAD4] focus:ring-1 focus:ring-[#056958] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0B1D17] mb-1">Expiry Date</label>
              <input
                type="date"
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
                className="w-full text-xs p-2.5 rounded-lg border border-[#CBDAD4] focus:ring-1 focus:ring-[#056958] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0B1D17] mb-1">Salesperson</label>
              <input
                type="text"
                value={salesperson}
                onChange={(e) => setSalesperson(e.target.value)}
                className="w-full text-xs p-2.5 rounded-lg border border-[#CBDAD4] focus:ring-1 focus:ring-[#056958] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold text-[#0B1D17]">Item Details</span>
              <Button
                variant="ghost"
                size="xs"
                onClick={handleAddItem}
                leftIcon={<Plus className="w-3.5 h-3.5" />}
              >
                Add Item
              </Button>
            </div>

            <div className="rounded-lg border border-[#CBDAD4] overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F4F8F6] border-b border-[#CBDAD4] text-[#5B726B] font-bold text-[10px] uppercase">
                  <tr>
                    <th className="py-2.5 px-3">Item / Description</th>
                    <th className="py-2.5 px-2 w-20 text-right">Qty</th>
                    <th className="py-2.5 px-2 w-24 text-right">Rate (₹)</th>
                    <th className="py-2.5 px-2 w-20 text-right">Disc %</th>
                    <th className="py-2.5 px-2 w-20 text-right">GST %</th>
                    <th className="py-2.5 px-3 w-28 text-right">Amount (₹)</th>
                    <th className="py-2.5 px-2 w-10 text-center"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DCEAE4]">
                  {lineItems.map((item, idx) => (
                    <tr key={`${item.id}-${idx}`}>
                      <td className="p-2 space-y-1">
                        <input
                          type="text"
                          value={item.name}
                          onChange={(e) => handleUpdateItem(item.id, { name: e.target.value })}
                          className="w-full p-1.5 border border-[#CBDAD4] rounded font-semibold text-xs"
                          placeholder="Item name"
                        />
                        <input
                          type="text"
                          value={item.description || ''}
                          onChange={(e) => handleUpdateItem(item.id, { description: e.target.value })}
                          className="w-full p-1 border border-[#CBDAD4] rounded text-[11px] text-[#5B726B]"
                          placeholder="Description (optional)"
                        />
                      </td>
                      <td className="p-2 text-right">
                        <input
                          type="number"
                          min="1"
                          value={item.quantity}
                          onChange={(e) => handleUpdateItem(item.id, { quantity: parseFloat(e.target.value) || 1 })}
                          className="w-full p-1.5 border border-[#CBDAD4] rounded text-right text-xs"
                        />
                      </td>
                      <td className="p-2 text-right">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={item.rate}
                          onChange={(e) => handleUpdateItem(item.id, { rate: parseFloat(e.target.value) || 0 })}
                          className="w-full p-1.5 border border-[#CBDAD4] rounded text-right text-xs"
                        />
                      </td>
                      <td className="p-2 text-right">
                        <input
                          type="number"
                          min="0"
                          max="100"
                          value={item.discountPercent}
                          onChange={(e) => handleUpdateItem(item.id, { discountPercent: parseFloat(e.target.value) || 0 })}
                          className="w-full p-1.5 border border-[#CBDAD4] rounded text-right text-xs"
                        />
                      </td>
                      <td className="p-2 text-right">
                        <select
                          value={item.gstRate}
                          onChange={(e) => handleUpdateItem(item.id, { gstRate: parseFloat(e.target.value) || 0 })}
                          className="w-full p-1.5 border border-[#CBDAD4] rounded text-right text-xs bg-white"
                        >
                          <option value={0}>0%</option>
                          <option value={5}>5%</option>
                          <option value={12}>12%</option>
                          <option value={18}>18%</option>
                          <option value={28}>28%</option>
                        </select>
                      </td>
                      <td className="p-2 text-right font-bold tabular-nums text-xs">
                        {formatINR(item.total)}
                      </td>
                      <td className="p-2 text-center">
                        <Button
                          variant="icon"
                          size="icon-sm"
                          onClick={() => handleRemoveItem(item.id)}
                          className="hover:text-red-600"
                          aria-label="Remove item row"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row justify-between gap-4 pt-2">
            <div className="flex-1 space-y-2">
              <div>
                <label className="block text-xs font-semibold text-[#0B1D17] mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full p-2 border border-[#CBDAD4] rounded-lg text-xs resize-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#0B1D17] mb-1">Terms and Conditions</label>
                <input
                  type="text"
                  value={terms}
                  onChange={(e) => setTerms(e.target.value)}
                  className="w-full p-2 border border-[#CBDAD4] rounded-lg text-xs"
                />
              </div>
            </div>

            <div className="w-64 space-y-2 text-xs tabular-nums">
              <div className="flex justify-between text-[#5B726B]">
                <span>Sub Total:</span>
                <span className="font-semibold text-[#0B1D17]">{formatINR(subtotal)}</span>
              </div>
              <div className="flex justify-between text-[#5B726B]">
                <span>Line Discounts:</span>
                <span>-{formatINR(discountTotal)}</span>
              </div>
              <div className="flex justify-between items-center text-[#5B726B]">
                <span>Adjustment (₹):</span>
                <input
                  type="number"
                  step="0.01"
                  value={adjustment}
                  onChange={(e) => setAdjustment(e.target.value)}
                  className="w-24 p-1 text-right border border-[#CBDAD4] rounded text-xs"
                />
              </div>
              <div className="flex justify-between font-bold text-sm text-[#0B1D17] pt-2 border-t border-[#CBDAD4]">
                <span>Total:</span>
                <span className="text-[#056958]">{formatINR(grandTotal)}</span>
              </div>
            </div>
          </div>
        </div>

        <div className="p-4 bg-[#F4F8F6] border-t border-[#CBDAD4] flex items-center justify-between gap-2.5 shrink-0">
          <SaveStatusIndicator variant="inline" state={saveState} error={formError} />
          <div className="flex items-center justify-end gap-2.5 ml-auto">
            <Button variant="ghost" size="md" disabled={saveState === 'SAVING'} onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="secondary"
              size="md"
              isLoading={saveState === 'SAVING'}
              loadingText="Saving..."
              onClick={() => void handleSave('DRAFT')}
            >
              Save as Draft
            </Button>
            <Button
              variant="primary"
              size="md"
              isLoading={saveState === 'SAVING'}
              loadingText="Saving..."
              onClick={() => void handleSave('APPROVED')}
            >
              Save Quotation
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};
