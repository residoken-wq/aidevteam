import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Pool } from "@aidevteam/db";
import { describe, expect, it, vi } from "vitest";
import {
  NOTICE_INFO_ONLY_NO_APPROVAL,
  renderNotificationEmail,
} from "../../src/notifications/email-template";
import { NotificationRulesLoop } from "../../src/notifications/rules/notification-rules-loop";
import { NotificationRulesService } from "../../src/notifications/rules/notification-rules.service";
import {
  buildDailyDigestDedupeKey,
  buildRunAlertDedupeKey,
  getLocalDateAndMinutes,
  shouldTriggerDailyDigest,
} from "../../src/notifications/rules/time";
import {
  DailyDigestPayloadSchema,
  RunAlertFiringPayloadSchema,
} from "../../src/notifications/types";
import { loadNotifierConfig } from "../../src/notifier-config";

const BASE_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: "postgres://postgres@localhost:5432/aidevteam_dev",
};

describe("Notification rules config parsing (P7-06 Unit)", () => {
  it("defaults rules and digest to disabled and thresholds to null", () => {
    const cfg = loadNotifierConfig(BASE_ENV);
    expect(cfg.notificationRules).toEqual({
      enabled: false,
      intervalMs: 300_000,
      digestTimeLocal: null,
      agentMonitorStaleMs: 30_000,
      runAlerts: {
        failureRateAbove: null,
        queueWaitP95AboveMs: null,
        queuedMaxAgeMs: null,
        runningUnconfirmedAbove: null,
      },
    });
  });

  it("rejects out-of-range NOTIFICATION_RULES_INTERVAL_MS without echoing value", () => {
    for (const bad of ["59999", "3600001", "abc", "-10", "100.5"]) {
      let msg = "";
      try {
        loadNotifierConfig({ ...BASE_ENV, NOTIFICATION_RULES_INTERVAL_MS: bad });
      } catch (err) {
        msg = err instanceof Error ? err.message : String(err);
      }
      expect(msg).toContain("NOTIFICATION_RULES_INTERVAL_MS");
      expect(msg).not.toContain(bad);
    }

    expect(
      loadNotifierConfig({ ...BASE_ENV, NOTIFICATION_RULES_INTERVAL_MS: "60000" }).notificationRules
        .intervalMs,
    ).toBe(60_000);
    expect(
      loadNotifierConfig({ ...BASE_ENV, NOTIFICATION_RULES_INTERVAL_MS: "3600000" }).notificationRules
        .intervalMs,
    ).toBe(3_600_000);
  });

  it("rejects malformed NOTIFICATION_DIGEST_TIME_LOCAL without echoing value", () => {
    for (const bad of ["24:00", "08:60", "8:00", "08:00:00", "invalid-time"]) {
      let msg = "";
      try {
        loadNotifierConfig({ ...BASE_ENV, NOTIFICATION_DIGEST_TIME_LOCAL: bad });
      } catch (err) {
        msg = err instanceof Error ? err.message : String(err);
      }
      expect(msg).toContain("NOTIFICATION_DIGEST_TIME_LOCAL");
      expect(msg).not.toContain(bad);
    }

    expect(
      loadNotifierConfig({ ...BASE_ENV, NOTIFICATION_DIGEST_TIME_LOCAL: "" }).notificationRules
        .digestTimeLocal,
    ).toBeNull();
    expect(
      loadNotifierConfig({ ...BASE_ENV, NOTIFICATION_DIGEST_TIME_LOCAL: "08:30" }).notificationRules
        .digestTimeLocal,
    ).toBe("08:30");
  });

  it("rejects invalid NOTIFICATION_RULES_ENABLED and reuses P7-02 RUN_ALERT_* schemas", () => {
    let msg = "";
    try {
      loadNotifierConfig({ ...BASE_ENV, NOTIFICATION_RULES_ENABLED: "yes-please" });
    } catch (err) {
      msg = err instanceof Error ? err.message : String(err);
    }
    expect(msg).toContain("NOTIFICATION_RULES_ENABLED");
    expect(msg).not.toContain("yes-please");

    const cfg = loadNotifierConfig({
      ...BASE_ENV,
      NOTIFICATION_RULES_ENABLED: "true",
      RUN_ALERT_FAILURE_RATE: "0.25",
      RUN_ALERT_QUEUE_WAIT_P95_MS: "15000",
      RUN_ALERT_QUEUED_MAX_AGE_MS: "60000",
      RUN_ALERT_RUNNING_UNCONFIRMED: "3",
    });
    expect(cfg.notificationRules.enabled).toBe(true);
    expect(cfg.notificationRules.runAlerts).toEqual({
      failureRateAbove: 0.25,
      queueWaitP95AboveMs: 15000,
      queuedMaxAgeMs: 60000,
      runningUnconfirmedAbove: 3,
    });
  });
});

describe("Asia/Ho_Chi_Minh date & dedupe_key helpers (P7-06 Unit)", () => {
  it("maps UTC timestamps across midnight +07:00 to Asia/Ho_Chi_Minh date", () => {
    const afterMidnightVn = new Date("2026-12-06T17:30:00Z"); // 2026-12-07 00:30 +07:00
    expect(getLocalDateAndMinutes(afterMidnightVn)).toEqual({
      date: "2026-12-07",
      minutesOfDay: 30,
    });

    const beforeMidnightVn = new Date("2026-12-06T16:59:00Z"); // 2026-12-06 23:59 +07:00
    expect(getLocalDateAndMinutes(beforeMidnightVn)).toEqual({
      date: "2026-12-06",
      minutesOfDay: 23 * 60 + 59,
    });

    const orgId = "11111111-1111-4111-8111-111111111111";
    expect(buildRunAlertDedupeKey(orgId, "failure_rate_above", afterMidnightVn)).toBe(
      `run_alert:${orgId}:failure_rate_above:2026-12-07`,
    );
    expect(buildDailyDigestDedupeKey(orgId, afterMidnightVn)).toBe(`digest:${orgId}:2026-12-07`);
  });

  it("triggers digest only at or after configured local HH:MM", () => {
    const at0030 = new Date("2026-12-06T17:30:00Z"); // 00:30 +07:00
    expect(shouldTriggerDailyDigest(at0030, null)).toBe(false);
    expect(shouldTriggerDailyDigest(at0030, "00:31")).toBe(false);
    expect(shouldTriggerDailyDigest(at0030, "00:30")).toBe(true);
    expect(shouldTriggerDailyDigest(at0030, "00:15")).toBe(true);
  });

  it("uses org timezone when computing local date, digest trigger, and dedupe keys (MO-09)", () => {
    const instant = new Date("2026-12-06T17:30:00Z"); // 2026-12-07 00:30 VN, 2026-12-06 17:30 UTC
    expect(getLocalDateAndMinutes(instant, "UTC")).toEqual({
      date: "2026-12-06",
      minutesOfDay: 17 * 60 + 30,
    });
    expect(shouldTriggerDailyDigest(instant, "18:00", "UTC")).toBe(false);
    expect(shouldTriggerDailyDigest(instant, "17:30", "UTC")).toBe(true);

    const orgId = "22222222-2222-4222-8222-222222222222";
    expect(buildRunAlertDedupeKey(orgId, "failure_rate_above", instant, "UTC")).toBe(
      `run_alert:${orgId}:failure_rate_above:2026-12-06`,
    );
    expect(buildDailyDigestDedupeKey(orgId, instant, "UTC")).toBe(`digest:${orgId}:2026-12-06`);
  });
});

describe("Strict payloads & informational email templates (P7-06 Unit)", () => {
  it("rejects extra/sensitive keys in RunAlertFiringPayloadSchema and DailyDigestPayloadSchema", () => {
    expect(() =>
      RunAlertFiringPayloadSchema.parse({
        org_slug: "org-a",
        rule: "failure_rate_above",
        value: 0.5,
        threshold: 0.2,
        window: "24h",
        evaluated_at: "2026-12-07T01:00:00.000Z",
        error_code: "SECRET_CODE",
      }),
    ).toThrow();

    expect(() =>
      DailyDigestPayloadSchema.parse({
        org_slug: "org-a",
        date: "2026-12-07",
        runs: { succeeded: 1, failed: 0, cancelled: 0 },
        approvals: { uat: 1, production: 0, rejected: 0 },
        hotfixes_opened: 0,
        trains: { open: 1, manifest_attached: 0 },
        alerts_firing: [],
        task_title: "TEST-TASK-TITLE-MARKER",
      }),
    ).toThrow();
  });

  it("renders run_alert_firing and daily_digest with info-only notice and zero URLs or approval links", () => {
    const alertEmail = renderNotificationEmail("run_alert_firing", {
      org_slug: "org-a",
      rule: "failure_rate_above",
      value: 0.4,
      threshold: 0.2,
      window: "24h",
      evaluated_at: "2026-12-07T01:00:00.000Z",
    });

    expect(alertEmail.subject).toBe("[Control Center] run_alert_firing (org-a / failure_rate_above)");
    expect(alertEmail.text).toContain("chỉ để báo tin");
    expect(alertEmail.text).toContain(NOTICE_INFO_ONLY_NO_APPROVAL);
    expect(alertEmail.text).toContain("Control Center");
    expect(alertEmail.text).not.toMatch(/https?:\/\//i);
    expect(alertEmail.text).not.toContain("<a ");
    expect(alertEmail.text).not.toContain("<button");
    expect(alertEmail.text).not.toContain("/approve-uat");
    expect(alertEmail.text).not.toContain("/approve-production");

    const digestEmail = renderNotificationEmail("daily_digest", {
      org_slug: "org-a",
      date: "2026-12-07",
      runs: { succeeded: 5, failed: 1, cancelled: 0 },
      approvals: { uat: 2, production: 1, rejected: 0 },
      hotfixes_opened: 1,
      trains: {
        open: 2,
        manifest_attached: 1,
        by_window: [
          { train_window: "09:00", open: 1, manifest_attached: 0 },
          { train_window: "14:00", open: 1, manifest_attached: 1 },
        ],
      },
      alerts_firing: ["failure_rate_above"],
    });

    expect(digestEmail.subject).toBe("[Control Center] daily_digest (org-a 2026-12-07)");
    expect(digestEmail.text).toContain("09:00: open=1, manifest_attached=0");
    expect(digestEmail.text).toContain("14:00: open=1, manifest_attached=1");
    expect(digestEmail.text).toContain("chỉ để báo tin");
    expect(digestEmail.text).toContain(NOTICE_INFO_ONLY_NO_APPROVAL);
    expect(digestEmail.text).toContain("Control Center");
    expect(digestEmail.text).not.toMatch(/https?:\/\//i);
    expect(digestEmail.text).not.toContain("<a ");
    expect(digestEmail.text).not.toContain("<button");
    expect(digestEmail.text).not.toContain("/approve-uat");
    expect(digestEmail.text).not.toContain("/approve-production");
  });
});

describe("Only firing state triggers run_alert_firing (P7-06 Unit)", () => {
  it("enqueues only firing alerts and skips ok, no_data, and not_configured", async () => {
    const insertedQueries: Array<{ sql: string; params: unknown[] }> = [];
    const now = new Date("2026-12-07T01:00:00.000Z");

    const fakeClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("FROM agent_runs ar")) {
          // 1 SUCCEEDED, 1 FAILED => failure_rate = 0.5; queue_wait = 100ms
          return {
            rows: [
              {
                queued_count: 0,
                running_count: 0,
                succeeded_count: 1,
                failed_count: 1,
                cancelled_count: 0,
                interrupted_count: 0,
                queue_wait_count: 2,
                queue_wait_p50: 100,
                queue_wait_p95: 100,
                queue_wait_max: 100,
                run_duration_count: 2,
                run_duration_p50: 900,
                run_duration_p95: 900,
                run_duration_max: 900,
                due_count: 0,
                waiting_retry_count: 0,
                oldest_due_queued_at: null,
                running_unconfirmed_count: 0,
                queued_over_threshold_count: 0,
                error_counts: [{ error_code: "ERR_TEST", count: 1 }],
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("INSERT INTO notification_outbox")) {
          insertedQueries.push({ sql, params });
          return { rows: [{ id: "outbox-1" }], rowCount: 1 };
        }
        if (sql.includes("INSERT INTO audit_events")) {
          return { rows: [], rowCount: 1 };
        }
        throw new Error(`unexpected client query: ${sql}`);
      }),
      release: vi.fn(),
    };

    const fakePool = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("FROM orgs")) {
          return {
            rows: [{ id: "11111111-1111-4111-8111-111111111111", slug: "org-a" }],
            rowCount: 1,
          };
        }
        throw new Error(`unexpected pool query: ${sql}`);
      }),
      connect: vi.fn(async () => fakeClient),
    } as unknown as Pool;

    const service = new NotificationRulesService(fakePool, {
      thresholds: {
        failureRateAbove: 0.2, // firing (0.5 > 0.2)
        queueWaitP95AboveMs: 5000, // ok (100 <= 5000)
        queuedMaxAgeMs: 1000, // no_data (0 queued)
        runningUnconfirmedAbove: null, // not_configured
      },
      digestTimeLocal: null,
    });

    const summary = await service.evaluateAll(now);
    expect(summary).toEqual({
      orgsEvaluated: 1,
      alertsEnqueued: 1,
      digestsEnqueued: 0,
      orgErrors: 0,
    });
    expect(insertedQueries).toHaveLength(1);
    expect(insertedQueries[0]!.params[2]).toBe("run_alert_firing");
    const payload = JSON.parse(String(insertedQueries[0]!.params[3]));
    expect(payload.rule).toBe("failure_rate_above");
  });

  it("isolates per-org evaluation errors and redacts logs without stopping other orgs", async () => {
    const errors: string[] = [];
    const now = new Date("2026-12-07T01:00:00.000Z");
    const fakeSecret = ["gh", "p_"].join("") + "FAKE" + "x".repeat(24);

    const fakePool = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("FROM orgs")) {
          return {
            rows: [
              { id: "11111111-1111-4111-8111-111111111111", slug: "org-a" },
              { id: "22222222-2222-4222-8222-222222222222", slug: "org-b" },
            ],
            rowCount: 2,
          };
        }
        throw new Error(`unexpected pool query: ${sql}`);
      }),
      connect: vi.fn(async () => ({
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes("FROM agent_runs ar")) {
            if (params[0] === "11111111-1111-4111-8111-111111111111") {
              throw new Error(`boom with ${fakeSecret}`);
            }
            return { rows: [], rowCount: 0 };
          }
          throw new Error(`unexpected client query: ${sql}`);
        }),
        release: vi.fn(),
      })),
    } as unknown as Pool;

    const service = new NotificationRulesService(fakePool, {
      thresholds: {
        failureRateAbove: null,
        queueWaitP95AboveMs: null,
        queuedMaxAgeMs: null,
        runningUnconfirmedAbove: null,
      },
      digestTimeLocal: null,
      logError: (msg) => errors.push(msg),
    });

    const summary = await service.evaluateAll(now);
    expect(summary).toEqual({
      orgsEvaluated: 1,
      alertsEnqueued: 0,
      digestsEnqueued: 0,
      orgErrors: 1,
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("org=11111111-1111-4111-8111-111111111111");
    expect(errors[0]).not.toContain(fakeSecret);
  });
});

describe("NotificationRulesLoop lifecycle & static isolation (P7-06 Unit)", () => {
  it("does not start when disabled and evaluates cleanly on tick", async () => {
    const evaluateAll = vi.fn(async () => ({
      orgsEvaluated: 1,
      alertsEnqueued: 0,
      digestsEnqueued: 0,
      orgErrors: 0,
    }));
    const disabledLoop = new NotificationRulesLoop({ evaluateAll }, { enabled: false });
    expect(disabledLoop.start()).toBe(false);
    expect(evaluateAll).not.toHaveBeenCalled();

    const enabledLoop = new NotificationRulesLoop(
      { evaluateAll },
      { enabled: true, intervalMs: 60_000, initialDelayMs: 60_000 },
    );
    expect(enabledLoop.start()).toBe(true);
    await enabledLoop.runTick();
    expect(evaluateAll).toHaveBeenCalledTimes(1);
    expect(await enabledLoop.stop()).toEqual({ drained: true });
  });

  it("rules/** never imports approval/hotfix/train services and never mutates those tables", () => {
    const rulesDir = path.resolve(__dirname, "../../src/notifications/rules");
    const files = readdirSync(rulesDir).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThanOrEqual(3);

    const forbiddenImportsOrMutations = [
      /release-approvals/,
      /\/approvals\//,
      /\bopenHotfix\b/,
      /\badvanceHotfix\b/,
      /\battachHotfixManifest\b/,
      /\brelease_approval_verifications\b/i,
      /\bhotfix_events\b/i,
      /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE)\s+(public\.)?(release_approvals|release_approval_verifications|hotfixes|hotfix_events|release_trains)\b/i,
    ];

    for (const file of files) {
      const content = readFileSync(path.join(rulesDir, file), "utf8");
      for (const pattern of forbiddenImportsOrMutations) {
        expect(content, `${file} matched forbidden pattern ${pattern}`).not.toMatch(pattern);
      }
    }
  });
});
