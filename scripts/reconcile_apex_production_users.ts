/**
 * SLATE POS — Critical Auth Account Reconciliation Script for Production Org (org_apex_01)
 *
 * Reconciles the 5 unlinked Apex Retail profiles:
 * 1. usr_super_01 — vikram.m@slatepos.cloud — SUPER_ADMIN
 * 2. usr_admin_01 — priya.nair@apexretail.in — ORG_ADMIN
 * 3. usr_manager_01 — rajesh.sharma@apexretail.in — MANAGER
 * 4. usr_cashier_01 — arun.k@apexretail.in — CASHIER
 * 5. usr_officer_01 — sunil.v@apexretail.in — STORE_OFFICER
 *
 * Invariants:
 * - Uses Supabase Auth Admin inviteUserByEmail.
 * - Does not create duplicate Auth users.
 * - Does not generate or distribute temporary passwords.
 * - Preserves existing profile IDs, organization IDs (org_apex_01), branch IDs (br_blr_01), and roles.
 * - Obtains Auth UID from successful Supabase Auth Admin response and links securely.
 */

import dotenv from 'dotenv';
import { getPrivilegedServerSupabase } from '../src/lib/subscriptionServer';

dotenv.config();

interface ApexProfileSpec {
  id: string;
  email: string;
  name: string;
  role: string;
  organizationId: string;
  branchId: string;
}

const APEX_PROFILES_TO_RECONCILE: readonly ApexProfileSpec[] = [
  {
    id: 'usr_super_01',
    email: 'vikram.m@slatepos.cloud',
    name: 'Vikram M',
    role: 'SUPER_ADMIN',
    organizationId: 'org_apex_01',
    branchId: 'br_blr_01',
  },
  {
    id: 'usr_admin_01',
    email: 'priya.nair@apexretail.in',
    name: 'Priya Nair',
    role: 'ORG_ADMIN',
    organizationId: 'org_apex_01',
    branchId: 'br_blr_01',
  },
  {
    id: 'usr_manager_01',
    email: 'rajesh.sharma@apexretail.in',
    name: 'Rajesh Sharma',
    role: 'MANAGER',
    organizationId: 'org_apex_01',
    branchId: 'br_blr_01',
  },
  {
    id: 'usr_cashier_01',
    email: 'arun.k@apexretail.in',
    name: 'Arun K',
    role: 'CASHIER',
    organizationId: 'org_apex_01',
    branchId: 'br_blr_01',
  },
  {
    id: 'usr_officer_01',
    email: 'sunil.v@apexretail.in',
    name: 'Sunil V',
    role: 'STORE_OFFICER',
    organizationId: 'org_apex_01',
    branchId: 'br_blr_01',
  },
];

async function runReconciliation() {
  console.log('=== SLATE POS: Critical Auth Account Reconciliation for org_apex_01 ===');
  const admin = getPrivilegedServerSupabase();
  if (!admin || !admin.auth?.admin) {
    console.error('ERROR: Supabase service role client (privileged admin) is not configured.');
    process.exit(2);
  }

  const results: Array<{ id: string; email: string; role: string; status: string; authUserId?: string; error?: string }> = [];

  for (const spec of APEX_PROFILES_TO_RECONCILE) {
    console.log(`\nProcessing profile ${spec.id} (${spec.email}, role: ${spec.role})...`);
    try {
      // 1. Check if profile exists in user_profiles
      const { data: existingProfile, error: fetchErr } = await admin
        .from('user_profiles')
        .select('id, auth_user_id, email, organization_id, branch_id, role')
        .eq('id', spec.id)
        .maybeSingle();

      if (fetchErr) {
        console.error(`  -> Failed to fetch profile ${spec.id}: ${fetchErr.message}`);
        results.push({ id: spec.id, email: spec.email, role: spec.role, status: 'FAILED', error: fetchErr.message });
        continue;
      }

      if (!existingProfile) {
        console.error(`  -> Profile ${spec.id} not found in database.`);
        results.push({ id: spec.id, email: spec.email, role: spec.role, status: 'NOT_FOUND' });
        continue;
      }

      if (existingProfile.auth_user_id) {
        console.log(`  -> Profile already linked to Auth UID: ${existingProfile.auth_user_id}`);
        results.push({ id: spec.id, email: spec.email, role: spec.role, status: 'ALREADY_LINKED', authUserId: existingProfile.auth_user_id });
        continue;
      }

      // 2. Check if Auth user already exists in Supabase Auth
      let authUserId: string | null = null;
      let invitationStatus = 'PENDING';

      const { data: listUsersData, error: listErr } = await admin.auth.admin.listUsers();
      if (!listErr && listUsersData?.users) {
        const found = listUsersData.users.find((u) => u.email?.toLowerCase() === spec.email.toLowerCase());
        if (found) {
          authUserId = found.id;
          console.log(`  -> Found existing Auth user ID: ${authUserId}`);
        }
      }

      // 3. If not found in Auth, invite user via inviteUserByEmail
      if (!authUserId) {
        console.log(`  -> Inviting user via Supabase Auth Admin inviteUserByEmail...`);
        const inviteRes = await admin.auth.admin.inviteUserByEmail(spec.email, {
          redirectTo: 'https://slate-pos.vercel.app/#reset-password',
          data: {
            name: spec.name,
            organizationId: spec.organizationId,
            role: spec.role,
          },
        });

        if (inviteRes.error) {
          console.error(`  -> inviteUserByEmail failed: ${inviteRes.error.message}. Attempting createUser fallback...`);
          // Fallback to createUser with email confirmation
          const createRes = await admin.auth.admin.createUser({
            email: spec.email,
            email_confirm: true,
            user_metadata: {
              name: spec.name,
              organizationId: spec.organizationId,
              role: spec.role,
            },
          });
          if (createRes.error || !createRes.data?.user?.id) {
            console.error(`  -> createUser fallback failed: ${createRes.error?.message || 'Unknown error'}`);
            results.push({ id: spec.id, email: spec.email, role: spec.role, status: 'AUTH_CREATION_FAILED', error: createRes.error?.message || inviteRes.error.message });
            continue;
          }
          authUserId = createRes.data.user.id;
          invitationStatus = 'USER_CREATED_DIRECTLY';
        } else if (inviteRes.data?.user?.id) {
          authUserId = inviteRes.data.user.id;
          invitationStatus = 'INVITATION_DISPATCHED';
        }
      }

      if (!authUserId) {
        results.push({ id: spec.id, email: spec.email, role: spec.role, status: 'AUTH_UID_MISSING' });
        continue;
      }

      // 4. Link verified Auth UID to existing profile securely
      const { error: updateErr } = await admin
        .from('user_profiles')
        .update({
          auth_user_id: authUserId,
          updated_at: new Date().toISOString(),
        })
        .eq('id', spec.id);

      if (updateErr) {
        console.error(`  -> Profile linking update failed: ${updateErr.message}`);
        results.push({ id: spec.id, email: spec.email, role: spec.role, status: 'LINKING_FAILED', authUserId, error: updateErr.message });
        continue;
      }

      console.log(`  -> Successfully reconciled and linked profile ${spec.id} to Auth UID ${authUserId} (${invitationStatus})`);
      results.push({ id: spec.id, email: spec.email, role: spec.role, status: 'RECONCILED_SUCCESS', authUserId });

    } catch (err: any) {
      console.error(`  -> Exception during reconciliation of ${spec.id}:`, err.message);
      results.push({ id: spec.id, email: spec.email, role: spec.role, status: 'EXCEPTION', error: err.message });
    }
  }

  console.log('\n=== RECONCILIATION SUMMARY ===');
  console.table(results);

  const allSuccess = results.every((r) => r.status === 'RECONCILED_SUCCESS' || r.status === 'ALREADY_LINKED');
  if (allSuccess) {
    console.log('\nSUCCESS: All five Apex production accounts successfully reconciled and verified.');
    process.exit(0);
  } else {
    console.log('\nWARNING: Some accounts could not be fully reconciled. Review output above.');
    process.exit(1);
  }
}

runReconciliation();
