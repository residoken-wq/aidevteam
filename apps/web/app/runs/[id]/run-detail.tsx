import type { Run, RunPatchProposal } from "@aidevteam/contracts";
import Link from "next/link";
import type { ReactNode } from "react";
import { ASSISTED_RUN_REFRESH_MS, RUN_REFRESH_MS } from "../../../lib/auto-refresh";
import { getRunErrorMeta, getRunStatusMeta, runStatusBadgeClass } from "../../../lib/run-status";
import { CancelRunButton } from "./cancel-button";
import { PatchActions } from "./patch-actions";
import { buildPatchFileName, diffLineClass, isLongPatch, parseDiffLines } from "./patch-diff";
import { RefreshRunButton } from "./refresh-button";

export function formatAgentConfigVersion(v: Run["agentConfigVersion"] | undefined): string {
  if (!v) return "Không có dữ liệu";
  return `v${v.version} · ${v.model ?? "(mặc định)"}`;
}

export function RunDetail({
  run,
  canCancel,
  patchProposals = [],
  agent = null,
  assisted = null,
}: {
  run: Run;
  canCancel: boolean;
  patchProposals?: RunPatchProposal[];
  /** SDK-2a: live panel: timeline + approval queue for sdk_agent runs, milestones for remote_coding runs. */
  agent?: ReactNode;
  /** MO-16C: assisted run brief + PR link panel. */
  assisted?: ReactNode;
}) {
  const statusMeta = getRunStatusMeta(run.status);
  const errorMeta = run.errorCode ? getRunErrorMeta(run.errorCode) : null;
  const taskHref = `/projects/${encodeURIComponent(run.projectSlug)}/tasks/${run.taskNumber}`;
  const contractHref = `${taskHref}/contract`;

  return (
    <div className="stack">
      <p className="cluster">
        <Link href={`/projects/${encodeURIComponent(run.projectSlug)}/tasks`}>← Task dự án</Link>
        {" · "}
        <Link href={`${taskHref}/runs`}>Lịch sử chạy task #{run.taskNumber}</Link>
      </p>

      <h1>
        Lượt chạy #{run.attempt} — Task #{run.taskNumber} ({run.projectSlug})
      </h1>

      <section aria-label="Kết quả và việc tiếp theo" className="card stack-sm" data-testid="run-outcome-card">
        <div className="cluster-between">
          <h2>Kết quả &amp; việc tiếp theo</h2>
          <span className={runStatusBadgeClass(statusMeta.tone)}>{statusMeta.label}</span>
        </div>

        {run.status === "QUEUED" || run.status === "RUNNING" ? (
          <>
            <p className="muted">{statusMeta.hint}</p>
            <div className="cluster-sm">
              <RefreshRunButton
                intervalMs={run.executionMode === "assisted" ? ASSISTED_RUN_REFRESH_MS : RUN_REFRESH_MS}
              />
              <Link href={taskHref} className="btn btn-ghost btn-sm">
                Về task
              </Link>
            </div>
          </>
        ) : run.status === "SUCCEEDED" ? (
          <>
            <p className="muted">{statusMeta.hint}</p>
            {run.outputSummary ? (
              <div className="card-subtle pre-wrap">{run.outputSummary}</div>
            ) : null}
            <div className="cluster-sm">
              <Link href={taskHref} className="btn btn-primary btn-sm">
                Về task
              </Link>
            </div>
          </>
        ) : run.status === "FAILED" || run.status === "INTERRUPTED" ? (
          <>
            {errorMeta ? (
              <div className={run.status === "FAILED" ? "banner-danger stack-sm" : "banner-warning stack-sm"}>
                <p>
                  <strong>{errorMeta.message}</strong>
                </p>
                <p className="text-sm">{errorMeta.suggestion}</p>
                <p className="text-xs muted">
                  Mã lỗi: <code>{errorMeta.code}</code>
                </p>
              </div>
            ) : (
              <div className={run.status === "FAILED" ? "banner-danger stack-sm" : "banner-warning stack-sm"}>
                <p>{statusMeta.hint}</p>
                {run.outputSummary ? <p className="pre-wrap text-sm">{run.outputSummary}</p> : null}
              </div>
            )}
            <div className="cluster-sm">
              <Link href={contractHref} className="btn btn-secondary btn-sm">
                Sửa hợp đồng
              </Link>
              <Link href={taskHref} className="btn btn-primary btn-sm">
                Giao lại
              </Link>
            </div>
          </>
        ) : (
          <>
            <p className="muted">{statusMeta.hint}</p>
            <div className="cluster-sm">
              <Link href={taskHref} className="btn btn-secondary btn-sm">
                Về task
              </Link>
            </div>
          </>
        )}
      </section>

      <section aria-label="Thông tin lượt chạy" className="card">
        <dl>
          <dt>ID</dt>
          <dd>
            <code>{run.id}</code>
          </dd>
          <dt>Trạng thái</dt>
          <dd data-testid="run-status">
            <span className={runStatusBadgeClass(statusMeta.tone)}>{statusMeta.label}</span>{" "}
            <code className="text-xs muted">{run.status}</code>
          </dd>
          <dt>Worker</dt>
          <dd data-testid="run-worker">
            {run.workerSlug ?? (run.executionMode === "assisted" ? `assisted (${run.assistedTool ?? "—"})` : "—")}
          </dd>
          <dt>Cấu hình agent</dt>
          <dd data-testid="run-agent-config-version">
            {formatAgentConfigVersion(run.agentConfigVersion)}
          </dd>
          <dt>Lần thử (attempt)</dt>
          <dd data-testid="run-attempt" className="tabular-nums">
            #{run.attempt}
          </dd>
          <dt>Xếp hàng lúc</dt>
          <dd>{run.queuedAt}</dd>
          <dt>Bắt đầu lúc</dt>
          <dd>{run.startedAt ?? "—"}</dd>
          <dt>Kết thúc lúc</dt>
          <dd>{run.finishedAt ?? "—"}</dd>
          <dt>Mã lỗi</dt>
          <dd data-testid="run-error-code">
            {errorMeta ? (
              <span>
                {errorMeta.isKnown ? `${errorMeta.message} ` : ""}
                <code className="text-xs muted">{errorMeta.code}</code>
              </span>
            ) : (
              "—"
            )}
          </dd>
          {run.retryOf ? (
            <>
              <dt>Thử lại</dt>
              <dd data-testid="run-retry-info">
                Lần thử lại thứ {run.retryCount}{" "}
                (từ <Link href={`/runs/${encodeURIComponent(run.retryOf)}`}>lượt chạy trước</Link>)
              </dd>
            </>
          ) : null}
          {run.deadLetterReason === "max_retries" ? (
            <>
              <dt>Trạng thái thử lại</dt>
              <dd data-testid="run-dead-letter">Đã ngừng thử lại: hết lượt</dd>
            </>
          ) : run.deadLetterReason === "circuit_open" ? (
            <>
              <dt>Trạng thái thử lại</dt>
              <dd data-testid="run-dead-letter">Đã ngừng thử lại: worker lỗi liên tiếp</dd>
            </>
          ) : null}
        </dl>
      </section>

      {canCancel ? <CancelRunButton runId={run.id} /> : null}

      {assisted}

      {agent}

      <section aria-label="Kết quả tóm tắt">
        <h2>Kết quả tóm tắt</h2>
        <div data-testid="run-summary" className="pre-wrap card-compact">
          {run.outputSummary ?? "(không có)"}
        </div>
      </section>

      <section aria-label="Log lượt chạy">
        <details>
          <summary>Log chi tiết</summary>
          <pre data-testid="run-log" className="code-block">
            {run.log ?? "(không có log)"}
          </pre>
        </details>
      </section>

      {patchProposals.length > 0 ? (
        <section aria-label="Patch agent đề xuất" className="card stack" data-testid="run-patch-proposals">
          <h2>Patch agent đề xuất</h2>
          <p className="muted">Patch do AI đề xuất, cần người đọc kỹ trước khi áp dụng.</p>
          {patchProposals.map((proposal, index) => {
            const fileName = buildPatchFileName(run.id, index + 1);
            const lines = parseDiffLines(proposal.patch);
            const long = isLongPatch(proposal.patch);
            return (
              <article key={proposal.id} className="card-subtle stack-sm" data-testid="run-patch-proposal-item">
                {proposal.redacted ? (
                  <div role="alert" className="banner-warning" data-testid="patch-redacted-warning">
                    Một số dòng giống secret đã được che; patch có thể không áp dụng nguyên vẹn
                  </div>
                ) : null}

                <p className="pre-wrap" data-testid="patch-summary">
                  {proposal.summary}
                </p>

                {proposal.touchedPaths.length > 0 ? (
                  <div className="stack-sm">
                    <span className="text-xs muted">File đề xuất sửa ({proposal.touchedPaths.length}):</span>
                    <ul className="cluster-sm">
                      {proposal.touchedPaths.map((p) => (
                        <li key={p}>
                          <code>{p}</code>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {proposal.notes.length > 0 ? (
                  <div className="stack-sm">
                    <span className="text-xs muted">Ghi chú:</span>
                    <ul>
                      {proposal.notes.map((note, noteIdx) => (
                        <li key={`${proposal.id}-note-${noteIdx}`} className="text-sm">
                          {note}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <PatchActions
                  patch={proposal.patch}
                  fileName={fileName}
                  diffElementId={`patch-diff-${proposal.id}`}
                />

                <ol className="text-xs muted">
                  <li>
                    Lưu file <code>{fileName}</code>
                  </li>
                  <li>
                    Chạy <code>git apply --check {fileName}</code> rồi <code>git apply {fileName}</code> trong repo
                  </li>
                </ol>

                <details open={!long}>
                  <summary>Nội dung patch ({lines.length} dòng)</summary>
                  <pre id={`patch-diff-${proposal.id}`} data-testid="patch-diff" className="code-block diff-block">
                    {lines.map((line, lineIdx) => (
                      <span key={`${proposal.id}-line-${lineIdx}`} className={diffLineClass(line.kind)}>
                        {line.text}
                        {"\n"}
                      </span>
                    ))}
                  </pre>
                </details>
              </article>
            );
          })}
        </section>
      ) : null}
    </div>
  );
}
