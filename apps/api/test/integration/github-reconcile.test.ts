import { createPool, migrateUp, type Pool } from "@aidevteam/db";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GithubHttpClient } from "../../src/github/client/github-http";
import { GithubReconcileService } from "../../src/github/reconcile/reconcile.service";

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

describe("GitHub reconcile service integration (AC-4, AC-5)", { timeout: 30_000 }, () => {
  let pool: Pool;
  let orgId: string;
  let projectId: string;
  let auditFloorId: string;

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
    const maxAudit = await pool.query<{ max_id: string }>(
      "SELECT COALESCE(MAX(id), 0)::text AS max_id FROM audit_events",
    );
    auditFloorId = maxAudit.rows[0]!.max_id;
    await pool.query("DELETE FROM github_commit_statuses");
    await pool.query("DELETE FROM github_check_runs");
    await pool.query("DELETE FROM github_issues");
    await pool.query("DELETE FROM github_pull_requests");
    await pool.query("DELETE FROM project_repositories");
    await pool.query("DELETE FROM github_repositories");
    await pool.query("DELETE FROM projects");
    await pool.query("DELETE FROM orgs");

    orgId = randomUUID();
    projectId = randomUUID();
    await pool.query("INSERT INTO orgs (id, slug, name) VALUES ($1, $2, $3)", [
      orgId,
      "example-org",
      "Example Org",
    ]);
    await pool.query("INSERT INTO projects (id, org_id, slug, name) VALUES ($1, $2, $3, $4)", [
      projectId,
      orgId,
      "proj-one",
      "Project One",
    ]);
  });

  it("AC-4: reconciles linked repos only, skips unlinked and removed repos, preserves newer DB state, isolates per-repo 500s, and writes summary audit", async () => {
    // 1001: linked, active, installation 187716338
    // 1002: NOT linked to any project -> must NOT call API
    // 1003: linked, removed_at set -> must NOT call API
    // 1004: linked, active, installation 187716338 -> returns 500, must not stop 1005
    // 1005: linked, active, installation 187716338 -> succeeds
    await pool.query(
      `INSERT INTO github_repositories (id, installation_id, full_name, removed_at)
       VALUES
         (1001, 187716338, 'example-org/repo-linked', NULL),
         (1002, 187716338, 'example-org/repo-unlinked', NULL),
         (1003, 187716338, 'example-org/repo-removed', now()),
         (1004, 187716338, 'example-org/repo-error', NULL),
         (1005, 187716338, 'example-org/repo-second', NULL)`,
    );
    await pool.query(
      `INSERT INTO project_repositories (org_id, project_id, repo_id)
       VALUES
         ($1, $2, 1001),
         ($1, $2, 1003),
         ($1, $2, 1004),
         ($1, $2, 1005)`,
      [orgId, projectId],
    );

    // Pre-populate newer PR #2, completed check_run 9200, and newer commit_status 8200 in 1001
    await pool.query(
      `INSERT INTO github_pull_requests (
         repo_id, number, gh_id, title, state, merged, draft,
         head_ref, head_sha, base_ref, base_sha, gh_updated_at
       )
       VALUES (1001, 2, 5002, 'Newer DB Title', 'closed', true, false, 'feat/2', $1, 'main', $2, '2026-12-01T12:00:00Z')`,
      [SHA_A, SHA_B],
    );
    await pool.query(
      `INSERT INTO github_check_runs (
         id, repo_id, head_sha, name, status, conclusion, completed_at
       )
       VALUES (9200, 1001, $1, 'claude-review', 'completed', 'success', '2026-12-01T12:00:00Z')`,
      [SHA_A],
    );
    await pool.query(
      `INSERT INTO github_commit_statuses (id, repo_id, sha, context, state, gh_updated_at)
       VALUES (8200, 1001, $1, 'ci/build', 'success', '2026-12-01T12:00:00Z')`,
      [SHA_A],
    );

    const calledUrls: string[] = [];
    const fakeFetch = vi.fn(async (url: string | URL) => {
      const u = String(url);
      calledUrls.push(u);

      if (u.includes("/example-org/repo-error/")) {
        return new Response(JSON.stringify({ message: "Internal Server Error" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }

      if (u.endsWith("/example-org/repo-linked/pulls?state=open&per_page=100")) {
        return new Response(
          JSON.stringify([
            {
              id: 5001,
              number: 1,
              title: "Fresh Reconciled PR",
              body: "DO_NOT_STORE_BODY",
              state: "open",
              draft: false,
              head: { ref: "feat/1", sha: SHA_A },
              base: { ref: "main", sha: SHA_B },
              user: { login: "test-user-01", email: "user01@example.com" },
              html_url: "https://github.com/example-org/repo-linked/pull/1",
              updated_at: "2026-12-01T11:00:00Z",
            },
            {
              id: 5002,
              number: 2,
              title: "Stale API Title",
              state: "open",
              draft: false,
              head: { ref: "feat/2", sha: SHA_C },
              base: { ref: "main", sha: SHA_B },
              updated_at: "2026-12-01T11:00:00Z",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (u.includes(`/example-org/repo-linked/commits/${SHA_A}/check-runs`)) {
        return new Response(
          JSON.stringify({
            total_count: 2,
            check_runs: [
              {
                id: 9200,
                head_sha: SHA_A,
                name: "claude-review",
                status: "in_progress",
                conclusion: null,
              },
              {
                id: 9201,
                head_sha: SHA_A,
                name: "unit-tests",
                status: "completed",
                conclusion: "success",
                started_at: "2026-12-01T11:00:00Z",
                completed_at: "2026-12-01T11:05:00Z",
                app: { id: 6002521, slug: "conixaicenter" },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (u.includes(`/example-org/repo-linked/commits/${SHA_A}/status`)) {
        return new Response(
          JSON.stringify({
            state: "success",
            sha: SHA_A,
            statuses: [
              {
                id: 8200,
                context: "ci/build",
                state: "pending",
                updated_at: "2026-12-01T11:00:00Z",
              },
              {
                id: 8201,
                context: "ci/lint",
                state: "success",
                updated_at: "2026-12-01T11:05:00Z",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (u.includes(`/example-org/repo-linked/commits/${SHA_C}/check-runs`)) {
        return new Response(JSON.stringify({ total_count: 0, check_runs: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (u.includes(`/example-org/repo-linked/commits/${SHA_C}/status`)) {
        return new Response(JSON.stringify({ state: "pending", sha: SHA_C, statuses: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (u.endsWith("/example-org/repo-second/pulls?state=open&per_page=100")) {
        return new Response(
          JSON.stringify([
            {
              id: 5005,
              number: 5,
              title: "Second Repo PR",
              state: "open",
              draft: false,
              head: { ref: "feat/5", sha: SHA_B },
              base: { ref: "main", sha: SHA_C },
              updated_at: "2026-12-01T11:30:00Z",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (u.includes(`/example-org/repo-second/commits/${SHA_B}/check-runs`)) {
        return new Response(JSON.stringify({ total_count: 0, check_runs: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (u.includes(`/example-org/repo-second/commits/${SHA_B}/status`)) {
        return new Response(JSON.stringify({ state: "pending", sha: SHA_B, statuses: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      throw new Error(`Unexpected URL: ${u}`);
    }) as unknown as typeof fetch;

    const http = new GithubHttpClient({ fetchFn: fakeFetch });
    const service = new GithubReconcileService(
      pool,
      {
        getReconcileToken: async () => "tok_fake_reconcile",
        listOpenPullRequests: (t, o, r) => http.listOpenPullRequests(t, o, r),
        listCheckRuns: (t, o, r, s) => http.listCheckRuns(t, o, r, s),
        getCombinedStatus: (t, o, r, s) => http.getCombinedStatus(t, o, r, s),
      },
      187716338,
    );

    const summary = await service.runOnce();

    expect(summary.lockAcquired).toBe(true);
    expect(summary.reposScanned).toBe(3);
    expect(summary.reposSucceeded).toBe(2);
    expect(summary.reposFailed).toBe(1);
    expect(summary.errorsTotal).toBe(1);
    expect(summary.errorsByKind).toEqual({ server_error: 1 });
    expect(summary.rateLimited).toBe(false);

    // Unlinked & removed repos were never requested
    expect(calledUrls.some((u) => u.includes("repo-unlinked"))).toBe(false);
    expect(calledUrls.some((u) => u.includes("repo-removed"))).toBe(false);

    // Repo 1001: PR #1 inserted, PR #2 kept newer DB title/state
    const prs = await pool.query<{ repo_id: string; number: number; title: string; state: string }>(
      "SELECT repo_id::text, number, title, state FROM github_pull_requests ORDER BY repo_id, number",
    );
    expect(prs.rows).toEqual([
      { repo_id: "1001", number: 1, title: "Fresh Reconciled PR", state: "open" },
      { repo_id: "1001", number: 2, title: "Newer DB Title", state: "closed" },
      { repo_id: "1005", number: 5, title: "Second Repo PR", state: "open" },
    ]);
    expect(JSON.stringify(prs.rows)).not.toContain("DO_NOT_STORE_BODY");
    expect(JSON.stringify(prs.rows)).not.toContain("user01@example.com");

    // Check run 9200 kept completed/success; 9201 inserted
    const checks = await pool.query<{ id: string; status: string; conclusion: string | null }>(
      "SELECT id::text, status, conclusion FROM github_check_runs ORDER BY id",
    );
    expect(checks.rows).toEqual([
      { id: "9200", status: "completed", conclusion: "success" },
      { id: "9201", status: "completed", conclusion: "success" },
    ]);

    // Commit status 8200 kept success; 8201 inserted
    const statuses = await pool.query<{ id: string; state: string }>(
      "SELECT id::text, state FROM github_commit_statuses ORDER BY id",
    );
    expect(statuses.rows).toEqual([
      { id: "8200", state: "success" },
      { id: "8201", state: "success" },
    ]);

    // Summary audit row written without GitHub data
    const audits = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
      "SELECT action, metadata FROM audit_events WHERE action = 'github.reconcile_run' AND id > $1::bigint",
      [auditFloorId],
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]!.metadata).toMatchObject({
      reposScanned: 3,
      reposSucceeded: 2,
      reposFailed: 1,
      pullRequestsUpserted: 3,
      checkRunsUpserted: 2,
      commitStatusesUpserted: 2,
      errorsTotal: 1,
    });
    expect(JSON.stringify(audits.rows[0]!.metadata)).not.toContain("repo-linked");
    expect(JSON.stringify(audits.rows[0]!.metadata)).not.toContain("Fresh Reconciled PR");
  });

  it("AC-5: only one concurrent reconcile run acquires the advisory lock and calls fetch", async () => {
    await pool.query(
      `INSERT INTO github_repositories (id, installation_id, full_name)
       VALUES (2001, 187716338, 'example-org/repo-lock')`,
    );
    await pool.query(
      `INSERT INTO project_repositories (org_id, project_id, repo_id) VALUES ($1, $2, 2001)`,
      [orgId, projectId],
    );

    let enteredFetch!: () => void;
    const fetchStarted = new Promise<void>((r) => {
      enteredFetch = r;
    });
    let releaseFetch!: () => void;
    const allowFetchFinish = new Promise<void>((r) => {
      releaseFetch = r;
    });

    const fakeFetch = vi.fn(async () => {
      enteredFetch();
      await allowFetchFinish;
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const http = new GithubHttpClient({ fetchFn: fakeFetch });
    const makeService = () =>
      new GithubReconcileService(
        pool,
        {
          getReconcileToken: async () => "tok_fake_reconcile",
          listOpenPullRequests: (t, o, r) => http.listOpenPullRequests(t, o, r),
          listCheckRuns: (t, o, r, s) => http.listCheckRuns(t, o, r, s),
          getCombinedStatus: (t, o, r, s) => http.getCombinedStatus(t, o, r, s),
        },
        187716338,
      );

    const run1 = makeService().runOnce();
    await fetchStarted;

    // Run 2 starts while Run 1 is holding the advisory lock inside fetch
    const res2 = await makeService().runOnce();
    expect(res2.lockAcquired).toBe(false);

    releaseFetch();
    const res1 = await run1;
    expect(res1.lockAcquired).toBe(true);
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });

  it("stops the cycle immediately on rate_limited and records rateLimitResetAt and audit summary", async () => {
    await pool.query(
      `INSERT INTO github_repositories (id, installation_id, full_name)
       VALUES
         (3001, 187716338, 'example-org/repo-rate-a'),
         (3002, 187716338, 'example-org/repo-rate-b')`,
    );
    await pool.query(
      `INSERT INTO project_repositories (org_id, project_id, repo_id)
       VALUES ($1, $2, 3001), ($1, $2, 3002)`,
      [orgId, projectId],
    );

    const resetEpoch = 1_796_144_400;
    const calledUrls: string[] = [];
    const fakeFetch = vi.fn(async (url: string | URL) => {
      calledUrls.push(String(url));
      return new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
        status: 403,
        headers: {
          "content-type": "application/json",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(resetEpoch),
        },
      });
    }) as unknown as typeof fetch;

    const http = new GithubHttpClient({ fetchFn: fakeFetch });
    const service = new GithubReconcileService(
      pool,
      {
        getReconcileToken: async () => "tok_fake_reconcile",
        listOpenPullRequests: (t, o, r) => http.listOpenPullRequests(t, o, r),
        listCheckRuns: (t, o, r, s) => http.listCheckRuns(t, o, r, s),
        getCombinedStatus: (t, o, r, s) => http.getCombinedStatus(t, o, r, s),
      },
      187716338,
    );

    const summary = await service.runOnce();
    expect(summary.lockAcquired).toBe(true);
    expect(summary.reposScanned).toBe(1);
    expect(summary.reposFailed).toBe(1);
    expect(summary.rateLimited).toBe(true);
    expect(summary.rateLimitResetAt?.getTime()).toBe(resetEpoch * 1000);
    expect(summary.errorsByKind).toEqual({ rate_limited: 1 });
    expect(calledUrls.some((u) => u.includes("repo-rate-b"))).toBe(false);

    const audits = await pool.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM audit_events WHERE action = 'github.reconcile_run' AND id > $1::bigint",
      [auditFloorId],
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]!.metadata.rateLimited).toBe(true);
  });
});
