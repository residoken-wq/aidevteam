"use client";

import type { ContractState, TaskStatus } from "@aidevteam/contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { apiErrorMessage } from "../../../../lib/api-errors";
import { ConfirmDialog } from "../../../../lib/confirm-dialog";

export interface DispatchWorkerOption {
  slug: string;
  name: string;
  type?: string;
}

export interface DispatchGuardState {
  disabled: boolean;
  reason: string | null;
}

const CODING_CONTRACT_LOCK_REASONS: Record<Exclude<ContractState, "approved">, string> = {
  missing: "Cần hợp đồng trước",
  pending: "Hợp đồng chưa được duyệt",
  stale: "Hợp đồng đã sửa sau khi duyệt, cần duyệt lại",
};

/**
 * Pure helper to determine whether dispatching a task to a worker is allowed.
 * Used by both DispatchMockForm and unit tests (UXR-2, UXR-21).
 */
export function getDispatchGuardState({
  workers,
  selectedWorkerSlug,
  taskStatus,
  contractState,
  hasContract,
}: {
  workers: DispatchWorkerOption[];
  selectedWorkerSlug: string;
  taskStatus?: TaskStatus;
  contractState?: ContractState;
  hasContract?: boolean;
}): DispatchGuardState {
  if (workers.length === 0) {
    return { disabled: true, reason: "Chưa có worker khả dụng." };
  }
  if (taskStatus !== undefined && taskStatus !== "TODO" && taskStatus !== "IN_PROGRESS") {
    return {
      disabled: true,
      reason: "Chỉ có thể giao việc khi task ở trạng thái Cần làm (TODO) hoặc Đang làm (IN_PROGRESS).",
    };
  }
  const selected = workers.find((w) => w.slug === selectedWorkerSlug);
  // Server enforces approved contract_approved_sha256 only for "remote_coding" workers (worker-run.service.ts / coding-runner.ts).
  if (selected?.type === "remote_coding") {
    const effectiveState: ContractState | undefined =
      contractState ?? (hasContract === false ? "missing" : hasContract === true ? "approved" : undefined);
    if (effectiveState && effectiveState !== "approved") {
      return {
        disabled: true,
        reason: CODING_CONTRACT_LOCK_REASONS[effectiveState],
      };
    }
  }
  return { disabled: false, reason: null };
}

function formatDispatchError(status: number, body: unknown, showRawErrorCode: boolean): string {
  const friendly = apiErrorMessage(status, body);
  if (!showRawErrorCode) return friendly;
  const rawCode =
    typeof body === "object" && body !== null && typeof (body as { message?: unknown }).message === "string"
      ? (body as { message: string }).message
      : null;
  if (rawCode && !friendly.includes(rawCode)) {
    return `${friendly} (mã lỗi: ${status} ${rawCode})`;
  }
  return `${friendly} (mã lỗi: ${status})`;
}

export function DispatchMockForm({
  projectSlug,
  taskNumber,
  workers,
  taskStatus,
  contractState,
  hasContract,
  showRawErrorCode = false,
  emptyWorkersHint = false,
  submitLabel = "Chạy mock",
}: {
  projectSlug: string;
  taskNumber: number;
  workers: DispatchWorkerOption[];
  taskStatus?: TaskStatus;
  contractState?: ContractState;
  hasContract?: boolean;
  showRawErrorCode?: boolean;
  emptyWorkersHint?: boolean;
  submitLabel?: string;
}) {
  const router = useRouter();
  const errorId = useId();
  const reasonId = useId();
  const [selectedWorkerSlug, setSelectedWorkerSlug] = useState(workers[0]?.slug ?? "");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const guard = getDispatchGuardState({
    workers,
    selectedWorkerSlug,
    taskStatus,
    contractState,
    hasContract,
  });

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedWorkerSlug) {
      setError("Vui lòng chọn worker.");
      return;
    }
    if (guard.disabled) {
      return;
    }
    setError(null);
    setIdempotencyKey(crypto.randomUUID());
    setConfirmOpen(true);
  }

  async function handleConfirmDispatch() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectSlug)}/tasks/${taskNumber}/dispatch`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({ workerSlug: selectedWorkerSlug }),
        credentials: "same-origin",
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        setError(formatDispatchError(res.status, errBody, showRawErrorCode));
        setLoading(false);
        setConfirmOpen(false);
        return;
      }
      const data = (await res.json()) as { id: string };
      setConfirmOpen(false);
      router.push(`/runs/${data.id}`);
    } catch {
      setError("Có lỗi xảy ra. Vui lòng thử lại.");
      setLoading(false);
      setConfirmOpen(false);
    }
  }

  const selectedWorker = workers.find((w) => w.slug === selectedWorkerSlug);

  if (emptyWorkersHint && workers.length === 0) {
    return (
      <div className="stack-sm" data-testid="dispatch-no-workers">
        <p className="muted">Chưa có worker nào sẵn sàng cho dự án này.</p>
        <div>
          <Link href="/workers" className="btn btn-secondary btn-sm">
            Tạo worker
          </Link>
        </div>
      </div>
    );
  }

  return (
    <>
      <form onSubmit={onSubmit} aria-label={`Chạy mock task #${taskNumber}`} className="form-inline-compact mt-1">
        <select
          name="workerSlug"
          value={selectedWorkerSlug}
          onChange={(e) => setSelectedWorkerSlug(e.target.value)}
          aria-label="Worker"
          aria-describedby={error ? errorId : guard.reason ? reasonId : undefined}
          required
        >
          {workers.length === 0 ? (
            <option value="" disabled>
              (không có worker mock)
            </option>
          ) : (
            workers.map((w) => (
              <option key={w.slug} value={w.slug}>
                {w.name}
              </option>
            ))
          )}
        </select>
        <button
          type="submit"
          disabled={loading || guard.disabled}
          className="btn-secondary"
          data-testid={`dispatch-submit-btn-${taskNumber}`}
        >
          {submitLabel}
        </button>
        {guard.reason && workers.length > 0 ? (
          <p id={reasonId} className="muted text-sm" data-testid={`dispatch-guard-reason-${taskNumber}`}>
            {guard.reason}
          </p>
        ) : null}
        {error ? (
          <p id={errorId} role="alert" className="alert-error mt-1">
            {error}
          </p>
        ) : null}
      </form>

      <ConfirmDialog
        open={confirmOpen}
        title="Xác nhận giao việc"
        message={`Bạn có chắc chắn muốn giao task #${taskNumber} cho worker "${selectedWorker?.name ?? selectedWorkerSlug}"?`}
        confirmLabel="Xác nhận"
        cancelLabel="Không"
        loading={loading}
        onConfirm={handleConfirmDispatch}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}
