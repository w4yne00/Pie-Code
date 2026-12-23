/**
 * Releases session runtimes that sit idle.
 *
 * A runtime holds its session's model context in memory: messages, inlined
 * images, and delegation records. Releasing one lets the next request rebuild
 * from the transcript, the same path an app restart already uses.
 *
 * A runtime is never released while it runs a turn, compacts, or waits for
 * delegates, while a sidecar request for its session is still in flight, or
 * while the caller pins it.
 */

/** Release a runtime after 30 minutes without an active or pending request. */
export const IDLE_RUNTIME_TTL_MS = 30 * 60_000;
/** How often the sidecar looks for idle runtimes. */
export const IDLE_RUNTIME_SWEEP_MS = 60_000;

export type ReleasableRuntime = {
  getStatus(): { isRunning: boolean };
  /** Releases the runtime while keeping provider-side state for its rebuild. */
  dispose(options: { keepProviderState: true }): Promise<void>;
};

export type IdleRuntimeOptions<R extends ReleasableRuntime> = {
  /** A pinned runtime is kept regardless of age. */
  isPinned(sessionId: string, runtime: R): boolean;
  now?: () => number;
  log?: (message: string) => void;
};

export class IdleRuntimes<R extends ReleasableRuntime> {
  private readonly runtimes: Map<string, R>;
  private readonly options: IdleRuntimeOptions<R>;
  private readonly lastUsed = new Map<string, number>();
  private readonly holds = new Map<string, number>();
  private sweep: ReturnType<typeof setInterval> | null = null;

  constructor(runtimes: Map<string, R>, options: IdleRuntimeOptions<R>) {
    this.runtimes = runtimes;
    this.options = options;
  }

  /** Starts the periodic sweep once and retains its handle for disposal. */
  start(sweepMs = IDLE_RUNTIME_SWEEP_MS): void {
    if (this.sweep) return;
    this.sweep = setInterval(() => void this.release(), sweepMs);
    this.sweep.unref?.();
  }

  dispose(): void {
    if (this.sweep) clearInterval(this.sweep);
    this.sweep = null;
  }

  /** Keeps the session's runtime alive until `operation` settles. */
  async keepAliveDuring<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    this.holds.set(sessionId, (this.holds.get(sessionId) ?? 0) + 1);
    try {
      return await operation();
    } finally {
      const left = (this.holds.get(sessionId) ?? 1) - 1;
      if (left > 0) this.holds.set(sessionId, left);
      else this.holds.delete(sessionId);
      this.lastUsed.set(sessionId, this.now());
    }
  }

  /** Releases the runtimes that have been idle for `ttlMs`. */
  async release(ttlMs = IDLE_RUNTIME_TTL_MS): Promise<string[]> {
    const now = this.now();
    for (const sessionId of this.lastUsed.keys()) {
      if (!this.runtimes.has(sessionId) && !this.holds.has(sessionId)) this.lastUsed.delete(sessionId);
    }
    const expired: Array<{ sessionId: string; runtime: R; usedAt: number }> = [];
    for (const [sessionId, runtime] of this.runtimes) {
      if (!this.releasable(sessionId, runtime)) {
        this.lastUsed.set(sessionId, now);
        continue;
      }
      let usedAt = this.lastUsed.get(sessionId);
      if (usedAt === undefined) this.lastUsed.set(sessionId, usedAt = now);
      if (now - usedAt >= ttlMs) expired.push({ sessionId, runtime, usedAt });
    }
    const released: string[] = [];
    for (const { sessionId, runtime, usedAt } of expired) {
      // Earlier releases awaited; the session may have been used since.
      if (this.runtimes.get(sessionId) !== runtime || !this.releasable(sessionId, runtime)) continue;
      if (this.lastUsed.get(sessionId) !== usedAt) continue;
      this.runtimes.delete(sessionId);
      this.lastUsed.delete(sessionId);
      released.push(sessionId);
      const idleSeconds = Math.round((now - usedAt) / 1000);
      this.options.log?.(`[runtime] released idle ${sessionId} after ${idleSeconds}s; it rebuilds from its transcript on next use`);
      await runtime.dispose({ keepProviderState: true }).catch((error: unknown) => {
        this.options.log?.(`[runtime] releasing ${sessionId} failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
    return released;
  }

  private releasable(sessionId: string, runtime: R): boolean {
    return !this.holds.has(sessionId) && !runtime.getStatus().isRunning && !this.options.isPinned(sessionId, runtime);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}
