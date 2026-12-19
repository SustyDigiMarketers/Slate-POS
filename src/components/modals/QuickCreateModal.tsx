/**
 * SLATE POS — Quick Create Modal
 * Fast shortcuts for Finance, Accounting, Invoicing & Procurement
 * Styled with SLATE POS Theme (#056958 / #7FE0C7 / #FFFFFF)
 */

import React from 'react';
import {
  ShoppingCart,
  Package,
  Users,
  Wallet,
  X,
  FileSpreadsheet,
  Building2,
  BookOpen,
  FileMinus2,
  ShoppingBag,
} from 'lucide-react';
import { ActiveView } from '../layout/Sidebar';
import { offlineStore } from '../../lib/offlineStore';
import { canAccessView } from '../../lib/roleNavigation';
import { hasPermission, GranularPermission } from '../../lib/permissions';
import { Button } from '../common/Button';

interface QuickCreateModalProps {
  onClose: () => void;
  onNavigate: (view: ActiveView) => void;
}

export const QuickCreateModal: React.FC<QuickCreateModalProps> = ({
  onClose,
  onNavigate,
}) => {
  const activeUser = offlineStore.getActiveUser();
  const allActions: Array<{
    label: string;
    desc: string;
    icon: React.ReactNode;
    view: ActiveView;
    permission: GranularPermission;
  }> = [
    {
      label: 'New POS Invoice (F2)',
      desc: 'Open checkout billing terminal with auto GL posting',
      icon: <ShoppingCart className="w-5 h-5 text-[#056958]" />,
      view: 'POS',
      permission: 'POS_CHECKOUT',
    },
    {
      label: 'New Journal Voucher',
      desc: 'Record balanced double-entry manual journal voucher',
      icon: <BookOpen className="w-5 h-5 text-[#056958]" />,
      view: 'JOURNAL',
      permission: 'JOURNAL_MANAGE',
    },
    {
      label: 'New Purchase Bill / PO',
      desc: 'Create purchase order, GRN, or supplier bill (AP)',
      icon: <ShoppingBag className="w-5 h-5 text-[#056958]" />,
      view: 'PURCHASES',
      permission: 'SUPPLIER_BILLS_MANAGE',
    },
    {
      label: 'Issue Credit Note',
      desc: 'Record GST sales return, restocking, or customer refund',
      icon: <FileMinus2 className="w-5 h-5 text-[#056958]" />,
      view: 'CREDIT_NOTES',
      permission: 'CREDIT_NOTES_MANAGE',
    },
    {
      label: 'Create Quotation',
      desc: 'Draft price quote or estimate and convert to invoice',
      icon: <FileSpreadsheet className="w-5 h-5 text-[#056958]" />,
      view: 'QUOTES',
      permission: 'QUOTES_CREATE',
    },
    {
      label: 'Record Expense',
      desc: 'Log operating expense with GST ITC and GL posting',
      icon: <Wallet className="w-5 h-5 text-[#D97706]" />,
      view: 'EXPENSES',
      permission: 'EXPENSES_MANAGE',
    },
    {
      label: 'Register Customer (AR)',
      desc: 'Add customer accounting master with GSTIN and credit limit',
      icon: <Users className="w-5 h-5 text-[#056958]" />,
      view: 'CUSTOMERS',
      permission: 'CUSTOMERS_CREATE',
    },
    {
      label: 'Register Supplier (AP)',
      desc: 'Add vendor master with GSTIN and payable terms',
      icon: <Building2 className="w-5 h-5 text-[#056958]" />,
      view: 'SUPPLIERS',
      permission: 'SUPPLIERS_MANAGE',
    },
    {
      label: 'Add Product / SKU',
      desc: 'Catalogue item with HSN code, GST slab, and valuation',
      icon: <Package className="w-5 h-5 text-[#056958]" />,
      view: 'PRODUCTS',
      permission: 'PRODUCTS_CREATE',
    },
  ];

  const actions = allActions.filter(
    (act) => canAccessView(activeUser.role, act.view) && hasPermission(activeUser, act.permission)
  );

  return (
    <div className="fixed inset-0 bg-[#0F3D36]/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-lg shadow-xl border border-[#CBDAD4] w-full max-w-md p-5 space-y-4 max-h-[88vh] flex flex-col">
        <div className="flex items-center justify-between pb-2 border-b border-[#CBDAD4] shrink-0">
          <h3 className="text-sm font-bold text-[#0B1D17]">Quick Create Action</h3>
          <Button variant="icon" size="icon-sm" onClick={onClose} aria-label="Close modal">
            <X className="w-4 h-4" />
          </Button>
        </div>

        <div className="space-y-2 overflow-y-auto pr-1">
          {actions.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#5B726B]">
              Your current role does not have create permissions in this workspace.
            </div>
          ) : (
            actions.map((act) => (
              <button
                key={act.label}
                onClick={() => {
                  onNavigate(act.view);
                  onClose();
                }}
                className="w-full text-left p-3 rounded-lg border border-[#CBDAD4] hover:border-[#056958] hover:bg-[#EDF4F1] transition-all flex items-start gap-3 group cursor-pointer"
              >
                <div className="p-2 bg-[#F4F8F6] rounded group-hover:bg-[#7FE0C7]/25 transition-colors">
                  {act.icon}
                </div>
                <div>
                  <div className="text-xs font-bold text-[#0B1D17] group-hover:text-[#056958] transition-colors">
                    {act.label}
                  </div>
                  <div className="text-[11px] text-[#5B726B] mt-0.5 leading-snug">
                    {act.desc}
                  </div>
                </div>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
