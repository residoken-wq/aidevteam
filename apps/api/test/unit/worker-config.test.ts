import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { readSmtpPassword } from "../../src/config";
import { isRemoteCodingDispatchEnabled } from "../../src/runs/remote-dispatch-gate";
import {
  defaultWorkerLabel,
  loadWorkerConfig,
  readGithubAppPrivateKey,
} from "../../src/worker-config";

describe("defaultWorkerLabel", () => {
  it("generates a valid worker label matching ^[A-Za-z0-9._:-]{1,100}$", () => {
    const label = defaultWorkerLabel();
    expect(label).toMatch(/^[A-Za-z0-9._:-]{1,100}$/);
  });
});

describe("loadWorkerConfig (AC-7)", () => {
  const validEnv = {
    DATABASE_URL: "postgres://app@localhost:5432/aidevteam_dev",
  };

  it("parses valid minimal config without requiring OAuth, session, or publicBaseUrl", () => {
    const c = loadWorkerConfig(validEnv);
    expect(c.databaseUrl).toBe(validEnv.DATABASE_URL);
    expect(c.concurrency).toBe(1);
    expect(c.leaseMs).toBe(30_000);
    expect(c.heartbeatMs).toBe(10_000);
    expect(c.runnerTimeoutMs).toBe(30_000);
    expect(c.workerLabel).toMatch(/^[A-Za-z0-9._:-]{1,100}$/);
    expect(c.githubSyncEnabled).toBe(false);
  });

  it("enables GITHUB_SYNC_ENABLED only when set to 'true' (AC-8)", () => {
    expect(loadWorkerConfig(validEnv).githubSyncEnabled).toBe(false);
    expect(loadWorkerConfig({ ...validEnv, GITHUB_SYNC_ENABLED: "false" }).githubSyncEnabled).toBe(false);
    expect(loadWorkerConfig({ ...validEnv, GITHUB_SYNC_ENABLED: "1" }).githubSyncEnabled).toBe(false);
    expect(loadWorkerConfig({ ...validEnv, GITHUB_SYNC_ENABLED: "TRUE" }).githubSyncEnabled).toBe(false);
    expect(loadWorkerConfig({ ...validEnv, GITHUB_SYNC_ENABLED: "true" }).githubSyncEnabled).toBe(true);
  });

  it("parses valid optional configuration overrides", () => {
    const c = loadWorkerConfig({
      ...validEnv,
      WORKER_LABEL: "worker-node-42:8080",
      WORKER_CONCURRENCY: "8",
      WORKER_LEASE_MS: "15000",
      WORKER_HEARTBEAT_MS: "5000",
      RUNNER_TIMEOUT_MS: "60000",
    });
    expect(c.workerLabel).toBe("worker-node-42:8080");
    expect(c.concurrency).toBe(8);
    expect(c.leaseMs).toBe(15_000);
    expect(c.heartbeatMs).toBe(5_000);
    expect(c.runnerTimeoutMs).toBe(60_000);
  });

  it("D-6: coding runner is off by default and needs the Claude manager, absolute separate roots and a long timeout", () => {
    expect(loadWorkerConfig(validEnv).codingRunner).toEqual({
      enabled: false,
      repoRoot: null,
      worktreeRoot: null,
      baseRef: "main",
      repoSync: { enabled: false, appId: null, installationId: null, privateKeyFile: null },
      publishEnabled: false,
    });
    const root = process.platform === "win32" ? "C:\\srv" : "/srv";
    const ok = {
      ...validEnv,
      CODING_RUNNER_ENABLED: "true",
      CODING_RUNNER_REPO_ROOT: `${root}/repos`,
      CODING_RUNNER_WORKTREE_ROOT: `${root}/worktrees`,
      CLAUDE_MANAGER_ENABLED: "true",
      ANTHROPIC_API_KEY: "test-key-not-real",
      CLAUDE_MANAGER_MONTHLY_BUDGET_USD: "50",
      RUNNER_TIMEOUT_MS: "600000",
    };
    expect(loadWorkerConfig(ok).codingRunner).toMatchObject({
      enabled: true,
      repoRoot: `${root}/repos`,
      worktreeRoot: `${root}/worktrees`,
      baseRef: "main",
      repoSync: { enabled: false },
    });
    // D6-2: repo sync needs the coding runner and the GitHub App settings.
    const sync = {
      ...ok,
      CODING_RUNNER_REPO_SYNC_ENABLED: "true",
      GITHUB_APP_ID: "123",
      GITHUB_APP_INSTALLATION_ID: "456",
      GITHUB_APP_PRIVATE_KEY_FILE: `${root}/app.pem`,
    };
    expect(loadWorkerConfig(sync).codingRunner?.repoSync).toEqual({
      enabled: true,
      appId: 123,
      installationId: 456,
      privateKeyFile: `${root}/app.pem`,
    });
    expect(() => loadWorkerConfig({ ...sync, CODING_RUNNER_ENABLED: "false" })).toThrow(
      /CODING_RUNNER_ENABLED=true is required when CODING_RUNNER_REPO_SYNC_ENABLED/,
    );
    expect(() => loadWorkerConfig({ ...sync, GITHUB_APP_INSTALLATION_ID: undefined })).toThrow(
      /GITHUB_APP_INSTALLATION_ID is required when CODING_RUNNER_REPO_SYNC_ENABLED is true/,
    );
    // D6-3: publishing needs repo sync.
    expect(loadWorkerConfig({ ...sync, CODING_RUNNER_PUBLISH_ENABLED: "true" }).codingRunner?.publishEnabled).toBe(true);
    expect(() => loadWorkerConfig({ ...ok, CODING_RUNNER_PUBLISH_ENABLED: "true" })).toThrow(
      /CODING_RUNNER_REPO_SYNC_ENABLED=true is required when CODING_RUNNER_PUBLISH_ENABLED/,
    );
    expect(loadWorkerConfig({ ...ok, CODING_RUNNER_BASE_REF: "develop" }).codingRunner?.baseRef).toBe("develop");
    expect(() => loadWorkerConfig({ ...ok, CLAUDE_MANAGER_ENABLED: "false" })).toThrow(/CLAUDE_MANAGER_ENABLED=true is required when CODING_RUNNER_ENABLED/);
    expect(() => loadWorkerConfig({ ...ok, CODING_RUNNER_REPO_ROOT: "repos" })).toThrow(/CODING_RUNNER_REPO_ROOT must be an absolute path/);
    expect(() => loadWorkerConfig({ ...ok, CODING_RUNNER_WORKTREE_ROOT: undefined })).toThrow(/CODING_RUNNER_WORKTREE_ROOT must be an absolute path/);
    expect(() => loadWorkerConfig({ ...ok, CODING_RUNNER_WORKTREE_ROOT: `${root}/repos/wt` })).toThrow(/must be outside CODING_RUNNER_REPO_ROOT/);
    expect(() => loadWorkerConfig({ ...ok, CODING_RUNNER_BASE_REF: "--upload-pack=x" })).toThrow(/CODING_RUNNER_BASE_REF/);
    expect(() => loadWorkerConfig({ ...ok, CODING_RUNNER_BASE_REF: "a..b" })).toThrow(/CODING_RUNNER_BASE_REF/);
    expect(() => loadWorkerConfig({ ...ok, RUNNER_TIMEOUT_MS: "30000" })).toThrow(/RUNNER_TIMEOUT_MS must be at least 300000/);
    // Error messages never echo the API key.
    try {
      loadWorkerConfig({ ...ok, RUNNER_TIMEOUT_MS: "30000" });
    } catch (err) {
      expect(String(err)).not.toContain("test-key-not-real");
    }
  });

  it("D-3: support retention is off by default, defaults to 90 days hourly, and rejects out-of-range values", () => {
    expect(loadWorkerConfig(validEnv).supportRetention).toEqual({ enabled: false, retentionDays: 90, intervalSeconds: 3600 });
    expect(loadWorkerConfig({ ...validEnv, SUPPORT_RETENTION_ENABLED: "TRUE" }).supportRetention?.enabled).toBe(false);
    expect(
      loadWorkerConfig({
        ...validEnv,
        SUPPORT_RETENTION_ENABLED: "true",
        SUPPORT_RETENTION_DAYS: "120",
        SUPPORT_RETENTION_INTERVAL_SECONDS: "900",
      }).supportRetention,
    ).toEqual({ enabled: true, retentionDays: 120, intervalSeconds: 900 });
    for (const days of ["29", "3651", "abc", "-90", "90.5"]) {
      expect(() => loadWorkerConfig({ ...validEnv, SUPPORT_RETENTION_DAYS: days })).toThrow(/SUPPORT_RETENTION_DAYS/);
    }
    for (const secs of ["299", "86401", "x"]) {
      expect(() => loadWorkerConfig({ ...validEnv, SUPPORT_RETENTION_INTERVAL_SECONDS: secs })).toThrow(
        /SUPPORT_RETENTION_INTERVAL_SECONDS/,
      );
    }
  });

  it("OPS-21 (D-2026-12-29-04): worker_instances retention defaults to off/30d and is enabled only for exact 'true'", () => {
    expect(loadWorkerConfig(validEnv).workerInstanceRetention).toEqual({
      enabled: false,
      retentionDays: 30,
      intervalSeconds: 3600,
    });
    for (const falsy of ["false", "TRUE", "1", "yes", ""]) {
      expect(
        loadWorkerConfig({ ...validEnv, WORKER_INSTANCE_RETENTION_ENABLED: falsy }).workerInstanceRetention?.enabled,
      ).toBe(false);
    }
    expect(
      loadWorkerConfig({ ...validEnv, WORKER_INSTANCE_RETENTION_ENABLED: "true" }).workerInstanceRetention,
    ).toEqual({
      enabled: true,
      retentionDays: 30,
      intervalSeconds: 3600,
    });
  });

  it("P1-08D: audit sealing defaults to off/5 min and is enabled only for exact 'true'", () => {
    expect(loadWorkerConfig(validEnv).auditSeal).toEqual({ enabled: false, intervalSeconds: 300 });
    for (const falsy of ["false", "TRUE", "1", "yes", "", " true"]) {
      expect(loadWorkerConfig({ ...validEnv, AUDIT_SEAL_ENABLED: falsy }).auditSeal?.enabled).toBe(false);
    }
    expect(loadWorkerConfig({ ...validEnv, AUDIT_SEAL_ENABLED: "true" }).auditSeal?.enabled).toBe(true);
  });

  it("fails closed when DATABASE_URL is missing or empty, naming the variable", () => {
    expect(() => loadWorkerConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadWorkerConfig({ DATABASE_URL: "" })).toThrow(/DATABASE_URL/);
  });

  it.each(["0", "17", "-1", "abc", "2.5"])("rejects invalid WORKER_CONCURRENCY %s naming variable", (raw) => {
    expect(() => loadWorkerConfig({ ...validEnv, WORKER_CONCURRENCY: raw })).toThrow(/WORKER_CONCURRENCY/);
  });

  it.each(["", "worker label with spaces", "worker@host", "w".repeat(101)])("rejects invalid WORKER_LABEL %s naming variable", (raw) => {
    expect(() => loadWorkerConfig({ ...validEnv, WORKER_LABEL: raw })).toThrow(/WORKER_LABEL/);
  });

  it("never echoes secret or connection values in error messages", () => {
    const secretDbUrl = "postgres://user:super_secret_pw@db.internal:5432/db";
    try {
      loadWorkerConfig({
        DATABASE_URL: secretDbUrl,
        WORKER_CONCURRENCY: "invalid_value",
      });
      expect.unreachable();
    } catch (e) {
      const msg = String(e);
      expect(msg).toContain("WORKER_CONCURRENCY");
      expect(msg).not.toContain("super_secret_pw");
      expect(msg).not.toContain(secretDbUrl);
    }
  });
});

describe("loadWorkerConfig timing bounds (QA)", () => {
  const base = { DATABASE_URL: "postgres://app@localhost:5432/aidevteam_dev" };

  it("rejects a heartbeat that is not shorter than half the lease", () => {
    expect(() => loadWorkerConfig({ ...base, WORKER_LEASE_MS: "1000", WORKER_HEARTBEAT_MS: "1000" })).toThrow(
      /WORKER_HEARTBEAT_MS/,
    );
    expect(() => loadWorkerConfig({ ...base, WORKER_LEASE_MS: "1000", WORKER_HEARTBEAT_MS: "600" })).toThrow(
      /WORKER_HEARTBEAT_MS/,
    );
    expect(loadWorkerConfig({ ...base, WORKER_LEASE_MS: "1000", WORKER_HEARTBEAT_MS: "500" }).heartbeatMs).toBe(500);
  });

  it("rejects values above the 1 hour ceiling (setInterval overflow)", () => {
    expect(() => loadWorkerConfig({ ...base, WORKER_LEASE_MS: "99999999999" })).toThrow(/WORKER_LEASE_MS/);
    expect(() => loadWorkerConfig({ ...base, RUNNER_TIMEOUT_MS: "3600001" })).toThrow(/RUNNER_TIMEOUT_MS/);
  });
});

describe("loadWorkerConfig GitHub reconcile (AC-6)", () => {
  const base = { DATABASE_URL: "postgres://app@localhost:5432/aidevteam_dev" };

  it("defaults reconcile to disabled with 900s interval and never reads key file when disabled", () => {
    const c = loadWorkerConfig(base);
    expect(c.githubReconcile).toEqual({
      enabled: false,
      intervalSeconds: 900,
      appId: null,
      installationId: null,
      privateKeyFile: null,
    });

    const readFile = vi.fn();
    expect(readGithubAppPrivateKey(c, readFile)).toBeNull();
    expect(readFile).not.toHaveBeenCalled();
  });

  it("throws when enabled and GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, or GITHUB_APP_PRIVATE_KEY_FILE is missing", () => {
    const full = {
      ...base,
      GITHUB_RECONCILE_ENABLED: "true",
      GITHUB_APP_ID: "6002521",
      GITHUB_APP_INSTALLATION_ID: "187716338",
      GITHUB_APP_PRIVATE_KEY_FILE: "/run/secrets/github-app.pem",
    };

    expect(() => loadWorkerConfig({ ...full, GITHUB_APP_ID: undefined })).toThrow(/GITHUB_APP_ID/);
    expect(() => loadWorkerConfig({ ...full, GITHUB_APP_INSTALLATION_ID: undefined })).toThrow(
      /GITHUB_APP_INSTALLATION_ID/,
    );
    expect(() => loadWorkerConfig({ ...full, GITHUB_APP_PRIVATE_KEY_FILE: undefined })).toThrow(
      /GITHUB_APP_PRIVATE_KEY_FILE/,
    );
  });

  it("validates GITHUB_RECONCILE_INTERVAL_SECONDS bounds (60..86400)", () => {
    const valid = {
      ...base,
      GITHUB_RECONCILE_ENABLED: "true",
      GITHUB_APP_ID: "6002521",
      GITHUB_APP_INSTALLATION_ID: "187716338",
      GITHUB_APP_PRIVATE_KEY_FILE: "/run/secrets/github-app.pem",
    };
    expect(() => loadWorkerConfig({ ...valid, GITHUB_RECONCILE_INTERVAL_SECONDS: "59" })).toThrow(
      /GITHUB_RECONCILE_INTERVAL_SECONDS/,
    );
    expect(() => loadWorkerConfig({ ...valid, GITHUB_RECONCILE_INTERVAL_SECONDS: "86401" })).toThrow(
      /GITHUB_RECONCILE_INTERVAL_SECONDS/,
    );
    expect(loadWorkerConfig({ ...valid, GITHUB_RECONCILE_INTERVAL_SECONDS: "60" }).githubReconcile?.intervalSeconds).toBe(
      60,
    );
    expect(
      loadWorkerConfig({ ...valid, GITHUB_RECONCILE_INTERVAL_SECONDS: "86400" }).githubReconcile?.intervalSeconds,
    ).toBe(86400);
  });

  it("rejects any env var attempting to pass PEM content directly", () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const envWithFile = {
      ...base,
      GITHUB_RECONCILE_ENABLED: "true",
      GITHUB_APP_ID: "6002521",
      GITHUB_APP_INSTALLATION_ID: "187716338",
      GITHUB_APP_PRIVATE_KEY_FILE: "/run/secrets/github-app.pem",
    };

    expect(() =>
      loadWorkerConfig({
        ...envWithFile,
        GITHUB_APP_PRIVATE_KEY: privateKey,
      }),
    ).toThrow(/GITHUB_APP_PRIVATE_KEY/);

    expect(() =>
      loadWorkerConfig({
        ...envWithFile,
        GITHUB_APP_PRIVATE_KEY_FILE: privateKey,
      }),
    ).toThrow(/GITHUB_APP_PRIVATE_KEY_FILE/);
  });

  it("reads the private key from file when enabled and never leaks path or key content on failure", () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const secretPath = "/very/secret/mount/path/conixaicenter.pem";
    const c = loadWorkerConfig({
      ...base,
      GITHUB_RECONCILE_ENABLED: "true",
      GITHUB_APP_ID: "6002521",
      GITHUB_APP_INSTALLATION_ID: "187716338",
      GITHUB_APP_PRIVATE_KEY_FILE: secretPath,
    });

    const readOk = vi.fn(() => privateKey);
    expect(readGithubAppPrivateKey(c, readOk)).toBe(privateKey);
    expect(readOk).toHaveBeenCalledWith(secretPath, "utf8");

    const readBad = vi.fn(() => {
      throw new Error(`ENOENT: no such file ${secretPath}`);
    });
    try {
      readGithubAppPrivateKey(c, readBad);
      expect.unreachable();
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).toContain("GITHUB_APP_PRIVATE_KEY_FILE");
      expect(msg).not.toContain(secretPath);
    }
  });
});

describe("loadWorkerConfig Claude PR Review (P5-06)", () => {
  const base = { DATABASE_URL: "postgres://app@localhost:5432/aidevteam_dev" };
  const fakeKey = ["sk", "-ant-", "test-", "key-", "5678"].join("");
  const fullEnv = {
    ...base,
    CLAUDE_PR_REVIEW_ENABLED: "true",
    CLAUDE_MANAGER_ENABLED: "true",
    ANTHROPIC_API_KEY: fakeKey,
    CLAUDE_MANAGER_MONTHLY_BUDGET_USD: "50",
    GITHUB_APP_ID: "6002521",
    GITHUB_APP_INSTALLATION_ID: "187716338",
    GITHUB_APP_PRIVATE_KEY_FILE: "/run/secrets/github-app.pem",
  };

  it("defaults to disabled and does not read private key file", () => {
    const c = loadWorkerConfig(base);
    expect(c.claudePrReview?.enabled).toBe(false);
    const readFile = vi.fn();
    expect(readGithubAppPrivateKey(c, readFile)).toBeNull();
    expect(readFile).not.toHaveBeenCalled();
  });

  it("throws when CLAUDE_PR_REVIEW_ENABLED=true and required vars are missing", () => {
    expect(() => loadWorkerConfig({ ...fullEnv, CLAUDE_MANAGER_ENABLED: "false" })).toThrow(/CLAUDE_MANAGER_ENABLED/);
    expect(() => loadWorkerConfig({ ...fullEnv, ANTHROPIC_API_KEY: "" })).toThrow(/ANTHROPIC_API_KEY/);
    expect(() => loadWorkerConfig({ ...fullEnv, GITHUB_APP_ID: undefined })).toThrow(/GITHUB_APP_ID/);
    expect(() => loadWorkerConfig({ ...fullEnv, GITHUB_APP_INSTALLATION_ID: undefined })).toThrow(
      /GITHUB_APP_INSTALLATION_ID/,
    );
    expect(() => loadWorkerConfig({ ...fullEnv, GITHUB_APP_PRIVATE_KEY_FILE: undefined })).toThrow(
      /GITHUB_APP_PRIVATE_KEY_FILE/,
    );
  });

  it("reads private key file when CLAUDE_PR_REVIEW_ENABLED=true", () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const c = loadWorkerConfig(fullEnv);
    expect(c.claudePrReview?.enabled).toBe(true);
    const readOk = vi.fn(() => privateKey);
    expect(readGithubAppPrivateKey(c, readOk)).toBe(privateKey);
    expect(readOk).toHaveBeenCalledTimes(1);
  });

  it("parses FIX_LOOP_MAX_ATTEMPTS (default 2, valid 1..3, throws otherwise)", () => {
    expect(loadWorkerConfig(base).fixLoopMaxAttempts).toBe(2);
    expect(loadWorkerConfig({ ...base, FIX_LOOP_MAX_ATTEMPTS: "1" }).fixLoopMaxAttempts).toBe(1);
    expect(loadWorkerConfig({ ...base, FIX_LOOP_MAX_ATTEMPTS: "3" }).fixLoopMaxAttempts).toBe(3);
    expect(() => loadWorkerConfig({ ...base, FIX_LOOP_MAX_ATTEMPTS: "0" })).toThrow(/FIX_LOOP_MAX_ATTEMPTS/);
    expect(() => loadWorkerConfig({ ...base, FIX_LOOP_MAX_ATTEMPTS: "4" })).toThrow(/FIX_LOOP_MAX_ATTEMPTS/);
  });
});

describe("loadWorkerConfig Release Approval Verify (P6-05 / P6-10)", () => {
  const base = { DATABASE_URL: "postgres://app@localhost:5432/aidevteam_dev" };
  const fullEnv = {
    ...base,
    RELEASE_APPROVAL_VERIFY_ENABLED: "true",
    RELEASE_APPROVER_GITHUB_IDS: "900000001",
    GITHUB_APP_ID: "6002521",
    GITHUB_APP_INSTALLATION_ID: "187716338",
    GITHUB_APP_PRIVATE_KEY_FILE: "/run/secrets/github-app.pem",
    NOTIFICATION_EMAIL_ENABLED: "true",
    SMTP_HOST: "smtp.example.com",
    SMTP_PORT: "587",
    SMTP_SECURE: "false",
    SMTP_USER: "notifier",
    SMTP_PASSWORD_FILE: "/run/secrets/smtp-password",
    NOTIFICATION_EMAIL_FROM: "noreply@example.com",
    NOTIFICATION_EMAIL_TO: "owner@example.com",
  };

  it("defaults to disabled and does not read private key or SMTP password files", () => {
    const c = loadWorkerConfig(base);
    expect(c.releaseApprovalVerify?.enabled).toBe(false);
    expect(c.releaseApprovalVerify?.approverGithubIds).toEqual([]);
    expect(c.notificationEmail?.enabled).toBe(false);
    const readFile = vi.fn();
    expect(readGithubAppPrivateKey(c, readFile)).toBeNull();
    expect(readSmtpPassword(c, readFile)).toBeNull();
    expect(readFile).not.toHaveBeenCalled();
  });

  it("throws when verify is enabled without NOTIFICATION_EMAIL_ENABLED=true or required vars", () => {
    expect(() => loadWorkerConfig({ ...fullEnv, NOTIFICATION_EMAIL_ENABLED: "false" })).toThrow(
      /NOTIFICATION_EMAIL_ENABLED/,
    );
    expect(() => loadWorkerConfig({ ...fullEnv, NOTIFICATION_EMAIL_ENABLED: undefined })).toThrow(
      /NOTIFICATION_EMAIL_ENABLED/,
    );
    expect(() => loadWorkerConfig({ ...fullEnv, RELEASE_APPROVER_GITHUB_IDS: undefined })).toThrow(
      /RELEASE_APPROVER_GITHUB_IDS/,
    );
    expect(() => loadWorkerConfig({ ...fullEnv, RELEASE_APPROVER_GITHUB_IDS: "   " })).toThrow(
      /RELEASE_APPROVER_GITHUB_IDS/,
    );
    expect(() => loadWorkerConfig({ ...fullEnv, RELEASE_APPROVER_GITHUB_IDS: "not-a-number" })).toThrow(
      /RELEASE_APPROVER_GITHUB_IDS/,
    );
    expect(() => loadWorkerConfig({ ...fullEnv, GITHUB_APP_ID: undefined })).toThrow(/GITHUB_APP_ID/);
    expect(() => loadWorkerConfig({ ...fullEnv, GITHUB_APP_INSTALLATION_ID: undefined })).toThrow(
      /GITHUB_APP_INSTALLATION_ID/,
    );
    expect(() => loadWorkerConfig({ ...fullEnv, GITHUB_APP_PRIVATE_KEY_FILE: undefined })).toThrow(
      /GITHUB_APP_PRIVATE_KEY_FILE/,
    );
  });

  it("throws when email is enabled without SMTP_PASSWORD_FILE or NOTIFICATION_EMAIL_TO", () => {
    expect(() => loadWorkerConfig({ ...fullEnv, RELEASE_APPROVAL_VERIFY_ENABLED: "false", SMTP_PASSWORD_FILE: undefined })).toThrow(
      /SMTP_PASSWORD_FILE/,
    );
    expect(() => loadWorkerConfig({ ...fullEnv, RELEASE_APPROVAL_VERIFY_ENABLED: "false", NOTIFICATION_EMAIL_TO: undefined })).toThrow(
      /NOTIFICATION_EMAIL_TO/,
    );
  });

  it("reads private key file when RELEASE_APPROVAL_VERIFY_ENABLED=true", () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const c = loadWorkerConfig(fullEnv);
    expect(c.releaseApprovalVerify?.enabled).toBe(true);
    expect(c.releaseApprovalVerify?.approverGithubIds).toEqual([900000001]);
    expect(c.notificationEmail?.enabled).toBe(true);
    expect(c.notificationEmail?.requireTls).toBe(true);
    const readOk = vi.fn(() => privateKey);
    expect(readGithubAppPrivateKey(c, readOk)).toBe(privateKey);
    expect(readOk).toHaveBeenCalledTimes(1);
  });
});

describe("loadWorkerConfig Worker API / remote dispatch flags (D6-8)", () => {
  const base = { DATABASE_URL: "postgres://app@localhost:5432/aidevteam_dev" };
  const hash = "a".repeat(64);
  const fakeKey = ["sk", "-ant-", "test-", "key-", "5678"].join("");
  const fullCodingEnv = {
    ...base,
    WORKER_API_ENABLED: "true",
    WORKER_API_TOKEN_SHA256: hash,
    WORKER_API_CODING_ENABLED: "true",
    CLAUDE_MANAGER_ENABLED: "true",
    ANTHROPIC_API_KEY: fakeKey,
    CLAUDE_MANAGER_MONTHLY_BUDGET_USD: "50",
    GITHUB_APP_ID: "6002521",
    GITHUB_APP_INSTALLATION_ID: "187716338",
    GITHUB_APP_PRIVATE_KEY_FILE: "/run/secrets/github-app.pem",
  };

  it("defaults workerApi and coding to disabled (fail closed)", () => {
    const c = loadWorkerConfig(base);
    expect(c.workerApi).toEqual({
      enabled: false,
      tokenSha256: [],
      legacyTokenOrg: null,
      globalMaxConcurrency: 3,
      leaseMs: 120_000,
      heartbeatMs: 40_000,
      coding: {
        enabled: false,
        publishEnabled: false,
        appId: null,
        installationId: null,
        privateKeyFile: null,
      },
    });
    expect(isRemoteCodingDispatchEnabled(c)).toBe(false);
  });

  it("treats non-'true' WORKER_API_ENABLED as disabled and keeps coding disabled when only API is enabled", () => {
    expect(loadWorkerConfig({ ...base, WORKER_API_ENABLED: "false" }).workerApi?.enabled).toBe(false);
    expect(loadWorkerConfig({ ...base, WORKER_API_ENABLED: "TRUE" }).workerApi?.enabled).toBe(false);

    const apiOnly = loadWorkerConfig({
      ...base,
      WORKER_API_ENABLED: "true",
      WORKER_API_TOKEN_SHA256: ` ${hash.toUpperCase()} `,
    });
    expect(apiOnly.workerApi?.enabled).toBe(true);
    expect(apiOnly.workerApi?.tokenSha256).toEqual([hash]);
    expect(apiOnly.workerApi?.coding?.enabled).toBe(false);
    expect(isRemoteCodingDispatchEnabled(apiOnly)).toBe(false);
  });

  it("enables remote coding dispatch only when both WORKER_API_ENABLED and WORKER_API_CODING_ENABLED are true", () => {
    const c = loadWorkerConfig(fullCodingEnv);
    expect(c.workerApi).toMatchObject({
      enabled: true,
      tokenSha256: [hash],
      coding: {
        enabled: true,
        publishEnabled: false,
        appId: 6002521,
        installationId: 187716338,
        privateKeyFile: "/run/secrets/github-app.pem",
      },
    });
    expect(isRemoteCodingDispatchEnabled(c)).toBe(true);
  });

  it("fails closed on startup when enabled flags are missing required dependencies (matches API config)", () => {
    expect(loadWorkerConfig({ ...base, WORKER_API_ENABLED: "true" }).workerApi?.tokenSha256).toEqual([]);
    expect(() =>
      loadWorkerConfig({ ...base, WORKER_API_ENABLED: "true", WORKER_API_TOKEN_SHA256: "not-a-sha256" }),
    ).toThrow(/64-character hex/);
    try {
      loadWorkerConfig({ ...base, WORKER_API_ENABLED: "true", WORKER_API_TOKEN_SHA256: "secret-raw-token" });
      expect.unreachable();
    } catch (err) {
      expect(String(err)).not.toContain("secret-raw-token");
    }

    expect(() => loadWorkerConfig({ ...fullCodingEnv, WORKER_API_ENABLED: "false" })).toThrow(
      /WORKER_API_ENABLED=true is required when WORKER_API_CODING_ENABLED/,
    );
    expect(() => loadWorkerConfig({ ...fullCodingEnv, CLAUDE_MANAGER_ENABLED: "false" })).toThrow(
      /CLAUDE_MANAGER_ENABLED=true is required when WORKER_API_CODING_ENABLED/,
    );
    expect(() => loadWorkerConfig({ ...fullCodingEnv, GITHUB_APP_ID: undefined })).toThrow(
      /GITHUB_APP_ID is required when WORKER_API_CODING_ENABLED/,
    );
    expect(() => loadWorkerConfig({ ...fullCodingEnv, GITHUB_APP_INSTALLATION_ID: undefined })).toThrow(
      /GITHUB_APP_INSTALLATION_ID is required when WORKER_API_CODING_ENABLED/,
    );
    expect(() => loadWorkerConfig({ ...fullCodingEnv, GITHUB_APP_PRIVATE_KEY_FILE: undefined })).toThrow(
      /GITHUB_APP_PRIVATE_KEY_FILE is required when WORKER_API_CODING_ENABLED/,
    );
    expect(() => loadWorkerConfig({ ...fullCodingEnv, WORKER_API_CODING_ENABLED: "false", WORKER_API_PUBLISH_ENABLED: "true" })).toThrow(
      /WORKER_API_CODING_ENABLED=true is required when WORKER_API_PUBLISH_ENABLED/,
    );
  });

  it("validates DEFAULT_BUDGET_ORG (MO-05)", () => {
    expect(loadWorkerConfig(base).defaultBudgetOrg).toBeNull();
    expect(loadWorkerConfig({ ...base, DEFAULT_BUDGET_ORG: "" }).defaultBudgetOrg).toBeNull();
    expect(loadWorkerConfig({ ...base, DEFAULT_BUDGET_ORG: "conix-default" }).defaultBudgetOrg).toBe("conix-default");
    expect(() => loadWorkerConfig({ ...base, DEFAULT_BUDGET_ORG: "Invalid_Slug" })).toThrow(/DEFAULT_BUDGET_ORG/);
  });

  it("validates GITHUB_APP_INSTALLATION_ORG (MO-07)", () => {
    expect(loadWorkerConfig(base).githubAppInstallationOrg).toBeNull();
    expect(loadWorkerConfig({ ...base, GITHUB_APP_INSTALLATION_ORG: "" }).githubAppInstallationOrg).toBeNull();
    expect(loadWorkerConfig({ ...base, GITHUB_APP_INSTALLATION_ORG: "alpha-test" }).githubAppInstallationOrg).toBe(
      "alpha-test",
    );
    expect(() => loadWorkerConfig({ ...base, GITHUB_APP_INSTALLATION_ORG: "Invalid_Slug" })).toThrow(
      /GITHUB_APP_INSTALLATION_ORG/,
    );
  });
});
