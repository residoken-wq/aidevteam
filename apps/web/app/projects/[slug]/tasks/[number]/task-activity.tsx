"use client";

import type { TaskActivityResponse } from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { sendJson } from "../../../../../lib/api-errors";
import { formatDateTime } from "../../../../../lib/datetime";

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

export function TaskActivityView({
  projectSlug,
  taskNumber,
  initialActivity,
  canWrite,
  timezone,
}: {
  projectSlug: string;
  taskNumber: number;
  initialActivity: TaskActivityResponse;
  canWrite: boolean;
  timezone?: string | null;
}) {
  const router = useRouter();
  const errorId = useId();
  const [activity, setActivity] = useState<TaskActivityResponse>(initialActivity);
  const [commentBody, setCommentBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function reloadActivity() {
    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(projectSlug)}/tasks/${taskNumber}/activity`,
      );
      if (res.ok) {
        setActivity((await res.json()) as TaskActivityResponse);
      }
    } catch {
      // ignore
    }
  }

  async function onSubmitComment(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmed = commentBody.trim();
    if (!trimmed) {
      setError("Vui lòng nhập nội dung bình luận.");
      return;
    }
    setSubmitting(true);
    setError(null);

    const r = await sendJson(
      "POST",
      `/api/projects/${encodeURIComponent(projectSlug)}/tasks/${taskNumber}/comments`,
      { body: commentBody },
    );

    if (!r.ok) {
      setError(r.error);
      setSubmitting(false);
      return;
    }

    setCommentBody("");
    setSubmitting(false);
    await reloadActivity();
    router.refresh();
  }

  const items = activity.items ?? [];

  return (
    <section aria-label="Dòng thời gian hoạt động và bình luận" data-testid="task-activity-section" className="stack">
      <h2>Hoạt động ({items.length})</h2>

      {items.length === 0 ? (
        <p>(Chưa có hoạt động)</p>
      ) : (
        <ul className="list-plain">
          {items.map((item, idx) => {
            const author = item.actorLogin
              ? `@${item.actorLogin}`
              : item.actorGithubUserId
                ? `#${item.actorGithubUserId}`
                : "Hệ thống";
            const dateStr = formatDateTime(item.at, timezone);

            return (
              <li
                key={`${item.kind}-${item.at}-${idx}`}
                data-testid={`activity-item-${idx}`}
                className={item.kind === "comment" ? "activity-item activity-item-comment" : "activity-item"}
              >
                <div className="text-sm muted mb-2">
                  <strong>{author}</strong>{" "}
                  {item.kind === "comment" ? "đã bình luận" : formatAction(item.action)}{" "}
                  vào <time dateTime={item.at}>{dateStr}</time>
                </div>

                {item.kind === "comment" ? (
                  <p data-testid="comment-body" className="pre-wrap">
                    {item.body}
                  </p>
                ) : (
                  <div>
                    {item.details && Object.keys(item.details).length > 0 ? (
                      <span className="text-sm muted">
                        {formatDetails(item.details)}
                      </span>
                    ) : null}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {canWrite ? (
        <form
          onSubmit={onSubmitComment}
          aria-label="Thêm bình luận"
          className="stack-sm mt-4"
        >
          <h3>Thêm bình luận</h3>
          <div>
            <textarea
              name="body"
              value={commentBody}
              onChange={(e) => setCommentBody(e.target.value)}
              placeholder="Viết bình luận (1–5000 ký tự)..."
              rows={4}
              maxLength={5000}
              required
              aria-label="Nội dung bình luận"
              aria-describedby={error ? errorId : undefined}
              className="input-md"
            />
          </div>
          <div>
            <button type="submit" disabled={submitting} className="btn-primary">
              {submitting ? "Đang gửi..." : "Gửi bình luận"}
            </button>
          </div>
          {error ? (
            <p id={errorId} role="alert" className="alert-error mt-1">
              {error}
            </p>
          ) : null}
        </form>
      ) : null}
    </section>
  );
}
