/**
 * SLATE POS — Staff Accounts & Role-Based Access Control (RBAC)
 * Super Admin, Organization Admin, Manager, and Cashier permission boundaries
 * Includes organization-scoped Admin Password Reset for ORG_ADMIN / SUPER_ADMIN ONLY.
 * Styled with SLATE POS Theme (#056958 / #7FE0C7 / #FFFFFF)
 */

import React, { useState, useEffect } from 'react';
import { Check, X, Plus, KeyRound, AlertCircle, CheckCircle2, ShieldCheck, RefreshCw } from 'lucide-react';
import { Permission, UserProfile } from '../../types';
import { offlineStore } from '../../lib/offlineStore';
import { canManageUsers, toLegacyPermissions } from '../../lib/permissions';
import { requestAdminPasswordReset } from '../../lib/supabaseClient';
import { AddUserModal } from '../modals/AddUserModal';
import { Button } from '../common/Button';
import { ModuleLoadStatusBanner } from '../common/ModuleLoadStatusBanner';

export const StaffRolesManager: React.FC = () => {
  const [activeUser, setActiveUser] = useState(offlineStore.getActiveUser());
  const [staffUsers, setStaffUsers] = useState(offlineStore.getUsers());
  const [isAddUserOpen, setIsAddUserOpen] = useState(false);
  const [resetTargetUser, setResetTargetUser] = useState<UserProfile | null>(null);
  const [resetLoading, setResetLoading] = useState(false);
  const [resetFeedback, setResetFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const canInviteStaff = canManageUsers(activeUser);
  const isOrgAdminOrSuper =
    activeUser.role === 'ORG_ADMIN' || activeUser.role === 'SUPER_ADMIN';

  useEffect(() => {
    const unsub = offlineStore.subscribe(() => {
      setActiveUser(offlineStore.getActiveUser());
      setStaffUsers(offlineStore.getUsers());
    });
    return unsub;
  }, []);

  const canResetStaffPassword = (target: UserProfile): boolean => {
    if (!isOrgAdminOrSuper) return false;
    if (!target.id || target.id === activeUser.id) return false;
    if (
      target.organizationId &&
      activeUser.organizationId &&
      target.organizationId !== activeUser.organizationId
    ) {
      return false;
    }
    if (target.role === 'SUPER_ADMIN' && activeUser.role !== 'SUPER_ADMIN') {
      return false;
    }
    return true;
  };

  const handleConfirmAdminReset = async () => {
    if (!resetTargetUser) return;
    setResetLoading(true);
    setResetFeedback(null);
    try {
      const res = await requestAdminPasswordReset({
        targetProfileId: resetTargetUser.id,
      });
      if (res.success) {
        setResetFeedback({
          type: 'success',
          message:
            res.message ||
            `Password recovery instructions dispatched for ${resetTargetUser.email}.`,
        });
        setResetTargetUser(null);
      } else {
        setResetFeedback({
          type: 'error',
          message: res.error || 'Unable to trigger password reset.',
        });
      }
    } catch (err: any) {
      setResetFeedback({
        type: 'error',
        message: err?.message || 'Unexpected error sending password reset.',
      });
    } finally {
      setResetLoading(false);
    }
  };

  const permissionList: { key: Permission; label: string; desc: string }[] = [
    { key: 'POS_USE', label: 'Use POS Terminal', desc: 'Scan items, apply discounts, and complete checkouts' },
    { key: 'PRODUCT_VIEW', label: 'View Product Catalogue', desc: 'Browse products, prices, and stock counts' },
    { key: 'PRODUCT_COST_VIEW', label: 'View Wholesale Cost Price', desc: 'Inspect supplier cost price and profit margins' },
    { key: 'INVENTORY_ADJUST', label: 'Adjust Inventory', desc: 'Perform physical stock audits and balance overrides' },
    { key: 'CUSTOMER_VIEW', label: 'View Customer Accounts', desc: 'Access customer phones, addresses, and credit balances' },
    { key: 'SALES_VIEW', label: 'View Sales History', desc: 'Access previous sales, invoices, and payment receipts' },
    { key: 'REFUND_CREATE', label: 'Issue Refunds & Returns', desc: 'Record returned items and generate credit notes' },
    { key: 'REPORT_VIEW', label: 'Access Financial Reports', desc: 'View revenue, receivable aging, and GST tax metrics' },
    { key: 'STAFF_MANAGE', label: 'Manage Staff & Roles', desc: 'Invite staff members and assign permission sets' },
    { key: 'BUSINESS_SETTINGS', label: 'Organization & Hardware', desc: 'Configure GSTIN, printer formats, and branches' },
  ];

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="bg-white p-5 rounded-lg border border-[#CBDAD4] shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#0B1D17] flex items-center gap-2">
            <span>Staff Accounts &amp; Privilege Boundaries (RBAC)</span>
            <span className="text-xs tabular-nums text-[#056958] bg-[#7FE0C7]/25 px-2 py-0.5 rounded font-bold border border-[#7FE0C7]/60">
              {staffUsers.length} Staff Members
            </span>
          </h1>
          <p className="text-xs text-[#5B726B] mt-0.5">
            Role-Based Access Control enforced across Supabase RLS, backend APIs, and desktop interface.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void offlineStore.refreshModuleData('STAFF').then((res) => {
                setStaffUsers(offlineStore.getUsers());
                if (!res.success && res.error) {
                  setResetFeedback({ type: 'error', message: res.error });
                }
              });
            }}
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
            aria-label="Refresh Staff List"
          >
            Refresh
          </Button>
          {canInviteStaff && (
            <Button
              variant="primary"
              size="sm"
              onClick={() => setIsAddUserOpen(true)}
              leftIcon={<Plus className="w-3.5 h-3.5" />}
              className="shrink-0"
            >
              Add Staff Member
            </Button>
          )}
        </div>
      </div>

      <ModuleLoadStatusBanner
        scope="STAFF"
        onReload={() => setStaffUsers(offlineStore.getUsers())}
      />

      {/* Password Reset Status Banner */}
      {resetFeedback && (
        <div
          role="status"
          className={`p-3.5 rounded-lg border flex items-start justify-between gap-3 text-xs ${
            resetFeedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-start gap-2">
            {resetFeedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
            )}
            <span>{resetFeedback.message}</span>
          </div>
          <Button
            variant="icon"
            size="icon-sm"
            onClick={() => setResetFeedback(null)}
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </Button>
        </div>
      )}

      {/* Staff Accounts Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {staffUsers.map((user) => {
          const isSelected = user.id === activeUser.id;
          const showResetButton = canResetStaffPassword(user);
          return (
            <div
              key={user.id}
              className={`bg-white p-4 rounded-lg border transition-all shadow-2xs flex flex-col justify-between ${
                isSelected
                  ? 'border-[#056958] ring-2 ring-[#056958]/30'
                  : 'border-[#CBDAD4]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-bold text-sm text-[#0B1D17]">{user.name}</span>
                    {user.userCode && (
                      <span className="font-mono text-[10px] bg-[#F4F8F6] border border-[#CBDAD4] px-1.5 py-0.2 rounded text-[#056958] font-bold tabular-nums">
                        ID: {user.userCode}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-[#5B726B] truncate">{user.email}</div>
                  <div className="text-[11px] text-[#5B726B] tabular-nums mt-0.5">{user.phone}</div>
                </div>

                <span
                  className={`text-[10px] tabular-nums px-2 py-0.5 rounded font-bold shrink-0 ${
                    user.role === 'SUPER_ADMIN'
                      ? 'bg-[#056958] text-white'
                      : user.role === 'ORG_ADMIN'
                      ? 'bg-blue-100 text-blue-800'
                      : user.role === 'MANAGER'
                      ? 'bg-[#7FE0C7]/25 text-[#056958]'
                      : 'bg-amber-100 text-amber-900'
                  }`}
                >
                  {user.role}
                </span>
              </div>

              <div className="mt-4 pt-3 border-t border-[#DCEAE4] flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#5B726B]">
                  {toLegacyPermissions(user.role).length} Grants
                </span>
                <div className="flex items-center gap-1.5">
                  {showResetButton && (
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => {
                        setResetFeedback(null);
                        setResetTargetUser(user);
                      }}
                      leftIcon={<KeyRound className="w-3 h-3" />}
                      title="Send organization-scoped password reset link"
                    >
                      Reset Password
                    </Button>
                  )}
                  <span
                    className={`text-[11px] px-2.5 py-0.5 rounded font-bold ${
                      isSelected
                        ? 'bg-[#056958] text-white'
                        : 'bg-[#F4F8F6] text-[#5B726B] border border-[#CBDAD4]'
                    }`}
                  >
                    {isSelected ? 'Active Session' : 'Provisioned'}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* RBAC Permission Matrix Table */}
      <div className="bg-white rounded-lg border border-[#CBDAD4] overflow-hidden shadow-2xs">
        <div className="px-5 py-3.5 border-b border-[#CBDAD4] bg-[#F4F8F6]">
          <h2 className="text-xs font-bold text-[#0B1D17] uppercase tracking-wider">
            Permission Enforcement Matrix
          </h2>
          <p className="text-[11px] text-[#5B726B] mt-0.5">
            Cashiers are strictly prohibited from viewing supplier costs, gross margins, or organization settings.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#F4F8F6] text-[#3E564F] border-b border-[#CBDAD4]">
              <tr>
                <th className="py-2.5 px-4 font-bold">Permission &amp; Capability</th>
                <th className="py-2.5 px-4 font-bold text-center">Cashier</th>
                <th className="py-2.5 px-4 font-bold text-center">Store Officer</th>
                <th className="py-2.5 px-4 font-bold text-center">Manager</th>
                <th className="py-2.5 px-4 font-bold text-center">Org Admin</th>
                <th className="py-2.5 px-4 font-bold text-center">Super Admin</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#DCEAE4]">
              {permissionList.map((p) => {
                const cashierHas = toLegacyPermissions('CASHIER').includes(p.key);
                const storeHas = toLegacyPermissions('STORE_OFFICER').includes(p.key);
                const managerHas = toLegacyPermissions('MANAGER').includes(p.key);
                const adminHas = toLegacyPermissions('ORG_ADMIN').includes(p.key);
                const superHas = toLegacyPermissions('SUPER_ADMIN').includes(p.key);

                return (
                  <tr key={p.key} className="hover:bg-[#EDF4F1]">
                    <td className="py-2.5 px-4">
                      <div className="font-bold text-[#0B1D17]">{p.label}</div>
                      <div className="text-[11px] text-[#5B726B]">{p.desc}</div>
                    </td>
                    <td className="py-2.5 px-4 text-center">
                      {cashierHas ? (
                        <Check className="w-4 h-4 text-[#056958] mx-auto" />
                      ) : (
                        <X className="w-4 h-4 text-rose-400 mx-auto" />
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-center">
                      {storeHas ? (
                        <Check className="w-4 h-4 text-[#056958] mx-auto" />
                      ) : (
                        <X className="w-4 h-4 text-rose-400 mx-auto" />
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-center">
                      {managerHas ? (
                        <Check className="w-4 h-4 text-[#056958] mx-auto" />
                      ) : (
                        <X className="w-4 h-4 text-rose-400 mx-auto" />
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-center">
                      {adminHas ? (
                        <Check className="w-4 h-4 text-[#056958] mx-auto" />
                      ) : (
                        <X className="w-4 h-4 text-rose-400 mx-auto" />
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-center">
                      {superHas ? (
                        <Check className="w-4 h-4 text-[#056958] mx-auto" />
                      ) : (
                        <X className="w-4 h-4 text-rose-400 mx-auto" />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {canInviteStaff && (
        <AddUserModal
          isOpen={isAddUserOpen}
          onClose={() => setIsAddUserOpen(false)}
        />
      )}

      {/* Organization-Scoped Admin Password Reset Confirmation Modal */}
      {resetTargetUser && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-[#0F3D36]/60 flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-xl shadow-2xl border border-[#CBDAD4] w-full max-w-md overflow-hidden font-sans">
            <div className="flex items-center justify-between p-4 border-b border-[#CBDAD4] bg-[#F4F8F6]">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-[#7FE0C7]/25 flex items-center justify-center text-[#056958]">
                  <KeyRound className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-[#0B1D17]">
                    Send Password Reset Link
                  </h3>
                  <p className="text-[11px] text-[#5B726B]">
                    Organization-scoped administrator recovery
                  </p>
                </div>
              </div>
              <Button
                variant="icon"
                size="icon-sm"
                onClick={() => setResetTargetUser(null)}
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </Button>
            </div>

            <div className="p-5 space-y-3.5 text-xs">
              <div className="p-3 bg-[#F4F8F6] rounded-lg border border-[#CBDAD4] space-y-1">
                <div className="font-bold text-[#0B1D17] text-sm">{resetTargetUser.name}</div>
                <div className="text-[#3E564F] font-mono">{resetTargetUser.email}</div>
                <div className="text-[11px] text-[#056958] font-semibold">
                  Role: {resetTargetUser.role}
                </div>
              </div>

              <div className="p-3 bg-[#7FE0C7]/15 border border-[#7FE0C7]/50 rounded-lg flex items-start gap-2 text-[#056958]">
                <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
                <p className="leading-relaxed">
                  Passwords belong to the user&apos;s Supabase Auth identity. The recovery link will be emailed directly to the verified staff member—no reset tokens or links are exposed to administrators, and this action is logged in the organization security audit trail.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#DCEAE4]">
                <Button variant="ghost" size="sm" onClick={() => setResetTargetUser(null)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  isLoading={resetLoading}
                  loadingText="Dispatching..."
                  onClick={handleConfirmAdminReset}
                >
                  Dispatch Recovery Email
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
