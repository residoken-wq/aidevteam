import { Controller, Get, Inject, NotFoundException, Param, Req } from "@nestjs/common";
import {
  safeGithubHtmlUrl,
  SlugSchema,
  type GithubIssuePrState,
  type TaskPrMatchedBy,
  type TaskPullRequestsResponse,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import type { Request } from "express";
import type { AppConfig } from "../config";
import { groupCheckRunsByRepoSha, type GithubCheckRunRow } from "../github/check-run-read";
import { getAuth, getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { verifyProjectScope } from "../rbac/project-scope";
import { APP_CONFIG, DB_POOL } from "../tokens";

const NUMBER_RE = /^[1-9][0-9]{0,8}$/;

interface TaskPullRequestRow {
  repo_id: string;
  repo_full_name: string;
  number: number;
  title: string;
  state: GithubIssuePrState;
  merged: boolean;
  draft: boolean;
  head_ref: string;
  head_sha: string;
  base_ref: string;
  base_sha: string;
  matched_by: TaskPrMatchedBy;
  html_url: string | null;
  gh_updated_at: Date;
}

/**
 * Read-only view of GitHub pull requests linked to a task (P5-05).
 * Same permission and project scope as GET task; derives org_id strictly from session.
 */
@Controller("projects/:projectSlug/tasks/:number/pull-requests")
export class TaskPullRequestsController {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @RequirePermission("task:read")
  @Get()
  async list(
    @Req() req: Request,
    @Param("projectSlug") projectSlug: string,
    @Param("number") numberStr: string,
  ): Promise<TaskPullRequestsResponse> {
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

    const prRes = await this.pool.query<TaskPullRequestRow>(
      `SELECT tpr.repo_id::text AS repo_id,
              gr.full_name AS repo_full_name,
              gpr.number,
              gpr.title,
              gpr.state,
              gpr.merged,
              gpr.draft,
              gpr.head_ref,
              gpr.head_sha,
              gpr.base_ref,
              gpr.base_sha,
              tpr.matched_by,
              gpr.html_url,
              gpr.gh_updated_at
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
        ORDER BY gpr.gh_updated_at DESC, tpr.repo_id ASC, gpr.number DESC`,
      [org.orgId, project.id, task.id],
    );

    if (prRes.rows.length === 0) {
      return { items: [] };
    }

    const repoIds = prRes.rows.map((r) => Number(r.repo_id));
    const headShas = prRes.rows.map((r) => r.head_sha);

    const checkRes = await this.pool.query<GithubCheckRunRow>(
      `SELECT gcr.id::text AS id,
              gcr.repo_id::text AS repo_id,
              gcr.head_sha,
              gcr.name,
              gcr.status,
              gcr.conclusion,
              gcr.app_slug,
              gcr.app_id::text AS app_id,
              gcr.completed_at
         FROM project_repositories pr
         JOIN (
           SELECT DISTINCT repo_id, head_sha
             FROM UNNEST($3::bigint[], $4::text[]) AS t(repo_id, head_sha)
         ) target ON target.repo_id = pr.repo_id
         JOIN github_check_runs gcr
           ON gcr.repo_id = pr.repo_id
          AND gcr.head_sha = target.head_sha
        WHERE pr.org_id = $1
          AND pr.project_id = $2
        ORDER BY gcr.name ASC, gcr.id ASC`,
      [org.orgId, project.id, repoIds, headShas],
    );

    const checksByKey = groupCheckRunsByRepoSha(checkRes.rows, this.config.trustedReviewAppId ?? null);

    return {
      items: prRes.rows.map((r) => ({
        repoId: Number(r.repo_id),
        repoFullName: r.repo_full_name,
        number: r.number,
        title: r.title,
        state: r.state,
        merged: r.merged,
        draft: r.draft,
        headRef: r.head_ref,
        headSha: r.head_sha,
        baseRef: r.base_ref,
        baseSha: r.base_sha,
        matchedBy: r.matched_by,
        htmlUrl: safeGithubHtmlUrl(r.html_url),
        ghUpdatedAt: r.gh_updated_at.toISOString(),
        checks: checksByKey.get(`${r.repo_id}:${r.head_sha}`) ?? [],
      })),
    };
  }
}
