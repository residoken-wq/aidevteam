import {
  computeReleaseManifestDigest,
  type ReleaseManifestV1,
} from "@aidevteam/contracts";
import { createPool, migrateUp, seed, type Pool } from "@aidevteam/db";
import type { INestApplication } from "@nestjs/common";
import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { GithubAppJwtSigner } from "../../src/github/client/app-jwt";
import { GithubHttpClient } from "../../src/github/client/github-http";
import { InstallationTokenProvider } from "../../src/github/client/installation-token";
import { GithubSyncService } from "../../src/github/sync/sync.service";
import {
  ApprovalVerifyService,
  createApprovalVerifyGithubClient,
} from "../../src/release-approvals/approval-verify.service";
import type {
  ApprovalNotificationEvent,
  ApprovalNotificationPort,
} from "../../src/release-approvals/notification.port";
import { testConfig } from "../helpers";

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

const APP_ID = 6002521;
const INSTALLATION_ID = 187716901;
const OWNER_GITHUB_ID = 900000951;
const UNAUTHORIZED_GITHUB_ID = 900000952;
const LINKED_REPO_ID = 900009951;
const LINKED_REPO_FULL_NAME = "example-org/p612-policy-gates";
const TARGET_SHA = "0123456789abcdef0123456789abcdef01234567";
const WEBHOOK_SECRET = ["fake", "webhook", "secret", "for", "p612", "tests", "only", "9999"].join("-");

let pool: Pool;
let app: INestApplication;
let runtimePrivateKeyPem: string;
let orgId: string;
let projectId: string;
let manifestDigest: string;

function signWebhook(rawBody: string): string {
  const sig = createHmac("sha256", WEBHOOK_SECRET).update(rawBody).digest("hex");
  return `sha256=${sig}`;
}

function buildManifestObject(): ReleaseManifestV1 {
  return {
    manifest_version: 1,
    project_slug: "proj-p612-api",
    release_version: "0.9.5",
    kind: "release_train",
    target_sha: TARGET_SHA,
    images: [{ name: "api", ref: `ghcr.io/example-org/api@sha256:${"a".repeat(64)}` }],
    pipeline_runs: [{ workflow: "ci", run_id: "90000095001" }],
    pull_requests: [951],
    migrations: [],
    rollback_plan: "Roll back image digest.",
    policy_version: "1.0.3",
  };
}

function fakeGithubFetch(
  commentResponder: (commentId: number) => Response | Promise<Response>,
): typeof fetch {
  const fakeToken = ["gh", "s_", "fake_install_token_", "p612"].join("");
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

function buildVerifyService(
  fetchFn: typeof fetch,
  notifications: ApprovalNotificationEvent[],
): ApprovalVerifyService {
  const signer = new GithubAppJwtSigner(APP_ID, runtimePrivateKeyPem);
  const httpClient = new GithubHttpClient({ fetchFn });
  const tokenProvider = new InstallationTokenProvider({
    installationId: INSTALLATION_ID,
    signer,
    httpClient,
  });
  const ghClient = createApprovalVerifyGithubClient(httpClient, tokenProvider);
  const notificationPort: ApprovalNotificationPort = {
    notify(event) {
      notifications.push(event);
    },
  };
  return new ApprovalVerifyService(pool, ghClient, notificationPort, [OWNER_GITHUB_ID]);
}

async function sendIssueCommentWebhook(params: {
  commentId: number;
  body: string;
  userId?: number;
  userType?: string;
  deliveryId?: string;
  deliveryTag?: string;
}) {
  const deliveryId = params.deliveryId ?? randomUUID();
  const raw = JSON.stringify({
    action: "created",
    ...(params.deliveryTag ? { delivery_tag: params.deliveryTag } : {}),
    installation: { id: INSTALLATION_ID },
    repository: { id: LINKED_REPO_ID, full_name: LINKED_REPO_FULL_NAME, private: true },
    issue: {
      number: 951,
      pull_request: { url: `https://api.github.com/repos/${LINKED_REPO_FULL_NAME}/pulls/951` },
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
  });
  return request(app.getHttpServer())
    .post("/webhooks/github")
    .set("Content-Type", "application/json")
    .set("X-GitHub-Event", "issue_comment")
    .set("X-GitHub-Delivery", deliveryId)
    .set("X-GitHub-Hook-Installation-Target-Type", "integration")
    .set("X-GitHub-Hook-Installation-Target-ID", String(APP_ID))
    .set("X-Hub-Signature-256", signWebhook(raw))
    .send(raw);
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

  orgId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  await pool.query(
    `INSERT INTO org_github_installations (org_id, installation_id, account_login, created_by_github_user_id)
     VALUES ($1, $2, 'org-test-a', $3)`,
    [orgId, INSTALLATION_ID, OWNER_GITHUB_ID],
  );
  projectId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-p612-api', 'Proj P612 API') RETURNING id",
      [orgId],
    )
  ).rows[0]!.id;

  await pool.query(
    `INSERT INTO github_repositories (id, installation_id, full_name, private, archived, default_branch)
     VALUES ($1, $2, $3, true, false, 'main')`,
    [LINKED_REPO_ID, INSTALLATION_ID, LINKED_REPO_FULL_NAME],
  );
  await pool.query(
    "INSERT INTO project_repositories (org_id, project_id, repo_id) VALUES ($1, $2, $3)",
    [orgId, projectId, LINKED_REPO_ID],
  );

  const manifestObj = buildManifestObject();
  manifestDigest = computeReleaseManifestDigest(manifestObj);
  await pool.query(
    `INSERT INTO release_manifests (
       org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      orgId,
      projectId,
      manifestDigest,
      TARGET_SHA,
      manifestObj.release_version,
      manifestObj.kind,
      JSON.stringify(manifestObj),
      OWNER_GITHUB_ID,
    ],
  );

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
});

describe("Policy Gates API Integration (P6-12)", { timeout: 30_000 }, () => {
  it("[G3] rejects /approve-production from Bot/AI and unauthorized human user without creating receipts", async () => {
    const botCommentId = 9433253001;
    const userCommentId = 9433253002;

    const botWebhook = await sendIssueCommentWebhook({
      commentId: botCommentId,
      body: `/approve-production ${manifestDigest}`,
      userId: OWNER_GITHUB_ID,
      userType: "User",
    });
    expect(botWebhook.status).toBe(202);

    const userWebhook = await sendIssueCommentWebhook({
      commentId: userCommentId,
      body: `/approve-production ${manifestDigest}`,
      userId: UNAUTHORIZED_GITHUB_ID,
      userType: "User",
    });
    expect(userWebhook.status).toBe(202);

    const syncRes = await new GithubSyncService(pool).processBatch(10);
    expect(syncRes.done).toBe(2);

    const notifications: ApprovalNotificationEvent[] = [];
    const fetchFn = fakeGithubFetch((commentId) => {
      const commentUrl = `https://github.com/${LINKED_REPO_FULL_NAME}/pull/951#issuecomment-${commentId}`;
      if (commentId === botCommentId) {
        return new Response(
          JSON.stringify({
            id: commentId,
            html_url: commentUrl,
            body: `/approve-production ${manifestDigest}`,
            user: { id: OWNER_GITHUB_ID, type: "Bot", login: "claude[bot]" },
            created_at: "2026-12-06T06:20:00Z",
            updated_at: "2026-12-06T06:20:00Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          id: commentId,
          html_url: commentUrl,
          body: `/approve-production ${manifestDigest}`,
          user: { id: UNAUTHORIZED_GITHUB_ID, type: "User", login: "test-user-02" },
          created_at: "2026-12-06T06:21:00Z",
          updated_at: "2026-12-06T06:21:00Z",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const verifySvc = buildVerifyService(fetchFn, notifications);
    const processed = await verifySvc.processBatch(10);
    expect(processed).toBe(2);

    const verifRows = await pool.query<{ comment_id: string; state: string; reason: string }>(
      "SELECT comment_id::text, state, reason FROM release_approval_verifications WHERE comment_id IN ($1, $2) ORDER BY comment_id",
      [botCommentId, userCommentId],
    );
    expect(verifRows.rows).toEqual([
      { comment_id: String(botCommentId), state: "rejected", reason: "author_not_user" },
      { comment_id: String(userCommentId), state: "rejected", reason: "approver_not_allowed" },
    ]);

    const receipts = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM release_approvals WHERE source_comment_id IN ($1, $2)",
      [botCommentId, userCommentId],
    );
    expect(Number(receipts.rows[0]!.count)).toBe(0);
    expect(notifications.every((n) => n.outcome === "rejected")).toBe(true);
  });

  it("[G7] deduplicates replayed webhook delivery ID and re-delivered approval comment ID to 1 receipt", async () => {
    const commentId = 9433253007;
    const commentUrl = `https://github.com/${LINKED_REPO_FULL_NAME}/pull/951#issuecomment-${commentId}`;
    const deliveryId = randomUUID();

    const firstDelivery = await sendIssueCommentWebhook({
      commentId,
      body: `/approve-production ${manifestDigest}`,
      deliveryId,
    });
    expect(firstDelivery.status).toBe(202);

    const replaySameDelivery = await sendIssueCommentWebhook({
      commentId,
      body: `/approve-production ${manifestDigest}`,
      deliveryId,
    });
    expect(replaySameDelivery.status).toBe(200);
    expect(replaySameDelivery.body).toEqual({ status: "duplicate" });

    // Same body with different delivery ID -> body replay protection returns 200 duplicate
    const replayDifferentDelivery = await sendIssueCommentWebhook({
      commentId,
      body: `/approve-production ${manifestDigest}`,
    });
    expect(replayDifferentDelivery.status).toBe(200);
    expect(replayDifferentDelivery.body).toEqual({ status: "duplicate" });

    // Re-deliver same comment_id with distinct payload -> 202 accepted, still 1 receipt
    const secondDelivery = await sendIssueCommentWebhook({
      commentId,
      body: `/approve-production ${manifestDigest}`,
      deliveryTag: "redelivery-2",
    });
    expect(secondDelivery.status).toBe(202);

    await new GithubSyncService(pool).processBatch(10);

    const notifications: ApprovalNotificationEvent[] = [];
    const fetchFn = fakeGithubFetch((id) =>
      new Response(
        JSON.stringify({
          id,
          html_url: commentUrl,
          body: `/approve-production ${manifestDigest}`,
          user: { id: OWNER_GITHUB_ID, type: "User", login: "test-user-01" },
          created_at: "2026-12-06T06:22:00Z",
          updated_at: "2026-12-06T06:22:00Z",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const verifySvc = buildVerifyService(fetchFn, notifications);
    await verifySvc.processBatch(10);

    // Even if verification is re-queued, ON CONFLICT (source_comment_id) DO NOTHING keeps 1 receipt
    await pool.query(
      "UPDATE release_approval_verifications SET state = 'pending' WHERE comment_id = $1",
      [commentId],
    );
    await verifySvc.processBatch(10);

    const receiptRows = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM release_approvals WHERE source_comment_id = $1",
      [commentId],
    );
    expect(Number(receiptRows.rows[0]!.count)).toBe(1);

    const deliveryRows = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM github_webhook_deliveries",
    );
    expect(Number(deliveryRows.rows[0]!.count)).toBe(2);
  });
});
