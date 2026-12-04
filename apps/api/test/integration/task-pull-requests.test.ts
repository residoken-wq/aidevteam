import { TaskPullRequestsResponseSchema } from "@aidevteam/contracts";
import {
  createPool,
  grantRole,
  linkProjectRepo,
  migrateUp,
  seed,
  unlinkProjectRepo,
  type Pool,
} from "@aidevteam/db";
import type { INestApplication } from "@nestjs/common";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { GithubHttpClient } from "../../src/github/client/github-http";
import { GithubReconcileService } from "../../src/github/reconcile/reconcile.service";
import { GithubSyncService } from "../../src/github/sync/sync.service";
import { testConfig } from "../helpers";

const ORIGIN = "https://cc.example.com";
const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

const SHA_BASE = "0".repeat(40);
const SHA_1 = "1".repeat(40);
const SHA_2 = "2".repeat(40);
const SHA_3 = "3".repeat(40);

let pool: Pool;
let app: INestApplication;
const tokens: Record<string, string> = {};

let orgAId: string;
let orgBId: string;
let projAId: string;
let projAOtherId: string;
let projBId: string;

async function sessionFor(githubUserId: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     SELECT id, $2, now() + interval '1 hour' FROM users WHERE github_user_id = $1`,
    [githubUserId, createHash("sha256").update(token).digest()],
  );
  return token;
}

const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
const api = () => request(app.getHttpServer());

async function insertPrDelivery(opts: {
  repoId: number;
  repoFullName: string;
  prNumber: number;
  title: string;
  headRef: string;
  headSha: string;
  headRepoId?: number | null;
  omitHeadRepo?: boolean;
  baseSha?: string;
  htmlUrl?: string;
  state?: "open" | "closed";
  merged?: boolean;
  draft?: boolean;
  updatedAt: string;
  receivedAt?: Date;
}): Promise<void> {
  const deliveryId = randomUUID();
  const head: Record<string, unknown> = {
    ref: opts.headRef,
    sha: opts.headSha,
  };
  if (!opts.omitHeadRepo) {
    head.repo = opts.headRepoId === null ? null : { id: opts.headRepoId ?? opts.repoId };
  }
  const payload = {
    action: "opened",
    number: opts.prNumber,
    repository: { id: opts.repoId, full_name: opts.repoFullName },
    pull_request: {
      id: 90000 + opts.prNumber,
      number: opts.prNumber,
      title: opts.title,
      state: opts.state ?? "open",
      merged: opts.merged ?? false,
      draft: opts.draft ?? false,
      head,
      base: { ref: "main", sha: opts.baseSha ?? SHA_BASE },
      html_url: opts.htmlUrl ?? `https://github.com/${opts.repoFullName}/pull/${opts.prNumber}`,
      updated_at: opts.updatedAt,
    },
  };
  const bodySha = createHash("sha256").update(`${deliveryId}:${JSON.stringify(payload)}`).digest("hex");
  await pool.query(
    `INSERT INTO github_webhook_deliveries (
       delivery_id, body_sha256, event, action, installation_id, status, payload, received_at
     )
     VALUES ($1, $2, 'pull_request', 'opened', 77001, 'received', $3, $4)`,
    [deliveryId, bodySha, JSON.stringify(payload), opts.receivedAt ?? new Date()],
  );
}

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  pool = createPool(url, { max: 10 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  for (const id of [900000003, 900000004, 900000005, 900000006, 900000007]) {
    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING", [
      id,
    ]);
    await pool.query("INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
      id,
      `test-user-${id}`,
    ]);
  }

  await grantRole(pool, 900000001, "org-test-a", "org_admin");
  await grantRole(pool, 900000002, "org-test-a", "viewer");
  await grantRole(pool, 900000003, "org-test-a", "maintainer");
  await grantRole(pool, 900000004, "org-test-b", "org_admin");
  await grantRole(pool, 900000005, "org-test-a", "project_member");
  await grantRole(pool, 900000006, "org-test-a", "project_member");
  // 900000007 has no org roles

  for (const [who, id] of [
    ["adminA", 900000001],
    ["viewerA", 900000002],
    ["maintA", 900000003],
    ["adminB", 900000004],
    ["pmAssigned", 900000005],
    ["pmUnassigned", 900000006],
    ["noRole", 900000007],
  ] as const) {
    tokens[who] = await sessionFor(id);
  }

  app = await createApp({
    config: testConfig({ databaseUrl: url }),
    githubClient: noGithub,
    pool,
  });
  await app.init();

  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;

  projAId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-pr', 'Project PR') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  projAOtherId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-other', 'Project Other') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  // Same slug 'proj-pr' in Org B to test strict org_id isolation
  projBId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-pr', 'Project PR Org B') RETURNING id",
      [orgBId],
    )
  ).rows[0]!.id;

  const pmAssignedUserId = (
    await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = 900000005")
  ).rows[0]!.id;
  await pool.query(
    "INSERT INTO project_assignments (org_id, project_id, user_id, access) VALUES ($1, $2, $3, 'read')",
    [orgAId, projAId, pmAssignedUserId],
  );
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM task_pull_requests");
  await pool.query("DELETE FROM github_pull_requests WHERE repo_id <> 9000000901");
  await pool.query("DELETE FROM project_repositories WHERE repo_id <> 9000000901");
  await pool.query("DELETE FROM github_repositories WHERE id <> 9000000901");
  await pool.query("DELETE FROM github_webhook_deliveries");
  await pool.query("DELETE FROM tasks WHERE project_id IN ($1, $2, $3)", [projAId, projAOtherId, projBId]);

  await pool.query(
    `INSERT INTO tasks (org_id, project_id, number, title)
     VALUES ($1, $2, 1, 'Task One'),
            ($1, $2, 2, 'Task Two'),
            ($1, $3, 1, 'Other Project Task One'),
            ($4, $5, 1, 'Org B Task One')`,
    [orgAId, projAId, projAOtherId, orgBId, projBId],
  );
  await pool.query(
    `INSERT INTO github_repositories (id, installation_id, full_name)
     VALUES (7001, 77001, 'example-org/pr-repo-a'),
            (7002, 77001, 'example-org/pr-repo-fork'),
            (7003, 77001, 'example-org/pr-repo-b')`,
  );
  await pool.query(
    `INSERT INTO project_repositories (org_id, project_id, repo_id)
     VALUES ($1, $2, 7001), ($3, $4, 7003)`,
    [orgAId, projAId, orgBId, projBId],
  );
});

describe("P5-05 PR-to-task relinking (AC-3)", () => {
  it("links by branch, by title, rejects wrong slug, ambiguous branch/title, fork PRs, null head_repo_id, and missing tasks", async () => {
    const sync = new GithubSyncService(pool);

    // #1: branch ai/t1-feature -> links task 1 with matched_by='branch'
    await insertPrDelivery({
      repoId: 7001,
      repoFullName: "example-org/pr-repo-a",
      prNumber: 1,
      title: "Some feature without bracket",
      headRef: "ai/t1-some-feature",
      headSha: SHA_1,
      headRepoId: 7001,
      updatedAt: "2026-12-02T10:00:00Z",
    });

    // #2: title [proj-pr#2] -> links task 2 with matched_by='title'
    await insertPrDelivery({
      repoId: 7001,
      repoFullName: "example-org/pr-repo-a",
      prNumber: 2,
      title: "[proj-pr#2] Fix bug",
      headRef: "feat/custom-branch",
      headSha: SHA_1,
      headRepoId: 7001,
      updatedAt: "2026-12-02T10:01:00Z",
    });

    // #3: title slug belongs to another project -> must NOT link
    await insertPrDelivery({
      repoId: 7001,
      repoFullName: "example-org/pr-repo-a",
      prNumber: 3,
      title: "[proj-other#1] Wrong project slug",
      headRef: "feat/wrong-slug",
      headSha: SHA_1,
      headRepoId: 7001,
      updatedAt: "2026-12-02T10:02:00Z",
    });

    // #4: branch -> task 1, title -> task 2 (conflict) -> must NOT link
    await insertPrDelivery({
      repoId: 7001,
      repoFullName: "example-org/pr-repo-a",
      prNumber: 4,
      title: "[proj-pr#2] Ambiguous PR",
      headRef: "ai/t1-ambiguous",
      headSha: SHA_1,
      headRepoId: 7001,
      updatedAt: "2026-12-02T10:03:00Z",
    });

    // #5: fork PR (head_repo_id !== repo_id) -> must NOT link
    await insertPrDelivery({
      repoId: 7001,
      repoFullName: "example-org/pr-repo-a",
      prNumber: 5,
      title: "[proj-pr#1] Fork PR",
      headRef: "ai/t1-fork",
      headSha: SHA_1,
      headRepoId: 7002,
      updatedAt: "2026-12-02T10:04:00Z",
    });

    // #6: null head_repo_id -> must NOT link
    await insertPrDelivery({
      repoId: 7001,
      repoFullName: "example-org/pr-repo-a",
      prNumber: 6,
      title: "[proj-pr#1] Deleted fork PR",
      headRef: "ai/t1-null-head-repo",
      headSha: SHA_1,
      headRepoId: null,
      updatedAt: "2026-12-02T10:05:00Z",
    });

    // #7: omitted head.repo -> head_repo_id NULL -> must NOT link
    await insertPrDelivery({
      repoId: 7001,
      repoFullName: "example-org/pr-repo-a",
      prNumber: 7,
      title: "[proj-pr#1] Missing head.repo",
      headRef: "ai/t1-missing-head-repo",
      headSha: SHA_1,
      omitHeadRepo: true,
      updatedAt: "2026-12-02T10:06:00Z",
    });

    // #8: non-existent task #999 -> must NOT link
    await insertPrDelivery({
      repoId: 7001,
      repoFullName: "example-org/pr-repo-a",
      prNumber: 8,
      title: "[proj-pr#999] Missing task",
      headRef: "ai/t999-missing",
      headSha: SHA_1,
      headRepoId: 7001,
      updatedAt: "2026-12-02T10:07:00Z",
    });

    const summary = await sync.processBatch(20);
    expect(summary).toEqual({ processed: 8, done: 8, skipped: 0, failed: 0, retried: 0 });

    const links = await pool.query<{ pr_number: number; task_number: number; matched_by: string }>(
      `SELECT tpr.pr_number, t.number AS task_number, tpr.matched_by
         FROM task_pull_requests tpr
         JOIN tasks t ON t.id = tpr.task_id
        WHERE tpr.org_id = $1 AND tpr.repo_id = 7001
        ORDER BY tpr.pr_number`,
      [orgAId],
    );
    expect(links.rows).toEqual([
      { pr_number: 1, task_number: 1, matched_by: "branch" },
      { pr_number: 2, task_number: 2, matched_by: "title" },
    ]);

    // No audit event should be recorded for automatic relinking
    const relinkAudits = await pool.query(
      "SELECT 1 FROM audit_events WHERE action LIKE '%pull_request%' OR action LIKE '%relink%'",
    );
    expect(relinkAudits.rows).toHaveLength(0);
  });

  it("updates or deletes link on newer events and skips relink on stale events", async () => {
    const sync = new GithubSyncService(pool);

    // PR #10 initially linked to task 1 at 10:10
    await insertPrDelivery({
      repoId: 7001,
      repoFullName: "example-org/pr-repo-a",
      prNumber: 10,
      title: "[proj-pr#1] Initial PR",
      headRef: "feat/no-task-ref",
      headSha: SHA_1,
      headRepoId: 7001,
      updatedAt: "2026-12-02T10:10:00Z",
    });
    await sync.processBatch(10);

    let link = await pool.query<{ task_number: number; matched_by: string }>(
      `SELECT t.number AS task_number, tpr.matched_by
         FROM task_pull_requests tpr
         JOIN tasks t ON t.id = tpr.task_id
        WHERE tpr.repo_id = 7001 AND tpr.pr_number = 10`,
    );
    expect(link.rows).toEqual([{ task_number: 1, matched_by: "title" }]);

    // Stale event (10:05 < 10:10) pointing to task 2: must NOT relink; also verify even if row deleted manually, stale event doesn't relink
    await pool.query("DELETE FROM task_pull_requests WHERE repo_id = 7001 AND pr_number = 10");
    await insertPrDelivery({
      repoId: 7001,
      repoFullName: "example-org/pr-repo-a",
      prNumber: 10,
      title: "[proj-pr#2] Stale PR",
      headRef: "ai/t2-stale",
      headSha: SHA_2,
      headRepoId: 7001,
      updatedAt: "2026-12-02T10:05:00Z",
    });
    await sync.processBatch(10);
    const afterStale = await pool.query("SELECT 1 FROM task_pull_requests WHERE repo_id = 7001 AND pr_number = 10");
    expect(afterStale.rows).toHaveLength(0);

    // Newer event at 10:15 moves PR #10 to task 2
    await insertPrDelivery({
      repoId: 7001,
      repoFullName: "example-org/pr-repo-a",
      prNumber: 10,
      title: "[proj-pr#2] Moved PR",
      headRef: "feat/no-task-ref",
      headSha: SHA_2,
      headRepoId: 7001,
      updatedAt: "2026-12-02T10:15:00Z",
    });
    await sync.processBatch(10);
    link = await pool.query<{ task_number: number; matched_by: string }>(
      `SELECT t.number AS task_number, tpr.matched_by
         FROM task_pull_requests tpr
         JOIN tasks t ON t.id = tpr.task_id
        WHERE tpr.repo_id = 7001 AND tpr.pr_number = 10`,
    );
    expect(link.rows).toEqual([{ task_number: 2, matched_by: "title" }]);

    // Even newer event at 10:20 removes task ref -> link deleted
    await insertPrDelivery({
      repoId: 7001,
      repoFullName: "example-org/pr-repo-a",
      prNumber: 10,
      title: "Unrelated title",
      headRef: "feat/no-task-ref",
      headSha: SHA_3,
      headRepoId: 7001,
      updatedAt: "2026-12-02T10:20:00Z",
    });
    await sync.processBatch(10);
    const afterClear = await pool.query("SELECT 1 FROM task_pull_requests WHERE repo_id = 7001 AND pr_number = 10");
    expect(afterClear.rows).toHaveLength(0);
  });

  it("reconcile stores head_repo_id and relinks synced PRs", async () => {
    const fakeFetch = vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes("/example-org/pr-repo-a/pulls")) {
        return new Response(
          JSON.stringify([
            {
              id: 8801,
              number: 21,
              title: "Reconciled PR",
              state: "open",
              draft: false,
              head: { ref: "ai/t1-reconciled", sha: SHA_1, repo: { id: 7001 } },
              base: { ref: "main", sha: SHA_BASE },
              html_url: "https://github.com/example-org/pr-repo-a/pull/21",
              updated_at: "2026-12-02T11:00:00Z",
            },
            {
              id: 8802,
              number: 22,
              title: "[proj-pr#2] Reconciled Fork PR",
              state: "open",
              draft: false,
              head: { ref: "ai/t2-fork", sha: SHA_2, repo: { id: 7002 } },
              base: { ref: "main", sha: SHA_BASE },
              updated_at: "2026-12-02T11:00:00Z",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (u.includes("/check-runs")) {
        return new Response(JSON.stringify({ total_count: 0, check_runs: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (u.includes("/status")) {
        return new Response(JSON.stringify({ state: "pending", sha: SHA_1, statuses: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      // pr-repo-b also belongs to installation 77001 -> return empty
      if (u.includes("/example-org/pr-repo-b/pulls")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected URL: ${u}`);
    }) as unknown as typeof fetch;

    const http = new GithubHttpClient({ fetchFn: fakeFetch });
    const reconcile = new GithubReconcileService(
      pool,
      {
        getReconcileToken: async () => "tok_fake_reconcile",
        listOpenPullRequests: (t, o, r) => http.listOpenPullRequests(t, o, r),
        listCheckRuns: (t, o, r, s) => http.listCheckRuns(t, o, r, s),
        getCombinedStatus: (t, o, r, s) => http.getCombinedStatus(t, o, r, s),
      },
      77001,
    );

    await reconcile.runOnce();

    const links = await pool.query<{ pr_number: number; task_number: number }>(
      `SELECT tpr.pr_number, t.number AS task_number
         FROM task_pull_requests tpr
         JOIN tasks t ON t.id = tpr.task_id
        WHERE tpr.repo_id = 7001
        ORDER BY tpr.pr_number`,
    );
    expect(links.rows).toEqual([{ pr_number: 21, task_number: 1 }]);
  });

  it("links pre-existing synced PRs on admin repo link and removes links on repo unlink", async () => {
    const sync = new GithubSyncService(pool);

    // Sync PRs for unlinked repo 7002 first
    await insertPrDelivery({
      repoId: 7002,
      repoFullName: "example-org/pr-repo-fork",
      prNumber: 31,
      title: "Pre-synced branch PR",
      headRef: "ai/t1-presynced",
      headSha: SHA_1,
      headRepoId: 7002,
      updatedAt: "2026-12-02T12:00:00Z",
    });
    await insertPrDelivery({
      repoId: 7002,
      repoFullName: "example-org/pr-repo-fork",
      prNumber: 32,
      title: "[proj-pr#2] Pre-synced title PR",
      headRef: "feat/presynced",
      headSha: SHA_2,
      headRepoId: 7002,
      updatedAt: "2026-12-02T12:00:00Z",
    });
    await sync.processBatch(10);

    // Before link -> 0 links for 7002
    expect((await pool.query("SELECT 1 FROM task_pull_requests WHERE repo_id = 7002")).rows).toHaveLength(0);

    // Admin repo link -> relinks existing PRs
    expect(await linkProjectRepo(pool, "org-test-a", "proj-pr", "example-org/pr-repo-fork")).toBe(true);

    const linked = await pool.query<{ pr_number: number; task_number: number; matched_by: string }>(
      `SELECT tpr.pr_number, t.number AS task_number, tpr.matched_by
         FROM task_pull_requests tpr
         JOIN tasks t ON t.id = tpr.task_id
        WHERE tpr.repo_id = 7002
        ORDER BY tpr.pr_number`,
    );
    expect(linked.rows).toEqual([
      { pr_number: 31, task_number: 1, matched_by: "branch" },
      { pr_number: 32, task_number: 2, matched_by: "title" },
    ]);

    // Admin repo unlink -> cascades delete
    expect(await unlinkProjectRepo(pool, "org-test-a", "proj-pr", "example-org/pr-repo-fork")).toBe(true);
    expect((await pool.query("SELECT 1 FROM task_pull_requests WHERE repo_id = 7002")).rows).toHaveLength(0);
  });
});

describe("P5-05 GET /projects/:projectSlug/tasks/:number/pull-requests (AC-4)", () => {
  it("returns latest head/base SHA, sanitizes htmlUrl, and enforces org + project-scope RBAC", async () => {
    const sync = new GithubSyncService(pool);

    // Org A PR #50 linked to proj-pr task #1
    await insertPrDelivery({
      repoId: 7001,
      repoFullName: "example-org/pr-repo-a",
      prNumber: 50,
      title: "Task 1 PR",
      headRef: "ai/t1-first",
      headSha: SHA_1,
      headRepoId: 7001,
      baseSha: SHA_BASE,
      htmlUrl: "https://github.com/example-org/pr-repo-a/pull/50",
      updatedAt: "2026-12-02T10:00:00Z",
    });
    // Org A PR #51 linked to proj-pr task #1 with untrusted htmlUrl
    await insertPrDelivery({
      repoId: 7001,
      repoFullName: "example-org/pr-repo-a",
      prNumber: 51,
      title: "[proj-pr#1] Unsafe URL PR",
      headRef: "feat/unsafe-url",
      headSha: SHA_2,
      headRepoId: 7001,
      baseSha: SHA_BASE,
      htmlUrl: "https://evil.example/phish",
      updatedAt: "2026-12-02T10:05:00Z",
    });
    // Org B PR #60 linked to Org B's proj-pr task #1 (same slug!)
    await insertPrDelivery({
      repoId: 7003,
      repoFullName: "example-org/pr-repo-b",
      prNumber: 60,
      title: "[proj-pr#1] Org B PR",
      headRef: "ai/t1-org-b",
      headSha: SHA_3,
      headRepoId: 7003,
      baseSha: SHA_BASE,
      htmlUrl: "https://github.com/example-org/pr-repo-b/pull/60",
      updatedAt: "2026-12-02T10:10:00Z",
    });
    await sync.processBatch(10);

    // Authorized Org A actors: adminA, viewerA, maintA, pmAssigned -> 200
    for (const who of ["adminA", "viewerA", "maintA", "pmAssigned"]) {
      const res = await api().get("/projects/proj-pr/tasks/1/pull-requests").set("Cookie", as(who)).expect(200);
      const body = TaskPullRequestsResponseSchema.parse(res.body);
      expect(body.items).toHaveLength(2);
      expect(body.items.map((x) => x.number)).toEqual([51, 50]);
      expect(body.items[0]).toMatchObject({
        repoFullName: "example-org/pr-repo-a",
        number: 51,
        headSha: SHA_2,
        baseSha: SHA_BASE,
        matchedBy: "title",
        htmlUrl: null,
      });
      expect(body.items[1]).toMatchObject({
        repoFullName: "example-org/pr-repo-a",
        number: 50,
        headSha: SHA_1,
        baseSha: SHA_BASE,
        matchedBy: "branch",
        htmlUrl: "https://github.com/example-org/pr-repo-a/pull/50",
      });
      // Must never leak Org B PR #60
      expect(body.items.some((x) => x.repoFullName === "example-org/pr-repo-b")).toBe(false);
    }

    // Update PR #50 headSha -> endpoint reflects latest SHA immediately via JOIN
    await insertPrDelivery({
      repoId: 7001,
      repoFullName: "example-org/pr-repo-a",
      prNumber: 50,
      title: "Task 1 PR",
      headRef: "ai/t1-first",
      headSha: SHA_3,
      headRepoId: 7001,
      baseSha: SHA_2,
      htmlUrl: "https://github.com/example-org/pr-repo-a/pull/50",
      updatedAt: "2026-12-02T10:20:00Z",
    });
    await sync.processBatch(10);

    const updatedRes = await api().get("/projects/proj-pr/tasks/1/pull-requests").set("Cookie", as("viewerA")).expect(200);
    const updatedBody = TaskPullRequestsResponseSchema.parse(updatedRes.body);
    expect(updatedBody.items[0]).toMatchObject({
      number: 50,
      headSha: SHA_3,
      baseSha: SHA_2,
    });

    // Cross-org isolation: adminB reading Org A's project or adminA reading Org B's data
    // Note: both orgs have 'proj-pr', so adminB sees ONLY Org B's PR #60, never Org A's #50/#51;
    // and adminB accessing Org A-only 'proj-other' gets 404.
    const orgBRes = await api().get("/projects/proj-pr/tasks/1/pull-requests").set("Cookie", as("adminB")).expect(200);
    expect(orgBRes.body.items.map((x: { number: number }) => x.number)).toEqual([60]);
    await api().get("/projects/proj-other/tasks/1/pull-requests").set("Cookie", as("adminB")).expect(404);

    // Unassigned project_member -> 404 (matches GET task)
    await api().get("/projects/proj-pr/tasks/1/pull-requests").set("Cookie", as("pmUnassigned")).expect(404);
    await api().get("/projects/proj-pr/tasks/1").set("Cookie", as("pmUnassigned")).expect(404);

    // Unauthenticated -> 401; no org role -> 403 (matches GET task)
    await api().get("/projects/proj-pr/tasks/1/pull-requests").expect(401);
    await api().get("/projects/proj-pr/tasks/1/pull-requests").set("Cookie", as("noRole")).expect(403);
    await api().get("/projects/proj-pr/tasks/1").set("Cookie", as("noRole")).expect(403);

    // Unknown task or invalid number -> 404
    await api().get("/projects/proj-pr/tasks/999/pull-requests").set("Cookie", as("viewerA")).expect(404);
    await api().get("/projects/proj-pr/tasks/0/pull-requests").set("Cookie", as("viewerA")).expect(404);

    // Verify POST/PATCH/DELETE are rejected (read-only)
    await api()
      .post("/projects/proj-pr/tasks/1/pull-requests")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .send({})
      .expect(404);
  });
});
