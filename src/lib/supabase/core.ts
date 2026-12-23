/**
 * SLATE POS — Supabase Core Client, Tenant-Scoped Query Cache, Deduplication & Pagination
 */

import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { UserProfile, UserRole } from '../../types';
import { toLegacyPermissions } from '../permissions';
import { SELECT_COLUMNS } from './columns';
import {
  checkForgotPasswordCooldown,
  isAllowedRecoveryRedirectUrl,
  markForgotPasswordRequested,
  parseRecoveryUrlState,
  resolveAllowedAuthRedirectUrl,
  scrubRecoveryParamsFromUrl,
  validatePasswordStrength,
} from '../authPolicy';
import { getClientRequestSource, resolveApiUrl } from '../apiUrl';

const unavailableSchemaTables = new Set<string>();

export function isTableMarkedUnavailable(table: string): boolean {
  return unavailableSchemaTables.has(table);
}

export function resetUnavailableSchemaTables(): void {
  unavailableSchemaTables.clear();
}

export function handleSchemaTableError(table: string, err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || err.details || '').toLowerCase();
  const isMissing =
    code === 'PGRST205' ||
    code === '42P01' ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache') ||
    msg.includes('does not exist') ||
    Number(err.status) === 404;
  if (isMissing) {
    if (!unavailableSchemaTables.has(table)) {
      unavailableSchemaTables.add(table);
      console.warn(
        `[WHALECY] Supabase table "${table}" is not yet in schema cache (HTTP 404 / PGRST205). Run pending SQL migrations and NOTIFY pgrst, 'reload schema'. Suppressing duplicate fetches for this session.`
      );
    }
    return true;
  }
  return false;
}

export function sanitizeBranchIdForDb(branchId: string | null | undefined): string | null {
  if (!branchId) return null;
  const trimmed = String(branchId).trim();
  if (!trimmed || trimmed === 'ALL' || trimmed === 'main-branch') return null;
  return trimmed;
}

const getEnvVar = (key: string): string | undefined => {
  try {
    if (typeof import.meta !== 'undefined' && (import.meta as any).env && (import.meta as any).env[key]) {
      return (import.meta as any).env[key];
    }
  } catch {
    // import.meta.env not available in this runtime
  }
  if (typeof process !== 'undefined' && process.env && process.env[key]) {
    return process.env[key];
  }
  return undefined;
};

const CLIENT_PLACEHOLDER_PATTERNS = [
  'placeholder',
  'your-supabase',
  'your-project',
  'your_anon_key',
  'changeme',
  'example.com',
];

function stripQuotesAndTrim(val: string | undefined): string | undefined {
  if (!val) return undefined;
  let s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s || undefined;
}

function isPlaceholderConfigValue(val: string | undefined): boolean {
  if (!val) return true;
  const lower = val.toLowerCase();
  return CLIENT_PLACEHOLDER_PATTERNS.some((pattern) => lower.includes(pattern));
}

function isAccidentalServiceRoleKey(key: string): boolean {
  if (key.startsWith('sb_secret_')) return true;
  const parts = key.split('.');
  if (parts.length !== 3 || !parts[0].startsWith('eyJ')) return false;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json =
      typeof atob === 'function'
        ? atob(base64)
        : typeof Buffer !== 'undefined'
          ? Buffer.from(parts[1], 'base64url').toString('utf8')
          : '';
    if (!json) return false;
    const payload = JSON.parse(json);
    return payload?.role === 'service_role';
  } catch {
    return false;
  }
}

export function sanitizeSupabaseUrl(rawUrl: string | undefined): string | undefined {
  const cleaned = stripQuotesAndTrim(rawUrl);
  if (!cleaned || isPlaceholderConfigValue(cleaned)) return undefined;

  const stripped = cleaned
    .replace(/\/(rest|auth|realtime|storage|functions)\/v1\/?$/i, '')
    .replace(/\/+$/, '');

  try {
    const parsed = new URL(stripped);
    const host = parsed.hostname.toLowerCase();
    const isLocalHost = host === 'localhost' || host === '127.0.0.1';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalHost)) {
      return undefined;
    }
    if (parsed.username || parsed.password || isPlaceholderConfigValue(host)) {
      return undefined;
    }
    const pathPart = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : '';
    return `${parsed.origin}${pathPart}`;
  } catch {
    return undefined;
  }
}

export function getSupabaseProjectRef(): string | null {
  const url = sanitizeSupabaseUrl(getEnvVar('VITE_SUPABASE_URL') || getEnvVar('SUPABASE_URL'));
  if (!url) return null;
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.endsWith('.supabase.co')) {
      const ref = host.slice(0, -'.supabase.co'.length);
      return ref && !ref.includes('.') ? ref : null;
    }
    return null;
  } catch {
    return null;
  }
}

export function getSupabaseKey(): string | undefined {
  const candidates = [
    stripQuotesAndTrim(getEnvVar('VITE_SUPABASE_ANON_KEY')),
    stripQuotesAndTrim(getEnvVar('VITE_SUPABASE_PUBLISHABLE_KEY')),
    stripQuotesAndTrim(getEnvVar('SUPABASE_ANON_KEY')),
    stripQuotesAndTrim(getEnvVar('SUPABASE_PUBLISHABLE_KEY')),
  ];

  for (const key of candidates) {
    if (!key || key.length <= 10 || isPlaceholderConfigValue(key)) continue;
    if (isAccidentalServiceRoleKey(key)) continue;
    return key;
  }
  return undefined;
}

let clientInstance: SupabaseClient | null = null;
let currentClientUrl: string | undefined = undefined;
let currentClientKey: string | undefined = undefined;

export function isSupabaseConfigured(): boolean {
  const url = sanitizeSupabaseUrl(getEnvVar('VITE_SUPABASE_URL') || getEnvVar('SUPABASE_URL'));
  const key = getSupabaseKey();
  return Boolean(url && key);
}

export function getSupabaseConfigStatus(): {
  isConfigured: boolean;
  hasUrl: boolean;
  hasKey: boolean;
  projectRef: string | null;
  message: string;
} {
  const url = sanitizeSupabaseUrl(getEnvVar('VITE_SUPABASE_URL') || getEnvVar('SUPABASE_URL'));
  const key = getSupabaseKey();
  const hasUrl = Boolean(url);
  const hasKey = Boolean(key);
  const isConfigured = hasUrl && hasKey;
  let message = 'Supabase PostgreSQL connected';
  if (!hasUrl && !hasKey) {
    message = 'VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (or VITE_SUPABASE_PUBLISHABLE_KEY) are missing in environment.';
  } else if (!hasUrl) {
    message = 'VITE_SUPABASE_URL is not configured or contains invalid URL/path.';
  } else if (!hasKey) {
    message = 'VITE_SUPABASE_ANON_KEY (or VITE_SUPABASE_PUBLISHABLE_KEY) is missing or invalid.';
  }
  return { isConfigured, hasUrl, hasKey, projectRef: getSupabaseProjectRef(), message };
}

export function getSupabase(): SupabaseClient | null {
  if (!isSupabaseConfigured()) {
    return null;
  }

  const url = sanitizeSupabaseUrl(getEnvVar('VITE_SUPABASE_URL') || getEnvVar('SUPABASE_URL'))!;
  const key = getSupabaseKey()!;

  if (!clientInstance || currentClientUrl !== url || currentClientKey !== key) {
    clientInstance = createClient(url, key, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
      db: {
        schema: 'public',
      },
    });
    currentClientUrl = url;
    currentClientKey = key;
  }

  return clientInstance;
}

// ============================================================================
// TENANT-SCOPED & BRANCH-SCOPED TTL QUERY CACHE + IN-FLIGHT DEDUPLICATION
// ============================================================================

export interface PaginatedQueryOptions {
  page?: number;
  pageSize?: number;
  organizationId?: string;
  branchId?: string;
  search?: string;
  status?: string;
  itemType?: 'ALL' | 'PRODUCT' | 'SERVICE';
  signal?: AbortSignal;
  forceRefresh?: boolean;
}

export interface PaginatedResult<T> {
  items: T[];
  totalCount: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  fromCache?: boolean;
}

export function buildPaginationRange(page?: number, pageSize?: number): {
  page: number;
  pageSize: number;
  from: number;
  to: number;
} {
  const safePage = Number.isFinite(page) && Number(page) >= 1 ? Math.floor(Number(page)) : 1;
  const safePageSize = Number.isFinite(pageSize) && Number(pageSize) >= 1 ? Math.min(250, Math.floor(Number(pageSize))) : 50;
  const from = (safePage - 1) * safePageSize;
  const to = from + safePageSize - 1;
  return { page: safePage, pageSize: safePageSize, from, to };
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const DEFAULT_CACHE_TTL_MS = 15_000;
const MAX_CACHE_ENTRIES = 250;
const queryCache = new Map<string, CacheEntry<any>>();
const inFlightRequests = new Map<string, Promise<any>>();

let activeTenantCacheScope = 'anon';

export function setActiveSupabaseCacheScope(organizationId?: string): void {
  const normalized = (organizationId || '').trim() || 'anon';
  if (normalized !== activeTenantCacheScope) {
    activeTenantCacheScope = normalized;
    clearAllSupabaseQueryCache();
  }
}

export function buildTenantCacheKey(params: {
  namespace: string;
  organizationId?: string;
  branchId?: string;
  key?: string;
}): string {
  const org = (params.organizationId || activeTenantCacheScope || 'anon').trim();
  const branch = (params.branchId || 'ALL').trim() || 'ALL';
  const suffix = (params.key || 'default').trim();
  return `${org}::${branch}::${params.namespace}::${suffix}`;
}

export function clearAllSupabaseQueryCache(): void {
  queryCache.clear();
  inFlightRequests.clear();
}

export function invalidateTenantCache(organizationId?: string, namespace?: string): void {
  const orgPrefix = organizationId ? `${organizationId.trim()}::` : '';
  for (const cacheKey of Array.from(queryCache.keys())) {
    if (orgPrefix && !cacheKey.startsWith(orgPrefix)) continue;
    if (namespace && !cacheKey.includes(`::${namespace}::`)) continue;
    queryCache.delete(cacheKey);
  }
  for (const inflightKey of Array.from(inFlightRequests.keys())) {
    if (orgPrefix && !inflightKey.startsWith(orgPrefix)) continue;
    if (namespace && !inflightKey.includes(`::${namespace}::`)) continue;
    inFlightRequests.delete(inflightKey);
  }
}

function setBoundedCacheEntry<T>(key: string, value: T, ttlMs: number): void {
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    if (oldestKey) queryCache.delete(oldestKey);
  }
  queryCache.set(key, {
    value,
    expiresAt: Date.now() + ttlMs,
  });
}

export async function cachedTenantQuery<T>(params: {
  namespace: string;
  organizationId?: string;
  branchId?: string;
  key?: string;
  ttlMs?: number;
  signal?: AbortSignal;
  forceRefresh?: boolean;
  fetcher: () => Promise<T | null>;
}): Promise<T | null> {
  if (params.signal?.aborted) {
    return null;
  }

  const cacheKey = buildTenantCacheKey({
    namespace: params.namespace,
    organizationId: params.organizationId,
    branchId: params.branchId,
    key: params.key,
  });

  if (!params.forceRefresh) {
    const hit = queryCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.value as T;
    }
  }

  const existingPromise = inFlightRequests.get(cacheKey);
  if (existingPromise) {
    return existingPromise as Promise<T | null>;
  }

  const ttlMs = params.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  const promise = (async () => {
    try {
      const result = await params.fetcher();
      if (result !== null && result !== undefined && !params.signal?.aborted) {
        setBoundedCacheEntry(cacheKey, result, ttlMs);
      }
      return result;
    } finally {
      inFlightRequests.delete(cacheKey);
    }
  })();

  inFlightRequests.set(cacheKey, promise);
  return promise;
}

export function getQueryCacheStats(): { entries: number; inFlight: number } {
  return {
    entries: queryCache.size,
    inFlight: inFlightRequests.size,
  };
}

// ============================================================================
// SUPABASE AUTHENTICATION SERVICE
// ============================================================================

export async function signInWithSupabase(
  email: string,
  password: string
): Promise<{ success: boolean; error?: string; user?: any; session?: any }> {
  const supabase = getSupabase();
  if (!supabase) {
    const status = getSupabaseConfigStatus();
    return {
      success: false,
      error: `Authentication service is unavailable. ${status.message}`,
    };
  }

  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    if (error) {
      let msg = error.message;
      if (error.status === 400 || msg.toLowerCase().includes('invalid login credentials')) {
        msg = 'Invalid email or password. Please verify your credentials and try again.';
      } else if (msg.toLowerCase().includes('email not confirmed')) {
        msg = 'Your email address has not been confirmed. Please check your inbox or Supabase project settings.';
      } else if (msg.toLowerCase().includes('invalid path')) {
        msg = 'Invalid Supabase API endpoint configuration. Please verify VITE_SUPABASE_URL in project settings (must not include /rest/v1 subpath).';
      }
      return { success: false, error: msg };
    }
    return { success: true, user: data.user, session: data.session };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to authenticate with Supabase' };
  }
}

export async function signUpWithSupabase(
  email: string,
  password: string,
  fullName: string
): Promise<{ success: boolean; error?: string; user?: any; session?: any }> {
  const supabase = getSupabase();
  if (!supabase) {
    return {
      success: false,
      error: 'Supabase authentication service is not configured.',
    };
  }

  try {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { name: fullName },
      },
    });

    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true, user: data.user, session: data.session };
  } catch (err: any) {
    return { success: false, error: err.message || 'Registration failed' };
  }
}

export async function signOutSupabase(options?: {
  scope?: 'local' | 'global' | 'others';
}): Promise<{ success: boolean; error?: string }> {
  if (options?.scope !== 'others') {
    clearAllSupabaseQueryCache();
  }
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { error } = await supabase.auth.signOut(
        options?.scope ? { scope: options.scope } : { scope: 'local' }
      );
      if (error) {
        return { success: false, error: error.message };
      }
      return { success: true };
    } catch (err: any) {
      console.warn('Supabase sign out error', err);
      return { success: false, error: err.message };
    }
  }
  return { success: true };
}

export async function resetPasswordWithSupabase(
  email: string,
  options?: { redirectTo?: string; targetPlatform?: 'WEB' | 'DESKTOP' }
): Promise<{ success: boolean; error?: string; rateLimited?: boolean }> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return {
      success: false,
      error: 'Please enter a valid work email address.',
    };
  }

  const cooldown = checkForgotPasswordCooldown(cleanEmail);
  if (!cooldown.allowed) {
    return {
      success: false,
      rateLimited: true,
      error: `Please wait ${cooldown.retryAfterSeconds}s before requesting another reset link.`,
    };
  }

  const supabase = getSupabase();
  if (!supabase) {
    return {
      success: false,
      error: 'Supabase authentication service is not configured.',
    };
  }

  try {
    const candidateRedirect =
      options?.redirectTo ||
      resolveAllowedAuthRedirectUrl({ targetPlatform: options?.targetPlatform });

    if (candidateRedirect && !isAllowedRecoveryRedirectUrl(candidateRedirect)) {
      return {
        success: false,
        error: 'Blocked unsafe password recovery redirect target.',
      };
    }

    markForgotPasswordRequested(cleanEmail);

    const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
      redirectTo: candidateRedirect,
    });
    if (error) {
      const msg = String(error.message || '').toLowerCase();
      if (error.status === 429 || msg.includes('rate limit') || msg.includes('too many requests')) {
        return {
          success: false,
          rateLimited: true,
          error: 'Too many recovery requests. Please wait a few minutes and try again.',
        };
      }
      console.warn('Supabase password reset notice:', error.message);
    }
    return { success: true };
  } catch (err: any) {
    console.warn('Supabase password reset error');
    return { success: true };
  }
}

export async function verifyAndConsumeRecoverySession(
  rawUrlOrLocation?: string | { pathname?: string; search?: string; hash?: string }
): Promise<{ valid: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) {
    return { valid: false, error: 'Authentication service is not configured.' };
  }

  const target =
    rawUrlOrLocation ??
    (typeof window !== 'undefined'
      ? {
          pathname: window.location.pathname,
          search: window.location.search,
          hash: window.location.hash,
        }
      : '');

  const parsed = parseRecoveryUrlState(target);
  if (parsed.hasError) {
    scrubRecoveryParamsFromUrl();
    return {
      valid: false,
      error:
        parsed.errorMessage ||
        'This password reset link is invalid or has expired. Please request a new reset link.',
    };
  }

  try {
    if (parsed.pkceCode) {
      const { error } = await supabase.auth.exchangeCodeForSession(parsed.pkceCode);
      scrubRecoveryParamsFromUrl();
      if (error) {
        return {
          valid: false,
          error: 'This password reset link is invalid, expired, or has already been used.',
        };
      }
    } else if (parsed.tokenHash && parsed.tokenType === 'recovery') {
      const { error } = await supabase.auth.verifyOtp({
        token_hash: parsed.tokenHash,
        type: 'recovery',
      });
      scrubRecoveryParamsFromUrl();
      if (error) {
        return {
          valid: false,
          error: 'This password reset link is invalid, expired, or has already been used.',
        };
      }
    } else if (parsed.accessToken && parsed.refreshToken) {
      const { error } = await supabase.auth.setSession({
        access_token: parsed.accessToken,
        refresh_token: parsed.refreshToken,
      });
      scrubRecoveryParamsFromUrl();
      if (error) {
        return {
          valid: false,
          error: 'This password reset link is invalid, expired, or has already been used.',
        };
      }
    }

    const [{ data: sessionData }, { data: userData, error: userErr }] = await Promise.all([
      supabase.auth.getSession(),
      supabase.auth.getUser(),
    ]);

    if (userErr || !sessionData?.session || !userData?.user) {
      return {
        valid: false,
        error:
          'No active password recovery session was found. The link may have expired or already been used.',
      };
    }

    return { valid: true };
  } catch {
    return {
      valid: false,
      error: 'Unable to validate your password recovery link. Please request a new reset email.',
    };
  }
}

export async function updateUserPassword(
  newPassword: string,
  options?: { revokeOtherSessions?: boolean }
): Promise<{ success: boolean; error?: string; auditLogged?: boolean }> {
  const policy = validatePasswordStrength(newPassword);
  if (!policy.valid) {
    return {
      success: false,
      error: policy.errors[0] || 'Password does not meet security policy requirements.',
    };
  }

  const supabase = getSupabase();
  if (!supabase) {
    return {
      success: false,
      error: 'Supabase authentication service is not configured.',
    };
  }

  try {
    const [{ data: sessionData, error: sessionErr }, { data: userData, error: userErr }] =
      await Promise.all([supabase.auth.getSession(), supabase.auth.getUser()]);

    if (sessionErr || userErr || !sessionData?.session?.access_token || !userData?.user) {
      return {
        success: false,
        error: 'Recovery or login session expired. Please request a fresh password reset link.',
      };
    }

    if (typeof fetch !== 'function') {
      return {
        success: false,
        error: 'Network fetch runtime unavailable for password recovery verification.',
      };
    }

    const shouldRevoke = options?.revokeOtherSessions !== false;
    const res = await fetch(resolveApiUrl('/api/auth-security'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sessionData.session.access_token}`,
      },
      body: JSON.stringify({
        action: 'COMPLETE_RECOVERY_PASSWORD',
        newPassword,
        revokeOtherSessions: shouldRevoke,
        requestSource: getClientRequestSource(),
      }),
    });

    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        success: false,
        error: json.message || json.error || 'Failed to update password from recovery session.',
      };
    }

    if (shouldRevoke) {
      await supabase.auth.signOut({ scope: 'others' }).catch(() => {});
    }

    scrubRecoveryParamsFromUrl();
    return { success: true, auditLogged: Boolean(json.auditLogged) };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to update user password.' };
  }
}

export async function changePasswordWithVerification(params: {
  currentPassword: string;
  newPassword: string;
  revokeOtherSessions?: boolean;
}): Promise<{ success: boolean; error?: string; auditLogged?: boolean }> {
  if (!params.currentPassword) {
    return { success: false, error: 'Please enter your current password to verify your identity.' };
  }

  const policy = validatePasswordStrength(params.newPassword, {
    currentPassword: params.currentPassword,
  });
  if (!policy.valid) {
    return {
      success: false,
      error: policy.errors[0] || 'New password does not meet security requirements.',
    };
  }

  const supabase = getSupabase();
  if (!supabase) {
    return {
      success: false,
      error: 'Supabase authentication service is not configured.',
    };
  }

  try {
    const [{ data: sessionData, error: sessionErr }, { data: currentAuth, error: userErr }] =
      await Promise.all([supabase.auth.getSession(), supabase.auth.getUser()]);

    if (sessionErr || userErr || !sessionData?.session?.access_token || !currentAuth?.user?.email) {
      return {
        success: false,
        error: 'Active session expired. Please sign in again before changing your password.',
      };
    }

    if (typeof fetch !== 'function') {
      return {
        success: false,
        error: 'Network fetch runtime unavailable for password change verification.',
      };
    }

    const shouldRevoke = params.revokeOtherSessions !== false;
    const res = await fetch(resolveApiUrl('/api/auth-security'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sessionData.session.access_token}`,
      },
      body: JSON.stringify({
        action: 'CHANGE_PASSWORD',
        currentPassword: params.currentPassword,
        newPassword: params.newPassword,
        revokeOtherSessions: shouldRevoke,
        requestSource: getClientRequestSource(),
      }),
    });

    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        success: false,
        error: json.message || json.error || 'Failed to update password.',
      };
    }

    if (shouldRevoke) {
      await supabase.auth.signOut({ scope: 'others' }).catch(() => {});
    }

    return { success: true, auditLogged: Boolean(json.auditLogged) };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'An unexpected error occurred while updating your password.',
    };
  }
}

export async function requestAdminPasswordReset(params: {
  targetProfileId: string;
  targetPlatform?: 'WEB' | 'DESKTOP';
}): Promise<{ success: boolean; message?: string; error?: string }> {
  try {
    const { session } = await getSupabaseSession();
    if (!session?.access_token) {
      return {
        success: false,
        error: 'Authentication session missing. Please sign in again.',
      };
    }

    const res = await fetch(resolveApiUrl('/api/auth-security'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({
        action: 'ADMIN_RESET_PASSWORD',
        targetProfileId: params.targetProfileId,
        targetPlatform: params.targetPlatform || (getClientRequestSource() === 'DESKTOP_TAURI' ? 'DESKTOP' : 'WEB'),
        requestSource: getClientRequestSource(),
      }),
    });

    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        success: false,
        error: json.message || json.error || 'Unable to dispatch password reset email.',
      };
    }

    return {
      success: true,
      message:
        json.message ||
        'If the staff profile is eligible, password recovery instructions have been sent.',
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Network error while requesting admin password reset.',
    };
  }
}

export async function getSupabaseSession(): Promise<{ session: any; user: any; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) {
    return { session: null, user: null, error: 'Supabase not configured' };
  }

  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) {
      return { session: null, user: null, error: error.message };
    }
    return { session: data.session, user: data.session?.user || null };
  } catch (err: any) {
    return { session: null, user: null, error: err.message };
  }
}

export function subscribeToAuthChanges(
  callback: (event: string, session: any) => void
): () => void {
  const supabase = getSupabase();
  if (!supabase) {
    return () => {};
  }

  try {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      callback(event, session);
    });

    return () => {
      subscription?.unsubscribe();
    };
  } catch (err) {
    console.warn('Failed to subscribe to Supabase auth changes', err);
    return () => {};
  }
}

export type ProfileResolutionStatus =
  | 'RESOLVED'
  | 'LINKED'
  | 'UNAUTHENTICATED'
  | 'MISSING_PROFILE'
  | 'PROFILE_INACTIVE'
  | 'INVITATION_PENDING'
  | 'UNVERIFIED_EMAIL'
  | 'CONFLICT_CLAIMED'
  | 'CONFLICT_MULTIPLE_PROFILES'
  | 'CONFLICT_DUPLICATE_EMAIL'
  | 'CONFLICT_CONCURRENT_LINK'
  | 'ORG_INACTIVE_OR_MISSING'
  | 'BRANCH_INVALID_OR_INACTIVE'
  | 'QUERY_ERROR';

export interface ProfileResolutionResult {
  ok: boolean;
  status: ProfileResolutionStatus;
  profile: UserProfile | null;
  organization?: { id: string; name?: string; isActive: boolean } | null;
  branch?: { id: string; organizationId: string; isActive: boolean } | null;
  userMessage: string;
  technicalDetail?: string;
}

function mapUserProfileRow(row: any): UserProfile {
  setActiveSupabaseCacheScope(row.organization_id);
  return {
    id: row.id,
    userCode: row.user_code || undefined,
    name: row.name,
    email: row.email,
    phone: row.phone || '',
    role: row.role as UserRole,
    organizationId: row.organization_id,
    branchId: row.branch_id,
    avatarUrl: row.avatar_url || undefined,
    permissions:
      Array.isArray(row.permissions) && row.permissions.length > 0
        ? (row.permissions as any)
        : toLegacyPermissions(row.role as UserRole),
  };
}

function buildProfileFailure(
  status: Exclude<ProfileResolutionStatus, 'RESOLVED' | 'LINKED'>,
  userMessage: string,
  technicalDetail?: string
): ProfileResolutionResult {
  return {
    ok: false,
    status,
    profile: null,
    userMessage,
    technicalDetail,
  };
}

function isRpcMissingError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toLowerCase();
  return code === 'PGRST202' || code === '42883' || msg.includes('could not find the function') || msg.includes('does not exist');
}

function isColumnMissingError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toLowerCase();
  return code === '42703' || code === 'PGRST204' || msg.includes('column') && msg.includes('does not exist');
}

function diagnosticMessageForRpcStatus(rawStatus: string, isInvitePending: boolean): {
  status: Exclude<ProfileResolutionStatus, 'RESOLVED' | 'LINKED'>;
  message: string;
} {
  switch (rawStatus) {
    case 'UNAUTHENTICATED':
      return {
        status: 'UNAUTHENTICATED',
        message: 'Authentication session is missing or expired. Please sign in again.',
      };
    case 'PROFILE_INACTIVE':
      return {
        status: 'PROFILE_INACTIVE',
        message: 'Access Denied: Your business profile has been deactivated. Contact your organization administrator to reactivate your account.',
      };
    case 'INVITATION_PENDING':
      return {
        status: 'INVITATION_PENDING',
        message: 'Your staff invitation has not been accepted yet. Please open your invitation email link to activate your account.',
      };
    case 'UNVERIFIED_EMAIL':
      if (isInvitePending) {
        return {
          status: 'INVITATION_PENDING',
          message: 'Your staff invitation is still pending acceptance. Please use the activation link sent to your work email.',
        };
      }
      return {
        status: 'UNVERIFIED_EMAIL',
        message: 'Your email address is not yet verified in Supabase Auth. Please confirm your email before signing in.',
      };
    case 'CONFLICT_CLAIMED':
      return {
        status: 'CONFLICT_CLAIMED',
        message: 'Access Denied: This business profile is linked to a different authentication account or email. Contact your organization administrator.',
      };
    case 'CONFLICT_MULTIPLE_PROFILES':
      return {
        status: 'CONFLICT_MULTIPLE_PROFILES',
        message: 'Access Denied: Multiple active business profiles are linked to this account. Contact your administrator to resolve duplicates.',
      };
    case 'CONFLICT_DUPLICATE_EMAIL':
      return {
        status: 'CONFLICT_DUPLICATE_EMAIL',
        message: 'Access Denied: Multiple active staff profiles share this email address. Contact your organization administrator.',
      };
    case 'CONFLICT_CONCURRENT_LINK':
      return {
        status: 'CONFLICT_CONCURRENT_LINK',
        message: 'Profile linking encountered a concurrent sign-in conflict. Please retry signing in.',
      };
    case 'ORG_INACTIVE_OR_MISSING':
      return {
        status: 'ORG_INACTIVE_OR_MISSING',
        message: 'Access Denied: Your organization workspace is inactive or could not be found. Contact your organization administrator.',
      };
    case 'BRANCH_INVALID_OR_INACTIVE':
      return {
        status: 'BRANCH_INVALID_OR_INACTIVE',
        message: 'Access Denied: Your assigned store branch is inactive or does not belong to your organization. Contact your organization administrator.',
      };
    case 'NOT_FOUND':
    default:
      if (isInvitePending) {
        return {
          status: 'INVITATION_PENDING',
          message: 'Your invitation is still pending completion. Please accept your invitation link or ask your administrator to re-provision your profile.',
        };
      }
      return {
        status: 'MISSING_PROFILE',
        message: 'Access Denied: No business profile is associated with this account. Ask your organization administrator to provision your staff profile or complete business onboarding.',
      };
  }
}

export async function resolveUserProfileWithDiagnostics(
  authUserId: string,
  email?: string,
  options?: {
    supabaseClient?: SupabaseClient | null;
    emailVerified?: boolean;
    validateTenant?: boolean;
  }
): Promise<ProfileResolutionResult> {
  const supabase = options?.supabaseClient !== undefined ? options.supabaseClient : getSupabase();
  if (!supabase) {
    return buildProfileFailure(
      'QUERY_ERROR',
      'Authentication database service is currently unavailable. Please check your connection and try again.'
    );
  }
  if (!authUserId) {
    return buildProfileFailure(
      'UNAUTHENTICATED',
      'Authentication session is missing a valid user ID. Please sign in again.'
    );
  }

  try {
    let trustedEmail = email ? email.trim().toLowerCase() : undefined;
    let isEmailVerified = options?.emailVerified;
    let isInvitePending = false;

    // 1. Validate identity and email verification strictly from trusted Supabase Auth session when available
    if (supabase.auth && typeof supabase.auth.getUser === 'function') {
      try {
        const { data: userRes, error: userErr } = await supabase.auth.getUser();
        if (!userErr && userRes?.user) {
          if (userRes.user.id !== authUserId) {
            console.warn('Security Refusal: Requested authUserId does not match authenticated Supabase session.');
            return buildProfileFailure(
              'CONFLICT_CLAIMED',
              'Access Denied: Session user ID does not match the requested authentication identity.'
            );
          }
          const sessionEmail = userRes.user.email ? userRes.user.email.trim().toLowerCase() : undefined;
          if (trustedEmail && sessionEmail && trustedEmail !== sessionEmail) {
            console.warn('Security Refusal: Supplied email does not match authenticated Supabase Auth email.');
            return buildProfileFailure(
              'CONFLICT_CLAIMED',
              'Access Denied: Authenticated email does not match the requested account email.'
            );
          }
          trustedEmail = sessionEmail || trustedEmail;
          const confirmed = Boolean(
            userRes.user.email_confirmed_at ||
              (userRes.user as any).confirmed_at ||
              userRes.user.user_metadata?.email_verified
          );
          isEmailVerified = confirmed;
          isInvitePending = Boolean((userRes.user as any).invited_at && !confirmed);
        }
      } catch {
        // Non-browser mock client without auth.getUser implementation falls through
      }
    }

    const emailIsConfirmed = Boolean(isEmailVerified);

    const validateOrgAndBranchIfRequested = async (
      mappedProfile: UserProfile,
      rpcOrg?: any,
      rpcBranch?: any
    ): Promise<ProfileResolutionResult | null> => {
      if (rpcOrg && rpcOrg.is_active === false) {
        return buildProfileFailure(
          'ORG_INACTIVE_OR_MISSING',
          'Access Denied: Your organization workspace is currently inactive. Contact your organization administrator.'
        );
      }
      if (rpcBranch && (rpcBranch.is_active === false || (rpcBranch.organization_id && rpcBranch.organization_id !== mappedProfile.organizationId))) {
        return buildProfileFailure(
          'BRANCH_INVALID_OR_INACTIVE',
          'Access Denied: Your assigned branch is inactive or invalid for your organization. Contact your organization administrator.'
        );
      }

      if (!options?.validateTenant) {
        return null;
      }

      if (!mappedProfile.organizationId) {
        return buildProfileFailure(
          'ORG_INACTIVE_OR_MISSING',
          'Access Denied: Your profile is not linked to a valid organization. Contact your organization administrator.'
        );
      }

      const { data: orgRow, error: orgErr } = await supabase
        .from('organizations')
        .select('id, name, is_active')
        .eq('id', mappedProfile.organizationId)
        .maybeSingle();

      if (orgErr && !isColumnMissingError(orgErr)) {
        return buildProfileFailure(
          'QUERY_ERROR',
          'Unable to verify your organization workspace due to a database or permission error. Please try again.',
          orgErr.message
        );
      }

      if (!orgErr && !orgRow) {
        return buildProfileFailure(
          'ORG_INACTIVE_OR_MISSING',
          'Access Denied: Your organization workspace could not be found. Contact your organization administrator.'
        );
      }

      if (orgRow && orgRow.is_active === false) {
        return buildProfileFailure(
          'ORG_INACTIVE_OR_MISSING',
          'Access Denied: Your organization workspace is currently inactive or suspended.'
        );
      }

      if (mappedProfile.branchId) {
        const { data: branchRow, error: branchErr } = await supabase
          .from('stores')
          .select('id, organization_id, is_active')
          .eq('id', mappedProfile.branchId)
          .maybeSingle();

        if (branchErr && !isColumnMissingError(branchErr)) {
          return buildProfileFailure(
            'QUERY_ERROR',
            'Unable to verify your assigned store branch due to a database error. Please try again.',
            branchErr.message
          );
        }

        if (!branchErr && (!branchRow || branchRow.organization_id !== mappedProfile.organizationId || branchRow.is_active === false)) {
          return buildProfileFailure(
            'BRANCH_INVALID_OR_INACTIVE',
            'Access Denied: Your assigned branch is inactive or does not belong to your organization. Contact your administrator.'
          );
        }
      }

      return null;
    };

    // 2. Authoritative database-level atomic lookup & profile linking via SECURITY DEFINER RPC
    if (typeof (supabase as any).rpc === 'function') {
      try {
        const { data: rpcRes, error: rpcErr } = await (supabase as any).rpc('resolve_and_link_user_profile');
        if (!rpcErr && rpcRes && typeof rpcRes === 'object') {
          const rawStatus = String((rpcRes as any).status || '');
          if ((rawStatus === 'RESOLVED' || rawStatus === 'LINKED') && (rpcRes as any).profile) {
            const p = (rpcRes as any).profile;
            if (p.is_active === false) {
              return buildProfileFailure(
                'PROFILE_INACTIVE',
                'Access Denied: Your business profile has been deactivated. Contact your organization administrator.'
              );
            }
            if (p.auth_user_id && p.auth_user_id !== authUserId) {
              console.warn('Security Refusal: RPC returned profile with conflicting auth_user_id.');
              return buildProfileFailure(
                'CONFLICT_CLAIMED',
                'Access Denied: Profile authentication mapping mismatch. Contact your organization administrator.'
              );
            }
            if (trustedEmail && p.email && String(p.email).trim().toLowerCase() !== trustedEmail) {
              console.warn('Security Refusal: Email mismatch between session and resolved profile.');
              return buildProfileFailure(
                'CONFLICT_CLAIMED',
                'Access Denied: Authenticated email does not match the linked business profile.'
              );
            }
            const mapped = mapUserProfileRow(p);
            const tenantFailure = await validateOrgAndBranchIfRequested(
              mapped,
              (rpcRes as any).organization,
              (rpcRes as any).branch
            );
            if (tenantFailure) return tenantFailure;

            return {
              ok: true,
              status: rawStatus as 'RESOLVED' | 'LINKED',
              profile: mapped,
              organization: (rpcRes as any).organization
                ? {
                    id: String((rpcRes as any).organization.id || mapped.organizationId),
                    name: (rpcRes as any).organization.name,
                    isActive: (rpcRes as any).organization.is_active !== false,
                  }
                : undefined,
              branch: (rpcRes as any).branch
                ? {
                    id: String((rpcRes as any).branch.id || mapped.branchId),
                    organizationId: String((rpcRes as any).branch.organization_id || mapped.organizationId),
                    isActive: (rpcRes as any).branch.is_active !== false,
                  }
                : undefined,
              userMessage: 'Business profile verified.',
            };
          }

          if (rawStatus) {
            console.warn('Security Refusal: Profile resolution rejected by database policy:', rawStatus);
            const mappedDiag = diagnosticMessageForRpcStatus(rawStatus, isInvitePending);
            return buildProfileFailure(mappedDiag.status, mappedDiag.message, rawStatus);
          }
        } else if (rpcErr && !isRpcMissingError(rpcErr)) {
          console.warn('Security Refusal: resolve_and_link_user_profile RPC error:', rpcErr.message);
          return buildProfileFailure(
            'QUERY_ERROR',
            'Unable to verify your business profile due to a database or permission error. Please try again.',
            rpcErr.message
          );
        }
      } catch (rpcException: any) {
        return buildProfileFailure(
          'QUERY_ERROR',
          'Unable to reach the authentication database to verify your business profile. Please try again.',
          rpcException?.message
        );
      }
    }

    // 3. Fallback when RPC is not yet deployed: Strict lookup by auth_user_id ONLY (including inactive detection)
    const { data: authMatches, error: authErr } = await supabase
      .from('user_profiles')
      .select(SELECT_COLUMNS.userProfiles)
      .eq('auth_user_id', authUserId);

    if (authErr) {
      console.warn('Supabase fetchUserProfile auth_user_id query error:', authErr.message);
      return buildProfileFailure(
        'QUERY_ERROR',
        'Unable to read your business profile due to a database or permission error. Please try again.',
        authErr.message
      );
    }

    if (Array.isArray(authMatches) && authMatches.length > 0) {
      const activeAuthMatches = authMatches.filter((m: any) => m.is_active !== false);
      if (activeAuthMatches.length === 0) {
        return buildProfileFailure(
          'PROFILE_INACTIVE',
          'Access Denied: Your business profile has been deactivated. Contact your organization administrator.'
        );
      }
      if (activeAuthMatches.length > 1) {
        console.warn('Security Refusal: Multiple active profiles linked to single auth_user_id.');
        return buildProfileFailure(
          'CONFLICT_MULTIPLE_PROFILES',
          'Access Denied: Multiple active business profiles are linked to this account. Contact your administrator.'
        );
      }
      const authMatch = activeAuthMatches[0];
      if (authMatch.auth_user_id !== authUserId) {
        return buildProfileFailure(
          'CONFLICT_CLAIMED',
          'Access Denied: Profile authentication ID mismatch. Contact your administrator.'
        );
      }
      if (trustedEmail && authMatch.email && authMatch.email.trim().toLowerCase() !== trustedEmail) {
        console.warn('Security Refusal: Email mismatch across profile and session.');
        return buildProfileFailure(
          'CONFLICT_CLAIMED',
          'Access Denied: Authenticated email does not match the linked business profile.'
        );
      }
      const mapped = mapUserProfileRow(authMatch);
      const tenantFailure = await validateOrgAndBranchIfRequested(mapped);
      if (tenantFailure) return tenantFailure;

      return {
        ok: true,
        status: 'RESOLVED',
        profile: mapped,
        userMessage: 'Business profile verified.',
      };
    }

    // 4. Secondary lookup by profile id matching authUserId (STRICTLY require auth_user_id IS NULL or self, never overwrite)
    const { data: idMatch, error: idErr } = await supabase
      .from('user_profiles')
      .select(SELECT_COLUMNS.userProfiles)
      .eq('id', authUserId)
      .maybeSingle();

    if (idErr) {
      return buildProfileFailure(
        'QUERY_ERROR',
        'Unable to verify your business profile due to a database error. Please retry.',
        idErr.message
      );
    }

    if (idMatch) {
      if (idMatch.is_active === false) {
        return buildProfileFailure(
          'PROFILE_INACTIVE',
          'Access Denied: Your business profile has been deactivated. Contact your organization administrator.'
        );
      }
      if (idMatch.auth_user_id && idMatch.auth_user_id !== authUserId) {
        console.warn('Security Refusal: Profile id matches authUserId but auth_user_id is claimed by another account.');
        return buildProfileFailure(
          'CONFLICT_CLAIMED',
          'Access Denied: This business profile is already claimed by another authentication account.'
        );
      }
      if (trustedEmail && idMatch.email && idMatch.email.trim().toLowerCase() !== trustedEmail) {
        console.warn('Security Refusal: Email mismatch on id match profile.');
        return buildProfileFailure(
          'CONFLICT_CLAIMED',
          'Access Denied: Authenticated email does not match this business profile.'
        );
      }
      if (!idMatch.auth_user_id) {
        if (!emailIsConfirmed) {
          console.warn('Security Refusal: Cannot auto-link unlinked profile until Auth email is verified.');
          return buildProfileFailure(
            isInvitePending ? 'INVITATION_PENDING' : 'UNVERIFIED_EMAIL',
            isInvitePending
              ? 'Your staff invitation has not been accepted yet. Please open the invitation link sent to your email.'
              : 'Your email address is not yet verified in Supabase Auth. Please confirm your email before signing in.'
          );
        }
        const { data: updatedRows, error: linkErr } = await supabase
          .from('user_profiles')
          .update({ auth_user_id: authUserId, updated_at: new Date().toISOString() })
          .eq('id', idMatch.id)
          .eq('is_active', true)
          .is('auth_user_id', null)
          .select(SELECT_COLUMNS.userProfiles);

        if (linkErr) {
          return buildProfileFailure(
            'QUERY_ERROR',
            'Unable to complete profile linking due to a database error. Please retry.',
            linkErr.message
          );
        }
        if (!updatedRows || updatedRows.length !== 1 || updatedRows[0].auth_user_id !== authUserId) {
          console.warn('Security Refusal: Atomic profile linking failed or concurrent link attempt detected.');
          return buildProfileFailure(
            'CONFLICT_CONCURRENT_LINK',
            'Profile linking encountered a concurrent sign-in conflict. Please try again.'
          );
        }
        const mapped = mapUserProfileRow(updatedRows[0]);
        const tenantFailure = await validateOrgAndBranchIfRequested(mapped);
        if (tenantFailure) return tenantFailure;
        return {
          ok: true,
          status: 'LINKED',
          profile: mapped,
          userMessage: 'Business profile linked and verified.',
        };
      }
      const mapped = mapUserProfileRow(idMatch);
      const tenantFailure = await validateOrgAndBranchIfRequested(mapped);
      if (tenantFailure) return tenantFailure;
      return {
        ok: true,
        status: 'RESOLVED',
        profile: mapped,
        userMessage: 'Business profile verified.',
      };
    }

    // 5. Verified-email fallback (STRICT: requires confirmed Auth email, unique match, and atomic conditional bind)
    if (trustedEmail) {
      if (!emailIsConfirmed) {
        console.warn('Security Refusal: Email fallback blocked because Supabase Auth email is not verified.');
        return buildProfileFailure(
          isInvitePending ? 'INVITATION_PENDING' : 'UNVERIFIED_EMAIL',
          isInvitePending
            ? 'Your staff invitation is still pending acceptance. Please use the activation link sent to your work email.'
            : 'Your email address is not yet verified in Supabase Auth. Please verify your email before signing in.'
        );
      }

      const { data: matches, error: emailErr } = await supabase
        .from('user_profiles')
        .select(SELECT_COLUMNS.userProfiles)
        .ilike('email', trustedEmail);

      if (emailErr) {
        return buildProfileFailure(
          'QUERY_ERROR',
          'Unable to check your business profile due to a database or permission error. Please try again.',
          emailErr.message
        );
      }

      if (!matches || matches.length === 0) {
        return buildProfileFailure(
          isInvitePending ? 'INVITATION_PENDING' : 'MISSING_PROFILE',
          isInvitePending
            ? 'Your staff invitation has not finished provisioning a business profile. Ask your administrator to resend your invite.'
            : 'Access Denied: No business profile is associated with this account. Ask your organization administrator to provision your staff profile or complete business onboarding.'
        );
      }

      const activeEmailMatches = matches.filter((m: any) => m.is_active !== false);
      if (activeEmailMatches.length === 0) {
        return buildProfileFailure(
          'PROFILE_INACTIVE',
          'Access Denied: Your business profile has been deactivated. Contact your organization administrator.'
        );
      }

      if (activeEmailMatches.length !== 1) {
        console.warn('Security Refusal: Multiple active profiles found for email fallback. Refusing automatic linking.');
        return buildProfileFailure(
          'CONFLICT_DUPLICATE_EMAIL',
          'Access Denied: Multiple active profiles share this email address. Contact your organization administrator.'
        );
      }

      const emailData = activeEmailMatches[0];
      if (emailData.auth_user_id && emailData.auth_user_id !== authUserId) {
        console.warn('Security Refusal: Profile is already claimed by another Supabase Auth UID.');
        return buildProfileFailure(
          'CONFLICT_CLAIMED',
          'Access Denied: This business profile is already linked to a different authentication account. Contact your administrator.'
        );
      }

      if (!emailData.auth_user_id) {
        const { data: updatedRows, error: linkErr } = await supabase
          .from('user_profiles')
          .update({ auth_user_id: authUserId, updated_at: new Date().toISOString() })
          .eq('id', emailData.id)
          .eq('is_active', true)
          .is('auth_user_id', null)
          .select(SELECT_COLUMNS.userProfiles);

        if (linkErr) {
          return buildProfileFailure(
            'QUERY_ERROR',
            'Unable to link your business profile due to a database error. Please retry.',
            linkErr.message
          );
        }

        if (!updatedRows || updatedRows.length !== 1 || updatedRows[0].auth_user_id !== authUserId) {
          console.warn('Security Refusal: Atomic profile linking failed or concurrent link attempt detected.');
          return buildProfileFailure(
            'CONFLICT_CONCURRENT_LINK',
            'Profile linking encountered a concurrent sign-in conflict. Please try again.'
          );
        }
        const mapped = mapUserProfileRow(updatedRows[0]);
        const tenantFailure = await validateOrgAndBranchIfRequested(mapped);
        if (tenantFailure) return tenantFailure;
        return {
          ok: true,
          status: 'LINKED',
          profile: mapped,
          userMessage: 'Business profile linked and verified.',
        };
      }

      const mapped = mapUserProfileRow(emailData);
      const tenantFailure = await validateOrgAndBranchIfRequested(mapped);
      if (tenantFailure) return tenantFailure;
      return {
        ok: true,
        status: 'RESOLVED',
        profile: mapped,
        userMessage: 'Business profile verified.',
      };
    }

    return buildProfileFailure(
      'MISSING_PROFILE',
      'Access Denied: No business profile is associated with this account. Ask your organization administrator to provision your staff profile.'
    );
  } catch (err: any) {
    console.warn('Failed to fetch user profile from Supabase:', err);
    return buildProfileFailure(
      'QUERY_ERROR',
      'Unable to verify your business profile due to an unexpected connection error. Please retry.',
      err?.message
    );
  }
}

export async function fetchUserProfile(
  authUserId: string,
  email?: string,
  options?: {
    supabaseClient?: SupabaseClient | null;
    emailVerified?: boolean;
    validateTenant?: boolean;
    onDiagnostic?: (result: ProfileResolutionResult) => void;
  }
): Promise<UserProfile | null> {
  const result = await resolveUserProfileWithDiagnostics(authUserId, email, options);
  options?.onDiagnostic?.(result);
  return result.profile;
}
