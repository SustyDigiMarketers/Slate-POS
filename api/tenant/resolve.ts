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
  setHeader: (name: string, value: string | string[]) => VercelResponse;
  end: () => void;
}

import { getPrivilegedServerSupabase } from '../../src/lib/subscriptionServer.js';
import { isAllowedSyncOrigin } from '../../src/lib/syncServer.js';
import { isReservedSubdomain, parseTenantHostname } from '../../src/lib/subdomain.js';

const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const origin = req.headers['origin'] as string | undefined;
  if (isAllowedSyncOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin!);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const rawSlugParam = Array.isArray(req.query?.slug) ? req.query?.slug[0] : req.query?.slug;
  const forwardedHost = Array.isArray(req.headers['x-forwarded-host'])
    ? req.headers['x-forwarded-host'][0]
    : req.headers['x-forwarded-host'];
  const hostHeader = Array.isArray(req.headers['host'])
    ? req.headers['host'][0]
    : req.headers['host'];

  const parsedHost = parseTenantHostname(forwardedHost || hostHeader || '');

  let candidateSlug = rawSlugParam ? String(rawSlugParam).trim().toLowerCase() : '';
  if (!candidateSlug) {
    if (parsedHost.isReserved) {
      return res.status(400).json({
        found: false,
        error: 'Reserved Subdomain',
        message: 'This subdomain is reserved for Whalecy platform operations.',
      });
    }
    candidateSlug = parsedHost.slug || '';
  }

  if (rawSlugParam !== undefined && !candidateSlug) {
    return res.status(400).json({
      found: false,
      error: 'Validation Error',
      message: 'Subdomain slug cannot be empty.',
    });
  }

  if (!candidateSlug) {
    return res.status(200).json({
      found: false,
      isLocalOrPreview: parsedHost.isLocalOrPreview,
      message: 'No tenant subdomain specified.',
    });
  }

  if (isReservedSubdomain(candidateSlug)) {
    return res.status(400).json({
      found: false,
      error: 'Reserved Subdomain',
      message: `Subdomain "${candidateSlug}" is reserved and cannot be used by a tenant workspace.`,
    });
  }

  if (!SLUG_REGEX.test(candidateSlug)) {
    return res.status(400).json({
      found: false,
      error: 'Invalid Subdomain',
      message: 'Tenant slug must contain only lowercase letters, numbers, and hyphens.',
    });
  }

  const supabase = getPrivilegedServerSupabase();
  if (!supabase) {
    return res.status(503).json({
      found: false,
      error: 'Service Unavailable',
      message: 'Privileged Supabase server configuration is missing.',
    });
  }

  try {
    const { data, error } = await supabase
      .from('organizations')
      .select('id, name, trade_name, organization_slug, logo_url, is_active')
      .eq('organization_slug', candidateSlug)
      .maybeSingle();

    if (error) {
      const code = String((error as any).code || '');
      if (code === '42703' || code === 'PGRST204') {
        return res.status(503).json({
          found: false,
          error: 'Schema Migration Pending',
          message: 'Subdomain routing schema migration has not been applied yet.',
        });
      }
      return res.status(500).json({
        found: false,
        error: 'Database Error',
        message: error.message || 'Unable to resolve tenant workspace.',
      });
    }

    if (!data) {
      return res.status(404).json({
        found: false,
        error: 'Workspace Not Found',
        message: `No organization registered for workspace "${candidateSlug}".`,
      });
    }

    if (data.is_active === false) {
      return res.status(403).json({
        found: false,
        error: 'Workspace Suspended',
        message: 'This tenant workspace is currently inactive.',
      });
    }

    // Security boundary: returns ONLY public workspace branding metadata.
    // Authentication and authorization still require verified Supabase Bearer session + RLS.
    return res.status(200).json({
      found: true,
      organization: {
        id: data.id,
        name: data.name,
        tradeName: data.trade_name || data.name,
        organizationSlug: data.organization_slug || candidateSlug,
        logoUrl: data.logo_url || undefined,
        isActive: data.is_active !== false,
      },
    });
  } catch (err: any) {
    return res.status(500).json({
      found: false,
      error: 'Internal Error',
      message: err?.message || 'Unexpected error resolving tenant workspace.',
    });
  }
}
