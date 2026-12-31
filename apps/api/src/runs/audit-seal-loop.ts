import { Logger } from "@nestjs/common";
import { AuditSealError, type AuditSealResult } from "@aidevteam/db";

/**
 * P1-08D: runs audit sealing on a fixed interval inside the worker, like WorkerInstanceRetentionLoop. One run at a
 * time; a failed run is logged and retried at the next interval. Stopping aborts between seals.
 */
export const DEFAULT_AUDIT_SEAL_INITIAL_DELAY_MS = 60_000;
export const DEFAULT_AUDIT_SEAL_DRAIN_TIMEOUT_MS = 30_000;

export type AuditSealRunner = (signal: AbortSignal) => Promise<AuditSealResult>;

export interface AuditSealLoopOptions {
  intervalMs: number;
  initialDelayMs?: number;
  drainTimeoutMs?: number;
}

export class AuditSealLoop {
  private readonly logger = new Logger("AuditSealLoop");
  private readonly intervalMs: number;
  private readonly initialDelayMs: number;
  private readonly drainTimeoutMs: number;
  private readonly abort = new AbortController();
  private started = false;
  private stopping = false;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<AuditSealResult | null> | null = null;

  constructor(
    private readonly run: AuditSealRunner,
    options: AuditSealLoopOptions,
  ) {
    this.intervalMs = options.intervalMs;
    this.initialDelayMs = options.initialDelayMs ?? DEFAULT_AUDIT_SEAL_INITIAL_DELAY_MS;
    this.drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_AUDIT_SEAL_DRAIN_TIMEOUT_MS;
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

  async runTick(): Promise<AuditSealResult | null> {
    if (this.inFlight) return this.inFlight;
    const p = this.run(this.abort.signal)
      .then((r) => {
        this.logger.log(
          `audit seal run: status=${r.status} seals=${r.seals} rows=${r.rows} more=${r.more}`,
        );
        return r;
      })
      .catch((err: unknown) => {
        // AuditSealError messages hold codes and ids only; any other message could quote row content.
        const msg = err instanceof AuditSealError ? err.message : "unexpected error";
        this.logger.error(`audit seal run failed: ${msg}`);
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
    this.abort.abort();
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
