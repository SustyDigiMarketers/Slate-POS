export interface VercelRequest {
  method?: string;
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

import {
  authenticateSupabaseRequest,
  getServerSupabase,
  requireActiveSubscription,
} from '../src/lib/subscriptionServer.js';
import type { GranularPermission } from '../src/lib/permissions.js';
import {
  ACCOUNTING_ACTION_PERMISSION_MAP,
  executeAccountingGet,
  executeAccountingPost,
  isSchemaMissingError,
  mapPgErrorResponse,
} from '../src/lib/accountingServer.js';
import { applyCorsHeaders } from '../src/lib/cors.js';

// Authoritative action permission registry (also checked in POST handler; supports AUDIT_LOG)
export const ACTION_PERMISSION_MAP: Record<string, GranularPermission> = {
  POST_JOURNAL: ACCOUNTING_ACTION_PERMISSION_MAP.POST_JOURNAL,
  REVERSE_JOURNAL: ACCOUNTING_ACTION_PERMISSION_MAP.REVERSE_JOURNAL,
  CREATE_JOURNAL: ACCOUNTING_ACTION_PERMISSION_MAP.CREATE_JOURNAL,
  UPSERT_COA: ACCOUNTING_ACTION_PERMISSION_MAP.UPSERT_COA,
  DELETE_COA: ACCOUNTING_ACTION_PERMISSION_MAP.DELETE_COA,
  TOGGLE_PERIOD_LOCK: ACCOUNTING_ACTION_PERMISSION_MAP.TOGGLE_PERIOD_LOCK,
  UPSERT_BUDGET: ACCOUNTING_ACTION_PERMISSION_MAP.UPSERT_BUDGET,
  REVISE_BUDGET: ACCOUNTING_ACTION_PERMISSION_MAP.REVISE_BUDGET,
  APPROVE_BUDGET: ACCOUNTING_ACTION_PERMISSION_MAP.APPROVE_BUDGET,
  SAVE_RECONCILIATION: ACCOUNTING_ACTION_PERMISSION_MAP.SAVE_RECONCILIATION,
  RECORD_BULK_BATCH: ACCOUNTING_ACTION_PERMISSION_MAP.RECORD_BULK_BATCH,
  CREATE_DEBIT_NOTE: ACCOUNTING_ACTION_PERMISSION_MAP.CREATE_DEBIT_NOTE,
  APPROVE_DEBIT_NOTE: ACCOUNTING_ACTION_PERMISSION_MAP.APPROVE_DEBIT_NOTE,
  CANCEL_DEBIT_NOTE: ACCOUNTING_ACTION_PERMISSION_MAP.CANCEL_DEBIT_NOTE,
  AUDIT_LOG: 'AUDIT_VIEW',
};

export { isSchemaMissingError, mapPgErrorResponse };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  applyCorsHeaders(req, res, 'GET,POST,OPTIONS');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const authHeader = (req.headers['authorization'] || req.headers['Authorization']) as string | undefined;
  const auth = await authenticateSupabaseRequest(authHeader);
  if (!auth.authenticated || !auth.organizationId || !auth.role) {
    return res.status(auth.statusCode || 401).json({
      error: auth.statusCode === 503 ? 'Service Unavailable' : auth.statusCode === 403 ? 'Forbidden' : 'Unauthorized',
      message: auth.error || 'Authentication required for accounting APIs.',
    });
  }

  const supabase = getServerSupabase();
  const subGate = await requireActiveSubscription({
    organizationId: auth.organizationId,
    supabase,
  });
  if (!subGate.allowed) {
    return res.status(subGate.statusCode).json(subGate.errorBody);
  }

  const actor = {
    organizationId: auth.organizationId,
    role: auth.role,
    actorId: auth.profile?.id || auth.user?.id || 'system',
    actorName: auth.profile?.name || auth.user?.email || 'Accountant',
    actorBranchId: auth.profile?.branch_id || null,
  };

  if (req.method === 'GET') {
    const resourceRaw = req.query?.resource;
    const resource = (Array.isArray(resourceRaw) ? resourceRaw[0] : resourceRaw) || 'snapshot';
    const result = await executeAccountingGet({ supabase, actor, resource });
    return res.status(result.status).json(result.body);
  }

  if (req.method === 'POST') {
    const result = await executeAccountingPost({ supabase, actor, body: req.body });
    return res.status(result.status).json(result.body);
  }

  return res.status(405).json({ error: 'Method Not Allowed' });
}
