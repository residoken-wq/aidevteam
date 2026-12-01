import { Controller, Get, Inject, NotFoundException, Param, Query, Req } from "@nestjs/common";
import {
  computePullRequestCheckSummary,
  ProjectGithubQuerySchema,
  safeGithubHtmlUrl,
  SlugSchema,
  type GithubCheckRunStatus,
  type GithubCommitStatusState,
  type GithubIssuePrState,
  type ProjectGithubCheck,
  type ProjectGithubPullRequest,
  type ProjectGithubRepo,
  type ProjectGithubResponse,
  type ProjectGithubStatus,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import type { Request } from "express";
import { getAuth, getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { verifyProjectScope } from "../rbac/project-scope";
import { DB_POOL } from "../tokens";
import { parseOr422 } from "../validation";

interface RepoRow {
  id: string;
  full_name: string;
  private: boolean | null;
  archived: boolean | null;
  removed_at: Date | null;
}

interface PullRow {
  repo_id: string;
  repo_full_name: string;
  number: number;
  title: string;
  state: GithubIssuePrState;
  draft: boolean;
  merged: boolean;
  head_ref: string;
  head_sha: string;
  base_ref: string;
  base_sha: string;
  author_login: string | null;
  html_url: string | null;
  gh_updated_at: Date;
}

interface CheckRow {
  id: string;
  repo_id: string;
  head_sha: string;
  name: string;
  status: GithubCheckRunStatus;
  conclusion: string | null;
  app_slug: string | null;
  app_id: string | null;
  completed_at: Date | null;
}

interface StatusRow {
  repo_id: string;
  sha: string;
  context: string;
  state: GithubCommitStatusState;
  gh_updated_at: Date;
}

/**
 * Read-only GitHub PR, check run, and commit status view for a project (P5-11).
 * Always derives org_id from the session and verifies project_id via verifyProjectScope,
 * then joins every query through project_repositories on both org_id and project_id.
 */
@Controller("projects/:slug/github")
export class ProjectGithubController {
  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

  @RequirePermission("project:read")
  @Get()
  async getProjectGithub(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Query() query: unknown,
  ): Promise<ProjectGithubResponse> {
    if (!SlugSchema.safeParse(slug).success) {
      throw new NotFoundException();
    }

    const q = parseOr422(ProjectGithubQuerySchema, query);
    const org = getOrg(req);
    const auth = getAuth(req);

    const project = await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "read",
      projectSlug: slug,
    });

    const repoRes = await this.pool.query<RepoRow>(
      `SELECT gr.id::text AS id,
              gr.full_name,
              gr.private,
              gr.archived,
              gr.removed_at
         FROM project_repositories pr
         JOIN github_repositories gr ON gr.id = pr.repo_id
        WHERE pr.org_id = $1
          AND pr.project_id = $2
        ORDER BY gr.full_name ASC, gr.id ASC`,
      [org.orgId, project.id],
    );

    if (repoRes.rows.length === 0) {
      return { repos: [], pulls: [] };
    }

    const repos: ProjectGithubRepo[] = repoRes.rows.map((r) => ({
      id: Number(r.id),
      fullName: r.full_name,
      private: Boolean(r.private),
      archived: Boolean(r.archived),
      removed: r.removed_at !== null,
    }));

    const pullRes = await this.pool.query<PullRow>(
      `SELECT gpr.repo_id::text AS repo_id,
              gr.full_name AS repo_full_name,
              gpr.number,
              gpr.title,
              gpr.state,
              gpr.draft,
              gpr.merged,
              gpr.head_ref,
              gpr.head_sha,
              gpr.base_ref,
              gpr.base_sha,
              gpr.author_login,
              gpr.html_url,
              gpr.gh_updated_at
         FROM project_repositories pr
         JOIN github_repositories gr ON gr.id = pr.repo_id
         JOIN github_pull_requests gpr ON gpr.repo_id = pr.repo_id
        WHERE pr.org_id = $1
          AND pr.project_id = $2
          AND ($3::text = 'all' OR gpr.state = $3)
        ORDER BY gpr.gh_updated_at DESC, gpr.repo_id ASC, gpr.number DESC
        LIMIT $4`,
      [org.orgId, project.id, q.state, q.limit],
    );

    if (pullRes.rows.length === 0) {
      return { repos, pulls: [] };
    }

    const repoIds = pullRes.rows.map((p) => Number(p.repo_id));
    const headShas = pullRes.rows.map((p) => p.head_sha);

    const [checkRes, statusRes] = await Promise.all([
      this.pool.query<CheckRow>(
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
      ),
      this.pool.query<StatusRow>(
        `SELECT DISTINCT ON (gcs.repo_id, gcs.sha, gcs.context)
                gcs.repo_id::text AS repo_id,
                gcs.sha,
                gcs.context,
                gcs.state,
                gcs.gh_updated_at
           FROM project_repositories pr
           JOIN (
             SELECT DISTINCT repo_id, head_sha
               FROM UNNEST($3::bigint[], $4::text[]) AS t(repo_id, head_sha)
           ) target ON target.repo_id = pr.repo_id
           JOIN github_commit_statuses gcs
             ON gcs.repo_id = pr.repo_id
            AND gcs.sha = target.head_sha
          WHERE pr.org_id = $1
            AND pr.project_id = $2
          ORDER BY gcs.repo_id, gcs.sha, gcs.context, gcs.gh_updated_at DESC, gcs.id DESC`,
        [org.orgId, project.id, repoIds, headShas],
      ),
    ]);

    const checksByKey = new Map<string, ProjectGithubCheck[]>();
    for (const c of checkRes.rows) {
      const key = `${c.repo_id}:${c.head_sha}`;
      let list = checksByKey.get(key);
      if (!list) {
        list = [];
        checksByKey.set(key, list);
      }
      list.push({
        id: Number(c.id),
        name: c.name,
        status: c.status,
        conclusion: c.conclusion,
        appSlug: c.app_slug,
        appId: c.app_id !== null ? Number(c.app_id) : null,
        completedAt: c.completed_at ? c.completed_at.toISOString() : null,
      });
    }

    const statusesByKey = new Map<string, ProjectGithubStatus[]>();
    for (const s of statusRes.rows) {
      const key = `${s.repo_id}:${s.sha}`;
      let list = statusesByKey.get(key);
      if (!list) {
        list = [];
        statusesByKey.set(key, list);
      }
      list.push({
        context: s.context,
        state: s.state,
        ghUpdatedAt: s.gh_updated_at.toISOString(),
      });
    }

    const pulls: ProjectGithubPullRequest[] = pullRes.rows.map((p) => {
      const key = `${p.repo_id}:${p.head_sha}`;
      const checks = checksByKey.get(key) ?? [];
      const statuses = [...(statusesByKey.get(key) ?? [])].sort((a, b) =>
        a.context < b.context ? -1 : a.context > b.context ? 1 : 0,
      );
      return {
        repoId: Number(p.repo_id),
        repoFullName: p.repo_full_name,
        number: p.number,
        title: p.title,
        state: p.state,
        draft: p.draft,
        merged: p.merged,
        headRef: p.head_ref,
        headSha: p.head_sha,
        baseRef: p.base_ref,
        baseSha: p.base_sha,
        authorLogin: p.author_login,
        htmlUrl: safeGithubHtmlUrl(p.html_url),
        ghUpdatedAt: p.gh_updated_at.toISOString(),
        checks,
        statuses,
        summary: computePullRequestCheckSummary(checks, statuses),
      };
    });

    return { repos, pulls };
  }
}
