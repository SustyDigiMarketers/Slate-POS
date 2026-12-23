/**
 * SLATE POS — Authentication Page
 * - Full-viewport Venice Blue (#056958) to Rock Blue (#7FE0C7) horizontal backdrop
 * - Left Section (~49%): Prominent /login.jpeg illustration, bottom horizontal white divider
 * - Right Section (~51%): Large white rounded card (rounded-3xl) with top centralized company logo and centered form
 * - Strictly preserves Supabase Auth, tenant isolation, branch verification, and RBAC checks
 * - Zero public signup or social OAuth buttons
 */

import React, { useState, useEffect } from 'react';
import {
  Lock,
  Mail,
  Eye,
  EyeOff,
  ShieldCheck,
  AlertCircle,
  RefreshCw,
  LogIn,
  CheckCircle2,
  X,
} from 'lucide-react';
import { Button } from '../common/Button';
import { INITIAL_ORGANIZATION } from '../../lib/initialData';
import { offlineStore } from '../../lib/offlineStore';
import { getActiveBrandLogoUrl } from '../../lib/branding';
import {
  isSupabaseConfigured,
  getSupabaseConfigStatus,
  signInWithSupabase,
  resetPasswordWithSupabase,
  resolveUserProfileWithDiagnostics,
  fetchOrganizationFromSupabase,
  fetchOrganizationBranches,
  fetchOrganizationSubscriptionEntitlement,
  resolveOrganizationBySlugFromServer,
  signOutSupabase,
  registerCrossDeviceSession,
} from '../../lib/supabaseClient';
import type { UserSessionSummary } from '../../types';
import {
  checkForgotPasswordCooldown,
} from '../../lib/authPolicy';
import { resolveTenantSlugFromHostname } from '../../lib/subdomain';
import { LoginCityscapeBackground } from './LoginCityscapeBackground';
import { BrandLogo } from '../common/BrandLogo';
import { ConfirmDialog } from '../common/ConfirmDialog';

export const DEFAULT_FORGOT_PASSWORD_SUPPORTING_MESSAGE = '';

interface LoginPageProps {
  onLoginSuccess: (userId: string, branchId: string) => void;
  sessionNotice?: string | null;
  onDismissSessionNotice?: () => void;
  forgotPasswordSupportingMessage?: string;
}

export const LoginPage: React.FC<LoginPageProps> = ({
  onLoginSuccess,
  sessionNotice,
  onDismissSessionNotice,
  forgotPasswordSupportingMessage = DEFAULT_FORGOT_PASSWORD_SUPPORTING_MESSAGE,
}) => {
  const [activeOrg, setActiveOrg] = useState(() => offlineStore.getOrganization() || INITIAL_ORGANIZATION);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [capsLockActive, setCapsLockActive] = useState(false);
  const [showForgotModal, setShowForgotModal] = useState(false);
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotLoading, setForgotLoading] = useState(false);
  const [forgotSuccess, setForgotSuccess] = useState<string | null>(null);
  const [forgotError, setForgotError] = useState<string | null>(null);
  const [sessionConflict, setSessionConflict] = useState<{
    existingSession: UserSessionSummary;
    profile: any;
    validBranch: any;
    orgBranches: any[];
    remoteOrg: any;
    entitlement: any;
  } | null>(null);

  useEffect(() => {
    const unsub = offlineStore.subscribe(() => {
      setActiveOrg(offlineStore.getOrganization() || INITIAL_ORGANIZATION);
    });

    const tenantSlug = resolveTenantSlugFromHostname();
    if (tenantSlug) {
      resolveOrganizationBySlugFromServer(tenantSlug).then((res) => {
        if (res.found && res.organization) {
          setActiveOrg((prev) => ({
            ...prev,
            id: res.organization!.id,
            name: res.organization!.name,
            tradeName: res.organization!.tradeName || res.organization!.name,
            organizationSlug: res.organization!.organizationSlug,
            logoUrl: res.organization!.logoUrl || prev.logoUrl,
            isActive: res.organization!.isActive,
          }));
        }
      }).catch(() => {});
    }

    return unsub;
  }, []);

  const brandLogoUrl = getActiveBrandLogoUrl(activeOrg);
  const resolvedSupportingMessage = forgotPasswordSupportingMessage.trim();

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.getModifierState && e.getModifierState('CapsLock')) {
      setCapsLockActive(true);
    } else {
      setCapsLockActive(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMessage('Please enter a valid work email address.');
      return;
    }

    if (!password) {
      setErrorMessage('Please enter your account password.');
      return;
    }

    if (!isSupabaseConfigured()) {
      const status = getSupabaseConfigStatus();
      setErrorMessage(`Authentication service is unavailable. ${status.message}`);
      return;
    }

    setIsLoading(true);

    try {
      const res = await signInWithSupabase(trimmedEmail, password);

      if (!res.success) {
        setErrorMessage(res.error || 'Invalid credentials. Please verify your email and password.');
        setIsLoading(false);
        return;
      }

      const trustedAuthEmail = res.user?.email || trimmedEmail;
      const isAuthEmailVerified = Boolean(
        res.user?.email_confirmed_at ||
          res.user?.confirmed_at ||
          res.user?.user_metadata?.email_verified
      );
      const diag = await resolveUserProfileWithDiagnostics(res.user?.id || '', trustedAuthEmail, {
        emailVerified: isAuthEmailVerified,
        validateTenant: true,
      });
      if (!diag.ok || !diag.profile) {
        await signOutSupabase().catch(() => {});
        setErrorMessage(
          diag.userMessage ||
            'Access Denied: No active business profile is associated with this account. Contact your organization administrator.'
        );
        setIsLoading(false);
        return;
      }

      const profile = diag.profile;

      if (profile.email && profile.email.trim().toLowerCase() !== trimmedEmail.toLowerCase()) {
        await signOutSupabase().catch(() => {});
        setErrorMessage(
          'Access Denied: Authenticated identity does not match profile authorization. Contact administrator.'
        );
        setIsLoading(false);
        return;
      }

      const remoteOrg = await fetchOrganizationFromSupabase(profile.organizationId);
      if (remoteOrg && remoteOrg.isActive === false) {
        await signOutSupabase().catch(() => {});
        setErrorMessage(
          'Access Denied: Your organization workspace is currently inactive or suspended. Contact your organization administrator.'
        );
        setIsLoading(false);
        return;
      }

      const remoteBranches = await fetchOrganizationBranches(profile.organizationId);
      if (remoteBranches === null) {
        await signOutSupabase().catch(() => {});
        setErrorMessage(
          'Unable to verify active store branches for your organization due to a database or permission error. Please try again.'
        );
        setIsLoading(false);
        return;
      }

      const orgBranches = remoteBranches;
      const userBranchId = profile.branchId;
      const validBranch = userBranchId
        ? orgBranches.find((b) => b.id === userBranchId) || null
        : orgBranches.find((b) => b.isMainBranch) || (orgBranches.length > 0 ? orgBranches[0] : null);

      if (!validBranch || (validBranch.organizationId && validBranch.organizationId !== profile.organizationId)) {
        await signOutSupabase().catch(() => {});
        setErrorMessage(
          userBranchId
            ? 'Access Denied: Your assigned store branch is inactive or does not belong to your organization. Contact your organization administrator.'
            : 'Access Denied: No active store branch exists for your organization. Contact your organization administrator.'
        );
        setIsLoading(false);
        return;
      }

      const subLookup = await fetchOrganizationSubscriptionEntitlement(profile.organizationId);
      if (subLookup.lookupStatus === 'ERROR') {
        await signOutSupabase().catch(() => {});
        setErrorMessage(
          subLookup.entitlement.message ||
            'Unable to verify your organization subscription status due to a temporary service error. Please retry.'
        );
        setIsLoading(false);
        return;
      }

      // Check/register DB-backed single active session before completing login
      const sessRes = await registerCrossDeviceSession({ forceReplace: false });
      if (sessRes.status === 'CONFLICT') {
        setSessionConflict({
          existingSession: sessRes.existingSession,
          profile,
          validBranch,
          orgBranches,
          remoteOrg,
          entitlement: subLookup.entitlement,
        });
        setIsLoading(false);
        return;
      }
      if (sessRes.status === 'ERROR') {
        await signOutSupabase().catch(() => {});
        setErrorMessage(sessRes.error || 'Could not establish a secure session. Please retry.');
        setIsLoading(false);
        return;
      }

      if (orgBranches.length > 0) {
        offlineStore.setBranches(orgBranches);
      }

      if (remoteOrg) {
        offlineStore.setOrganization(remoteOrg, { fromServerSync: true });
      }

      offlineStore.setSubscriptionEntitlement(subLookup.entitlement);
      offlineStore.login(profile.id, validBranch.id, profile);
      setIsLoading(false);
      onLoginSuccess(profile.id, validBranch.id);
      if (subLookup.entitlement.entitled) {
        offlineStore.hydrateFromSupabase().catch((e) => console.warn('Supabase hydration error:', e));
      }
    } catch (err: any) {
      setErrorMessage(err.message || 'An unexpected authentication error occurred.');
      setIsLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setForgotError(null);
    setForgotSuccess(null);

    const targetEmail = (forgotEmail.trim() || email.trim()).toLowerCase();
    if (!targetEmail || !targetEmail.includes('@')) {
      setForgotError('Please provide a valid registered work email address.');
      return;
    }

    const cooldown = checkForgotPasswordCooldown(targetEmail);
    if (!cooldown.allowed) {
      setForgotError(`Please wait ${cooldown.retryAfterSeconds} seconds before requesting another reset link.`);
      return;
    }

    if (!isSupabaseConfigured()) {
      setForgotError('Password recovery service is unavailable. Please contact your system administrator.');
      return;
    }

    setForgotLoading(true);
    try {
      const res = await resetPasswordWithSupabase(targetEmail);
      if (res.success) {
        setForgotSuccess('If an account is registered for this email, password recovery instructions have been dispatched.');
        setTimeout(() => {
          setShowForgotModal(false);
          setForgotSuccess(null);
        }, 4000);
      } else {
        setForgotError(res.error || 'Failed to dispatch password recovery email.');
      }
    } catch (err: any) {
      setForgotError(err.message || 'An unexpected error occurred while requesting password reset.');
    } finally {
      setForgotLoading(false);
    }
  };

  return (
    <div className="h-full h-screen h-[100dvh] max-h-[100dvh] w-full bg-[#E6F7F2] antialiased font-sans overflow-y-auto overflow-x-hidden select-none fixed inset-0 flex flex-col justify-between">
      {/* Background Cityscape Illustration */}
      <LoginCityscapeBackground />

      {/* Main Content Area: Centered form positioned in the upper-middle region */}
      <div className="relative z-10 flex-1 flex flex-col items-center justify-start pt-14 sm:pt-20 md:pt-24 px-4 sm:px-6 max-w-4xl mx-auto w-full">
        <div className="mb-5 flex items-center justify-center">
          <BrandLogo
            src={brandLogoUrl}
            alt={activeOrg.tradeName || activeOrg.name || 'Whalecy'}
            className="w-12 h-12 rounded-xl object-contain shadow-sm"
          />
        </div>
        {/* Session Expiry / Recovery Notice */}
        {sessionNotice && !errorMessage && (
          <div
            role="status"
            className="w-full max-w-xl mb-4 p-3.5 bg-amber-50 border border-amber-200 text-amber-900 rounded-xl text-xs flex items-start justify-between gap-2.5 shadow-sm animate-in fade-in"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="leading-relaxed font-medium">{sessionNotice}</div>
            </div>
            {onDismissSessionNotice && (
              <button
                type="button"
                onClick={onDismissSessionNotice}
                className="slate-btn-icon text-amber-700 hover:text-amber-900 hover:bg-amber-100 p-1 shrink-0"
                aria-label="Dismiss notice"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

        {/* Error Alert */}
        {errorMessage && (
          <div
            role="alert"
            className="w-full max-w-xl mb-4 p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs flex items-start gap-2.5 shadow-sm animate-in fade-in"
          >
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <div className="leading-relaxed font-medium">{errorMessage}</div>
          </div>
        )}

        {/* Login Form: Horizontal inputs on desktop, vertical stack on mobile */}
        <div className="w-full max-w-2xl px-2 sm:px-4">
          <form onSubmit={handleSubmit} onKeyDown={handleKeyDown} className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* User Name / Email Input */}
              <div className="relative">
                <input
                  id="login-email"
                  type="text"
                  autoComplete="username email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="User Name"
                  className="w-full h-14 px-4 bg-white text-[#0B1D17] placeholder:text-[#7D8E88] rounded-[12px] border-0 shadow-sm focus:outline-none focus:ring-2 focus:ring-[#056958]/40 text-sm font-medium"
                />
              </div>

              {/* Password Input */}
              <div className="relative">
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password"
                  className="w-full h-14 px-4 pr-11 bg-white text-[#0B1D17] placeholder:text-[#7D8E88] rounded-[12px] border-0 shadow-sm focus:outline-none focus:ring-2 focus:ring-[#056958]/40 text-sm font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[#5B726B] hover:text-[#0B1D17] cursor-pointer p-1"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {capsLockActive && (
              <div className="text-xs text-amber-800 flex items-center gap-1 font-medium justify-center">
                <AlertCircle className="w-3.5 h-3.5" />
                <span>Caps Lock is ON</span>
              </div>
            )}

            {/* Login Button matching the exact reference specifications */}
            <div className="flex justify-center pt-2">
              <button
                type="submit"
                disabled={isLoading}
                className="slate-login-btn"
              >
                {isLoading ? (
                  <span className="flex items-center gap-2">
                    <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
                    <span>Signing in...</span>
                  </span>
                ) : (
                  <span>Login</span>
                )}
              </button>
            </div>
          </form>

          {/* Forgot Password trigger positioned directly below Login with configurable supporting message slot */}
          <div className="mt-4 flex flex-col items-center justify-center text-center space-y-1.5">
            <button
              type="button"
              onClick={() => {
                setShowForgotModal(true);
                setForgotEmail(email);
              }}
              className="text-xs text-[#056958] hover:underline font-semibold cursor-pointer"
            >
              Forgot password?
            </button>
            {resolvedSupportingMessage && (
              <p
                data-testid="forgot-password-supporting-message"
                className="text-[11px] text-[#3E564F] max-w-xs leading-relaxed"
              >
                {resolvedSupportingMessage}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* FORGOT PASSWORD MODAL */}
      {showForgotModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
        >
          <div className="bg-[#FFFFFF] rounded-xl max-w-sm w-full p-5 shadow-2xl border border-[#056958]/20 space-y-4 font-sans">
            <div className="flex items-center justify-between pb-2 border-b border-[#056958]/15">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-[#7FE0C7]/40 flex items-center justify-center text-[#056958]">
                  <Mail className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-[#056958]">
                  Reset Account Password
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowForgotModal(false);
                  setForgotError(null);
                  setForgotSuccess(null);
                }}
                className="slate-btn-icon p-1.5"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {forgotSuccess ? (
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800 font-medium flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                <span>{forgotSuccess}</span>
              </div>
            ) : (
              <form onSubmit={handleResetPassword} className="space-y-3.5 text-xs">
                <p className="text-[#3E564F] leading-relaxed">
                  Enter your registered enterprise email address. We will dispatch a secure password reset link via Supabase Auth.
                </p>

                <div>
                  <label htmlFor="forgot-email" className="font-semibold text-[#056958] block mb-1">
                    Registered Work Email
                  </label>
                  <input
                    id="forgot-email"
                    type="email"
                    required
                    value={forgotEmail}
                    onChange={(e) => setForgotEmail(e.target.value)}
                    placeholder="name@company.com"
                    className="w-full px-3 py-2 bg-white border border-[#056958]/20 rounded-lg text-xs text-[#0B1D17] focus:border-[#056958] focus:ring-1 focus:ring-[#056958] outline-none"
                  />
                </div>

                {forgotError && (
                  <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-[11px] flex items-start gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-600" />
                    <span>{forgotError}</span>
                  </div>
                )}

                <div className="flex items-center gap-2.5 pt-1">
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    isLoading={forgotLoading}
                    loadingText="Sending..."
                    className="flex-1 font-bold"
                  >
                    <span>Send Reset Link</span>
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setShowForgotModal(false);
                      setForgotError(null);
                      setForgotSuccess(null);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* EXISTING ACTIVE SESSION CONFLICT MODAL */}
      <ConfirmDialog
        isOpen={Boolean(sessionConflict)}
        title="Existing Session Detected"
        description={
          sessionConflict ? (
            <div className="space-y-2">
              <p className="font-medium text-[#0B1D17]">
                This account is currently active on another device.
              </p>
              <div className="p-2.5 rounded-lg bg-[#F4F8F6] border border-[#CBDAD4] text-[11px] space-y-1 text-[#3E564F]">
                <div>
                  <span className="font-semibold text-[#0B1D17]">Active Device:</span>{' '}
                  {sessionConflict.existingSession.deviceLabel || 'Another Device'}
                </div>
                {sessionConflict.existingSession.lastActivityAt && (
                  <div>
                    <span className="font-semibold text-[#0B1D17]">Last Activity:</span>{' '}
                    {new Date(sessionConflict.existingSession.lastActivityAt).toLocaleString()}
                  </div>
                )}
              </div>
              <p className="text-[11px] text-[#5B726B]">
                Continuing here will immediately revoke the existing session on that device.
              </p>
            </div>
          ) : null
        }
        confirmLabel="Close Existing Session & Continue Here"
        cancelLabel="Cancel / Keep Existing Session"
        confirmVariant="primary"
        isLoading={isLoading}
        icon={<ShieldCheck className="w-4 h-4" />}
        onConfirm={async () => {
          if (!sessionConflict) return;
          setIsLoading(true);
          setErrorMessage(null);
          const pending = sessionConflict;
          try {
            const replaceRes = await registerCrossDeviceSession({ forceReplace: true });
            if (replaceRes.status === 'ERROR') {
              await signOutSupabase().catch(() => {});
              setSessionConflict(null);
              setErrorMessage(replaceRes.error || 'Could not replace existing session. Please try again.');
              setIsLoading(false);
              return;
            }
            if (pending.orgBranches.length > 0) {
              offlineStore.setBranches(pending.orgBranches);
            }
            if (pending.remoteOrg) {
              offlineStore.setOrganization(pending.remoteOrg, { fromServerSync: true });
            }
            offlineStore.setSubscriptionEntitlement(pending.entitlement);
            offlineStore.login(pending.profile.id, pending.validBranch.id, pending.profile);
            setSessionConflict(null);
            setIsLoading(false);
            onLoginSuccess(pending.profile.id, pending.validBranch.id);
            if (pending.entitlement?.entitled) {
              offlineStore.hydrateFromSupabase().catch((e) => console.warn('Supabase hydration error:', e));
            }
          } catch (err: any) {
            await signOutSupabase().catch(() => {});
            setSessionConflict(null);
            setErrorMessage(err?.message || 'Failed to transfer active session.');
            setIsLoading(false);
          }
        }}
        onCancel={async () => {
          setSessionConflict(null);
          setIsLoading(false);
          await signOutSupabase({ scope: 'local' }).catch(() => {});
          setErrorMessage('Sign-in cancelled. Your existing session on the other device remains active.');
        }}
      />
    </div>
  );
};
