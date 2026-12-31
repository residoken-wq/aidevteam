import { Logger } from "@nestjs/common";
import { MockOutputSchema, redact, type RunStatus } from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import type { AppConfig } from "../config";
import type { WorkerConfig } from "../worker-config";
import { defaultMockRunner, type MockRunner } from "./mock-runner";
import { type ClaimedRun, RunQueue } from "./run-queue.service";

export interface ActiveJob {
  job: ClaimedRun;
  aborted: boolean;
  abortController: AbortController;
  promise: Promise<void>;
  /** Settles (never rejects) when the runner itself has returned, which after a timeout is later than the result. */
  runnerDone?: Promise<void>;
}

/** Longest wait for a timed-out runner to clean up: docker kill and rm (30 s each) plus removing the worktree. */
const RUNNER_STOP_GRACE_MS = 75_000;

/** The queue operations the worker loop needs: `RunQueue` (DB) locally, the Worker API client on the runner VPS (D6-4c). */
export type RunQueuePort = Pick<
  RunQueue,
  "registerInstance" | "stopInstance" | "claim" | "heartbeat" | "reapExpiredRuns" | "complete"
> & {
  /** Called once per claimed run when the worker is done with it, whatever the outcome (RUN-CANCEL-1). */
  releaseRun?(runId: string): void;
};

export type WorkerProcessConfig = Pick<
  WorkerConfig,
  "workerLabel" | "concurrency" | "heartbeatMs" | "leaseMs" | "runnerTimeoutMs"
>;

export class WorkerProcess {
  private readonly logger = new Logger("WorkerProcess");
  private readonly runQueue: RunQueuePort;
  private readonly runner: MockRunner;
  private readonly runnerStopGraceMs: number;
  private instanceId: string | null = null;
  private stopping = false;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private reaperTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private readonly activeJobs = new Map<string, ActiveJob>();

  constructor(
    pool: Pool | null,
    private readonly config: WorkerProcessConfig | WorkerConfig,
    options?: {
      runQueue?: RunQueuePort;
      runner?: MockRunner;
      runQueueConfig?: Pick<AppConfig, "workerApi">;
      /** Tests only. */
      runnerStopGraceMs?: number;
    },
  ) {
    if (!options?.runQueue && !pool) throw new Error("WorkerProcess needs a database pool or a run queue");
    this.runQueue = options?.runQueue ?? new RunQueue(pool!, options?.runQueueConfig);
    this.runner = options?.runner ?? defaultMockRunner;
    this.runnerStopGraceMs = options?.runnerStopGraceMs ?? RUNNER_STOP_GRACE_MS;
  }

  getInstanceId(): string | null {
    return this.instanceId;
  }

  getActiveJobCount(): number {
    return this.activeJobs.size;
  }

  async start(): Promise<string> {
    this.instanceId = await this.runQueue.registerInstance(
      this.config.workerLabel,
      this.config.concurrency,
    );
    this.logger.log(`Worker instance registered: ${this.instanceId} (${this.config.workerLabel})`);

    // Start heartbeat
    this.heartbeatTimer = setInterval(() => {
      this.tickHeartbeat().catch((err) => {
        this.logger.error(`Heartbeat error: ${err instanceof Error ? redact(err.message) : String(err)}`);
      });
    }, this.config.heartbeatMs);

    // Start reaper
    this.reaperTimer = setInterval(() => {
      this.tickReaper().catch((err) => {
        this.logger.error(`Reaper error: ${err instanceof Error ? redact(err.message) : String(err)}`);
      });
    }, this.config.heartbeatMs);

    // Start polling loop
    this.scheduleNextPoll(0);

    return this.instanceId;
  }

  private scheduleNextPoll(delayMs = 200): void {
    if (this.stopping) return;
    this.pollTimer = setTimeout(() => {
      this.pollAndClaim()
        .catch((err) => {
          this.logger.error(`Poll error: ${err instanceof Error ? redact(err.message) : String(err)}`);
        })
        .finally(() => {
          if (!this.stopping) {
            this.scheduleNextPoll();
          }
        });
    }, delayMs);
  }

  async pollAndClaim(): Promise<ClaimedRun | null> {
    if (this.stopping || !this.instanceId) return null;
    if (this.activeJobs.size >= this.config.concurrency) {
      return null;
    }

    const job = await this.runQueue.claim(
      this.instanceId,
      this.config.leaseMs,
      this.config.concurrency,
    );
    if (!job) return null;

    const activeJob: ActiveJob = {
      job,
      aborted: false,
      abortController: new AbortController(),
      promise: Promise.resolve(),
    };
    activeJob.promise = this.executeJob(activeJob)
      .catch(() => undefined)
      .then(() => this.waitForRunner(activeJob))
      .finally(() => {
        this.activeJobs.delete(job.id);
        // Not earlier (e.g. when the heartbeat reports the run lost): the runner may still look its run up while it
        // stops, and "run_not_held" there would hide the real reason.
        this.runQueue.releaseRun?.(job.id);
      });
    this.activeJobs.set(job.id, activeJob);

    return job;
  }

  /**
   * RUN-CANCEL-1: a timed-out run is completed right away, but its container and worktree are still being removed.
   * The slot stays taken (and `stop()` keeps draining) until that ends, for at most `runnerStopGraceMs`, because a
   * runner may be stuck in a call that ignores the abort.
   */
  private async waitForRunner(activeJob: ActiveJob): Promise<void> {
    if (!activeJob.runnerDone) return;
    let timer: NodeJS.Timeout | undefined;
    const grace = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.runnerStopGraceMs);
    });
    await Promise.race([activeJob.runnerDone, grace]);
    clearTimeout(timer);
  }

  async tickHeartbeat(): Promise<{ renewed: string[]; lost: string[] }> {
    if (!this.instanceId) return { renewed: [], lost: [] };
    const activeList = Array.from(this.activeJobs.values()).map((aj) => ({
      runId: aj.job.id,
      claimToken: aj.job.claimToken,
    }));
    const result = await this.runQueue.heartbeat(this.instanceId, activeList, this.config.leaseMs);
    for (const lostId of result.lost) {
      const active = this.activeJobs.get(lostId);
      if (active) {
        active.aborted = true;
        active.abortController.abort();
      }
    }
    return result;
  }

  async tickReaper(): Promise<void> {
    await this.runQueue.reapExpiredRuns();
  }

  async executeJob(activeJob: ActiveJob): Promise<{ applied: boolean; status?: RunStatus }> {
    const { job } = activeJob;
    let runnerResult: unknown;
    let runnerFailed = false;
    let errorCode: string | null = null;
    let summary = "";
    let log = "";

    const timeoutMs = this.config.runnerTimeoutMs;
    let timeoutTimer: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise((_, reject) => {
      timeoutTimer = setTimeout(() => reject(new Error("RUNNER_TIMEOUT")), timeoutMs);
    });

    try {
      const runnerPromise = this.runner.run({
        runId: job.id,
        attempt: job.attempt,
        signal: activeJob.abortController.signal,
      });
      activeJob.runnerDone = runnerPromise.then(
        () => undefined,
        () => undefined,
      );
      runnerResult = await Promise.race([runnerPromise, timeoutPromise]);
    } catch (err: unknown) {
      runnerFailed = true;
      if (err instanceof Error && err.message === "RUNNER_TIMEOUT") {
        errorCode = "timeout";
        summary = "Run timed out";
        log = "Execution exceeded configured timeout";
        // RUN-CANCEL-1: stop the runner before the result is recorded, so it starts no push or PR afterwards.
        // `aborted` stays false: unlike a lost run, this one is still ours to complete as FAILED.
        activeJob.abortController.abort();
      } else {
        errorCode = "runner_error";
        summary = err instanceof Error ? err.message : String(err);
        log = summary;
      }
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer);
    }

    if (activeJob.aborted) {
      // Run was lost during execution (cancelled or lease expired) — discard result without overwriting DB
      return { applied: false };
    }

    if (!runnerFailed) {
      const parsed = MockOutputSchema.safeParse(runnerResult);
      if (!parsed.success) {
        runnerFailed = true;
        errorCode = "invalid_output";
        summary = "Output failed schema validation";
        log = typeof runnerResult === "object" && runnerResult !== null ? JSON.stringify(runnerResult) : String(runnerResult);
      } else if (parsed.data.status !== "SUCCESS") {
        runnerFailed = true;
        errorCode = "run_failed";
        summary = parsed.data.summary;
        log = JSON.stringify(parsed.data);
      } else {
        summary = parsed.data.summary;
        log = JSON.stringify(parsed.data);
      }
    }

    const finalStatus: RunStatus = runnerFailed ? "FAILED" : "SUCCEEDED";
    const redactedSummary = redact(summary).slice(0, 2000);
    const redactedLog = redact(log).slice(0, 65536);

    const completeRes = await this.runQueue.complete(job.id, job.claimToken, {
      status: finalStatus,
      summary: redactedSummary,
      log: redactedLog,
      errorCode,
    });

    return completeRes;
  }

  async stop(drainTimeoutMs?: number): Promise<void> {
    this.stopping = true;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.reaperTimer) {
      clearInterval(this.reaperTimer);
      this.reaperTimer = null;
    }

    // Await active jobs up to drain timeout. The heartbeat keeps running while draining: without it
    // the leases of runs still in progress expire and another instance's reaper interrupts them.
    const timeout = drainTimeoutMs ?? this.config.runnerTimeoutMs + this.runnerStopGraceMs;
    const runningPromises = Array.from(this.activeJobs.values()).map((j) => j.promise);
    if (runningPromises.length > 0) {
      let drainTimer: NodeJS.Timeout | undefined;
      const drainLimit = new Promise((resolve) => {
        drainTimer = setTimeout(resolve, timeout);
      });
      await Promise.race([Promise.all(runningPromises), drainLimit]);
      if (drainTimer) clearTimeout(drainTimer);
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    if (this.instanceId) {
      await this.runQueue.stopInstance(this.instanceId).catch(() => undefined);
    }
    this.logger.log(`Worker instance stopped: ${this.instanceId}`);
  }
}
