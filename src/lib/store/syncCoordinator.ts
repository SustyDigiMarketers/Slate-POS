/**
 * SLATE POS — Single-Flight Hydration & Sync Coordinator
 * Prevents redundant concurrent 23-query login storms when App.tsx session check,
 * onAuthStateChange('SIGNED_IN'), and LoginPage all trigger hydration near-simultaneously.
 */

export class SingleFlightSyncCoordinator {
  private inFlightHydration = new Map<string, Promise<{ success: boolean; loadedCount: number }>>();
  private lastCompletedAt = new Map<string, number>();
  private deduplicatedCount = 0;
  private executionCount = 0;

  public async runHydration(
    organizationId: string,
    worker: () => Promise<{ success: boolean; loadedCount: number }>,
    options?: { force?: boolean; minCooldownMs?: number }
  ): Promise<{ success: boolean; loadedCount: number }> {
    const key = organizationId || '_anon_';
    const existing = this.inFlightHydration.get(key);
    if (existing) {
      this.deduplicatedCount += 1;
      return existing;
    }

    const cooldownMs = options?.minCooldownMs ?? 4000;
    const lastTs = this.lastCompletedAt.get(key) || 0;
    if (!options?.force && cooldownMs > 0 && Date.now() - lastTs < cooldownMs) {
      this.deduplicatedCount += 1;
      return { success: true, loadedCount: 0 };
    }

    this.executionCount += 1;
    const promise = (async () => {
      try {
        const result = await worker();
        if (result.success) {
          this.lastCompletedAt.set(key, Date.now());
        }
        return result;
      } finally {
        this.inFlightHydration.delete(key);
      }
    })();

    this.inFlightHydration.set(key, promise);
    return promise;
  }

  public reset(organizationId?: string): void {
    if (organizationId) {
      this.inFlightHydration.delete(organizationId);
      this.lastCompletedAt.delete(organizationId);
    } else {
      this.inFlightHydration.clear();
      this.lastCompletedAt.clear();
    }
  }

  public getStats(): {
    inFlightCount: number;
    executionCount: number;
    deduplicatedCount: number;
  } {
    return {
      inFlightCount: this.inFlightHydration.size,
      executionCount: this.executionCount,
      deduplicatedCount: this.deduplicatedCount,
    };
  }
}
