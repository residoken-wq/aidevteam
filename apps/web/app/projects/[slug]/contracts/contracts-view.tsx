"use client";

import type {
  ContractState,
  ProjectContractStatusFilter,
  ProjectContractSummary,
  ProjectContractsResponse,
  TaskContractResponse,
} from "@aidevteam/contracts";
import Link from "next/link";
import { useState } from "react";
import { apiErrorMessage, sendJson } from "../../../../lib/api-errors";
import { EmptyState } from "../../../components/ui";
import { getContractWarnings } from "../../../../lib/contract-warnings";

const FILTER_OPTIONS: ReadonlyArray<{
  key: ProjectContractStatusFilter;
  label: string;
}> = [
  { key: "pending", label: "Chờ duyệt" },
  { key: "stale", label: "Đã đổi sau khi duyệt" },
  { key: "approved", label: "Đã duyệt" },
  { key: "missing", label: "Chưa có hợp đồng" },
  { key: "all", label: "Tất cả" },
];

const STATE_BADGE: Record<ContractState, { label: string; className: string }> = {
  pending: { label: "Chờ duyệt", className: "badge badge-warning" },
  stale: { label: "Đã đổi sau khi duyệt", className: "badge badge-danger" },
  approved: { label: "Đã duyệt", className: "badge badge-success" },
  missing: { label: "Chưa có hợp đồng", className: "badge badge-neutral" },
};

const EMPTY_HINT: Record<ProjectContractStatusFilter, string> = {
  pending: "Không có hợp đồng nào đang chờ duyệt. Mở chi tiết task để soạn hoặc cập nhật hợp đồng.",
  stale: "Không có hợp đồng nào bị thay đổi sau khi duyệt.",
  approved: "Chưa có hợp đồng nào được duyệt trong dự án này.",
  missing: "Mọi task trong dự án đều đã có hợp đồng hợp lệ.",
  all: "Dự án chưa có task nào.",
};

function formatDateTimeVi(iso: string): string {
  try {
    return new Date(iso).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  } catch {
    return iso;
  }
}

export interface ContractsViewProps {
  slug: string;
  initial: ProjectContractsResponse;
  initialStatus: ProjectContractStatusFilter;
  canApprove: boolean;
}

export function ContractsView({
  slug,
  initial,
  initialStatus,
  canApprove,
}: ContractsViewProps) {
  const [data, setData] = useState<ProjectContractsResponse>(initial);
  const [activeStatus, setActiveStatus] = useState<ProjectContractStatusFilter>(initialStatus);
  const [loading, setLoading] = useState(false);
  const [busyTaskNumber, setBusyTaskNumber] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  async function fetchList(
    status: ProjectContractStatusFilter,
    cursor?: string | null,
    append = false,
  ): Promise<boolean> {
    setLoading(true);
    try {
      const params = new URLSearchParams({ status, limit: "50" });
      if (cursor) params.set("cursor", cursor);
      const res = await fetch(
        `/api/projects/${encodeURIComponent(slug)}/contracts?${params.toString()}`,
        { credentials: "same-origin" },
      );
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        setError(apiErrorMessage(res.status, errBody));
        return false;
      }
      const next = (await res.json()) as ProjectContractsResponse;
      setData((prev) =>
        append
          ? {
              items: [...prev.items, ...next.items],
              nextCursor: next.nextCursor,
              counts: next.counts,
            }
          : next,
      );
      return true;
    } catch {
      setError("Không thể tải danh sách hợp đồng. Vui lòng thử lại.");
      return false;
    } finally {
      setLoading(false);
    }
  }

  async function handleFilterChange(nextStatus: ProjectContractStatusFilter) {
    setError(null);
    setStatusMessage(null);
    setActiveStatus(nextStatus);
    await fetchList(nextStatus);
  }

  async function handleApprove(item: ProjectContractSummary) {
    if (!item.contractSha256) return;
    setError(null);
    setStatusMessage(null);
    setBusyTaskNumber(item.number);
    const res = await sendJson<TaskContractResponse>(
      "POST",
      `/api/projects/${encodeURIComponent(slug)}/tasks/${item.number}/contract/approve`,
      { expectedSha256: item.contractSha256 },
    );
    setBusyTaskNumber(null);

    if (!res.ok) {
      if (res.status === 409 && res.code === "contract_changed") {
        setError("Hợp đồng vừa thay đổi, tải lại để xem bản mới");
        await fetchList(activeStatus);
        return;
      }
      setError(res.error);
      return;
    }

    setStatusMessage(`Đã duyệt hợp đồng task #${item.number}.`);
    await fetchList(activeStatus);
  }

  async function handleRevoke(item: ProjectContractSummary) {
    setError(null);
    setStatusMessage(null);
    setBusyTaskNumber(item.number);
    const res = await sendJson<TaskContractResponse>(
      "DELETE",
      `/api/projects/${encodeURIComponent(slug)}/tasks/${item.number}/contract/approve`,
    );
    setBusyTaskNumber(null);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    setStatusMessage(`Đã huỷ duyệt hợp đồng task #${item.number}.`);
    await fetchList(activeStatus);
  }

  return (
    <div className="stack">
      <div className="toolbar" role="group" aria-label="Bộ lọc trạng thái hợp đồng">
        {FILTER_OPTIONS.map((opt) => {
          const active = activeStatus === opt.key;
          return (
            <button
              key={opt.key}
              type="button"
              data-testid={`contracts-filter-${opt.key}`}
              aria-pressed={active}
              onClick={() => void handleFilterChange(opt.key)}
              disabled={loading}
              className={active ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
            >
              {opt.label} ({data.counts[opt.key]})
            </button>
          );
        })}
      </div>

      {loading ? (
        <p role="status" data-testid="contracts-loading" className="muted">
          Đang tải danh sách hợp đồng…
        </p>
      ) : null}

      {error ? (
        <p role="alert" data-testid="contracts-error" className="alert-error">
          {error}
        </p>
      ) : null}

      {statusMessage ? (
        <p role="status" data-testid="contracts-status" className="alert-success">
          {statusMessage}
        </p>
      ) : null}

      {data.items.length === 0 ? (
        <EmptyState
          title="Chưa có hợp đồng phù hợp"
          description={EMPTY_HINT[activeStatus]}
          action={
            <Link href={`/projects/${encodeURIComponent(slug)}/tasks`} className="btn btn-secondary btn-sm">
              Xem danh sách task
            </Link>
          }
        />
      ) : (
        <div className="stack" data-testid="contracts-list">
          {data.items.map((item) => {
            const badge = STATE_BADGE[item.contractState];
            const warnings =
              item.contractState === "missing"
                ? []
                : getContractWarnings({
                    objective: item.objective ?? "",
                    acceptanceCriteria: item.acceptanceCriteria,
                    allowedPaths: item.allowedPaths,
                    testCommands: item.testCommands,
                  }).map((w) => w.message);
            const isBusy = busyTaskNumber === item.number;
            const taskHref = `/projects/${encodeURIComponent(slug)}/tasks/${item.number}`;
            const contractHref = `${taskHref}/contract`;

            return (
              <article
                key={item.number}
                data-testid={`contract-card-${item.number}`}
                className="card stack-sm"
              >
                <header className="cluster-between">
                  <div className="cluster-sm">
                    <h3 className="m-0">
                      <Link href={taskHref} data-testid={`contract-task-link-${item.number}`}>
                        #{item.number} — {item.title}
                      </Link>
                    </h3>
                    <span className="badge badge-neutral">{item.taskStatus}</span>
                    <span className={badge.className} data-testid={`contract-state-${item.number}`}>
                      {badge.label}
                    </span>
                  </div>
                  <div className="cluster-sm">
                    <Link href={contractHref} className="btn btn-ghost btn-sm">
                      Chi tiết
                    </Link>
                    {canApprove &&
                    (item.contractState === "pending" || item.contractState === "stale") &&
                    item.contractSha256 !== null ? (
                      <button
                        type="button"
                        data-testid={`approve-btn-${item.number}`}
                        onClick={() => void handleApprove(item)}
                        disabled={isBusy || loading}
                        className="btn btn-primary btn-sm"
                      >
                        {isBusy ? "Đang duyệt…" : "Duyệt"}
                      </button>
                    ) : null}
                    {canApprove &&
                    (item.contractState === "approved" || item.contractState === "stale") ? (
                      <button
                        type="button"
                        data-testid={`revoke-btn-${item.number}`}
                        onClick={() => void handleRevoke(item)}
                        disabled={isBusy || loading}
                        className="btn btn-secondary btn-sm"
                      >
                        Huỷ duyệt
                      </button>
                    ) : null}
                  </div>
                </header>

                {item.contractState === "missing" ? (
                  <p className="muted">
                    Task này chưa có hợp đồng.{" "}
                    <Link href={contractHref}>Soạn hợp đồng</Link>
                  </p>
                ) : (
                  <div className="stack-sm">
                    {item.objective ? (
                      <p>
                        <strong>Mục tiêu:</strong> {item.objective}
                      </p>
                    ) : null}

                    <div>
                      <strong>Tiêu chí nghiệm thu ({item.acceptanceCriteria.length}):</strong>
                      <ul>
                        {item.acceptanceCriteria.map((ac) => (
                          <li key={ac.id}>
                            <code>{ac.id}</code>: {ac.text}
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="cluster">
                      <div>
                        <strong>File được phép:</strong>{" "}
                        {item.allowedPaths.length > 0 ? (
                          item.allowedPaths.map((p) => (
                            <code key={p} className="mr-1">
                              {p}
                            </code>
                          ))
                        ) : (
                          <span className="muted">Không có</span>
                        )}
                      </div>
                      <div>
                        <strong>File cấm:</strong>{" "}
                        {item.forbiddenPaths.length > 0 ? (
                          item.forbiddenPaths.map((p) => (
                            <code key={p} className="mr-1">
                              {p}
                            </code>
                          ))
                        ) : (
                          <span className="muted">Chỉ dùng danh sách mặc định</span>
                        )}
                      </div>
                    </div>

                    <div>
                      <strong>Lệnh test:</strong>{" "}
                      {item.testCommands.length > 0 ? (
                        item.testCommands.map((cmd, idx) => (
                          <code key={`${item.number}-cmd-${idx}`} className="mr-2">
                            {cmd.join(" ")}
                          </code>
                        ))
                      ) : (
                        <span className="muted">Không có</span>
                      )}
                    </div>

                    {item.approvedAt ? (
                      <p className="muted">
                        Duyệt lúc {formatDateTimeVi(item.approvedAt)}
                        {item.approvedByGithubLogin ? ` bởi ${item.approvedByGithubLogin}` : ""}
                      </p>
                    ) : null}

                    {warnings.length > 0 ? (
                      <div
                        className="banner-warning"
                        role="note"
                        data-testid={`contract-warnings-${item.number}`}
                      >
                        <strong>Cảnh báo chất lượng hợp đồng:</strong>
                        <ul>
                          {warnings.map((w) => (
                            <li key={w}>{w}</li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {data.nextCursor ? (
        <div>
          <button
            type="button"
            data-testid="contracts-load-more"
            onClick={() => void fetchList(activeStatus, data.nextCursor, true)}
            disabled={loading}
            className="btn btn-secondary"
          >
            Tải thêm
          </button>
        </div>
      ) : null}
    </div>
  );
}
