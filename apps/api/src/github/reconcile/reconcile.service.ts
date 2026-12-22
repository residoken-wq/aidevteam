import type { Pool, PoolClient } from "@aidevteam/db";
import { Inject, Injectable } from "@nestjs/common";
import { writeAudit } from "../../audit";
import { DB_POOL } from "../../tokens";
import { GithubClientInputError, GithubHttpError } from "../client/errors";
import type {
  GithubApiCheckRun,
  GithubApiCombinedStatus,
  GithubApiPullRequest,
  GithubHttpClient,
} from "../client/github-http";
import {
  InstallationTokenProvider,
  RECONCILE_GITHUB_PERMISSIONS,
} from "../client/installation-token";
import type { LegacyInstallationFallback } from "../org-installation";
import { relinkPullRequest, upsertCheckRun, upsertCommitStatus, upsertPullRequest } from "../sync/upserts";

export const GITHUB_RECONCILE_LOCK_KEY = "github_reconcile";
const MAX_TITLE_LENGTH = 500;

export interface ReconcileRunSummary {
  lockAcquired: boolean;
  reposScanned: number;
  reposSucceeded: number;
  reposFailed: number;
  pullRequestsUpserted: number;
  checkRunsUpserted: number;
  commitStatusesUpserted: number;
  rateLimited: boolean;
  rateLimitResetAt: Date | null;
  errorsTotal: number;
  errorsByKind: Record<string, number>;
}

export interface GithubReconcileClient {
  getReconcileToken(installationId?: number, repoIds?: readonly number[]): Promise<string>;
  listOpenPullRequests(token: string, owner: string, repo: string): Promise<GithubApiPullRequest[]>;
  listCheckRuns(token: string, owner: string, repo: string, sha: string): Promise<GithubApiCheckRun[]>;
  getCombinedStatus(token: string, owner: string, repo: string, sha: string): Promise<GithubApiCombinedStatus>;
}

export function createGithubReconcileClient(
  httpClient: GithubHttpClient,
  tokenProvider: InstallationTokenProvider,
): GithubReconcileClient {
  return {
    getReconcileToken: (installationId?: number, repoIds?: readonly number[]) =>
      tokenProvider.getToken(RECONCILE_GITHUB_PERMISSIONS, installationId, repoIds),
    listOpenPullRequests: (token, owner, repo) => httpClient.listOpenPullRequests(token, owner, repo),
    listCheckRuns: (token, owner, repo, sha) => httpClient.listCheckRuns(token, owner, repo, sha),
    getCombinedStatus: (token, owner, repo, sha) => httpClient.getCombinedStatus(token, owner, repo, sha),
  };
}

interface LinkedRepoRow {
  id: string;
  full_name: string;
  installation_id: string | null;
}

@Injectable()
export class GithubReconcileService {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    private readonly client: GithubReconcileClient,
    private readonly installationOrFallback?: number | LegacyInstallationFallback | null,
  ) {}

  async runOnce(): Promise<ReconcileRunSummary> {
    const summary: ReconcileRunSummary = {
      lockAcquired: false,
      reposScanned: 0,
      reposSucceeded: 0,
      reposFailed: 0,
      pullRequestsUpserted: 0,
      checkRunsUpserted: 0,
      commitStatusesUpserted: 0,
      rateLimited: false,
      rateLimitResetAt: null,
      errorsTotal: 0,
      errorsByKind: {},
    };

    const lockClient = await this.pool.connect();
    let lockHeld = false;
    let connectionBroken = false;

    try {
      const lockRes = await lockClient.query<{ acquired: boolean }>(
        "SELECT pg_try_advisory_lock(hashtext($1)) AS acquired",
        [GITHUB_RECONCILE_LOCK_KEY],
      );
      if (!lockRes.rows[0]?.acquired) {
        return summary;
      }

      lockHeld = true;
      summary.lockAcquired = true;

      const isLegacySingleId = typeof this.installationOrFallback === "number";
      const fallback =
        typeof this.installationOrFallback === "object" && this.installationOrFallback !== null
          ? this.installationOrFallback
          : null;

      const repoRes = isLegacySingleId
        ? await lockClient.query<LinkedRepoRow>(
            `SELECT gr.id::text AS id, gr.full_name, gr.installation_id::text AS installation_id
               FROM github_repositories gr
               INNER JOIN project_repositories pr ON pr.repo_id = gr.id
              WHERE gr.removed_at IS NULL
                AND gr.installation_id = $1
              GROUP BY gr.id, gr.full_name, gr.installation_id
              ORDER BY gr.id ASC`,
            [this.installationOrFallback],
          )
        : await lockClient.query<LinkedRepoRow>(
            `SELECT gr.id::text AS id, gr.full_name, gr.installation_id::text AS installation_id
               FROM github_repositories gr
               INNER JOIN project_repositories pr ON pr.repo_id = gr.id
               INNER JOIN orgs o ON o.id = pr.org_id AND o.archived_at IS NULL
              WHERE gr.removed_at IS NULL
                AND gr.installation_id IS NOT NULL
                AND (
                  EXISTS (
                    SELECT 1
                      FROM org_github_installations ogi
                     WHERE ogi.org_id = pr.org_id
                       AND ogi.installation_id = gr.installation_id
                       AND ogi.revoked_at IS NULL
                  )
                  OR ($1::text IS NOT NULL AND $2::bigint IS NOT NULL AND o.slug = $1 AND gr.installation_id = $2)
                )
              GROUP BY gr.id, gr.full_name, gr.installation_id
              ORDER BY gr.id ASC`,
            [fallback?.installationOrgSlug ?? null, fallback?.installationId ?? null],
          );

      if (repoRes.rows.length > 0) {
        const tokenByInstallation = new Map<number, string>();
        for (const row of repoRes.rows) {
          summary.reposScanned++;
          const instId =
            row.installation_id !== null
              ? Number(row.installation_id)
              : isLegacySingleId
                ? (this.installationOrFallback as number)
                : null;
          if (instId === null) {
            summary.reposFailed++;
            continue;
          }
          let token = tokenByInstallation.get(instId) ?? null;
          if (token === null) {
            try {
              token = await this.client.getReconcileToken(instId);
              tokenByInstallation.set(instId, token);
            } catch (err) {
              summary.reposFailed++;
              this.recordError(summary, err);
              continue;
            }
          }
          try {
            const counts = await this.reconcileRepo(lockClient, token, row);
            summary.reposSucceeded++;
            summary.pullRequestsUpserted += counts.prs;
            summary.checkRunsUpserted += counts.checks;
            summary.commitStatusesUpserted += counts.statuses;
          } catch (err) {
            summary.reposFailed++;
            this.recordError(summary, err);
            if (summary.rateLimited) {
              break;
            }
          }
        }
      }

      await writeAudit(lockClient, {
        action: "github.reconcile_run",
        targetType: "github_installation",
        targetId: isLegacySingleId ? String(this.installationOrFallback) : "per_org",
        metadata: {
          reposScanned: summary.reposScanned,
          reposSucceeded: summary.reposSucceeded,
          reposFailed: summary.reposFailed,
          pullRequestsUpserted: summary.pullRequestsUpserted,
          checkRunsUpserted: summary.checkRunsUpserted,
          commitStatusesUpserted: summary.commitStatusesUpserted,
          rateLimited: summary.rateLimited,
          errorsTotal: summary.errorsTotal,
          errorsByKind: JSON.stringify(summary.errorsByKind),
        },
      });

      return summary;
    } catch (err) {
      connectionBroken = true;
      throw err;
    } finally {
      if (lockHeld && !connectionBroken) {
        await lockClient
          .query("SELECT pg_advisory_unlock(hashtext($1))", [GITHUB_RECONCILE_LOCK_KEY])
          .catch(() => {
            connectionBroken = true;
          });
      }
      lockClient.release(connectionBroken);
    }
  }

  private async reconcileRepo(
    client: PoolClient,
    token: string,
    row: LinkedRepoRow,
  ): Promise<{ prs: number; checks: number; statuses: number }> {
    const repoId = Number(row.id);
    if (!Number.isSafeInteger(repoId) || repoId <= 0) {
      throw new GithubClientInputError("invalid repository id");
    }
    const parts = row.full_name.split("/");
    if (parts.length !== 2) {
      throw new GithubClientInputError("invalid repository full_name");
    }
    const [owner, repo] = parts as [string, string];

    const prs = await this.client.listOpenPullRequests(token, owner, repo);

    const uniqueShas: string[] = [];
    const seenShas = new Set<string>();
    for (const pr of prs) {
      if (!seenShas.has(pr.head.sha)) {
        seenShas.add(pr.head.sha);
        uniqueShas.push(pr.head.sha);
      }
    }

    const checksBySha: GithubApiCheckRun[] = [];
    const statusesBySha: Array<{ sha: string; status: GithubApiCombinedStatus["statuses"][number] }> = [];

    for (const sha of uniqueShas) {
      const [checkRuns, combined] = await Promise.all([
        this.client.listCheckRuns(token, owner, repo, sha),
        this.client.getCombinedStatus(token, owner, repo, sha),
      ]);
      checksBySha.push(...checkRuns);
      for (const st of combined.statuses) {
        statusesBySha.push({ sha: combined.sha, status: st });
      }
    }

    await client.query("BEGIN");
    try {
      for (const pr of prs) {
        const written = await upsertPullRequest(client, {
          repoId,
          number: pr.number,
          ghId: pr.id,
          title: pr.title.slice(0, MAX_TITLE_LENGTH),
          state: pr.state,
          merged: pr.merged ?? (pr.merged_at !== null && pr.merged_at !== undefined),
          draft: pr.draft ?? false,
          headRef: pr.head.ref,
          headSha: pr.head.sha,
          headRepoId: pr.head.repo?.id ?? null,
          baseRef: pr.base.ref,
          baseSha: pr.base.sha,
          authorLogin: pr.user?.login ?? null,
          htmlUrl: pr.html_url ?? null,
          ghUpdatedAt: new Date(pr.updated_at),
        });
        if (written) {
          await relinkPullRequest(client, repoId, pr.number);
        }
      }

      for (const cr of checksBySha) {
        await upsertCheckRun(client, {
          id: cr.id,
          repoId,
          headSha: cr.head_sha,
          name: cr.name,
          status: cr.status,
          conclusion: cr.conclusion ?? null,
          appId: cr.app?.id ?? null,
          appSlug: cr.app?.slug ?? null,
          startedAt: cr.started_at ? new Date(cr.started_at) : null,
          completedAt: cr.completed_at ? new Date(cr.completed_at) : null,
        });
      }

      for (const item of statusesBySha) {
        await upsertCommitStatus(client, {
          id: item.status.id,
          repoId,
          sha: item.sha,
          context: item.status.context,
          state: item.status.state,
          ghUpdatedAt: new Date(item.status.updated_at),
        });
      }

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    }

    return {
      prs: prs.length,
      checks: checksBySha.length,
      statuses: statusesBySha.length,
    };
  }

  private recordError(summary: ReconcileRunSummary, err: unknown): void {
    summary.errorsTotal++;
    let kind = "unknown";
    if (err instanceof GithubHttpError) {
      kind = err.kind;
      if (err.kind === "rate_limited") {
        summary.rateLimited = true;
        summary.rateLimitResetAt = err.resetAt;
      }
    } else if (err instanceof GithubClientInputError) {
      kind = "invalid_input";
    }
    summary.errorsByKind[kind] = (summary.errorsByKind[kind] ?? 0) + 1;
  }
}
