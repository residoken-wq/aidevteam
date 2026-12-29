import { Logger } from "@nestjs/common";
import { redact } from "@aidevteam/contracts";
import type { WorkerInstanceRetentionResult } from "@aidevteam/db";

/**
 * OPS-21 (D-2026-12-29-04, KI-031): runs the stale worker_instances retention purge on a fixed
 * interval inside the worker. One run at a time; a failed run is logged (redacted) and retried at
 * the next interval. Logs carry counts and the cutoff only, never worker labels or IDs.
 */
export const DEFAULT_WORKER_INSTANCE_RETENTION_INITIAL_DELAY_MS = 60_000;
export const DEFAULT_WORKER_INSTANCE_RETENTION_DRAIN_TIMEOUT_MS = 30_000;

export type WorkerInstanceRetentionRunner = () => Promise<WorkerInstanceRetentionResult>;

export interface WorkerInstanceRetentionLoopOptions {
  intervalMs: number;
  initialDelayMs?: number;
  drainTimeoutMs?: number;
}

export class WorkerInstanceRetentionLoop {
  private readonly logger = new Logger("WorkerInstanceRetentionLoop");
  private readonly intervalMs: number;
  private readonly initialDelayMs: number;
  private readonly drainTimeoutMs: number;
  private started = false;
  private stopping = false;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<WorkerInstanceRetentionResult | null> | null = null;

  constructor(
    private readonly run: WorkerInstanceRetentionRunner,
    options: WorkerInstanceRetentionLoopOptions,
  ) {
    this.intervalMs = options.intervalMs;
    this.initialDelayMs = options.initialDelayMs ?? DEFAULT_WORKER_INSTANCE_RETENTION_INITIAL_DELAY_MS;
    this.drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_WORKER_INSTANCE_RETENTION_DRAIN_TIMEOUT_MS;
  }

  start(): boolean {
    if (this.started || this.stopping) return false;
    this.started = true;
    this.scheduleNext(this.initialDelayMs);
    return true;
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopping || !this.started) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runTick().then(() => this.scheduleNext(this.intervalMs));
    }, delayMs);
  }

  async runTick(): Promise<WorkerInstanceRetentionResult | null> {
    if (this.inFlight) return this.inFlight;
    const p = this.run()
      .then((r) => {
        this.logger.log(
          `worker instance retention run: cutoff=${r.cutoff} deleted=${r.deleted} skipped=${r.skipped}`,
        );
        return r;
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? redact(err.message) : "unknown error";
        this.logger.error(`worker instance retention run failed: ${msg}`);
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
    const inFlight = this.inFlight;
    if (!inFlight) {
      this.started = false;
      return { drained: true };
    }
    let drained = false;
    let drainTimer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        inFlight.then(() => {
          drained = true;
        }),
        new Promise<void>((resolve) => {
          drainTimer = setTimeout(resolve, drainTimeoutMs ?? this.drainTimeoutMs);
        }),
      ]);
    } finally {
      if (drainTimer) clearTimeout(drainTimer);
      this.started = false;
    }
    return { drained };
  }
}
