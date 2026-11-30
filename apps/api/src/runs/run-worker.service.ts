import { Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { MockOutputSchema, redact, type RunStatus } from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { writeAudit } from "../audit";
import type { AppConfig } from "../config";
import { APP_CONFIG, DB_POOL, MOCK_RUNNER } from "../tokens";
import type { MockRunner } from "./mock-runner";
import { RunQueue } from "./run-queue.service";

@Injectable()
export class RunWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer: NodeJS.Timeout | null = null;
  private runningTick = false;

  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(MOCK_RUNNER) private readonly mockRunner: MockRunner,
    private readonly runQueue: RunQueue,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      // Interrupted recovery on startup:
      // (a) Leased runs belonging to stopped/expired instances are reaped by the background reaper
      //     once lease_expires_at < now() without killing runs of other active instances.
      // (b) Unleased runs (in-process legacy/mock worker where lease_expires_at IS NULL)
      //     are recovered to INTERRUPTED here on startup as before.
      const interrupted = await this.pool.query<{ id: string; org_id: string; task_number: number }>(
        `UPDATE agent_runs r
            SET status = 'INTERRUPTED',
                finished_at = now(),
                error_code = 'interrupted'
           FROM tasks t
          WHERE r.task_id = t.id
            AND r.org_id = t.org_id
            AND r.status = 'RUNNING'
            AND r.lease_expires_at IS NULL
          RETURNING r.id, r.org_id, t.number AS task_number`,
      );
      for (const row of interrupted.rows) {
        await writeAudit(this.pool, {
          orgId: row.org_id,
          action: "run.finished",
          targetType: "agent_run",
          targetId: row.id,
          metadata: {
            runId: row.id,
            taskNumber: row.task_number,
            from: "RUNNING",
            to: "INTERRUPTED",
          },
        });
      }
    } catch {
      // Database may be down or unreachable at bootstrap (e.g. unit testing /health/live)
    }

    if (this.config.mockWorkerEnabled) {
      this.timer = setInterval(() => {
        if (!this.runningTick) {
          this.runningTick = true;
          this.tick()
            .catch(() => undefined)
            .finally(() => {
              this.runningTick = false;
            });
        }
      }, 1000);
    }
  }

  onApplicationShutdown(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<{ processed: boolean; runId?: string; status?: RunStatus }> {
    const job = await this.runQueue.claim();
    if (!job) {
      return { processed: false };
    }

    let runnerResult: unknown;
    let runnerFailed = false;
    let errorCode: string | null = null;
    let summary = "";
    let log = "";

    const timeoutMs = this.config.runnerTimeoutMs ?? 30_000;
    let timeoutTimer: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise((_, reject) => {
      timeoutTimer = setTimeout(() => reject(new Error("RUNNER_TIMEOUT")), timeoutMs);
    });

    try {
      const runnerPromise = this.mockRunner.run({ runId: job.id, attempt: job.attempt });
      runnerResult = await Promise.race([runnerPromise, timeoutPromise]);
    } catch (err: unknown) {
      runnerFailed = true;
      if (err instanceof Error && err.message === "RUNNER_TIMEOUT") {
        errorCode = "timeout";
        summary = "Run timed out";
        log = "Execution exceeded configured timeout";
      } else {
        errorCode = "runner_error";
        // Message only: stack traces expose internal paths and are readable by viewers (run:read).
        summary = err instanceof Error ? err.message : String(err);
        log = summary;
      }
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer);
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

    if (completeRes.applied) {
      return { processed: true, runId: job.id, status: finalStatus };
    }

    return { processed: true, runId: job.id, status: "CANCELLED" };
  }
}
