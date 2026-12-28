"use client";

import type { SupportEvidenceFetchStatus, SupportTicketEvidenceLink } from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { sendJson } from "../../../../lib/api-errors";
import { formatUtcAndVn } from "../../support-views";

const FETCH_STATUS_LABELS: Record<SupportEvidenceFetchStatus, string> = {
  linked: "Đã liên kết (linked)",
  scope_mismatch: "Sai phạm vi project/môi trường (scope_mismatch)",
  not_found: "Không tìm thấy sự kiện trên provider (not_found)",
  failed: "Lấy bằng chứng thất bại (failed)",
};

const FETCH_STATUS_BADGE: Record<SupportEvidenceFetchStatus, string> = {
  linked: "badge badge-success",
  scope_mismatch: "badge badge-warning",
  not_found: "badge badge-warning",
  failed: "badge badge-danger",
};

const FAILED_ERROR_MESSAGES: Record<string, string> = {
  unauthorized: "Xác thực với Sentry thất bại (401). Kiểm tra lại token chỉ đọc.",
  forbidden: "Token Sentry không đủ quyền đọc sự kiện (403).",
  rate_limited: "Sentry API đang giới hạn tốc độ. Vui lòng thử lại sau.",
  timeout: "Kết nối tới Sentry bị quá thời gian chờ.",
  redirect_blocked: "Sentry trả về chuyển hướng không được phép.",
  response_too_large: "Phản hồi từ Sentry vượt quá giới hạn kích thước cho phép.",
  disallowed_host: "Địa chỉ API Sentry không nằm trong danh sách cho phép.",
  network_error: "Không thể kết nối mạng tới Sentry.",
  upstream_error: "Sentry API trả về lỗi từ phía máy chủ.",
  invalid_response: "Dữ liệu trả về từ Sentry không hợp lệ.",
  invalid_input: "Tham số yêu cầu tới Sentry không hợp lệ.",
};

/**
 * Maps a non-linked fetch_status / last_error_code to a clear Vietnamese message.
 */
export function formatEvidenceFetchError(
  status: SupportEvidenceFetchStatus,
  errorCode: string | null | undefined,
): string | null {
  if (status === "linked") return null;
  if (status === "scope_mismatch") {
    return "Không thể gắn bằng chứng: sự kiện trả về không khớp project hoặc môi trường đã cấu hình (scope_mismatch).";
  }
  if (status === "not_found") {
    return "Không tìm thấy sự kiện tương ứng trên Sentry (not_found).";
  }
  if (errorCode && Object.prototype.hasOwnProperty.call(FAILED_ERROR_MESSAGES, errorCode)) {
    return FAILED_ERROR_MESSAGES[errorCode]!;
  }
  return "Lấy bằng chứng từ Sentry thất bại (failed).";
}

/**
 * Strict URL guard for external evidence links: only `https://` URLs without
 * userinfo or whitespace/control characters are allowed to render as `<a>`.
 */
export function isSafeExternalHttpsUrl(url: string | null | undefined): url is string {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (trimmed.length === 0) return false;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || /\s/.test(trimmed[i]!)) {
      return false;
    }
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username !== "" || parsed.password !== "") return false;
    return true;
  } catch {
    return false;
  }
}

export async function fetchTicketSentryEvidence(productId: string, ticketId: string) {
  return sendJson<SupportTicketEvidenceLink>(
    "POST",
    `/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(ticketId)}/evidence-links`,
    { provider: "sentry" },
  );
}

export interface ExternalEvidenceSectionProps {
  productId: string;
  ticketId: string;
  evidenceFeatureEnabled: boolean;
  initialLinks: readonly SupportTicketEvidenceLink[];
  canFetchEvidence: boolean;
  hasConsent: boolean;
  timezone?: string | null;
}

export function ExternalEvidenceSection({
  productId,
  ticketId,
  evidenceFeatureEnabled,
  initialLinks,
  canFetchEvidence,
  hasConsent,
  timezone,
}: ExternalEvidenceSectionProps) {
  const router = useRouter();
  const [links, setLinks] = useState<readonly SupportTicketEvidenceLink[]>(initialLinks);
  const [fetching, setFetching] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const showFetchButton = evidenceFeatureEnabled && canFetchEvidence && hasConsent;

  async function onFetchEvidence() {
    if (!showFetchButton || fetching) return;
    setFetching(true);
    setActionError(null);

    const res = await fetchTicketSentryEvidence(productId, ticketId);
    setFetching(false);

    if (!res.ok) {
      setActionError(res.error);
      return;
    }

    const updatedLink = res.data;
    setLinks((prev) => {
      const idx = prev.findIndex((item) => item.id === updatedLink.id);
      if (idx === -1) return [updatedLink, ...prev];
      const next = [...prev];
      next[idx] = updatedLink;
      return next;
    });

    const statusErr = formatEvidenceFetchError(
      updatedLink.fetch_status,
      updatedLink.last_error_code,
    );
    if (statusErr) {
      setActionError(statusErr);
    }
    router.refresh();
  }

  return (
    <section
      className="section-block card stack-sm"
      data-testid="ticket-external-evidence-section"
    >
      <h2>Bằng chứng ngoài</h2>

      {!evidenceFeatureEnabled ? (
        <p
          role="status"
          className="banner-info"
          data-testid="ticket-external-evidence-disabled"
        >
          Connector bằng chứng ngoài chưa bật trên máy chủ (
          <code>SUPPORT_EVIDENCE_CONNECTORS_ENABLED</code>).
        </p>
      ) : (
        <>
          {showFetchButton ? (
            <div className="cluster">
              <button
                type="button"
                className="btn-primary"
                disabled={fetching}
                onClick={onFetchEvidence}
                data-testid="fetch-sentry-evidence-btn"
              >
                {fetching ? "Đang lấy bằng chứng..." : "Lấy bằng chứng"}
              </button>
            </div>
          ) : !hasConsent ? (
            <p className="text-sm muted" data-testid="evidence-consent-missing">
              Ticket chưa có chấp thuận gửi bằng chứng (<code>evidence_consent</code>).
            </p>
          ) : null}

          {actionError ? (
            <p role="alert" className="alert-error" data-testid="fetch-evidence-error">
              {actionError}
            </p>
          ) : null}

          {links.length === 0 ? (
            <p className="text-sm muted" data-testid="evidence-links-empty">
              Chưa có bằng chứng ngoài nào được liên kết.
            </p>
          ) : (
            <div className="stack-sm" data-testid="evidence-links-list">
              {links.map((link) => {
                const statusErr = formatEvidenceFetchError(
                  link.fetch_status,
                  link.last_error_code,
                );
                const safeUrl = isSafeExternalHttpsUrl(link.external_url)
                  ? link.external_url
                  : null;
                return (
                  <article
                    key={link.id}
                    className="card stack-xs"
                    data-testid={`evidence-link-${link.id}`}
                  >
                    <div className="cluster">
                      <code data-testid={`evidence-link-provider-${link.id}`}>
                        {link.provider}
                      </code>
                      <code data-testid={`evidence-link-ref-${link.id}`}>
                        {link.external_ref_id}
                      </code>
                      <span
                        className={FETCH_STATUS_BADGE[link.fetch_status]}
                        data-testid={`evidence-link-status-${link.id}`}
                      >
                        {FETCH_STATUS_LABELS[link.fetch_status]}
                      </span>
                    </div>

                    <p
                      className="text-sm muted"
                      data-testid={`evidence-link-fetched-at-${link.id}`}
                    >
                      Lấy lúc: {formatUtcAndVn(link.fetched_at, timezone)}
                    </p>

                    {statusErr ? (
                      <p
                        role="alert"
                        className="alert-error"
                        data-testid={`evidence-link-error-${link.id}`}
                      >
                        {statusErr}
                      </p>
                    ) : null}

                    {safeUrl ? (
                      <p>
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid={`evidence-link-url-${link.id}`}
                        >
                          Xem chi tiết trên {link.provider === "sentry" ? "Sentry" : link.provider}
                        </a>
                      </p>
                    ) : link.external_url !== null ? (
                      <p
                        className="text-sm muted"
                        data-testid={`evidence-link-unsafe-url-${link.id}`}
                      >
                        Liên kết ngoài bị chặn (chỉ cho phép <code>https://</code>).
                      </p>
                    ) : null}

                    <div
                      className="stack-xs"
                      data-capture-mask=""
                      data-testid={`evidence-link-masked-${link.id}`}
                    >
                      <p className="text-sm muted">Tóm tắt (đã che PII):</p>
                      <pre
                        className="code-block pre-wrap"
                        data-testid={`evidence-link-summary-${link.id}`}
                        data-capture-mask=""
                      >
                        {link.summary_redacted ?? "—"}
                      </pre>
                      {link.metadata_redacted !== null ? (
                        <>
                          <p className="text-sm muted">Metadata (đã che PII):</p>
                          <pre
                            className="code-block code-block-scroll"
                            data-testid={`evidence-link-metadata-${link.id}`}
                            data-capture-mask=""
                          >
                            {JSON.stringify(link.metadata_redacted, null, 2)}
                          </pre>
                        </>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}
