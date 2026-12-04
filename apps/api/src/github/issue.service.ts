import { Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { readGithubIssuesPrivateKey, type AppConfig } from "../config";
import { APP_CONFIG, GITHUB_ISSUE_FETCH, GITHUB_ISSUE_PRIVATE_KEY } from "../tokens";
import { GithubAppJwtSigner } from "./client/app-jwt";
import { GithubClientInputError, GithubHttpError } from "./client/errors";
import { GithubHttpClient } from "./client/github-http";
import {
  InstallationTokenProvider,
  ISSUE_CREATE_GITHUB_PERMISSIONS,
} from "./client/installation-token";

export interface CreateGithubIssueInput {
  repoId: number;
  fullName: string;
  title: string;
  body: string;
}

export interface CreatedGithubIssueResult {
  number: number;
  htmlUrl: string;
}

export function classifyGithubIssueError(err: unknown): string {
  if (err instanceof GithubHttpError) return err.kind;
  if (err instanceof GithubClientInputError) return "invalid_input";
  return "github_error";
}

@Injectable()
export class GithubIssueService {
  private readonly enabled: boolean;
  private readonly tokenProvider: InstallationTokenProvider | null = null;
  private readonly httpClient: GithubHttpClient | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() @Inject(GITHUB_ISSUE_FETCH) fetchFn?: typeof fetch,
    @Optional() @Inject(GITHUB_ISSUE_PRIVATE_KEY) preloadedPem?: string | null,
  ) {
    this.enabled = config.githubIssues.enabled;
    if (!this.enabled) {
      return;
    }

    const pem = preloadedPem ?? readGithubIssuesPrivateKey(config);
    if (
      pem === null ||
      config.githubIssues.appId === null ||
      config.githubIssues.installationId === null
    ) {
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

    const token = await this.tokenProvider.getToken(
      ISSUE_CREATE_GITHUB_PERMISSIONS,
      undefined,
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
