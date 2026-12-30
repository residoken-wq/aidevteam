import type { INestApplication } from "@nestjs/common";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import type { MockRunner } from "../../src/runs/mock-runner";
import { testConfig } from "../helpers";

/**
 * P10-02G: isolation and abuse regression for assisted runs (0.16.0 / #473):
 * - POST /projects/:projectSlug/tasks/:number/assisted-runs
 * - GET  /runs/:id/assisted-brief
 * - POST /runs/:id/assisted-pr
 * - POST /runs/:id/cancel
 */

const ORIGIN = "https://cc.example.com";
const FAKE_SK_TOKEN = ["sk", "test", "ABUSE9988776655443322"].join("-");
const FAKE_GH_TOKEN = ["gh", "p_"].join("") + "AbcDef1234567890GhIjKlMnOpQr";
const FAKE_EMAIL = ["test.user.01", "@", "example.com"].join("");
const FAKE_PHONE = "0912345678";
const FAKE_CCCD = "079123456789";
const FAKE_URL_PW = ["pw", "AbuseSecret99"].join("_");
const FAKE_USERINFO_URL = `https://${["alice", FAKE_URL_PW].join(":")}@github.com/example-org/ab-assist-a1-repo/pull/1`;

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("unused in tests");
  },
};

const unusedMockRunner: MockRunner = {
  run: async () => {
    throw new Error("mock runner must not be called for assisted runs");
  },
};

function testDbPool(): Pool {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  return createPool(url, { max: 20 });
}

async function sessionFor(pool: Pool, githubUserId: number, activeOrgId?: string | null): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id)
     SELECT id, $2, now() + interval '1 hour', $3 FROM users WHERE github_user_id = $1`,
    [githubUserId, createHash("sha256").update(token).digest(), activeOrgId ?? null],
  );
  return token;
}

describe("P10-02G abuse: assisted runs endpoints", { timeout: 60_000 }, () => {
  let pool: Pool;
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const userIds: Record<string, string> = {};

  let orgAId = "";
  let orgBId = "";
  let projA1Id = "";
  let projA2Id = "";
  let projANoRepoId = "";
  let projAArchivedId = "";
  let projB1Id = "";

  const slugA1 = "ab-assist-a1";
  const slugA2 = "ab-assist-a2";
  const slugANoRepo = "ab-assist-norepo";
  const slugAArchived = "ab-assist-archived";
  const slugB1 = "ab-assist-b1";

  const repoA1 = "example-org/ab-assist-a1-repo";
  const repoA2 = "example-org/ab-assist-a2-repo";
  const repoB1 = "example-org/ab-assist-b1-repo";

  const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
  const api = () => request(app.getHttpServer());
  const post = (pathStr: string, who: string) =>
    api().post(pathStr).set("Origin", ORIGIN).set("Cookie", as(who));

  async function createTodoTask(
    orgId: string,
    projectId: string,
    title: string,
    description: string | null = null,
    status: "BACKLOG" | "TODO" | "IN_PROGRESS" | "IN_REVIEW" | "DONE" = "TODO",
  ): Promise<{ id: string; number: number }> {
    const numRes = await pool.query<{ next_num: number }>(
      "SELECT COALESCE(MAX(number), 0) + 1 AS next_num FROM tasks WHERE project_id = $1",
      [projectId],
    );
    const num = numRes.rows[0]!.next_num;
    const res = await pool.query<{ id: string; number: number }>(
      `INSERT INTO tasks (org_id, project_id, number, title, description, status)
       VALUES ($1, $2, $3, $4, $5, 'BACKLOG')
       RETURNING id, number`,
      [orgId, projectId, num, title, description],
    );
    if (status !== "BACKLOG") {
      await pool.query("UPDATE tasks SET status = $2 WHERE id = $1", [res.rows[0]!.id, status]);
    }
    return res.rows[0]!;
  }

  async function createAssistedRunAs(who: string, slug: string, taskNumber: number): Promise<string> {
    const res = await post(`/projects/${slug}/tasks/${taskNumber}/assisted-runs`, who)
      .send({ tool: "claude_code" })
      .expect(201);
    return (res.body as { id: string }).id;
  }

  async function getRunRow(runId: string) {
    const r = await pool.query<{
      id: string;
      org_id: string;
      status: string;
      execution_mode: string;
      assisted_tool: string | null;
      assisted_pr_url: string | null;
    }>(
      "SELECT id, org_id, status, execution_mode, assisted_tool, assisted_pr_url FROM agent_runs WHERE id = $1",
      [runId],
    );
    return r.rows[0]!;
  }

  beforeAll(async () => {
    pool = testDbPool();
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });

    orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;

    const users: Array<{
      key: string;
      ghId: number;
      orgSlug?: string;
      role?: "org_admin" | "maintainer" | "viewer" | "project_member";
      activeOrgId?: string;
    }> = [
      { key: "admin_a", ghId: 900000201, orgSlug: "org-test-a", role: "org_admin", activeOrgId: orgAId },
      { key: "maint_a", ghId: 900000202, orgSlug: "org-test-a", role: "maintainer", activeOrgId: orgAId },
      { key: "viewer_a", ghId: 900000203, orgSlug: "org-test-a", role: "viewer", activeOrgId: orgAId },
      { key: "pm_write_a", ghId: 900000204, orgSlug: "org-test-a", role: "project_member", activeOrgId: orgAId },
      { key: "pm_read_a", ghId: 900000205, orgSlug: "org-test-a", role: "project_member", activeOrgId: orgAId },
      { key: "pm_unassigned_a", ghId: 900000206, orgSlug: "org-test-a", role: "project_member", activeOrgId: orgAId },
      { key: "no_role_a", ghId: 900000207, activeOrgId: orgAId },
      { key: "admin_b", ghId: 900000208, orgSlug: "org-test-b", role: "org_admin", activeOrgId: orgBId },
      { key: "pm_b", ghId: 900000209, orgSlug: "org-test-b", role: "project_member", activeOrgId: orgBId },
    ];

    for (const u of users) {
      await pool.query(
        "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake-abuse-assisted') ON CONFLICT DO NOTHING",
        [u.ghId],
      );
      const uRes = await pool.query<{ id: string }>(
        `INSERT INTO users (github_user_id, github_login)
         VALUES ($1, $2)
         ON CONFLICT (github_user_id) DO UPDATE SET github_login = EXCLUDED.github_login
         RETURNING id`,
        [u.ghId, `test-user-${u.ghId}`],
      );
      userIds[u.key] = uRes.rows[0]!.id;
      if (u.orgSlug && u.role) {
        await grantRole(pool, u.ghId, u.orgSlug, u.role);
      }
      tokens[u.key] = await sessionFor(pool, u.ghId, u.activeOrgId ?? null);
    }

    const mkProject = async (orgId: string, slug: string, name: string, archived = false) => {
      const r = await pool.query<{ id: string }>(
        `INSERT INTO projects (org_id, slug, name, archived_at)
         VALUES ($1, $2, $3, CASE WHEN $4 THEN now() ELSE NULL END)
         RETURNING id`,
        [orgId, slug, name, archived],
      );
      return r.rows[0]!.id;
    };

    projA1Id = await mkProject(orgAId, slugA1, "Abuse Assisted A1");
    projA2Id = await mkProject(orgAId, slugA2, "Abuse Assisted A2");
    projANoRepoId = await mkProject(orgAId, slugANoRepo, "Abuse Assisted NoRepo");
    projAArchivedId = await mkProject(orgAId, slugAArchived, "Abuse Assisted Archived", true);
    projB1Id = await mkProject(orgBId, slugB1, "Abuse Assisted B1");

    // Assign project_member scopes
    await pool.query(
      `INSERT INTO project_assignments (org_id, project_id, user_id, access) VALUES
       ($1, $2, $3, 'write'),
       ($1, $2, $4, 'read'),
       ($1, $5, $6, 'write'),
       ($7, $8, $9, 'write')`,
      [
        orgAId,
        projA1Id,
        userIds.pm_write_a,
        userIds.pm_read_a,
        projA2Id,
        userIds.pm_unassigned_a,
        orgBId,
        projB1Id,
        userIds.pm_b,
      ],
    );

    // Link repositories to distinct projects/orgs
    await pool.query(
      `INSERT INTO github_repositories (id, full_name, private, archived, default_branch) VALUES
       (900000801, $1, true, false, 'main'),
       (900000802, $2, true, false, 'main'),
       (900000803, $3, true, false, 'main')
       ON CONFLICT (id) DO NOTHING`,
      [repoA1, repoA2, repoB1],
    );
    await pool.query(
      `INSERT INTO project_repositories (org_id, project_id, repo_id) VALUES
       ($1, $2, 900000801),
       ($1, $3, 900000802),
       ($4, $5, 900000803)`,
      [orgAId, projA1Id, projA2Id, orgBId, projB1Id],
    );

    app = await createApp({
      config: testConfig(),
      pool,
      githubClient: noGithub,
      mockRunner: unusedMockRunner,
    });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  it("RBAC matrix: every role x create, brief, link PR, cancel (+ unauthenticated & CSRF Origin checks)", async () => {
    const taskForDenied = await createTodoTask(orgAId, projA1Id, "RBAC matrix task");

    // 1. Unauthenticated -> 401 Unauthorized on all 4 endpoints
    const unauthCreate = await api()
      .post(`/projects/${slugA1}/tasks/${taskForDenied.number}/assisted-runs`)
      .set("Origin", ORIGIN)
      .send({ tool: "claude_code" });
    expect(unauthCreate.status).toBe(401);
    expect(unauthCreate.body.message).toBe("Unauthorized");

    const seedRunId = await createAssistedRunAs("admin_a", slugA1, taskForDenied.number);

    for (const [label, req] of [
      ["brief", api().get(`/runs/${seedRunId}/assisted-brief`)],
      ["linkPr", api().post(`/runs/${seedRunId}/assisted-pr`).set("Origin", ORIGIN).send({ prUrl: `https://github.com/${repoA1}/pull/1` })],
      ["cancel", api().post(`/runs/${seedRunId}/cancel`).set("Origin", ORIGIN).send({})],
    ] as const) {
      const res = await req;
      expect(res.status, `unauth ${label}`).toBe(401);
      expect(res.body.message, `unauth ${label}`).toBe("Unauthorized");
    }

    // 2. CSRF: missing or evil Origin on POST -> 403 Forbidden
    for (const originHeader of [undefined, "https://evil.example.com"]) {
      for (const [label, req] of [
        ["create", api().post(`/projects/${slugA1}/tasks/${taskForDenied.number}/assisted-runs`).set("Cookie", as("admin_a")).send({ tool: "claude_code" })],
        ["linkPr", api().post(`/runs/${seedRunId}/assisted-pr`).set("Cookie", as("admin_a")).send({ prUrl: `https://github.com/${repoA1}/pull/2` })],
        ["cancel", api().post(`/runs/${seedRunId}/cancel`).set("Cookie", as("admin_a")).send({})],
      ] as const) {
        const r = originHeader ? await req.set("Origin", originHeader) : await req;
        expect(r.status, `csrf ${label} origin=${String(originHeader)}`).toBe(403);
        expect(r.body.message, `csrf ${label}`).toBe("Forbidden");
      }
    }

    // 3. Denied roles on create: viewer_a (403), pm_read_a (403), pm_unassigned_a (404), no_role_a (403 no_role), admin_b (404), pm_b (404)
    const deniedTask = await createTodoTask(orgAId, projA1Id, "Denied create task");
    const createDeniedCases: Array<[string, number, string]> = [
      ["viewer_a", 403, "Forbidden"],
      ["pm_read_a", 403, "Forbidden"],
      ["pm_unassigned_a", 404, "Not Found"],
      ["no_role_a", 403, "no_role"],
      ["admin_b", 404, "Not Found"],
      ["pm_b", 404, "Not Found"],
    ];
    for (const [who, expectedStatus, expectedMsg] of createDeniedCases) {
      const res = await post(`/projects/${slugA1}/tasks/${deniedTask.number}/assisted-runs`, who)
        .send({ tool: "claude_code" });
      expect(res.status, `create by ${who}`).toBe(expectedStatus);
      expect(res.body.message, `create by ${who}`).toBe(expectedMsg);
    }
    const runsOnDeniedTask = await pool.query("SELECT 1 FROM agent_runs WHERE task_id = $1", [deniedTask.id]);
    expect(runsOnDeniedTask.rowCount).toBe(0);

    // 4. Denied roles on linkPr and cancel on an active run (seedRunId stays RUNNING)
    const runWriteDeniedCases: Array<[string, number, string, string]> = [
      ["viewer_a", 403, "Forbidden", "Forbidden"],
      ["pm_read_a", 403, "Forbidden", "Forbidden"],
      ["pm_unassigned_a", 404, "Not Found", "Not Found"],
      ["no_role_a", 403, "no_role", "no_role"],
      ["admin_b", 404, "run_not_found", "run_not_found"],
      ["pm_b", 404, "run_not_found", "run_not_found"],
    ];
    for (const [who, expectedStatus, linkMsg, cancelMsg] of runWriteDeniedCases) {
      const linkRes = await post(`/runs/${seedRunId}/assisted-pr`, who)
        .send({ prUrl: `https://github.com/${repoA1}/pull/3` });
      expect(linkRes.status, `linkPr by ${who}`).toBe(expectedStatus);
      expect(linkRes.body.message, `linkPr by ${who}`).toBe(linkMsg);

      const cancelRes = await post(`/runs/${seedRunId}/cancel`, who).send({});
      expect(cancelRes.status, `cancel by ${who}`).toBe(expectedStatus);
      expect(cancelRes.body.message, `cancel by ${who}`).toBe(cancelMsg);
    }
    expect((await getRunRow(seedRunId)).status).toBe("RUNNING");

    // 5. Brief access: admin_a, maint_a, viewer_a, pm_write_a, pm_read_a -> 200; others -> 403/404
    for (const who of ["admin_a", "maint_a", "viewer_a", "pm_write_a", "pm_read_a"]) {
      const res = await api().get(`/runs/${seedRunId}/assisted-brief`).set("Cookie", as(who));
      expect(res.status, `brief by ${who}`).toBe(200);
      expect(res.body.runId).toBe(seedRunId);
    }
    for (const [who, expectedStatus, expectedMsg] of [
      ["pm_unassigned_a", 404, "Not Found"],
      ["no_role_a", 403, "no_role"],
      ["admin_b", 404, "run_not_found"],
      ["pm_b", 404, "run_not_found"],
    ] as const) {
      const res = await api().get(`/runs/${seedRunId}/assisted-brief`).set("Cookie", as(who));
      expect(res.status, `brief by ${who}`).toBe(expectedStatus);
      expect(res.body.message, `brief by ${who}`).toBe(expectedMsg);
    }

    // 6. Allowed write roles: maint_a, pm_write_a, admin_a can create, link PR, and cancel
    // maint_a creates & links PR
    const tMaint = await createTodoTask(orgAId, projA1Id, "Maintainer assisted task");
    const rMaint = await createAssistedRunAs("maint_a", slugA1, tMaint.number);
    const linkMaint = await post(`/runs/${rMaint}/assisted-pr`, "maint_a")
      .send({ prUrl: `https://github.com/${repoA1}/pull/10` });
    expect(linkMaint.status).toBe(200);
    expect(linkMaint.body.status).toBe("SUCCEEDED");

    // pm_write_a creates & links PR
    const tPm = await createTodoTask(orgAId, projA1Id, "PM write assisted task");
    const rPm = await createAssistedRunAs("pm_write_a", slugA1, tPm.number);
    const linkPm = await post(`/runs/${rPm}/assisted-pr`, "pm_write_a")
      .send({ prUrl: `https://github.com/${repoA1}/pull/11` });
    expect(linkPm.status).toBe(200);
    expect(linkPm.body.status).toBe("SUCCEEDED");

    // pm_write_a creates & cancels
    const tCancelPm = await createTodoTask(orgAId, projA1Id, "PM cancel task");
    const rCancelPm = await createAssistedRunAs("pm_write_a", slugA1, tCancelPm.number);
    const cancelPm = await post(`/runs/${rCancelPm}/cancel`, "pm_write_a").send({});
    expect(cancelPm.status).toBe(200);
    expect(cancelPm.body.status).toBe("CANCELLED");

    // maint_a cancels seedRunId
    const cancelMaint = await post(`/runs/${seedRunId}/cancel`, "maint_a").send({});
    expect(cancelMaint.status).toBe(200);
    expect(cancelMaint.body.status).toBe("CANCELLED");

    // admin_a creates & cancels
    const tAdminCancel = await createTodoTask(orgAId, projA1Id, "Admin cancel task");
    const rAdminCancel = await createAssistedRunAs("admin_a", slugA1, tAdminCancel.number);
    const cancelAdmin = await post(`/runs/${rAdminCancel}/cancel`, "admin_a").send({});
    expect(cancelAdmin.status).toBe(200);
    expect(cancelAdmin.body.status).toBe("CANCELLED");
  });

  it("cross-org, cross-project, invalid IDs, archived project, and non-assisted runs are rejected cleanly", async () => {
    const taskA1 = await createTodoTask(orgAId, projA1Id, "Iso task A1");
    const taskA2 = await createTodoTask(orgAId, projA2Id, "Iso task A2");
    const taskB1 = await createTodoTask(orgBId, projB1Id, "Iso task B1");

    const runA1 = await createAssistedRunAs("admin_a", slugA1, taskA1.number);
    const runB1 = await createAssistedRunAs("admin_b", slugB1, taskB1.number);

    // Cross-org: Org A admin accessing Org B project or run -> 404
    const crossCreate = await post(`/projects/${slugB1}/tasks/${taskB1.number}/assisted-runs`, "admin_a")
      .send({ tool: "agy" });
    expect(crossCreate.status).toBe(404);
    expect(crossCreate.body.message).toBe("Not Found");

    for (const [label, req] of [
      ["brief", api().get(`/runs/${runB1}/assisted-brief`).set("Cookie", as("admin_a"))],
      ["linkPr", post(`/runs/${runB1}/assisted-pr`, "admin_a").send({ prUrl: `https://github.com/${repoB1}/pull/1` })],
      ["cancel", post(`/runs/${runB1}/cancel`, "admin_a").send({})],
    ] as const) {
      const r = await req;
      expect(r.status, `cross-org ${label}`).toBe(404);
      expect(r.body.message, `cross-org ${label}`).toBe("run_not_found");
    }
    expect((await getRunRow(runB1)).status).toBe("RUNNING");

    // Cross-project: task number from projA2 doesn't exist under projA1
    const unusedNum = taskA2.number + 500;
    const crossTask = await post(`/projects/${slugA1}/tasks/${unusedNum}/assisted-runs`, "admin_a")
      .send({ tool: "codex" });
    expect(crossTask.status).toBe(404);
    expect(crossTask.body.message).toBe("task_not_found");

    // Invalid task numbers & non-UUID run IDs -> 404
    for (const badNum of ["0", "-1", "abc", "9999999999"]) {
      const r = await post(`/projects/${slugA1}/tasks/${badNum}/assisted-runs`, "admin_a")
        .send({ tool: "codex" });
      expect(r.status, `bad task num ${badNum}`).toBe(404);
      expect(r.body.message).toBe("task_not_found");
    }
    for (const badId of ["not-a-uuid", "00000000-0000-0000-0000-000000000000"]) {
      const b = await api().get(`/runs/${badId}/assisted-brief`).set("Cookie", as("admin_a"));
      expect(b.status).toBe(404);
      expect(b.body.message).toBe("run_not_found");

      const l = await post(`/runs/${badId}/assisted-pr`, "admin_a").send({ prUrl: `https://github.com/${repoA1}/pull/1` });
      expect(l.status).toBe(404);
      expect(l.body.message).toBe("run_not_found");

      const c = await post(`/runs/${badId}/cancel`, "admin_a").send({});
      expect(c.status).toBe(404);
      expect(c.body.message).toBe("run_not_found");
    }

    // Archived project -> 404 project_not_found, no run created
    const taskArch = await createTodoTask(orgAId, projAArchivedId, "Archived project task");
    const archRes = await post(`/projects/${slugAArchived}/tasks/${taskArch.number}/assisted-runs`, "admin_a")
      .send({ tool: "claude_code" });
    expect(archRes.status).toBe(404);
    expect(archRes.body.message).toBe("project_not_found");
    expect((await pool.query("SELECT 1 FROM agent_runs WHERE task_id = $1", [taskArch.id])).rowCount).toBe(0);

    // Worker run ID rejected on assisted-brief & assisted-pr with 409 run_not_assisted
    const workerRes = await pool.query<{ id: string }>(
      `INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled)
       VALUES ($1, 'ab-mock-worker', 'Abuse Mock Worker', 'mock', '/tmp/fake-ab-worker', false)
       RETURNING id`,
      [orgAId],
    );
    const taskW = await createTodoTask(orgAId, projA1Id, "Worker task");
    const workerRunId = (
      await pool.query<{ id: string }>(
        `INSERT INTO agent_runs (org_id, task_id, worker_id, execution_mode, status, attempt)
         VALUES ($1, $2, $3, 'worker', 'QUEUED', 1)
         RETURNING id`,
        [orgAId, taskW.id, workerRes.rows[0]!.id],
      )
    ).rows[0]!.id;
    await pool.query("UPDATE agent_runs SET status = 'RUNNING', started_at = now() WHERE id = $1", [workerRunId]);

    const wBrief = await api().get(`/runs/${workerRunId}/assisted-brief`).set("Cookie", as("admin_a"));
    expect(wBrief.status).toBe(409);
    expect(wBrief.body.message).toBe("run_not_assisted");

    const wLink = await post(`/runs/${workerRunId}/assisted-pr`, "admin_a")
      .send({ prUrl: `https://github.com/${repoA1}/pull/99` });
    expect(wLink.status).toBe(409);
    expect(wLink.body.message).toBe("run_not_assisted");

    // Clean up open runs
    await post(`/runs/${runA1}/cancel`, "admin_a").send({}).expect(200);
    await post(`/runs/${runB1}/cancel`, "admin_b").send({}).expect(200);
  });

  it("body org_id / project_id / extra fields / prototype pollution / non-JSON are rejected and never honoured", async () => {
    const task = await createTodoTask(orgAId, projA1Id, "Body tamper task");

    for (const badBody of [
      { tool: "claude_code", org_id: orgBId },
      { tool: "claude_code", orgId: orgBId },
      { tool: "claude_code", project_id: projB1Id },
      { tool: "claude_code", projectId: projB1Id },
      { tool: "claude_code", executionMode: "worker" },
      { tool: "invalid_tool" },
      {},
    ]) {
      const r = await post(`/projects/${slugA1}/tasks/${task.number}/assisted-runs`, "admin_a")
        .send(badBody);
      expect(r.status, `create body=${JSON.stringify(badBody)}`).toBe(422);
      expect(r.body.message).toBe("validation_failed");
    }

    const protoCreate = await api()
      .post(`/projects/${slugA1}/tasks/${task.number}/assisted-runs`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .set("Content-Type", "application/json")
      .send('{"tool":"claude_code","__proto__":{"isAdmin":true}}');
    expect(protoCreate.status).toBe(422);
    expect(protoCreate.body.message).toBe("validation_failed");
    expect(({} as Record<string, unknown>).isAdmin).toBeUndefined();

    const nonJsonCreate = await api()
      .post(`/projects/${slugA1}/tasks/${task.number}/assisted-runs`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .set("Content-Type", "text/plain")
      .send('{"tool":"claude_code"}');
    expect(nonJsonCreate.status).toBe(415);
    expect(nonJsonCreate.body.message).toBe("unsupported_media_type");

    // No runs created yet
    expect((await pool.query("SELECT 1 FROM agent_runs WHERE task_id = $1", [task.id])).rowCount).toBe(0);

    // Create valid run, then try body tampering on link PR and cancel
    const runId = await createAssistedRunAs("admin_a", slugA1, task.number);

    for (const badBody of [
      { prUrl: `https://github.com/${repoA1}/pull/5`, org_id: orgBId },
      { prUrl: `https://github.com/${repoA1}/pull/5`, orgId: orgBId },
      { prUrl: `https://github.com/${repoA1}/pull/5`, project_id: projB1Id },
      { prUrl: `https://github.com/${repoA1}/pull/5`, projectId: projB1Id },
      { prUrl: `https://github.com/${repoA1}/pull/5`, status: "SUCCEEDED" },
      {},
    ]) {
      const r = await post(`/runs/${runId}/assisted-pr`, "admin_a").send(badBody);
      expect(r.status, `linkPr body=${JSON.stringify(badBody)}`).toBe(422);
      expect(r.body.message).toBe("validation_failed");
    }

    const nonJsonLink = await api()
      .post(`/runs/${runId}/assisted-pr`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .set("Content-Type", "application/x-www-form-urlencoded")
      .send(`prUrl=${encodeURIComponent(`https://github.com/${repoA1}/pull/5`)}`);
    expect(nonJsonLink.status).toBe(415);
    expect(nonJsonLink.body.message).toBe("unsupported_media_type");

    // Passing org_id / project_id to cancel with Org B's runId still resolves org from session -> 404
    const taskB = await createTodoTask(orgBId, projB1Id, "Body tamper cancel target B");
    const runB = await createAssistedRunAs("admin_b", slugB1, taskB.number);
    const cancelTamper = await post(`/runs/${runB}/cancel`, "admin_a")
      .send({ org_id: orgBId, project_id: projB1Id });
    expect(cancelTamper.status).toBe(404);
    expect(cancelTamper.body.message).toBe("run_not_found");
    expect((await getRunRow(runB)).status).toBe("RUNNING");

    await post(`/runs/${runId}/cancel`, "admin_a").send({}).expect(200);
    await post(`/runs/${runB}/cancel`, "admin_b").send({}).expect(200);
  });

  it("concurrent create on one task allows exactly one 201 and rejects the rest with 409 task_run_active", async () => {
    const task = await createTodoTask(orgAId, projA1Id, "Concurrent create task");

    const results = await Promise.all(
      [1, 2, 3, 4, 5].map(() =>
        post(`/projects/${slugA1}/tasks/${task.number}/assisted-runs`, "maint_a")
          .send({ tool: "agy" }),
      ),
    );

    const winners = results.filter((r) => r.status === 201);
    const losers = results.filter((r) => r.status !== 201);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(4);
    for (const l of losers) {
      expect(l.status).toBe(409);
      expect(l.body.message).toBe("task_run_active");
    }

    const dbRuns = await pool.query<{ id: string; status: string; execution_mode: string; attempt: number }>(
      "SELECT id, status, execution_mode, attempt FROM agent_runs WHERE task_id = $1",
      [task.id],
    );
    expect(dbRuns.rows).toHaveLength(1);
    expect(dbRuns.rows[0]).toMatchObject({
      id: winners[0]!.body.id,
      status: "RUNNING",
      execution_mode: "assisted",
      attempt: 1,
    });

    await post(`/runs/${winners[0]!.body.id}/cancel`, "maint_a").send({}).expect(200);
  });

  it("concurrent PR links and concurrent cancels allow exactly one winner (200) and return 409 for all others", async () => {
    // 1. Concurrent PR links
    const tLink = await createTodoTask(orgAId, projA1Id, "Concurrent PR link task");
    const rLink = await createAssistedRunAs("maint_a", slugA1, tLink.number);

    const linkResults = await Promise.all(
      [101, 102, 103, 104, 105].map((prNum) =>
        post(`/runs/${rLink}/assisted-pr`, "maint_a")
          .send({ prUrl: `https://github.com/${repoA1}/pull/${prNum}` }),
      ),
    );

    const linkWinners = linkResults.filter((r) => r.status === 200);
    const linkLosers = linkResults.filter((r) => r.status !== 200);
    expect(linkWinners).toHaveLength(1);
    expect(linkLosers).toHaveLength(4);
    for (const l of linkLosers) {
      expect(l.status).toBe(409);
      expect(l.body.message).toBe("run_not_linkable");
    }

    const winnerUrl = linkWinners[0]!.body.assistedPrUrl as string;
    expect((await getRunRow(rLink)).status).toBe("SUCCEEDED");
    expect((await getRunRow(rLink)).assisted_pr_url).toBe(winnerUrl);

    const linkedAudit = await pool.query(
      "SELECT 1 FROM audit_events WHERE action = 'run.assisted_pr_linked' AND target_id = $1",
      [rLink],
    );
    expect(linkedAudit.rowCount).toBe(1);

    // 2. Concurrent cancels
    const tCancel = await createTodoTask(orgAId, projA1Id, "Concurrent cancel task");
    const rCancel = await createAssistedRunAs("maint_a", slugA1, tCancel.number);

    const cancelResults = await Promise.all(
      [1, 2, 3, 4, 5].map(() => post(`/runs/${rCancel}/cancel`, "maint_a").send({})),
    );
    const cancelWinners = cancelResults.filter((r) => r.status === 200);
    const cancelLosers = cancelResults.filter((r) => r.status !== 200);
    expect(cancelWinners).toHaveLength(1);
    expect(cancelLosers).toHaveLength(4);
    for (const l of cancelLosers) {
      expect(l.status).toBe(409);
      expect(l.body.message).toBe("run_not_cancellable");
    }
    expect((await getRunRow(rCancel)).status).toBe("CANCELLED");
  });

  it("rejects PR URL tricks (userinfo, port, trailing path, query, mixed-case host, unicode, very long) and wrong-project/org repos", async () => {
    const task = await createTodoTask(orgAId, projA1Id, "PR tricks task");
    const runId = await createAssistedRunAs("maint_a", slugA1, task.number);

    const malformedUrlTricks: Array<[string, string]> = [
      ["userinfo user:pw", FAKE_USERINFO_URL],
      ["userinfo host spoof", `https://github.com@evil.example.com/${repoA1}/pull/1`],
      ["port 443", `https://github.com:443/${repoA1}/pull/1`],
      ["port 8443", `https://github.com:8443/${repoA1}/pull/1`],
      ["trailing slash", `https://github.com/${repoA1}/pull/1/`],
      ["trailing files", `https://github.com/${repoA1}/pull/1/files`],
      ["trailing commits", `https://github.com/${repoA1}/pull/1/commits`],
      ["query string", `https://github.com/${repoA1}/pull/1?w=1`],
      ["fragment", `https://github.com/${repoA1}/pull/1#discussion_r1`],
      ["mixed case host", `https://GitHub.com/${repoA1}/pull/1`],
      ["uppercase scheme+host", `HTTPS://GITHUB.COM/${repoA1}/pull/1`],
      ["unicode cyrillic host", `https://g\u0456thub.com/${repoA1}/pull/1`],
      ["unicode zero-width space", `https://github.com/${repoA1}/pull/1\u200b`],
      ["unicode hyphen in repo", `https://github.com/example-org/ab\u2010assist-a1-repo/pull/1`],
      ["http scheme", `http://github.com/${repoA1}/pull/1`],
      ["pull 0", `https://github.com/${repoA1}/pull/0`],
      ["pull leading zero", `https://github.com/${repoA1}/pull/01`],
      ["issues url", `https://github.com/${repoA1}/issues/1`],
      ["path traversal", `https://github.com/example-org/../other/ab-assist-a1-repo/pull/1`],
    ];

    for (const [label, prUrl] of malformedUrlTricks) {
      const res = await post(`/runs/${runId}/assisted-pr`, "maint_a").send({ prUrl });
      expect(res.status, label).toBe(422);
      expect(res.body.message, label).toBe("invalid_pr_url");
      expect(res.body.reason, label).toBe("malformed_pr_url");
    }

    // Schema-level rejections: >500 chars and null byte
    const tooLong = `https://github.com/example-org/${"a".repeat(480)}/pull/1`;
    const rTooLong = await post(`/runs/${runId}/assisted-pr`, "maint_a").send({ prUrl: tooLong });
    expect(rTooLong.status).toBe(422);
    expect(rTooLong.body.message).toBe("validation_failed");

    const rNullByte = await post(`/runs/${runId}/assisted-pr`, "maint_a")
      .send({ prUrl: `https://github.com/${repoA1}/pull/1\u0000` });
    expect(rNullByte.status).toBe(422);
    expect(rNullByte.body.message).toBe("validation_failed");

    // Long valid-syntax URL (<=500 chars) -> pr_repo_mismatch
    const longUnknownRepo = `https://github.com/example-org/${"a".repeat(450)}/pull/1`;
    const rLongUnknown = await post(`/runs/${runId}/assisted-pr`, "maint_a").send({ prUrl: longUnknownRepo });
    expect(rLongUnknown.status).toBe(422);
    expect(rLongUnknown.body.message).toBe("pr_repo_mismatch");
    expect(rLongUnknown.body.reason).toBe("repo_mismatch");

    // PR of repo linked to another project in same org (repoA2) or another org (repoB1)
    for (const [label, otherRepo] of [
      ["other project same org", repoA2],
      ["other org", repoB1],
    ] as const) {
      const r = await post(`/runs/${runId}/assisted-pr`, "maint_a")
        .send({ prUrl: `https://github.com/${otherRepo}/pull/77` });
      expect(r.status, label).toBe(422);
      expect(r.body.message, label).toBe("pr_repo_mismatch");
      expect(r.body.reason, label).toBe("repo_mismatch");
    }

    // Run is still RUNNING and has no assisted_pr_url
    const rowAfterTricks = await getRunRow(runId);
    expect(rowAfterTricks.status).toBe("RUNNING");
    expect(rowAfterTricks.assisted_pr_url).toBeNull();

    // Project with NO linked repo -> 422 project_repo_not_linked
    const taskNoRepo = await createTodoTask(orgAId, projANoRepoId, "No repo task");
    const runNoRepo = await createAssistedRunAs("maint_a", slugANoRepo, taskNoRepo.number);
    const rNoRepo = await post(`/runs/${runNoRepo}/assisted-pr`, "maint_a")
      .send({ prUrl: `https://github.com/${repoA1}/pull/1` });
    expect(rNoRepo.status).toBe(422);
    expect(rNoRepo.body.message).toBe("project_repo_not_linked");
    expect(rNoRepo.body.reason).toBe("project_repo_not_linked");

    await post(`/runs/${runId}/cancel`, "maint_a").send({}).expect(200);
    await post(`/runs/${runNoRepo}/cancel`, "maint_a").send({}).expect(200);
  });

  it("redacts secrets in assisted-brief, writes expected audit rows free of secrets, and writes zero provider_usage", async () => {
    const secretTask = await createTodoTask(
      orgAId,
      projA1Id,
      `Task ${FAKE_SK_TOKEN} ${FAKE_GH_TOKEN}`,
      `Contact ${FAKE_EMAIL} / ${FAKE_PHONE} / ${FAKE_CCCD}`,
    );
    const runId = await createAssistedRunAs("maint_a", slugA1, secretTask.number);

    // Brief must redact all fake secrets and PII
    const briefRes = await api()
      .get(`/runs/${runId}/assisted-brief`)
      .set("Cookie", as("maint_a"))
      .expect(200);
    const briefDump = JSON.stringify(briefRes.body);
    for (const sensitive of [FAKE_SK_TOKEN, FAKE_GH_TOKEN, FAKE_EMAIL, FAKE_PHONE, FAKE_CCCD]) {
      expect(briefDump).not.toContain(sensitive);
    }

    // Trigger a rejected PR with userinfo secret, then a valid PR link
    await post(`/runs/${runId}/assisted-pr`, "maint_a")
      .send({ prUrl: FAKE_USERINFO_URL })
      .expect(422);
    await post(`/runs/${runId}/assisted-pr`, "maint_a")
      .send({ prUrl: `https://github.com/${repoA1}/pull/202` })
      .expect(200);

    // Audit rows exist and are completely free of secrets / PII / raw PR URLs
    const audits = await pool.query<{ action: string; target_id: string; metadata: Record<string, unknown> }>(
      `SELECT action, target_id, metadata
         FROM audit_events
        WHERE org_id = $1
          AND action IN ('run.assisted_created', 'run.assisted_pr_rejected', 'run.assisted_pr_linked', 'run.cancelled')`,
      [orgAId],
    );
    const actions = new Set(audits.rows.map((r) => r.action));
    expect(actions.has("run.assisted_created")).toBe(true);
    expect(actions.has("run.assisted_pr_rejected")).toBe(true);
    expect(actions.has("run.assisted_pr_linked")).toBe(true);
    expect(actions.has("run.cancelled")).toBe(true);

    const runAudits = audits.rows.filter((r) => r.target_id === runId);
    expect(runAudits.map((r) => r.action)).toEqual([
      "run.assisted_created",
      "run.assisted_pr_rejected",
      "run.assisted_pr_linked",
    ]);

    const auditDump = JSON.stringify(audits.rows);
    for (const forbidden of [
      FAKE_SK_TOKEN,
      FAKE_GH_TOKEN,
      FAKE_EMAIL,
      FAKE_PHONE,
      FAKE_CCCD,
      FAKE_URL_PW,
      "alice:",
    ]) {
      expect(auditDump).not.toContain(forbidden);
    }

    // Zero provider_usage rows for assisted runs
    const assistedRunsRes = await pool.query<{ id: string }>(
      "SELECT id FROM agent_runs WHERE execution_mode = 'assisted'",
    );
    expect(assistedRunsRes.rows.length).toBeGreaterThan(0);
    const usage = await pool.query(
      "SELECT 1 FROM provider_usage WHERE run_id = ANY($1::uuid[])",
      [assistedRunsRes.rows.map((r) => r.id)],
    );
    expect(usage.rowCount).toBe(0);
  });
});
