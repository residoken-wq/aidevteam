import { validateRepoSlug } from "./config.mjs";
import { redactText } from "./redact.mjs";

const GITHUB_API_ORIGIN = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";

export class GitHubDisallowedEndpointError extends Error {
  constructor(method, apiPath) {
    super(`Disallowed GitHub API request: ${method} ${apiPath}`);
    this.name = "GitHubDisallowedEndpointError";
  }
}

export class GitHubDryRunError extends Error {
  constructor(method, apiPath) {
    super(`Blocked write in --dry-run mode: ${method} ${apiPath}`);
    this.name = "GitHubDryRunError";
  }
}

export class GitHubAuthError extends Error {
  constructor(status, message) {
    super(`GitHub authentication/authorization error (${status}): ${message}`);
    this.name = "GitHubAuthError";
    this.status = status;
  }
}

export class GitHubRateLimitError extends Error {
  constructor(retryAtMs, status) {
    super(`GitHub rate limit hit (${status}); retry after ${new Date(retryAtMs).toISOString()}`);
    this.name = "GitHubRateLimitError";
    this.status = status;
    this.retryAtMs = retryAtMs;
  }
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseRetryAfterMs(headers, nowMs) {
  const retryAfter = headers?.get?.("retry-after");
  if (retryAfter) {
    if (/^\d+$/.test(retryAfter.trim())) {
      return nowMs + Number(retryAfter.trim()) * 1000;
    }
    const parsedDate = Date.parse(retryAfter);
    if (Number.isFinite(parsedDate)) {
      return parsedDate;
    }
  }
  const resetHeader = headers?.get?.("x-ratelimit-reset");
  if (resetHeader && /^\d+$/.test(resetHeader.trim())) {
    return Number(resetHeader.trim()) * 1000;
  }
  return nowMs + 60_000;
}

function isRateLimitResponse(status, headers, bodyText) {
  if (status === 429) return true;
  if (status !== 403) return false;
  if (headers?.get?.("retry-after")) return true;
  if (headers?.get?.("x-ratelimit-remaining") === "0") return true;
  return /rate limit/i.test(bodyText ?? "");
}

/**
 * GitHub REST API client enforcing:
 * - Fixed https://api.github.com origin
 * - Strict endpoint & HTTP method allowlist (only issue comment and PR create writes)
 * - Fail-closed --dry-run guard
 * - No retry loops on 401/403; explicit retry-after/x-ratelimit-reset handling
 */
export class GitHubClient {
  constructor({
    repo,
    token,
    dryRun = false,
    fetchImpl = globalThis.fetch,
    nowMs = () => Date.now(),
  }) {
    this.repo = validateRepoSlug(repo);
    if (typeof token !== "string" || token.trim().length === 0) {
      throw new Error("GitHubClient requires a non-empty token");
    }
    if (typeof fetchImpl !== "function") {
      throw new Error("GitHubClient requires fetchImpl");
    }
    this.token = token.trim();
    this.dryRun = Boolean(dryRun);
    this.fetchImpl = fetchImpl;
    this.nowMs = nowMs;

    const repoEsc = escapeRegex(this.repo);
    this._allowedGet = [
      /^\/user$/,
      new RegExp(`^\\/repos\\/${repoEsc}\\/issues$`),
      new RegExp(`^\\/repos\\/${repoEsc}\\/issues\\/\\d+\\/comments$`),
      new RegExp(`^\\/repos\\/${repoEsc}\\/pulls$`),
      new RegExp(`^\\/repos\\/${repoEsc}\\/pulls\\/\\d+$`),
      new RegExp(`^\\/repos\\/${repoEsc}\\/commits\\/[0-9a-fA-F]{40}\\/check-runs$`),
      new RegExp(`^\\/repos\\/${repoEsc}\\/actions\\/jobs\\/\\d+\\/logs$`),
    ];
    this._allowedPost = [
      new RegExp(`^\\/repos\\/${repoEsc}\\/issues\\/\\d+\\/comments$`),
      new RegExp(`^\\/repos\\/${repoEsc}\\/pulls$`),
    ];
  }

  _assertAllowed(method, apiPath) {
    const upper = String(method ?? "").toUpperCase();
    if (typeof apiPath !== "string" || !apiPath.startsWith("/")) {
      throw new GitHubDisallowedEndpointError(upper, String(apiPath));
    }
    const pathname = new URL(apiPath, GITHUB_API_ORIGIN).pathname;
    if (upper === "GET") {
      if (!this._allowedGet.some((re) => re.test(pathname))) {
        throw new GitHubDisallowedEndpointError(upper, pathname);
      }
      return pathname;
    }
    if (upper === "POST") {
      if (!this._allowedPost.some((re) => re.test(pathname))) {
        throw new GitHubDisallowedEndpointError(upper, pathname);
      }
      if (this.dryRun) {
        throw new GitHubDryRunError(upper, pathname);
      }
      return pathname;
    }
    throw new GitHubDisallowedEndpointError(upper, pathname);
  }

  async request(method, apiPath, { body, raw = false } = {}) {
    const upper = String(method ?? "").toUpperCase();
    const pathname = this._assertAllowed(upper, apiPath);
    const url = new URL(apiPath, GITHUB_API_ORIGIN).toString();
    const isLogDownload = upper === "GET" && /\/actions\/jobs\/\d+\/logs$/.test(pathname);

    const headers = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${this.token}`,
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      "User-Agent": "aidevteam-agy-loop",
    };
    const init = {
      method: upper,
      headers,
      redirect: isLogDownload ? "manual" : "follow",
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }

    let res = await this.fetchImpl(url, init);
    if (isLogDownload && res && res.status >= 300 && res.status < 400) {
      const location = res.headers?.get?.("location");
      if (!location || !location.startsWith("https://")) {
        throw new Error("Invalid redirect location for job log download");
      }
      // Never forward GitHub Authorization header to signed blob storage redirect targets.
      res = await this.fetchImpl(location, {
        method: "GET",
        headers: { "User-Agent": "aidevteam-agy-loop" },
      });
    }

    if (!res) {
      throw new Error(`GitHub ${upper} ${pathname} returned empty response`);
    }

    if (!res.ok) {
      const rawText = typeof res.text === "function" ? await res.text() : "";
      const safeText = redactText(rawText, [this.token]).slice(0, 300);
      if (isRateLimitResponse(res.status, res.headers, rawText)) {
        throw new GitHubRateLimitError(parseRetryAfterMs(res.headers, this.nowMs()), res.status);
      }
      if (res.status === 401 || res.status === 403) {
        throw new GitHubAuthError(res.status, safeText || "check tokenFile permissions and scopes");
      }
      throw new Error(`GitHub ${upper} ${pathname} failed (${res.status}): ${safeText}`);
    }

    return raw ? await res.text() : await res.json();
  }

  async _paginate(basePath, arrayKey = null) {
    const out = [];
    const sep = basePath.includes("?") ? "&" : "?";
    for (let page = 1; page <= 50; page++) {
      const payload = await this.request("GET", `${basePath}${sep}per_page=100&page=${page}`);
      const items = arrayKey ? payload?.[arrayKey] : payload;
      if (!Array.isArray(items)) {
        throw new Error(`Unexpected response shape from ${basePath}`);
      }
      out.push(...items);
      if (items.length < 100) break;
      if (arrayKey && typeof payload?.total_count === "number" && out.length >= payload.total_count) {
        break;
      }
    }
    return out;
  }

  async getSelfUser() {
    return await this.request("GET", "/user");
  }

  async listOpenIssuesByLabel(label) {
    const encoded = encodeURIComponent(label);
    return await this._paginate(
      `/repos/${this.repo}/issues?state=open&labels=${encoded}&sort=created&direction=asc`,
    );
  }

  async listIssueComments(issueNumber) {
    return await this._paginate(`/repos/${this.repo}/issues/${issueNumber}/comments`);
  }

  async hasSelfMarkerComment(issueNumber, selfUserId, marker) {
    const comments = await this.listIssueComments(issueNumber);
    return comments.some(
      (c) =>
        c?.user?.id === selfUserId &&
        typeof c?.body === "string" &&
        c.body.includes(marker),
    );
  }

  async createIssueComment(issueNumber, body) {
    return await this.request("POST", `/repos/${this.repo}/issues/${issueNumber}/comments`, {
      body: { body },
    });
  }

  async listOpenPullsForBranch(branch) {
    const [owner] = this.repo.split("/");
    const head = encodeURIComponent(`${owner}:${branch}`);
    return await this.request("GET", `/repos/${this.repo}/pulls?state=open&head=${head}`);
  }

  async getPull(pullNumber) {
    return await this.request("GET", `/repos/${this.repo}/pulls/${pullNumber}`);
  }

  async createPullRequest({ title, head, base = "main", body }) {
    return await this.request("POST", `/repos/${this.repo}/pulls`, {
      body: { title, head, base, body },
    });
  }

  async listCheckRuns(headSha) {
    return await this._paginate(`/repos/${this.repo}/commits/${headSha}/check-runs`, "check_runs");
  }

  async getJobLog(jobId) {
    return await this.request("GET", `/repos/${this.repo}/actions/jobs/${jobId}/logs`, {
      raw: true,
    });
  }
}
