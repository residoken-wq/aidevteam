import type { Pool } from "@aidevteam/db";
import { RepoMirrorError, syncRepoMirror, type SyncRepoMirrorOptions } from "@aidevteam/worker-runtime";
import type { GithubAppPermissions, InstallationTokenProvider } from "./client/installation-token";

// UNVERIFIED against the live App: reading repository contents with an installation token needs
// "Contents: read" (https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps).
// conixaicenter has Contents: Read-only (D-2026-12-01-06), so no permission change is needed for D6-2.
export const REPO_MIRROR_GITHUB_PERMISSIONS: Readonly<GithubAppPermissions> = {
  contents: "read",
  metadata: "read",
};

const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

export class RepoSyncError extends Error {
  constructor(readonly code: "repo_not_linked" | "repo_ambiguous" | "repo_unavailable" | "repo_sync_failed") {
    super(code);
    this.name = "RepoSyncError";
  }
}

export interface RepoSyncTarget {
  orgId: string;
  projectSlug: string;
  repoRoot: string;
  repoPath: string;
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
    private readonly installationId: number,
    private readonly mirror: (options: SyncRepoMirrorOptions) => Promise<void> = syncRepoMirror,
  ) {}

  async sync(target: RepoSyncTarget): Promise<RepoSyncResult> {
    const rows = (
      await this.pool.query<{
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
    if (
      repo.removed_at !== null ||
      repo.archived === true ||
      repo.installation_id === null ||
      Number(repo.installation_id) !== this.installationId ||
      !BRANCH_RE.test(defaultBranch) ||
      defaultBranch.includes("..")
    ) {
      throw new RepoSyncError("repo_unavailable");
    }

    let token: string;
    try {
      token = await this.tokens.getToken(REPO_MIRROR_GITHUB_PERMISSIONS, this.installationId, [Number(repo.repo_id)]);
    } catch {
      throw new RepoSyncError("repo_sync_failed");
    }
    try {
      await this.mirror({ repoRoot: target.repoRoot, repoPath: target.repoPath, fullName: repo.full_name, token });
    } catch (err) {
      if (err instanceof RepoMirrorError) throw new RepoSyncError("repo_sync_failed");
      throw new RepoSyncError("repo_sync_failed");
    }
    return { baseRef: `refs/remotes/origin/${defaultBranch}` };
  }
}
