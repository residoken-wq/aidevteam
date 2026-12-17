import { RUN_STATUSES } from "@aidevteam/contracts";
import { describe, expect, it } from "vitest";
import { getRunErrorMeta, getRunStatusMeta, runStatusBadgeClass } from "./run-status";

describe("run-status", () => {
  it("maps every RunStatus enum value to Vietnamese label, valid tone, and hint", () => {
    const validTones = new Set(["info", "success", "warning", "danger", "neutral"]);
    for (const status of RUN_STATUSES) {
      const meta = getRunStatusMeta(status);
      expect(meta.code).toBe(status);
      expect(meta.label.trim().length).toBeGreaterThan(0);
      expect(meta.label).not.toBe(status);
      expect(validTones.has(meta.tone)).toBe(true);
      expect(meta.hint.trim().length).toBeGreaterThan(0);
      expect(runStatusBadgeClass(meta.tone)).toBe(`badge badge-${meta.tone}`);
    }
  });

  it("falls back safely for unknown status values", () => {
    const meta = getRunStatusMeta("UNKNOWN_STATUS");
    expect(meta.code).toBe("UNKNOWN_STATUS");
    expect(meta.label).toBe("UNKNOWN_STATUS");
    expect(meta.tone).toBe("neutral");
  });

  it("maps known error codes to Vietnamese explanation and fix suggestion", () => {
    const noFiles = getRunErrorMeta("no_matching_files");
    expect(noFiles.isKnown).toBe(true);
    expect(noFiles.code).toBe("no_matching_files");
    expect(noFiles.suggestion).toContain("File được phép sửa");

    const timeout = getRunErrorMeta("timeout");
    expect(timeout.isKnown).toBe(true);
    expect(timeout.message).toContain("thời gian");
  });

  it("returns raw error code for unknown error codes", () => {
    const unknown = getRunErrorMeta("custom_unmapped_error");
    expect(unknown.isKnown).toBe(false);
    expect(unknown.code).toBe("custom_unmapped_error");
    expect(unknown.message).toBe("custom_unmapped_error");
  });
});
