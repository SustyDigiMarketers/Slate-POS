/**
 * SLATE POS — Redesigned Accounting-Friendly Add New Customer Modal
 * Form Sections:
 * A. General Details (Name, Alias, Customer Type, Ledger Group, Contact Person, Mobile, Email)
 * B. Address Details (Address, State, Country, Pincode)
 * C. Accounting Details (Opening Balance, Dr/Cr, Bill-wise opening details, GST Type, GSTIN, PAN)
 * D. Additional Details (Credit Limit, Credit Days, Notes)
 *
 * Responsive across mobile, tablet, and desktop.
 */

import React, { useState, useEffect, useRef } from 'react';
import { X, Building2, MapPin, Calculator, FileText, Plus, Trash2, AlertCircle, CheckCircle2 } from 'lucide-react';
import { offlineStore } from '../../lib/offlineStore';
import { Customer } from '../../types';
import { Button } from '../common/Button';
import { SaveStatusIndicator, SaveIndicatorState } from '../common/SaveStatusIndicator';

const CUSTOMER_DRAFT_KEY = 'customer_form';

interface AddCustomerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (savedCustomer: Customer) => void;
  customerToEdit?: Customer | null;
}

export const STATE_OPTIONS = [
  { code: '33', name: 'Tamil Nadu' },
  { code: '29', name: 'Karnataka' },
  { code: '27', name: 'Maharashtra' },
  { code: '07', name: 'Delhi' },
  { code: '24', name: 'Gujarat' },
  { code: '36', name: 'Telangana' },
  { code: '32', name: 'Kerala' },
  { code: '19', name: 'West Bengal' },
  { code: '37', name: 'Andhra Pradesh' },
  { code: '09', name: 'Uttar Pradesh' },
  { code: '08', name: 'Rajasthan' },
  { code: '00', name: 'Other State / UT' },
];

export const AddCustomerModal: React.FC<AddCustomerModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  customerToEdit = null,
}) => {
  // A. General Details
  const [name, setName] = useState('');
  const [alias, setAlias] = useState('');
  const [customerType, setCustomerType] = useState<'B2B' | 'B2C' | 'EXPORT'>('B2B');
  const [ledgerGroup] = useState('Sundry Debtors');
  const [contactPerson, setContactPerson] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');

  // B. Address Details
  const [address, setAddress] = useState('');
  const [state, setState] = useState('Tamil Nadu');
  const [country, setCountry] = useState('India');
  const [pincode, setPincode] = useState('');

  // C. Accounting Details
  const [openingBalance, setOpeningBalance] = useState<number>(0);
  const [drCr, setDrCr] = useState<'Dr' | 'Cr'>('Dr');
  const [gstType, setGstType] = useState<'UNREGISTERED' | 'REGULAR' | 'COMPOSITION'>('REGULAR');
  const [gstin, setGstin] = useState('');
  const [pan, setPan] = useState('');

  // Bill-wise Opening Balances
  const [billDetails, setBillDetails] = useState<Array<{ date: string; name: string; amount: number; drCr: 'Dr' | 'Cr' }>>([]);
  const [showBillWiseForm, setShowBillWiseForm] = useState(false);
  const [newBillDate, setNewBillDate] = useState(new Date().toISOString().split('T')[0]);
  const [newBillName, setNewBillName] = useState('');
  const [newBillAmount, setNewBillAmount] = useState<number>(0);
  const [newBillDrCr, setNewBillDrCr] = useState<'Dr' | 'Cr'>('Dr');

  // D. Additional Details
  const [creditLimit, setCreditLimit] = useState<number>(50000);
  const [creditDays, setCreditDays] = useState<number>(30);
  const [notes, setNotes] = useState('');

  // Errors & UI
  const [error, setError] = useState<string | null>(null);
  const [draftRestored, setDraftRestored] = useState(false);
  const [saveState, setSaveState] = useState<SaveIndicatorState>('IDLE');
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const resetFields = () => {
    setName('');
    setAlias('');
    setCustomerType('B2B');
    setContactPerson('');
    setPhone('');
    setEmail('');
    setAddress('');
    setState(offlineStore.getOrganization()?.state || 'Tamil Nadu');
    setCountry('India');
    setPincode('');
    setOpeningBalance(0);
    setDrCr('Dr');
    setGstType('REGULAR');
    setGstin('');
    setPan('');
    setBillDetails([]);
    setCreditLimit(50000);
    setCreditDays(30);
    setNotes('');
    setError(null);
    setDraftRestored(false);
    setSaveState('IDLE');
  };

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSaveState('IDLE');
    if (customerToEdit) {
      setDraftRestored(false);
      setName(customerToEdit.name || '');
      setAlias(customerToEdit.companyName || '');
      setPhone(customerToEdit.phone || '');
      setEmail(customerToEdit.email || '');
      setAddress(customerToEdit.address || '');
      setState(customerToEdit.state || 'Tamil Nadu');
      setGstin(customerToEdit.gstin || '');
      setGstType(customerToEdit.gstin ? 'REGULAR' : 'UNREGISTERED');
      setCreditLimit(Number(customerToEdit.creditLimit) || 0);
      const bal = Number(customerToEdit.currentReceivableBalance || 0);
      setOpeningBalance(Math.abs(bal));
      setDrCr(bal >= 0 ? 'Dr' : 'Cr');
      return;
    }

    const saved = offlineStore.getDraft<Record<string, any>>(CUSTOMER_DRAFT_KEY);
    if (saved) {
      setName(saved.name || '');
      setAlias(saved.alias || '');
      setCustomerType(saved.customerType || 'B2B');
      setContactPerson(saved.contactPerson || '');
      setPhone(saved.phone || '');
      setEmail(saved.email || '');
      setAddress(saved.address || '');
      setState(saved.state || 'Tamil Nadu');
      setCountry(saved.country || 'India');
      setPincode(saved.pincode || '');
      setOpeningBalance(Number(saved.openingBalance) || 0);
      setDrCr(saved.drCr || 'Dr');
      setGstType(saved.gstType || 'REGULAR');
      setGstin(saved.gstin || '');
      setPan(saved.pan || '');
      setCreditLimit(Number(saved.creditLimit ?? 50000));
      setCreditDays(Number(saved.creditDays ?? 30));
      setNotes(saved.notes || '');
      setDraftRestored(true);
    } else {
      resetFields();
    }
  }, [isOpen, customerToEdit]);

  useEffect(() => {
    if (!isOpen || customerToEdit) return;
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = setTimeout(() => {
      if (name.trim() || phone.trim() || email.trim() || gstin.trim() || address.trim()) {
        offlineStore.saveDraft(CUSTOMER_DRAFT_KEY, {
          name,
          alias,
          customerType,
          contactPerson,
          phone,
          email,
          address,
          state,
          country,
          pincode,
          openingBalance,
          drCr,
          gstType,
          gstin,
          pan,
          creditLimit,
          creditDays,
          notes,
        });
      }
    }, 350);
    return () => {
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    };
  }, [isOpen, customerToEdit, name, alias, customerType, contactPerson, phone, email, address, state, country, pincode, openingBalance, drCr, gstType, gstin, pan, creditLimit, creditDays, notes]);

  if (!isOpen) return null;

  const handleAddBill = () => {
    if (!newBillName.trim() || newBillAmount <= 0) return;
    setBillDetails([
      ...billDetails,
      {
        date: newBillDate,
        name: newBillName.trim(),
        amount: newBillAmount,
        drCr: newBillDrCr,
      },
    ]);
    setNewBillName('');
    setNewBillAmount(0);
  };

  const handleRemoveBill = (index: number) => {
    setBillDetails(billDetails.filter((_, i) => i !== index));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    const cleanPhone = phone.trim().replace(/\D/g, '');

    if (!trimmedName || trimmedName.length < 2) {
      setError('Customer / Ledger Name is required (minimum 2 characters).');
      return;
    }

    if (!cleanPhone || cleanPhone.length < 7) {
      setError('A valid mobile contact phone number is required (at least 7 digits).');
      return;
    }

    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('Please provide a valid email address format.');
      return;
    }

    // GSTIN Validation for Registered Customers
    const cleanGstin = gstin.trim().toUpperCase();
    if (gstType !== 'UNREGISTERED' && cleanGstin) {
      if (cleanGstin.length !== 15) {
        setError('Indian GSTIN must be exactly 15 characters long.');
        return;
      }
    }

    // Duplicate Phone / Name Check
    const existing = offlineStore.getCustomers();
    const duplicatePhone = existing.find(
      (c) => c.id !== customerToEdit?.id && c.phone.replace(/\D/g, '') === cleanPhone
    );
    if (duplicatePhone) {
      setError(`A customer with phone number ${phone} already exists (${duplicatePhone.name}).`);
      return;
    }

    const activeBranch = offlineStore.getActiveBranch();
    const activeOrg = offlineStore.getOrganization();
    const resolvedCity = customerToEdit?.city || activeBranch?.city || activeOrg?.city || '';
    const resolvedGstin = gstType !== 'UNREGISTERED' && cleanGstin ? cleanGstin : undefined;

    setSaveState('SAVING');

    if (customerToEdit) {
      const res = await offlineStore.updateCustomerAsync(customerToEdit.id, {
        name: trimmedName,
        companyName: alias.trim() || trimmedName,
        phone: phone.trim(),
        email: email.trim() || undefined,
        gstin: resolvedGstin,
        address: address.trim() || undefined,
        city: resolvedCity,
        state,
        creditLimit: Number(creditLimit) || 0,
      });
      if (!res.success) {
        setSaveState('FAILED');
        setError(res.error || 'Failed to update customer in database.');
        return;
      }
      setSaveState(res.fromCloud ? 'SAVED' : 'OFFLINE_QUEUED');
      onSuccess(res.customer || { ...customerToEdit, name: trimmedName, phone: phone.trim() });
      onClose();
      return;
    }

    const res = await offlineStore.addCustomerAsync({
      name: trimmedName,
      companyName: alias.trim() || trimmedName,
      phone: phone.trim(),
      email: email.trim() || undefined,
      gstin: resolvedGstin,
      address: address.trim() || undefined,
      city: resolvedCity,
      state,
      creditLimit: Number(creditLimit) || 0,
      currentReceivableBalance: drCr === 'Dr' ? Number(openingBalance) || 0 : -(Number(openingBalance) || 0),
      totalOrdersCount: 0,
    });

    if (!res.success || !res.customer) {
      setSaveState('FAILED');
      setError(res.error || 'Failed to save customer to database.');
      return;
    }

    setSaveState(res.fromCloud ? 'SAVED' : 'OFFLINE_QUEUED');
    offlineStore.clearDraft(CUSTOMER_DRAFT_KEY);
    resetFields();
    onSuccess(res.customer);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#0F3D36]/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 font-sans">
      <div className="bg-white rounded-xl shadow-2xl border border-[#056958]/20 w-full max-w-2xl max-h-[92vh] flex flex-col animate-in fade-in zoom-in-95 duration-150">
        {/* Modal Header */}
        <div className="flex items-center justify-between p-4 border-b border-[#056958]/15 bg-[#F4F8F6] rounded-t-xl shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#7FE0C7]/30 flex items-center justify-center text-[#056958]">
              <Building2 className="w-4.5 h-4.5" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-[#0B1D17]">
                {customerToEdit ? `Edit Customer: ${customerToEdit.name}` : 'New Customer Master (TallyPrime Compatible)'}
              </h3>
              <p className="text-[11px] text-[#3E564F]">
                {draftRestored && !customerToEdit ? (
                  <span className="text-[#056958] font-semibold">
                    Unsaved draft restored ·{' '}
                    <button
                      type="button"
                      onClick={() => {
                        offlineStore.clearDraft(CUSTOMER_DRAFT_KEY);
                        resetFields();
                      }}
                      className="underline cursor-pointer"
                    >
                      Discard draft
                    </button>
                  </span>
                ) : (
                  'Complete general, address, bill-wise accounting, and tax details.'
                )}
              </p>
            </div>
          </div>
          <Button variant="icon" size="icon-sm" onClick={onClose} aria-label="Close modal">
            <X className="w-5 h-5" />
          </Button>
        </div>

        {/* Modal Form */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-5 text-xs">
          {error && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg flex items-start gap-2 animate-in fade-in">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="font-semibold leading-relaxed">{error}</div>
            </div>
          )}

          {/* SECTION A: GENERAL DETAILS */}
          <div className="space-y-3 bg-[#F4F8F6] p-3.5 rounded-xl border border-[#056958]/15">
            <div className="flex items-center gap-2 text-[#056958] font-bold border-b border-[#056958]/15 pb-1.5 text-xs">
              <Building2 className="w-4 h-4" />
              <span>A. General Details</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">
                  Customer / Ledger Name <span className="text-rose-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Sri Krishna Traders"
                  className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] focus:ring-1 focus:ring-[#056958] outline-none font-medium"
                />
              </div>

              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">Print Alias / Trade Name</label>
                <input
                  type="text"
                  value={alias}
                  onChange={(e) => setAlias(e.target.value)}
                  placeholder="e.g. Krishna Foods"
                  className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">Customer Type</label>
                <select
                  value={customerType}
                  onChange={(e) => setCustomerType(e.target.value as any)}
                  className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none"
                >
                  <option value="B2B">B2B Commercial Client</option>
                  <option value="B2C">B2C Retail Customer</option>
                  <option value="EXPORT">Overseas Export Client</option>
                </select>
              </div>

              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">Ledger Group (Tally)</label>
                <input
                  type="text"
                  readOnly
                  value={ledgerGroup}
                  className="w-full px-3 py-2 bg-[#DCEAE4] border border-[#CBDAD4] rounded-lg text-[#5B726B] font-bold"
                />
              </div>

              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">Contact Person Name</label>
                <input
                  type="text"
                  value={contactPerson}
                  onChange={(e) => setContactPerson(e.target.value)}
                  placeholder="e.g. Vijay Kumar"
                  className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">
                  Mobile Contact Phone <span className="text-rose-600">*</span>
                </label>
                <input
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91 98400 12345"
                  className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none font-mono"
                />
              </div>

              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">Work Email Address</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="billing@sktraders.in"
                  className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none"
                />
              </div>
            </div>
          </div>

          {/* SECTION B: ADDRESS DETAILS */}
          <div className="space-y-3 bg-[#F4F8F6] p-3.5 rounded-xl border border-[#056958]/15">
            <div className="flex items-center gap-2 text-[#056958] font-bold border-b border-[#CBDAD4] pb-1.5 text-xs">
              <MapPin className="w-4 h-4" />
              <span>B. Address Details</span>
            </div>

            <div>
              <label className="font-semibold text-[#0B1D17] block mb-1">Street Address</label>
              <textarea
                rows={2}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Shop / Building No, Commercial Complex, Street Address..."
                className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">State (GST Jurisdiction)</label>
                <select
                  value={state}
                  onChange={(e) => setState(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none"
                >
                  {STATE_OPTIONS.map((st) => (
                    <option key={st.code} value={st.name}>
                      {st.name} ({st.code})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">Country</label>
                <input
                  type="text"
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none font-medium"
                />
              </div>

              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">PIN Code (6 Digits)</label>
                <input
                  type="text"
                  maxLength={6}
                  value={pincode}
                  onChange={(e) => setPincode(e.target.value)}
                  placeholder="600001"
                  className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none font-mono"
                />
              </div>
            </div>
          </div>

          {/* SECTION C: ACCOUNTING & TAX DETAILS */}
          <div className="space-y-3 bg-[#F4F8F6] p-3.5 rounded-xl border border-[#056958]/15">
            <div className="flex items-center gap-2 text-[#056958] font-bold border-b border-[#CBDAD4] pb-1.5 text-xs">
              <Calculator className="w-4 h-4" />
              <span>C. Accounting &amp; Tax Registration Details</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">Opening Balance (INR)</label>
                <input
                  type="number"
                  value={openingBalance || ''}
                  onChange={(e) => setOpeningBalance(parseFloat(e.target.value) || 0)}
                  placeholder="0.00"
                  className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none font-mono font-bold text-sm"
                />
              </div>

              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">Balance Type (Dr/Cr)</label>
                <select
                  value={drCr}
                  onChange={(e) => setDrCr(e.target.value as any)}
                  className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none font-bold text-[#056958]"
                >
                  <option value="Dr">Dr (Debit — Client owes us money)</option>
                  <option value="Cr">Cr (Credit — Advance received)</option>
                </select>
              </div>

              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">GST Registration Type</label>
                <select
                  value={gstType}
                  onChange={(e) => setGstType(e.target.value as any)}
                  className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none font-medium"
                >
                  <option value="REGULAR">Regular GST Registered</option>
                  <option value="COMPOSITION">Composition Scheme</option>
                  <option value="UNREGISTERED">Unregistered / Consumer</option>
                </select>
              </div>
            </div>

            {gstType !== 'UNREGISTERED' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="font-semibold text-[#0B1D17] block mb-1">GSTIN (15 Alphanumeric Digits)</label>
                  <input
                    type="text"
                    maxLength={15}
                    value={gstin}
                    onChange={(e) => setGstin(e.target.value.toUpperCase())}
                    placeholder="33AABCU9603R1ZM"
                    className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none font-mono uppercase font-bold text-xs"
                  />
                </div>

                <div>
                  <label className="font-semibold text-[#0B1D17] block mb-1">PAN (10 Digits)</label>
                  <input
                    type="text"
                    maxLength={10}
                    value={pan}
                    onChange={(e) => setPan(e.target.value.toUpperCase())}
                    placeholder="AABCU9603R"
                    className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none font-mono uppercase font-bold text-xs"
                  />
                </div>
              </div>
            )}

            {/* Bill-wise Opening Details Section */}
            <div className="pt-2 border-t border-[#CBDAD4]">
              <div className="flex items-center justify-between mb-2">
                <span className="font-bold text-[#0B1D17] text-xs">Bill-wise Opening Balances (Optional)</span>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setShowBillWiseForm(!showBillWiseForm)}
                  leftIcon={<Plus className="w-3.5 h-3.5" />}
                >
                  {showBillWiseForm ? 'Close Bill Entry' : 'Add Bill Breakdown'}
                </Button>
              </div>

              {showBillWiseForm && (
                <div className="p-3 bg-white border border-[#CBDAD4] rounded-lg space-y-2 mb-2">
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                    <div>
                      <label className="block text-[10px] font-bold text-[#5B726B]">Bill Date</label>
                      <input
                        type="date"
                        value={newBillDate}
                        onChange={(e) => setNewBillDate(e.target.value)}
                        className="w-full px-2 py-1 text-xs border border-[#CBDAD4] rounded"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-[#5B726B]">Bill Name / Invoice #</label>
                      <input
                        type="text"
                        value={newBillName}
                        onChange={(e) => setNewBillName(e.target.value)}
                        placeholder="e.g. INV-2026-0042"
                        className="w-full px-2 py-1 text-xs border border-[#CBDAD4] rounded"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-[#5B726B]">Bill Amount (INR)</label>
                      <input
                        type="number"
                        value={newBillAmount || ''}
                        onChange={(e) => setNewBillAmount(parseFloat(e.target.value) || 0)}
                        placeholder="0.00"
                        className="w-full px-2 py-1 text-xs border border-[#CBDAD4] rounded font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-[#5B726B]">Dr/Cr</label>
                      <select
                        value={newBillDrCr}
                        onChange={(e) => setNewBillDrCr(e.target.value as any)}
                        className="w-full px-2 py-1 text-xs border border-[#CBDAD4] rounded font-bold"
                      >
                        <option value="Dr">Dr</option>
                        <option value="Cr">Cr</option>
                      </select>
                    </div>
                  </div>
                  <div className="flex justify-end pt-1">
                    <Button variant="primary" size="xs" onClick={handleAddBill}>
                      Add Bill
                    </Button>
                  </div>
                </div>
              )}

              {billDetails.length > 0 && (
                <div className="border border-[#CBDAD4] rounded-lg overflow-hidden max-h-32 overflow-y-auto">
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-[#DCEAE4] font-bold text-[#3E564F]">
                      <tr>
                        <th className="p-1.5">Date</th>
                        <th className="p-1.5">Bill Ref</th>
                        <th className="p-1.5 text-right">Amount</th>
                        <th className="p-1.5 text-center">Dr/Cr</th>
                        <th className="p-1.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#DCEAE4]">
                      {billDetails.map((b, idx) => (
                        <tr key={idx} className="bg-white">
                          <td className="p-1.5 font-mono">{b.date}</td>
                          <td className="p-1.5 font-semibold">{b.name}</td>
                          <td className="p-1.5 text-right font-mono font-bold">₹{b.amount.toFixed(2)}</td>
                          <td className="p-1.5 text-center font-bold text-[#056958]">{b.drCr}</td>
                          <td className="p-1.5 text-right">
                            <Button
                              variant="icon"
                              size="icon-sm"
                              onClick={() => handleRemoveBill(idx)}
                              className="text-rose-600 hover:text-rose-800"
                              aria-label="Remove bill row"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* SECTION D: ADDITIONAL DETAILS */}
          <div className="space-y-3 bg-[#F4F8F6] p-3.5 rounded-xl border border-[#056958]/15">
            <div className="flex items-center gap-2 text-[#056958] font-bold border-b border-[#CBDAD4] pb-1.5 text-xs">
              <FileText className="w-4 h-4" />
              <span>D. Additional Terms &amp; Notes</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">Credit Limit (INR)</label>
                <input
                  type="number"
                  value={creditLimit}
                  onChange={(e) => setCreditLimit(parseFloat(e.target.value) || 0)}
                  className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none font-mono"
                />
              </div>

              <div>
                <label className="font-semibold text-[#0B1D17] block mb-1">Credit Days / Period</label>
                <input
                  type="number"
                  value={creditDays}
                  onChange={(e) => setCreditDays(parseInt(e.target.value, 10) || 0)}
                  placeholder="e.g. 30"
                  className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none font-mono"
                />
              </div>
            </div>

            <div>
              <label className="font-semibold text-[#0B1D17] block mb-1">Customer Internal Notes</label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Special billing terms, preferred delivery hours, or notes..."
                className="w-full px-3 py-2 bg-white border border-[#CBDAD4] rounded-lg focus:border-[#056958] outline-none"
              />
            </div>
          </div>

          {/* Modal Footer Buttons */}
          <div className="flex items-center justify-between gap-2.5 pt-3 border-t border-[#CBDAD4] shrink-0">
            <SaveStatusIndicator variant="inline" state={saveState} error={error} />
            <div className="flex items-center justify-end gap-2.5 ml-auto">
              <Button variant="secondary" size="md" disabled={saveState === 'SAVING'} onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="md"
                isLoading={saveState === 'SAVING'}
                loadingText="Saving..."
                leftIcon={<CheckCircle2 className="w-4 h-4" />}
              >
                Save Customer Master
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
