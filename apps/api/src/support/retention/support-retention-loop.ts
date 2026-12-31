import { Logger } from "@nestjs/common";
import { redact } from "@aidevteam/contracts";
import type { SupportRetentionResult } from "@aidevteam/db";

/**
 * D-3 (D-2026-12-12-04): runs the support retention purge on a fixed interval inside the worker.
 * One run at a time; a failed run is logged (redacted) and retried at the next interval.
 * Logs carry counts and the cutoff only, never support content.
 */
export const DEFAULT_SUPPORT_RETENTION_INITIAL_DELAY_MS = 60_000;
export const DEFAULT_SUPPORT_RETENTION_DRAIN_TIMEOUT_MS = 30_000;

export type SupportRetentionRunner = () => Promise<SupportRetentionResult>;

export interface SupportRetentionLoopOptions {
  intervalMs: number;
  initialDelayMs?: number;
  drainTimeoutMs?: number;
}

export class SupportRetentionLoop {
  private readonly logger = new Logger("SupportRetentionLoop");
  private readonly intervalMs: number;
  private readonly initialDelayMs: number;
  private readonly drainTimeoutMs: number;
  private started = false;
  private stopping = false;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<SupportRetentionResult | null> | null = null;

  constructor(
    private readonly run: SupportRetentionRunner,
    options: SupportRetentionLoopOptions,
  ) {
    this.intervalMs = options.intervalMs;
    this.initialDelayMs = options.initialDelayMs ?? DEFAULT_SUPPORT_RETENTION_INITIAL_DELAY_MS;
    this.drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_SUPPORT_RETENTION_DRAIN_TIMEOUT_MS;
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

  async runTick(): Promise<SupportRetentionResult | null> {
    if (this.inFlight) return this.inFlight;
    const p = this.run()
      .then((r) => {
        const t = r.total;
        this.logger.log(
          `support retention run: cutoff=${r.cutoff} orgs=${Object.keys(r.byOrg).length} tickets=${t.tickets} ticket_task_links=${t.ticketTaskLinks} ticket_hotfix_links=${t.ticketHotfixLinks} severity_decisions=${t.severityDecisions} fix_verifications=${t.fixVerifications} messages=${t.messages} conversations=${t.conversations}`,
        );
        return r;
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? redact(err.message) : "unknown error";
        this.logger.error(`support retention run failed: ${msg}`);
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
