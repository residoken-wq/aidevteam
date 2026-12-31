"use client";

import type { DocsDraft, DocsDraftState } from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { sendJson } from "../../../../lib/api-errors";

export function DocsDraftGenerateForm({ slug }: { slug: string }) {
  const router = useRouter();
  const [releaseVersion, setReleaseVersion] = useState("");
  const [targetSha, setTargetSha] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    const version = releaseVersion.trim();
    const sha = targetSha.trim().toLowerCase();
    if (!/^\d+\.\d+\.\d+$/.test(version)) {
      setError("Phiên bản phát hành phải có định dạng X.Y.Z (ví dụ 1.2.0).");
      return;
    }
    if (!/^[0-9a-f]{40}$/.test(sha)) {
      setError("target_sha phải gồm đúng 40 ký tự hex viết thường.");
      return;
    }

    setSubmitting(true);
    const res = await sendJson<DocsDraft>(
      "POST",
      `/api/projects/${encodeURIComponent(slug)}/docs-drafts`,
      { releaseVersion: version, targetSha: sha },
    );
    setSubmitting(false);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    setReleaseVersion("");
    setTargetSha("");
    router.push(`/projects/${encodeURIComponent(slug)}/docs-drafts/${encodeURIComponent(res.data.id)}`);
    router.refresh();
  }

  return (
    <section className="card stack-sm" data-testid="docs-draft-generate-section">
      <h3>Sinh bản nháp</h3>
      <p className="text-sm muted">
        Trợ lý AI chỉ sinh bản nháp ở trạng thái <code>DRAFT</code> từ dữ liệu PR đã đồng bộ trong
        tổ chức; con người kiểm tra rồi mới rà soát và xuất bản. Phiên bản và target SHA phải khớp
        với một release manifest đã đăng ký của dự án.
      </p>
      <form
        onSubmit={handleSubmit}
        className="stack-sm"
        aria-label="Sinh bản nháp tài liệu phát hành"
        data-testid="docs-draft-generate-form"
      >
        <div className="grid">
          <div className="stack-xs">
            <label htmlFor="docs-draft-release-version">Phiên bản phát hành (X.Y.Z)</label>
            <input
              id="docs-draft-release-version"
              name="releaseVersion"
              type="text"
              placeholder="1.0.0"
              value={releaseVersion}
              onChange={(e) => setReleaseVersion(e.target.value)}
              disabled={submitting}
              required
            />
          </div>
          <div className="stack-xs">
            <label htmlFor="docs-draft-target-sha">Target SHA (40 ký tự hex)</label>
            <input
              id="docs-draft-target-sha"
              name="targetSha"
              type="text"
              placeholder="0123456789abcdef0123456789abcdef01234567"
              value={targetSha}
              onChange={(e) => setTargetSha(e.target.value)}
              disabled={submitting}
              required
            />
          </div>
        </div>
        <div className="cluster">
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={submitting}
            data-testid="docs-draft-generate-submit"
          >
            {submitting ? "Đang sinh bản nháp…" : "Sinh bản nháp"}
          </button>
        </div>
      </form>
      {error ? (
        <p role="alert" className="alert-error text-sm" data-testid="docs-draft-generate-error">
          {error}
        </p>
      ) : null}
    </section>
  );
}

export interface DocsDraftTransitionActionsProps {
  slug: string;
  draftId: string;
  state: DocsDraftState;
  canReview: boolean;
  canPublish: boolean;
}

export function DocsDraftTransitionActions({
  slug,
  draftId,
  state,
  canReview,
  canPublish,
}: DocsDraftTransitionActionsProps) {
  const router = useRouter();
  const [submittingAction, setSubmittingAction] = useState<"review" | "publish" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const showReview = canReview && state === "DRAFT";
  const showPublish = canPublish && state === "REVIEWED";

  if (!showReview && !showPublish) {
    return null;
  }

  async function handleTransition(action: "review" | "publish") {
    if (submittingAction !== null) return;
    setError(null);
    setSubmittingAction(action);

    const res = await sendJson<DocsDraft>(
      "POST",
      `/api/projects/${encodeURIComponent(slug)}/docs-drafts/${encodeURIComponent(draftId)}/${action}`,
      {},
    );
    setSubmittingAction(null);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    router.refresh();
  }

  return (
    <div className="stack-xs" data-testid="docs-draft-transition-actions">
      <div className="cluster">
        {showReview ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={submittingAction !== null}
            onClick={() => handleTransition("review")}
            data-testid="docs-draft-review-btn"
          >
            {submittingAction === "review" ? "Đang cập nhật…" : "Đánh dấu đã rà soát"}
          </button>
        ) : null}
        {showPublish ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={submittingAction !== null}
            onClick={() => handleTransition("publish")}
            data-testid="docs-draft-publish-btn"
          >
            {submittingAction === "publish" ? "Đang xuất bản…" : "Xuất bản"}
          </button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="alert-error text-sm" data-testid="docs-draft-transition-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
