import { describe, expect, it } from "vitest";
import { defaultWorkerLabel, loadWorkerConfig } from "../../src/worker-config";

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
