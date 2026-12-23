"use client";

import type { Epic, Sprint, Task, TaskActivityResponse, TaskDependencies, TaskStatus } from "@aidevteam/contracts";
import Link from "next/link";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { formatDateTime } from "../../../../lib/datetime";

const STATUS_LABELS: Record<TaskStatus, string> = {
  BACKLOG: "Backlog",
  TODO: "Cần làm",
  IN_PROGRESS: "Đang làm",
  IN_REVIEW: "Đang review",
  DONE: "Hoàn thành",
  CANCELLED: "Đã hủy",
};

const PRIORITY_LABELS: Record<Task["priority"], string> = {
  low: "Thấp",
  medium: "Trung bình",
  high: "Cao",
};

const ACTION_LABELS: Record<string, string> = {
  "task.created": "Tạo task",
  "task.updated": "Cập nhật task",
  "task.transitioned": "Chuyển trạng thái",
  "task.dependency_added": "Thêm phụ thuộc",
  "task.dependency_removed": "Gỡ phụ thuộc",
  "task.commented": "Bình luận",
};

function formatAction(action: string | undefined): string {
  if (!action) return "Hoạt động";
  return ACTION_LABELS[action] ?? action;
}

function formatDetails(details: Record<string, unknown> | undefined): string {
  if (!details || Object.keys(details).length === 0) return "";
  const parts: string[] = [];
  if (details.from && details.to) parts.push(`${details.from} → ${details.to}`);
  else if (details.to) parts.push(`sang ${details.to}`);
  if (details.fields) parts.push(`trường: ${details.fields}`);
  if (details.reason) parts.push(`lý do: ${details.reason}`);
  if (details.dependsOn) parts.push(`phụ thuộc #${details.dependsOn}`);
  if (details.number && !details.dependsOn) parts.push(`#${details.number}`);
  if (details.length) parts.push(`độ dài: ${details.length}`);
  if (parts.length === 0) {
    return Object.entries(details)
      .map(([k, v]) => `${k}: ${String(v)}`)
      .join(", ");
  }
  return parts.join("; ");
}

export interface TaskDrawerProps {
  open: boolean;
  task: Task | null;
  projectSlug: string;
  deps?: TaskDependencies;
  epics?: Epic[];
  sprints?: Sprint[];
  timezone?: string | null;
  onClose: () => void;
}

/**
 * Task detail drawer (P3-04 AC-2).
 * Rendered as an accessible modal dialog on the right side.
 * Esc closes and returns focus to the opener button.
 * All user text is rendered as plain text (no raw HTML injection).
 */
export function TaskDrawer({
  open,
  task,
  projectSlug,
  deps,
  epics = [],
  sprints = [],
  timezone,
  onClose,
}: TaskDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const [activityData, setActivityData] = useState<TaskActivityResponse | null>(null);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState<string | null>(null);

  // Manage native dialog open/close and focus
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && task) {
      if (!dialog.open) {
        dialog.showModal();
      }
      closeBtnRef.current?.focus();
    } else {
      if (dialog.open) {
        dialog.close();
      }
    }
  }, [open, task]);

  // Fetch 5 latest activities when opened
  useEffect(() => {
    if (!open || !task) {
      setActivityData(null);
      setActivityError(null);
      return;
    }

    let active = true;
    setActivityLoading(true);
    setActivityError(null);

    fetch(`/api/projects/${encodeURIComponent(projectSlug)}/tasks/${task.number}/activity?limit=5`)
      .then(async (res) => {
        if (!res.ok) throw new Error("Không thể tải lịch sử hoạt động");
        const data = (await res.json()) as TaskActivityResponse;
        if (active) {
          setActivityData(data);
          setActivityLoading(false);
        }
      })
      .catch((err: Error) => {
        if (active) {
          setActivityError(err.message);
          setActivityLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [open, task?.number, projectSlug]);

  function handleKeyDown(e: KeyboardEvent<HTMLDialogElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  }

  if (!open || !task) return null;

  const epic = epics.find((e) => e.slug === task.epicSlug);
  const sprint = sprints.find((s) => s.number === task.sprintNumber);
  const isBlocked = (deps?.blockedBy?.length ?? 0) > 0;
  const activities = (activityData?.items ?? []).slice(0, 5);

  return (
    <dialog
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="drawer-task-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={handleKeyDown}
      data-testid="task-drawer"
      className="task-drawer"
    >
      <div className="task-drawer-header">
        <h2 id="drawer-task-title" data-testid="drawer-task-title" className="task-drawer-title">
          #{task.number} {task.title}
        </h2>
        <button
          ref={closeBtnRef}
          type="button"
          onClick={onClose}
          aria-label="Đóng ngăn chi tiết"
          data-testid="drawer-close-btn"
          className="btn-secondary task-drawer-close"
        >
          Đóng (Esc)
        </button>
      </div>

      <div className="stack-sm">
        <div data-testid="drawer-task-status" className="cluster-sm">
          <strong>Trạng thái:</strong> {STATUS_LABELS[task.status]}
          {isBlocked ? (
            <span data-testid="drawer-blocked-badge" className="badge badge-danger">
              Bị chặn
            </span>
          ) : null}
        </div>

        <div data-testid="drawer-task-priority">
          <strong>Ưu tiên:</strong> {PRIORITY_LABELS[task.priority]}
        </div>

        <div data-testid="drawer-task-agent">
          <strong>Agent:</strong> {task.agentSlug ? task.agentSlug : "Chưa gán"}
        </div>

        <div data-testid="drawer-task-epic-sprint">
          <strong>Epic / Sprint:</strong>{" "}
          {epic ? `Epic: ${epic.title}` : task.epicSlug ? `Epic: ${task.epicSlug}` : "(không có epic)"}
          {" · "}
          {sprint
            ? `Sprint #${sprint.number} — ${sprint.name}`
            : task.sprintNumber !== null && task.sprintNumber !== undefined
              ? `Sprint #${task.sprintNumber}`
              : "(không có sprint)"}
        </div>

        <div data-testid="drawer-task-capabilities">
          <strong>Yêu cầu năng lực:</strong>{" "}
          {task.requiredCapabilities && task.requiredCapabilities.length > 0
            ? task.requiredCapabilities.join(", ")
            : "(không có)"}
        </div>

        <div>
          <strong>Mô tả:</strong>
          <p data-testid="drawer-task-description" className="code-block mt-1">
            {task.description ? task.description : "(không có mô tả)"}
          </p>
        </div>

        {task.cancelReason ? (
          <div data-testid="drawer-task-cancel-reason">
            <strong>Lý do hủy:</strong> {task.cancelReason}
          </div>
        ) : null}

        <div data-testid="drawer-task-deps">
          <strong>Phụ thuộc (đang chặn):</strong>
          {isBlocked ? (
            <ul data-testid="drawer-blocked-by-list" className="list-compact alert-error">
              {deps?.blockedBy.map((b) => (
                <li key={b.number}>
                  #{b.number} {b.title} ({STATUS_LABELS[b.status]})
                </li>
              ))}
            </ul>
          ) : (
            <span> (không có task nào đang chặn)</span>
          )}

          {deps?.dependsOn && deps.dependsOn.length > 0 ? (
            <div className="mt-1">
              <small>
                <strong>Tất cả phụ thuộc ({deps.dependsOn.length}):</strong>
              </small>
              <ul className="list-compact">
                {deps.dependsOn.map((d) => (
                  <li key={d.number}>
                    #{d.number} {d.title} ({STATUS_LABELS[d.status]})
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>

        <section aria-label="Hoạt động gần nhất" data-testid="drawer-task-activity" className="mt-2">
          <h3>5 hoạt động gần nhất</h3>
          {activityLoading ? (
            <p className="text-sm muted">Đang tải hoạt động...</p>
          ) : activityError ? (
            <p role="alert" className="alert-error text-sm">
              {activityError}
            </p>
          ) : activities.length === 0 ? (
            <p className="text-sm muted">(Chưa có hoạt động)</p>
          ) : (
            <ul className="list-plain">
              {activities.map((item, idx) => {
                const author = item.actorLogin
                  ? `@${item.actorLogin}`
                  : item.actorGithubUserId
                    ? `#${item.actorGithubUserId}`
                    : "Hệ thống";
                const dateStr = formatDateTime(item.at, timezone);
                return (
                  <li
                    key={`${item.kind}-${item.at}-${idx}`}
                    data-testid={`drawer-activity-item-${idx}`}
                    className={item.kind === "comment" ? "activity-item activity-item-comment text-sm" : "activity-item text-sm"}
                  >
                    <div className="muted mb-2">
                      <strong>{author}</strong>{" "}
                      {item.kind === "comment" ? "đã bình luận" : formatAction(item.action)}{" "}
                      vào <time dateTime={item.at}>{dateStr}</time>
                    </div>
                    {item.kind === "comment" ? (
                      <p className="pre-wrap">{item.body}</p>
                    ) : item.details && Object.keys(item.details).length > 0 ? (
                      <div>{formatDetails(item.details)}</div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <nav
          aria-label="Liên kết nhanh của task"
          data-testid="drawer-task-links"
          className="task-drawer-links"
        >
          <Link
            href={`/projects/${encodeURIComponent(projectSlug)}/tasks/${task.number}`}
            className="btn btn-primary btn-sm"
            data-testid="drawer-open-task-link"
          >
            Mở trang task
          </Link>
          <Link href={`/projects/${encodeURIComponent(projectSlug)}/tasks/${task.number}/contract`}>
            Hợp đồng task
          </Link>
          <Link href={`/projects/${encodeURIComponent(projectSlug)}/tasks/${task.number}/runs`}>
            Lịch sử chạy
          </Link>
        </nav>
      </div>
    </dialog>
  );
}
