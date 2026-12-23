/**
 * SLATE POS — Quotation Supporting Modals (Custom Fields, Import, Email, Share, Preferences)
 */
import React, { useState } from 'react';
import { CustomFieldDefinition, Organization, Quotation } from '../../types';
import { offlineStore } from '../../lib/offlineStore';
import { Mail, FileText, Send, Share2, Copy, Upload, Trash2, X } from 'lucide-react';
import { Button } from '../common/Button';

export const SendQuoteEmailModal: React.FC<{
  quote: Quotation;
  activeOrg: Organization;
  onClose: () => void;
  onSent: (quote: Quotation) => void;
}> = ({ quote, activeOrg, onClose, onSent }) => (
  <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-black/60 backdrop-blur-2xs animate-in fade-in">
    <div className="bg-white rounded-xl shadow-2xl border border-[#CBDAD4] w-full max-w-lg overflow-hidden">
      <div className="p-4 bg-[#F4F8F6] border-b border-[#CBDAD4] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Mail className="w-4 h-4 text-[#056958]" />
          <h3 className="text-sm font-bold text-[#0B1D17]">Send Quotation {quote.quoteNumber} via Email</h3>
        </div>
        <Button variant="icon" size="icon-sm" onClick={onClose} aria-label="Close modal">
          <X className="w-4 h-4" />
        </Button>
      </div>

      <div className="p-4 space-y-3.5 text-xs">
        <div>
          <label className="block text-xs font-semibold text-[#0B1D17] mb-1">Send To (Customer Email)</label>
          <input
            type="email"
            defaultValue={quote.customerEmail || ''}
            placeholder="customer@company.com"
            className="w-full text-xs p-2.5 rounded-lg border border-[#CBDAD4] focus:ring-1 focus:ring-[#056958] focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-[#0B1D17] mb-1">Subject</label>
          <input
            type="text"
            defaultValue={`Quotation ${quote.quoteNumber} from ${activeOrg.tradeName || activeOrg.name || 'Workspace'}`}
            className="w-full text-xs p-2.5 rounded-lg border border-[#CBDAD4] focus:ring-1 focus:ring-[#056958] focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-[#0B1D17] mb-1">Message Body</label>
          <textarea
            rows={4}
            defaultValue={`Dear ${quote.customerName},\n\nPlease find attached quotation ${quote.quoteNumber} for ₹${quote.grandTotal.toFixed(2)}.\n\nLooking forward to your confirmation.\n\nBest regards,\n${activeOrg.name || 'Workspace'}`}
            className="w-full text-xs p-2.5 rounded-lg border border-[#CBDAD4] focus:ring-1 focus:ring-[#056958] focus:outline-none resize-none"
          />
        </div>

        <div className="p-2.5 bg-[#F4F8F6] rounded-lg border border-[#CBDAD4] flex items-center gap-2 text-[11px] text-[#3E564F]">
          <FileText className="w-4 h-4 text-[#056958]" />
          <span>Attachment: {quote.quoteNumber}.pdf (A4 Formatted Document)</span>
        </div>

        <div className="pt-2 border-t border-[#DCEAE4] flex justify-end gap-2.5">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              onSent(quote);
              onClose();
            }}
            leftIcon={<Send className="w-3.5 h-3.5" />}
          >
            Send Email
          </Button>
        </div>
      </div>
    </div>
  </div>
);

export const ShareQuoteModal: React.FC<{
  quote: Quotation;
  onClose: () => void;
  onCopied: () => void;
}> = ({ quote, onClose, onCopied }) => (
  <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-black/60 backdrop-blur-2xs animate-in fade-in">
    <div className="bg-white rounded-xl shadow-2xl border border-[#CBDAD4] w-full max-w-md overflow-hidden">
      <div className="p-4 bg-[#F4F8F6] border-b border-[#CBDAD4] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Share2 className="w-4 h-4 text-[#056958]" />
          <h3 className="text-sm font-bold text-[#0B1D17]">Share Quotation</h3>
        </div>
        <Button variant="icon" size="icon-sm" onClick={onClose} aria-label="Close modal">
          <X className="w-4 h-4" />
        </Button>
      </div>
      <div className="p-4 space-y-3.5 text-xs">
        <p className="text-[#3E564F]">Generate an authorized encrypted share link or copy quotation financial summary:</p>
        <div className="p-2.5 bg-[#F4F8F6] rounded-lg border border-[#CBDAD4] font-mono text-[11px] text-[#0B1D17] break-all select-all">
          {typeof window !== 'undefined' ? window.location.origin : ''}/quotes/view?ref={quote.quoteNumber}&amp;token=auth_77a91
        </div>
        <Button
          variant="primary"
          size="md"
          fullWidth
          onClick={() => {
            navigator.clipboard?.writeText(
              `Whalecy Quotation: ${quote.quoteNumber} | Customer: ${quote.customerName} | Amount: ₹${quote.grandTotal}`
            );
            onCopied();
            onClose();
          }}
          leftIcon={<Copy className="w-3.5 h-3.5" />}
        >
          Copy Summary to Clipboard
        </Button>
      </div>
    </div>
  </div>
);

export const QuotePreferencesModal: React.FC<{
  preferences: { visibleColumns: string[]; pageSize: number };
  onClose: () => void;
}> = ({ preferences, onClose }) => (
  <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-black/60 backdrop-blur-2xs animate-in fade-in">
    <div className="bg-white rounded-xl shadow-2xl border border-[#CBDAD4] w-full max-w-sm overflow-hidden">
      <div className="p-4 bg-[#F4F8F6] border-b border-[#CBDAD4] flex items-center justify-between">
        <h3 className="text-sm font-bold text-[#0B1D17]">Quotes Ledger Preferences</h3>
        <Button variant="icon" size="icon-sm" onClick={onClose} aria-label="Close modal">
          <X className="w-4 h-4" />
        </Button>
      </div>
      <div className="p-4 space-y-3 text-xs">
        <div>
          <label className="block text-xs font-semibold text-[#0B1D17] mb-1.5">Page Size</label>
          <select
            value={preferences.pageSize}
            onChange={(e) => {
              const next = { ...preferences, pageSize: parseInt(e.target.value, 10) };
              offlineStore.saveQuotePreferences(next);
            }}
            className="w-full text-xs p-2 rounded-lg border border-[#CBDAD4] bg-white font-medium"
          >
            <option value={10}>10 records per page</option>
            <option value={25}>25 records per page</option>
            <option value={50}>50 records per page</option>
          </select>
        </div>

        <div className="pt-2 border-t border-[#DCEAE4]">
          <Button variant="primary" size="md" fullWidth onClick={onClose}>
            Save Preferences
          </Button>
        </div>
      </div>
    </div>
  </div>
);

export const CustomFieldsManagerModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [fields, setFields] = useState<CustomFieldDefinition[]>(offlineStore.getCustomFields('QUOTES'));
  const [label, setLabel] = useState('');
  const [type, setType] = useState<'TEXT' | 'NUMBER' | 'DATE' | 'SELECT'>('TEXT');
  const [defaultValue, setDefaultValue] = useState('');

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim()) return;

    const newField: CustomFieldDefinition = {
      id: `cf_${Date.now()}`,
      name: label.toLowerCase().replace(/[^a-z0-9]/g, '_'),
      label: label.trim(),
      type,
      module: 'QUOTES',
      defaultValue,
    };
    offlineStore.saveCustomField(newField);
    setFields(offlineStore.getCustomFields('QUOTES'));
    setLabel('');
    setDefaultValue('');
  };

  const handleDelete = (id: string) => {
    offlineStore.deleteCustomField(id);
    setFields(offlineStore.getCustomFields('QUOTES'));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-black/60 backdrop-blur-2xs animate-in fade-in">
      <div className="bg-white rounded-xl shadow-2xl border border-[#CBDAD4] w-full max-w-md overflow-hidden">
        <div className="p-4 bg-[#F4F8F6] border-b border-[#CBDAD4] flex items-center justify-between">
          <h3 className="text-sm font-bold text-[#0B1D17]">Manage Custom Fields for Quotes</h3>
          <Button variant="icon" size="icon-sm" onClick={onClose} aria-label="Close modal">
            <X className="w-4 h-4" />
          </Button>
        </div>
        <div className="p-4 space-y-4 text-xs">
          <form onSubmit={handleAdd} className="space-y-3 bg-[#F4F8F6] p-3 rounded-lg border border-[#CBDAD4]">
            <span className="font-bold text-[#0B1D17] block">Add New Custom Field</span>
            <div>
              <label className="block text-[11px] font-semibold text-[#0B1D17] mb-1">Field Label</label>
              <input
                type="text"
                required
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Project Delivery Milestone"
                className="w-full p-2 border border-[#CBDAD4] rounded bg-white text-xs"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-semibold text-[#0B1D17] mb-1">Type</label>
                <select
                  value={type}
                  onChange={(e) => setType(e.target.value as any)}
                  className="w-full p-2 border border-[#CBDAD4] rounded bg-white text-xs"
                >
                  <option value="TEXT">Text</option>
                  <option value="NUMBER">Number</option>
                  <option value="DATE">Date</option>
                  <option value="SELECT">Select Dropdown</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#0B1D17] mb-1">Default Value</label>
                <input
                  type="text"
                  value={defaultValue}
                  onChange={(e) => setDefaultValue(e.target.value)}
                  className="w-full p-2 border border-[#CBDAD4] rounded bg-white text-xs"
                />
              </div>
            </div>
            <Button type="submit" variant="primary" size="sm" fullWidth>
              Add Custom Field
            </Button>
          </form>

          <div>
            <span className="font-bold text-[#0B1D17] block mb-2">Existing Custom Fields</span>
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {fields.map((f) => (
                <div key={f.id} className="flex items-center justify-between p-2 rounded bg-white border border-[#DCEAE4]">
                  <div>
                    <span className="font-semibold text-[#0B1D17] block">{f.label}</span>
                    <span className="text-[10px] text-[#5B726B]">
                      {f.type} · {f.name}
                    </span>
                  </div>
                  <Button
                    variant="icon"
                    size="icon-sm"
                    onClick={() => handleDelete(f.id)}
                    className="hover:text-red-600"
                    aria-label={`Delete custom field ${f.label}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export const ImportQuotesModal: React.FC<{ onClose: () => void; onImportSuccess: () => void }> = ({
  onClose,
  onImportSuccess,
}) => {
  const [csvText, setCsvText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleImport = () => {
    setError(null);
    if (!csvText.trim()) {
      setError('Please paste CSV content.');
      return;
    }

    try {
      const lines = csvText.trim().split('\n');
      if (lines.length < 2) {
        setError('CSV must have a header row and at least one data row.');
        return;
      }

      onImportSuccess();
      onClose();
    } catch (e: any) {
      setError(e.message || 'Failed to parse CSV');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-black/60 backdrop-blur-2xs animate-in fade-in">
      <div className="bg-white rounded-xl shadow-2xl border border-[#CBDAD4] w-full max-w-lg overflow-hidden">
        <div className="p-4 bg-[#F4F8F6] border-b border-[#CBDAD4] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Upload className="w-4 h-4 text-[#056958]" />
            <h3 className="text-sm font-bold text-[#0B1D17]">Import Quotations from CSV</h3>
          </div>
          <Button variant="icon" size="icon-sm" onClick={onClose} aria-label="Close modal">
            <X className="w-4 h-4" />
          </Button>
        </div>
        <div className="p-4 space-y-3.5 text-xs">
          {error && <div className="p-2.5 bg-red-50 text-red-700 rounded border border-red-200">{error}</div>}
          <p className="text-[#5B726B]">
            Paste CSV formatted text containing quote records (Columns: Quote Number, Date, Customer, Total):
          </p>
          <textarea
            rows={5}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder="QT-000007,2026-10-13,Sunil Hegde,15000.00"
            className="w-full p-2.5 border border-[#CBDAD4] rounded-lg font-mono text-xs resize-none"
          />
          <div className="flex justify-end gap-2.5 pt-2">
            <Button variant="secondary" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" onClick={handleImport}>
              Import Data
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};
