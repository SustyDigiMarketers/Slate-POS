/**
 * SLATE POS — Batched & Crash-Safe LocalStorage Persistence Scheduler
 * Debounces burst writes on UI thread (~80ms) while preserving synchronous durability
 * for checkout, auth transitions, pagehide/beforeunload, and headless Node tests.
 */

export class StoragePersistenceScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private pendingFlush: (() => void) | null = null;
  private boundLifecycleFlush: (() => void) | null = null;
  private readonly delayMs: number;
  private flushCount = 0;
  private coalescedCount = 0;

  constructor(delayMs = 80) {
    this.delayMs = delayMs;
  }

  public bindWindowUnload(flushFn: () => void): void {
    if (typeof window === 'undefined' || this.boundLifecycleFlush) return;
    this.boundLifecycleFlush = () => {
      if (this.dirty) {
        this.flushNow(flushFn);
      }
    };
    window.addEventListener('beforeunload', this.boundLifecycleFlush);
    window.addEventListener('pagehide', this.boundLifecycleFlush);
  }

  public schedule(flushFn: () => void): void {
    // Headless Node / unit test environments write synchronously for deterministic assertions
    if (typeof window === 'undefined' || (typeof process !== 'undefined' && process.env?.NODE_ENV === 'test')) {
      this.flushNow(flushFn);
      return;
    }

    this.dirty = true;
    this.pendingFlush = flushFn;
    if (this.timer) {
      this.coalescedCount += 1;
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.dirty = false;
      const fn = this.pendingFlush;
      this.pendingFlush = null;
      if (fn) {
        this.flushCount += 1;
        fn();
      }
    }, this.delayMs);
  }

  public flushNow(flushFn?: () => void): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.dirty = false;
    const fn = flushFn || this.pendingFlush;
    this.pendingFlush = null;
    if (fn) {
      this.flushCount += 1;
      fn();
    }
  }

  public cancel(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.dirty = false;
    this.pendingFlush = null;
  }

  public getStats(): { flushCount: number; coalescedCount: number; dirty: boolean } {
    return {
      flushCount: this.flushCount,
      coalescedCount: this.coalescedCount,
      dirty: this.dirty,
    };
  }
}
