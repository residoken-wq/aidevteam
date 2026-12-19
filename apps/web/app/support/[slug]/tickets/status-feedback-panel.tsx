"use client";

import type {
  SupportFeedbackBlockedReason,
  SupportFeedbackLocale,
  SupportTicketStatusFeedbackResponse,
} from "@aidevteam/contracts";
import { useId, useState } from "react";
import { apiErrorMessage } from "../../../../lib/api-errors";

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

export interface StatusFeedbackPanelProps {
  productId: string;
  ticketId: string;
  initialDraft?: SupportTicketStatusFeedbackResponse | null;
  initialUnavailable?: boolean;
}

export function StatusFeedbackPanel({
  productId,
  ticketId,
  initialDraft = null,
  initialUnavailable = false,
}: StatusFeedbackPanelProps) {
  const localeId = useId();
  const [locale, setLocale] = useState<SupportFeedbackLocale>("vi");
  const [draft, setDraft] = useState<SupportTicketStatusFeedbackResponse | null>(initialDraft);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(
    initialUnavailable ? "Không thể tải bản nháp phản hồi trạng thái." : null,
  );
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");

  async function onLocaleChange(nextLocale: SupportFeedbackLocale) {
    setLocale(nextLocale);
    setLoading(true);
    setError(null);
    setCopied("idle");

    const result = await fetchStatusFeedbackDraft(productId, ticketId, nextLocale);
    setLoading(false);

    if (!result.ok) {
      setError(result.error);
      return;
    }
    setDraft(result.data);
  }

  async function onCopy() {
    if (!draft) return;
    const ok = await copyStatusFeedbackText(draft);
    setCopied(ok ? "done" : "failed");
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
    </section>
  );
}
