/**
 * SLATE POS — Organization, Branches, Subscriptions, Staff & Role Navigation Service
 */

import { Branch, Organization, UserProfile, UserRole } from '../../types';
import { sanitizeBrandImageUrl } from '../branding';
import { hasPermission } from '../permissions';
import {
  evaluateSubscriptionEntitlement,
  normalizeSubscriptionPlanRow,
  normalizeSubscriptionRecord,
  type NormalizedSubscriptionPlan,
  type SubscriptionEntitlement,
  type SubscriptionRecord,
} from '../subscriptionEntitlement';
import { SELECT_COLUMNS } from './columns';
import { resolveApiUrl } from '../apiUrl';
import {
  cachedTenantQuery,
  getSupabase,
  getSupabaseSession,
  invalidateTenantCache,
  isSupabaseConfigured,
} from './core';
import { checkResponseForSessionRevocation, getSessionTokenHeader } from './sessionService';

export async function fetchOrganizationBranches(organizationId: string): Promise<Branch[] | null> {
  const supabase = getSupabase();
  if (!supabase || !organizationId) return null;

  return cachedTenantQuery({
    namespace: 'stores',
    organizationId,
    fetcher: async () => {
      try {
        const { data, error } = await supabase
          .from('stores')
          .select(SELECT_COLUMNS.stores)
          .eq('organization_id', organizationId)
          .eq('is_active', true);

        if (error || !data) return null;

        return data.map((row: any) => ({
          id: row.id,
          organizationId: row.organization_id,
          code: row.code || 'MAIN-01',
          name: row.name,
          city: row.city,
          state: row.state,
          address: row.address,
          phone: row.phone,
          isMainBranch: Boolean(row.is_headquarters),
          activeTerminalCount: row.max_terminals || 4,
        }));
      } catch {
        return null;
      }
    },
  });
}

export async function fetchOrganizationStaffFromSupabase(
  organizationId: string,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<UserProfile[] | null> {
  const supabase = getSupabase();
  if (!supabase || !organizationId) return null;

  return cachedTenantQuery({
    namespace: 'staff_users',
    organizationId,
    key: 'all',
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
    fetcher: async () => {
      try {
        const { data, error } = await supabase
          .from('user_profiles')
          .select(SELECT_COLUMNS.userProfiles)
          .eq('organization_id', organizationId)
          .eq('is_active', true)
          .order('name', { ascending: true });

        if (error || !Array.isArray(data)) return null;

        return data.map((row: any) => ({
          id: row.id,
          userCode: row.user_code || undefined,
          name: row.name,
          email: row.email,
          phone: row.phone || '',
          role: row.role as UserRole,
          organizationId: row.organization_id,
          branchId: row.branch_id,
          avatarUrl: row.avatar_url || undefined,
          permissions: Array.isArray(row.permissions) ? row.permissions : [],
        }));
      } catch {
        return null;
      }
    },
  });
}

export interface OrganizationSubscriptionLookupResult {
  lookupStatus: 'OK' | 'MISSING' | 'ERROR';
  subscription: SubscriptionRecord | null;
  entitlement: SubscriptionEntitlement;
  errorMessage?: string;
}

export async function fetchOrganizationSubscriptionEntitlement(
  organizationId: string,
  options?: { now?: Date }
): Promise<OrganizationSubscriptionLookupResult> {
  const cleanOrgId = String(organizationId || '').trim();
  if (!cleanOrgId) {
    const entitlement = evaluateSubscriptionEntitlement(null, {
      expectedOrganizationId: '',
      lookupStatus: 'MISSING',
      now: options?.now,
    });
    return { lookupStatus: 'MISSING', subscription: null, entitlement };
  }

  // 1. Prefer verified server-side endpoint (/api/auth-me) when browser session exists so
  //    all authenticated roles (including Cashier, Manager, Store Officer) get authoritative org entitlement.
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    try {
      const { session } = await getSupabaseSession();
      if (session?.access_token) {
        const res = await fetch(resolveApiUrl('/api/auth-me'), {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            ...getSessionTokenHeader(),
          },
        });
        await checkResponseForSessionRevocation(res);
        if (res.ok) {
          const json = await res.json().catch(() => null);
          const apiEntitlement = json?.entitlement;
          const apiSub = json?.subscription ? normalizeSubscriptionRecord(json.subscription) : null;
          if (apiEntitlement) {
            if (apiEntitlement.lookupStatus === 'ERROR') {
              const msg = apiEntitlement.message || 'Unable to verify subscription status.';
              return {
                lookupStatus: 'ERROR',
                subscription: null,
                errorMessage: msg,
                entitlement: evaluateSubscriptionEntitlement(null, {
                  expectedOrganizationId: cleanOrgId,
                  lookupStatus: 'ERROR',
                  errorMessage: msg,
                  now: options?.now,
                }),
              };
            }
            const lookupStatus = apiSub ? 'OK' : 'MISSING';
            const apiPlanLimits = json?.planLimits || apiEntitlement.planLimits;
            const apiPlanIsActive = apiEntitlement.reason !== 'PLAN_INACTIVE';
            const entitlement = evaluateSubscriptionEntitlement(apiSub, {
              expectedOrganizationId: cleanOrgId,
              lookupStatus,
              planIsActive: apiPlanIsActive,
              planLimits: apiPlanLimits,
              now: options?.now,
            });
            return {
              lookupStatus,
              subscription: apiSub,
              entitlement,
            };
          }
        }
      }
    } catch {
      // Fallback to direct Supabase checks below when /api/auth-me is unavailable
    }
  }

  const supabase = getSupabase();
  if (!supabase) {
    const msg = 'Supabase client is unavailable to verify organization subscription.';
    return {
      lookupStatus: 'ERROR',
      subscription: null,
      errorMessage: msg,
      entitlement: evaluateSubscriptionEntitlement(null, {
        expectedOrganizationId: cleanOrgId,
        lookupStatus: 'ERROR',
        errorMessage: msg,
        now: options?.now,
      }),
    };
  }

  const resolvePlanDetails = async (planId?: string, seedRow?: any) => {
    if (
      seedRow &&
      (seedRow.max_branches !== undefined || seedRow.max_users !== undefined || seedRow.max_terminals !== undefined)
    ) {
      return {
        planIsActive: seedRow.plan_is_active !== false,
        planLimits: {
          maxBranches: Number(seedRow.max_branches ?? 1),
          maxUsers: Number(seedRow.max_users ?? 2),
          maxTerminals: Number(seedRow.max_terminals ?? 1),
        },
      };
    }
    if (!planId) return { planIsActive: true, planLimits: undefined };
    try {
      const { data: planRow, error: planErr } = await supabase
        .from('subscription_plans')
        .select('id, is_active, max_branches, max_users, max_terminals')
        .eq('id', planId)
        .limit(1)
        .maybeSingle();

      if (planErr || !planRow) {
        return { planIsActive: true, planLimits: undefined };
      }
      return {
        planIsActive: planRow.is_active !== false,
        planLimits: {
          maxBranches: Number(planRow.max_branches ?? 1),
          maxUsers: Number(planRow.max_users ?? 2),
          maxTerminals: Number(planRow.max_terminals ?? 1),
        },
      };
    } catch {
      return { planIsActive: true, planLimits: undefined };
    }
  };

  // 2. Try SECURITY DEFINER RPC get_my_subscription_status() (works for all authenticated roles under strict RLS)
  try {
    const { data: rpcData, error: rpcError } = await supabase.rpc('get_my_subscription_status');
    if (!rpcError) {
      const rpcRow = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      if (!rpcRow) {
        return {
          lookupStatus: 'MISSING',
          subscription: null,
          entitlement: evaluateSubscriptionEntitlement(null, {
            expectedOrganizationId: cleanOrgId,
            lookupStatus: 'MISSING',
            now: options?.now,
          }),
        };
      }
      const normalized = normalizeSubscriptionRecord(rpcRow);
      const { planIsActive, planLimits } = await resolvePlanDetails(normalized?.planId, rpcRow);
      return {
        lookupStatus: 'OK',
        subscription: normalized,
        entitlement: evaluateSubscriptionEntitlement(normalized, {
          expectedOrganizationId: cleanOrgId,
          lookupStatus: 'OK',
          planIsActive,
          planLimits,
          now: options?.now,
        }),
      };
    }
    const rpcMsg = String(rpcError?.message || '').toLowerCase();
    const rpcCode = String(rpcError?.code || '').toUpperCase();
    const isMissingFn =
      rpcCode === '42883' ||
      rpcCode === 'PGRST202' ||
      rpcMsg.includes('does not exist') ||
      rpcMsg.includes('could not find the function');
    if (!isMissingFn) {
      return {
        lookupStatus: 'ERROR',
        subscription: null,
        errorMessage: rpcError.message,
        entitlement: evaluateSubscriptionEntitlement(null, {
          expectedOrganizationId: cleanOrgId,
          lookupStatus: 'ERROR',
          errorMessage: `Unable to verify subscription with database: ${rpcError.message}`,
          now: options?.now,
        }),
      };
    }
  } catch {
    // Fall through to direct query for legacy/pre-migration databases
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
        lookupStatus: 'ERROR',
        subscription: null,
        errorMessage: error.message,
        entitlement: evaluateSubscriptionEntitlement(null, {
          expectedOrganizationId: cleanOrgId,
          lookupStatus: 'ERROR',
          errorMessage: `Unable to verify subscription with database: ${error.message}`,
          now: options?.now,
        }),
      };
    }

    if (!data) {
      return {
        lookupStatus: 'MISSING',
        subscription: null,
        entitlement: evaluateSubscriptionEntitlement(null, {
          expectedOrganizationId: cleanOrgId,
          lookupStatus: 'MISSING',
          now: options?.now,
        }),
      };
    }

    const normalized = normalizeSubscriptionRecord(data);
    const { planIsActive, planLimits } = await resolvePlanDetails(normalized?.planId);
    const entitlement = evaluateSubscriptionEntitlement(normalized, {
      expectedOrganizationId: cleanOrgId,
      lookupStatus: 'OK',
      planIsActive,
      planLimits,
      now: options?.now,
    });

    return {
      lookupStatus: 'OK',
      subscription: normalized,
      entitlement,
    };
  } catch (err: any) {
    const msg = err?.message || 'Network failure while checking organization subscription.';
    return {
      lookupStatus: 'ERROR',
      subscription: null,
      errorMessage: msg,
      entitlement: evaluateSubscriptionEntitlement(null, {
        expectedOrganizationId: cleanOrgId,
        lookupStatus: 'ERROR',
        errorMessage: msg,
        now: options?.now,
      }),
    };
  }
}

export async function fetchOrganizationSubscription(
  organizationId: string
): Promise<(SubscriptionRecord & { status: string; planId: string }) | null> {
  const res = await fetchOrganizationSubscriptionEntitlement(organizationId);
  return res.subscription;
}

export async function fetchSubscriptionPlansFromSupabase(): Promise<NormalizedSubscriptionPlan[] | null> {
  const supabase = getSupabase();
  if (!supabase) return null;

  try {
    const { data, error } = await supabase
      .from('subscription_plans')
      .select(SELECT_COLUMNS.subscriptionPlans)
      .eq('is_active', true)
      .order('price_inr', { ascending: true });

    if (error || !Array.isArray(data) || data.length === 0) {
      return null;
    }

    return data.map(normalizeSubscriptionPlanRow);
  } catch {
    return null;
  }
}

export async function fetchRoleNavigationConfigs(
  organizationId: string
): Promise<Record<string, string[]> | null> {
  const supabase = getSupabase();
  if (!supabase || !organizationId) return null;

  return cachedTenantQuery({
    namespace: 'role_nav',
    organizationId,
    fetcher: async () => {
      try {
        const { data, error } = await supabase
          .from('role_navigation_configs')
          .select('role, enabled_additional_modules')
          .eq('organization_id', organizationId);

        if (error || !data) return null;

        const result: Record<string, string[]> = {};
        for (const row of data) {
          result[row.role] = row.enabled_additional_modules || [];
        }
        return result;
      } catch {
        return null;
      }
    },
  });
}

export async function saveRoleNavigationConfig(params: {
  organizationId: string;
  branchId?: string;
  role: string;
  enabledAdditionalModules: string[];
  updatedBy: string;
  userRole: string;
}): Promise<{ success: boolean; isOffline?: boolean; message: string }> {
  if (!hasPermission(params.userRole, 'ROLES_MANAGE')) {
    return {
      success: false,
      message: 'Access Denied: Only Super Admins and Organization Admins may configure role navigation.',
    };
  }

  if (params.userRole === 'ORG_ADMIN' && params.role === 'SUPER_ADMIN') {
    return {
      success: false,
      message: 'Access Denied: Organization Admins cannot modify Super Admin role policies.',
    };
  }

  const supabase = getSupabase();
  if (!supabase || !isSupabaseConfigured()) {
    return {
      success: false,
      isOffline: true,
      message: 'Cloud Supabase connection not configured or currently offline. Saved to local device storage.',
    };
  }

  try {
    const { error } = await supabase
      .from('role_navigation_configs')
      .upsert(
        {
          organization_id: params.organizationId,
          branch_id: params.branchId || null,
          role: params.role,
          enabled_additional_modules: params.enabledAdditionalModules,
          updated_by: params.updatedBy,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'organization_id,role' }
      );

    if (error) {
      return {
        success: false,
        message: `Supabase update failed: ${error.message}`,
      };
    }

    invalidateTenantCache(params.organizationId, 'role_nav');
    return {
      success: true,
      message: 'Role navigation preferences successfully synchronized to Supabase Cloud.',
    };
  } catch (err: any) {
    return {
      success: false,
      isOffline: true,
      message: `Network error connecting to Supabase: ${err.message || 'Offline'}. Saved to local device storage.`,
    };
  }
}

export async function onboardBusinessInSupabase(params: {
  businessName: string;
  legalName?: string;
  gstin?: string;
  pan?: string;
  state?: string;
  phone?: string;
  planId?: string;
  accessToken?: string;
}): Promise<{ success: boolean; data?: any; error?: string }> {
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (params.accessToken) {
      headers['Authorization'] = `Bearer ${params.accessToken}`;
    } else {
      const { session } = await getSupabaseSession();
      if (session?.access_token) {
        headers['Authorization'] = `Bearer ${session.access_token}`;
      }
    }

    const res = await fetch(resolveApiUrl('/api/onboarding'), {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      return { success: false, error: errData.message || 'Onboarding request failed' };
    }

    const payload = await res.json();
    return { success: true, data: payload.data };
  } catch (err: any) {
    return { success: false, error: err.message || 'Network error during onboarding' };
  }
}

export async function provisionStaffUser(params: {
  name: string;
  email: string;
  role: UserRole;
  branchId?: string;
  phone?: string;
}): Promise<{ success: boolean; profile?: any; invitationSent?: boolean; invitationStatus?: string; message?: string; error?: string }> {
  try {
    const { session } = await getSupabaseSession();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (session?.access_token) {
      headers['Authorization'] = `Bearer ${session.access_token}`;
    }

    const res = await fetch(resolveApiUrl('/api/provision-user'), {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
    });

    const json = await res.json();
    if (!res.ok) {
      return {
        success: false,
        error: json.message || json.error || 'Failed to provision staff account.',
      };
    }

    return {
      success: true,
      profile: json.profile,
      invitationSent: json.invitationSent,
      invitationStatus: json.invitationStatus,
      message: json.message,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Network error during staff provisioning.',
    };
  }
}

function isColumnMismatchError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const status = Number(err.status || err.statusCode || 0);
  const msg = String(err.message || err.details || err.hint || '').toLowerCase();
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    (status === 400 && (msg.includes('column') || msg.includes('schema cache'))) ||
    msg.includes('does not exist') ||
    msg.includes('could not find the')
  );
}

export async function fetchOrganizationFromSupabase(
  organizationId: string,
  options?: { clientOverride?: any }
): Promise<Organization | null> {
  const supabase = options?.clientOverride ?? getSupabase();
  if (!supabase || !organizationId || typeof organizationId !== 'string') return null;
  const cleanOrgId = organizationId.trim();
  if (!cleanOrgId || cleanOrgId.length > 128) {
    console.warn('[WHALECY ORG] Invalid organizationId rejected before Supabase query.');
    return null;
  }

  const runLookup = async (): Promise<Organization | null> => {
      const projectionOrder: Array<{ label: string; cols: string }> = [
        { label: 'organizations', cols: SELECT_COLUMNS.organizations },
        { label: 'organizationsLegacy', cols: SELECT_COLUMNS.organizationsLegacy },
        { label: 'organizationsMinimal', cols: SELECT_COLUMNS.organizationsMinimal },
        { label: 'organizationsBase', cols: SELECT_COLUMNS.organizationsBase },
      ];

      let lastError: any = null;
      let resolvedRow: any = null;

      for (const proj of projectionOrder) {
        try {
          const { data, error } = await supabase
            .from('organizations')
            .select(proj.cols)
            .eq('id', cleanOrgId)
            .maybeSingle();

          if (!error) {
            resolvedRow = data;
            if (proj.label !== 'organizations') {
              console.warn(
                `[WHALECY ORG] Loaded organization "${cleanOrgId}" using fallback projection "${proj.label}". Apply latest Supabase migrations so organization_slug / is_active / branding columns exist.`
              );
            }
            break;
          }

          lastError = error;
          if (!isColumnMismatchError(error)) {
            console.warn(
              `[WHALECY ORG] Non-column Supabase error fetching organization "${cleanOrgId}": code=${error.code || 'UNKNOWN'} message=${error.message}`
            );
            return null;
          }
        } catch (err: any) {
          lastError = err;
          if (!isColumnMismatchError(err)) {
            console.warn(
              `[WHALECY ORG] Unexpected exception fetching organization "${cleanOrgId}": ${err?.message || err}`
            );
            return null;
          }
        }
      }

      if (!resolvedRow) {
        if (lastError) {
          console.warn(
            `[WHALECY ORG] Organization query exhausted column projections for "${cleanOrgId}": code=${lastError?.code || 'UNKNOWN'} message=${lastError?.message || lastError}`
          );
        }
        return null;
      }

      let hqStore: any = null;
      try {
        const { data: storeRows } = await supabase
          .from('stores')
          .select(SELECT_COLUMNS.stores)
          .eq('organization_id', cleanOrgId)
          .eq('is_active', true);
        if (Array.isArray(storeRows) && storeRows.length > 0) {
          hqStore = storeRows.find((s: any) => Boolean(s.is_headquarters)) || storeRows[0];
        }
      } catch {
        hqStore = null;
      }

      return {
        id: resolvedRow.id,
        organizationCode: resolvedRow.organization_code || undefined,
        organizationSlug: resolvedRow.organization_slug || undefined,
        isActive: resolvedRow.is_active !== false,
        name: resolvedRow.name || resolvedRow.legal_name,
        tradeName: resolvedRow.trade_name || resolvedRow.legal_name || resolvedRow.name,
        gstin: resolvedRow.gstin || '',
        pan: resolvedRow.pan || '',
        currency: 'INR' as const,
        timezone: 'Asia/Kolkata' as const,
        address: hqStore?.address || '',
        city: hqStore?.city || '',
        state: resolvedRow.state || hqStore?.state || 'Karnataka',
        pincode: '',
        phone: hqStore?.phone || '',
        email: '',
        subscriptionPlanId: resolvedRow.subscription_plan_id || 'plan_starter_monthly',
        subscriptionStatus: 'CANCELED' as const,
        currentFiscalYear: '2026-2027',
        logoUrl: sanitizeBrandImageUrl(resolvedRow.logo_url),
        loginBannerUrl: sanitizeBrandImageUrl(resolvedRow.login_banner_url),
      };
    };

  if (options?.clientOverride) {
    return runLookup();
  }
  return cachedTenantQuery({
    namespace: 'organization',
    organizationId: cleanOrgId,
    fetcher: runLookup,
  });
}

export async function resolveOrganizationBySlugFromServer(slug: string): Promise<{
  found: boolean;
  organization?: {
    id: string;
    name: string;
    tradeName?: string;
    organizationSlug: string;
    logoUrl?: string;
    isActive: boolean;
  };
  error?: string;
}> {
  try {
    const res = await fetch(resolveApiUrl(`/api/tenant/resolve?slug=${encodeURIComponent(slug)}`));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { found: false, error: data?.message || data?.error || 'Tenant resolution failed' };
    }
    return {
      found: Boolean(data?.found),
      organization: data?.organization,
    };
  } catch (err: any) {
    return { found: false, error: err?.message || 'Network error resolving tenant workspace' };
  }
}

export async function updateOrganizationInSupabase(
  organizationId: string,
  updates: Partial<Organization>,
  options?: { clientOverride?: any }
): Promise<{ success: boolean; error?: string }> {
  const supabase = options?.clientOverride ?? getSupabase();
  if (!supabase || !organizationId) {
    return { success: false, error: 'Supabase client unavailable' };
  }

  try {
    const now = new Date().toISOString();
    const payload: Record<string, unknown> = {
      updated_at: now,
    };

    if (updates.name !== undefined) {
      payload.name = updates.name;
      payload.legal_name = updates.name;
    }
    if (updates.tradeName !== undefined) payload.trade_name = updates.tradeName;
    if (updates.gstin !== undefined) {
      payload.gstin = updates.gstin;
      const gstPrefix = String(updates.gstin || '').trim().slice(0, 2);
      if (/^\d{2}$/.test(gstPrefix)) {
        payload.state_code = gstPrefix;
      }
    }
    if (updates.pan !== undefined) payload.pan = updates.pan;
    if (updates.state !== undefined) payload.state = updates.state;
    if ('logoUrl' in updates) {
      payload.logo_url = updates.logoUrl ? sanitizeBrandImageUrl(updates.logoUrl) || null : null;
    }
    if ('loginBannerUrl' in updates) {
      payload.login_banner_url = updates.loginBannerUrl
        ? sanitizeBrandImageUrl(updates.loginBannerUrl) || null
        : null;
    }

    let { error } = await supabase
      .from('organizations')
      .update(payload)
      .eq('id', organizationId);

    if (error && isColumnMismatchError(error)) {
      const fallbackPayload = { ...payload };
      delete fallbackPayload.logo_url;
      delete fallbackPayload.login_banner_url;
      delete fallbackPayload.organization_slug;
      delete fallbackPayload.is_active;
      console.warn(
        `[WHALECY ORG] Retrying organization update for "${organizationId}" without optional branding/slug columns due to unmigrated remote schema.`
      );
      const retry = await supabase
        .from('organizations')
        .update(fallbackPayload)
        .eq('id', organizationId);
      error = retry.error;
    }

    if (error) {
      return { success: false, error: error.message };
    }

    const storeUpdates: Record<string, unknown> = {};
    if (updates.address !== undefined) storeUpdates.address = updates.address;
    if (updates.city !== undefined) storeUpdates.city = updates.city;
    if (updates.phone !== undefined) storeUpdates.phone = updates.phone;
    if (updates.state !== undefined) storeUpdates.state = updates.state;
    if (updates.gstin !== undefined) storeUpdates.gstin = updates.gstin || 'URP';

    if (Object.keys(storeUpdates).length > 0) {
      try {
        const { data: activeStores } = await supabase
          .from('stores')
          .select('id, is_headquarters')
          .eq('organization_id', organizationId)
          .eq('is_active', true);
        if (Array.isArray(activeStores) && activeStores.length > 0) {
          const targetStore = activeStores.find((s: any) => Boolean(s.is_headquarters)) || activeStores[0];
          if (targetStore?.id) {
            await supabase
              .from('stores')
              .update({ ...storeUpdates, updated_at: now })
              .eq('id', targetStore.id)
              .eq('organization_id', organizationId);
            invalidateTenantCache(organizationId, 'stores');
          }
        }
      } catch {
        // Non-fatal if stores table lookup is unavailable in a minimal test environment
      }
    }

    invalidateTenantCache(organizationId, 'organization');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to update organization in Supabase' };
  }
}

export async function saveBranchToSupabase(branch: Branch, gstin: string = 'URP'): Promise<boolean> {
  const supabase = getSupabase();
  if (!supabase) return false;
  try {
    const { error } = await supabase.from('stores').upsert({
      id: branch.id,
      organization_id: branch.organizationId,
      code: branch.code,
      name: branch.name,
      city: branch.city || 'Bengaluru',
      state: branch.state || 'Karnataka',
      address: branch.address || '',
      phone: branch.phone || '',
      gstin: gstin || 'URP',
      is_active: true,
      is_headquarters: Boolean(branch.isMainBranch),
      max_terminals: branch.activeTerminalCount || 4,
      updated_at: new Date().toISOString(),
    });
    if (!error) {
      invalidateTenantCache(branch.organizationId, 'stores');
    }
    return !error;
  } catch {
    return false;
  }
}
