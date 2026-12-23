export interface VercelRequest {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  query?: Record<string, string | string[]>;
  body?: any;
}

export interface VercelResponse {
  status: (statusCode: number) => VercelResponse;
  json: (body: any) => VercelResponse;
  send: (body: any) => VercelResponse;
  setHeader: (name: string, value: string | string[]) => VercelResponse;
  end: () => void;
}

import {
  authenticateSupabaseRequest,
  createAuthoritativeRazorpayOrder,
  fetchSubscriptionPlansFromServer,
  getPrivilegedServerSupabase,
  getServerSupabase,
  resolveAuthoritativePlanFromDb,
  resolveOrganizationSubscription,
} from '../src/lib/subscriptionServer.js';
import { isMarketingWebsiteConfigured } from '../src/lib/marketingRedirect.js';
import { hasPermission } from '../src/lib/permissions.js';
import { SELECT_COLUMNS } from '../src/lib/supabase/columns.js';
import { applyCorsHeaders } from '../src/lib/cors.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  applyCorsHeaders(req, res, 'GET,OPTIONS,PATCH,DELETE,POST,PUT');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // 1. Authenticate Request via Verified Supabase Bearer Token
  const authHeader = (req.headers['authorization'] || req.headers['Authorization']) as string | undefined;
  const auth = await authenticateSupabaseRequest(authHeader);

  if (!auth.authenticated) {
    return res.status(auth.statusCode || 401).json({
      error: auth.statusCode === 503 ? 'Service Unavailable' : 'Unauthorized',
      message: auth.error || 'Authentication required to access subscription services.',
    });
  }

  const organizationId = auth.organizationId!;
  const role = auth.role!;
  const supabase = getServerSupabase();

  // 2. GET: Fetch Database Plans & Real Persistent Subscription Status (SUPER_ADMIN / ORG_ADMIN only)
  if (req.method === 'GET') {
    if (!hasPermission(role, 'SUBSCRIPTIONS_VIEW')) {
      return res.status(403).json({
        error: 'Forbidden',
        message: 'Only Super Admins and Organization Admins are authorized to view subscription billing.',
      });
    }

    const [{ source: planSource, plans }, subResult] = await Promise.all([
      fetchSubscriptionPlansFromServer(supabase),
      resolveOrganizationSubscription(organizationId, supabase),
    ]);

    if (subResult.entitlement.lookupStatus === 'ERROR') {
      return res.status(503).json({
        error: 'Service Unavailable',
        code: subResult.entitlement.code,
        message: subResult.entitlement.message,
        data: {
          plans,
          planSource,
          organizationId,
          subscription: null,
          entitlement: subResult.entitlement,
          invoices: [],
          marketingWebsiteConfigured: isMarketingWebsiteConfigured(),
        },
      });
    }

    let invoices: any[] = [];
    if (supabase) {
      try {
        const { data: invoiceData } = await supabase
          .from('subscription_invoices')
          .select(SELECT_COLUMNS.subscriptionInvoices)
          .eq('organization_id', organizationId)
          .order('paid_at', { ascending: false })
          .limit(10);

        if (invoiceData) {
          invoices = invoiceData;
        }
      } catch (err) {
        console.warn('Failed to query Supabase subscription invoices:', err);
      }
    }

    return res.status(200).json({
      status: 'success',
      data: {
        plans,
        planSource,
        organizationId,
        subscription: subResult.subscription,
        entitlement: subResult.entitlement,
        invoices,
        marketingWebsiteConfigured: isMarketingWebsiteConfigured(),
      },
    });
  }

  // 3. POST: Secure Server-Side Checkout Session Creation via Razorpay API
  if (req.method === 'POST') {
    const { planId, billingInterval, clientSubmittedPrice } = req.body || {};

    if (!planId) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'Missing required planId in checkout request.',
      });
    }

    // Role check: Only SUPER_ADMIN and ORG_ADMIN can initiate subscription checkout (MANAGER denied)
    if (!hasPermission(role, 'SUBSCRIPTIONS_MANAGE')) {
      return res.status(403).json({
        error: 'Forbidden',
        message: 'Only Super Admins and Organization Admins are authorized to initiate subscription billing.',
      });
    }

    const normalizedIntervalRaw =
      billingInterval === undefined ? 'MONTHLY' : String(billingInterval).trim().toUpperCase();
    if (normalizedIntervalRaw !== 'MONTHLY' && normalizedIntervalRaw !== 'ANNUAL') {
      return res.status(400).json({
        error: 'Invalid Billing Interval',
        message: 'billingInterval must be MONTHLY or ANNUAL.',
      });
    }

    // Authoritative Server-Side Plan Resolution (DB subscription_plans first, static catalog fallback)
    const resolvedPlan = await resolveAuthoritativePlanFromDb(
      supabase,
      planId,
      normalizedIntervalRaw as 'MONTHLY' | 'ANNUAL'
    );
    if (!resolvedPlan) {
      return res.status(404).json({
        error: 'Invalid Plan',
        message: `Subscription plan ${planId} does not exist or is inactive.`,
      });
    }

    // Anti-Tamper Check: Validate client-submitted price against authoritative catalog
    if (clientSubmittedPrice !== undefined && clientSubmittedPrice !== resolvedPlan.basePriceInr) {
      console.warn(`[SECURITY] Tampered price rejected for org ${organizationId}: sent ${clientSubmittedPrice}, expected ${resolvedPlan.basePriceInr}`);
      return res.status(400).json({
        error: 'Price Tampering Detected',
        message: 'The submitted plan price does not match the authoritative server catalog.',
      });
    }

    const customerEmail = auth.user?.email || auth.profile?.email || 'billing@slate.local';
    const razorpayResult = await createAuthoritativeRazorpayOrder(resolvedPlan, organizationId, customerEmail);

    if (!razorpayResult.success) {
      return res.status(502).json({
        error: 'Gateway Error',
        message: razorpayResult.error || 'Failed to initialize payment session with Razorpay.',
      });
    }

    const rzpKeyId = process.env.VITE_RAZORPAY_KEY_ID || process.env.RAZORPAY_KEY_ID || 'rzp_test_placeholder_key';

    return res.status(200).json({
      status: 'success',
      data: {
        orderId: razorpayResult.orderId,
        organizationId,
        plan: resolvedPlan,
        currency: 'INR',
        amount: resolvedPlan.totalAmountPaisa,
        displayAmount: resolvedPlan.totalAmountInr,
        keyId: rzpKeyId,
        isMock: razorpayResult.isMock,
        prefill: {
          name: auth.profile?.name || 'Business Administrator',
          email: customerEmail,
        },
        notes: {
          organizationId,
          planId: resolvedPlan.id,
          billingInterval: resolvedPlan.billingInterval,
          software: 'Whalecy Commercial',
        },
      },
    });
  }

  // 4. DELETE / PATCH: Cancel Subscription at Period End (never extends dates)
  if (req.method === 'DELETE' || req.method === 'PATCH') {
    if (!hasPermission(role, 'SUBSCRIPTIONS_MANAGE')) {
      return res.status(403).json({
        error: 'Forbidden',
        message: 'Only Super Admins and Organization Admins can cancel subscriptions.',
      });
    }

    const privilegedSupabase = getPrivilegedServerSupabase();
    if (!privilegedSupabase) {
      return res.status(503).json({
        error: 'Service Unavailable',
        message: 'Privileged Supabase service_role client is unavailable to update subscription state.',
      });
    }

    try {
      const { data: updated, error } = await privilegedSupabase
        .from('business_subscriptions')
        .update({
          cancel_at_period_end: true,
          canceled_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('organization_id', organizationId)
        .select('id, cancel_at_period_end, current_period_end')
        .maybeSingle();

      if (error) {
        return res.status(500).json({
          error: 'Database Error',
          message: error.message || 'Failed to schedule subscription cancellation.',
        });
      }

      if (!updated) {
        return res.status(404).json({
          error: 'Not Found',
          message: 'No active subscription record found for this organization.',
        });
      }

      return res.status(200).json({
        status: 'success',
        message: 'Subscription set to cancel at end of current billing period. POS history and data are preserved.',
        data: {
          organizationId,
          cancelAtPeriodEnd: true,
          currentPeriodEnd: updated.current_period_end || null,
        },
      });
    } catch (err: any) {
      return res.status(500).json({
        error: 'Database Error',
        message: err?.message || 'Failed to update cancel_at_period_end in Supabase.',
      });
    }
  }

  return res.status(405).json({ error: 'Method Not Allowed' });
}
