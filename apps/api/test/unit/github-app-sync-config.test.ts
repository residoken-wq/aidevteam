import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  isGithubAppSyncConfigured,
  selectGithubAppSyncConfig,
} from "../../src/github/installation-repo-sync.service";
import { testConfig } from "../helpers";

describe("selectGithubAppSyncConfig & isGithubAppSyncConfigured (UXR-19)", () => {
  it("returns false when appId, installationId, and privateKeyFile are all missing", () => {
    const cfg = testConfig();
    expect(selectGithubAppSyncConfig(cfg)).toEqual({
      appId: null,
      installationId: null,
      privateKeyFile: null,
    });
    expect(isGithubAppSyncConfigured(cfg)).toBe(false);
  });

  it("returns false when appId or installationId is missing", () => {
    const noAppId = testConfig({
      githubIssues: { enabled: false, appId: null, installationId: 123, privateKeyFile: "/tmp/key.pem" },
    });
    expect(isGithubAppSyncConfigured(noAppId)).toBe(false);

    const noInstallId = testConfig({
      githubIssues: { enabled: false, appId: 123, installationId: null, privateKeyFile: "/tmp/key.pem" },
    });
    expect(isGithubAppSyncConfigured(noInstallId)).toBe(false);
  });

  it("returns false when privateKeyFile and preloadedPem are both missing or blank", () => {
    const noKey = testConfig({
      githubIssues: { enabled: false, appId: 100, installationId: 200, privateKeyFile: null },
    });
    expect(isGithubAppSyncConfigured(noKey)).toBe(false);
    expect(isGithubAppSyncConfigured(noKey, "   ")).toBe(false);

    const blankKeyPath = testConfig({
      githubIssues: { enabled: false, appId: 100, installationId: 200, privateKeyFile: "   " },
    });
    expect(isGithubAppSyncConfigured(blankKeyPath)).toBe(false);
  });

  it("returns true when appId, installationId, and privateKeyFile are configured without reading the file", () => {
    const readSpy = vi.spyOn(fs, "readFileSync");
    try {
      const cfg = testConfig({
        githubIssues: {
          enabled: false,
          appId: 100,
          installationId: 200,
          privateKeyFile: "/nonexistent/path/to/private-key.pem",
        },
      });
      expect(isGithubAppSyncConfigured(cfg)).toBe(true);
      expect(readSpy).not.toHaveBeenCalled();
    } finally {
      readSpy.mockRestore();
    }
  });

  it("returns true when preloadedPem is provided without privateKeyFile", () => {
    const cfg = testConfig({
      githubIssues: { enabled: false, appId: 100, installationId: 200, privateKeyFile: null },
    });
    expect(isGithubAppSyncConfigured(cfg, "-----BEGIN RSA PRIVATE KEY-----\nfake")).toBe(true);
  });

  it("uses the same fallback chain as resolveClient across github config blocks", () => {
    const cfg = testConfig({
      githubWebhook: { enabled: false, secret: null, appId: 777 },
      releaseApprovalVerify: {
        enabled: false,
        appId: null,
        installationId: 888,
        privateKeyFile: "/tmp/fallback.pem",
        approverGithubIds: [],
      },
    });
    expect(selectGithubAppSyncConfig(cfg)).toEqual({
      appId: 777,
      installationId: 888,
      privateKeyFile: "/tmp/fallback.pem",
    });
    expect(isGithubAppSyncConfigured(cfg)).toBe(true);
  });
});
