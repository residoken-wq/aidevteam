import { redact } from "@aidevteam/contracts";
import { Logger } from "@nestjs/common";
import type {
  NotificationRulesEvaluationSummary,
  NotificationRulesService,
} from "./notification-rules.service";

export const DEFAULT_NOTIFICATION_RULES_INTERVAL_MS = 300_000;
export const DEFAULT_NOTIFICATION_RULES_DRAIN_TIMEOUT_MS = 30_000;

export interface NotificationRulesLoopOptions {
  enabled?: boolean;
  intervalMs?: number;
  drainTimeoutMs?: number;
  initialDelayMs?: number;
}

const EMPTY_SUMMARY: NotificationRulesEvaluationSummary = {
  orgsEvaluated: 0,
  alertsEnqueued: 0,
  digestsEnqueued: 0,
  orgErrors: 0,
};

export class NotificationRulesLoop {
  private readonly logger = new Logger("NotificationRulesLoop");
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly drainTimeoutMs: number;
  private readonly initialDelayMs: number;

  private started = false;
  private stopping = false;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<NotificationRulesEvaluationSummary> | null = null;

  constructor(
    private readonly service: Pick<NotificationRulesService, "evaluateAll">,
    options?: NotificationRulesLoopOptions,
  ) {
    this.enabled = options?.enabled ?? false;
    this.intervalMs = options?.intervalMs ?? DEFAULT_NOTIFICATION_RULES_INTERVAL_MS;
    this.drainTimeoutMs = options?.drainTimeoutMs ?? DEFAULT_NOTIFICATION_RULES_DRAIN_TIMEOUT_MS;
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

  async runTick(): Promise<NotificationRulesEvaluationSummary> {
    if (this.inFlight) {
      return this.inFlight;
    }
    const p = (async () => {
      try {
        return await this.service.evaluateAll();
      } catch (err: unknown) {
        const msg = err instanceof Error ? redact(err.message) : "unknown error";
        this.logger.error(`notification rules tick error: ${msg}`);
        return EMPTY_SUMMARY;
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
