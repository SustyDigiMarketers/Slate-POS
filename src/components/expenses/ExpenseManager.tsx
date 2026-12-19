/**
 * SLATE POS — Expenses Ledger & GST Input Tax Credit (ITC)
 * Tracks commercial rent, utilities, vendor logistics, wages, and operating overheads
 * Styled with SLATE POS Tricolour Theme (#056958 / #7FE0C7 / #FFFFFF)
 */

import React, { useState, useEffect, useRef } from 'react';
import { Expense } from '../../types';
import { offlineStore } from '../../lib/offlineStore';
import { formatINR, formatDate } from '../../lib/formatters';
import { hasPermission } from '../../lib/permissions';
import {
  Plus,
  Search,
  Receipt,
  X,
  Pencil,
  Trash2,
} from 'lucide-react';
import { ModuleActionMenu } from '../common/ModuleActionMenu';
import { ModuleLoadStatusBanner } from '../common/ModuleLoadStatusBanner';
import { Button } from '../common/Button';
import { SaveStatusIndicator, SaveIndicatorState } from '../common/SaveStatusIndicator';

const EXPENSE_DRAFT_KEY = 'expense_form';

interface ExpenseDraft {
  category: Expense['category'];
  vendor: string;
  date: string;
  amount: number;
  gstPaid: number;
  isGstInputEligible: boolean;
  paymentMode: Expense['paymentMode'];
  invoiceRef: string;
  notes: string;
}

export const ExpenseManager: React.FC = () => {
  const [expenses, setExpenses] = useState<Expense[]>(offlineStore.getExpenses());
  const [activeUser, setActiveUser] = useState(offlineStore.getActiveUser());
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [storeBy, setStoreBy] = useState('DEFAULT');

  const canManageExpenses = hasPermission(activeUser, 'EXPENSES_MANAGE');

  // Add / Edit Expense Modal
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [draftRestored, setDraftRestored] = useState(false);
  const [formSaveState, setFormSaveState] = useState<SaveIndicatorState>('IDLE');
  const [formError, setFormError] = useState<string | null>(null);

  const [category, setCategory] = useState<Expense['category']>('Rent');
  const [vendor, setVendor] = useState('');
  const [date, setDate] = useState(new Date().toISOString().split('T')[0]);
  const [amount, setAmount] = useState<number>(0);
  const [gstPaid, setGstPaid] = useState<number>(0);
  const [isGstInputEligible, setIsGstInputEligible] = useState(true);
  const [paymentMode, setPaymentMode] = useState<Expense['paymentMode']>('UPI');
  const [invoiceRef, setInvoiceRef] = useState('');
  const [notes, setNotes] = useState('');

  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const unsub = offlineStore.subscribe(() => {
      setExpenses(offlineStore.getExpenses());
      setActiveUser(offlineStore.getActiveUser());
    });
    return unsub;
  }, []);

  // Debounced autosave for new expense form drafts
  useEffect(() => {
    if (!isAddModalOpen || editingExpense) return;
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = setTimeout(() => {
      const hasInput = Boolean(vendor.trim() || amount > 0 || gstPaid > 0 || invoiceRef.trim() || notes.trim());
      if (hasInput) {
        offlineStore.saveDraft(EXPENSE_DRAFT_KEY, {
          category,
          vendor,
          date,
          amount,
          gstPaid,
          isGstInputEligible,
          paymentMode,
          invoiceRef,
          notes,
        });
      }
    }, 350);
    return () => {
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    };
  }, [isAddModalOpen, editingExpense, category, vendor, date, amount, gstPaid, isGstInputEligible, paymentMode, invoiceRef, notes]);

  const resetForm = () => {
    setCategory('Rent');
    setVendor('');
    setDate(new Date().toISOString().split('T')[0]);
    setAmount(0);
    setGstPaid(0);
    setIsGstInputEligible(true);
    setPaymentMode('UPI');
    setInvoiceRef('');
    setNotes('');
    setDraftRestored(false);
    setFormSaveState('IDLE');
    setFormError(null);
  };

  const openCreateModal = () => {
    setEditingExpense(null);
    setFormSaveState('IDLE');
    setFormError(null);
    const saved = offlineStore.getDraft<ExpenseDraft>(EXPENSE_DRAFT_KEY);
    if (saved) {
      setCategory(saved.category || 'Rent');
      setVendor(saved.vendor || '');
      setDate(saved.date || new Date().toISOString().split('T')[0]);
      setAmount(Number(saved.amount) || 0);
      setGstPaid(Number(saved.gstPaid) || 0);
      setIsGstInputEligible(saved.isGstInputEligible ?? true);
      setPaymentMode(saved.paymentMode || 'UPI');
      setInvoiceRef(saved.invoiceRef || '');
      setNotes(saved.notes || '');
      setDraftRestored(true);
    } else {
      resetForm();
    }
    setIsAddModalOpen(true);
  };

  const openEditModal = (exp: Expense) => {
    setEditingExpense(exp);
    setDraftRestored(false);
    setFormSaveState('IDLE');
    setFormError(null);
    setCategory(exp.category);
    setVendor(exp.vendor);
    setDate(exp.date || new Date().toISOString().split('T')[0]);
    setAmount(exp.amount);
    setGstPaid(exp.gstPaid);
    setIsGstInputEligible(exp.isGstInputEligible);
    setPaymentMode(exp.paymentMode);
    setInvoiceRef(exp.invoiceRef || '');
    setNotes(exp.notes || '');
    setIsAddModalOpen(true);
  };

  const handleSaveExpenseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageExpenses) return;
    if (!vendor.trim() || amount <= 0) {
      setFormError('Vendor name and a positive amount are required.');
      return;
    }

    const activeOrgId = offlineStore.getOrganization().id;
    const activeBranchId = offlineStore.getActiveBranchId();

    setFormError(null);
    setFormSaveState('SAVING');

    const res = editingExpense
      ? await offlineStore.updateExpenseAsync(editingExpense.id, {
          organizationId: editingExpense.organizationId || activeOrgId,
          branchId: editingExpense.branchId || activeBranchId,
          category,
          vendor: vendor.trim(),
          date: date || editingExpense.date,
          amount: Number(amount),
          gstPaid: Number(gstPaid),
          isGstInputEligible,
          paymentMode,
          invoiceRef: invoiceRef.trim() || undefined,
          notes: notes.trim() || undefined,
        })
      : await offlineStore.addExpenseAsync({
          organizationId: activeOrgId,
          branchId: activeBranchId,
          category,
          vendor: vendor.trim(),
          date: date || new Date().toISOString().split('T')[0],
          amount: Number(amount),
          gstPaid: Number(gstPaid),
          isGstInputEligible,
          paymentMode,
          invoiceRef: invoiceRef.trim() || undefined,
          notes: notes.trim() || undefined,
        });

    if (!res.success) {
      setFormSaveState('FAILED');
      setFormError(res.error || 'Failed to save expense to database.');
      return;
    }

    if (!editingExpense) {
      offlineStore.clearDraft(EXPENSE_DRAFT_KEY);
    }

    if (res.fromCloud) {
      setFormSaveState('SAVED');
    } else {
      setFormSaveState('OFFLINE_QUEUED');
    }

    setIsAddModalOpen(false);
    setEditingExpense(null);
    resetForm();
  };

  const filtered = expenses
    .filter((e) => {
      if (categoryFilter !== 'ALL' && e.category !== categoryFilter) return false;
      if (searchTerm) {
        const q = searchTerm.toLowerCase();
        return (
          e.vendor.toLowerCase().includes(q) ||
          (e.notes && e.notes.toLowerCase().includes(q)) ||
          (e.invoiceRef && e.invoiceRef.toLowerCase().includes(q))
        );
      }
      return true;
    })
    .sort((a, b) => {
      if (storeBy === 'DATE') return b.date.localeCompare(a.date);
      if (storeBy === 'AMOUNT') return b.amount - a.amount;
      if (storeBy === 'VENDOR') return a.vendor.localeCompare(b.vendor);
      if (storeBy === 'CATEGORY') return a.category.localeCompare(b.category);
      return 0; // DEFAULT
    });

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-lg border border-[#CBDAD4] shadow-2xs">
        <div>
          <h1 className="text-xl font-bold text-[#0B1D17] flex items-center gap-2">
            <span>Operating Expenses</span>
          </h1>
        </div>

        <div className="flex items-center gap-3">
          {canManageExpenses && (
            <Button
              variant="primary"
              size="sm"
              onClick={openCreateModal}
              leftIcon={<Plus className="w-4 h-4" />}
            >
              New
            </Button>
          )}

          <ModuleActionMenu
            moduleKey="EXPENSES"
            filterQuery={searchTerm}
            currentStoreBy={storeBy}
            onSelectStoreBy={(opt) => setStoreBy(opt)}
            storeByOptions={[
              { id: 'DEFAULT', label: 'Default Order', desc: 'Standard expense ledger order' },
              { id: 'DATE', label: 'Most Recent Date', desc: 'Sort by latest expense transaction' },
              { id: 'AMOUNT', label: 'Highest Amount', desc: 'Ranked by highest monetary outlays' },
              { id: 'VENDOR', label: 'Vendor / Payee (A–Z)', desc: 'Alphabetical sorting by vendor name' },
              { id: 'CATEGORY', label: 'Expense Category', desc: 'Grouped by accounting category' },
            ]}
            onRefresh={() => {
              setExpenses(offlineStore.getExpenses());
            }}
          />
        </div>
      </div>

      <ModuleLoadStatusBanner
        scope="EXPENSES"
        onReload={() => setExpenses(offlineStore.getExpenses())}
      />

      {/* Filter and Search Bar */}
      <div className="bg-white p-4 rounded-lg border border-[#CBDAD4] flex flex-col sm:flex-row items-center justify-between gap-3 shadow-2xs">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 text-[#5B726B] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search vendor, invoice reference, or notes..."
            className="w-full pl-9 pr-3 py-1.5 text-xs bg-white border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
          />
        </div>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="text-xs bg-white border border-[#CBDAD4] rounded px-3 py-1.5 text-[#0B1D17] focus:border-[#056958] outline-none"
        >
          <option value="ALL">All Categories</option>
          <option value="Rent">Rent</option>
          <option value="Staff Wages">Staff Wages</option>
          <option value="Utilities & Power">Utilities &amp; Power</option>
          <option value="Inventory Logistics">Inventory Logistics</option>
          <option value="Store Maintenance">Store Maintenance</option>
          <option value="Marketing">Marketing</option>
        </select>
      </div>

      {/* Expenses Table */}
      <div className="bg-white rounded-lg border border-[#CBDAD4] overflow-hidden shadow-2xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#F4F8F6] text-[#3E564F] border-b border-[#CBDAD4]">
              <tr>
                <th className="py-3 px-4 font-bold">Date</th>
                <th className="py-3 px-4 font-bold">Category</th>
                <th className="py-3 px-4 font-bold">Vendor / Payee</th>
                <th className="py-3 px-4 font-bold">Payment Mode</th>
                <th className="py-3 px-4 font-bold text-right">Amount (Gross)</th>
                <th className="py-3 px-4 font-bold text-right">GST Paid (ITC)</th>
                <th className="py-3 px-4 font-bold">Invoice Ref &amp; Notes</th>
                {canManageExpenses && (
                  <th className="py-3 px-4 font-bold text-right">Actions</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#DCEAE4]">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={canManageExpenses ? 8 : 7} className="py-12 text-center text-[#5B726B]">
                    <Receipt className="w-10 h-10 mx-auto text-[#CBDAD4] mb-2" />
                    <p className="font-semibold text-sm text-[#0B1D17]">No expenses recorded</p>
                    <p className="text-xs mt-0.5">Click &quot;+ New&quot; to log operational overheads.</p>
                  </td>
                </tr>
              ) : (
                filtered.map((exp) => (
                  <tr key={exp.id} className="hover:bg-[#F4F8F6] transition-colors">
                    <td className="py-3 px-4 tabular-nums text-[#3E564F] text-[11px]">
                      {formatDate(exp.date)}
                    </td>
                    <td className="py-3 px-4">
                      <span className="font-bold text-[#0B1D17]">{exp.category}</span>
                    </td>
                    <td className="py-3 px-4 font-semibold text-[#0B1D17]">
                      {exp.vendor}
                    </td>
                    <td className="py-3 px-4 text-[#3E564F] tabular-nums text-[11px]">
                      {exp.paymentMode}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums font-bold text-[#92400E]">
                      {formatINR(exp.amount)}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-[#056958]">
                      {exp.gstPaid > 0 ? (
                        <div>
                          <span className="font-bold">{formatINR(exp.gstPaid)}</span>
                          {exp.isGstInputEligible && (
                            <span className="block text-[10px] text-[#056958] font-semibold">Eligible ITC</span>
                          )}
                        </div>
                      ) : (
                        <span className="text-[#5B726B]">₹0.00</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-[#5B726B] text-[11px]">
                      {exp.invoiceRef && <span className="tabular-nums text-[#0B1D17] block font-semibold">{exp.invoiceRef}</span>}
                      <span>{exp.notes || '—'}</span>
                    </td>
                    {canManageExpenses && (
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <Button
                            variant="icon"
                            size="icon-sm"
                            onClick={() => openEditModal(exp)}
                            className="border border-[#056958]/25 text-[#056958]"
                            title="Edit expense"
                            aria-label={`Edit ${exp.vendor}`}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </Button>
                          {confirmDeleteId === exp.id ? (
                            <Button
                              variant="destructive"
                              size="xs"
                              onClick={() => {
                                offlineStore.deleteExpense(exp.id);
                                setConfirmDeleteId(null);
                              }}
                            >
                              Confirm Delete
                            </Button>
                          ) : (
                            <Button
                              variant="icon"
                              size="icon-sm"
                              onClick={() => setConfirmDeleteId(exp.id)}
                              className="border border-rose-200 text-rose-600 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300"
                              title="Delete expense"
                              aria-label={`Delete ${exp.vendor}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* RECORD / EDIT EXPENSE MODAL */}
      {isAddModalOpen && canManageExpenses && (
        <div className="fixed inset-0 bg-[#0F3D36]/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg shadow-xl border border-[#CBDAD4] w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-[#CBDAD4]">
              <div>
                <h3 className="text-sm font-bold text-[#0B1D17]">
                  {editingExpense ? 'Edit Business Expense' : 'Record Business Expense'}
                </h3>
                {draftRestored && !editingExpense && (
                  <p className="text-[10px] text-[#056958] font-semibold mt-0.5">
                    Unsaved draft restored ·{' '}
                    <button
                      type="button"
                      onClick={() => {
                        offlineStore.clearDraft(EXPENSE_DRAFT_KEY);
                        resetForm();
                      }}
                      className="underline cursor-pointer"
                    >
                      Discard draft
                    </button>
                  </p>
                )}
              </div>
              <Button
                variant="icon"
                size="icon-sm"
                onClick={() => {
                  setIsAddModalOpen(false);
                  setEditingExpense(null);
                }}
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </Button>
            </div>

            <form onSubmit={handleSaveExpenseSubmit} className="space-y-3.5 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-semibold text-[#0B1D17] block mb-1">Expense Category</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value as Expense['category'])}
                    className="w-full px-3 py-1.5 bg-white border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                  >
                    <option value="Rent">Rent</option>
                    <option value="Staff Wages">Staff Wages</option>
                    <option value="Utilities & Power">Utilities &amp; Power</option>
                    <option value="Inventory Logistics">Inventory Logistics</option>
                    <option value="Store Maintenance">Store Maintenance</option>
                    <option value="Marketing">Marketing</option>
                  </select>
                </div>
                <div>
                  <label className="font-semibold text-[#0B1D17] block mb-1">Payment Mode</label>
                  <select
                    value={paymentMode}
                    onChange={(e) => setPaymentMode(e.target.value as Expense['paymentMode'])}
                    className="w-full px-3 py-1.5 bg-white border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                  >
                    <option value="UPI">UPI</option>
                    <option value="NEFT/RTGS">NEFT / RTGS</option>
                    <option value="CASH">Cash</option>
                    <option value="CARD">Debit/Credit Card</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="font-semibold text-[#0B1D17] block mb-1">Vendor / Payee</label>
                  <input
                    type="text"
                    required
                    value={vendor}
                    onChange={(e) => setVendor(e.target.value)}
                    placeholder="e.g. BESCOM Electricity Board"
                    className="w-full px-3 py-1.5 border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                  />
                </div>
                <div>
                  <label className="font-semibold text-[#0B1D17] block mb-1">Date</label>
                  <input
                    type="date"
                    required
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-semibold text-[#0B1D17] block mb-1">Gross Amount (INR)</label>
                  <input
                    type="number"
                    required
                    value={amount || ''}
                    onChange={(e) => setAmount(parseFloat(e.target.value) || 0)}
                    placeholder="₹0"
                    className="w-full px-3 py-1.5 tabular-nums text-sm font-bold border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                  />
                </div>
                <div>
                  <label className="font-semibold text-[#0B1D17] block mb-1">GST Component Paid</label>
                  <input
                    type="number"
                    value={gstPaid || ''}
                    onChange={(e) => setGstPaid(parseFloat(e.target.value) || 0)}
                    placeholder="₹0"
                    className="w-full px-3 py-1.5 tabular-nums border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                  />
                </div>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="gstEligible"
                  checked={isGstInputEligible}
                  onChange={(e) => setIsGstInputEligible(e.target.checked)}
                  className="rounded accent-[#056958]"
                />
                <label htmlFor="gstEligible" className="text-[#0B1D17]">
                  Eligible for GST Input Tax Credit (ITC) claim
                </label>
              </div>

              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">Vendor Invoice # / Reference</label>
                <input
                  type="text"
                  value={invoiceRef}
                  onChange={(e) => setInvoiceRef(e.target.value)}
                  placeholder="INV/2026/089"
                  className="w-full px-3 py-1.5 tabular-nums border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                />
              </div>

              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">Notes / Description</label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Monthly billing details..."
                  className="w-full px-3 py-1.5 border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                />
              </div>

              {formError && (
                <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-md text-xs text-rose-700 font-medium">
                  {formError}
                </div>
              )}

              <div className="flex items-center justify-between gap-2.5 pt-2 border-t border-[#CBDAD4]">
                <SaveStatusIndicator
                  variant="inline"
                  state={formSaveState}
                  error={formError}
                />
                <div className="flex justify-end gap-2.5 ml-auto">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={formSaveState === 'SAVING'}
                    onClick={() => {
                      setIsAddModalOpen(false);
                      setEditingExpense(null);
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    isLoading={formSaveState === 'SAVING'}
                    loadingText="Saving..."
                  >
                    {editingExpense ? 'Update Expense' : 'Save Expense'}
                  </Button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
