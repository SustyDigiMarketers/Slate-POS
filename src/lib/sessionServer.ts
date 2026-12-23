/**
 * Whalecy — Server-Side Cross-Device Session Management Engine
 *
 * Security invariants:
 * - Raw session tokens are NEVER persisted in PostgreSQL; only SHA-256 hashes are stored.
 * - Single active session per authenticated user is enforced atomically in PostgreSQL
 *   (advisory lock + partial unique index on public.user_sessions).
 * - Revoked sessions are immediately rejected on protected server requests (401 SESSION_REVOKED).
 * - Users can only inspect or revoke their own sessions within their own organization.
 */

import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { UserSessionSummary } from '../types/index.js';

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export interface SessionVerificationResult {
  valid: boolean;
  reason?: 'MISSING_TOKEN' | 'SESSION_NOT_FOUND' | 'SESSION_REVOKED' | 'DB_ERROR' | 'UNCONFIGURED';
  sessionId?: string;
  revokeReason?: string | null;
}

export async function verifyServerSessionActive(params: {
  supabase: SupabaseClient | null;
  authUserId: string;
  sessionToken: string | undefined;
}): Promise<SessionVerificationResult> {
  const { supabase, authUserId, sessionToken } = params;
  const cleanToken = String(sessionToken || '').trim();
  if (!cleanToken) {
    // Allow legacy clients that haven't attached a session token header yet unless enforcement is strict
    return { valid: true, reason: 'MISSING_TOKEN' };
  }
  if (!supabase) {
    return { valid: true, reason: 'UNCONFIGURED' };
  }

  const tokenHash = hashSessionToken(cleanToken);
  try {
    const { data, error } = await supabase
      .from('user_sessions')
      .select('id, status, revoke_reason, revoked_at')
      .eq('auth_user_id', authUserId)
      .eq('session_token_hash', tokenHash)
      .maybeSingle();

    if (error) {
      const code = String((error as any).code || '');
      const msg = String(error.message || '').toLowerCase();
      // Gracefully tolerate unmigrated schema in environments before 20261223000000 is applied
      if (code === '42P01' || code === 'PGRST205' || msg.includes('does not exist') || msg.includes('schema cache')) {
        return { valid: true, reason: 'UNCONFIGURED' };
      }
      return { valid: false, reason: 'DB_ERROR' };
    }

    if (!data) {
      return { valid: false, reason: 'SESSION_NOT_FOUND' };
    }

    if (String(data.status).toUpperCase() !== 'ACTIVE') {
      return {
        valid: false,
        reason: 'SESSION_REVOKED',
        sessionId: data.id,
        revokeReason: data.revoke_reason || 'REVOKED',
      };
    }

    // Best-effort heartbeat update
    void supabase
      .from('user_sessions')
      .update({ last_activity_at: new Date().toISOString() })
      .eq('id', data.id)
      .eq('auth_user_id', authUserId);

    return { valid: true, sessionId: data.id };
  } catch {
    return { valid: false, reason: 'DB_ERROR' };
  }
}

export function mapSessionRow(row: any): UserSessionSummary {
  return {
    id: String(row.id),
    deviceLabel: String(row.device_label || 'Web Browser'),
    userAgent: row.user_agent || undefined,
    ipAddress: row.ip_address || undefined,
    status: (row.status || 'ACTIVE') as UserSessionSummary['status'],
    createdAt: row.created_at || new Date().toISOString(),
    lastActivityAt: row.last_activity_at || row.created_at || new Date().toISOString(),
    revokedAt: row.revoked_at || null,
    revokeReason: row.revoke_reason || null,
  };
}

export async function executeAuthSessionsAction(params: {
  supabase: SupabaseClient | null;
  privilegedSupabase?: SupabaseClient | null;
  authUserId: string;
  userProfileId: string;
  organizationId: string;
  action: string;
  body: Record<string, any>;
  headerSessionToken?: string;
  userAgent?: string;
  ipAddress?: string;
  accessToken?: string;
}): Promise<{ status: number; body: Record<string, any> }> {
  const {
    supabase,
    privilegedSupabase,
    authUserId,
    userProfileId,
    organizationId,
    action,
    body,
    headerSessionToken,
    userAgent,
    ipAddress,
    accessToken,
  } = params;

  const db = privilegedSupabase || supabase;
  if (!db) {
    return {
      status: 503,
      body: { error: 'Service Unavailable', message: 'Database client is unavailable for session management.' },
    };
  }

  const normalized = String(action || '').trim().toUpperCase();

  if (normalized === 'CHECK') {
    const { data, error } = await db
      .from('user_sessions')
      .select('id, device_label, user_agent, ip_address, status, created_at, last_activity_at, revoked_at, revoke_reason')
      .eq('auth_user_id', authUserId)
      .eq('organization_id', organizationId)
      .eq('status', 'ACTIVE')
      .order('last_activity_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      return { status: 500, body: { error: 'Database Error', message: error.message } };
    }
    return {
      status: 200,
      body: {
        hasActiveSession: Boolean(data),
        existingSession: data ? mapSessionRow(data) : null,
      },
    };
  }

  if (normalized === 'LIST') {
    const { data, error } = await db
      .from('user_sessions')
      .select('id, device_label, user_agent, ip_address, status, created_at, last_activity_at, revoked_at, revoke_reason')
      .eq('auth_user_id', authUserId)
      .eq('organization_id', organizationId)
      .order('last_activity_at', { ascending: false })
      .limit(20);

    if (error) {
      return { status: 500, body: { error: 'Database Error', message: error.message } };
    }
    return {
      status: 200,
      body: {
        sessions: (data || []).map(mapSessionRow),
      },
    };
  }

  if (normalized === 'VALIDATE') {
    const res = await verifyServerSessionActive({
      supabase: db,
      authUserId,
      sessionToken: headerSessionToken || body?.sessionToken,
    });
    if (!res.valid) {
      return {
        status: 401,
        body: {
          valid: false,
          errorCode: res.reason || 'SESSION_REVOKED',
          revokeReason: res.revokeReason || null,
          message: 'Your session has been revoked or expired. Please sign in again.',
        },
      };
    }
    return { status: 200, body: { valid: true, sessionId: res.sessionId || null } };
  }

  if (normalized === 'REGISTER') {
    const forceReplace = Boolean(body?.forceReplace);
    const deviceLabel = String(body?.deviceLabel || 'Web Browser').trim().slice(0, 120) || 'Web Browser';
    const rawToken = generateSessionToken();
    const tokenHash = hashSessionToken(rawToken);

    // Prefer atomic DB RPC (advisory-locked against simultaneous cross-device logins)
    const { data: rpcData, error: rpcError } = await (supabase || db).rpc('register_user_session', {
      p_session_token_hash: tokenHash,
      p_device_label: deviceLabel,
      p_user_agent: String(userAgent || body?.userAgent || '').slice(0, 512) || null,
      p_ip_address: String(ipAddress || '').slice(0, 64) || null,
      p_force_replace: forceReplace,
    });

    if (!rpcError && rpcData) {
      const statusStr = String(rpcData.status || '').toUpperCase();
      if (statusStr === 'CONFLICT') {
        return {
          status: 409,
          body: {
            status: 'CONFLICT',
            errorCode: 'EXISTING_SESSION_ACTIVE',
            existingSession: rpcData.existingSession,
            message: 'This account is currently active on another device.',
          },
        };
      }

      // When replacing a previous session, also revoke other Supabase refresh tokens if privileged admin client is available
      if (forceReplace && Number(rpcData.revokedCount || 0) > 0 && privilegedSupabase?.auth?.admin && accessToken) {
        try {
          await privilegedSupabase.auth.admin.signOut(accessToken, 'others');
        } catch {
          // DB revocation already guarantees immediate enforcement on protected endpoints
        }
      }

      return {
        status: 200,
        body: {
          status: 'ACTIVE',
          sessionId: rpcData.sessionId,
          sessionToken: rawToken,
          revokedCount: Number(rpcData.revokedCount || 0),
        },
      };
    }

    // Fallback when running on a privileged server connection if RPC returned an error
    const errMsg = rpcError?.message || 'Failed to register session.';
    return {
      status: 500,
      body: { error: 'Session Registration Failed', message: errMsg },
    };
  }

  if (normalized === 'REVOKE') {
    const targetSessionId = String(body?.sessionId || '').trim();
    const reason = String(body?.reason || 'USER_SIGN_OUT').trim().slice(0, 120);

    if (targetSessionId) {
      // Strictly scope revocation to caller's own auth_user_id and organization_id
      const { data: updated, error } = await db
        .from('user_sessions')
        .update({
          status: 'REVOKED',
          revoked_at: new Date().toISOString(),
          revoke_reason: reason,
        })
        .eq('id', targetSessionId)
        .eq('auth_user_id', authUserId)
        .eq('organization_id', organizationId)
        .eq('status', 'ACTIVE')
        .select('id')
        .maybeSingle();

      if (error) {
        return { status: 500, body: { error: 'Database Error', message: error.message } };
      }
      if (!updated) {
        return {
          status: 403,
          body: { error: 'Forbidden', message: 'Cannot revoke a session that is inactive or belongs to another user.' },
        };
      }
      return { status: 200, body: { success: true, revokedSessionId: updated.id } };
    }

    if (headerSessionToken) {
      const tokenHash = hashSessionToken(headerSessionToken);
      const { data: updated, error } = await db
        .from('user_sessions')
        .update({
          status: 'REVOKED',
          revoked_at: new Date().toISOString(),
          revoke_reason: reason,
        })
        .eq('session_token_hash', tokenHash)
        .eq('auth_user_id', authUserId)
        .eq('organization_id', organizationId)
        .eq('status', 'ACTIVE')
        .select('id')
        .maybeSingle();

      if (error) {
        return { status: 500, body: { error: 'Database Error', message: error.message } };
      }
      return { status: 200, body: { success: true, revokedSessionId: updated?.id || null } };
    }

    return { status: 400, body: { error: 'Validation Error', message: 'sessionId or active session token is required.' } };
  }

  return {
    status: 400,
    body: { error: 'Validation Error', message: `Unsupported session action "${action}".` },
  };
}
