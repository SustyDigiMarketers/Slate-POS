/**
 * SLATE POS — Add User Modal
 * Allows registering a new staff member with Role-Based Access Control
 * Styled with SLATE POS Theme (#056958 / #7FE0C7 / #FFFFFF)
 */

import React, { useState, useEffect } from 'react';
import { X, UserPlus, ShieldAlert } from 'lucide-react';
import { offlineStore } from '../../lib/offlineStore';
import { UserRole, UserProfile } from '../../types';
import { isSupabaseConfigured, provisionStaffUser } from '../../lib/supabaseClient';
import { generateUserCode } from '../../lib/idGenerator';
import { canManageUsers, toLegacyPermissions } from '../../lib/permissions';
import { Button } from '../common/Button';
import { SaveStatusIndicator, SaveIndicatorState } from '../common/SaveStatusIndicator';

interface AddUserModalProps {
  isOpen: boolean;
  onClose: () => void;
  onUserAdded?: (user: UserProfile) => void;
}

export const AddUserModal: React.FC<AddUserModalProps> = ({ isOpen, onClose, onUserAdded }) => {
  const activeUser = offlineStore.getActiveUser();
  const activeOrg = offlineStore.getOrganization();
  const orgBranches = offlineStore.getBranches();
  const authorized = canManageUsers(activeUser);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<UserRole>('CASHIER');
  const [branchId, setBranchId] = useState(orgBranches[0]?.id || activeUser.branchId || '');
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [saveState, setSaveState] = useState<SaveIndicatorState>('IDLE');

  useEffect(() => {
    if (isOpen && !branchId && orgBranches.length > 0) {
      setBranchId(orgBranches[0].id);
    }
  }, [isOpen, branchId, orgBranches]);

  if (!isOpen) return null;

  if (!authorized) {
    return (
      <div className="fixed inset-0 z-50 bg-[#0F3D36]/60 flex items-center justify-center p-4">
        <div className="bg-white rounded-xl shadow-2xl border border-[#CBDAD4] w-full max-w-md p-6 text-center space-y-4 font-sans">
          <div className="w-12 h-12 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <h3 className="text-base font-bold text-[#0B1D17]">Access Denied</h3>
          <p className="text-xs text-[#5B726B] leading-relaxed">
            Only Organization Administrators and Super Administrators are permitted to add or provision staff users.
          </p>
          <Button variant="primary" size="md" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!name.trim()) {
      setError('Please enter the staff member’s full name.');
      return;
    }
    if (!email.trim() || !email.includes('@')) {
      setError('Please provide a valid company email address.');
      return;
    }
    if (!phone.trim()) {
      setError('Please enter a contact phone number.');
      return;
    }
    if (role === 'SUPER_ADMIN' && activeUser.role !== 'SUPER_ADMIN') {
      setError('Only a Super Admin can assign the Super Admin role.');
      return;
    }

    setIsSubmitting(true);
    setSaveState('SAVING');
    try {
      let provisionedProfile: any = null;
      if (isSupabaseConfigured()) {
        const provRes = await provisionStaffUser({
          name: name.trim(),
          email: email.trim().toLowerCase(),
          phone: phone.trim(),
          role,
          branchId: branchId || activeUser.branchId || undefined,
        });

        if (!provRes.success) {
          setSaveState('FAILED');
          setError(provRes.error || 'Failed to provision staff account in Supabase.');
          setIsSubmitting(false);
          return;
        }
        provisionedProfile = provRes.profile || null;
      }

      const existingUsers = offlineStore.getUsers();
      const existingCodes = new Set(existingUsers.map(u => u.userCode).filter(Boolean) as string[]);
      const newUserCode =
        (provisionedProfile?.user_code && /^\d{6}$/.test(String(provisionedProfile.user_code))
          ? String(provisionedProfile.user_code)
          : generateUserCode(existingCodes));

      const newUser: UserProfile = {
        id: provisionedProfile?.id || `usr_${Date.now()}`,
        userCode: newUserCode,
        name: provisionedProfile?.name || name.trim(),
        email: provisionedProfile?.email || email.trim().toLowerCase(),
        phone: provisionedProfile?.phone || phone.trim(),
        role: (provisionedProfile?.role as UserRole) || role,
        organizationId: provisionedProfile?.organization_id || activeOrg?.id || activeUser.organizationId || '',
        branchId: provisionedProfile?.branch_id || branchId || activeUser.branchId || '',
        permissions: toLegacyPermissions((provisionedProfile?.role as UserRole) || role),
      };

      offlineStore.addUser(newUser);
      setSaveState(isSupabaseConfigured() ? 'SAVED' : 'IDLE');
      onUserAdded?.(newUser);
      setSuccessMessage(`Staff member provisioned. Activation invitation email was dispatched to ${email.trim().toLowerCase()}.`);
      setTimeout(() => {
        onClose();
      }, 1500);
    } catch (err: any) {
      setSaveState('FAILED');
      setError(err.message || 'An unexpected error occurred while adding staff user.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#0F3D36]/60 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-2xl border border-[#CBDAD4] w-full max-w-md p-5 space-y-4 font-sans">
        <div className="flex items-center justify-between pb-3 border-b border-[#CBDAD4]">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-[#7FE0C7]/25 flex items-center justify-center text-[#056958]">
              <UserPlus className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#0B1D17]">Add New Staff User</h3>
              <p className="text-[11px] text-[#5B726B]">Assign role privileges and counter terminal access</p>
            </div>
          </div>
          <Button variant="icon" size="icon-sm" onClick={onClose} aria-label="Close modal">
            <X className="w-4 h-4" />
          </Button>
        </div>

        {error && (
          <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-700 font-medium">
            {error}
          </div>
        )}

        {successMessage && (
          <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800 font-semibold">
            {successMessage}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          <div>
            <label className="block font-semibold text-[#0B1D17] mb-1">Full Name</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Ramesh Chandra"
              className="w-full p-2 border border-[#CBDAD4] rounded-lg bg-[#F4F8F6] focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#056958]"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-[#0B1D17] mb-1">Company Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="ramesh@apexretail.in"
                className="w-full p-2 border border-[#CBDAD4] rounded-lg bg-[#F4F8F6] focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#056958]"
              />
            </div>
            <div>
              <label className="block font-semibold text-[#0B1D17] mb-1">Mobile Phone</label>
              <input
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 98450 77007"
                className="w-full p-2 border border-[#CBDAD4] rounded-lg bg-[#F4F8F6] focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#056958]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-[#0B1D17] mb-1">Assigned Role</label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as UserRole)}
                className="w-full p-2 border border-[#CBDAD4] rounded-lg bg-[#F4F8F6] font-semibold text-[#0B1D17]"
              >
                <option value="CASHIER">Cashier (POS &amp; Billing)</option>
                <option value="STORE_OFFICER">Store Officer (Stock &amp; Procurement)</option>
                <option value="MANAGER">Manager (Full Ops &amp; Accounts)</option>
                <option value="ORG_ADMIN">Organization Admin</option>
                {activeUser.role === 'SUPER_ADMIN' && (
                  <option value="SUPER_ADMIN">Super Admin (Platform Access)</option>
                )}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-[#0B1D17] mb-1">Primary Branch</label>
              <select
                value={branchId}
                onChange={(e) => setBranchId(e.target.value)}
                className="w-full p-2 border border-[#CBDAD4] rounded-lg bg-[#F4F8F6] font-semibold text-[#0B1D17]"
              >
                {orgBranches.length > 0 ? (
                  orgBranches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}{b.city ? ` (${b.city})` : ''}
                    </option>
                  ))
                ) : (
                  <option value="">Main Branch</option>
                )}
              </select>
            </div>
          </div>

          <div className="p-2.5 bg-[#F4F8F6] rounded-lg border border-[#CBDAD4] text-[11px] text-[#5B726B] leading-relaxed">
            Staff accounts are scoped strictly to <strong className="text-[#0B1D17]">{activeOrg.name || 'your organization'}</strong> and receive secure password setup or credential provisioning without shared default PINs.
          </div>

          <div className="pt-2 border-t border-[#CBDAD4] flex items-center justify-between gap-2">
            <SaveStatusIndicator variant="inline" state={saveState} error={error} />
            <div className="flex items-center justify-end gap-2 ml-auto">
              <Button variant="ghost" size="sm" disabled={isSubmitting} onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                isLoading={isSubmitting}
                loadingText="Saving..."
              >
                Add Staff Member
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
