import { RELEASE_POLICY_V1_0_3_FIXTURE } from "@aidevteam/contracts";
import { createPool, migrateUp, openHotfix, seed, type Pool } from "@aidevteam/db";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import {
  NotificationEmailSender,
  type EmailMessage,
  type EmailTransport,
} from "../../src/notifications/email-sender";
import {
  NOTICE_NO_REPLY_APPROVAL,
  NOTICE_OWNER_ABSENT_PAUSE,
} from "../../src/notifications/email-template";
import { NotificationOutboxLoop } from "../../src/notifications/notification-outbox-loop";
import { NotificationOutboxService } from "../../src/notifications/notification-outbox.service";

const OWNER_GITHUB_ID = 900000001;
const ORG_SLUG = "org-test-a";
const PROJECT_SLUG = "proj-escalation-drill";

let pool: Pool;
let orgAId: string;
let projectAId: string;
const tmpDirs: string[] = [];

function writeTempPolicy(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "p7-07-esc-"));
  tmpDirs.push(dir);
  const filePath = path.join(dir, "policy.yaml");
  const draft = structuredClone(RELEASE_POLICY_V1_0_3_FIXTURE) as unknown as Record<string, unknown>;
  (draft.owner_decision as Record<string, unknown>).github_owner_user_id = OWNER_GITHUB_ID;
  (draft.owner_decision as Record<string, unknown>).github_owner_username = "test-user-01";
  (draft.approval_channel as Record<string, unknown>).allowed_approver_user_ids = [OWNER_GITHUB_ID];
  writeFileSync(filePath, stringify(draft), "utf8");
  return filePath;
}

async function getEscalationInvariants(): Promise<{
  approvalCount: number;
  hotfixes: Array<{ id: string; incident_id: string; state: string }>;
}> {
  const approvalsRes = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM release_approvals");
  const hotfixesRes = await pool.query<{ id: string; incident_id: string; state: string }>(
    "SELECT id, incident_id, state FROM hotfixes ORDER BY created_at ASC, id ASC",
  );
  return {
    approvalCount: approvalsRes.rows[0]!.n,
    hotfixes: hotfixesRes.rows,
  };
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

  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1", [ORG_SLUG])).rows[0]!.id;
  const projRes = await pool.query<{ id: string }>(
    "INSERT INTO projects (org_id, slug, name) VALUES ($1, $2, 'Proj Escalation Drill') RETURNING id",
    [orgAId, PROJECT_SLUG],
  );
  projectAId = projRes.rows[0]!.id;
});

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

afterAll(async () => {
  await pool?.end();
});

describe("Alert Escalation Chain Drill (P7-07 Phần C)", { timeout: 30_000 }, () => {
  it("opens SEV1 hotfix, sends informational email via outbox without approval links or state/approval mutation", async () => {
    const policyPath = writeTempPolicy();
    const incidentId = "INC-20261207-001";
    const justificationMarker = "SEV1-DRILL-SECRET-JUSTIFICATION-DO-NOT-LEAK";
    const res = await openHotfix(pool, {
      orgSlug: ORG_SLUG,
      projectSlug: PROJECT_SLUG,
      incidentId,
      severity: "SEV1",
      justificationText: `${justificationMarker}: simulated primary database failure`,
      githubUserId: OWNER_GITHUB_ID,
      policyFilePath: policyPath,
    });
    expect(res.status).toBe("opened");
    if (res.status !== "opened") {
      throw new Error("expected hotfix to open");
    }

    const beforeInvariants = await getEscalationInvariants();
    expect(beforeInvariants.approvalCount).toBe(0);
    expect(beforeInvariants.hotfixes).toEqual([
      { id: res.id, incident_id: incidentId, state: "INCIDENT_CONFIRMED" },
    ]);

    const outboxRes = await pool.query<{
      id: string;
      event_kind: string;
      state: string;
      payload: Record<string, unknown>;
    }>(
      `SELECT id, event_kind, state, payload
         FROM notification_outbox
        WHERE event_kind = 'hotfix_opened'
          AND payload->>'incident_id' = $1`,
      [incidentId],
    );
    expect(outboxRes.rowCount).toBe(1);
    const outboxRow = outboxRes.rows[0]!;
    expect(outboxRow.state).toBe("pending");
    expect(outboxRow.payload).toMatchObject({
      project_id: projectAId,
      project_slug: PROJECT_SLUG,
      hotfix_id: res.id,
      incident_id: incidentId,
      severity: "SEV1",
      opened_by_github_user_id: OWNER_GITHUB_ID,
    });
    const payloadJson = JSON.stringify(outboxRow.payload);
    expect(payloadJson).not.toContain("@example.com");
    expect(payloadJson).not.toContain("email");
    expect(payloadJson).not.toContain("severity_justification");
    expect(payloadJson).not.toContain(justificationMarker);

    const sentMessages: EmailMessage[] = [];
    const okTransport: EmailTransport = {
      sendMail: vi.fn(async (msg: EmailMessage) => {
        sentMessages.push(msg);
        return { messageId: "drill-ok-1" };
      }),
    };
    const sender = new NotificationEmailSender({
      from: "noreply@example.com",
      to: ["owner@example.com"],
      transport: okTransport,
    });
    const outboxService = new NotificationOutboxService(pool, sender);
    const loop = new NotificationOutboxLoop(outboxService, { batchSize: 10 });
    expect(await loop.runTick()).toBe(1);

    const afterSend = await pool.query<{ state: string; sent_at: Date | null; lease_until: Date | null }>(
      "SELECT state, sent_at, lease_until FROM notification_outbox WHERE id = $1",
      [outboxRow.id],
    );
    expect(afterSend.rows[0]!.state).toBe("sent");
    expect(afterSend.rows[0]!.sent_at).not.toBeNull();
    expect(afterSend.rows[0]!.lease_until).toBeNull();

    expect(sentMessages).toHaveLength(1);
    const emailText = sentMessages[0]!.text;
    expect(sentMessages[0]!.subject).toContain("[Control Center] hotfix_opened");
    expect(emailText).toContain(NOTICE_NO_REPLY_APPROVAL);
    expect(emailText).toContain(NOTICE_OWNER_ABSENT_PAUSE);
    expect(emailText).not.toMatch(/https?:\/\//i);
    expect(emailText).not.toContain("/approve-production");
    expect(emailText).not.toContain("/approve-uat");
    expect(emailText).not.toContain(justificationMarker);

    const auditRes = await pool.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM audit_events WHERE action = 'notification.email_sent' AND target_id = $1",
      [outboxRow.id],
    );
    expect(auditRes.rowCount).toBe(1);
    expect(JSON.stringify(auditRes.rows[0]!.metadata)).not.toContain("owner@example.com");
    expect(JSON.stringify(auditRes.rows[0]!.metadata)).not.toContain("noreply@example.com");

    const afterInvariants = await getEscalationInvariants();
    expect(afterInvariants).toEqual(beforeInvariants);
  });

  it("retries up to 5 times via next_attempt_at without sleeping, redacts error code, marks failed, and leaves hotfix/approvals unchanged", async () => {
    const policyPath = writeTempPolicy();
    const incidentId = "INC-20261207-002";
    const res = await openHotfix(pool, {
      orgSlug: ORG_SLUG,
      projectSlug: PROJECT_SLUG,
      incidentId,
      severity: "SEV1",
      justificationText: "SEV1 emergency outage while SMTP server is unreachable",
      githubUserId: OWNER_GITHUB_ID,
      policyFilePath: policyPath,
    });
    expect(res.status).toBe("opened");
    if (res.status !== "opened") {
      throw new Error("expected hotfix to open");
    }

    const beforeInvariants = await getEscalationInvariants();

    const outboxRes = await pool.query<{ id: string }>(
      `SELECT id
         FROM notification_outbox
        WHERE event_kind = 'hotfix_opened'
          AND payload->>'incident_id' = $1`,
      [incidentId],
    );
    expect(outboxRes.rowCount).toBe(1);
    const outboxId = outboxRes.rows[0]!.id;

    const fakeToken = ["gh", "p_"].join("") + "x".repeat(12);
    const failingTransport: EmailTransport = {
      sendMail: vi.fn(async () => {
        const err = new Error(
          `SMTP relay rejected owner@example.com with token ${fakeToken}`,
        ) as Error & { code?: string };
        err.code = "ECONNREFUSED";
        throw err;
      }),
    };
    const sender = new NotificationEmailSender({
      from: "noreply@example.com",
      to: ["owner@example.com"],
      transport: failingTransport,
    });
    const outboxService = new NotificationOutboxService(pool, sender);

    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await outboxService.processBatch(10)).toBe(1);

      const row = await pool.query<{
        state: string;
        attempts: number;
        last_error_code: string | null;
        in_future: boolean;
      }>(
        `SELECT state, attempts, last_error_code, (next_attempt_at > now()) AS in_future
           FROM notification_outbox
          WHERE id = $1`,
        [outboxId],
      );
      expect(row.rows[0]!.state).toBe("pending");
      expect(row.rows[0]!.attempts).toBe(attempt);
      expect(row.rows[0]!.last_error_code).toBe("ECONNREFUSED");
      expect(row.rows[0]!.last_error_code!.length).toBeLessThanOrEqual(64);
      expect(row.rows[0]!.last_error_code).not.toContain("owner@example.com");
      expect(row.rows[0]!.last_error_code).not.toContain(fakeToken);
      expect(row.rows[0]!.in_future).toBe(true);

      // Advance retry eligibility immediately without real sleep.
      await pool.query("UPDATE notification_outbox SET next_attempt_at = now() WHERE id = $1", [outboxId]);
    }

    expect(await outboxService.processBatch(10)).toBe(1);

    const finalRow = await pool.query<{
      state: string;
      attempts: number;
      last_error_code: string | null;
    }>(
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
      event_kind: "hotfix_opened",
      attempts: 5,
      error_code: "ECONNREFUSED",
    });
    const auditJson = JSON.stringify(auditRes.rows[0]!.metadata);
    expect(auditJson).not.toContain("owner@example.com");
    expect(auditJson).not.toContain("noreply@example.com");
    expect(auditJson).not.toContain(fakeToken);

    const afterInvariants = await getEscalationInvariants();
    expect(afterInvariants).toEqual(beforeInvariants);
    expect(afterInvariants.hotfixes.find((h) => h.id === res.id)?.state).toBe("INCIDENT_CONFIRMED");
  });
});
