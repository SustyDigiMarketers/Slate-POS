/**
 * Whalecy — Multi-Tenant Subdomain Architecture & Hostname Parser
 * Shared between React/Vite frontend and Express/Vercel backend APIs.
 *
 * Security rule: Hostname parsing ONLY identifies the requested tenant workspace.
 * Authorization NEVER trusts the hostname alone — backend and Supabase RLS
 * always verify authenticated user membership, organization active status, and branch permissions.
 */

export const RESERVED_SUBDOMAINS = new Set<string>([
  'www',
  'app',
  'api',
  'admin',
  'auth',
  'support',
  'help',
  'mail',
  'billing',
  'status',
  'root',
  'system',
  'static',
  'assets',
  'cdn',
  'staging',
  'dev',
]);

export interface ParsedTenantHost {
  hostname: string;
  slug: string | null;
  isCustomDomain: boolean;
  isReserved: boolean;
  isLocalOrPreview: boolean;
}

export function isReservedSubdomain(sub: string | null | undefined): boolean {
  if (!sub) return false;
  return RESERVED_SUBDOMAINS.has(sub.trim().toLowerCase());
}

/**
 * Generates a valid, URL-safe organization slug from a business name.
 */
export function generateOrganizationSlug(name: string, fallbackId?: string): string {
  let base = String(name || fallbackId || 'tenant')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

  if (!base) base = 'tenant';
  if (isReservedSubdomain(base)) {
    base = `${base}-org`;
  }
  return base;
}

/**
 * Parses a hostname (from window.location.hostname or HTTP Host / x-forwarded-host)
 * into a tenant slug. Rejects reserved subdomains and handles localhost / Vercel / Cloud Run previews.
 */
export function parseTenantHostname(rawHost?: string): ParsedTenantHost {
  const hostInput =
    rawHost ||
    (typeof window !== 'undefined' && window.location ? window.location.hostname : '');
  const hostname = String(hostInput || '')
    .split(':')[0]
    .trim()
    .toLowerCase();

  if (!hostname || hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '0.0.0.0') {
    return {
      hostname,
      slug: null,
      isCustomDomain: false,
      isReserved: false,
      isLocalOrPreview: true,
    };
  }

  // Platform preview URLs (Vercel default previews, Cloud Run previews)
  if (hostname.endsWith('.vercel.app') || hostname.endsWith('.run.app')) {
    const parts = hostname.split('.');
    // Support explicit multi-tenant preview pattern like <org>--slate-pos.vercel.app or standard single preview
    if (hostname.endsWith('.vercel.app') && parts[0]?.includes('--')) {
      const candidate = parts[0].split('--')[0];
      if (candidate && !isReservedSubdomain(candidate)) {
        return {
          hostname,
          slug: candidate,
          isCustomDomain: false,
          isReserved: false,
          isLocalOrPreview: true,
        };
      }
    }
    return {
      hostname,
      slug: null,
      isCustomDomain: false,
      isReserved: false,
      isLocalOrPreview: true,
    };
  }

  // Standard wildcard custom domain: <org-slug>.<rootdomain>.<tld> (e.g. apex.slatepos.in)
  const parts = hostname.split('.').filter(Boolean);
  if (parts.length >= 3) {
    const candidate = parts[0];
    if (isReservedSubdomain(candidate)) {
      return {
        hostname,
        slug: null,
        isCustomDomain: true,
        isReserved: true,
        isLocalOrPreview: false,
      };
    }
    return {
      hostname,
      slug: candidate,
      isCustomDomain: true,
      isReserved: false,
      isLocalOrPreview: false,
    };
  }

  return {
    hostname,
    slug: null,
    isCustomDomain: true,
    isReserved: false,
    isLocalOrPreview: false,
  };
}

export function resolveTenantSlugFromHostname(hostname?: string): string | null {
  const parsed = parseTenantHostname(hostname);
  if (parsed.isReserved) return null;
  if (parsed.slug) return parsed.slug;
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      const override =
        window.localStorage.getItem('whalecy_tenant_slug') ||
        window.localStorage.getItem('slate_tenant_slug');
      if (override && !isReservedSubdomain(override)) {
        return override.trim().toLowerCase();
      }
    }
  } catch {
    // Ignore storage failures in sandboxed or restricted preview contexts
  }
  return null;
}

export function buildTenantSubdomainUrl(slug: string, rootDomain?: string, protocol: string = 'https:'): string {
  const cleanSlug = generateOrganizationSlug(slug);
  const resolvedRoot =
    rootDomain ||
    (typeof window !== 'undefined' && window.location
      ? window.location.hostname.split('.').slice(-2).join('.')
      : 'slatepos.app');
  return `${protocol}//${cleanSlug}.${resolvedRoot}`;
}

/**
 * Validates common retail barcode formats (EAN-13, EAN-8, UPC-A, UPC-E, CODE-128, CODE-39, QR).
 */
export function validateBarcodeValue(
  value: string,
  format?: string
): { valid: boolean; normalized: string; detectedFormat: string; error?: string } {
  const normalized = String(value || '').trim();
  if (!normalized) {
    return { valid: false, normalized: '', detectedFormat: 'INTERNAL', error: 'Barcode value is empty.' };
  }
  if (normalized.length > 128) {
    return { valid: false, normalized, detectedFormat: format || 'CODE128', error: 'Barcode exceeds maximum length (128).' };
  }

  const fmt = (format || '').toUpperCase();
  if (fmt === 'EAN13' || fmt === 'EAN-13') {
    if (!/^\d{13}$/.test(normalized)) {
      return { valid: false, normalized, detectedFormat: 'EAN13', error: 'EAN-13 barcode must contain exactly 13 digits.' };
    }
    return { valid: true, normalized, detectedFormat: 'EAN13' };
  }
  if (fmt === 'EAN8' || fmt === 'EAN-8') {
    if (!/^\d{8}$/.test(normalized)) {
      return { valid: false, normalized, detectedFormat: 'EAN8', error: 'EAN-8 barcode must contain exactly 8 digits.' };
    }
    return { valid: true, normalized, detectedFormat: 'EAN8' };
  }
  if (fmt === 'UPCA' || fmt === 'UPC-A') {
    if (!/^\d{12}$/.test(normalized)) {
      return { valid: false, normalized, detectedFormat: 'UPCA', error: 'UPC-A barcode must contain exactly 12 digits.' };
    }
    return { valid: true, normalized, detectedFormat: 'UPCA' };
  }
  if (fmt === 'UPCE' || fmt === 'UPC-E') {
    if (!/^\d{6,8}$/.test(normalized)) {
      return { valid: false, normalized, detectedFormat: 'UPCE', error: 'UPC-E barcode must contain 6 to 8 digits.' };
    }
    return { valid: true, normalized, detectedFormat: 'UPCE' };
  }
  if (fmt === 'CODE39' || fmt === 'CODE-39') {
    if (!/^[A-Z0-9\-. $/+%]+$/i.test(normalized)) {
      return { valid: false, normalized, detectedFormat: 'CODE39', error: 'CODE-39 contains unsupported characters.' };
    }
    return { valid: true, normalized: normalized.toUpperCase(), detectedFormat: 'CODE39' };
  }

  // Auto-detect common numeric formats when format not strictly specified
  const detectedFormat = /^\d{13}$/.test(normalized)
    ? 'EAN13'
    : /^\d{12}$/.test(normalized)
    ? 'UPCA'
    : /^\d{8}$/.test(normalized)
    ? 'EAN8'
    : 'CODE128';

  return { valid: true, normalized, detectedFormat };
}
