import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_WORKER_LEASE_MS,
  loadConfig,
  parsePort,
  readGithubChecksPublishPrivateKey,
  readGithubIssuesPrivateKey,
  readSmtpPassword,
} from "../../src/config";

describe("parsePort", () => {
  it("uses the fallback when unset or empty", () => {
    expect(parsePort(undefined)).toBe(3001);
    expect(parsePort("")).toBe(3001);
  });

  it("parses a valid port", () => {
    expect(parsePort("8080")).toBe(8080);
  });

  it.each(["0", "65536", "abc", "3001; rm -rf /", "-1", "30.5"])("rejects invalid value %s", (raw) => {
    expect(() => parsePort(raw)).toThrow(/PORT must be/);
  });
});

const validEnv = {
  DATABASE_URL: "postgres://app@localhost:5432/aidevteam_dev",
  PUBLIC_BASE_URL: "https://cc.example.com",
  GITHUB_OAUTH_CLIENT_ID: "Iv1.testclientid",
  GITHUB_OAUTH_CLIENT_SECRET: "fake-client-secret-for-tests-only",
};

describe("loadConfig", () => {
  it("derives the callback URL from the public origin", () => {
    const c = loadConfig(validEnv);
    expect(c.github.callbackUrl).toBe("https://cc.example.com/auth/github/callback");
    expect(c.sessionTtlMinutes).toBe(480);
    expect(c.trustedProxies).toEqual([]);
    expect(c.approvalRepo).toBeNull();
  });

  it("parses valid APPROVAL_REPO and defaults invalid/missing to null", () => {
    expect(loadConfig({ ...validEnv, APPROVAL_REPO: "owner/repo" }).approvalRepo).toBe("owner/repo");
    expect(loadConfig({ ...validEnv, APPROVAL_REPO: "org-name/repo.js" }).approvalRepo).toBe("org-name/repo.js");
    expect(loadConfig({ ...validEnv, APPROVAL_REPO: "" }).approvalRepo).toBeNull();
    expect(loadConfig({ ...validEnv, APPROVAL_REPO: "invalid-repo" }).approvalRepo).toBeNull();
    expect(loadConfig({ ...validEnv, APPROVAL_REPO: "too/many/slashes" }).approvalRepo).toBeNull();
    expect(loadConfig({ ...validEnv, APPROVAL_REPO: "owner/with spaces" }).approvalRepo).toBeNull();
  });

  it("parses trusted proxies (NPM server)", () => {
    expect(loadConfig({ ...validEnv, TRUSTED_PROXY_IPS: "192.168.250.10" }).trustedProxies).toEqual(["192.168.250.10"]);
  });

  it.each(["DATABASE_URL", "PUBLIC_BASE_URL", "GITHUB_OAUTH_CLIENT_ID", "GITHUB_OAUTH_CLIENT_SECRET"])("fails closed when %s is missing", (key) => {
    const env: Record<string, string> = { ...validEnv };
    delete env[key];
    expect(() => loadConfig(env)).toThrow(/invalid configuration/);
  });

  it("rejects a non-https public origin and origins with a path", () => {
    expect(() => loadConfig({ ...validEnv, PUBLIC_BASE_URL: "http://cc.example.com" })).toThrow(/https origin/);
    expect(() => loadConfig({ ...validEnv, PUBLIC_BASE_URL: "https://cc.example.com/app" })).toThrow(/https origin/);
  });

  it("never echoes secret values in errors", () => {
    try {
      loadConfig({ ...validEnv, GITHUB_OAUTH_CLIENT_SECRET: "short", SESSION_TTL_MINUTES: "1" });
      expect.unreachable();
    } catch (e) {
      expect(String(e)).not.toContain("short");
      expect(String(e)).not.toContain(validEnv.DATABASE_URL);
    }
  });

  it("rejects malformed trusted proxy lists", () => {
    expect(() => loadConfig({ ...validEnv, TRUSTED_PROXY_IPS: "evil.example.com" })).toThrow(/TRUSTED_PROXY_IPS/);
  });

  describe("Claude Manager config (AC-7)", () => {
    const fakeKey = ["sk", "-ant-", "test-", "key-", "1234"].join("");

    it("defaults to disabled when unset or false", () => {
      const c1 = loadConfig(validEnv);
      expect(c1.claudeManager.enabled).toBe(false);
      expect(c1.claudeManager.apiKey).toBeNull();
      expect(c1.claudeManager.monthlyBudgetUsd).toBeNull();

      const c2 = loadConfig({ ...validEnv, CLAUDE_MANAGER_ENABLED: "false" });
      expect(c2.claudeManager.enabled).toBe(false);
    });

    it("throws when enabled but ANTHROPIC_API_KEY is missing or empty", () => {
      expect(() =>
        loadConfig({
          ...validEnv,
          CLAUDE_MANAGER_ENABLED: "true",
          CLAUDE_MANAGER_MONTHLY_BUDGET_USD: "100",
        }),
      ).toThrow(/ANTHROPIC_API_KEY/);

      expect(() =>
        loadConfig({
          ...validEnv,
          CLAUDE_MANAGER_ENABLED: "true",
          ANTHROPIC_API_KEY: "   ",
          CLAUDE_MANAGER_MONTHLY_BUDGET_USD: "100",
        }),
      ).toThrow(/ANTHROPIC_API_KEY/);
    });

    it("throws when enabled but budget is missing or invalid", () => {
      expect(() =>
        loadConfig({
          ...validEnv,
          CLAUDE_MANAGER_ENABLED: "true",
          ANTHROPIC_API_KEY: fakeKey,
        }),
      ).toThrow(/CLAUDE_MANAGER_MONTHLY_BUDGET_USD/);

      expect(() =>
        loadConfig({
          ...validEnv,
          CLAUDE_MANAGER_ENABLED: "true",
          ANTHROPIC_API_KEY: fakeKey,
          CLAUDE_MANAGER_MONTHLY_BUDGET_USD: "0",
        }),
      ).toThrow(/CLAUDE_MANAGER_MONTHLY_BUDGET_USD/);

      expect(() =>
        loadConfig({
          ...validEnv,
          CLAUDE_MANAGER_ENABLED: "true",
          ANTHROPIC_API_KEY: fakeKey,
          CLAUDE_MANAGER_MONTHLY_BUDGET_USD: "-50",
        }),
      ).toThrow(/CLAUDE_MANAGER_MONTHLY_BUDGET_USD/);

      expect(() =>
        loadConfig({
          ...validEnv,
          CLAUDE_MANAGER_ENABLED: "true",
          ANTHROPIC_API_KEY: fakeKey,
          CLAUDE_MANAGER_MONTHLY_BUDGET_USD: "10001",
        }),
      ).toThrow(/CLAUDE_MANAGER_MONTHLY_BUDGET_USD/);

      expect(() =>
        loadConfig({
          ...validEnv,
          CLAUDE_MANAGER_ENABLED: "true",
          ANTHROPIC_API_KEY: fakeKey,
          CLAUDE_MANAGER_MONTHLY_BUDGET_USD: "not_a_number",
        }),
      ).toThrow(/CLAUDE_MANAGER_MONTHLY_BUDGET_USD/);
    });

    it("parses valid config when enabled", () => {
      const c = loadConfig({
        ...validEnv,
        CLAUDE_MANAGER_ENABLED: "true",
        ANTHROPIC_API_KEY: fakeKey,
        CLAUDE_MANAGER_MONTHLY_BUDGET_USD: "100",
      });
      expect(c.claudeManager.enabled).toBe(true);
      expect(c.claudeManager.apiKey).toBe(fakeKey);
      expect(c.claudeManager.monthlyBudgetUsd).toBe(100);
    });

    it("never echoes API key in error messages", () => {
      try {
        loadConfig({
          ...validEnv,
          CLAUDE_MANAGER_ENABLED: "true",
          ANTHROPIC_API_KEY: fakeKey,
          CLAUDE_MANAGER_MONTHLY_BUDGET_USD: "invalid",
        });
        expect.unreachable();
      } catch (err) {
        expect(String(err)).not.toContain(fakeKey);
      }
    });
  });

  describe("GitHub Webhook config (AC-6)", () => {
    const validSecret = "fake-webhook-secret-at-least-32-chars!!";

    it("defaults to disabled and does not require a secret", () => {
      const c1 = loadConfig(validEnv);
      expect(c1.githubWebhook.enabled).toBe(false);
      expect(c1.githubWebhook.secret).toBeNull();
      expect(c1.githubWebhook.appId).toBeNull();

      const c2 = loadConfig({ ...validEnv, GITHUB_WEBHOOK_ENABLED: "false", GITHUB_WEBHOOK_SECRET: "", GITHUB_APP_ID: "" });
      expect(c2.githubWebhook.enabled).toBe(false);
      expect(c2.githubWebhook.secret).toBeNull();
      expect(c2.githubWebhook.appId).toBeNull();
    });

    it("throws when enabled and GITHUB_WEBHOOK_SECRET is missing or < 32 chars", () => {
      expect(() => loadConfig({ ...validEnv, GITHUB_WEBHOOK_ENABLED: "true" })).toThrow(/GITHUB_WEBHOOK_SECRET/);
      expect(() => loadConfig({ ...validEnv, GITHUB_WEBHOOK_ENABLED: "true", GITHUB_WEBHOOK_SECRET: "too-short" })).toThrow(
        /GITHUB_WEBHOOK_SECRET/,
      );
      expect(() => loadConfig({ ...validEnv, GITHUB_WEBHOOK_ENABLED: "true", GITHUB_WEBHOOK_SECRET: "a".repeat(31) })).toThrow(
        /GITHUB_WEBHOOK_SECRET/,
      );
      expect(() => loadConfig({ ...validEnv, GITHUB_WEBHOOK_ENABLED: "true", GITHUB_WEBHOOK_SECRET: " ".repeat(40) })).toThrow(
        /GITHUB_WEBHOOK_SECRET/,
      );
    });

    it("never echoes webhook secret in error messages", () => {
      const shortSecret = "super-secret-short-value-do-not-leak";
      try {
        loadConfig({ ...validEnv, GITHUB_WEBHOOK_ENABLED: "true", GITHUB_WEBHOOK_SECRET: "short-secret-123", GITHUB_APP_ID: "bad" });
        expect.unreachable();
      } catch (err) {
        expect(String(err)).not.toContain("short-secret-123");
      }
      try {
        loadConfig({ ...validEnv, GITHUB_WEBHOOK_ENABLED: "true", GITHUB_WEBHOOK_SECRET: shortSecret, GITHUB_APP_ID: "bad" });
        expect.unreachable();
      } catch (err) {
        expect(String(err)).not.toContain(shortSecret);
      }
    });

    it("parses valid webhook config and optional positive integer GITHUB_APP_ID", () => {
      const c = loadConfig({
        ...validEnv,
        GITHUB_WEBHOOK_ENABLED: "true",
        GITHUB_WEBHOOK_SECRET: validSecret,
        GITHUB_APP_ID: "123456",
      });
      expect(c.githubWebhook.enabled).toBe(true);
      expect(c.githubWebhook.secret).toBe(validSecret);
      expect(c.githubWebhook.appId).toBe(123456);
    });

    it.each(["0", "-1", "abc", "12.5"])("rejects invalid GITHUB_APP_ID %s", (badId) => {
      expect(() => loadConfig({ ...validEnv, GITHUB_APP_ID: badId })).toThrow(/GITHUB_APP_ID/);
    });
  });

  describe("GitHub Issues config (AC-6)", () => {
    const fullIssuesEnv = {
      ...validEnv,
      GITHUB_ISSUES_ENABLED: "true",
      GITHUB_APP_ID: "6002521",
      GITHUB_APP_INSTALLATION_ID: "187716338",
      GITHUB_APP_PRIVATE_KEY_FILE: "/run/secrets/github-app.pem",
    };

    it("defaults to disabled and never reads private key file when disabled", () => {
      const c = loadConfig({
        ...validEnv,
        GITHUB_APP_PRIVATE_KEY_FILE: "/nonexistent/secret-key.pem",
      });
      expect(c.githubIssues.enabled).toBe(false);
      const readSpy = vi.fn(() => {
        throw new Error("should not be called");
      });
      expect(readGithubIssuesPrivateKey(c, readSpy)).toBeNull();
      expect(readSpy).not.toHaveBeenCalled();
    });

    it("throws when GITHUB_ISSUES_ENABLED=true and required variables are missing", () => {
      expect(() => loadConfig({ ...fullIssuesEnv, GITHUB_APP_ID: undefined })).toThrow(/GITHUB_APP_ID/);
      expect(() => loadConfig({ ...fullIssuesEnv, GITHUB_APP_INSTALLATION_ID: undefined })).toThrow(
        /GITHUB_APP_INSTALLATION_ID/,
      );
      expect(() => loadConfig({ ...fullIssuesEnv, GITHUB_APP_PRIVATE_KEY_FILE: undefined })).toThrow(
        /GITHUB_APP_PRIVATE_KEY_FILE/,
      );
    });

    it("rejects inline PEM content in env vars", () => {
      const { privateKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048,
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
        publicKeyEncoding: { type: "spki", format: "pem" },
      });
      expect(() => loadConfig({ ...fullIssuesEnv, GITHUB_APP_PRIVATE_KEY_FILE: privateKey })).toThrow(
        /GITHUB_APP_PRIVATE_KEY_FILE/,
      );
      expect(() => loadConfig({ ...fullIssuesEnv, GITHUB_APP_PRIVATE_KEY: privateKey })).toThrow(
        /GITHUB_APP_PRIVATE_KEY/,
      );
      expect(() => loadConfig({ ...fullIssuesEnv, GITHUB_APP_PRIVATE_KEY_PEM: privateKey })).toThrow(
        /GITHUB_APP_PRIVATE_KEY_PEM/,
      );
    });

    it("reads and validates RSA key from GITHUB_APP_PRIVATE_KEY_FILE when enabled without leaking path or PEM", () => {
      const { privateKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048,
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
        publicKeyEncoding: { type: "spki", format: "pem" },
      });
      const cfg = loadConfig(fullIssuesEnv);
      const loaded = readGithubIssuesPrivateKey(cfg, () => privateKey);
      expect(loaded).toBe(privateKey);

      try {
        readGithubIssuesPrivateKey(cfg, () => {
          throw new Error("ENOENT /run/secrets/github-app.pem");
        });
        expect.unreachable();
      } catch (err) {
        expect(String(err)).toContain("GITHUB_APP_PRIVATE_KEY_FILE");
        expect(String(err)).not.toContain("/run/secrets/github-app.pem");
      }

      try {
        readGithubIssuesPrivateKey(cfg, () => "not-a-valid-pem-secret");
        expect.unreachable();
      } catch (err) {
        expect(String(err)).toContain("GITHUB_APP_PRIVATE_KEY_FILE");
        expect(String(err)).not.toContain("not-a-valid-pem-secret");
      }
    });
  });

  describe("Claude PR Review config (P5-06)", () => {
    const fakeKey = ["sk", "-ant-", "test-", "key-", "1234"].join("");
    const fullPrReviewEnv = {
      ...validEnv,
      CLAUDE_PR_REVIEW_ENABLED: "true",
      CLAUDE_MANAGER_ENABLED: "true",
      ANTHROPIC_API_KEY: fakeKey,
      CLAUDE_MANAGER_MONTHLY_BUDGET_USD: "100",
      GITHUB_APP_ID: "6002521",
      GITHUB_APP_INSTALLATION_ID: "187716338",
      GITHUB_APP_PRIVATE_KEY_FILE: "/run/secrets/github-app.pem",
    };

    it("defaults to disabled", () => {
      const c = loadConfig(validEnv);
      expect(c.claudePrReview?.enabled).toBe(false);
    });

    it("throws when CLAUDE_PR_REVIEW_ENABLED=true and CLAUDE_MANAGER_ENABLED or GitHub App vars are missing", () => {
      expect(() =>
        loadConfig({ ...fullPrReviewEnv, CLAUDE_MANAGER_ENABLED: "false" }),
      ).toThrow(/CLAUDE_MANAGER_ENABLED/);
      expect(() =>
        loadConfig({ ...fullPrReviewEnv, GITHUB_APP_ID: undefined }),
      ).toThrow(/GITHUB_APP_ID/);
      expect(() =>
        loadConfig({ ...fullPrReviewEnv, GITHUB_APP_INSTALLATION_ID: undefined }),
      ).toThrow(/GITHUB_APP_INSTALLATION_ID/);
      expect(() =>
        loadConfig({ ...fullPrReviewEnv, GITHUB_APP_PRIVATE_KEY_FILE: undefined }),
      ).toThrow(/GITHUB_APP_PRIVATE_KEY_FILE/);
    });

    it("parses valid config when enabled", () => {
      const c = loadConfig(fullPrReviewEnv);
      expect(c.claudePrReview?.enabled).toBe(true);
      expect(c.claudePrReview?.appId).toBe(6002521);
      expect(c.claudePrReview?.installationId).toBe(187716338);
    });
  });

  describe("GitHub Checks Publish & Trusted App ID config (P5-07)", () => {
    const fullChecksEnv = {
      ...validEnv,
      GITHUB_CHECKS_PUBLISH_ENABLED: "true",
      GITHUB_APP_ID: "6002521",
      GITHUB_APP_INSTALLATION_ID: "187716338",
      GITHUB_APP_PRIVATE_KEY_FILE: "/run/secrets/github-app.pem",
    };

    it("defaults to disabled and does not read private key when disabled", () => {
      const c = loadConfig({
        ...validEnv,
        GITHUB_APP_PRIVATE_KEY_FILE: "/nonexistent/must-not-read.pem",
      });
      expect(c.githubChecksPublish?.enabled).toBe(false);
      expect(c.trustedReviewAppId).toBeNull();
      const readSpy = vi.fn(() => {
        throw new Error("should not be called");
      });
      expect(readGithubChecksPublishPrivateKey(c, readSpy)).toBeNull();
      expect(readSpy).not.toHaveBeenCalled();
    });

    it("throws when GITHUB_CHECKS_PUBLISH_ENABLED=true and App config is missing", () => {
      expect(() => loadConfig({ ...fullChecksEnv, GITHUB_APP_ID: undefined })).toThrow(/GITHUB_APP_ID/);
      expect(() => loadConfig({ ...fullChecksEnv, GITHUB_APP_INSTALLATION_ID: undefined })).toThrow(
        /GITHUB_APP_INSTALLATION_ID/,
      );
      expect(() => loadConfig({ ...fullChecksEnv, GITHUB_APP_PRIVATE_KEY_FILE: undefined })).toThrow(
        /GITHUB_APP_PRIVATE_KEY_FILE/,
      );
    });

    it("defaults GITHUB_TRUSTED_REVIEW_APP_ID from GITHUB_APP_ID when set, or fails closed (null) when unset", () => {
      expect(loadConfig(validEnv).trustedReviewAppId).toBeNull();
      expect(loadConfig({ ...validEnv, GITHUB_APP_ID: "6002521" }).trustedReviewAppId).toBe(6002521);
      expect(
        loadConfig({
          ...validEnv,
          GITHUB_APP_ID: "6002521",
          GITHUB_TRUSTED_REVIEW_APP_ID: "7000001",
        }).trustedReviewAppId,
      ).toBe(7000001);
      expect(() => loadConfig({ ...validEnv, GITHUB_TRUSTED_REVIEW_APP_ID: "abc" })).toThrow(
        /GITHUB_TRUSTED_REVIEW_APP_ID/,
      );
    });

    it("reads and validates private key when GITHUB_CHECKS_PUBLISH_ENABLED=true", () => {
      const { privateKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048,
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
        publicKeyEncoding: { type: "spki", format: "pem" },
      });
      const cfg = loadConfig(fullChecksEnv);
      expect(readGithubChecksPublishPrivateKey(cfg, () => privateKey)).toBe(privateKey);
    });
  });

  describe("FIX_LOOP_MAX_ATTEMPTS config (P5-08)", () => {
    it("defaults to 2 and accepts 1, 2, 3", () => {
      expect(loadConfig(validEnv).fixLoopMaxAttempts).toBe(2);
      expect(loadConfig({ ...validEnv, FIX_LOOP_MAX_ATTEMPTS: "" }).fixLoopMaxAttempts).toBe(2);
      expect(loadConfig({ ...validEnv, FIX_LOOP_MAX_ATTEMPTS: "1" }).fixLoopMaxAttempts).toBe(1);
      expect(loadConfig({ ...validEnv, FIX_LOOP_MAX_ATTEMPTS: "2" }).fixLoopMaxAttempts).toBe(2);
      expect(loadConfig({ ...validEnv, FIX_LOOP_MAX_ATTEMPTS: "3" }).fixLoopMaxAttempts).toBe(3);
    });

    it.each(["0", "4", "-1", "abc", "2.5", " "])("throws on invalid FIX_LOOP_MAX_ATTEMPTS=%s", (raw) => {
      expect(() => loadConfig({ ...validEnv, FIX_LOOP_MAX_ATTEMPTS: raw })).toThrow(/FIX_LOOP_MAX_ATTEMPTS/);
    });
  });

  describe("APPROVAL_POLICY_FILE config (P6-01)", () => {
    it("defaults to null when unset or blank", () => {
      expect(loadConfig(validEnv).approvalPolicyFile).toBeNull();
      expect(loadConfig({ ...validEnv, APPROVAL_POLICY_FILE: "   " }).approvalPolicyFile).toBeNull();
    });

    it("accepts an absolute path", () => {
      expect(
        loadConfig({ ...validEnv, APPROVAL_POLICY_FILE: "/app/policies/approval-policy.yaml" }).approvalPolicyFile,
      ).toBe("/app/policies/approval-policy.yaml");
    });

    it("rejects relative paths and inline multiline content", () => {
      expect(() =>
        loadConfig({ ...validEnv, APPROVAL_POLICY_FILE: "policies/approval-policy.yaml" }),
      ).toThrow(/APPROVAL_POLICY_FILE/);
      expect(() =>
        loadConfig({ ...validEnv, APPROVAL_POLICY_FILE: "/app/policy.yaml\nother: true" }),
      ).toThrow(/APPROVAL_POLICY_FILE/);
    });
  });

  describe("RELEASE_APPROVAL_VERIFY_ENABLED & RELEASE_APPROVER_GITHUB_IDS config (P6-05 / P6-10)", () => {
    const fullVerifyEnv = {
      ...validEnv,
      RELEASE_APPROVAL_VERIFY_ENABLED: "true",
      RELEASE_APPROVER_GITHUB_IDS: "900000001, 900000002",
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

    it("defaults to disabled with empty approverGithubIds", () => {
      const c = loadConfig(validEnv);
      expect(c.releaseApprovalVerify?.enabled).toBe(false);
      expect(c.releaseApprovalVerify?.approverGithubIds).toEqual([]);
      expect(c.notificationEmail?.enabled).toBe(false);
    });

    it("throws when enabled and RELEASE_APPROVER_GITHUB_IDS, NOTIFICATION_EMAIL_ENABLED, or GitHub App vars are missing or malformed", () => {
      expect(() => loadConfig({ ...fullVerifyEnv, NOTIFICATION_EMAIL_ENABLED: "false" })).toThrow(
        /NOTIFICATION_EMAIL_ENABLED/,
      );
      expect(() => loadConfig({ ...fullVerifyEnv, NOTIFICATION_EMAIL_ENABLED: undefined })).toThrow(
        /NOTIFICATION_EMAIL_ENABLED/,
      );
      expect(() => loadConfig({ ...fullVerifyEnv, RELEASE_APPROVER_GITHUB_IDS: undefined })).toThrow(
        /RELEASE_APPROVER_GITHUB_IDS/,
      );
      expect(() => loadConfig({ ...fullVerifyEnv, RELEASE_APPROVER_GITHUB_IDS: "" })).toThrow(
        /RELEASE_APPROVER_GITHUB_IDS/,
      );
      expect(() => loadConfig({ ...fullVerifyEnv, RELEASE_APPROVER_GITHUB_IDS: "900000001," })).toThrow(
        /RELEASE_APPROVER_GITHUB_IDS/,
      );
      expect(() => loadConfig({ ...fullVerifyEnv, RELEASE_APPROVER_GITHUB_IDS: "0" })).toThrow(
        /RELEASE_APPROVER_GITHUB_IDS/,
      );
      expect(() => loadConfig({ ...fullVerifyEnv, RELEASE_APPROVER_GITHUB_IDS: "abc" })).toThrow(
        /RELEASE_APPROVER_GITHUB_IDS/,
      );
      expect(() => loadConfig({ ...fullVerifyEnv, GITHUB_APP_ID: undefined })).toThrow(/GITHUB_APP_ID/);
      expect(() => loadConfig({ ...fullVerifyEnv, GITHUB_APP_INSTALLATION_ID: undefined })).toThrow(
        /GITHUB_APP_INSTALLATION_ID/,
      );
      expect(() => loadConfig({ ...fullVerifyEnv, GITHUB_APP_PRIVATE_KEY_FILE: undefined })).toThrow(
        /GITHUB_APP_PRIVATE_KEY_FILE/,
      );
    });

    it("parses valid deduplicated numeric IDs when enabled", () => {
      const c = loadConfig({ ...fullVerifyEnv, RELEASE_APPROVER_GITHUB_IDS: "900000001, 900000002, 900000001" });
      expect(c.releaseApprovalVerify?.enabled).toBe(true);
      expect(c.releaseApprovalVerify?.approverGithubIds).toEqual([900000001, 900000002]);
    });
  });

  describe("NOTIFICATION_EMAIL_ENABLED & SMTP config (P6-10)", () => {
    const fullEmailEnv = {
      ...validEnv,
      NOTIFICATION_EMAIL_ENABLED: "true",
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "465",
      SMTP_SECURE: "true",
      SMTP_USER: "notifier",
      SMTP_PASSWORD_FILE: "/run/secrets/smtp-password",
      NOTIFICATION_EMAIL_FROM: "noreply@example.com",
      NOTIFICATION_EMAIL_TO: "owner@example.com, backup@example.com",
    };

    it("rejects missing SMTP_PASSWORD_FILE or NOTIFICATION_EMAIL_TO without echoing secret values", () => {
      expect(() => loadConfig({ ...fullEmailEnv, SMTP_PASSWORD_FILE: undefined })).toThrow(/SMTP_PASSWORD_FILE/);
      expect(() => loadConfig({ ...fullEmailEnv, NOTIFICATION_EMAIL_TO: undefined })).toThrow(/NOTIFICATION_EMAIL_TO/);
      expect(() => loadConfig({ ...fullEmailEnv, SMTP_HOST: undefined })).toThrow(/SMTP_HOST/);
      expect(() => loadConfig({ ...fullEmailEnv, SMTP_PORT: undefined })).toThrow(/SMTP_PORT/);
      expect(() => loadConfig({ ...fullEmailEnv, SMTP_SECURE: undefined })).toThrow(/SMTP_SECURE/);
      expect(() => loadConfig({ ...fullEmailEnv, SMTP_USER: undefined })).toThrow(/SMTP_USER/);
      expect(() => loadConfig({ ...fullEmailEnv, NOTIFICATION_EMAIL_FROM: undefined })).toThrow(
        /NOTIFICATION_EMAIL_FROM/,
      );

      try {
        loadConfig({
          ...fullEmailEnv,
          SMTP_PASSWORD_FILE: undefined,
          NOTIFICATION_EMAIL_TO: "secret-recipient@example.com",
        });
        expect.unreachable();
      } catch (err) {
        const msg = String(err);
        expect(msg).toContain("SMTP_PASSWORD_FILE");
        expect(msg).not.toContain("secret-recipient@example.com");
      }
    });

    it("forbids plaintext SMTP_PASSWORD and insecure TLS flags", () => {
      const fakePw = ["smtp", "secret", "value"].join("-");
      try {
        loadConfig({ ...fullEmailEnv, SMTP_PASSWORD: fakePw });
        expect.unreachable();
      } catch (err) {
        expect(String(err)).toContain("SMTP_PASSWORD");
        expect(String(err)).not.toContain(fakePw);
      }
      expect(() => loadConfig({ ...fullEmailEnv, SMTP_SECURE: "false", SMTP_REQUIRE_TLS: "false" })).toThrow(
        /SMTP_REQUIRE_TLS/,
      );
      expect(() => loadConfig({ ...fullEmailEnv, SMTP_IGNORE_TLS: "true" })).toThrow(/SMTP_IGNORE_TLS/);
      expect(() => loadConfig({ ...fullEmailEnv, SMTP_SECURE: "plaintext" })).toThrow(/SMTP_SECURE/);
    });

    it("enforces 1-3 recipients and reads password file only when enabled", () => {
      expect(() =>
        loadConfig({
          ...fullEmailEnv,
          NOTIFICATION_EMAIL_TO: "a@example.com, b@example.com, c@example.com, d@example.com",
        }),
      ).toThrow(/NOTIFICATION_EMAIL_TO/);

      const disabledCfg = loadConfig(validEnv);
      const readFile = vi.fn(() => "unused");
      expect(readSmtpPassword(disabledCfg, readFile)).toBeNull();
      expect(readFile).not.toHaveBeenCalled();

      const enabledCfg = loadConfig(fullEmailEnv);
      expect(enabledCfg.notificationEmail?.to).toEqual(["owner@example.com", "backup@example.com"]);
      expect(readSmtpPassword(enabledCfg, () => "smtp-pass-value\n")).toBe("smtp-pass-value");
    });
  });

  describe("AGENT_MONITOR_STALE_MS config (P7-01)", () => {
    it("defaults to DEFAULT_WORKER_LEASE_MS when unset or empty and accepts valid range", () => {
      expect(loadConfig(validEnv).agentMonitorStaleMs).toBe(DEFAULT_WORKER_LEASE_MS);
      expect(loadConfig({ ...validEnv, AGENT_MONITOR_STALE_MS: "" }).agentMonitorStaleMs).toBe(DEFAULT_WORKER_LEASE_MS);
      expect(loadConfig({ ...validEnv, AGENT_MONITOR_STALE_MS: "100" }).agentMonitorStaleMs).toBe(100);
      expect(loadConfig({ ...validEnv, AGENT_MONITOR_STALE_MS: "15000" }).agentMonitorStaleMs).toBe(15000);
      expect(loadConfig({ ...validEnv, AGENT_MONITOR_STALE_MS: "3600000" }).agentMonitorStaleMs).toBe(3600000);
    });

    it.each(["0", "99", "3600001", "-1", "abc", "12.5", " "])(
      "throws on invalid AGENT_MONITOR_STALE_MS=%s",
      (raw) => {
        expect(() => loadConfig({ ...validEnv, AGENT_MONITOR_STALE_MS: raw })).toThrow(/AGENT_MONITOR_STALE_MS/);
      },
    );
  });

  describe("Run metrics alert threshold config (P7-02)", () => {
    it("defaults all alert thresholds to null when unset or empty", () => {
      const c1 = loadConfig(validEnv);
      expect(c1.runMetricsAlerts).toEqual({
        failureRateAbove: null,
        queueWaitP95AboveMs: null,
        queuedMaxAgeMs: null,
        runningUnconfirmedAbove: null,
      });

      const c2 = loadConfig({
        ...validEnv,
        RUN_ALERT_FAILURE_RATE: "",
        RUN_ALERT_QUEUE_WAIT_P95_MS: "",
        RUN_ALERT_QUEUED_MAX_AGE_MS: "",
        RUN_ALERT_RUNNING_UNCONFIRMED: "",
      });
      expect(c2.runMetricsAlerts).toEqual({
        failureRateAbove: null,
        queueWaitP95AboveMs: null,
        queuedMaxAgeMs: null,
        runningUnconfirmedAbove: null,
      });
    });

    it("parses valid threshold values", () => {
      const c = loadConfig({
        ...validEnv,
        RUN_ALERT_FAILURE_RATE: "0.15",
        RUN_ALERT_QUEUE_WAIT_P95_MS: "5000",
        RUN_ALERT_QUEUED_MAX_AGE_MS: "60000",
        RUN_ALERT_RUNNING_UNCONFIRMED: "0",
      });
      expect(c.runMetricsAlerts).toEqual({
        failureRateAbove: 0.15,
        queueWaitP95AboveMs: 5000,
        queuedMaxAgeMs: 60000,
        runningUnconfirmedAbove: 0,
      });
      expect(loadConfig({ ...validEnv, RUN_ALERT_FAILURE_RATE: "0" }).runMetricsAlerts?.failureRateAbove).toBe(0);
      expect(loadConfig({ ...validEnv, RUN_ALERT_FAILURE_RATE: "1" }).runMetricsAlerts?.failureRateAbove).toBe(1);
    });

    it.each(["-0.1", "1.01", "2", "bad_rate_val", " ", "NaN"])(
      "throws on invalid RUN_ALERT_FAILURE_RATE=%s without echoing value",
      (raw) => {
        try {
          loadConfig({ ...validEnv, RUN_ALERT_FAILURE_RATE: raw });
          expect.unreachable();
        } catch (err) {
          const msg = String(err);
          expect(msg).toContain("RUN_ALERT_FAILURE_RATE");
          if (raw.trim() !== "") {
            expect(msg).not.toContain(raw);
          }
        }
      },
    );

    it.each([
      "RUN_ALERT_QUEUE_WAIT_P95_MS",
      "RUN_ALERT_QUEUED_MAX_AGE_MS",
      "RUN_ALERT_RUNNING_UNCONFIRMED",
    ] as const)("throws on invalid %s without echoing value", (envName) => {
      for (const bad of ["-1", "12.5", "not_a_number_token", " "]) {
        try {
          loadConfig({ ...validEnv, [envName]: bad });
          expect.unreachable();
        } catch (err) {
          const msg = String(err);
          expect(msg).toContain(envName);
          if (bad.trim() !== "") {
            expect(msg).not.toContain(bad);
          }
        }
      }
    });
  });
});

describe("worker API config (D6-4a)", () => {
  const hash = "a".repeat(64);
  it("is off by default and validates legacy token hashes and org slug when enabled", () => {
    expect(loadConfig(validEnv).workerApi).toEqual({
      enabled: false,
      tokenSha256: [],
      legacyTokenOrg: null,
      globalMaxConcurrency: 3,
      leaseMs: 120_000,
      heartbeatMs: 40_000,
      coding: { enabled: false, publishEnabled: false, appId: null, installationId: null, privateKeyFile: null },
    });
    expect(
      loadConfig({
        ...validEnv,
        WORKER_API_ENABLED: "true",
        WORKER_API_TOKEN_SHA256: ` ${hash.toUpperCase()} , ${"b".repeat(64)} `,
        WORKER_API_LEGACY_TOKEN_ORG: "alpha-test",
        RUNNER_GLOBAL_MAX_CONCURRENCY: "5",
      }).workerApi,
    ).toMatchObject({
      enabled: true,
      tokenSha256: [hash, "b".repeat(64)],
      legacyTokenOrg: "alpha-test",
      globalMaxConcurrency: 5,
      leaseMs: 120_000,
      heartbeatMs: 40_000,
    });
    expect(loadConfig({ ...validEnv, WORKER_API_ENABLED: "true", WORKER_API_TOKEN_SHA256: hash, WORKER_API_LEASE_MS: "300000" }).workerApi?.heartbeatMs).toBe(
      100_000,
    );
    // MO-04: WORKER_API_TOKEN_SHA256 is optional when using DB-backed runner credentials.
    expect(loadConfig({ ...validEnv, WORKER_API_ENABLED: "true" }).workerApi).toMatchObject({
      enabled: true,
      tokenSha256: [],
      legacyTokenOrg: null,
      globalMaxConcurrency: 3,
    });
    expect(() =>
      loadConfig({ ...validEnv, WORKER_API_ENABLED: "true", WORKER_API_LEGACY_TOKEN_ORG: "Invalid_Slug!" }),
    ).toThrow(/WORKER_API_LEGACY_TOKEN_ORG/);
    expect(() =>
      loadConfig({ ...validEnv, WORKER_API_ENABLED: "true", RUNNER_GLOBAL_MAX_CONCURRENCY: "11" }),
    ).toThrow(/RUNNER_GLOBAL_MAX_CONCURRENCY/);
    expect(() => loadConfig({ ...validEnv, WORKER_API_ENABLED: "true", WORKER_API_TOKEN_SHA256: "plain-token-value" })).toThrow(
      /64-character hex/,
    );
    try {
      loadConfig({ ...validEnv, WORKER_API_ENABLED: "true", WORKER_API_TOKEN_SHA256: "plain-token-value" });
    } catch (err) {
      expect(String(err)).not.toContain("plain-token-value");
    }
    expect(() => loadConfig({ ...validEnv, WORKER_API_ENABLED: "true", WORKER_API_TOKEN_SHA256: hash, WORKER_API_LEASE_MS: "1000" })).toThrow(
      /WORKER_API_LEASE_MS/,
    );
  });

  it("D6-4b: coding needs the worker API, the Claude manager and the GitHub App; publish needs coding", () => {
    const api = { WORKER_API_ENABLED: "true", WORKER_API_TOKEN_SHA256: hash };
    const app = { GITHUB_APP_ID: "12345", GITHUB_APP_INSTALLATION_ID: "67890", GITHUB_APP_PRIVATE_KEY_FILE: "/run/secrets/fake-app-key.pem" };
    const claude = { CLAUDE_MANAGER_ENABLED: "true", ANTHROPIC_API_KEY: "test-key-not-real", CLAUDE_MANAGER_MONTHLY_BUDGET_USD: "100" };
    expect(() => loadConfig({ ...validEnv, ...app, ...claude, WORKER_API_CODING_ENABLED: "true" })).toThrow(
      /WORKER_API_ENABLED=true is required when WORKER_API_CODING_ENABLED/,
    );
    expect(() => loadConfig({ ...validEnv, ...api, ...claude, WORKER_API_CODING_ENABLED: "true" })).toThrow(
      /GITHUB_APP_ID is required when WORKER_API_CODING_ENABLED/,
    );
    expect(() => loadConfig({ ...validEnv, ...api, ...app, WORKER_API_CODING_ENABLED: "true" })).toThrow(
      /CLAUDE_MANAGER_ENABLED=true is required when WORKER_API_CODING_ENABLED/,
    );
    expect(() => loadConfig({ ...validEnv, ...api, WORKER_API_PUBLISH_ENABLED: "true" })).toThrow(
      /WORKER_API_CODING_ENABLED=true is required when WORKER_API_PUBLISH_ENABLED/,
    );
  });
});

describe("loadConfig DEFAULT_BUDGET_ORG (MO-05)", () => {
  const validEnv = {
    DATABASE_URL: "postgres://app:pass@localhost:5432/aidevteam_dev",
    PUBLIC_BASE_URL: "https://cc.example.com",
    GITHUB_OAUTH_CLIENT_ID: "Iv1.exampleclientid",
    GITHUB_OAUTH_CLIENT_SECRET: "fake-oauth-client-secret-value-1234",
  };

  it("defaults to null when unset or blank", () => {
    expect(loadConfig(validEnv).defaultBudgetOrg).toBeNull();
    expect(loadConfig({ ...validEnv, DEFAULT_BUDGET_ORG: "   " }).defaultBudgetOrg).toBeNull();
  });

  it("accepts a valid org slug and trims whitespace", () => {
    expect(loadConfig({ ...validEnv, DEFAULT_BUDGET_ORG: " org-default-01 " }).defaultBudgetOrg).toBe("org-default-01");
  });

  it("rejects invalid org slugs", () => {
    for (const bad of ["BadSlug", "a", "org_underscore", "org with space", "../etc/passwd"]) {
      expect(() => loadConfig({ ...validEnv, DEFAULT_BUDGET_ORG: bad })).toThrow(/DEFAULT_BUDGET_ORG/);
    }
  });
});

describe("loadConfig GITHUB_APP_INSTALLATION_ORG (MO-07)", () => {
  const validEnv = {
    DATABASE_URL: "postgres://app:pass@localhost:5432/aidevteam_dev",
    PUBLIC_BASE_URL: "https://cc.example.com",
    GITHUB_OAUTH_CLIENT_ID: "Iv1.exampleclientid",
    GITHUB_OAUTH_CLIENT_SECRET: "fake-oauth-client-secret-value-1234",
  };

  it("defaults to null when unset or blank", () => {
    expect(loadConfig(validEnv).githubAppInstallationOrg).toBeNull();
    expect(loadConfig({ ...validEnv, GITHUB_APP_INSTALLATION_ORG: "   " }).githubAppInstallationOrg).toBeNull();
  });

  it("accepts a valid org slug and trims whitespace", () => {
    expect(
      loadConfig({ ...validEnv, GITHUB_APP_INSTALLATION_ORG: " alpha-test " }).githubAppInstallationOrg,
    ).toBe("alpha-test");
  });

  it("rejects invalid org slugs", () => {
    for (const bad of ["BadSlug", "a", "org_underscore", "org with space", "../etc/passwd"]) {
      expect(() => loadConfig({ ...validEnv, GITHUB_APP_INSTALLATION_ORG: bad })).toThrow(
        /GITHUB_APP_INSTALLATION_ORG/,
      );
    }
  });
});

describe("loadConfig PROVIDER_SECRET_KEK_* (SEC-1)", () => {
  const validEnv = {
    DATABASE_URL: "postgres://app:pass@localhost:5432/aidevteam_dev",
    PUBLIC_BASE_URL: "https://cc.example.com",
    GITHUB_OAUTH_CLIENT_ID: "Iv1.exampleclientid",
    GITHUB_OAUTH_CLIENT_SECRET: "fake-oauth-client-secret-value-1234",
  };

  it("defaults to null when unset or blank so app starts with db: disabled", () => {
    expect(loadConfig(validEnv).providerSecretKek).toEqual({ dir: null, currentVersion: null });
    expect(
      loadConfig({ ...validEnv, PROVIDER_SECRET_KEK_DIR: "  ", PROVIDER_SECRET_KEK_CURRENT: " " }).providerSecretKek,
    ).toEqual({ dir: null, currentVersion: null });
  });

  it("accepts an absolute directory and positive integer version", () => {
    expect(
      loadConfig({
        ...validEnv,
        PROVIDER_SECRET_KEK_DIR: "/run/secrets",
        PROVIDER_SECRET_KEK_CURRENT: "2",
      }).providerSecretKek,
    ).toEqual({ dir: "/run/secrets", currentVersion: 2 });
  });

  it("rejects relative directories or invalid KEK version numbers without echoing values", () => {
    expect(() =>
      loadConfig({ ...validEnv, PROVIDER_SECRET_KEK_DIR: "relative/secrets" }),
    ).toThrow(/PROVIDER_SECRET_KEK_DIR/);
    for (const badVer of ["0", "-1", "abc", "1.5"]) {
      expect(() =>
        loadConfig({ ...validEnv, PROVIDER_SECRET_KEK_CURRENT: badVer }),
      ).toThrow(/PROVIDER_SECRET_KEK_CURRENT/);
    }
  });
});
