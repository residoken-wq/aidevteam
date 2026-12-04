"use client";

import type {
  ContractApprovalStatus,
  ProjectGithubRepo,
  TaskContractResponse,
  TaskGithubIssue,
} from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { sendJson } from "../../../../../../lib/api-errors";
import { ConfirmDialog } from "../../../../../../lib/confirm-dialog";

export interface ContractActionsProps {
  slug: string;
  taskNumber: string;
  taskTitle: string;
  hasContract: boolean;
  approval: ContractApprovalStatus;
  githubIssue: TaskGithubIssue | null;
  githubIssuesEnabled: boolean;
  linkedRepos: ProjectGithubRepo[];
  canApproveOrCreateIssue: boolean;
}

function formatDateTimeVi(iso: string): string {
  try {
    return new Date(iso).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  } catch {
    return iso;
  }
}

export function ContractActions({
  slug,
  taskNumber,
  taskTitle,
  hasContract,
  approval,
  githubIssue,
  githubIssuesEnabled,
  linkedRepos,
  canApproveOrCreateIssue,
}: ContractActionsProps) {
  const router = useRouter();
  const [selectedRepoId, setSelectedRepoId] = useState<number | "">(linkedRepos[0]?.id ?? "");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const approverLabel =
    approval.approvedBy?.githubLogin ??
    (approval.approvedBy ? `#${approval.approvedBy.githubUserId}` : "không rõ");

  let approvalStatusText = "Chưa có hợp đồng để phê duyệt.";
  if (hasContract) {
    if (approval.approvedAt === null) {
      approvalStatusText = "Chưa được duyệt.";
    } else if (!approval.matchesCurrentContract) {
      approvalStatusText = "Contract đã sửa sau khi duyệt, cần duyệt lại";
    } else {
      approvalStatusText = `Đã duyệt bởi ${approverLabel} lúc ${formatDateTimeVi(approval.approvedAt)}`;
    }
  }

  async function handleApprove() {
    setError(null);
    setStatusMessage(null);
    setBusy(true);
    const res = await sendJson<TaskContractResponse>(
      "POST",
      `/api/projects/${encodeURIComponent(slug)}/tasks/${taskNumber}/contract/approve`,
    );
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatusMessage("Đã duyệt contract.");
    router.refresh();
  }

  async function handleRevoke() {
    setError(null);
    setStatusMessage(null);
    setBusy(true);
    const res = await sendJson<TaskContractResponse>(
      "DELETE",
      `/api/projects/${encodeURIComponent(slug)}/tasks/${taskNumber}/contract/approve`,
    );
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatusMessage("Đã huỷ duyệt contract.");
    router.refresh();
  }

  async function handleCreateIssue() {
    if (typeof selectedRepoId !== "number") return;
    setError(null);
    setStatusMessage(null);
    setBusy(true);
    const res = await sendJson<TaskGithubIssue>(
      "POST",
      `/api/projects/${encodeURIComponent(slug)}/tasks/${taskNumber}/github-issue`,
      { repoId: selectedRepoId },
    );
    setBusy(false);
    setConfirmOpen(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatusMessage(`Đã tạo issue #${res.data.number} trên GitHub.`);
    router.refresh();
  }

  const selectedRepo = linkedRepos.find((r) => r.id === selectedRepoId) ?? null;
  const safeIssueUrl =
    githubIssue?.url && githubIssue.url.startsWith("https://github.com/") ? githubIssue.url : null;

  return (
    <section aria-labelledby="contract-approval-heading" style={{ marginBottom: "1.5rem" }}>
      <h2 id="contract-approval-heading">Phê duyệt hợp đồng &amp; GitHub Issue</h2>
      <p data-testid="contract-task-title">
        <strong>Task #{taskNumber}:</strong> {taskTitle}
      </p>
      <p data-testid="approval-status">
        <strong>Trạng thái duyệt:</strong> {approvalStatusText}
      </p>

      {canApproveOrCreateIssue ? (
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center", marginBottom: "0.75rem" }}>
          <button
            type="button"
            data-testid="approve-contract-btn"
            onClick={handleApprove}
            disabled={!hasContract || approval.matchesCurrentContract || busy}
          >
            Duyệt contract
          </button>
          {approval.approvedAt !== null ? (
            <button
              type="button"
              data-testid="revoke-approval-btn"
              onClick={handleRevoke}
              disabled={busy}
            >
              Huỷ duyệt
            </button>
          ) : null}
        </div>
      ) : null}

      {githubIssue ? (
        <div data-testid="github-issue-info" style={{ marginTop: "0.5rem" }}>
          <strong>Issue trên GitHub:</strong> {githubIssue.repoFullName}#{githubIssue.number}{" "}
          {safeIssueUrl ? (
            <a
              href={safeIssueUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="github-issue-link"
            >
              Mở issue trên GitHub
            </a>
          ) : null}
        </div>
      ) : canApproveOrCreateIssue && githubIssuesEnabled ? (
        <div data-testid="github-issue-create-box" style={{ marginTop: "0.75rem" }}>
          {linkedRepos.length === 0 ? (
            <p data-testid="no-linked-repos">Dự án chưa liên kết repository GitHub nào.</p>
          ) : (
            <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
              {linkedRepos.length > 1 ? (
                <label>
                  Repository:{" "}
                  <select
                    aria-label="Chọn repository GitHub"
                    data-testid="issue-repo-select"
                    value={selectedRepoId}
                    onChange={(e) => setSelectedRepoId(e.target.value ? Number(e.target.value) : "")}
                    disabled={busy}
                  >
                    {linkedRepos.map((repo) => (
                      <option key={repo.id} value={repo.id}>
                        {repo.fullName}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <span data-testid="selected-repo-name">
                  Repository: <code>{linkedRepos[0]!.fullName}</code>
                </span>
              )}
              <button
                type="button"
                data-testid="create-github-issue-btn"
                onClick={() => setConfirmOpen(true)}
                disabled={!approval.matchesCurrentContract || typeof selectedRepoId !== "number" || busy}
              >
                Tạo issue trên GitHub
              </button>
            </div>
          )}

          <ConfirmDialog
            open={confirmOpen}
            title="Xác nhận tạo issue trên GitHub"
            message={
              <p>
                Tạo issue trên repository <strong>{selectedRepo?.fullName ?? ""}</strong> từ hợp đồng đã duyệt
                cho task #{taskNumber}?
              </p>
            }
            confirmLabel="Tạo issue"
            cancelLabel="Không"
            loading={busy}
            onConfirm={handleCreateIssue}
            onCancel={() => setConfirmOpen(false)}
          />
        </div>
      ) : null}

      {statusMessage ? (
        <p role="status" style={{ color: "green", marginTop: "0.5rem" }}>
          {statusMessage}
        </p>
      ) : null}
      {error ? (
        <p role="alert" style={{ color: "red", marginTop: "0.5rem" }}>
          {error}
        </p>
      ) : null}
    </section>
  );
}
