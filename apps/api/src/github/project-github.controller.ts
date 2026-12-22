import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import {
  computePullRequestCheckSummary,
  LinkableGithubReposSyncBodySchema,
  ProjectGithubQuerySchema,
  ProjectGithubRepoLinkBodySchema,
  safeGithubHtmlUrl,
  SlugSchema,
  ValidGithubRepoFullNameSchema,
  type GithubCommitStatusState,
  type GithubIssuePrState,
  type LinkableGithubRepo,
  type LinkableGithubReposResponse,
  type LinkableGithubReposSyncResult,
  type ProjectGithubConnectionStatus,
  type ProjectGithubPullRequest,
  type ProjectGithubRepo,
  type ProjectGithubRepoLinkResult,
  type ProjectGithubResponse,
  type ProjectGithubStatus,
} from "@aidevteam/contracts";
import { linkProjectRepoById, ProjectRepoLinkError, unlinkProjectRepoById, type Pool } from "@aidevteam/db";
import type { Request } from "express";
import type { AppConfig } from "../config";
import { getAuth, getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { verifyProjectScope } from "../rbac/project-scope";
import { APP_CONFIG, DB_POOL } from "../tokens";
import { parseOr422 } from "../validation";
import { groupCheckRunsByRepoSha, type GithubCheckRunRow } from "./check-run-read";
import {
  GithubInstallationRepoSyncService,
  isGithubAppSyncConfigured,
} from "./installation-repo-sync.service";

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

interface StatusRow {
  repo_id: string;
  sha: string;
  context: string;
  state: GithubCommitStatusState;
  gh_updated_at: Date;
}

interface LinkableRepoRow {
  full_name: string;
  private: boolean | null;
  linked_project_slug: string | null;
}

/**
 * Project GitHub PR, check run, commit status, and repo link management controller (P5-11, UXR-13).
 * Always derives org_id from the session and verifies project_id via verifyProjectScope.
 */
@Controller("projects/:slug/github")
export class ProjectGithubController {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() private readonly repoSyncService?: GithubInstallationRepoSyncService,
  ) {}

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
      this.pool.query<GithubCheckRunRow>(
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

    const checksByKey = groupCheckRunsByRepoSha(checkRes.rows, this.config.trustedReviewAppId ?? null);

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

  private async queryLinkableRepos(orgId: string): Promise<LinkableGithubRepo[]> {
    const r = await this.pool.query<LinkableRepoRow>(
      `SELECT gr.full_name,
              COALESCE(gr.private, false) AS private,
              p_self.slug AS linked_project_slug
         FROM github_repositories gr
         LEFT JOIN project_repositories pr_self
           ON pr_self.repo_id = gr.id
          AND pr_self.org_id = $1
         LEFT JOIN projects p_self
           ON p_self.id = pr_self.project_id
          AND p_self.org_id = pr_self.org_id
        WHERE gr.removed_at IS NULL
          AND NOT EXISTS (
            SELECT 1
              FROM project_repositories pr_other
             WHERE pr_other.repo_id = gr.id
               AND pr_other.org_id <> $1
          )
          AND NOT EXISTS (
            SELECT 1
              FROM org_github_installations ogi
             WHERE ogi.installation_id = gr.installation_id
               AND ogi.revoked_at IS NULL
               AND ogi.org_id <> $1
          )
        ORDER BY gr.full_name ASC, gr.id ASC`,
      [orgId],
    );

    return r.rows.map((row) => ({
      fullName: row.full_name,
      private: Boolean(row.private),
      linkedProjectSlug: row.linked_project_slug,
    }));
  }

  @RequirePermission("project:repo_link")
  @Get("status")
  async getGithubStatus(
    @Req() req: Request,
    @Param("slug") slug: string,
  ): Promise<ProjectGithubConnectionStatus> {
    if (!SlugSchema.safeParse(slug).success) {
      throw new NotFoundException();
    }

    const org = getOrg(req);
    const auth = getAuth(req);
    const project = await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "write",
      projectSlug: slug,
    });

    const [webhookRes, syncRes, linkableRepos, linkedRes] = await Promise.all([
      this.pool.query<{ last_webhook_at: Date | string | null }>(
        `SELECT max(received_at) AS last_webhook_at
           FROM github_webhook_deliveries
          WHERE org_id = $1`,
        [org.orgId],
      ),
      this.pool.query<{ last_repo_sync_at: Date | string | null }>(
        `SELECT max(occurred_at) AS last_repo_sync_at
           FROM audit_events
          WHERE org_id = $1
            AND action = 'github.repos_synced'`,
        [org.orgId],
      ),
      this.queryLinkableRepos(org.orgId),
      this.pool.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt
           FROM project_repositories
          WHERE org_id = $1
            AND project_id = $2`,
        [org.orgId, project.id],
      ),
    ]);

    const rawWebhookAt = webhookRes.rows[0]?.last_webhook_at ?? null;
    const rawSyncAt = syncRes.rows[0]?.last_repo_sync_at ?? null;

    return {
      appConfigured: this.repoSyncService
        ? this.repoSyncService.isAppConfigured()
        : isGithubAppSyncConfigured(this.config),
      webhookEnabled: Boolean(this.config.githubWebhook?.enabled),
      syncEnabled: process.env.GITHUB_SYNC_ENABLED === "true",
      lastWebhookAt: rawWebhookAt ? new Date(rawWebhookAt).toISOString() : null,
      lastRepoSyncAt: rawSyncAt ? new Date(rawSyncAt).toISOString() : null,
      linkableRepoCount: linkableRepos.length,
      linkedRepoCount: linkedRes.rows[0]?.cnt ?? 0,
    };
  }

  @RequirePermission("project:repo_link")
  @Get("linkable-repos")
  async listLinkableRepos(
    @Req() req: Request,
    @Param("slug") slug: string,
  ): Promise<LinkableGithubReposResponse> {
    if (!SlugSchema.safeParse(slug).success) {
      throw new NotFoundException();
    }

    const org = getOrg(req);
    const auth = getAuth(req);
    await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "write",
      projectSlug: slug,
    });

    const repos = await this.queryLinkableRepos(org.orgId);
    return { repos };
  }

  @RequirePermission("project:repo_link")
  @Post("linkable-repos/sync")
  @HttpCode(200)
  async syncLinkableRepos(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Body() body: unknown,
  ): Promise<LinkableGithubReposSyncResult> {
    if (!SlugSchema.safeParse(slug).success) {
      throw new NotFoundException();
    }

    const parsedBody = LinkableGithubReposSyncBodySchema.safeParse(body === undefined ? {} : body);
    if (!parsedBody.success) {
      throw new BadRequestException({
        statusCode: 400,
        message: "validation_failed",
        issues: parsedBody.error.issues.map((i) => ({
          path: i.path.map(String).join("."),
          message: i.message,
        })),
      });
    }

    const org = getOrg(req);
    const auth = getAuth(req);
    const project = await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "write",
      projectSlug: slug,
    });

    const syncService = this.repoSyncService ?? new GithubInstallationRepoSyncService(this.pool, this.config);
    const rawReqId = req.headers?.["x-request-id"];
    const requestId = typeof rawReqId === "string" ? rawReqId : null;
    return syncService.sync({
      orgId: org.orgId,
      projectSlug: project.slug,
      actorUserId: auth.userId,
      actorGithubUserId: auth.githubUserId,
      requestId,
    });
  }

  @RequirePermission("project:repo_link")
  @Post("repos")
  @HttpCode(200)
  async linkRepo(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Body() body: unknown,
  ): Promise<ProjectGithubRepoLinkResult> {
    if (!SlugSchema.safeParse(slug).success) {
      throw new NotFoundException();
    }

    const input = parseOr422(ProjectGithubRepoLinkBodySchema, body);
    const org = getOrg(req);
    const auth = getAuth(req);

    const project = await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "write",
      projectSlug: slug,
    });

    const archivedRes = await this.pool.query<{ archived_at: Date | null }>(
      "SELECT archived_at FROM projects WHERE org_id = $1 AND id = $2",
      [org.orgId, project.id],
    );
    if (archivedRes.rows[0]?.archived_at !== null) {
      throw new ConflictException({ statusCode: 409, message: "project_archived" });
    }

    try {
      const changed = await linkProjectRepoById(this.pool, {
        orgId: org.orgId,
        projectId: project.id,
        projectSlug: project.slug,
        repoFullName: input.fullName,
        audit: {
          action: "project.repo_linked",
          actorUserId: auth.userId,
          actorGithubUserId: auth.githubUserId,
          source: "api",
        },
      });
      return { changed };
    } catch (err) {
      if (err instanceof ProjectRepoLinkError) {
        if (err.code === "repo_not_found") {
          throw new NotFoundException({ statusCode: 404, message: err.code });
        }
        throw new ConflictException({ statusCode: 409, message: err.code });
      }
      throw err;
    }
  }

  @RequirePermission("project:repo_link")
  @Delete("repos/:owner/:name")
  @HttpCode(200)
  async unlinkRepo(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Param("owner") owner: string,
    @Param("name") name: string,
  ): Promise<ProjectGithubRepoLinkResult> {
    if (!SlugSchema.safeParse(slug).success) {
      throw new NotFoundException();
    }

    const fullName = `${owner}/${name}`;
    if (!ValidGithubRepoFullNameSchema.safeParse(fullName).success) {
      throw new NotFoundException({ statusCode: 404, message: "repo_not_found" });
    }

    const org = getOrg(req);
    const auth = getAuth(req);
    const project = await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "write",
      projectSlug: slug,
    });

    try {
      const changed = await unlinkProjectRepoById(this.pool, {
        orgId: org.orgId,
        projectId: project.id,
        projectSlug: project.slug,
        repoFullName: fullName,
        audit: {
          action: "project.repo_unlinked",
          actorUserId: auth.userId,
          actorGithubUserId: auth.githubUserId,
          source: "api",
        },
      });
      return { changed };
    } catch (err) {
      if (err instanceof ProjectRepoLinkError && err.code === "repo_not_found") {
        throw new NotFoundException({ statusCode: 404, message: err.code });
      }
      throw err;
    }
  }
}
