import { type INestApplication } from "@nestjs/common";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { testConfig } from "../helpers";

const ORIGIN = "https://cc.example.com";
const ADMIN_ID = 900000001;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used in tests");
  },
};

function captureLogs(): { out: () => string; restore: () => void } {
  let buf = "";
  const write = (chunk: unknown) => {
    buf += String(chunk);
    return true;
  };
  const a = vi.spyOn(process.stdout, "write").mockImplementation(write as never);
  const b = vi.spyOn(process.stderr, "write").mockImplementation(write as never);
  return { out: () => buf, restore: () => (a.mockRestore(), b.mockRestore()) };
}

async function createSession(pool: Pool, githubUserId: number, orgSlug: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id)
     SELECT u.id, $2, now() + interval '1 hour', o.id
       FROM users u, orgs o WHERE u.github_user_id = $1 AND o.slug = $3`,
    [githubUserId, createHash("sha256").update(token).digest(), orgSlug],
  );
  return token;
}

describe("OBS-1: Request tracing integration", () => {
  let pool: Pool;
  let app: INestApplication;
  let adminToken = "";
  let cap: ReturnType<typeof captureLogs> | undefined;

  beforeAll(async () => {
    const url = process.env.TEST_DATABASE_URL;
    if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
      throw new Error("TEST_DATABASE_URL with a *_test database is required for integration tests");
    }
    pool = createPool(url, { max: 5 });
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });

    await pool.query(
      "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'obs1-test') ON CONFLICT DO NOTHING",
      [ADMIN_ID],
    );
    await pool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT (github_user_id) DO NOTHING",
      [ADMIN_ID, `test-user-${ADMIN_ID}`],
    );
    await grantRole(pool, ADMIN_ID, "org-test-a", "org_admin");
    adminToken = await createSession(pool, ADMIN_ID, "org-test-a");

    app = await createApp({
      config: testConfig({
        databaseUrl: url,
        sdkAgent: {
          enabled: true,
          upstreamUrl: "http://127.0.0.1:1",
          modelAllowlist: ["claude-sonnet-4-5"],
          maxTokensCeiling: 4096,
          maxBodyBytes: 1024 * 1024,
        },
      }),
      pool,
      githubClient: noGithub,
    });
    await app.init();
  }, 120_000);

  afterEach(() => {
    cap?.restore();
    cap = undefined;
  });

  afterAll(async () => {
    if (app) await app.close();
    if (pool) await pool.end();
  });

  it("emits server X-Request-Id on 200, 401, 404, 413, 415, and /llm-proxy while ignoring client X-Request-Id", async () => {
    cap = captureLogs();
    const clientSpoof = "spoofed-client-req-id-000";

    const r200 = await request(app.getHttpServer())
      .get("/projects")
      .set("Cookie", `${SESSION_COOKIE}=${adminToken}`)
      .set("X-Request-Id", clientSpoof)
      .expect(200);
    expect(r200.headers["x-request-id"]).toMatch(UUID_RE);
    expect(r200.headers["x-request-id"]).not.toBe(clientSpoof);

    const r401 = await request(app.getHttpServer())
      .get("/projects")
      .set("X-Request-Id", clientSpoof)
      .expect(401);
    expect(r401.headers["x-request-id"]).toMatch(UUID_RE);
    expect(r401.headers["x-request-id"]).not.toBe(clientSpoof);

    const r404 = await request(app.getHttpServer())
      .get("/no-such-route/98765?secretQuery=topSecretVal")
      .set("X-Request-Id", clientSpoof)
      .expect(404);
    expect(r404.headers["x-request-id"]).toMatch(UUID_RE);
    expect(r404.headers["x-request-id"]).not.toBe(clientSpoof);

    const r413 = await request(app.getHttpServer())
      .post("/projects")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${adminToken}`)
      .set("Content-Type", "application/json")
      .set("X-Request-Id", clientSpoof)
      .send(JSON.stringify({ name: "x".repeat(120 * 1024) }))
      .expect(413);
    expect(r413.headers["x-request-id"]).toMatch(UUID_RE);
    expect(r413.headers["x-request-id"]).not.toBe(clientSpoof);

    const r415 = await request(app.getHttpServer())
      .post("/projects")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${adminToken}`)
      .set("Content-Type", "text/plain")
      .set("X-Request-Id", clientSpoof)
      .send("slug=abc")
      .expect(415);
    expect(r415.headers["x-request-id"]).toMatch(UUID_RE);
    expect(r415.headers["x-request-id"]).not.toBe(clientSpoof);

    const rLlm401 = await request(app.getHttpServer())
      .post("/llm-proxy/v1/messages")
      .set("Content-Type", "application/json")
      .set("X-Request-Id", clientSpoof)
      .send("{}")
      .expect(401);
    expect(rLlm401.headers["x-request-id"]).toMatch(UUID_RE);
    expect(rLlm401.headers["x-request-id"]).not.toBe(clientSpoof);

    const logs = cap.out();
    expect(logs).not.toContain(clientSpoof);
    expect(logs).not.toContain("98765");
    expect(logs).not.toContain("secretQuery");
    expect(logs).not.toContain("topSecretVal");
    expect(logs).toContain(`[req:${r404.headers["x-request-id"]}] GET unmatched 404 `);
  });

  it("records audit_events.request_id matching response X-Request-Id for non-auth writes and ignores client header", async () => {
    cap = captureLogs();
    const clientSpoof = "spoofed-audit-req-id-999";

    const createRes = await request(app.getHttpServer())
      .post("/projects")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${adminToken}`)
      .set("X-Request-Id", clientSpoof)
      .send({ slug: "obs1-trace-proj", name: "OBS-1 Trace Project" })
      .expect(201);

    const serverReqId = createRes.headers["x-request-id"];
    expect(serverReqId).toMatch(UUID_RE);
    expect(serverReqId).not.toBe(clientSpoof);

    const auditRow = await pool.query<{ request_id: string | null; metadata: unknown }>(
      `SELECT request_id, metadata FROM audit_events
        WHERE action = 'project.created' AND metadata->>'slug' = 'obs1-trace-proj'
        ORDER BY id DESC LIMIT 1`,
    );
    expect(auditRow.rows).toHaveLength(1);
    expect(auditRow.rows[0]!.request_id).toBe(serverReqId);
    expect(JSON.stringify(auditRow.rows[0])).not.toContain(clientSpoof);

    // Also verify a route whose controller reads req.headers["x-request-id"] still ignores client header and uses serverReqId
    const taskRes = await request(app.getHttpServer())
      .post("/projects/obs1-trace-proj/tasks")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${adminToken}`)
      .send({ title: "OBS-1 Contract Trace Task" })
      .expect(201);

    const contractRes = await request(app.getHttpServer())
      .put(`/projects/obs1-trace-proj/tasks/${taskRes.body.number}/contract`)
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${adminToken}`)
      .set("X-Request-Id", clientSpoof)
      .send({
        objective: "Trace request id",
        acceptanceCriteria: [{ id: "AC-1", text: "Trace request id" }],
        allowedPaths: ["apps/api/src/**"],
        forbiddenPaths: ["apps/api/src/auth/**"],
        testCommands: [["pnpm", "test"]],
        outOfScope: [],
      })
      .expect(200);
    const contractReqId = contractRes.headers["x-request-id"];
    expect(contractReqId).toMatch(UUID_RE);
    expect(contractReqId).not.toBe(clientSpoof);

    const contractAudit = await pool.query<{ request_id: string | null }>(
      `SELECT request_id FROM audit_events
        WHERE action = 'task.contract_updated'
        ORDER BY id DESC LIMIT 1`,
    );
    expect(contractAudit.rows).toHaveLength(1);
    expect(contractAudit.rows[0]!.request_id).toBe(contractReqId);

    // Also verify route pattern (not real slug/query) in access log on a parameterized route
    const listTasksRes = await request(app.getHttpServer())
      .get("/projects/obs1-trace-proj/tasks?epic=sensitive-epic-filter")
      .set("Cookie", `${SESSION_COOKIE}=${adminToken}`)
      .set("X-Request-Id", clientSpoof)
      .expect(200);

    const logs = cap.out();
    expect(logs).not.toContain(clientSpoof);
    expect(logs).not.toContain("obs1-trace-proj");
    expect(logs).not.toContain("sensitive-epic-filter");
    expect(logs).toContain(`[req:${listTasksRes.headers["x-request-id"]}] GET /projects/:projectSlug/tasks 200 `);
  });
});
