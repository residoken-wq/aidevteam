"use client";

import type { AssistedTool, TaskStatus } from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { sendJson } from "../../../../lib/api-errors";

const TOOL_OPTIONS: readonly { value: AssistedTool; label: string }[] = [
  { value: "claude_code", label: "Claude Code CLI" },
  { value: "codex", label: "Codex CLI" },
  { value: "agy", label: "Antigravity (agy)" },
];

export function AssistedRunForm({
  projectSlug,
  taskNumber,
  taskStatus,
}: {
  projectSlug: string;
  taskNumber: number;
  taskStatus: TaskStatus;
}) {
  const router = useRouter();
  const [tool, setTool] = useState<AssistedTool>("claude_code");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canStart = taskStatus === "TODO" || taskStatus === "IN_PROGRESS";

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canStart || loading) return;
    setLoading(true);
    setError(null);
    const res = await sendJson<{ id: string }>(
      "POST",
      `/api/projects/${encodeURIComponent(projectSlug)}/tasks/${taskNumber}/assisted-runs`,
      { tool },
    );
    if (!res.ok) {
      setError(res.error);
      setLoading(false);
      return;
    }
    router.push(`/runs/${res.data.id}`);
  }

  return (
    <div className="stack-sm mt-2" data-testid="assisted-run-section">
      <p className="text-sm muted">
        Hoặc tự chạy trên máy cá nhân (không gọi LLM API / không tốn ngân sách server):
      </p>
      <form onSubmit={onSubmit} className="form-inline-compact" aria-label={`Giao chế độ assisted task #${taskNumber}`}>
        <select
          name="assistedTool"
          aria-label="Công cụ chạy local"
          value={tool}
          onChange={(e) => setTool(e.target.value as AssistedTool)}
          disabled={!canStart || loading}
        >
          {TOOL_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <button
          type="submit"
          className="btn btn-secondary btn-sm"
          disabled={!canStart || loading}
          data-testid={`assisted-dispatch-btn-${taskNumber}`}
        >
          {loading ? "Đang tạo..." : "Giao chế độ assisted"}
        </button>
      </form>
      {error ? (
        <p role="alert" className="alert-error text-sm">
          {error}
        </p>
      ) : null}
    </div>
  );
}
