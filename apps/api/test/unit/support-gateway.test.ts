import { describe, expect, it } from "vitest";
import {
  DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP,
  DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY,
  DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV,
  DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_IP,
  DEFAULT_SUPPORT_RATE_LIMIT_WINDOW_SECONDS,
  loadConfig,
} from "../../src/config";
import { resolveSupportSecret } from "../../src/support/secret-resolver";

const validEnv = {
  DATABASE_URL: "postgres://app@localhost:5432/aidevteam_dev",
  PUBLIC_BASE_URL: "https://cc.example.com",
  GITHUB_OAUTH_CLIENT_ID: "Iv1.testclientid",
  GITHUB_OAUTH_CLIENT_SECRET: "fake-client-secret-for-tests-only",
};

describe("support secret-resolver (P8-02A)", () => {
  it("resolves env:AIDEV_SECRET_SUPPORT_* and file:/run/secrets/support-* without caching", () => {
    const env: NodeJS.ProcessEnv = { AIDEV_SECRET_SUPPORT_DEMO_ERP: "fake-hmac-secret-v1" };
    expect(resolveSupportSecret("env:AIDEV_SECRET_SUPPORT_DEMO_ERP", { env })).toBe("fake-hmac-secret-v1");

    // Mutating env reflects immediately (no cross-request cache)
    env.AIDEV_SECRET_SUPPORT_DEMO_ERP = "fake-hmac-secret-v2";
    expect(resolveSupportSecret("env:AIDEV_SECRET_SUPPORT_DEMO_ERP", { env })).toBe("fake-hmac-secret-v2");

    delete env.AIDEV_SECRET_SUPPORT_DEMO_ERP;
    expect(resolveSupportSecret("env:AIDEV_SECRET_SUPPORT_DEMO_ERP", { env })).toBeNull();

    // File ref trims trailing newline
    const fileVal = resolveSupportSecret("file:/run/secrets/support-demo-erp", {
      readFile: (p) => {
        expect(p).toBe("/run/secrets/support-demo-erp");
        return "fake-file-secret-value\n";
      },
    });
    expect(fileVal).toBe("fake-file-secret-value");
  });

  it("fails closed for refs outside support allowlist, missing files, or empty values", () => {
    const env: NodeJS.ProcessEnv = {
      DATABASE_URL: "postgres://secret",
      AIDEV_SECRET_OTHER: "should-not-read",
      AIDEV_SECRET_SUPPORT_EMPTY: "",
    };

    expect(resolveSupportSecret("env:DATABASE_URL", { env })).toBeNull();
    expect(resolveSupportSecret("env:AIDEV_SECRET_OTHER", { env })).toBeNull();
    expect(resolveSupportSecret("env:AIDEV_SECRET_SUPPORT_EMPTY", { env })).toBeNull();
    expect(resolveSupportSecret("env:AIDEV_SECRET_SUPPORT_MISSING", { env })).toBeNull();

    expect(
      resolveSupportSecret("file:/run/secrets/github-app.pem", {
        readFile: () => "should-not-read",
      }),
    ).toBeNull();
    expect(
      resolveSupportSecret("file:/run/secrets/support-../escape", {
        readFile: () => "should-not-read",
      }),
    ).toBeNull();
    expect(
      resolveSupportSecret("file:/run/secrets/support-missing", {
        readFile: () => {
          throw new Error("ENOENT");
        },
      }),
    ).toBeNull();
    expect(
      resolveSupportSecret("file:/run/secrets/support-empty", {
        readFile: () => "\n",
      }),
    ).toBeNull();
    expect(resolveSupportSecret("raw-plaintext-secret", { env })).toBeNull();
  });
});

describe("Support Gateway config (P8-02A)", () => {
  it("defaults SUPPORT_GATEWAY_ENABLED to false and uses proposed rate limit defaults", () => {
    const c = loadConfig(validEnv);
    expect(c.supportGateway).toEqual({
      enabled: false,
      rateLimit: {
        windowSeconds: DEFAULT_SUPPORT_RATE_LIMIT_WINDOW_SECONDS,
        handshakePerIp: DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP,
        handshakePerKey: DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY,
        messagePerIp: DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_IP,
        messagePerConversation: DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV,
      },
    });
  });

  it("parses SUPPORT_GATEWAY_ENABLED=true and custom rate limits", () => {
    const c = loadConfig({
      ...validEnv,
      SUPPORT_GATEWAY_ENABLED: "true",
      SUPPORT_RETENTION_ENABLED: "true",
      SUPPORT_RATE_LIMIT_WINDOW_SECONDS: "120",
      SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP: "15",
      SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY: "150",
      SUPPORT_RATE_LIMIT_MESSAGE_PER_IP: "40",
      SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV: "10",
    });
    expect(c.supportGateway).toEqual({
      enabled: true,
      rateLimit: {
        windowSeconds: 120,
        handshakePerIp: 15,
        handshakePerKey: 150,
        messagePerIp: 40,
        messagePerConversation: 10,
      },
    });
  });

  it("refuses SUPPORT_GATEWAY_ENABLED=true unless SUPPORT_RETENTION_ENABLED=true (D-2026-12-12-03)", () => {
    expect(() => loadConfig({ ...validEnv, SUPPORT_GATEWAY_ENABLED: "true" })).toThrow(/SUPPORT_RETENTION_ENABLED/);
    expect(() =>
      loadConfig({ ...validEnv, SUPPORT_GATEWAY_ENABLED: "true", SUPPORT_RETENTION_ENABLED: "false" }),
    ).toThrow(/SUPPORT_RETENTION_ENABLED/);
    expect(loadConfig({ ...validEnv, SUPPORT_RETENTION_ENABLED: "true" }).supportGateway?.enabled).toBe(false);
  });

  it("rejects invalid rate limit values without echoing them", () => {
    expect(() =>
      loadConfig({ ...validEnv, SUPPORT_RATE_LIMIT_WINDOW_SECONDS: "5" }),
    ).toThrow(/SUPPORT_RATE_LIMIT_WINDOW_SECONDS/);
    expect(() =>
      loadConfig({ ...validEnv, SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP: "0" }),
    ).toThrow(/SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP/);
    try {
      loadConfig({ ...validEnv, SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV: "bad_limit_val" });
      expect.unreachable();
    } catch (err) {
      expect(String(err)).toContain("SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV");
      expect(String(err)).not.toContain("bad_limit_val");
    }
  });
});
