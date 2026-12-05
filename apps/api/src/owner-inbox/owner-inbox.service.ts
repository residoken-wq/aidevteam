import { Inject, Injectable } from "@nestjs/common";
import {
  OWNER_INBOX_MAX_ITEMS,
  safePullRequestUrl,
  type FixLoopEscalationReason,
  type OwnerInboxEscalationItem,
  type OwnerInboxPullRequestItem,
  type OwnerInboxResponse,
  type OwnerInboxTaskContractItem,
  type TaskStatus,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { PendingReleasesService } from "../approvals/pending-releases.service";
import { DB_POOL } from "../tokens";

interface PullRequestRow {
  repo_id: string;
  repo_full_name: string;
  project_slug: string;
  number: number;
  title: string;
  html_url: string | null;
  gh_updated_at: Date;
  total_count: number;
}

interface TaskContractRow {
  id: string;
  project_slug: string;
  project_name: string;
  number: number;
  title: string;
  status: TaskStatus;
  updated_at: Date;
  total_count: number;
}

interface EscalationRow {
  id: string;
  task_id: string;
  project_slug: string;
  project_name: string;
  task_number: number;
  task_title: string;
  repo_id: string;
  repo_full_name: string;
  pr_number: number;
  pr_html_url: string | null;
  reason: FixLoopEscalationReason;
  escalated_at: Date;
  total_count: number;
}

const MAX_PR_TITLE_LEN = 200;

/**
 * Read-only aggregation service for the Owner Inbox (/owner-inbox).
 * Every query is strictly scoped to the caller session's orgId.
 */
@Injectable()
export class OwnerInboxService {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    private readonly pendingReleases: PendingReleasesService,
  ) {}

  async getInbox(orgId: string): Promise<OwnerInboxResponse> {
    const [releases, pullRequestsRes, taskContractsRes, escalationsRes] = await Promise.all([
      this.pendingReleases.listForOrg(orgId, {
        limit: OWNER_INBOX_MAX_ITEMS,
        onlyPending: true,
      }),
      this.pool.query<PullRequestRow>(
        `SELECT gpr.repo_id::text AS repo_id,
                gr.full_name AS repo_full_name,
                p.slug AS project_slug,
                gpr.number,
                gpr.title,
                gpr.html_url,
                gpr.gh_updated_at,
                COUNT(*) OVER()::int AS total_count
           FROM project_repositories pr
           JOIN projects p ON p.id = pr.project_id AND p.org_id = pr.org_id
           JOIN github_repositories gr ON gr.id = pr.repo_id
           JOIN github_pull_requests gpr ON gpr.repo_id = pr.repo_id
          WHERE pr.org_id = $1
            AND p.archived_at IS NULL
            AND gr.removed_at IS NULL
            AND gpr.state = 'open'
            AND gpr.draft = false
          ORDER BY gpr.gh_updated_at DESC, gpr.repo_id ASC, gpr.number DESC
          LIMIT $2`,
        [orgId, OWNER_INBOX_MAX_ITEMS],
      ),
      this.pool.query<TaskContractRow>(
        `SELECT t.id,
                p.slug AS project_slug,
                p.name AS project_name,
                t.number,
                t.title,
                t.status,
                t.updated_at,
                COUNT(*) OVER()::int AS total_count
           FROM tasks t
           JOIN projects p ON p.id = t.project_id AND p.org_id = t.org_id
          WHERE t.org_id = $1
            AND p.archived_at IS NULL
            AND t.contract IS NOT NULL
            AND t.contract_approved_at IS NULL
            AND t.status NOT IN ('DONE', 'CANCELLED')
          ORDER BY t.updated_at DESC, t.id DESC
          LIMIT $2`,
        [orgId, OWNER_INBOX_MAX_ITEMS],
      ),
      this.pool.query<EscalationRow>(
        `SELECT e.id,
                e.task_id,
                p.slug AS project_slug,
                p.name AS project_name,
                t.number AS task_number,
                t.title AS task_title,
                e.repo_id::text AS repo_id,
                gr.full_name AS repo_full_name,
                e.pr_number,
                gpr.html_url AS pr_html_url,
                e.reason,
                e.escalated_at,
                COUNT(*) OVER()::int AS total_count
           FROM fix_loop_escalations e
           JOIN tasks t ON t.id = e.task_id AND t.org_id = e.org_id
           JOIN projects p ON p.id = t.project_id AND p.org_id = t.org_id
           JOIN github_repositories gr ON gr.id = e.repo_id
           JOIN github_pull_requests gpr ON gpr.repo_id = e.repo_id AND gpr.number = e.pr_number
          WHERE e.org_id = $1
            AND p.archived_at IS NULL
            AND t.status NOT IN ('DONE', 'CANCELLED')
            AND gpr.state = 'open'
          ORDER BY e.escalated_at DESC, e.id DESC
          LIMIT $2`,
        [orgId, OWNER_INBOX_MAX_ITEMS],
      ),
    ]);

    const pullRequests: OwnerInboxPullRequestItem[] = pullRequestsRes.rows.map((r) => ({
      repoId: Number(r.repo_id),
      repoFullName: r.repo_full_name,
      projectSlug: r.project_slug,
      number: r.number,
      title: r.title.slice(0, MAX_PR_TITLE_LEN),
      url: safePullRequestUrl(r.html_url, r.repo_full_name),
      updatedAt: r.gh_updated_at.toISOString(),
    }));
    const pullRequestsCount = pullRequestsRes.rows[0]?.total_count ?? 0;

    const taskContracts: OwnerInboxTaskContractItem[] = taskContractsRes.rows.map((r) => ({
      id: r.id,
      projectSlug: r.project_slug,
      projectName: r.project_name,
      number: r.number,
      title: r.title,
      status: r.status,
      updatedAt: r.updated_at.toISOString(),
    }));
    const taskContractsCount = taskContractsRes.rows[0]?.total_count ?? 0;

    const escalations: OwnerInboxEscalationItem[] = escalationsRes.rows.map((r) => ({
      id: r.id,
      taskId: r.task_id,
      projectSlug: r.project_slug,
      projectName: r.project_name,
      taskNumber: r.task_number,
      taskTitle: r.task_title,
      repoId: Number(r.repo_id),
      repoFullName: r.repo_full_name,
      prNumber: r.pr_number,
      prUrl: safePullRequestUrl(r.pr_html_url, r.repo_full_name),
      reason: r.reason,
      escalatedAt: r.escalated_at.toISOString(),
    }));
    const escalationsCount = escalationsRes.rows[0]?.total_count ?? 0;

    const totalCount =
      releases.totalCount + pullRequestsCount + taskContractsCount + escalationsCount;

    return {
      totalCount,
      releases: {
        count: releases.totalCount,
        items: releases.items,
      },
      pullRequests: {
        count: pullRequestsCount,
        items: pullRequests,
      },
      taskContracts: {
        count: taskContractsCount,
        items: taskContracts,
      },
      escalations: {
        count: escalationsCount,
        items: escalations,
      },
    };
  }
}
