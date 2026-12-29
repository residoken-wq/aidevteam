import type { INestApplication } from "@nestjs/common";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import {
  ApprovalQueuesResponseSchema,
  RELEASE_POLICY_V1_0_3_FIXTURE,
  RELEASE_POLICY_V1_0_4_FIXTURE,
  computeReleaseManifestDigest,
  type ReleaseManifestV1,
} from "@aidevteam/contracts";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import { ApprovalsController } from "../../src/approvals/approvals.controller";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { testConfig } from "../helpers";

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

const CONFIGURED_REPO = "aidev-org/aidev-repo";

let pool: Pool;
let app: INestApplication;
const tokens: Record<string, string> = {};

let orgAId: string;
let orgBId: string;

let approvalA1Id: string;
let approvalA2Id: string;
let approvalB1Id: string;
let approvalDiffRepoId: string;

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
const api = () => request(app.getHttpServer());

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

  // Additional fake test users
  for (const id of [900000010, 900000011, 900000012, 900000013, 900000014]) {
    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake-approval-test')", [id]);
    await pool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT (github_user_id) DO NOTHING",
      [id, `user-${id}`],
    );
  }

  // Roles in org-test-a
  await grantRole(pool, 900000010, "org-test-a", "viewer");
  await grantRole(pool, 900000011, "org-test-a", "maintainer");
  await grantRole(pool, 900000012, "org-test-a", "org_admin");
  // 900000013 has role only in org-test-b
  await grantRole(pool, 900000013, "org-test-b", "viewer");
  // 900000014 has no role in any org

  tokens.viewerA = await sessionFor(900000010, "org-test-a");
  tokens.maintA = await sessionFor(900000011, "org-test-a");
  tokens.adminA = await sessionFor(900000012, "org-test-a");
  tokens.userBOnly = await sessionFor(900000013, "org-test-b");
  tokens.noRole = await sessionFor(900000014);

  // Seed projects and manifests for Org A and Org B
  const projARes = await pool.query<{ id: string }>(
    "SELECT id FROM projects WHERE org_id = $1 ORDER BY slug LIMIT 1",
    [orgAId],
  );
  const projAId = projARes.rows[0]!.id;
  const projBRes = await pool.query<{ id: string }>(
    "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-approvals-b', 'Proj Approvals B') RETURNING id",
    [orgBId],
  );
  const projBId = projBRes.rows[0]!.id;

  const manifestAId = (
    await pool.query<{ id: string }>(
      `INSERT INTO release_manifests (
         org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id
       ) VALUES ($1, $2, 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
         '0123456789abcdef0123456789abcdef01234567', '0.1.0', 'release_train', $3, 900000099) RETURNING id`,
      [
        orgAId,
        projAId,
        JSON.stringify({
          manifest_version: 1,
          project_slug: "proj-a",
          release_version: "0.1.0",
          kind: "release_train",
          target_sha: "0123456789abcdef0123456789abcdef01234567",
          images: [{ name: "api", ref: `ghcr.io/example-org/api@sha256:${"a".repeat(64)}` }],
          pipeline_runs: [{ workflow: "ci", run_id: "12345678" }],
          pull_requests: [10, 11],
          migrations: ["0032_release_approval_receipts"],
          rollback_plan: "Roll back to previous image.",
          policy_version: "1.0.1",
        }),
      ],
    )
  ).rows[0]!.id;

  const manifestBId = (
    await pool.query<{ id: string }>(
      `INSERT INTO release_manifests (
         org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id
       ) VALUES ($1, $2, 'sha256:1123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
         '0123456789abcdef0123456789abcdef01234570', '0.1.0', 'release_train', $3, 900000099) RETURNING id`,
      [
        orgBId,
        projBId,
        JSON.stringify({
          manifest_version: 1,
          project_slug: "proj-approvals-b",
          release_version: "0.1.0",
          kind: "release_train",
          target_sha: "0123456789abcdef0123456789abcdef01234570",
          images: [{ name: "api", ref: `ghcr.io/example-org/api@sha256:${"b".repeat(64)}` }],
          pipeline_runs: [{ workflow: "ci", run_id: "87654321" }],
          pull_requests: [20],
          migrations: [],
          rollback_plan: "Roll back B.",
          policy_version: "1.0.1",
        }),
      ],
    )
  ).rows[0]!.id;

  // Insert seed approvals
  // 1. In Org A: uat, approved, matching configured repo
  const insA1 = await pool.query<{ id: string }>(
    `INSERT INTO release_approvals (
       org_id, project_id, manifest_id, environment, decision, target_sha, release_manifest_digest,
       pipeline_run_id, approver_github_user_id, source_comment_id, source_repo_id, source_comment_url, decided_at
     ) VALUES (
       $1, $2, $3, 'uat', 'approved', '0123456789abcdef0123456789abcdef01234567',
       'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
       'TEST-run-001', 900000099, 1001, 9000000901, 'https://github.com/${CONFIGURED_REPO}/pull/10#issuecomment-1001',
       '2026-11-27T10:00:00.000Z'
     ) RETURNING id`,
    [orgAId, projAId, manifestAId],
  );
  approvalA1Id = insA1.rows[0]!.id;

  // 2. In Org A: production, rejected, matching configured repo, later decided_at
  const insA2 = await pool.query<{ id: string }>(
    `INSERT INTO release_approvals (
       org_id, project_id, manifest_id, environment, decision, target_sha, release_manifest_digest,
       pipeline_run_id, approver_github_user_id, source_comment_id, source_repo_id, source_comment_url, decided_at
     ) VALUES (
       $1, $2, $3, 'production', 'rejected', '0123456789abcdef0123456789abcdef01234568',
       'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
       'TEST-run-002', 900000099, 1002, 9000000901, 'https://github.com/${CONFIGURED_REPO}/pull/11#issuecomment-1002',
       '2026-11-27T11:00:00.000Z'
     ) RETURNING id`,
    [orgAId, projAId, manifestAId],
  );
  approvalA2Id = insA2.rows[0]!.id;

  // 3. In Org A: different repo URL
  const insDiffRepo = await pool.query<{ id: string }>(
    `INSERT INTO release_approvals (
       org_id, project_id, manifest_id, environment, decision, target_sha, release_manifest_digest,
       pipeline_run_id, approver_github_user_id, source_comment_id, source_repo_id, source_comment_url, decided_at
     ) VALUES (
       $1, $2, $3, 'uat', 'approved', '0123456789abcdef0123456789abcdef01234569',
       'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
       'TEST-run-003', 900000099, 1003, 9000000902, 'https://github.com/different-org/different-repo/pull/12#issuecomment-1003',
       '2026-11-27T09:00:00.000Z'
     ) RETURNING id`,
    [orgAId, projAId, manifestAId],
  );
  approvalDiffRepoId = insDiffRepo.rows[0]!.id;

  // 4. In Org B: uat, approved
  const insB1 = await pool.query<{ id: string }>(
    `INSERT INTO release_approvals (
       org_id, project_id, manifest_id, environment, decision, target_sha, release_manifest_digest,
       pipeline_run_id, approver_github_user_id, source_comment_id, source_repo_id, source_comment_url, decided_at
     ) VALUES (
       $1, $2, $3, 'uat', 'approved', '0123456789abcdef0123456789abcdef01234570',
       'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
       'TEST-run-004', 900000099, 2001, 9000000901, 'https://github.com/${CONFIGURED_REPO}/pull/20#issuecomment-2001',
       '2026-11-27T12:00:00.000Z'
     ) RETURNING id`,
    [orgBId, projBId, manifestBId],
  );
  approvalB1Id = insB1.rows[0]!.id;

  app = await createApp({
    config: testConfig({ approvalRepo: CONFIGURED_REPO }),
    pool,
    githubClient: noGithub,
  });
  await app.init();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe("AC-1 Read-only controller & route inspection", () => {
  it("proves ApprovalsController only exposes GET methods via NestJS reflection", () => {
    const controllerPath = Reflect.getMetadata(PATH_METADATA, ApprovalsController);
    expect(controllerPath).toBe("approvals");

    const prototype = ApprovalsController.prototype as unknown as Record<string, unknown>;
    const propertyNames = Object.getOwnPropertyNames(prototype).filter((p) => p !== "constructor");

    expect(propertyNames.length).toBeGreaterThan(0);
    for (const prop of propertyNames) {
      const fn = prototype[prop];
      if (typeof fn === "function") {
        const methodMetadata = Reflect.getMetadata(METHOD_METADATA, fn);
        // RequestMethod.GET is 0 in NestJS
        expect(methodMetadata).toBe(RequestMethod.GET);
      }
    }
  });

  it("proves Express router has only GET routes for /approvals", () => {
    interface ExpressLayer {
      route?: {
        path: string;
        methods: Record<string, boolean>;
      };
    }
    interface ExpressAppLike {
      router?: { stack?: ExpressLayer[] };
      _router?: { stack?: ExpressLayer[] };
    }
    const expressApp = app.getHttpAdapter().getInstance() as ExpressAppLike;
    const server = app.getHttpServer() as { _events?: { request?: ExpressAppLike } };
    const router = expressApp.router ?? expressApp._router ?? server._events?.request?.router ?? server._events?.request?._router;

    expect(router).toBeDefined();
    expect(router?.stack).toBeDefined();

    const approvalRoutes: Array<{ path: string; methods: string[] }> = [];

    for (const layer of router?.stack ?? []) {
      if (layer.route && typeof layer.route.path === "string" && layer.route.path.startsWith("/approvals")) {
        approvalRoutes.push({
          path: layer.route.path,
          methods: Object.keys(layer.route.methods),
        });
      }
    }

    expect(approvalRoutes.length).toBeGreaterThan(0);
    for (const route of approvalRoutes) {
      expect(route.methods).toEqual(["get"]);
    }
  });

  it.each(["post", "patch", "delete", "put"] as const)(
    "returns 404 for %s /approvals, %s /approvals/pending-releases, %s /approvals/queues, and %s /approvals/:id",
    async (method) => {
      await api()[method]("/approvals").set("Cookie", as("maintA")).expect(404);
      await api()[method]("/approvals/pending-releases").set("Cookie", as("maintA")).expect(404);
      await api()[method]("/approvals/queues").set("Cookie", as("maintA")).expect(404);
      await api()[method](`/approvals/${approvalA1Id}`).set("Cookie", as("maintA")).expect(404);
    },
  );
});

describe("AC-3 Safe comment URL and APPROVAL_REPO integration", () => {
  it("shows sourceCommentUrl when APPROVAL_REPO matches the record URL", async () => {
    const res = await api().get(`/approvals/${approvalA1Id}`).set("Cookie", as("viewerA")).expect(200);
    expect(res.body.sourceCommentUrl).toBe(`https://github.com/${CONFIGURED_REPO}/pull/10#issuecomment-1001`);
  });

  it("sets sourceCommentUrl to null when the record URL repo does not match APPROVAL_REPO", async () => {
    const res = await api().get(`/approvals/${approvalDiffRepoId}`).set("Cookie", as("viewerA")).expect(200);
    expect(res.body.sourceCommentUrl).toBeNull();
  });
});

describe("AC-4 Org scoping, RBAC and query parameters", () => {
  it("strictly scopes approvals to the session's active org in list and get", async () => {
    // Org A listing should include A1, A2, diffRepo, but NOT B1
    const resA = await api().get("/approvals").set("Cookie", as("maintA")).expect(200);
    const idsA = resA.body.items.map((i: { id: string }) => i.id);
    expect(idsA).toContain(approvalA1Id);
    expect(idsA).toContain(approvalA2Id);
    expect(idsA).toContain(approvalDiffRepoId);
    expect(idsA).not.toContain(approvalB1Id);

    // User in Org A querying Org B's approval returns 404
    await api().get(`/approvals/${approvalB1Id}`).set("Cookie", as("maintA")).expect(404);

    // User in Org B querying Org B's approval gets 200
    const resB = await api().get(`/approvals/${approvalB1Id}`).set("Cookie", as("userBOnly")).expect(200);
    expect(resB.body.id).toBe(approvalB1Id);
  });

  it("returns 404 approval_not_found for non-UUID id", async () => {
    const res = await api().get("/approvals/not-a-valid-uuid").set("Cookie", as("viewerA")).expect(404);
    expect(res.body.message).toBe("approval_not_found");
  });

  it("enforces authentication and RBAC permissions", async () => {
    // No session -> 401
    await api().get("/approvals").expect(401);
    await api().get(`/approvals/${approvalA1Id}`).expect(401);

    // User without role in active org -> 403
    await api().get("/approvals").set("Cookie", as("noRole")).expect(403);
    await api().get(`/approvals/${approvalA1Id}`).set("Cookie", as("noRole")).expect(403);

    // Viewer, maintainer, org_admin all have approval:read -> 200
    await api().get("/approvals").set("Cookie", as("viewerA")).expect(200);
    await api().get("/approvals").set("Cookie", as("maintA")).expect(200);
    await api().get("/approvals").set("Cookie", as("adminA")).expect(200);
  });

  it("filters by environment and orders by decided_at DESC, id DESC", async () => {
    const resUat = await api().get("/approvals?environment=uat").set("Cookie", as("viewerA")).expect(200);
    expect(resUat.body.items.every((i: { environment: string }) => i.environment === "uat")).toBe(true);
    expect(resUat.body.items.some((i: { id: string }) => i.id === approvalA1Id)).toBe(true);
    expect(resUat.body.items.some((i: { id: string }) => i.id === approvalA2Id)).toBe(false);

    const resProd = await api().get("/approvals?environment=production").set("Cookie", as("viewerA")).expect(200);
    expect(resProd.body.items.every((i: { environment: string }) => i.environment === "production")).toBe(true);
    expect(resProd.body.items.some((i: { id: string }) => i.id === approvalA2Id)).toBe(true);

    // Sorting check: A2 (decided at 11:00) should appear before A1 (decided at 10:00)
    const resAll = await api().get("/approvals").set("Cookie", as("viewerA")).expect(200);
    const ids = resAll.body.items.map((i: { id: string }) => i.id);
    expect(ids.indexOf(approvalA2Id)).toBeLessThan(ids.indexOf(approvalA1Id));
  });

  it("handles pagination (limit and offset) and rejects invalid query values with 422", async () => {
    const resPaged = await api().get("/approvals?limit=1&offset=1").set("Cookie", as("viewerA")).expect(200);
    expect(resPaged.body.limit).toBe(1);
    expect(resPaged.body.offset).toBe(1);
    expect(resPaged.body.items.length).toBe(1);

    await api().get("/approvals?limit=0").set("Cookie", as("viewerA")).expect(422);
    await api().get("/approvals?limit=101").set("Cookie", as("viewerA")).expect(422);
    await api().get("/approvals?offset=-1").set("Cookie", as("viewerA")).expect(422);
    await api().get("/approvals?environment=invalid").set("Cookie", as("viewerA")).expect(422);
  });
});

describe("OPS-05 GET /approvals/pending-releases", () => {
  it("enforces 401/403/200 and strictly scopes manifests by org", async () => {
    await api().get("/approvals/pending-releases").expect(401);
    await api().get("/approvals/pending-releases").set("Cookie", as("noRole")).expect(403);

    const resA = await api().get("/approvals/pending-releases").set("Cookie", as("viewerA")).expect(200);
    expect(resA.body.items).toHaveLength(1);
    expect(resA.body.items[0]).toMatchObject({
      digest: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      releaseVersion: "0.1.0",
      kind: "release_train",
      invalid: false,
      status: "rejected",
      approveLink: null,
      pipelineRuns: [
        {
          workflow: "ci",
          runId: "12345678",
          url: `https://github.com/${CONFIGURED_REPO}/actions/runs/12345678`,
        },
      ],
    });
    expect(resA.body.items[0].approvals).toHaveLength(3);

    const resB = await api().get("/approvals/pending-releases").set("Cookie", as("userBOnly")).expect(200);
    expect(resB.body.items).toHaveLength(1);
    expect(resB.body.items[0]).toMatchObject({
      digest: "sha256:1123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      projectSlug: "proj-approvals-b",
      status: "waiting_production",
      invalid: false,
    });
    expect(resB.body.items[0].approveLink).toEqual({
      url: `https://github.com/${CONFIGURED_REPO}/pulls?q=${encodeURIComponent("sha256:1123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")}`,
      command: "/approve-production sha256:1123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    });
  });

  it("returns invalid: true without 500 when canonical_json is malformed", async () => {
    const projBId = (
      await pool.query<{ id: string }>("SELECT id FROM projects WHERE slug = 'proj-approvals-b'")
    ).rows[0]!.id;

    // Temporarily bypass append-only trigger to corrupt canonical_json like P6-02 test
    await pool.query("ALTER TABLE release_manifests DISABLE TRIGGER release_manifests_no_update_delete");
    let corruptedId = "";
    try {
      const ins = await pool.query<{ id: string }>(
        `INSERT INTO release_manifests (
           org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id
         ) VALUES ($1, $2, 'sha256:2223456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
           '0123456789abcdef0123456789abcdef01234571', '0.1.1', 'release_train', '{bad-json', 900000099)
         RETURNING id`,
        [orgBId, projBId],
      );
      corruptedId = ins.rows[0]!.id;

      const resB = await api().get("/approvals/pending-releases").set("Cookie", as("userBOnly")).expect(200);
      const corrupted = resB.body.items.find((i: { id: string }) => i.id === corruptedId);
      expect(corrupted).toBeDefined();
      expect(corrupted.invalid).toBe(true);
      expect(corrupted.images).toEqual([]);
      expect(corrupted.pipelineRuns).toEqual([]);
      expect(corrupted.rollbackPlan).toBeNull();
      expect(corrupted.approveLink).toBeNull();
    } finally {
      if (corruptedId) {
        await pool.query("DELETE FROM release_manifests WHERE id = $1", [corruptedId]);
      }
      await pool.query("ALTER TABLE release_manifests ENABLE TRIGGER release_manifests_no_update_delete");
    }
  });
});

describe("P6-06b GET /approvals/queues", () => {
  const REPO_POLICY_PATH = path.resolve(__dirname, "../../../../policies/approval-policy.yaml");
  const SECRET_JUSTIFICATION_MARKER = "TEST_JUSTIFICATION_SECRET_MARKER";
  const SECRET_EVIDENCE_MARKER = "TEST_EVIDENCE_SECRET_MARKER";

  let queueApp: INestApplication;
  let unconfiguredPolicyApp: INestApplication;

  const qApi = () => request(queueApp.getHttpServer());

  let projAId: string;
  let projASlug: string;
  let projBId: string;
  let validManifestDigest: string;
  let expiredManifestDigest: string;

  beforeAll(async () => {
    const projARes = await pool.query<{ id: string; slug: string }>(
      "SELECT id, slug FROM projects WHERE org_id = $1 ORDER BY slug LIMIT 1",
      [orgAId],
    );
    projAId = projARes.rows[0]!.id;
    projASlug = projARes.rows[0]!.slug;
    projBId = (
      await pool.query<{ id: string }>(
        "SELECT id FROM projects WHERE org_id = $1 AND slug = 'proj-approvals-b' LIMIT 1",
        [orgBId],
      )
    ).rows[0]!.id;

    const approverId = RELEASE_POLICY_V1_0_3_FIXTURE.approval_channel.allowed_approver_user_ids[0]!;

    // 1. Valid 1.0.3 manifest in Org A (fresh production approval within 120m TTL)
    const validManifest: ReleaseManifestV1 = {
      manifest_version: 1,
      project_slug: projASlug,
      release_version: "0.2.0",
      kind: "release_train",
      target_sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      images: [{ name: "api", ref: `ghcr.io/example-org/api@sha256:${"c".repeat(64)}` }],
      pipeline_runs: [{ workflow: "ci", run_id: "900000011" }],
      pull_requests: [101],
      migrations: [],
      rollback_plan: "Roll back to previous version.",
      policy_version: "1.0.3",
    };
    validManifestDigest = computeReleaseManifestDigest(validManifest);

    const validManifestId = (
      await pool.query<{ id: string }>(
        `INSERT INTO release_manifests (
           org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id
         ) VALUES ($1, $2, $3, $4, '0.2.0', 'release_train', $5, 900000099)
         RETURNING id`,
        [orgAId, projAId, validManifestDigest, validManifest.target_sha, JSON.stringify(validManifest)],
      )
    ).rows[0]!.id;

    await pool.query(
      `INSERT INTO release_approvals (
         org_id, project_id, manifest_id, environment, decision, target_sha, release_manifest_digest,
         pipeline_run_id, approver_github_user_id, source_comment_id, source_repo_id, source_comment_url, decided_at
       ) VALUES (
         $1, $2, $3, 'production', 'approved', $4, $5,
         '900000011', $6, 900001001, 9000000901, $7, now() - interval '10 minutes'
       )`,
      [
        orgAId,
        projAId,
        validManifestId,
        validManifest.target_sha,
        validManifestDigest,
        approverId,
        `https://github.com/${CONFIGURED_REPO}/pull/101#issuecomment-900001001`,
      ],
    );

    // 2. Expired 1.0.3 manifest in Org A (decided 4 hours ago > 120m TTL)
    const expiredManifest: ReleaseManifestV1 = {
      manifest_version: 1,
      project_slug: projASlug,
      release_version: "0.1.9",
      kind: "release_train",
      target_sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      images: [{ name: "api", ref: `ghcr.io/example-org/api@sha256:${"d".repeat(64)}` }],
      pipeline_runs: [{ workflow: "ci", run_id: "900000012" }],
      pull_requests: [100],
      migrations: [],
      rollback_plan: "Roll back expired.",
      policy_version: "1.0.3",
    };
    expiredManifestDigest = computeReleaseManifestDigest(expiredManifest);

    const expiredManifestId = (
      await pool.query<{ id: string }>(
        `INSERT INTO release_manifests (
           org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id
         ) VALUES ($1, $2, $3, $4, '0.1.9', 'release_train', $5, 900000099)
         RETURNING id`,
        [orgAId, projAId, expiredManifestDigest, expiredManifest.target_sha, JSON.stringify(expiredManifest)],
      )
    ).rows[0]!.id;

    await pool.query(
      `INSERT INTO release_approvals (
         org_id, project_id, manifest_id, environment, decision, target_sha, release_manifest_digest,
         pipeline_run_id, approver_github_user_id, source_comment_id, source_repo_id, source_comment_url, decided_at
       ) VALUES (
         $1, $2, $3, 'production', 'approved', $4, $5,
         '900000012', $6, 900001002, 9000000901, $7, now() - interval '4 hours'
       )`,
      [
        orgAId,
        projAId,
        expiredManifestId,
        expiredManifest.target_sha,
        expiredManifestDigest,
        approverId,
        `https://github.com/${CONFIGURED_REPO}/pull/100#issuecomment-900001002`,
      ],
    );

    // 3. Release trains:
    // - Org A recent (today) with attached manifest
    // - Org A old (20 days ago -> must be excluded by 14-day window)
    // - Org B recent (must not leak to Org A)
    await pool.query(
      `INSERT INTO release_trains (org_id, project_id, train_date, state, opened_by_github_user_id)
       VALUES ($1, $2, CURRENT_DATE, 'open', 900000099)`,
      [orgAId, projAId],
    );
    await pool.query(
      `UPDATE release_trains
          SET state = 'manifest_attached', manifest_id = $3
        WHERE org_id = $1 AND project_id = $2 AND train_date = CURRENT_DATE`,
      [orgAId, projAId, validManifestId],
    );
    await pool.query(
      `INSERT INTO release_trains (org_id, project_id, train_date, state, opened_by_github_user_id)
       VALUES ($1, $2, (CURRENT_DATE - INTERVAL '20 days')::date, 'open', 900000099)`,
      [orgAId, projAId],
    );
    await pool.query(
      `INSERT INTO release_trains (org_id, project_id, train_date, state, opened_by_github_user_id)
       VALUES ($1, $2, CURRENT_DATE, 'open', 900000099)`,
      [orgBId, projBId],
    );

    // 4. Hotfixes:
    // - Org A open hotfix (INCIDENT_CONFIRMED -> HOTFIX_BRANCH) with secret markers in justification & evidence
    // - Org A closed hotfix (CANCELLED) -> must not be returned
    // - Org B open hotfix -> must not leak to Org A
    const openHotfixAId = (
      await pool.query<{ id: string }>(
        `INSERT INTO hotfixes (
           org_id, project_id, incident_id, severity, severity_justification, state, opened_by_github_user_id
         ) VALUES ($1, $2, 'INC-20261206-001', 'SEV1', $3, 'INCIDENT_CONFIRMED', 900000099)
         RETURNING id`,
        [orgAId, projAId, `Urgent outage ${SECRET_JUSTIFICATION_MARKER} requiring hotfix.`],
      )
    ).rows[0]!.id;

    await pool.query(
      `INSERT INTO hotfix_events (
         org_id, project_id, hotfix_id, from_state, to_state, actor_github_user_id, evidence
       ) VALUES ($1, $2, $3, NULL, 'INCIDENT_CONFIRMED', 900000099, $4::jsonb)`,
      [
        orgAId,
        projAId,
        openHotfixAId,
        JSON.stringify({ severity_justification: SECRET_JUSTIFICATION_MARKER }),
      ],
    );

    await pool.query(
      `UPDATE hotfixes
          SET state = 'HOTFIX_BRANCH', branch_name = 'hotfix/INC-20261206-001-fix'
        WHERE id = $1`,
      [openHotfixAId],
    );

    await pool.query(
      `INSERT INTO hotfix_events (
         org_id, project_id, hotfix_id, from_state, to_state, actor_github_user_id, evidence
       ) VALUES ($1, $2, $3, 'INCIDENT_CONFIRMED', 'HOTFIX_BRANCH', 900000099, $4::jsonb)`,
      [orgAId, projAId, openHotfixAId, JSON.stringify({ branch_name: SECRET_EVIDENCE_MARKER })],
    );

    // Closed (CANCELLED) hotfix in Org A
    const closedHotfixAId = (
      await pool.query<{ id: string }>(
        `INSERT INTO hotfixes (
           org_id, project_id, incident_id, severity, severity_justification, state, opened_by_github_user_id
         ) VALUES ($1, $2, 'INC-20261206-002', 'SEV2', 'Closed incident justification text >= 20 chars.', 'INCIDENT_CONFIRMED', 900000099)
         RETURNING id`,
        [orgAId, projAId],
      )
    ).rows[0]!.id;
    await pool.query(`UPDATE hotfixes SET state = 'CANCELLED' WHERE id = $1`, [closedHotfixAId]);

    // Open hotfix in Org B
    await pool.query(
      `INSERT INTO hotfixes (
         org_id, project_id, incident_id, severity, severity_justification, state, opened_by_github_user_id
       ) VALUES ($1, $2, 'INC-20261206-901', 'SEV1', 'Org B confidential incident justification >= 20 chars.', 'INCIDENT_CONFIRMED', 900000099)`,
      [orgBId, projBId],
    );

    queueApp = await createApp({
      config: testConfig({
        approvalRepo: CONFIGURED_REPO,
        approvalPolicyFile: REPO_POLICY_PATH,
      }),
      pool,
      githubClient: noGithub,
    });
    await queueApp.init();

    unconfiguredPolicyApp = await createApp({
      config: testConfig({
        approvalRepo: CONFIGURED_REPO,
        approvalPolicyFile: "/nonexistent/approval-policy.yaml",
      }),
      pool,
      githubClient: noGithub,
    });
    await unconfiguredPolicyApp.init();
  });

  afterAll(async () => {
    await queueApp?.close();
    await unconfiguredPolicyApp?.close();
  });

  it("enforces 401/403/200 and rejects write methods on /approvals/queues", async () => {
    await qApi().get("/approvals/queues").expect(401);
    await qApi().get("/approvals/queues").set("Cookie", as("noRole")).expect(403);
    await qApi().get("/approvals/queues").set("Cookie", as("viewerA")).expect(200);

    for (const method of ["post", "put", "delete", "patch"] as const) {
      await qApi()[method]("/approvals/queues").set("Cookie", as("maintA")).expect(404);
    }
  });

  it("isolates trains, hotfixes, and approval_windows by session org (cross-org negative test)", async () => {
    const resA = await qApi().get("/approvals/queues").set("Cookie", as("viewerA")).expect(200);
    expect(ApprovalQueuesResponseSchema.safeParse(resA.body).success).toBe(true);
    expect(resA.body.display_only).toBe(true);

    // Org A sees only Org A train within 14 days (excludes 20-day-old train and Org B train)
    expect(resA.body.trains).toHaveLength(1);
    expect(resA.body.trains[0]).toMatchObject({
      project_slug: projASlug,
      state: "manifest_attached",
      manifest_digest: validManifestDigest,
      manifest_pr_url: `https://github.com/${CONFIGURED_REPO}/pulls?q=${encodeURIComponent(validManifestDigest)}`,
    });

    // Org A sees only open Org A hotfix (excludes CANCELLED and Org B hotfix)
    expect(resA.body.hotfixes).toHaveLength(1);
    expect(resA.body.hotfixes[0]).toMatchObject({
      project_slug: projASlug,
      incident_id: "INC-20261206-001",
      severity: "SEV1",
      state: "HOTFIX_BRANCH",
      has_justification: true,
      has_evidence: true,
      latest_event: {
        to_state: "HOTFIX_BRANCH",
      },
    });

    // Org B sees only Org B train and Org B hotfix, and none of Org A's
    const resB = await qApi().get("/approvals/queues").set("Cookie", as("userBOnly")).expect(200);
    expect(ApprovalQueuesResponseSchema.safeParse(resB.body).success).toBe(true);
    expect(resB.body.trains).toHaveLength(1);
    expect(resB.body.trains[0].project_slug).toBe("proj-approvals-b");
    expect(resB.body.trains[0].manifest_digest).toBeNull();
    expect(resB.body.hotfixes).toHaveLength(1);
    expect(resB.body.hotfixes[0].incident_id).toBe("INC-20261206-901");
    expect(resB.body.hotfixes.some((h: { incident_id: string }) => h.incident_id === "INC-20261206-001")).toBe(false);
    expect(
      resB.body.approval_windows.some((w: { digest: string }) => w.digest === validManifestDigest),
    ).toBe(false);
  });

  it("never leaks hotfix justification or evidence content in response", async () => {
    const resA = await qApi().get("/approvals/queues").set("Cookie", as("viewerA")).expect(200);
    const rawBody = JSON.stringify(resA.body);
    expect(rawBody).not.toContain(SECRET_JUSTIFICATION_MARKER);
    expect(rawBody).not.toContain(SECRET_EVIDENCE_MARKER);
    expect(resA.body.hotfixes[0]).not.toHaveProperty("severity_justification");
    expect(resA.body.hotfixes[0]).not.toHaveProperty("evidence");
  });

  it("evaluates approval_windows against active policy: valid TTL vs expired approval_expired", async () => {
    const resA = await qApi().get("/approvals/queues").set("Cookie", as("viewerA")).expect(200);

    const validWin = resA.body.approval_windows.find(
      (w: { digest: string; environment: string }) =>
        w.digest === validManifestDigest && w.environment === "production",
    );
    expect(validWin).toBeDefined();
    expect(validWin.eligible).toBe(true);
    expect(typeof validWin.expires_at).toBe("string");
    expect(validWin.reasons).toEqual([]);

    const expiredWin = resA.body.approval_windows.find(
      (w: { digest: string; environment: string }) =>
        w.digest === expiredManifestDigest && w.environment === "production",
    );
    expect(expiredWin).toBeDefined();
    expect(expiredWin.eligible).toBe(false);
    expect(expiredWin.expires_at).toBeNull();
    expect(expiredWin.reasons).toContain("approval_expired");
  });

  it("returns policy_invalid and never eligible: true when policy file is missing", async () => {
    const resA = await request(unconfiguredPolicyApp.getHttpServer())
      .get("/approvals/queues")
      .set("Cookie", as("viewerA"))
      .expect(200);

    expect(resA.body.train_window.available).toBe(false);
    expect(resA.body.project_train_overrides).toEqual([]);
    expect(resA.body.approval_windows.length).toBeGreaterThan(0);
    for (const w of resA.body.approval_windows) {
      expect(w.eligible).toBe(false);
      expect(w.expires_at).toBeNull();
      expect(w.reasons).toEqual(["policy_invalid"]);
    }
  });

  it("returns empty project_train_overrides under 1.0.3", async () => {
    const resA = await qApi().get("/approvals/queues").set("Cookie", as("viewerA")).expect(200);
    expect(resA.body.project_train_overrides).toEqual([]);
  });
});

describe("MO-14C GET /approvals/queues with policy 1.0.4 project_overrides", () => {
  let tmpDir: string;
  let policy104App: INestApplication;

  beforeAll(async () => {
    const datesRes = await pool.query<{ yesterday: string; future: string }>(
      `SELECT ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - 1)::text AS yesterday,
              ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + 10)::text AS future`,
    );
    const { yesterday, future } = datesRes.rows[0]!;

    const policy104 = structuredClone(RELEASE_POLICY_V1_0_4_FIXTURE) as Record<string, unknown>;
    const releaseTrain = policy104.release_train as Record<string, unknown>;
    releaseTrain.project_overrides = [
      {
        org_slug: "org-test-a",
        project_slug: "proj-a-pilot",
        max_batches_per_project_per_day: 1,
        windows: ["09:00"],
        reason: "CONFIDENTIAL_ORG_A_REASON",
        approved_by: 228839459,
        expires_on: future,
      },
      {
        org_slug: "org-test-a",
        project_slug: "proj-a-expired",
        max_batches_per_project_per_day: 1,
        windows: ["17:00"],
        reason: "CONFIDENTIAL_EXPIRED_REASON",
        approved_by: 228839459,
        expires_on: yesterday,
      },
      {
        org_slug: "org-test-a",
        project_slug: "proj-a-frozen",
        max_batches_per_project_per_day: 0,
        windows: [],
        reason: "CONFIDENTIAL_FROZEN_REASON",
        approved_by: 228839459,
        expires_on: future,
      },
      {
        org_slug: "org-test-b",
        project_slug: "proj-approvals-b",
        max_batches_per_project_per_day: 1,
        windows: ["17:00"],
        reason: "CONFIDENTIAL_ORG_B_REASON",
        approved_by: 228839459,
        expires_on: future,
      },
    ];

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mo14c-policy-"));
    const policyFile = path.join(tmpDir, "policy-1.0.4.yaml");
    fs.writeFileSync(policyFile, stringifyYaml(policy104), "utf8");

    policy104App = await createApp({
      config: testConfig({
        approvalRepo: CONFIGURED_REPO,
        approvalPolicyFile: policyFile,
      }),
      pool,
      githubClient: noGithub,
    });
    await policy104App.init();
  });

  afterAll(async () => {
    await policy104App?.close();
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("returns global train_window and strictly isolates project_train_overrides per caller session org", async () => {
    const resA = await request(policy104App.getHttpServer())
      .get("/approvals/queues")
      .set("Cookie", as("viewerA"))
      .expect(200);

    expect(ApprovalQueuesResponseSchema.safeParse(resA.body).success).toBe(true);
    expect(resA.body.train_window.available).toBe(true);
    expect(resA.body.train_window.windows.map((w: { execution_time_local: string }) => w.execution_time_local)).toEqual([
      "09:00",
      "17:00",
    ]);
    expect(resA.body.project_train_overrides).toHaveLength(3);
    expect(resA.body.project_train_overrides.map((o: { project_slug: string; state: string }) => [o.project_slug, o.state])).toEqual([
      ["proj-a-pilot", "active"],
      ["proj-a-expired", "expired"],
      ["proj-a-frozen", "frozen"],
    ]);
    const rawA = JSON.stringify(resA.body.project_train_overrides);
    expect(rawA).not.toContain("proj-approvals-b");
    expect(rawA).not.toContain("CONFIDENTIAL_");
    expect(rawA).not.toContain("approved_by");

    const resB = await request(policy104App.getHttpServer())
      .get("/approvals/queues")
      .set("Cookie", as("userBOnly"))
      .expect(200);

    expect(ApprovalQueuesResponseSchema.safeParse(resB.body).success).toBe(true);
    expect(resB.body.project_train_overrides).toHaveLength(1);
    expect(resB.body.project_train_overrides[0]).toMatchObject({
      project_slug: "proj-approvals-b",
      max_batches_per_project_per_day: 1,
      windows: ["17:00"],
      state: "active",
    });
    const rawB = JSON.stringify(resB.body.project_train_overrides);
    expect(rawB).not.toContain("proj-a-pilot");
    expect(rawB).not.toContain("proj-a-expired");
    expect(rawB).not.toContain("proj-a-frozen");
    expect(rawB).not.toContain("CONFIDENTIAL_");
  });
});
