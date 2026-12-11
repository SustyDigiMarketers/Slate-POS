/**
 * SLATE POS — Change Password Modal (Authenticated Users)
 * Requires current password re-authentication, enforces password complexity,
 * optionally revokes all other active sessions, and logs sanitized security audits.
 * Styled with SLATE POS Theme (#16587B / #84B3CE / #F5EEDD)
 */

import React, { useState } from 'react';
import {
  X,
  Key,
  Lock,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  Check,
} from 'lucide-react';
import { changePasswordWithVerification } from '../../lib/supabaseClient';
import { validatePasswordStrength } from '../../lib/authPolicy';
import { Button } from '../common/Button';

interface ChangePasswordModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const ChangePasswordModal: React.FC<ChangePasswordModalProps> = ({ isOpen, onClose }) => {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [revokeOtherSessions, setRevokeOtherSessions] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  if (!isOpen) return null;

  const policy = validatePasswordStrength(newPassword, { currentPassword });
  const passwordsMatch = Boolean(newPassword) && newPassword === confirmPassword;

  const handleClose = () => {
    setError(null);
    setSuccess(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!currentPassword) {
      setError('Please enter your current password.');
      return;
    }

    if (!policy.valid) {
      setError(policy.errors[0] || 'New password does not meet security policy requirements.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setError('New passwords do not match. Please re-enter.');
      return;
    }

    setIsLoading(true);
    try {
      const res = await changePasswordWithVerification({
        currentPassword,
        newPassword,
        revokeOtherSessions,
      });
      if (res.success) {
        setSuccess(true);
        setTimeout(() => {
          handleClose();
        }, 1800);
      } else {
        setError(res.error || 'Failed to update password.');
      }
    } catch (err: any) {
      setError(err.message || 'An unexpected error occurred.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] bg-[#0F405B]/60 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-2xl border border-[#D1D7DB] w-full max-w-md overflow-hidden font-sans">
        {/* Modal Header */}
        <div className="flex items-center justify-between p-4 border-b border-[#D1D7DB] bg-[#FAF6EC]">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-[#84B3CE]/25 flex items-center justify-center text-[#16587B]">
              <Key className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#111B21]">Change Password</h3>
              <p className="text-xs text-[#667781]">Verify current credentials &amp; rotate password</p>
            </div>
          </div>
          <Button variant="icon" size="icon-sm" onClick={handleClose} aria-label="Close modal">
            <X className="w-4 h-4" />
          </Button>
        </div>

        {/* Modal Body */}
        <div className="p-5">
          {success ? (
            <div className="text-center py-6 space-y-3">
              <div className="w-12 h-12 rounded-full bg-[#84B3CE]/25 text-[#16587B] flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <h4 className="text-sm font-bold text-[#111B21]">Password Updated Successfully</h4>
              <p className="text-xs text-[#667781]">
                {revokeOtherSessions
                  ? 'Your new password is active and all other sessions have been signed out.'
                  : 'Your new password is now active.'}
              </p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-3.5">
              {error && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2 text-xs text-red-700">
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-600" />
                  <span>{error}</span>
                </div>
              )}

              {/* Current Password */}
              <div className="space-y-1">
                <label htmlFor="change-current-password" className="text-xs font-semibold text-[#111B21]">
                  Current Password
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-[#667781]">
                    <Lock className="w-4 h-4" />
                  </div>
                  <input
                    id="change-current-password"
                    type={showCurrentPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Enter current password"
                    className="w-full pl-9 pr-10 py-2 bg-[#FAF6EC] border border-[#D1D7DB] rounded-lg text-sm text-[#111B21] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#16587B]/20 focus:border-[#16587B]"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                    className="absolute inset-y-0 right-0 pr-3 flex items-center text-[#667781] hover:text-[#111B21] cursor-pointer"
                    aria-label={showCurrentPassword ? 'Hide current password' : 'Show current password'}
                  >
                    {showCurrentPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* New Password */}
              <div className="space-y-1">
                <label htmlFor="change-new-password" className="text-xs font-semibold text-[#111B21]">
                  New Password
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-[#667781]">
                    <Lock className="w-4 h-4" />
                  </div>
                  <input
                    id="change-new-password"
                    type={showNewPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Minimum 8 chars (A-Z, a-z, 0-9, symbol)"
                    className="w-full pl-9 pr-10 py-2 bg-[#FAF6EC] border border-[#D1D7DB] rounded-lg text-sm text-[#111B21] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#16587B]/20 focus:border-[#16587B]"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword(!showNewPassword)}
                    className="absolute inset-y-0 right-0 pr-3 flex items-center text-[#667781] hover:text-[#111B21] cursor-pointer"
                    aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                  >
                    {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Confirm New Password */}
              <div className="space-y-1">
                <label htmlFor="change-confirm-password" className="text-xs font-semibold text-[#111B21]">
                  Confirm New Password
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-[#667781]">
                    <Lock className="w-4 h-4" />
                  </div>
                  <input
                    id="change-confirm-password"
                    type={showNewPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter new password"
                    className="w-full pl-9 pr-3 py-2 bg-[#FAF6EC] border border-[#D1D7DB] rounded-lg text-sm text-[#111B21] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#16587B]/20 focus:border-[#16587B]"
                    required
                  />
                </div>
              </div>

              {/* Policy Checklist */}
              <div className="p-2.5 bg-[#FAF6EC] rounded-lg border border-[#E9EDEF] space-y-1 text-[11px]">
                <div className="font-bold text-[#16587B] flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Password Policy</span>
                </div>
                {[
                  { ok: policy.checks.minLength, label: 'At least 8 characters' },
                  { ok: policy.checks.hasUpper && policy.checks.hasLower, label: 'Uppercase & lowercase letters' },
                  { ok: policy.checks.hasDigit && policy.checks.hasSpecial, label: 'Number & special symbol' },
                  { ok: policy.checks.distinctFromCurrent && Boolean(currentPassword), label: 'Different from current password' },
                  { ok: passwordsMatch, label: 'New passwords match' },
                ].map((item) => (
                  <div
                    key={item.label}
                    className={`flex items-center gap-1.5 ${item.ok ? 'text-emerald-700 font-medium' : 'text-[#667781]'}`}
                  >
                    <Check className={`w-3 h-3 shrink-0 ${item.ok ? 'text-emerald-600' : 'text-[#84B3CE]'}`} />
                    <span>{item.label}</span>
                  </div>
                ))}
              </div>

              {/* Session revocation option */}
              <label className="flex items-start gap-2 text-xs text-[#3B4A54] cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={revokeOtherSessions}
                  onChange={(e) => setRevokeOtherSessions(e.target.checked)}
                  className="mt-0.5 rounded border-[#D1D7DB] text-[#16587B] focus:ring-[#16587B]"
                />
                <span>Sign out all other devices and active sessions after password change</span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#D1D7DB]">
                <Button variant="ghost" size="sm" onClick={handleClose}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={!currentPassword || !policy.valid || !passwordsMatch}
                  isLoading={isLoading}
                  loadingText="Updating..."
                >
                  Update Password
                </Button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
