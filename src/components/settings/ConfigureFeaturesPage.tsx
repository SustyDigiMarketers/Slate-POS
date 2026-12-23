/**
 * Whalecy — Configure Features Page
 *
 * Matches Reference Image 1 layout and interaction:
 * - Dedicated module configuration sheet (not general Settings overview)
 * - Soft informational banner stating core modules included by default in Whalecy
 * - Feature checkboxes: Quotes, Retainer Invoices, Timesheet, Price List,
 *   Sales Orders, Delivery Challans, Purchase Orders, and Inventory enable toggle
 * - Required Inventory Start Date field when Inventory is enabled
 * - Real organization-level database persistence with Save / Cancel & feedback
 */

import React, { useEffect, useState } from 'react';
import { Info, CheckCircle2, AlertCircle, Loader2, Check } from 'lucide-react';
import { offlineStore } from '../../lib/offlineStore';
import { createDefaultFeatureConfig, validateFeatureConfig } from '../../lib/featureConfig';
import type { OrganizationFeatureConfig } from '../../types';

interface ConfigureFeaturesPageProps {
  onCancel?: () => void;
  onSaved?: (config: OrganizationFeatureConfig) => void;
}

interface FeatureRowDef {
  key: keyof Pick<
    OrganizationFeatureConfig,
    | 'quotesEnabled'
    | 'retainerInvoicesEnabled'
    | 'timesheetEnabled'
    | 'priceListEnabled'
    | 'salesOrdersEnabled'
    | 'deliveryChallansEnabled'
    | 'purchaseOrdersEnabled'
  >;
  label: string;
  description: string;
}

const FEATURE_ROWS: readonly FeatureRowDef[] = [
  {
    key: 'quotesEnabled',
    label: 'Quotes',
    description: 'Send new proposals and get them approved from your customer.',
  },
  {
    key: 'retainerInvoicesEnabled',
    label: 'Retainer Invoices',
    description: 'Collect advance payments or retainers from your customers.',
  },
  {
    key: 'timesheetEnabled',
    label: 'Timesheet',
    description: 'Track time for projects and bill them to your customers.',
  },
  {
    key: 'priceListEnabled',
    label: 'Price List',
    description: 'Customize price lists for your customers, for the items you sell.',
  },
  {
    key: 'salesOrdersEnabled',
    label: 'Sales Orders',
    description: "Confirm your customer's order and ship goods soon.",
  },
  {
    key: 'deliveryChallansEnabled',
    label: 'Delivery Challans',
    description: 'Manage transfer of goods effectively.',
  },
  {
    key: 'purchaseOrdersEnabled',
    label: 'Purchase Orders',
    description: 'Create and send orders to purchase goods.',
  },
];

export const ConfigureFeaturesPage: React.FC<ConfigureFeaturesPageProps> = ({
  onCancel,
  onSaved,
}) => {
  const [savedSnapshot, setSavedSnapshot] = useState<OrganizationFeatureConfig>(() =>
    offlineStore.getFeatureConfig()
  );
  const [draft, setDraft] = useState<OrganizationFeatureConfig>(() =>
    offlineStore.getFeatureConfig()
  );
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [showStartDateTip, setShowStartDateTip] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setIsLoading(true);
      try {
        const loaded = await offlineStore.loadFeatureConfigAsync(true);
        if (active) {
          const normalized = loaded || createDefaultFeatureConfig(offlineStore.getOrganization().id);
          setSavedSnapshot(normalized);
          setDraft(normalized);
        }
      } finally {
        if (active) setIsLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, []);

  const toggleFeature = (key: FeatureRowDef['key']) => {
    setFeedback(null);
    setDraft((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleToggleInventory = () => {
    setFeedback(null);
    setDraft((prev) => {
      const nextEnabled = !prev.inventoryEnabled;
      return {
        ...prev,
        inventoryEnabled: nextEnabled,
        inventoryStartDate: nextEnabled
          ? prev.inventoryStartDate || new Date().toISOString().slice(0, 10)
          : prev.inventoryStartDate,
      };
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const validation = validateFeatureConfig(draft);
    if (!validation.valid) {
      setFeedback({ type: 'error', message: validation.error || 'Please check your inputs.' });
      return;
    }

    setIsSaving(true);
    try {
      const res = await offlineStore.saveFeatureConfigAsync(draft);
      if (!res.success || !res.config) {
        setFeedback({
          type: 'error',
          message: res.error || 'Failed to save feature configuration. Please retry.',
        });
        return;
      }
      setSavedSnapshot(res.config);
      setDraft(res.config);
      setFeedback({
        type: 'success',
        message: 'Feature configuration saved successfully.',
      });
      if (onSaved) onSaved(res.config);
    } finally {
      setIsSaving(false);
    }
  };

  const handleCancel = () => {
    setDraft(savedSnapshot);
    setFeedback(null);
    if (onCancel) onCancel();
  };

  return (
    <div className="bg-white rounded-xl border border-[#DCEAE4] shadow-2xs overflow-hidden max-w-5xl mx-auto">
      {/* Header matching Reference Image 1 */}
      <div className="px-6 sm:px-8 pt-6 pb-5 border-b border-[#E5ECE9]">
        <h1 className="text-[22px] font-semibold text-[#111827] tracking-tight">
          Configure Features
        </h1>
        <p className="text-[13px] text-[#4B5563] mt-1">
          Enable the modules required for your business
        </p>
      </div>

      <form onSubmit={handleSave} className="px-6 sm:px-8 py-6 space-y-6">
        {/* Informational Blue Banner matching Reference Image 1 (Whalecy copy) */}
        <div className="flex items-start gap-2.5 bg-[#EFF6FF] border border-[#DBEAFE] rounded-lg px-4 py-3 text-[13px] text-[#1E3A5F] max-w-3xl">
          <Info className="w-4 h-4 text-[#2563EB] shrink-0 mt-0.5" aria-hidden="true" />
          <p className="leading-relaxed">
            Invoices, Credit Notes, Expenses, Bills, Recurring Invoices and more are available by default in{' '}
            <span className="font-semibold">Whalecy</span>.
          </p>
        </div>

        {isLoading ? (
          <div className="py-12 flex items-center gap-2 text-sm text-[#4B5563]">
            <Loader2 className="w-4 h-4 animate-spin text-[#056958]" />
            <span>Loading organization feature configuration...</span>
          </div>
        ) : (
          <div className="space-y-5 max-w-3xl">
            {/* Feature Checkboxes */}
            {FEATURE_ROWS.map((row) => {
              const checked = Boolean(draft[row.key]);
              const inputId = `feat_${row.key}`;
              return (
                <label
                  key={row.key}
                  htmlFor={inputId}
                  className="flex items-start gap-3 cursor-pointer group select-none"
                >
                  <span className="relative flex items-center justify-center mt-0.5 shrink-0">
                    <input
                      id={inputId}
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleFeature(row.key)}
                      className="sr-only"
                    />
                    <span
                      className={`w-[18px] h-[18px] rounded-[4px] border flex items-center justify-center transition-colors ${
                        checked
                          ? 'bg-[#2563EB] border-[#2563EB] text-white'
                          : 'bg-white border-[#CBD5E1] group-hover:border-[#056958]'
                      }`}
                    >
                      {checked && <Check className="w-3 h-3 stroke-[3]" />}
                    </span>
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[14px] font-medium text-[#111827] leading-snug">
                      {row.label}
                    </span>
                    <span className="block text-[13px] text-[#6B7280] mt-0.5 leading-snug">
                      {row.description}
                    </span>
                  </span>
                </label>
              );
            })}

            {/* Inventory Enable Checkbox */}
            <div className="pt-1 space-y-4">
              <label
                htmlFor="feat_inventoryEnabled"
                className="flex items-start gap-3 cursor-pointer group select-none"
              >
                <span className="relative flex items-center justify-center mt-0.5 shrink-0">
                  <input
                    id="feat_inventoryEnabled"
                    type="checkbox"
                    checked={draft.inventoryEnabled}
                    onChange={handleToggleInventory}
                    className="sr-only"
                  />
                  <span
                    className={`w-[18px] h-[18px] rounded-[4px] border flex items-center justify-center transition-colors ${
                      draft.inventoryEnabled
                        ? 'bg-[#2563EB] border-[#2563EB] text-white'
                        : 'bg-white border-[#CBD5E1] group-hover:border-[#056958]'
                    }`}
                  >
                    {draft.inventoryEnabled && <Check className="w-3 h-3 stroke-[3]" />}
                  </span>
                </span>
                <span className="min-w-0">
                  <span className="block text-[14px] font-medium text-[#111827] leading-snug">
                    I would like to enable Inventory.
                  </span>
                  <span className="block text-[13px] text-[#6B7280] mt-0.5 leading-snug">
                    Manage your stock levels effectively.
                  </span>
                </span>
              </label>

              {/* Required Inventory Start Date field */}
              {draft.inventoryEnabled && (
                <div className="pl-0.5 max-w-sm space-y-1.5">
                  <div className="flex items-center gap-1.5 relative">
                    <label
                      htmlFor="inventory_start_date"
                      className="text-[13px] font-medium text-[#DC2626]"
                    >
                      Inventory Start Date*
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowStartDateTip((v) => !v)}
                      onBlur={() => setShowStartDateTip(false)}
                      aria-label="Inventory Start Date info"
                      className="text-[#6B7280] hover:text-[#111827] cursor-pointer"
                    >
                      <Info className="w-3.5 h-3.5" />
                    </button>
                    {showStartDateTip && (
                      <div className="absolute left-0 top-full mt-1 z-20 w-72 p-2.5 bg-[#0B1D17] text-white text-[11px] rounded-lg shadow-lg">
                        Transactions on or after this date are tracked for opening stock, purchases, and sales inventory valuation.
                      </div>
                    )}
                  </div>
                  <input
                    id="inventory_start_date"
                    type="date"
                    required={draft.inventoryEnabled}
                    value={draft.inventoryStartDate || ''}
                    onChange={(e) => {
                      setFeedback(null);
                      setDraft((prev) => ({ ...prev, inventoryStartDate: e.target.value }));
                    }}
                    className="w-full h-10 px-3 rounded-md border border-[#CBD5E1] text-[13px] text-[#111827] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/30 focus:border-[#2563EB] bg-white"
                  />
                </div>
              )}
            </div>

            <p className="text-[13px] text-[#374151] pt-2">
              <span className="font-semibold">Note:</span> You can change these details later in Settings, if needed.
            </p>
          </div>
        )}

        {feedback && (
          <div
            role={feedback.type === 'error' ? 'alert' : 'status'}
            className={`max-w-3xl flex items-center gap-2 px-3.5 py-2.5 rounded-lg border text-[13px] ${
              feedback.type === 'success'
                ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]'
                : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
        )}

        {/* Save & Cancel Actions */}
        <div className="pt-5 border-t border-[#E5ECE9] flex items-center gap-3">
          <button
            type="submit"
            disabled={isLoading || isSaving}
            className="inline-flex items-center justify-center gap-1.5 px-5 py-2 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white text-[13px] font-medium transition-colors cursor-pointer"
          >
            {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{isSaving ? 'Saving...' : 'Save'}</span>
          </button>
          <button
            type="button"
            disabled={isSaving}
            onClick={handleCancel}
            className="inline-flex items-center justify-center px-5 py-2 rounded-md bg-[#F3F4F6] hover:bg-[#E5E7EB] border border-[#D1D5DB] text-[#111827] text-[13px] font-medium transition-colors cursor-pointer"
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
};
