import { applyCorsHeaders } from '../src/lib/cors.js';
import {
  authenticateSupabaseRequest,
  getPrivilegedServerSupabase,
  getUserScopedServerSupabase,
} from '../src/lib/subscriptionServer.js';
import { executeAuthSessionsAction } from '../src/lib/sessionServer.js';

export interface VercelRequest {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: any;
  query?: Record<string, string | string[] | undefined>;
}

export interface VercelResponse {
  status: (statusCode: number) => VercelResponse;
  json: (body: any) => VercelResponse;
  setHeader: (name: string, value: string | string[]) => VercelResponse;
  end: () => void;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  applyCorsHeaders(req, res, 'GET,POST,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const authHeader = (req.headers['authorization'] || req.headers['Authorization']) as string | undefined;
  const sessionToken = (req.headers['x-whalecy-session-token'] || req.headers['X-Whalecy-Session-Token']) as string | undefined;
  const auth = await authenticateSupabaseRequest(authHeader, undefined, { skipSessionCheck: req.method === 'POST' && String(req.body?.action || '').toUpperCase() === 'REGISTER' });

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

  const userAgent = (req.headers['user-agent'] || req.headers['User-Agent']) as string | undefined;
  const xff = (req.headers['x-forwarded-for'] || req.headers['X-Forwarded-For']) as string | undefined;
  const ipAddress = xff ? xff.split(',')[0].trim() : undefined;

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
}
