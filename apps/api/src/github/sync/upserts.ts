import type { PoolClient } from "@aidevteam/db";
import type {
  ApprovalVerificationEnqueueData,
  CheckRunUpsertData,
  CommitStatusUpsertData,
  IssueUpsertData,
  PullRequestUpsertData,
  RepositoryUpsertData,
  SyncOperation,
} from "./processor";
import { relinkPullRequest } from "./relink";

export { relinkPullRequest };

/** Order sync operations deterministically to avoid AB-BA deadlocks across concurrent workers. */
export function orderSyncOperations(ops: SyncOperation[]): SyncOperation[] {
  const repoUps: Extract<SyncOperation, { kind: "upsert_repository" }>[] = [];
  const rest: SyncOperation[] = [];
  for (const op of ops) {
    if (op.kind === "upsert_repository") {
      repoUps.push(op);
    } else {
      rest.push(op);
    }
  }
  repoUps.sort((a, b) => a.repo.id - b.repo.id);
  return [...repoUps, ...rest];
}

export async function upsertRepository(client: PoolClient, r: RepositoryUpsertData): Promise<void> {
  await client.query(
    `INSERT INTO github_repositories (
       id, installation_id, full_name, private, archived, default_branch, removed_at, gh_updated_at, synced_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
     ON CONFLICT (id) DO UPDATE SET
       installation_id = COALESCE(EXCLUDED.installation_id, github_repositories.installation_id),
       full_name = EXCLUDED.full_name,
       private = COALESCE(EXCLUDED.private, github_repositories.private),
       archived = COALESCE(EXCLUDED.archived, github_repositories.archived),
       default_branch = COALESCE(EXCLUDED.default_branch, github_repositories.default_branch),
       removed_at = CASE
         WHEN $9::boolean THEN COALESCE(github_repositories.removed_at, EXCLUDED.removed_at)
         WHEN $10::boolean THEN NULL
         ELSE github_repositories.removed_at
       END,
       gh_updated_at = CASE
         WHEN EXCLUDED.gh_updated_at IS NOT NULL
              AND (github_repositories.gh_updated_at IS NULL OR EXCLUDED.gh_updated_at >= github_repositories.gh_updated_at)
           THEN EXCLUDED.gh_updated_at
         ELSE github_repositories.gh_updated_at
       END,
       synced_at = EXCLUDED.synced_at`,
    [
      r.id,
      r.installationId,
      r.fullName,
      r.private,
      r.archived,
      r.defaultBranch,
      r.removedAt,
      r.ghUpdatedAt,
      r.markRemoved,
      r.clearRemoved,
    ],
  );
}

export async function markInstallationRepositoriesRemoved(
  client: PoolClient,
  installationId: number,
  removedAt: Date,
): Promise<void> {
  await client.query(
    `UPDATE github_repositories
        SET removed_at = COALESCE(removed_at, $2),
            synced_at = now()
      WHERE installation_id = $1`,
    [installationId, removedAt],
  );
}

/**
 * Upsert pull request only when incoming gh_updated_at is at least as new as stored state.
 * Returns true when a row was inserted or updated, false when a stale event was ignored.
 */
export async function upsertPullRequest(client: PoolClient, pr: PullRequestUpsertData): Promise<boolean> {
  const res = await client.query(
    `INSERT INTO github_pull_requests (
       repo_id, number, gh_id, title, state, merged, draft,
       head_ref, head_sha, head_repo_id, base_ref, base_sha, author_login, html_url, gh_updated_at, synced_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, now())
     ON CONFLICT (repo_id, number) DO UPDATE SET
       gh_id = EXCLUDED.gh_id,
       title = EXCLUDED.title,
       state = EXCLUDED.state,
       merged = EXCLUDED.merged,
       draft = EXCLUDED.draft,
       head_ref = EXCLUDED.head_ref,
       head_sha = EXCLUDED.head_sha,
       head_repo_id = EXCLUDED.head_repo_id,
       base_ref = EXCLUDED.base_ref,
       base_sha = EXCLUDED.base_sha,
       author_login = COALESCE(EXCLUDED.author_login, github_pull_requests.author_login),
       html_url = COALESCE(EXCLUDED.html_url, github_pull_requests.html_url),
       gh_updated_at = EXCLUDED.gh_updated_at,
       synced_at = EXCLUDED.synced_at
     WHERE EXCLUDED.gh_updated_at >= github_pull_requests.gh_updated_at
     RETURNING repo_id`,
    [
      pr.repoId,
      pr.number,
      pr.ghId,
      pr.title,
      pr.state,
      pr.merged,
      pr.draft,
      pr.headRef,
      pr.headSha,
      pr.headRepoId,
      pr.baseRef,
      pr.baseSha,
      pr.authorLogin,
      pr.htmlUrl,
      pr.ghUpdatedAt,
    ],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Upsert issue only when incoming gh_updated_at is at least as new as stored state. */
export async function upsertIssue(client: PoolClient, issue: IssueUpsertData): Promise<void> {
  await client.query(
    `INSERT INTO github_issues (
       repo_id, number, gh_id, title, state, author_login, html_url, gh_updated_at, synced_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
     ON CONFLICT (repo_id, number) DO UPDATE SET
       gh_id = EXCLUDED.gh_id,
       title = EXCLUDED.title,
       state = EXCLUDED.state,
       author_login = COALESCE(EXCLUDED.author_login, github_issues.author_login),
       html_url = COALESCE(EXCLUDED.html_url, github_issues.html_url),
       gh_updated_at = EXCLUDED.gh_updated_at,
       synced_at = EXCLUDED.synced_at
     WHERE EXCLUDED.gh_updated_at >= github_issues.gh_updated_at`,
    [
      issue.repoId,
      issue.number,
      issue.ghId,
      issue.title,
      issue.state,
      issue.authorLogin,
      issue.htmlUrl,
      issue.ghUpdatedAt,
    ],
  );
}

/** Upsert check run while preventing regression from completed back to non-completed or older completed_at. */
export async function upsertCheckRun(client: PoolClient, cr: CheckRunUpsertData): Promise<void> {
  await client.query(
    `INSERT INTO github_check_runs (
       id, repo_id, head_sha, name, status, conclusion, app_id, app_slug, started_at, completed_at, synced_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
     ON CONFLICT (id) DO UPDATE SET
       repo_id = EXCLUDED.repo_id,
       head_sha = EXCLUDED.head_sha,
       name = EXCLUDED.name,
       status = EXCLUDED.status,
       conclusion = EXCLUDED.conclusion,
       app_id = COALESCE(EXCLUDED.app_id, github_check_runs.app_id),
       app_slug = COALESCE(EXCLUDED.app_slug, github_check_runs.app_slug),
       started_at = COALESCE(EXCLUDED.started_at, github_check_runs.started_at),
       completed_at = EXCLUDED.completed_at,
       synced_at = EXCLUDED.synced_at
     WHERE github_check_runs.status <> 'completed'
        OR (
          EXCLUDED.status = 'completed'
          AND (
            github_check_runs.completed_at IS NULL
            OR (EXCLUDED.completed_at IS NOT NULL AND EXCLUDED.completed_at >= github_check_runs.completed_at)
          )
        )`,
    [
      cr.id,
      cr.repoId,
      cr.headSha,
      cr.name,
      cr.status,
      cr.conclusion,
      cr.appId,
      cr.appSlug,
      cr.startedAt,
      cr.completedAt,
    ],
  );
}

/** Upsert commit status only when incoming gh_updated_at is at least as new as stored state. */
export async function upsertCommitStatus(client: PoolClient, cs: CommitStatusUpsertData): Promise<void> {
  await client.query(
    `INSERT INTO github_commit_statuses (
       id, repo_id, sha, context, state, gh_updated_at, synced_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, now())
     ON CONFLICT (id) DO UPDATE SET
       repo_id = EXCLUDED.repo_id,
       sha = EXCLUDED.sha,
       context = EXCLUDED.context,
       state = EXCLUDED.state,
       gh_updated_at = EXCLUDED.gh_updated_at,
       synced_at = EXCLUDED.synced_at
     WHERE EXCLUDED.gh_updated_at >= github_commit_statuses.gh_updated_at`,
    [cs.id, cs.repoId, cs.sha, cs.context, cs.state, cs.ghUpdatedAt],
  );
}

/** Enqueue a PR /approve-* comment verification idempotently without storing comment body. */
export async function enqueueApprovalVerification(
  client: PoolClient,
  v: ApprovalVerificationEnqueueData,
): Promise<void> {
  await client.query(
    `INSERT INTO release_approval_verifications (org_id, repo_id, comment_id, state)
     VALUES (
       (
         SELECT CASE WHEN count(*) = 1 THEN min(org_id::text)::uuid ELSE NULL END
           FROM project_repositories
          WHERE repo_id = $1
       ),
       $1,
       $2,
       'pending'
     )
     ON CONFLICT (comment_id) DO NOTHING`,
    [v.repoId, v.commentId],
  );
}

export async function applySyncOperation(client: PoolClient, op: SyncOperation): Promise<void> {
  switch (op.kind) {
    case "upsert_repository":
      return upsertRepository(client, op.repo);
    case "mark_installation_repositories_removed":
      return markInstallationRepositoriesRemoved(client, op.installationId, op.removedAt);
    case "upsert_pull_request": {
      const written = await upsertPullRequest(client, op.pr);
      if (written) {
        await relinkPullRequest(client, op.pr.repoId, op.pr.number);
      }
      return;
    }
    case "upsert_issue":
      return upsertIssue(client, op.issue);
    case "upsert_check_run":
      return upsertCheckRun(client, op.checkRun);
    case "upsert_commit_status":
      return upsertCommitStatus(client, op.commitStatus);
    case "enqueue_approval_verification":
      return enqueueApprovalVerification(client, op.verification);
  }
}
