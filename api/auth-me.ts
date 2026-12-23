export interface VercelRequest {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
}

export interface VercelResponse {
  status: (statusCode: number) => VercelResponse;
  json: (body: any) => VercelResponse;
  setHeader: (name: string, value: string | string[]) => VercelResponse;
  end: () => void;
}

import {
  authenticateSupabaseRequest,
  resolveOrganizationSubscription,
} from '../src/lib/subscriptionServer.js';
import { toLegacyPermissions } from '../src/lib/permissions.js';
import { applyCorsHeaders } from '../src/lib/cors.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  applyCorsHeaders(req, res, 'GET,OPTIONS');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const authHeader = (req.headers['authorization'] || req.headers['Authorization']) as string | undefined;
  const auth = await authenticateSupabaseRequest(authHeader);

  if (!auth.authenticated || !auth.profile) {
    return res.status(auth.statusCode || 401).json({
      error:
        auth.statusCode === 503
          ? 'Service Unavailable'
          : auth.statusCode === 403
            ? 'Forbidden'
            : 'Unauthorized',
      errorCode: auth.errorCode || 'UNAUTHENTICATED',
      message: auth.error || 'No active business profile associated with this account.',
    });
  }

  const subResolution = await resolveOrganizationSubscription(auth.profile.organization_id);

  return res.status(200).json({
    status: 'success',
    profile: {
      id: auth.profile.id,
      userCode: auth.profile.user_code || undefined,
      name: auth.profile.name,
      email: auth.profile.email,
      phone: auth.profile.phone || '',
      role: auth.profile.role,
      organizationId: auth.profile.organization_id,
      branchId: auth.profile.branch_id,
      isActive: auth.profile.is_active !== false,
      permissions: toLegacyPermissions(auth.profile.role),
    },
    organization: auth.organization
      ? {
          id: auth.organization.id,
          name: auth.organization.name,
          isActive: auth.organization.is_active !== false,
        }
      : undefined,
    branch: auth.branch
      ? {
          id: auth.branch.id,
          code: auth.branch.code,
          name: auth.branch.name,
          isActive: auth.branch.is_active !== false,
          maxTerminals: auth.branch.max_terminals,
        }
      : undefined,
    subscription: subResolution.subscription,
    planLimits: subResolution.planLimits,
    entitlement: subResolution.entitlement,
  });
}
