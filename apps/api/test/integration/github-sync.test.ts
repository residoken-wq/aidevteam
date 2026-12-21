import { createPool, migrateUp, type Pool } from "@aidevteam/db";
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GithubSyncService } from "../../src/github/sync/sync.service";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);

function testDbPool(): Pool {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  return createPool(url, { max: 15 });
}

async function insertDelivery(
  pool: Pool,
  opts: {
    event: string;
    action?: string | null;
    installationId?: number | null;
    status?: "received" | "ignored";
    payload: unknown;
    receivedAt?: Date;
    deliveryId?: string;
  },
): Promise<string> {
  const deliveryId = opts.deliveryId ?? randomUUID();
  const bodySha = createHash("sha256")
    .update(`${deliveryId}:${JSON.stringify(opts.payload)}`)
    .digest("hex");
  const res = await pool.query<{ id: string }>(
    `INSERT INTO github_webhook_deliveries (
       delivery_id, body_sha256, event, action, installation_id, status, payload, received_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [
      deliveryId,
      bodySha,
      opts.event,
      opts.action ?? null,
      opts.installationId ?? null,
      opts.status ?? "received",
      opts.payload === null ? null : JSON.stringify(opts.payload),
      opts.receivedAt ?? new Date(),
    ],
  );
  return res.rows[0]!.id;
}

describe("GitHub sync service integration (AC-2..AC-6)", { timeout: 30_000 }, () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = testDbPool();
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM github_commit_statuses");
    await pool.query("DELETE FROM github_check_runs");
    await pool.query("DELETE FROM github_issues");
    await pool.query("DELETE FROM github_pull_requests");
    await pool.query("DELETE FROM project_repositories");
    await pool.query("DELETE FROM github_repositories");
    await pool.query("DELETE FROM github_webhook_deliveries");
  });

  it("AC-2: syncs all supported events and skips ignored/unsupported events without saving body or email", async () => {
    const sync = new GithubSyncService(pool);

    // 1. installation_repositories added
    await insertDelivery(pool, {
      event: "installation_repositories",
      action: "added",
      installationId: 77001,
      payload: {
        action: "added",
        installation: { id: 77001 },
        repositories_added: [
          { id: 1001, full_name: "example-org/repo-one", private: true },
          { id: 1002, full_name: "example-org/repo-two", private: false },
        ],
      },
    });

    // 2. pull_request opened
    await insertDelivery(pool, {
      event: "pull_request",
      action: "opened",
      installationId: 77001,
      payload: {
        action: "opened",
        number: 10,
        repository: { id: 1001, full_name: "example-org/repo-one", private: true, default_branch: "main" },
        pull_request: {
          id: 5010,
          number: 10,
          title: "PR 10",
          body: "PRIVATE_PR_BODY",
          state: "open",
          merged: false,
          draft: false,
          head: { ref: "feat/10", sha: SHA_A },
          base: { ref: "main", sha: SHA_B },
          user: { login: "test-user-01", email: "user01@example.com" },
          html_url: "https://github.com/example-org/repo-one/pull/10",
          updated_at: "2026-12-01T10:00:00Z",
        },
      },
    });

    // 3. issues opened (plus an issue that is a PR which must be skipped)
    await insertDelivery(pool, {
      event: "issues",
      action: "opened",
      payload: {
        action: "opened",
        repository: { id: 1001, full_name: "example-org/repo-one" },
        issue: {
          id: 6010,
          number: 5,
          title: "Issue 5",
          body: "PRIVATE_ISSUE_BODY",
          state: "open",
          user: { login: "test-user-02" },
          html_url: "https://github.com/example-org/repo-one/issues/5",
          updated_at: "2026-12-01T10:01:00Z",
        },
      },
    });
    await insertDelivery(pool, {
      event: "issues",
      action: "opened",
      payload: {
        action: "opened",
        repository: { id: 1001, full_name: "example-org/repo-one" },
        issue: {
          id: 6011,
          number: 10,
          title: "Issue-for-PR",
          state: "open",
          updated_at: "2026-12-01T10:01:00Z",
          pull_request: { url: "https://api.github.com/repos/example-org/repo-one/pulls/10" },
        },
      },
    });

    // 4. check_run with app.id + app.slug
    await insertDelivery(pool, {
      event: "check_run",
      action: "completed",
      payload: {
        action: "completed",
        repository: { id: 1001, full_name: "example-org/repo-one" },
        check_run: {
          id: 9001,
          head_sha: SHA_A,
          name: "claude-review",
          status: "completed",
          conclusion: "success",
          started_at: "2026-12-01T10:00:00Z",
          completed_at: "2026-12-01T10:02:00Z",
          app: { id: 6002521, slug: "conixaicenter" },
        },
      },
    });

    // 5. status
    await insertDelivery(pool, {
      event: "status",
      payload: {
        id: 8001,
        sha: SHA_A,
        context: "ci/build",
        state: "success",
        updated_at: "2026-12-01T10:03:00Z",
        repository: { id: 1001, full_name: "example-org/repo-one" },
      },
    });

    // 6. ping (skipped)
    await insertDelivery(pool, { event: "ping", payload: { zen: "ok" } });

    const summary = await sync.processBatch(20);
    expect(summary).toEqual({ processed: 7, done: 5, skipped: 2, failed: 0, retried: 0 });

    const repos = await pool.query<{ id: string; full_name: string; removed_at: Date | null }>(
      "SELECT id::text, full_name, removed_at FROM github_repositories ORDER BY id",
    );
    expect(repos.rows).toHaveLength(2);
    expect(repos.rows[0]!.removed_at).toBeNull();

    const prs = await pool.query<{ number: number; title: string; head_sha: string }>(
      "SELECT number, title, head_sha FROM github_pull_requests WHERE repo_id = 1001",
    );
    expect(prs.rows).toEqual([{ number: 10, title: "PR 10", head_sha: SHA_A }]);

    const issues = await pool.query<{ number: number; title: string }>(
      "SELECT number, title FROM github_issues WHERE repo_id = 1001",
    );
    expect(issues.rows).toEqual([{ number: 5, title: "Issue 5" }]);

    // Verify no body or email strings leaked into synced tables
    const allPrs = await pool.query("SELECT * FROM github_pull_requests");
    const allIssues = await pool.query("SELECT * FROM github_issues");
    expect(JSON.stringify(allPrs.rows)).not.toContain("PRIVATE_PR_BODY");
    expect(JSON.stringify(allPrs.rows)).not.toContain("user01@example.com");
    expect(JSON.stringify(allIssues.rows)).not.toContain("PRIVATE_ISSUE_BODY");

    const checks = await pool.query<{ id: string; app_id: string; app_slug: string; conclusion: string }>(
      "SELECT id::text, app_id::text, app_slug, conclusion FROM github_check_runs",
    );
    expect(checks.rows).toEqual([
      { id: "9001", app_id: "6002521", app_slug: "conixaicenter", conclusion: "success" },
    ]);

    const statuses = await pool.query<{ id: string; context: string; state: string }>(
      "SELECT id::text, context, state FROM github_commit_statuses",
    );
    expect(statuses.rows).toEqual([{ id: "8001", context: "ci/build", state: "success" }]);

    // Verify installation_repositories removed, repository deleted, installation deleted
    await insertDelivery(pool, {
      event: "installation_repositories",
      action: "removed",
      installationId: 77001,
      payload: {
        action: "removed",
        installation: { id: 77001 },
        repositories_removed: [{ id: 1002, full_name: "example-org/repo-two" }],
      },
    });
    await insertDelivery(pool, {
      event: "installation",
      action: "deleted",
      installationId: 77001,
      payload: { action: "deleted", installation: { id: 77001 } },
    });
    await sync.processBatch(10);

    const afterRemoval = await pool.query<{ id: string; removed_at: Date | null }>(
      "SELECT id::text, removed_at FROM github_repositories ORDER BY id",
    );
    expect(afterRemoval.rows.every((r) => r.removed_at !== null)).toBe(true);

    // Verify repository deleted sets removed_at on a fresh repository
    await insertDelivery(pool, {
      event: "repository",
      action: "deleted",
      payload: {
        action: "deleted",
        repository: { id: 1003, full_name: "example-org/repo-three", private: false, archived: true },
      },
    });
    await sync.processBatch(10);
    const repo3 = await pool.query<{ removed_at: Date | null; archived: boolean }>(
      "SELECT removed_at, archived FROM github_repositories WHERE id = 1003",
    );
    expect(repo3.rows[0]!.removed_at).not.toBeNull();
    expect(repo3.rows[0]!.archived).toBe(true);
  });

  it("AC-3: preserves newer PR, issue, status, and completed check_run when older out-of-order events arrive later", async () => {
    const sync = new GithubSyncService(pool);

    // PR T2 first, then PR T1 (older)
    await insertDelivery(pool, {
      event: "pull_request",
      action: "synchronize",
      receivedAt: new Date("2026-12-01T10:00:00Z"),
      payload: {
        action: "synchronize",
        repository: { id: 1001, full_name: "example-org/repo-one" },
        pull_request: {
          id: 5001,
          number: 1,
          title: "Title T2",
          state: "closed",
          merged: true,
          draft: false,
          head: { ref: "feat", sha: SHA_B },
          base: { ref: "main", sha: SHA_C },
          updated_at: "2026-12-01T12:00:00Z",
        },
      },
    });
    await insertDelivery(pool, {
      event: "pull_request",
      action: "opened",
      receivedAt: new Date("2026-12-01T10:00:01Z"),
      payload: {
        action: "opened",
        repository: { id: 1001, full_name: "example-org/repo-one" },
        pull_request: {
          id: 5001,
          number: 1,
          title: "Title T1 (stale)",
          state: "open",
          merged: false,
          draft: true,
          head: { ref: "feat", sha: SHA_A },
          base: { ref: "main", sha: SHA_C },
          updated_at: "2026-12-01T11:00:00Z",
        },
      },
    });

    // Check run: completed T2 first, then in_progress, then completed T1 (stale), then completed T3 (newer)
    await insertDelivery(pool, {
      event: "check_run",
      action: "completed",
      receivedAt: new Date("2026-12-01T10:00:02Z"),
      payload: {
        action: "completed",
        repository: { id: 1001, full_name: "example-org/repo-one" },
        check_run: {
          id: 9100,
          head_sha: SHA_A,
          name: "claude-review",
          status: "completed",
          conclusion: "success",
          completed_at: "2026-12-01T12:00:00Z",
          app: { id: 6002521, slug: "conixaicenter" },
        },
      },
    });
    await insertDelivery(pool, {
      event: "check_run",
      action: "in_progress",
      receivedAt: new Date("2026-12-01T10:00:03Z"),
      payload: {
        action: "in_progress",
        repository: { id: 1001, full_name: "example-org/repo-one" },
        check_run: {
          id: 9100,
          head_sha: SHA_A,
          name: "claude-review",
          status: "in_progress",
          conclusion: null,
        },
      },
    });
    await insertDelivery(pool, {
      event: "check_run",
      action: "completed",
      receivedAt: new Date("2026-12-01T10:00:04Z"),
      payload: {
        action: "completed",
        repository: { id: 1001, full_name: "example-org/repo-one" },
        check_run: {
          id: 9100,
          head_sha: SHA_A,
          name: "claude-review",
          status: "completed",
          conclusion: "failure",
          completed_at: "2026-12-01T11:30:00Z",
        },
      },
    });

    // Commit status T2 then T1
    await insertDelivery(pool, {
      event: "status",
      receivedAt: new Date("2026-12-01T10:00:05Z"),
      payload: {
        id: 8100,
        sha: SHA_A,
        context: "ci",
        state: "success",
        updated_at: "2026-12-01T12:00:00Z",
        repository: { id: 1001, full_name: "example-org/repo-one" },
      },
    });
    await insertDelivery(pool, {
      event: "status",
      receivedAt: new Date("2026-12-01T10:00:06Z"),
      payload: {
        id: 8100,
        sha: SHA_A,
        context: "ci",
        state: "pending",
        updated_at: "2026-12-01T11:00:00Z",
        repository: { id: 1001, full_name: "example-org/repo-one" },
      },
    });

    // Issue T2 then T1
    await insertDelivery(pool, {
      event: "issues",
      action: "closed",
      receivedAt: new Date("2026-12-01T10:00:07Z"),
      payload: {
        action: "closed",
        repository: { id: 1001, full_name: "example-org/repo-one" },
        issue: {
          id: 6100,
          number: 99,
          title: "Issue T2",
          state: "closed",
          updated_at: "2026-12-01T12:00:00Z",
        },
      },
    });
    await insertDelivery(pool, {
      event: "issues",
      action: "opened",
      receivedAt: new Date("2026-12-01T10:00:08Z"),
      payload: {
        action: "opened",
        repository: { id: 1001, full_name: "example-org/repo-one" },
        issue: {
          id: 6100,
          number: 99,
          title: "Issue T1 (stale)",
          state: "open",
          updated_at: "2026-12-01T11:00:00Z",
        },
      },
    });

    await sync.processBatch(20);

    const pr = await pool.query<{ title: string; state: string; merged: boolean; head_sha: string }>(
      "SELECT title, state, merged, head_sha FROM github_pull_requests WHERE repo_id = 1001 AND number = 1",
    );
    expect(pr.rows[0]).toEqual({
      title: "Title T2",
      state: "closed",
      merged: true,
      head_sha: SHA_B,
    });

    const cr = await pool.query<{ status: string; conclusion: string }>(
      "SELECT status, conclusion FROM github_check_runs WHERE id = 9100",
    );
    expect(cr.rows[0]).toEqual({ status: "completed", conclusion: "success" });

    const st = await pool.query<{ state: string }>("SELECT state FROM github_commit_statuses WHERE id = 8100");
    expect(st.rows[0]).toEqual({ state: "success" });

    const iss = await pool.query<{ title: string; state: string }>(
      "SELECT title, state FROM github_issues WHERE repo_id = 1001 AND number = 99",
    );
    expect(iss.rows[0]).toEqual({ title: "Issue T2", state: "closed" });
  });

  it("AC-4: idempotently reprocesses the same delivery without duplicating rows or altering state", async () => {
    const sync = new GithubSyncService(pool);
    const id = await insertDelivery(pool, {
      event: "pull_request",
      action: "opened",
      payload: {
        action: "opened",
        repository: { id: 1001, full_name: "example-org/repo-one" },
        pull_request: {
          id: 5001,
          number: 7,
          title: "Idempotent PR",
          state: "open",
          head: { ref: "feat/7", sha: SHA_A },
          base: { ref: "main", sha: SHA_B },
          updated_at: "2026-12-01T10:00:00Z",
        },
      },
    });

    expect(await sync.processBatch(10)).toEqual({ processed: 1, done: 1, skipped: 0, failed: 0, retried: 0 });
    const firstSnapshot = await pool.query(
      "SELECT repo_id, number, gh_id, title, state, head_sha, gh_updated_at FROM github_pull_requests",
    );

    // Reset delivery back to pending and process again
    await pool.query("UPDATE github_webhook_deliveries SET process_state = 'pending' WHERE id = $1", [id]);
    expect(await sync.processBatch(10)).toEqual({ processed: 1, done: 1, skipped: 0, failed: 0, retried: 0 });
    const secondSnapshot = await pool.query(
      "SELECT repo_id, number, gh_id, title, state, head_sha, gh_updated_at FROM github_pull_requests",
    );

    expect(secondSnapshot.rows).toEqual(firstSnapshot.rows);
    const repoCount = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM github_repositories");
    expect(repoCount.rows[0]!.n).toBe(1);
  });

  it("AC-5: retries transient DB errors with exponential backoff up to 5 attempts, and fails malformed payloads immediately", async () => {
    // 1. Malformed payload -> failed immediately, attempts = 1, redacted error
    const sync = new GithubSyncService(pool);
    const badId = await insertDelivery(pool, {
      event: "pull_request",
      payload: { action: "opened", repository: { id: "not-a-number" } },
    });

    const badSummary = await sync.processBatch(10);
    expect(badSummary).toEqual({ processed: 1, done: 0, skipped: 0, failed: 1, retried: 0 });
    const badRow = await pool.query<{ process_state: string; process_attempts: number; last_error: string }>(
      "SELECT process_state, process_attempts, last_error FROM github_webhook_deliveries WHERE id = $1",
      [badId],
    );
    expect(badRow.rows[0]!.process_state).toBe("failed");
    expect(badRow.rows[0]!.process_attempts).toBe(1);
    expect(badRow.rows[0]!.last_error).toContain("invalid pull_request payload");

    // 2. Transient DB errors -> rollback, increment attempts, backoff, fail at attempt 5
    const transientId = await insertDelivery(pool, {
      event: "status",
      payload: {
        id: 8200,
        sha: SHA_A,
        context: "ci",
        state: "success",
        updated_at: "2026-12-01T10:00:00Z",
        repository: { id: 1009, full_name: "example-org/retry-repo" },
      },
    });

    const failingSync = new GithubSyncService(pool, {
      onBeforeApplyOperation: (op) => {
        if (op.kind === "upsert_commit_status") {
          throw new Error("simulated transient DB error token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456");
        }
      },
    });

    // Attempt 1 -> pending + backoff; immediate second processBatch skips it due to backoff
    expect(await failingSync.processBatch(10)).toEqual({ processed: 1, done: 0, skipped: 0, failed: 0, retried: 1 });
    expect(await failingSync.processBatch(10)).toEqual({ processed: 0, done: 0, skipped: 0, failed: 0, retried: 0 });

    // Target repo upsert must have been rolled back
    const rolledBackRepo = await pool.query("SELECT id FROM github_repositories WHERE id = 1009");
    expect(rolledBackRepo.rows).toHaveLength(0);

    const after1 = await pool.query<{
      process_state: string;
      process_attempts: number;
      processed_at: Date | null;
      next_attempt_at: Date | null;
      last_error: string | null;
    }>(
      "SELECT process_state, process_attempts, processed_at, next_attempt_at, last_error FROM github_webhook_deliveries WHERE id = $1",
      [transientId],
    );
    expect(after1.rows[0]!.process_state).toBe("pending");
    expect(after1.rows[0]!.process_attempts).toBe(1);
    expect(after1.rows[0]!.processed_at).not.toBeNull();
    expect(after1.rows[0]!.next_attempt_at).not.toBeNull();
    // Compare against DB processed_at (same PostgreSQL now() clock) to avoid host/DB clock skew.
    expect(after1.rows[0]!.next_attempt_at!.getTime()).toBeGreaterThan(after1.rows[0]!.processed_at!.getTime());
    expect(after1.rows[0]!.last_error).not.toContain("ghp_");
    expect(after1.rows[0]!.last_error).toContain("[REDACTED]");

    // Attempts 2..4 keep pending; attempt 5 flips to failed
    for (let attempt = 2; attempt <= 5; attempt++) {
      await pool.query("UPDATE github_webhook_deliveries SET next_attempt_at = now() - interval '1 second' WHERE id = $1", [
        transientId,
      ]);
      const res = await failingSync.processBatch(10);
      const row = await pool.query<{ process_state: string; process_attempts: number }>(
        "SELECT process_state, process_attempts FROM github_webhook_deliveries WHERE id = $1",
        [transientId],
      );
      expect(row.rows[0]!.process_attempts).toBe(attempt);
      if (attempt < 5) {
        expect(res).toEqual({ processed: 1, done: 0, skipped: 0, failed: 0, retried: 1 });
        expect(row.rows[0]!.process_state).toBe("pending");
      } else {
        expect(res).toEqual({ processed: 1, done: 0, skipped: 0, failed: 1, retried: 0 });
        expect(row.rows[0]!.process_state).toBe("failed");
      }
    }
  });

  it("AC-6: 2 concurrent workers process 20 pending deliveries exactly once each without deadlocks", async () => {
    // Use a real table for trigger logging so all pooled connections see it
    await pool.query(`
      CREATE TABLE IF NOT EXISTS _test_pr_upsert_counts (
        repo_id bigint NOT NULL,
        pr_number integer NOT NULL,
        hits integer NOT NULL DEFAULT 0,
        PRIMARY KEY (repo_id, pr_number)
      );
      TRUNCATE _test_pr_upsert_counts;
      CREATE OR REPLACE FUNCTION _test_count_pr_upsert() RETURNS trigger AS $$
      BEGIN
        INSERT INTO _test_pr_upsert_counts (repo_id, pr_number, hits)
        VALUES (NEW.repo_id, NEW.number, 1)
        ON CONFLICT (repo_id, pr_number) DO UPDATE SET hits = _test_pr_upsert_counts.hits + 1;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      DROP TRIGGER IF EXISTS _test_pr_upsert_trigger ON github_pull_requests;
      CREATE TRIGGER _test_pr_upsert_trigger
        AFTER INSERT OR UPDATE ON github_pull_requests
        FOR EACH ROW EXECUTE FUNCTION _test_count_pr_upsert();
    `);

    try {
      for (let i = 1; i <= 20; i++) {
        await insertDelivery(pool, {
          event: "pull_request",
          action: "opened",
          receivedAt: new Date(Date.UTC(2026, 11, 1, 10, 0, i)),
          payload: {
            action: "opened",
            repository: { id: 2001, full_name: "example-org/concurrent-repo" },
            pull_request: {
              id: 7000 + i,
              number: i,
              title: `Concurrent PR ${i}`,
              state: "open",
              head: { ref: `feat/${i}`, sha: SHA_A },
              base: { ref: "main", sha: SHA_B },
              updated_at: "2026-12-01T10:00:00Z",
            },
          },
        });
      }

      const pause = () => new Promise<void>((r) => setTimeout(r, 15));
      const worker1 = new GithubSyncService(pool, {
        onBeforeApplyOperation: (op) => (op.kind === "upsert_pull_request" ? pause() : undefined),
      });
      const worker2 = new GithubSyncService(pool, {
        onBeforeApplyOperation: (op) => (op.kind === "upsert_pull_request" ? pause() : undefined),
      });

      const [res1, res2] = await Promise.all([worker1.processBatch(20), worker2.processBatch(20)]);

      expect(res1.failed + res2.failed).toBe(0);
      expect(res1.retried + res2.retried).toBe(0);
      expect(res1.done).toBeGreaterThan(0);
      expect(res2.done).toBeGreaterThan(0);
      expect(res1.done + res2.done).toBe(20);
      expect(res1.processed + res2.processed).toBe(20);

      const counts = await pool.query<{ pr_number: number; hits: number }>(
        "SELECT pr_number, hits FROM _test_pr_upsert_counts ORDER BY pr_number",
      );
      expect(counts.rows).toHaveLength(20);
      expect(counts.rows.every((r) => r.hits === 1)).toBe(true);
    } finally {
      await pool.query(`
        DROP TRIGGER IF EXISTS _test_pr_upsert_trigger ON github_pull_requests;
        DROP FUNCTION IF EXISTS _test_count_pr_upsert();
        DROP TABLE IF EXISTS _test_pr_upsert_counts;
      `);
    }
  });
});
