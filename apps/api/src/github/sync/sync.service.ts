import { redact } from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";
import { Inject, Injectable } from "@nestjs/common";
import { DB_POOL } from "../../tokens";
import { processDeliveryPayload, type DeliveryToProcess, type SyncOperation } from "./processor";
import { applySyncOperation, orderSyncOperations } from "./upserts";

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
        org_id: string | null;
        event: string;
        action: string | null;
        installation_id: string | null;
        payload: unknown;
        received_at: Date;
      }>(
        `SELECT id, org_id, event, action, installation_id, payload, received_at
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
        if (row.org_id !== null) {
          const targetRepoId = getSyncOpRepoId(op);
          if (targetRepoId !== null) {
            const otherOrg = await client.query(
              `SELECT 1 FROM project_repositories WHERE repo_id = $1 AND org_id <> $2 LIMIT 1`,
              [targetRepoId, row.org_id],
            );
            if ((otherOrg.rowCount ?? 0) > 0) {
              continue;
            }
          }
        }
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

function getSyncOpRepoId(op: SyncOperation): number | null {
  switch (op.kind) {
    case "upsert_repository":
      return op.repo.id;
    case "upsert_pull_request":
      return op.pr.repoId;
    case "upsert_issue":
      return op.issue.repoId;
    case "upsert_check_run":
      return op.checkRun.repoId;
    case "upsert_commit_status":
      return op.commitStatus.repoId;
    case "enqueue_approval_verification":
      return op.verification.repoId;
    case "mark_installation_repositories_removed":
      return null;
  }
}
