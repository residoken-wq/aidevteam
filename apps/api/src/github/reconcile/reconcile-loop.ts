import { Logger } from "@nestjs/common";
import { redact } from "@aidevteam/contracts";
import type { GithubReconcileService, ReconcileRunSummary } from "./reconcile.service";

export const DEFAULT_GITHUB_RECONCILE_INTERVAL_MS = 900_000;
export const DEFAULT_GITHUB_RECONCILE_DRAIN_TIMEOUT_MS = 30_000;

export interface GithubReconcileLoopOptions {
  enabled?: boolean;
  intervalMs?: number;
  drainTimeoutMs?: number;
  initialDelayMs?: number;
  now?: () => number;
}

export class GithubReconcileLoop {
  private readonly logger = new Logger("GithubReconcileLoop");
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly drainTimeoutMs: number;
  private readonly initialDelayMs: number;
  private readonly now: () => number;

  private started = false;
  private stopping = false;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<ReconcileRunSummary | null> | null = null;

  constructor(
    private readonly service: Pick<GithubReconcileService, "runOnce">,
    options?: GithubReconcileLoopOptions,
  ) {
    this.enabled = options?.enabled ?? true;
    this.intervalMs = options?.intervalMs ?? DEFAULT_GITHUB_RECONCILE_INTERVAL_MS;
    this.drainTimeoutMs = options?.drainTimeoutMs ?? DEFAULT_GITHUB_RECONCILE_DRAIN_TIMEOUT_MS;
    this.initialDelayMs = options?.initialDelayMs ?? 0;
    this.now = options?.now ?? Date.now;
  }

  isRunning(): boolean {
    return this.started && !this.stopping;
  }

  start(): boolean {
    if (!this.enabled || this.started || this.stopping) {
      return false;
    }
    this.started = true;
    this.scheduleNext(this.initialDelayMs);
    return true;
  }

  computeNextDelayMs(summary: ReconcileRunSummary | null): number {
    if (!summary?.rateLimited || !summary.rateLimitResetAt) {
      return this.intervalMs;
    }
    const untilResetMs = Math.max(0, summary.rateLimitResetAt.getTime() - this.now());
    // Wait until rate-limit reset, bounded by at most one extra reconcile cycle.
    return Math.min(Math.max(this.intervalMs, untilResetMs), this.intervalMs * 2);
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopping || !this.started) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runTick().then((summary) => {
        if (!this.stopping && this.started) {
          this.scheduleNext(this.computeNextDelayMs(summary));
        }
      });
    }, delayMs);
  }

  async runTick(): Promise<ReconcileRunSummary | null> {
    if (this.inFlight) {
      return this.inFlight;
    }
    const p = this.service
      .runOnce()
      .catch((err: unknown) => {
        const msg = err instanceof Error ? redact(err.message) : "unknown error";
        this.logger.error(`GitHub reconcile tick error: ${msg}`);
        return null;
      })
      .finally(() => {
        this.inFlight = null;
      });
    this.inFlight = p;
    return p;
  }

  async stop(drainTimeoutMs?: number): Promise<{ drained: boolean }> {
    this.stopping = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    if (!this.inFlight) {
      this.started = false;
      return { drained: true };
    }

    const timeout = drainTimeoutMs ?? this.drainTimeoutMs;
    let drained = false;
    let drainTimer: NodeJS.Timeout | undefined;
    try {
      const donePromise = this.inFlight.then(() => {
        drained = true;
      });
      const timeoutPromise = new Promise<void>((resolve) => {
        drainTimer = setTimeout(resolve, timeout);
      });
      await Promise.race([donePromise, timeoutPromise]);
    } finally {
      if (drainTimer) clearTimeout(drainTimer);
      this.started = false;
    }
    return { drained };
  }
}
