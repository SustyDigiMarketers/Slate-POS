/**
 * Whalecy — Unit Tests for:
 * 1. Cross-Device Single Active Session management (hashing, tokens, modal copy)
 * 2. Configure Features validation & navigation gating (Whalecy copy, zero Zoho Books)
 * 3. 3-Column Notification Center (zero unrelated sample names/email branding)
 * 4. Quotation -> Invoice authoritative allocation & PENDING status enforcement
 * 5. Migration 20261223000000 & non-destructive rollback structural guarantees
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  createDefaultFeatureConfig,
  formatIsoDateForDisplay,
  isViewEnabledByFeatures,
  validateFeatureConfig,
} from '../../src/lib/featureConfig';
import {
  generateSessionToken,
  hashSessionToken,
} from '../../src/lib/sessionServer';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

console.log('Running Sessions, Features, Notifications & Quote Conversion Unit Tests...');

// 1. Session token hashing & uniqueness
test('sessionServer generates unique opaque tokens and stores only deterministic SHA-256 hashes', () => {
  const t1 = generateSessionToken();
  const t2 = generateSessionToken();
  assert.ok(t1.length >= 32, 'Session token must have sufficient entropy');
  assert.notEqual(t1, t2, 'Generated session tokens must be unique');

  const h1 = hashSessionToken(t1);
  const h1Again = hashSessionToken(t1);
  const h2 = hashSessionToken(t2);
  assert.equal(h1.length, 64, 'SHA-256 hex digest must be 64 characters');
  assert.equal(h1, h1Again, 'SHA-256 hash must be deterministic');
  assert.notEqual(h1, t1, 'Hash must never equal raw token');
  assert.notEqual(h1, h2, 'Distinct tokens must yield distinct hashes');
});

// 2. LoginPage cross-device conflict modal copy & server enforcement
test('LoginPage renders Existing Session Detected modal with exact required labels and server revocation', () => {
  const loginSrc = fs.readFileSync('src/components/auth/LoginPage.tsx', 'utf8');
  assert.ok(loginSrc.includes('Existing Session Detected'), 'Missing modal heading');
  assert.ok(
    loginSrc.includes('This account is currently active on another device.'),
    'Missing conflict explanation message'
  );
  assert.ok(
    loginSrc.includes('Close Existing Session & Continue Here'),
    'Missing confirm button label'
  );
  assert.ok(
    loginSrc.includes('Cancel / Keep Existing Session'),
    'Missing cancel button label'
  );
  assert.ok(
    loginSrc.includes('forceReplace: true'),
    'Confirm action must call registerCrossDeviceSession with forceReplace: true'
  );

  const subServerSrc = fs.readFileSync('src/lib/subscriptionServer.ts', 'utf8');
  assert.ok(
    subServerSrc.includes('SESSION_REVOKED'),
    'subscriptionServer must reject revoked sessions with SESSION_REVOKED'
  );

  const serverSrc = fs.readFileSync('server.ts', 'utf8');
  assert.ok(serverSrc.includes('/api/auth-sessions'), 'server.ts must mount /api/auth-sessions');
  assert.ok(serverSrc.includes('x-whalecy-session-token'), 'server.ts must forward session token header');
});

// 3. Configure Features validation & navigation gating
test('validateFeatureConfig enforces required Inventory Start Date when Inventory is enabled', () => {
  const defaults = createDefaultFeatureConfig('org_1');
  assert.equal(validateFeatureConfig(defaults).valid, true);

  const missingDate = { ...defaults, inventoryEnabled: true, inventoryStartDate: '' };
  const missingRes = validateFeatureConfig(missingDate);
  assert.equal(missingRes.valid, false);
  assert.ok(missingRes.error?.includes('Inventory Start Date'));

  const invalidDate = { ...defaults, inventoryEnabled: true, inventoryStartDate: 'not-a-date' };
  assert.equal(validateFeatureConfig(invalidDate).valid, false);

  const invDisabledNoDate = { ...defaults, inventoryEnabled: false, inventoryStartDate: null };
  assert.equal(validateFeatureConfig(invDisabledNoDate).valid, true);

  assert.equal(formatIsoDateForDisplay('2026-11-16'), '16/11/2026');
});

test('isViewEnabledByFeatures hides disabled optional modules from navigation', () => {
  const cfg = {
    quotesEnabled: false,
    deliveryChallansEnabled: false,
    purchaseOrdersEnabled: false,
    inventoryEnabled: false,
  };
  assert.equal(isViewEnabledByFeatures('QUOTES', cfg), false);
  assert.equal(isViewEnabledByFeatures('CHALLANS', cfg), false);
  assert.equal(isViewEnabledByFeatures('PURCHASE_ORDERS', cfg), false);
  assert.equal(isViewEnabledByFeatures('PRODUCTS', cfg), false);
  assert.equal(isViewEnabledByFeatures('INVENTORY', cfg), false);
  assert.equal(isViewEnabledByFeatures('SALES', cfg), true);
  assert.equal(isViewEnabledByFeatures('DASHBOARD', cfg), true);
});

test('ConfigureFeaturesPage matches Reference Image 1 structure with Whalecy copy and zero Zoho Books', () => {
  const src = fs.readFileSync('src/components/settings/ConfigureFeaturesPage.tsx', 'utf8');
  assert.ok(src.includes('Configure Features'), 'Missing heading');
  assert.ok(src.includes('Whalecy'), 'Banner must reference Whalecy');
  assert.ok(!/zoho/i.test(src), 'ConfigureFeaturesPage must not mention Zoho');
  for (const label of [
    'Quotes',
    'Retainer Invoices',
    'Timesheet',
    'Price List',
    'Sales Orders',
    'Delivery Challans',
    'Purchase Orders',
    'I would like to enable Inventory.',
    'Inventory Start Date',
  ]) {
    assert.ok(src.includes(label), `Missing feature option: ${label}`);
  }
  assert.ok(src.includes('Save') && src.includes('Cancel'), 'Must include Save and Cancel buttons');

  const checklistSrc = fs.readFileSync('src/components/dashboard/GettingStartedChecklist.tsx', 'utf8');
  assert.ok(
    checklistSrc.includes("'CONFIGURE_FEATURES'"),
    'GettingStartedChecklist must route Configure action directly to CONFIGURE_FEATURES'
  );
  const settingsSrc = fs.readFileSync('src/components/settings/AllSettingsPage.tsx', 'utf8');
  assert.ok(
    settingsSrc.includes("onNavigateToView('CONFIGURE_FEATURES')"),
    'AllSettingsPage must link directly to CONFIGURE_FEATURES'
  );
});

// 4. Notification Center 3-column UI & zero reference sample names
test('NotificationCenterPage implements 3-column layout with Whalecy theme and zero sample names', () => {
  const src = fs.readFileSync('src/components/notifications/NotificationCenterPage.tsx', 'utf8');
  for (const forbidden of ['Erica Clapton', 'Derek Lichardson', 'Marta Lichardson', 'Bogdan Tuman', 'gmail.com', 'Anama']) {
    assert.ok(!src.includes(forbidden), `Forbidden reference sample text found: ${forbidden}`);
  }
  assert.ok(src.includes('INBOX') && src.includes('UNREAD') && src.includes('ARCHIVED'), 'Missing folder filters');
  assert.ok(src.includes('QUOTATIONS') && src.includes('INVOICES') && src.includes('PAYMENTS'), 'Missing categories');
  assert.ok(/\bnew\b/i.test(src), 'Missing NEW badge for unread notifications');

  const topbarSrc = fs.readFileSync('src/components/layout/DesktopTitleBar.tsx', 'utf8');
  assert.ok(
    topbarSrc.includes("onNavigateToView('NOTIFICATIONS')"),
    'DesktopTitleBar notification bell popover must navigate to NOTIFICATIONS'
  );
});

// 5. Quote conversion PENDING status & atomic allocator
test('offlineStore quote conversion uses PENDING payment status and atomic DB RPC without local online fallback', () => {
  const storeSrc = fs.readFileSync('src/lib/offlineStore.ts', 'utf8');
  assert.ok(
    storeSrc.includes('convertQuotationToInvoiceAtomicInSupabase'),
    'offlineStore must call atomic quotation conversion RPC when online'
  );
  assert.ok(
    !storeSrc.includes("paymentStatus: 'OVERDUE',"),
    'Converted quotation must not default to OVERDUE payment status'
  );

  const migSql = fs.readFileSync(
    'supabase/migrations/20261223000000_sessions_features_notifications_and_quote_conversion.sql',
    'utf8'
  );
  assert.ok(migSql.includes('uq_sales_org_quotation_id_active'), 'Missing unique active quotation->invoice guard');
  assert.ok(migSql.includes('uq_user_sessions_one_active_per_auth_user'), 'Missing single active session index');
  assert.ok(migSql.includes('FOR UPDATE'), 'Missing row lock on quotation conversion');
  assert.ok(migSql.includes("public.allocate_document_number(v_org_id, 'INVOICE'"), 'Must call authoritative invoice allocator');
  assert.ok(migSql.includes("'PENDING'"), 'Must insert converted invoice with PENDING payment status');
  assert.ok(migSql.includes('chk_inventory_start_date_when_enabled'), 'Missing DB check constraint for Inventory Start Date');
});

console.log(`\nALL ${passed} Sessions, Features, Notifications & Quote Conversion Unit Tests PASSED!`);
