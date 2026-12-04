"use client";

import {
  CLAUDE_REVIEW_CHECK_NAME,
  safeGithubHtmlUrl,
  taskBranchName,
  taskPullRequestTitle,
  type FixLoopState,
  type PrReview,
  type Run,
  type Task,
  type TaskDependencies,
  type TaskPrFixLoop,
  type TaskPrReviewsResponse,
  type TaskPullRequest,
  type TaskStatus,
} from "@aidevteam/contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { sendJson } from "../../../../../lib/api-errors";

const LABELS: Record<TaskStatus, string> = {
  BACKLOG: "Backlog",
  TODO: "Cần làm",
  IN_PROGRESS: "Đang làm",
  IN_REVIEW: "Đang review",
  DONE: "Hoàn thành",
  CANCELLED: "Đã hủy",
};
const PRIORITY: Record<Task["priority"], string> = { low: "Thấp", medium: "Trung bình", high: "Cao" };

function formatDateTimeVi(iso: string): string {
  try {
    return new Date(iso).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  } catch {
    return iso;
  }
}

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
  initialPublishConfirmReviewId = null,
  initialFixConfirmPrKey = null,
  canWrite,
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
  workers?: Array<{ slug: string; name: string }>;
  initialPublishConfirmReviewId?: string | null;
  initialFixConfirmPrKey?: string | null;
  canWrite: boolean;
}) {
  const router = useRouter();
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
    <div>
      <div>
        <strong>Trạng thái:</strong> {LABELS[task.status]}{" "}
        {isBlocked ? (
          <span
            data-testid={`task-${task.number}-blocked`}
            style={{
              marginLeft: "0.5rem",
              padding: "0.1rem 0.35rem",
              backgroundColor: "#fee",
              color: "#c00",
              border: "1px solid #c00",
              borderRadius: "3px",
              fontSize: "0.85rem",
              fontWeight: "bold",
            }}
          >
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
        <div style={{ marginTop: "0.5rem" }}>
          <strong>Mô tả:</strong>
          <p style={{ whiteSpace: "pre-wrap" }}>{task.description}</p>
        </div>
      ) : null}
      {task.cancelReason ? (
        <div>
          <strong>Lý do hủy:</strong> {task.cancelReason}
        </div>
      ) : null}
      <div style={{ marginTop: "0.5rem" }}>
        <Link href={`/projects/${encodeURIComponent(projectSlug)}/tasks/${task.number}/runs`}>Lịch sử chạy</Link>
      </div>

      <hr style={{ margin: "1rem 0" }} />

      <section aria-label="Pull request" data-testid="task-pull-requests-section">
        <h2>Pull request</h2>
        {reviewError ? (
          <p role="alert" style={{ color: "#c00" }}>
            {reviewError}
          </p>
        ) : null}
        {fixError ? (
          <p role="alert" style={{ color: "#c00" }}>
            {fixError}
          </p>
        ) : null}
        {initialPullRequests.length === 0 ? (
          <div>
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
          <ul>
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
                <li key={`${pr.repoFullName}-${pr.number}`} data-testid={`task-pr-${pr.number}`}>
                  <div>
                    <strong>#{pr.number}</strong>{" "}
                    <span style={{ fontSize: "0.85em", color: "#57606a" }}>{pr.repoFullName}</span>
                    {" — "}
                    <span>{pr.title}</span>{" "}
                    <span style={{ fontSize: "0.85em", color: "#57606a" }}>
                      ({statusLabel}
                      {pr.draft ? " · draft" : ""})
                    </span>
                    {safeUrl ? (
                      <>
                        {" "}
                        <a href={safeUrl} rel="noopener noreferrer" target="_blank">
                          Mở trên GitHub
                        </a>
                      </>
                    ) : null}
                    {showReviewButton ? (
                      <>
                        {" "}
                        <button
                          type="button"
                          data-testid={`claude-review-btn-${pr.number}`}
                          disabled={busyThisPr}
                          onClick={() => requestPrReview(pr.repoId!, pr.number)}
                        >
                          {busyThisPr ? "Đang gửi…" : "Claude review"}
                        </button>
                      </>
                    ) : null}
                    {badgeText ? (
                      <>
                        {" "}
                        <span
                          data-testid={`pr-${pr.number}-fix-loop-badge`}
                          style={{
                            padding: "0.1rem 0.4rem",
                            borderRadius: "3px",
                            fontSize: "0.85em",
                            border: "1px solid #d0d7de",
                            backgroundColor:
                              fixLoop?.status === "passed"
                                ? "#dafbe1"
                                : fixLoop?.status === "blocked"
                                  ? "#ffebe9"
                                  : fixLoop?.status === "needs_human"
                                    ? "#fff8c5"
                                    : "#f6f8fa",
                          }}
                        >
                          {badgeText}
                        </span>
                      </>
                    ) : null}
                  </div>
                  <div style={{ fontSize: "0.9em", marginTop: "0.15rem" }}>
                    <code>{pr.baseRef}</code>{" "}
                    <code title={pr.baseSha}>{pr.baseSha.slice(0, 7)}</code>
                    {" ← "}
                    <code>{pr.headRef}</code>{" "}
                    <code title={pr.headSha}>{pr.headSha.slice(0, 7)}</code>
                  </div>
                  {pr.checks && pr.checks.length > 0 ? (
                    <ul
                      data-testid={`pr-${pr.number}-checks`}
                      style={{ margin: "0.25rem 0", paddingLeft: "1.2rem", fontSize: "0.85em" }}
                    >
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
                                style={{
                                  marginLeft: "0.35rem",
                                  padding: "0.05rem 0.3rem",
                                  backgroundColor: "#ffebe9",
                                  color: "#cf222e",
                                  border: "1px solid #cf222e",
                                  borderRadius: "3px",
                                  fontWeight: 600,
                                }}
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
                      style={{
                        marginTop: "0.4rem",
                        marginBottom: "0.5rem",
                        padding: "0.5rem",
                        border: "1px solid #d0d7de",
                        borderRadius: "4px",
                        fontSize: "0.9em",
                      }}
                    >
                      {latestReview.status === "queued" || latestReview.status === "running" ? (
                        <div>
                          <span data-testid={`pr-${pr.number}-review-pending`}>Đang review…</span>{" "}
                          <button
                            type="button"
                            data-testid={`pr-${pr.number}-review-reload-btn`}
                            disabled={reviewReloading}
                            onClick={reloadReviews}
                          >
                            {reviewReloading ? "Đang tải…" : "Tải lại"}
                          </button>
                        </div>
                      ) : (
                        <div>
                          <div>
                            <strong data-testid={`pr-${pr.number}-review-verdict`}>
                              {latestReview.status === "failed" ? "FAILED" : latestReview.verdict}
                            </strong>{" "}
                            {latestReview.headSha ? (
                              <code title={latestReview.headSha}>{latestReview.headSha.slice(0, 7)}</code>
                            ) : null}{" "}
                            {latestReview.stale ? (
                              <span
                                data-testid={`pr-${pr.number}-review-stale`}
                                style={{
                                  padding: "0.1rem 0.35rem",
                                  backgroundColor: "#fff8c5",
                                  border: "1px solid #d4a72c",
                                  borderRadius: "3px",
                                  fontSize: "0.85em",
                                }}
                              >
                                Đã cũ
                              </span>
                            ) : null}{" "}
                            <button
                              type="button"
                              data-testid={`pr-${pr.number}-review-reload-btn`}
                              disabled={reviewReloading}
                              onClick={reloadReviews}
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
                              <>
                                {" "}
                                <button
                                  type="button"
                                  data-testid={`publish-check-btn-${pr.number}`}
                                  disabled={publishBusyReviewId === latestReview.id}
                                  onClick={() => setPublishConfirmReviewId(latestReview.id)}
                                >
                                  Đăng lên GitHub
                                </button>
                              </>
                            ) : null}
                          </div>
                          {latestReview.publishedAt ? (
                            <div data-testid={`pr-${pr.number}-review-published`} style={{ marginTop: "0.25rem", fontSize: "0.9em" }}>
                              <span>Đã đăng lúc {formatDateTimeVi(latestReview.publishedAt)}</span>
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
                              style={{
                                marginTop: "0.4rem",
                                padding: "0.5rem",
                                border: "1px solid #d4a72c",
                                backgroundColor: "#fff8c5",
                                borderRadius: "4px",
                              }}
                            >
                              <p style={{ margin: "0 0 0.4rem 0" }}>
                                Kết quả sẽ hiện trên PR dưới dạng check <code>claude-review</code>, không phải phê duyệt.
                              </p>
                              <button
                                type="button"
                                data-testid={`publish-check-confirm-btn-${pr.number}`}
                                disabled={publishBusyReviewId === latestReview.id}
                                onClick={() => publishReviewCheck(latestReview.id)}
                              >
                                {publishBusyReviewId === latestReview.id ? "Đang đăng…" : "Xác nhận đăng"}
                              </button>{" "}
                              <button
                                type="button"
                                data-testid={`publish-check-cancel-btn-${pr.number}`}
                                disabled={publishBusyReviewId === latestReview.id}
                                onClick={() => setPublishConfirmReviewId(null)}
                              >
                                Hủy
                              </button>
                            </div>
                          ) : null}
                          <div data-testid={`pr-${pr.number}-review-disclaimer`} style={{ color: "#57606a", fontSize: "0.85em" }}>
                            Kết quả tham khảo của AI, không phải phê duyệt
                          </div>
                          {latestReview.inconclusiveReason ? (
                            <div data-testid={`pr-${pr.number}-review-reason`}>
                              <strong>Lý do:</strong> {latestReview.inconclusiveReason}
                            </div>
                          ) : null}
                          {latestReview.summary ? (
                            <p data-testid={`pr-${pr.number}-review-summary`} style={{ margin: "0.25rem 0", whiteSpace: "pre-wrap" }}>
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
                      style={{ marginTop: "0.35rem", marginBottom: "0.4rem" }}
                    >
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
                      </select>{" "}
                      <button
                        type="button"
                        data-testid={`fix-loop-request-btn-${pr.number}`}
                        disabled={fixBusyPrKey === prKey || workers.length === 0}
                        onClick={() => {
                          setFixError(null);
                          setFixConfirmPrKey(prKey);
                        }}
                      >
                        {`Gửi agent sửa (lần ${fixLoop!.attemptsUsed + 1}/${fixLoop!.maxAttempts})`}
                      </button>
                      {fixConfirmPrKey === prKey ? (
                        <div
                          role="region"
                          aria-label="Xác nhận gửi agent sửa"
                          data-testid={`fix-loop-confirm-${pr.number}`}
                          style={{
                            marginTop: "0.4rem",
                            padding: "0.5rem",
                            border: "1px solid #d4a72c",
                            backgroundColor: "#fff8c5",
                            borderRadius: "4px",
                          }}
                        >
                          <p style={{ margin: "0 0 0.4rem 0" }}>
                            Xác nhận gửi agent sửa (lần {fixLoop!.attemptsUsed + 1}/{fixLoop!.maxAttempts}) cho PR #
                            {pr.number} với worker <code>{selectedWorkerSlug}</code>?
                          </p>
                          <button
                            type="button"
                            data-testid={`fix-loop-confirm-btn-${pr.number}`}
                            disabled={fixBusyPrKey === prKey || !selectedWorkerSlug}
                            onClick={() => requestFixRun(prKey, latestReview.id, selectedWorkerSlug)}
                          >
                            {fixBusyPrKey === prKey ? "Đang gửi…" : "Xác nhận gửi sửa"}
                          </button>{" "}
                          <button
                            type="button"
                            data-testid={`fix-loop-cancel-btn-${pr.number}`}
                            disabled={fixBusyPrKey === prKey}
                            onClick={() => setFixConfirmPrKey(null)}
                          >
                            Hủy
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {fixLoop?.status === "blocked" ? (
                    <div
                      data-testid={`pr-${pr.number}-fix-loop-blocked`}
                      role="status"
                      style={{
                        marginTop: "0.35rem",
                        marginBottom: "0.5rem",
                        padding: "0.5rem",
                        border: "1px solid #cf222e",
                        backgroundColor: "#ffebe9",
                        borderRadius: "4px",
                        fontSize: "0.9em",
                      }}
                    >
                      <strong>Đã hết số lần sửa tự động, cần người xử lý</strong>
                      {latestReview && latestReview.findings.length > 0 ? (
                        <ul
                          data-testid={`pr-${pr.number}-blocked-findings`}
                          style={{ margin: "0.25rem 0 0 0", paddingLeft: "1.2rem" }}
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

      <hr style={{ margin: "1rem 0" }} />

      <section aria-label="Phụ thuộc của task" data-testid="task-dependencies-section">
        <h2>Phụ thuộc ({deps.dependsOn?.length ?? 0})</h2>
        {error ? <p role="alert" style={{ color: "#c00" }}>{error}</p> : null}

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
                      style={{ marginLeft: "0.5rem" }}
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
            <h3 style={{ color: "#c00" }}>Bị chặn bởi:</h3>
            <ul>
              {deps.blockedBy.map((b) => (
                <li key={b.number} style={{ color: "#c00" }}>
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
          <form onSubmit={onAddSubmit} aria-label={`Thêm phụ thuộc cho task #${task.number}`} style={{ marginTop: "1rem" }}>
            <label>
              Số task phụ thuộc:{" "}
              <input
                type="number"
                name="dependsOn"
                min={1}
                required
                aria-label="Số task phụ thuộc"
                style={{ width: "5rem" }}
              />
            </label>{" "}
            <button type="submit" disabled={loading}>
              Thêm phụ thuộc
            </button>
            {addError ? (
              <p role="alert" style={{ color: "#c00", margin: "0.25rem 0" }}>
                {addError}
              </p>
            ) : null}
          </form>
        ) : null}
      </section>
    </div>
  );
}
