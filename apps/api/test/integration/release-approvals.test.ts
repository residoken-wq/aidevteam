import {
  ApprovalListResponseSchema,
  computeReleaseManifestDigest,
  type ReleaseManifestV1,
} from "@aidevteam/contracts";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import type { INestApplication } from "@nestjs/common";
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { GithubAppJwtSigner } from "../../src/github/client/app-jwt";
import { GithubHttpClient } from "../../src/github/client/github-http";
import { InstallationTokenProvider } from "../../src/github/client/installation-token";
import { GithubSyncService } from "../../src/github/sync/sync.service";
import { ApprovalVerifyLoop } from "../../src/release-approvals/approval-verify-loop";
import {
  ApprovalVerifyService,
  createApprovalVerifyGithubClient,
} from "../../src/release-approvals/approval-verify.service";
import type {
  ApprovalNotificationEvent,
  ApprovalNotificationPort,
} from "../../src/release-approvals/notification.port";
import { loadWorkerConfig } from "../../src/worker-config";
import { testConfig } from "../helpers";

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

const APP_ID = 6002521;
const INSTALLATION_ID = 187716338;
const OWNER_GITHUB_ID = 900000001;
const VIEWER_GITHUB_ID = 900000010;
const LINKED_REPO_ID = 900009101;
const LINKED_REPO_FULL_NAME = "example-org/approval-linked-repo";
const UNLINKED_REPO_ID = 900009102;
const UNLINKED_REPO_FULL_NAME = "example-org/approval-unlinked-repo";
const TARGET_SHA = "0123456789abcdef0123456789abcdef01234567";
const WEBHOOK_SECRET = ["fake", "webhook", "secret", "for", "p605", "tests", "only", "1234"].join("-");

let pool: Pool;
let app: INestApplication;
let runtimePrivateKeyPem: string;
let orgAId: string;
let projectAId: string;
let manifestId: string;
let manifestDigest: string;
let viewerCookie: string;

function signWebhook(rawBody: string): string {
  const sig = createHmac("sha256", WEBHOOK_SECRET).update(rawBody).digest("hex");
  return `sha256=${sig}`;
}

function buildManifestObject(projectSlug: string): ReleaseManifestV1 {
  return {
    manifest_version: 1,
    project_slug: projectSlug,
    release_version: "0.3.0",
    kind: "release_train",
    target_sha: TARGET_SHA,
    images: [{ name: "api", ref: `ghcr.io/example-org/api@sha256:${"a".repeat(64)}` }],
    pipeline_runs: [
      { workflow: "build-image", run_id: "1002" },
      { workflow: "ci", run_id: "47461651176" },
    ],
    pull_requests: [105],
    migrations: ["0032_release_approval_receipts"],
    rollback_plan: "Roll back to previous image digest.",
    policy_version: "1.0.4",
  };
}

function buildVerifyService(opts: {
  fetchFn: typeof fetch;
  notifications: ApprovalNotificationEvent[];
  allowedIds?: number[];
}): ApprovalVerifyService {
  const signer = new GithubAppJwtSigner(APP_ID, runtimePrivateKeyPem);
  const httpClient = new GithubHttpClient({ fetchFn: opts.fetchFn });
  const tokenProvider = new InstallationTokenProvider({
    installationId: INSTALLATION_ID,
    signer,
    httpClient,
  });
  const ghClient = createApprovalVerifyGithubClient(httpClient, tokenProvider);
  const notificationPort: ApprovalNotificationPort = {
    notify(event) {
      opts.notifications.push(event);
    },
  };
  return new ApprovalVerifyService(
    pool,
    ghClient,
    notificationPort,
    opts.allowedIds ?? [OWNER_GITHUB_ID],
  );
}

function fakeGithubFetch(
  commentResponder: (commentId: number) => Response | Promise<Response>,
): typeof fetch {
  const fakeToken = ["gh", "s_", "fake_install_token_", "0001"].join("");
  return vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith(`/app/installations/${INSTALLATION_ID}/access_tokens`) && method === "POST") {
      return new Response(
        JSON.stringify({
          token: fakeToken,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    }
    const commentMatch = /\/repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+)$/.exec(url);
    if (commentMatch && method === "GET") {
      return commentResponder(Number(commentMatch[1]!));
    }
    throw new Error(`unexpected fetch call: ${method} ${url}`);
  }) as unknown as typeof fetch;
}

async function postIssueCommentWebhook(params: {
  repoId: number;
  repoFullName: string;
  commentId: number;
  body: string;
  userId?: number;
  userType?: string;
  action?: string;
  isPullRequest?: boolean;
  deliveryTag?: string;
}): Promise<void> {
  const deliveryId = randomUUID();
  const payload = {
    action: params.action ?? "created",
    ...(params.deliveryTag ? { delivery_tag: params.deliveryTag } : {}),
    installation: { id: INSTALLATION_ID },
    repository: { id: params.repoId, full_name: params.repoFullName, private: true },
    issue: {
      number: 105,
      ...(params.isPullRequest !== false
        ? { pull_request: { url: `https://api.github.com/repos/${params.repoFullName}/pulls/105` } }
        : {}),
    },
    comment: {
      id: params.commentId,
      body: params.body,
      user: {
        id: params.userId ?? OWNER_GITHUB_ID,
        type: params.userType ?? "User",
        login: "test-user-01",
      },
    },
  };
  const raw = JSON.stringify(payload);
  const res = await request(app.getHttpServer())
    .post("/webhooks/github")
    .set("Content-Type", "application/json")
    .set("X-GitHub-Event", "issue_comment")
    .set("X-GitHub-Delivery", deliveryId)
    .set("X-GitHub-Hook-Installation-Target-Type", "integration")
    .set("X-GitHub-Hook-Installation-Target-ID", String(APP_ID))
    .set("X-Hub-Signature-256", signWebhook(raw))
    .send(raw);
  expect(res.status).toBe(202);
}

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
  runtimePrivateKeyPem = privateKey;

  pool = createPool(url, { max: 10 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  const projRes = await pool.query<{ id: string }>(
    "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-approval-svc', 'Proj Approval Svc') RETURNING id",
    [orgAId],
  );
  projectAId = projRes.rows[0]!.id;

  await pool.query(
    `INSERT INTO github_repositories (id, installation_id, full_name, private, archived, default_branch)
     VALUES ($1, $2, $3, true, false, 'main'),
            ($4, $2, $5, true, false, 'main')`,
    [LINKED_REPO_ID, INSTALLATION_ID, LINKED_REPO_FULL_NAME, UNLINKED_REPO_ID, UNLINKED_REPO_FULL_NAME],
  );
  await pool.query(
    `INSERT INTO org_github_installations (org_id, installation_id, account_login, created_by_github_user_id)
     VALUES ($1, $2, 'example-org', 900000001)
     ON CONFLICT (installation_id) DO NOTHING`,
    [orgAId, INSTALLATION_ID],
  );

  await pool.query(
    "INSERT INTO project_repositories (org_id, project_id, repo_id) VALUES ($1, $2, $3)",
    [orgAId, projectAId, LINKED_REPO_ID],
  );

  const manifestObj = buildManifestObject("proj-approval-svc");
  manifestDigest = computeReleaseManifestDigest(manifestObj);
  manifestId = (
    await pool.query<{ id: string }>(
      `INSERT INTO release_manifests (
         org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [
        orgAId,
        projectAId,
        manifestDigest,
        TARGET_SHA,
        manifestObj.release_version,
        manifestObj.kind,
        JSON.stringify(manifestObj),
        OWNER_GITHUB_ID,
      ],
    )
  ).rows[0]!.id;

  // Viewer session for Approval Center GET check (item 11)
  await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'viewer-test')", [
    VIEWER_GITHUB_ID,
  ]);
  await pool.query("INSERT INTO users (github_user_id, github_login) VALUES ($1, 'test-viewer')", [
    VIEWER_GITHUB_ID,
  ]);
  await grantRole(pool, VIEWER_GITHUB_ID, "org-test-a", "viewer");
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id)
     SELECT id, $2, now() + interval '1 hour', $3 FROM users WHERE github_user_id = $1`,
    [VIEWER_GITHUB_ID, createHash("sha256").update(token).digest(), orgAId],
  );
  viewerCookie = `${SESSION_COOKIE}=${token}`;

  app = await createApp({
    config: testConfig({
      approvalRepo: LINKED_REPO_FULL_NAME,
      githubWebhook: {
        enabled: true,
        secret: WEBHOOK_SECRET,
        appId: APP_ID,
      },
    }),
    pool,
    githubClient: noGithub,
  });
  await app.init();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM release_approval_verifications");
  await pool.query("DELETE FROM github_webhook_deliveries");
  // Note: release_approvals is append-only (forbid_mutation trigger blocks DELETE),
  // so tests use distinct comment IDs and check exact counts per comment ID.
});

describe("Release Approval Verification Service Integration (P6-05 Phần D)", { timeout: 30_000 }, () => {
  it("1 & 2 & 8 & 11: verifies valid webhook, records immutable/idempotent receipt + audit + notification, blocks UPDATE/DELETE, and serves Approval Center GET", async () => {
    const commentId = 7433253401;
    const commentUrl = `https://github.com/${LINKED_REPO_FULL_NAME}/pull/105#issuecomment-${commentId}`;
    const createdAt = "2026-12-05T06:18:27Z";

    // Test 1: valid issue_comment webhook -> sync -> verify
    await postIssueCommentWebhook({
      repoId: LINKED_REPO_ID,
      repoFullName: LINKED_REPO_FULL_NAME,
      commentId,
      body: `/approve-uat ${manifestDigest}\n`,
    });

    const syncService = new GithubSyncService(pool);
    const syncSummary = await syncService.processBatch(10);
    expect(syncSummary.done).toBe(1);

    // Queue table must NOT have a body column
    const queueCols = await pool.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'release_approval_verifications'",
    );
    expect(queueCols.rows.map((r) => r.column_name)).not.toContain("body");

    const notifications: ApprovalNotificationEvent[] = [];
    const fetchFn = fakeGithubFetch(() =>
      new Response(
        JSON.stringify({
          id: commentId,
          html_url: commentUrl,
          body: `/approve-uat ${manifestDigest}\n`,
          user: { id: OWNER_GITHUB_ID, type: "User", login: "test-user-01" },
          created_at: createdAt,
          updated_at: createdAt,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const verifyService = buildVerifyService({ fetchFn, notifications });
    const processed = await verifyService.processBatch(10);
    expect(processed).toBe(1);

    // Verify receipt row has all 9 fields + new columns
    const approvalRes = await pool.query<{
      id: string;
      org_id: string;
      project_id: string;
      manifest_id: string;
      environment: string;
      decision: string;
      target_sha: string;
      release_manifest_digest: string;
      pipeline_run_id: string;
      approver_github_user_id: string;
      source_comment_id: string;
      source_repo_id: string;
      source_comment_url: string;
      decided_at: Date;
    }>(
      `SELECT id, org_id, project_id, manifest_id, environment, decision, target_sha,
              release_manifest_digest, pipeline_run_id, approver_github_user_id::text,
              source_comment_id::text, source_repo_id::text, source_comment_url, decided_at
         FROM release_approvals
        WHERE source_comment_id = $1`,
      [commentId],
    );
    expect(approvalRes.rowCount).toBe(1);
    const row = approvalRes.rows[0]!;
    expect(row.org_id).toBe(orgAId);
    expect(row.project_id).toBe(projectAId);
    expect(row.manifest_id).toBe(manifestId);
    expect(row.environment).toBe("uat");
    expect(row.decision).toBe("approved");
    expect(row.target_sha).toBe(TARGET_SHA);
    expect(row.release_manifest_digest).toBe(manifestDigest);
    expect(row.pipeline_run_id).toBe("47461651176");
    expect(row.approver_github_user_id).toBe(String(OWNER_GITHUB_ID));
    expect(row.source_comment_id).toBe(String(commentId));
    expect(row.source_repo_id).toBe(String(LINKED_REPO_ID));
    expect(row.source_comment_url).toBe(commentUrl);
    expect(row.decided_at.toISOString()).toBe("2026-12-05T06:18:27.000Z");

    // Verify verification row state = recorded
    const qRow = await pool.query<{ state: string; reason: string | null }>(
      "SELECT state, reason FROM release_approval_verifications WHERE comment_id = $1",
      [commentId],
    );
    expect(qRow.rows[0]).toEqual({ state: "recorded", reason: null });

    // Verify audit release.approval_recorded without body
    const auditRes = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
      "SELECT action, metadata FROM audit_events WHERE action = 'release.approval_recorded' AND target_id = $1",
      [row.id],
    );
    expect(auditRes.rowCount).toBe(1);
    expect(auditRes.rows[0]!.metadata).toMatchObject({
      environment: "uat",
      digest: manifestDigest,
      target_sha: TARGET_SHA,
      approver_github_user_id: OWNER_GITHUB_ID,
      source_comment_url: commentUrl,
    });
    expect(JSON.stringify(auditRes.rows[0]!.metadata)).not.toContain("/approve-uat");

    // Notification port called exactly once
    expect(notifications).toEqual([
      {
        kind: "release_approval",
        environment: "uat",
        digest: manifestDigest,
        approverId: OWNER_GITHUB_ID,
        commentUrl,
        outcome: "recorded",
      },
    ]);

    // Test 2: Re-delivering the same comment -> still 1 receipt (and ON CONFLICT (source_comment_id) guards re-verification)
    await postIssueCommentWebhook({
      repoId: LINKED_REPO_ID,
      repoFullName: LINKED_REPO_FULL_NAME,
      commentId,
      body: `/approve-uat ${manifestDigest}\n`,
      deliveryTag: "redelivery-2",
    });
    await syncService.processBatch(10);
    await verifyService.processBatch(10);

    // Even if verification row were re-queued, ON CONFLICT (source_comment_id) DO NOTHING enforces 1 receipt
    await pool.query(
      "UPDATE release_approval_verifications SET state = 'pending' WHERE comment_id = $1",
      [commentId],
    );
    await verifyService.processBatch(10);
    const reVerifiedRow = await pool.query<{ state: string }>(
      "SELECT state FROM release_approval_verifications WHERE comment_id = $1",
      [commentId],
    );
    expect(reVerifiedRow.rows[0]!.state).toBe("recorded");

    const countAfterRedeliver = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM release_approvals WHERE source_comment_id = $1",
      [commentId],
    );
    expect(countAfterRedeliver.rows[0]!.n).toBe(1);

    // Test 8: UPDATE / DELETE on release_approvals still blocked
    await expect(
      pool.query("UPDATE release_approvals SET decision = 'rejected' WHERE id = $1", [row.id]),
    ).rejects.toThrow(/append-only/);
    await expect(pool.query("DELETE FROM release_approvals WHERE id = $1", [row.id])).rejects.toThrow(/append-only/);

    // Test 11: Approval Center GET returns the recorded approval with exact legacy DTO fields
    const listRes = await request(app.getHttpServer())
      .get("/approvals")
      .set("Cookie", viewerCookie)
      .expect(200);
    const parsedList = ApprovalListResponseSchema.parse(listRes.body);
    const found = parsedList.items.find((item) => item.id === row.id);
    expect(found).toEqual({
      id: row.id,
      environment: "uat",
      decision: "approved",
      targetSha: TARGET_SHA,
      releaseManifestDigest: manifestDigest,
      pipelineRunId: "47461651176",
      approverGithubUserId: OWNER_GITHUB_ID,
      decidedAt: "2026-12-05T06:18:27.000Z",
      recordedAt: expect.any(String),
      sourceCommentUrl: commentUrl,
    });
  });

  it("3: never trusts webhook payload user; rejects Bot comment from GitHub API as author_not_user", async () => {
    const commentId = 7433253403;
    const commentUrl = `https://github.com/${LINKED_REPO_FULL_NAME}/pull/105#issuecomment-${commentId}`;

    // Webhook payload falsely claims Owner user ID and type User
    await postIssueCommentWebhook({
      repoId: LINKED_REPO_ID,
      repoFullName: LINKED_REPO_FULL_NAME,
      commentId,
      body: `/approve-production ${manifestDigest}`,
      userId: OWNER_GITHUB_ID,
      userType: "User",
    });

    await new GithubSyncService(pool).processBatch(10);

    // GitHub API reveals the comment author is actually a Bot
    const notifications: ApprovalNotificationEvent[] = [];
    const fetchFn = fakeGithubFetch(() =>
      new Response(
        JSON.stringify({
          id: commentId,
          html_url: commentUrl,
          body: `/approve-production ${manifestDigest}`,
          user: { id: OWNER_GITHUB_ID, type: "Bot", login: "fake-bot[bot]" },
          created_at: "2026-12-05T06:20:00Z",
          updated_at: "2026-12-05T06:20:00Z",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const verifyService = buildVerifyService({ fetchFn, notifications });
    await verifyService.processBatch(10);

    const qRow = await pool.query<{ state: string; reason: string }>(
      "SELECT state, reason FROM release_approval_verifications WHERE comment_id = $1",
      [commentId],
    );
    expect(qRow.rows[0]).toEqual({ state: "rejected", reason: "author_not_user" });

    const receiptCount = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM release_approvals WHERE source_comment_id = $1",
      [commentId],
    );
    expect(receiptCount.rows[0]!.n).toBe(0);

    const auditRes = await pool.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM audit_events WHERE action = 'release.approval_rejected' AND metadata->>'comment_id' = $1",
      [String(commentId)],
    );
    expect(auditRes.rowCount).toBe(1);
    expect(auditRes.rows[0]!.metadata.reason).toBe("author_not_user");

    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.outcome).toBe("rejected");
  });

  it("4: rejects edited comment (updated_at !== created_at) as comment_edited", async () => {
    const commentId = 7433253404;
    const commentUrl = `https://github.com/${LINKED_REPO_FULL_NAME}/pull/105#issuecomment-${commentId}`;

    await postIssueCommentWebhook({
      repoId: LINKED_REPO_ID,
      repoFullName: LINKED_REPO_FULL_NAME,
      commentId,
      body: `/approve-uat ${manifestDigest}`,
    });
    await new GithubSyncService(pool).processBatch(10);

    const notifications: ApprovalNotificationEvent[] = [];
    const verifyService = buildVerifyService({
      fetchFn: fakeGithubFetch(() =>
        new Response(
          JSON.stringify({
            id: commentId,
            html_url: commentUrl,
            body: `/approve-uat ${manifestDigest}`,
            user: { id: OWNER_GITHUB_ID, type: "User" },
            created_at: "2026-12-05T06:20:00Z",
            updated_at: "2026-12-05T06:21:00Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
      notifications,
    });
    await verifyService.processBatch(10);

    const qRow = await pool.query<{ state: string; reason: string }>(
      "SELECT state, reason FROM release_approval_verifications WHERE comment_id = $1",
      [commentId],
    );
    expect(qRow.rows[0]).toEqual({ state: "rejected", reason: "comment_edited" });
    expect(notifications[0]!.outcome).toBe("rejected");
  });

  it("4b: rejects a comment whose html_url points to another repository as comment_repo_mismatch", async () => {
    const commentId = 7433253414;
    const foreignUrl = `https://github.com/test-other-owner/test-other-repo/pull/105#issuecomment-${commentId}`;

    await postIssueCommentWebhook({
      repoId: LINKED_REPO_ID,
      repoFullName: LINKED_REPO_FULL_NAME,
      commentId,
      body: `/approve-production ${manifestDigest}`,
    });
    await new GithubSyncService(pool).processBatch(10);

    const notifications: ApprovalNotificationEvent[] = [];
    const verifyService = buildVerifyService({
      fetchFn: fakeGithubFetch(() =>
        new Response(
          JSON.stringify({
            id: commentId,
            html_url: foreignUrl,
            body: `/approve-production ${manifestDigest}`,
            user: { id: OWNER_GITHUB_ID, type: "User" },
            created_at: "2026-12-05T06:20:00Z",
            updated_at: "2026-12-05T06:20:00Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
      notifications,
    });
    await verifyService.processBatch(10);

    const qRow = await pool.query<{ state: string; reason: string }>(
      "SELECT state, reason FROM release_approval_verifications WHERE comment_id = $1",
      [commentId],
    );
    expect(qRow.rows[0]).toEqual({ state: "rejected", reason: "comment_repo_mismatch" });
    const receipts = await pool.query("SELECT 1 FROM release_approvals WHERE source_comment_id = $1", [commentId]);
    expect(receipts.rowCount).toBe(0);
    expect(notifications[0]!.outcome).toBe("rejected");
  });

  it("5: rejects unknown manifest digest as manifest_not_found", async () => {
    const commentId = 7433253405;
    const missingDigest = `sha256:${"f".repeat(64)}`;
    const commentUrl = `https://github.com/${LINKED_REPO_FULL_NAME}/pull/105#issuecomment-${commentId}`;

    await postIssueCommentWebhook({
      repoId: LINKED_REPO_ID,
      repoFullName: LINKED_REPO_FULL_NAME,
      commentId,
      body: `/approve-uat ${missingDigest}`,
    });
    await new GithubSyncService(pool).processBatch(10);

    const notifications: ApprovalNotificationEvent[] = [];
    const verifyService = buildVerifyService({
      fetchFn: fakeGithubFetch(() =>
        new Response(
          JSON.stringify({
            id: commentId,
            html_url: commentUrl,
            body: `/approve-uat ${missingDigest}`,
            user: { id: OWNER_GITHUB_ID, type: "User" },
            created_at: "2026-12-05T06:20:00Z",
            updated_at: "2026-12-05T06:20:00Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
      notifications,
    });
    await verifyService.processBatch(10);

    const qRow = await pool.query<{ state: string; reason: string }>(
      "SELECT state, reason FROM release_approval_verifications WHERE comment_id = $1",
      [commentId],
    );
    expect(qRow.rows[0]).toEqual({ state: "rejected", reason: "manifest_not_found" });
  });

  it("5b: enforces manifest_registered_before_approval and json_canonical_sha256 (rejects unregistered or non-JSON digest)", async () => {
    // 1. A comment referencing the SHA-256 of a markdown file (not registered in release_manifests) is rejected
    const markdownSha256 = `sha256:${createHash("sha256").update("# Release Manifest\n").digest("hex")}`;
    const commentIdUnreg = 7433253451;
    await postIssueCommentWebhook({
      repoId: LINKED_REPO_ID,
      repoFullName: LINKED_REPO_FULL_NAME,
      commentId: commentIdUnreg,
      body: `/approve-production ${markdownSha256}`,
    });
    await new GithubSyncService(pool).processBatch(10);

    const notifications: ApprovalNotificationEvent[] = [];
    const verifyService = buildVerifyService({
      fetchFn: fakeGithubFetch((id) =>
        new Response(
          JSON.stringify({
            id,
            html_url: `https://github.com/${LINKED_REPO_FULL_NAME}/pull/105#issuecomment-${id}`,
            body: `/approve-production ${markdownSha256}`,
            user: { id: OWNER_GITHUB_ID, type: "User" },
            created_at: "2026-12-08T06:20:00Z",
            updated_at: "2026-12-08T06:20:00Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
      notifications,
    });
    await verifyService.processBatch(10);

    const qUnreg = await pool.query<{ state: string; reason: string }>(
      "SELECT state, reason FROM release_approval_verifications WHERE comment_id = $1",
      [commentIdUnreg],
    );
    expect(qUnreg.rows[0]).toEqual({ state: "rejected", reason: "manifest_not_found" });
    const receiptsUnreg = await pool.query(
      "SELECT 1 FROM release_approvals WHERE source_comment_id = $1",
      [commentIdUnreg],
    );
    expect(receiptsUnreg.rowCount).toBe(0);

    // 2. Even if a row existed in release_manifests with a digest != json_canonical_sha256, it is rejected fail-closed
    const bogusDigest = `sha256:${"9".repeat(64)}`;
    const manifestObj = buildManifestObject("proj-approval-svc");
    await pool.query(
      `INSERT INTO release_manifests (
         org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        orgAId,
        projectAId,
        bogusDigest,
        TARGET_SHA,
        "0.3.9",
        manifestObj.kind,
        JSON.stringify({ ...manifestObj, release_version: "0.3.9" }),
        OWNER_GITHUB_ID,
      ],
    );

    const commentIdBogus = 7433253452;
    await postIssueCommentWebhook({
      repoId: LINKED_REPO_ID,
      repoFullName: LINKED_REPO_FULL_NAME,
      commentId: commentIdBogus,
      body: `/approve-production ${bogusDigest}`,
    });
    await new GithubSyncService(pool).processBatch(10);

    const verifyBogus = buildVerifyService({
      fetchFn: fakeGithubFetch((id) =>
        new Response(
          JSON.stringify({
            id,
            html_url: `https://github.com/${LINKED_REPO_FULL_NAME}/pull/105#issuecomment-${id}`,
            body: `/approve-production ${bogusDigest}`,
            user: { id: OWNER_GITHUB_ID, type: "User" },
            created_at: "2026-12-08T06:21:00Z",
            updated_at: "2026-12-08T06:21:00Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
      notifications,
    });
    await verifyBogus.processBatch(10);

    const qBogus = await pool.query<{ state: string; reason: string }>(
      "SELECT state, reason FROM release_approval_verifications WHERE comment_id = $1",
      [commentIdBogus],
    );
    expect(qBogus.rows[0]).toEqual({ state: "rejected", reason: "manifest_not_found" });
    const receiptsBogus = await pool.query(
      "SELECT 1 FROM release_approvals WHERE source_comment_id = $1",
      [commentIdBogus],
    );
    expect(receiptsBogus.rowCount).toBe(0);
  });

  it("6: rejects unlinked repository as repo_not_linked", async () => {
    const commentId = 7433253406;
    const commentUrl = `https://github.com/${UNLINKED_REPO_FULL_NAME}/pull/105#issuecomment-${commentId}`;

    await postIssueCommentWebhook({
      repoId: UNLINKED_REPO_ID,
      repoFullName: UNLINKED_REPO_FULL_NAME,
      commentId,
      body: `/approve-uat ${manifestDigest}`,
    });
    await new GithubSyncService(pool).processBatch(10);

    const notifications: ApprovalNotificationEvent[] = [];
    const verifyService = buildVerifyService({
      fetchFn: fakeGithubFetch(() =>
        new Response(
          JSON.stringify({
            id: commentId,
            html_url: commentUrl,
            body: `/approve-uat ${manifestDigest}`,
            user: { id: OWNER_GITHUB_ID, type: "User" },
            created_at: "2026-12-05T06:20:00Z",
            updated_at: "2026-12-05T06:20:00Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
      notifications,
    });
    await verifyService.processBatch(10);

    const qRow = await pool.query<{ state: string; reason: string }>(
      "SELECT state, reason FROM release_approval_verifications WHERE comment_id = $1",
      [commentId],
    );
    expect(qRow.rows[0]).toEqual({ state: "rejected", reason: "repo_not_linked" });
  });

  it("7: retries on GitHub 500 up to 5 times, then marks failed with audit and no receipt", async () => {
    const commentId = 7433253407;

    await postIssueCommentWebhook({
      repoId: LINKED_REPO_ID,
      repoFullName: LINKED_REPO_FULL_NAME,
      commentId,
      body: `/approve-uat ${manifestDigest}`,
    });
    await new GithubSyncService(pool).processBatch(10);

    const notifications: ApprovalNotificationEvent[] = [];
    const fetchFn = fakeGithubFetch(() => new Response(JSON.stringify({ message: "server error" }), { status: 500 }));
    const verifyService = buildVerifyService({ fetchFn, notifications });

    // Attempts 1..4 -> stays pending with incrementing attempts
    for (let attempt = 1; attempt <= 4; attempt++) {
      await verifyService.processBatch(10);
      const q = await pool.query<{ state: string; attempts: number }>(
        "SELECT state, attempts FROM release_approval_verifications WHERE comment_id = $1",
        [commentId],
      );
      expect(q.rows[0]).toEqual({ state: "pending", attempts: attempt });
    }

    // Attempt 5 -> transitions to failed with audit
    await verifyService.processBatch(10);
    const finalRow = await pool.query<{ id: string; state: string; attempts: number; reason: string }>(
      "SELECT id, state, attempts, reason FROM release_approval_verifications WHERE comment_id = $1",
      [commentId],
    );
    expect(finalRow.rows[0]).toMatchObject({ state: "failed", attempts: 5, reason: "server_error" });

    const receiptCount = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM release_approvals WHERE source_comment_id = $1",
      [commentId],
    );
    expect(receiptCount.rows[0]!.n).toBe(0);

    const auditRes = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
      "SELECT action, metadata FROM audit_events WHERE action = 'release.approval_failed' AND target_id = $1",
      [finalRow.rows[0]!.id],
    );
    expect(auditRes.rowCount).toBe(1);
    expect(auditRes.rows[0]!.metadata.attempts).toBe(5);
    expect(notifications).toHaveLength(0);
  });

  it("7b: a verification that lost its lease records nothing, and the retry records receipt, audit and notification", async () => {
    const commentId = 7433253417;
    const createdAt = "2026-12-05T06:18:27Z";
    await postIssueCommentWebhook({
      repoId: LINKED_REPO_ID,
      repoFullName: LINKED_REPO_FULL_NAME,
      commentId,
      body: `/approve-uat ${manifestDigest}`,
    });
    await new GithubSyncService(pool).processBatch(10);

    const notifications: ApprovalNotificationEvent[] = [];
    let loseLease = true;
    const fetchFn = fakeGithubFetch(async () => {
      if (loseLease) {
        // What the expired-lease sweep does while this worker is still waiting for GitHub.
        await pool.query(
          "UPDATE release_approval_verifications SET state = 'pending', lease_until = NULL WHERE comment_id = $1",
          [commentId],
        );
      }
      return new Response(
        JSON.stringify({
          id: commentId,
          html_url: `https://github.com/${LINKED_REPO_FULL_NAME}/pull/105#issuecomment-${commentId}`,
          body: `/approve-uat ${manifestDigest}`,
          user: { id: OWNER_GITHUB_ID, type: "User", login: "test-user-01" },
          created_at: createdAt,
          updated_at: createdAt,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const verifyService = buildVerifyService({ fetchFn, notifications });
    const receipts = () =>
      pool.query<{ id: string }>("SELECT id FROM release_approvals WHERE source_comment_id = $1", [commentId]);

    await verifyService.processBatch(1);
    expect((await receipts()).rows).toHaveLength(0);
    expect(notifications).toHaveLength(0);

    loseLease = false;
    await verifyService.processBatch(1);
    const rows = (await receipts()).rows;
    expect(rows).toHaveLength(1);
    const audit = await pool.query(
      "SELECT 1 FROM audit_events WHERE action = 'release.approval_recorded' AND target_id = $1",
      [rows[0]!.id],
    );
    expect(audit.rowCount).toBe(1);
    expect(notifications).toHaveLength(1);
  });

  it("12: when flag is disabled, loop does not start and processor only enqueues pending without calling GitHub", async () => {
    const workerCfg = loadWorkerConfig({ DATABASE_URL: process.env.TEST_DATABASE_URL! });
    expect(workerCfg.releaseApprovalVerify?.enabled).toBe(false);

    const commentId = 7433253412;
    await postIssueCommentWebhook({
      repoId: LINKED_REPO_ID,
      repoFullName: LINKED_REPO_FULL_NAME,
      commentId,
      body: `/approve-uat ${manifestDigest}`,
    });
    await new GithubSyncService(pool).processBatch(10);

    const fetchFn = vi.fn() as unknown as typeof fetch;
    const notifications: ApprovalNotificationEvent[] = [];
    const verifyService = buildVerifyService({ fetchFn, notifications });
    const loop = new ApprovalVerifyLoop(verifyService, {
      enabled: workerCfg.releaseApprovalVerify?.enabled ?? false,
    });
    expect(loop.start()).toBe(false);
    expect(loop.isRunning()).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();

    const qRow = await pool.query<{ state: string }>(
      "SELECT state FROM release_approval_verifications WHERE comment_id = $1",
      [commentId],
    );
    expect(qRow.rows[0]).toEqual({ state: "pending" });
  });
});
