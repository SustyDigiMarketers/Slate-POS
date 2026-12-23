/**
 * SLATE POS — Trusted Cloud API & Dev Server
 * Express 4.21 + Vite Middleware Integration
 * Enforces tenant isolation, RBAC verification, idempotent sync endpoints & webhook verification
 */

import express from 'express';
import type { Request, Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import {
  AUTHORITATIVE_PLANS,
  resolveAuthoritativePlan,
  resolveAuthoritativePlanFromDb,
  fetchSubscriptionPlansFromServer,
  resolveOrganizationSubscription,
  requireActiveSubscription,
  verifyWebhookSignature,
  isEventProcessed,
  recordProcessedEvent,
  transitionSubscriptionState,
  authenticateSupabaseRequest,
  createAuthoritativeRazorpayOrder,
  recordWebhookDurable,
  getServerSupabase,
  getPrivilegedServerSupabase,
  getUserScopedServerSupabase,
  enforcePlanResourceLimit,
} from './src/lib/subscriptionServer.ts';
import { executeAuthSessionsAction } from './src/lib/sessionServer.ts';
import { resolveAllowedAuthRedirectUrl } from './src/lib/authPolicy.ts';
import { isMarketingWebsiteConfigured } from './src/lib/marketingRedirect.ts';
import {
  canManageRoles,
  hasAnyPermission,
  hasPermission,
  toLegacyPermissions,
  type GranularPermission,
} from './src/lib/permissions.ts';
import {
  applySyncPushItems,
  classifySyncFailureStatus,
  createSyncCorrelationId,
  logSyncDiagnostic,
  pullIncrementalSyncData,
  resolveSyncPushHttpStatus,
  SyncPullCursorError,
  SyncPullServiceError,
  SyncPushServiceError,
} from './src/lib/syncServer.ts';
import {
  ACCOUNTING_ACTION_PERMISSION_MAP as SHARED_ACCOUNTING_PERMS,
  executeAccountingGet,
  executeAccountingPost,
} from './src/lib/accountingServer.ts';
import {
  isReservedSubdomain,
  parseTenantHostname,
  generateOrganizationSlug,
  buildTenantSubdomainUrl,
} from './src/lib/subdomain.ts';
import { SELECT_COLUMNS } from './src/lib/supabase/columns.ts';
import { executeAuthSecurityPost } from './src/lib/authSecurityServer.ts';
import { evaluateHealthProbe, resolveHealthProbeMode } from './src/lib/healthCheck.ts';

dotenv.config({ path: ['.env.local', '.env'], quiet: true });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function readCliOption(name: string): string | undefined {
  const prefix = `${name}=`;
  for (let i = 2; i < process.argv.length; i += 1) {
    const arg = process.argv[i];
    if (arg === name && i + 1 < process.argv.length) {
      return process.argv[i + 1];
    }
    if (arg.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
  }
  return undefined;
}

function parseValidPort(raw: string | undefined): number | null {
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) return null;
  return parsed;
}

const cliMode = readCliOption('--mode')?.trim().toLowerCase();
const isExplicitDev = cliMode === 'development' || process.argv.includes('--dev');
const isExplicitProd = cliMode === 'production';

if (isExplicitDev) {
  process.env.NODE_ENV = 'development';
} else if (isExplicitProd) {
  process.env.NODE_ENV = 'production';
}

const app = express();
const isProdServer =
  !isExplicitDev &&
  (process.env.NODE_ENV === 'production' ||
    (process.env.NODE_ENV !== 'development' && fs.existsSync(path.resolve(__dirname, 'dist', 'index.html'))));
const cliPort = parseValidPort(readCliOption('--port'));
const envPort = parseValidPort(process.env.PORT);
// Dev server runs on port 3000; Cloud Run production respects injected PORT (defaulting to 3000)
const PORT = cliPort ?? (isProdServer ? envPort ?? 3000 : envPort ?? 3000);
const HOST = readCliOption('--host')?.trim() || process.env.HOST?.trim() || '0.0.0.0';

app.use(
  express.json({
    limit: '10mb',
    verify: (req: any, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  })
);

// In-memory central cloud database state (simulating Supabase PostgreSQL persistent records)
const cloudDb = {
  idempotencyKeys: new Set<string>(),
  syncEvents: [] as any[],
  sales: [] as any[],
  inventory: new Map<string, number>(),
  auditLogs: [] as any[],
};

// --- Middleware: Tenant & Auth Verification ---
const authenticateTenant = async (req: Request, res: Response, next: Function) => {
  const isProd = process.env.NODE_ENV === 'production' || process.env.VITE_APP_ENV === 'production';
  const authHeader = req.headers.authorization;

  // 1. If Bearer token is provided, verify using authoritative Supabase auth
  if (authHeader) {
    const sessionToken = (req.headers['x-whalecy-session-token'] as string | undefined) || undefined;
    const auth = await authenticateSupabaseRequest(authHeader, undefined, { sessionToken });
    if (auth.authenticated && auth.organizationId) {
      (req as any).tenant = {
        orgId: auth.organizationId,
        branchId: auth.profile?.branch_id || null,
        userId: auth.profile?.id || auth.user?.id,
        role: auth.role || 'CASHIER',
        profile: auth.profile,
      };
      return next();
    }
    return res.status(auth.statusCode || 401).json({
      error:
        auth.statusCode === 503
          ? 'Service Unavailable'
          : auth.statusCode === 403
            ? 'Forbidden'
            : 'Unauthorized',
      errorCode: auth.errorCode || 'UNAUTHENTICATED',
      message: auth.error || 'Session expired or invalid.',
    });
  }

  // 2. In production/staging, unauthenticated access is strictly rejected
  if (isProd) {
    return res.status(401).json({
      error: 'Unauthorized',
      message: 'Valid Supabase authorization Bearer token is required. Client-controlled headers are not trusted.',
    });
  }

  // 3. Local Development Only: Allow sandbox testing when VITE_DEV_LOCAL_MODE=true
  if (process.env.VITE_DEV_LOCAL_MODE === 'true') {
    const role = (req.headers['x-user-role'] as string) || 'MANAGER';
    (req as any).tenant = {
      orgId: 'org_apex_01',
      branchId: 'br_blr_01',
      userId: 'usr_dev_manager',
      role,
    };
    return next();
  }

  return res.status(401).json({
    error: 'Unauthorized',
    message: 'Authentication token required.',
  });
};

// --- Health Check (Unauthenticated for liveness & readiness probes) ---
app.get(
  ['/health', '/api/health', '/api/v1/health', '/api/ready', '/api/v1/ready', '/api/live', '/api/v1/live'],
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const rawCheck = req.query?.check ?? req.query?.mode;
    const explicitMode = Array.isArray(rawCheck) ? rawCheck[0] : rawCheck;
    const mode =
      req.path === '/health' && !explicitMode
        ? 'liveness'
        : resolveHealthProbeMode({
            url: req.originalUrl || req.url,
            query: req.query as Record<string, string | string[] | undefined>,
          });
    const result = await evaluateHealthProbe({ mode });
    res.status(result.statusCode).json(result.body);
  }
);

// --- Pre-Login Multi-Tenant Workspace Branding Resolver (Never grants auth) ---
app.get(['/api/tenant/resolve', '/api/v1/tenant/resolve'], async (req, res) => {
  const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  const rawSlugParam = Array.isArray(req.query?.slug) ? String(req.query.slug[0] || '') : req.query?.slug ? String(req.query.slug) : undefined;
  const forwardedHost = Array.isArray(req.headers['x-forwarded-host'])
    ? req.headers['x-forwarded-host'][0]
    : (req.headers['x-forwarded-host'] as string | undefined);
  const hostHeader = (req.headers['host'] as string | undefined) || '';
  const parsedHost = parseTenantHostname(forwardedHost || hostHeader);

  let candidateSlug = rawSlugParam !== undefined ? rawSlugParam.trim().toLowerCase() : '';
  if (rawSlugParam === undefined) {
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
      return res.status(500).json({ found: false, error: 'Database Error', message: error.message });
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
});

app.use('/api/v1', (req, res, next) => {
  // /api/v1/auth/sessions enforces its own auth (including OPTIONS preflight and skipSessionCheck for REGISTER)
  if (req.path === '/auth/sessions') return next();
  return authenticateTenant(req, res, next);
});
app.use(['/api/auth-me', '/api/auth-security', '/api/admin/reset-password', '/api/sync-push', '/api/sync-pull', '/api/provision-user', '/api/role-navigation', '/api/accounting'], authenticateTenant);

// --- Subscription Enforcement Middleware (Protects all business routes; exempts auth-me & billing management) ---
const requireActiveSubscriptionMiddleware = async (req: Request, res: Response, next: Function) => {
  const orgId = (req as any).tenant?.orgId;
  if (!orgId) {
    return res.status(401).json({ error: 'Unauthorized', message: 'Organization context missing.' });
  }
  const subGate = await requireActiveSubscription({
    organizationId: orgId,
    supabase: getServerSupabase(),
  });
  if (!subGate.allowed) {
    return res.status(subGate.statusCode).json(subGate.errorBody);
  }
  (req as any).subscriptionEntitlement = subGate.entitlement;
  next();
};

app.use(
  [
    '/api/v1/suppliers',
    '/api/v1/reports',
    '/api/v1/customers',
    '/api/v1/role-navigation-configs',
    '/api/role-navigation',
    '/api/v1/admin/users/provision',
    '/api/admin/provision-user',
    '/api/provision-user',
    '/api/v1/sync/push',
    '/api/sync-push',
    '/api/v1/sync/pull',
    '/api/sync-pull',
    '/api/v1/accounting',
    '/api/accounting',
  ],
  requireActiveSubscriptionMiddleware
);

// --- RBAC Role Guard Middleware ---
const requireRoles = (allowedRoles: string[]) => {
  return (req: Request, res: Response, next: Function) => {
    const role = (req as any).tenant?.role || 'CASHIER';
    if (!allowedRoles.includes(role)) {
      return res.status(403).json({
        error: 'Forbidden',
        message: `Role ${role} is unauthorized to access this endpoint. Default deny enforced.`,
      });
    }
    next();
  };
};

// --- Auth Profile ---
app.get(['/api/v1/auth/me', '/api/auth-me'], async (req, res) => {
  const tenant = (req as any).tenant;
  const profile = tenant?.profile;
  if (!profile) {
    if (!isProdServer && process.env.VITE_DEV_LOCAL_MODE === 'true') {
      const devRole = tenant?.role || 'MANAGER';
      const devOrgId = tenant?.orgId || 'org_apex_01';
      const subResolution = await resolveOrganizationSubscription(devOrgId);
      return res.json({
        id: tenant?.userId || 'usr_dev_manager',
        name: 'Local Sandbox User',
        email: 'dev@slate.local',
        role: devRole,
        organizationId: devOrgId,
        branchId: tenant?.branchId || 'br_blr_01',
        permissions: toLegacyPermissions(devRole),
        subscription: subResolution.subscription,
        entitlement: subResolution.entitlement,
      });
    }
    return res.status(401).json({ error: 'Unauthorized', message: 'Active profile not found.' });
  }
  const subResolution = await resolveOrganizationSubscription(profile.organization_id);
  res.json({
    id: profile.id,
    userCode: profile.user_code || undefined,
    name: profile.name,
    email: profile.email,
    phone: profile.phone || '',
    role: profile.role,
    organizationId: profile.organization_id,
    branchId: profile.branch_id,
    isActive: profile.is_active !== false,
    permissions: toLegacyPermissions(profile.role),
    organization: tenant?.profile_org || undefined,
    planLimits: subResolution.planLimits,
    subscription: subResolution.subscription,
    entitlement: subResolution.entitlement,
  });
});

// --- Scoped Admin Password Reset & Security Audit Endpoint (Vercel parity) ---
app.post(['/api/auth-security', '/api/v1/auth/security', '/api/admin/reset-password'], async (req, res) => {
  const authHeader = req.headers.authorization;
  const originHeader = (req.headers.origin as string | undefined) || undefined;
  const result = await executeAuthSecurityPost({
    authHeader,
    body: req.body,
    requestOrigin: originHeader,
  });
  return res.status(result.status).json(result.body);
});

// --- Cross-Device DB-Backed Session Management Endpoint (Vercel parity) ---
app.all(['/api/auth-sessions', '/api/v1/auth/sessions'], async (req, res) => {
  if (req.method === 'OPTIONS') return res.status(200).end();
  const authHeader = req.headers.authorization;
  const sessionToken = (req.headers['x-whalecy-session-token'] as string | undefined) || undefined;
  const isRegister = req.method === 'POST' && String(req.body?.action || '').toUpperCase() === 'REGISTER';
  const auth = await authenticateSupabaseRequest(authHeader, undefined, {
    sessionToken,
    skipSessionCheck: isRegister,
  });
  if (!auth.authenticated || !auth.user || !auth.profile || !auth.organizationId) {
    return res.status(auth.statusCode || 401).json({
      error: auth.statusCode === 503 ? 'Service Unavailable' : 'Unauthorized',
      errorCode: auth.errorCode || 'UNAUTHENTICATED',
      message: auth.error || 'Authentication required.',
    });
  }
  const accessToken = authHeader ? authHeader.replace(/^Bearer\s+/i, '').trim() : undefined;
  const action =
    req.method === 'GET'
      ? String(req.query?.action || 'CHECK')
      : req.method === 'DELETE'
      ? 'REVOKE'
      : String(req.body?.action || 'CHECK');
  const userAgent = (req.headers['user-agent'] as string | undefined) || undefined;
  const xff = (req.headers['x-forwarded-for'] as string | undefined) || undefined;
  const ipAddress = xff ? xff.split(',')[0].trim() : req.socket?.remoteAddress || undefined;

  const result = await executeAuthSessionsAction({
    supabase: accessToken ? getUserScopedServerSupabase(accessToken) : null,
    privilegedSupabase: getPrivilegedServerSupabase(),
    authUserId: auth.user.id,
    userProfileId: auth.profile.id,
    organizationId: auth.organizationId,
    action,
    body: req.body || {},
    headerSessionToken: sessionToken,
    userAgent,
    ipAddress,
    accessToken,
  });
  return res.status(result.status).json(result.body);
});

// --- RBAC Protected Endpoints ---
// Suppliers: Store Officer, Manager, Admin ONLY (Cashier blocked)
app.get('/api/v1/suppliers', requireRoles(['SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER', 'STORE_OFFICER', 'PURCHASE_OFFICER']), (req, res) => {
  res.json({ status: 'success', data: [] });
});

// Reports: Manager and Admin ONLY (Cashier and Store Officer blocked)
app.get('/api/v1/reports', requireRoles(['SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER']), (req, res) => {
  res.json({ status: 'success', data: [] });
});

// Customers: Cashier, Manager, Admin ONLY (Store Officer blocked)
app.get('/api/v1/customers', requireRoles(['SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER', 'CASHIER']), (req, res) => {
  res.json({ status: 'success', data: [] });
});

// In-memory server store for role navigation configs (mirrors Supabase table)
const serverRoleNavConfigs: Record<string, Record<string, string[]>> = {};

// Role Navigation Configs: SUPER_ADMIN and ORG_ADMIN ONLY (MANAGER denied)
app.get(['/api/v1/role-navigation-configs', '/api/role-navigation'], requireRoles(['SUPER_ADMIN', 'ORG_ADMIN']), async (req, res) => {
  const orgId = (req as any).tenant?.orgId;
  if (!orgId) {
    return res.status(401).json({ error: 'Unauthorized', message: 'Organization context missing.' });
  }
  const supabase = getServerSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase
        .from('role_navigation_configs')
        .select('role, enabled_additional_modules')
        .eq('organization_id', orgId);
      if (error) {
        return res.status(500).json({ error: 'Database Error', message: error.message });
      }
      const mapped: Record<string, string[]> = {};
      for (const row of data || []) {
        mapped[row.role] = Array.isArray(row.enabled_additional_modules) ? row.enabled_additional_modules : [];
      }
      return res.json({ status: 'success', data: mapped });
    } catch (err: any) {
      return res.status(500).json({ error: 'Database Error', message: err.message });
    }
  }
  res.json({
    status: 'success',
    data: serverRoleNavConfigs[orgId] || {},
  });
});

app.post(['/api/v1/role-navigation-configs', '/api/role-navigation'], requireRoles(['SUPER_ADMIN', 'ORG_ADMIN']), async (req, res) => {
  const actorRole = (req as any).tenant?.role || '';
  const orgId = (req as any).tenant?.orgId;
  const { role, enabledAdditionalModules } = req.body || {};

  if (!canManageRoles(actorRole) || !orgId) {
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Only Super Admins and Organization Admins may manage role navigation policies.',
    });
  }

  const validRoles = ['SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER', 'CASHIER', 'STORE_OFFICER', 'PURCHASE_OFFICER'];
  if (!role || !validRoles.includes(role) || !Array.isArray(enabledAdditionalModules)) {
    return res.status(400).json({
      error: 'Validation Error',
      message: 'Valid target role and enabledAdditionalModules array are required.',
    });
  }

  // Security gate: Org Admin cannot configure Super Admin role
  if (actorRole === 'ORG_ADMIN' && role === 'SUPER_ADMIN') {
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Organization Admins cannot modify Super Admin navigation policies.',
    });
  }

  const RESTRICTED_CASHIER = [
    'REPORTS', 'REPORT_PL', 'REPORT_BS', 'REPORT_CF', 'REPORT_TB', 'REPORT_GL',
    'REPORT_AR', 'REPORT_AP', 'REPORT_GST', 'REPORT_AUDIT',
    'JOURNAL', 'BUDGETS', 'BULK_UPDATES', 'CHART_OF_ACCOUNTS', 'TRANSACTIONS',
    'SETTINGS', 'SETTINGS_BRANCHES', 'SETTINGS_FISCAL', 'STAFF', 'SUBSCRIPTIONS',
    'SUPPLIERS', 'PURCHASES', 'PURCHASE_ORDERS', 'DEBIT_NOTES', 'BANKING', 'DASHBOARD',
  ];
  const RESTRICTED_STORE_OFFICER = [
    'POS', 'CUSTOMERS', 'PAYMENTS', 'CREDIT_NOTES', 'SALES_RETURNS',
    'DASHBOARD', 'BANKING', 'JOURNAL', 'BUDGETS', 'BULK_UPDATES', 'CHART_OF_ACCOUNTS',
    'TRANSACTIONS', 'REPORTS', 'REPORT_PL', 'REPORT_BS', 'REPORT_CF', 'REPORT_TB',
    'REPORT_GL', 'REPORT_AR', 'REPORT_AP', 'REPORT_GST', 'REPORT_AUDIT',
    'SETTINGS', 'SETTINGS_BRANCHES', 'SETTINGS_FISCAL', 'STAFF', 'SUBSCRIPTIONS',
  ];

  if (role === 'CASHIER' && enabledAdditionalModules.some((m: string) => RESTRICTED_CASHIER.includes(m))) {
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Cannot delegate restricted administrative modules to Cashier.',
    });
  }

  if ((role === 'STORE_OFFICER' || role === 'PURCHASE_OFFICER') && enabledAdditionalModules.some((m: string) => RESTRICTED_STORE_OFFICER.includes(m))) {
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Cannot delegate restricted POS, accounting, or administrative modules to Store Officer.',
    });
  }

  const supabase = getServerSupabase();
  if (supabase) {
    try {
      const { error } = await supabase
        .from('role_navigation_configs')
        .upsert(
          {
            organization_id: orgId,
            role,
            enabled_additional_modules: enabledAdditionalModules || [],
            updated_by: (req as any).tenant?.profile?.name || (req as any).tenant?.userId || actorRole,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'organization_id,role' }
        );
      if (error) {
        return res.status(500).json({ error: 'Database Error', message: error.message });
      }
    } catch (err: any) {
      return res.status(500).json({ error: 'Database Error', message: err.message });
    }
  }

  if (!serverRoleNavConfigs[orgId]) {
    serverRoleNavConfigs[orgId] = {};
  }
  serverRoleNavConfigs[orgId][role] = enabledAdditionalModules || [];

  res.json({
    status: 'success',
    message: 'Role navigation configuration persisted successfully.',
    data: serverRoleNavConfigs[orgId],
  });
});

// --- Staff Provisioning: Super Admin & Org Admin ONLY ---
app.post(['/api/v1/admin/users/provision', '/api/admin/provision-user', '/api/provision-user'], requireRoles(['SUPER_ADMIN', 'ORG_ADMIN']), async (req, res) => {
  const actorOrgId = (req as any).tenant?.orgId;
  const actorRole = (req as any).tenant?.role;
  const actorBranchId = (req as any).tenant?.branchId;
  if (!actorOrgId) {
    return res.status(401).json({ error: 'Unauthorized', message: 'Organization context missing.' });
  }
  const { email, name, role, branchId, phone } = req.body || {};

  if (!email || typeof email !== 'string' || !email.includes('@')) {
    return res.status(400).json({ error: 'Validation Error', message: 'Valid email address is required.' });
  }
  if (!name || typeof name !== 'string' || name.trim().length < 2) {
    return res.status(400).json({ error: 'Validation Error', message: 'Staff name is required (minimum 2 characters).' });
  }

  const validRoles = ['SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER', 'CASHIER', 'STORE_OFFICER', 'PURCHASE_OFFICER'];
  if (role !== undefined && (typeof role !== 'string' || !validRoles.includes(role))) {
    return res.status(400).json({
      error: 'Validation Error',
      message: `Invalid staff role "${String(role)}". Allowed roles: ${validRoles.join(', ')}.`,
    });
  }
  const targetRole = typeof role === 'string' && validRoles.includes(role) ? role : 'CASHIER';

  if (targetRole === 'SUPER_ADMIN' && actorRole !== 'SUPER_ADMIN') {
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Only Super Admins can provision SUPER_ADMIN accounts.',
    });
  }

  const cleanEmail = email.trim().toLowerCase();
  const cleanName = name.trim();
  let targetBranchId = typeof branchId === 'string' && branchId.trim() ? branchId.trim() : (actorBranchId || '');
  const newProfileId = `usr_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 6)}`;
  const assignedPermissions = toLegacyPermissions(targetRole);

  const supabase = getServerSupabase();
  const privilegedSupabase = getPrivilegedServerSupabase();
  if (supabase) {
    try {
      const { count: currentUsersCount, error: countErr } = await supabase
        .from('user_profiles')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', actorOrgId)
        .eq('is_active', true);

      if (countErr) {
        return res.status(503).json({
          error: 'Service Unavailable',
          message: `Unable to verify organization staff count: ${countErr.message}`,
        });
      }

      const userLimitCheck = await enforcePlanResourceLimit({
        organizationId: actorOrgId,
        resource: 'USERS',
        currentCount: currentUsersCount || 0,
        requestedDelta: 1,
        supabase,
      });

      if (!userLimitCheck.allowed) {
        return res.status(userLimitCheck.statusCode).json({
          error: userLimitCheck.statusCode === 503 ? 'Service Unavailable' : 'User Limit Exceeded',
          message:
            userLimitCheck.message ||
            'Your organization subscription plan active user limit has been reached.',
        });
      }

      if (targetBranchId) {
        const { data: branchRow } = await supabase
          .from('stores')
          .select('id, is_active')
          .eq('id', targetBranchId)
          .eq('organization_id', actorOrgId)
          .maybeSingle();

        if (!branchRow || branchRow.is_active === false) {
          return res.status(400).json({
            error: 'Validation Error',
            message: `Branch ${targetBranchId} does not belong to organization ${actorOrgId} or is inactive.`,
          });
        }
      } else {
        const { data: defaultBranch } = await supabase
          .from('stores')
          .select('id')
          .eq('organization_id', actorOrgId)
          .eq('is_active', true)
          .order('is_headquarters', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (!defaultBranch?.id) {
          return res.status(400).json({
            error: 'Validation Error',
            message: `No active branch found for organization ${actorOrgId}.`,
          });
        }
        targetBranchId = defaultBranch.id;
      }

      const { data: existingProfile } = await supabase
        .from('user_profiles')
        .select('id')
        .ilike('email', cleanEmail)
        .limit(1)
        .maybeSingle();

      if (existingProfile) {
        return res.status(409).json({ error: 'Conflict', message: `Staff profile for ${cleanEmail} already exists.` });
      }

      if (!privilegedSupabase?.auth?.admin) {
        return res.status(503).json({
          error: 'Service Unavailable',
          message: 'Privileged Supabase Auth admin client is required for staff invitations.',
          invitationSent: false,
          invitationStatus: 'INVITATION_FAILED',
        });
      }

      let generatedUserCode = '';
      for (let attempt = 0; attempt < 25; attempt++) {
        const candidate = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
        const { data: dup } = await supabase
          .from('user_profiles')
          .select('id')
          .eq('user_code', candidate)
          .maybeSingle();
        if (!dup) {
          generatedUserCode = candidate;
          break;
        }
      }
      if (!generatedUserCode) {
        return res.status(500).json({ error: 'Code Generation Error', message: 'Unable to allocate unique 6-digit user code.' });
      }

      const approvedRedirectUrl =
        resolveAllowedAuthRedirectUrl({
          preferredOrigin: (req.headers['origin'] as string) || (req.headers['host'] ? `https://${req.headers['host']}` : undefined),
        }) || 'https://slate-pos.vercel.app/#reset-password';

      let authUserId: string | null = null;
      let invitationSent = false;
      let invitationStatus = 'INVITATION_FAILED';
      let inviteError: any = null;

      try {
        const inviteRes = await privilegedSupabase.auth.admin.inviteUserByEmail(cleanEmail, {
          redirectTo: approvedRedirectUrl,
          data: {
            name: cleanName,
            organizationId: actorOrgId,
            role: targetRole,
          },
        });
        if (inviteRes.error) {
          inviteError = inviteRes.error;
        } else if (inviteRes.data?.user?.id) {
          authUserId = inviteRes.data.user.id;
          invitationSent = true;
          invitationStatus = 'EMAIL_QUEUED';
        }
      } catch (ex) {
        inviteError = ex;
      }

      if (!invitationSent || !authUserId) {
        try {
          const linkRes = await privilegedSupabase.auth.admin.generateLink({
            type: 'invite',
            email: cleanEmail,
            options: {
              redirectTo: approvedRedirectUrl,
              data: {
                name: cleanName,
                organizationId: actorOrgId,
                role: targetRole,
              },
            },
          });
          if (linkRes.error || !linkRes.data?.user?.id) {
            return res.status(502).json({
              error: 'Invitation Delivery Failed',
              message: `Failed to dispatch staff invitation: ${linkRes.error?.message || inviteError?.message || 'Authentication provider error'}`,
              invitationSent: false,
              invitationStatus: 'INVITATION_FAILED',
            });
          }
          authUserId = linkRes.data.user.id;
          invitationSent = true;
          invitationStatus = 'INVITATION_CREATED';
        } catch (linkEx: any) {
          return res.status(502).json({
            error: 'Invitation Delivery Failed',
            message: `Staff invitation failed: ${linkEx.message || 'Unable to communicate with Auth service'}`,
            invitationSent: false,
            invitationStatus: 'INVITATION_FAILED',
          });
        }
      }

      const { data: inserted, error: insertError } = await privilegedSupabase
        .from('user_profiles')
        .insert({
          id: newProfileId,
          auth_user_id: authUserId,
          user_code: generatedUserCode,
          organization_id: actorOrgId,
          branch_id: targetBranchId,
          email: cleanEmail,
          name: cleanName,
          phone: phone ? String(phone).trim() : null,
          role: targetRole,
          permissions: assignedPermissions,
          is_active: true,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .select(SELECT_COLUMNS.userProfileProvision)
        .single();

      if (insertError) {
        await privilegedSupabase.auth.admin.deleteUser(authUserId).catch(() => {});
        return res.status(500).json({ error: 'Database Error', message: insertError.message });
      }

      return res.status(201).json({
        status: 'success',
        message: `Staff account successfully provisioned and invitation dispatched for ${cleanEmail}.`,
        profile: inserted,
        invitationSent: true,
        invitationStatus,
      });
    } catch (err: any) {
      return res.status(500).json({ error: 'Internal Error', message: err.message });
    }
  }

  if (!isProdServer && process.env.VITE_DEV_LOCAL_MODE === 'true') {
    const devCode = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    return res.status(201).json({
      status: 'success',
      message: `Staff account provisioned in local sandbox for ${cleanEmail}.`,
      profile: {
        id: newProfileId,
        user_code: devCode,
        organization_id: actorOrgId,
        branch_id: targetBranchId || `br_${actorOrgId.slice(0, 8)}_01`,
        email: cleanEmail,
        name: cleanName,
        phone: phone ? String(phone).trim() : null,
        role: targetRole,
        permissions: assignedPermissions,
        is_active: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    });
  }

  return res.status(503).json({
    error: 'Service Unavailable',
    message: 'Supabase server configuration is missing.',
  });
});

// --- Synchronization Outbox Push (Idempotent Event Receiver) ---
app.post(['/api/v1/sync/push', '/api/sync-push'], async (req, res) => {
  const { deviceId, items } = req.body || {};
  const tenant = (req as any).tenant;
  const orgId = tenant?.orgId || 'org_apex_01';
  const branchId = tenant?.branchId || null;

  if (!Array.isArray(items)) {
    return res.status(400).json({ error: 'Payload items must be an array' });
  }

  const processedIds: string[] = [];
  const conflicts: any[] = [];
  const now = new Date().toISOString();
  const supabase = getServerSupabase();

  if (supabase) {
    try {
      const result = await applySyncPushItems({
        supabase,
        orgId,
        defaultBranchId: branchId,
        role: tenant?.role,
        actorId: tenant?.profile?.id || tenant?.userId || null,
        actorAuthUserId: tenant?.profile?.auth_user_id || tenant?.userId || null,
        actorName: tenant?.profile?.name || null,
        deviceId: deviceId || 'web_terminal',
        items,
      });

      const statusCode = resolveSyncPushHttpStatus(result);

      return res.status(statusCode).json({
        success: result.conflicts.length === 0,
        partial: result.partial,
        processedCount: result.processedIds.length,
        failedCount: result.failedCount,
        processedIds: result.processedIds,
        conflicts: result.conflicts,
        serverTimestamp: result.serverTimestamp,
        correlationId: result.correlationId,
      });
    } catch (error: any) {
      if (error instanceof SyncPushServiceError) {
        return res.status(error.statusCode).json({
          error: error.statusCode === 503 ? 'Service Unavailable' : 'Database Error',
          message: error.message,
          code: error.code,
          correlationId: error.correlationId,
        });
      }
      const correlationId = createSyncCorrelationId('syncp');
      const classified = classifySyncFailureStatus(error);
      logSyncDiagnostic('error', {
        correlationId,
        operation: 'express:/api/sync-push',
        orgId,
        code: classified.code,
        message: classified.message,
      });
      return res.status(classified.status).json({
        error: classified.status === 503 ? 'Service Unavailable' : 'Database Error',
        message: classified.message,
        code: classified.code,
        correlationId,
      });
    }
  }

  if (isProdServer) {
    return res.status(503).json({
      error: 'Service Unavailable',
      message: 'Supabase database client is not configured for production sync.',
    });
  }

  for (const item of items) {
    const key = item.idempotencyKey || `${item.eventType}_${item.entityId}`;

    // Local dev fallback when Supabase is not configured
    if (cloudDb.idempotencyKeys.has(key)) {
      processedIds.push(item.id);
      continue;
    }

    try {
      if (item.eventType === 'SALE_CREATED') {
        cloudDb.sales.push(item.payload);
        cloudDb.auditLogs.push({
          action: 'SYNC_SALE_INGESTED',
          entityId: item.entityId,
          deviceId,
          timestamp: now,
        });
      }

      cloudDb.idempotencyKeys.add(key);
      cloudDb.syncEvents.push({
        ...item,
        organizationId: orgId,
        ingestedAt: now,
        status: 'SYNCED',
      });
      processedIds.push(item.id);
    } catch (e: any) {
      conflicts.push({
        id: item.id,
        error: e.message || 'Processing failed',
      });
    }
  }

  res.json({
    success: conflicts.length === 0,
    processedCount: processedIds.length,
    processedIds,
    conflicts,
    serverTimestamp: now,
  });
});

// --- Sync Pull (Terminal Catch-Up) ---
app.get(['/api/v1/sync/pull', '/api/sync-pull'], async (req, res) => {
  const since = req.query.since as string | undefined;
  const tenant = (req as any).tenant;
  const orgId = tenant?.orgId;
  const supabase = getServerSupabase();

  if (supabase) {
    if (!orgId) {
      return res.status(401).json({ error: 'Unauthorized', message: 'Organization context missing.' });
    }
    try {
      const pulled = await pullIncrementalSyncData({
        supabase,
        orgId,
        role: tenant?.role,
        since,
      });
      return res.json(pulled);
    } catch (error: any) {
      if (error instanceof SyncPullCursorError) {
        return res.status(400).json({ error: 'Validation Error', message: error.message, code: error.code });
      }
      if (error instanceof SyncPullServiceError) {
        return res.status(error.statusCode).json({
          error: error.statusCode === 503 ? 'Service Unavailable' : 'Database Error',
          message: error.message,
          code: error.code,
          correlationId: error.correlationId,
        });
      }
      const correlationId = createSyncCorrelationId('sync');
      const classified = classifySyncFailureStatus(error);
      logSyncDiagnostic('error', {
        correlationId,
        operation: 'express:/api/sync-pull',
        orgId,
        code: classified.code,
        message: classified.message,
      });
      return res.status(classified.status).json({
        error: classified.status === 503 ? 'Service Unavailable' : 'Database Error',
        message: classified.message,
        code: classified.code,
        correlationId,
      });
    }
  }

  if (isProdServer) {
    return res.status(503).json({
      error: 'Service Unavailable',
      message: 'Supabase database client is not configured for production sync.',
    });
  }

  const effectiveOrg = orgId || 'org_apex_01';
  const updates = cloudDb.syncEvents.filter(
    (ev) => (!ev.organizationId || ev.organizationId === effectiveOrg) && (!since || ev.ingestedAt > since)
  );
  res.json({
    serverTimestamp: new Date().toISOString(),
    events: updates,
    entities: {},
    partial: false,
    cursorAdvanceAllowed: true,
    warnings: [],
  });
});

// --- Double-Entry Accounting Snapshot & Atomic Posting API (Unified via accountingServer.ts) ---
const ACCOUNTING_ACTION_PERMISSION_MAP: Record<string, GranularPermission> = {
  POST_JOURNAL: SHARED_ACCOUNTING_PERMS.POST_JOURNAL,
  REVERSE_JOURNAL: SHARED_ACCOUNTING_PERMS.REVERSE_JOURNAL,
  CREATE_JOURNAL: SHARED_ACCOUNTING_PERMS.CREATE_JOURNAL,
  UPSERT_COA: SHARED_ACCOUNTING_PERMS.UPSERT_COA,
  DELETE_COA: SHARED_ACCOUNTING_PERMS.DELETE_COA,
  TOGGLE_PERIOD_LOCK: SHARED_ACCOUNTING_PERMS.TOGGLE_PERIOD_LOCK,
  UPSERT_BUDGET: SHARED_ACCOUNTING_PERMS.UPSERT_BUDGET,
  REVISE_BUDGET: SHARED_ACCOUNTING_PERMS.REVISE_BUDGET,
  APPROVE_BUDGET: SHARED_ACCOUNTING_PERMS.APPROVE_BUDGET,
  SAVE_RECONCILIATION: SHARED_ACCOUNTING_PERMS.SAVE_RECONCILIATION,
  RECORD_BULK_BATCH: SHARED_ACCOUNTING_PERMS.RECORD_BULK_BATCH,
  CREATE_DEBIT_NOTE: SHARED_ACCOUNTING_PERMS.CREATE_DEBIT_NOTE,
  APPROVE_DEBIT_NOTE: SHARED_ACCOUNTING_PERMS.APPROVE_DEBIT_NOTE,
  CANCEL_DEBIT_NOTE: SHARED_ACCOUNTING_PERMS.CANCEL_DEBIT_NOTE,
  AUDIT_LOG: 'AUDIT_VIEW',
};

app.get(['/api/v1/accounting', '/api/accounting'], async (req, res) => {
  const tenant = (req as any).tenant;
  const supabase = getServerSupabase();
  const resourceRaw = req.query?.resource;
  const resource =
    typeof resourceRaw === 'string'
      ? resourceRaw
      : Array.isArray(resourceRaw) && typeof resourceRaw[0] === 'string'
      ? resourceRaw[0]
      : 'snapshot';
  const result = await executeAccountingGet({
    supabase,
    actor: {
      organizationId: tenant?.orgId || '',
      role: tenant?.role || '',
      actorId: tenant?.userId || 'system',
      actorName: tenant?.profile?.name || tenant?.role || 'Accountant',
      actorBranchId: tenant?.branchId || null,
    },
    resource,
  });
  return res.status(result.status).json(result.body);
});

app.post(['/api/v1/accounting', '/api/accounting'], async (req, res) => {
  const tenant = (req as any).tenant;
  const supabase = getServerSupabase();
  const result = await executeAccountingPost({
    supabase,
    actor: {
      organizationId: tenant?.orgId || '',
      role: tenant?.role || '',
      actorId: tenant?.userId || 'system',
      actorName: tenant?.profile?.name || tenant?.role || 'Accountant',
      actorBranchId: tenant?.branchId || null,
    },
    body: req.body,
  });
  return res.status(result.status).json(result.body);
});

// --- Subscriptions API (Vercel parity in dev server) ---
app.get(['/api/subscriptions', '/api/v1/subscriptions'], async (req, res) => {
  const authHeader = req.headers.authorization;
  const auth = await authenticateSupabaseRequest(authHeader);

  if (!auth.authenticated || !auth.organizationId || !auth.role) {
    return res.status(auth.statusCode || 401).json({ error: auth.error || 'Authentication required' });
  }

  if (!hasPermission(auth.role, 'SUBSCRIPTIONS_VIEW')) {
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Only Super Admins and Organization Admins are authorized to view subscription billing.',
    });
  }

  const orgId = auth.organizationId;
  const supabase = getServerSupabase();
  const [{ source: planSource, plans }, subResult] = await Promise.all([
    fetchSubscriptionPlansFromServer(supabase),
    resolveOrganizationSubscription(orgId, supabase),
  ]);

  if (subResult.entitlement.lookupStatus === 'ERROR') {
    return res.status(503).json({
      error: 'Service Unavailable',
      code: subResult.entitlement.code,
      message: subResult.entitlement.message,
      data: {
        plans,
        planSource,
        organizationId: orgId,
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
        .eq('organization_id', orgId)
        .order('paid_at', { ascending: false })
        .limit(10);
      if (invoiceData) invoices = invoiceData;
    } catch {
      // ignore invoice failure
    }
  }

  res.json({
    status: 'success',
    data: {
      plans,
      planSource,
      organizationId: orgId,
      subscription: subResult.subscription,
      entitlement: subResult.entitlement,
      invoices,
      marketingWebsiteConfigured: isMarketingWebsiteConfigured(),
    },
  });
});

app.post(['/api/subscriptions', '/api/subscriptions/checkout', '/api/v1/subscriptions/checkout'], async (req, res) => {
  const authHeader = req.headers.authorization;
  const auth = await authenticateSupabaseRequest(authHeader);

  if (!auth.authenticated || !auth.organizationId || !auth.role) {
    return res.status(auth.statusCode || 401).json({ error: auth.error || 'Authentication required' });
  }

  const orgId = auth.organizationId;
  const role = auth.role;
  const { planId, billingInterval, clientSubmittedPrice } = req.body || {};

  if (!planId) {
    return res.status(400).json({ error: 'Missing required planId in checkout request' });
  }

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

  const supabase = getServerSupabase();
  const resolvedPlan = await resolveAuthoritativePlanFromDb(
    supabase,
    planId,
    normalizedIntervalRaw as 'MONTHLY' | 'ANNUAL'
  );
  if (!resolvedPlan) {
    return res.status(404).json({ error: 'Plan not found in authoritative catalog' });
  }

  if (clientSubmittedPrice !== undefined && clientSubmittedPrice !== resolvedPlan.basePriceInr) {
    return res.status(400).json({ error: 'Price tampering detected' });
  }

  const razorpayResult = await createAuthoritativeRazorpayOrder(
    resolvedPlan,
    orgId,
    auth.user?.email || 'billing@slate.local'
  );

  res.json({
    status: 'success',
    data: {
      orderId: razorpayResult.orderId,
      organizationId: orgId,
      plan: resolvedPlan,
      currency: 'INR',
      amount: resolvedPlan.totalAmountPaisa,
      displayAmount: resolvedPlan.totalAmountInr,
      keyId: process.env.VITE_RAZORPAY_KEY_ID || 'rzp_test_placeholder_key',
      isMock: razorpayResult.isMock,
    },
  });
});

const handleCancelSubscription = async (req: Request, res: Response) => {
  const authHeader = req.headers.authorization;
  const auth = await authenticateSupabaseRequest(authHeader);
  if (!auth.authenticated || !auth.organizationId || !auth.role) {
    return res.status(auth.statusCode || 401).json({ error: auth.error || 'Authentication required' });
  }
  if (!hasPermission(auth.role, 'SUBSCRIPTIONS_MANAGE')) {
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Only Super Admins and Organization Admins can cancel subscriptions.',
    });
  }
  const supabase = getPrivilegedServerSupabase();
  if (!supabase) {
    return res.status(503).json({
      error: 'Service Unavailable',
      message: 'Privileged Supabase service_role client is unavailable to update subscription state.',
    });
  }
  try {
    const { data: updated, error } = await supabase
      .from('business_subscriptions')
      .update({
        cancel_at_period_end: true,
        canceled_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('organization_id', auth.organizationId)
      .select('id, cancel_at_period_end, current_period_end')
      .maybeSingle();

    if (error) {
      return res.status(500).json({ error: 'Database Error', message: error.message });
    }
    if (!updated) {
      return res.status(404).json({ error: 'Not Found', message: 'No active subscription record found.' });
    }
    return res.status(200).json({
      status: 'success',
      message: 'Subscription set to cancel at end of current billing period. POS history and data are preserved.',
      data: {
        organizationId: auth.organizationId,
        cancelAtPeriodEnd: true,
        currentPeriodEnd: updated.current_period_end || null,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Database Error', message: err?.message || 'Failed to schedule cancellation.' });
  }
};

app.delete(['/api/subscriptions', '/api/v1/subscriptions'], handleCancelSubscription);
app.patch(['/api/subscriptions', '/api/v1/subscriptions'], handleCancelSubscription);

// --- Business Onboarding API ---
app.post(['/api/onboarding', '/api/v1/onboarding'], async (req, res) => {
  const isProd = process.env.NODE_ENV === 'production' || process.env.VITE_APP_ENV === 'production';
  const authHeader = req.headers.authorization;
  const auth = await authenticateSupabaseRequest(authHeader);

  if (!auth.authenticated && !(!isProd && process.env.VITE_DEV_LOCAL_MODE === 'true')) {
    return res.status(auth.statusCode || 401).json({ error: auth.error || 'Authentication required for onboarding' });
  }

  const {
    businessName,
    legalName,
    gstin,
    state,
    stateCode,
    pan,
    phone,
    planId,
    subscription_plan_id,
    subscriptionPlanId,
  } = req.body || {};

  if (!businessName || typeof businessName !== 'string' || businessName.trim().length < 2) {
    return res.status(400).json({ error: 'Validation Error', message: 'Business name is required (minimum 2 characters).' });
  }

  const supabase = getServerSupabase();
  if (!supabase) {
    return res.status(503).json({ error: 'Service Unavailable', message: 'Supabase server configuration is missing.' });
  }

  const newOrgId = `org_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 6)}`;
  const authUserId = auth.user?.id || '00000000-0000-0000-0000-000000000000';
  const rawGstin = (gstin || '').toString().trim().toUpperCase();
  const cleanGstin = rawGstin.length >= 15 ? rawGstin : null;
  const rawPan = (pan || '').toString().trim().toUpperCase();
  const cleanPan = rawPan.length >= 10 ? rawPan : (cleanGstin ? cleanGstin.substring(2, 12) : null);
  const cleanState = (state || 'Karnataka').toString().trim();
  const cleanStateCode = (stateCode && stateCode.toString().trim().length === 2)
    ? stateCode.toString().trim()
    : (cleanGstin ? cleanGstin.substring(0, 2) : '29');
  const cleanPhone = (phone || auth.user?.phone || '+91 98000 00000').toString().trim();
  const targetPlan = String(planId || subscription_plan_id || subscriptionPlanId || 'plan_starter_monthly').trim();
  const targetInterval: 'MONTHLY' | 'ANNUAL' = targetPlan.endsWith('_annual') ? 'ANNUAL' : 'MONTHLY';

  try {
    // Reject duplicate / expired organization onboarding bypass attempts
    if (authUserId !== '00000000-0000-0000-0000-000000000000') {
      const { data: existingProfile, error: existingErr } = await supabase
        .from('user_profiles')
        .select('id, organization_id')
        .eq('auth_user_id', authUserId)
        .limit(1)
        .maybeSingle();

      if (existingErr) {
        return res.status(503).json({ error: 'Service Unavailable', message: existingErr.message });
      }
      if (existingProfile?.organization_id) {
        return res.status(409).json({
          error: 'Conflict',
          code: 'ONBOARDING_ALREADY_COMPLETED',
          message: 'Your account already belongs to an organization. Existing or expired organizations cannot create duplicate accounts or reset subscription periods.',
        });
      }

      if (auth.user?.email) {
        const { data: existingByEmail, error: emailErr } = await supabase
          .from('user_profiles')
          .select('id, organization_id')
          .ilike('email', String(auth.user.email).trim())
          .limit(1)
          .maybeSingle();
        if (emailErr) {
          return res.status(503).json({ error: 'Service Unavailable', message: emailErr.message });
        }
        if (existingByEmail?.organization_id) {
          return res.status(409).json({
            error: 'Conflict',
            code: 'ONBOARDING_ALREADY_COMPLETED',
            message: 'An organization profile already exists for this email address. Please sign in or renew your existing subscription.',
          });
        }
      }
    }

    const validatedPlan = await resolveAuthoritativePlanFromDb(supabase, targetPlan, targetInterval);
    if (!validatedPlan) {
      return res.status(400).json({
        error: 'Invalid Plan',
        message: `Subscription plan ${targetPlan} is invalid or inactive.`,
      });
    }

    const { data, error } = await supabase.rpc('register_business_tenant_atomic', {
      p_org_id: newOrgId,
      p_org_name: businessName.trim(),
      p_legal_name: (legalName || businessName).toString().trim(),
      p_trade_name: businessName.trim(),
      p_gstin: cleanGstin,
      p_pan: cleanPan,
      p_state: cleanState,
      p_state_code: cleanStateCode,
      p_auth_user_id: authUserId,
      p_user_email: auth.user?.email || 'owner@business.in',
      p_user_name: auth.user?.user_metadata?.name || `${businessName.trim()} Admin`,
      p_user_phone: cleanPhone,
      p_initial_plan_id: validatedPlan.id,
    });

    if (error) throw error;

    const orgSlug = (data as any)?.organizationSlug || generateOrganizationSlug(businessName.trim(), newOrgId);
    const subdomainUrl = buildTenantSubdomainUrl(orgSlug);

    return res.json({
      status: 'success',
      data: {
        ...(typeof data === 'object' && data !== null ? data : {}),
        organizationSlug: orgSlug,
        subdomainUrl,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// --- Webhook: Razorpay Verified Subscriptions Webhook ---
app.post(['/api/webhook', '/api/webhooks/razorpay', '/api/v1/webhooks/payment'], async (req, res) => {
  const signature = req.headers['x-razorpay-signature'] as string | undefined;
  const event = req.body;
  const rawBody = typeof (req as any).rawBody === 'string' ? (req as any).rawBody : '';
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;

  // Fail closed across all environments if webhook signing secret is unconfigured
  if (!secret) {
    return res.status(500).json({ error: 'Security Configuration Error', message: 'Server webhook secret unconfigured' });
  }

  if (!rawBody || !event || !event.event) {
    return res.status(400).json({ error: 'Invalid webhook payload' });
  }

  if (!verifyWebhookSignature(rawBody, signature, secret)) {
    return res.status(400).json({ error: 'Invalid webhook signature' });
  }

  const headerEventId = (req.headers['x-razorpay-event-id'] || req.headers['X-Razorpay-Event-Id']) as string | undefined;
  const eventId =
    (typeof headerEventId === 'string' && headerEventId.trim())
      ? headerEventId.trim()
      : (typeof event.id === 'string' && event.id.trim())
        ? event.id.trim()
        : null;

  if (!eventId) {
    return res.status(400).json({ error: 'Missing authoritative event identifier in header or payload' });
  }

  const currency = event.payload?.payment?.entity?.currency || event.payload?.order?.entity?.currency || 'INR';
  if (currency !== 'INR') {
    return res.status(400).json({ error: 'Invalid currency: only INR is supported' });
  }

  const orgId =
    event.payload?.payment?.entity?.notes?.organizationId ||
    event.payload?.subscription?.entity?.notes?.organizationId ||
    event.payload?.order?.entity?.notes?.organizationId;
  const planId =
    event.payload?.payment?.entity?.notes?.planId ||
    event.payload?.subscription?.entity?.plan_id;

  if (!orgId || !planId) {
    return res.status(400).json({ error: 'Missing checkout metadata: organizationId and planId required' });
  }

  const amountPaisa =
    event.payload?.payment?.entity?.amount ||
    event.payload?.order?.entity?.amount ||
    0;

  if (!amountPaisa || amountPaisa <= 0) {
    return res.status(400).json({ error: 'Invalid or zero payment amount' });
  }

  const subId = event.payload?.subscription?.entity?.id || event.payload?.payment?.entity?.subscription_id || `sub_${eventId.slice(0, 16)}`;

  const supabase = getPrivilegedServerSupabase();
  if (!supabase) {
    console.error('[WEBHOOK ERROR] Privileged server Supabase client unavailable for webhook execution.');
    return res.status(503).json({
      error: 'Service Unavailable',
      message: 'Privileged database server connection unavailable.',
    });
  }

  try {
    const { data: rpcData, error: rpcErr } = await supabase.rpc('process_subscription_webhook_atomic', {
      p_event_id: eventId,
      p_event_type: event.event,
      p_org_id: orgId,
      p_plan_id: planId,
      p_provider_sub_id: subId,
      p_amount_paise: amountPaisa,
      p_period_days: String(planId).includes('annual') ? 365 : 30,
      p_raw_payload: event,
    });

    if (rpcErr) {
      console.error('Failed to execute process_subscription_webhook_atomic:', rpcErr);
      return res.status(503).json({ error: 'Database transaction error', message: rpcErr.message });
    }

    const resObj = Array.isArray(rpcData) ? rpcData[0] : rpcData;
    const status = resObj?.status || 'PROCESSED';

    if (status === 'ALREADY_PROCESSED' || status === 'PAYMENT_ALREADY_INVOICED') {
      return res.json({ status: status.toLowerCase(), eventId });
    }

    if (status === 'IGNORED_UNKNOWN') {
      return res.json({ status: 'ignored_unknown', eventId, eventType: event.event });
    }

    cloudDb.auditLogs.push({
      action: 'SUBSCRIPTION_WEBHOOK_PROCESSED',
      event: event.event,
      eventId,
      newStatus: resObj?.subscriptionStatus || 'ACTIVE',
      timestamp: new Date().toISOString(),
    });

    return res.json({
      status: status.toLowerCase(),
      received: true,
      eventId,
      subscriptionStatus: resObj?.subscriptionStatus || 'ACTIVE',
    });
  } catch (err: any) {
    console.error('Webhook execution exception:', err);
    return res.status(503).json({ error: 'Database execution exception', message: err.message });
  }
});

// --- Server Lifecycle & Vite Middleware Mount ---
async function startServer() {
  if (!isProdServer) {
    // Return JSON 404 for unknown API routes instead of falling through to Vite SPA HTML
    app.use('/api', (req, res) => {
      return res.status(404).json({ error: 'Not Found', message: `Unknown API route: ${req.originalUrl || req.url}` });
    });

    // Vite Dev Server middleware mode (HMR & WS disabled to avoid port 24678 conflicts behind proxies)
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      mode: 'development',
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        allowedHosts: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);

    if (!process.env.SUPABASE_URL && !process.env.VITE_SUPABASE_URL) {
      console.warn(
        '[Whalecy dev] SUPABASE_URL / VITE_SUPABASE_URL is not configured. UI runs in local mode; /api/health returns 503 until database env vars are set.'
      );
    }
  } else {
    // Production static files
    const distDir = path.resolve(__dirname, 'dist');
    const distIndex = path.join(distDir, 'index.html');
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        return res.status(404).json({ error: 'Not Found', message: `Unknown API route: ${req.path}` });
      }
      if (!fs.existsSync(distIndex)) {
        return res.status(503).json({
          error: 'Frontend Build Missing',
          message: 'Run npm run build before starting production server.',
        });
      }
      return res.sendFile(distIndex);
    });
  }

  const httpServer = app.listen(PORT, HOST, () => {
    const displayHost = HOST === '0.0.0.0' ? 'localhost' : HOST;
    console.log(`Whalecy server (${isProdServer ? 'production' : 'development'}) listening on http://${displayHost}:${PORT} (bound ${HOST}:${PORT})`);
  });

  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use on ${HOST}. Stop the existing process or pass --port <port>.`);
    } else if (err.code === 'EACCES') {
      console.error(`Permission denied binding ${HOST}:${PORT}. Choose an unprivileged port (e.g. 3000).`);
    } else {
      console.error('Whalecy HTTP server error:', err);
    }
    process.exit(1);
  });
}

startServer().catch((err) => {
  console.error('Fatal error starting Whalecy server:', err);
  process.exit(1);
});
