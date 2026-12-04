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
import { getAuth, getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { verifyProjectScope } from "../rbac/project-scope";
import { DB_POOL } from "../tokens";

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
  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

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
      })),
    };
  }
}
