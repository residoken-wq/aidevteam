import { LIVE_STATUSES, type AgentMonitorResponse, type Worker } from "@aidevteam/contracts";
import { describe, expect, it } from "vitest";
import {
  buildWorkerLiveStatusMap,
  getWorkerStatusBadge,
  isWorkerOnlineStatus,
  resolveWorkerLiveStatus,
} from "./worker-status";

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

describe("worker live status helpers (UXR-10)", () => {
  it("treats running, idle, and queued as online statuses", () => {
    expect(isWorkerOnlineStatus("running")).toBe(true);
    expect(isWorkerOnlineStatus("idle")).toBe(true);
    expect(isWorkerOnlineStatus("queued")).toBe(true);
    expect(isWorkerOnlineStatus("offline")).toBe(false);
    expect(isWorkerOnlineStatus("disabled")).toBe(false);
    expect(isWorkerOnlineStatus("unknown")).toBe(false);
    expect(isWorkerOnlineStatus(null)).toBe(false);
    expect(isWorkerOnlineStatus(undefined)).toBe(false);
  });

  it("builds map from monitor response and resolves fallback statuses", () => {
    const monitor: Pick<AgentMonitorResponse, "workers"> = {
      workers: [
        {
          slug: "w-online",
          name: "Online",
          status: "idle",
          disabled: false,
          running_confirmed: 0,
          running_unconfirmed: 0,
          queued: 0,
          oldest_queued_at: null,
          last_run_finished_at: null,
        },
        {
          slug: "w-offline",
          name: "Offline",
          status: "offline",
          disabled: false,
          running_confirmed: 0,
          running_unconfirmed: 0,
          queued: 0,
          oldest_queued_at: null,
          last_run_finished_at: null,
        },
      ],
    };

    const map = buildWorkerLiveStatusMap(monitor);
    const wOnline: Pick<Worker, "slug" | "enabled" | "archivedAt"> = {
      slug: "w-online",
      enabled: true,
      archivedAt: null,
    };
    const wMissingEnabled: Pick<Worker, "slug" | "enabled" | "archivedAt"> = {
      slug: "w-missing",
      enabled: true,
      archivedAt: null,
    };
    const wMissingDisabled: Pick<Worker, "slug" | "enabled" | "archivedAt"> = {
      slug: "w-disabled",
      enabled: false,
      archivedAt: null,
    };
    const wMissingArchived: Pick<Worker, "slug" | "enabled" | "archivedAt"> = {
      slug: "w-archived",
      enabled: true,
      archivedAt: "2026-12-01T00:00:00Z",
    };

    expect(resolveWorkerLiveStatus(wOnline, map)).toBe("idle");
    expect(resolveWorkerLiveStatus(wMissingEnabled, map)).toBe("unknown");
    expect(resolveWorkerLiveStatus(wMissingDisabled, map)).toBe("disabled");
    expect(resolveWorkerLiveStatus(wMissingArchived, map)).toBe("disabled");
    expect(buildWorkerLiveStatusMap(null).size).toBe(0);
  });
});
