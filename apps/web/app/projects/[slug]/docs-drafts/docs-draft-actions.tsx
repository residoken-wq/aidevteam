"use client";

import type { DocPublishBlockedReason, DocsDraft } from "@aidevteam/contracts";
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

/** Reasons `publishBlocked` may carry, in words. The two self-review codes cannot come up: the server refuses first. */
const PUBLISH_BLOCKED_TEXT: Record<DocPublishBlockedReason, string> = {
  review_missing: "Tài liệu chưa có lượt rà soát hợp lệ.",
  review_for_stale_digest: "Nội dung đã đổi sau lượt rà soát, cần rà soát lại.",
  self_review_only: "Tài liệu mới chỉ được chính tác giả rà soát.",
  changes_requested_latest: "Người rà soát đang yêu cầu chỉnh sửa.",
  version_not_deployed:
    "Hệ thống chưa có bằng chứng bản phát hành này đã được triển khai lên production. Lượt duyệt production không được tính là đã triển khai.",
  target_sha_mismatch: "Commit đã triển khai không khớp target SHA của tài liệu.",
  reviewer_not_eligible: "Người đã rà soát không còn quyền rà soát trong tổ chức, cần người khác rà soát lại.",
  self_review_exception_invalid: "Không áp dụng ngoại lệ tự duyệt.",
};

export interface DocsDraftActionState {
  visible: boolean;
  /** Empty when the button can be used. */
  reasons: string[];
}

/** What the viewer can do now. A hint for the UI only: the server checks everything again. */
export function docsDraftActions(
  draft: DocsDraft,
  viewer: { githubUserId: number | null; canReview: boolean; canPublish: boolean },
): { review: DocsDraftActionState; publish: DocsDraftActionState } {
  const isAuthor = draft.authors.some((a) => a.githubUserId === viewer.githubUserId);
  const reviewed = draft.state === "REVIEWED" && draft.review?.current === true;
  const open = draft.publication === null;

  const reviewReasons: string[] = [];
  if (isAuthor) reviewReasons.push("Bạn là tác giả của tài liệu này nên không được tự rà soát.");
  if (draft.contentDigest === null) {
    reviewReasons.push("Chưa có release manifest nào khớp phiên bản và target SHA của tài liệu.");
  }

  const publishReasons = (draft.publishBlocked ?? []).map((code) => PUBLISH_BLOCKED_TEXT[code]);
  if (isAuthor) publishReasons.unshift("Bạn là tác giả của tài liệu này nên không được tự xuất bản.");

  return {
    review: { visible: viewer.canReview && open && !reviewed, reasons: reviewReasons },
    publish: { visible: viewer.canPublish && open && reviewed, reasons: publishReasons },
  };
}

export interface DocsDraftTransitionActionsProps {
  slug: string;
  draft: DocsDraft;
  viewerGithubUserId: number | null;
  canReview: boolean;
  canPublish: boolean;
}

export function DocsDraftTransitionActions({
  slug,
  draft,
  viewerGithubUserId,
  canReview,
  canPublish,
}: DocsDraftTransitionActionsProps) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { review, publish } = docsDraftActions(draft, {
    githubUserId: viewerGithubUserId,
    canReview,
    canPublish,
  });
  // The two are never visible together: publishing needs a current review, reviewing needs its absence.
  const action = review.visible ? "review" : publish.visible ? "publish" : null;
  if (action === null) return null;
  const { reasons } = action === "review" ? review : publish;

  async function handleTransition() {
    if (submitting || action === null) return;
    setError(null);
    setSubmitting(true);

    const res = await sendJson<DocsDraft>(
      "POST",
      `/api/projects/${encodeURIComponent(slug)}/docs-drafts/${encodeURIComponent(draft.id)}/${action}`,
      action === "review" ? { contentDigest: draft.contentDigest } : {},
    );
    setSubmitting(false);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    router.refresh();
  }

  const label =
    action === "review"
      ? submitting
        ? "Đang cập nhật…"
        : "Đánh dấu đã rà soát"
      : submitting
        ? "Đang xuất bản…"
        : "Xuất bản";

  return (
    <div className="stack-xs" data-testid="docs-draft-transition-actions">
      <div className="cluster">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={submitting || reasons.length > 0}
          aria-describedby={reasons.length > 0 ? "docs-draft-action-reasons" : undefined}
          onClick={handleTransition}
          data-testid={`docs-draft-${action}-btn`}
        >
          {label}
        </button>
      </div>
      {reasons.length > 0 ? (
        <ul id="docs-draft-action-reasons" className="text-sm muted" data-testid="docs-draft-action-reasons">
          {reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="alert-error text-sm" data-testid="docs-draft-transition-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
