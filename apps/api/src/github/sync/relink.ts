import { resolveTaskRefFromPullRequest } from "@aidevteam/contracts";
import type { PoolClient } from "@aidevteam/db";
import { Logger } from "@nestjs/common";

const logger = new Logger("GithubPullRequestLinker");

interface PrLinkSourceRow {
  repo_id: string;
  number: number;
  title: string;
  head_ref: string;
  head_repo_id: string | null;
}

interface ProjectRepoRow {
  org_id: string;
  project_id: string;
  project_slug: string;
}

/**
 * Links (or unlinks) a synced pull request to at most one task per org based on branch name and PR title.
 * Only same-repo PRs (`head_repo_id = repo_id`) are eligible; fork or unknown head repo PRs are never linked.
 * Never writes audit events and never logs PR titles.
 */
export async function relinkPullRequest(
  client: PoolClient,
  repoId: number,
  prNumber: number,
): Promise<void> {
  const prRes = await client.query<PrLinkSourceRow>(
    `SELECT repo_id::text AS repo_id, number, title, head_ref, head_repo_id::text AS head_repo_id
       FROM github_pull_requests
      WHERE repo_id = $1 AND number = $2`,
    [repoId, prNumber],
  );

  const pr = prRes.rows[0];
  if (!pr || pr.head_repo_id === null || pr.head_repo_id !== pr.repo_id) {
    const del = await client.query(
      "DELETE FROM task_pull_requests WHERE repo_id = $1 AND pr_number = $2",
      [repoId, prNumber],
    );
    logger.debug(
      `relink skip/clear repo=${repoId} pr=#${prNumber} reason=${!pr ? "missing_pr" : pr.head_repo_id === null ? "missing_head_repo" : "fork_pr"} deleted=${del.rowCount ?? 0}`,
    );
    return;
  }

  const bindings = await client.query<ProjectRepoRow>(
    `SELECT pr.org_id, pr.project_id, p.slug AS project_slug
       FROM project_repositories pr
       JOIN projects p ON p.id = pr.project_id AND p.org_id = pr.org_id
      WHERE pr.repo_id = $1`,
    [repoId],
  );

  for (const binding of bindings.rows) {
    const resolved = resolveTaskRefFromPullRequest({
      headRef: pr.head_ref,
      title: pr.title,
      projectSlug: binding.project_slug,
    });

    if (!resolved) {
      const del = await client.query(
        "DELETE FROM task_pull_requests WHERE repo_id = $1 AND pr_number = $2 AND org_id = $3",
        [repoId, prNumber, binding.org_id],
      );
      if ((del.rowCount ?? 0) > 0) {
        logger.debug(`relink cleared repo=${repoId} pr=#${prNumber} org=${binding.org_id} reason=unmatched`);
      }
      continue;
    }

    const taskRes = await client.query<{ id: string }>(
      "SELECT id FROM tasks WHERE org_id = $1 AND project_id = $2 AND number = $3",
      [binding.org_id, binding.project_id, resolved.taskNumber],
    );
    const task = taskRes.rows[0];
    if (!task) {
      const del = await client.query(
        "DELETE FROM task_pull_requests WHERE repo_id = $1 AND pr_number = $2 AND org_id = $3",
        [repoId, prNumber, binding.org_id],
      );
      logger.debug(
        `relink unmatched_task repo=${repoId} pr=#${prNumber} org=${binding.org_id} taskNumber=${resolved.taskNumber} deleted=${del.rowCount ?? 0}`,
      );
      continue;
    }

    await client.query(
      `INSERT INTO task_pull_requests (org_id, project_id, task_id, repo_id, pr_number, matched_by, linked_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (repo_id, pr_number, org_id) DO UPDATE SET
         project_id = EXCLUDED.project_id,
         task_id = EXCLUDED.task_id,
         matched_by = EXCLUDED.matched_by,
         linked_at = now()`,
      [binding.org_id, binding.project_id, task.id, repoId, prNumber, resolved.matchedBy],
    );
    logger.debug(
      `relink linked repo=${repoId} pr=#${prNumber} org=${binding.org_id} task=${task.id} matchedBy=${resolved.matchedBy}`,
    );
  }
}
