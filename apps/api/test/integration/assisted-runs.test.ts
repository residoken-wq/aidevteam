import type { INestApplication } from "@nestjs/common";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import type { MockRunner } from "../../src/runs/mock-runner";
import { RunQueue } from "../../src/runs/run-queue.service";
import { testConfig } from "../helpers";

const ORIGIN = "https://cc.example.com";
const FAKE_KEY_PREFIX = ["sk", "test", "FAKE"].join("-");
const FAKE_KEY = ["sk", "test", "FAKE12345678901234567890"].join("-");

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

const unusedMockRunner: MockRunner = {
  run: async () => {
    throw new Error("mock runner must not be called for assisted runs");
  },
};

describe("assisted runs (MO-16C)", () => {
  let app: INestApplication;
  let pool: Pool;
  const tokens: Record<string, string> = {};
  const projectSlug = "assisted-proj";
  let taskNumber: number;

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
  const write = (method: "post" | "patch", pathStr: string, who: string) =>
    api()[method](pathStr).set("Origin", ORIGIN).set("Cookie", as(who));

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

    for (const id of [900000003, 900000004]) {
      await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING", [
        id,
      ]);
      await pool.query("INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
        id,
        `test-user-${id}`,
      ]);
    }
    await grantRole(pool, 900000002, "org-test-a", "viewer");
    await grantRole(pool, 900000003, "org-test-a", "maintainer");
    await grantRole(pool, 900000004, "org-test-b", "maintainer");

    tokens.viewer = await sessionFor(900000002);
    tokens.maintA = await sessionFor(900000003);
    tokens.maintB = await sessionFor(900000004);

    app = await createApp({
      config: testConfig(),
      pool,
      githubClient: noGithub,
      mockRunner: unusedMockRunner,
    });
    await app.init();

    const orgARes = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'");
    const orgId = orgARes.rows[0]!.id;

    await write("post", "/projects", "maintA")
      .send({ slug: projectSlug, name: "Assisted Project" })
      .expect(201);
    const projectId = (
      await pool.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 AND slug = $2", [orgId, projectSlug])
    ).rows[0]!.id;

    await pool.query(
      `INSERT INTO github_repositories (id, full_name, private, archived, default_branch)
       VALUES (900000501, 'example-org/assisted-repo', true, false, 'main')
       ON CONFLICT (id) DO NOTHING`,
    );
    await pool.query(
      `INSERT INTO project_repositories (org_id, project_id, repo_id)
       VALUES ($1, $2, 900000501)`,
      [orgId, projectId],
    );

    const taskRes = await write("post", `/projects/${projectSlug}/tasks`, "maintA")
      .send({
        title: `Secret ${FAKE_KEY} task`,
        description: "Email test@example.com should be redacted",
      })
      .expect(201);
    taskNumber = (taskRes.body as { number: number }).number;

    await write("post", `/projects/${projectSlug}/tasks/${taskNumber}/transitions`, "maintA")
      .send({ expectedFrom: "BACKLOG", to: "TODO" })
      .expect(200);
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  it("enforces RBAC, redacts brief, rejects wrong/malformed PRs, links valid PR, and writes no provider_usage", async () => {
    // Viewer cannot create assisted run
    await write("post", `/projects/${projectSlug}/tasks/${taskNumber}/assisted-runs`, "viewer")
      .send({ tool: "claude_code" })
      .expect(403);

    // Maintainer creates assisted run
    const createRes = await write("post", `/projects/${projectSlug}/tasks/${taskNumber}/assisted-runs`, "maintA")
      .send({ tool: "claude_code" })
      .expect(201);
    const runId = (createRes.body as { id: string }).id;
    expect((createRes.body as { executionMode: string }).executionMode).toBe("assisted");
    expect((createRes.body as { status: string }).status).toBe("RUNNING");

    // Org B cannot read Org A's brief
    await api()
      .get(`/runs/${runId}/assisted-brief`)
      .set("Cookie", as("maintB"))
      .expect(404);

    // Org A reads redacted brief
    const briefRes = await api()
      .get(`/runs/${runId}/assisted-brief`)
      .set("Cookie", as("maintA"))
      .expect(200);
    const brief = briefRes.body as { briefText: string; title: string; description: string };
    expect(brief.title).not.toContain(FAKE_KEY_PREFIX);
    expect(brief.description).not.toContain("test@example.com");
    expect(brief.briefText).not.toContain(FAKE_KEY_PREFIX);
    expect(brief.briefText).not.toContain("test@example.com");
    expect(brief.briefText).toContain("O-06");
    expect(brief.briefText).toContain("O-10");

    // Viewer cannot link PR
    await write("post", `/runs/${runId}/assisted-pr`, "viewer")
      .send({ prUrl: "https://github.com/example-org/assisted-repo/pull/42" })
      .expect(403);

    // Malformed URL rejected
    await write("post", `/runs/${runId}/assisted-pr`, "maintA")
      .send({ prUrl: "not-a-url" })
      .expect(422);

    // PR from another repo rejected
    await write("post", `/runs/${runId}/assisted-pr`, "maintA")
      .send({ prUrl: "https://github.com/other-org/other-repo/pull/42" })
      .expect(422);

    // Valid PR linked -> SUCCEEDED and task -> IN_REVIEW
    const linkRes = await write("post", `/runs/${runId}/assisted-pr`, "maintA")
      .send({ prUrl: "https://github.com/example-org/assisted-repo/pull/42" })
      .expect(200);
    expect((linkRes.body as { status: string }).status).toBe("SUCCEEDED");
    expect((linkRes.body as { assistedPrUrl: string }).assistedPrUrl).toBe(
      "https://github.com/example-org/assisted-repo/pull/42",
    );

    const taskAfter = await api()
      .get(`/projects/${projectSlug}/tasks/${taskNumber}`)
      .set("Cookie", as("maintA"))
      .expect(200);
    expect((taskAfter.body as { status: string }).status).toBe("IN_REVIEW");

    // No provider_usage rows for assisted run
    const usageRes = await pool.query("SELECT 1 FROM provider_usage WHERE run_id = $1", [runId]);
    expect(usageRes.rowCount).toBe(0);
  });

  it("keeps an open assisted run RUNNING across an API restart, while unleased worker runs are still recovered", async () => {
    const createTodoTask = async (title: string): Promise<number> => {
      const res = await write("post", `/projects/${projectSlug}/tasks`, "maintA").send({ title }).expect(201);
      const number = (res.body as { number: number }).number;
      await write("post", `/projects/${projectSlug}/tasks/${number}/transitions`, "maintA")
        .send({ expectedFrom: "BACKLOG", to: "TODO" })
        .expect(200);
      return number;
    };

    const assistedTask = await createTodoTask("Assisted restart task");
    const createRes = await write("post", `/projects/${projectSlug}/tasks/${assistedTask}/assisted-runs`, "maintA")
      .send({ tool: "codex" })
      .expect(201);
    const assistedRunId = (createRes.body as { id: string }).id;

    // Control: an unleased worker run must still be recovered to INTERRUPTED.
    // The worker is disabled so that the recovery does not schedule a retry.
    const workerTask = await createTodoTask("Worker restart task");
    const workerRes = await pool.query<{ id: string }>(
      `INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled)
       SELECT id, 'restart-worker', 'Restart Worker', 'mock', '/tmp/fake-restart-worker', false FROM orgs WHERE slug = 'org-test-a'
       RETURNING id`,
    );
    const workerRunRes = await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt)
       SELECT t.org_id, t.id, $1, 'QUEUED', 1
         FROM tasks t JOIN projects p ON p.id = t.project_id
        WHERE p.slug = $2 AND t.number = $3
       RETURNING id`,
      [workerRes.rows[0]!.id, projectSlug, workerTask],
    );
    const workerRunId = workerRunRes.rows[0]!.id;
    await pool.query("UPDATE agent_runs SET status = 'RUNNING', started_at = now() WHERE id = $1", [workerRunId]);

    // Same call as RunWorker.onApplicationBootstrap.
    await app.get(RunQueue).recoverUnleasedRuns();

    const rows = await pool.query<{ id: string; status: string }>(
      "SELECT id, status FROM agent_runs WHERE id = ANY($1::uuid[])",
      [[assistedRunId, workerRunId]],
    );
    const statusOf = (id: string) => rows.rows.find((r) => r.id === id)?.status;
    expect(statusOf(assistedRunId)).toBe("RUNNING");
    expect(statusOf(workerRunId)).toBe("INTERRUPTED");

    // The human can still link the PR after the restart.
    const linkRes = await write("post", `/runs/${assistedRunId}/assisted-pr`, "maintA")
      .send({ prUrl: "https://github.com/example-org/assisted-repo/pull/43" })
      .expect(200);
    expect((linkRes.body as { status: string }).status).toBe("SUCCEEDED");
  });
});
