import type { GithubAppJwtSigner } from "./app-jwt";
import { GithubClientInputError, GithubHttpError } from "./errors";
import type { GithubHttpClient } from "./github-http";

export type GithubAppPermissionAccess = "read" | "write" | "admin";
export type GithubAppPermissions = Record<string, GithubAppPermissionAccess>;

// UNVERIFIED: GitHub REST API "Create an installation access token for an app"
// (https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app)
// and "Permissions required for GitHub Apps"
// (https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps)
// use snake_case permission keys: pull_requests, checks, statuses, metadata.
export const RECONCILE_GITHUB_PERMISSIONS: Readonly<GithubAppPermissions> = {
  pull_requests: "read",
  checks: "read",
  statuses: "read",
  metadata: "read",
};

export const ISSUE_CREATE_GITHUB_PERMISSIONS: Readonly<GithubAppPermissions> = {
  issues: "write",
  metadata: "read",
};

export const PR_REVIEW_GITHUB_PERMISSIONS: Readonly<GithubAppPermissions> = {
  pull_requests: "read",
  metadata: "read",
};

export const CHECK_RUN_CREATE_GITHUB_PERMISSIONS: Readonly<GithubAppPermissions> = {
  checks: "write",
  metadata: "read",
};

// UNVERIFIED: GitHub REST API "Get an issue comment"
// (https://docs.github.com/en/rest/issues/comments#get-an-issue-comment)
// minimal read permission: issues: read + metadata: read (verify against GitHub Docs for PR issue comments).
export const APPROVAL_VERIFY_GITHUB_PERMISSIONS: Readonly<GithubAppPermissions> = {
  issues: "read",
  metadata: "read",
};

export const INSTALLATION_REPO_LIST_GITHUB_PERMISSIONS: Readonly<GithubAppPermissions> = {
  metadata: "read",
};

export const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;

interface CachedToken {
  token: string;
  expiresAtMs: number;
}

export interface InstallationTokenProviderOptions {
  installationId?: number | null;
  signer: Pick<GithubAppJwtSigner, "sign">;
  httpClient: Pick<GithubHttpClient, "createInstallationAccessToken">;
  now?: () => number;
  refreshBufferMs?: number;
}

function canonicalizePermissions(permissions: GithubAppPermissions): string {
  return Object.keys(permissions)
    .sort()
    .map((k) => `${k}:${permissions[k]}`)
    .join(",");
}

export class InstallationTokenProvider {
  private readonly installationId: number | null;
  private readonly signer: Pick<GithubAppJwtSigner, "sign">;
  private readonly httpClient: Pick<GithubHttpClient, "createInstallationAccessToken">;
  private readonly now: () => number;
  private readonly refreshBufferMs: number;

  private readonly cache = new Map<string, CachedToken>();
  private readonly inFlight = new Map<string, Promise<CachedToken>>();

  constructor(options: InstallationTokenProviderOptions) {
    this.installationId = options.installationId ?? null;
    this.signer = options.signer;
    this.httpClient = options.httpClient;
    this.now = options.now ?? Date.now;
    this.refreshBufferMs = options.refreshBufferMs ?? TOKEN_REFRESH_BUFFER_MS;
  }

  async getToken(
    permissions: GithubAppPermissions = RECONCILE_GITHUB_PERMISSIONS,
    installationIdOverride?: number,
    repositoryIds?: readonly number[],
  ): Promise<string> {
    const installationId = installationIdOverride ?? this.installationId;
    if (installationId === null || !Number.isSafeInteger(installationId) || installationId <= 0) {
      throw new GithubClientInputError("missing GitHub App installationId");
    }
    const normalizedRepoIds =
      repositoryIds !== undefined ? Array.from(new Set(repositoryIds)).sort((a, b) => a - b) : undefined;
    const repoSuffix = normalizedRepoIds !== undefined ? `:repos=${normalizedRepoIds.join(",")}` : "";
    const cacheKey = `${installationId}:${canonicalizePermissions(permissions)}${repoSuffix}`;

    const existing = this.cache.get(cacheKey);
    if (existing && existing.expiresAtMs - this.now() > this.refreshBufferMs) {
      return existing.token;
    }

    const active = this.inFlight.get(cacheKey);
    if (active) {
      const resolved = await active;
      return resolved.token;
    }

    const fetchPromise = this.fetchAndCache(cacheKey, installationId, permissions, normalizedRepoIds);
    this.inFlight.set(cacheKey, fetchPromise);
    try {
      const resolved = await fetchPromise;
      return resolved.token;
    } finally {
      this.inFlight.delete(cacheKey);
    }
  }

  private async fetchAndCache(
    cacheKey: string,
    installationId: number,
    permissions: GithubAppPermissions,
    repositoryIds?: readonly number[],
  ): Promise<CachedToken> {
    const jwt = this.signer.sign(this.now());
    const res = await this.httpClient.createInstallationAccessToken(jwt, installationId, permissions, repositoryIds);
    const expiresAtMs = Date.parse(res.expires_at);
    if (Number.isNaN(expiresAtMs)) {
      throw new GithubHttpError({
        kind: "invalid_response",
        endpoint: "POST /app/installations/{installation_id}/access_tokens",
        message: "invalid installation token expires_at timestamp",
        secrets: [jwt, res.token],
      });
    }
    const entry: CachedToken = { token: res.token, expiresAtMs };
    this.cache.set(cacheKey, entry);
    return entry;
  }
}
