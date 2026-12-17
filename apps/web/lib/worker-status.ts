import type { LiveStatus } from "@aidevteam/contracts";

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
