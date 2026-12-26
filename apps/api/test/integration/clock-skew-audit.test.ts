import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import {
  computeReleaseManifestDigest,
  SUPPORT_CONVERSATION_TTL_SECONDS,
  type ReleaseManifestV1,
} from "@aidevteam/contracts";
import {
  checkReleaseEligibility,
  checkReleaseGate,
  createPool,
  createReleaseManifest,
  createRunnerCredential,
  grantRole,
  migrateUp,
  openReleaseTrain,
  attachReleaseTrainManifest,
  purgeExpiredRunEvents,
  purgeExpiredSupportData,
  seed,
  type Pool,
} from "@aidevteam/db";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { RunQueue } from "../../src/runs/run-queue.service";
import { testConfig } from "../helpers";

const ORIGIN = "https://cc.example.com";
const APPROVER_GITHUB_ID = 900000010;
const TARGET_SHA = "0123456789abcdef0123456789abcdef01234567";
const API_IMAGE_REF = `ghcr.io/example-org/api@sha256:${"a".repeat(64)}`;
const WEB_IMAGE_REF = `ghcr.io/example-org/web@sha256:${"b".repeat(64)}`;
const FAKE_SUPPORT_SECRET = ["fake", "support", "hmac", "secret", "audit", "01"].join("-");
const FAKE_SUPPORT_SECRET_REF = "env:AIDEV_SECRET_SUPPORT_CLOCK_AUDIT";
const FAKE_LEGACY_WORKER_TOKEN = ["wkr", "FAKE", "clock_audit_legacy_token_01"].join("_");

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used in tests");
  },
};

function signIdentityToken(payload: Record<string, unknown>, secret: string): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigB64 = createHmac("sha256", secret).update(payloadB64, "utf8").digest("base64url");
  return `${payloadB64}.${sigB64}`;
}

async function dbNow(pool: Pool): Promise<Date> {
  const res = await pool.query<{ now: Date }>("SELECT now() AS now");
  return res.rows[0]!.now;
}

describe("AUDIT-CLOCK-1: DB vs Node clock skew reproductions", { timeout: 60_000 }, () => {
  let pool: Pool;
  let app: INestApplication;
  let queue: RunQueue;
  let orgAId: string;
  let projectAId: string;
  let workerMockId: string;
  let adminCookie: string;
  let supportEnvId: string;
  let supportProductId: string;
  let supportPublishableKey: string;
  let tmpPolicyDir: string;
  let tmpPolicyFile: string;
  let taskCounter = 1000;

  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    const url = process.env.TEST_DATABASE_URL;
    if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
      throw new Error("TEST_DATABASE_URL with a *_test database is required");
    }
    process.env.AIDEV_SECRET_SUPPORT_CLOCK_AUDIT = FAKE_SUPPORT_SECRET;

    pool = createPool(url, { max: 10 });
    await pool.query("DROP SCHEMA IF EXISTS public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });

    for (const id of [APPROVER_GITHUB_ID, 900000011]) {
      await pool.query(
        "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING",
        [id],
      );
      await pool.query(
        "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [id, `test-user-${id}`],
      );
    }
    await grantRole(pool, APPROVER_GITHUB_ID, "org-test-a", "org_admin");

    const sessToken = randomBytes(32).toString("base64url");
    await pool.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       SELECT id, $2, now() + interval '1 hour' FROM users WHERE github_user_id = $1`,
      [APPROVER_GITHUB_ID, createHash("sha256").update(sessToken).digest()],
    );
    adminCookie = `${SESSION_COOKIE}=${sessToken}`;

    queue = new RunQueue(pool);

    app = await createApp({
      config: testConfig({
        workerApi: {
          enabled: true,
          tokenSha256: [createHash("sha256").update(FAKE_LEGACY_WORKER_TOKEN).digest("hex")],
          legacyTokenOrg: null,
          globalMaxConcurrency: 3,
          leaseMs: 120_000,
          heartbeatMs: 40_000,
        },
        supportGateway: {
          enabled: true,
          rateLimit: {
            windowSeconds: 60,
            handshakePerIp: 100,
            handshakePerKey: 100,
            messagePerIp: 100,
            messagePerConversation: 100,
          },
        },
      }),
      pool,
      githubClient: noGithub,
      supportSecretResolver: () => FAKE_SUPPORT_SECRET,
    });
    await app.init();

    orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;

    await api()
      .post("/projects")
      .set("Origin", ORIGIN)
      .set("Cookie", adminCookie)
      .send({ slug: "clock-audit", name: "Clock Audit Project" })
      .expect(201);
    projectAId = (
      await pool.query<{ id: string }>(
        "SELECT id FROM projects WHERE org_id = $1 AND slug = 'clock-audit'",
        [orgAId],
      )
    ).rows[0]!.id;

    await api()
      .post("/workers")
      .set("Origin", ORIGIN)
      .set("Cookie", adminCookie)
      .send({
        slug: "clock-worker-mock",
        name: "Clock Worker Mock",
        type: "mock",
        workspacePath: "/tmp/clock-worker-mock",
      })
      .expect(201);
    workerMockId = (
      await pool.query<{ id: string }>(
        "SELECT id FROM workers WHERE org_id = $1 AND slug = 'clock-worker-mock'",
        [orgAId],
      )
    ).rows[0]!.id;

    await api()
      .post("/projects/clock-audit/support-product")
      .set("Origin", ORIGIN)
      .set("Cookie", adminCookie)
      .send({ product_slug: "clock-audit-product", display_name: "Clock Audit Product" })
      .expect(201);
    supportProductId = (
      await pool.query<{ id: string }>(
        "SELECT id FROM support_products WHERE org_id = $1 AND product_slug = 'clock-audit-product'",
        [orgAId],
      )
    ).rows[0]!.id;

    const envRes = await api()
      .post("/projects/clock-audit/support-product/environments")
      .set("Origin", ORIGIN)
      .set("Cookie", adminCookie)
      .send({
        environment: "staging",
        allowed_origins: ["https://app.example.com"],
        identity_verification_secret_ref: FAKE_SUPPORT_SECRET_REF,
      })
      .expect(201);
    supportEnvId = envRes.body.id;
    supportPublishableKey = envRes.body.publishable_key_id;

    tmpPolicyDir = mkdtempSync(join(tmpdir(), "clock-skew-policy-"));
    tmpPolicyFile = join(tmpPolicyDir, "approval-policy.yaml");
    const basePolicy = parseYaml(
      readFileSync(resolve(process.cwd(), "../../policies/approval-policy.yaml"), "utf8"),
    ) as Record<string, unknown>;
    basePolicy.timezone = "UTC";
    (basePolicy.release_train as Record<string, unknown>).execution_windows_local = ["00:00"];
    (basePolicy.release_train as Record<string, unknown>).max_batches_per_project_per_day = 1;
    (basePolicy.approval_channel as Record<string, unknown>).allowed_approver_user_ids = [
      APPROVER_GITHUB_ID,
    ];
    (basePolicy.approval_record as Record<string, unknown>).ttl_minutes = 60;
    writeFileSync(tmpPolicyFile, stringifyYaml(basePolicy), "utf8");
  });

  afterAll(async () => {
    vi.useRealTimers();
    delete process.env.AIDEV_SECRET_SUPPORT_CLOCK_AUDIT;
    if (tmpPolicyDir) rmSync(tmpPolicyDir, { recursive: true, force: true });
    if (app) await app.close();
    if (pool) await pool.end();
  });

  beforeEach(async () => {
    vi.useRealTimers();
    await pool.query(
      "DELETE FROM agent_runs ar WHERE NOT EXISTS (SELECT 1 FROM run_events re WHERE re.run_id = ar.id)",
    );
    await pool.query("DELETE FROM worker_instances");
    await pool.query("DELETE FROM runner_credentials");
    await pool.query("DELETE FROM rate_limit_hits");
    await pool.query("DELETE FROM support_tickets");
    await pool.query("DELETE FROM support_messages");
    await pool.query("DELETE FROM support_conversations");
    await pool.query("DELETE FROM support_token_nonces");
    await pool.query("DELETE FROM support_tenants");
    await pool.query("DELETE FROM release_trains");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function createTask(): Promise<string> {
    const num = ++taskCounter;
    const res = await pool.query<{ id: string }>(
      `INSERT INTO tasks (org_id, project_id, number, title, status)
       VALUES ($1, $2, $3, $4, 'BACKLOG')
       RETURNING id`,
      [orgAId, projectAId, num, `Clock Audit Task ${num}`],
    );
    const id = res.rows[0]!.id;
    await pool.query("UPDATE tasks SET status = 'TODO' WHERE id = $1", [id]);
    return id;
  }

  // Bug #1 (High) — FIXED in #411 (FIX-FLAKY-1): isBreakerOpen now receives db_now. Kept as a regression test.
  // Original issue: RunQueue.handlePostCompletionRetry called isBreakerOpen(recentRuns) without db_now,
  // so retry-policy.ts compares DB finished_at (now()) against Node new Date().
  // When PostgreSQL is ahead of Node by even a few ms, age < 0 -> circuit breaker stays CLOSED (fail-open).
  it(
    "[High #1] circuit breaker opens even when PG clock is 25ms ahead of Node clock (fixed #411)",
    async () => {
      const taskId = await createTask();
      const instanceId = await queue.registerInstance("clock-inst-breaker", 1);

      for (let i = 1; i <= 4; i++) {
        const ins = await pool.query<{ id: string }>(
          `INSERT INTO agent_runs (org_id, task_id, worker_id, attempt)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [orgAId, taskId, workerMockId, i],
        );
        await pool.query("UPDATE agent_runs SET status = 'RUNNING' WHERE id = $1", [ins.rows[0]!.id]);
        await pool.query(
          `UPDATE agent_runs
              SET status = 'FAILED', error_code = 'timeout', finished_at = now() - ($2 || ' minutes')::interval
            WHERE id = $1`,
          [ins.rows[0]!.id, 5 - i],
        );
      }

      const run5Res = await pool.query<{ id: string }>(
        `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
         VALUES ($1, $2, $3, 'QUEUED', 5, 0) RETURNING id`,
        [orgAId, taskId, workerMockId],
      );
      const run5Id = run5Res.rows[0]!.id;
      const claim5 = await queue.claim(instanceId, 30_000);
      expect(claim5?.id).toBe(run5Id);

      // Pin Node Date 25ms behind DB now() so complete()'s DB finished_at > Node new Date().
      const pgNow = await dbNow(pool);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(pgNow.getTime() - 25));

      await queue.complete(run5Id, claim5!.claimToken, {
        status: "FAILED",
        errorCode: "timeout",
        summary: "Timed out",
      });

      const check5 = await pool.query<{ dead_letter_reason: string | null }>(
        "SELECT dead_letter_reason FROM agent_runs WHERE id = $1",
        [run5Id],
      );
      expect(check5.rows[0]!.dead_letter_reason).toBe("circuit_open");

      const retries = await pool.query("SELECT id FROM agent_runs WHERE retry_of = $1", [run5Id]);
      expect(retries.rows).toHaveLength(0);
    },
  );

  // Bug #2 (High): WorkerApiController.authorize compares DB runner_credentials.expires_at
  // against Node Date.now(). When PG is ahead of Node by 2s, an already-expired token is accepted (fail-open).
  it.fails(
    "[High #2] worker-api accepts an expired runner credential when Node clock lags 2s behind PG",
    async () => {
      const cred = await createRunnerCredential(pool, {
        orgSlug: "org-test-a",
        label: "clock-skew-runner",
        expiresDays: 1,
        githubUserId: APPROVER_GITHUB_ID,
      });

      // Credential expired 500ms ago according to PostgreSQL now().
      await pool.query(
        "UPDATE runner_credentials SET expires_at = now() - interval '500 milliseconds' WHERE id = $1",
        [cred.id],
      );

      const pgNow = await dbNow(pool);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(pgNow.getTime() - 2_000));

      await api()
        .post("/worker-api/v1/instances")
        .set("Authorization", `Bearer ${cred.token}`)
        .send({ label: "skew-instance", maxConcurrency: 1 })
        .expect(401);
    },
  );

  // Bug #3 (Med): SupportEmbedService.handshake writes token_expires_at using Node Date.now() + TTL,
  // while embed-auth.ts checks c.token_expires_at > now() on PostgreSQL.
  // When Node is 5s ahead of PG, the issued token stays valid 5s past TTL on PG clock (fail-open).
  it.fails(
    "[Med #3] support embed handshake writes token_expires_at from Node clock rather than DB now() + TTL",
    async () => {
      const pgNow = await dbNow(pool);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(pgNow.getTime() + 5_000));

      const res = await api()
        .post("/support/embed/handshake")
        .set("Origin", "https://app.example.com")
        .send({
          publishable_key_id: supportPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
        })
        .expect(200);

      const dbRow = await pool.query<{ token_expires_at: Date; db_now: Date }>(
        "SELECT token_expires_at, now() AS db_now FROM support_conversations WHERE id = $1",
        [res.body.conversation_id],
      );
      const { token_expires_at: expiresAt, db_now: dbAfter } = dbRow.rows[0]!;
      expect(expiresAt.getTime()).toBeLessThanOrEqual(
        dbAfter.getTime() + SUPPORT_CONVERSATION_TTL_SECONDS * 1000,
      );
    },
  );

  // Bug #4 (Med): SupportEmbedService.handshake verifies JWT exp against Node Date.now() with 30s skew,
  // writes nonce expires_at = (claims.exp + 30s), and immediately cleans nonces with DB WHERE expires_at < now().
  // When PG is 35s ahead of Node, the freshly stored nonce is deleted in the same request, allowing JWT replay (fail-open).
  it.fails(
    "[Med #4] support embed nonce cleanup deletes still-accepted JWT nonce when PG is 35s ahead of Node",
    async () => {
      const pgNow = await dbNow(pool);
      const pgNowSec = Math.floor(pgNow.getTime() / 1000);

      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(pgNow.getTime() - 35_000));

      const token = signIdentityToken(
        {
          v: 1,
          sub: "end-user-skew-01",
          tenant: "a1".repeat(32),
          product: "clock-audit-product",
          env: "staging",
          iat: pgNowSec - 120,
          exp: pgNowSec - 32,
          nonce: "nonce-skew-replay-01",
        },
        FAKE_SUPPORT_SECRET,
      );

      await api()
        .post("/support/embed/handshake")
        .set("Origin", "https://app.example.com")
        .send({
          publishable_key_id: supportPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
          identity_token: token,
        })
        .expect(200);

      // Replaying the exact same token must be rejected with 401 replayed_nonce.
      await api()
        .post("/support/embed/handshake")
        .set("Origin", "https://app.example.com")
        .send({
          publishable_key_id: supportPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
          identity_token: token,
        })
        .expect(401);
    },
  );

  // Bug #5 (Med): purgeExpiredRunEvents computes cutoff using Node new Date() instead of DB now().
  // With retentionDays = 30 and Node 5s ahead of PG, rows aged 29d23h59m58s match Node cutoff
  // and hit migration 0058 trigger (OLD.created_at < now() - interval '30 days'), crashing the job.
  it.fails(
    "[Med #5] purgeExpiredRunEvents fails on 0058 guard trigger when Node clock is 5s ahead of PG",
    async () => {
      const taskId = await createTask();
      const runId = (
        await pool.query<{ id: string }>(
          `INSERT INTO agent_runs (org_id, task_id, worker_id, status)
           VALUES ($1, $2, $3, 'QUEUED') RETURNING id`,
          [orgAId, taskId, workerMockId],
        )
      ).rows[0]!.id;

      await pool.query(
        `INSERT INTO run_events (run_id, org_id, seq, kind, payload_redacted, created_at)
         VALUES ($1, $2, 1, 'turn', '{}'::jsonb, now() - interval '30 days' + interval '2 seconds')`,
        [runId, orgAId],
      );

      const pgNow = await dbNow(pool);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(pgNow.getTime() + 5_000));

      const result = await purgeExpiredRunEvents(pool, {
        retentionDays: 30,
        source: "cli",
      });
      expect(result.total).toBe(0);
    },
  );

  // Bug #6 (Med): purgeExpiredSupportData computes cutoff using Node new Date() instead of DB now().
  // When Node is 5s ahead of PG, a closed ticket 89d23h59m58s old on DB clock is deleted early.
  it.fails(
    "[Med #6] purgeExpiredSupportData deletes support ticket before 90d DB retention when Node is 5s ahead of PG",
    async () => {
      const hs = await api()
        .post("/support/embed/handshake")
        .set("Origin", "https://app.example.com")
        .send({
          publishable_key_id: supportPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
        })
        .expect(200);
      const convId = hs.body.conversation_id as string;

      const ticketId = (
        await pool.query<{ id: string }>(
          `INSERT INTO support_tickets (
             org_id, project_id, product_id, product_env_id, conversation_id,
             tenant_hash, end_user_ref, kind, title, description, status, closed_at
           )
           VALUES (
             $1, $2, $3, $4, $5,
             $6, 'user-clock-1', 'bug', 'Closed ticket near 90d', 'Test body',
             'closed', now() - interval '90 days' + interval '2 seconds'
           )
           RETURNING id`,
          [orgAId, projectAId, supportProductId, supportEnvId, convId, "d".repeat(64)],
        )
      ).rows[0]!.id;

      const pgNow = await dbNow(pool);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(pgNow.getTime() + 5_000));

      const result = await purgeExpiredSupportData(pool, {
        retentionDays: 90,
        source: "worker",
      });
      expect(result.total.tickets).toBe(0);

      const remaining = await pool.query("SELECT id FROM support_tickets WHERE id = $1", [ticketId]);
      expect(remaining.rows).toHaveLength(1);
    },
  );

  // Bug #7a (Med): checkReleaseEligibility uses Node new Date() instead of DB now().
  // When Node is 5s behind PG, an approval receipt expired 2s ago on DB clock is still reported eligible (fail-open).
  it.fails(
    "[Med #7a] checkReleaseEligibility marks expired approval eligible when Node lags 5s behind PG",
    async () => {
      const manifestObj: ReleaseManifestV1 = {
        manifest_version: 1,
        project_slug: "clock-audit",
        release_version: "0.1.0",
        kind: "release_train",
        target_sha: TARGET_SHA,
        images: [
          { name: "api", ref: API_IMAGE_REF },
          { name: "web", ref: WEB_IMAGE_REF },
        ],
        pipeline_runs: [{ workflow: "ci", run_id: "9001" }],
        pull_requests: [1],
        migrations: [],
        rollback_plan: "Roll back image.",
        policy_version: "1.0.3",
      };
      const created = await createReleaseManifest(
        pool,
        "org-test-a",
        "clock-audit",
        manifestObj,
        APPROVER_GITHUB_ID,
      );
      const digest = computeReleaseManifestDigest(manifestObj);

      await pool.query(
        `INSERT INTO release_approvals (
           org_id, project_id, manifest_id, environment, decision, target_sha,
           release_manifest_digest, pipeline_run_id, approver_github_user_id,
           source_comment_id, source_repo_id, source_comment_url, decided_at
         )
         VALUES (
           $1, $2, $3, 'production', 'approved', $4,
           $5, '9001', $6,
           900001, 9000000901, 'https://github.com/example-org/example-repo/pull/1#issuecomment-900001',
           now() - interval '60 minutes' - interval '2 seconds'
         )`,
        [orgAId, projectAId, created.id, TARGET_SHA, digest, APPROVER_GITHUB_ID],
      );

      const pgNow = await dbNow(pool);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(pgNow.getTime() - 5_000));

      const outcome = await checkReleaseEligibility(pool, {
        orgSlug: "org-test-a",
        projectSlug: "clock-audit",
        environment: "production",
        manifestDigest: digest,
        targetSha: TARGET_SHA,
        pipelineRunId: "9001",
        policyFilePath: tmpPolicyFile,
      });

      expect(outcome.status).toBe("checked");
      if (outcome.status === "checked") {
        expect(outcome.result.eligible).toBe(false);
      }
    },
  );

  // Bug #7b (Med): checkReleaseGate uses Node new Date() instead of DB now().
  // When Node is 5s behind PG, an expired production approval passes the deploy gate (fail-open).
  it.fails(
    "[Med #7b] checkReleaseGate passes deploy gate with expired approval when Node lags 5s behind PG",
    async () => {
      const manifestObj: ReleaseManifestV1 = {
        manifest_version: 1,
        project_slug: "clock-audit",
        release_version: "0.1.1",
        kind: "release_train",
        target_sha: TARGET_SHA,
        images: [
          { name: "api", ref: API_IMAGE_REF },
          { name: "web", ref: WEB_IMAGE_REF },
        ],
        pipeline_runs: [{ workflow: "ci", run_id: "9002" }],
        pull_requests: [2],
        migrations: [],
        rollback_plan: "Roll back image.",
        policy_version: "1.0.3",
      };
      const created = await createReleaseManifest(
        pool,
        "org-test-a",
        "clock-audit",
        manifestObj,
        APPROVER_GITHUB_ID,
      );
      const digest = computeReleaseManifestDigest(manifestObj);

      await pool.query(
        `INSERT INTO release_approvals (
           org_id, project_id, manifest_id, environment, decision, target_sha,
           release_manifest_digest, pipeline_run_id, approver_github_user_id,
           source_comment_id, source_repo_id, source_comment_url, decided_at
         )
         VALUES (
           $1, $2, $3, 'production', 'approved', $4,
           $5, '9002', $6,
           900002, 9000000901, 'https://github.com/example-org/example-repo/pull/2#issuecomment-900002',
           now() - interval '60 minutes' - interval '2 seconds'
         )`,
        [orgAId, projectAId, created.id, TARGET_SHA, digest, APPROVER_GITHUB_ID],
      );

      // Pin Node Date before opening the train so train_date matches checkReleaseGate even near UTC midnight.
      const pgNow = await dbNow(pool);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(pgNow.getTime() - 5_000));

      const opened = await openReleaseTrain(pool, {
        orgSlug: "org-test-a",
        projectSlug: "clock-audit",
        githubUserId: APPROVER_GITHUB_ID,
        window: "00:00",
        policyFilePath: tmpPolicyFile,
      });
      expect(opened.status).toBe("opened");
      if (opened.status === "opened") {
        await attachReleaseTrainManifest(pool, {
          orgSlug: "org-test-a",
          projectSlug: "clock-audit",
          trainDate: opened.trainDate,
          trainWindow: opened.trainWindow,
          manifestDigest: digest,
          githubUserId: APPROVER_GITHUB_ID,
        });
      }

      const outcome = await checkReleaseGate(pool, {
        orgSlug: "org-test-a",
        projectSlug: "clock-audit",
        manifestDigest: digest,
        targetSha: TARGET_SHA,
        pipelineRunId: "9002",
        apiImage: API_IMAGE_REF,
        webImage: WEB_IMAGE_REF,
        policyFilePath: tmpPolicyFile,
      });

      expect(outcome.status).toBe("checked");
      if (outcome.status === "checked") {
        expect(outcome.result.ok).toBe(false);
      }
    },
  );
});
