import {
  CLAUDE_REVIEW_CHECK_NAME,
  safeGithubHtmlUrl,
  type GithubCheckConclusion,
  type RenderedClaudeReviewCheckOutput,
} from "@aidevteam/contracts";
import { Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { readGithubChecksPublishPrivateKey, type AppConfig } from "../config";
import { APP_CONFIG, GITHUB_CHECKS_FETCH, GITHUB_CHECKS_PRIVATE_KEY } from "../tokens";
import { GithubAppJwtSigner } from "./client/app-jwt";
import { classifyGithubClientError, GithubClientInputError } from "./client/errors";
import { GithubHttpClient } from "./client/github-http";
import {
  CHECK_RUN_CREATE_GITHUB_PERMISSIONS,
  InstallationTokenProvider,
} from "./client/installation-token";

export interface CreateGithubCheckRunInput {
  repoId: number;
  fullName: string;
  headSha: string;
  externalId: string;
  conclusion: GithubCheckConclusion;
  output: RenderedClaudeReviewCheckOutput;
}

export interface CreatedGithubCheckRunResult {
  checkRunId: number;
  htmlUrl: string | null;
}

export const classifyGithubCheckRunError = classifyGithubClientError;

@Injectable()
export class GithubCheckRunService {
  private readonly enabled: boolean;
  private readonly tokenProvider: InstallationTokenProvider | null = null;
  private readonly httpClient: GithubHttpClient | null = null;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Optional() @Inject(GITHUB_CHECKS_FETCH) fetchFn?: typeof fetch,
    @Optional() @Inject(GITHUB_CHECKS_PRIVATE_KEY) preloadedPem?: string | null,
  ) {
    this.enabled = Boolean(config.githubChecksPublish?.enabled);
    if (!this.enabled) {
      return;
    }

    const pem = preloadedPem ?? readGithubChecksPublishPrivateKey(config);
    const appId = config.githubChecksPublish?.appId ?? null;
    const installationId = config.githubChecksPublish?.installationId ?? null;
    if (pem === null || appId === null || installationId === null) {
      throw new Error("invalid GitHub checks publish configuration");
    }

    const signer = new GithubAppJwtSigner(appId, pem);
    const httpClient = new GithubHttpClient({ fetchFn });
    const tokenProvider = new InstallationTokenProvider({
      installationId,
      signer,
      httpClient,
    });
    this.httpClient = httpClient;
    this.tokenProvider = tokenProvider;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  async createCheckRun(input: CreateGithubCheckRunInput): Promise<CreatedGithubCheckRunResult> {
    if (!this.enabled || !this.tokenProvider || !this.httpClient) {
      throw new NotFoundException();
    }

    const parts = input.fullName.split("/");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new GithubClientInputError("invalid repository full_name");
    }
    const [owner, repo] = parts;

    const token = await this.tokenProvider.getToken(
      CHECK_RUN_CREATE_GITHUB_PERMISSIONS,
      undefined,
      [input.repoId],
    );
    const created = await this.httpClient.createCheckRun(token, owner, repo, {
      name: CLAUDE_REVIEW_CHECK_NAME,
      head_sha: input.headSha,
      status: "completed",
      external_id: input.externalId,
      conclusion: input.conclusion,
      output: input.output,
    });
    return {
      checkRunId: created.id,
      htmlUrl: created.html_url ? safeGithubHtmlUrl(created.html_url) : null,
    };
  }
}
