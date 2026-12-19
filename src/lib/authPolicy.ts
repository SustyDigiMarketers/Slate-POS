/**
 * SLATE POS — Password Policy, Recovery Redirect Allowlist & Recovery URL Parser
 * Central security helper shared across frontend, backend API, and Tauri 2 desktop runtime.
 */

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;
export const DESKTOP_RECOVERY_REDIRECT_URL = 'slatepos://auth/callback';

export interface PasswordValidationChecks {
  minLength: boolean;
  maxLength: boolean;
  hasUpper: boolean;
  hasLower: boolean;
  hasDigit: boolean;
  hasSpecial: boolean;
  noEdgeWhitespace: boolean;
  distinctFromCurrent: boolean;
}

export interface PasswordValidationResult {
  valid: boolean;
  checks: PasswordValidationChecks;
  errors: string[];
}

export function validatePasswordStrength(
  password: string,
  options?: { currentPassword?: string }
): PasswordValidationResult {
  const pwd = typeof password === 'string' ? password : '';
  const checks: PasswordValidationChecks = {
    minLength: pwd.length >= MIN_PASSWORD_LENGTH,
    maxLength: pwd.length <= MAX_PASSWORD_LENGTH,
    hasUpper: /[A-Z]/.test(pwd),
    hasLower: /[a-z]/.test(pwd),
    hasDigit: /[0-9]/.test(pwd),
    hasSpecial: /[^A-Za-z0-9\s]/.test(pwd),
    noEdgeWhitespace: pwd.length === 0 ? false : pwd === pwd.trim(),
    distinctFromCurrent:
      options?.currentPassword !== undefined
        ? pwd.length > 0 && pwd !== options.currentPassword
        : true,
  };

  const errors: string[] = [];
  if (!checks.minLength) {
    errors.push(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
  }
  if (!checks.maxLength) {
    errors.push(`Password must not exceed ${MAX_PASSWORD_LENGTH} characters.`);
  }
  if (!checks.noEdgeWhitespace && pwd.length > 0) {
    errors.push('Password must not start or end with spaces.');
  }
  if (!checks.hasUpper) {
    errors.push('Include at least one uppercase letter (A-Z).');
  }
  if (!checks.hasLower) {
    errors.push('Include at least one lowercase letter (a-z).');
  }
  if (!checks.hasDigit) {
    errors.push('Include at least one number (0-9).');
  }
  if (!checks.hasSpecial) {
    errors.push('Include at least one special character (e.g., !@#$%^&*).');
  }
  if (!checks.distinctFromCurrent) {
    errors.push('New password must be different from your current password.');
  }

  return {
    valid: errors.length === 0,
    checks,
    errors,
  };
}

function getEnvSetting(key: string): string | undefined {
  try {
    if (typeof import.meta !== 'undefined' && (import.meta as any).env?.[key]) {
      return String((import.meta as any).env[key]);
    }
  } catch {
    // ignore
  }
  if (typeof process !== 'undefined' && process.env?.[key]) {
    return String(process.env[key]);
  }
  return undefined;
}

export function isSlateVercelOrigin(hostname: string): boolean {
  return /^([a-z0-9_-]+--)?slate-pos(-[a-z0-9_-]+)?\.vercel\.app$/i.test(hostname);
}

export function isAllowedRecoveryRedirectUrl(
  candidateUrl: string | undefined | null,
  extraAllowedBaseUrls: string[] = []
): boolean {
  if (!candidateUrl || typeof candidateUrl !== 'string') return false;
  const trimmed = candidateUrl.trim();
  if (!trimmed || trimmed.length > 512) return false;

  // Reject control chars, userinfo (@), or protocol-relative paths
  if (/[\r\n\0\\]/.test(trimmed) || trimmed.startsWith('//')) return false;

  // Exact desktop deep-link allowlist
  if (
    trimmed === DESKTOP_RECOVERY_REDIRECT_URL ||
    trimmed === `${DESKTOP_RECOVERY_REDIRECT_URL}#reset-password`
  ) {
    return true;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.username || parsed.password) {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1';
  const isLocalTauriHost = host === 'tauri.localhost';

  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && (isLoopback || isLocalTauriHost))) {
    return false;
  }

  // Must stay strictly on root or /reset-password path
  if (parsed.pathname !== '/' && parsed.pathname !== '/reset-password') {
    return false;
  }

  // Allow current browser origin when running in browser
  if (typeof window !== 'undefined' && window.location?.origin) {
    try {
      const current = new URL(window.location.origin);
      if (parsed.origin === current.origin) {
        return true;
      }
    } catch {
      // ignore
    }
  }

  if (isLoopback) {
    return true;
  }

  if (isSlateVercelOrigin(host)) {
    return true;
  }

  if (host.endsWith('.run.app') && (host.startsWith('ais-dev-') || host.startsWith('ais-pre-'))) {
    return true;
  }

  const configuredCandidates = [
    getEnvSetting('APP_URL'),
    getEnvSetting('VITE_APP_URL'),
    getEnvSetting('VERCEL_PROJECT_PRODUCTION_URL')
      ? `https://${getEnvSetting('VERCEL_PROJECT_PRODUCTION_URL')}`
      : undefined,
    getEnvSetting('VERCEL_URL') ? `https://${getEnvSetting('VERCEL_URL')}` : undefined,
    ...extraAllowedBaseUrls,
  ].filter(Boolean) as string[];

  for (const base of configuredCandidates) {
    try {
      const allowedOrigin = new URL(base.startsWith('http') ? base : `https://${base}`).origin;
      if (parsed.origin === allowedOrigin) {
        return true;
      }
    } catch {
      // ignore malformed env entries
    }
  }

  return false;
}

export function resolveAllowedAuthRedirectUrl(options?: {
  targetPlatform?: 'WEB' | 'DESKTOP';
  preferredOrigin?: string;
}): string | undefined {
  if (options?.targetPlatform === 'DESKTOP') {
    return DESKTOP_RECOVERY_REDIRECT_URL;
  }

  if (typeof window !== 'undefined') {
    const isTauriEnv =
      Boolean((window as any).__TAURI_INTERNALS__) ||
      window.location?.protocol === 'tauri:' ||
      window.location?.hostname === 'tauri.localhost';

    if (isTauriEnv && options?.targetPlatform !== 'WEB') {
      return DESKTOP_RECOVERY_REDIRECT_URL;
    }

    if (window.location?.origin) {
      const candidate = `${window.location.origin}/#reset-password`;
      if (isAllowedRecoveryRedirectUrl(candidate)) {
        return candidate;
      }
    }
  }

  const envUrl = getEnvSetting('VITE_APP_URL') || getEnvSetting('APP_URL');
  if (envUrl) {
    try {
      const parsed = new URL(envUrl.startsWith('http') ? envUrl : `https://${envUrl}`);
      const candidate = `${parsed.origin}/#reset-password`;
      if (isAllowedRecoveryRedirectUrl(candidate, [parsed.origin])) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }

  if (options?.preferredOrigin) {
    try {
      const parsed = new URL(options.preferredOrigin);
      const candidate = `${parsed.origin}/#reset-password`;
      if (isAllowedRecoveryRedirectUrl(candidate)) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }

  return undefined;
}

export interface ParsedRecoveryUrlState {
  isRecoveryContext: boolean;
  hasError: boolean;
  errorCode?: string;
  errorMessage?: string;
  pkceCode?: string;
  tokenHash?: string;
  accessToken?: string;
  refreshToken?: string;
  tokenType?: string;
}

export function mapRecoveryErrorMessage(errorCode?: string, rawDescription?: string): string {
  const code = String(errorCode || '').toLowerCase();
  const desc = String(rawDescription || '').toLowerCase();

  if (code === 'otp_expired' || desc.includes('expired')) {
    return 'This password reset link has expired. Please request a new password reset link from the login page.';
  }
  if (
    code === 'access_denied' ||
    code === 'invalid_grant' ||
    desc.includes('invalid') ||
    desc.includes('already been used') ||
    desc.includes('consumed')
  ) {
    return 'This password reset link is invalid or has already been used. Please request a fresh reset link.';
  }
  if (rawDescription) {
    return 'Unable to verify password recovery link. Please request a new reset email.';
  }
  return 'Password recovery link is invalid or expired. Please request a new reset link.';
}

export function parseRecoveryUrlState(
  urlOrLocation: string | { pathname?: string; search?: string; hash?: string }
): ParsedRecoveryUrlState {
  let pathname = '';
  let search = '';
  let hash = '';

  if (typeof urlOrLocation === 'string') {
    try {
      // Support custom schemes like slatepos://auth/callback?...#...
      const normalized = urlOrLocation.replace(/^slatepos:\/\//i, 'https://slatepos.local/');
      const parsed = new URL(normalized);
      pathname = parsed.pathname || '';
      search = parsed.search || '';
      hash = parsed.hash || '';
    } catch {
      return { isRecoveryContext: false, hasError: false };
    }
  } else {
    pathname = urlOrLocation.pathname || '';
    search = urlOrLocation.search || '';
    hash = urlOrLocation.hash || '';
  }

  const searchParams = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const hashBody = hash.startsWith('#') ? hash.slice(1) : hash;
  // Support hashes like "#reset-password" or "#access_token=...&type=recovery" or "#reset-password&error=..."
  const hashQueryString = hashBody.includes('=')
    ? hashBody.replace(/^reset-password[&?]?/i, '')
    : '';
  const hashParams = new URLSearchParams(hashQueryString);

  const errorCode =
    hashParams.get('error_code') ||
    searchParams.get('error_code') ||
    hashParams.get('error') ||
    searchParams.get('error') ||
    undefined;
  const errorDescription =
    hashParams.get('error_description') ||
    searchParams.get('error_description') ||
    undefined;

  const tokenType =
    hashParams.get('type') || searchParams.get('type') || undefined;
  const pkceCode = searchParams.get('code') || undefined;
  const tokenHash = searchParams.get('token_hash') || hashParams.get('token_hash') || undefined;
  const accessToken = hashParams.get('access_token') || undefined;
  const refreshToken = hashParams.get('refresh_token') || undefined;

  const isRecoveryRoute =
    hashBody.toLowerCase().includes('reset-password') ||
    pathname.toLowerCase().includes('/reset-password') ||
    pathname.toLowerCase().includes('/auth/callback') ||
    tokenType === 'recovery' ||
    Boolean(tokenHash && tokenType === 'recovery') ||
    Boolean(pkceCode);

  if (!isRecoveryRoute && !errorCode) {
    return { isRecoveryContext: false, hasError: false };
  }

  if (errorCode) {
    return {
      isRecoveryContext: true,
      hasError: true,
      errorCode,
      errorMessage: mapRecoveryErrorMessage(errorCode, errorDescription),
    };
  }

  return {
    isRecoveryContext: true,
    hasError: false,
    pkceCode,
    tokenHash,
    accessToken,
    refreshToken,
    tokenType,
  };
}

export function scrubRecoveryParamsFromUrl(): void {
  if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') {
    return;
  }
  try {
    window.history.replaceState(null, '', '/');
  } catch {
    // ignore restricted history environments
  }
}

// Client-side rate limit helper to avoid accidental spam clicks on Forgot Password
const forgotPasswordCooldownMap = new Map<string, number>();

export function checkForgotPasswordCooldown(
  email: string,
  cooldownMs: number = 60_000
): { allowed: boolean; retryAfterSeconds: number } {
  const normalized = String(email || '').trim().toLowerCase() || '__default__';
  const now = Date.now();
  const lastAt = forgotPasswordCooldownMap.get(normalized) || 0;
  const remaining = cooldownMs - (now - lastAt);
  if (remaining > 0) {
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil(remaining / 1000),
    };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export function markForgotPasswordRequested(email: string): void {
  const normalized = String(email || '').trim().toLowerCase() || '__default__';
  forgotPasswordCooldownMap.set(normalized, Date.now());
}

export function resetForgotPasswordCooldownForTests(): void {
  forgotPasswordCooldownMap.clear();
}
