/**
 * Whalecy — Client-Side Cross-Device Session Service
 *
 * Security design:
 * - The raw opaque session token is held strictly in JS memory for API calls (`X-Whalecy-Session-Token`)
 *   and never stored as an unhashed secret in PostgreSQL.
 * - Cross-device login conflict detection, revocation, and validation ALWAYS execute on the server/DB.
 */

import type { UserSessionSummary } from '../../types';
import { resolveApiUrl } from '../apiUrl';
import { getSupabase } from './core';

let activeMemorySessionToken: string | null = null;
let activeMemorySessionId: string | null = null;
let revocationListener: ((reason: string) => void) | null = null;

export function getActiveSessionToken(): string | null {
  return activeMemorySessionToken;
}

export function getActiveSessionId(): string | null {
  return activeMemorySessionId;
}

export function setActiveClientSession(sessionId: string | null, sessionToken: string | null): void {
  activeMemorySessionId = sessionId;
  activeMemorySessionToken = sessionToken;
}

export function clearActiveClientSession(): void {
  activeMemorySessionId = null;
  activeMemorySessionToken = null;
}

export function getSessionTokenHeader(): Record<string, string> {
  return activeMemorySessionToken ? { 'X-Whalecy-Session-Token': activeMemorySessionToken } : {};
}

export async function checkResponseForSessionRevocation(res: Response): Promise<boolean> {
  if (res.status !== 401) return false;
  try {
    const cloned = res.clone();
    const json = await cloned.json().catch(() => null);
    if (json?.code === 'SESSION_REVOKED' || json?.error === 'SESSION_REVOKED') {
      notifySessionRevoked(
        json.message || 'Your session was signed out because this account logged in on another device.'
      );
      return true;
    }
  } catch {
    // ignore parse failures
  }
  return false;
}

export function onSessionRevoked(listener: ((reason: string) => void) | null): void {
  revocationListener = listener;
}

export function notifySessionRevoked(reason: string): void {
  clearActiveClientSession();
  if (revocationListener) {
    revocationListener(reason);
  }
}

export function getClientDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Web Browser';
  const ua = navigator.userAgent || '';
  const browser = ua.includes('Edg/')
    ? 'Edge'
    : ua.includes('Chrome/')
    ? 'Chrome'
    : ua.includes('Firefox/')
    ? 'Firefox'
    : ua.includes('Safari/')
    ? 'Safari'
    : 'Browser';
  const os = ua.includes('Windows')
    ? 'Windows'
    : ua.includes('Mac OS')
    ? 'macOS'
    : ua.includes('Android')
    ? 'Android'
    : ua.includes('iPhone') || ua.includes('iPad')
    ? 'iOS'
    : ua.includes('Linux')
    ? 'Linux'
    : 'Device';
  return `${browser} on ${os}`;
}

async function getBearerToken(): Promise<string | null> {
  const supabase = getSupabase();
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data?.session?.access_token || null;
}

export type RegisterSessionResult =
  | { status: 'ACTIVE'; sessionId: string; sessionToken: string; revokedCount: number }
  | { status: 'CONFLICT'; existingSession: UserSessionSummary; message: string }
  | { status: 'UNAVAILABLE'; reason: string }
  | { status: 'ERROR'; error: string };

export async function registerCrossDeviceSession(options?: {
  forceReplace?: boolean;
  deviceLabel?: string;
}): Promise<RegisterSessionResult> {
  const accessToken = await getBearerToken();
  if (!accessToken) {
    return { status: 'ERROR', error: 'No active authentication token available.' };
  }

  try {
    const res = await fetch(resolveApiUrl('/api/auth-sessions'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
        ...(activeMemorySessionToken ? { 'X-Whalecy-Session-Token': activeMemorySessionToken } : {}),
      },
      body: JSON.stringify({
        action: 'REGISTER',
        forceReplace: Boolean(options?.forceReplace),
        deviceLabel: options?.deviceLabel || getClientDeviceLabel(),
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      }),
    });

    const json = await res.json().catch(() => ({}));
    if (res.status === 409 && json.status === 'CONFLICT') {
      return {
        status: 'CONFLICT',
        existingSession: json.existingSession,
        message: json.message || 'This account is currently active on another device.',
      };
    }

    if (res.ok && json.status === 'ACTIVE' && json.sessionToken) {
      setActiveClientSession(json.sessionId, json.sessionToken);
      return {
        status: 'ACTIVE',
        sessionId: json.sessionId,
        sessionToken: json.sessionToken,
        revokedCount: Number(json.revokedCount || 0),
      };
    }

    if (
      res.status === 503 ||
      res.status === 404 ||
      String(json.message || '').toLowerCase().includes('user_sessions') ||
      String(json.message || '').toLowerCase().includes('register_user_session') ||
      String(json.message || '').toLowerCase().includes('schema cache')
    ) {
      return {
        status: 'UNAVAILABLE',
        reason: json.message || 'Session management migration (20261223000000) is not yet applied.',
      };
    }

    return { status: 'ERROR', error: json.message || json.error || `Session check failed (HTTP ${res.status}).` };
  } catch (err: any) {
    return { status: 'UNAVAILABLE', reason: err?.message || 'Session service unreachable.' };
  }
}

export async function validateCurrentClientSession(): Promise<{
  valid: boolean;
  revoked?: boolean;
  message?: string;
}> {
  if (!activeMemorySessionToken) {
    return { valid: true };
  }
  const accessToken = await getBearerToken();
  if (!accessToken) {
    return { valid: false, revoked: true, message: 'Authentication session expired.' };
  }

  try {
    const res = await fetch(resolveApiUrl('/api/auth-sessions'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
        'X-Whalecy-Session-Token': activeMemorySessionToken,
      },
      body: JSON.stringify({ action: 'VALIDATE' }),
    });
    if (res.status === 401) {
      const json = await res.json().catch(() => ({}));
      const msg = json.message || 'Your session was signed out because this account logged in on another device.';
      notifySessionRevoked(msg);
      return { valid: false, revoked: true, message: msg };
    }
    return { valid: true };
  } catch {
    return { valid: true };
  }
}

export async function revokeCurrentClientSession(reason: string = 'USER_SIGN_OUT'): Promise<void> {
  const tokenToRevoke = activeMemorySessionToken;
  const idToRevoke = activeMemorySessionId;
  clearActiveClientSession();
  if (!tokenToRevoke && !idToRevoke) return;

  const accessToken = await getBearerToken();
  if (!accessToken) return;

  try {
    await fetch(resolveApiUrl('/api/auth-sessions'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
        ...(tokenToRevoke ? { 'X-Whalecy-Session-Token': tokenToRevoke } : {}),
      },
      body: JSON.stringify({
        action: 'REVOKE',
        sessionId: idToRevoke || undefined,
        reason,
      }),
    });
  } catch {
    // Best-effort revocation on logout
  }
}
