"use client";

import {
  SUPPORT_FEEDBACK_VERIFICATION_METHODS,
  SUPPORT_FIX_VERIFICATION_REASON_MAX_CHARS,
  type SupportFeedbackVerificationMethod,
  type SupportFixVerificationInvalidReason,
  type SupportTicketEligibleRelease,
  type SupportTicketFixVerificationCreateInput,
  type SupportTicketFixVerificationCreateResponse,
  type SupportTicketFixVerificationGetResponse,
} from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { sendJson } from "../../../../lib/api-errors";
import { ConfirmDialog } from "../../../../lib/confirm-dialog";
import { formatUtcAndVn } from "../../support-views";

export const NO_ELIGIBLE_RELEASES_MESSAGE =
  "Chưa có bản ghi deploy cho phiên bản nào của môi trường này.";

export const FIX_VERIFICATION_EVENT = "support-ticket:fix-verification-changed";

export const VERIFICATION_METHOD_LABELS: Record<SupportFeedbackVerificationMethod, string> = {
  uat: "UAT (uat)",
  smoke: "Smoke test (smoke)",
  user_confirmed: "Người dùng xác nhận (user_confirmed)",
};

export const FIX_VERIFICATION_INVALID_REASON_LABELS: Record<
  SupportFixVerificationInvalidReason,
  string
> = {
  not_fixed: "Đã có quyết định mới hơn là chưa sửa xong hoặc ticket đã được mở lại.",
  deployment_withdrawn: "Bản deploy gắn với xác nhận này đã bị rút lại (withdrawn).",
  older_release_deployed: "Bản đang chạy là phiên bản cũ hơn bản đã được xác nhận.",
  verification_before_deploy: "Thời điểm xác nhận sớm hơn thời điểm deploy.",
};

export async function submitFixVerification(
  productId: string,
  ticketId: string,
  body: SupportTicketFixVerificationCreateInput,
) {
  return sendJson<SupportTicketFixVerificationCreateResponse>(
    "POST",
    `/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(ticketId)}/fix-verification`,
    body,
  );
}

export function dispatchFixVerificationChanged(productId: string, ticketId: string): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  window.dispatchEvent(
    new CustomEvent(FIX_VERIFICATION_EVENT, {
      detail: { productId, ticketId },
    }),
  );
}

export interface TicketFixVerificationActionsProps {
  productId: string;
  ticketId: string;
  initialData?: SupportTicketFixVerificationGetResponse | null;
  initialUnavailable?: boolean;
  canVerify?: boolean;
  timezone?: string | null;
}

export function TicketFixVerificationActions({
  productId,
  ticketId,
  initialData = null,
  initialUnavailable = false,
  canVerify = false,
  timezone,
}: TicketFixVerificationActionsProps) {
  const router = useRouter();
  const releaseId = useId();
  const methodId = useId();
  const reasonId = useId();
  const errorId = useId();

  const [data, setData] = useState<SupportTicketFixVerificationGetResponse | null>(initialData);
  const [selectedReleaseId, setSelectedReleaseId] = useState<string>(
    initialData?.eligible_releases[0]?.product_release_id ?? "",
  );
  const [method, setMethod] = useState<SupportFeedbackVerificationMethod>("uat");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setData(initialData);
    const releases = initialData?.eligible_releases ?? [];
    setSelectedReleaseId((prev) =>
      releases.some((r) => r.product_release_id === prev)
        ? prev
        : (releases[0]?.product_release_id ?? ""),
    );
  }, [initialData]);

  const eligibleReleases: readonly SupportTicketEligibleRelease[] =
    data?.eligible_releases ?? [];
  const selectedRelease =
    eligibleReleases.find((r) => r.product_release_id === selectedReleaseId) ?? null;

  async function executeConfirmFixed() {
    if (!selectedRelease || submitting) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);

    const r = await submitFixVerification(productId, ticketId, {
      outcome: "fixed",
      product_release_id: selectedRelease.product_release_id,
      method,
    });
    setSubmitting(false);
    setConfirmOpen(false);

    if (!r.ok) {
      setError(r.error);
      return;
    }

    setData((prev) => ({
      ticket_id: r.data.ticket_id,
      latest: r.data.verification,
      effective: r.data.effective,
      invalid_reason: r.data.invalid_reason,
      eligible_releases: prev?.eligible_releases ?? [],
      requiresHuman: true,
    }));
    setNotice(
      `Đã xác nhận lỗi được sửa ở phiên bản ${r.data.verification.release_version ?? ""}.`,
    );
    dispatchFixVerificationChanged(productId, ticketId);
    router.refresh();
  }

  async function executeNotFixed() {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);

    const trimmedReason = reason.trim();
    const r = await submitFixVerification(productId, ticketId, {
      outcome: "not_fixed",
      ...(trimmedReason.length > 0 ? { reason: trimmedReason } : {}),
    });
    setSubmitting(false);

    if (!r.ok) {
      setError(r.error);
      return;
    }

    setReason("");
    setData((prev) => ({
      ticket_id: r.data.ticket_id,
      latest: r.data.verification,
      effective: r.data.effective,
      invalid_reason: r.data.invalid_reason,
      eligible_releases: prev?.eligible_releases ?? [],
      requiresHuman: true,
    }));
    setNotice("Đã ghi nhận kết quả: chưa sửa xong.");
    dispatchFixVerificationChanged(productId, ticketId);
    router.refresh();
  }

  const latest = data?.latest ?? null;

  return (
    <div className="stack-xs">
      <p className="text-sm muted" data-testid="fix-verification-policy-note">
        Xác nhận sau deploy mở khoá bản nháp thông báo &ldquo;đã sửa&rdquo;; hệ thống không tự gửi
        tin và không tự đóng ticket.
      </p>

      {initialUnavailable && !data ? (
        <p role="status" className="banner-info" data-testid="fix-verification-unavailable">
          Không thể tải trạng thái xác nhận đã sửa.
        </p>
      ) : !latest ? (
        <p className="text-sm muted" data-testid="fix-verification-none">
          Chưa có xác nhận đã sửa sau deploy cho ticket này.
        </p>
      ) : latest.outcome === "fixed" && data?.effective ? (
        <div className="stack-xs" data-testid="fix-verification-current">
          <p>
            <span className="badge badge-success" data-testid="fix-verification-status-badge">
              Đã xác nhận sửa xong
            </span>{" "}
            Phiên bản: <code>{latest.release_version}</code> · Cách kiểm:{" "}
            <code>{latest.method}</code>
          </p>
          <p className="text-sm muted">
            Deploy lúc{" "}
            {latest.deployed_at ? formatUtcAndVn(latest.deployed_at, timezone) : "—"} · Xác nhận
            bởi GitHub ID <code>{latest.verified_by_github_user_id}</code> lúc{" "}
            {formatUtcAndVn(latest.verified_at, timezone)}
          </p>
        </div>
      ) : latest.outcome === "fixed" ? (
        <div className="stack-xs" data-testid="fix-verification-current">
          <p>
            <span className="badge badge-warning" data-testid="fix-verification-status-badge">
              Xác nhận đã hết hiệu lực
            </span>{" "}
            Phiên bản trước đó: <code>{latest.release_version}</code>
          </p>
          {data?.invalid_reason ? (
            <p className="text-sm muted" data-testid="fix-verification-invalid-reason">
              {FIX_VERIFICATION_INVALID_REASON_LABELS[data.invalid_reason]}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="stack-xs" data-testid="fix-verification-current">
          <p>
            <span className="badge badge-danger" data-testid="fix-verification-status-badge">
              Chưa sửa xong
            </span>{" "}
            Ghi nhận bởi GitHub ID <code>{latest.verified_by_github_user_id}</code> lúc{" "}
            {formatUtcAndVn(latest.verified_at, timezone)}
          </p>
          {latest.reason ? (
            <p className="text-sm muted" data-testid="fix-verification-latest-reason">
              Lý do: {latest.reason}
            </p>
          ) : null}
        </div>
      )}

      {canVerify ? (
        <div className="stack-xs" data-testid="fix-verification-controls">
          {eligibleReleases.length === 0 ? (
            <p
              role="status"
              className="banner-info"
              data-testid="fix-verification-no-eligible-releases"
            >
              {NO_ELIGIBLE_RELEASES_MESSAGE}
            </p>
          ) : (
            <div className="stack-xs" data-testid="fix-verification-fixed-form">
              <div className="cluster">
                <label htmlFor={releaseId} className="field">
                  Phiên bản đã deploy
                  <select
                    id={releaseId}
                    name="product_release_id"
                    className="select"
                    value={selectedReleaseId}
                    disabled={submitting}
                    onChange={(e) => setSelectedReleaseId(e.target.value)}
                    aria-describedby={error ? errorId : undefined}
                    data-testid="fix-verification-release-select"
                  >
                    {eligibleReleases.map((rel) => (
                      <option key={rel.product_release_id} value={rel.product_release_id}>
                        {rel.release_version} — deploy{" "}
                        {formatUtcAndVn(rel.deployed_at, timezone)} ({rel.target_sha.slice(0, 8)})
                      </option>
                    ))}
                  </select>
                </label>

                <label htmlFor={methodId} className="field">
                  Cách kiểm tra
                  <select
                    id={methodId}
                    name="method"
                    className="select"
                    value={method}
                    disabled={submitting}
                    onChange={(e) =>
                      setMethod(e.target.value as SupportFeedbackVerificationMethod)
                    }
                    data-testid="fix-verification-method-select"
                  >
                    {SUPPORT_FEEDBACK_VERIFICATION_METHODS.map((m) => (
                      <option key={m} value={m}>
                        {VERIFICATION_METHOD_LABELS[m]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="cluster">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!selectedRelease || submitting}
                  onClick={() => {
                    setError(null);
                    setNotice(null);
                    setConfirmOpen(true);
                  }}
                  data-testid="fix-verification-confirm-btn"
                >
                  Xác nhận đã sửa
                </button>
              </div>
            </div>
          )}

          <div className="stack-xs" data-testid="fix-verification-reject-form">
            <label htmlFor={reasonId} className="field">
              Ghi chú nếu chưa sửa xong (tuỳ chọn, tối đa{" "}
              {SUPPORT_FIX_VERIFICATION_REASON_MAX_CHARS} ký tự)
              <textarea
                id={reasonId}
                name="reason"
                className="textarea"
                rows={2}
                maxLength={SUPPORT_FIX_VERIFICATION_REASON_MAX_CHARS}
                value={reason}
                disabled={submitting}
                onChange={(e) => setReason(e.target.value)}
                aria-describedby={error ? errorId : undefined}
                data-testid="fix-verification-reason-input"
              />
            </label>
            <div className="cluster">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={submitting}
                onClick={() => void executeNotFixed()}
                data-testid="fix-verification-reject-btn"
              >
                {submitting ? "Đang lưu..." : "Chưa sửa xong"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {notice ? (
        <p role="status" className="alert-success" data-testid="fix-verification-saved">
          {notice}
        </p>
      ) : null}

      {error ? (
        <p id={errorId} role="alert" className="alert-error" data-testid="fix-verification-error">
          {error}
        </p>
      ) : null}

      {selectedRelease ? (
        <ConfirmDialog
          open={confirmOpen}
          title="Xác nhận lỗi đã được sửa"
          message={`Xác nhận ticket này đã được sửa ở phiên bản ${selectedRelease.release_version} (deploy lúc ${formatUtcAndVn(selectedRelease.deployed_at, timezone)}, kiểm tra bằng ${VERIFICATION_METHOD_LABELS[method]})? Thao tác này chỉ mở khoá bản nháp phản hồi "đã sửa", không tự gửi tin hay đóng ticket.`}
          confirmLabel="Xác nhận đã sửa"
          cancelLabel="Không"
          loading={submitting}
          onConfirm={() => executeConfirmFixed()}
          onCancel={() => setConfirmOpen(false)}
        />
      ) : null}
    </div>
  );
}
