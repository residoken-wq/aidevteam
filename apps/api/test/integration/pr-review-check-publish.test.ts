import type { INestApplication } from "@nestjs/common";
import {
  PrReviewSchema,
  ProjectGithubResponseSchema,
  TaskPrReviewsResponseSchema,
  TaskPullRequestsResponseSchema,
} from "@aidevteam/contracts";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { GithubSyncService } from "../../src/github/sync/sync.service";
import { testConfig } from "../helpers";

const ORIGIN = "https://cc.example.com";
const APP_ID = 6002521;
const OTHER_APP_ID = 9009999;
const INSTALLATION_ID = 187716338;
const WEBHOOK_SECRET = ["wh", "sec_", "p507_test_secret_minimum_32_chars_0001"].join("");

const SHA_BASE = "0".repeat(40);
const SHA_1 = "1".repeat(40);
const SHA_2 = "2".repeat(40);
const SHA_3 = "3".repeat(40);

const REPO_MAIN_ID = 900007001;
const REPO_ORG_B_ID = 900007002;
const REPO_AC4_ID = 900007003;

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used in tests");
  },
};

interface FakeCall {
  url: string;
  method: string;
  body: unknown;
}

let pool: Pool;
let app: INestApplication;
let disabledApp: INestApplication;
let tmpDir: string;
let tmpPemPath: string;
const tokens: Record<string, string> = {};

let fakeCalls: FakeCall[] = [];
let nextCheckRunId = 50000;
let checkRunHandler: (url: string, init?: RequestInit) => Promise<Response> | Response;

function defaultCheckRunHandler(): Response {
  const id = ++nextCheckRunId;
  return new Response(
    JSON.stringify({
      id,
      name: "claude-review",
      status: "completed",
      html_url: `https://github.com/example-org/repo-checks/runs/${id}`,
    }),
    { status: 201, headers: { "content-type": "application/json" } },
  );
}

const fakeGithubFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  fakeCalls.push({ url, method, body });

  if (url.includes("/access_tokens")) {
    return new Response(
      JSON.stringify({
        token: ["tok", "_fake_checks_install_123456"].join(""),
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      }),
      { status: 201, headers: { "content-type": "application/json" } },
    );
  }
  return checkRunHandler(url, init);
};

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
const disabledApi = () => request(disabledApp.getHttpServer());

function signWebhookBody(raw: string): string {
  return `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex")}`;
}

let orgAId: string;
let orgBId: string;
let projAId: string;
let projBId: string;
let task1Id: string;
let task2Id: string;
let adminAUserId: string;

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }

  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidevteam-p507-"));
  tmpPemPath = path.join(tmpDir, "test-app.pem");
  fs.writeFileSync(tmpPemPath, privateKey, "utf8");

  pool = createPool(url, { max: 15 });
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
  await grantRole(pool, 900000007, "org-test-a", "viewer");
  await grantRole(pool, 900000007, "org-test-a", "project_member");

  for (const [who, id] of [
    ["adminA", 900000001],
    ["viewerA", 900000002],
    ["maintA", 900000003],
    ["adminB", 900000004],
    ["pmAssigned", 900000005],
    ["pmUnassigned", 900000006],
    ["mixed", 900000007],
  ] as const) {
    tokens[who] = await sessionFor(id);
  }

  checkRunHandler = defaultCheckRunHandler;

  app = await createApp({
    config: testConfig({
      databaseUrl: url,
      githubWebhook: {
        enabled: true,
        secret: WEBHOOK_SECRET,
        appId: APP_ID,
      },
      githubChecksPublish: {
        enabled: true,
        appId: APP_ID,
        installationId: INSTALLATION_ID,
        privateKeyFile: tmpPemPath,
      },
      trustedReviewAppId: APP_ID,
    }),
    githubClient: noGithub,
    githubChecksFetch: fakeGithubFetch,
    pool,
  });
  await app.init();

  disabledApp = await createApp({
    config: testConfig({
      databaseUrl: url,
      githubChecksPublish: {
        enabled: false,
        appId: null,
        installationId: null,
        privateKeyFile: path.join(tmpDir, "nonexistent-must-not-read.pem"),
      },
      trustedReviewAppId: null,
    }),
    githubClient: noGithub,
    pool,
  });
  await disabledApp.init();

  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;
  adminAUserId = (await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = 900000001")).rows[0]!
    .id;

  projAId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-checks', 'Proj Checks') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  projBId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-checks-b', 'Proj Checks B') RETURNING id",
      [orgBId],
    )
  ).rows[0]!.id;

  for (const ghId of [900000005, 900000007]) {
    const uid = (await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = $1", [ghId])).rows[0]!.id;
    await pool.query(
      "INSERT INTO project_assignments (org_id, project_id, user_id, access) VALUES ($1, $2, $3, 'write')",
      [orgAId, projAId, uid],
    );
  }

  task1Id = (
    await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'Check Task One') RETURNING id",
      [orgAId, projAId],
    )
  ).rows[0]!.id;
  task2Id = (
    await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 2, 'Check Task Two') RETURNING id",
      [orgAId, projAId],
    )
  ).rows[0]!.id;

  await pool.query(
    `INSERT INTO github_repositories (id, installation_id, full_name)
     VALUES ($1, $3, 'example-org/repo-checks'),
            ($2, $3, 'example-org/repo-checks-b'),
            ($4, $3, 'example-org/repo-checks-ac4')`,
    [REPO_MAIN_ID, REPO_ORG_B_ID, INSTALLATION_ID, REPO_AC4_ID],
  );
  await pool.query(
    `INSERT INTO org_github_installations (org_id, installation_id, account_login, created_by_github_user_id)
     VALUES ($1, $2, 'example-org', 900000001)
     ON CONFLICT (installation_id) DO NOTHING`,
    [orgAId, INSTALLATION_ID],
  );
  await pool.query(
    `INSERT INTO project_repositories (org_id, project_id, repo_id)
     VALUES ($1, $2, $3), ($4, $5, $6), ($1, $2, $7)`,
    [orgAId, projAId, REPO_MAIN_ID, orgBId, projBId, REPO_ORG_B_ID, REPO_AC4_ID],
  );
});

afterAll(async () => {
  if (disabledApp) await disabledApp.close();
  if (app) await app.close();
  if (pool) await pool.end();
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(async () => {
  fakeCalls = [];
  checkRunHandler = defaultCheckRunHandler;

  await pool.query("DELETE FROM pr_reviews");
  await pool.query("DELETE FROM github_check_runs WHERE repo_id IN ($1, $2, $3)", [
    REPO_MAIN_ID,
    REPO_ORG_B_ID,
    REPO_AC4_ID,
  ]);
  await pool.query("DELETE FROM task_pull_requests");
  await pool.query("DELETE FROM github_pull_requests WHERE repo_id IN ($1, $2, $3)", [
    REPO_MAIN_ID,
    REPO_ORG_B_ID,
    REPO_AC4_ID,
  ]);
  await pool.query("DELETE FROM github_webhook_deliveries");
  await pool.query("DROP TRIGGER IF EXISTS audit_events_no_truncate ON audit_events");
  await pool.query("TRUNCATE TABLE audit_events");
  await pool.query(`
    CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
  `);

  await pool.query(
    `INSERT INTO github_pull_requests (
       repo_id, number, gh_id, title, state, head_ref, head_sha, head_repo_id, base_ref, base_sha, author_login, gh_updated_at
     ) VALUES
       ($1, 10, 60010, 'PR 10', 'open', 'ai/t1-pr-10', $2, $1, 'main', $3, 'secret-author-login', now()),
       ($1, 11, 60011, 'PR 11', 'open', 'ai/t2-pr-11', $4, $1, 'main', $3, 'other-author-login', now()),
       ($5, 12, 60012, 'PR 12', 'open', 'ai/t1-pr-12', $2, $5, 'main', $3, 'ac4-author-login', now())`,
    [REPO_MAIN_ID, SHA_1, SHA_BASE, SHA_2, REPO_AC4_ID],
  );
  await pool.query(
    `INSERT INTO task_pull_requests (org_id, project_id, task_id, repo_id, pr_number, matched_by)
     VALUES ($1, $2, $3, $4, 10, 'branch'),
            ($1, $2, $5, $4, 11, 'branch'),
            ($1, $2, $3, $6, 12, 'branch')`,
    [orgAId, projAId, task1Id, REPO_MAIN_ID, task2Id, REPO_AC4_ID],
  );
});

async function insertReview(opts: {
  taskId?: string;
  repoId?: number;
  prNumber?: number;
  status?: "queued" | "running" | "completed" | "failed";
  verdict?: "PASS" | "CHANGES_REQUIRED" | "INCONCLUSIVE" | null;
  inconclusiveReason?: string | null;
  headSha?: string | null;
  summary?: string | null;
  findings?: unknown[];
}): Promise<string> {
  const status = opts.status ?? "completed";
  const verdict = opts.verdict === undefined ? (status === "completed" ? "PASS" : null) : opts.verdict;
  const res = await pool.query<{ id: string }>(
    `INSERT INTO pr_reviews (
       org_id, project_id, task_id, repo_id, pr_number, head_sha, base_sha, status, verdict,
       inconclusive_reason, findings, acceptance, summary, truncated, model, requested_by, completed_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9,
       $10, $11, '[]'::jsonb, $12, false, 'claude-opus-5-5', $13, $14
     )
     RETURNING id`,
    [
      orgAId,
      projAId,
      opts.taskId ?? task1Id,
      opts.repoId ?? REPO_MAIN_ID,
      opts.prNumber ?? 10,
      opts.headSha === undefined ? SHA_1 : opts.headSha,
      SHA_BASE,
      status,
      verdict,
      opts.inconclusiveReason ?? (status === "failed" ? "worker_error" : null),
      JSON.stringify(opts.findings ?? []),
      opts.summary === undefined ? "Looks good" : opts.summary,
      adminAUserId,
      status === "completed" || status === "failed" ? new Date() : null,
    ],
  );
  return res.rows[0]!.id;
}

describe("AC-3 RBAC, scoping, and feature flag", () => {
  it("throws on startup when GITHUB_CHECKS_PUBLISH_ENABLED=true and private key file is missing", async () => {
    await expect(
      createApp({
        config: testConfig({
          databaseUrl: process.env.TEST_DATABASE_URL!,
          githubChecksPublish: {
            enabled: true,
            appId: APP_ID,
            installationId: INSTALLATION_ID,
            privateKeyFile: path.join(tmpDir, "missing.pem"),
          },
        }),
        githubClient: noGithub,
        pool,
      }),
    ).rejects.toThrow(/GITHUB_APP_PRIVATE_KEY_FILE/);
  });

  it("allows org_admin and maintainer; rejects project_member/viewer/mixed with 403; cross-org/wrong-task/flag-off with 404", async () => {
    const reviewId = await insertReview({ verdict: "PASS" });
    const otherTaskReviewId = await insertReview({ taskId: task2Id, prNumber: 11, verdict: "PASS", headSha: SHA_2 });

    // Feature flag disabled -> 404
    await disabledApi()
      .post(`/projects/proj-checks/tasks/1/reviews/${reviewId}/publish`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .expect(404);

    // viewer, assigned project_member, mixed -> 403
    for (const who of ["viewerA", "pmAssigned", "mixed"]) {
      await api()
        .post(`/projects/proj-checks/tasks/1/reviews/${reviewId}/publish`)
        .set("Origin", ORIGIN)
        .set("Cookie", as(who))
        .expect(403);
    }

    // unassigned project_member, cross-org adminB, review from another task -> 404
    await api()
      .post(`/projects/proj-checks/tasks/1/reviews/${reviewId}/publish`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("pmUnassigned"))
      .expect(404);
    await api()
      .post(`/projects/proj-checks/tasks/1/reviews/${reviewId}/publish`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminB"))
      .expect(404);
    await api()
      .post(`/projects/proj-checks/tasks/1/reviews/${otherTaskReviewId}/publish`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .expect(404);

    expect(fakeCalls).toHaveLength(0);

    // maintainer can publish -> 201
    const maintRes = await api()
      .post(`/projects/proj-checks/tasks/1/reviews/${reviewId}/publish`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintA"))
      .expect(201);
    const parsedMaint = PrReviewSchema.parse(maintRes.body);
    expect(parsedMaint.checkRunId).toBeGreaterThan(0);

    // org_admin can publish another review -> 201
    const adminRes = await api()
      .post(`/projects/proj-checks/tasks/2/reviews/${otherTaskReviewId}/publish`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .expect(201);
    expect(PrReviewSchema.parse(adminRes.body).checkRunId).toBeGreaterThan(0);
  });
});

describe("AC-4 Publish flow, idempotency, staleness, and upstream 502 handling", () => {
  it("posts exact check-run body with checks:write token scoped to single repo, maps all 3 verdicts, and is idempotent", async () => {
    const fakeToken = ["gh", "p_"].join("") + "SecretTokenValue123456";
    const reviewPassId = await insertReview({
      repoId: REPO_AC4_ID,
      prNumber: 12,
      verdict: "PASS",
      summary: `Looks good @user org/repo#1 <script>xss</script> ${fakeToken} alice@example.com`,
      findings: [{ severity: "info", file: "src/app.ts", line: 3, text: "Check @bob <img src=x>" }],
    });

    fakeCalls = [];
    const res = await api()
      .post(`/projects/proj-checks/tasks/1/reviews/${reviewPassId}/publish`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintA"))
      .expect(201);

    const published = PrReviewSchema.parse(res.body);
    expect(published.checkRunId).toBe(nextCheckRunId);
    expect(published.checkRunUrl).toBe(`https://github.com/example-org/repo-checks/runs/${nextCheckRunId}`);
    expect(published.publishedAt).toBeTruthy();

    // Verify exact GitHub API calls
    expect(fakeCalls).toHaveLength(2);
    expect(fakeCalls[0]!.url).toBe(`https://api.github.com/app/installations/${INSTALLATION_ID}/access_tokens`);
    expect(fakeCalls[0]!.body).toEqual({
      permissions: { checks: "write", metadata: "read" },
      repository_ids: [REPO_AC4_ID],
    });
    expect(fakeCalls[1]!.url).toBe("https://api.github.com/repos/example-org/repo-checks-ac4/check-runs");
    expect(fakeCalls[1]!.method).toBe("POST");

    const sent = fakeCalls[1]!.body as {
      name: string;
      head_sha: string;
      status: string;
      external_id: string;
      conclusion: string;
      output: { title: string; summary: string; text: string };
    };
    expect(sent.name).toBe("claude-review");
    expect(sent.head_sha).toBe(SHA_1);
    expect(sent.status).toBe("completed");
    expect(sent.external_id).toBe(reviewPassId);
    expect(sent.conclusion).toBe("success");
    expect(sent.output.title).toBe("PASS");
    expect(sent.output.summary).toContain("AI quality check — not a human approval");
    expect(sent.output.summary).not.toContain(fakeToken);
    expect(sent.output.summary).not.toContain("alice@example.com");
    expect(sent.output.summary).not.toContain("<script>");
    expect(sent.output.summary).not.toContain("secret-author-login");
    expect(sent.output.text).not.toContain("<img");

    // Audit written
    const pubAudit = await pool.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM audit_events WHERE action = 'github.check_run_published' ORDER BY id DESC LIMIT 1",
    );
    expect(pubAudit.rows[0]?.metadata).toEqual({
      taskId: task1Id,
      taskNumber: 1,
      repoId: REPO_AC4_ID,
      prNumber: 12,
      headSha: SHA_1,
      verdict: "PASS",
      checkRunId: published.checkRunId,
    });

    // List endpoint reflects published checkRunId & githubChecksPublishEnabled=true
    const listRes = await api().get("/projects/proj-checks/tasks/1/reviews").set("Cookie", as("viewerA")).expect(200);
    const listParsed = TaskPrReviewsResponseSchema.parse(listRes.body);
    expect(listParsed.githubChecksPublishEnabled).toBe(true);
    expect(listParsed.items[0]?.checkRunId).toBe(published.checkRunId);

    // 2nd publish call -> 200, returns same record, ZERO GitHub calls
    fakeCalls = [];
    const secondRes = await api()
      .post(`/projects/proj-checks/tasks/1/reviews/${reviewPassId}/publish`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .expect(200);
    expect(secondRes.body).toEqual(published);
    expect(fakeCalls).toHaveLength(0);

    // CHANGES_REQUIRED -> failure, INCONCLUSIVE -> neutral
    const revFailId = await insertReview({
      taskId: task2Id,
      prNumber: 11,
      headSha: SHA_2,
      verdict: "CHANGES_REQUIRED",
    });
    fakeCalls = [];
    await api()
      .post(`/projects/proj-checks/tasks/2/reviews/${revFailId}/publish`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintA"))
      .expect(201);
    const failCheckCall = fakeCalls.find((c) => c.url.endsWith("/check-runs"));
    expect((failCheckCall?.body as { conclusion: string } | undefined)?.conclusion).toBe("failure");

    const revIncId = await insertReview({
      taskId: task2Id,
      prNumber: 11,
      headSha: SHA_2,
      verdict: "INCONCLUSIVE",
      inconclusiveReason: "truncated",
    });
    fakeCalls = [];
    await api()
      .post(`/projects/proj-checks/tasks/2/reviews/${revIncId}/publish`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintA"))
      .expect(201);
    const incCheckCall = fakeCalls.find((c) => c.url.endsWith("/check-runs"));
    expect((incCheckCall?.body as { conclusion: string } | undefined)?.conclusion).toBe("neutral");
  });

  it("rejects non-completed (409) and stale (409) reviews without calling GitHub", async () => {
    const queuedId = await insertReview({ status: "queued", headSha: null, summary: null });
    const failedId = await insertReview({ status: "failed", headSha: SHA_1, summary: null });
    const staleId = await insertReview({ status: "completed", verdict: "PASS", headSha: SHA_3 });

    fakeCalls = [];
    const rQueued = await api()
      .post(`/projects/proj-checks/tasks/1/reviews/${queuedId}/publish`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintA"))
      .expect(409);
    expect(rQueued.body.message).toBe("review_not_completed");

    const rFailed = await api()
      .post(`/projects/proj-checks/tasks/1/reviews/${failedId}/publish`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintA"))
      .expect(409);
    expect(rFailed.body.message).toBe("review_not_completed");

    const rStale = await api()
      .post(`/projects/proj-checks/tasks/1/reviews/${staleId}/publish`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintA"))
      .expect(409);
    expect(rStale.body.message).toBe("review_stale");

    expect(fakeCalls).toHaveLength(0);
  });

  it("returns 502 on GitHub 403 / 429, saves nothing, and writes audit github.check_run_publish_failed", async () => {
    const reviewId = await insertReview({ verdict: "PASS" });

    // 403 forbidden
    checkRunHandler = () =>
      new Response(JSON.stringify({ message: "Resource not accessible by integration" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    const res403 = await api()
      .post(`/projects/proj-checks/tasks/1/reviews/${reviewId}/publish`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintA"))
      .expect(502);
    expect(res403.body.message).toBe("forbidden");

    // 429 rate_limited
    checkRunHandler = () =>
      new Response(JSON.stringify({ message: "Too many requests" }), {
        status: 429,
        headers: {
          "content-type": "application/json",
          "retry-after": "60",
        },
      });
    const res429 = await api()
      .post(`/projects/proj-checks/tasks/1/reviews/${reviewId}/publish`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintA"))
      .expect(502);
    expect(res429.body.message).toBe("rate_limited");

    // DB untouched
    const row = await pool.query<{ check_run_id: string | null }>(
      "SELECT check_run_id::text FROM pr_reviews WHERE id = $1",
      [reviewId],
    );
    expect(row.rows[0]?.check_run_id).toBeNull();

    // Audit written
    const failAudit = await pool.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM audit_events WHERE action = 'github.check_run_publish_failed' ORDER BY id DESC LIMIT 1",
    );
    expect(failAudit.rows[0]?.metadata).toEqual({
      taskId: task1Id,
      taskNumber: 1,
      repoId: REPO_MAIN_ID,
      prNumber: 10,
      headSha: SHA_1,
      errorKind: "rate_limited",
    });
  });
});

describe("AC-5 Concurrency protection (FOR UPDATE)", () => {
  it("2 concurrent publish requests produce exactly 1 GitHub check-run creation call", async () => {
    const reviewId = await insertReview({ verdict: "PASS" });
    fakeCalls = [];
    let createCheckRunCalls = 0;

    checkRunHandler = async () => {
      createCheckRunCalls++;
      await new Promise((r) => setTimeout(r, 80));
      const id = ++nextCheckRunId;
      return new Response(
        JSON.stringify({
          id,
          name: "claude-review",
          status: "completed",
          html_url: `https://github.com/example-org/repo-checks/runs/${id}`,
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    };

    const [r1, r2] = await Promise.all([
      api()
        .post(`/projects/proj-checks/tasks/1/reviews/${reviewId}/publish`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintA")),
      api()
        .post(`/projects/proj-checks/tasks/1/reviews/${reviewId}/publish`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA")),
    ]);

    expect([r1.status, r2.status].sort()).toEqual([200, 201]);
    expect(createCheckRunCalls).toBe(1);
    expect(r1.body.checkRunId).toBe(r2.body.checkRunId);
    expect(r1.body.checkRunUrl).toBe(r2.body.checkRunUrl);
  });
});

describe("AC-6 Anti-spoofing (source app pinning on claude-review checks)", () => {
  async function deliverCheckRunWebhook(opts: {
    checkRunId: number;
    appId: number;
    appSlug: string;
    conclusion: "success" | "failure";
    headSha: string;
  }) {
    const payload = JSON.stringify({
      action: "completed",
      repository: { id: REPO_MAIN_ID, full_name: "example-org/repo-checks" },
      installation: { id: INSTALLATION_ID },
      check_run: {
        id: opts.checkRunId,
        head_sha: opts.headSha,
        name: "claude-review",
        status: "completed",
        conclusion: opts.conclusion,
        completed_at: new Date().toISOString(),
        app: { id: opts.appId, slug: opts.appSlug },
      },
    });
    await api()
      .post("/webhooks/github")
      .set("X-GitHub-Event", "check_run")
      .set("X-GitHub-Delivery", randomUUID())
      .set("X-GitHub-Hook-Installation-Target-Type", "integration")
      .set("X-GitHub-Hook-Installation-Target-ID", String(APP_ID))
      .set("X-Hub-Signature-256", signWebhookBody(payload))
      .set("Content-Type", "application/json")
      .send(payload)
      .expect(202);

    const sync = new GithubSyncService(pool);
    await sync.processBatch(10);
  }

  it("marks spoofed claude-review (different app.id) as untrusted and never passes; accepts matching app.id = 6002521", async () => {
    // 1. Spoofed check_run webhook with conclusion=success from another App
    await deliverCheckRunWebhook({
      checkRunId: 880001,
      appId: OTHER_APP_ID,
      appSlug: "other-bot-app",
      conclusion: "success",
      headSha: SHA_1,
    });

    const ghSpoofedRes = await api().get("/projects/proj-checks/github").set("Cookie", as("viewerA")).expect(200);
    const ghSpoofed = ProjectGithubResponseSchema.parse(ghSpoofedRes.body);
    const pr10Spoofed = ghSpoofed.pulls.find((p) => p.number === 10)!;
    expect(pr10Spoofed.checks).toHaveLength(1);
    expect(pr10Spoofed.checks[0]?.name).toBe("claude-review");
    expect(pr10Spoofed.checks[0]?.appId).toBe(OTHER_APP_ID);
    expect(pr10Spoofed.checks[0]?.trusted).toBe(false);
    expect(pr10Spoofed.summary).toBe("none");

    const taskPrSpoofedRes = await api()
      .get("/projects/proj-checks/tasks/1/pull-requests")
      .set("Cookie", as("viewerA"))
      .expect(200);
    const taskPrSpoofed = TaskPullRequestsResponseSchema.parse(taskPrSpoofedRes.body);
    expect(taskPrSpoofed.items[0]?.checks?.[0]?.trusted).toBe(false);

    // 2. Same check_run payload on PR 11 with trusted app.id = 6002521
    await deliverCheckRunWebhook({
      checkRunId: 880002,
      appId: APP_ID,
      appSlug: "conixaicenter",
      conclusion: "success",
      headSha: SHA_2,
    });

    const ghTrustedRes = await api().get("/projects/proj-checks/github").set("Cookie", as("viewerA")).expect(200);
    const ghTrusted = ProjectGithubResponseSchema.parse(ghTrustedRes.body);
    const pr11Trusted = ghTrusted.pulls.find((p) => p.number === 11)!;
    expect(pr11Trusted.checks).toHaveLength(1);
    expect(pr11Trusted.checks[0]?.name).toBe("claude-review");
    expect(pr11Trusted.checks[0]?.appId).toBe(APP_ID);
    expect(pr11Trusted.checks[0]?.trusted).toBe(true);
    expect(pr11Trusted.summary).toBe("success");

    const taskPrTrustedRes = await api()
      .get("/projects/proj-checks/tasks/2/pull-requests")
      .set("Cookie", as("viewerA"))
      .expect(200);
    const taskPrTrusted = TaskPullRequestsResponseSchema.parse(taskPrTrustedRes.body);
    expect(taskPrTrusted.items[0]?.checks?.[0]?.trusted).toBe(true);

    // 3. When GITHUB_TRUSTED_REVIEW_APP_ID is unset (null), even app.id = 6002521 is fail-closed untrusted
    const failClosedRes = await disabledApi()
      .get("/projects/proj-checks/github")
      .set("Cookie", as("viewerA"))
      .expect(200);
    const failClosed = ProjectGithubResponseSchema.parse(failClosedRes.body);
    const pr11FailClosed = failClosed.pulls.find((p) => p.number === 11)!;
    expect(pr11FailClosed.checks[0]?.trusted).toBe(false);
    expect(pr11FailClosed.summary).toBe("none");
  });
});
