import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  buildAgentPrompt,
  deriveFixLoopState,
  PrReviewAcceptanceItemSchema,
  PrReviewFindingSchema,
  redact,
  TaskContractSchema,
  type FixLoopEscalationReason,
  type PrReviewStatus,
  type PrReviewVerdict,
  type ReviewFeedbackPromptInput,
  type Run,
  type RunStatus,
  type TaskPrFixLoop,
} from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";
import { z } from "zod";
import { writeAudit } from "../audit";
import type { AppConfig } from "../config";
import { verifyProjectScope } from "../rbac/project-scope";
import { APP_CONFIG, DB_POOL } from "../tokens";
import { RunDispatchService, type RunRow, SELECT_RUN, toRunDto } from "./run-dispatch.service";

const FindingsArraySchema = z.array(PrReviewFindingSchema);
const AcceptanceArraySchema = z.array(PrReviewAcceptanceItemSchema);

export interface RecordEscalationParams {
  orgId: string;
  taskId: string;
  repoId: number;
  prNumber: number;
  reviewId: string;
  reason: FixLoopEscalationReason;
  attemptsUsed: number;
  maxAttempts: number;
  actorUserId?: string | null;
  actorGithubUserId?: number | null;
  requestId?: string | null;
}

/**
 * Idempotently record a fix-loop escalation and emit `fix_loop.escalated` once per review.
 */
export async function recordFixLoopEscalation(
  client: PoolClient,
  params: RecordEscalationParams,
): Promise<boolean> {
  const ins = await client.query<{ id: string }>(
    `INSERT INTO fix_loop_escalations (org_id, task_id, repo_id, pr_number, review_id, reason)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (task_id, repo_id, pr_number, review_id) DO NOTHING
     RETURNING id`,
    [params.orgId, params.taskId, params.repoId, params.prNumber, params.reviewId, params.reason],
  );
  if (ins.rows.length === 0) {
    return false;
  }

  await writeAudit(client, {
    action: "fix_loop.escalated",
    orgId: params.orgId,
    actorUserId: params.actorUserId ?? null,
    actorGithubUserId: params.actorGithubUserId ?? null,
    targetType: "fix_loop_escalation",
    targetId: ins.rows[0]!.id,
    requestId: params.requestId ?? null,
    metadata: {
      taskId: params.taskId,
      repoId: params.repoId,
      prNumber: params.prNumber,
      reviewId: params.reviewId,
      reason: params.reason,
      attemptsUsed: params.attemptsUsed,
      maxAttempts: params.maxAttempts,
    },
  });
  return true;
}

/**
 * Count all fix runs (regardless of status) pointing to any review of (task_id, repo_id, pr_number) in org.
 */
export async function countFixLoopAttempts(
  db: Pool | PoolClient,
  params: { orgId: string; taskId: string; repoId: number; prNumber: number },
): Promise<number> {
  const res = await db.query<{ count: number }>(
    `SELECT COUNT(ar.id)::int AS count
       FROM agent_runs ar
       JOIN pr_reviews pr
         ON pr.id = ar.fix_review_id
        AND pr.org_id = ar.org_id
      WHERE ar.org_id = $1
        AND ar.task_id = $2
        AND pr.task_id = $2
        AND pr.repo_id = $3
        AND pr.pr_number = $4`,
    [params.orgId, params.taskId, params.repoId, params.prNumber],
  );
  return res.rows[0]?.count ?? 0;
}

/**
 * Fetch sanitized, redacted review feedback by `fix_review_id` (scoped to orgId) for coding adapters.
 * Never returns author login, email, or user IDs.
 */
export async function getReviewFeedbackByFixReviewId(
  db: Pool | PoolClient,
  orgId: string,
  fixReviewId: string,
): Promise<ReviewFeedbackPromptInput | null> {
  const res = await db.query<{
    status: PrReviewStatus;
    verdict: PrReviewVerdict | null;
    findings: unknown;
    acceptance: unknown;
  }>(
    `SELECT status, verdict, findings, acceptance
       FROM pr_reviews
      WHERE id = $1 AND org_id = $2`,
    [fixReviewId, orgId],
  );
  const row = res.rows[0];
  if (!row || row.status !== "completed" || row.verdict === null) {
    return null;
  }

  const parsedFindings = FindingsArraySchema.safeParse(row.findings);
  const parsedAcceptance = AcceptanceArraySchema.safeParse(row.acceptance);

  return {
    verdict: row.verdict,
    findings: (parsedFindings.success ? parsedFindings.data : []).map((f) => ({
      severity: f.severity,
      ...(f.file !== undefined ? { file: redact(f.file) } : {}),
      ...(f.line !== undefined ? { line: f.line } : {}),
      text: redact(f.text),
    })),
    acceptance: (parsedAcceptance.success ? parsedAcceptance.data : []).map((a) => ({
      id: redact(a.id),
      result: a.result,
      note: redact(a.note),
    })),
  };
}

/**
 * Build an agent prompt for a run (used by coding adapters, never by mock runner).
 * If the run has `fix_review_id`, loads redacted review feedback for that org and embeds it in the untrusted data block.
 */
export async function buildPromptForRun(
  db: Pool | PoolClient,
  orgId: string,
  runId: string,
): Promise<string | null> {
  const res = await db.query<{
    fix_review_id: string | null;
    task_number: number;
    task_title: string;
    task_description: string | null;
    task_contract: unknown;
  }>(
    `SELECT r.fix_review_id,
            t.number AS task_number,
            t.title AS task_title,
            t.description AS task_description,
            t.contract AS task_contract
       FROM agent_runs r
       JOIN tasks t ON t.id = r.task_id AND t.org_id = r.org_id
      WHERE r.id = $1 AND r.org_id = $2`,
    [runId, orgId],
  );
  const row = res.rows[0];
  if (!row) return null;

  const parsedContract = TaskContractSchema.safeParse(row.task_contract);
  const contract = parsedContract.success ? parsedContract.data : null;
  const reviewFeedback = row.fix_review_id
    ? await getReviewFeedbackByFixReviewId(db, orgId, row.fix_review_id)
    : null;

  return buildAgentPrompt(
    {
      number: row.task_number,
      title: row.task_title,
      description: row.task_description,
    },
    contract,
    reviewFeedback,
  );
}

export interface RequestFixParams {
  orgId: string;
  userId: string;
  githubUserId: number;
  roles: readonly string[];
  projectSlug: string;
  taskNumber: number;
  reviewId: string;
  workerSlug: string;
  requestId?: string | null;
}

@Injectable()
export class FixLoopService {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runDispatchService: RunDispatchService,
  ) {}

  getMaxAttempts(): number {
    return this.config.fixLoopMaxAttempts ?? 2;
  }

  async requestFix(params: RequestFixParams): Promise<{ run: Run; created: boolean }> {
    const maxAttempts = this.getMaxAttempts();
    const client = await this.pool.connect();
    let settled = false;
    try {
      await client.query("BEGIN");

      const project = await verifyProjectScope({
        pool: client,
        orgId: params.orgId,
        userId: params.userId,
        roles: params.roles,
        requiredAccess: "write",
        projectSlug: params.projectSlug,
      });

      const revRes = await client.query<{
        id: string;
        task_id: string;
        repo_id: string;
        pr_number: number;
        head_sha: string | null;
        status: PrReviewStatus;
        verdict: PrReviewVerdict | null;
        task_number: number;
        task_status: string;
        current_pr_head_sha: string | null;
      }>(
        `SELECT r.id,
                r.task_id,
                r.repo_id::text AS repo_id,
                r.pr_number,
                r.head_sha,
                r.status,
                r.verdict,
                t.number AS task_number,
                t.status AS task_status,
                gpr.head_sha AS current_pr_head_sha
           FROM pr_reviews r
           JOIN tasks t
             ON t.id = r.task_id
            AND t.org_id = r.org_id
            AND t.project_id = r.project_id
           LEFT JOIN github_pull_requests gpr
             ON gpr.repo_id = r.repo_id
            AND gpr.number = r.pr_number
          WHERE r.id = $1
            AND r.org_id = $2
            AND r.project_id = $3
            AND t.number = $4`,
        [params.reviewId, params.orgId, project.id, params.taskNumber],
      );
      const rev = revRes.rows[0];
      if (!rev) {
        await client.query("ROLLBACK");
        settled = true;
        throw new NotFoundException({ statusCode: 404, message: "review_not_found" });
      }

      const repoId = Number(rev.repo_id);

      // Serialize concurrent fix requests for the same task + repo + PR
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('fix_loop:' || $1::text || ':' || $2::text || ':' || $3::text))",
        [rev.task_id, String(repoId), String(rev.pr_number)],
      );

      if (rev.status !== "completed" || rev.verdict !== "CHANGES_REQUIRED") {
        await client.query("ROLLBACK");
        settled = true;
        throw new ConflictException({ statusCode: 409, message: "review_not_fixable" });
      }

      if (rev.head_sha === null || rev.current_pr_head_sha === null || rev.head_sha !== rev.current_pr_head_sha) {
        await client.query("ROLLBACK");
        settled = true;
        throw new ConflictException({ statusCode: 409, message: "review_stale" });
      }

      // If an active fix run already exists for this review, return it with 200 (idempotent)
      const activeRes = await client.query<{ id: string }>(
        `SELECT id
           FROM agent_runs
          WHERE org_id = $1
            AND fix_review_id = $2
            AND status IN ('QUEUED', 'RUNNING')
          LIMIT 1`,
        [params.orgId, params.reviewId],
      );
      if (activeRes.rows.length > 0) {
        const fetchRes = await client.query<RunRow>(
          `${SELECT_RUN} WHERE r.id = $1 AND r.org_id = $2`,
          [activeRes.rows[0]!.id, params.orgId],
        );
        await client.query("COMMIT");
        settled = true;
        return { run: toRunDto(fetchRes.rows[0]!), created: false };
      }

      const attemptsUsed = await countFixLoopAttempts(client, {
        orgId: params.orgId,
        taskId: rev.task_id,
        repoId,
        prNumber: rev.pr_number,
      });

      if (attemptsUsed >= maxAttempts) {
        await recordFixLoopEscalation(client, {
          orgId: params.orgId,
          taskId: rev.task_id,
          repoId,
          prNumber: rev.pr_number,
          reviewId: params.reviewId,
          reason: "max_attempts",
          attemptsUsed,
          maxAttempts,
          actorUserId: params.userId,
          actorGithubUserId: params.githubUserId,
          requestId: params.requestId ?? null,
        });
        await client.query("COMMIT");
        settled = true;
        throw new ConflictException({ statusCode: 409, message: "fix_loop_exhausted" });
      }

      // Check if a SUCCEEDED fix run already exists for this exact review
      const succeededRes = await client.query<{ id: string }>(
        `SELECT id
           FROM agent_runs
          WHERE org_id = $1
            AND fix_review_id = $2
            AND status = 'SUCCEEDED'
          LIMIT 1`,
        [params.orgId, params.reviewId],
      );
      if (succeededRes.rows.length > 0) {
        await client.query("ROLLBACK");
        settled = true;
        throw new ConflictException({ statusCode: 409, message: "review_already_fixed" });
      }

      // Transition IN_REVIEW -> IN_PROGRESS inside the same transaction with user as actor
      if (rev.task_status === "IN_REVIEW") {
        const transRes = await client.query<{ id: string }>(
          `UPDATE tasks
              SET status = 'IN_PROGRESS',
                  updated_at = now()
            WHERE org_id = $1 AND id = $2 AND status = 'IN_REVIEW'
           RETURNING id`,
          [params.orgId, rev.task_id],
        );
        if (transRes.rowCount === 0) {
          await client.query("ROLLBACK");
          settled = true;
          throw new ConflictException({ statusCode: 409, message: "task_status_changed" });
        }
        await writeAudit(client, {
          action: "task.transitioned",
          orgId: params.orgId,
          actorUserId: params.userId,
          actorGithubUserId: params.githubUserId,
          targetType: "task",
          targetId: rev.task_id,
          requestId: params.requestId ?? null,
          metadata: {
            project: project.slug,
            number: String(rev.task_number),
            from: "IN_REVIEW",
            to: "IN_PROGRESS",
          },
        });
      }

      // Reuse shared dispatch gate & run creation logic
      const dispatched = await this.runDispatchService.dispatchInTransaction(client, {
        orgId: params.orgId,
        userId: params.userId,
        githubUserId: params.githubUserId,
        roles: params.roles,
        projectSlug: params.projectSlug,
        taskNumber: params.taskNumber,
        workerSlug: params.workerSlug,
        fixReviewId: params.reviewId,
        requestId: params.requestId ?? null,
      });

      const attemptNumber = attemptsUsed + 1;
      await writeAudit(client, {
        action: "fix_loop.fix_requested",
        orgId: params.orgId,
        actorUserId: params.userId,
        actorGithubUserId: params.githubUserId,
        targetType: "agent_run",
        targetId: dispatched.run.id,
        requestId: params.requestId ?? null,
        metadata: {
          taskId: rev.task_id,
          taskNumber: rev.task_number,
          repoId,
          prNumber: rev.pr_number,
          reviewId: params.reviewId,
          runId: dispatched.run.id,
          attemptNumber,
          maxAttempts,
          attemptLabel: `${attemptNumber}/${maxAttempts}`,
        },
      });

      await client.query("COMMIT");
      settled = true;
      return dispatched;
    } catch (err) {
      if (!settled) {
        await client.query("ROLLBACK").catch(() => undefined);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async getPrFixLoopsForTask(params: {
    orgId: string;
    projectId: string;
    taskId: string;
  }): Promise<TaskPrFixLoop[]> {
    const maxAttempts = this.getMaxAttempts();

    // All PRs linked to this task or having reviews for this task
    const prsRes = await this.pool.query<{ repo_id: string; pr_number: number }>(
      `SELECT DISTINCT repo_id::text AS repo_id, pr_number
         FROM (
           SELECT repo_id, pr_number
             FROM task_pull_requests
            WHERE org_id = $1 AND project_id = $2 AND task_id = $3
           UNION
           SELECT repo_id, pr_number
             FROM pr_reviews
            WHERE org_id = $1 AND project_id = $2 AND task_id = $3
         ) prs
        ORDER BY repo_id ASC, pr_number DESC`,
      [params.orgId, params.projectId, params.taskId],
    );

    if (prsRes.rows.length === 0) {
      return [];
    }

    const latestRes = await this.pool.query<{
      id: string;
      repo_id: string;
      pr_number: number;
      status: PrReviewStatus;
      verdict: PrReviewVerdict | null;
      stale: boolean;
    }>(
      `SELECT DISTINCT ON (r.repo_id, r.pr_number)
              r.id,
              r.repo_id::text AS repo_id,
              r.pr_number,
              r.status,
              r.verdict,
              (r.head_sha IS NOT NULL AND gpr.head_sha IS NOT NULL AND r.head_sha <> gpr.head_sha) AS stale
         FROM pr_reviews r
         LEFT JOIN github_pull_requests gpr
           ON gpr.repo_id = r.repo_id
          AND gpr.number = r.pr_number
        WHERE r.org_id = $1
          AND r.project_id = $2
          AND r.task_id = $3
        ORDER BY r.repo_id, r.pr_number, r.requested_at DESC, r.id DESC`,
      [params.orgId, params.projectId, params.taskId],
    );

    const latestByKey = new Map<string, (typeof latestRes.rows)[number]>();
    for (const row of latestRes.rows) {
      latestByKey.set(`${row.repo_id}:${row.pr_number}`, row);
    }

    const attemptsRes = await this.pool.query<{
      repo_id: string;
      pr_number: number;
      attempts_used: number;
    }>(
      `SELECT pr.repo_id::text AS repo_id,
              pr.pr_number,
              COUNT(ar.id)::int AS attempts_used
         FROM agent_runs ar
         JOIN pr_reviews pr
           ON pr.id = ar.fix_review_id
          AND pr.org_id = ar.org_id
        WHERE ar.org_id = $1
          AND ar.task_id = $2
          AND pr.task_id = $2
        GROUP BY pr.repo_id, pr.pr_number`,
      [params.orgId, params.taskId],
    );

    const attemptsByKey = new Map<string, number>();
    for (const row of attemptsRes.rows) {
      attemptsByKey.set(`${row.repo_id}:${row.pr_number}`, row.attempts_used);
    }

    const activeRunsRes = await this.pool.query<{
      id: string;
      status: RunStatus;
      fix_review_id: string;
      repo_id: string;
      pr_number: number;
    }>(
      `SELECT DISTINCT ON (pr.repo_id, pr.pr_number)
              ar.id,
              ar.status,
              ar.fix_review_id,
              pr.repo_id::text AS repo_id,
              pr.pr_number
         FROM agent_runs ar
         JOIN pr_reviews pr
           ON pr.id = ar.fix_review_id
          AND pr.org_id = ar.org_id
        WHERE ar.org_id = $1
          AND ar.task_id = $2
          AND pr.task_id = $2
          AND ar.status IN ('QUEUED', 'RUNNING', 'SUCCEEDED')
        ORDER BY pr.repo_id,
                 pr.pr_number,
                 CASE WHEN ar.status IN ('QUEUED', 'RUNNING') THEN 0 ELSE 1 END ASC,
                 ar.queued_at DESC,
                 ar.id DESC`,
      [params.orgId, params.taskId],
    );

    const activeRunByKey = new Map<string, (typeof activeRunsRes.rows)[number]>();
    for (const row of activeRunsRes.rows) {
      activeRunByKey.set(`${row.repo_id}:${row.pr_number}`, row);
    }

    return prsRes.rows.map((prRow) => {
      const key = `${prRow.repo_id}:${prRow.pr_number}`;
      const latest = latestByKey.get(key) ?? null;
      const attemptsUsed = attemptsByKey.get(key) ?? 0;
      const activeRun = activeRunByKey.get(key) ?? null;

      const fixLoop = deriveFixLoopState({
        latestReview: latest
          ? {
              id: latest.id,
              status: latest.status,
              verdict: latest.verdict,
              stale: Boolean(latest.stale),
            }
          : null,
        attemptsUsed,
        maxAttempts,
        activeFixRun: activeRun
          ? {
              id: activeRun.id,
              status: activeRun.status,
              fixReviewId: activeRun.fix_review_id,
            }
          : null,
      });

      return {
        repoId: Number(prRow.repo_id),
        prNumber: prRow.pr_number,
        latestReviewId: latest ? latest.id : null,
        activeFixRunId:
          activeRun &&
          (activeRun.status === "QUEUED" ||
            activeRun.status === "RUNNING" ||
            (latest && activeRun.fix_review_id === latest.id))
            ? activeRun.id
            : null,
        fixLoop,
      };
    });
  }
}
