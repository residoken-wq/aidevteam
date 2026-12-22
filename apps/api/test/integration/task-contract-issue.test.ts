import type { INestApplication } from "@nestjs/common";
import {
  CreateGithubIssueRequestSchema,
  TaskContractResponseSchema,
  TaskGithubIssueSchema,
  type TaskContract,
} from "@aidevteam/contracts";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { testConfig } from "../helpers";

const ORIGIN = "https://cc.example.com";

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used in tests");
  },
};

const sampleContract: TaskContract = {
  version: 1,
  objective: "Implement feature with @alice and org/repo#1 and <script>alert(1)</script>",
  acceptanceCriteria: [
    { id: "AC-1", text: "Support contract approval" },
    { id: "AC-2", text: "Generate GitHub issue" },
  ],
  allowedPaths: ["apps/api/src/**"],
  forbiddenPaths: ["deploy/**"],
  testCommands: [["pnpm", "test"]],
  outOfScope: ["Auto-merge"],
  notes: "Check security boundaries",
};

const editedContract: TaskContract = {
  ...sampleContract,
  objective: "Updated objective after approval",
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
let nextIssueNumber = 100;
let issueHandler: (url: string, init?: RequestInit) => Promise<Response> | Response;

function defaultIssueHandler(): Response {
  const num = ++nextIssueNumber;
  return new Response(
    JSON.stringify({
      id: 7000 + num,
      number: num,
      title: "Created issue",
      state: "open",
      html_url: `https://github.com/example-org/repo-main/issues/${num}`,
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
        token: "tok_fake_install_issue_123456",
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      }),
      { status: 201, headers: { "content-type": "application/json" } },
    );
  }
  return issueHandler(url, init);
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

let orgAId: string;
let orgBId: string;
let projMainId: string;
let projOtherId: string;
let projBId: string;

const REPO_MAIN_ID = 900000921;
const REPO_OTHER_PROJ_ID = 900000922;
const REPO_REMOVED_ID = 900000923;
const REPO_ORG_B_ID = 900000924;
const REPO_UNLINKED_ID = 900000925;

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }

  // Generate RSA key pair at runtime; never commit PEM files.
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidevteam-p504-"));
  tmpPemPath = path.join(tmpDir, "test-app.pem");
  fs.writeFileSync(tmpPemPath, privateKey, "utf8");

  pool = createPool(url, { max: 10 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  for (const id of [900000001, 900000002, 900000003, 900000004, 900000005, 900000006, 900000007]) {
    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING", [id]);
    await pool.query("INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
      id,
      `test-user-${id}`,
    ]);
  }

  await grantRole(pool, 900000001, "org-test-a", "org_admin");
  await grantRole(pool, 900000002, "org-test-a", "viewer");
  await grantRole(pool, 900000003, "org-test-a", "maintainer");
  await grantRole(pool, 900000004, "org-test-b", "org_admin");
  await grantRole(pool, 900000005, "org-test-a", "project_member"); // assigned write
  await grantRole(pool, 900000006, "org-test-a", "project_member"); // unassigned
  await grantRole(pool, 900000007, "org-test-a", "viewer");
  await grantRole(pool, 900000007, "org-test-a", "project_member"); // mixed role assigned write

  for (const [who, id] of [
    ["admin", 900000001],
    ["viewer", 900000002],
    ["maint", 900000003],
    ["adminB", 900000004],
    ["pmAssigned", 900000005],
    ["pmUnassigned", 900000006],
    ["mixed", 900000007],
  ] as const) {
    tokens[who] = await sessionFor(id);
  }

  issueHandler = defaultIssueHandler;

  app = await createApp({
    config: testConfig({
      databaseUrl: url,
      githubIssues: {
        enabled: true,
        appId: 6002521,
        installationId: 187716338,
        privateKeyFile: tmpPemPath,
      },
    }),
    githubClient: noGithub,
    githubIssueFetch: fakeGithubFetch,
    pool,
  });
  await app.init();

  // Disabled instance: privateKeyFile points to a nonexistent path and must NOT be read when disabled.
  disabledApp = await createApp({
    config: testConfig({
      databaseUrl: url,
      githubIssues: {
        enabled: false,
        appId: null,
        installationId: null,
        privateKeyFile: path.join(tmpDir, "nonexistent-must-not-read.pem"),
      },
    }),
    githubClient: noGithub,
    pool,
  });
  await disabledApp.init();

  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;

  projMainId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-issue-main', 'Proj Issue Main') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  projOtherId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-issue-other', 'Proj Issue Other') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  projBId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-issue-b', 'Proj Issue B') RETURNING id",
      [orgBId],
    )
  ).rows[0]!.id;

  // Assign pmAssigned and mixed as write on proj-issue-main
  for (const ghId of [900000005, 900000007]) {
    const uid = (await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = $1", [ghId])).rows[0]!.id;
    await pool.query(
      "INSERT INTO project_assignments (org_id, project_id, user_id, access) VALUES ($1, $2, $3, 'write')",
      [orgAId, projMainId, uid],
    );
  }

  // Create tasks in proj-issue-main:
  // #1: main flow task
  // #2: concurrency test task
  // #3: failure test task
  // #4: no-contract task
  // #5: org_admin test task
  for (const [num, title] of [
    [1, "Main issue task"],
    [2, "Concurrent issue task"],
    [3, "Failure test task"],
    [4, "No contract task"],
    [5, "Admin approve task"],
  ] as const) {
    await pool.query(
      "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, $3, $4)",
      [orgAId, projMainId, num, title],
    );
  }

  await pool.query(
    `INSERT INTO org_github_installations (org_id, installation_id, account_login, created_by_github_user_id)
     VALUES ($1, $2, 'org-test-a', 900000001)`,
    [orgAId, 187716338],
  );

  // Insert repositories
  await pool.query(
    `INSERT INTO github_repositories (id, full_name, removed_at)
     VALUES
       ($1, 'example-org/repo-main', NULL),
       ($2, 'example-org/repo-other', NULL),
       ($3, 'example-org/repo-removed', now()),
       ($4, 'example-org/repo-org-b', NULL),
       ($5, 'example-org/repo-unlinked', NULL)`,
    [REPO_MAIN_ID, REPO_OTHER_PROJ_ID, REPO_REMOVED_ID, REPO_ORG_B_ID, REPO_UNLINKED_ID],
  );

  await pool.query(
    `INSERT INTO project_repositories (org_id, project_id, repo_id)
     VALUES
       ($1, $2, $3),
       ($1, $2, $4),
       ($1, $5, $6),
       ($7, $8, $9)`,
    [
      orgAId,
      projMainId,
      REPO_MAIN_ID,
      REPO_REMOVED_ID,
      projOtherId,
      REPO_OTHER_PROJ_ID,
      orgBId,
      projBId,
      REPO_ORG_B_ID,
    ],
  );
});

afterAll(async () => {
  if (disabledApp) await disabledApp.close();
  if (app) await app.close();
  if (pool) await pool.end();
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("AC-6 Feature flag disabled & missing key error", () => {
  it("returns 404 on github-issue when GITHUB_ISSUES_ENABLED=false without reading private key file", async () => {
    await disabledApi()
      .post("/projects/proj-issue-main/tasks/1/github-issue")
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin"))
      .send({ repoId: REPO_MAIN_ID })
      .expect(404);
  });

  it("throws at startup when GITHUB_ISSUES_ENABLED=true and private key file cannot be read", async () => {
    await expect(
      createApp({
        config: testConfig({
          databaseUrl: process.env.TEST_DATABASE_URL!,
          githubIssues: {
            enabled: true,
            appId: 6002521,
            installationId: 187716338,
            privateKeyFile: path.join(tmpDir, "missing.pem"),
          },
        }),
        githubClient: noGithub,
        pool,
      }),
    ).rejects.toThrow(/GITHUB_APP_PRIVATE_KEY_FILE/);
  });
});

describe("AC-3 RBAC and repo scoping", () => {
  it("blocks project_member (even assigned write), mixed viewer+project_member, and viewer with 403; unassigned/cross-org with 404", async () => {
    // Save contract on task 1 as maintainer
    await api()
      .put("/projects/proj-issue-main/tasks/1/contract")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .send(sampleContract)
      .expect(200);

    // project_member assigned write -> 403 on approve, revoke, and github-issue
    await api()
      .post("/projects/proj-issue-main/tasks/1/contract/approve")
      .set("Origin", ORIGIN)
      .set("Cookie", as("pmAssigned"))
      .expect(403);
    await api()
      .delete("/projects/proj-issue-main/tasks/1/contract/approve")
      .set("Origin", ORIGIN)
      .set("Cookie", as("pmAssigned"))
      .expect(403);
    await api()
      .post("/projects/proj-issue-main/tasks/1/github-issue")
      .set("Origin", ORIGIN)
      .set("Cookie", as("pmAssigned"))
      .send({ repoId: REPO_MAIN_ID })
      .expect(403);

    // viewer + project_member mixed role -> 403
    await api()
      .post("/projects/proj-issue-main/tasks/1/contract/approve")
      .set("Origin", ORIGIN)
      .set("Cookie", as("mixed"))
      .expect(403);
    await api()
      .post("/projects/proj-issue-main/tasks/1/github-issue")
      .set("Origin", ORIGIN)
      .set("Cookie", as("mixed"))
      .send({ repoId: REPO_MAIN_ID })
      .expect(403);

    // viewer -> 403
    await api()
      .post("/projects/proj-issue-main/tasks/1/contract/approve")
      .set("Origin", ORIGIN)
      .set("Cookie", as("viewer"))
      .expect(403);
    await api()
      .delete("/projects/proj-issue-main/tasks/1/contract/approve")
      .set("Origin", ORIGIN)
      .set("Cookie", as("viewer"))
      .expect(403);
    await api()
      .post("/projects/proj-issue-main/tasks/1/github-issue")
      .set("Origin", ORIGIN)
      .set("Cookie", as("viewer"))
      .send({ repoId: REPO_MAIN_ID })
      .expect(403);

    // unassigned project_member -> 404
    await api()
      .post("/projects/proj-issue-main/tasks/1/contract/approve")
      .set("Origin", ORIGIN)
      .set("Cookie", as("pmUnassigned"))
      .expect(404);
    await api()
      .post("/projects/proj-issue-main/tasks/1/github-issue")
      .set("Origin", ORIGIN)
      .set("Cookie", as("pmUnassigned"))
      .send({ repoId: REPO_MAIN_ID })
      .expect(404);

    // cross-org user -> 404
    await api()
      .post("/projects/proj-issue-main/tasks/1/contract/approve")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminB"))
      .expect(404);
    await api()
      .post("/projects/proj-issue-main/tasks/1/github-issue")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminB"))
      .send({ repoId: REPO_MAIN_ID })
      .expect(404);

    // strict body rejects orgId / orgSlug -> 422
    await api()
      .post("/projects/proj-issue-main/tasks/1/github-issue")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .send({ repoId: REPO_MAIN_ID, orgId: orgBId })
      .expect(422);
    await api()
      .post("/projects/proj-issue-main/tasks/1/github-issue")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .send({ repoId: REPO_MAIN_ID, orgSlug: "org-test-b" })
      .expect(422);
  });

  it("returns 404 for repoId belonging to another project, another org, unlinked, or removed", async () => {
    for (const badRepoId of [REPO_OTHER_PROJ_ID, REPO_ORG_B_ID, REPO_UNLINKED_ID, REPO_REMOVED_ID]) {
      await api()
        .post("/projects/proj-issue-main/tasks/1/github-issue")
        .set("Origin", ORIGIN)
        .set("Cookie", as("maint"))
        .send({ repoId: badRepoId })
        .expect(404);
    }
  });

  it("org_admin can approve and revoke approval", async () => {
    await api()
      .put("/projects/proj-issue-main/tasks/5/contract")
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin"))
      .send(sampleContract)
      .expect(200);

    const approveRes = await api()
      .post("/projects/proj-issue-main/tasks/5/contract/approve")
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin"))
      .expect(200);
    const parsed = TaskContractResponseSchema.parse(approveRes.body);
    expect(parsed.approval.matchesCurrentContract).toBe(true);
    expect(parsed.approval.approvedBy?.githubUserId).toBe(900000001);

    const revokeRes = await api()
      .delete("/projects/proj-issue-main/tasks/5/contract/approve")
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin"))
      .expect(200);
    expect(TaskContractResponseSchema.parse(revokeRes.body).approval.approvedAt).toBeNull();
  });
});

describe("AC-4 Approval & Issue creation flow with fake fetch", () => {
  it("rejects approving a task with no contract (409) and creating issue when unapproved (409)", async () => {
    await api()
      .put("/projects/proj-issue-main/tasks/1/contract")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .send(sampleContract)
      .expect(200);

    await api()
      .post("/projects/proj-issue-main/tasks/4/contract/approve")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .expect(409);

    fakeCalls = [];
    const noApprovalRes = await api()
      .post("/projects/proj-issue-main/tasks/1/github-issue")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .send({ repoId: REPO_MAIN_ID })
      .expect(409);
    expect(noApprovalRes.body.message).toBe("contract_not_approved");
    expect(fakeCalls).toHaveLength(0);
  });

  it("approves, invalidates on edit (trigger + hash check), re-approves, creates issue once, and handles idempotency", async () => {
    // 1. Approve task 1 as maintainer
    const appRes1 = await api()
      .post("/projects/proj-issue-main/tasks/1/contract/approve")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .expect(200);
    const body1 = TaskContractResponseSchema.parse(appRes1.body);
    expect(body1.approval.matchesCurrentContract).toBe(true);
    expect(body1.approval.approvedBy?.githubUserId).toBe(900000003);

    // Check audit task.contract_approved metadata has NO contract content
    const auditApproved = await pool.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM audit_events WHERE action = 'task.contract_approved' ORDER BY id DESC LIMIT 1",
    );
    expect(auditApproved.rows[0]?.metadata.taskNumber).toBe(1);
    expect(auditApproved.rows[0]?.metadata.sha256).toBe(body1.approval.approvedSha256);
    expect(JSON.stringify(auditApproved.rows[0]?.metadata)).not.toContain(sampleContract.objective);

    // 2. Idempotent re-approve returns 200 without duplicating audit
    const countBefore = Number(
      (await pool.query<{ count: string }>("SELECT count(*)::text AS count FROM audit_events WHERE action = 'task.contract_approved'"))
        .rows[0]!.count,
    );
    await api()
      .post("/projects/proj-issue-main/tasks/1/contract/approve")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .expect(200);
    const countAfter = Number(
      (await pool.query<{ count: string }>("SELECT count(*)::text AS count FROM audit_events WHERE action = 'task.contract_approved'"))
        .rows[0]!.count,
    );
    expect(countAfter).toBe(countBefore);

    // 3. Edit contract -> trigger clears approval -> creating issue returns 409
    const putRes = await api()
      .put("/projects/proj-issue-main/tasks/1/contract")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .send(editedContract)
      .expect(200);
    expect(TaskContractResponseSchema.parse(putRes.body).approval.approvedAt).toBeNull();
    expect(TaskContractResponseSchema.parse(putRes.body).approval.matchesCurrentContract).toBe(false);

    await api()
      .post("/projects/proj-issue-main/tasks/1/github-issue")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .send({ repoId: REPO_MAIN_ID })
      .expect(409);

    // 4. Also verify hash check directly: even if approval columns are present with a stale sha256, API returns 409!
    const maintUserId = (
      await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = 900000003")
    ).rows[0]!.id;
    await pool.query(
      `UPDATE tasks
          SET contract_approved_at = now(),
              contract_approved_by = $1,
              contract_approved_sha256 = $2
        WHERE org_id = $3 AND project_id = $4 AND number = 1`,
      [maintUserId, "0".repeat(64), orgAId, projMainId],
    );
    const getStale = await api()
      .get("/projects/proj-issue-main/tasks/1/contract")
      .set("Cookie", as("viewer"))
      .expect(200);
    expect(TaskContractResponseSchema.parse(getStale.body).approval.matchesCurrentContract).toBe(false);
    await api()
      .post("/projects/proj-issue-main/tasks/1/github-issue")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .send({ repoId: REPO_MAIN_ID })
      .expect(409);

    // 5. Re-approve -> create issue succeeds (201)
    await api()
      .post("/projects/proj-issue-main/tasks/1/contract/approve")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .expect(200);

    fakeCalls = [];
    issueHandler = defaultIssueHandler;
    const createRes = await api()
      .post("/projects/proj-issue-main/tasks/1/github-issue")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .send(CreateGithubIssueRequestSchema.parse({ repoId: REPO_MAIN_ID }))
      .expect(201);

    const createdIssue = TaskGithubIssueSchema.parse(createRes.body);
    expect(createdIssue.repoId).toBe(REPO_MAIN_ID);
    expect(createdIssue.repoFullName).toBe("example-org/repo-main");
    expect(createdIssue.url).toBe(`https://github.com/example-org/repo-main/issues/${createdIssue.number}`);

    // Verify exact GitHub token & issue requests
    expect(fakeCalls).toHaveLength(2);
    expect(fakeCalls[0]!.url).toBe("https://api.github.com/app/installations/187716338/access_tokens");
    expect(fakeCalls[0]!.body).toEqual({
      permissions: { issues: "write", metadata: "read" },
      repository_ids: [REPO_MAIN_ID],
    });
    expect(fakeCalls[1]!.url).toBe("https://api.github.com/repos/example-org/repo-main/issues");
    expect(fakeCalls[1]!.method).toBe("POST");
    const sentIssueBody = fakeCalls[1]!.body as { title: string; body: string };
    expect(sentIssueBody.title).toBe("[proj-issue-main#1] Main issue task");
    expect(sentIssueBody.body).toContain("Updated objective after approval");
    expect(sentIssueBody.body).toContain("- [ ] AC-1: Support contract approval");
    expect(sentIssueBody.body).toContain("<!-- aidevteam:task:");

    // Audit github.issue_created written
    const createdAudit = await pool.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM audit_events WHERE action = 'github.issue_created' ORDER BY id DESC LIMIT 1",
    );
    expect(createdAudit.rows[0]?.metadata).toEqual({
      taskNumber: 1,
      repoId: REPO_MAIN_ID,
      issueNumber: createdIssue.number,
    });

    // 6. Calling create issue a 2nd time returns 200 with existing issue and makes ZERO GitHub calls
    fakeCalls = [];
    const secondRes = await api()
      .post("/projects/proj-issue-main/tasks/1/github-issue")
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin"))
      .send({ repoId: REPO_MAIN_ID })
      .expect(200);
    expect(secondRes.body).toEqual(createdIssue);
    expect(fakeCalls).toHaveLength(0);
  });

  it("returns 502 on GitHub 403 / rate_limited, saves nothing, and writes audit github.issue_create_failed", async () => {
    await api()
      .put("/projects/proj-issue-main/tasks/3/contract")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .send(sampleContract)
      .expect(200);
    await api()
      .post("/projects/proj-issue-main/tasks/3/contract/approve")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .expect(200);

    // 403 forbidden
    issueHandler = () =>
      new Response(JSON.stringify({ message: "Resource not accessible by integration" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });

    const err403 = await api()
      .post("/projects/proj-issue-main/tasks/3/github-issue")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .send({ repoId: REPO_MAIN_ID })
      .expect(502);
    expect(err403.body.message).toBe("forbidden");

    // 403 rate limited
    issueHandler = () =>
      new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
        status: 403,
        headers: {
          "content-type": "application/json",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "1796144400",
        },
      });

    const errRate = await api()
      .post("/projects/proj-issue-main/tasks/3/github-issue")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .send({ repoId: REPO_MAIN_ID })
      .expect(502);
    expect(errRate.body.message).toBe("rate_limited");

    // Nothing stored on task 3
    const row = await pool.query<{ github_issue_number: number | null }>(
      "SELECT github_issue_number FROM tasks WHERE org_id = $1 AND project_id = $2 AND number = 3",
      [orgAId, projMainId],
    );
    expect(row.rows[0]?.github_issue_number).toBeNull();

    // Audit written
    const failAudit = await pool.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM audit_events WHERE action = 'github.issue_create_failed' ORDER BY id DESC LIMIT 1",
    );
    expect(failAudit.rows[0]?.metadata).toEqual({
      taskNumber: 3,
      repoId: REPO_MAIN_ID,
      errorKind: "rate_limited",
    });

    issueHandler = defaultIssueHandler;
  });
});

describe("AC-5 Double-click / concurrency protection", () => {
  it("2 concurrent create-issue requests result in exactly 1 GitHub issue creation call and 1 issue in DB", async () => {
    await api()
      .put("/projects/proj-issue-main/tasks/2/contract")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .send(sampleContract)
      .expect(200);
    await api()
      .post("/projects/proj-issue-main/tasks/2/contract/approve")
      .set("Origin", ORIGIN)
      .set("Cookie", as("maint"))
      .expect(200);

    fakeCalls = [];
    let createIssueCallCount = 0;
    issueHandler = async () => {
      createIssueCallCount++;
      await new Promise((r) => setTimeout(r, 80));
      const num = ++nextIssueNumber;
      return new Response(
        JSON.stringify({
          id: 8000 + num,
          number: num,
          title: "Concurrent issue",
          state: "open",
          html_url: `https://github.com/example-org/repo-main/issues/${num}`,
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    };

    const [res1, res2] = await Promise.all([
      api()
        .post("/projects/proj-issue-main/tasks/2/github-issue")
        .set("Origin", ORIGIN)
        .set("Cookie", as("maint"))
        .send({ repoId: REPO_MAIN_ID }),
      api()
        .post("/projects/proj-issue-main/tasks/2/github-issue")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin"))
        .send({ repoId: REPO_MAIN_ID }),
    ]);

    expect([res1.status, res2.status].sort()).toEqual([200, 201]);
    expect(createIssueCallCount).toBe(1);
    expect(res1.body.number).toBe(res2.body.number);
    expect(res1.body.url).toBe(res2.body.url);

    const dbRes = await pool.query<{ github_issue_number: number | null }>(
      "SELECT github_issue_number FROM tasks WHERE org_id = $1 AND project_id = $2 AND number = 2",
      [orgAId, projMainId],
    );
    expect(dbRes.rows[0]?.github_issue_number).toBe(res1.body.number);

    issueHandler = defaultIssueHandler;
  });
});
