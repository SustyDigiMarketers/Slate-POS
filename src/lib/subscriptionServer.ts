/**
 * SLATE POS — Authoritative Server-Side Subscription & Webhook Processing Engine
 * 
 * Features:
 * - Supabase Bearer token verification (No trust in client-supplied headers or demo defaults)
 * - Server-side plan resolution (rejects client-tampered prices and invalid plan IDs)
 * - Real Razorpay REST API integration for server-side order and subscription creation
 * - Timing-safe HMAC-SHA256 Razorpay webhook signature verification (fails closed if secret missing)
 * - Durable webhook event deduplication and replay defense in PostgreSQL payment_webhook_events
 * - Verified subscription lifecycle state machine (ACTIVE, PAST_DUE, CANCELLED, EXPIRED)
 * - Shared between Vercel Serverless Functions (/api/*) and Express Dev Server (server.ts)
 */

import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  checkPlanResourceLimit,
  evaluateSubscriptionEntitlement,
  normalizeSubscriptionPlanRow,
  normalizeSubscriptionRecord,
  type NormalizedSubscriptionPlan,
  type PlanResourceLimits,
  type SubscriptionEntitlement,
  type SubscriptionRecord,
} from './subscriptionEntitlement.js';
import { SELECT_COLUMNS } from './supabase/columns.js';
import { verifyServerSessionActive } from './sessionServer.js';

export interface PlanPricing {
  id: string;
  name: string;
  tier: 'STARTER' | 'GROWTH' | 'ENTERPRISE';
  billingInterval: 'MONTHLY' | 'ANNUAL';
  basePriceInr: number;
  gstAmountInr: number;
  totalAmountInr: number;
  totalAmountPaisa: number;
  maxBranches: number;
  maxUsers: number;
  maxTerminals: number;
}

export const AUTHORITATIVE_PLANS: Record<string, PlanPricing> = {
  plan_starter_monthly: {
    id: 'plan_starter_monthly',
    name: 'Starter Monthly',
    tier: 'STARTER',
    billingInterval: 'MONTHLY',
    basePriceInr: 1499,
    gstAmountInr: 270, // 18% of 1499 rounded
    totalAmountInr: 1769,
    totalAmountPaisa: 176900,
    maxBranches: 1,
    maxUsers: 2,
    maxTerminals: 1,
  },
  plan_starter_annual: {
    id: 'plan_starter_annual',
    name: 'Starter Annual',
    tier: 'STARTER',
    billingInterval: 'ANNUAL',
    basePriceInr: 14990,
    gstAmountInr: 2698, // 18% of 14990 rounded
    totalAmountInr: 17688,
    totalAmountPaisa: 1768800,
    maxBranches: 1,
    maxUsers: 2,
    maxTerminals: 1,
  },
  plan_growth_monthly: {
    id: 'plan_growth_monthly',
    name: 'Growth Monthly',
    tier: 'GROWTH',
    billingInterval: 'MONTHLY',
    basePriceInr: 3499,
    gstAmountInr: 630, // 18% of 3499 rounded
    totalAmountInr: 4129,
    totalAmountPaisa: 412900,
    maxBranches: 3,
    maxUsers: 8,
    maxTerminals: 4,
  },
  plan_growth_annual: {
    id: 'plan_growth_annual',
    name: 'Growth Annual',
    tier: 'GROWTH',
    billingInterval: 'ANNUAL',
    basePriceInr: 34990,
    gstAmountInr: 6298, // 18% of 34990 rounded
    totalAmountInr: 41288,
    totalAmountPaisa: 4128800,
    maxBranches: 3,
    maxUsers: 8,
    maxTerminals: 4,
  },
  plan_enterprise_monthly: {
    id: 'plan_enterprise_monthly',
    name: 'Enterprise Monthly',
    tier: 'ENTERPRISE',
    billingInterval: 'MONTHLY',
    basePriceInr: 7999,
    gstAmountInr: 1440, // 18% of 7999 rounded
    totalAmountInr: 9439,
    totalAmountPaisa: 943900,
    maxBranches: 15,
    maxUsers: 30,
    maxTerminals: 15,
  },
  plan_enterprise_annual: {
    id: 'plan_enterprise_annual',
    name: 'Enterprise Annual',
    tier: 'ENTERPRISE',
    billingInterval: 'ANNUAL',
    basePriceInr: 79990,
    gstAmountInr: 14398, // 18% of 79990 rounded
    totalAmountInr: 94388,
    totalAmountPaisa: 9438800,
    maxBranches: 15,
    maxUsers: 30,
    maxTerminals: 15,
  },
};

/**
 * Resolves authoritative plan catalog definition from fallback catalog
 */
export function resolveAuthoritativePlan(planId: string, interval: 'MONTHLY' | 'ANNUAL' = 'MONTHLY'): PlanPricing | null {
  if (AUTHORITATIVE_PLANS[planId]) {
    return AUTHORITATIVE_PLANS[planId];
  }

  const suffix = interval === 'ANNUAL' ? '_annual' : '_monthly';
  const resolvedKey = planId.endsWith('_monthly') || planId.endsWith('_annual') ? planId : `${planId}${suffix}`;

  return AUTHORITATIVE_PLANS[resolvedKey] || null;
}

/**
 * Fetches active commercial plans from PostgreSQL `subscription_plans` table,
 * falling back to AUTHORITATIVE_PLANS only when the DB is unavailable or unseeded.
 */
export async function fetchSubscriptionPlansFromServer(
  supabase: SupabaseClient | null
): Promise<{ source: 'database' | 'fallback'; plans: NormalizedSubscriptionPlan[] }> {
  if (supabase) {
    try {
      const { data, error } = await supabase
        .from('subscription_plans')
        .select(SELECT_COLUMNS.subscriptionPlans)
        .eq('is_active', true)
        .order('price_inr', { ascending: true });

      if (!error && Array.isArray(data) && data.length > 0) {
        return {
          source: 'database',
          plans: data.map(normalizeSubscriptionPlanRow),
        };
      }
    } catch {
      // Fall back below only if DB query fails
    }
  }

  return {
    source: 'fallback',
    plans: Object.values(AUTHORITATIVE_PLANS).map((p) =>
      normalizeSubscriptionPlanRow({
        ...p,
        price_inr: p.basePriceInr,
        gst_percentage: 18,
        features: [],
        is_popular: p.tier === 'GROWTH',
        is_active: true,
      })
    ),
  };
}

/**
 * Resolves checkout plan strictly against database `subscription_plans` first,
 * falling back to static AUTHORITATIVE_PLANS only when DB table is absent.
 */
export async function resolveAuthoritativePlanFromDb(
  supabase: SupabaseClient | null,
  planId: string,
  interval: 'MONTHLY' | 'ANNUAL' = 'MONTHLY'
): Promise<PlanPricing | null> {
  const cleanPlanId = String(planId || '').trim();
  if (!cleanPlanId) return null;

  const cleanInterval = String(interval || 'MONTHLY').trim().toUpperCase();
  if (cleanInterval !== 'MONTHLY' && cleanInterval !== 'ANNUAL') {
    return null;
  }

  // Reject explicit plan-interval mismatch (e.g., requesting *_annual plan with MONTHLY interval)
  if (
    (cleanPlanId.endsWith('_annual') && cleanInterval !== 'ANNUAL') ||
    (cleanPlanId.endsWith('_monthly') && cleanInterval !== 'MONTHLY')
  ) {
    return null;
  }

  const suffix = cleanInterval === 'ANNUAL' ? '_annual' : '_monthly';
  const candidateIds = Array.from(
    new Set([
      cleanPlanId,
      cleanPlanId.endsWith('_monthly') || cleanPlanId.endsWith('_annual')
        ? cleanPlanId
        : `${cleanPlanId}${suffix}`,
    ])
  );

  if (supabase) {
    try {
      const { data, error } = await supabase
        .from('subscription_plans')
        .select(SELECT_COLUMNS.subscriptionPlans)
        .in('id', candidateIds)
        .eq('is_active', true);

      if (error) {
        const code = String((error as any).code || '');
        // Only allow static catalog fallback when subscription_plans migration table is not yet present
        if (code !== '42P01' && code !== 'PGRST205') {
          return null;
        }
      } else if (Array.isArray(data) && data.length > 0) {
        const matched =
          data.find((r: any) => r.id === cleanPlanId) ||
          data.find((r: any) => String(r.billing_interval || '').toUpperCase() === cleanInterval) ||
          data[0];
        const norm = normalizeSubscriptionPlanRow(matched);
        if (norm.billingInterval !== cleanInterval) {
          return null;
        }
        return {
          id: norm.id,
          name: norm.name,
          tier: (norm.tier as PlanPricing['tier']) || 'STARTER',
          billingInterval: norm.billingInterval,
          basePriceInr: norm.priceInr,
          gstAmountInr: norm.gstAmountInr,
          totalAmountInr: norm.totalAmountInr,
          totalAmountPaisa: norm.totalAmountPaisa,
          maxBranches: norm.maxBranches,
          maxUsers: norm.maxUsers,
          maxTerminals: norm.maxTerminals,
        };
      } else {
        // Table queried cleanly with zero matching active rows => invalid/inactive plan
        return null;
      }
    } catch {
      return null;
    }
  }

  return resolveAuthoritativePlan(cleanPlanId, cleanInterval);
}

const SUPABASE_PLACEHOLDER_PATTERNS = [
  'placeholder',
  'your-supabase',
  'your-project',
  'your_service_role',
  'your-service-role',
  'your_anon_key',
  'changeme',
  'example.com',
];

function cleanEnvSecret(rawValue: string | undefined): string | undefined {
  if (!rawValue) return undefined;
  let cleaned = rawValue.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned || undefined;
}

function containsPlaceholderValue(value: string | undefined): boolean {
  if (!value) return true;
  const lower = value.toLowerCase();
  return SUPABASE_PLACEHOLDER_PATTERNS.some((pattern) => lower.includes(pattern));
}

export function normalizeSupabaseServerUrl(rawUrl: string | undefined): string | undefined {
  const cleanedRaw = cleanEnvSecret(rawUrl);
  if (!cleanedRaw || containsPlaceholderValue(cleanedRaw)) {
    return undefined;
  }

  const stripped = cleanedRaw
    .replace(/\/(rest|auth|realtime|storage|functions)\/v1\/?$/i, '')
    .replace(/\/+$/, '');

  let parsed: URL;
  try {
    parsed = new URL(stripped);
  } catch {
    return undefined;
  }

  const host = parsed.hostname.toLowerCase();
  const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === 'host.docker.internal';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalHost)) {
    return undefined;
  }
  if (parsed.username || parsed.password) {
    return undefined;
  }
  if (containsPlaceholderValue(host)) {
    return undefined;
  }

  const pathPart = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : '';
  return `${parsed.origin}${pathPart}`;
}

export function extractSupabaseProjectRef(normalizedUrl: string | undefined): string | null {
  if (!normalizedUrl) return null;
  try {
    const parsed = new URL(normalizedUrl);
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith('.supabase.co')) {
      const ref = host.slice(0, -'.supabase.co'.length);
      return ref && !ref.includes('.') ? ref : null;
    }
    return null;
  } catch {
    return null;
  }
}

function inspectJwtClaimsUnsafe(token: string): { role?: string; ref?: string } | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0].startsWith('eyJ')) {
    return null;
  }
  try {
    const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
    const parsed = JSON.parse(payloadJson);
    if (parsed && typeof parsed === 'object') {
      return {
        role: typeof parsed.role === 'string' ? parsed.role : undefined,
        ref: typeof parsed.ref === 'string' ? parsed.ref : undefined,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function getConfiguredPublicKeys(): string[] {
  return [
    cleanEnvSecret(process.env.SUPABASE_ANON_KEY),
    cleanEnvSecret(process.env.SUPABASE_PUBLISHABLE_KEY),
    cleanEnvSecret(process.env.VITE_SUPABASE_ANON_KEY),
    cleanEnvSecret(process.env.VITE_SUPABASE_PUBLISHABLE_KEY),
  ].filter((k): k is string => Boolean(k));
}

function getValidatedPublicSupabaseKey(): string | undefined {
  const candidates = getConfiguredPublicKeys();
  for (const key of candidates) {
    if (key.length < 12 || containsPlaceholderValue(key)) continue;
    if (key.startsWith('sb_secret_')) continue;
    const claims = inspectJwtClaimsUnsafe(key);
    if (claims?.role === 'service_role') continue;
    return key;
  }
  return undefined;
}

export interface PrivilegedSupabaseConfigStatus {
  configured: boolean;
  hasUrl: boolean;
  urlValid: boolean;
  urlSource: 'SUPABASE_URL' | 'VITE_SUPABASE_URL' | 'NONE';
  projectRef: string | null;
  clientProjectRef: string | null;
  projectMismatch: boolean;
  hasServiceRoleKey: boolean;
  serviceRoleKeyValid: boolean;
  reason?: string;
}

export function getPrivilegedServerSupabaseConfigStatus(): PrivilegedSupabaseConfigStatus {
  const rawServerUrl = cleanEnvSecret(process.env.SUPABASE_URL);
  const rawClientUrl = cleanEnvSecret(process.env.VITE_SUPABASE_URL);
  const serverUrl = normalizeSupabaseServerUrl(rawServerUrl);
  const clientUrl = normalizeSupabaseServerUrl(rawClientUrl);

  const hasUrl = Boolean(rawServerUrl || rawClientUrl);
  const resolvedUrl = serverUrl || clientUrl;
  const urlValid = Boolean(resolvedUrl);
  const urlSource: PrivilegedSupabaseConfigStatus['urlSource'] = rawServerUrl
    ? 'SUPABASE_URL'
    : rawClientUrl
      ? 'VITE_SUPABASE_URL'
      : 'NONE';

  const projectRef = extractSupabaseProjectRef(serverUrl || resolvedUrl);
  const clientProjectRef = extractSupabaseProjectRef(clientUrl);

  const projectMismatch = Boolean(
    rawServerUrl &&
      rawClientUrl &&
      (!serverUrl || !clientUrl || new URL(serverUrl).origin !== new URL(clientUrl).origin)
  );

  const serviceKey = cleanEnvSecret(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const hasServiceRoleKey = Boolean(serviceKey);

  let serviceRoleKeyValid = false;
  let keyReason: string | undefined;

  if (!serviceKey) {
    keyReason = 'Missing SUPABASE_SERVICE_ROLE_KEY environment variable.';
  } else if (serviceKey.length < 20 || containsPlaceholderValue(serviceKey)) {
    keyReason = 'SUPABASE_SERVICE_ROLE_KEY contains a placeholder or invalid value.';
  } else if (serviceKey.startsWith('sb_publishable_')) {
    keyReason = 'SUPABASE_SERVICE_ROLE_KEY cannot be a publishable client key.';
  } else if (getConfiguredPublicKeys().includes(serviceKey)) {
    keyReason = 'SUPABASE_SERVICE_ROLE_KEY must be distinct from anon/publishable keys.';
  } else {
    const claims = inspectJwtClaimsUnsafe(serviceKey);
    if (claims?.role && claims.role !== 'service_role') {
      keyReason = `SUPABASE_SERVICE_ROLE_KEY has JWT role "${claims.role}" instead of "service_role".`;
    } else if (claims?.ref && projectRef && claims.ref !== projectRef) {
      keyReason = 'SUPABASE_SERVICE_ROLE_KEY project reference does not match the configured Supabase URL.';
    } else {
      serviceRoleKeyValid = true;
    }
  }

  let reason: string | undefined;
  if (!hasUrl) {
    reason = 'SUPABASE_URL (or VITE_SUPABASE_URL) is missing.';
  } else if (!urlValid) {
    reason = 'SUPABASE_URL is malformed or uses a placeholder domain.';
  } else if (projectMismatch) {
    reason = 'SUPABASE_URL and VITE_SUPABASE_URL point to different Supabase projects.';
  } else if (!serviceRoleKeyValid) {
    reason = keyReason || 'SUPABASE_SERVICE_ROLE_KEY is missing or invalid.';
  }

  return {
    configured: Boolean(urlValid && !projectMismatch && serviceRoleKeyValid),
    hasUrl,
    urlValid,
    urlSource,
    projectRef,
    clientProjectRef,
    projectMismatch,
    hasServiceRoleKey,
    serviceRoleKeyValid,
    reason,
  };
}

/**
 * Privileged server-only Supabase client requiring SUPABASE_SERVICE_ROLE_KEY.
 * Never exposes the service-role key to client bundles, never falls back to anon/publishable keys,
 * and fails closed when privileged configuration is missing or invalid.
 */
let privilegedServerInstance: SupabaseClient | null = null;
let currentPrivilegedKey: string | undefined = undefined;
let currentPrivilegedUrl: string | undefined = undefined;

export function getPrivilegedServerSupabase(): SupabaseClient | null {
  const status = getPrivilegedServerSupabaseConfigStatus();
  const isProd = process.env.NODE_ENV === 'production' || process.env.VITE_APP_ENV === 'production';

  if (!status.configured) {
    privilegedServerInstance = null;
    currentPrivilegedKey = undefined;
    currentPrivilegedUrl = undefined;
    if (isProd) {
      console.error(
        `[SECURITY ALERT] Privileged server operation blocked: ${status.reason || 'SUPABASE_SERVICE_ROLE_KEY is required and missing in production.'}`
      );
    }
    return null;
  }

  const url =
    normalizeSupabaseServerUrl(process.env.SUPABASE_URL) ||
    normalizeSupabaseServerUrl(process.env.VITE_SUPABASE_URL)!;
  const serviceKey = cleanEnvSecret(process.env.SUPABASE_SERVICE_ROLE_KEY)!;

  if (!privilegedServerInstance || currentPrivilegedUrl !== url || currentPrivilegedKey !== serviceKey) {
    privilegedServerInstance = createClient(url, serviceKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
    currentPrivilegedUrl = url;
    currentPrivilegedKey = serviceKey;
  }

  return privilegedServerInstance;
}

/**
 * Returns a user-scoped Supabase client configured with the caller's JWT Bearer token
 * to guarantee that database RLS policies evaluate under the authenticated user's claims.
 */
export function getUserScopedServerSupabase(bearerToken?: string): SupabaseClient | null {
  const url = normalizeSupabaseServerUrl(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL);
  const anonKey = getValidatedPublicSupabaseKey();

  if (!url || !anonKey) {
    return null;
  }

  const cleanToken = bearerToken ? bearerToken.replace(/^Bearer\s+/i, '').trim() : undefined;

  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    global: {
      headers: cleanToken ? { Authorization: `Bearer ${cleanToken}` } : {},
    },
  });
}

/**
 * Returns a standard server Supabase client for token validation and read-only lookups.
 * Prefers a validated SUPABASE_SERVICE_ROLE_KEY if present, falling back to public anon/publishable
 * keys only for non-privileged queries (never treating anon key as privileged).
 */
let serverSupabaseInstance: SupabaseClient | null = null;
let currentServerUrl: string | undefined = undefined;
let currentServerKey: string | undefined = undefined;

export function getServerSupabase(): SupabaseClient | null {
  const url = normalizeSupabaseServerUrl(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL);
  if (!url) {
    return null;
  }

  const privStatus = getPrivilegedServerSupabaseConfigStatus();
  const key = privStatus.configured
    ? cleanEnvSecret(process.env.SUPABASE_SERVICE_ROLE_KEY)
    : getValidatedPublicSupabaseKey();

  if (!key) {
    return null;
  }

  if (!serverSupabaseInstance || currentServerUrl !== url || currentServerKey !== key) {
    serverSupabaseInstance = createClient(url, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
    currentServerUrl = url;
    currentServerKey = key;
  }

  return serverSupabaseInstance;
}

export interface AuthContext {
  authenticated: boolean;
  statusCode?: number;
  errorCode?:
    | 'UNAUTHENTICATED'
    | 'PROFILE_MISSING'
    | 'PROFILE_INACTIVE'
    | 'SESSION_REVOKED'
    | 'INVITATION_PENDING'
    | 'PROFILE_DUPLICATE'
    | 'CONFLICT_CLAIMED'
    | 'ORG_MISSING'
    | 'ORG_INACTIVE'
    | 'BRANCH_INVALID'
    | 'BRANCH_INACTIVE'
    | 'SERVICE_UNAVAILABLE';
  error?: string;
  user?: any;
  profile?: any;
  organization?: any;
  branch?: any;
  organizationId?: string;
  role?: string;
}

function isMissingColumnOrTableError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toLowerCase();
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('does not exist')
  );
}

/**
 * Validates Supabase Bearer access token and resolves trusted user profile, active organization, and active branch.
 * Strictly rejects unauthenticated requests, distinguishes DB errors (503) from missing/inactive/conflicting profiles (403),
 * and uses caller-scoped RLS fallback when SUPABASE_SERVICE_ROLE_KEY is absent.
 */
export async function authenticateSupabaseRequest(
  authHeader: string | undefined,
  supabaseOverride?: SupabaseClient | null,
  options?: { sessionToken?: string; skipSessionCheck?: boolean }
): Promise<AuthContext> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return {
      authenticated: false,
      statusCode: 401,
      errorCode: 'UNAUTHENTICATED',
      error: 'Authentication required: missing or malformed Bearer token.',
    };
  }

  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    return {
      authenticated: false,
      statusCode: 401,
      errorCode: 'UNAUTHENTICATED',
      error: 'Authentication required: empty token provided.',
    };
  }

  const privilegedOrConfigured =
    supabaseOverride !== undefined ? supabaseOverride : getPrivilegedServerSupabase();
  const userScoped =
    supabaseOverride !== undefined ? supabaseOverride : getUserScopedServerSupabase(token);
  const authVerifier = privilegedOrConfigured || userScoped || getServerSupabase();

  if (!authVerifier) {
    const isProd = process.env.NODE_ENV === 'production' || process.env.VITE_APP_ENV === 'production';
    if (!isProd && process.env.VITE_DEV_LOCAL_MODE === 'true' && token.startsWith('dev_token_')) {
      const remainder = token.slice('dev_token_'.length);
      const knownRoles = ['SUPER_ADMIN', 'ORG_ADMIN', 'STORE_OFFICER', 'PURCHASE_OFFICER', 'MANAGER', 'CASHIER'];
      const matchedRole = knownRoles.find((r) => remainder === r || remainder.startsWith(`${r}_`));
      const devRole = matchedRole || remainder.split('_')[0] || 'ORG_ADMIN';
      const devOrg =
        matchedRole && remainder.length > matchedRole.length + 1
          ? remainder.slice(matchedRole.length + 1)
          : remainder.split('_').slice(1).join('_') || 'org_apex_01';
      return {
        authenticated: true,
        user: { id: 'usr_dev_admin', email: 'dev@slate.local' },
        profile: { id: 'usr_dev_admin', role: devRole, organization_id: devOrg, is_active: true },
        organization: { id: devOrg, is_active: true },
        organizationId: devOrg,
        role: devRole,
      };
    }

    return {
      authenticated: false,
      statusCode: 503,
      errorCode: 'SERVICE_UNAVAILABLE',
      error: 'Authentication service unavailable: Supabase server configuration is missing.',
    };
  }

  try {
    const {
      data: { user },
      error: authError,
    } = await authVerifier.auth.getUser(token);

    if (authError || !user) {
      return {
        authenticated: false,
        statusCode: 401,
        errorCode: 'UNAUTHENTICATED',
        error: `Session expired or invalid: ${authError?.message || 'User not found.'}`,
      };
    }

    const dbClient = privilegedOrConfigured || userScoped || authVerifier;

    // Resolve profile strictly by auth_user_id without filtering is_active so inactive profiles are distinguished accurately
    const { data: authMatches, error: profileError } = await dbClient
      .from('user_profiles')
      .select('id, auth_user_id, name, email, phone, role, organization_id, branch_id, user_code, permissions, is_active')
      .eq('auth_user_id', user.id);

    if (profileError) {
      return {
        authenticated: false,
        statusCode: 503,
        errorCode: 'SERVICE_UNAVAILABLE',
        error: `Profile lookup failed due to a database or permission error: ${profileError.message}`,
      };
    }

    const matches = Array.isArray(authMatches) ? authMatches : [];
    const isInvitePending = Boolean(
      (user as any).invited_at && !user.email_confirmed_at && !(user as any).confirmed_at
    );

    if (matches.length === 0) {
      return {
        authenticated: false,
        statusCode: 403,
        errorCode: isInvitePending ? 'INVITATION_PENDING' : 'PROFILE_MISSING',
        error: isInvitePending
          ? 'Staff invitation has not been accepted yet. Please complete invitation activation before signing in.'
          : 'Access Denied: No business profile is associated with this authentication account. Contact your organization administrator.',
      };
    }

    const activeMatches = matches.filter((m: any) => m.is_active !== false);
    if (activeMatches.length === 0) {
      return {
        authenticated: false,
        statusCode: 403,
        errorCode: 'PROFILE_INACTIVE',
        error: 'Access Denied: Your business profile has been deactivated. Contact your organization administrator.',
      };
    }

    if (activeMatches.length > 1) {
      return {
        authenticated: false,
        statusCode: 403,
        errorCode: 'PROFILE_DUPLICATE',
        error: 'Access Denied: Multiple active business profiles are linked to this authentication account.',
      };
    }

    const profile = activeMatches[0];
    if (profile.auth_user_id !== user.id) {
      return {
        authenticated: false,
        statusCode: 403,
        errorCode: 'CONFLICT_CLAIMED',
        error: 'Access Denied: Profile authentication UID mismatch.',
      };
    }

    if (user.email && profile.email && String(user.email).trim().toLowerCase() !== String(profile.email).trim().toLowerCase()) {
      return {
        authenticated: false,
        statusCode: 403,
        errorCode: 'CONFLICT_CLAIMED',
        error: 'Access Denied: Authenticated email does not match the linked business profile.',
      };
    }

    if (!profile.organization_id) {
      return {
        authenticated: false,
        statusCode: 403,
        errorCode: 'ORG_MISSING',
        error: 'Access Denied: Profile has no assigned organization.',
      };
    }

    if (!options?.skipSessionCheck && options?.sessionToken) {
      const sessCheck = await verifyServerSessionActive({
        supabase: dbClient,
        authUserId: user.id,
        sessionToken: options.sessionToken,
      });
      if (!sessCheck.valid) {
        return {
          authenticated: false,
          statusCode: 401,
          errorCode: sessCheck.reason === 'SESSION_REVOKED' ? 'SESSION_REVOKED' : 'UNAUTHENTICATED',
          error:
            sessCheck.reason === 'SESSION_REVOKED'
              ? 'Your session was signed out because this account signed in from another device.'
              : 'Session validation failed. Please sign in again.',
        };
      }
    }

    // Validate target organization exists and is active
    let orgRow: any = null;
    const { data: orgData, error: orgError } = await dbClient
      .from('organizations')
      .select('id, name, is_active, subscription_plan_id')
      .eq('id', profile.organization_id)
      .limit(1)
      .maybeSingle();

    if (orgError) {
      if (isMissingColumnOrTableError(orgError)) {
        const legacyOrg = await dbClient
          .from('organizations')
          .select('id, name, subscription_plan_id')
          .eq('id', profile.organization_id)
          .limit(1)
          .maybeSingle();
        if (legacyOrg.error) {
          return {
            authenticated: false,
            statusCode: 503,
            errorCode: 'SERVICE_UNAVAILABLE',
            error: `Organization lookup failed: ${legacyOrg.error.message}`,
          };
        }
        orgRow = legacyOrg.data;
      } else {
        return {
          authenticated: false,
          statusCode: 503,
          errorCode: 'SERVICE_UNAVAILABLE',
          error: `Organization lookup failed: ${orgError.message}`,
        };
      }
    } else {
      orgRow = orgData;
    }

    if (!orgRow) {
      return {
        authenticated: false,
        statusCode: 403,
        errorCode: 'ORG_MISSING',
        error: 'Access Denied: Assigned organization does not exist.',
      };
    }

    if (orgRow.is_active === false) {
      return {
        authenticated: false,
        statusCode: 403,
        errorCode: 'ORG_INACTIVE',
        error: 'Access Denied: Organization workspace is currently inactive or suspended.',
      };
    }

    // Validate assigned branch belongs to organization and is active
    let branchRow: any = null;
    if (profile.branch_id) {
      const { data: brData, error: brError } = await dbClient
        .from('stores')
        .select('id, organization_id, code, name, is_active, max_terminals')
        .eq('id', profile.branch_id)
        .limit(1)
        .maybeSingle();

      if (brError && !isMissingColumnOrTableError(brError)) {
        return {
          authenticated: false,
          statusCode: 503,
          errorCode: 'SERVICE_UNAVAILABLE',
          error: `Branch lookup failed: ${brError.message}`,
        };
      }

      if (!brError) {
        branchRow = brData;
        if (!branchRow || branchRow.organization_id !== profile.organization_id) {
          return {
            authenticated: false,
            statusCode: 403,
            errorCode: 'BRANCH_INVALID',
            error: 'Access Denied: Assigned store branch does not belong to your organization.',
          };
        }
        if (branchRow.is_active === false) {
          return {
            authenticated: false,
            statusCode: 403,
            errorCode: 'BRANCH_INACTIVE',
            error: 'Access Denied: Assigned store branch is currently inactive.',
          };
        }
      }
    }

    return {
      authenticated: true,
      user,
      profile,
      organization: orgRow,
      branch: branchRow,
      organizationId: profile.organization_id,
      role: profile.role,
    };
  } catch (err: any) {
    return {
      authenticated: false,
      statusCode: 503,
      errorCode: 'SERVICE_UNAVAILABLE',
      error: `Authentication service error: ${err?.message || 'Unable to verify token'}`,
    };
  }
}

/**
 * Creates an authoritative Razorpay order via the official REST API
 */
export async function createAuthoritativeRazorpayOrder(
  plan: PlanPricing,
  organizationId: string,
  customerEmail: string
): Promise<{ success: boolean; orderId: string; amount: number; isMock: boolean; error?: string }> {
  const keyId = process.env.RAZORPAY_KEY_ID || process.env.VITE_RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  const isConfigured =
    keyId &&
    keySecret &&
    !keyId.includes('placeholder') &&
    !keyId.includes('your_key') &&
    !keySecret.includes('your-razorpay');

  if (isConfigured) {
    try {
      const basicAuth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
      const response = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          'Authorization': `Basic ${basicAuth}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: plan.totalAmountPaisa,
          currency: 'INR',
          receipt: `rcpt_${organizationId.slice(0, 8)}_${Date.now()}`,
          notes: {
            organizationId,
            planId: plan.id,
            billingInterval: plan.billingInterval,
            customerEmail,
          },
        }),
      });

      if (!response.ok) {
        const errData = await response.json();
        return {
          success: false,
          orderId: '',
          amount: plan.totalAmountPaisa,
          isMock: false,
          error: errData.error?.description || 'Failed to create order on Razorpay gateway.',
        };
      }

      const order = await response.json();
      return {
        success: true,
        orderId: order.id,
        amount: order.amount,
        isMock: false,
      };
    } catch (err: any) {
      return {
        success: false,
        orderId: '',
        amount: plan.totalAmountPaisa,
        isMock: false,
        error: `Razorpay connection error: ${err.message}`,
      };
    }
  }

  // In production, reject unconfigured Razorpay credentials - fail closed
  const isProd = process.env.NODE_ENV === 'production' || process.env.VITE_APP_ENV === 'production';
  if (isProd) {
    return {
      success: false,
      orderId: '',
      amount: plan.totalAmountPaisa,
      isMock: false,
      error: 'Razorpay payment gateway credentials are not configured in production.',
    };
  }

  // Safe fallback ONLY for local unit testing / non-production sandbox without live credentials
  const testOrderId = `order_test_${organizationId.slice(0, 8)}_${Date.now()}`;
  return {
    success: true,
    orderId: testOrderId,
    amount: plan.totalAmountPaisa,
    isMock: true,
  };
}

/**
 * Validates Razorpay Webhook HMAC-SHA256 signature using timing-safe comparison
 * Fails closed if secret or signature is missing
 */
export function verifyWebhookSignature(rawBody: string, signature: string | undefined, secret: string | undefined): boolean {
  if (!signature || !secret || !rawBody) {
    return false;
  }

  try {
    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(rawBody)
      .digest('hex');

    const expectedBuf = Buffer.from(expectedSignature, 'utf8');
    const providedBuf = Buffer.from(signature, 'utf8');

    if (expectedBuf.length !== providedBuf.length) {
      return false;
    }

    return crypto.timingSafeEqual(expectedBuf, providedBuf);
  } catch {
    return false;
  }
}

// In-memory processed event ledger for fallback and fast cache
const inMemoryProcessedEvents = new Set<string>();

export function isEventProcessed(eventId: string): boolean {
  return inMemoryProcessedEvents.has(eventId);
}

export function recordProcessedEvent(eventId: string): void {
  inMemoryProcessedEvents.add(eventId);
}

/**
 * Persists webhook event durably in PostgreSQL payment_webhook_events
 * Enforces database-level idempotency
 */
export async function recordWebhookDurable(
  eventId: string,
  eventType: string,
  payload: any
): Promise<{ alreadyProcessed: boolean; error?: string }> {
  // Check fast cache first
  if (isEventProcessed(eventId)) {
    return { alreadyProcessed: true };
  }

  const supabase = getServerSupabase();
  if (!supabase) {
    // Record in local cache
    recordProcessedEvent(eventId);
    return { alreadyProcessed: false };
  }

  try {
    // Check database idempotency table
    const { data: existing } = await supabase
      .from('payment_webhook_events')
      .select('event_id, processed')
      .eq('event_id', eventId)
      .maybeSingle();

    if (existing) {
      recordProcessedEvent(eventId);
      return { alreadyProcessed: true };
    }

    // Insert durable record
    const { error: insertError } = await supabase
      .from('payment_webhook_events')
      .insert({
        event_id: eventId,
        event_type: eventType,
        payload,
        processed: true,
        processed_at: new Date().toISOString(),
      });

    if (insertError && insertError.code === '23505') {
      // Unique violation means already processed
      recordProcessedEvent(eventId);
      return { alreadyProcessed: true };
    }

    recordProcessedEvent(eventId);
    return { alreadyProcessed: false };
  } catch (err: any) {
    recordProcessedEvent(eventId);
    return { alreadyProcessed: false, error: err.message };
  }
}

/**
 * Validates subscription state transitions based on Razorpay webhook events
 */
export function transitionSubscriptionState(
  currentStatus: string,
  eventType: string
): { newStatus: 'ACTIVE' | 'PAST_DUE' | 'CANCELLED' | 'EXPIRED'; periodExtended: boolean } {
  switch (eventType) {
    case 'subscription.charged':
    case 'payment.captured':
    case 'order.paid':
      return { newStatus: 'ACTIVE', periodExtended: true };

    case 'subscription.halted':
    case 'payment.failed':
      return { newStatus: 'PAST_DUE', periodExtended: false };

    case 'subscription.cancelled':
      return { newStatus: 'CANCELLED', periodExtended: false };

    case 'subscription.completed':
      return { newStatus: 'EXPIRED', periodExtended: false };

    default:
      return {
        newStatus: (currentStatus as any) || 'ACTIVE',
        periodExtended: false,
      };
  }
}

export interface ServerSubscriptionResolution {
  subscription: SubscriptionRecord | null;
  entitlement: SubscriptionEntitlement;
  planLimits?: PlanResourceLimits;
}

export interface SubscriptionGateResult {
  allowed: boolean;
  statusCode: 200 | 403 | 503;
  entitlement: SubscriptionEntitlement;
  errorBody?: {
    error: string;
    code: string;
    message: string;
    subscriptionStatus: string;
    currentPeriodEnd: string | null;
    redirectTo: string;
  };
}

/**
 * Queries `business_subscriptions` + `subscription_plans` for the caller's verified organizationId
 * and evaluates UTC service period entitlement + plan activation + plan resource limits.
 * Fails closed on DB errors (503) or missing/expired/suspended/inactive-plan subscriptions (403).
 */
export async function resolveOrganizationSubscription(
  organizationId: string,
  supabaseOverride?: SupabaseClient | null,
  options?: { now?: Date }
): Promise<ServerSubscriptionResolution> {
  const cleanOrgId = String(organizationId || '').trim();
  if (!cleanOrgId) {
    const entitlement = evaluateSubscriptionEntitlement(null, {
      expectedOrganizationId: '',
      lookupStatus: 'MISSING',
      now: options?.now,
    });
    return { subscription: null, entitlement };
  }

  const supabase = supabaseOverride === undefined ? getServerSupabase() : supabaseOverride;
  const isProd = process.env.NODE_ENV === 'production' || process.env.VITE_APP_ENV === 'production';

  if (!supabase) {
    if (!isProd && process.env.VITE_DEV_LOCAL_MODE === 'true') {
      const nowMs = (options?.now ?? new Date()).getTime();
      const devLimits: PlanResourceLimits = {
        maxBranches: AUTHORITATIVE_PLANS.plan_growth_monthly.maxBranches,
        maxUsers: AUTHORITATIVE_PLANS.plan_growth_monthly.maxUsers,
        maxTerminals: AUTHORITATIVE_PLANS.plan_growth_monthly.maxTerminals,
      };
      const devSub: SubscriptionRecord = {
        id: `dev_sub_${cleanOrgId.slice(0, 12)}`,
        organizationId: cleanOrgId,
        planId: 'plan_growth_monthly',
        status: 'ACTIVE',
        billingInterval: 'MONTHLY',
        currentPeriodStart: new Date(nowMs - 86400000).toISOString(),
        currentPeriodEnd: new Date(nowMs + 30 * 86400000).toISOString(),
        cancelAtPeriodEnd: false,
      };
      return {
        subscription: devSub,
        planLimits: devLimits,
        entitlement: evaluateSubscriptionEntitlement(devSub, {
          expectedOrganizationId: cleanOrgId,
          lookupStatus: 'OK',
          planIsActive: true,
          planLimits: devLimits,
          now: options?.now,
        }),
      };
    }

    return {
      subscription: null,
      entitlement: evaluateSubscriptionEntitlement(null, {
        expectedOrganizationId: cleanOrgId,
        lookupStatus: 'ERROR',
        errorMessage: 'Subscription verification unavailable: Supabase server client is not configured.',
        now: options?.now,
      }),
    };
  }

  try {
    const { data, error } = await supabase
      .from('business_subscriptions')
      .select(SELECT_COLUMNS.businessSubscriptions)
      .eq('organization_id', cleanOrgId)
      .limit(1)
      .maybeSingle();

    if (error) {
      return {
        subscription: null,
        entitlement: evaluateSubscriptionEntitlement(null, {
          expectedOrganizationId: cleanOrgId,
          lookupStatus: 'ERROR',
          errorMessage: `Subscription lookup failed: ${error.message}`,
          now: options?.now,
        }),
      };
    }

    if (!data) {
      return {
        subscription: null,
        entitlement: evaluateSubscriptionEntitlement(null, {
          expectedOrganizationId: cleanOrgId,
          lookupStatus: 'MISSING',
          now: options?.now,
        }),
      };
    }

    const normalized = normalizeSubscriptionRecord(data);
    let planIsActive = true;
    let planLimits: PlanResourceLimits | undefined;

    if (normalized?.planId) {
      const { data: planRow, error: planErr } = await supabase
        .from('subscription_plans')
        .select('id, is_active, max_branches, max_users, max_terminals')
        .eq('id', normalized.planId)
        .limit(1)
        .maybeSingle();

      if (planErr && !isMissingColumnOrTableError(planErr)) {
        return {
          subscription: normalized,
          entitlement: evaluateSubscriptionEntitlement(null, {
            expectedOrganizationId: cleanOrgId,
            lookupStatus: 'ERROR',
            errorMessage: `Subscription plan lookup failed: ${planErr.message}`,
            now: options?.now,
          }),
        };
      }

      if (planRow) {
        planIsActive = planRow.is_active !== false;
        planLimits = {
          maxBranches: Number(planRow.max_branches ?? 1),
          maxUsers: Number(planRow.max_users ?? 2),
          maxTerminals: Number(planRow.max_terminals ?? 1),
        };
      } else {
        const knownFallback = AUTHORITATIVE_PLANS[normalized.planId];
        if (knownFallback) {
          planLimits = {
            maxBranches: knownFallback.maxBranches,
            maxUsers: knownFallback.maxUsers,
            maxTerminals: knownFallback.maxTerminals,
          };
        } else {
          planIsActive = false;
        }
      }
    } else {
      planIsActive = false;
    }

    const entitlement = evaluateSubscriptionEntitlement(normalized, {
      expectedOrganizationId: cleanOrgId,
      lookupStatus: 'OK',
      planIsActive,
      planLimits,
      now: options?.now,
    });
    return {
      subscription: normalized,
      planLimits,
      entitlement,
    };
  } catch (err: any) {
    return {
      subscription: null,
      entitlement: evaluateSubscriptionEntitlement(null, {
        expectedOrganizationId: cleanOrgId,
        lookupStatus: 'ERROR',
        errorMessage: `Subscription service error: ${err?.message || 'Unable to verify subscription'}`,
        now: options?.now,
      }),
    };
  }
}

/**
 * Reusable server-side guard enforcing active SaaS subscription entitlement across protected API routes.
 */
export async function requireActiveSubscription(params: {
  organizationId: string;
  supabase?: SupabaseClient | null;
  now?: Date;
}): Promise<SubscriptionGateResult> {
  const { entitlement } = await resolveOrganizationSubscription(
    params.organizationId,
    params.supabase,
    { now: params.now }
  );

  if (entitlement.entitled) {
    return {
      allowed: true,
      statusCode: 200,
      entitlement,
    };
  }

  return {
    allowed: false,
    statusCode: entitlement.httpStatus === 503 ? 503 : 403,
    entitlement,
    errorBody: {
      error: entitlement.httpStatus === 503 ? 'Service Unavailable' : 'Subscription Required',
      code: entitlement.code,
      message: entitlement.message,
      subscriptionStatus: entitlement.status,
      currentPeriodEnd: entitlement.currentPeriodEnd ?? null,
      redirectTo: '/subscriptions',
    },
  };
}

/**
 * Enforces plan resource quotas (max_users, max_branches, max_terminals) server-side.
 */
export async function enforcePlanResourceLimit(params: {
  organizationId: string;
  resource: 'BRANCHES' | 'USERS' | 'TERMINALS';
  currentCount: number;
  requestedDelta?: number;
  supabase?: SupabaseClient | null;
  now?: Date;
}): Promise<{ allowed: boolean; statusCode: 200 | 403 | 503; maxAllowed: number | null; message?: string }> {
  const sub = await resolveOrganizationSubscription(params.organizationId, params.supabase, {
    now: params.now,
  });
  if (!sub.entitlement.entitled) {
    return {
      allowed: false,
      statusCode: sub.entitlement.httpStatus,
      maxAllowed: null,
      message: sub.entitlement.message,
    };
  }
  const check = checkPlanResourceLimit({
    resource: params.resource,
    currentCount: params.currentCount,
    requestedDelta: params.requestedDelta,
    limits: sub.planLimits,
  });
  if (!check.allowed) {
    return {
      allowed: false,
      statusCode: 403,
      maxAllowed: check.maxAllowed,
      message: check.message,
    };
  }
  return {
    allowed: true,
    statusCode: 200,
    maxAllowed: check.maxAllowed,
  };
}

