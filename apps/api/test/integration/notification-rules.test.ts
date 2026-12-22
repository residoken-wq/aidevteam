import { computeReleaseManifestDigest, type ReleaseManifestV1 } from "@aidevteam/contracts";
import { createPool, migrateUp, seed, type Pool } from "@aidevteam/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NotificationEmailSender,
  type EmailMessage,
  type EmailTransport,
} from "../../src/notifications/email-sender";
import { NOTICE_INFO_ONLY_NO_APPROVAL } from "../../src/notifications/email-template";
import { NotificationOutboxService } from "../../src/notifications/notification-outbox.service";
import { NotificationRulesService } from "../../src/notifications/rules/notification-rules.service";
import { startNotifierRuntime } from "../../src/notifier-main";

const USER_ID_A = 900000001;
const USER_ID_B = 900000002;
const TASK_TITLE_MARKER = "TEST-TASK-TITLE-MARKER";
const REPO_ID_A = 900009701;
const REPO_ID_B = 900009702;
const TARGET_SHA = "0123456789abcdef0123456789abcdef01234567";

let pool: Pool;
let orgAId: string;
let orgBId: string;
let orgArchivedId: string;
let projAId: string;
let projBId: string;
let workerAId: string;
let workerBId: string;
let taskAId: string;
let taskBId: string;
let manifestAId: string;
let manifestBId: string;
let digestA: string;
let digestB: string;

function makeManifest(projectSlug: string, version: string): ReleaseManifestV1 {
  return {
    manifest_version: 1,
    project_slug: projectSlug,
    release_version: version,
    kind: "release_train",
    target_sha: TARGET_SHA,
    images: [{ name: "api", ref: `ghcr.io/example-org/api@sha256:${"b".repeat(64)}` }],
    pipeline_runs: [{ workflow: "ci", run_id: "900000100" }],
    pull_requests: [101],
    migrations: ["0037_notification_rules"],
    rollback_plan: "Roll back to previous digest.",
    policy_version: "1.0.3",
  };
}

async function insertTerminalRun(opts: {
  orgId: string;
  taskId: string;
  workerId: string;
  status: "SUCCEEDED" | "FAILED" | "CANCELLED";
  queuedAt: Date;
  startedAt: Date | null;
  finishedAt: Date;
  errorCode?: string | null;
}): Promise<void> {
  const ins = await pool.query<{ id: string }>(
    `INSERT INTO agent_runs (org_id, task_id, worker_id, status, queued_at, available_at)
     VALUES ($1, $2, $3, 'QUEUED', $4, $4) RETURNING id`,
    [opts.orgId, opts.taskId, opts.workerId, opts.queuedAt],
  );
  const id = ins.rows[0]!.id;
  if (opts.startedAt !== null) {
    await pool.query("UPDATE agent_runs SET status = 'RUNNING', started_at = $2 WHERE id = $1", [
      id,
      opts.startedAt,
    ]);
  }
  await pool.query(
    "UPDATE agent_runs SET status = $2, finished_at = $3, error_code = $4 WHERE id = $1",
    [id, opts.status, opts.finishedAt, opts.errorCode ?? null],
  );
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

  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;
  orgArchivedId = (
    await pool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name, archived_at) VALUES ('org-test-archived', 'Org Archived', now()) RETURNING id",
    )
  ).rows[0]!.id;

  projAId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-rules-a', 'Proj Rules A') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  projBId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-rules-b', 'Proj Rules B') RETURNING id",
      [orgBId],
    )
  ).rows[0]!.id;

  workerAId = (
    await pool.query<{ id: string }>(
      `INSERT INTO workers (org_id, slug, name, type, workspace_path)
       VALUES ($1, 'worker-rules-a', 'Worker Rules A', 'mock', '/srv/workers/test-rules-a') RETURNING id`,
      [orgAId],
    )
  ).rows[0]!.id;
  workerBId = (
    await pool.query<{ id: string }>(
      `INSERT INTO workers (org_id, slug, name, type, workspace_path)
       VALUES ($1, 'worker-rules-b', 'Worker Rules B', 'mock', '/srv/workers/test-rules-b') RETURNING id`,
      [orgBId],
    )
  ).rows[0]!.id;

  taskAId = (
    await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, $3) RETURNING id",
      [orgAId, projAId, `${TASK_TITLE_MARKER} org A secret task`],
    )
  ).rows[0]!.id;
  taskBId = (
    await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, $3) RETURNING id",
      [orgBId, projBId, `${TASK_TITLE_MARKER} org B secret task`],
    )
  ).rows[0]!.id;

  const mA = makeManifest("proj-rules-a", "0.5.0");
  digestA = computeReleaseManifestDigest(mA);
  manifestAId = (
    await pool.query<{ id: string }>(
      `INSERT INTO release_manifests (org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [orgAId, projAId, digestA, TARGET_SHA, mA.release_version, mA.kind, JSON.stringify(mA), USER_ID_A],
    )
  ).rows[0]!.id;

  const mB = makeManifest("proj-rules-b", "0.6.0");
  digestB = computeReleaseManifestDigest(mB);
  manifestBId = (
    await pool.query<{ id: string }>(
      `INSERT INTO release_manifests (org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [orgBId, projBId, digestB, TARGET_SHA, mB.release_version, mB.kind, JSON.stringify(mB), USER_ID_B],
    )
  ).rows[0]!.id;
});

afterAll(async () => {
  await pool?.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM agent_runs");
});

describe("Notification rules & daily digest integration (P7-06)", { timeout: 30_000 }, () => {
  it("enqueues 1 outbox row per rule/org per Asia/Ho_Chi_Minh day (dedupe) and avoids sensitive leaks", async () => {
    const evalNow = new Date("2026-12-07T02:00:00.000Z"); // 09:00 +07:00 on 2026-12-07
    // Insert failing runs in orgA within 24h of evalNow
    await insertTerminalRun({
      orgId: orgAId,
      taskId: taskAId,
      workerId: workerAId,
      status: "FAILED",
      queuedAt: new Date(evalNow.getTime() - 20 * 60_000),
      startedAt: new Date(evalNow.getTime() - 19 * 60_000),
      finishedAt: new Date(evalNow.getTime() - 10 * 60_000),
      errorCode: "SENSITIVE_CODE_123",
    });
    await insertTerminalRun({
      orgId: orgAId,
      taskId: taskAId,
      workerId: workerAId,
      status: "SUCCEEDED",
      queuedAt: new Date(evalNow.getTime() - 15 * 60_000),
      startedAt: new Date(evalNow.getTime() - 14 * 60_000),
      finishedAt: new Date(evalNow.getTime() - 5 * 60_000),
    });

    const service = new NotificationRulesService(pool, {
      thresholds: {
        failureRateAbove: 0.2,
        queueWaitP95AboveMs: null,
        queuedMaxAgeMs: null,
        runningUnconfirmedAbove: null,
      },
      digestTimeLocal: "08:00",
    });

    const first = await service.evaluateAll(evalNow);
    expect(first).toEqual({
      orgsEvaluated: 2, // orgA and orgB (archived orgC skipped)
      alertsEnqueued: 1, // orgA failure_rate_above firing
      digestsEnqueued: 2, // orgA + orgB daily_digest
      orgErrors: 0,
    });

    // Second run same day (e.g. after notifier restart) -> deduped cleanly
    const restartedService = new NotificationRulesService(pool, {
      thresholds: {
        failureRateAbove: 0.2,
        queueWaitP95AboveMs: null,
        queuedMaxAgeMs: null,
        runningUnconfirmedAbove: null,
      },
      digestTimeLocal: "08:00",
    });
    const second = await restartedService.evaluateAll(new Date("2026-12-07T04:00:00.000Z"));
    expect(second).toEqual({
      orgsEvaluated: 2,
      alertsEnqueued: 0,
      digestsEnqueued: 0,
      orgErrors: 0,
    });

    const outboxRows = await pool.query<{
      org_id: string;
      event_kind: string;
      dedupe_key: string;
      payload: Record<string, unknown>;
    }>(
      `SELECT org_id, event_kind, dedupe_key, payload
         FROM notification_outbox
        WHERE event_kind IN ('run_alert_firing', 'daily_digest')
        ORDER BY event_kind, org_id`,
    );
    expect(outboxRows.rowCount).toBe(3);

    // No task title marker, no error_code, no email addresses in payloads
    for (const row of outboxRows.rows) {
      const json = JSON.stringify(row.payload);
      expect(json).not.toContain(TASK_TITLE_MARKER);
      expect(json).not.toContain("SENSITIVE_CODE_123");
      expect(json).not.toContain("@example.com");
      expect(row.org_id).not.toBe(orgArchivedId);
    }

    // Audit recorded only once per actually-enqueued row (no duplicate audit on dedupe)
    const auditRows = await pool.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM audit_events WHERE action = 'notification.rule_enqueued'",
    );
    expect(auditRows.rowCount).toBe(3);
    for (const row of auditRows.rows) {
      expect(JSON.stringify(row.metadata)).not.toContain("@example.com");
    }

    // Deliver via NotificationOutboxService + fake transport
    const sent: EmailMessage[] = [];
    const fakeTransport: EmailTransport = {
      sendMail: vi.fn(async (msg: EmailMessage) => {
        sent.push(msg);
        return { messageId: `msg-${sent.length}` };
      }),
    };
    const sender = new NotificationEmailSender({
      from: "noreply@example.com",
      to: ["owner@example.com"],
      transport: fakeTransport,
    });
    const outboxSvc = new NotificationOutboxService(pool, sender);
    expect(await outboxSvc.processBatch(10)).toBe(3);
    expect(sent).toHaveLength(3);
    for (const mail of sent) {
      expect(mail.text).toContain("chỉ để báo tin");
      expect(mail.text).toContain(NOTICE_INFO_ONLY_NO_APPROVAL);
      expect(mail.text).not.toContain(TASK_TITLE_MARKER);
      expect(mail.text).not.toMatch(/https?:\/\//i);
      expect(mail.text).not.toContain("/approve-uat");
      expect(mail.text).not.toContain("/approve-production");
    }
  });

  it("isolates daily_digest counts per org (cross-org) and skips null thresholds", async () => {
    const evalNow = new Date("2026-12-08T03:00:00.000Z"); // 10:00 +07:00 on 2026-12-08

    // Org A: 2 SUCCEEDED, 1 CANCELLED, 1 uat approval, 1 hotfix
    await insertTerminalRun({
      orgId: orgAId,
      taskId: taskAId,
      workerId: workerAId,
      status: "SUCCEEDED",
      queuedAt: new Date(evalNow.getTime() - 2 * 3_600_000),
      startedAt: new Date(evalNow.getTime() - 2 * 3_600_000),
      finishedAt: new Date(evalNow.getTime() - 3_600_000),
    });
    await insertTerminalRun({
      orgId: orgAId,
      taskId: taskAId,
      workerId: workerAId,
      status: "SUCCEEDED",
      queuedAt: new Date(evalNow.getTime() - 2 * 3_600_000),
      startedAt: new Date(evalNow.getTime() - 2 * 3_600_000),
      finishedAt: new Date(evalNow.getTime() - 3_600_000),
    });
    await insertTerminalRun({
      orgId: orgAId,
      taskId: taskAId,
      workerId: workerAId,
      status: "CANCELLED",
      queuedAt: new Date(evalNow.getTime() - 2 * 3_600_000),
      startedAt: null,
      finishedAt: new Date(evalNow.getTime() - 3_600_000),
    });
    await pool.query(
      `INSERT INTO release_approvals (
         org_id, project_id, manifest_id, environment, decision, target_sha,
         release_manifest_digest, pipeline_run_id, approver_github_user_id,
         source_comment_id, source_repo_id, source_comment_url, decided_at
       ) VALUES ($1, $2, $3, 'uat', 'approved', $4, $5, '900000100', $6, 900001001, $7, 'https://github.com/example-org/a/pull/1#issuecomment-900001001', $8::timestamptz - interval '1 hour')`,
      [orgAId, projAId, manifestAId, TARGET_SHA, digestA, USER_ID_A, REPO_ID_A, evalNow],
    );
    await pool.query(
      `INSERT INTO hotfixes (org_id, project_id, incident_id, severity, severity_justification, opened_by_github_user_id, created_at)
       VALUES ($1, $2, 'INC-20261208-001', 'SEV1', 'SEV1 outage in org A only for cross-org digest test.', $3, $4::timestamptz - interval '1 hour')`,
      [orgAId, projAId, USER_ID_A, evalNow],
    );

    // Org B: 1 FAILED, 1 production approval, 1 rejected approval, 1 open release train
    await insertTerminalRun({
      orgId: orgBId,
      taskId: taskBId,
      workerId: workerBId,
      status: "FAILED",
      queuedAt: new Date(evalNow.getTime() - 2 * 3_600_000),
      startedAt: new Date(evalNow.getTime() - 2 * 3_600_000),
      finishedAt: new Date(evalNow.getTime() - 3_600_000),
    });
    await pool.query(
      `INSERT INTO release_approvals (
         org_id, project_id, manifest_id, environment, decision, target_sha,
         release_manifest_digest, pipeline_run_id, approver_github_user_id,
         source_comment_id, source_repo_id, source_comment_url, decided_at
       ) VALUES
         ($1, $2, $3, 'production', 'approved', $4, $5, '900000100', $6, 900002001, $7, 'https://github.com/example-org/b/pull/1#issuecomment-900002001', $8::timestamptz - interval '1 hour'),
         ($1, $2, $3, 'uat', 'rejected', $4, $5, '900000100', $6, 900002002, $7, 'https://github.com/example-org/b/pull/1#issuecomment-900002002', $8::timestamptz - interval '1 hour')`,
      [orgBId, projBId, manifestBId, TARGET_SHA, digestB, USER_ID_B, REPO_ID_B, evalNow],
    );
    await pool.query(
      `INSERT INTO release_trains (org_id, project_id, train_date, state, opened_by_github_user_id, created_at, updated_at)
       VALUES ($1, $2, '2026-12-08', 'open', $3, $4::timestamptz - interval '1 hour', $4::timestamptz - interval '1 hour')`,
      [orgBId, projBId, USER_ID_B, evalNow],
    );

    const service = new NotificationRulesService(pool, {
      thresholds: {
        failureRateAbove: null,
        queueWaitP95AboveMs: null,
        queuedMaxAgeMs: null,
        runningUnconfirmedAbove: null,
      },
      digestTimeLocal: "08:00",
    });

    const summary = await service.evaluateAll(evalNow);
    expect(summary).toEqual({
      orgsEvaluated: 2,
      alertsEnqueued: 0, // null thresholds -> no alert outbox rows
      digestsEnqueued: 2,
      orgErrors: 0,
    });

    const digestARes = await pool.query<{ payload: Record<string, unknown> }>(
      "SELECT payload FROM notification_outbox WHERE dedupe_key = $1",
      [`digest:${orgAId}:2026-12-08`],
    );
    expect(digestARes.rowCount).toBe(1);
    expect(digestARes.rows[0]!.payload).toEqual({
      org_slug: "org-test-a",
      date: "2026-12-08",
      runs: { succeeded: 2, failed: 0, cancelled: 1 },
      approvals: { uat: 1, production: 0, rejected: 0 },
      hotfixes_opened: 1,
      trains: { open: 0, manifest_attached: 0 },
      alerts_firing: [],
      timezone: "Asia/Ho_Chi_Minh",
    });

    const digestBRes = await pool.query<{ payload: Record<string, unknown> }>(
      "SELECT payload FROM notification_outbox WHERE dedupe_key = $1",
      [`digest:${orgBId}:2026-12-08`],
    );
    expect(digestBRes.rowCount).toBe(1);
    expect(digestBRes.rows[0]!.payload).toEqual({
      org_slug: "org-test-b",
      date: "2026-12-08",
      runs: { succeeded: 0, failed: 1, cancelled: 0 },
      approvals: { uat: 0, production: 1, rejected: 1 },
      hotfixes_opened: 0,
      trains: {
        open: 1,
        manifest_attached: 0,
        by_window: [{ train_window: "14:00", open: 1, manifest_attached: 0 }],
      },
      alerts_firing: [],
      timezone: "Asia/Ho_Chi_Minh",
    });
  });

  it("does not run rules loop when NOTIFICATION_RULES_ENABLED=false", async () => {
    const createRulesLoopFn = vi.fn();
    const fakePassword = ["pw", "_test_"].join("") + "x".repeat(8);
    const handle = await startNotifierRuntime(
      {
        DATABASE_URL: process.env.TEST_DATABASE_URL!,
        NOTIFICATION_EMAIL_ENABLED: "true",
        SMTP_HOST: "smtp.example.com",
        SMTP_PORT: "587",
        SMTP_SECURE: "false",
        SMTP_USER: "notifier",
        SMTP_PASSWORD_FILE: "/unused/fake",
        NOTIFICATION_EMAIL_FROM: "noreply@example.com",
        NOTIFICATION_EMAIL_TO: "owner@example.com",
        NOTIFICATION_RULES_ENABLED: "false",
      },
      {
        log: () => undefined,
        readSmtpPasswordFn: () => fakePassword,
        createTransportFn: () => ({ sendMail: vi.fn(), close: vi.fn() }),
        createOutboxLoopFn: () => ({ start: vi.fn(() => true), stop: vi.fn(async () => ({ drained: true })) }),
        createRulesLoopFn,
      },
    );
    expect(createRulesLoopFn).not.toHaveBeenCalled();
    await handle.stop();
  });

  it("triggers digest once when past HH:MM (catch-up for today only, no prior-day backfill)", async () => {
    const service = new NotificationRulesService(pool, {
      thresholds: {
        failureRateAbove: null,
        queueWaitP95AboveMs: null,
        queuedMaxAgeMs: null,
        runningUnconfirmedAbove: null,
      },
      digestTimeLocal: "08:00",
    });

    // 2026-12-10 07:59 +07:00 = 2026-12-10T00:59:00Z -> before 08:00, nothing sent
    const beforeTime = await service.evaluateAll(new Date("2026-12-10T00:59:00.000Z"));
    expect(beforeTime.digestsEnqueued).toBe(0);

    // Notifier comes back up late at 14:30 +07:00 = 2026-12-10T07:30:00Z -> catches up today once
    const afterTime = await service.evaluateAll(new Date("2026-12-10T07:30:00.000Z"));
    expect(afterTime.digestsEnqueued).toBe(2);

    // Verify 2026-12-09 (missed previous day) was NOT backfilled
    const priorDay = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM notification_outbox WHERE event_kind = 'daily_digest' AND payload->>'date' = '2026-12-09'",
    );
    expect(priorDay.rows[0]!.n).toBe(0);
  });
});
