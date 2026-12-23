/**
 * SLATE POS — Dedicated Password Recovery & Reset View
 * Validates recovery session/tokens via verifyAndConsumeRecoverySession(), handles
 * expired/invalid links cleanly, enforces password policy, and scrubs recovery URL tokens.
 * Styled with SLATE POS Tricolour Theme (#056958 / #7FE0C7 / #FFFFFF / #F4F8F6 / #FFFFFF)
 */

import React, { useState, useEffect } from 'react';
import {
  Lock,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
  ArrowRight,
  RefreshCw,
  Check,
  ShieldCheck,
  ArrowLeft,
} from 'lucide-react';
import { Button } from '../common/Button';
import { BrandLogo } from '../common/BrandLogo';
import {
  updateUserPassword,
  verifyAndConsumeRecoverySession,
} from '../../lib/supabaseClient';
import { offlineStore } from '../../lib/offlineStore';
import { getActiveBrandLogoUrl } from '../../lib/branding';
import {
  scrubRecoveryParamsFromUrl,
  validatePasswordStrength,
} from '../../lib/authPolicy';

interface ResetPasswordPageProps {
  onPasswordResetSuccess: () => void;
  onReturnToLogin?: () => void;
}

export const ResetPasswordPage: React.FC<ResetPasswordPageProps> = ({
  onPasswordResetSuccess,
  onReturnToLogin,
}) => {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isVerifyingLink, setIsVerifyingLink] = useState(true);
  const [recoverySessionValid, setRecoverySessionValid] = useState(false);
  const [recoverySessionError, setRecoverySessionError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const brandLogoUrl = getActiveBrandLogoUrl(offlineStore.getOrganization());

  useEffect(() => {
    let active = true;
    setIsVerifyingLink(true);
    verifyAndConsumeRecoverySession()
      .then((res) => {
        if (!active) return;
        setRecoverySessionValid(res.valid);
        setRecoverySessionError(res.valid ? null : (res.error || 'Password recovery link is invalid or expired.'));
      })
      .catch(() => {
        if (!active) return;
        setRecoverySessionValid(false);
        setRecoverySessionError('Unable to validate password recovery link. Please request a new reset email.');
      })
      .finally(() => {
        if (active) setIsVerifyingLink(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const policy = validatePasswordStrength(newPassword);
  const passwordsMatch = Boolean(newPassword) && newPassword === confirmPassword;

  const handleCancelToLogin = () => {
    scrubRecoveryParamsFromUrl();
    if (onReturnToLogin) {
      onReturnToLogin();
    } else {
      onPasswordResetSuccess();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!policy.valid) {
      setError(policy.errors[0] || 'Please choose a password that meets all security rules.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setError('Passwords do not match. Please re-enter.');
      return;
    }

    setIsLoading(true);
    try {
      const res = await updateUserPassword(newPassword, { revokeOtherSessions: true });
      if (res.success) {
        setSuccess(true);
        setTimeout(() => {
          onPasswordResetSuccess();
        }, 1800);
      } else {
        setError(res.error || 'Failed to update your password. The reset link may have expired.');
      }
    } catch (err: any) {
      setError(err.message || 'An unexpected error occurred while resetting your password.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#056958] flex items-center justify-center p-4">
      <div className="bg-[#FFFFFF] rounded-2xl shadow-xl border border-[#7FE0C7]/40 w-full max-w-md overflow-hidden">
        {/* Header Branding */}
        <div className="bg-gradient-to-r from-[#056958] to-[#045648] p-6 text-white text-center">
          <BrandLogo
            src={brandLogoUrl}
            alt="Whalecy"
            className="w-12 h-12 rounded-xl object-contain mx-auto mb-3 shadow-sm"
          />
          <h2 className="text-xl font-bold tracking-tight">Create New Password</h2>
          <p className="text-xs text-[#7FE0C7] mt-1">
            Set a strong password for your Whalecy account
          </p>
        </div>

        {/* Content */}
        <div className="p-6">
          {isVerifyingLink ? (
            <div className="text-center py-8 space-y-3">
              <RefreshCw className="w-8 h-8 text-[#056958] animate-spin mx-auto" />
              <p className="text-xs font-semibold text-[#056958]">
                Verifying password recovery session...
              </p>
            </div>
          ) : !recoverySessionValid ? (
            <div className="space-y-4 py-2">
              <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl flex items-start gap-2.5 text-xs text-rose-800">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-rose-600" />
                <div className="space-y-1">
                  <div className="font-bold">Recovery Link Unavailable</div>
                  <p className="leading-relaxed">
                    {recoverySessionError ||
                      'This password reset link is invalid, expired, or has already been used.'}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="primary"
                size="lg"
                fullWidth
                onClick={handleCancelToLogin}
                leftIcon={<ArrowLeft className="w-4 h-4" />}
              >
                <span>Return to Login &amp; Request New Link</span>
              </Button>
            </div>
          ) : success ? (
            <div className="text-center py-6 space-y-4">
              <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-8 h-8" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-bold text-[#056958]">Password Updated!</h3>
                <p className="text-xs text-[#3E564F]">
                  Your credentials have been securely updated and prior sessions revoked. Redirecting you...
                </p>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {error && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2 text-xs text-red-700">
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-600" />
                  <span>{error}</span>
                </div>
              )}

              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#056958]">New Password</label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-[#3E564F]">
                    <Lock className="w-4 h-4" />
                  </div>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Minimum 8 chars (A-Z, a-z, 0-9, symbol)"
                    className="w-full pl-9 pr-10 py-2.5 bg-white border border-[#056958]/20 rounded-lg text-sm text-[#0B1D17] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#056958]/25 focus:border-[#056958] transition-all"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="slate-btn-icon absolute inset-y-0 right-1.5 my-auto h-8 w-8"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#056958]">Confirm New Password</label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-[#3E564F]">
                    <Lock className="w-4 h-4" />
                  </div>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repeat new password"
                    className="w-full pl-9 pr-3 py-2.5 bg-white border border-[#056958]/20 rounded-lg text-sm text-[#0B1D17] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#056958]/25 focus:border-[#056958] transition-all"
                    required
                  />
                </div>
              </div>

              {/* Password Strength Policy Checklist */}
              <div className="p-3 bg-white rounded-lg border border-[#056958]/15 space-y-1.5 text-[11px]">
                <div className="font-bold text-[#056958] flex items-center gap-1.5 mb-1">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Password Security Requirements</span>
                </div>
                {[
                  { ok: policy.checks.minLength, label: 'At least 8 characters' },
                  { ok: policy.checks.hasUpper && policy.checks.hasLower, label: 'Uppercase & lowercase letters (A-Z, a-z)' },
                  { ok: policy.checks.hasDigit, label: 'At least one number (0-9)' },
                  { ok: policy.checks.hasSpecial, label: 'At least one special symbol (!@#$...)' },
                  { ok: passwordsMatch, label: 'Passwords match' },
                ].map((item) => (
                  <div
                    key={item.label}
                    className={`flex items-center gap-1.5 ${item.ok ? 'text-emerald-700 font-medium' : 'text-[#3E564F]'}`}
                  >
                    <Check className={`w-3 h-3 shrink-0 ${item.ok ? 'text-[#056958]' : 'text-[#9FB8AF]'}`} />
                    <span>{item.label}</span>
                  </div>
                ))}
              </div>

              <div className="pt-2 space-y-2.5">
                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  fullWidth
                  disabled={isLoading || !policy.valid || !passwordsMatch}
                  isLoading={isLoading}
                  loadingText="Saving Password..."
                  rightIcon={<ArrowRight className="w-4 h-4" />}
                >
                  <span>Set New Password &amp; Continue</span>
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  fullWidth
                  onClick={handleCancelToLogin}
                >
                  Back to Login
                </Button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
