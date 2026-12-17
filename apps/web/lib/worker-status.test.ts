import { LIVE_STATUSES } from "@aidevteam/contracts";
import { describe, expect, it } from "vitest";
import { getWorkerStatusBadge } from "./worker-status";

describe("getWorkerStatusBadge (UXR-5)", () => {
  it("maps every LiveStatus to expected Vietnamese label and badge class", () => {
    expect(getWorkerStatusBadge("running")).toEqual({
      label: "Đang chạy",
      badgeClass: "badge badge-success",
    });
    expect(getWorkerStatusBadge("idle")).toEqual({
      label: "Online – rảnh",
      badgeClass: "badge badge-success",
    });
    expect(getWorkerStatusBadge("queued")).toEqual({
      label: "Có việc chờ",
      badgeClass: "badge badge-info",
    });
    expect(getWorkerStatusBadge("offline")).toEqual({
      label: "Offline",
      badgeClass: "badge badge-danger",
    });
    expect(getWorkerStatusBadge("disabled")).toEqual({
      label: "Đã tắt",
      badgeClass: "badge badge-neutral",
    });
    expect(getWorkerStatusBadge("unknown")).toEqual({
      label: "Chưa rõ",
      badgeClass: "badge badge-warning",
    });
  });

  it("covers all LIVE_STATUSES without falling back", () => {
    for (const status of LIVE_STATUSES) {
      const badge = getWorkerStatusBadge(status);
      expect(badge.label.length).toBeGreaterThan(0);
      expect(badge.badgeClass).toContain("badge");
    }
  });

  it("falls back to unknown for null or undefined", () => {
    expect(getWorkerStatusBadge(null)).toEqual({
      label: "Chưa rõ",
      badgeClass: "badge badge-warning",
    });
    expect(getWorkerStatusBadge(undefined)).toEqual({
      label: "Chưa rõ",
      badgeClass: "badge badge-warning",
    });
  });
});
