import { redact } from "@aidevteam/contracts";
import { Logger } from "@nestjs/common";
import {
  DEFAULT_APPROVAL_VERIFY_BATCH_SIZE,
  type ApprovalVerifyService,
} from "./approval-verify.service";

export const DEFAULT_APPROVAL_VERIFY_INTERVAL_MS = 5_000;
export const DEFAULT_APPROVAL_VERIFY_DRAIN_TIMEOUT_MS = 30_000;

export interface ApprovalVerifyLoopOptions {
  enabled?: boolean;
  intervalMs?: number;
  batchSize?: number;
  drainTimeoutMs?: number;
  initialDelayMs?: number;
}

export class ApprovalVerifyLoop {
  private readonly logger = new Logger("ApprovalVerifyLoop");
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly batchSize: number;
  private readonly drainTimeoutMs: number;
  private readonly initialDelayMs: number;

  private started = false;
  private stopping = false;
  private recoveredOnStart = false;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<number> | null = null;

  constructor(
    private readonly service: Pick<ApprovalVerifyService, "processBatch" | "reapExpiredVerifications">,
    options?: ApprovalVerifyLoopOptions,
  ) {
    this.enabled = options?.enabled ?? true;
    this.intervalMs = options?.intervalMs ?? DEFAULT_APPROVAL_VERIFY_INTERVAL_MS;
    this.batchSize = options?.batchSize ?? DEFAULT_APPROVAL_VERIFY_BATCH_SIZE;
    this.drainTimeoutMs = options?.drainTimeoutMs ?? DEFAULT_APPROVAL_VERIFY_DRAIN_TIMEOUT_MS;
    this.initialDelayMs = options?.initialDelayMs ?? 0;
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

  private scheduleNext(delayMs: number): void {
    if (this.stopping || !this.started) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runTick().finally(() => {
        if (!this.stopping && this.started) {
          this.scheduleNext(this.intervalMs);
        }
      });
    }, delayMs);
  }

  async runTick(): Promise<number> {
    if (this.inFlight) {
      return this.inFlight;
    }
    const p = (async () => {
      try {
        if (!this.recoveredOnStart) {
          this.recoveredOnStart = true;
          await this.service.reapExpiredVerifications("interrupted");
        } else {
          await this.service.reapExpiredVerifications("lease_expired");
        }
        return await this.service.processBatch(this.batchSize);
      } catch (err: unknown) {
        const msg = err instanceof Error ? redact(err.message) : "unknown error";
        this.logger.error(`approval verify tick error: ${msg}`);
        return 0;
      } finally {
        this.inFlight = null;
      }
    })();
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
