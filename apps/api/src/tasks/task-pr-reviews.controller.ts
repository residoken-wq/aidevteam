import {
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import {
  PrReviewAcceptanceItemSchema,
  PrReviewFindingSchema,
  redact,
  SlugSchema,
  type PrReview,
  type PrReviewStatus,
  type PrReviewVerdict,
  type TaskPrReviewsResponse,
} from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";
import type { Request, Response } from "express";
import { z } from "zod";
import { writeAudit } from "../audit";
import type { AppConfig } from "../config";
import { RateLimitService, type RateLimitRule } from "../rate-limit";
import { getAuth, getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { hasOrgWideAccess, verifyProjectScope } from "../rbac/project-scope";
import { APP_CONFIG, DB_POOL } from "../tokens";

const NUMBER_RE = /^[1-9][0-9]{0,8}$/;
const REPO_ID_RE = /^[1-9][0-9]{0,17}$/;

export const PR_REVIEW_RATE_LIMIT: RateLimitRule = {
  scope: "tasks.pr_review",
  limit: 10,
  windowSeconds: 3600,
};

interface PrReviewRow {
  id: string;
  repo_id: string;
  repo_full_name: string | null;
  pr_number: number;
  head_sha: string | null;
  base_sha: string | null;
  status: PrReviewStatus;
  verdict: PrReviewVerdict | null;
  inconclusive_reason: string | null;
  findings: unknown;
  acceptance: unknown;
  summary: string | null;
  truncated: boolean;
  model: string | null;
  requested_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
  stale: boolean;
}

const FindingsArraySchema = z.array(PrReviewFindingSchema);
const AcceptanceArraySchema = z.array(PrReviewAcceptanceItemSchema);

function toDto(row: PrReviewRow): PrReview {
  const parsedFindings = FindingsArraySchema.safeParse(row.findings);
  const parsedAcceptance = AcceptanceArraySchema.safeParse(row.acceptance);

  const findings = (parsedFindings.success ? parsedFindings.data : []).map((f) => ({
    ...f,
    ...(f.file !== undefined ? { file: redact(f.file) } : {}),
    text: redact(f.text),
  }));

  const acceptance = (parsedAcceptance.success ? parsedAcceptance.data : []).map((a) => ({
    ...a,
    note: redact(a.note),
  }));

  return {
    id: row.id,
    repoId: Number(row.repo_id),
    repoFullName: row.repo_full_name ?? String(row.repo_id),
    prNumber: row.pr_number,
    headSha: row.head_sha,
    baseSha: row.base_sha,
    status: row.status,
    verdict: row.verdict,
    inconclusiveReason: row.inconclusive_reason,
    findings,
    acceptance,
    summary: row.summary !== null ? redact(row.summary) : null,
    truncated: row.truncated,
    model: row.model,
    requestedAt: row.requested_at.toISOString(),
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
    stale: Boolean(row.stale),
  };
}

const SELECT_PR_REVIEW = `
  SELECT r.id,
         r.repo_id::text AS repo_id,
         gr.full_name AS repo_full_name,
         r.pr_number,
         r.head_sha,
         r.base_sha,
         r.status,
         r.verdict,
         r.inconclusive_reason,
         r.findings,
         r.acceptance,
         r.summary,
         r.truncated,
         r.model,
         r.requested_at,
         r.started_at,
         r.completed_at,
         (r.head_sha IS NOT NULL AND gpr.head_sha IS NOT NULL AND r.head_sha <> gpr.head_sha) AS stale
    FROM pr_reviews r
    LEFT JOIN github_repositories gr ON gr.id = r.repo_id
    LEFT JOIN github_pull_requests gpr ON gpr.repo_id = r.repo_id AND gpr.number = r.pr_number
`;

@Controller("projects/:projectSlug/tasks/:number")
export class TaskPrReviewsController {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly rateLimit: RateLimitService,
  ) {}

  @RequirePermission("task:read")
  @Get("reviews")
  async list(
    @Req() req: Request,
    @Param("projectSlug") projectSlug: string,
    @Param("number") numberStr: string,
  ): Promise<TaskPrReviewsResponse> {
    if (!SlugSchema.safeParse(projectSlug).success || !NUMBER_RE.test(numberStr)) {
      throw new NotFoundException();
    }
    const taskNumber = Number(numberStr);
    const org = getOrg(req);
    const auth = getAuth(req);

    const project = await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "read",
      projectSlug,
    });

    const taskRes = await this.pool.query<{ id: string }>(
      "SELECT id FROM tasks WHERE org_id = $1 AND project_id = $2 AND number = $3",
      [org.orgId, project.id, taskNumber],
    );
    const task = taskRes.rows[0];
    if (!task) {
      throw new NotFoundException();
    }

    const res = await this.pool.query<PrReviewRow>(
      `${SELECT_PR_REVIEW}
        WHERE r.org_id = $1
          AND r.project_id = $2
          AND r.task_id = $3
        ORDER BY r.requested_at DESC, r.id DESC
        LIMIT 20`,
      [org.orgId, project.id, task.id],
    );

    return {
      items: res.rows.map(toDto),
      claudePrReviewEnabled: Boolean(this.config.claudePrReview?.enabled),
    };
  }

  @RequirePermission("task:write")
  @Post("pull-requests/:repoId/:prNumber/reviews")
  async requestReview(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param("projectSlug") projectSlug: string,
    @Param("number") numberStr: string,
    @Param("repoId") repoIdStr: string,
    @Param("prNumber") prNumberStr: string,
  ): Promise<PrReview> {
    if (
      !SlugSchema.safeParse(projectSlug).success ||
      !NUMBER_RE.test(numberStr) ||
      !REPO_ID_RE.test(repoIdStr) ||
      !NUMBER_RE.test(prNumberStr)
    ) {
      throw new NotFoundException();
    }
    const repoId = Number(repoIdStr);
    if (!Number.isSafeInteger(repoId) || repoId <= 0) {
      throw new NotFoundException();
    }
    const taskNumber = Number(numberStr);
    const prNumber = Number(prNumberStr);

    const org = getOrg(req);
    const auth = getAuth(req);
    const project = await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "write",
      projectSlug,
    });
    if (!hasOrgWideAccess(org.roles, "write")) {
      throw new ForbiddenException();
    }

    if (!this.config.claudePrReview?.enabled) {
      throw new NotFoundException();
    }

    const limit = await this.rateLimit.hit(PR_REVIEW_RATE_LIMIT, auth.userId);
    if (!limit.allowed) {
      throw new HttpException(
        { statusCode: 429, message: "pr_review_rate_limit_exceeded" },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const requestId = (req.headers["x-request-id"] as string) ?? null;
    const client = await this.pool.connect();
    let settled = false;
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('pr_review:' || $1 || ':' || $2))",
        [String(repoId), String(prNumber)],
      );

      const taskRes = await client.query<{ id: string; number: number }>(
        "SELECT id, number FROM tasks WHERE org_id = $1 AND project_id = $2 AND number = $3",
        [org.orgId, project.id, taskNumber],
      );
      const task = taskRes.rows[0];
      if (!task) {
        await client.query("ROLLBACK");
        settled = true;
        throw new NotFoundException();
      }

      const linkedPrRes = await client.query<{ current_head_sha: string }>(
        `SELECT gpr.head_sha AS current_head_sha
           FROM task_pull_requests tpr
           JOIN project_repositories pr
             ON pr.org_id = tpr.org_id
            AND pr.project_id = tpr.project_id
            AND pr.repo_id = tpr.repo_id
           JOIN github_repositories gr
             ON gr.id = tpr.repo_id
           JOIN github_pull_requests gpr
             ON gpr.repo_id = tpr.repo_id
            AND gpr.number = tpr.pr_number
          WHERE tpr.org_id = $1
            AND tpr.project_id = $2
            AND tpr.task_id = $3
            AND tpr.repo_id = $4
            AND tpr.pr_number = $5
            AND gr.removed_at IS NULL`,
        [org.orgId, project.id, task.id, repoId, prNumber],
      );
      const linkedPr = linkedPrRes.rows[0];
      if (!linkedPr) {
        await client.query("ROLLBACK");
        settled = true;
        throw new NotFoundException();
      }

      // 1. Existing queued/running review for this PR
      const activeRes = await client.query<PrReviewRow & { org_id: string; task_id: string }>(
        `SELECT r.org_id,
                r.task_id,
                r.id,
                r.repo_id::text AS repo_id,
                gr.full_name AS repo_full_name,
                r.pr_number,
                r.head_sha,
                r.base_sha,
                r.status,
                r.verdict,
                r.inconclusive_reason,
                r.findings,
                r.acceptance,
                r.summary,
                r.truncated,
                r.model,
                r.requested_at,
                r.started_at,
                r.completed_at,
                (r.head_sha IS NOT NULL AND gpr.head_sha IS NOT NULL AND r.head_sha <> gpr.head_sha) AS stale
           FROM pr_reviews r
           LEFT JOIN github_repositories gr ON gr.id = r.repo_id
           LEFT JOIN github_pull_requests gpr ON gpr.repo_id = r.repo_id AND gpr.number = r.pr_number
          WHERE r.repo_id = $1
            AND r.pr_number = $2
            AND r.status IN ('queued', 'running')
          LIMIT 1`,
        [repoId, prNumber],
      );
      if (activeRes.rows.length > 0) {
        const active = activeRes.rows[0]!;
        if (active.org_id !== org.orgId || active.task_id !== task.id) {
          await client.query("ROLLBACK");
          settled = true;
          throw new ConflictException({ statusCode: 409, message: "pr_review_in_progress" });
        }
        await client.query("COMMIT");
        settled = true;
        res.status(HttpStatus.OK);
        return toDto(active);
      }

      // 2. Existing completed review for the current head_sha
      const completedRes = await client.query<PrReviewRow>(
        `${SELECT_PR_REVIEW}
          WHERE r.org_id = $1
            AND r.project_id = $2
            AND r.task_id = $3
            AND r.repo_id = $4
            AND r.pr_number = $5
            AND r.status = 'completed'
            AND r.head_sha = $6
          ORDER BY r.requested_at DESC, r.id DESC
          LIMIT 1`,
        [org.orgId, project.id, task.id, repoId, prNumber, linkedPr.current_head_sha],
      );
      if (completedRes.rows.length > 0) {
        await client.query("COMMIT");
        settled = true;
        res.status(HttpStatus.OK);
        return toDto(completedRes.rows[0]!);
      }

      // 3. Queue a new PR review
      const insertRes = await client.query<{ id: string }>(
        `INSERT INTO pr_reviews (
           org_id, project_id, task_id, repo_id, pr_number, status, requested_by
         ) VALUES (
           $1, $2, $3, $4, $5, 'queued', $6
         )
         RETURNING id`,
        [org.orgId, project.id, task.id, repoId, prNumber, auth.userId],
      );
      const reviewId = insertRes.rows[0]!.id;

      await writeAudit(client, {
        action: "pr_review.requested",
        orgId: org.orgId,
        actorUserId: auth.userId,
        actorGithubUserId: auth.githubUserId,
        targetType: "pr_review",
        targetId: reviewId,
        requestId,
        metadata: {
          taskId: task.id,
          taskNumber: task.number,
          repoId,
          prNumber,
        },
      });

      const created = await this.fetchById(client, reviewId);
      await client.query("COMMIT");
      settled = true;
      res.status(HttpStatus.ACCEPTED);
      return toDto(created);
    } catch (err) {
      if (!settled) {
        await client.query("ROLLBACK").catch(() => undefined);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  private async fetchById(db: Pool | PoolClient, id: string): Promise<PrReviewRow> {
    const res = await db.query<PrReviewRow>(`${SELECT_PR_REVIEW} WHERE r.id = $1`, [id]);
    return res.rows[0]!;
  }
}
