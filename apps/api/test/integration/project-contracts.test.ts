import { type INestApplication } from "@nestjs/common";
import {
  createPool,
  grantRole,
  migrateUp,
  seed,
  type Pool,
} from "@aidevteam/db";
import { canonicalContractSha256, type TaskContract } from "@aidevteam/contracts";
import { createHash, randomBytes } from "node:crypto";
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

let pool: Pool;
let app: INestApplication;
const tokens: Record<string, string> = {};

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
const send = (method: "get" | "post" | "put" | "delete", path: string, who: string) =>
  api()[method](path).set("Origin", ORIGIN).set("Cookie", as(who));

const makeContract = (objective: string): TaskContract => ({
  version: 1,
  objective,
  acceptanceCriteria: [
    { id: "AC-1", text: "List project contracts with status filter" },
    { id: "AC-2", text: "Reject stale expectedSha256 with 409" },
    { id: "AC-3", text: "Preserve backwards-compatible empty approve body" },
  ],
  allowedPaths: ["apps/api/**"],
  forbiddenPaths: ["deploy/**"],
  testCommands: [["pnpm", "--filter", "@aidevteam/api", "test"]],
  outOfScope: [],
  notes: null,
});

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  pool = createPool(url, { max: 5 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  for (const id of [900000001, 900000002, 900000003, 900000004]) {
    await pool.query(
      "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING",
      [id],
    );
  }

  await grantRole(pool, 900000001, "org-test-a", "org_admin");
  await grantRole(pool, 900000002, "org-test-a", "viewer");
  await grantRole(pool, 900000003, "org-test-a", "maintainer");
  await grantRole(pool, 900000004, "org-test-b", "org_admin");

  for (const [who, id] of [
    ["admin", 900000001],
    ["viewer", 900000002],
    ["maint", 900000003],
    ["adminB", 900000004],
  ] as const) {
    tokens[who] = await sessionFor(id);
  }

  app = await createApp({
    config: testConfig({ databaseUrl: url }),
    githubClient: noGithub,
    pool,
  });
  await app.init();

  // Project in org-test-a
  const p = await send("post", "/projects", "admin").send({
    slug: "proj-contracts",
    name: "Contracts Tab Project",
  });
  expect(p.status).toBe(201);

  // Task 1: pending contract with long objective (> 300 chars)
  const t1 = await send("post", "/projects/proj-contracts/tasks", "maint").send({
    title: "Task One Pending",
  });
  expect(t1.status).toBe(201);
  const longObj = "A".repeat(350);
  expect(
    (await send("put", `/projects/proj-contracts/tasks/${t1.body.number}/contract`, "maint").send(
      makeContract(longObj),
    )).status,
  ).toBe(200);

  // Task 2: approved contract
  const t2 = await send("post", "/projects/proj-contracts/tasks", "maint").send({
    title: "Task Two Approved",
  });
  expect(t2.status).toBe(201);
  expect(
    (await send("put", `/projects/proj-contracts/tasks/${t2.body.number}/contract`, "maint").send(
      makeContract("Approved objective"),
    )).status,
  ).toBe(200);
  expect(
    (await send("post", `/projects/proj-contracts/tasks/${t2.body.number}/contract/approve`, "maint")).status,
  ).toBe(200);

  // Task 3: stale contract (approved, then contract hash differs from approved sha256)
  const t3 = await send("post", "/projects/proj-contracts/tasks", "maint").send({
    title: "Task Three Stale",
  });
  expect(t3.status).toBe(201);
  expect(
    (await send("put", `/projects/proj-contracts/tasks/${t3.body.number}/contract`, "maint").send(
      makeContract("Stale objective"),
    )).status,
  ).toBe(200);
  expect(
    (await send("post", `/projects/proj-contracts/tasks/${t3.body.number}/contract/approve`, "maint")).status,
  ).toBe(200);
  await pool.query(
    `UPDATE tasks
        SET contract_approved_sha256 = $1
      WHERE number = $2
        AND project_id = (SELECT id FROM projects WHERE slug = 'proj-contracts')`,
    ["0".repeat(64), t3.body.number],
  );

  // Task 4: missing contract
  const t4 = await send("post", "/projects/proj-contracts/tasks", "maint").send({
    title: "Task Four Missing",
  });
  expect(t4.status).toBe(201);
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("UXR-17 Project Contracts Tab & Optimistic Approve", () => {
  it("viewer can read contracts list (200) but cannot approve (403)", async () => {
    const listRes = await send("get", "/projects/proj-contracts/contracts", "viewer");
    expect(listRes.status).toBe(200);
    expect(listRes.body.counts).toEqual({
      pending: 1,
      approved: 1,
      stale: 1,
      missing: 1,
      all: 4,
    });
    expect(listRes.body.items).toHaveLength(1);
    expect(listRes.body.items[0].number).toBe(1);
    expect(listRes.body.items[0].contractState).toBe("pending");
    expect(listRes.body.items[0].objective).toHaveLength(300);

    const approveRes = await send("post", "/projects/proj-contracts/tasks/1/contract/approve", "viewer");
    expect(approveRes.status).toBe(403);
  });

  it("returns 404 when accessing a project in another org", async () => {
    const res = await send("get", "/projects/proj-contracts/contracts", "adminB");
    expect(res.status).toBe(404);
  });

  it("filters by stale, approved, missing, and supports cursor pagination", async () => {
    const staleRes = await send("get", "/projects/proj-contracts/contracts?status=stale", "viewer");
    expect(staleRes.status).toBe(200);
    expect(staleRes.body.items).toHaveLength(1);
    expect(staleRes.body.items[0].number).toBe(3);
    expect(staleRes.body.items[0].contractState).toBe("stale");
    expect(staleRes.body.items[0].contractSha256).toBe(canonicalContractSha256(makeContract("Stale objective")));

    const missingRes = await send("get", "/projects/proj-contracts/contracts?status=missing", "viewer");
    expect(missingRes.status).toBe(200);
    expect(missingRes.body.items).toHaveLength(1);
    expect(missingRes.body.items[0].number).toBe(4);
    expect(missingRes.body.items[0].contractState).toBe("missing");
    expect(missingRes.body.items[0].contractSha256).toBeNull();

    const page1 = await send("get", "/projects/proj-contracts/contracts?status=all&limit=2", "viewer");
    expect(page1.status).toBe(200);
    expect(page1.body.items.map((x: { number: number }) => x.number)).toEqual([1, 2]);
    expect(page1.body.nextCursor).toBe("2");

    const page2 = await send("get", "/projects/proj-contracts/contracts?status=all&limit=2&cursor=2", "viewer");
    expect(page2.status).toBe(200);
    expect(page2.body.items.map((x: { number: number }) => x.number)).toEqual([3, 4]);
    expect(page2.body.nextCursor).toBeNull();
  });

  it("rejects approve with 400 when body has unknown fields", async () => {
    const res = await send("post", "/projects/proj-contracts/tasks/1/contract/approve", "maint").send({
      expectedSha256: "a".repeat(64),
      unknownField: true,
    });
    expect(res.status).toBe(400);
  });

  it("rejects approve with 409 contract_changed when expectedSha256 mismatches and leaves DB unchanged", async () => {
    const beforeDb = await pool.query<{ contract_approved_at: Date | null; contract_approved_sha256: string | null }>(
      `SELECT contract_approved_at, contract_approved_sha256
         FROM tasks
        WHERE number = 1
          AND project_id = (SELECT id FROM projects WHERE slug = 'proj-contracts')`,
    );
    expect(beforeDb.rows[0]!.contract_approved_at).toBeNull();

    const res = await send("post", "/projects/proj-contracts/tasks/1/contract/approve", "maint").send({
      expectedSha256: "f".repeat(64),
    });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe("contract_changed");

    const afterDb = await pool.query<{ contract_approved_at: Date | null; contract_approved_sha256: string | null }>(
      `SELECT contract_approved_at, contract_approved_sha256
         FROM tasks
        WHERE number = 1
          AND project_id = (SELECT id FROM projects WHERE slug = 'proj-contracts')`,
    );
    expect(afterDb.rows[0]!.contract_approved_at).toBeNull();
    expect(afterDb.rows[0]!.contract_approved_sha256).toBeNull();
  });

  it("approves when expectedSha256 matches, and still approves with empty body", async () => {
    const sha1 = canonicalContractSha256(makeContract("A".repeat(350)));
    const okWithSha = await send("post", "/projects/proj-contracts/tasks/1/contract/approve", "maint").send({
      expectedSha256: sha1,
    });
    expect(okWithSha.status).toBe(200);
    expect(okWithSha.body.approval.matchesCurrentContract).toBe(true);

    // Revoke and re-approve with no body (backwards compatibility)
    expect((await send("delete", "/projects/proj-contracts/tasks/1/contract/approve", "maint")).status).toBe(200);
    const okNoBody = await send("post", "/projects/proj-contracts/tasks/1/contract/approve", "maint");
    expect(okNoBody.status).toBe(200);
    expect(okNoBody.body.approval.matchesCurrentContract).toBe(true);
  });
});
