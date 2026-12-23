/**
 * SLATE POS — Hardware & Thermal Printer Settings
 * Configurable 58mm / 80mm thermal receipt printing, cash drawer kick, and legal headers
 * Styled with SLATE POS Theme (#056958 / #7FE0C7 / #FFFFFF)
 */

import React, { useState } from 'react';
import { HardwarePrinterConfig } from '../../types';
import { offlineStore } from '../../lib/offlineStore';
import { THEME } from '../../lib/theme';
import { Printer, Save, CheckCircle, Sliders, Receipt } from 'lucide-react';
import { Button } from '../common/Button';

export const HardwareSettings: React.FC = () => {
  const initialConfig = offlineStore.getPrinterConfig();
  const [config, setConfig] = useState<HardwarePrinterConfig>(initialConfig);
  const [savedSuccess, setSavedSuccess] = useState(false);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    offlineStore.updatePrinterConfig(config);
    setSavedSuccess(true);
    setTimeout(() => setSavedSuccess(false), 2500);
  };

  const handlePrintTest = () => {
    window.print();
  };

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-lg border border-[#CBDAD4] shadow-2xs">
        <div>
          <h1 className="text-xl font-bold text-[#0B1D17] flex items-center gap-2">
            <span>Hardware &amp; POS Thermal Printer</span>
          </h1>
          <p className="text-xs text-[#5B726B] mt-0.5">
            Configure ESC/POS thermal printers, receipt dimensions, store headers, and cash drawer triggers.
          </p>
        </div>

        <Button variant="secondary" size="sm" onClick={handlePrintTest} leftIcon={<Printer className="w-3.5 h-3.5" />}>
          Print Test Slip
        </Button>
      </div>

      <form onSubmit={handleSave} className="bg-white p-6 rounded-lg border border-[#CBDAD4] shadow-2xs space-y-5 text-xs">
        {/* Paper Size Option */}
        <div>
          <label className="font-bold text-[#0B1D17] block mb-2">Thermal Paper Width Format</label>
          <div className="grid grid-cols-3 gap-3">
            {[
              { id: 'THERMAL_80MM', label: '80 mm (Standard POS Roll)', desc: 'Best for supermarkets & electronics' },
              { id: 'THERMAL_58MM', label: '58 mm (Compact Roll)', desc: 'Ideal for small cafes & kiosk counters' },
              { id: 'STANDARD_A4', label: 'A4 Tax Invoice Sheet', desc: 'Full-page B2B tax invoice delivery' },
            ].map((opt) => (
              <label
                key={opt.id}
                className={`p-3.5 rounded-lg border cursor-pointer transition-all flex flex-col justify-between ${
                  config.printerType === opt.id
                    ? 'border-[#056958] bg-[#7FE0C7]/20 ring-1 ring-[#056958]'
                    : 'border-[#CBDAD4] hover:border-[#7FE0C7]'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="font-bold text-[#0B1D17]">{opt.label}</span>
                  <input
                    type="radio"
                    name="printerType"
                    checked={config.printerType === opt.id}
                    onChange={() => setConfig({ ...config, printerType: opt.id as any })}
                    className="text-[#056958] accent-[#056958]"
                  />
                </div>
                <span className="text-[11px] text-[#5B726B]">{opt.desc}</span>
              </label>
            ))}
          </div>
        </div>

        {/* Store Header Details */}
        <div className="pt-3 border-t border-[#DCEAE4] space-y-3.5">
          <h2 className="font-bold text-[#0B1D17]">Receipt Header &amp; Compliance Details</h2>

          <div>
            <label className="font-semibold text-[#0B1D17] block mb-1">Store / Business Header Title</label>
            <input
              type="text"
              required
              value={config.storeHeader}
              onChange={(e) => setConfig({ ...config, storeHeader: e.target.value })}
              className="w-full px-3 py-1.5 border border-[#CBDAD4] rounded focus:border-[#056958] outline-none font-bold"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="font-semibold text-[#0B1D17] block mb-1">Address Line</label>
              <input
                type="text"
                value={config.addressLine}
                onChange={(e) => setConfig({ ...config, addressLine: e.target.value })}
                className="w-full px-3 py-1.5 border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
              />
            </div>
            <div>
              <label className="font-semibold text-[#0B1D17] block mb-1">Phone Line</label>
              <input
                type="text"
                value={config.phoneLine}
                onChange={(e) => setConfig({ ...config, phoneLine: e.target.value })}
                className="w-full px-3 py-1.5 border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="font-semibold text-[#0B1D17] block mb-1">GSTIN Display Line</label>
              <input
                type="text"
                value={config.gstinLine}
                onChange={(e) => setConfig({ ...config, gstinLine: e.target.value })}
                className="w-full px-3 py-1.5 tabular-nums border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
              />
            </div>
            <div>
              <label className="font-semibold text-[#0B1D17] block mb-1">FSSAI License Display Line (Food/Beverages)</label>
              <input
                type="text"
                value={config.fssaiLine || ''}
                onChange={(e) => setConfig({ ...config, fssaiLine: e.target.value })}
                className="w-full px-3 py-1.5 tabular-nums border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
              />
            </div>
          </div>

          <div>
            <label className="font-semibold text-[#0B1D17] block mb-1">Footer Greeting / Terms</label>
            <input
              type="text"
              value={config.footerGreeting}
              onChange={(e) => setConfig({ ...config, footerGreeting: e.target.value })}
              className="w-full px-3 py-1.5 border border-[#CBDAD4] rounded focus:border-[#056958] outline-none italic"
            />
          </div>
        </div>

        {/* Hardware Control Flags */}
        <div className="pt-3 border-t border-[#DCEAE4] space-y-2.5">
          <h2 className="font-bold text-[#0B1D17]">Hardware &amp; ESC/POS Peripherals</h2>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="kickDrawer"
              checked={config.kickCashDrawer}
              onChange={(e) => setConfig({ ...config, kickCashDrawer: e.target.checked })}
              className="rounded text-[#056958] accent-[#056958]"
            />
            <label htmlFor="kickDrawer" className="text-[#0B1D17]">
              Trigger RJ11 Cash Drawer Kick pulse on Cash sales
            </label>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="cutPaper"
              checked={config.autoCutPaper}
              onChange={(e) => setConfig({ ...config, autoCutPaper: e.target.checked })}
              className="rounded text-[#056958] accent-[#056958]"
            />
            <label htmlFor="cutPaper" className="text-[#0B1D17]">
              Send Auto-Cut Paper command after receipt print
            </label>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="showHsn"
              checked={config.showHsnSummary}
              onChange={(e) => setConfig({ ...config, showHsnSummary: e.target.checked })}
              className="rounded text-[#056958] accent-[#056958]"
            />
            <label htmlFor="showHsn" className="text-[#0B1D17]">
              Print HSN breakdown and CGST/SGST tax slabs on receipt
            </label>
          </div>
        </div>

        <div className="flex items-center justify-end gap-3 pt-4 border-t border-[#DCEAE4]">
          {savedSuccess && (
            <span className="text-xs text-[#056958] flex items-center gap-1 font-bold">
              <CheckCircle className="w-4 h-4" /> Configuration saved!
            </span>
          )}
          <Button type="submit" variant="primary" size="md" leftIcon={<Save className="w-4 h-4" />}>
            Save Printer Configuration
          </Button>
        </div>
      </form>
    </div>
  );
};
