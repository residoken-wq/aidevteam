import {
  CLAUDE_REVIEW_CHECK_NAME,
  isTrustedClaudeReviewCheck,
  type GithubCheckRunStatus,
  type ProjectGithubCheck,
} from "@aidevteam/contracts";

export interface GithubCheckRunRow {
  id: string;
  repo_id: string;
  head_sha: string;
  name: string;
  status: GithubCheckRunStatus;
  conclusion: string | null;
  app_slug: string | null;
  app_id: string | null;
  completed_at: Date | null;
}

/**
 * Group github_check_runs rows by `<repo_id>:<head_sha>` and pin `claude-review`
 * checks against the configured trusted GitHub App ID (fail closed).
 */
export function groupCheckRunsByRepoSha(
  rows: readonly GithubCheckRunRow[],
  trustedAppId: number | null | undefined,
): Map<string, ProjectGithubCheck[]> {
  const checksByKey = new Map<string, ProjectGithubCheck[]>();
  for (const c of rows) {
    const key = `${c.repo_id}:${c.head_sha}`;
    let list = checksByKey.get(key);
    if (!list) {
      list = [];
      checksByKey.set(key, list);
    }
    const appId = c.app_id !== null ? Number(c.app_id) : null;
    const item: ProjectGithubCheck = {
      id: Number(c.id),
      name: c.name,
      status: c.status,
      conclusion: c.conclusion,
      appSlug: c.app_slug,
      appId,
      completedAt: c.completed_at ? c.completed_at.toISOString() : null,
    };
    if (c.name === CLAUDE_REVIEW_CHECK_NAME) {
      item.trusted = isTrustedClaudeReviewCheck({ name: c.name, appId }, trustedAppId);
    }
    list.push(item);
  }
  return checksByKey;
}
