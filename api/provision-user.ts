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

import crypto from 'crypto';
import {
  authenticateSupabaseRequest,
  enforcePlanResourceLimit,
  getServerSupabase,
  getPrivilegedServerSupabase,
  requireActiveSubscription,
} from '../src/lib/subscriptionServer.js';
import { toLegacyPermissions } from '../src/lib/permissions.js';
import { SELECT_COLUMNS } from '../src/lib/supabase/columns.js';
import { applyCorsHeaders } from '../src/lib/cors.js';

import { resolveAllowedAuthRedirectUrl } from '../src/lib/authPolicy.js';

async function generateUniqueUserCode(supabase: any): Promise<string> {
  for (let attempt = 0; attempt < 25; attempt++) {
    const candidate = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const { data } = await supabase
      .from('user_profiles')
      .select('id')
      .eq('user_code', candidate)
      .maybeSingle();
    if (!data) return candidate;
  }
  throw new Error('Unable to allocate a unique 6-digit user code.');
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  applyCorsHeaders(req, res, 'POST,OPTIONS');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  // 1. Authenticate Request via Supabase Bearer Token
  const authHeader = (req.headers['authorization'] || req.headers['Authorization']) as string | undefined;
  const auth = await authenticateSupabaseRequest(authHeader);

  if (!auth.authenticated) {
    return res.status(auth.statusCode || 401).json({
      error:
        auth.statusCode === 503
          ? 'Service Unavailable'
          : auth.statusCode === 403
            ? 'Forbidden'
            : 'Unauthorized',
      errorCode: auth.errorCode || 'UNAUTHENTICATED',
      message: auth.error || 'Authentication required to provision staff users.',
    });
  }

  // 2. Strict RBAC Enforcement: Only Super Admins and Org Admins may provision staff
  const allowedRoles = ['SUPER_ADMIN', 'ORG_ADMIN'];
  if (!allowedRoles.includes(auth.role || '')) {
    return res.status(403).json({
      error: 'Forbidden',
      message: `Role ${auth.role} is unauthorized to provision staff accounts. Super Admin or Organization Admin required.`,
    });
  }

  const supabase = getServerSupabase();
  const privilegedSupabase = getPrivilegedServerSupabase();

  const subGate = await requireActiveSubscription({
    organizationId: auth.organizationId!,
    supabase,
  });
  if (!subGate.allowed) {
    return res.status(subGate.statusCode).json(subGate.errorBody);
  }

  const { email, name, role, branchId, phone } = req.body || {};

  // 3. Input Validation
  if (!email || typeof email !== 'string' || !email.includes('@')) {
    return res.status(400).json({
      error: 'Validation Error',
      message: 'A valid email address is required.',
    });
  }

  if (!name || typeof name !== 'string' || name.trim().length < 2) {
    return res.status(400).json({
      error: 'Validation Error',
      message: 'Staff full name is required (minimum 2 characters).',
    });
  }

  const validRoles = ['SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER', 'CASHIER', 'STORE_OFFICER', 'PURCHASE_OFFICER'];
  if (role !== undefined && (typeof role !== 'string' || !validRoles.includes(role))) {
    return res.status(400).json({
      error: 'Validation Error',
      message: `Invalid staff role "${String(role)}". Allowed roles: ${validRoles.join(', ')}.`,
    });
  }
  const targetRole = typeof role === 'string' && validRoles.includes(role) ? role : 'CASHIER';

  // Privilege escalation guard: Only SUPER_ADMIN can provision SUPER_ADMIN
  if (targetRole === 'SUPER_ADMIN' && auth.role !== 'SUPER_ADMIN') {
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Only Super Admins can provision SUPER_ADMIN accounts.',
    });
  }

  const targetOrgId = auth.organizationId!;
  let targetBranchId = typeof branchId === 'string' && branchId.trim() ? branchId.trim() : (auth.profile?.branch_id || '');
  const cleanEmail = email.trim().toLowerCase();
  const cleanName = name.trim();
  const cleanPhone = phone ? String(phone).trim() : null;

  if (supabase) {
    try {
      // 4. Enforce Authoritative Subscription User Limit from subscription_plans
      const { count: currentUsersCount, error: countErr } = await supabase
        .from('user_profiles')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', targetOrgId)
        .eq('is_active', true);

      if (countErr) {
        return res.status(503).json({
          error: 'Service Unavailable',
          message: `Unable to verify organization staff count: ${countErr.message}`,
        });
      }

      const userLimitCheck = await enforcePlanResourceLimit({
        organizationId: targetOrgId,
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

      // 5. Verify branch belongs to targetOrgId and is active
      if (targetBranchId) {
        const { data: branchRow } = await supabase
          .from('stores')
          .select('id, is_active')
          .eq('id', targetBranchId)
          .eq('organization_id', targetOrgId)
          .maybeSingle();

        if (!branchRow || branchRow.is_active === false) {
          return res.status(400).json({
            error: 'Validation Error',
            message: `Branch does not belong to organization or is inactive.`,
          });
        }
      } else {
        const { data: defaultBranch } = await supabase
          .from('stores')
          .select('id')
          .eq('organization_id', targetOrgId)
          .eq('is_active', true)
          .order('is_headquarters', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (!defaultBranch?.id) {
          return res.status(400).json({
            error: 'Validation Error',
            message: `No active branch found for organization.`,
          });
        }
        targetBranchId = defaultBranch.id;
      }

      // 6. Check if profile already exists for this email
      const { data: existingProfile } = await supabase
        .from('user_profiles')
        .select('id, organization_id')
        .ilike('email', cleanEmail)
        .limit(1)
        .maybeSingle();

      if (existingProfile) {
        return res.status(409).json({
          error: 'Conflict',
          message: `A staff profile for ${cleanEmail} already exists.`,
        });
      }

      const generatedUserCode = await generateUniqueUserCode(supabase);
      const newProfileId = `usr_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 6)}`;
      const assignedPermissions = toLegacyPermissions(targetRole);

      // 7. Fail closed if privileged Supabase Auth client is unavailable
      if (!privilegedSupabase?.auth?.admin) {
        return res.status(503).json({
          error: 'Service Unavailable',
          message: 'Privileged Supabase Auth admin client is required for staff invitations.',
          invitationSent: false,
          invitationStatus: 'INVITATION_FAILED',
        });
      }

      let authUserId: string | null = null;
      let invitationSent = false;
      let invitationStatus = 'INVITATION_FAILED';

      const approvedRedirectUrl =
        resolveAllowedAuthRedirectUrl({
          preferredOrigin: (req.headers['origin'] as string) || (req.headers['host'] ? `https://${req.headers['host']}` : undefined),
        }) || 'https://slate-pos.vercel.app/#reset-password';

      let inviteError: any = null;
      try {
        const inviteRes = await privilegedSupabase.auth.admin.inviteUserByEmail(cleanEmail, {
          redirectTo: approvedRedirectUrl,
          data: {
            name: cleanName,
            organizationId: targetOrgId,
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
      } catch (inviteException) {
        inviteError = inviteException;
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
                organizationId: targetOrgId,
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
        } catch (linkException: any) {
          return res.status(502).json({
            error: 'Invitation Delivery Failed',
            message: `Staff invitation failed: ${linkException.message || 'Unable to communicate with Auth service'}`,
            invitationSent: false,
            invitationStatus: 'INVITATION_FAILED',
          });
        }
      }

      if (!authUserId) {
        return res.status(502).json({
          error: 'Invitation Failed',
          message: 'Failed to allocate valid Auth user identifier for staff invitation.',
          invitationSent: false,
          invitationStatus: 'INVITATION_FAILED',
        });
      }

      // 8. Insert staff profile linked to verified auth_user_id via privileged service-role client
      const { data: insertedProfile, error: insertError } = await privilegedSupabase
        .from('user_profiles')
        .insert({
          id: newProfileId,
          auth_user_id: authUserId,
          user_code: generatedUserCode,
          organization_id: targetOrgId,
          branch_id: targetBranchId,
          email: cleanEmail,
          name: cleanName,
          phone: cleanPhone,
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
        return res.status(500).json({
          error: 'Database Error',
          message: insertError.message || 'Failed to persist staff profile in Supabase.',
          invitationSent: false,
          invitationStatus: 'INVITATION_FAILED',
        });
      }

      return res.status(201).json({
        status: 'success',
        message: `Staff account successfully provisioned and invitation dispatched for ${cleanEmail}.`,
        profile: insertedProfile,
        invitationSent: true,
        invitationStatus,
      });
    } catch (err: any) {
      return res.status(500).json({
        error: 'Internal Server Error',
        message: err.message || 'Unexpected failure during staff provisioning.',
      });
    }
  }

  const isProd = process.env.NODE_ENV === 'production' || process.env.VITE_APP_ENV === 'production';
  if (!isProd && process.env.VITE_DEV_LOCAL_MODE === 'true') {
    const devCode = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    return res.status(201).json({
      status: 'success',
      message: `Staff account provisioned in local sandbox for ${cleanEmail}.`,
      profile: {
        id: `usr_${Date.now()}`,
        user_code: devCode,
        organization_id: targetOrgId,
        branch_id: targetBranchId || `br_${targetOrgId.slice(0, 8)}_01`,
        email: cleanEmail,
        name: cleanName,
        phone: cleanPhone,
        role: targetRole,
        permissions: toLegacyPermissions(targetRole),
        is_active: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      invitationSent: true,
    });
  }

  return res.status(503).json({
    error: 'Service Unavailable',
    message: 'Supabase server configuration is missing. Cannot provision staff user.',
  });
}
