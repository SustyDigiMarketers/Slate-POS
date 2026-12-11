/**
 * SLATE POS — Authoritative SaaS Subscription Entitlement Evaluator
 *
 * Shared pure evaluation logic used consistently across:
 * - React authentication & route guards (LoginPage, App.tsx)
 * - Client store hydration & outbox guards (offlineStore)
 * - Express & Vercel serverless API routes (/api/*, server.ts)
 *
 * Security & Correctness Guarantees:
 * - Consistent UTC timestamp comparison: valid strictly during [current_period_start, current_period_end)
 * - Subscription is NEVER considered valid at or beyond current_period_end
 * - Distinguishes transient DB/network errors (503 SERVICE_ERROR) from confirmed expiry/missing (403)
 * - Fails closed on missing records, invalid dates, unknown statuses, or mismatched organizationId
 * - Preserves paid access for CANCELLED subscriptions only while current_period_end > now
 */

export type SubscriptionLookupStatus = 'OK' | 'MISSING' | 'ERROR';

export interface SubscriptionRecord {
  id?: string;
  organizationId: string;
  planId: string;
  status: string;
  billingInterval: 'MONTHLY' | 'ANNUAL' | string;
  currentPeriodStart?: string | null;
  currentPeriodEnd?: string | null;
  cancelAtPeriodEnd?: boolean;
  canceledAt?: string | null;
  providerSubscriptionId?: string | null;
  providerCustomerId?: string | null;
  updatedAt?: string | null;
}

export type SubscriptionEntitlementReason =
  | 'ACTIVE'
  | 'TRIALING'
  | 'CANCELLED_GRACE_ACTIVE'
  | 'EXPIRED'
  | 'NOT_STARTED'
  | 'CANCELLED_EXPIRED'
  | 'PAST_DUE'
  | 'PENDING'
  | 'SUSPENDED'
  | 'PLAN_INACTIVE'
  | 'MISSING'
  | 'INVALID_ORG'
  | 'INVALID_STATUS'
  | 'INVALID_DATES'
  | 'SERVICE_ERROR';

export type SubscriptionErrorCode =
  | 'SUBSCRIPTION_ACTIVE'
  | 'SUBSCRIPTION_EXPIRED'
  | 'SUBSCRIPTION_NOT_STARTED'
  | 'SUBSCRIPTION_CANCELLED'
  | 'SUBSCRIPTION_PAST_DUE'
  | 'SUBSCRIPTION_PENDING'
  | 'SUBSCRIPTION_SUSPENDED'
  | 'SUBSCRIPTION_PLAN_INACTIVE'
  | 'SUBSCRIPTION_MISSING'
  | 'SUBSCRIPTION_INVALID_ORG'
  | 'SUBSCRIPTION_INVALID'
  | 'SUBSCRIPTION_SERVICE_UNAVAILABLE';

export interface PlanResourceLimits {
  maxBranches: number;
  maxUsers: number;
  maxTerminals: number;
}

export interface SubscriptionEntitlement {
  entitled: boolean;
  reason: SubscriptionEntitlementReason;
  lookupStatus: SubscriptionLookupStatus;
  status: string;
  organizationId: string;
  planId?: string;
  planLimits?: PlanResourceLimits;
  billingInterval?: string;
  currentPeriodStart?: string | null;
  currentPeriodEnd?: string | null;
  cancelAtPeriodEnd?: boolean;
  canceledAt?: string | null;
  isGraceCancelled: boolean;
  daysRemaining: number;
  httpStatus: 200 | 403 | 503;
  code: SubscriptionErrorCode;
  message: string;
  checkedAt: string;
}

export interface NormalizedSubscriptionPlan {
  id: string;
  name: string;
  tier: 'STARTER' | 'GROWTH' | 'ENTERPRISE' | string;
  tagline: string;
  billingInterval: 'MONTHLY' | 'ANNUAL';
  priceInr: number;
  gstPercentage: number;
  gstAmountInr: number;
  totalAmountInr: number;
  totalAmountPaisa: number;
  maxBranches: number;
  maxUsers: number;
  maxTerminals: number;
  features: string[];
  isPopular: boolean;
  isActive: boolean;
}

const VALID_ALLOWED_STATUSES = new Set(['ACTIVE', 'TRIALING', 'CANCELLED', 'CANCELED']);

/**
 * Parses PostgreSQL TIMESTAMPTZ or ISO-8601 UTC date strings safely into UTC epoch ms.
 */
export function parseUtcTimestampMs(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== 'string') {
    return null;
  }
  let normalized = value.trim();
  if (!normalized) return null;
  // Handle Postgres format like "2026-12-04 10:15:30+00"
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(normalized)) {
    normalized = normalized.replace(' ', 'T');
  }
  // Normalize "+00" short offset to "+00:00" for consistent JS Date parsing
  if (/[+-]\d{2}$/.test(normalized)) {
    normalized = `${normalized}:00`;
  }
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Normalizes a database row (snake_case) or API object (camelCase) into a SubscriptionRecord.
 */
export function normalizeSubscriptionRecord(row: any): SubscriptionRecord | null {
  if (!row || typeof row !== 'object') {
    return null;
  }

  const organizationId = String(row.organization_id ?? row.organizationId ?? '').trim();
  const planId = String(row.plan_id ?? row.planId ?? '').trim();
  const status = String(row.status ?? '').trim().toUpperCase();
  const billingInterval = String(row.billing_interval ?? row.billingInterval ?? 'MONTHLY')
    .trim()
    .toUpperCase();
  const currentPeriodStart = row.current_period_start ?? row.currentPeriodStart ?? null;
  const currentPeriodEnd = row.current_period_end ?? row.currentPeriodEnd ?? null;
  const cancelAtPeriodEnd = Boolean(row.cancel_at_period_end ?? row.cancelAtPeriodEnd ?? false);
  const canceledAt = row.canceled_at ?? row.canceledAt ?? null;
  const providerSubscriptionId =
    row.provider_subscription_id ?? row.providerSubscriptionId ?? null;
  const providerCustomerId = row.provider_customer_id ?? row.providerCustomerId ?? null;
  const updatedAt = row.updated_at ?? row.updatedAt ?? null;

  return {
    id: row.id ? String(row.id) : undefined,
    organizationId,
    planId,
    status,
    billingInterval,
    currentPeriodStart,
    currentPeriodEnd,
    cancelAtPeriodEnd,
    canceledAt,
    providerSubscriptionId,
    providerCustomerId,
    updatedAt,
  };
}

/**
 * Normalizes a `subscription_plans` DB row or authoritative plan entry into UI/API plan shape.
 */
export function normalizeSubscriptionPlanRow(row: any): NormalizedSubscriptionPlan {
  const priceInr = Number(row.price_inr ?? row.basePriceInr ?? row.priceInr ?? 0);
  const gstPercentage = Number(row.gst_percentage ?? row.gstPercentage ?? 18);
  const gstAmountInr =
    row.gstAmountInr !== undefined
      ? Number(row.gstAmountInr)
      : Math.round(priceInr * (gstPercentage / 100));
  const totalAmountInr =
    row.totalAmountInr !== undefined ? Number(row.totalAmountInr) : priceInr + gstAmountInr;
  const totalAmountPaisa =
    row.totalAmountPaisa !== undefined
      ? Number(row.totalAmountPaisa)
      : Math.round(totalAmountInr * 100);
  const billingRaw = String(row.billing_interval ?? row.billingInterval ?? 'MONTHLY')
    .trim()
    .toUpperCase();
  const billingInterval: 'MONTHLY' | 'ANNUAL' = billingRaw === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY';

  return {
    id: String(row.id || ''),
    name: String(row.name || ''),
    tier: String(row.tier || 'STARTER').toUpperCase(),
    tagline: String(row.tagline || ''),
    billingInterval,
    priceInr,
    gstPercentage,
    gstAmountInr,
    totalAmountInr,
    totalAmountPaisa,
    maxBranches: Number(row.max_branches ?? row.maxBranches ?? 1),
    maxUsers: Number(row.max_users ?? row.maxUsers ?? 2),
    maxTerminals: Number(row.max_terminals ?? row.maxTerminals ?? 1),
    features: Array.isArray(row.features) ? row.features.map((f: any) => String(f)) : [],
    isPopular: Boolean(row.is_popular ?? row.isPopular ?? false),
    isActive: row.is_active !== false && row.isActive !== false,
  };
}

export function formatSubscriptionBoundaryDate(isoOrDate: string | null | undefined): string {
  const ms = parseUtcTimestampMs(isoOrDate);
  if (ms === null) return 'Unknown date';
  return new Date(ms).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Authoritative SaaS Subscription Entitlement Check.
 *
 * Boundary semantics (UTC):
 * - Valid iff status is ACTIVE, TRIALING, or CANCELLED (remaining paid grace)
 * - AND current_period_start <= now < current_period_end
 * - Once now >= current_period_end, the subscription is treated as expired/inactive.
 */
export function checkPlanResourceLimit(params: {
  resource: 'BRANCHES' | 'USERS' | 'TERMINALS';
  currentCount: number;
  requestedDelta?: number;
  limits: PlanResourceLimits | null | undefined;
}): { allowed: boolean; maxAllowed: number | null; projectedCount: number; message?: string } {
  const delta = params.requestedDelta ?? 1;
  const projectedCount = params.currentCount + delta;
  if (!params.limits) {
    return { allowed: true, maxAllowed: null, projectedCount };
  }
  const maxAllowed =
    params.resource === 'BRANCHES'
      ? params.limits.maxBranches
      : params.resource === 'USERS'
        ? params.limits.maxUsers
        : params.limits.maxTerminals;

  if (Number.isFinite(maxAllowed) && maxAllowed > 0 && projectedCount > maxAllowed) {
    const label =
      params.resource === 'BRANCHES'
        ? 'branches/outlets'
        : params.resource === 'USERS'
          ? 'active staff users'
          : 'POS terminals';
    return {
      allowed: false,
      maxAllowed,
      projectedCount,
      message: `Your subscription plan limits ${label} to ${maxAllowed}. Upgrade your subscription plan to increase this limit.`,
    };
  }
  return { allowed: true, maxAllowed, projectedCount };
}

export function evaluateSubscriptionEntitlement(
  recordInput: SubscriptionRecord | any | null | undefined,
  options?: {
    now?: Date | string | number;
    expectedOrganizationId?: string;
    lookupStatus?: SubscriptionLookupStatus;
    errorMessage?: string;
    planIsActive?: boolean;
    planLimits?: PlanResourceLimits;
  }
): SubscriptionEntitlement {
  const nowMs = parseUtcTimestampMs(options?.now ?? Date.now()) ?? Date.now();
  const checkedAt = new Date(nowMs).toISOString();
  const expectedOrgId = String(options?.expectedOrganizationId ?? '').trim();
  const lookupStatus = options?.lookupStatus ?? (recordInput ? 'OK' : 'MISSING');

  if (lookupStatus === 'ERROR') {
    return {
      entitled: false,
      reason: 'SERVICE_ERROR',
      lookupStatus: 'ERROR',
      status: 'UNKNOWN',
      organizationId: expectedOrgId,
      isGraceCancelled: false,
      daysRemaining: 0,
      httpStatus: 503,
      code: 'SUBSCRIPTION_SERVICE_UNAVAILABLE',
      message:
        options?.errorMessage ||
        'Unable to verify your organization subscription right now due to a service or network error. Please retry in a moment.',
      checkedAt,
    };
  }

  if (options?.expectedOrganizationId !== undefined && !expectedOrgId) {
    return {
      entitled: false,
      reason: 'INVALID_ORG',
      lookupStatus: lookupStatus === 'OK' ? 'OK' : 'MISSING',
      status: 'UNKNOWN',
      organizationId: '',
      isGraceCancelled: false,
      daysRemaining: 0,
      httpStatus: 403,
      code: 'SUBSCRIPTION_INVALID_ORG',
      message: 'No valid business organization is associated with your account.',
      checkedAt,
    };
  }

  const record = recordInput ? normalizeSubscriptionRecord(recordInput) : null;

  if (!record || lookupStatus === 'MISSING' || record.status === 'NO_ACTIVE_SUBSCRIPTION') {
    return {
      entitled: false,
      reason: 'MISSING',
      lookupStatus: 'MISSING',
      status: 'NO_ACTIVE_SUBSCRIPTION',
      organizationId: expectedOrgId || record?.organizationId || '',
      planId: record?.planId || undefined,
      billingInterval: record?.billingInterval || 'MONTHLY',
      currentPeriodStart: record?.currentPeriodStart ?? null,
      currentPeriodEnd: record?.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: Boolean(record?.cancelAtPeriodEnd),
      canceledAt: record?.canceledAt ?? null,
      isGraceCancelled: false,
      daysRemaining: 0,
      httpStatus: 403,
      code: 'SUBSCRIPTION_MISSING',
      message:
        'Your organization does not have an active SLATE POS subscription. Please select and activate a subscription plan to continue.',
      checkedAt,
    };
  }

  if (!record.organizationId || (expectedOrgId && record.organizationId !== expectedOrgId)) {
    return {
      entitled: false,
      reason: 'INVALID_ORG',
      lookupStatus: 'OK',
      status: record.status || 'UNKNOWN',
      organizationId: expectedOrgId || record.organizationId,
      planId: record.planId,
      billingInterval: record.billingInterval,
      currentPeriodStart: record.currentPeriodStart ?? null,
      currentPeriodEnd: record.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: Boolean(record.cancelAtPeriodEnd),
      canceledAt: record.canceledAt ?? null,
      isGraceCancelled: false,
      daysRemaining: 0,
      httpStatus: 403,
      code: 'SUBSCRIPTION_INVALID_ORG',
      message: 'Subscription record does not match your authenticated business organization.',
      checkedAt,
    };
  }

  const normalizedStatus = String(record.status || '').trim().toUpperCase();
  const baseFields = {
    lookupStatus: 'OK' as const,
    status: normalizedStatus || 'UNKNOWN',
    organizationId: record.organizationId,
    planId: record.planId || undefined,
    planLimits: options?.planLimits,
    billingInterval: record.billingInterval || 'MONTHLY',
    currentPeriodStart: record.currentPeriodStart ?? null,
    currentPeriodEnd: record.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: Boolean(record.cancelAtPeriodEnd),
    canceledAt: record.canceledAt ?? null,
    checkedAt,
  };

  if (normalizedStatus === 'EXPIRED') {
    return {
      ...baseFields,
      entitled: false,
      reason: 'EXPIRED',
      isGraceCancelled: false,
      daysRemaining: 0,
      httpStatus: 403,
      code: 'SUBSCRIPTION_EXPIRED',
      message: record.currentPeriodEnd
        ? `Your subscription expired on ${formatSubscriptionBoundaryDate(record.currentPeriodEnd)}. Please renew your plan to restore workspace access.`
        : 'Your organization subscription has expired. Please renew your plan to restore workspace access.',
    };
  }

  if (normalizedStatus === 'PENDING') {
    return {
      ...baseFields,
      entitled: false,
      reason: 'PENDING',
      isGraceCancelled: false,
      daysRemaining: 0,
      httpStatus: 403,
      code: 'SUBSCRIPTION_PENDING',
      message:
        'Your subscription payment is still pending confirmation. Complete checkout or await payment verification to unlock SLATE POS.',
    };
  }

  if (normalizedStatus === 'PAST_DUE') {
    return {
      ...baseFields,
      entitled: false,
      reason: 'PAST_DUE',
      isGraceCancelled: false,
      daysRemaining: 0,
      httpStatus: 403,
      code: 'SUBSCRIPTION_PAST_DUE',
      message:
        'Your organization subscription payment failed or is past due. Please renew or update billing to restore workspace access.',
    };
  }

  if (normalizedStatus === 'SUSPENDED') {
    return {
      ...baseFields,
      entitled: false,
      reason: 'SUSPENDED',
      isGraceCancelled: false,
      daysRemaining: 0,
      httpStatus: 403,
      code: 'SUBSCRIPTION_SUSPENDED',
      message:
        'Your organization subscription has been suspended. Please resolve billing or contact support to restore workspace access.',
    };
  }

  if (!VALID_ALLOWED_STATUSES.has(normalizedStatus)) {
    return {
      ...baseFields,
      entitled: false,
      reason: 'INVALID_STATUS',
      isGraceCancelled: false,
      daysRemaining: 0,
      httpStatus: 403,
      code: 'SUBSCRIPTION_INVALID',
      message: `Subscription status "${normalizedStatus || 'UNKNOWN'}" is not active. Please choose an active subscription plan.`,
    };
  }

  if (options?.planIsActive === false) {
    return {
      ...baseFields,
      entitled: false,
      reason: 'PLAN_INACTIVE',
      isGraceCancelled: false,
      daysRemaining: 0,
      httpStatus: 403,
      code: 'SUBSCRIPTION_PLAN_INACTIVE',
      message:
        'Your organization references an inactive or discontinued subscription plan. Please switch to an active subscription plan to continue.',
    };
  }

  const endMs = parseUtcTimestampMs(record.currentPeriodEnd);
  if (endMs === null) {
    return {
      ...baseFields,
      entitled: false,
      reason: 'INVALID_DATES',
      isGraceCancelled: false,
      daysRemaining: 0,
      httpStatus: 403,
      code: 'SUBSCRIPTION_INVALID',
      message: 'Subscription service end date could not be verified. Please contact support or renew your plan.',
    };
  }

  const startMs = parseUtcTimestampMs(record.currentPeriodStart);
  if (startMs === null || startMs > endMs) {
    return {
      ...baseFields,
      entitled: false,
      reason: 'INVALID_DATES',
      isGraceCancelled: false,
      daysRemaining: 0,
      httpStatus: 403,
      code: 'SUBSCRIPTION_INVALID',
      message: 'Subscription service period dates are invalid. Please contact support or renew your plan.',
    };
  }

  if (nowMs < startMs) {
    return {
      ...baseFields,
      entitled: false,
      reason: 'NOT_STARTED',
      isGraceCancelled: false,
      daysRemaining: 0,
      httpStatus: 403,
      code: 'SUBSCRIPTION_NOT_STARTED',
      message: `Your subscription service period starts on ${formatSubscriptionBoundaryDate(record.currentPeriodStart)} and is not yet active.`,
    };
  }

  const isCancelledStatus = normalizedStatus === 'CANCELLED' || normalizedStatus === 'CANCELED';

  // Strict exclusive end boundary: if now >= current_period_end, period has ended
  if (nowMs >= endMs) {
    return {
      ...baseFields,
      entitled: false,
      reason: isCancelledStatus ? 'CANCELLED_EXPIRED' : 'EXPIRED',
      status: isCancelledStatus ? 'CANCELLED' : 'EXPIRED',
      isGraceCancelled: false,
      daysRemaining: 0,
      httpStatus: 403,
      code: isCancelledStatus ? 'SUBSCRIPTION_CANCELLED' : 'SUBSCRIPTION_EXPIRED',
      message: isCancelledStatus
        ? `Your cancelled subscription ended on ${formatSubscriptionBoundaryDate(record.currentPeriodEnd)}. Subscribe again to restore access.`
        : `Your subscription period ended on ${formatSubscriptionBoundaryDate(record.currentPeriodEnd)}. Please renew your plan to continue.`,
    };
  }

  const msRemaining = Math.max(0, endMs - nowMs);
  const daysRemaining = Math.max(1, Math.ceil(msRemaining / 86400000));

  if (isCancelledStatus) {
    return {
      ...baseFields,
      entitled: true,
      reason: 'CANCELLED_GRACE_ACTIVE',
      isGraceCancelled: true,
      daysRemaining,
      httpStatus: 200,
      code: 'SUBSCRIPTION_ACTIVE',
      message: `Subscription cancelled; active paid access continues until ${formatSubscriptionBoundaryDate(record.currentPeriodEnd)}.`,
    };
  }

  return {
    ...baseFields,
    entitled: true,
    reason: normalizedStatus === 'TRIALING' ? 'TRIALING' : 'ACTIVE',
    isGraceCancelled: Boolean(record.cancelAtPeriodEnd),
    daysRemaining,
    httpStatus: 200,
    code: 'SUBSCRIPTION_ACTIVE',
    message:
      normalizedStatus === 'TRIALING'
        ? `Trial active through ${formatSubscriptionBoundaryDate(record.currentPeriodEnd)}.`
        : `Subscription active through ${formatSubscriptionBoundaryDate(record.currentPeriodEnd)}.`,
  };
}
