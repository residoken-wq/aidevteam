import type { INestApplication } from "@nestjs/common";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { OwnerInboxResponseSchema } from "@aidevteam/contracts";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { OwnerInboxController } from "../../src/owner-inbox/owner-inbox.controller";
import { testConfig } from "../helpers";

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

let pool: Pool;
let appNoRepo: INestApplication;
let appWithRepo: INestApplication;
const tokens: Record<string, string> = {};

let orgAId: string;
let orgBId: string;
let projAId: string;
let projBId: string;

const CONFIGURED_REPO = "example-org/inbox-repo-a";
const REPO_A_ID = 900008101;
const REPO_B_ID = 900008102;
const DIGEST_PENDING_A = `sha256:${"a".repeat(64)}`;
const DIGEST_APPROVED_A = `sha256:${"b".repeat(64)}`;
const DIGEST_PENDING_B = `sha256:${"c".repeat(64)}`;

async function sessionFor(githubUserId: number, activeOrgSlug?: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  let activeOrgId: string | null = null;
  if (activeOrgSlug) {
    const r = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1", [activeOrgSlug]);
    activeOrgId = r.rows[0]?.id ?? null;
  }
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id)
     SELECT id, $2, now() + interval '1 hour', $3 FROM users WHERE github_user_id = $1`,
    [githubUserId, createHash("sha256").update(token).digest(), activeOrgId],
  );
  return token;
}

const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
const apiNoRepo = () => request(appNoRepo.getHttpServer());
const apiWithRepo = () => request(appWithRepo.getHttpServer());

function buildCanonicalManifest(projectSlug: string, targetSha: string): string {
  return JSON.stringify({
    manifest_version: 1,
    project_slug: projectSlug,
    release_version: "0.2.0",
    kind: "release_train",
    target_sha: targetSha,
    images: [{ name: "api", ref: `ghcr.io/example-org/api@sha256:${"d".repeat(64)}` }],
    pipeline_runs: [{ workflow: "ci", run_id: "99001122" }],
    pull_requests: [1],
    migrations: [],
    rollback_plan: "Revert image tag.",
    policy_version: "1.0.1",
  });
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

  const orgRes = await pool.query<{ id: string; slug: string }>("SELECT id, slug FROM orgs");
  orgAId = orgRes.rows.find((r) => r.slug === "org-test-a")!.id;
  orgBId = orgRes.rows.find((r) => r.slug === "org-test-b")!.id;

  for (const id of [900000020, 900000021, 900000022, 900000023]) {
    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'inbox-test')", [id]);
    await pool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT (github_user_id) DO NOTHING",
      [id, `test-user-${id}`],
    );
  }

  await grantRole(pool, 900000020, "org-test-a", "viewer");
  await grantRole(pool, 900000021, "org-test-a", "maintainer");
  await grantRole(pool, 900000022, "org-test-b", "viewer");
  // 900000023 has no role in any org

  tokens.viewerA = await sessionFor(900000020, "org-test-a");
  tokens.maintA = await sessionFor(900000021, "org-test-a");
  tokens.viewerB = await sessionFor(900000022, "org-test-b");
  tokens.noRole = await sessionFor(900000023);

  projAId = (
    await pool.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 ORDER BY slug LIMIT 1", [orgAId])
  ).rows[0]!.id;
  projBId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-inbox-b', 'Proj Inbox B') RETURNING id",
      [orgBId],
    )
  ).rows[0]!.id;

  // Repos
  await pool.query(
    `INSERT INTO github_repositories (id, installation_id, full_name, private, archived, default_branch)
     VALUES ($1, 1001, $2, true, false, 'main'),
            ($3, 1002, 'example-org/inbox-repo-b', true, false, 'main')`,
    [REPO_A_ID, CONFIGURED_REPO, REPO_B_ID],
  );
  await pool.query(
    "INSERT INTO project_repositories (org_id, project_id, repo_id) VALUES ($1, $2, $3), ($4, $5, $6)",
    [orgAId, projAId, REPO_A_ID, orgBId, projBId, REPO_B_ID],
  );

  // Manifests: 1 pending in A, 1 approved in A, 1 pending in B
  await pool.query(
    `INSERT INTO release_manifests (
       org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id
     ) VALUES
       ($1, $2, $3, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '0.2.0', 'release_train', $4, 900000021),
       ($5, $6, $7, 'cccccccccccccccccccccccccccccccccccccccc', '0.2.1', 'release_train', $8, 900000022)`,
    [
      orgAId,
      projAId,
      DIGEST_PENDING_A,
      buildCanonicalManifest("proj-a", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
      orgBId,
      projBId,
      DIGEST_PENDING_B,
      buildCanonicalManifest("proj-inbox-b", "cccccccccccccccccccccccccccccccccccccccc"),
    ],
  );

  const approvedManifestId = (
    await pool.query<{ id: string }>(
      `INSERT INTO release_manifests (
         org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id
       ) VALUES ($1, $2, $3, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', '0.1.9', 'release_train', $4, 900000021)
       RETURNING id`,
      [orgAId, projAId, DIGEST_APPROVED_A, buildCanonicalManifest("proj-a", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")],
    )
  ).rows[0]!.id;

  await pool.query(
    `INSERT INTO release_approvals (
       org_id, project_id, manifest_id, environment, decision, target_sha, release_manifest_digest,
       pipeline_run_id, approver_github_user_id, source_comment_id, source_repo_id, source_comment_url, decided_at
     ) VALUES
       ($1, $2, $3, 'uat', 'approved', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', $4, 'TEST-1', 900000021, 5001, $5, $6, now()),
       ($1, $2, $3, 'production', 'approved', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', $4, 'TEST-1', 900000021, 5002, $5, $7, now())`,
    [
      orgAId,
      projAId,
      approvedManifestId,
      DIGEST_APPROVED_A,
      REPO_A_ID,
      `https://github.com/${CONFIGURED_REPO}/pull/1#issuecomment-5001`,
      `https://github.com/${CONFIGURED_REPO}/pull/1#issuecomment-5002`,
    ],
  );

  // Pull Requests:
  // A: open non-draft PR #10 with <script> in title (over 200 chars), open draft PR #11 (excluded), closed PR #12 (excluded)
  // B: open non-draft PR #20 (only visible to Org B)
  const longScriptTitle = `<script>alert("xss")</script> ${"x".repeat(220)}`;
  await pool.query(
    `INSERT INTO github_pull_requests (
       repo_id, number, gh_id, title, state, merged, draft, head_ref, head_sha, base_ref, base_sha, html_url, gh_updated_at
     ) VALUES
       ($1, 10, 700010, $2, 'open', false, false, 'feat/a', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'main', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', $3, now()),
       ($1, 11, 700011, 'Draft PR A', 'open', false, true, 'feat/draft', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'main', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', $4, now()),
       ($1, 12, 700012, 'Closed PR A', 'closed', false, false, 'feat/closed', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'main', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', $5, now()),
       ($6, 20, 700020, 'Org B Open PR', 'open', false, false, 'feat/b', 'cccccccccccccccccccccccccccccccccccccccc', 'main', 'dddddddddddddddddddddddddddddddddddddddd', 'https://github.com/example-org/inbox-repo-b/pull/20', now())`,
    [
      REPO_A_ID,
      longScriptTitle,
      `https://github.com/${CONFIGURED_REPO}/pull/10`,
      `https://github.com/${CONFIGURED_REPO}/pull/11`,
      `https://github.com/${CONFIGURED_REPO}/pull/12`,
      REPO_B_ID,
    ],
  );

  // Tasks:
  // A: task #101 with unapproved contract (included), task #102 with approved contract (excluded), task #103 without contract (excluded)
  // B: task #201 with unapproved contract (only Org B)
  const validContract = JSON.stringify({
    version: 1,
    objective: "Test contract",
    acceptanceCriteria: [{ id: "AC-1", text: "Works" }],
    allowedPaths: ["apps/api/**"],
    forbiddenPaths: [],
    testCommands: [["pnpm", "test"]],
    outOfScope: [],
  });
  const approverUserId = (
    await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = 900000021")
  ).rows[0]!.id;

  const taskA1Id = (
    await pool.query<{ id: string }>(
      `INSERT INTO tasks (org_id, project_id, number, title, status, contract)
       VALUES ($1, $2, 101, 'Task A Pending Contract', 'BACKLOG', $3::jsonb)
       RETURNING id`,
      [orgAId, projAId, validContract],
    )
  ).rows[0]!.id;

  await pool.query(
    `INSERT INTO tasks (org_id, project_id, number, title, status, contract, contract_approved_at, contract_approved_by, contract_approved_sha256)
     VALUES ($1, $2, 102, 'Task A Approved Contract', 'BACKLOG', $3::jsonb, now(), $4, $5)`,
    [orgAId, projAId, validContract, approverUserId, "e".repeat(64)],
  );

  await pool.query(
    `INSERT INTO tasks (org_id, project_id, number, title, status)
     VALUES ($1, $2, 103, 'Task A No Contract', 'BACKLOG')`,
    [orgAId, projAId],
  );

  const taskB1Id = (
    await pool.query<{ id: string }>(
      `INSERT INTO tasks (org_id, project_id, number, title, status, contract)
       VALUES ($1, $2, 201, 'Task B Pending Contract', 'BACKLOG', $3::jsonb)
       RETURNING id`,
      [orgBId, projBId, validContract],
    )
  ).rows[0]!.id;

  // Escalations: 1 open in Org A, 1 open in Org B
  const reviewAId = (
    await pool.query<{ id: string }>(
      `INSERT INTO pr_reviews (org_id, project_id, task_id, repo_id, pr_number, head_sha, base_sha, status, verdict, requested_by)
       VALUES ($1, $2, $3, $4, 10, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'completed', 'CHANGES_REQUIRED', $5)
       RETURNING id`,
      [orgAId, projAId, taskA1Id, REPO_A_ID, approverUserId],
    )
  ).rows[0]!.id;

  await pool.query(
    `INSERT INTO fix_loop_escalations (org_id, task_id, repo_id, pr_number, review_id, reason)
     VALUES ($1, $2, $3, 10, $4, 'max_attempts')`,
    [orgAId, taskA1Id, REPO_A_ID, reviewAId],
  );

  const userBId = (
    await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = 900000022")
  ).rows[0]!.id;
  const reviewBId = (
    await pool.query<{ id: string }>(
      `INSERT INTO pr_reviews (org_id, project_id, task_id, repo_id, pr_number, head_sha, base_sha, status, verdict, requested_by)
       VALUES ($1, $2, $3, $4, 20, 'cccccccccccccccccccccccccccccccccccccccc', 'dddddddddddddddddddddddddddddddddddddddd', 'completed', 'INCONCLUSIVE', $5)
       RETURNING id`,
      [orgBId, projBId, taskB1Id, REPO_B_ID, userBId],
    )
  ).rows[0]!.id;

  await pool.query(
    `INSERT INTO fix_loop_escalations (org_id, task_id, repo_id, pr_number, review_id, reason)
     VALUES ($1, $2, $3, 20, $4, 'review_inconclusive')`,
    [orgBId, taskB1Id, REPO_B_ID, reviewBId],
  );

  appNoRepo = await createApp({
    config: testConfig({ approvalRepo: null }),
    pool,
    githubClient: noGithub,
  });
  await appNoRepo.init();

  appWithRepo = await createApp({
    config: testConfig({ approvalRepo: CONFIGURED_REPO }),
    pool,
    githubClient: noGithub,
  });
  await appWithRepo.init();
});

afterAll(async () => {
  await appNoRepo?.close();
  await appWithRepo?.close();
  await pool?.end();
});

describe("OPS-05 OwnerInboxController read-only guarantees", () => {
  it("exposes only GET methods on OwnerInboxController", () => {
    const controllerPath = Reflect.getMetadata(PATH_METADATA, OwnerInboxController);
    expect(controllerPath).toBe("owner-inbox");

    const prototype = OwnerInboxController.prototype as unknown as Record<string, unknown>;
    const propertyNames = Object.getOwnPropertyNames(prototype).filter((p) => p !== "constructor");
    expect(propertyNames.length).toBeGreaterThan(0);
    for (const prop of propertyNames) {
      const fn = prototype[prop];
      if (typeof fn === "function") {
        expect(Reflect.getMetadata(METHOD_METADATA, fn)).toBe(RequestMethod.GET);
      }
    }
  });

  it.each(["post", "patch", "delete", "put"] as const)(
    "returns 404 for %s /owner-inbox",
    async (method) => {
      await apiNoRepo()[method]("/owner-inbox").set("Cookie", as("maintA")).expect(404);
    },
  );
});

describe("OPS-05 GET /owner-inbox", () => {
  it("1. strictly isolates releases, PRs, task contracts, and escalations between orgs", async () => {
    const resA = await apiWithRepo().get("/owner-inbox").set("Cookie", as("viewerA")).expect(200);
    const parsedA = OwnerInboxResponseSchema.parse(resA.body);

    expect(parsedA.releases.count).toBe(1);
    expect(parsedA.releases.items.map((r) => r.digest)).toEqual([DIGEST_PENDING_A]);

    expect(parsedA.pullRequests.count).toBe(parsedA.pullRequests.items.length);
    const prNumsA = parsedA.pullRequests.items.map((p) => `${p.repoId}:${p.number}`);
    expect(prNumsA).toContain(`${REPO_A_ID}:10`);
    expect(prNumsA).not.toContain(`${REPO_A_ID}:11`);
    expect(prNumsA).not.toContain(`${REPO_A_ID}:12`);
    expect(prNumsA).not.toContain(`${REPO_B_ID}:20`);

    expect(parsedA.taskContracts.count).toBe(1);
    expect(parsedA.taskContracts.items[0]!.number).toBe(101);

    expect(parsedA.escalations.count).toBe(1);
    expect(parsedA.escalations.items[0]!.prNumber).toBe(10);
    expect(parsedA.totalCount).toBe(
      parsedA.releases.count +
        parsedA.pullRequests.count +
        parsedA.taskContracts.count +
        parsedA.escalations.count,
    );

    const resB = await apiWithRepo().get("/owner-inbox").set("Cookie", as("viewerB")).expect(200);
    const parsedB = OwnerInboxResponseSchema.parse(resB.body);

    expect(parsedB.releases.items.map((r) => r.digest)).toEqual([DIGEST_PENDING_B]);
    expect(parsedB.pullRequests.items.map((p) => p.number)).toEqual([20]);
    expect(parsedB.taskContracts.items.map((t) => t.number)).toEqual([201]);
    expect(parsedB.escalations.items.map((e) => e.prNumber)).toEqual([20]);
  });

  it("2. enforces 401 unauthenticated, 403 no role, 200 viewer", async () => {
    await apiNoRepo().get("/owner-inbox").expect(401);
    await apiNoRepo().get("/owner-inbox").set("Cookie", as("noRole")).expect(403);
    await apiNoRepo().get("/owner-inbox").set("Cookie", as("viewerA")).expect(200);
  });

  it("4. sets approveLink.url = null while keeping command when APPROVAL_REPO is unset", async () => {
    const resA = await apiNoRepo().get("/owner-inbox").set("Cookie", as("viewerA")).expect(200);
    const parsedA = OwnerInboxResponseSchema.parse(resA.body);
    expect(parsedA.releases.items[0]!.approveLink).toEqual({
      url: null,
      command: `/approve-production ${DIGEST_PENDING_A}`,
    });

    const pendingRes = await apiNoRepo().get("/approvals/pending-releases").set("Cookie", as("viewerA")).expect(200);
    const pendingItem = pendingRes.body.items.find((i: { digest: string }) => i.digest === DIGEST_PENDING_A);
    expect(pendingItem.approveLink).toEqual({
      url: null,
      command: `/approve-production ${DIGEST_PENDING_A}`,
    });
  });

  it("6. returns PR title with <script> verbatim (plain text) truncated to 200 chars", async () => {
    const resA = await apiNoRepo().get("/owner-inbox").set("Cookie", as("viewerA")).expect(200);
    const pr = resA.body.pullRequests.items.find(
      (p: { repoId: number; number: number }) => p.repoId === REPO_A_ID && p.number === 10,
    );
    expect(pr).toBeDefined();
    expect(pr.title.length).toBe(200);
    expect(pr.title.startsWith('<script>alert("xss")</script>')).toBe(true);
  });
});
