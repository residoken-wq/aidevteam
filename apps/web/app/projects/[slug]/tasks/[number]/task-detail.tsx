"use client";

import {
  CLAUDE_REVIEW_CHECK_NAME,
  safeGithubHtmlUrl,
  taskBranchName,
  taskPullRequestTitle,
  type ContractState,
  type FixLoopState,
  type PrReview,
  type Run,
  type Task,
  type TaskContract,
  type TaskDependencies,
  type TaskPrFixLoop,
  type TaskPrReviewsResponse,
  type TaskPullRequest,
  type TaskStatus,
} from "@aidevteam/contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { sendJson } from "../../../../../lib/api-errors";
import { formatDateTime } from "../../../../../lib/datetime";
import { getRunStatusMeta, runStatusBadgeClass } from "../../../../../lib/run-status";
import { DispatchMockForm, type DispatchWorkerOption } from "../dispatch-form";
import { AssistedRunForm } from "../assisted-run-form";

const LABELS: Record<TaskStatus, string> = {
  BACKLOG: "Backlog",
  TODO: "Cần làm",
  IN_PROGRESS: "Đang làm",
  IN_REVIEW: "Đang review",
  DONE: "Hoàn thành",
  CANCELLED: "Đã hủy",
};
const PRIORITY: Record<Task["priority"], string> = { low: "Thấp", medium: "Trung bình", high: "Cao" };

function fixLoopBadgeLabel(fixLoop: FixLoopState): string | null {
  switch (fixLoop.status) {
    case "fixing":
      return "Đang sửa";
    case "awaiting_review":
      return "Chờ review lại";
    case "passed":
      return "Đã đạt";
    case "blocked":
      return `Cần người xử lý — đã sửa ${fixLoop.attemptsUsed}/${fixLoop.maxAttempts} lần`;
    case "needs_human":
      return "Cần người xem (review không kết luận được)";
    case "ready":
      return `Sẵn sàng sửa (${fixLoop.attemptsUsed}/${fixLoop.maxAttempts} lần)`;
    case "idle":
    default:
      return null;
  }
}

function fixLoopBadgeClass(status: FixLoopState["status"] | undefined): string {
  if (status === "passed") return "badge badge-success";
  if (status === "blocked") return "badge badge-danger";
  if (status === "needs_human") return "badge badge-warning";
  return "badge badge-neutral";
}

const CONTRACT_STATE_META: Record<
  ContractState,
  { label: string; badgeClass: string; showApproveLink: boolean; hint: string }
> = {
  missing: {
    label: "Chưa có",
    badgeClass: "badge badge-warning",
    showApproveLink: false,
    hint: "Soạn hợp đồng để xác định mục tiêu, tiêu chí nghiệm thu và phạm vi file được phép sửa.",
  },
  pending: {
    label: "Chờ duyệt",
    badgeClass: "badge badge-warning",
    showApproveLink: true,
    hint: "Hợp đồng đã soạn nhưng chưa được duyệt. Duyệt ở tab Hợp đồng trước khi giao cho coding worker.",
  },
  stale: {
    label: "Đã sửa sau khi duyệt — cần duyệt lại",
    badgeClass: "badge badge-danger",
    showApproveLink: true,
    hint: "Hợp đồng đã thay đổi sau lần duyệt trước. Cần duyệt lại ở tab Hợp đồng trước khi giao cho coding worker.",
  },
  approved: {
    label: "Đã duyệt",
    badgeClass: "badge badge-success",
    showApproveLink: false,
    hint: "Hợp đồng đã được duyệt và sẵn sàng giao cho coding worker.",
  },
};

export function TaskDetailView({
  projectSlug,
  task,
  initialDeps,
  initialPullRequests = [],
  initialPrReviews = [],
  initialFixLoops = [],
  claudePrReviewEnabled = false,
  githubChecksPublishEnabled = false,
  canRequestPrReview = false,
  canDispatch = false,
  workers = [],
  contract = null,
  contractState,
  initialContractError = null,
  latestRun = null,
  initialPublishConfirmReviewId = null,
  initialFixConfirmPrKey = null,
  canWrite,
  timezone,
}: {
  projectSlug: string;
  task: Task;
  initialDeps: TaskDependencies;
  initialPullRequests?: TaskPullRequest[];
  initialPrReviews?: PrReview[];
  initialFixLoops?: TaskPrFixLoop[];
  claudePrReviewEnabled?: boolean;
  githubChecksPublishEnabled?: boolean;
  canRequestPrReview?: boolean;
  canDispatch?: boolean;
  workers?: DispatchWorkerOption[];
  contract?: TaskContract | null;
  contractState?: ContractState;
  initialContractError?: string | null;
  latestRun?: Run | null;
  initialPublishConfirmReviewId?: string | null;
  initialFixConfirmPrKey?: string | null;
  canWrite: boolean;
  timezone?: string | null;
}) {
  const router = useRouter();
  const addErrorId = useId();
  const [deps, setDeps] = useState<TaskDependencies>(initialDeps);
  const [prReviews, setPrReviews] = useState<PrReview[]>(initialPrReviews);
  const [fixLoops, setFixLoops] = useState<TaskPrFixLoop[]>(initialFixLoops);
  const [reviewBusyKey, setReviewBusyKey] = useState<string | null>(null);
  const [publishConfirmReviewId, setPublishConfirmReviewId] = useState<string | null>(initialPublishConfirmReviewId);
  const [publishBusyReviewId, setPublishBusyReviewId] = useState<string | null>(null);
  const [selectedFixWorkerByPr, setSelectedFixWorkerByPr] = useState<Record<string, string>>({});
  const [fixConfirmPrKey, setFixConfirmPrKey] = useState<string | null>(initialFixConfirmPrKey);
  const [fixBusyPrKey, setFixBusyPrKey] = useState<string | null>(null);
  const [fixError, setFixError] = useState<string | null>(null);
  const [reviewReloading, setReviewReloading] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const isBlocked = (deps.blockedBy?.length ?? 0) > 0;
  const resolvedContractState: ContractState = contractState ?? (contract ? "pending" : "missing");
  const contractMeta = CONTRACT_STATE_META[resolvedContractState];

  async function reloadReviews() {
    setReviewReloading(true);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectSlug)}/tasks/${task.number}/reviews`);
      if (res.ok) {
        const data = (await res.json()) as TaskPrReviewsResponse;
        setPrReviews(data.items ?? []);
        if (data.fixLoops) {
          setFixLoops(data.fixLoops);
        }
      }
    } catch {
      // ignore
    } finally {
      setReviewReloading(false);
    }
  }

  async function requestFixRun(prKey: string, reviewId: string, workerSlug: string) {
    setFixBusyPrKey(prKey);
    setFixError(null);
    const r = await sendJson<Run>(
      "POST",
      `/api/projects/${encodeURIComponent(projectSlug)}/tasks/${task.number}/reviews/${encodeURIComponent(reviewId)}/fix`,
      { workerSlug },
    );
    setFixBusyPrKey(null);
    if (!r.ok) {
      setFixError(r.error);
      setFixConfirmPrKey(null);
      await reloadReviews();
      return;
    }
    setFixConfirmPrKey(null);
    await reloadReviews();
    router.refresh();
  }

  async function requestPrReview(repoId: number, prNumber: number) {
    const key = `${repoId}-${prNumber}`;
    setReviewBusyKey(key);
    setReviewError(null);
    const r = await sendJson<PrReview>(
      "POST",
      `/api/projects/${encodeURIComponent(projectSlug)}/tasks/${task.number}/pull-requests/${repoId}/${prNumber}/reviews`,
    );
    setReviewBusyKey(null);
    if (!r.ok) {
      setReviewError(r.error);
      return;
    }
    await reloadReviews();
    router.refresh();
  }

  async function publishReviewCheck(reviewId: string) {
    setPublishBusyReviewId(reviewId);
    setReviewError(null);
    const r = await sendJson<PrReview>(
      "POST",
      `/api/projects/${encodeURIComponent(projectSlug)}/tasks/${task.number}/reviews/${encodeURIComponent(reviewId)}/publish`,
    );
    setPublishBusyReviewId(null);
    if (!r.ok) {
      setReviewError(r.error);
      return;
    }
    setPublishConfirmReviewId(null);
    await reloadReviews();
    router.refresh();
  }

  async function reloadDeps() {
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectSlug)}/tasks/${task.number}/dependencies`);
      if (res.ok) {
        setDeps((await res.json()) as TaskDependencies);
      }
    } catch {
      // ignore
    }
  }

  async function removeDep(dependsOnNumber: number) {
    const r = await sendJson(
      "DELETE",
      `/api/projects/${encodeURIComponent(projectSlug)}/tasks/${task.number}/dependencies`,
      { dependsOn: dependsOnNumber },
    );
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setError(null);
    await reloadDeps();
    router.refresh();
  }

  async function onAddSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = new FormData(form);
    const dependsOn = Number(d.get("dependsOn") ?? "");
    if (!dependsOn || dependsOn <= 0) {
      setAddError("Vui lòng nhập số task.");
      return;
    }
    setLoading(true);
    setAddError(null);
    const r = await sendJson(
      "POST",
      `/api/projects/${encodeURIComponent(projectSlug)}/tasks/${task.number}/dependencies`,
      { dependsOn },
    );
    if (!r.ok) {
      setAddError(r.error);
      setLoading(false);
      return;
    }
    form.reset();
    setLoading(false);
    await reloadDeps();
    router.refresh();
  }

  return (
    <div className="stack">
      {initialContractError ? (
        <div role="alert" className="alert-error" data-testid="task-contract-save-error">
          Đã tạo task nhưng chưa lưu được hợp đồng. Bấm &quot;Soạn hợp đồng&quot; ở bước 1 để thử lại.
        </div>
      ) : null}
      <section aria-labelledby="agent-dispatch-steps-heading" className="card stack" data-testid="agent-dispatch-steps-card">
        <h2 id="agent-dispatch-steps-heading">Giao việc cho agent</h2>
        <ol className="stack">
          <li className="card-subtle stack-sm" data-testid="dispatch-step-contract">
            <div className="cluster-between">
              <div className="cluster-sm">
                <strong>1. Hợp đồng</strong>
                <span className={contractMeta.badgeClass} data-testid="step-contract-badge">
                  {contractMeta.label}
                </span>
              </div>
              <div className="cluster-sm">
                {contractMeta.showApproveLink ? (
                  <Link
                    href={`/projects/${encodeURIComponent(projectSlug)}/contracts`}
                    className="btn btn-primary btn-sm"
                    data-testid="step-contract-approve-link"
                  >
                    Duyệt ở tab Hợp đồng
                  </Link>
                ) : null}
                <Link
                  href={`/projects/${encodeURIComponent(projectSlug)}/tasks/${task.number}/contract`}
                  className={resolvedContractState === "missing" ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
                  data-testid="step-contract-link"
                >
                  {resolvedContractState === "missing" ? "Soạn hợp đồng" : "Sửa hợp đồng"}
                </Link>
              </div>
            </div>
            {contract ? (
              <p className="text-sm muted">
                {contract.objective} ({contract.allowedPaths.length} file được phép)
                {contractMeta.showApproveLink ? ` — ${contractMeta.hint}` : ""}
              </p>
            ) : (
              <p className="text-sm muted">{contractMeta.hint}</p>
            )}
          </li>

          <li className="card-subtle stack-sm" data-testid="dispatch-step-worker">
            <div className="cluster-sm">
              <strong>2. Giao cho worker</strong>
              <span
                className={
                  canDispatch && (task.status === "TODO" || task.status === "IN_PROGRESS") && workers.length > 0
                    ? "badge badge-info"
                    : "badge badge-neutral"
                }
              >
                {!canDispatch
                  ? "Không có quyền"
                  : workers.length === 0
                    ? "Chưa có worker"
                    : task.status === "TODO" || task.status === "IN_PROGRESS"
                      ? "Sẵn sàng"
                      : `Trạng thái ${LABELS[task.status]}`}
              </span>
            </div>
            {canDispatch ? (
              <>
                <DispatchMockForm
                  projectSlug={projectSlug}
                  taskNumber={task.number}
                  workers={workers}
                  taskStatus={task.status}
                  contractState={resolvedContractState}
                  showRawErrorCode={true}
                  emptyWorkersHint={true}
                  submitLabel="Giao việc"
                />
                <AssistedRunForm
                  projectSlug={projectSlug}
                  taskNumber={task.number}
                  taskStatus={task.status}
                />
              </>
            ) : (
              <p className="text-sm muted">Bạn chưa có quyền giao việc cho worker.</p>
            )}
          </li>

          <li className="card-subtle stack-sm" data-testid="dispatch-step-runs">
            <div className="cluster-between">
              <div className="cluster-sm">
                <strong>3. Lượt chạy</strong>
                {latestRun ? (
                  (() => {
                    const runMeta = getRunStatusMeta(latestRun.status);
                    return (
                      <span
                        className={runStatusBadgeClass(runMeta.tone)}
                        data-testid="step-latest-run-status"
                      >
                        {runMeta.label} <code className="text-xs">{latestRun.status}</code>
                      </span>
                    );
                  })()
                ) : (
                  <span className="badge badge-neutral" data-testid="step-latest-run-status">
                    Chưa chạy
                  </span>
                )}
              </div>
              <Link
                href={`/projects/${encodeURIComponent(projectSlug)}/tasks/${task.number}/runs`}
                className="btn btn-secondary btn-sm"
                data-testid="step-runs-link"
              >
                Xem lịch sử chạy
              </Link>
            </div>
            {latestRun ? (
              <p className="text-sm muted">
                Lần #{latestRun.attempt} trên <code>{latestRun.workerSlug}</code> —{" "}
                <Link href={`/runs/${latestRun.id}`}>Xem chi tiết lượt chạy</Link>
              </p>
            ) : (
              <p className="text-sm muted">Chưa có lượt chạy nào cho task này.</p>
            )}
          </li>
        </ol>
      </section>

      <div className="card stack-sm">
        <div className="cluster-sm">
          <strong>Trạng thái:</strong> {LABELS[task.status]}
          {isBlocked ? (
            <span data-testid={`task-${task.number}-blocked`} className="badge badge-danger">
              Bị chặn
            </span>
          ) : null}
        </div>
        <div>
          <strong>Ưu tiên:</strong> {PRIORITY[task.priority]}
        </div>
        <div>
          <strong>Năng lực yêu cầu:</strong>{" "}
          {task.requiredCapabilities && task.requiredCapabilities.length > 0
            ? task.requiredCapabilities.join(", ")
            : "(không có)"}
        </div>
        {task.agentSlug ? (
          <div>
            <strong>Agent:</strong> {task.agentSlug}
          </div>
        ) : null}
        {task.description ? (
          <div className="mt-2">
            <strong>Mô tả:</strong>
            <p className="pre-wrap mt-1">{task.description}</p>
          </div>
        ) : null}
        {task.cancelReason ? (
          <div>
            <strong>Lý do hủy:</strong> {task.cancelReason}
          </div>
        ) : null}
        <div className="mt-2">
          <Link href={`/projects/${encodeURIComponent(projectSlug)}/tasks/${task.number}/runs`}>Lịch sử chạy</Link>
        </div>
      </div>

      <hr className="mt-4 mb-4" />

      <section aria-label="Pull request" data-testid="task-pull-requests-section" className="stack">
        <h2>Pull request</h2>
        {reviewError ? (
          <p role="alert" className="alert-error">
            {reviewError}
          </p>
        ) : null}
        {fixError ? (
          <p role="alert" className="alert-error">
            {fixError}
          </p>
        ) : null}
        {initialPullRequests.length === 0 ? (
          <div className="stack-sm">
            <p role="status">Chưa có Pull request nào gắn với task này.</p>
            <div>
              <strong>Branch gợi ý:</strong>{" "}
              <code data-testid="suggested-branch-name">{taskBranchName(task.number, task.title)}</code>
            </div>
            <div>
              <strong>Tiêu đề PR gợi ý:</strong>{" "}
              <code data-testid="suggested-pr-title">{taskPullRequestTitle(projectSlug, task.number, task.title)}</code>
            </div>
          </div>
        ) : (
          <ul className="list-plain stack">
            {initialPullRequests.map((pr) => {
              const safeUrl = safeGithubHtmlUrl(pr.htmlUrl);
              const statusLabel = pr.merged ? "merged" : pr.state;
              const latestReview = prReviews.find(
                (r) =>
                  (pr.repoId !== undefined ? r.repoId === pr.repoId : r.repoFullName === pr.repoFullName) &&
                  r.prNumber === pr.number,
              );
              const showReviewButton = canRequestPrReview && claudePrReviewEnabled && pr.repoId !== undefined;
              const busyThisPr = pr.repoId !== undefined && reviewBusyKey === `${pr.repoId}-${pr.number}`;
              const prKey = pr.repoId !== undefined ? `${pr.repoId}-${pr.number}` : `${pr.repoFullName}-${pr.number}`;
              const fixLoopEntry =
                pr.repoId !== undefined
                  ? fixLoops.find((fl) => fl.repoId === pr.repoId && fl.prNumber === pr.number)
                  : undefined;
              const fixLoop = fixLoopEntry?.fixLoop;
              const badgeText = fixLoop ? fixLoopBadgeLabel(fixLoop) : null;
              const selectedWorkerSlug = selectedFixWorkerByPr[prKey] ?? workers[0]?.slug ?? "";
              const canShowFixControls = Boolean(
                fixLoop?.canRequestFix &&
                  canDispatch &&
                  latestReview &&
                  latestReview.status === "completed" &&
                  latestReview.verdict === "CHANGES_REQUIRED" &&
                  !latestReview.stale,
              );
              return (
                <li key={`${pr.repoFullName}-${pr.number}`} data-testid={`task-pr-${pr.number}`} className="card stack-sm">
                  <div className="cluster-sm">
                    <strong>#{pr.number}</strong>
                    <span className="text-sm muted">{pr.repoFullName}</span>
                    <span>—</span>
                    <span>{pr.title}</span>
                    <span className="text-sm muted">
                      ({statusLabel}
                      {pr.draft ? " · draft" : ""})
                    </span>
                    {safeUrl ? (
                      <a href={safeUrl} rel="noopener noreferrer" target="_blank">
                        Mở trên GitHub
                      </a>
                    ) : null}
                    {showReviewButton ? (
                      <button
                        type="button"
                        data-testid={`claude-review-btn-${pr.number}`}
                        disabled={busyThisPr}
                        onClick={() => requestPrReview(pr.repoId!, pr.number)}
                        className="btn-secondary"
                      >
                        {busyThisPr ? "Đang gửi…" : "Claude review"}
                      </button>
                    ) : null}
                    {badgeText ? (
                      <span
                        data-testid={`pr-${pr.number}-fix-loop-badge`}
                        className={fixLoopBadgeClass(fixLoop?.status)}
                      >
                        {badgeText}
                      </span>
                    ) : null}
                  </div>
                  <div className="text-sm mt-1">
                    <code>{pr.baseRef}</code>{" "}
                    <code title={pr.baseSha}>{pr.baseSha.slice(0, 7)}</code>
                    {" ← "}
                    <code>{pr.headRef}</code>{" "}
                    <code title={pr.headSha}>{pr.headSha.slice(0, 7)}</code>
                  </div>
                  {pr.checks && pr.checks.length > 0 ? (
                    <ul data-testid={`pr-${pr.number}-checks`} className="list-compact">
                      {pr.checks.map((c) => {
                        const statusText = c.conclusion ? `${c.status} / ${c.conclusion}` : c.status;
                        const isUntrustedClaudeReview =
                          c.name === CLAUDE_REVIEW_CHECK_NAME && c.trusted !== true;
                        return (
                          <li key={c.id}>
                            <span>{c.name}</span>
                            {c.appSlug ? <span> ({c.appSlug})</span> : null}
                            <span>: {statusText}</span>
                            {isUntrustedClaudeReview ? (
                              <span
                                data-testid={`pr-${pr.number}-untrusted-check-${c.id}`}
                                className="badge badge-danger"
                              >
                                Không tin cậy (App khác)
                              </span>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                  {latestReview ? (
                    <div
                      data-testid={`pr-${pr.number}-review-box`}
                      className="card-compact text-sm mt-2 mb-2 stack-sm"
                    >
                      {latestReview.status === "queued" || latestReview.status === "running" ? (
                        <div className="cluster-sm">
                          <span data-testid={`pr-${pr.number}-review-pending`}>Đang review…</span>
                          <button
                            type="button"
                            data-testid={`pr-${pr.number}-review-reload-btn`}
                            disabled={reviewReloading}
                            onClick={reloadReviews}
                            className="btn-secondary"
                          >
                            {reviewReloading ? "Đang tải…" : "Tải lại"}
                          </button>
                        </div>
                      ) : (
                        <div className="stack-sm">
                          <div className="cluster-sm">
                            <strong data-testid={`pr-${pr.number}-review-verdict`}>
                              {latestReview.status === "failed" ? "FAILED" : latestReview.verdict}
                            </strong>
                            {latestReview.headSha ? (
                              <code title={latestReview.headSha}>{latestReview.headSha.slice(0, 7)}</code>
                            ) : null}
                            {latestReview.stale ? (
                              <span data-testid={`pr-${pr.number}-review-stale`} className="badge badge-warning">
                                Đã cũ
                              </span>
                            ) : null}
                            <button
                              type="button"
                              data-testid={`pr-${pr.number}-review-reload-btn`}
                              disabled={reviewReloading}
                              onClick={reloadReviews}
                              className="btn-secondary"
                            >
                              {reviewReloading ? "Đang tải…" : "Tải lại"}
                            </button>
                            {latestReview.status === "completed" &&
                            !latestReview.stale &&
                            latestReview.headSha !== null &&
                            !latestReview.checkRunId &&
                            !latestReview.publishedAt &&
                            canRequestPrReview &&
                            githubChecksPublishEnabled ? (
                              <button
                                type="button"
                                data-testid={`publish-check-btn-${pr.number}`}
                                disabled={publishBusyReviewId === latestReview.id}
                                onClick={() => setPublishConfirmReviewId(latestReview.id)}
                                className="btn-secondary"
                              >
                                Đăng lên GitHub
                              </button>
                            ) : null}
                          </div>
                          {latestReview.publishedAt ? (
                            <div data-testid={`pr-${pr.number}-review-published`} className="text-sm mt-1">
                              <span>Đã đăng lúc {formatDateTime(latestReview.publishedAt, timezone)}</span>
                              {(() => {
                                const safeCheckUrl = safeGithubHtmlUrl(latestReview.checkRunUrl);
                                return safeCheckUrl ? (
                                  <>
                                    {" "}
                                    <a
                                      href={safeCheckUrl}
                                      rel="noopener noreferrer"
                                      target="_blank"
                                      data-testid={`pr-${pr.number}-review-check-link`}
                                    >
                                      Xem check trên GitHub
                                    </a>
                                  </>
                                ) : null;
                              })()}
                            </div>
                          ) : null}
                          {publishConfirmReviewId === latestReview.id &&
                          latestReview.status === "completed" &&
                          !latestReview.stale &&
                          !latestReview.checkRunId &&
                          !latestReview.publishedAt &&
                          canRequestPrReview &&
                          githubChecksPublishEnabled ? (
                            <div
                              role="region"
                              aria-label="Xác nhận đăng check claude-review lên GitHub"
                              data-testid={`publish-check-confirm-${pr.number}`}
                              className="banner-warning mt-2"
                            >
                              <p className="mb-2">
                                Kết quả sẽ hiện trên PR dưới dạng check <code>claude-review</code>, không phải phê duyệt.
                              </p>
                              <div className="cluster-sm">
                                <button
                                  type="button"
                                  data-testid={`publish-check-confirm-btn-${pr.number}`}
                                  disabled={publishBusyReviewId === latestReview.id}
                                  onClick={() => publishReviewCheck(latestReview.id)}
                                  className="btn-primary"
                                >
                                  {publishBusyReviewId === latestReview.id ? "Đang đăng…" : "Xác nhận đăng"}
                                </button>
                                <button
                                  type="button"
                                  data-testid={`publish-check-cancel-btn-${pr.number}`}
                                  disabled={publishBusyReviewId === latestReview.id}
                                  onClick={() => setPublishConfirmReviewId(null)}
                                  className="btn-secondary"
                                >
                                  Hủy
                                </button>
                              </div>
                            </div>
                          ) : null}
                          <div data-testid={`pr-${pr.number}-review-disclaimer`} className="muted text-xs">
                            Kết quả tham khảo của AI, không phải phê duyệt
                          </div>
                          {latestReview.inconclusiveReason ? (
                            <div data-testid={`pr-${pr.number}-review-reason`}>
                              <strong>Lý do:</strong> {latestReview.inconclusiveReason}
                            </div>
                          ) : null}
                          {latestReview.summary ? (
                            <p data-testid={`pr-${pr.number}-review-summary`} className="pre-wrap mt-1">
                              {latestReview.summary}
                            </p>
                          ) : null}
                          {latestReview.findings.length > 0 ? (
                            <ul data-testid={`pr-${pr.number}-review-findings`}>
                              {latestReview.findings.map((f, idx) => (
                                <li key={idx}>
                                  [{f.severity}]{" "}
                                  {f.file ? `${f.file}${f.line ? `:${f.line}` : ""} — ` : ""}
                                  {f.text}
                                </li>
                              ))}
                            </ul>
                          ) : null}
                          {latestReview.acceptance.length > 0 ? (
                            <ul data-testid={`pr-${pr.number}-review-acceptance`}>
                              {latestReview.acceptance.map((a, idx) => (
                                <li key={idx}>
                                  [{a.id}] {a.result} — {a.note}
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                      )}
                    </div>
                  ) : null}
                  {canShowFixControls && latestReview ? (
                    <div
                      data-testid={`pr-${pr.number}-fix-loop-controls`}
                      className="mt-1 mb-2 stack-sm"
                    >
                      <div className="cluster-sm">
                        <select
                          name="workerSlug"
                          aria-label={`Chọn worker sửa PR #${pr.number}`}
                          data-testid={`fix-loop-worker-select-${pr.number}`}
                          value={selectedWorkerSlug}
                          onChange={(e) =>
                            setSelectedFixWorkerByPr((prev) => ({ ...prev, [prKey]: e.target.value }))
                          }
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
                          type="button"
                          data-testid={`fix-loop-request-btn-${pr.number}`}
                          disabled={fixBusyPrKey === prKey || workers.length === 0}
                          onClick={() => {
                            setFixError(null);
                            setFixConfirmPrKey(prKey);
                          }}
                          className="btn-secondary"
                        >
                          {`Gửi agent sửa (lần ${fixLoop!.attemptsUsed + 1}/${fixLoop!.maxAttempts})`}
                        </button>
                      </div>
                      {fixConfirmPrKey === prKey ? (
                        <div
                          role="region"
                          aria-label="Xác nhận gửi agent sửa"
                          data-testid={`fix-loop-confirm-${pr.number}`}
                          className="banner-warning mt-2"
                        >
                          <p className="mb-2">
                            Xác nhận gửi agent sửa (lần {fixLoop!.attemptsUsed + 1}/{fixLoop!.maxAttempts}) cho PR #
                            {pr.number} với worker <code>{selectedWorkerSlug}</code>?
                          </p>
                          <div className="cluster-sm">
                            <button
                              type="button"
                              data-testid={`fix-loop-confirm-btn-${pr.number}`}
                              disabled={fixBusyPrKey === prKey || !selectedWorkerSlug}
                              onClick={() => requestFixRun(prKey, latestReview.id, selectedWorkerSlug)}
                              className="btn-primary"
                            >
                              {fixBusyPrKey === prKey ? "Đang gửi…" : "Xác nhận gửi sửa"}
                            </button>
                            <button
                              type="button"
                              data-testid={`fix-loop-cancel-btn-${pr.number}`}
                              disabled={fixBusyPrKey === prKey}
                              onClick={() => setFixConfirmPrKey(null)}
                              className="btn-secondary"
                            >
                              Hủy
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {fixLoop?.status === "blocked" ? (
                    <div
                      data-testid={`pr-${pr.number}-fix-loop-blocked`}
                      role="status"
                      className="banner-danger text-sm mt-1 mb-2"
                    >
                      <strong>Đã hết số lần sửa tự động, cần người xử lý</strong>
                      {latestReview && latestReview.findings.length > 0 ? (
                        <ul
                          data-testid={`pr-${pr.number}-blocked-findings`}
                          className="list-compact mt-1"
                        >
                          {latestReview.findings.map((f, idx) => (
                            <li key={idx}>
                              [{f.severity}] {f.file ? `${f.file}${f.line ? `:${f.line}` : ""} — ` : ""}
                              {f.text}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <hr className="mt-4 mb-4" />

      <section aria-label="Phụ thuộc của task" data-testid="task-dependencies-section" className="stack-sm">
        <h2>Phụ thuộc ({deps.dependsOn?.length ?? 0})</h2>
        {error ? <p role="alert" className="alert-error">{error}</p> : null}

        <div>
          <h3>Phụ thuộc vào:</h3>
          {(!deps.dependsOn || deps.dependsOn.length === 0) ? (
            <p>(Không có phụ thuộc)</p>
          ) : (
            <ul>
              {deps.dependsOn.map((dep) => (
                <li key={dep.number}>
                  #{dep.number} {dep.title} ({LABELS[dep.status]})
                  {canWrite ? (
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => removeDep(dep.number)}
                      aria-label={`Gỡ phụ thuộc #${dep.number}`}
                    >
                      Gỡ
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>

        {isBlocked ? (
          <div>
            <h3 className="alert-error">Bị chặn bởi:</h3>
            <ul>
              {deps.blockedBy.map((b) => (
                <li key={b.number} className="alert-error">
                  #{b.number} {b.title} ({LABELS[b.status]})
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {deps.dependents && deps.dependents.length > 0 ? (
          <div>
            <h3>Task phụ thuộc vào task này:</h3>
            <ul>
              {deps.dependents.map((dep) => (
                <li key={dep.number}>
                  #{dep.number} {dep.title} ({LABELS[dep.status]})
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {canWrite && task.status !== "DONE" && task.status !== "CANCELLED" ? (
          <form onSubmit={onAddSubmit} aria-label={`Thêm phụ thuộc cho task #${task.number}`} className="form-inline mt-3">
            <label className="cluster-sm">
              Số task phụ thuộc:{" "}
              <input
                type="number"
                name="dependsOn"
                min={1}
                required
                aria-label="Số task phụ thuộc"
                aria-describedby={addError ? addErrorId : undefined}
                className="input-sm"
              />
            </label>
            <button type="submit" disabled={loading} className="btn-primary">
              Thêm phụ thuộc
            </button>
            {addError ? (
              <p id={addErrorId} role="alert" className="alert-error">
                {addError}
              </p>
            ) : null}
          </form>
        ) : null}
      </section>
    </div>
  );
}
