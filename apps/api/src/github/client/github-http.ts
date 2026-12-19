import {
  GITHUB_CHECK_RUN_STATUSES,
  GITHUB_COMMIT_STATUS_STATES,
  GITHUB_ISSUE_PR_STATES,
  GithubIdSchema,
  GithubRepoFullNameSchema,
  GithubSha40Schema,
  GithubTimestampSchema,
  GithubUserRefSchema,
  rejectNullBytes,
  safeGithubHtmlUrl,
} from "@aidevteam/contracts";
import { z } from "zod";
import { GithubClientInputError, GithubHttpError, type GithubHttpErrorKind } from "./errors";

export const GITHUB_API_ORIGIN = "https://api.github.com";
export const GITHUB_API_VERSION = "2022-11-28";
export const GITHUB_USER_AGENT = "aidevteam-control-center";
export const GITHUB_HTTP_TIMEOUT_MS = 15_000;
export const GITHUB_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
export const GITHUB_MAX_PAGES = 10;

const OWNER_OR_REPO_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const SHA_40_RE = /^[0-9a-f]{40}$/;

export enum GithubEndpoint {
  CreateInstallationAccessToken = "POST /app/installations/{installation_id}/access_tokens",
  ListInstallationRepositories = "GET /installation/repositories",
  ListPullRequests = "GET /repos/{owner}/{repo}/pulls",
  GetPullRequest = "GET /repos/{owner}/{repo}/pulls/{pull_number}",
  ListPullRequestFiles = "GET /repos/{owner}/{repo}/pulls/{pull_number}/files",
  ListCheckRunsForRef = "GET /repos/{owner}/{repo}/commits/{sha}/check-runs",
  GetCommitStatus = "GET /repos/{owner}/{repo}/commits/{sha}/status",
  GetIssueComment = "GET /repos/{owner}/{repo}/issues/comments/{comment_id}",
  // Declared for future write tasks (P5-04, P5-05, P5-07); never called in P5-03b.
  CreateIssue = "POST /repos/{owner}/{repo}/issues",
  CreatePullRequest = "POST /repos/{owner}/{repo}/pulls",
  CreateCheckRun = "POST /repos/{owner}/{repo}/check-runs",
  UpdateCheckRun = "PATCH /repos/{owner}/{repo}/check-runs/{check_run_id}",
}

export type GithubEndpointRequest =
  | { endpoint: GithubEndpoint.CreateInstallationAccessToken; installationId: number }
  | { endpoint: GithubEndpoint.ListInstallationRepositories; perPage?: number }
  | { endpoint: GithubEndpoint.ListPullRequests; owner: string; repo: string }
  | { endpoint: GithubEndpoint.GetPullRequest; owner: string; repo: string; pullNumber: number }
  | { endpoint: GithubEndpoint.ListPullRequestFiles; owner: string; repo: string; pullNumber: number }
  | { endpoint: GithubEndpoint.ListCheckRunsForRef; owner: string; repo: string; sha: string }
  | { endpoint: GithubEndpoint.GetCommitStatus; owner: string; repo: string; sha: string }
  | { endpoint: GithubEndpoint.GetIssueComment; owner: string; repo: string; commentId: number }
  | { endpoint: GithubEndpoint.CreateIssue; owner: string; repo: string }
  | { endpoint: GithubEndpoint.CreatePullRequest; owner: string; repo: string }
  | { endpoint: GithubEndpoint.CreateCheckRun; owner: string; repo: string }
  | { endpoint: GithubEndpoint.UpdateCheckRun; owner: string; repo: string; checkRunId: number };

export function validateGithubOwnerOrRepo(value: string, label: "owner" | "repo"): string {
  if (typeof value !== "string" || !OWNER_OR_REPO_RE.test(value) || value === "." || value === "..") {
    throw new GithubClientInputError(`invalid GitHub path parameter: ${label}`);
  }
  return value;
}

export function validateGithubSha(sha: string): string {
  if (typeof sha !== "string" || !SHA_40_RE.test(sha)) {
    throw new GithubClientInputError("invalid GitHub path parameter: sha");
  }
  return sha;
}

export function validatePositiveInt(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new GithubClientInputError(`invalid GitHub parameter: ${label}`);
  }
  return value;
}

export function buildGithubRequestUrl(req: GithubEndpointRequest): {
  method: "GET" | "POST" | "PATCH";
  url: URL;
  endpointName: GithubEndpoint;
} {
  switch (req.endpoint) {
    case GithubEndpoint.CreateInstallationAccessToken: {
      const id = validatePositiveInt(req.installationId, "installationId");
      return {
        method: "POST",
        url: new URL(`/app/installations/${id}/access_tokens`, GITHUB_API_ORIGIN),
        endpointName: req.endpoint,
      };
    }
    case GithubEndpoint.ListInstallationRepositories: {
      const url = new URL("/installation/repositories", GITHUB_API_ORIGIN);
      const perPage = validatePositiveInt(req.perPage ?? 100, "perPage");
      url.searchParams.set("per_page", String(Math.min(perPage, 100)));
      return { method: "GET", url, endpointName: req.endpoint };
    }
    case GithubEndpoint.ListPullRequests: {
      const owner = validateGithubOwnerOrRepo(req.owner, "owner");
      const repo = validateGithubOwnerOrRepo(req.repo, "repo");
      const url = new URL(`/repos/${owner}/${repo}/pulls`, GITHUB_API_ORIGIN);
      url.searchParams.set("state", "open");
      url.searchParams.set("per_page", "100");
      return { method: "GET", url, endpointName: req.endpoint };
    }
    case GithubEndpoint.GetPullRequest: {
      const owner = validateGithubOwnerOrRepo(req.owner, "owner");
      const repo = validateGithubOwnerOrRepo(req.repo, "repo");
      const pullNumber = validatePositiveInt(req.pullNumber, "pullNumber");
      return {
        method: "GET",
        url: new URL(`/repos/${owner}/${repo}/pulls/${pullNumber}`, GITHUB_API_ORIGIN),
        endpointName: req.endpoint,
      };
    }
    case GithubEndpoint.ListPullRequestFiles: {
      const owner = validateGithubOwnerOrRepo(req.owner, "owner");
      const repo = validateGithubOwnerOrRepo(req.repo, "repo");
      const pullNumber = validatePositiveInt(req.pullNumber, "pullNumber");
      const url = new URL(`/repos/${owner}/${repo}/pulls/${pullNumber}/files`, GITHUB_API_ORIGIN);
      url.searchParams.set("per_page", "100");
      return { method: "GET", url, endpointName: req.endpoint };
    }
    case GithubEndpoint.ListCheckRunsForRef: {
      const owner = validateGithubOwnerOrRepo(req.owner, "owner");
      const repo = validateGithubOwnerOrRepo(req.repo, "repo");
      const sha = validateGithubSha(req.sha);
      const url = new URL(`/repos/${owner}/${repo}/commits/${sha}/check-runs`, GITHUB_API_ORIGIN);
      url.searchParams.set("per_page", "100");
      return { method: "GET", url, endpointName: req.endpoint };
    }
    case GithubEndpoint.GetCommitStatus: {
      const owner = validateGithubOwnerOrRepo(req.owner, "owner");
      const repo = validateGithubOwnerOrRepo(req.repo, "repo");
      const sha = validateGithubSha(req.sha);
      return {
        method: "GET",
        url: new URL(`/repos/${owner}/${repo}/commits/${sha}/status`, GITHUB_API_ORIGIN),
        endpointName: req.endpoint,
      };
    }
    case GithubEndpoint.GetIssueComment: {
      const owner = validateGithubOwnerOrRepo(req.owner, "owner");
      const repo = validateGithubOwnerOrRepo(req.repo, "repo");
      const commentId = validatePositiveInt(req.commentId, "commentId");
      return {
        method: "GET",
        url: new URL(`/repos/${owner}/${repo}/issues/comments/${commentId}`, GITHUB_API_ORIGIN),
        endpointName: req.endpoint,
      };
    }
    case GithubEndpoint.CreateIssue: {
      const owner = validateGithubOwnerOrRepo(req.owner, "owner");
      const repo = validateGithubOwnerOrRepo(req.repo, "repo");
      return {
        method: "POST",
        url: new URL(`/repos/${owner}/${repo}/issues`, GITHUB_API_ORIGIN),
        endpointName: req.endpoint,
      };
    }
    case GithubEndpoint.CreatePullRequest: {
      const owner = validateGithubOwnerOrRepo(req.owner, "owner");
      const repo = validateGithubOwnerOrRepo(req.repo, "repo");
      return {
        method: "POST",
        url: new URL(`/repos/${owner}/${repo}/pulls`, GITHUB_API_ORIGIN),
        endpointName: req.endpoint,
      };
    }
    case GithubEndpoint.CreateCheckRun: {
      const owner = validateGithubOwnerOrRepo(req.owner, "owner");
      const repo = validateGithubOwnerOrRepo(req.repo, "repo");
      return {
        method: "POST",
        url: new URL(`/repos/${owner}/${repo}/check-runs`, GITHUB_API_ORIGIN),
        endpointName: req.endpoint,
      };
    }
    case GithubEndpoint.UpdateCheckRun: {
      const owner = validateGithubOwnerOrRepo(req.owner, "owner");
      const repo = validateGithubOwnerOrRepo(req.repo, "repo");
      const checkRunId = validatePositiveInt(req.checkRunId, "checkRunId");
      return {
        method: "PATCH",
        url: new URL(`/repos/${owner}/${repo}/check-runs/${checkRunId}`, GITHUB_API_ORIGIN),
        endpointName: req.endpoint,
      };
    }
  }
}

export const GithubApiPullRequestSchema = z.object({
  id: GithubIdSchema,
  number: z.number().int().positive(),
  title: z.string().min(1),
  state: z.enum(GITHUB_ISSUE_PR_STATES),
  merged: z.boolean().optional(),
  merged_at: GithubTimestampSchema.nullable().optional(),
  draft: z.boolean().optional().default(false),
  head: z.object({
    ref: z.string().min(1),
    sha: GithubSha40Schema,
    // GitHub REST pulls API: `head.repo` is null if fork was deleted; UNVERIFIED if ever omitted, so accept nullish.
    repo: z
      .object({
        id: GithubIdSchema.nullable().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  }),
  base: z.object({
    ref: z.string().min(1),
    sha: GithubSha40Schema,
  }),
  user: GithubUserRefSchema.nullable().optional(),
  html_url: z.string().url().optional(),
  updated_at: GithubTimestampSchema,
});
export type GithubApiPullRequest = z.infer<typeof GithubApiPullRequestSchema>;

const GithubApiPullRequestListSchema = z.array(GithubApiPullRequestSchema);

// UNVERIFIED: GitHub REST API "List pull requests files"
// (https://docs.github.com/en/rest/pulls/pulls#list-pull-requests-files)
// returns up to 3000 files (30 pages x 100 per_page) and omits `patch` for binary files,
// renamed files without changes, or diffs exceeding GitHub's per-file limit.
export const GithubApiPullRequestFileSchema = z.object({
  filename: z.string().min(1),
  status: z.string().min(1),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
  changes: z.number().int().nonnegative().optional(),
  patch: z.string().optional(),
  previous_filename: z.string().optional(),
});
export type GithubApiPullRequestFile = z.infer<typeof GithubApiPullRequestFileSchema>;

const GithubApiPullRequestFileListSchema = z.array(GithubApiPullRequestFileSchema);

export const GithubApiCheckRunSchema = z.object({
  id: GithubIdSchema,
  head_sha: GithubSha40Schema,
  name: z.string().min(1),
  status: z.enum(GITHUB_CHECK_RUN_STATUSES),
  conclusion: z.string().min(1).nullable().optional(),
  started_at: GithubTimestampSchema.nullable().optional(),
  completed_at: GithubTimestampSchema.nullable().optional(),
  app: z
    .object({
      id: GithubIdSchema,
      slug: z.string().min(1).nullable().optional(),
    })
    .nullable()
    .optional(),
});
export type GithubApiCheckRun = z.infer<typeof GithubApiCheckRunSchema>;

const GithubApiCheckRunsResponseSchema = z.object({
  check_runs: z.array(GithubApiCheckRunSchema),
});

export const GithubApiCommitStatusItemSchema = z.object({
  id: GithubIdSchema,
  context: z.string().min(1),
  state: z.enum(GITHUB_COMMIT_STATUS_STATES),
  updated_at: GithubTimestampSchema,
});
export type GithubApiCommitStatusItem = z.infer<typeof GithubApiCommitStatusItemSchema>;

export const GithubApiCombinedStatusSchema = z.object({
  sha: GithubSha40Schema,
  state: z.enum(GITHUB_COMMIT_STATUS_STATES),
  statuses: z.array(GithubApiCommitStatusItemSchema),
});
export type GithubApiCombinedStatus = z.infer<typeof GithubApiCombinedStatusSchema>;

export const GithubApiIssueCommentSchema = z.object({
  id: GithubIdSchema,
  html_url: z.string().url(),
  body: z.string().nullable().optional(),
  user: z
    .object({
      id: GithubIdSchema,
      type: z.string().min(1),
      login: z.string().min(1).optional(),
    })
    .passthrough()
    .nullable()
    .optional(),
  created_at: GithubTimestampSchema,
  updated_at: GithubTimestampSchema,
});
export type GithubApiIssueComment = z.infer<typeof GithubApiIssueCommentSchema>;

const InstallationAccessTokenResponseSchema = z.object({
  token: z.string().min(1),
  expires_at: GithubTimestampSchema,
});

export const GithubApiCreatedIssueSchema = z.object({
  id: GithubIdSchema.optional(),
  number: z.number().int().positive(),
  title: z.string().optional(),
  state: z.enum(GITHUB_ISSUE_PR_STATES).optional(),
  html_url: z.string().url(),
  created_at: GithubTimestampSchema.optional(),
  updated_at: GithubTimestampSchema.optional(),
});
export type GithubApiCreatedIssue = z.infer<typeof GithubApiCreatedIssueSchema>;

export const GithubApiCreatedCheckRunSchema = z.object({
  id: GithubIdSchema,
  name: z.string().optional(),
  head_sha: GithubSha40Schema.optional(),
  status: z.enum(GITHUB_CHECK_RUN_STATUSES).optional(),
  conclusion: z.string().min(1).nullable().optional(),
  html_url: z.string().url().nullable().optional(),
});
export type GithubApiCreatedCheckRun = z.infer<typeof GithubApiCreatedCheckRunSchema>;

export const GithubApiInstallationRepositorySchema = z.object({
  id: GithubIdSchema,
  full_name: GithubRepoFullNameSchema,
  private: z.boolean().nullable().optional(),
  archived: z.boolean().nullable().optional(),
  default_branch: rejectNullBytes(z.string().min(1)).nullable().optional(),
  updated_at: z.union([GithubTimestampSchema, z.number().int().nonnegative()]).nullable().optional(),
});
export type GithubApiInstallationRepository = z.infer<typeof GithubApiInstallationRepositorySchema>;

const GithubApiInstallationRepositoriesResponseSchema = z.object({
  repositories: z.array(GithubApiInstallationRepositorySchema),
});

export interface GithubHttpClientOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxPages?: number;
  now?: () => number;
}

export class GithubHttpClient {
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly maxPages: number;
  private readonly now: () => number;

  constructor(options?: GithubHttpClientOptions) {
    this.fetchFn = options?.fetchFn ?? globalThis.fetch;
    this.timeoutMs = options?.timeoutMs ?? GITHUB_HTTP_TIMEOUT_MS;
    this.maxResponseBytes = options?.maxResponseBytes ?? GITHUB_MAX_RESPONSE_BYTES;
    this.maxPages = options?.maxPages ?? GITHUB_MAX_PAGES;
    this.now = options?.now ?? Date.now;
  }

  async createInstallationAccessToken(
    jwt: string,
    installationId: number,
    permissions: Record<string, string>,
    repositoryIds?: readonly number[],
  ): Promise<{ token: string; expires_at: string }> {
    const body: { permissions: Record<string, string>; repository_ids?: number[] } = { permissions };
    if (repositoryIds !== undefined) {
      if (repositoryIds.length === 0) {
        throw new GithubClientInputError("invalid GitHub parameter: repositoryIds must not be empty");
      }
      body.repository_ids = repositoryIds.map((id) => validatePositiveInt(id, "repositoryId"));
    }
    const { data } = await this.requestJson<unknown>({
      request: { endpoint: GithubEndpoint.CreateInstallationAccessToken, installationId },
      bearerToken: jwt,
      body,
      secrets: [jwt],
    });
    const parsed = InstallationAccessTokenResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw new GithubHttpError({
        kind: "invalid_response",
        endpoint: GithubEndpoint.CreateInstallationAccessToken,
        message: "invalid GitHub installation token response",
        secrets: [jwt],
      });
    }
    return parsed.data;
  }

  async createIssue(
    token: string,
    owner: string,
    repo: string,
    payload: { title: string; body: string },
  ): Promise<GithubApiCreatedIssue> {
    const { data } = await this.requestJson<unknown>({
      request: { endpoint: GithubEndpoint.CreateIssue, owner, repo },
      bearerToken: token,
      body: { title: payload.title, body: payload.body },
      secrets: [token],
    });
    const parsed = GithubApiCreatedIssueSchema.safeParse(data);
    if (!parsed.success || safeGithubHtmlUrl(parsed.data.html_url) === null) {
      throw new GithubHttpError({
        kind: "invalid_response",
        endpoint: GithubEndpoint.CreateIssue,
        message: "invalid GitHub create issue response",
        secrets: [token],
      });
    }
    return parsed.data;
  }

  /**
   * D6-3: opens a pull request; callers always pass `draft: true` so a human reviews before anything merges.
   * UNVERIFIED against the live API: "Create a pull request" needs Pull requests: write
   * (https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request).
   */
  async createPullRequest(
    token: string,
    owner: string,
    repo: string,
    payload: { title: string; head: string; base: string; body: string; draft: true },
  ): Promise<GithubApiCreatedIssue> {
    const { data } = await this.requestJson<unknown>({
      request: { endpoint: GithubEndpoint.CreatePullRequest, owner, repo },
      bearerToken: token,
      body: { title: payload.title, head: payload.head, base: payload.base, body: payload.body, draft: true },
      secrets: [token],
    });
    const parsed = GithubApiCreatedIssueSchema.safeParse(data);
    if (!parsed.success || safeGithubHtmlUrl(parsed.data.html_url) === null) {
      throw new GithubHttpError({
        kind: "invalid_response",
        endpoint: GithubEndpoint.CreatePullRequest,
        message: "invalid GitHub create pull request response",
        secrets: [token],
      });
    }
    return parsed.data;
  }

  async createCheckRun(
    token: string,
    owner: string,
    repo: string,
    payload: {
      name: string;
      head_sha: string;
      status: "completed";
      external_id: string;
      conclusion: "success" | "failure" | "neutral";
      output: {
        title: string;
        summary: string;
        text?: string;
      };
    },
  ): Promise<GithubApiCreatedCheckRun> {
    validateGithubSha(payload.head_sha);
    const { data } = await this.requestJson<unknown>({
      request: { endpoint: GithubEndpoint.CreateCheckRun, owner, repo },
      bearerToken: token,
      body: payload,
      secrets: [token],
    });
    const parsed = GithubApiCreatedCheckRunSchema.safeParse(data);
    if (
      !parsed.success ||
      (parsed.data.html_url !== undefined &&
        parsed.data.html_url !== null &&
        safeGithubHtmlUrl(parsed.data.html_url) === null)
    ) {
      throw new GithubHttpError({
        kind: "invalid_response",
        endpoint: GithubEndpoint.CreateCheckRun,
        message: "invalid GitHub create check run response",
        secrets: [token],
      });
    }
    return parsed.data;
  }

  async getPullRequest(
    token: string,
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<GithubApiPullRequest> {
    const { data } = await this.requestJson<unknown>({
      request: { endpoint: GithubEndpoint.GetPullRequest, owner, repo, pullNumber },
      bearerToken: token,
      secrets: [token],
    });
    const parsed = GithubApiPullRequestSchema.safeParse(data);
    if (!parsed.success) {
      throw new GithubHttpError({
        kind: "invalid_response",
        endpoint: GithubEndpoint.GetPullRequest,
        message: "invalid GitHub pull request response",
        secrets: [token],
      });
    }
    return parsed.data;
  }

  async listPullRequestFiles(
    token: string,
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<GithubApiPullRequestFile[]> {
    return this.requestPaginated({
      request: { endpoint: GithubEndpoint.ListPullRequestFiles, owner, repo, pullNumber },
      bearerToken: token,
      secrets: [token],
      extractItems: (raw) => {
        const parsed = GithubApiPullRequestFileListSchema.safeParse(raw);
        if (!parsed.success) {
          throw new GithubHttpError({
            kind: "invalid_response",
            endpoint: GithubEndpoint.ListPullRequestFiles,
            message: "invalid GitHub pull request files response",
            secrets: [token],
          });
        }
        return parsed.data;
      },
    });
  }

  async listInstallationRepositories(token: string): Promise<GithubApiInstallationRepository[]> {
    return this.requestPaginated({
      request: { endpoint: GithubEndpoint.ListInstallationRepositories, perPage: 100 },
      bearerToken: token,
      secrets: [token],
      extractItems: (raw) => {
        const parsed = GithubApiInstallationRepositoriesResponseSchema.safeParse(raw);
        if (!parsed.success) {
          throw new GithubHttpError({
            kind: "invalid_response",
            endpoint: GithubEndpoint.ListInstallationRepositories,
            message: "invalid GitHub installation repositories response",
            secrets: [token],
          });
        }
        return parsed.data.repositories;
      },
    });
  }

  async listOpenPullRequests(token: string, owner: string, repo: string): Promise<GithubApiPullRequest[]> {
    return this.requestPaginated({
      request: { endpoint: GithubEndpoint.ListPullRequests, owner, repo },
      bearerToken: token,
      secrets: [token],
      extractItems: (raw) => {
        const parsed = GithubApiPullRequestListSchema.safeParse(raw);
        if (!parsed.success) {
          throw new GithubHttpError({
            kind: "invalid_response",
            endpoint: GithubEndpoint.ListPullRequests,
            message: "invalid GitHub pull requests response",
            secrets: [token],
          });
        }
        return parsed.data;
      },
    });
  }

  async listCheckRuns(
    token: string,
    owner: string,
    repo: string,
    sha: string,
  ): Promise<GithubApiCheckRun[]> {
    return this.requestPaginated({
      request: { endpoint: GithubEndpoint.ListCheckRunsForRef, owner, repo, sha },
      bearerToken: token,
      secrets: [token],
      extractItems: (raw) => {
        const parsed = GithubApiCheckRunsResponseSchema.safeParse(raw);
        if (!parsed.success) {
          throw new GithubHttpError({
            kind: "invalid_response",
            endpoint: GithubEndpoint.ListCheckRunsForRef,
            message: "invalid GitHub check-runs response",
            secrets: [token],
          });
        }
        return parsed.data.check_runs;
      },
    });
  }

  async getCombinedStatus(
    token: string,
    owner: string,
    repo: string,
    sha: string,
  ): Promise<GithubApiCombinedStatus> {
    const { data } = await this.requestJson<unknown>({
      request: { endpoint: GithubEndpoint.GetCommitStatus, owner, repo, sha },
      bearerToken: token,
      secrets: [token],
    });
    const parsed = GithubApiCombinedStatusSchema.safeParse(data);
    if (!parsed.success) {
      throw new GithubHttpError({
        kind: "invalid_response",
        endpoint: GithubEndpoint.GetCommitStatus,
        message: "invalid GitHub commit status response",
        secrets: [token],
      });
    }
    return parsed.data;
  }

  async getIssueComment(
    token: string,
    owner: string,
    repo: string,
    commentId: number,
  ): Promise<GithubApiIssueComment> {
    const { data } = await this.requestJson<unknown>({
      request: { endpoint: GithubEndpoint.GetIssueComment, owner, repo, commentId },
      bearerToken: token,
      secrets: [token],
    });
    const parsed = GithubApiIssueCommentSchema.safeParse(data);
    if (!parsed.success || safeGithubHtmlUrl(parsed.data.html_url) === null) {
      throw new GithubHttpError({
        kind: "invalid_response",
        endpoint: GithubEndpoint.GetIssueComment,
        message: "invalid GitHub issue comment response",
        secrets: [token],
      });
    }
    return parsed.data;
  }

  async requestPaginated<T>(opts: {
    request: GithubEndpointRequest;
    bearerToken: string;
    extractItems: (pageData: unknown) => T[];
    secrets?: readonly string[];
  }): Promise<T[]> {
    const built = buildGithubRequestUrl(opts.request);
    if (built.method !== "GET") {
      throw new GithubClientInputError("pagination is only supported for GET requests");
    }

    const items: T[] = [];
    let currentUrl: URL | null = built.url;
    let pageCount = 0;

    while (currentUrl !== null && pageCount < this.maxPages) {
      pageCount++;
      const res = await this.executeUrl({
        method: "GET",
        url: currentUrl,
        endpointName: built.endpointName,
        bearerToken: opts.bearerToken,
        secrets: opts.secrets,
      });
      items.push(...opts.extractItems(res.data));
      currentUrl = parseNextLinkUrl(res.headers.get("link"), built.url, built.endpointName, opts.secrets);
    }

    return items;
  }

  async requestJson<T>(opts: {
    request: GithubEndpointRequest;
    bearerToken: string;
    body?: unknown;
    secrets?: readonly string[];
  }): Promise<{ data: T; headers: Headers; status: number }> {
    const built = buildGithubRequestUrl(opts.request);
    return this.executeUrl<T>({
      method: built.method,
      url: built.url,
      endpointName: built.endpointName,
      bearerToken: opts.bearerToken,
      body: opts.body,
      secrets: opts.secrets,
    });
  }

  private async executeUrl<T>(opts: {
    method: "GET" | "POST" | "PATCH";
    url: URL;
    endpointName: string;
    bearerToken: string;
    body?: unknown;
    secrets?: readonly string[];
  }): Promise<{ data: T; headers: Headers; status: number }> {
    if (opts.url.origin !== GITHUB_API_ORIGIN) {
      throw new GithubClientInputError("target URL origin is not allowed");
    }

    const secrets = opts.secrets ? [...opts.secrets, opts.bearerToken] : [opts.bearerToken];
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      "User-Agent": GITHUB_USER_AGENT,
      Authorization: `Bearer ${opts.bearerToken}`,
    };

    const init: RequestInit = {
      method: opts.method,
      headers,
      // Never follow redirects: fetch would carry the Authorization header to the redirect target (QA).
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs),
    };
    if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }

    let response: Response;
    try {
      response = await this.fetchFn(opts.url.toString(), init);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "network error";
      throw new GithubHttpError({
        kind: "network",
        endpoint: opts.endpointName,
        message: `GitHub request failed (${opts.endpointName}): ${msg}`,
        secrets,
      });
    }

    if (!response.ok) {
      // Drain/limit error response body safely without letting oversized payloads buffer in memory.
      let safeDetail = "";
      try {
        const rawErrText = await readResponseTextWithLimit(response, Math.min(this.maxResponseBytes, 64 * 1024));
        const parsedErr = JSON.parse(rawErrText) as { message?: unknown };
        if (typeof parsedErr?.message === "string") {
          safeDetail = `: ${parsedErr.message.slice(0, 200)}`;
        }
      } catch {
        // Ignore parse/size errors on non-2xx error bodies; classification relies on status & headers.
      }

      const { kind, resetAt } = classifyHttpFailure(response.status, response.headers, this.now());
      throw new GithubHttpError({
        kind,
        status: response.status,
        resetAt,
        endpoint: opts.endpointName,
        message: `GitHub API ${response.status} (${kind}) on ${opts.endpointName}${safeDetail}`,
        secrets,
      });
    }

    let rawText: string;
    try {
      rawText = await readResponseTextWithLimit(response, this.maxResponseBytes);
    } catch (err) {
      if (err instanceof GithubHttpError) throw err;
      throw new GithubHttpError({
        kind: "invalid_response",
        status: response.status,
        endpoint: opts.endpointName,
        message: `failed to read GitHub response on ${opts.endpointName}`,
        secrets,
      });
    }

    if (rawText.length === 0) {
      throw new GithubHttpError({
        kind: "invalid_response",
        status: response.status,
        endpoint: opts.endpointName,
        message: `empty GitHub JSON response on ${opts.endpointName}`,
        secrets,
      });
    }

    try {
      const data = JSON.parse(rawText) as T;
      return { data, headers: response.headers, status: response.status };
    } catch {
      throw new GithubHttpError({
        kind: "invalid_response",
        status: response.status,
        endpoint: opts.endpointName,
        message: `invalid JSON from GitHub on ${opts.endpointName}`,
        secrets,
      });
    }
  }
}

async function readResponseTextWithLimit(response: Response, maxBytes: number): Promise<string> {
  const clHeader = response.headers.get("content-length");
  if (clHeader !== null && /^\d+$/.test(clHeader.trim())) {
    const declaredBytes = Number(clHeader.trim());
    if (declaredBytes > maxBytes) {
      throw new GithubHttpError({
        kind: "invalid_response",
        status: response.status,
        endpoint: "response",
        message: `GitHub response exceeded ${maxBytes} byte limit`,
      });
    }
  }

  if (!response.body) {
    const buf = await response.arrayBuffer();
    if (buf.byteLength > maxBytes) {
      throw new GithubHttpError({
        kind: "invalid_response",
        status: response.status,
        endpoint: "response",
        message: `GitHub response exceeded ${maxBytes} byte limit`,
      });
    }
    return new TextDecoder("utf-8").decode(buf);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new GithubHttpError({
            kind: "invalid_response",
            status: response.status,
            endpoint: "response",
            message: `GitHub response exceeded ${maxBytes} byte limit`,
          });
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(combined);
}

function classifyHttpFailure(
  status: number,
  headers: Headers,
  nowMs: number,
): { kind: GithubHttpErrorKind; resetAt: Date | null } {
  const remaining = headers.get("x-ratelimit-remaining");
  const retryAfter = headers.get("retry-after");
  const rateLimitReset = headers.get("x-ratelimit-reset");

  if (status === 429 || (status === 403 && (remaining === "0" || retryAfter !== null))) {
    return {
      kind: "rate_limited",
      resetAt: parseRateLimitReset(retryAfter, rateLimitReset, nowMs),
    };
  }
  if (status === 401) return { kind: "unauthorized", resetAt: null };
  if (status === 403) return { kind: "forbidden", resetAt: null };
  if (status === 404) return { kind: "not_found", resetAt: null };
  if (status >= 500 && status <= 599) return { kind: "server_error", resetAt: null };
  return { kind: "invalid_response", resetAt: null };
}

function parseRateLimitReset(
  retryAfter: string | null,
  rateLimitReset: string | null,
  nowMs: number,
): Date | null {
  if (retryAfter !== null) {
    const trimmed = retryAfter.trim();
    if (/^\d+$/.test(trimmed)) {
      return new Date(nowMs + Number(trimmed) * 1000);
    }
    const parsedDate = Date.parse(trimmed);
    if (!Number.isNaN(parsedDate)) {
      return new Date(parsedDate);
    }
  }
  if (rateLimitReset !== null) {
    const trimmed = rateLimitReset.trim();
    if (/^\d+$/.test(trimmed)) {
      return new Date(Number(trimmed) * 1000);
    }
  }
  return null;
}

function parseNextLinkUrl(
  linkHeader: string | null,
  expectedBaseUrl: URL,
  endpointName: string,
  secrets?: readonly string[],
): URL | null {
  if (!linkHeader) return null;
  const parts = linkHeader.split(",");
  for (const part of parts) {
    const match = part.match(/<([^>]+)>\s*;\s*[^]*?\brel="next"/i);
    if (!match) continue;
    let nextUrl: URL;
    try {
      nextUrl = new URL(match[1]!);
    } catch {
      throw new GithubHttpError({
        kind: "invalid_response",
        endpoint: endpointName,
        message: "invalid GitHub Link next URL",
        secrets,
      });
    }
    // Pin pagination links to api.github.com and the exact same allowlisted endpoint path.
    if (nextUrl.origin !== GITHUB_API_ORIGIN || nextUrl.pathname !== expectedBaseUrl.pathname) {
      throw new GithubHttpError({
        kind: "invalid_response",
        endpoint: endpointName,
        message: "disallowed GitHub Link next URL target",
        secrets,
      });
    }
    return nextUrl;
  }
  return null;
}
