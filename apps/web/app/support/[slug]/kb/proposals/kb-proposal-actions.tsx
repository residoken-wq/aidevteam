"use client";

import type { SupportKbProposalRecord } from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { sendJson } from "../../../../../lib/api-errors";

export interface KbProposalReviewActionsProps {
  productId: string;
  proposalId: string;
  isSelfCreated: boolean;
  isStale: boolean;
}

export function KbProposalReviewActions({
  productId,
  proposalId,
  isSelfCreated,
  isStale,
}: KbProposalReviewActionsProps) {
  const router = useRouter();
  const [confirmAction, setConfirmAction] = useState<"approve" | "reject" | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function executeAction(action: "approve" | "reject") {
    setSubmitting(true);
    setError(null);

    const r = await sendJson<SupportKbProposalRecord>(
      "POST",
      `/api/support/products/${encodeURIComponent(productId)}/kb/proposals/${encodeURIComponent(proposalId)}/${action}`,
      {},
    );

    setSubmitting(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }

    setConfirmAction(null);
    router.refresh();
  }

  const approveDisabled = submitting || isSelfCreated || isStale;
  const rejectDisabled = submitting || isSelfCreated;

  return (
    <div className="stack-xs" data-testid={`proposal-actions-${proposalId}`}>
      {isSelfCreated ? (
        <p className="text-sm muted" data-testid={`proposal-self-review-reason-${proposalId}`}>
          Không thể tự duyệt hoặc tự từ chối đề xuất của chính mình (nguyên tắc bốn mắt).
        </p>
      ) : null}

      <div className="cluster">
        <button
          type="button"
          className="btn-primary"
          disabled={approveDisabled}
          onClick={() => setConfirmAction("approve")}
          data-testid={`proposal-approve-btn-${proposalId}`}
        >
          Duyệt đề xuất
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={rejectDisabled}
          onClick={() => setConfirmAction("reject")}
          data-testid={`proposal-reject-btn-${proposalId}`}
        >
          Từ chối
        </button>
      </div>

      {confirmAction !== null ? (
        <div
          role="region"
          aria-label="Xác nhận xử lý đề xuất"
          className="card stack-xs"
          data-testid={`proposal-confirm-box-${proposalId}`}
        >
          <p className="text-sm">
            {confirmAction === "approve"
              ? "Xác nhận duyệt đề xuất này? (Lưu ý: duyệt đề xuất không tự sửa tài liệu KB; bạn vẫn cần soạn revision mới theo quy trình P8-03A.)"
              : "Xác nhận từ chối đề xuất này? Thao tác không thể hoàn tác."}
          </p>
          <div className="cluster">
            <button
              type="button"
              className="btn-primary"
              disabled={submitting}
              onClick={() => executeAction(confirmAction)}
              data-testid={`proposal-confirm-submit-${proposalId}`}
            >
              {submitting ? "Đang xử lý…" : "Xác nhận"}
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={submitting}
              onClick={() => setConfirmAction(null)}
              data-testid={`proposal-confirm-cancel-${proposalId}`}
            >
              Huỷ
            </button>
          </div>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="banner-error" data-testid={`proposal-action-error-${proposalId}`}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
