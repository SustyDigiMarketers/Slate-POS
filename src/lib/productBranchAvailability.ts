/**
 * SLATE POS — Product & Service Branch Availability Normalization & Validation
 *
 * Database contract (`public.products.branch_availability`):
 * - Column type is `JSONB NOT NULL DEFAULT '[]'::jsonb`.
 * - Never send explicit `NULL` in INSERT / UPDATE / UPSERT payloads.
 * - `[]` (empty array) represents availability across all branches of the organization.
 * - Non-empty `string[]` restricts POS visibility to the specified branch IDs.
 */

import { canSwitchOrgBranches } from './permissions.js';
import type { UserProfile } from '../types/index.js';

/**
 * Normalizes any raw branch availability value into a deduplicated array of trimmed non-empty branch IDs.
 * Never returns null.
 */
export function sanitizeBranchAvailability(input: unknown): string[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of input) {
    if (typeof raw !== 'string' && typeof raw !== 'number') continue;
    const trimmed = String(raw).trim();
    if (!trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed === 'ALL') continue;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return result;
}

/**
 * Resolves `branch_availability` for PostgreSQL write payloads:
 * - On CREATE (`isUpdate = false`): returns non-empty array if branches were selected,
 *   or `undefined` so the column can be omitted and PostgreSQL applies `DEFAULT '[]'::jsonb`.
 * - On UPDATE (`isUpdate = true`): if field was explicitly provided (`input !== undefined`),
 *   returns sanitized `string[]` (including `[]` to clear branch restrictions without writing NULL).
 */
export function resolveBranchAvailabilityForWrite(
  input: unknown,
  options?: { isUpdate?: boolean }
): string[] | undefined {
  if (options?.isUpdate) {
    if (input === undefined) return undefined;
    return sanitizeBranchAvailability(input);
  }
  const sanitized = sanitizeBranchAvailability(input);
  return sanitized.length > 0 ? sanitized : undefined;
}

/**
 * Validates that selected branch IDs belong to the active organization's branches
 * and respect role-based branch assignment rules.
 */
export function validateBranchAvailabilityForActor(params: {
  branchAvailability: unknown;
  organizationId: string;
  orgBranches: Array<{ id: string; organizationId?: string; isActive?: boolean }>;
  actor?: Pick<UserProfile, 'role' | 'branchId'> | null;
}): { valid: true; normalized: string[] } | { valid: false; error: string } {
  const normalized = sanitizeBranchAvailability(params.branchAvailability);
  if (normalized.length === 0) {
    return { valid: true, normalized: [] };
  }

  const scopedBranches = params.orgBranches.filter(
    (b) => (!b.organizationId || b.organizationId === params.organizationId) && b.isActive !== false
  );

  if (scopedBranches.length > 0) {
    const validBranchSet = new Set(scopedBranches.map((b) => b.id));
    const foreignIds = normalized.filter((id) => !validBranchSet.has(id));
    if (foreignIds.length > 0) {
      return {
        valid: false,
        error: `Invalid branch availability: branch ID(s) (${foreignIds.join(', ')}) do not belong to your organization.`,
      };
    }
  }

  if (params.actor && !canSwitchOrgBranches(params.actor.role)) {
    const assignedBranchId = String(params.actor.branchId || '').trim();
    if (assignedBranchId && normalized.some((id) => id !== assignedBranchId)) {
      return {
        valid: false,
        error: 'Branch restriction denied: your role can only assign items to your assigned branch.',
      };
    }
  }

  return { valid: true, normalized };
}
