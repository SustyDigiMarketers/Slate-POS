/**
 * SLATE POS — Marketing Website Pricing & Checkout Redirect Builder
 *
 * Security & Configuration Rules:
 * - Reads website URL and route strictly from explicit project configuration / env variables
 *   (VITE_MARKETING_WEBSITE_URL and optional VITE_MARKETING_PRICING_PATH)
 * - NEVER invents or hardcodes an unverified marketing website domain
 * - Validates http:/https: protocol strictly (blocks javascript:, data:, etc.)
 * - Passes ONLY safe non-sensitive context params (plan, interval, action, source, org_id)
 * - NEVER attaches passwords, access tokens, service keys, emails, or personal PII
 */

export interface MarketingRedirectParams {
  planId: string;
  billingInterval: 'MONTHLY' | 'ANNUAL' | string;
  action?: 'subscribe' | 'renew';
  organizationId?: string;
  websiteUrl?: string;
  pricingPath?: string;
}

export interface MarketingRedirectResult {
  configured: boolean;
  url: string | null;
  error?: string;
}

const UNCONFIGURED_PLACEHOLDERS = [
  'your-marketing-site',
  'your-website',
  'your-domain',
  'example.com',
  'replace-with-',
];

const SENSITIVE_PARAM_KEYS = new Set([
  'password',
  'token',
  'access_token',
  'refresh_token',
  'secret',
  'service_role',
  'service_role_key',
  'apikey',
  'api_key',
  'email',
  'phone',
  'pan',
  'gstin',
]);

function readEnvMarketingConfig(): { websiteUrl: string; pricingPath: string } {
  let websiteUrl = '';
  let pricingPath = '';

  try {
    const metaEnv = (import.meta as any)?.env;
    if (metaEnv) {
      websiteUrl = String(
        metaEnv.VITE_MARKETING_WEBSITE_URL || metaEnv.VITE_PRICING_WEBSITE_URL || ''
      ).trim();
      pricingPath = String(metaEnv.VITE_MARKETING_PRICING_PATH || '').trim();
    }
  } catch {
    // Non-Vite Node/SSR context
  }

  if (!websiteUrl && typeof process !== 'undefined' && process.env) {
    websiteUrl = String(
      process.env.VITE_MARKETING_WEBSITE_URL ||
        process.env.VITE_PRICING_WEBSITE_URL ||
        process.env.MARKETING_WEBSITE_URL ||
        ''
    ).trim();
  }

  if (!pricingPath && typeof process !== 'undefined' && process.env) {
    pricingPath = String(
      process.env.VITE_MARKETING_PRICING_PATH || process.env.MARKETING_PRICING_PATH || ''
    ).trim();
  }

  return { websiteUrl, pricingPath };
}

export function isMarketingWebsiteConfigured(websiteUrlOverride?: string): boolean {
  const configuredRaw =
    websiteUrlOverride !== undefined
      ? String(websiteUrlOverride).trim()
      : readEnvMarketingConfig().websiteUrl;

  if (!configuredRaw) return false;

  try {
    const parsed = new URL(configuredRaw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    const hostAndPath = `${parsed.hostname}${parsed.pathname}`.toLowerCase();
    if (UNCONFIGURED_PLACEHOLDERS.some((p) => hostAndPath.includes(p))) {
      return false;
    }
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function buildMarketingPricingUrl(params: MarketingRedirectParams): MarketingRedirectResult {
  const envCfg = readEnvMarketingConfig();
  const rawWebsiteUrl =
    params.websiteUrl !== undefined ? String(params.websiteUrl).trim() : envCfg.websiteUrl;
  const rawPricingPath =
    params.pricingPath !== undefined ? String(params.pricingPath).trim() : envCfg.pricingPath;

  if (!isMarketingWebsiteConfigured(rawWebsiteUrl)) {
    return {
      configured: false,
      url: null,
      error:
        'External marketing website checkout URL is not configured (set VITE_MARKETING_WEBSITE_URL in environment variables to enable website pricing redirects).',
    };
  }

  try {
    const targetUrl = new URL(rawWebsiteUrl);
    if (targetUrl.protocol !== 'https:' && targetUrl.protocol !== 'http:') {
      return {
        configured: false,
        url: null,
        error: 'Configured marketing website URL must use http:// or https:// protocol.',
      };
    }

    if (rawPricingPath) {
      const normalizedPath = rawPricingPath.startsWith('/') ? rawPricingPath : `/${rawPricingPath}`;
      targetUrl.pathname = normalizedPath;
    } else if (!targetUrl.pathname || targetUrl.pathname === '/') {
      targetUrl.pathname = '/pricing';
    }

    const cleanPlan = String(params.planId || '').trim();
    const cleanInterval = String(params.billingInterval || 'MONTHLY').trim().toUpperCase();
    const cleanAction = params.action === 'renew' ? 'renew' : 'subscribe';

    // Strip any forbidden sensitive query params if inherited from base URL
    for (const existingKey of Array.from(targetUrl.searchParams.keys())) {
      if (SENSITIVE_PARAM_KEYS.has(existingKey.toLowerCase())) {
        targetUrl.searchParams.delete(existingKey);
      }
    }

    if (cleanPlan) {
      targetUrl.searchParams.set('plan', cleanPlan);
    }
    targetUrl.searchParams.set('interval', cleanInterval === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY');
    targetUrl.searchParams.set('action', cleanAction);
    targetUrl.searchParams.set('source', 'slate_pos');

    // Informational organization reference for checkout correlation only — backend APIs and RLS
    // always resolve tenant ownership strictly from the authenticated user's profile/session.
    if (params.organizationId && /^[a-zA-Z0-9_-]{3,64}$/.test(params.organizationId.trim())) {
      targetUrl.searchParams.set('org_id', params.organizationId.trim());
    }

    return {
      configured: true,
      url: targetUrl.toString(),
    };
  } catch {
    return {
      configured: false,
      url: null,
      error: 'Configured VITE_MARKETING_WEBSITE_URL is not a valid URL.',
    };
  }
}
