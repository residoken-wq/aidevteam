"use client";

import type { AssistedBriefResponse, Run } from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { sendJson } from "../../../lib/api-errors";
import { copyTextWithFallback } from "../../../lib/copy-block";

export function AssistedRunPanel({
  run,
  brief,
  canLinkPr,
}: {
  run: Run;
  brief: AssistedBriefResponse | null;
  canLinkPr: boolean;
}) {
  const router = useRouter();
  const briefRef = useRef<HTMLPreElement>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const [prUrl, setPrUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleCopyBrief() {
    if (!brief) return;
    const status = await copyTextWithFallback(brief.briefText, briefRef.current);
    setCopyStatus(status === "copied" ? "Đã sao chép" : status === "selected" ? "Đã chọn — nhấn Ctrl+C" : "Không thể sao chép");
  }

  async function handleLinkPr(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!prUrl.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    const res = await sendJson<Run>(
      "POST",
      `/api/runs/${encodeURIComponent(run.id)}/assisted-pr`,
      { prUrl: prUrl.trim() },
    );
    if (!res.ok) {
      setError(res.error);
      setSubmitting(false);
      return;
    }
    setSubmitting(false);
    setPrUrl("");
    router.refresh();
  }

  return (
    <section aria-label="Chế độ assisted" className="card stack" data-testid="assisted-run-panel">
      <div className="cluster-between">
        <h2>Thực thi chế độ assisted</h2>
        <span className="badge badge-info">{run.assistedTool ?? "assisted"}</span>
      </div>

      {brief ? (
        <div className="stack-sm">
          <div className="cluster-between">
            <strong>Task brief an toàn (đã lọc secret)</strong>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleCopyBrief}
              data-testid="copy-assisted-brief-btn"
            >
              {copyStatus ?? "Sao chép brief"}
            </button>
          </div>
          <pre ref={briefRef} className="code-block pre-wrap" data-testid="assisted-brief-text">
            {brief.briefText}
          </pre>
        </div>
      ) : null}

      {run.assistedPrUrl ? (
        <div className="stack-sm" data-testid="assisted-pr-linked">
          <strong>Pull Request đã gắn</strong>
          <p>
            <a href={run.assistedPrUrl} target="_blank" rel="noopener noreferrer">
              {run.assistedPrUrl}
            </a>
          </p>
        </div>
      ) : run.status === "RUNNING" && canLinkPr ? (
        <form onSubmit={handleLinkPr} className="stack-sm" data-testid="assisted-pr-form">
          <label htmlFor="assisted-pr-url">
            <strong>Gắn link Pull Request sau khi đẩy nhánh ai/*</strong>
          </label>
          <div className="form-inline-compact">
            <input
              id="assisted-pr-url"
              type="url"
              required
              value={prUrl}
              onChange={(e) => setPrUrl(e.target.value)}
              placeholder="https://github.com/owner/repo/pull/123"
              disabled={submitting}
              style={{ minWidth: "22rem" }}
            />
            <button type="submit" className="btn btn-primary btn-sm" disabled={submitting}>
              {submitting ? "Đang gắn..." : "Gắn link PR"}
            </button>
          </div>
          {error ? (
            <p role="alert" className="alert-error text-sm">
              {error}
            </p>
          ) : null}
        </form>
      ) : null}
    </section>
  );
}
