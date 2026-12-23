/**
 * Whalecy — Backward-Compatible, Non-Destructive LocalStorage Migration Engine
 *
 * Safely migrates legacy `slate_pos_*` (and `slate_*` UI preference) keys to `whalecy_*`
 * WITHOUT deleting or altering any legacy keys. Legacy keys remain intact as a recovery backup.
 *
 * Guarantees:
 * - Strictly idempotent: running multiple times produces zero duplicate records.
 * - Non-destructive: never overwrites newer `whalecy_*` scalar values or existing records.
 * - Lossless array merging: when both legacy and target JSON arrays exist (e.g. outbox, sales,
 *   backups), merges unique items by `eventId`, `idempotencyKey`, `id`, or backup key, keeping
 *   the target item on collision while preserving every unique legacy pending/failed mutation.
 * - JSON validation: malformed legacy payloads are skipped and recorded in the migration log
 *   instead of corrupting target keys.
 * - Audit trail: records each migration run summary in `whalecy_storage_migration_log_v1`.
 */

export const STORAGE_MIGRATION_LOG_KEY = 'whalecy_storage_migration_log_v1';

export const LEGACY_TO_WHALECY_STORAGE_KEYS: Readonly<Record<string, string>> = {
  slate_pos_release_cleanup_v1_0: 'whalecy_release_cleanup_v1_0',
  slate_pos_local_products: 'whalecy_local_products',
  slate_pos_local_customers: 'whalecy_local_customers',
  slate_pos_local_sales: 'whalecy_local_sales',
  slate_pos_local_expenses: 'whalecy_local_expenses',
  slate_pos_local_coupons: 'whalecy_local_coupons',
  slate_pos_local_quotations: 'whalecy_local_quotations',
  slate_pos_local_suppliers: 'whalecy_local_suppliers',
  slate_pos_local_custom_fields: 'whalecy_local_custom_fields',
  slate_pos_quote_preferences: 'whalecy_quote_preferences',
  slate_pos_local_refunds: 'whalecy_local_refunds',
  slate_pos_local_stock_movements: 'whalecy_local_stock_movements',
  slate_pos_sync_outbox: 'whalecy_sync_outbox',
  slate_pos_sync_outbox_backups: 'whalecy_sync_outbox_backups',
  slate_pos_printer_config: 'whalecy_printer_config',
  slate_pos_active_user: 'whalecy_active_user',
  slate_pos_active_branch: 'whalecy_active_branch',
  slate_pos_organization: 'whalecy_organization',
  slate_pos_fiscal_year: 'whalecy_fiscal_year',
  slate_pos_branches: 'whalecy_branches',
  slate_pos_role_nav_overrides: 'whalecy_role_nav_overrides',
  slate_pos_simulated_offline: 'whalecy_simulated_offline',
  slate_pos_device_registration: 'whalecy_device_registration',
  slate_pos_local_users: 'whalecy_local_users',
  slate_pos_local_time_logs: 'whalecy_local_time_logs',
  slate_pos_is_authenticated: 'whalecy_is_authenticated',
  slate_pos_local_bank_accounts: 'whalecy_local_bank_accounts',
  slate_pos_local_bank_transactions: 'whalecy_local_bank_transactions',
  slate_pos_local_credit_notes: 'whalecy_local_credit_notes',
  slate_pos_local_purchase_orders: 'whalecy_local_purchase_orders',
  slate_pos_local_goods_receipts: 'whalecy_local_goods_receipts',
  slate_pos_local_supplier_bills: 'whalecy_local_supplier_bills',
  slate_pos_local_supplier_payments: 'whalecy_local_supplier_payments',
  slate_pos_local_customer_receipts: 'whalecy_local_customer_receipts',
  slate_pos_local_coa: 'whalecy_local_coa',
  slate_pos_local_journals: 'whalecy_local_journals',
  slate_pos_local_gl: 'whalecy_local_gl',
  slate_pos_local_postings: 'whalecy_local_postings',
  slate_pos_local_periods: 'whalecy_local_periods',
  slate_pos_local_budgets: 'whalecy_local_budgets',
  slate_pos_local_bulk_batches: 'whalecy_local_bulk_batches',
  slate_pos_local_debit_notes: 'whalecy_local_debit_notes',
  slate_pos_local_reconciliations: 'whalecy_local_reconciliations',
  slate_pos_local_audit_logs: 'whalecy_local_audit_logs',
  slate_pos_local_drafts: 'whalecy_local_drafts',
  slate_pos_last_sync_cursor: 'whalecy_last_sync_cursor',
  slate_tenant_slug: 'whalecy_tenant_slug',
};

const DYNAMIC_PREFIX_MAPPINGS: ReadonlyArray<{ legacyPrefix: string; whalecyPrefix: string }> = [
  { legacyPrefix: 'slate_pos_pending_outbox_', whalecyPrefix: 'whalecy_pending_outbox_' },
  { legacyPrefix: 'slate_pagesize_', whalecyPrefix: 'whalecy_pagesize_' },
  { legacyPrefix: 'slate_colwidths_', whalecyPrefix: 'whalecy_colwidths_' },
];

/**
 * Keys whose values are JSON arrays and should be merged non-destructively when both
 * legacy and target keys exist (deduplicating by unique identifier fields).
 */
const MERGEABLE_ARRAY_KEY_SUFFIXES = [
  '_local_products',
  '_local_customers',
  '_local_sales',
  '_local_expenses',
  '_local_coupons',
  '_local_quotations',
  '_local_suppliers',
  '_local_custom_fields',
  '_local_refunds',
  '_local_stock_movements',
  '_sync_outbox',
  '_sync_outbox_backups',
  '_branches',
  '_local_users',
  '_local_time_logs',
  '_local_bank_accounts',
  '_local_bank_transactions',
  '_local_credit_notes',
  '_local_purchase_orders',
  '_local_goods_receipts',
  '_local_supplier_bills',
  '_local_supplier_payments',
  '_local_customer_receipts',
  '_local_coa',
  '_local_journals',
  '_local_gl',
  '_local_postings',
  '_local_periods',
  '_local_budgets',
  '_local_bulk_batches',
  '_local_debit_notes',
  '_local_reconciliations',
  '_local_audit_logs',
  '_local_drafts',
];

const NON_JSON_SCALAR_KEYS = new Set<string>([
  'slate_pos_release_cleanup_v1_0',
  'slate_pos_simulated_offline',
  'slate_pos_is_authenticated',
  'slate_pos_fiscal_year',
  'slate_pos_active_branch',
  'slate_pos_last_sync_cursor',
  'slate_tenant_slug',
]);

export interface StorageMigrationSummary {
  version: 'v1';
  ranAt: string;
  migratedKeys: string[];
  mergedKeys: Array<{ legacyKey: string; targetKey: string; addedCount: number }>;
  skippedExistingKeys: string[];
  invalidJsonKeys: string[];
  legacyKeysPreserved: boolean;
}

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage !== 'undefined' && localStorage !== null) {
      return localStorage;
    }
  } catch {
    // Access can throw in restricted iframe/sandbox contexts.
  }
  return null;
}

function isPlainScalarKey(legacyKey: string): boolean {
  if (NON_JSON_SCALAR_KEYS.has(legacyKey)) return true;
  if (legacyKey.startsWith('slate_pagesize_')) return true;
  return false;
}

function isMergeableArrayKey(legacyKey: string): boolean {
  if (legacyKey.startsWith('slate_pos_pending_outbox_')) return true;
  return MERGEABLE_ARRAY_KEY_SUFFIXES.some((suffix) => legacyKey.endsWith(suffix));
}

function extractItemDedupKeys(item: unknown): string[] {
  if (!item || typeof item !== 'object') {
    return [JSON.stringify(item)];
  }
  const obj = item as Record<string, unknown>;
  const keys: string[] = [];
  if (typeof obj.eventId === 'string' && obj.eventId.trim()) {
    keys.push(`eventId:${obj.eventId.trim()}`);
  }
  if (typeof obj.idempotencyKey === 'string' && obj.idempotencyKey.trim()) {
    keys.push(`idem:${obj.idempotencyKey.trim()}`);
  }
  if (typeof obj.id === 'string' && obj.id.trim()) {
    keys.push(`id:${obj.id.trim()}`);
  }
  if (typeof obj.backupId === 'string' && obj.backupId.trim()) {
    keys.push(`backupId:${obj.backupId.trim()}`);
  }
  if (typeof obj.createdAt === 'string' && typeof obj.reason === 'string') {
    keys.push(`backup:${obj.createdAt}:${obj.reason}`);
  }
  if (keys.length === 0) {
    keys.push(`json:${JSON.stringify(item)}`);
  }
  return keys;
}

function mergeJsonArraysLossless(targetArr: unknown[], legacyArr: unknown[]): { merged: unknown[]; addedCount: number } {
  const seen = new Set<string>();
  const merged: unknown[] = [];

  for (const item of targetArr) {
    for (const k of extractItemDedupKeys(item)) {
      seen.add(k);
    }
    merged.push(item);
  }

  let addedCount = 0;
  for (const item of legacyArr) {
    const itemKeys = extractItemDedupKeys(item);
    const alreadyPresent = itemKeys.some((k) => seen.has(k));
    if (!alreadyPresent) {
      for (const k of itemKeys) {
        seen.add(k);
      }
      merged.push(item);
      addedCount += 1;
    }
  }

  return { merged, addedCount };
}

function collectLegacyKeyPairs(storage: StorageLike): Array<{ legacyKey: string; targetKey: string }> {
  const pairs: Array<{ legacyKey: string; targetKey: string }> = [];
  const added = new Set<string>();

  for (const [legacyKey, targetKey] of Object.entries(LEGACY_TO_WHALECY_STORAGE_KEYS)) {
    pairs.push({ legacyKey, targetKey });
    added.add(legacyKey);
  }

  const len = storage.length || 0;
  for (let i = 0; i < len; i++) {
    const k = storage.key(i);
    if (!k || added.has(k)) continue;
    for (const mapping of DYNAMIC_PREFIX_MAPPINGS) {
      if (k.startsWith(mapping.legacyPrefix)) {
        const suffix = k.slice(mapping.legacyPrefix.length);
        if (suffix) {
          pairs.push({ legacyKey: k, targetKey: `${mapping.whalecyPrefix}${suffix}` });
          added.add(k);
        }
        break;
      }
    }
  }

  return pairs;
}

/**
 * Executes a non-destructive, idempotent migration from `slate_pos_*` (and `slate_*` preference)
 * keys into `whalecy_*` keys while keeping all legacy keys intact for recovery.
 */
export function migrateLegacySlateStorage(storageInput?: StorageLike | null): StorageMigrationSummary {
  const summary: StorageMigrationSummary = {
    version: 'v1',
    ranAt: new Date().toISOString(),
    migratedKeys: [],
    mergedKeys: [],
    skippedExistingKeys: [],
    invalidJsonKeys: [],
    legacyKeysPreserved: true,
  };

  const storage = storageInput === undefined ? getDefaultStorage() : storageInput;
  if (!storage) {
    return summary;
  }

  try {
    const pairs = collectLegacyKeyPairs(storage);

    for (const { legacyKey, targetKey } of pairs) {
      const legacyRaw = storage.getItem(legacyKey);
      if (legacyRaw === null || legacyRaw === undefined) {
        continue;
      }

      const targetRaw = storage.getItem(targetKey);
      const isScalar = isPlainScalarKey(legacyKey);

      if (targetRaw === null || targetRaw === undefined) {
        if (!isScalar) {
          try {
            JSON.parse(legacyRaw);
          } catch {
            summary.invalidJsonKeys.push(legacyKey);
            continue;
          }
        }
        storage.setItem(targetKey, legacyRaw);
        summary.migratedKeys.push(targetKey);
        continue;
      }

      if (isMergeableArrayKey(legacyKey)) {
        try {
          const parsedTarget = JSON.parse(targetRaw);
          const parsedLegacy = JSON.parse(legacyRaw);
          if (Array.isArray(parsedTarget) && Array.isArray(parsedLegacy)) {
            const { merged, addedCount } = mergeJsonArraysLossless(parsedTarget, parsedLegacy);
            if (addedCount > 0) {
              storage.setItem(targetKey, JSON.stringify(merged));
              summary.mergedKeys.push({ legacyKey, targetKey, addedCount });
            } else {
              summary.skippedExistingKeys.push(targetKey);
            }
            continue;
          }
        } catch {
          summary.invalidJsonKeys.push(legacyKey);
          continue;
        }
      }

      summary.skippedExistingKeys.push(targetKey);
    }

    if (
      summary.migratedKeys.length > 0 ||
      summary.mergedKeys.length > 0 ||
      summary.invalidJsonKeys.length > 0
    ) {
      try {
        const existingLogRaw = storage.getItem(STORAGE_MIGRATION_LOG_KEY);
        const existingLogs = existingLogRaw ? JSON.parse(existingLogRaw) : [];
        const nextLogs = Array.isArray(existingLogs) ? [...existingLogs, summary].slice(-20) : [summary];
        storage.setItem(STORAGE_MIGRATION_LOG_KEY, JSON.stringify(nextLogs));
      } catch {
        // Non-fatal: audit log write failure must never block app startup.
      }
    }
  } catch {
    // Non-fatal: storage quota or sandbox restrictions must never crash app boot.
  }

  return summary;
}

/**
 * Reads a preference value preferring the Whalecy key and falling back to the legacy key
 * without mutating storage.
 */
export function readLegacyCompatibleStorageItem(
  whalecyKey: string,
  legacyKey: string,
  storageInput?: StorageLike | null
): string | null {
  const storage = storageInput === undefined ? getDefaultStorage() : storageInput;
  if (!storage) return null;
  try {
    const nextVal = storage.getItem(whalecyKey);
    if (nextVal !== null && nextVal !== undefined) return nextVal;
    return storage.getItem(legacyKey);
  } catch {
    return null;
  }
}
