/**
 * SLATE POS — SaaS Subscription Plans, Entitlement Lock & Billing View
 * - Loads real plan catalog from PostgreSQL `subscription_plans` (via /api/subscriptions or Supabase)
 *   with clean fallback when database lookup is temporarily unreachable
 * - Displays authoritative service-period entitlement state (`current_period_start` .. `current_period_end`),
 *   grace-cancelled status, expiry notices, or service-verification error state
 * - Redirects Subscribe / Renew actions only to explicit env-configured website pricing route
 *   (`VITE_MARKETING_WEBSITE_URL` + optional `VITE_MARKETING_PRICING_PATH`), never inventing domains
 *   and never modifying or extending subscription dates client-side
 * - Preserves authenticated `/api/subscriptions/checkout` Razorpay flow with 18% GST breakdown
 * - Styled with SLATE POS Theme (#056958 / #7FE0C7 / #FFFFFF)
 */

import React, { useState, useEffect, useCallback } from 'react';
import { INITIAL_SUBSCRIPTION_PLANS, INITIAL_ORGANIZATION } from '../../lib/initialData';
import { formatINR } from '../../lib/formatters';
import { offlineStore } from '../../lib/offlineStore';
import {
  isSupabaseConfigured,
  getSupabaseSession,
  fetchOrganizationSubscriptionEntitlement,
  fetchSubscriptionPlansFromSupabase,
} from '../../lib/supabaseClient';
import { resolveApiUrl } from '../../lib/apiUrl';
import { hasPermission } from '../../lib/permissions';
import {
  formatSubscriptionBoundaryDate,
  normalizeSubscriptionPlanRow,
  type NormalizedSubscriptionPlan,
  type SubscriptionEntitlement,
} from '../../lib/subscriptionEntitlement';
import {
  buildMarketingPricingUrl,
  isMarketingWebsiteConfigured,
} from '../../lib/marketingRedirect';
import {
  CheckCircle2,
  ShieldCheck,
  RotateCw,
  AlertTriangle,
  Calendar,
  XCircle,
  ExternalLink,
  LogOut,
  Lock,
  RefreshCw,
  ArrowLeft,
} from 'lucide-react';
import { Button } from '../common/Button';

interface ActiveSubscriptionState {
  planId: string;
  status: string;
  billingInterval: 'MONTHLY' | 'ANNUAL';
  currentPeriodStart?: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
}

interface SubscriptionInvoiceRow {
  id: string;
  invoiceNumber?: string;
  amountInr: number;
  gstAmountInr?: number;
  totalAmountInr: number;
  status: string;
  issuedAt?: string;
  paidAt?: string | null;
}

interface DisplayPlanCard {
  id: string;
  tierKey: string;
  name: string;
  tagline: string;
  billingInterval: 'MONTHLY' | 'ANNUAL';
  monthlyEquivalentInr: number;
  billedTotalExclGstInr: number;
  gstPercentage: number;
  gstAmountInr: number;
  maxBranches: number;
  maxUsers: number;
  maxOfflineTerminals: number;
  features: string[];
  isPopular: boolean;
}

export interface SubscriptionPlansViewProps {
  onSignOut?: () => void;
  onBackToApp?: () => void;
}

function toTierKey(planIdOrTier: string | undefined): string {
  if (!planIdOrTier) return '';
  return String(planIdOrTier)
    .trim()
    .toLowerCase()
    .replace(/^plan_/, '')
    .replace(/_(monthly|annual)$/, '');
}

function buildFallbackPlans(cycle: 'MONTHLY' | 'ANNUAL'): DisplayPlanCard[] {
  return INITIAL_SUBSCRIPTION_PLANS.map((plan) => {
    const monthlyEquivalent =
      cycle === 'MONTHLY' ? plan.monthlyPrice : Math.round(plan.annualPrice / 12);
    const billedTotal = cycle === 'MONTHLY' ? plan.monthlyPrice : plan.annualPrice;
    const gstAmount = Math.round(monthlyEquivalent * 0.18);
    return {
      id: `${plan.id}_${cycle.toLowerCase()}`,
      tierKey: toTierKey(plan.id),
      name: plan.name,
      tagline: plan.tagline,
      billingInterval: cycle,
      monthlyEquivalentInr: monthlyEquivalent,
      billedTotalExclGstInr: billedTotal,
      gstPercentage: 18,
      gstAmountInr: gstAmount,
      maxBranches: plan.maxBranches,
      maxUsers: plan.maxUsers,
      maxOfflineTerminals: plan.maxOfflineTerminals,
      features: plan.features,
      isPopular: Boolean(plan.isPopular),
    };
  });
}

function mapNormalizedPlansForCycle(
  plans: NormalizedSubscriptionPlan[],
  cycle: 'MONTHLY' | 'ANNUAL'
): DisplayPlanCard[] {
  const filtered = plans.filter((p) => p.billingInterval === cycle && p.isActive !== false);
  const source = filtered.length > 0 ? filtered : plans.filter((p) => p.isActive !== false);

  return source.map((p) => {
    const monthlyEquivalent =
      p.billingInterval === 'ANNUAL' ? Math.round(p.priceInr / 12) : p.priceInr;
    const gstAmount = Math.round(monthlyEquivalent * ((p.gstPercentage || 18) / 100));
    return {
      id: p.id,
      tierKey: toTierKey(p.tier || p.id),
      name: p.name.replace(/\s*\((Monthly|Annual)\)\s*$/i, ''),
      tagline: p.tagline,
      billingInterval: p.billingInterval,
      monthlyEquivalentInr: monthlyEquivalent,
      billedTotalExclGstInr: p.priceInr,
      gstPercentage: p.gstPercentage || 18,
      gstAmountInr: gstAmount,
      maxBranches: p.maxBranches,
      maxUsers: p.maxUsers,
      maxOfflineTerminals: p.maxTerminals,
      features: p.features,
      isPopular: p.isPopular,
    };
  });
}

export const SubscriptionPlansView: React.FC<SubscriptionPlansViewProps> = ({
  onSignOut,
  onBackToApp,
}) => {
  const [activeUser, setActiveUser] = useState(offlineStore.getActiveUser());
  const [organization, setOrganization] = useState(
    offlineStore.getOrganization() || INITIAL_ORGANIZATION
  );
  const [entitlement, setEntitlement] = useState<SubscriptionEntitlement | null>(() =>
    offlineStore.getSubscriptionEntitlement()
  );
  const [billingCycle, setBillingCycle] = useState<'MONTHLY' | 'ANNUAL'>(() =>
    offlineStore.getSubscriptionEntitlement()?.billingInterval === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY'
  );
  const [dbPlans, setDbPlans] = useState<NormalizedSubscriptionPlan[] | null>(null);
  const [invoices, setInvoices] = useState<SubscriptionInvoiceRow[]>([]);
  const [activePlanId, setActivePlanId] = useState<string>(
    offlineStore.getSubscriptionEntitlement()?.planId ||
      offlineStore.getOrganization().subscriptionPlanId ||
      ''
  );
  const [subscriptionState, setSubscriptionState] = useState<ActiveSubscriptionState>(() => {
    const ent = offlineStore.getSubscriptionEntitlement();
    return {
      planId: ent?.planId || offlineStore.getOrganization().subscriptionPlanId || '',
      status: ent?.status || 'UNKNOWN',
      billingInterval: ent?.billingInterval === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY',
      currentPeriodStart: ent?.currentPeriodStart ?? null,
      currentPeriodEnd: ent?.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: Boolean(ent?.cancelAtPeriodEnd),
    };
  });
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [actionMessage, setActionMessage] = useState<{
    text: string;
    type: 'success' | 'error' | 'info';
  } | null>(null);

  const canViewBilling = hasPermission(activeUser, 'SUBSCRIPTIONS_VIEW');
  const canManageSubscription = hasPermission(activeUser, 'SUBSCRIPTIONS_MANAGE');
  const websiteConfigured = isMarketingWebsiteConfigured();

  useEffect(() => {
    return offlineStore.subscribe(() => {
      setActiveUser(offlineStore.getActiveUser());
      setOrganization(offlineStore.getOrganization() || INITIAL_ORGANIZATION);
      const nextEnt = offlineStore.getSubscriptionEntitlement();
      setEntitlement(nextEnt);
      if (nextEnt) {
        setActivePlanId(nextEnt.planId || '');
        setSubscriptionState((prev) => ({
          ...prev,
          planId: nextEnt.planId || prev.planId,
          status: nextEnt.status || prev.status,
          billingInterval:
            nextEnt.billingInterval === 'ANNUAL'
              ? 'ANNUAL'
              : nextEnt.billingInterval === 'MONTHLY'
              ? 'MONTHLY'
              : prev.billingInterval,
          currentPeriodStart: nextEnt.currentPeriodStart ?? prev.currentPeriodStart,
          currentPeriodEnd: nextEnt.currentPeriodEnd ?? prev.currentPeriodEnd,
          cancelAtPeriodEnd: Boolean(nextEnt.cancelAtPeriodEnd),
        }));
      }
    });
  }, []);

  const loadSubscriptionAndPlans = useCallback(
    async (manualRefresh: boolean = false) => {
      if (manualRefresh) {
        setIsRefreshing(true);
      }
      setLoadError(null);

      try {
        const { session } = await getSupabaseSession();
        const headers: Record<string, string> = {};
        if (session?.access_token) {
          headers['Authorization'] = `Bearer ${session.access_token}`;
        }

        if (canViewBilling) {
          const res = await fetch(resolveApiUrl('/api/subscriptions'), { headers });
          const json = await res.json().catch(() => null);

          if (res.ok && json?.status === 'success' && json.data) {
            if (Array.isArray(json.data.plans)) {
              setDbPlans(json.data.plans.map(normalizeSubscriptionPlanRow));
            }
            if (Array.isArray(json.data.invoices)) {
              setInvoices(json.data.invoices);
            }
            if (json.data.entitlement) {
              const apiEnt = json.data.entitlement as SubscriptionEntitlement;
              setEntitlement(apiEnt);
              offlineStore.setSubscriptionEntitlement(apiEnt);
              if (apiEnt.entitled && manualRefresh) {
                offlineStore.startAutoSyncLifecycle();
                offlineStore.hydrateFromSupabase().catch(() => {});
              }
            }
            if (json.data.subscription) {
              const sub = json.data.subscription;
              setActivePlanId(sub.planId || '');
              setSubscriptionState({
                planId: sub.planId || '',
                status: sub.status || 'UNKNOWN',
                billingInterval: sub.billingInterval === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY',
                currentPeriodStart: sub.currentPeriodStart ?? null,
                currentPeriodEnd: sub.currentPeriodEnd ?? null,
                cancelAtPeriodEnd: Boolean(sub.cancelAtPeriodEnd),
              });
            } else if (json.data.entitlement) {
              const ent = json.data.entitlement as SubscriptionEntitlement;
              setSubscriptionState({
                planId: ent.planId || '',
                status: ent.status || 'NO_ACTIVE_SUBSCRIPTION',
                billingInterval: ent.billingInterval === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY',
                currentPeriodStart: ent.currentPeriodStart ?? null,
                currentPeriodEnd: ent.currentPeriodEnd ?? null,
                cancelAtPeriodEnd: Boolean(ent.cancelAtPeriodEnd),
              });
            }
            return;
          }
        }

        // Fallback path for non-admin roles or when /api/subscriptions is unavailable
        const [supabasePlans, lookup] = await Promise.all([
          fetchSubscriptionPlansFromSupabase(),
          organization.id
            ? fetchOrganizationSubscriptionEntitlement(organization.id)
            : Promise.resolve(null),
        ]);

        if (supabasePlans !== null) {
          setDbPlans(supabasePlans);
        }

        if (lookup) {
          setEntitlement(lookup.entitlement);
          offlineStore.setSubscriptionEntitlement(lookup.entitlement);
          setActivePlanId(lookup.entitlement.planId || '');
          setSubscriptionState({
            planId: lookup.entitlement.planId || '',
            status: lookup.entitlement.status || 'UNKNOWN',
            billingInterval:
              lookup.entitlement.billingInterval === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY',
            currentPeriodStart: lookup.entitlement.currentPeriodStart ?? null,
            currentPeriodEnd: lookup.entitlement.currentPeriodEnd ?? null,
            cancelAtPeriodEnd: Boolean(lookup.entitlement.cancelAtPeriodEnd),
          });

          if (lookup.lookupStatus === 'ERROR') {
            setLoadError(
              lookup.entitlement.message ||
                'Unable to reach subscription billing service. Showing cached/fallback reference only.'
            );
          } else if (lookup.entitlement.entitled && manualRefresh) {
            offlineStore.startAutoSyncLifecycle();
            offlineStore.hydrateFromSupabase().catch(() => {});
          }
        }
      } catch (err: any) {
        const errMsg = `Could not refresh subscription status: ${err?.message || 'Network error'}`;
        setLoadError(errMsg);
        if (manualRefresh) {
          setActionMessage({
            text: errMsg,
            type: 'error',
          });
        }
      } finally {
        setIsInitialLoading(false);
        if (manualRefresh) {
          setIsRefreshing(false);
        }
      }
    },
    [canViewBilling, organization.id]
  );

  useEffect(() => {
    loadSubscriptionAndPlans(false);
  }, [loadSubscriptionAndPlans]);

  const validateRequestedPlanSelection = useCallback(
    (planId: string, interval: 'MONTHLY' | 'ANNUAL'): string | null => {
      if (interval !== 'MONTHLY' && interval !== 'ANNUAL') {
        return 'Invalid billing interval selected.';
      }
      if (dbPlans && dbPlans.length > 0) {
        const matched = dbPlans.find(
          (p) => p.id === planId && p.isActive !== false && p.billingInterval === interval
        );
        if (!matched) {
          return 'Selected subscription plan or billing interval is unavailable. Please refresh plans.';
        }
      }
      return null;
    },
    [dbPlans]
  );

  // Primary SaaS CTA: Redirect to explicit website pricing/checkout route
  const handleWebsitePricingRedirect = (plan: DisplayPlanCard) => {
    if (!canManageSubscription) {
      setActionMessage({
        text: 'Access Restricted: Only your Organization Admin or Super Admin can subscribe or renew plans.',
        type: 'error',
      });
      return;
    }

    const effectiveInterval = plan.billingInterval || billingCycle;
    const validationError = validateRequestedPlanSelection(plan.id, effectiveInterval);
    if (validationError) {
      setActionMessage({ text: validationError, type: 'error' });
      return;
    }

    const action = entitlement?.reason === 'MISSING' ? 'subscribe' : 'renew';
    const result = buildMarketingPricingUrl({
      planId: plan.id,
      billingInterval: effectiveInterval,
      action,
      organizationId: organization.id || undefined,
    });

    if (!result.configured || !result.url) {
      setActionMessage({
        text:
          result.error ||
          'External marketing website checkout URL is not configured (VITE_MARKETING_WEBSITE_URL).',
        type: 'error',
      });
      return;
    }

    window.location.assign(result.url);
  };

  // Secondary Direct Server-Side Razorpay Checkout Initiation
  const handleRazorpayCheckout = async (
    planId: string,
    effectiveInterval: 'MONTHLY' | 'ANNUAL' = billingCycle
  ) => {
    if (!canManageSubscription) {
      setActionMessage({
        text: 'Access Restricted: Only your Organization Admin or Super Admin can initiate billing checkout.',
        type: 'error',
      });
      return;
    }

    const validationError = validateRequestedPlanSelection(planId, effectiveInterval);
    if (validationError) {
      setActionMessage({ text: validationError, type: 'error' });
      return;
    }

    setIsProcessing(true);
    setActionMessage({ text: 'Initiating trusted server-side checkout session...', type: 'info' });

    try {
      const { session } = await getSupabaseSession();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (session?.access_token) {
        headers['Authorization'] = `Bearer ${session.access_token}`;
      }

      const res = await fetch(resolveApiUrl('/api/subscriptions/checkout'), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          planId,
          billingInterval: effectiveInterval,
        }),
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.message || 'Checkout creation rejected by server');
      }

      const checkoutData = json.data;

      if (typeof window !== 'undefined' && (window as any).Razorpay && checkoutData.keyId) {
        const rzp = new (window as any).Razorpay({
          key: checkoutData.keyId,
          amount: checkoutData.amount,
          currency: 'INR',
          name: 'Whalecy Commercial',
          description: `${checkoutData.plan.name} Retail Subscription`,
          order_id: checkoutData.orderId,
          prefill: checkoutData.prefill,
          notes: checkoutData.notes,
          handler: function (response: any) {
            setActionMessage({
              text: `Payment authorized (${response.razorpay_payment_id || response.razorpay_order_id}). Access unlocks once webhook payment verification confirms in the database.`,
              type: 'success',
            });
          },
          modal: {
            ondismiss: function () {
              setActionMessage({
                text: 'Payment checkout closed by user. No changes were applied.',
                type: 'info',
              });
            },
          },
        });
        rzp.open();
      } else {
        setActionMessage({
          text: `Checkout order ${checkoutData.orderId} initialized for ${checkoutData.plan.name} (Total: ₹${checkoutData.displayAmount} incl. 18% GST). Subscription dates activate strictly after verified webhook payment confirmation.`,
          type: 'success',
        });
      }
    } catch (err: any) {
      setActionMessage({ text: `Checkout failed: ${err.message}`, type: 'error' });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCancelAtPeriodEnd = async () => {
    if (!canManageSubscription) return;
    setIsProcessing(true);
    try {
      const { session } = await getSupabaseSession();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (session?.access_token) {
        headers['Authorization'] = `Bearer ${session.access_token}`;
      }

      const res = await fetch(resolveApiUrl('/api/subscriptions'), {
        method: 'DELETE',
        headers,
      });

      if (res.ok) {
        setSubscriptionState((prev) => ({ ...prev, cancelAtPeriodEnd: true }));
        setActionMessage({
          text: 'Subscription scheduled for cancellation at the end of the current billing period. Paid access remains active until period end and all business records are preserved.',
          type: 'info',
        });
      } else {
        const json = await res.json().catch(() => ({}));
        setActionMessage({
          text: json.message || 'Failed to cancel subscription.',
          type: 'error',
        });
      }
    } catch (err: any) {
      setActionMessage({ text: `Cancellation error: ${err.message}`, type: 'error' });
    } finally {
      setIsProcessing(false);
    }
  };

  const displayPlans = dbPlans
    ? mapNormalizedPlansForCycle(dbPlans, billingCycle)
    : buildFallbackPlans(billingCycle);

  const isEntitled = entitlement ? entitlement.entitled : subscriptionState.status === 'ACTIVE' || subscriptionState.status === 'TRIALING';
  const currentTier = toTierKey(activePlanId || subscriptionState.planId);
  const periodEndFormatted = subscriptionState.currentPeriodEnd
    ? formatSubscriptionBoundaryDate(subscriptionState.currentPeriodEnd)
    : 'Not scheduled';
  const periodStartFormatted = subscriptionState.currentPeriodStart
    ? formatSubscriptionBoundaryDate(subscriptionState.currentPeriodStart)
    : null;

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Initial Loading State */}
      {isInitialLoading && !dbPlans && (
        <div className="p-4 rounded-xl border border-[#7FE0C7] bg-white text-xs text-[#056958] flex items-center gap-2.5 shadow-2xs">
          <RotateCw className="w-4 h-4 animate-spin shrink-0" />
          <span className="font-semibold">Verifying organization subscription status and loading active plans...</span>
        </div>
      )}

      {/* Non-destructive Catalog / Entitlement Load Error Alert */}
      {loadError && !isInitialLoading && (
        <div
          role="alert"
          className="p-3.5 rounded-xl border border-amber-300 bg-amber-50 text-amber-950 text-xs flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
            <span>{loadError}</span>
          </div>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => loadSubscriptionAndPlans(true)}
            disabled={isRefreshing}
            className="shrink-0"
          >
            Retry
          </Button>
        </div>
      )}

      {/* Locked Subscription Alert Banner when Access is Restricted */}
      {entitlement && !entitlement.entitled && (
        <div
          role="alert"
          className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xs ${
            entitlement.reason === 'SERVICE_ERROR' || entitlement.reason === 'PENDING'
              ? 'bg-amber-50 border-amber-300 text-amber-950'
              : 'bg-rose-50 border-rose-200 text-rose-950'
          }`}
        >
          <div className="flex items-start gap-3">
            <div
              className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                entitlement.reason === 'SERVICE_ERROR' || entitlement.reason === 'PENDING'
                  ? 'bg-amber-100 text-amber-700'
                  : 'bg-rose-100 text-rose-700'
              }`}
            >
              {entitlement.reason === 'SERVICE_ERROR' || entitlement.reason === 'PENDING' ? (
                <AlertTriangle className="w-5 h-5" />
              ) : (
                <Lock className="w-5 h-5" />
              )}
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-bold">
                {entitlement.reason === 'SERVICE_ERROR'
                  ? 'Subscription Verification Temporarily Unavailable'
                  : entitlement.reason === 'PENDING'
                  ? 'Subscription Payment Verification Pending'
                  : entitlement.reason === 'SUSPENDED'
                  ? 'Organization Subscription Suspended'
                  : entitlement.reason === 'PLAN_INACTIVE'
                  ? 'Subscription Plan Unavailable'
                  : entitlement.reason === 'MISSING'
                  ? 'Active Subscription Required to Unlock Whalecy'
                  : entitlement.reason === 'CANCELLED_EXPIRED'
                  ? 'Cancelled Subscription Period Ended'
                  : entitlement.reason === 'PAST_DUE'
                  ? 'Subscription Payment Past Due'
                  : 'Organization Subscription Expired'}
              </h2>
              <p className="text-xs leading-relaxed opacity-90">{entitlement.message}</p>
              {!canManageSubscription && (
                <p className="text-xs font-semibold text-[#056958] pt-0.5">
                  Please contact your Organization Admin or Super Admin to renew your subscription on the pricing portal.
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => loadSubscriptionAndPlans(true)}
              isLoading={isRefreshing}
              loadingText="Checking..."
              leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
            >
              Refresh Status
            </Button>
            {onSignOut && (
              <Button
                variant="destructive"
                size="sm"
                onClick={onSignOut}
                leftIcon={<LogOut className="w-3.5 h-3.5" />}
              >
                Sign Out
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Website Config Notice (Honest fail-closed indicator when env URL is missing) */}
      {canManageSubscription && !websiteConfigured && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold">Website Pricing Redirect Configuration Required: </span>
            <span>
              Set <code className="font-mono bg-white px-1 rounded border border-amber-200">VITE_MARKETING_WEBSITE_URL</code> (and optional{' '}
              <code className="font-mono bg-white px-1 rounded border border-amber-200">VITE_MARKETING_PRICING_PATH</code>) to enable external website pricing redirects. No unverified URL will be used automatically.
            </span>
          </div>
        </div>
      )}

      {/* 1. Header Bar with Real Organization Subscription Status & Service Dates */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white p-5 rounded-lg border border-[#CBDAD4] shadow-2xs">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl font-bold text-[#0B1D17]">
              SaaS Subscription &amp; Business Entitlements
            </h1>
            <span
              className={`text-xs tabular-nums px-2.5 py-0.5 rounded font-bold border ${
                isEntitled
                  ? 'text-[#056958] bg-[#7FE0C7]/25 border-[#7FE0C7]'
                  : 'text-rose-800 bg-rose-50 border-rose-200'
              }`}
            >
              Status: {subscriptionState.status}
            </span>
            {subscriptionState.cancelAtPeriodEnd && (
              <span className="text-xs text-amber-800 bg-amber-50 px-2.5 py-0.5 rounded font-medium border border-amber-200">
                Cancels at Period End
              </span>
            )}
          </div>
          <div className="text-xs text-[#5B726B] mt-1.5 flex items-center gap-2 flex-wrap">
            <span>
              Organization:{' '}
              <strong className="text-[#0B1D17]">
                {organization.tradeName || organization.name || 'Workspace'}
              </strong>
            </span>
            <span>·</span>
            <span className="flex items-center gap-1">
              <Calendar className="w-3.5 h-3.5 text-[#056958]" />
              {periodStartFormatted ? `Service Period: ${periodStartFormatted} → ${periodEndFormatted}` : `Period End: ${periodEndFormatted}`}
            </span>
            {entitlement && entitlement.entitled && (
              <>
                <span>·</span>
                <span className="font-semibold text-[#056958] tabular-nums">
                  {entitlement.daysRemaining} day{entitlement.daysRemaining === 1 ? '' : 's'} remaining
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap shrink-0">
          {/* Monthly vs Annual Toggle */}
          <div className="flex items-center gap-1 p-1 bg-[#F4F8F6] border border-[#CBDAD4] rounded-md">
            <button
              type="button"
              onClick={() => setBillingCycle('MONTHLY')}
              className={`px-3 py-1 text-xs font-bold rounded transition-colors cursor-pointer ${
                billingCycle === 'MONTHLY' ? 'bg-white text-[#056958] shadow-2xs' : 'text-[#5B726B]'
              }`}
            >
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setBillingCycle('ANNUAL')}
              className={`px-3 py-1 text-xs font-bold rounded transition-colors cursor-pointer ${
                billingCycle === 'ANNUAL' ? 'bg-white text-[#056958] shadow-2xs' : 'text-[#5B726B]'
              }`}
            >
              Annual (Save 17%)
            </button>
          </div>

          <Button
            variant="secondary"
            size="sm"
            onClick={() => loadSubscriptionAndPlans(true)}
            isLoading={isRefreshing}
            loadingText="Refresh"
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
            title="Re-verify subscription status from server database"
          >
            Refresh
          </Button>

          {isEntitled && onBackToApp && (
            <Button
              variant="secondary"
              size="sm"
              onClick={onBackToApp}
              leftIcon={<ArrowLeft className="w-3.5 h-3.5" />}
            >
              Back to Workspace
            </Button>
          )}

          {onSignOut && (
            <Button
              variant="destructive-outline"
              size="sm"
              onClick={onSignOut}
              leftIcon={<LogOut className="w-3.5 h-3.5" />}
            >
              Sign Out
            </Button>
          )}
        </div>
      </div>

      {/* Action / Notification Banner */}
      {actionMessage && (
        <div
          role="alert"
          className={`p-3 rounded-lg text-xs flex items-center justify-between border ${
            actionMessage.type === 'success'
              ? 'bg-[#7FE0C7]/20 text-[#056958] border-[#7FE0C7]'
              : actionMessage.type === 'error'
              ? 'bg-rose-50 text-rose-800 border-rose-200'
              : 'bg-blue-50 text-blue-800 border-blue-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {actionMessage.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-[#056958] shrink-0" />
            ) : actionMessage.type === 'error' ? (
              <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
            ) : (
              <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" />
            )}
            <span>{actionMessage.text}</span>
          </div>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setActionMessage(null)}
            className="ml-3 shrink-0"
          >
            Dismiss
          </Button>
        </div>
      )}

      {/* 2. Plan Comparison Grid */}
      {displayPlans.length === 0 ? (
        <div className="bg-white rounded-lg border border-[#CBDAD4] p-8 text-center text-xs text-[#5B726B]">
          No active subscription plans are currently available for {billingCycle.toLowerCase()} billing. Please contact support or refresh plan status.
        </div>
      ) : (
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {displayPlans.map((plan) => {
          const isTierMatch = Boolean(currentTier && plan.tierKey === currentTier);
          const isIntervalMatch =
            !subscriptionState.billingInterval ||
            subscriptionState.billingInterval === plan.billingInterval;
          const isCurrentActivePlan = isEntitled && isTierMatch && isIntervalMatch;

          return (
            <div
              key={plan.id}
              className={`bg-white rounded-lg border p-6 flex flex-col justify-between transition-all shadow-2xs ${
                plan.isPopular
                  ? 'border-[#056958] ring-2 ring-[#056958]/20 relative'
                  : 'border-[#CBDAD4]'
              }`}
            >
              {plan.isPopular && (
                <div className="absolute -top-3 left-1/2 -translate-x-1/2 bg-[#056958] text-white text-[10px] font-bold uppercase tracking-wider px-3 py-0.5 rounded-full shadow-xs">
                  Recommended for Retail Chains
                </div>
              )}

              <div>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-base font-bold text-[#0B1D17]">{plan.name}</h3>
                  {isTierMatch && (
                    <span
                      className={`text-[10px] tabular-nums px-2 py-0.5 rounded font-bold border ${
                        isEntitled
                          ? 'bg-[#7FE0C7]/25 text-[#056958] border-[#7FE0C7]'
                          : 'bg-rose-50 text-rose-800 border-rose-200'
                      }`}
                    >
                      {isEntitled ? 'Current Plan' : 'Previous Plan'}
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#5B726B] mt-1">{plan.tagline}</p>

                {/* Price Display */}
                <div className="mt-4 pt-4 border-t border-[#DCEAE4]">
                  <div className="flex items-baseline gap-1">
                    <span className="text-3xl font-extrabold text-[#0B1D17] tabular-nums">
                      {formatINR(plan.monthlyEquivalentInr, { showDecimals: false })}
                    </span>
                    <span className="text-xs text-[#5B726B]">/ month</span>
                  </div>
                  <div className="text-[11px] text-[#5B726B] mt-0.5">
                    + ₹{plan.gstAmountInr} GST ({plan.gstPercentage}%) · Billed{' '}
                    {plan.billingInterval.toLowerCase()} (₹{plan.billedTotalExclGstInr} excl. GST)
                  </div>
                </div>

                {/* Entitlement Quotas */}
                <div className="mt-4 space-y-1.5 text-xs text-[#0B1D17] bg-[#F4F8F6] p-3 rounded border border-[#CBDAD4]">
                  <div className="flex justify-between">
                    <span>Retail Branches:</span>
                    <span className="font-bold text-[#056958]">{plan.maxBranches} Outlets</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Staff User Logins:</span>
                    <span className="font-bold text-[#056958]">{plan.maxUsers} Users</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Offline Terminals:</span>
                    <span className="font-bold text-[#056958]">{plan.maxOfflineTerminals} Counters</span>
                  </div>
                </div>

                {/* Feature Bullet List */}
                <div className="mt-5 space-y-2 text-xs">
                  {plan.features.map((f, i) => (
                    <div key={i} className="flex items-start gap-2 text-[#3E564F]">
                      <CheckCircle2 className="w-4 h-4 text-[#056958] shrink-0 mt-0.5" />
                      <span>{f}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="mt-6 pt-4 border-t border-[#DCEAE4] space-y-2">
                {canManageSubscription ? (
                  <>
                    <Button
                      variant={isCurrentActivePlan && !subscriptionState.cancelAtPeriodEnd ? 'secondary' : 'primary'}
                      size="md"
                      fullWidth
                      onClick={() => handleWebsitePricingRedirect(plan)}
                      disabled={isProcessing || (isCurrentActivePlan && !subscriptionState.cancelAtPeriodEnd)}
                      rightIcon={
                        isCurrentActivePlan && !subscriptionState.cancelAtPeriodEnd ? undefined : (
                          <ExternalLink className="w-3.5 h-3.5" />
                        )
                      }
                    >
                      {isCurrentActivePlan && !subscriptionState.cancelAtPeriodEnd ? (
                        'Plan Active'
                      ) : !isEntitled && isTierMatch ? (
                        `Renew ${plan.name} on Website`
                      ) : !isEntitled ? (
                        `Subscribe to ${plan.name}`
                      ) : (
                        `Switch to ${plan.name}`
                      )}
                    </Button>

                    {(!isCurrentActivePlan || subscriptionState.cancelAtPeriodEnd) && (
                      <Button
                        variant="secondary"
                        size="sm"
                        fullWidth
                        onClick={() => handleRazorpayCheckout(plan.id, plan.billingInterval)}
                        isLoading={isProcessing}
                        loadingText="Securing Session..."
                      >
                        Pay In-App via Razorpay
                      </Button>
                    )}
                  </>
                ) : (
                  <div className="w-full py-2.5 px-3 rounded text-[11px] font-semibold bg-[#F4F8F6] text-[#3E564F] border border-[#CBDAD4] text-center">
                    Admin approval required to subscribe or renew
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      )}

      {/* Billing Invoices History (if any) */}
      {canViewBilling && invoices.length > 0 && (
        <div className="bg-white p-4 rounded-lg border border-[#CBDAD4] space-y-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#056958]">
            Recent Subscription Invoices
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-[#DCEAE4] text-[#5B726B]">
                  <th className="py-2 pr-4 font-semibold">Invoice</th>
                  <th className="py-2 pr-4 font-semibold">Status</th>
                  <th className="py-2 pr-4 font-semibold">Total (incl. GST)</th>
                  <th className="py-2 font-semibold">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#DCEAE4]">
                {invoices.map((inv) => (
                  <tr key={inv.id}>
                    <td className="py-2 pr-4 font-mono text-[#0B1D17]">
                      {inv.invoiceNumber || inv.id}
                    </td>
                    <td className="py-2 pr-4 font-semibold text-[#056958]">{inv.status}</td>
                    <td className="py-2 pr-4 tabular-nums font-bold">
                      {formatINR(inv.totalAmountInr || 0)}
                    </td>
                    <td className="py-2 text-[#5B726B]">
                      {inv.paidAt || inv.issuedAt
                        ? formatSubscriptionBoundaryDate(inv.paidAt || inv.issuedAt)
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 3. Subscription Management Footer */}
      <div className="bg-white p-4 rounded-lg border border-[#CBDAD4] flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
        <div className="text-[#5B726B]">
          <span>
            Subscription dates are updated strictly after server-side payment confirmation. Need custom multi-location billing?{' '}
          </span>
          <span className="text-[#0B1D17] font-semibold">Contact Enterprise Sales</span>
        </div>
        {canManageSubscription &&
          isEntitled &&
          !subscriptionState.cancelAtPeriodEnd &&
          subscriptionState.status === 'ACTIVE' && (
            <Button
              variant="destructive-outline"
              size="sm"
              onClick={handleCancelAtPeriodEnd}
              disabled={isProcessing}
              className="shrink-0"
            >
              Cancel at end of billing cycle
            </Button>
          )}
      </div>
    </div>
  );
};
