import { computeReleaseManifestDigest, type ReleaseManifestV1 } from "@aidevteam/contracts";
import { createPool, migrateUp, openHotfix, seed, type Pool } from "@aidevteam/db";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RELEASE_POLICY_V1_0_3_FIXTURE } from "@aidevteam/contracts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import { GithubAppJwtSigner } from "../../src/github/client/app-jwt";
import { GithubHttpClient } from "../../src/github/client/github-http";
import { InstallationTokenProvider } from "../../src/github/client/installation-token";
import {
  NotificationEmailSender,
  type EmailMessage,
  type EmailTransport,
} from "../../src/notifications/email-sender";
import {
  NOTICE_NO_REPLY_APPROVAL,
  NOTICE_SECURITY_INCIDENT,
} from "../../src/notifications/email-template";
import { NotificationOutboxService } from "../../src/notifications/notification-outbox.service";
import {
  ApprovalVerifyService,
  createApprovalVerifyGithubClient,
} from "../../src/release-approvals/approval-verify.service";
import { OutboxApprovalNotificationPort } from "../../src/release-approvals/notification.port";

const APP_ID = 6002521;
const INSTALLATION_ID = 187716338;
const OWNER_GITHUB_ID = 900000001;
const LINKED_REPO_ID = 900009201;
const LINKED_REPO_FULL_NAME = "example-org/notif-approval-repo";
const TARGET_SHA = "0123456789abcdef0123456789abcdef01234567";

let pool: Pool;
let runtimePrivateKeyPem: string;
let orgAId: string;
let projectAId: string;
let manifestDigest: string;
const tmpDirs: string[] = [];

function writeTempPolicy(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "p6-10-api-"));
  tmpDirs.push(dir);
  const filePath = path.join(dir, "policy.yaml");
  const draft = structuredClone(RELEASE_POLICY_V1_0_3_FIXTURE) as unknown as Record<string, unknown>;
  (draft.owner_decision as Record<string, unknown>).github_owner_user_id = OWNER_GITHUB_ID;
  (draft.owner_decision as Record<string, unknown>).github_owner_username = "test-user-01";
  (draft.approval_channel as Record<string, unknown>).allowed_approver_user_ids = [OWNER_GITHUB_ID];
  writeFileSync(filePath, stringify(draft), "utf8");
  return filePath;
}

function buildManifestObject(projectSlug: string): ReleaseManifestV1 {
  return {
    manifest_version: 1,
    project_slug: projectSlug,
    release_version: "0.4.0",
    kind: "release_train",
    target_sha: TARGET_SHA,
    images: [{ name: "api", ref: `ghcr.io/example-org/api@sha256:${"a".repeat(64)}` }],
    pipeline_runs: [{ workflow: "ci", run_id: "47461651999" }],
    pull_requests: [205],
    migrations: ["0035_notification_outbox"],
    rollback_plan: "Roll back to previous image digest.",
    policy_version: "1.0.3",
  };
}

function fakeGithubFetch(
  commentResponder: (commentId: number) => Response | Promise<Response>,
): typeof fetch {
  const fakeToken = ["gh", "s_", "fake_install_token_", "0002"].join("");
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
  notificationPort: OutboxApprovalNotificationPort,
): ApprovalVerifyService {
  const signer = new GithubAppJwtSigner(APP_ID, runtimePrivateKeyPem);
  const httpClient = new GithubHttpClient({ fetchFn });
  const tokenProvider = new InstallationTokenProvider({
    installationId: INSTALLATION_ID,
    signer,
    httpClient,
  });
  return new ApprovalVerifyService(
    pool,
    createApprovalVerifyGithubClient(httpClient, tokenProvider),
    notificationPort,
    [OWNER_GITHUB_ID],
  );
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
    "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-notif-a', 'Proj Notif A') RETURNING id",
    [orgAId],
  );
  projectAId = projRes.rows[0]!.id;

  await pool.query(
    `INSERT INTO github_repositories (id, installation_id, full_name, private, archived, default_branch)
     VALUES ($1, $2, $3, true, false, 'main')`,
    [LINKED_REPO_ID, INSTALLATION_ID, LINKED_REPO_FULL_NAME],
  );
  await pool.query("INSERT INTO project_repositories (org_id, project_id, repo_id) VALUES ($1, $2, $3)", [
    orgAId,
    projectAId,
    LINKED_REPO_ID,
  ]);

  const manifestObj = buildManifestObject("proj-notif-a");
  manifestDigest = computeReleaseManifestDigest(manifestObj);
  await pool.query(
    `INSERT INTO release_manifests (
       org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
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
  );
});

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

afterAll(async () => {
  await pool?.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM release_approval_verifications");
});

describe("Email Notification Outbox & Transactional Enqueue Integration (P6-10 Phần D)", { timeout: 30_000 }, () => {
  it("enqueues outbox row atomically with recorded receipt and delivers email + audit via fake transport", async () => {
    const commentId = 8500000101;
    const commentUrl = `https://github.com/${LINKED_REPO_FULL_NAME}/pull/205#issuecomment-${commentId}`;
    await pool.query(
      "INSERT INTO release_approval_verifications (org_id, repo_id, comment_id, state) VALUES ($1, $2, $3, 'pending')",
      [orgAId, LINKED_REPO_ID, commentId],
    );

    const verifyService = buildVerifyService(
      fakeGithubFetch(() =>
        new Response(
          JSON.stringify({
            id: commentId,
            html_url: commentUrl,
            body: `/approve-production ${manifestDigest}`,
            user: { id: OWNER_GITHUB_ID, type: "User", login: "test-user-01" },
            created_at: "2026-12-06T06:00:00Z",
            updated_at: "2026-12-06T06:00:00Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
      new OutboxApprovalNotificationPort(),
    );

    expect(await verifyService.processBatch(10)).toBe(1);

    const outboxRes = await pool.query<{
      id: string;
      event_kind: string;
      state: string;
      payload: Record<string, unknown>;
    }>(
      "SELECT id, event_kind, state, payload FROM notification_outbox WHERE payload->>'comment_url' = $1",
      [commentUrl],
    );
    expect(outboxRes.rowCount).toBe(1);
    const outboxRow = outboxRes.rows[0]!;
    expect(outboxRow.event_kind).toBe("release_approval_recorded");
    expect(outboxRow.state).toBe("pending");
    expect(outboxRow.payload).not.toHaveProperty("body");

    const sentMessages: EmailMessage[] = [];
    const fakeTransport: EmailTransport = {
      sendMail: vi.fn(async (msg: EmailMessage) => {
        sentMessages.push(msg);
        return { messageId: "fake-msg-1" };
      }),
    };
    const sender = new NotificationEmailSender({
      from: "noreply@example.com",
      to: ["owner@example.com"],
      transport: fakeTransport,
    });
    const outboxService = new NotificationOutboxService(pool, sender);
    expect(await outboxService.processBatch(10)).toBe(1);

    const afterSend = await pool.query<{ state: string; sent_at: Date | null; lease_until: Date | null }>(
      "SELECT state, sent_at, lease_until FROM notification_outbox WHERE id = $1",
      [outboxRow.id],
    );
    expect(afterSend.rows[0]!.state).toBe("sent");
    expect(afterSend.rows[0]!.sent_at).not.toBeNull();
    expect(afterSend.rows[0]!.lease_until).toBeNull();

    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0]!.text).toContain(NOTICE_NO_REPLY_APPROVAL);
    expect(sentMessages[0]!.text).toContain(NOTICE_SECURITY_INCIDENT);
    expect(sentMessages[0]!.text).not.toContain("/approve-production");

    const auditRes = await pool.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM audit_events WHERE action = 'notification.email_sent' AND target_id = $1",
      [outboxRow.id],
    );
    expect(auditRes.rowCount).toBe(1);
    expect(JSON.stringify(auditRes.rows[0]!.metadata)).not.toContain("owner@example.com");
    expect(JSON.stringify(auditRes.rows[0]!.metadata)).not.toContain("noreply@example.com");
  });

  it("rolls back release_approvals receipt completely if outbox enqueue fails", async () => {
    const commentId = 8500000102;
    const commentUrl = `https://github.com/${LINKED_REPO_FULL_NAME}/pull/205#issuecomment-${commentId}`;
    await pool.query(
      "INSERT INTO release_approval_verifications (org_id, repo_id, comment_id, state) VALUES ($1, $2, $3, 'pending')",
      [orgAId, LINKED_REPO_ID, commentId],
    );

    const failingPort = new OutboxApprovalNotificationPort(async () => {
      throw new Error("simulated outbox insert failure");
    });
    const verifyService = buildVerifyService(
      fakeGithubFetch(() =>
        new Response(
          JSON.stringify({
            id: commentId,
            html_url: commentUrl,
            body: `/approve-uat ${manifestDigest}`,
            user: { id: OWNER_GITHUB_ID, type: "User", login: "test-user-01" },
            created_at: "2026-12-06T06:01:00Z",
            updated_at: "2026-12-06T06:01:00Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
      failingPort,
    );

    await verifyService.processBatch(10);

    const receipts = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM release_approvals WHERE source_comment_id = $1",
      [commentId],
    );
    expect(receipts.rows[0]!.n).toBe(0);

    const outboxRows = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM notification_outbox WHERE payload->>'comment_url' = $1",
      [commentUrl],
    );
    expect(outboxRows.rows[0]!.n).toBe(0);
  });

  it("retries up to 5 times on SMTP failure, then marks failed and writes audit without email addresses", async () => {
    const ins = await pool.query<{ id: string }>(
      `INSERT INTO notification_outbox (org_id, channel, event_kind, payload)
       VALUES ($1, 'email', 'release_approval_rejected', $2::jsonb)
       RETURNING id`,
      [
        orgAId,
        JSON.stringify({
          environment: "uat",
          digest: manifestDigest,
          approver_github_user_id: OWNER_GITHUB_ID,
          comment_url: `https://github.com/${LINKED_REPO_FULL_NAME}/pull/205#issuecomment-8500000103`,
          reason: "approver_not_allowed",
          occurred_at: "2026-12-06T06:02:00Z",
        }),
      ],
    );
    const outboxId = ins.rows[0]!.id;

    const failingTransport: EmailTransport = {
      sendMail: vi.fn(async () => {
        const err = new Error("SMTP connection refused for owner@example.com") as Error & { code?: string };
        err.code = "ECONNREFUSED";
        throw err;
      }),
    };
    const sender = new NotificationEmailSender({
      from: "noreply@example.com",
      to: ["owner@example.com"],
      transport: failingTransport,
    });
    const outboxService = new NotificationOutboxService(pool, sender, {
      backoffMs: () => 0,
    });

    for (let attempt = 1; attempt <= 4; attempt++) {
      await outboxService.processBatch(10);
      const row = await pool.query<{ state: string; attempts: number; last_error_code: string | null }>(
        "SELECT state, attempts, last_error_code FROM notification_outbox WHERE id = $1",
        [outboxId],
      );
      expect(row.rows[0]).toEqual({
        state: "pending",
        attempts: attempt,
        last_error_code: "ECONNREFUSED",
      });
    }

    await outboxService.processBatch(10);
    const finalRow = await pool.query<{ state: string; attempts: number; last_error_code: string | null }>(
      "SELECT state, attempts, last_error_code FROM notification_outbox WHERE id = $1",
      [outboxId],
    );
    expect(finalRow.rows[0]).toEqual({
      state: "failed",
      attempts: 5,
      last_error_code: "ECONNREFUSED",
    });

    const auditRes = await pool.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM audit_events WHERE action = 'notification.email_failed' AND target_id = $1",
      [outboxId],
    );
    expect(auditRes.rowCount).toBe(1);
    expect(auditRes.rows[0]!.metadata).toMatchObject({
      channel: "email",
      event_kind: "release_approval_rejected",
      attempts: 5,
      error_code: "ECONNREFUSED",
    });
    expect(JSON.stringify(auditRes.rows[0]!.metadata)).not.toContain("owner@example.com");
  });

  it("delivers hotfix_opened notification enqueued by openHotfix via outbox worker", async () => {
    const policyPath = writeTempPolicy();
    const incidentId = "INC-20261206-099";
    const res = await openHotfix(pool, {
      orgSlug: "org-test-a",
      projectSlug: "proj-notif-a",
      incidentId,
      severity: "SEV1",
      justificationText: "SEV1 emergency database connection exhaustion in production.",
      githubUserId: OWNER_GITHUB_ID,
      policyFilePath: policyPath,
    });
    expect(res.status).toBe("opened");

    const sent: EmailMessage[] = [];
    const sender = new NotificationEmailSender({
      from: "noreply@example.com",
      to: ["owner@example.com"],
      transport: {
        sendMail: vi.fn(async (msg: EmailMessage) => {
          sent.push(msg);
          return { messageId: "hf-msg-1" };
        }),
      },
    });
    const outboxService = new NotificationOutboxService(pool, sender);
    expect(await outboxService.processBatch(10)).toBeGreaterThanOrEqual(1);

    const hfMail = sent.find((m) => m.text.includes(incidentId));
    expect(hfMail).toBeDefined();
    expect(hfMail!.subject).toContain("[Control Center]");
    expect(hfMail!.subject).toContain("hotfix_opened");
    expect(hfMail!.text).toContain("SEV1");
    expect(hfMail!.text).toContain(NOTICE_NO_REPLY_APPROVAL);
  });
});
