import { describe, expect, it } from "vitest";
import { CliUsageError } from "../../src/admin";
import {
  DEFAULT_WORKER_INSTANCE_RETENTION_DAYS,
  MAX_WORKER_INSTANCE_RETENTION_DAYS,
  MIN_WORKER_INSTANCE_RETENTION_DAYS,
  parseWorkerInstanceRetentionArgs,
  validateWorkerInstanceRetentionDays,
} from "../../src/worker-instance-retention";

describe("worker_instances retention CLI arguments (OPS-21)", () => {
  it("defaults to 30 days and allows --days >= 7", () => {
    expect(DEFAULT_WORKER_INSTANCE_RETENTION_DAYS).toBe(30);
    expect(MIN_WORKER_INSTANCE_RETENTION_DAYS).toBe(7);
    expect(validateWorkerInstanceRetentionDays(7)).toBe(7);
    expect(validateWorkerInstanceRetentionDays(30)).toBe(30);
    expect(validateWorkerInstanceRetentionDays(MAX_WORKER_INSTANCE_RETENTION_DAYS)).toBe(
      MAX_WORKER_INSTANCE_RETENTION_DAYS,
    );

    expect(parseWorkerInstanceRetentionArgs(["run", "--dry-run"])).toEqual({ dryRun: true, days: 30 });
    expect(parseWorkerInstanceRetentionArgs(["run", "--yes-delete-data"])).toEqual({ dryRun: false, days: 30 });
    expect(parseWorkerInstanceRetentionArgs(["run", "--dry-run", "--days", "7"])).toEqual({
      dryRun: true,
      days: 7,
    });
    expect(parseWorkerInstanceRetentionArgs(["run", "--yes-delete-data", "--days", "90"])).toEqual({
      dryRun: false,
      days: 90,
    });
  });

  it("rejects out-of-range days and missing or conflicting safety flags", () => {
    for (const bad of [0, 6, -7, 3651, 30.5, Number.NaN]) {
      expect(() => validateWorkerInstanceRetentionDays(bad)).toThrow(/between 7 and 3650/);
    }
    for (const bad of [
      [],
      ["run"],
      ["run", "--dry-run", "--yes-delete-data"],
      ["run", "--dry-run", "--days"],
      ["run", "--dry-run", "--days", "6"],
      ["run", "--dry-run", "--days", "-30"],
      ["run", "--dry-run", "--days", "abc"],
      ["purge", "--dry-run"],
      ["run", "--dry-run", "--force"],
    ]) {
      expect(() => parseWorkerInstanceRetentionArgs(bad)).toThrow(CliUsageError);
    }
  });
});
