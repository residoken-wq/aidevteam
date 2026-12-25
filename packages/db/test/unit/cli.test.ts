import { describe, expect, it } from "vitest";
import { CliUsageError, formatKekVersionCounts, parseProviderSecretRewrapArgs } from "../../src/admin";
import { parseArgs } from "../../src/cli";
import { assertSeedAllowed } from "../../src/seed";

describe("migration CLI arguments", () => {
  it("accepts status and up", () => {
    expect(parseArgs(["status"])).toEqual({ cmd: "status" });
    expect(parseArgs(["up"])).toEqual({ cmd: "up" });
  });

  it("requires explicit confirmation for down", () => {
    expect(() => parseArgs(["down", "1"])).toThrow(/--yes-destroy-data/);
    expect(parseArgs(["down", "1", "--yes-destroy-data"])).toEqual({ cmd: "down", steps: 1 });
  });

  it.each([["down", "0", "--yes-destroy-data"], ["down", "-1", "--yes-destroy-data"], ["down", "x", "--yes-destroy-data"], ["drop"], []])(
    "rejects %j",
    (...argv) => {
      expect(() => parseArgs(argv)).toThrow();
    },
  );
});

describe("seed guard", () => {
  it("refuses to seed fake data in production", () => {
    expect(() => assertSeedAllowed({ NODE_ENV: "production" })).toThrow(/refusing/);
    expect(() => assertSeedAllowed({ NODE_ENV: "test" })).not.toThrow();
  });
});

describe("provider secret rewrap CLI arguments (SEC-4)", () => {
  it("parses valid --to-kek, actor, --batch, and --dry-run flags", () => {
    expect(parseProviderSecretRewrapArgs(["--to-kek", "2", "900000001"])).toEqual({
      toKekVersion: 2,
      actorGithubUserId: 900000001,
      batchSize: 100,
      dryRun: false,
    });
    expect(parseProviderSecretRewrapArgs(["--to-kek=3", "900000002", "--batch", "25", "--dry-run"])).toEqual({
      toKekVersion: 3,
      actorGithubUserId: 900000002,
      batchSize: 25,
      dryRun: true,
    });
    expect(parseProviderSecretRewrapArgs(["--dry-run", "--batch=50", "--to-kek", "4", "900000003"])).toEqual({
      toKekVersion: 4,
      actorGithubUserId: 900000003,
      batchSize: 50,
      dryRun: true,
    });
  });

  it("rejects missing, duplicate, or invalid arguments", () => {
    for (const bad of [
      [],
      ["900000001"],
      ["--to-kek", "0", "900000001"],
      ["--to-kek", "abc", "900000001"],
      ["--to-kek", "2", "900000001", "--batch", "0"],
      ["--to-kek", "2", "900000001", "--batch", "10001"],
      ["--to-kek", "2", "--to-kek", "3", "900000001"],
      ["--to-kek", "2", "900000001", "--unknown"],
      ["--to-kek", "2", "900000001", "extra"],
    ]) {
      expect(() => parseProviderSecretRewrapArgs(bad)).toThrow(CliUsageError);
    }
    expect(() => parseProviderSecretRewrapArgs(["--to-kek", "2", "not-a-number"])).toThrow(/github/i);
  });

  it("formats version counts deterministically", () => {
    expect(formatKekVersionCounts({})).toBe("none");
    expect(formatKekVersionCounts({ 2: 3, 1: 1 })).toBe("v1:1,v2:3");
  });
});
