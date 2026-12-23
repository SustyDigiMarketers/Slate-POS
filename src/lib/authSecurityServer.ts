/**
 * SLATE POS — Server-Side Auth Security, Password Verification, Scoped Admin Reset & Audit Service
 * Enforces caller JWT verification, organization isolation, RBAC, PostgreSQL atomic rate limiting,
 * protected production account checks, fail-closed cross-org Auth UID verification,
 * and server-verified immutable security audit logging (zero trust in client audit claims).
 */

import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import {
  authenticateSupabaseRequest,
  getPrivilegedServerSupabase,
  normalizeSupabaseServerUrl,
  type AuthContext,
} from './subscriptionServer.js';
import {
  DESKTOP_RECOVERY_REDIRECT_URL,
  isAllowedRecoveryRedirectUrl,
  resolveAllowedAuthRedirectUrl,
  validatePasswordStrength,
} from './authPolicy.js';

export type AuthSecurityAuditActionType =
  | 'PASSWORD_CHANGED'
  | 'PASSWORD_CHANGE_REAUTH_FAILED'
  | 'PASSWORD_RECOVERY_COMPLETED'
  | 'PASSWORD_RESET_REQUESTED'
  | 'ADMIN_PASSWORD_RESET_REQUESTED'
  | 'ADMIN_PASSWORD_RESET_DENIED';

const ALLOWED_REQUEST_SOURCES = new Set(['WEB', 'DESKTOP_TAURI', 'DESKTOP_ELECTRON', 'API']);
const FORBIDDEN_AUDIT_KEY_PATTERN = /(password|token|secret|action_link|recovery|hash|code|cookie|jwt)/i;

const ADMIN_RESET_WINDOW_SECONDS = 15 * 60;
const ADMIN_RESET_REQUESTER_MAX = 3;
const ADMIN_RESET_TARGET_MAX = 5;
const SELF_PASSWORD_WINDOW_SECONDS = 15 * 60;
const SELF_PASSWORD_MAX = 10;

export function sanitizeAuditDetails(
  rawDetails: unknown
): Record<string, string | number | boolean> {
  if (!rawDetails || typeof rawDetails !== 'object' || Array.isArray(rawDetails)) {
    return {};
  }
  const clean: Record<string, string | number | boolean> = {};
  for (const [key, val] of Object.entries(rawDetails as Record<string, unknown>)) {
    if (FORBIDDEN_AUDIT_KEY_PATTERN.test(key)) continue;
    if (typeof val === 'boolean' || typeof val === 'number') {
      clean[key] = val;
    } else if (typeof val === 'string') {
      clean[key] = val.slice(0, 160);
    }
  }
  return clean;
}

async function consumeSecurityRateLimit(
  supabase: any,
  params: {
    bucketKey: string;
    maxRequests: number;
    windowSeconds: number;
  }
): Promise<{
  allowed: boolean;
  retryAfterSeconds: number;
  serviceUnavailable?: boolean;
}> {
  if (!supabase || typeof supabase.rpc !== 'function') {
    return { allowed: false, retryAfterSeconds: 60, serviceUnavailable: true };
  }

  try {
    const { data, error } = await supabase.rpc('consume_security_rate_limit', {
      p_bucket_key: params.bucketKey,
      p_max_requests: params.maxRequests,
      p_window_seconds: params.windowSeconds,
    });

    if (error) {
      return { allowed: false, retryAfterSeconds: 60, serviceUnavailable: true };
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row.allowed !== 'boolean') {
      return { allowed: false, retryAfterSeconds: 60, serviceUnavailable: true };
    }

    return {
      allowed: row.allowed,
      retryAfterSeconds:
        typeof row.retry_after_seconds === 'number' && row.retry_after_seconds > 0
          ? row.retry_after_seconds
          : params.windowSeconds,
    };
  } catch {
    return { allowed: false, retryAfterSeconds: 60, serviceUnavailable: true };
  }
}

function classifyDbErrorStatus(err: any): 503 | 500 {
  if (!err) return 500;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || err.details || '').toLowerCase();
  if (
    code === '57014' ||
    code === '08000' ||
    code === '08006' ||
    code === '42501' ||
    code === 'PGRST301' ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('connection') ||
    msg.includes('network') ||
    msg.includes('unavailable') ||
    msg.includes('permission denied')
  ) {
    return 503;
  }
  return 500;
}

async function writeSanitizedSecurityAuditLog(
  supabase: any,
  params: {
    organizationId: string;
    branchId?: string | null;
    requesterProfileId?: string | null;
    requesterAuthId?: string | null;
    targetProfileId?: string | null;
    targetAuthId?: string | null;
    actionType: AuthSecurityAuditActionType;
    outcome: 'SUCCESS' | 'DENIED' | 'FAILED';
    requestSource: string;
    details?: Record<string, unknown>;
  }
): Promise<boolean> {
  if (!supabase || !params.organizationId) return false;
  const timestamp = new Date().toISOString();
  const safeExtra = sanitizeAuditDetails(params.details);

  const resolvedUserId = String(
    params.requesterProfileId || params.requesterAuthId || 'system'
  ).slice(0, 64);

  const row = {
    id: `aud_${crypto.randomUUID()}`,
    organization_id: params.organizationId,
    branch_id: params.branchId || null,
    user_id: resolvedUserId,
    action: params.actionType,
    entity_type: 'USER_SECURITY',
    entity_id: params.targetProfileId || params.requesterProfileId || 'unknown',
    device_id: params.requestSource.slice(0, 64),
    payload: {
      actionType: params.actionType,
      outcome: params.outcome,
      organizationId: params.organizationId,
      requesterProfileId: params.requesterProfileId || null,
      requesterAuthId: params.requesterAuthId || null,
      targetProfileId: params.targetProfileId || null,
      targetAuthId: params.targetAuthId || null,
      requestSource: params.requestSource,
      timestamp,
      ...safeExtra,
    },
    created_at: timestamp,
  };

  try {
    const { error } = await supabase.from('audit_logs').insert(row);
    return !error;
  } catch {
    return false;
  }
}

async function verifyCurrentPasswordViaSupabaseAuth(params: {
  email: string;
  currentPassword: string;
}): Promise<{ verified: boolean; unavailable?: boolean; rateLimited?: boolean; error?: string }> {
  const cleanUrl = normalizeSupabaseServerUrl(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL);
  const anonKey =
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY;

  if (!cleanUrl || !anonKey || anonKey.includes('placeholder') || anonKey.includes('your-supabase')) {
    return {
      verified: false,
      unavailable: true,
      error: 'Authentication verification configuration is incomplete on the server.',
    };
  }

  const ephemeralClient = createClient(cleanUrl, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  try {
    const { data, error } = await ephemeralClient.auth.signInWithPassword({
      email: params.email,
      password: params.currentPassword,
    });

    if (error) {
      const msg = String(error.message || '').toLowerCase();
      if (error.status === 400 || msg.includes('invalid login credentials')) {
        return {
          verified: false,
          error: 'Current password is incorrect. Please check and try again.',
        };
      }
      if (error.status === 429 || msg.includes('rate limit') || msg.includes('too many requests')) {
        return {
          verified: false,
          rateLimited: true,
          error: 'Too many password verification attempts. Please wait a few minutes and try again.',
        };
      }
      return {
        verified: false,
        unavailable: true,
        error: error.message || 'Unable to verify current password.',
      };
    }

    return {
      verified: Boolean(data?.user && data?.session),
    };
  } catch (err: any) {
    return {
      verified: false,
      unavailable: true,
      error: err?.message || 'Unable to reach Supabase authentication service.',
    };
  }
}

async function updatePasswordViaAuthAdmin(params: {
  supabase: any;
  authUserId: string;
  newPassword: string;
  rawAccessToken?: string;
  revokeOtherSessions?: boolean;
}): Promise<{ updated: boolean; revokedOtherSessions: boolean; error?: string }> {
  if (typeof params.supabase?.auth?.admin?.updateUserById !== 'function') {
    return {
      updated: false,
      revokedOtherSessions: false,
      error: 'Privileged Auth Admin client is unavailable on the server.',
    };
  }

  const { error: updateErr } = await params.supabase.auth.admin.updateUserById(params.authUserId, {
    password: params.newPassword,
  });

  if (updateErr) {
    return {
      updated: false,
      revokedOtherSessions: false,
      error: updateErr.message || 'Failed to update password in Supabase Auth.',
    };
  }

  let revokedOtherSessions = false;
  if (
    params.revokeOtherSessions !== false &&
    params.rawAccessToken &&
    typeof params.supabase?.auth?.admin?.signOut === 'function'
  ) {
    try {
      const { error: signOutErr } = await params.supabase.auth.admin.signOut(
        params.rawAccessToken,
        'others'
      );
      if (!signOutErr) {
        revokedOtherSessions = true;
      }
    } catch {
      // Client also performs signOut({ scope: 'others' }) safely as fallback
    }
  }

  return { updated: true, revokedOtherSessions };
}

async function sendRecoveryEmailViaSupabaseOrProvider(params: {
  supabase: any;
  targetEmail: string;
  redirectTo: string;
}): Promise<{ delivered: boolean; provider: 'RESEND' | 'SUPABASE_AUTH'; error?: string }> {
  const resendApiKey = process.env.RESEND_API_KEY;
  const emailFrom = process.env.EMAIL_FROM || 'Whalecy Security <no-reply@slatepos.in>';

  // 1. Optional configured Resend transactional provider using server-side Auth Admin generateLink
  if (resendApiKey && typeof params.supabase?.auth?.admin?.generateLink === 'function') {
    const { data, error } = await params.supabase.auth.admin.generateLink({
      type: 'recovery',
      email: params.targetEmail,
      options: { redirectTo: params.redirectTo },
    });

    if (error || !data?.properties?.action_link) {
      return {
        delivered: false,
        provider: 'RESEND',
        error: error?.message || 'Unable to generate password recovery link.',
      };
    }

    const emailRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${resendApiKey}`,
      },
      body: JSON.stringify({
        from: emailFrom,
        to: [params.targetEmail],
        subject: 'Whalecy — Password Reset Instructions',
        text: [
          'Your organization administrator initiated a password reset for your Whalecy account.',
          'Open the secure recovery link below to set a new password:',
          data.properties.action_link,
          '',
          'If you did not expect this message, contact your organization administrator immediately.',
        ].join('\n'),
      }),
    });

    if (!emailRes.ok) {
      return {
        delivered: false,
        provider: 'RESEND',
        error: 'Email delivery provider rejected the password reset message.',
      };
    }

    return { delivered: true, provider: 'RESEND' };
  }

  // 2. Native Supabase Auth SMTP recovery email dispatch (tokens never leave Auth server)
  const supabaseUrl = normalizeSupabaseServerUrl(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL);
  const anonKey =
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY;

  if (supabaseUrl && anonKey && !anonKey.includes('placeholder') && !anonKey.includes('your-supabase')) {
    const publicAuthClient = createClient(supabaseUrl, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
    const { error } = await publicAuthClient.auth.resetPasswordForEmail(params.targetEmail, {
      redirectTo: params.redirectTo,
    });
    if (error) {
      return {
        delivered: false,
        provider: 'SUPABASE_AUTH',
        error: error.message || 'Failed to dispatch recovery email via Supabase Auth.',
      };
    }
    return { delivered: true, provider: 'SUPABASE_AUTH' };
  }

  // Fallback for injected test clients
  if (typeof params.supabase?.auth?.resetPasswordForEmail === 'function') {
    const { error } = await params.supabase.auth.resetPasswordForEmail(params.targetEmail, {
      redirectTo: params.redirectTo,
    });
    if (error) {
      return {
        delivered: false,
        provider: 'SUPABASE_AUTH',
        error: error.message,
      };
    }
    return { delivered: true, provider: 'SUPABASE_AUTH' };
  }

  return {
    delivered: false,
    provider: 'SUPABASE_AUTH',
    error: 'Email delivery configuration is incomplete on the server.',
  };
}

export interface AuthSecurityPostDependencies {
  authenticateFn?: (authHeader?: string) => Promise<AuthContext>;
  supabase?: any;
  dispatchRecoveryFn?: typeof sendRecoveryEmailViaSupabaseOrProvider;
  verifyCurrentPasswordFn?: typeof verifyCurrentPasswordViaSupabaseAuth;
  updatePasswordFn?: typeof updatePasswordViaAuthAdmin;
}

export async function executeAuthSecurityPost(
  params: {
    authHeader?: string;
    body: any;
    requestOrigin?: string;
  },
  deps?: AuthSecurityPostDependencies
): Promise<{ status: number; body: Record<string, any> }> {
  const authenticate = deps?.authenticateFn || authenticateSupabaseRequest;
  const auth = await authenticate(params.authHeader);

  if (!auth.authenticated || !auth.organizationId || !auth.user) {
    return {
      status: auth.statusCode || 401,
      body: {
        error: auth.statusCode === 503 ? 'Service Unavailable' : 'Unauthorized',
        message: auth.error || 'Authentication required.',
      },
    };
  }

  const supabase = deps?.supabase !== undefined ? deps.supabase : getPrivilegedServerSupabase();
  if (!supabase) {
    return {
      status: 503,
      body: {
        error: 'Service Unavailable',
        message: 'Privileged Supabase server configuration is missing.',
      },
    };
  }

  const body = params.body || {};
  const action = String(body.action || '').trim().toUpperCase();
  const requestSourceRaw = String(body.requestSource || 'WEB').trim().toUpperCase();
  const requestSource = ALLOWED_REQUEST_SOURCES.has(requestSourceRaw) ? requestSourceRaw : 'WEB';
  const rawAccessToken = params.authHeader?.replace(/^Bearer\s+/i, '').trim() || undefined;

  // --------------------------------------------------------------------------
  // 1. STRICT REJECTION OF CLIENT-CLAIMED AUDIT LOGGING
  // Security audits MUST only be recorded server-side after operation proof.
  // --------------------------------------------------------------------------
  if (action === 'LOG_AUTH_AUDIT') {
    return {
      status: 403,
      body: {
        error: 'Forbidden',
        message:
          'Client-submitted security audit events are disabled. Security audits are recorded exclusively by verified server operations.',
      },
    };
  }

  // --------------------------------------------------------------------------
  // 2. CHANGE_PASSWORD — Server-verified re-auth, password update & audit log
  // --------------------------------------------------------------------------
  if (action === 'CHANGE_PASSWORD') {
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const shouldRevokeOthers = body.revokeOtherSessions !== false;

    if (!currentPassword) {
      return {
        status: 400,
        body: {
          error: 'Validation Error',
          message: 'Please enter your current password to verify your identity.',
        },
      };
    }

    const policy = validatePasswordStrength(newPassword, { currentPassword });
    if (!policy.valid) {
      return {
        status: 400,
        body: {
          error: 'Validation Error',
          message: policy.errors[0] || 'New password does not meet security policy requirements.',
        },
      };
    }

    const email = auth.user?.email ? String(auth.user.email).trim().toLowerCase() : '';
    if (!email) {
      return {
        status: 401,
        body: {
          error: 'Unauthorized',
          message: 'Authenticated account email is missing from session.',
        },
      };
    }

    const rateResult = await consumeSecurityRateLimit(supabase, {
      bucketKey: `change_pwd:${auth.user.id}`,
      maxRequests: SELF_PASSWORD_MAX,
      windowSeconds: SELF_PASSWORD_WINDOW_SECONDS,
    });
    if (rateResult.serviceUnavailable) {
      return {
        status: 503,
        body: {
          error: 'Service Unavailable',
          message: 'Security rate-limit service is temporarily unavailable. Password update aborted.',
        },
      };
    }
    if (!rateResult.allowed) {
      return {
        status: 429,
        body: {
          error: 'Too Many Requests',
          retryAfterSeconds: rateResult.retryAfterSeconds,
          message: `Too many password change attempts. Please wait ${rateResult.retryAfterSeconds}s before trying again.`,
        },
      };
    }

    const verifyFn = deps?.verifyCurrentPasswordFn || verifyCurrentPasswordViaSupabaseAuth;
    const reauth = await verifyFn({ email, currentPassword });

    if (reauth.unavailable) {
      return {
        status: 503,
        body: {
          error: 'Service Unavailable',
          message: reauth.error || 'Unable to verify current credentials right now.',
        },
      };
    }

    if (reauth.rateLimited) {
      return {
        status: 429,
        body: {
          error: 'Too Many Requests',
          message: reauth.error || 'Too many verification attempts. Please try again later.',
        },
      };
    }

    if (!reauth.verified) {
      await writeSanitizedSecurityAuditLog(supabase, {
        organizationId: auth.organizationId,
        branchId: auth.profile?.branch_id || null,
        requesterProfileId: auth.profile?.id || null,
        requesterAuthId: auth.user.id,
        targetProfileId: auth.profile?.id || null,
        targetAuthId: auth.user.id,
        actionType: 'PASSWORD_CHANGE_REAUTH_FAILED',
        outcome: 'DENIED',
        requestSource,
        details: { verificationMethod: 'SERVER_REAUTH' },
      });
      return {
        status: 401,
        body: {
          error: 'Unauthorized',
          message: reauth.error || 'Current password is incorrect. Please check and try again.',
        },
      };
    }

    const updateFn = deps?.updatePasswordFn || updatePasswordViaAuthAdmin;
    const updated = await updateFn({
      supabase,
      authUserId: auth.user.id,
      newPassword,
      rawAccessToken,
      revokeOtherSessions: shouldRevokeOthers,
    });

    if (!updated.updated) {
      await writeSanitizedSecurityAuditLog(supabase, {
        organizationId: auth.organizationId,
        branchId: auth.profile?.branch_id || null,
        requesterProfileId: auth.profile?.id || null,
        requesterAuthId: auth.user.id,
        targetProfileId: auth.profile?.id || null,
        targetAuthId: auth.user.id,
        actionType: 'PASSWORD_CHANGED',
        outcome: 'FAILED',
        requestSource,
        details: { reason: 'AUTH_ADMIN_UPDATE_FAILED' },
      });
      return {
        status: 502,
        body: {
          error: 'Auth Update Error',
          message: updated.error || 'Failed to update password.',
        },
      };
    }

    const auditLogged = await writeSanitizedSecurityAuditLog(supabase, {
      organizationId: auth.organizationId,
      branchId: auth.profile?.branch_id || null,
      requesterProfileId: auth.profile?.id || null,
      requesterAuthId: auth.user.id,
      targetProfileId: auth.profile?.id || null,
      targetAuthId: auth.user.id,
      actionType: 'PASSWORD_CHANGED',
      outcome: 'SUCCESS',
      requestSource,
      details: {
        revokedOtherSessions: shouldRevokeOthers,
        serverSessionRevoked: updated.revokedOtherSessions,
      },
    });

    return {
      status: 200,
      body: {
        status: 'success',
        auditLogged,
        revokedOtherSessions: shouldRevokeOthers,
      },
    };
  }

  // --------------------------------------------------------------------------
  // 3. COMPLETE_RECOVERY_PASSWORD — Server-verified recovery password update & audit log
  // --------------------------------------------------------------------------
  if (action === 'COMPLETE_RECOVERY_PASSWORD') {
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const shouldRevokeOthers = body.revokeOtherSessions !== false;

    const policy = validatePasswordStrength(newPassword);
    if (!policy.valid) {
      return {
        status: 400,
        body: {
          error: 'Validation Error',
          message: policy.errors[0] || 'Password does not meet security policy requirements.',
        },
      };
    }

    const rateResult = await consumeSecurityRateLimit(supabase, {
      bucketKey: `recovery_pwd:${auth.user.id}`,
      maxRequests: SELF_PASSWORD_MAX,
      windowSeconds: SELF_PASSWORD_WINDOW_SECONDS,
    });
    if (rateResult.serviceUnavailable) {
      return {
        status: 503,
        body: {
          error: 'Service Unavailable',
          message: 'Security rate-limit service is temporarily unavailable. Recovery aborted.',
        },
      };
    }
    if (!rateResult.allowed) {
      return {
        status: 429,
        body: {
          error: 'Too Many Requests',
          retryAfterSeconds: rateResult.retryAfterSeconds,
          message: `Too many recovery update attempts. Please wait ${rateResult.retryAfterSeconds}s.`,
        },
      };
    }

    const updateFn = deps?.updatePasswordFn || updatePasswordViaAuthAdmin;
    const updated = await updateFn({
      supabase,
      authUserId: auth.user.id,
      newPassword,
      rawAccessToken,
      revokeOtherSessions: shouldRevokeOthers,
    });

    if (!updated.updated) {
      await writeSanitizedSecurityAuditLog(supabase, {
        organizationId: auth.organizationId,
        branchId: auth.profile?.branch_id || null,
        requesterProfileId: auth.profile?.id || null,
        requesterAuthId: auth.user.id,
        targetProfileId: auth.profile?.id || null,
        targetAuthId: auth.user.id,
        actionType: 'PASSWORD_RECOVERY_COMPLETED',
        outcome: 'FAILED',
        requestSource,
        details: { reason: 'AUTH_ADMIN_RECOVERY_UPDATE_FAILED' },
      });
      return {
        status: 502,
        body: {
          error: 'Auth Update Error',
          message: updated.error || 'Failed to update password from recovery session.',
        },
      };
    }

    const auditLogged = await writeSanitizedSecurityAuditLog(supabase, {
      organizationId: auth.organizationId,
      branchId: auth.profile?.branch_id || null,
      requesterProfileId: auth.profile?.id || null,
      requesterAuthId: auth.user.id,
      targetProfileId: auth.profile?.id || null,
      targetAuthId: auth.user.id,
      actionType: 'PASSWORD_RECOVERY_COMPLETED',
      outcome: 'SUCCESS',
      requestSource,
      details: {
        revokedOtherSessions: shouldRevokeOthers,
        serverSessionRevoked: updated.revokedOtherSessions,
      },
    });

    return {
      status: 200,
      body: {
        status: 'success',
        auditLogged,
        revokedOtherSessions: shouldRevokeOthers,
      },
    };
  }

  // --------------------------------------------------------------------------
  // 4. ADMIN_RESET_PASSWORD — Strict Organization-Scoped Admin Password Reset
  // --------------------------------------------------------------------------
  if (action === 'ADMIN_RESET_PASSWORD') {
    const targetProfileId = typeof body.targetProfileId === 'string' ? body.targetProfileId.trim() : '';
    const callerRole = String(auth.role || '');
    const callerProfileId = String(auth.profile?.id || '');

    // RBAC Check: ONLY ORG_ADMIN or SUPER_ADMIN (Managers, Cashiers, Store Officers strictly denied)
    if (callerRole !== 'ORG_ADMIN' && callerRole !== 'SUPER_ADMIN') {
      await writeSanitizedSecurityAuditLog(supabase, {
        organizationId: auth.organizationId,
        branchId: auth.profile?.branch_id || null,
        requesterProfileId: callerProfileId || null,
        requesterAuthId: auth.user.id,
        targetProfileId: targetProfileId || null,
        actionType: 'ADMIN_PASSWORD_RESET_DENIED',
        outcome: 'DENIED',
        requestSource,
        details: { reason: 'INSUFFICIENT_ROLE', callerRole },
      });
      return {
        status: 403,
        body: {
          error: 'Forbidden',
          message: `Role ${callerRole || 'UNKNOWN'} is not authorized to reset staff passwords. Organization Admin required.`,
        },
      };
    }

    if (!targetProfileId || targetProfileId.length > 128) {
      return {
        status: 400,
        body: {
          error: 'Validation Error',
          message: 'A valid targetProfileId is required.',
        },
      };
    }

    // Disallow resetting your own account through admin reset (use Change Password with current password)
    if (targetProfileId === callerProfileId) {
      return {
        status: 400,
        body: {
          error: 'Validation Error',
          message: 'Use Change Password in your account settings to update your own password.',
        },
      };
    }

    // Fetch authoritative target profile from PostgreSQL (fail closed on DB errors)
    const { data: targetProfile, error: targetErr } = await supabase
      .from('user_profiles')
      .select('id, auth_user_id, organization_id, branch_id, email, role, is_active')
      .eq('id', targetProfileId)
      .maybeSingle();

    if (targetErr) {
      const status = classifyDbErrorStatus(targetErr);
      return {
        status,
        body: {
          error: status === 503 ? 'Service Unavailable' : 'Database Error',
          message: 'Unable to resolve target staff profile.',
        },
      };
    }

    if (!targetProfile) {
      return {
        status: 404,
        body: {
          error: 'Not Found',
          message: 'Target staff profile was not found.',
        },
      };
    }

    // Cross-organization guard (CRITICAL)
    if (targetProfile.organization_id !== auth.organizationId) {
      await writeSanitizedSecurityAuditLog(supabase, {
        organizationId: auth.organizationId,
        branchId: auth.profile?.branch_id || null,
        requesterProfileId: callerProfileId || null,
        requesterAuthId: auth.user.id,
        targetProfileId: targetProfile.id,
        targetAuthId: targetProfile.auth_user_id || null,
        actionType: 'ADMIN_PASSWORD_RESET_DENIED',
        outcome: 'DENIED',
        requestSource,
        details: { reason: 'CROSS_ORGANIZATION_DENIED' },
      });
      return {
        status: 403,
        body: {
          error: 'Forbidden',
          message:
            'Cross-organization password reset denied. Administrators can only reset staff within their own organization.',
        },
      };
    }

    // Protected production org guard (Apex Retail org_apex_01)
    const allowProtectedProdReset = process.env.ALLOW_PROTECTED_PROD_ADMIN_RESET === 'true';
    if (
      targetProfile.organization_id === 'org_apex_01' &&
      callerRole !== 'SUPER_ADMIN' &&
      !allowProtectedProdReset
    ) {
      await writeSanitizedSecurityAuditLog(supabase, {
        organizationId: auth.organizationId,
        branchId: auth.profile?.branch_id || null,
        requesterProfileId: callerProfileId || null,
        requesterAuthId: auth.user.id,
        targetProfileId: targetProfile.id,
        targetAuthId: targetProfile.auth_user_id || null,
        actionType: 'ADMIN_PASSWORD_RESET_DENIED',
        outcome: 'DENIED',
        requestSource,
        details: { reason: 'PROTECTED_PRODUCTION_ORG' },
      });
      return {
        status: 403,
        body: {
          error: 'Forbidden',
          message:
            'Protected production organization accounts cannot be reset without explicit Super Admin authorization.',
        },
      };
    }

    // Privilege boundary: ORG_ADMIN cannot trigger reset for SUPER_ADMIN
    if (targetProfile.role === 'SUPER_ADMIN' && callerRole !== 'SUPER_ADMIN') {
      await writeSanitizedSecurityAuditLog(supabase, {
        organizationId: auth.organizationId,
        branchId: auth.profile?.branch_id || null,
        requesterProfileId: callerProfileId || null,
        requesterAuthId: auth.user.id,
        targetProfileId: targetProfile.id,
        targetAuthId: targetProfile.auth_user_id || null,
        actionType: 'ADMIN_PASSWORD_RESET_DENIED',
        outcome: 'DENIED',
        requestSource,
        details: { reason: 'SUPER_ADMIN_TARGET_PROTECTED' },
      });
      return {
        status: 403,
        body: {
          error: 'Forbidden',
          message: 'Organization Admins cannot reset passwords for Super Admin accounts.',
        },
      };
    }

    if (targetProfile.is_active !== true) {
      return {
        status: 400,
        body: {
          error: 'Validation Error',
          message: 'Cannot reset password for an inactive or suspended staff profile.',
        },
      };
    }

    if (!targetProfile.auth_user_id || !targetProfile.email) {
      return {
        status: 409,
        body: {
          error: 'Precondition Failed',
          message: 'Staff profile is not linked to an active login account yet.',
        },
      };
    }

    // Fail-closed verification: ensure Auth UID is NOT shared across any active profile in another organization
    const { data: sharedProfiles, error: sharedErr } = await supabase
      .from('user_profiles')
      .select('id, organization_id')
      .eq('auth_user_id', targetProfile.auth_user_id)
      .eq('is_active', true);

    if (sharedErr) {
      await writeSanitizedSecurityAuditLog(supabase, {
        organizationId: auth.organizationId,
        branchId: auth.profile?.branch_id || null,
        requesterProfileId: callerProfileId || null,
        requesterAuthId: auth.user.id,
        targetProfileId: targetProfile.id,
        targetAuthId: targetProfile.auth_user_id,
        actionType: 'ADMIN_PASSWORD_RESET_DENIED',
        outcome: 'FAILED',
        requestSource,
        details: { reason: 'SHARED_AUTH_UID_CHECK_FAILED' },
      });
      return {
        status: 503,
        body: {
          error: 'Service Unavailable',
          message:
            'Unable to verify cross-organization Auth identity isolation. Password reset aborted.',
        },
      };
    }

    if (
      !Array.isArray(sharedProfiles) ||
      sharedProfiles.some((p: any) => p.organization_id !== auth.organizationId)
    ) {
      await writeSanitizedSecurityAuditLog(supabase, {
        organizationId: auth.organizationId,
        branchId: auth.profile?.branch_id || null,
        requesterProfileId: callerProfileId || null,
        requesterAuthId: auth.user.id,
        targetProfileId: targetProfile.id,
        targetAuthId: targetProfile.auth_user_id,
        actionType: 'ADMIN_PASSWORD_RESET_DENIED',
        outcome: 'DENIED',
        requestSource,
        details: { reason: 'CROSS_ORG_SHARED_AUTH_UID' },
      });
      return {
        status: 409,
        body: {
          error: 'Security Conflict',
          message:
            'Password reset denied because the underlying Auth identity is linked outside your organization.',
        },
      };
    }

    // Persistent atomic PostgreSQL rate limiting across all serverless instances:
    // 1. Per-(requester, target) bucket (3 requests / 15m)
    // 2. Per-target global bucket (5 requests / 15m across multiple admins/requests)
    const requesterLimit = await consumeSecurityRateLimit(supabase, {
      bucketKey: `admin_reset:req:${callerProfileId || auth.user.id}:${targetProfile.id}`,
      maxRequests: ADMIN_RESET_REQUESTER_MAX,
      windowSeconds: ADMIN_RESET_WINDOW_SECONDS,
    });
    if (requesterLimit.serviceUnavailable) {
      return {
        status: 503,
        body: {
          error: 'Service Unavailable',
          message: 'Security rate-limit service is temporarily unavailable. Password reset aborted.',
        },
      };
    }
    if (!requesterLimit.allowed) {
      return {
        status: 429,
        body: {
          error: 'Too Many Requests',
          retryAfterSeconds: requesterLimit.retryAfterSeconds,
          message:
            'Password reset limit reached for this staff member. Please wait 15 minutes before retrying.',
        },
      };
    }

    const targetLimit = await consumeSecurityRateLimit(supabase, {
      bucketKey: `admin_reset:target:${targetProfile.id}`,
      maxRequests: ADMIN_RESET_TARGET_MAX,
      windowSeconds: ADMIN_RESET_WINDOW_SECONDS,
    });
    if (targetLimit.serviceUnavailable) {
      return {
        status: 503,
        body: {
          error: 'Service Unavailable',
          message: 'Security rate-limit service is temporarily unavailable. Password reset aborted.',
        },
      };
    }
    if (!targetLimit.allowed) {
      return {
        status: 429,
        body: {
          error: 'Too Many Requests',
          retryAfterSeconds: targetLimit.retryAfterSeconds,
          message:
            'Password reset rate limit reached for this target account. Please wait 15 minutes before retrying.',
        },
      };
    }

    // Build & verify allowlisted recovery redirect URL
    const targetPlatform =
      String(body.targetPlatform || '').toUpperCase() === 'DESKTOP' ? 'DESKTOP' : 'WEB';
    const candidateRedirect =
      targetPlatform === 'DESKTOP'
        ? DESKTOP_RECOVERY_REDIRECT_URL
        : resolveAllowedAuthRedirectUrl({
            targetPlatform: 'WEB',
            preferredOrigin: params.requestOrigin,
          }) || DESKTOP_RECOVERY_REDIRECT_URL;

    if (!isAllowedRecoveryRedirectUrl(candidateRedirect)) {
      return {
        status: 400,
        body: {
          error: 'Security Policy Error',
          message: 'Configured password recovery redirect target is not allowlisted.',
        },
      };
    }

    const dispatch = deps?.dispatchRecoveryFn || sendRecoveryEmailViaSupabaseOrProvider;
    const delivery = await dispatch({
      supabase,
      targetEmail: String(targetProfile.email).trim().toLowerCase(),
      redirectTo: candidateRedirect,
    });

    await writeSanitizedSecurityAuditLog(supabase, {
      organizationId: auth.organizationId,
      branchId: targetProfile.branch_id || auth.profile?.branch_id || null,
      requesterProfileId: callerProfileId || null,
      requesterAuthId: auth.user.id,
      targetProfileId: targetProfile.id,
      targetAuthId: targetProfile.auth_user_id,
      actionType: 'ADMIN_PASSWORD_RESET_REQUESTED',
      outcome: delivery.delivered ? 'SUCCESS' : 'FAILED',
      requestSource,
      details: {
        provider: delivery.provider,
        targetRole: targetProfile.role,
      },
    });

    if (!delivery.delivered) {
      return {
        status: 502,
        body: {
          error: 'Email Delivery Error',
          message: delivery.error || 'Unable to dispatch password reset instructions at this time.',
        },
      };
    }

    // Generic response: never return reset token, link, or internal hash
    return {
      status: 200,
      body: {
        status: 'success',
        message:
          'If the staff account is eligible, password recovery instructions have been dispatched to their verified email address.',
      },
    };
  }

  return {
    status: 400,
    body: {
      error: 'Unsupported Action',
      message: 'Unsupported security action requested.',
    },
  };
}
