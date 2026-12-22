import fs from "node:fs";
import type { LinkableGithubReposSyncResult } from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import {
  BadGatewayException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import { writeAudit } from "../audit";
import type { AppConfig } from "../config";
import {
  APP_CONFIG,
  DB_POOL,
  GITHUB_REPO_SYNC_CLIENT,
  GITHUB_REPO_SYNC_FETCH,
  GITHUB_REPO_SYNC_PRIVATE_KEY,
} from "../tokens";
import { GithubAppJwtSigner, parseGithubAppPrivateKey } from "./client/app-jwt";
import { GithubHttpClient, type GithubApiInstallationRepository } from "./client/github-http";
import {
  INSTALLATION_REPO_LIST_GITHUB_PERMISSIONS,
  InstallationTokenProvider,
} from "./client/installation-token";
import { installationForOrg, legacyInstallationFallbackFromConfig } from "./org-installation";
import { buildMinimalRepoOp, type SyncOperation } from "./sync/processor";
import { orderSyncOperations, upsertRepository } from "./sync/upserts";

export const GITHUB_REPO_SYNC_LOCK_KEY = "github_repo_sync";
export const GITHUB_REPO_SYNC_COOLDOWN_SECONDS = 30;

export interface GithubAppSyncConfigSelection {
  appId: number | null;
  installationId: number | null;
  privateKeyFile: string | null;
}

/**
 * Selects GitHub App credentials for installation repo sync using the same fallback order
 * as `GithubInstallationRepoSyncService.resolveClient`.
 */
export function selectGithubAppSyncConfig(config: AppConfig): GithubAppSyncConfigSelection {
  const appId =
    config.githubIssues.appId ??
    config.githubChecksPublish?.appId ??
    config.claudePrReview?.appId ??
    config.releaseApprovalVerify?.appId ??
    config.workerApi?.coding?.appId ??
    config.githubWebhook.appId ??
    null;
  const installationId =
    config.githubIssues.installationId ??
    config.githubChecksPublish?.installationId ??
    config.claudePrReview?.installationId ??
    config.releaseApprovalVerify?.installationId ??
    config.workerApi?.coding?.installationId ??
    null;
  const privateKeyFile =
    config.githubIssues.privateKeyFile ??
    config.githubChecksPublish?.privateKeyFile ??
    config.claudePrReview?.privateKeyFile ??
    config.releaseApprovalVerify?.privateKeyFile ??
    config.workerApi?.coding?.privateKeyFile ??
    null;
  return { appId, installationId, privateKeyFile };
}

/**
 * Checks whether GitHub App credentials are configured without reading the private key file from disk.
 */
export function isGithubAppSyncConfigured(
  config: AppConfig,
  preloadedPem?: string | null,
): boolean {
  const { appId, installationId, privateKeyFile } = selectGithubAppSyncConfig(config);
  if (appId === null || installationId === null) {
    return false;
  }
  const hasPreloadedPem = typeof preloadedPem === "string" && preloadedPem.trim().length > 0;
  const hasPrivateKeyFile = typeof privateKeyFile === "string" && privateKeyFile.trim().length > 0;
  return hasPreloadedPem || hasPrivateKeyFile;
}

export interface InstallationRepoSyncClient {
  installationId: number;
  tokenProvider: Pick<InstallationTokenProvider, "getToken">;
  github: Pick<GithubHttpClient, "listInstallationRepositories">;
}

export interface SyncInstallationReposInput {
  orgId: string;
  projectSlug: string;
  actorUserId: string;
  actorGithubUserId: number;
  requestId: string | null;
}

/**
 * On-demand sync of repositories accessible to the configured GitHub App installation (UXR-16).
 * Upserts minimal repository metadata only; never marks absent repositories as removed.
 */
@Injectable()
export class GithubInstallationRepoSyncService {
  private cachedClient: InstallationRepoSyncClient | null = null;

  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() @Inject(GITHUB_REPO_SYNC_FETCH) private readonly fetchFn?: typeof fetch,
    @Optional() @Inject(GITHUB_REPO_SYNC_PRIVATE_KEY) private readonly preloadedPem?: string | null,
    @Optional() @Inject(GITHUB_REPO_SYNC_CLIENT) private readonly injectedClient?: InstallationRepoSyncClient | null,
  ) {}

  isAppConfigured(): boolean {
    if (this.injectedClient) {
      return true;
    }
    return isGithubAppSyncConfigured(this.config, this.preloadedPem);
  }

  private resolveClient(): Omit<InstallationRepoSyncClient, "installationId"> | null {
    if (this.injectedClient) {
      return this.injectedClient;
    }
    if (this.cachedClient) {
      return this.cachedClient;
    }

    const { appId, privateKeyFile } = selectGithubAppSyncConfig(this.config);

    if (appId === null) {
      return null;
    }

    let pem: string | null = null;
    if (typeof this.preloadedPem === "string" && this.preloadedPem.trim().length > 0) {
      pem = this.preloadedPem;
    } else if (privateKeyFile) {
      try {
        pem = fs.readFileSync(privateKeyFile, "utf8");
      } catch {
        return null;
      }
    }

    if (pem === null) {
      return null;
    }

    try {
      parseGithubAppPrivateKey(pem);
    } catch {
      return null;
    }

    const signer = new GithubAppJwtSigner(appId, pem);
    const httpClient = new GithubHttpClient({ fetchFn: this.fetchFn });
    const tokenProvider = new InstallationTokenProvider({
      signer,
      httpClient,
    });

    this.cachedClient = {
      installationId: 0,
      tokenProvider,
      github: httpClient,
    };
    return this.cachedClient;
  }

  async sync(input: SyncInstallationReposInput): Promise<LinkableGithubReposSyncResult> {
    const clientConfig = this.resolveClient();
    if (!clientConfig) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        message: "github_app_not_configured",
      });
    }

    const installationId = await installationForOrg(
      this.pool,
      input.orgId,
      legacyInstallationFallbackFromConfig(this.config),
    );
    if (installationId === null) {
      throw new ConflictException({
        statusCode: 409,
        message: "github_installation_not_configured",
      });
    }

    const dbClient = await this.pool.connect();
    let txOpen = false;
    try {
      await dbClient.query("BEGIN");
      txOpen = true;

      const orgLockKey = `${GITHUB_REPO_SYNC_LOCK_KEY}:${input.orgId}`;
      const lockRes = await dbClient.query<{ acquired: boolean }>(
        "SELECT pg_try_advisory_xact_lock(hashtext($1)) AS acquired",
        [orgLockKey],
      );
      if (!lockRes.rows[0]?.acquired) {
        await dbClient.query("ROLLBACK");
        txOpen = false;
        throw new ConflictException({ statusCode: 409, message: "sync_in_progress" });
      }

      const cooldownRes = await dbClient.query<{ occurred_at: Date }>(
        `SELECT occurred_at
           FROM audit_events
          WHERE action = 'github.repos_synced'
            AND org_id = $2
            AND occurred_at > now() - ($1::int * interval '1 second')
          ORDER BY occurred_at DESC
          LIMIT 1`,
        [GITHUB_REPO_SYNC_COOLDOWN_SECONDS, input.orgId],
      );
      if (cooldownRes.rows.length > 0) {
        await dbClient.query("ROLLBACK");
        txOpen = false;
        throw new HttpException(
          { statusCode: 429, message: "sync_cooldown" },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      let repos: GithubApiInstallationRepository[];
      try {
        const token = await clientConfig.tokenProvider.getToken(
          INSTALLATION_REPO_LIST_GITHUB_PERMISSIONS,
          installationId,
        );
        repos = await clientConfig.github.listInstallationRepositories(token);
      } catch {
        await dbClient.query("ROLLBACK").catch(() => undefined);
        txOpen = false;
        throw new BadGatewayException({
          statusCode: 502,
          message: "github_unavailable",
        });
      }

      const dedupedOps = new Map<number, Extract<SyncOperation, { kind: "upsert_repository" }>>();
      for (const repo of repos) {
        dedupedOps.set(
          repo.id,
          buildMinimalRepoOp(repo, installationId, {
            markRemoved: false,
            clearRemoved: true,
            removedAt: null,
          }),
        );
      }
      const orderedOps = orderSyncOperations([...dedupedOps.values()]) as Array<
        Extract<SyncOperation, { kind: "upsert_repository" }>
      >;

      for (const op of orderedOps) {
        await upsertRepository(dbClient, op.repo);
      }

      const result: LinkableGithubReposSyncResult = {
        seen: repos.length,
        upserted: orderedOps.length,
      };

      await writeAudit(dbClient, {
        action: "github.repos_synced",
        orgId: input.orgId,
        actorUserId: input.actorUserId,
        actorGithubUserId: input.actorGithubUserId,
        targetType: "github_installation",
        targetId: String(installationId),
        requestId: input.requestId,
        metadata: {
          projectSlug: input.projectSlug,
          count_seen: result.seen,
          count_upserted: result.upserted,
        },
      });

      await dbClient.query("COMMIT");
      txOpen = false;
      return result;
    } catch (err) {
      if (txOpen) {
        await dbClient.query("ROLLBACK").catch(() => undefined);
      }
      throw err;
    } finally {
      dbClient.release();
    }
  }
}
