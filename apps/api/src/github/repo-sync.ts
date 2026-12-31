import { sanitizeUntrustedGithubMarkdown, taskPullRequestTitle } from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import {
  pushRunBranch,
  safeGit,
  syncRepoMirror,
  type PushRunBranchOptions,
  type SyncRepoMirrorOptions,
} from "@aidevteam/worker-runtime";
import type { GithubHttpClient } from "./client/github-http";
import type { GithubAppPermissions, InstallationTokenProvider } from "./client/installation-token";
import { isInstallationOwnedByOrg, type LegacyInstallationFallback } from "./org-installation";

// UNVERIFIED against the live App: reading repository contents with an installation token needs
// "Contents: read" (https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps).
// conixaicenter has Contents: Read-only (D-2026-12-01-06), so no permission change is needed for D6-2.
export const REPO_MIRROR_GITHUB_PERMISSIONS: Readonly<GithubAppPermissions> = {
  contents: "read",
  metadata: "read",
};

// D6-3 (Q1 approved, D-2026-12-12-13): push one ai/* branch and open a draft PR on the linked repo only.
// UNVERIFIED against the live App until the Owner accepts the new Contents: write permission on the installation.
export const RUN_PUBLISH_GITHUB_PERMISSIONS: Readonly<GithubAppPermissions> = {
  contents: "write",
  pull_requests: "write",
  metadata: "read",
};

const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const PR_BODY_SUMMARY_MAX = 2000;

export class RepoSyncError extends Error {
  constructor(
    readonly code:
      | "repo_not_linked"
      | "repo_ambiguous"
      | "repo_unavailable"
      | "repo_sync_failed"
      | "publish_branch_mismatch"
      | "publish_push_failed"
      | "publish_pr_failed",
  ) {
    super(code);
    this.name = "RepoSyncError";
  }
}

export interface RepoSyncTarget {
  orgId: string;
  projectSlug: string;
  repoRoot: string;
  repoPath: string;
  /** RUN-CANCEL-1: stops a running fetch when the run is cancelled. */
  signal?: AbortSignal;
}

export interface RepoSyncResult {
  /** Ref to start a coding run from, e.g. `refs/remotes/origin/main`. */
  baseRef: string;
}

/**
 * D-6 slice D6-2: mirrors the single GitHub repository linked to a project (`project_repositories`)
 * using an installation token scoped to that repository with read-only contents access.
 */
export class GithubRepoSyncer {
  constructor(
    private readonly pool: Pool,
    private readonly tokens: Pick<InstallationTokenProvider, "getToken">,
    private readonly installationOrFallback?: number | LegacyInstallationFallback,
    private readonly mirror: (options: SyncRepoMirrorOptions) => Promise<void> = syncRepoMirror,
  ) {}

  async sync(target: RepoSyncTarget): Promise<RepoSyncResult> {
    const repo = await loadLinkedRepo(this.pool, target, this.installationOrFallback);
    let token: string;
    try {
      token = await this.tokens.getToken(REPO_MIRROR_GITHUB_PERMISSIONS, repo.installationId, [repo.repoId]);
    } catch {
      throw new RepoSyncError("repo_sync_failed");
    }
    try {
      await this.mirror({
        repoRoot: target.repoRoot,
        repoPath: target.repoPath,
        fullName: repo.fullName,
        token,
        signal: target.signal,
      });
    } catch {
      throw new RepoSyncError("repo_sync_failed");
    }
    return { baseRef: `refs/remotes/origin/${repo.defaultBranch}` };
  }
}

export interface LinkedRepo {
  repoId: number;
  fullName: string;
  defaultBranch: string;
  installationId: number;
}

/** The single, usable GitHub repository linked to a project on an active installation owned by the org (fail closed). */
export async function loadLinkedRepo(
  pool: Pool,
  target: { orgId: string; projectSlug: string },
  installationOrFallback?: number | LegacyInstallationFallback,
): Promise<LinkedRepo> {
  const rows = (
    await pool.query<{
      repo_id: string;
      full_name: string;
      installation_id: string | null;
      default_branch: string | null;
      archived: boolean | null;
      removed_at: Date | null;
    }>(
      `SELECT r.id AS repo_id, r.full_name, r.installation_id, r.default_branch, r.archived, r.removed_at
         FROM project_repositories pr
         JOIN projects p ON p.id = pr.project_id AND p.org_id = pr.org_id
         JOIN github_repositories r ON r.id = pr.repo_id
        WHERE pr.org_id = $1 AND p.slug = $2`,
      [target.orgId, target.projectSlug],
    )
  ).rows;
  if (rows.length === 0) throw new RepoSyncError("repo_not_linked");
  if (rows.length > 1) throw new RepoSyncError("repo_ambiguous");
  const repo = rows[0]!;
  const defaultBranch = repo.default_branch ?? "";
  const repoInstId = repo.installation_id !== null ? Number(repo.installation_id) : null;
  if (
    repo.removed_at !== null ||
    repo.archived === true ||
    repoInstId === null ||
    !BRANCH_RE.test(defaultBranch) ||
    defaultBranch.includes("..")
  ) {
    throw new RepoSyncError("repo_unavailable");
  }
  if (typeof installationOrFallback === "number") {
    if (repoInstId !== installationOrFallback) {
      throw new RepoSyncError("repo_unavailable");
    }
  } else {
    const owned = await isInstallationOwnedByOrg(pool, target.orgId, repoInstId, installationOrFallback);
    if (!owned) {
      throw new RepoSyncError("repo_unavailable");
    }
  }
  return {
    repoId: Number(repo.repo_id),
    fullName: repo.full_name,
    defaultBranch,
    installationId: repoInstId,
  };
}

export interface RunPublishTarget {
  orgId: string;
  projectSlug: string;
  repoRoot: string;
  repoPath: string;
  branch: string;
  headSha: string;
  taskNumber: number;
  taskTitle: string;
  runId: string;
  /** Model-written summary: untrusted, sanitized before it reaches GitHub. */
  summary: string;
  /** RUN-CANCEL-1: checked before the push and before the PR; a push or PR request already running finishes. */
  signal?: AbortSignal;
}

export interface RunPublishResult {
  prNumber: number;
  htmlUrl: string;
}

/**
 * D-6 slice D6-3: pushes the run's `ai/*` branch to the linked repository and opens a **draft** pull request.
 * The PR never merges itself: a person reviews it (PACE policy 6, D-6). The task is linked to the PR by the existing
 * webhook sync, which matches the `ai/t<n>-…` branch and the `[<project>#<n>]` title.
 */
export class GithubRunPublisher {
  constructor(
    private readonly pool: Pool,
    private readonly tokens: Pick<InstallationTokenProvider, "getToken">,
    private readonly github: Pick<GithubHttpClient, "createPullRequest">,
    private readonly installationOrFallback?: number | LegacyInstallationFallback,
    private readonly push: (options: PushRunBranchOptions) => Promise<void> = pushRunBranch,
    private readonly readBranchSha: (repoPath: string, branch: string) => Promise<string> = defaultReadBranchSha,
  ) {}

  async publish(target: RunPublishTarget): Promise<RunPublishResult> {
    const repo = await loadLinkedRepo(this.pool, target, this.installationOrFallback);
    if (!target.branch.startsWith("ai/") || !SHA_RE.test(target.headSha)) {
      throw new RepoSyncError("publish_branch_mismatch");
    }
    // Push only what this run committed: the local branch must still point at the verified head.
    const localSha = await this.readBranchSha(target.repoPath, target.branch).catch(() => "");
    if (localSha !== target.headSha) {
      throw new RepoSyncError("publish_branch_mismatch");
    }

    let token: string;
    try {
      token = await this.tokens.getToken(RUN_PUBLISH_GITHUB_PERMISSIONS, repo.installationId, [repo.repoId]);
    } catch {
      throw new RepoSyncError("publish_push_failed");
    }
    target.signal?.throwIfAborted();
    try {
      await this.push({
        repoRoot: target.repoRoot,
        repoPath: target.repoPath,
        fullName: repo.fullName,
        token,
        branch: target.branch,
      });
    } catch {
      throw new RepoSyncError("publish_push_failed");
    }

    target.signal?.throwIfAborted();
    const [owner, name] = repo.fullName.split("/") as [string, string];
    const body = runPullRequestBody(target);
    try {
      const pr = await this.github.createPullRequest(token, owner, name, {
        title: taskPullRequestTitle(target.projectSlug, target.taskNumber, target.taskTitle),
        head: target.branch,
        base: repo.defaultBranch,
        body,
        draft: true,
      });
      return { prNumber: pr.number, htmlUrl: pr.html_url };
    } catch {
      throw new RepoSyncError("publish_pr_failed");
    }
  }
}

/** Draft PR body for a run: fixed Vietnamese header plus the sanitized, untrusted agent summary. */
export function runPullRequestBody(target: {
  projectSlug: string;
  taskNumber: number;
  runId: string;
  headSha: string;
  summary: string;
}): string {
  const summary = sanitizeUntrustedGithubMarkdown(target.summary).slice(0, PR_BODY_SUMMARY_MAX);
  return [
    "> **Draft do agent đề xuất (D-6).** Cần người review trước khi merge. Không tự merge.",
    "",
    `- Task: \`${target.projectSlug}#${target.taskNumber}\``,
    `- Run: \`${target.runId}\``,
    `- Commit: \`${target.headSha}\``,
    "",
    "### Tóm tắt của agent (dữ liệu chưa kiểm chứng)",
    "",
    summary,
  ].join("\n");
}

async function defaultReadBranchSha(repoPath: string, branch: string): Promise<string> {
  const r = await safeGit(["rev-parse", "--verify", "--end-of-options", `refs/heads/${branch}^{commit}`], { cwd: repoPath });
  return r.stdout.trim();
}
