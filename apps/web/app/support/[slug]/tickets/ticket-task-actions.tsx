"use client";

import {
  SUPPORT_TASK_BRIDGE_BODY_MAX_CHARS,
  SUPPORT_TASK_BRIDGE_TITLE_MAX_CHARS,
  type SupportTicketLinkedTask,
  type SupportTicketTaskCreateResponse,
} from "@aidevteam/contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { sendJson } from "../../../../lib/api-errors";

export interface CreateTaskFromTicketFormProps {
  productId: string;
  ticketId: string;
  initialTitle: string;
  initialBody: string;
  labels: readonly string[];
}

export function CreateTaskFromTicketForm({
  productId,
  ticketId,
  initialTitle,
  initialBody,
  labels,
}: CreateTaskFromTicketFormProps) {
  const router = useRouter();
  const errorId = useId();
  const [title, setTitle] = useState(initialTitle);
  const [body, setBody] = useState(initialBody);
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [linkedTask, setLinkedTask] = useState<SupportTicketLinkedTask | null>(null);

  if (linkedTask !== null) {
    return (
      <p data-testid="suggestions-linked-task">
        Đã tạo và liên kết task:{" "}
        <Link
          href={`/projects/${encodeURIComponent(linkedTask.project_slug)}/tasks/${linkedTask.number}`}
          data-testid="suggestions-linked-task-link"
        >
          {linkedTask.project_slug}#{linkedTask.number}
        </Link>
      </p>
    );
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!confirmed) return;

    setSubmitting(true);
    setError(null);

    const r = await sendJson<SupportTicketTaskCreateResponse>(
      "POST",
      `/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(ticketId)}/task`,
      {
        confirm: true,
        title,
        body,
        labels: [...labels],
      },
    );

    setSubmitting(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }

    setLinkedTask({
      project_slug: r.data.task.project_slug,
      number: r.data.task.number,
    });
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label="Xác nhận tạo task kỹ thuật từ ticket"
      className="stack-xs"
      data-testid="create-task-form"
    >
      <label className="field">
        Tiêu đề task{" "}
        <input
          type="text"
          name="title"
          required
          maxLength={SUPPORT_TASK_BRIDGE_TITLE_MAX_CHARS}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          aria-describedby={error ? errorId : undefined}
          data-testid="create-task-title-input"
        />
      </label>

      <label className="field">
        Nội dung task (văn bản thuần){" "}
        <textarea
          name="body"
          required
          rows={8}
          maxLength={SUPPORT_TASK_BRIDGE_BODY_MAX_CHARS}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          data-testid="create-task-body-input"
        />
      </label>

      <label className="cluster">
        <input
          type="checkbox"
          name="confirm"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
          data-testid="create-task-confirm-checkbox"
        />
        <span>Tôi đã đọc và xác nhận tạo task</span>
      </label>

      <div className="cluster">
        <button
          type="submit"
          className="btn-primary"
          disabled={!confirmed || submitting}
          data-testid="create-task-submit"
        >
          {submitting ? "Đang tạo..." : "Tạo task"}
        </button>
      </div>

      {error ? (
        <p id={errorId} role="alert" className="banner-error" data-testid="create-task-error">
          {error}
        </p>
      ) : null}
    </form>
  );
}
