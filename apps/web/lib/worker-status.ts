import type { AgentMonitorResponse, LiveStatus, Worker } from "@aidevteam/contracts";

export interface WorkerStatusBadge {
  label: string;
  badgeClass: string;
}

const WORKER_STATUS_MAP: Record<LiveStatus, WorkerStatusBadge> = {
  running: {
    label: "Đang chạy",
    badgeClass: "badge badge-success",
  },
  idle: {
    label: "Online – rảnh",
    badgeClass: "badge badge-success",
  },
  queued: {
    label: "Có việc chờ",
    badgeClass: "badge badge-info",
  },
  offline: {
    label: "Offline",
    badgeClass: "badge badge-danger",
  },
  disabled: {
    label: "Đã tắt",
    badgeClass: "badge badge-neutral",
  },
  unknown: {
    label: "Chưa rõ",
    badgeClass: "badge badge-warning",
  },
};

export function getWorkerStatusBadge(status: LiveStatus | null | undefined): WorkerStatusBadge {
  if (!status || !(status in WORKER_STATUS_MAP)) {
    return WORKER_STATUS_MAP.unknown;
  }
  return WORKER_STATUS_MAP[status];
}

export function isWorkerOnlineStatus(status: LiveStatus | null | undefined): boolean {
  return status === "running" || status === "idle" || status === "queued";
}

export function buildWorkerLiveStatusMap(
  monitor: Pick<AgentMonitorResponse, "workers"> | null | undefined,
): Map<string, LiveStatus> {
  return new Map<string, LiveStatus>(
    (monitor?.workers ?? []).map((w) => [w.slug, w.status]),
  );
}

export function resolveWorkerLiveStatus(
  worker: Pick<Worker, "slug" | "enabled" | "archivedAt">,
  liveStatusBySlug: ReadonlyMap<string, LiveStatus>,
): LiveStatus {
  return (
    liveStatusBySlug.get(worker.slug) ??
    (worker.archivedAt || !worker.enabled ? "disabled" : "unknown")
  );
}
