import type { Pool } from "@aidevteam/db";
import { ConflictException, Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { readGithubIssuesPrivateKey, type AppConfig } from "../config";
import { APP_CONFIG, DB_POOL, GITHUB_ISSUE_FETCH, GITHUB_ISSUE_PRIVATE_KEY } from "../tokens";
import { GithubAppJwtSigner } from "./client/app-jwt";
import { classifyGithubClientError, GithubClientInputError } from "./client/errors";
import { GithubHttpClient } from "./client/github-http";
import {
  InstallationTokenProvider,
  ISSUE_CREATE_GITHUB_PERMISSIONS,
} from "./client/installation-token";
import { installationForRepo, legacyInstallationFallbackFromConfig } from "./org-installation";

export interface CreateGithubIssueInput {
  orgId?: string;
  repoId: number;
  fullName: string;
  title: string;
  body: string;
}

export interface CreatedGithubIssueResult {
  number: number;
  htmlUrl: string;
}

export const classifyGithubIssueError = classifyGithubClientError;

@Injectable()
export class GithubIssueService {
  private readonly enabled: boolean;
  private readonly tokenProvider: InstallationTokenProvider | null = null;
  private readonly httpClient: GithubHttpClient | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() @Inject(GITHUB_ISSUE_FETCH) fetchFn?: typeof fetch,
    @Optional() @Inject(GITHUB_ISSUE_PRIVATE_KEY) preloadedPem?: string | null,
    @Optional() @Inject(DB_POOL) private readonly pool?: Pool,
  ) {
    this.enabled = config.githubIssues.enabled;
    if (!this.enabled) {
      return;
    }

    const pem = preloadedPem ?? readGithubIssuesPrivateKey(config);
    if (pem === null || config.githubIssues.appId === null) {
      throw new Error("invalid GitHub issues configuration");
    }

    const signer = new GithubAppJwtSigner(config.githubIssues.appId, pem);
    const httpClient = new GithubHttpClient({ fetchFn });
    const tokenProvider = new InstallationTokenProvider({
      installationId: config.githubIssues.installationId,
      signer,
      httpClient,
    });
    this.httpClient = httpClient;
    this.tokenProvider = tokenProvider;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  async createIssue(input: CreateGithubIssueInput): Promise<CreatedGithubIssueResult> {
    if (!this.enabled || !this.tokenProvider || !this.httpClient) {
      throw new NotFoundException();
    }

    const parts = input.fullName.split("/");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new GithubClientInputError("invalid repository full_name");
    }
    const [owner, repo] = parts;

    let installationIdOverride: number | undefined;
    if (this.pool && input.orgId) {
      const resolved = await installationForRepo(
        this.pool,
        input.orgId,
        input.repoId,
        legacyInstallationFallbackFromConfig(this.config),
      );
      if (resolved === null) {
        throw new ConflictException({
          statusCode: 409,
          message: "github_installation_not_configured",
        });
      }
      installationIdOverride = resolved;
    }

    const token = await this.tokenProvider.getToken(
      ISSUE_CREATE_GITHUB_PERMISSIONS,
      installationIdOverride,
      [input.repoId],
    );
    const created = await this.httpClient.createIssue(token, owner, repo, {
      title: input.title,
      body: input.body,
    });
    return {
      number: created.number,
      htmlUrl: created.html_url,
    };
  }
}
