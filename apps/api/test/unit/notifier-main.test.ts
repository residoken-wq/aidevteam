import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parse as parseYaml } from "yaml";
import { loadNotifierConfig } from "../../src/notifier-config";
import { runNotifierCli, startNotifierRuntime } from "../../src/notifier-main";

const BASE_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: "postgres://postgres@localhost:5432/aidevteam_dev",
};

const FULL_EMAIL_ENV: NodeJS.ProcessEnv = {
  ...BASE_ENV,
  NOTIFICATION_EMAIL_ENABLED: "true",
  SMTP_HOST: "smtp.example.com",
  SMTP_PORT: "587",
  SMTP_SECURE: "false",
  SMTP_USER: "notifier",
  SMTP_PASSWORD_FILE: "/run/secrets/smtp_password",
  NOTIFICATION_EMAIL_FROM: "noreply@example.com",
  NOTIFICATION_EMAIL_TO: "owner@example.com",
};

describe("loadNotifierConfig (OPS-06)", () => {
  it("defaults to disabled with only DATABASE_URL and ignores worker/github/claude vars", () => {
    const cfg = loadNotifierConfig(BASE_ENV);
    expect(cfg.databaseUrl).toBe(BASE_ENV.DATABASE_URL);
    expect(cfg.notificationEmail.enabled).toBe(false);
    expect(cfg.notificationEmail.passwordFile).toBeNull();
  });

  it("requires DATABASE_URL", () => {
    expect(() => loadNotifierConfig({})).toThrow(/DATABASE_URL/);
  });

  it("validates required SMTP fields when enabled and forbids plaintext SMTP_PASSWORD", () => {
    expect(() => loadNotifierConfig({ ...FULL_EMAIL_ENV, SMTP_PASSWORD_FILE: undefined })).toThrow(
      /SMTP_PASSWORD_FILE/,
    );
    const fakeSecret = ["smt", "p_secret_"].join("") + "x".repeat(12);
    expect(() => loadNotifierConfig({ ...BASE_ENV, SMTP_PASSWORD: fakeSecret })).toThrow(/SMTP_PASSWORD/);
    expect(() => loadNotifierConfig({ ...BASE_ENV, SMTP_IGNORE_TLS: "true" })).toThrow(/SMTP_IGNORE_TLS/);

    const enabled = loadNotifierConfig(FULL_EMAIL_ENV);
    expect(enabled.notificationEmail.enabled).toBe(true);
    expect(enabled.notificationEmail.host).toBe("smtp.example.com");
    expect(enabled.notificationEmail.port).toBe(587);
    expect(enabled.notificationEmail.requireTls).toBe(true);
    expect(enabled.notificationEmail.passwordFile).toBe("/run/secrets/smtp_password");
  });
});

describe("notifier-main runtime lifecycle (OPS-06 Unit 1)", () => {
  it("logs idle and does not start outbox loop or exit when NOTIFICATION_EMAIL_ENABLED !== true", async () => {
    const logs: string[] = [];
    const createPoolFn = vi.fn();
    const readSmtpPasswordFn = vi.fn();
    const createTransportFn = vi.fn();
    const loopStartFn = vi.fn(() => true);
    const loopStopFn = vi.fn(async () => ({ drained: true }));

    const handle = await startNotifierRuntime(
      { ...BASE_ENV, NOTIFICATION_EMAIL_ENABLED: "false" },
      {
        log: (msg) => logs.push(msg),
        createPoolFn,
        readSmtpPasswordFn,
        createTransportFn,
        createOutboxLoopFn: () => ({ start: loopStartFn, stop: loopStopFn }),
      },
    );

    expect(handle.mode).toBe("idle");
    expect(logs).toContain("notifier idle: email disabled");
    expect(createPoolFn).not.toHaveBeenCalled();
    expect(readSmtpPasswordFn).not.toHaveBeenCalled();
    expect(createTransportFn).not.toHaveBeenCalled();
    expect(loopStartFn).not.toHaveBeenCalled();

    await handle.stop();
    expect(loopStopFn).not.toHaveBeenCalled();
  });

  it("stays alive while idle and exits 0 cleanly on SIGTERM", async () => {
    const fakeProcess = new EventEmitter() as EventEmitter & { exitCode?: number };
    const logs: string[] = [];
    const exitCalls: number[] = [];

    const cliPromise = runNotifierCli({
      env: { ...BASE_ENV },
      processEvents: fakeProcess,
      exit: (code) => {
        exitCalls.push(code);
      },
      log: (msg) => logs.push(msg),
      logError: (msg) => logs.push(`ERR:${msg}`),
      createPoolFn: vi.fn(),
      readSmtpPasswordFn: vi.fn(),
      createTransportFn: vi.fn(),
    });

    // Allow startup promise microtasks to flush; process must still be alive (no exit yet).
    await new Promise((r) => setTimeout(r, 20));
    expect(logs).toContain("notifier idle: email disabled");
    expect(exitCalls).toEqual([]);

    fakeProcess.emit("SIGTERM");
    await cliPromise;
    expect(exitCalls).toEqual([0]);
  });

  it("starts NotificationOutboxLoop when enabled and shuts down cleanly on SIGINT/SIGTERM", async () => {
    const fakeProcess = new EventEmitter();
    const logs: string[] = [];
    const exitCalls: number[] = [];
    const poolEnd = vi.fn(async () => undefined);
    const transportClose = vi.fn();
    const loopStart = vi.fn(() => true);
    const loopStop = vi.fn(async () => ({ drained: true }));
    const fakePassword = ["pw", "_test_"].join("") + "x".repeat(8);

    const cliPromise = runNotifierCli({
      env: FULL_EMAIL_ENV,
      processEvents: fakeProcess,
      exit: (code) => {
        exitCalls.push(code);
      },
      log: (msg) => logs.push(msg),
      logError: (msg) => logs.push(`ERR:${msg}`),
      createPoolFn: () => ({ end: poolEnd }) as never,
      readSmtpPasswordFn: () => fakePassword,
      createTransportFn: (opts) => {
        expect(opts.pass).toBe(fakePassword);
        expect(opts.requireTLS).toBe(true);
        return {
          sendMail: vi.fn(async () => ({ messageId: "m1" })),
          close: transportClose,
        };
      },
      createOutboxLoopFn: () => ({ start: loopStart, stop: loopStop }),
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(loopStart).toHaveBeenCalledTimes(1);
    expect(exitCalls).toEqual([]);

    fakeProcess.emit("SIGINT");
    await cliPromise;
    expect(loopStop).toHaveBeenCalledTimes(1);
    expect(transportClose).toHaveBeenCalledTimes(1);
    expect(poolEnd).toHaveBeenCalledTimes(1);
    expect(exitCalls).toEqual([0]);
  });

  it("does not start rules loop when NOTIFICATION_RULES_ENABLED=false, and starts/stops it when true", async () => {
    const fakePassword = ["pw", "_test_"].join("") + "x".repeat(8);
    const rulesStart = vi.fn(() => true);
    const rulesStop = vi.fn(async () => ({ drained: true }));
    const createRulesLoopFn = vi.fn(() => ({ start: rulesStart, stop: rulesStop }));

    const handleDisabled = await startNotifierRuntime(FULL_EMAIL_ENV, {
      log: () => undefined,
      createPoolFn: () => ({ end: vi.fn(async () => undefined) }) as never,
      readSmtpPasswordFn: () => fakePassword,
      createTransportFn: () => ({ sendMail: vi.fn(), close: vi.fn() }),
      createOutboxLoopFn: () => ({ start: vi.fn(() => true), stop: vi.fn(async () => ({ drained: true })) }),
      createRulesLoopFn,
    });
    expect(createRulesLoopFn).not.toHaveBeenCalled();
    expect(rulesStart).not.toHaveBeenCalled();
    await handleDisabled.stop();

    const handleEnabled = await startNotifierRuntime(
      {
        ...FULL_EMAIL_ENV,
        NOTIFICATION_RULES_ENABLED: "true",
        NOTIFICATION_RULES_INTERVAL_MS: "120000",
        NOTIFICATION_DIGEST_TIME_LOCAL: "08:00",
      },
      {
        log: () => undefined,
        createPoolFn: () => ({ end: vi.fn(async () => undefined) }) as never,
        readSmtpPasswordFn: () => fakePassword,
        createTransportFn: () => ({ sendMail: vi.fn(), close: vi.fn() }),
        createOutboxLoopFn: () => ({ start: vi.fn(() => true), stop: vi.fn(async () => ({ drained: true })) }),
        createRulesLoopFn,
      },
    );
    expect(createRulesLoopFn).toHaveBeenCalledTimes(1);
    expect(rulesStart).toHaveBeenCalledTimes(1);
    await handleEnabled.stop();
    expect(rulesStop).toHaveBeenCalledTimes(1);
  });
});

describe("notifier-main isolation: no worker/sync/reconcile/review/approval-verify imports (OPS-06 Unit 2)", () => {
  it("does not import or reference agent runtime, sync, reconcile, pr-review, or approval verify", () => {
    const files = [
      path.resolve(__dirname, "../../src/notifier-main.ts"),
      path.resolve(__dirname, "../../src/notifier-config.ts"),
    ];

    const forbiddenPatterns = [
      /worker-process/i,
      /\bWorkerProcess\b/,
      /worker\.start\s*\(/,
      /worker-config/,
      /claude-manager/i,
      /\bClaudeManager\b/,
      /sync-loop/,
      /sync\.service/,
      /\bGithubSyncLoop\b/,
      /\bGithubSyncService\b/,
      /reconcile-loop/,
      /reconcile\.service/,
      /\bGithubReconcileLoop\b/,
      /\bGithubReconcileService\b/,
      /pr-review-loop/,
      /pr-review\.service/,
      /\bPrReviewLoop\b/,
      /\bPrReviewService\b/,
      /approval-verify-loop/,
      /approval-verify\.service/,
      /\bApprovalVerifyLoop\b/,
      /\bApprovalVerifyService\b/,
      /release-approvals/,
    ];

    for (const file of files) {
      const content = readFileSync(file, "utf8");
      for (const pattern of forbiddenPatterns) {
        expect(content, `${path.basename(file)} matched forbidden pattern ${pattern}`).not.toMatch(pattern);
      }
    }
  });

  it("wires start:notifier in package.json and valid YAML in deploy/compose.yaml", () => {
    const pkg = JSON.parse(
      readFileSync(path.resolve(__dirname, "../../package.json"), "utf8"),
    ) as { scripts?: Record<string, string> };
    expect(pkg.scripts?.["start:notifier"]).toBe("node dist/notifier-main.js");

    const composeRaw = readFileSync(path.resolve(__dirname, "../../../../deploy/compose.yaml"), "utf8");
    const compose = parseYaml(composeRaw, { merge: true }) as {
      services?: Record<
        string,
        {
          image?: string;
          command?: string[];
          ports?: unknown;
          read_only?: boolean;
          cap_drop?: string[];
          security_opt?: string[];
          networks?: string[];
          depends_on?: string[];
          volumes?: string[];
        }
      >;
    };
    const notifier = compose.services?.notifier;
    expect(notifier).toBeDefined();
    expect(notifier?.image).toContain("IMAGE_API");
    expect(notifier?.command).toEqual(["node", "dist/notifier-main.js"]);
    expect(notifier?.ports).toBeUndefined();
    expect(notifier?.read_only).toBe(true);
    expect(notifier?.cap_drop).toEqual(["ALL"]);
    expect(notifier?.security_opt).toEqual(["no-new-privileges:true"]);
    expect(notifier?.networks).toEqual(["internal"]);
    expect(notifier?.depends_on).toEqual(["api"]);
    expect(notifier?.volumes).toContain("${SMTP_PASSWORD_HOST_FILE:-/dev/null}:/run/secrets/smtp_password:ro");
  });
});
