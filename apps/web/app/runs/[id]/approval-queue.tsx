"use client";

import type { RunToolApproval } from "@aidevteam/contracts";
import { useState } from "react";
import { sendJson } from "../../../lib/api-errors";
import { formatDateTime } from "../../../lib/datetime";
import { APPROVAL_STATUS_LABELS, approvalNoteText, minutesLeft, pendingApprovals } from "../../../lib/run-agent";

/**
 * SDK-2a (ADR-013 §2.5): pending tool calls of an sdk_agent run. Allow/Deny is a person's operational decision; the
 * buttons are shown only to users with run_tool_approval:decide and the api enforces it again (403 otherwise).
 */
export function ApprovalQueue({
  runId,
  approvals,
  canDecide,
  timezone,
  onDecided,
}: {
  runId: string;
  approvals: readonly RunToolApproval[];
  canDecide: boolean;
  timezone?: string | null;
  onDecided?: (updated: RunToolApproval) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = pendingApprovals(approvals);
  const decided = approvals.filter((a) => a.status !== "pending").slice(0, 10);

  async function decide(approval: RunToolApproval, decision: "allow" | "deny") {
    setBusy(approval.id);
    setError(null);
    const r = await sendJson<RunToolApproval>(
      "POST",
      `/api/runs/${encodeURIComponent(runId)}/tool-approvals/${encodeURIComponent(approval.id)}/decision`,
      { decision },
    );
    setBusy(null);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    onDecided?.(r.data);
  }

  return (
    <div className="stack-sm" data-testid="approval-queue">
      <h3>Chờ duyệt ({pending.length})</h3>
      {pending.length === 0 ? <p className="muted">Không có lệnh tool nào chờ duyệt.</p> : null}
      {pending.map((a) => (
        <article key={a.id} className="card-subtle stack-sm" data-testid="approval-pending-item">
          <p>
            <strong>{a.tool}</strong>{" "}
            <span className="text-xs muted">
              · gửi lúc {formatDateTime(a.requestedAt, timezone)} · còn {minutesLeft(a.expiresAt)} phút
            </span>
          </p>
          <pre className="code-block pre-wrap">{a.inputSummary || "(không có mô tả)"}</pre>
          {canDecide ? (
            <div className="cluster-sm">
              <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => decide(a, "allow")}>
                Cho phép
              </button>
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy !== null} onClick={() => decide(a, "deny")}>
                Từ chối
              </button>
            </div>
          ) : (
            <p className="text-xs muted" data-testid="approval-no-permission">
              Chỉ maintainer của dự án được quyết định.
            </p>
          )}
        </article>
      ))}
      {error ? <p role="alert">{error}</p> : null}
      {decided.length > 0 ? (
        <details>
          <summary>Đã xử lý gần đây ({decided.length})</summary>
          <ul className="stack-sm">
            {decided.map((a) => (
              <li key={a.id} className="text-sm" data-testid="approval-decided-item">
                <strong>{a.tool}</strong> — {APPROVAL_STATUS_LABELS[a.status]}
                {a.decidedAt ? ` lúc ${formatDateTime(a.decidedAt, timezone)}` : ""}
                {approvalNoteText(a.note) ? ` (${approvalNoteText(a.note)})` : ""}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
