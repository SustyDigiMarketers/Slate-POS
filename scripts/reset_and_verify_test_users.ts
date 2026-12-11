/**
 * SLATE POS — Server-Side Scoped Test User Reset & Fresh Onboarding Verification CLI
 *
 * Strictly scoped to:
 *   - org_slate_billing_01
 *   - org_slate_crm_01
 *
 * Strictly excluded:
 *   - org_apex_01 (production organization) and all production users
 *   - organizations, stores (branches), business_subscriptions, subscription_plans
 *   - sales, sale_items, payments, refunds, stock_movements, journal_entries, audit_logs
 *
 * Security:
 *   - Uses SUPABASE_SERVICE_ROLE_KEY strictly on the server/CLI via getPrivilegedServerSupabase().
 *   - Never touches auth.users via raw SQL; uses Supabase Auth Admin API only.
 *   - Requires explicit `--confirm-reset` (or `CONFIRM_TEST_USER_RESET=YES`) after audit before destructive reset.
 *   - Uses invite/recovery link onboarding flows and ALWAYS cleans up temporary ORG_ADMIN accounts in try/finally.
 *   - Never prints passwords, OTP tokens, action_link URLs, or JWTs.
 *   - Fails closed (exit code 2) when required live Supabase credentials are not configured.
 *
 * Usage:
 *   npx tsx scripts/reset_and_verify_test_users.ts --audit
 *   npx tsx scripts/reset_and_verify_test_users.ts --reset --confirm-reset
 *   npx tsx scripts/reset_and_verify_test_users.ts --provision
 *   npx tsx scripts/reset_and_verify_test_users.ts --verify
 *   npx tsx scripts/reset_and_verify_test_users.ts --all --confirm-reset
 */

import crypto from 'crypto';
import dotenv from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getPrivilegedServerSupabase } from '../src/lib/subscriptionServer';
import provisionUserHandler from '../api/provision-user';

dotenv.config();

export const TARGET_TEST_ORGS = ['org_slate_billing_01', 'org_slate_crm_01'] as const;
export const PROTECTED_PROD_ORG = 'org_apex_01' as const;

export interface OnboardingTestUserSpec {
  organizationId: (typeof TARGET_TEST_ORGS)[number];
  orgLabel: string;
  name: string;
  role: 'MANAGER' | 'STORE_OFFICER' | 'CASHIER';
  email: string;
  phone: string;
}

export const FRESH_ONBOARDING_TEST_USERS: readonly OnboardingTestUserSpec[] = [
  // Slate CRM (org_slate_crm_01)
  {
    organizationId: 'org_slate_crm_01',
    orgLabel: 'Slate CRM',
    name: 'Roopavathi',
    role: 'MANAGER',
    email: process.env.SLATE_CRM_MANAGER_EMAIL || 'roopavathi@slatecrm.com',
    phone: '+91 98401 21001',
  },
  {
    organizationId: 'org_slate_crm_01',
    orgLabel: 'Slate CRM',
    name: 'Santy',
    role: 'STORE_OFFICER',
    email: process.env.SLATE_CRM_STORE_EMAIL || 'santy@slatecrm.com',
    phone: '+91 98401 21002',
  },
  {
    organizationId: 'org_slate_crm_01',
    orgLabel: 'Slate CRM',
    name: 'Master',
    role: 'CASHIER',
    email: process.env.SLATE_CRM_CASHIER_EMAIL || 'master@slatecrm.com',
    phone: '+91 98401 21003',
  },
  // Slate Billing (org_slate_billing_01)
  {
    organizationId: 'org_slate_billing_01',
    orgLabel: 'Slate Billing',
    name: 'Santhosh',
    role: 'MANAGER',
    email: process.env.SLATE_BILLING_MANAGER_EMAIL || 'santhosh@slatebilling.com',
    phone: '+91 98402 22001',
  },
  {
    organizationId: 'org_slate_billing_01',
    orgLabel: 'Slate Billing',
    name: 'Mrxd',
    role: 'STORE_OFFICER',
    email: process.env.SLATE_BILLING_STORE_EMAIL || 'mrxd@slatebilling.com',
    phone: '+91 98402 22002',
  },
  {
    organizationId: 'org_slate_billing_01',
    orgLabel: 'Slate Billing',
    name: 'Sherin',
    role: 'CASHIER',
    email: process.env.SLATE_BILLING_CASHIER_EMAIL || 'sherin@slatebilling.com',
    phone: '+91 98402 22003',
  },
];

export interface ProfileAuditEntry {
  profileId: string;
  userCode: string | null;
  organizationId: string;
  branchId: string;
  name: string;
  email: string;
  role: string;
  isActive: boolean;
  authUserId: string | null;
  hasHistoricalReferences: boolean;
  sharedWithNonTestOrgs: string[];
  profileDisposition: 'RETAIN_SHARED_AUTH_LINK' | 'DEACTIVATE_AND_UNLINK_PROFILE' | 'DELETE_PROFILE';
  authDisposition: 'NO_AUTH_ACCOUNT' | 'RETAIN_SHARED_AUTH_ACCOUNT' | 'DELETE_AUTH_ACCOUNT_VIA_ADMIN_API';
}

export interface SubscriptionSnapshot {
  organizationId: string;
  planId: string;
  status: string;
  billingInterval: string;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
}

export interface AuditReport {
  timestamp: string;
  eligibleOrgs: readonly string[];
  protectedProdOrg: string;
  apexBaseline: { totalProfiles: number; activeProfiles: number };
  orgCount: number;
  storeCount: number;
  salesCount: number;
  subscriptions: SubscriptionSnapshot[];
  testProfiles: ProfileAuditEntry[];
  unlinkedTestAuthUsers: Array<{ id: string; email: string }>;
}

export interface TemporaryAdminRecord {
  organizationId: (typeof TARGET_TEST_ORGS)[number];
  profileId: string;
  authUserId: string;
  email: string;
}

export function hasExplicitResetConfirmation(
  args: Set<string>,
  env: Record<string, string | undefined> = process.env
): boolean {
  return args.has('--confirm-reset') || env.CONFIRM_TEST_USER_RESET === 'YES';
}

function getCleanSupabaseUrl(): string {
  return (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '')
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/auth\/v1\/?$/i, '')
    .replace(/\/+$/, '');
}

function getAnonClient(): SupabaseClient {
  const anonKey =
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    '';
  return createClient(getCleanSupabaseUrl(), anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function assertSafeTargetOrg(orgId: string): asserts orgId is (typeof TARGET_TEST_ORGS)[number] {
  if (orgId === PROTECTED_PROD_ORG) {
    throw new Error(`SECURITY GUARD: Refusing operation on protected production org ${PROTECTED_PROD_ORG}.`);
  }
  if (!(TARGET_TEST_ORGS as readonly string[]).includes(orgId)) {
    throw new Error(`SECURITY GUARD: Organization "${orgId}" is outside eligible test scope.`);
  }
}

async function listAllAuthUsers(admin: SupabaseClient): Promise<Array<{ id: string; email?: string | null }>> {
  const users: Array<{ id: string; email?: string | null }> = [];
  let page = 1;
  const perPage = 200;

  while (true) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) {
      throw new Error(`Failed to list Supabase Auth users: ${error.message}`);
    }
    const batch = data?.users || [];
    users.push(...batch.map((u) => ({ id: u.id, email: u.email })));
    if (batch.length < perPage) break;
    page += 1;
  }

  return users;
}

async function checkProfileHistoricalReferences(
  admin: SupabaseClient,
  profile: { id: string; name: string; email: string }
): Promise<boolean> {
  const checks: Array<{ table: string; column: string; values: string[] }> = [
    { table: 'sales', column: 'cashier_id', values: [profile.id] },
    { table: 'audit_logs', column: 'user_id', values: [profile.id] },
    { table: 'stock_movements', column: 'performed_by', values: [profile.id, profile.name, profile.email] },
    { table: 'refunds', column: 'approved_by', values: [profile.id, profile.name, profile.email] },
    { table: 'time_logs', column: 'user_id', values: [profile.id] },
    { table: 'bank_transactions', column: 'initiated_by', values: [profile.id] },
    { table: 'credit_notes', column: 'created_by', values: [profile.id] },
    { table: 'credit_notes', column: 'approved_by', values: [profile.id] },
    { table: 'customer_receipts', column: 'created_by', values: [profile.id] },
    { table: 'purchase_orders', column: 'created_by', values: [profile.id] },
    { table: 'goods_receipts', column: 'received_by', values: [profile.id] },
    { table: 'supplier_payments', column: 'created_by', values: [profile.id] },
    { table: 'debit_notes', column: 'created_by', values: [profile.id] },
    { table: 'debit_notes', column: 'approved_by', values: [profile.id] },
    { table: 'journal_entries', column: 'created_by', values: [profile.id] },
    { table: 'journal_entries', column: 'approved_by', values: [profile.id] },
    { table: 'financial_audit_logs', column: 'user_id', values: [profile.id] },
    { table: 'bulk_import_batches', column: 'created_by', values: [profile.id] },
  ];

  for (const chk of checks) {
    const cleanValues = chk.values.filter((v) => typeof v === 'string' && v.trim().length > 0);
    if (cleanValues.length === 0) continue;
    const { count, error } = await admin
      .from(chk.table)
      .select('*', { count: 'exact', head: true })
      .in(chk.column, cleanValues);

    if (error) {
      const msg = String(error.message || '').toLowerCase();
      if (msg.includes('could not find the table') || msg.includes('does not exist') || error.code === '42P01') {
        continue;
      }
      throw new Error(`Dependency check failed on ${chk.table}.${chk.column}: ${error.message}`);
    }
    if ((count || 0) > 0) {
      return true;
    }
  }

  return false;
}

export async function runAudit(admin: SupabaseClient): Promise<AuditReport> {
  const [
    { data: testProfilesRaw, error: testErr },
    { data: nonTestProfilesRaw, error: nonTestErr },
    { data: subsRaw, error: subErr },
    { count: orgCount },
    { count: storeCount },
    { count: salesCount },
    authUsers,
  ] = await Promise.all([
    admin
      .from('user_profiles')
      .select('id, user_code, organization_id, branch_id, name, email, role, is_active, auth_user_id')
      .in('organization_id', [...TARGET_TEST_ORGS])
      .order('organization_id')
      .order('role'),
    admin
      .from('user_profiles')
      .select('id, organization_id, auth_user_id, email, is_active')
      .not('organization_id', 'in', `(${TARGET_TEST_ORGS.join(',')})`),
    admin
      .from('business_subscriptions')
      .select('organization_id, plan_id, status, billing_interval, current_period_start, current_period_end')
      .in('organization_id', [...TARGET_TEST_ORGS, PROTECTED_PROD_ORG]),
    admin.from('organizations').select('id', { count: 'exact', head: true }),
    admin.from('stores').select('id', { count: 'exact', head: true }),
    admin.from('sales').select('id', { count: 'exact', head: true }),
    listAllAuthUsers(admin),
  ]);

  if (testErr) throw new Error(`Audit failed reading test user_profiles: ${testErr.message}`);
  if (nonTestErr) throw new Error(`Audit failed reading non-test user_profiles: ${nonTestErr.message}`);
  if (subErr) throw new Error(`Audit failed reading business_subscriptions: ${subErr.message}`);

  const apexProfiles = (nonTestProfilesRaw || []).filter((p) => p.organization_id === PROTECTED_PROD_ORG);
  const nonTestAuthToOrgs = new Map<string, Set<string>>();
  const nonTestEmails = new Set<string>();

  for (const row of nonTestProfilesRaw || []) {
    if (row.auth_user_id) {
      const set = nonTestAuthToOrgs.get(row.auth_user_id) || new Set<string>();
      set.add(row.organization_id);
      nonTestAuthToOrgs.set(row.auth_user_id, set);
    }
    if (row.email) {
      nonTestEmails.add(String(row.email).trim().toLowerCase());
    }
  }

  const testAuthIds = new Set<string>();
  const testEmails = new Set<string>(
    FRESH_ONBOARDING_TEST_USERS.map((u) => u.email.trim().toLowerCase())
  );

  const testProfiles: ProfileAuditEntry[] = [];
  for (const row of testProfilesRaw || []) {
    if (row.auth_user_id) testAuthIds.add(row.auth_user_id);
    if (row.email) testEmails.add(String(row.email).trim().toLowerCase());

    const sharedOrgs = row.auth_user_id
      ? Array.from(nonTestAuthToOrgs.get(row.auth_user_id) || [])
      : [];
    const hasHistoricalReferences = await checkProfileHistoricalReferences(admin, {
      id: row.id,
      name: row.name,
      email: row.email,
    });

    const profileDisposition: ProfileAuditEntry['profileDisposition'] =
      sharedOrgs.length > 0
        ? 'RETAIN_SHARED_AUTH_LINK'
        : hasHistoricalReferences
        ? 'DEACTIVATE_AND_UNLINK_PROFILE'
        : 'DELETE_PROFILE';

    const authDisposition: ProfileAuditEntry['authDisposition'] = !row.auth_user_id
      ? 'NO_AUTH_ACCOUNT'
      : sharedOrgs.length > 0
      ? 'RETAIN_SHARED_AUTH_ACCOUNT'
      : 'DELETE_AUTH_ACCOUNT_VIA_ADMIN_API';

    testProfiles.push({
      profileId: row.id,
      userCode: row.user_code || null,
      organizationId: row.organization_id,
      branchId: row.branch_id,
      name: row.name,
      email: row.email,
      role: row.role,
      isActive: row.is_active !== false,
      authUserId: row.auth_user_id || null,
      hasHistoricalReferences,
      sharedWithNonTestOrgs: sharedOrgs,
      profileDisposition,
      authDisposition,
    });
  }

  const unlinkedTestAuthUsers: Array<{ id: string; email: string }> = [];
  for (const au of authUsers) {
    const email = (au.email || '').trim().toLowerCase();
    const matchesTestEmail =
      testEmails.has(email) || email.endsWith('@slatecrm.com') || email.endsWith('@slatebilling.com');
    const alreadyInTestProfiles = testAuthIds.has(au.id);
    const belongsToNonTestOrg = nonTestAuthToOrgs.has(au.id) || nonTestEmails.has(email);

    if (!alreadyInTestProfiles && matchesTestEmail && !belongsToNonTestOrg) {
      unlinkedTestAuthUsers.push({ id: au.id, email });
    }
  }

  return {
    timestamp: new Date().toISOString(),
    eligibleOrgs: TARGET_TEST_ORGS,
    protectedProdOrg: PROTECTED_PROD_ORG,
    apexBaseline: {
      totalProfiles: apexProfiles.length,
      activeProfiles: apexProfiles.filter((p) => p.is_active !== false).length,
    },
    orgCount: orgCount || 0,
    storeCount: storeCount || 0,
    salesCount: salesCount || 0,
    subscriptions: (subsRaw || []).map((s) => ({
      organizationId: s.organization_id,
      planId: s.plan_id,
      status: s.status,
      billingInterval: s.billing_interval,
      currentPeriodStart: s.current_period_start || null,
      currentPeriodEnd: s.current_period_end || null,
    })),
    testProfiles,
    unlinkedTestAuthUsers,
  };
}

export async function runSafeReset(
  admin: SupabaseClient,
  options?: { confirmed?: boolean }
): Promise<{
  auditBefore: AuditReport;
  deletedAuthUsers: string[];
  deletedProfiles: string[];
  deactivatedProfiles: string[];
  skippedShared: string[];
}> {
  if (!options?.confirmed) {
    throw new Error(
      'CONFIRMATION REQUIRED: Refusing destructive test-user reset without explicit --confirm-reset (or CONFIRM_TEST_USER_RESET=YES). Run --audit first.'
    );
  }

  const auditBefore = await runAudit(admin);
  const deletedAuthUsers: string[] = [];
  const deletedProfiles: string[] = [];
  const deactivatedProfiles: string[] = [];
  const skippedShared: string[] = [];

  const authIdsToDelete = new Set<string>();
  for (const entry of auditBefore.testProfiles) {
    assertSafeTargetOrg(entry.organizationId);
    if (entry.sharedWithNonTestOrgs.length > 0) {
      skippedShared.push(entry.profileId);
      continue;
    }
    if (entry.authDisposition === 'DELETE_AUTH_ACCOUNT_VIA_ADMIN_API' && entry.authUserId) {
      authIdsToDelete.add(entry.authUserId);
    }
  }
  for (const extra of auditBefore.unlinkedTestAuthUsers) {
    authIdsToDelete.add(extra.id);
  }

  // 1. Delete scoped test auth users via Supabase Auth Admin API
  for (const uid of authIdsToDelete) {
    const { error } = await admin.auth.admin.deleteUser(uid);
    if (error) {
      throw new Error(`Auth Admin deletion failed for ${uid}: ${error.message}`);
    }
    deletedAuthUsers.push(uid);
  }

  // 2. Soft-deactivate history-referenced profiles or delete unreferenced profiles
  for (const entry of auditBefore.testProfiles) {
    assertSafeTargetOrg(entry.organizationId);
    if (entry.profileDisposition === 'RETAIN_SHARED_AUTH_LINK') {
      continue;
    }

    if (entry.profileDisposition === 'DEACTIVATE_AND_UNLINK_PROFILE') {
      const archivedEmail = entry.email.startsWith('archived__')
        ? entry.email
        : `archived__${entry.profileId}__${entry.email}`.slice(0, 255);

      const { error } = await admin
        .from('user_profiles')
        .update({
          is_active: false,
          auth_user_id: null,
          email: archivedEmail,
          updated_at: new Date().toISOString(),
        })
        .eq('id', entry.profileId)
        .in('organization_id', [...TARGET_TEST_ORGS])
        .neq('organization_id', PROTECTED_PROD_ORG);

      if (error) {
        throw new Error(`Soft-deactivation failed for ${entry.profileId}: ${error.message}`);
      }
      deactivatedProfiles.push(entry.profileId);
    } else {
      await admin
        .from('user_preferences')
        .delete()
        .in('organization_id', [...TARGET_TEST_ORGS])
        .eq('user_id', entry.profileId);

      const { error } = await admin
        .from('user_profiles')
        .delete()
        .eq('id', entry.profileId)
        .in('organization_id', [...TARGET_TEST_ORGS])
        .neq('organization_id', PROTECTED_PROD_ORG);

      if (error) {
        throw new Error(`Profile delete failed for ${entry.profileId}: ${error.message}`);
      }
      deletedProfiles.push(entry.profileId);
    }
  }

  // 3. Post-cleanup invariant verification
  const auditAfter = await runAudit(admin);
  if (
    auditAfter.apexBaseline.totalProfiles !== auditBefore.apexBaseline.totalProfiles ||
    auditAfter.apexBaseline.activeProfiles !== auditBefore.apexBaseline.activeProfiles
  ) {
    throw new Error('CRITICAL: org_apex_01 profile counts mutated during cleanup!');
  }
  if (
    auditAfter.orgCount !== auditBefore.orgCount ||
    auditAfter.storeCount !== auditBefore.storeCount ||
    auditAfter.salesCount !== auditBefore.salesCount
  ) {
    throw new Error('CRITICAL: organizations/stores/sales counts mutated during cleanup!');
  }

  for (const beforeSub of auditBefore.subscriptions) {
    const afterSub = auditAfter.subscriptions.find((s) => s.organizationId === beforeSub.organizationId);
    if (
      !afterSub ||
      afterSub.planId !== beforeSub.planId ||
      afterSub.status !== beforeSub.status ||
      afterSub.currentPeriodStart !== beforeSub.currentPeriodStart ||
      afterSub.currentPeriodEnd !== beforeSub.currentPeriodEnd
    ) {
      throw new Error(`CRITICAL: Subscription mismatch detected for ${beforeSub.organizationId}!`);
    }
  }

  return {
    auditBefore,
    deletedAuthUsers,
    deletedProfiles,
    deactivatedProfiles,
    skippedShared,
  };
}

async function invokeProvisionEndpoint(params: {
  bearerToken: string;
  body: Record<string, any>;
}): Promise<{ statusCode: number; body: any }> {
  let statusCode = 200;
  let responseBody: any = null;
  const res: any = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: any) {
      responseBody = payload;
      return res;
    },
    send(payload: any) {
      responseBody = payload;
      return res;
    },
    setHeader() {
      return res;
    },
    end() {
      return undefined;
    },
  };
  await provisionUserHandler(
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${params.bearerToken}`,
        'content-type': 'application/json',
      },
      body: params.body,
    },
    res
  );
  return { statusCode, body: responseBody };
}

/**
 * Completes invite/recovery-based Supabase onboarding strictly server-side using generateLink + verifyOtp.
 * Never logs or exposes hashed_token, action_link, passwords, or JWTs.
 */
async function onboardViaInviteAndPasswordSetup(params: {
  admin: SupabaseClient;
  anon: SupabaseClient;
  email: string;
  password: string;
  fullName: string;
}): Promise<{ authUserId: string; accessToken: string }> {
  const { data: linkData, error: linkErr } = await params.admin.auth.admin.generateLink({
    type: 'invite',
    email: params.email,
    options: { data: { name: params.fullName } },
  });

  if (linkErr || !linkData?.user?.id || !linkData?.properties?.hashed_token) {
    throw new Error(
      `Supabase Auth invite link generation failed for ${params.email}: ${linkErr?.message || 'Missing invite token'}`
    );
  }

  const authUserId = linkData.user.id;
  const { data: otpData, error: otpErr } = await params.anon.auth.verifyOtp({
    token_hash: linkData.properties.hashed_token,
    type: 'invite',
  });

  if (otpErr || !otpData?.session?.access_token) {
    throw new Error(`Invite verification failed for ${params.email}: ${otpErr?.message || 'No session'}`);
  }

  const { error: pwdErr } = await params.admin.auth.admin.updateUserById(authUserId, {
    password: params.password,
    email_confirm: true,
  });
  if (pwdErr) {
    throw new Error(`Password setup failed for ${params.email}: ${pwdErr.message}`);
  }

  // Verify the standard signInWithPassword login flow succeeds cleanly
  const { data: signInData, error: signInErr } = await params.anon.auth.signInWithPassword({
    email: params.email,
    password: params.password,
  });
  if (signInErr || !signInData?.session?.access_token) {
    throw new Error(
      `Supported signInWithPassword verification failed for ${params.email}: ${signInErr?.message || 'No session'}`
    );
  }

  return { authUserId, accessToken: signInData.session.access_token };
}

export async function cleanupTemporaryAdmins(
  admin: SupabaseClient,
  tempAdmins: TemporaryAdminRecord[]
): Promise<number> {
  let cleaned = 0;
  const errors: string[] = [];

  for (const temp of tempAdmins) {
    assertSafeTargetOrg(temp.organizationId);
    try {
      const { error: profErr } = await admin
        .from('user_profiles')
        .delete()
        .eq('id', temp.profileId)
        .eq('organization_id', temp.organizationId)
        .neq('organization_id', PROTECTED_PROD_ORG);

      if (profErr) {
        errors.push(`Failed deleting temporary admin profile ${temp.profileId}: ${profErr.message}`);
      }
    } catch (err: any) {
      errors.push(`Exception deleting temporary admin profile ${temp.profileId}: ${err?.message || err}`);
    }

    try {
      const { error: authErr } = await admin.auth.admin.deleteUser(temp.authUserId);
      if (authErr) {
        errors.push(`Failed deleting temporary admin Auth UID ${temp.authUserId}: ${authErr.message}`);
      } else {
        cleaned += 1;
      }
    } catch (err: any) {
      errors.push(`Exception deleting temporary admin Auth UID ${temp.authUserId}: ${err?.message || err}`);
    }
  }

  if (errors.length > 0) {
    throw new Error(`Temporary admin cleanup encountered errors: ${errors.join(' | ')}`);
  }

  return cleaned;
}

export async function runLiveOnboardingProvisioningAndVerification(
  admin: SupabaseClient,
  options?: { provision?: boolean; verify?: boolean }
): Promise<{
  provisionedUsers: Array<{
    organizationId: string;
    name: string;
    role: string;
    email: string;
    userCode: string;
  }>;
  verifiedUsers: Array<{
    organizationId: string;
    name: string;
    role: string;
    email: string;
    loginVerified: boolean;
    rlsIsolated: boolean;
  }>;
  tempAdminsCleanedCount: number;
  subscriptionsVerified: SubscriptionSnapshot[];
}> {
  const doProvision = options?.provision !== false;
  const doVerify = options?.verify !== false;

  const anonKey =
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!anonKey || anonKey.includes('placeholder')) {
    throw new Error('VITE_SUPABASE_ANON_KEY or SUPABASE_ANON_KEY is required for live signup & RLS verification.');
  }
  const anon = getAnonClient();
  const baseUrl = getCleanSupabaseUrl();

  // Verify Phase 4 subscription baseline before onboarding
  const { data: subsBefore } = await admin
    .from('business_subscriptions')
    .select('organization_id, plan_id, status, billing_interval, current_period_start, current_period_end')
    .in('organization_id', [...TARGET_TEST_ORGS]);

  for (const orgId of TARGET_TEST_ORGS) {
    const sub = (subsBefore || []).find((s) => s.organization_id === orgId);
    if (!sub || sub.plan_id !== 'plan_enterprise_monthly' || sub.status !== 'ACTIVE') {
      throw new Error(
        `Pre-onboarding check failed: ${orgId} does not have ACTIVE plan_enterprise_monthly subscription.`
      );
    }
  }

  const tempAdmins: TemporaryAdminRecord[] = [];
  const provisionedUsers: Array<{
    organizationId: string;
    name: string;
    role: string;
    email: string;
    userCode: string;
  }> = [];
  const verifiedUsers: Array<{
    organizationId: string;
    name: string;
    role: string;
    email: string;
    loginVerified: boolean;
    rlsIsolated: boolean;
  }> = [];
  let tempAdminsCleanedCount = 0;

  try {
    const orgAdminTokens: Record<string, string> = {};
    const staffTokens = new Map<string, string>();
    const staffPasswords = new Map<string, string>();

    if (doProvision) {
      // Provision temporary ephemeral ORG_ADMIN accounts solely to invoke /api/provision-user;
      // guaranteed cleanup runs in the finally block below.
      const runNonce = crypto.randomBytes(4).toString('hex');
      for (const orgId of TARGET_TEST_ORGS) {
        assertSafeTargetOrg(orgId);
        const tempEmail = `temp-provision-${orgId}-${runNonce}@slate-test.local`;
        const tempPassword = `SlateTemp!${crypto.randomBytes(12).toString('hex')}`;

        const { data: branch } = await admin
          .from('stores')
          .select('id')
          .eq('organization_id', orgId)
          .eq('is_active', true)
          .order('is_headquarters', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (!branch?.id) {
          throw new Error(`No active branch found for ${orgId}.`);
        }

        const { authUserId, accessToken } = await onboardViaInviteAndPasswordSetup({
          admin,
          anon,
          email: tempEmail,
          password: tempPassword,
          fullName: `Temporary Provisioning Admin (${orgId})`,
        });

        const tempProfileId = `usr_temp_admin_${orgId}_${runNonce}`;
        const userCode = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
        const { error: adminInsertErr } = await admin.from('user_profiles').insert({
          id: tempProfileId,
          auth_user_id: authUserId,
          user_code: userCode,
          organization_id: orgId,
          branch_id: branch.id,
          email: tempEmail,
          name: `Temporary Provisioning Admin (${orgId})`,
          role: 'ORG_ADMIN',
          is_active: true,
        });

        tempAdmins.push({
          organizationId: orgId,
          profileId: tempProfileId,
          authUserId,
          email: tempEmail,
        });

        if (adminInsertErr) {
          throw new Error(`Failed creating temporary Org Admin for ${orgId}: ${adminInsertErr.message}`);
        }
        orgAdminTokens[orgId] = accessToken;
      }

      // Verify ORG_ADMIN cannot escalate to SUPER_ADMIN via /api/provision-user
      const escalationAttempt = await invokeProvisionEndpoint({
        bearerToken: orgAdminTokens['org_slate_crm_01'],
        body: {
          name: 'Blocked Escalation',
          email: 'escalation@slatecrm.com',
          role: 'SUPER_ADMIN',
        },
      });
      if (escalationAttempt.statusCode !== 403) {
        throw new Error(`Expected 403 for ORG_ADMIN -> SUPER_ADMIN provisioning, got ${escalationAttempt.statusCode}`);
      }

      const seenCodes = new Set<string>();

      for (const spec of FRESH_ONBOARDING_TEST_USERS) {
        assertSafeTargetOrg(spec.organizationId);
        const adminToken = orgAdminTokens[spec.organizationId];
        const provRes = await invokeProvisionEndpoint({
          bearerToken: adminToken,
          body: {
            name: spec.name,
            email: spec.email,
            role: spec.role,
            phone: spec.phone,
          },
        });
        if (provRes.statusCode !== 201 || !provRes.body?.profile) {
          throw new Error(
            `Provisioning failed for ${spec.name} (${spec.email}): HTTP ${provRes.statusCode}`
          );
        }

        const userCode = String(provRes.body.profile.user_code || '');
        if (!/^\d{6}$/.test(userCode)) {
          throw new Error(`Invalid user_code returned for ${spec.email} (must be exact 6 digits)`);
        }
        if (seenCodes.has(userCode)) {
          throw new Error(`Duplicate user_code detected for ${spec.email}`);
        }
        seenCodes.add(userCode);

        // Duplicate email must be blocked with 409 Conflict
        const dupRes = await invokeProvisionEndpoint({
          bearerToken: adminToken,
          body: {
            name: spec.name,
            email: spec.email,
            role: spec.role,
          },
        });
        if (dupRes.statusCode !== 409) {
          throw new Error(`Expected 409 duplicate email rejection for ${spec.email}, got ${dupRes.statusCode}`);
        }

        // Complete invite-based Auth onboarding (kept strictly in memory, never logged)
        const staffPassword = `SlateStaff!${crypto.randomBytes(12).toString('hex')}`;
        const { accessToken } = await onboardViaInviteAndPasswordSetup({
          admin,
          anon,
          email: spec.email,
          password: staffPassword,
          fullName: spec.name,
        });

        staffTokens.set(`${spec.organizationId}:${spec.role}`, accessToken);
        staffPasswords.set(`${spec.organizationId}:${spec.role}`, staffPassword);
        provisionedUsers.push({
          organizationId: spec.organizationId,
          name: spec.name,
          role: spec.role,
          email: spec.email,
          userCode,
        });
      }
    }

    if (doVerify) {
      for (const spec of FRESH_ONBOARDING_TEST_USERS) {
        assertSafeTargetOrg(spec.organizationId);
        let accessToken = staffTokens.get(`${spec.organizationId}:${spec.role}`);

        if (!accessToken) {
          // Standalone `--verify` mode: reset/confirm password via Admin API temporarily or use env password
          const { data: existingProf, error: profErr } = await admin
            .from('user_profiles')
            .select('id, auth_user_id, organization_id, role, is_active')
            .eq('organization_id', spec.organizationId)
            .ilike('email', spec.email)
            .eq('is_active', true)
            .maybeSingle();

          if (profErr || !existingProf) {
            throw new Error(`Verification failed: Active profile missing for ${spec.email}`);
          }

          if (existingProf.auth_user_id) {
            const verifyPwd = `SlateVerify!${crypto.randomBytes(12).toString('hex')}`;
            const { error: updErr } = await admin.auth.admin.updateUserById(existingProf.auth_user_id, {
              password: verifyPwd,
              email_confirm: true,
            });
            if (updErr) {
              throw new Error(`Unable to prepare auth verification for ${spec.email}: ${updErr.message}`);
            }
            const { data: signInData, error: signInErr } = await anon.auth.signInWithPassword({
              email: spec.email,
              password: verifyPwd,
            });
            if (signInErr || !signInData.session?.access_token) {
              throw new Error(`Password login check failed for ${spec.email}: ${signInErr?.message}`);
            }
            accessToken = signInData.session.access_token;
          } else {
            const tempStaffPwd = `SlateStaff!${crypto.randomBytes(12).toString('hex')}`;
            const onboarded = await onboardViaInviteAndPasswordSetup({
              admin,
              anon,
              email: spec.email,
              password: tempStaffPwd,
              fullName: spec.name,
            });
            accessToken = onboarded.accessToken;
          }
        }

        const userClient = createClient(baseUrl, anonKey, {
          auth: { persistSession: false, autoRefreshToken: false },
          global: { headers: { Authorization: `Bearer ${accessToken}` } },
        });

        const { data: linkRes, error: linkErr } = await userClient.rpc('resolve_and_link_user_profile');
        if (linkErr || !linkRes || !['LINKED', 'RESOLVED'].includes(String(linkRes.status))) {
          throw new Error(
            `resolve_and_link_user_profile failed for ${spec.email}: ${linkErr?.message || String(linkRes?.status)}`
          );
        }
        if (linkRes.profile?.organization_id !== spec.organizationId || linkRes.profile?.role !== spec.role) {
          throw new Error(`Linked profile mismatch for ${spec.email}`);
        }

        // Cross-tenant RLS isolation check
        const otherOrg = spec.organizationId === 'org_slate_crm_01' ? 'org_slate_billing_01' : 'org_slate_crm_01';
        const { data: crossRows } = await userClient
          .from('organizations')
          .select('id')
          .in('id', [otherOrg, PROTECTED_PROD_ORG]);
        if ((crossRows || []).length > 0) {
          throw new Error(`Cross-tenant RLS leak detected for ${spec.email}`);
        }

        // Self-privilege escalation blocked by RLS & trigger
        const { error: selfEscErr } = await userClient
          .from('user_profiles')
          .update({ role: 'SUPER_ADMIN' })
          .eq('auth_user_id', linkRes.profile.auth_user_id);
        if (!selfEscErr) {
          throw new Error(`Self role escalation unexpectedly succeeded for ${spec.email}!`);
        }

        staffTokens.set(`${spec.organizationId}:${spec.role}`, accessToken);
        verifiedUsers.push({
          organizationId: spec.organizationId,
          name: spec.name,
          role: spec.role,
          email: spec.email,
          loginVerified: true,
          rlsIsolated: true,
        });
      }

      // Manager (Roopavathi & Santhosh) MUST be rejected with 403 when trying to provision users
      for (const orgId of TARGET_TEST_ORGS) {
        const mgrToken = staffTokens.get(`${orgId}:MANAGER`);
        if (!mgrToken) throw new Error(`Missing MANAGER token for ${orgId}`);
        const mgrProv = await invokeProvisionEndpoint({
          bearerToken: mgrToken,
          body: {
            name: 'Unauthorized Add',
            email: `unauth_${orgId}@example.com`,
            role: 'CASHIER',
          },
        });
        if (mgrProv.statusCode !== 403) {
          throw new Error(`Manager in ${orgId} was not denied user provisioning (status ${mgrProv.statusCode})`);
        }
      }
    }
  } finally {
    if (tempAdmins.length > 0) {
      tempAdminsCleanedCount = await cleanupTemporaryAdmins(admin, tempAdmins);
    }
  }

  // Phase 4: Re-verify subscriptions untouched
  const { data: subsAfter } = await admin
    .from('business_subscriptions')
    .select('organization_id, plan_id, status, billing_interval, current_period_start, current_period_end')
    .in('organization_id', [...TARGET_TEST_ORGS]);

  const subscriptionsVerified: SubscriptionSnapshot[] = [];
  for (const before of subsBefore || []) {
    const after = (subsAfter || []).find((s) => s.organization_id === before.organization_id);
    if (
      !after ||
      after.plan_id !== 'plan_enterprise_monthly' ||
      after.status !== 'ACTIVE' ||
      after.current_period_start !== before.current_period_start ||
      after.current_period_end !== before.current_period_end
    ) {
      throw new Error(`Phase 4 subscription preservation check failed for ${before.organization_id}`);
    }
    subscriptionsVerified.push({
      organizationId: after.organization_id,
      planId: after.plan_id,
      status: after.status,
      billingInterval: after.billing_interval,
      currentPeriodStart: after.current_period_start,
      currentPeriodEnd: after.current_period_end,
    });
  }

  return {
    provisionedUsers,
    verifiedUsers,
    tempAdminsCleanedCount,
    subscriptionsVerified,
  };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const doAudit = args.has('--audit') || args.has('--all');
  const doReset = args.has('--reset') || args.has('--all');
  const doProvision = args.has('--provision') || args.has('--verify-onboarding') || args.has('--all');
  const doVerify = args.has('--verify') || args.has('--verify-onboarding') || args.has('--all');
  const confirmedReset = hasExplicitResetConfirmation(args);

  if (!doAudit && !doReset && !doProvision && !doVerify) {
    console.error(
      'Usage: tsx scripts/reset_and_verify_test_users.ts [--audit] [--reset --confirm-reset] [--provision] [--verify] [--all --confirm-reset]'
    );
    process.exit(1);
  }

  if (doReset && !confirmedReset) {
    console.error(
      JSON.stringify(
        {
          status: 'CONFIRMATION_REQUIRED',
          message:
            'Destructive reset requires --confirm-reset (or CONFIRM_TEST_USER_RESET=YES) after reviewing --audit output.',
        },
        null,
        2
      )
    );
    process.exit(1);
  }

  const admin = getPrivilegedServerSupabase();
  if (!admin) {
    console.error(
      JSON.stringify(
        {
          status: 'BLOCKED_MISSING_CREDENTIALS',
          message:
            'Live Supabase server credentials (SUPABASE_URL/VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY) are not configured in this environment. No live database changes or onboarding executions were simulated.',
          requiredEnv: ['VITE_SUPABASE_URL (or SUPABASE_URL)', 'SUPABASE_SERVICE_ROLE_KEY', 'VITE_SUPABASE_ANON_KEY'],
        },
        null,
        2
      )
    );
    process.exit(2);
  }

  if (doAudit) {
    const report = await runAudit(admin);
    console.log(JSON.stringify({ phase: 'AUDIT', report }, null, 2));
  }

  if (doReset) {
    const resetResult = await runSafeReset(admin, { confirmed: confirmedReset });
    console.log(JSON.stringify({ phase: 'RESET', resetResult }, null, 2));
  }

  if (doProvision || doVerify) {
    const onboardingResult = await runLiveOnboardingProvisioningAndVerification(admin, {
      provision: doProvision,
      verify: doVerify,
    });
    console.log(
      JSON.stringify(
        { phase: 'ONBOARDING_AND_SUBSCRIPTION_VERIFIED', onboardingResult },
        null,
        2
      )
    );
  }
}

const isMainEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.endsWith('reset_and_verify_test_users.ts');

if (isMainEntry) {
  main().catch((err) => {
    console.error('[RESET/ONBOARDING ERROR]', err?.message || err);
    process.exit(1);
  });
}
