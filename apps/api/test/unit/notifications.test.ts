import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createSmtpEmailTransport,
  NotificationEmailSender,
  type EmailMessage,
  type EmailTransport,
} from "../../src/notifications/email-sender";
import {
  NOTICE_NO_REPLY_APPROVAL,
  NOTICE_OWNER_ABSENT_PAUSE,
  NOTICE_SECURITY_INCIDENT,
  renderNotificationEmail,
} from "../../src/notifications/email-template";
import { NotificationOutboxLoop } from "../../src/notifications/notification-outbox-loop";
import { OutboxApprovalNotificationPort } from "../../src/release-approvals/notification.port";

const DIGEST = `sha256:${"a".repeat(64)}`;
const COMMENT_URL = "https://github.com/example-org/example-repo/pull/105#issuecomment-9000001";

describe("Notification email rendering & fake transport (P6-10 Unit 3)", () => {
  it("renders and sends release_approval_recorded with mandatory notices and no body/token", async () => {
    const sent: EmailMessage[] = [];
    const transport: EmailTransport = {
      sendMail: vi.fn(async (msg: EmailMessage) => {
        sent.push(msg);
        return { messageId: "msg-1" };
      }),
    };
    const sender = new NotificationEmailSender({
      from: "noreply@example.com",
      to: ["owner@example.com"],
      transport,
    });

    const rendered = renderNotificationEmail("release_approval_recorded", {
      environment: "production",
      digest: DIGEST,
      approver_github_user_id: 900000001,
      comment_url: COMMENT_URL,
      occurred_at: "2026-12-06T06:00:00Z",
    });

    await sender.send(rendered);

    expect(sent).toHaveLength(1);
    const msg = sent[0]!;
    expect(msg.subject.startsWith("[Control Center]")).toBe(true);
    expect(msg.subject).toContain("release_approval_recorded");
    expect(msg.text).toContain("release_approval_recorded");
    expect(msg.text).toContain("production");
    expect(msg.text).toContain(DIGEST);
    expect(msg.text).toContain("900000001");
    expect(msg.text).toContain(COMMENT_URL);
    expect(msg.text).toContain("2026-12-06T06:00:00.000Z");
    expect(msg.text).toContain(NOTICE_NO_REPLY_APPROVAL);
    expect(msg.text).toContain(NOTICE_SECURITY_INCIDENT);
    expect(msg.text).not.toContain("/approve-production");
    expect(msg.text).not.toContain("<a ");
    expect(msg.text).not.toContain("<button");
  });

  it("rejects forbidden payload fields (comment body, token, email) and redacts tokens in rejection reasons", () => {
    const fakeToken = ["gh", "p_"].join("") + "FAKE" + "x".repeat(24);

    expect(() =>
      renderNotificationEmail("release_approval_recorded", {
        environment: "uat",
        digest: DIGEST,
        approver_github_user_id: 900000001,
        comment_url: COMMENT_URL,
        occurred_at: "2026-12-06T06:00:00Z",
        body: `/approve-uat ${DIGEST} ${fakeToken}`,
      }),
    ).toThrow();

    const rejected = renderNotificationEmail("release_approval_rejected", {
      environment: "uat",
      digest: DIGEST,
      approver_github_user_id: 900000002,
      comment_url: COMMENT_URL,
      reason: `bad_token ${fakeToken}`,
      occurred_at: "2026-12-06T06:00:00Z",
    });

    expect(rejected.subject.startsWith("[Control Center]")).toBe(true);
    expect(rejected.subject).toContain("release_approval_rejected");
    expect(rejected.text).toContain(NOTICE_NO_REPLY_APPROVAL);
    expect(rejected.text).not.toContain(NOTICE_SECURITY_INCIDENT);
    expect(rejected.text).not.toContain(fakeToken);
    expect(rejected.text).not.toContain("/approve-uat");
  });

  it("renders hotfix_opened with incident details, owner-absent pause notice, and no-reply notice", () => {
    const rendered = renderNotificationEmail("hotfix_opened", {
      project_id: "11111111-1111-4111-8111-111111111111",
      project_slug: "proj-a",
      hotfix_id: "22222222-2222-4222-8222-222222222222",
      incident_id: "INC-20261206-001",
      severity: "SEV1",
      opened_by_github_user_id: 900000001,
      occurred_at: "2026-12-06T06:00:00Z",
    });

    expect(rendered.subject.startsWith("[Control Center]")).toBe(true);
    expect(rendered.subject).toContain("hotfix_opened");
    expect(rendered.text).toContain("INC-20261206-001");
    expect(rendered.text).toContain("SEV1");
    expect(rendered.text).toContain("900000001");
    expect(rendered.text).toContain("2026-12-06T06:00:00.000Z");
    expect(rendered.text).toContain(NOTICE_OWNER_ABSENT_PAUSE);
    expect(rendered.text).toContain(NOTICE_NO_REPLY_APPROVAL);
  });
});

describe("SMTP transport TLS enforcement (P6-10 Unit 4)", () => {
  it("rejects non-TLS or ignoreTLS SMTP configurations", () => {
    expect(() =>
      createSmtpEmailTransport({
        host: "smtp.example.com",
        port: 587,
        secure: false,
        requireTLS: false,
        user: "notifier",
        pass: "fake-pass",
      }),
    ).toThrow(/TLS/i);

    expect(() =>
      createSmtpEmailTransport({
        host: "smtp.example.com",
        port: 587,
        secure: false,
        requireTLS: true,
        ignoreTLS: true,
        user: "notifier",
        pass: "fake-pass",
      }),
    ).toThrow(/ignoreTLS/i);
  });

  it("constructs implicit TLS and mandatory STARTTLS transports without sending", () => {
    const t465 = createSmtpEmailTransport({
      host: "smtp.example.com",
      port: 465,
      secure: true,
      user: "notifier",
      pass: "fake-pass",
    });
    const t587 = createSmtpEmailTransport({
      host: "smtp.example.com",
      port: 587,
      secure: false,
      requireTLS: true,
      user: "notifier",
      pass: "fake-pass",
    });
    t465.close?.();
    t587.close?.();
  });
});

describe("Notifications isolation: never writes approvals or mutates hotfix state (P6-10 Unit 5)", () => {
  it("contains zero imports or SQL mutations against release_approvals or hotfixes in src/notifications/**", () => {
    const notificationsDir = path.resolve(__dirname, "../../src/notifications");
    const files = readdirSync(notificationsDir).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThanOrEqual(5);

    const forbiddenPatterns = [
      /\brelease_approvals\b/i,
      /\brelease_approval_verifications\b/i,
      /\bhotfixes\b/i,
      /\bhotfix_events\b/i,
      /release-approvals/,
      /\bopenHotfix\b/,
      /\badvanceHotfix\b/,
      /\battachHotfixManifest\b/,
    ];

    for (const file of files) {
      const content = readFileSync(path.join(notificationsDir, file), "utf8");
      for (const pattern of forbiddenPatterns) {
        expect(content, `${file} matched forbidden pattern ${pattern}`).not.toMatch(pattern);
      }
    }
  });
});

describe("OutboxApprovalNotificationPort & NotificationOutboxLoop", () => {
  it("requires an active transaction client so enqueue cannot run outside a transaction", async () => {
    const port = new OutboxApprovalNotificationPort();
    await expect(
      port.notify({
        kind: "release_approval",
        environment: "uat",
        digest: DIGEST,
        approverId: 900000001,
        commentUrl: COMMENT_URL,
        outcome: "recorded",
      }),
    ).rejects.toThrow(/transaction client/);
  });

  it("reaps interrupted on first tick and lease_expired on subsequent ticks", async () => {
    const calls: string[] = [];
    const service = {
      reapExpiredSending: vi.fn(async (reason: "interrupted" | "lease_expired") => {
        calls.push(`reap:${reason}`);
        return 0;
      }),
      processBatch: vi.fn(async () => {
        calls.push("processBatch");
        return 0;
      }),
    };

    const loop = new NotificationOutboxLoop(service, {
      enabled: true,
      intervalMs: 60_000,
      initialDelayMs: 60_000,
    });
    expect(loop.start()).toBe(true);
    await loop.runTick();
    await loop.runTick();
    expect(await loop.stop()).toEqual({ drained: true });
    expect(calls).toEqual(["reap:interrupted", "processBatch", "reap:lease_expired", "processBatch"]);
  });
});
