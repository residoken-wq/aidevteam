import { redact } from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";
import { Inject, Injectable } from "@nestjs/common";
import { DB_POOL } from "../../tokens";
import { processDeliveryPayload, type DeliveryToProcess, type SyncOperation } from "./processor";

export const MAX_SYNC_ATTEMPTS = 5;
export const DEFAULT_SYNC_BATCH_SIZE = 20;
const MAX_ERROR_LENGTH = 500;

export type SingleDeliveryOutcome = "empty" | "done" | "skipped" | "failed" | "retry";

export interface SyncBatchSummary {
  processed: number;
  done: number;
  skipped: number;
  failed: number;
  retried: number;
}

export interface GithubSyncServiceOptions {
  maxAttempts?: number;
  onBeforeApplyOperation?: (op: SyncOperation, client: PoolClient) => Promise<void> | void;
}

@Injectable()
export class GithubSyncService {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    private readonly options?: GithubSyncServiceOptions,
  ) {}

  async processBatch(limit: number = DEFAULT_SYNC_BATCH_SIZE): Promise<SyncBatchSummary> {
    const summary: SyncBatchSummary = {
      processed: 0,
      done: 0,
      skipped: 0,
      failed: 0,
      retried: 0,
    };

    for (let i = 0; i < limit; i++) {
      const outcome = await this.processNextDelivery();
      if (outcome === "empty") {
        break;
      }
      summary.processed++;
      if (outcome === "done") summary.done++;
      else if (outcome === "skipped") summary.skipped++;
      else if (outcome === "failed") summary.failed++;
      else if (outcome === "retry") summary.retried++;
    }

    return summary;
  }

  async processNextDelivery(): Promise<SingleDeliveryOutcome> {
    const client = await this.pool.connect();
    let claimedId: string | null = null;

    try {
      await client.query("BEGIN");

      const sel = await client.query<{
        id: string;
        event: string;
        action: string | null;
        installation_id: string | null;
        payload: unknown;
        received_at: Date;
      }>(
        `SELECT id, event, action, installation_id, payload, received_at
           FROM github_webhook_deliveries
          WHERE process_state = 'pending'
            AND (next_attempt_at IS NULL OR next_attempt_at <= now())
          ORDER BY received_at ASC, id ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED`,
      );

      if (sel.rows.length === 0) {
        await client.query("ROLLBACK");
        return "empty";
      }

      const row = sel.rows[0]!;
      claimedId = row.id;

      const delivery: DeliveryToProcess = {
        id: row.id,
        event: row.event,
        action: row.action,
        installationId: row.installation_id !== null ? Number(row.installation_id) : null,
        payload: row.payload,
        receivedAt: row.received_at,
      };

      const result = processDeliveryPayload(delivery);

      if (result.outcome === "invalid") {
        const safeError = redact(result.error).slice(0, MAX_ERROR_LENGTH);
        await client.query(
          `UPDATE github_webhook_deliveries
              SET process_state = 'failed',
                  process_attempts = process_attempts + 1,
                  processed_at = now(),
                  next_attempt_at = NULL,
                  last_error = $2
            WHERE id = $1`,
          [claimedId, safeError],
        );
        await client.query("COMMIT");
        return "failed";
      }

      if (result.outcome === "skip") {
        await client.query(
          `UPDATE github_webhook_deliveries
              SET process_state = 'skipped',
                  process_attempts = process_attempts + 1,
                  processed_at = now(),
                  next_attempt_at = NULL,
                  last_error = NULL
            WHERE id = $1`,
          [claimedId],
        );
        await client.query("COMMIT");
        return "skipped";
      }

      const orderedOps = orderSyncOperations(result.operations);
      for (const op of orderedOps) {
        if (this.options?.onBeforeApplyOperation) {
          await this.options.onBeforeApplyOperation(op, client);
        }
        await applySyncOperation(client, op);
      }

      await client.query(
        `UPDATE github_webhook_deliveries
            SET process_state = 'done',
                process_attempts = process_attempts + 1,
                processed_at = now(),
                next_attempt_at = NULL,
                last_error = NULL
          WHERE id = $1`,
        [claimedId],
      );
      await client.query("COMMIT");
      return "done";
    } catch (err: unknown) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (!claimedId) {
        throw err;
      }

      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeError = redact(rawMsg).slice(0, MAX_ERROR_LENGTH);
      const maxAttempts = this.options?.maxAttempts ?? MAX_SYNC_ATTEMPTS;

      const retryRes = await this.pool.query<{ process_state: string }>(
        `UPDATE github_webhook_deliveries
            SET process_attempts = process_attempts + 1,
                process_state = CASE WHEN process_attempts + 1 < $2 THEN 'pending' ELSE 'failed' END,
                processed_at = now(),
                next_attempt_at = CASE
                  WHEN process_attempts + 1 < $2 THEN now() + make_interval(secs => power(2, process_attempts + 1))
                  ELSE NULL
                END,
                last_error = $3
          WHERE id = $1
          RETURNING process_state`,
        [claimedId, maxAttempts, safeError],
      );
      return retryRes.rows[0]?.process_state === "failed" ? "failed" : "retry";
    } finally {
      client.release();
    }
  }
}

function orderSyncOperations(ops: SyncOperation[]): SyncOperation[] {
  const repoUps: Extract<SyncOperation, { kind: "upsert_repository" }>[] = [];
  const rest: SyncOperation[] = [];
  for (const op of ops) {
    if (op.kind === "upsert_repository") {
      repoUps.push(op);
    } else {
      rest.push(op);
    }
  }
  // Deterministic lock order on github_repositories prevents AB-BA deadlocks across concurrent workers.
  repoUps.sort((a, b) => a.repo.id - b.repo.id);
  return [...repoUps, ...rest];
}

async function applySyncOperation(client: PoolClient, op: SyncOperation): Promise<void> {
  switch (op.kind) {
    case "upsert_repository": {
      const r = op.repo;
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
      return;
    }

    case "mark_installation_repositories_removed": {
      await client.query(
        `UPDATE github_repositories
            SET removed_at = COALESCE(removed_at, $2),
                synced_at = now()
          WHERE installation_id = $1`,
        [op.installationId, op.removedAt],
      );
      return;
    }

    case "upsert_pull_request": {
      const pr = op.pr;
      await client.query(
        `INSERT INTO github_pull_requests (
           repo_id, number, gh_id, title, state, merged, draft,
           head_ref, head_sha, base_ref, base_sha, author_login, html_url, gh_updated_at, synced_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now())
         ON CONFLICT (repo_id, number) DO UPDATE SET
           gh_id = EXCLUDED.gh_id,
           title = EXCLUDED.title,
           state = EXCLUDED.state,
           merged = EXCLUDED.merged,
           draft = EXCLUDED.draft,
           head_ref = EXCLUDED.head_ref,
           head_sha = EXCLUDED.head_sha,
           base_ref = EXCLUDED.base_ref,
           base_sha = EXCLUDED.base_sha,
           author_login = COALESCE(EXCLUDED.author_login, github_pull_requests.author_login),
           html_url = COALESCE(EXCLUDED.html_url, github_pull_requests.html_url),
           gh_updated_at = EXCLUDED.gh_updated_at,
           synced_at = EXCLUDED.synced_at
         WHERE EXCLUDED.gh_updated_at >= github_pull_requests.gh_updated_at`,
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
          pr.baseRef,
          pr.baseSha,
          pr.authorLogin,
          pr.htmlUrl,
          pr.ghUpdatedAt,
        ],
      );
      return;
    }

    case "upsert_issue": {
      const issue = op.issue;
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
      return;
    }

    case "upsert_check_run": {
      const cr = op.checkRun;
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
      return;
    }

    case "upsert_commit_status": {
      const cs = op.commitStatus;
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
      return;
    }
  }
}
