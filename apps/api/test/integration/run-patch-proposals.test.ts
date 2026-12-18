import { createHash, randomBytes } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { canonicalContractSha256, type CodingPatchProposal, type TaskContract } from "@aidevteam/contracts";
import { createPool, migrateUp, seed, type Pool } from "@aidevteam/db";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "../../src/cookies";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import type { WorkerRunDeps } from "../../src/runs/worker-run.service";
import { testConfig } from "../helpers";

const TOKEN = "wkr_FAKE_worker_token_for_tests_only_0047";
const INSTALLATION_ID = 424247;
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

const contract: TaskContract = {
  version: 1,
  objective: "Mục tiêu giả",
  acceptanceCriteria: [{ id: "AC-1", text: "Tiêu chí giả" }],
  allowedPaths: ["src/**"],
  forbiddenPaths: [],
  testCommands: [],
  outOfScope: [],
  notes: null,
};

let nextProposal: CodingPatchProposal = {
  summary: "Sửa file a.ts",
  patch: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-const x = 1;\n+const x = 2;\n",
  touchedPaths: ["src/a.ts"],
  notes: ["Kiểm tra lại kiểu dữ liệu"],
};

const deps: WorkerRunDeps = {
  installationId: INSTALLATION_ID,
  tokens: { getToken: async () => "fake-gh-token" },
  github: {
    createPullRequest: async () => ({ number: 1, html_url: "https://github.com/example-org/repo/pull/1" }),
    getPullRequest: async () => ({ head: { sha: "a".repeat(40) } }) as never,
  },
  proposer: {
    proposePatch: async () => nextProposal,
  },
};

let pool: Pool;
let app: INestApplication;
let orgId = "";
let otherOrgId = "";
let projectId = "";
let workerId = "";
let adminUserId = "";
let taskNumber = 500;
const cookies = {
  admin: "",
  pmOutsider: "",
  otherOrgAdmin: "",
};

const workerAuth = { Authorization: `Bearer ${TOKEN}` };

async function sessionFor(githubUserId: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     SELECT id, $2, now() + interval '1 hour' FROM users WHERE github_user_id = $1`,
    [githubUserId, createHash("sha256").update(token).digest()],
  );
  return `${SESSION_COOKIE}=${token}`;
}

async function claimNewRun(): Promise<{ runId: string; instanceId: string; claimToken: string }> {
  const num = ++taskNumber;
  const taskId = (
    await pool.query<{ id: string }>(
      `INSERT INTO tasks (org_id, project_id, number, title, description, contract, contract_approved_at, contract_approved_by, contract_approved_sha256)
       VALUES ($1, $2, $3, $4, 'Mô tả giả', $5, now(), $6, $7)
       RETURNING id`,
      [orgId, projectId, num, `Task ${num}`, JSON.stringify(contract), adminUserId, canonicalContractSha256(contract)],
    )
  ).rows[0]!.id;

  const runId = (
    await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id`,
      [orgId, taskId, workerId],
    )
  ).rows[0]!.id;

  const reg = await request(app.getHttpServer())
    .post("/worker-api/v1/register")
    .set(workerAuth)
    .send({ label: "runner-patch-test", concurrency: 1 })
    .expect(201);

  const claim = await request(app.getHttpServer())
    .post("/worker-api/v1/claim")
    .set(workerAuth)
    .send({ instanceId: reg.body.instanceId })
    .expect(200);

  expect(claim.body.run.runId).toBe(runId);
  return { runId, instanceId: reg.body.instanceId, claimToken: claim.body.run.claimToken };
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
  orgId = (
    await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")
  ).rows[0]!.id;
  projectId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-patch', 'Patch Project') RETURNING id",
      [orgId],
    )
  ).rows[0]!.id;

  adminUserId = (
    await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = 900000001")
  ).rows[0]!.id;

  // Add project_member in orgId WITHOUT assignment to projectId
  const pmUserId = (
    await pool.query<{ id: string }>(
      `INSERT INTO users (github_user_id, github_login, display_name)
       VALUES (900000091, 'pm-outsider', 'Test User 91')
       RETURNING id`,
    )
  ).rows[0]!.id;
  await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES (900000091, 'test')");
  const pmRoleId = (
    await pool.query<{ id: string }>("SELECT id FROM roles WHERE name = 'project_member'")
  ).rows[0]!.id;
  await pool.query("INSERT INTO role_bindings (org_id, user_id, role_id) VALUES ($1, $2, $3)", [
    orgId,
    pmUserId,
    pmRoleId,
  ]);

  // Add another org + user with org_admin role in that other org
  otherOrgId = (
    await pool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('other-org', 'Other Org') RETURNING id",
    )
  ).rows[0]!.id;
  const otherUserId = (
    await pool.query<{ id: string }>(
      `INSERT INTO users (github_user_id, github_login, display_name)
       VALUES (900000092, 'other-admin', 'Test User 92')
       RETURNING id`,
    )
  ).rows[0]!.id;
  await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES (900000092, 'test')");
  const orgAdminRoleId = (
    await pool.query<{ id: string }>("SELECT id FROM roles WHERE name = 'org_admin'")
  ).rows[0]!.id;
  await pool.query("INSERT INTO role_bindings (org_id, user_id, role_id) VALUES ($1, $2, $3)", [
    otherOrgId,
    otherUserId,
    orgAdminRoleId,
  ]);

  cookies.admin = await sessionFor(900000001);
  cookies.pmOutsider = await sessionFor(900000091);
  cookies.otherOrgAdmin = await sessionFor(900000092);

  workerId = (
    await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'remote-p', 'Remote Patch', 'remote_coding', '/srv/workers/remote-p', true) RETURNING id",
      [orgId],
    )
  ).rows[0]!.id;

  app = await createApp({
    config: testConfig({
      workerApi: {
        enabled: true,
        tokenSha256: [sha(TOKEN)],
        leaseMs: 120_000,
        heartbeatMs: 40_000,
        coding: { enabled: true, publishEnabled: false, appId: 1, installationId: INSTALLATION_ID, privateKeyFile: null },
      },
    }),
    pool,
    githubClient: noGithub,
    workerRunDeps: deps,
  });
  await app.init();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe("Run patch proposals integration (UXR-14)", { timeout: 60_000 }, () => {
  it("stores proposal on proposePatch, records proposalId in audit, and returns it via GET /runs/:id/patch-proposals", async () => {
    const held = await claimNewRun();
    nextProposal = {
      summary: "Đổi hằng số x",
      patch: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-const x = 1;\n+const x = 2;\n",
      touchedPaths: ["src/a.ts"],
      notes: ["Ghi chú 1"],
    };

    const res = await request(app.getHttpServer())
      .post(`/worker-api/v1/runs/${held.runId}/propose-patch`)
      .set(workerAuth)
      .send({
        instanceId: held.instanceId,
        claimToken: held.claimToken,
        files: [{ path: "src/a.ts", content: "const x = 1;\n" }],
      })
      .expect(200);

    expect(res.body.proposal.patch).toBe(nextProposal.patch);

    const listRes = await request(app.getHttpServer())
      .get(`/runs/${held.runId}/patch-proposals`)
      .set("Cookie", cookies.admin)
      .expect(200);

    expect(listRes.body.items).toHaveLength(1);
    const item = listRes.body.items[0];
    expect(item.runId).toBe(held.runId);
    expect(item.summary).toBe("Đổi hằng số x");
    expect(item.patch).toBe(nextProposal.patch);
    expect(item.touchedPaths).toEqual(["src/a.ts"]);
    expect(item.notes).toEqual(["Ghi chú 1"]);
    expect(item.redacted).toBe(false);

    const audit = await pool.query<{ metadata: { proposalId?: string; patch?: unknown } }>(
      `SELECT metadata FROM audit_events
        WHERE org_id = $1 AND target_type = 'agent_run' AND target_id = $2 AND action = 'worker_api.patch_proposal_stored'`,
      [orgId, held.runId],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]!.metadata.proposalId).toBe(item.id);
    expect(audit.rows[0]!.metadata.patch).toBeUndefined();
  });

  it("redacts secret-like added lines in stored proposal while returning original patch to runner", async () => {
    const held = await claimNewRun();
    // Build secret-like value at runtime without literal credentials
    const dynamicToken = ["sk", "ant", "testvalue", "1234567890abcdef1234"].join("-");
    const rawPatch = [
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1 +1,2 @@",
      " const ok = true;",
      `+const k = "${dynamicToken}";`,
      "+const safe = 42;",
      "",
    ].join("\n");

    nextProposal = {
      summary: "Thêm cấu hình",
      patch: rawPatch,
      touchedPaths: ["src/a.ts"],
      notes: [],
    };

    const workerRes = await request(app.getHttpServer())
      .post(`/worker-api/v1/runs/${held.runId}/propose-patch`)
      .set(workerAuth)
      .send({
        instanceId: held.instanceId,
        claimToken: held.claimToken,
        files: [{ path: "src/a.ts", content: "const ok = true;\n" }],
      })
      .expect(200);

    // Runner receives unredacted patch
    expect(workerRes.body.proposal.patch).toContain(dynamicToken);

    // Stored proposal is redacted
    const storedRes = await request(app.getHttpServer())
      .get(`/runs/${held.runId}/patch-proposals`)
      .set("Cookie", cookies.admin)
      .expect(200);

    expect(storedRes.body.items).toHaveLength(1);
    const stored = storedRes.body.items[0];
    expect(stored.redacted).toBe(true);
    expect(stored.patch).not.toContain(dynamicToken);
    expect(stored.patch).toContain("+[REDACTED]");
    expect(stored.patch).toContain("+++ b/src/a.ts");
    expect(stored.patch).toContain("+const safe = 42;");
  });

  it("enforces project scope and org isolation on GET /runs/:id/patch-proposals", async () => {
    const held = await claimNewRun();
    await request(app.getHttpServer())
      .post(`/worker-api/v1/runs/${held.runId}/propose-patch`)
      .set(workerAuth)
      .send({
        instanceId: held.instanceId,
        claimToken: held.claimToken,
        files: [{ path: "src/a.ts", content: "const x = 1;\n" }],
      })
      .expect(200);

    // project_member not assigned to project -> 403 or 404
    const pmRes = await request(app.getHttpServer())
      .get(`/runs/${held.runId}/patch-proposals`)
      .set("Cookie", cookies.pmOutsider);
    expect([403, 404]).toContain(pmRes.status);

    // user from another org -> 404
    await request(app.getHttpServer())
      .get(`/runs/${held.runId}/patch-proposals`)
      .set("Cookie", cookies.otherOrgAdmin)
      .expect(404);
  });

  it("does not fail proposePatch when storing proposal throws, and audits worker_api.patch_store_failed", async () => {
    const held = await claimNewRun();
    nextProposal = {
      summary: "Sửa khi DB lỗi lưu",
      patch: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-const x = 1;\n+const x = 3;\n",
      touchedPaths: ["src/a.ts"],
      notes: [],
    };

    // Temporarily add a trigger that fails INSERT on run_patch_proposals
    await pool.query(`
      CREATE OR REPLACE FUNCTION test_fail_proposal_insert() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'simulated_storage_failure';
      END;
      $$;
      CREATE TRIGGER test_fail_proposal_insert_trg
        BEFORE INSERT ON run_patch_proposals
        FOR EACH ROW EXECUTE FUNCTION test_fail_proposal_insert();
    `);

    try {
      const res = await request(app.getHttpServer())
        .post(`/worker-api/v1/runs/${held.runId}/propose-patch`)
        .set(workerAuth)
        .send({
          instanceId: held.instanceId,
          claimToken: held.claimToken,
          files: [{ path: "src/a.ts", content: "const x = 1;\n" }],
        })
        .expect(200);

      expect(res.body.proposal.patch).toBe(nextProposal.patch);

      const failedAudit = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
        `SELECT action, metadata FROM audit_events
          WHERE org_id = $1 AND target_type = 'agent_run' AND target_id = $2 AND action = 'worker_api.patch_store_failed'`,
        [orgId, held.runId],
      );
      expect(failedAudit.rows).toHaveLength(1);
      expect(JSON.stringify(failedAudit.rows[0]!.metadata)).not.toContain("const x = 3");
    } finally {
      await pool.query("DROP TRIGGER IF EXISTS test_fail_proposal_insert_trg ON run_patch_proposals");
      await pool.query("DROP FUNCTION IF EXISTS test_fail_proposal_insert()");
    }
  });
});
