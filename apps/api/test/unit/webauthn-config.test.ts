import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config";

const baseEnv = {
  DATABASE_URL: "postgres://app@localhost:5432/aidevteam_dev",
  PUBLIC_BASE_URL: "https://cc.example.com",
  GITHUB_OAUTH_CLIENT_ID: "Iv1.testclientid",
  GITHUB_OAUTH_CLIENT_SECRET: "fake-client-secret-for-tests-only",
};

describe("WebAuthn config (SEC-2)", () => {
  it("keeps app bootable and sets webauthn.enabled=false when RP vars are missing", () => {
    const cfg = loadConfig(baseEnv);
    expect(cfg.webauthn).toEqual({
      enabled: false,
      rpId: null,
      rpName: null,
      origins: [],
    });

    const partial = loadConfig({
      ...baseEnv,
      WEBAUTHN_RP_ID: "cc.example.com",
      WEBAUTHN_RP_NAME: "Control Center",
    });
    expect(partial.webauthn?.enabled).toBe(false);
  });

  it("enables webauthn when RP ID, RP name and https origin(s) are valid", () => {
    const cfg = loadConfig({
      ...baseEnv,
      NODE_ENV: "production",
      WEBAUTHN_RP_ID: "example.com",
      WEBAUTHN_RP_NAME: "AI Dev Team",
      WEBAUTHN_ORIGIN: "https://cc.example.com, https://admin.example.com",
    });
    expect(cfg.webauthn).toEqual({
      enabled: true,
      rpId: "example.com",
      rpName: "AI Dev Team",
      origins: ["https://cc.example.com", "https://admin.example.com"],
    });
  });

  it("allows http://localhost outside production and rejects it in production", () => {
    const devCfg = loadConfig({
      ...baseEnv,
      NODE_ENV: "development",
      WEBAUTHN_RP_ID: "localhost",
      WEBAUTHN_RP_NAME: "AI Dev Team Local",
      WEBAUTHN_ORIGIN: "http://localhost:3000",
    });
    expect(devCfg.webauthn?.enabled).toBe(true);

    expect(() =>
      loadConfig({
        ...baseEnv,
        NODE_ENV: "production",
        WEBAUTHN_RP_ID: "localhost",
        WEBAUTHN_RP_NAME: "AI Dev Team Prod",
        WEBAUTHN_ORIGIN: "http://localhost:3000",
      }),
    ).toThrow(/WEBAUTHN_ORIGIN/);
  });

  it("rejects non-https non-localhost origins, paths, and mismatched RP IDs", () => {
    expect(() =>
      loadConfig({
        ...baseEnv,
        NODE_ENV: "development",
        WEBAUTHN_RP_ID: "cc.example.com",
        WEBAUTHN_RP_NAME: "AI Dev Team",
        WEBAUTHN_ORIGIN: "http://cc.example.com",
      }),
    ).toThrow(/WEBAUTHN_ORIGIN/);

    expect(() =>
      loadConfig({
        ...baseEnv,
        WEBAUTHN_RP_ID: "cc.example.com",
        WEBAUTHN_RP_NAME: "AI Dev Team",
        WEBAUTHN_ORIGIN: "https://cc.example.com/subpath",
      }),
    ).toThrow(/WEBAUTHN_ORIGIN/);

    expect(() =>
      loadConfig({
        ...baseEnv,
        WEBAUTHN_RP_ID: "other.example.net",
        WEBAUTHN_RP_NAME: "AI Dev Team",
        WEBAUTHN_ORIGIN: "https://cc.example.com",
      }),
    ).toThrow(/WEBAUTHN_ORIGIN/);

    expect(() =>
      loadConfig({
        ...baseEnv,
        WEBAUTHN_RP_ID: "https://cc.example.com",
        WEBAUTHN_RP_NAME: "AI Dev Team",
        WEBAUTHN_ORIGIN: "https://cc.example.com",
      }),
    ).toThrow(/WEBAUTHN_RP_ID/);
  });
});
