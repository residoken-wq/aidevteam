"use client";

import type {
  SupportFeedbackBlockedReason,
  SupportFeedbackLocale,
  SupportTicketStatusFeedbackPublishBody,
  SupportTicketStatusFeedbackPublishResponse,
  SupportTicketStatusFeedbackResponse,
} from "@aidevteam/contracts";
import { useCallback, useEffect, useId, useState } from "react";
import { apiErrorMessage } from "../../../../lib/api-errors";
import { formatUtcAndVn } from "../../support-views";
import { FIX_VERIFICATION_EVENT } from "./ticket-fix-verification-actions";

export const BLOCKED_REASON_LABELS: Record<SupportFeedbackBlockedReason, string> = {
  fixed_requires_deploy_evidence: "Chưa thể báo đã sửa: chưa có bằng chứng deploy",
  fixed_requires_verification: "Chưa thể báo đã sửa: chưa có bằng chứng kiểm chứng sau deploy",
  verification_before_deploy: "Chưa thể báo đã sửa: thời điểm kiểm chứng sớm hơn thời điểm deploy",
};

export function formatBlockedReason(reason: SupportFeedbackBlockedReason): string {
  return BLOCKED_REASON_LABELS[reason];
}

export async function fetchStatusFeedbackDraft(
  productId: string,
  ticketId: string,
  locale: SupportFeedbackLocale,
  fetchFn: typeof fetch = fetch,
): Promise<
  | { ok: true; data: SupportTicketStatusFeedbackResponse }
  | { ok: false; error: string }
> {
  try {
    const res = await fetchFn(
      `/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(ticketId)}/status-feedback?locale=${encodeURIComponent(locale)}`,
      { credentials: "same-origin" },
    );
    if (res.ok) {
      const data = (await res.json()) as SupportTicketStatusFeedbackResponse;
      return { ok: true, data };
    }
    const errBody = await res.json().catch(() => null);
    return { ok: false, error: apiErrorMessage(res.status, errBody) };
  } catch {
    return { ok: false, error: "Không thể tải bản nháp phản hồi trạng thái." };
  }
}

export async function copyStatusFeedbackText(
  draft: Pick<SupportTicketStatusFeedbackResponse, "subject" | "body">,
  clipboard: { writeText: (text: string) => Promise<void> } | undefined =
    typeof navigator !== "undefined" ? navigator.clipboard : undefined,
): Promise<boolean> {
  if (!clipboard || typeof clipboard.writeText !== "function") {
    return false;
  }
  try {
    await clipboard.writeText(`${draft.subject}\n\n${draft.body}`);
    return true;
  } catch {
    return false;
  }
}

export async function publishStatusFeedback(
  productId: string,
  ticketId: string,
  body: SupportTicketStatusFeedbackPublishBody,
  fetchFn: typeof fetch = fetch,
): Promise<
  | { ok: true; data: SupportTicketStatusFeedbackPublishResponse }
  | { ok: false; error: string }
> {
  try {
    const res = await fetchFn(
      `/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(ticketId)}/status-feedback/publish`,
      {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (res.ok) {
      const data = (await res.json()) as SupportTicketStatusFeedbackPublishResponse;
      return { ok: true, data };
    }
    const errBody = await res.json().catch(() => null);
    return { ok: false, error: apiErrorMessage(res.status, errBody) };
  } catch {
    return { ok: false, error: "Không thể gửi bản tin trạng thái vào widget." };
  }
}

export interface StatusFeedbackPanelProps {
  productId: string;
  ticketId: string;
  initialDraft?: SupportTicketStatusFeedbackResponse | null;
  initialUnavailable?: boolean;
  canPublish?: boolean;
  timezone?: string | null;
}

export function StatusFeedbackPanel({
  productId,
  ticketId,
  initialDraft = null,
  initialUnavailable = false,
  canPublish = false,
  timezone,
}: StatusFeedbackPanelProps) {
  const localeId = useId();
  const [locale, setLocale] = useState<SupportFeedbackLocale>("vi");
  const [draft, setDraft] = useState<SupportTicketStatusFeedbackResponse | null>(initialDraft);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(
    initialUnavailable ? "Không thể tải bản nháp phản hồi trạng thái." : null,
  );
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const [confirming, setConfirming] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [published, setPublished] = useState<SupportTicketStatusFeedbackPublishResponse | null>(
    null,
  );

  const showPublishButton = canPublish && draft !== null && draft.blocked.length === 0;

  const reloadDraft = useCallback(
    async (targetLocale: SupportFeedbackLocale) => {
      setLoading(true);
      setError(null);
      setCopied("idle");
      setConfirming(false);
      setPublishError(null);

      const result = await fetchStatusFeedbackDraft(productId, ticketId, targetLocale);
      setLoading(false);

      if (!result.ok) {
        setError(result.error);
        return;
      }
      setDraft(result.data);
    },
    [productId, ticketId],
  );

  useEffect(() => {
    if (locale === "vi") {
      setDraft(initialDraft);
      setError(initialUnavailable ? "Không thể tải bản nháp phản hồi trạng thái." : null);
    }
  }, [initialDraft, initialUnavailable, locale]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ productId?: string; ticketId?: string }>).detail;
      if (detail?.productId === productId && detail?.ticketId === ticketId) {
        void reloadDraft(locale);
      }
    };
    window.addEventListener(FIX_VERIFICATION_EVENT, handler);
    return () => {
      window.removeEventListener(FIX_VERIFICATION_EVENT, handler);
    };
  }, [locale, productId, reloadDraft, ticketId]);

  async function onLocaleChange(nextLocale: SupportFeedbackLocale) {
    setLocale(nextLocale);
    await reloadDraft(nextLocale);
  }

  async function onCopy() {
    if (!draft) return;
    const ok = await copyStatusFeedbackText(draft);
    setCopied(ok ? "done" : "failed");
  }

  async function onConfirmPublish() {
    if (!draft || !showPublishButton || publishing) return;
    setPublishing(true);
    setPublishError(null);

    const result = await publishStatusFeedback(productId, ticketId, {
      locale,
      messageKind: draft.messageKind,
      expectedDraftSha256: draft.draftSha256,
    });
    setPublishing(false);

    if (!result.ok) {
      setPublishError(result.error);
      return;
    }
    setConfirming(false);
    setPublished(result.data);
  }

  return (
    <section
      className="section-block card stack-sm"
      data-testid="ticket-status-feedback-panel"
    >
      <h2>Bản nháp phản hồi cho người dùng</h2>
      <p role="status" className="banner-warning" data-testid="status-feedback-disclaimer">
        Bản nháp — cần người kiểm tra trước khi gửi. Hệ thống không tự gửi.
      </p>

      <div className="cluster">
        <label htmlFor={localeId} className="field">
          Ngôn ngữ
          <select
            id={localeId}
            className="select"
            value={locale}
            disabled={loading}
            onChange={(e) => onLocaleChange(e.target.value as SupportFeedbackLocale)}
            data-testid="status-feedback-locale-select"
          >
            <option value="vi">Tiếng Việt (vi)</option>
            <option value="en">English (en)</option>
          </select>
        </label>
        {draft ? (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onCopy}
            data-testid="status-feedback-copy-btn"
          >
            Sao chép
          </button>
        ) : null}
        {showPublishButton ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={loading || publishing}
            onClick={() => {
              setConfirming(true);
              setPublishError(null);
            }}
            data-testid="status-feedback-publish-btn"
          >
            Gửi vào widget
          </button>
        ) : null}
        {copied === "done" ? (
          <span role="status" className="text-sm muted" data-testid="status-feedback-copied">
            Đã sao chép vào bộ nhớ tạm.
          </span>
        ) : copied === "failed" ? (
          <span role="alert" className="text-sm muted" data-testid="status-feedback-copy-error">
            Không thể sao chép tự động. Vui lòng chọn và sao chép thủ công.
          </span>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="alert-error" data-testid="status-feedback-error">
          {error}
        </p>
      ) : null}

      {draft ? (
        <div className="stack-xs">
          <p className="text-sm muted">
            Loại thông báo: <code>{draft.messageKind}</code> — Tiêu đề:{" "}
            <strong data-testid="status-feedback-subject">{draft.subject}</strong>
          </p>
          <pre className="code-block pre-wrap" data-testid="status-feedback-body">
            {draft.body}
          </pre>
          {draft.blocked.length > 0 ? (
            <div className="stack-xs">
              <p className="text-sm muted">Lý do chưa thể báo đã sửa:</p>
              <ul data-testid="status-feedback-blocked-list">
                {draft.blocked.map((reason) => (
                  <li key={reason} className="text-sm muted">
                    {formatBlockedReason(reason)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      {confirming && showPublishButton ? (
        <div
          className="banner-warning stack-xs"
          role="region"
          aria-label="Xác nhận gửi bản tin trạng thái"
          data-testid="status-feedback-publish-confirm"
        >
          <p>Người dùng cuối sẽ thấy nội dung này trong widget.</p>
          <div className="cluster">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={publishing}
              onClick={onConfirmPublish}
              data-testid="status-feedback-confirm-publish-btn"
            >
              {publishing ? "Đang gửi..." : "Xác nhận gửi"}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={publishing}
              onClick={() => setConfirming(false)}
              data-testid="status-feedback-cancel-publish-btn"
            >
              Hủy
            </button>
          </div>
        </div>
      ) : null}

      {publishError ? (
        <p role="alert" className="alert-error" data-testid="status-feedback-publish-error">
          {publishError}
        </p>
      ) : null}

      {published ? (
        <p role="status" className="text-sm" data-testid="status-feedback-published-info">
          Đã gửi vào widget lúc {formatUtcAndVn(published.publishedAt, timezone)} bởi GitHub ID{" "}
          <strong>{published.publishedByGithubUserId}</strong>.
        </p>
      ) : null}
    </section>
  );
}
