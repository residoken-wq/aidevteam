"use client";

import type { Run, RunsResponse, RunStatus } from "@aidevteam/contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type FormEvent } from "react";
import { sendJson } from "../../lib/api-errors";
import { ConfirmDialog } from "../../lib/confirm-dialog";
import { TableWrap } from "../components/ui";
import { FilterToolbar } from "../components/filter-toolbar";

const STATUS_LABELS: Record<RunStatus, string> = {
  QUEUED: "Chờ chạy (QUEUED)",
  RUNNING: "Đang chạy (RUNNING)",
  SUCCEEDED: "Thành công (SUCCEEDED)",
  FAILED: "Thất bại (FAILED)",
  CANCELLED: "Đã hủy (CANCELLED)",
  INTERRUPTED: "Gián đoạn (INTERRUPTED)",
};

export function RunsList({
  runsData,
  canCancel,
  initialFilters,
}: {
  runsData: RunsResponse | null;
  canCancel: boolean;
  initialFilters: {
    status: string;
    project: string;
    worker: string;
  };
}) {
  const router = useRouter();
  const errorId = useId();
  const [status, setStatus] = useState(initialFilters.status);
  const [project, setProject] = useState(initialFilters.project);
  const [worker, setWorker] = useState(initialFilters.worker);
  const [runToCancel, setRunToCancel] = useState<Run | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Auto-refresh every 5s when there is any active (QUEUED or RUNNING) run; paused when tab hidden
  useEffect(() => {
    const hasActiveRun = runsData?.items.some((r) => r.status === "QUEUED" || r.status === "RUNNING");
    if (!hasActiveRun) return;

    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        router.refresh();
      }
    }, 5000);

    return () => clearInterval(interval);
  }, [runsData, router]);

  function handleFilterSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (project.trim()) params.set("project", project.trim());
    if (worker.trim()) params.set("worker", worker.trim());

    const qs = params.toString();
    router.push(`/runs${qs ? `?${qs}` : ""}`);
  }

  function handleClearFilter() {
    setStatus("");
    setProject("");
    setWorker("");
    router.push("/runs");
  }

  async function handleConfirmCancel() {
    if (!runToCancel) return;
    setCancelling(true);
    setError(null);

    const r = await sendJson("POST", `/api/runs/${encodeURIComponent(runToCancel.id)}/cancel`);
    if (!r.ok) {
      setError(r.error);
      setCancelling(false);
      setRunToCancel(null);
      return;
    }

    setCancelling(false);
    setRunToCancel(null);
    router.refresh();
  }

  const items = runsData?.items ?? [];
  const total = runsData?.total ?? 0;
  const limit = runsData?.limit ?? 50;
  const offset = runsData?.offset ?? 0;
  const activeFilterCount =
    (status ? 1 : 0) + (project.trim() ? 1 : 0) + (worker.trim() ? 1 : 0);

  function handlePageChange(newOffset: number) {
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (project.trim()) params.set("project", project.trim());
    if (worker.trim()) params.set("worker", worker.trim());
    params.set("limit", String(limit));
    params.set("offset", String(newOffset));
    router.push(`/runs?${params.toString()}`);
  }

  return (
    <div className="stack">
      <FilterToolbar activeCount={activeFilterCount} testId="runs-filter-toolbar">
        <form
          onSubmit={handleFilterSubmit}
          aria-label="Bộ lọc lượt chạy"
          className="toolbar"
        >
        <label className="field">
          Trạng thái:{" "}
          <select
            name="status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            aria-label="Lọc theo trạng thái"
            aria-describedby={error ? errorId : undefined}
          >
            <option value="">(Tất cả)</option>
            <option value="QUEUED">QUEUED — Chờ chạy</option>
            <option value="RUNNING">RUNNING — Đang chạy</option>
            <option value="SUCCEEDED">SUCCEEDED — Thành công</option>
            <option value="FAILED">FAILED — Thất bại</option>
            <option value="CANCELLED">CANCELLED — Đã hủy</option>
            <option value="INTERRUPTED">INTERRUPTED — Gián đoạn</option>
          </select>
        </label>

        <label className="field">
          Dự án:{" "}
          <input
            type="text"
            name="project"
            value={project}
            onChange={(e) => setProject(e.target.value)}
            placeholder="mã dự án (slug)"
            aria-label="Lọc theo dự án"
          />
        </label>

        <label className="field">
          Worker:{" "}
          <input
            type="text"
            name="worker"
            value={worker}
            onChange={(e) => setWorker(e.target.value)}
            placeholder="mã worker (slug)"
            aria-label="Lọc theo worker"
          />
        </label>

        <button type="submit" className="btn-primary">Lọc</button>
        <button type="button" onClick={handleClearFilter} className="btn-secondary">
          Xóa lọc
        </button>
      </form>
      </FilterToolbar>

      {error ? (
        <p id={errorId} role="alert" className="alert-error">
          {error}
        </p>
      ) : null}

      <p aria-live="polite" className="tabular-nums">
        Tổng số: <strong>{total}</strong> lượt chạy
        {total > 0
          ? ` (Hiển thị ${offset + 1}–${Math.min(offset + limit, total)})`
          : ""}
      </p>

      {items.length === 0 ? (
        <p>Không có lượt chạy nào phù hợp.</p>
      ) : (
          <TableWrap label="Danh sách lượt chạy" responsive>
            <table>
              <thead>
                <tr>
                  <th>Task</th>
                  <th>Dự án</th>
                  <th>Worker</th>
                  <th>Trạng thái</th>
                  <th className="num">Lần thử</th>
                  <th className="col-secondary">Xếp hàng</th>
                  <th className="col-secondary">Bắt đầu</th>
                  <th className="col-secondary">Kết thúc</th>
                  <th>Chi tiết</th>
                  {canCancel ? <th>Thao tác</th> : null}
                </tr>
              </thead>
              <tbody>
                {items.map((r) => {
                  const isCancellable = canCancel && (r.status === "QUEUED" || r.status === "RUNNING");
                  return (
                    <tr
                      key={r.id}
                      data-testid={`run-row-${r.id}`}
                    >
                      <td data-label="Task">
                        <Link href={`/projects/${encodeURIComponent(r.projectSlug)}/tasks/${r.taskNumber}`}>
                          Task #{r.taskNumber}
                        </Link>
                      </td>
                      <td data-label="Dự án">
                        <Link href={`/projects/${encodeURIComponent(r.projectSlug)}/tasks`}>
                          {r.projectSlug}
                        </Link>
                      </td>
                      <td data-label="Worker">{r.workerSlug}</td>
                      <td data-label="Trạng thái">
                        <strong>{STATUS_LABELS[r.status] ?? r.status}</strong>
                      </td>
                      <td data-label="Lần thử" className="num">#{r.attempt}</td>
                      <td data-label="Xếp hàng" className="col-secondary">{r.queuedAt}</td>
                      <td data-label="Bắt đầu" className="col-secondary">{r.startedAt ?? "—"}</td>
                      <td data-label="Kết thúc" className="col-secondary">{r.finishedAt ?? "—"}</td>
                      <td data-label="Chi tiết">
                        <Link href={`/runs/${r.id}`}>Chi tiết</Link>
                      </td>
                      {canCancel ? (
                        <td data-label="Thao tác">
                          {isCancellable ? (
                            <button
                              type="button"
                              onClick={() => setRunToCancel(r)}
                              data-testid={`cancel-run-${r.id}`}
                              className="btn-secondary"
                            >
                              Hủy
                            </button>
                          ) : null}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
      )}

      {total > limit ? (
        <div className="pagination-nav">
          <button
            type="button"
            disabled={offset === 0}
            onClick={() => handlePageChange(Math.max(0, offset - limit))}
            className="btn-secondary"
          >
            ← Trang trước
          </button>
          <button
            type="button"
            disabled={offset + limit >= total}
            onClick={() => handlePageChange(offset + limit)}
            className="btn-secondary"
          >
            Trang sau →
          </button>
        </div>
      ) : null}

      {runToCancel ? (
        <ConfirmDialog
          open={Boolean(runToCancel)}
          title="Xác nhận hủy lượt chạy"
          message={`Bạn có chắc chắn muốn hủy lượt chạy ${runToCancel.id} (Task #${runToCancel.taskNumber} — ${runToCancel.projectSlug})?`}
          confirmLabel="Xác nhận hủy"
          cancelLabel="Không"
          loading={cancelling}
          onConfirm={handleConfirmCancel}
          onCancel={() => setRunToCancel(null)}
        />
      ) : null}
    </div>
  );
}
