"use client";

import {
  SupportTicketPosthogEvidenceLinkRequestSchema,
  type SupportEvidenceFetchStatus,
  type SupportTicketEvidenceLink,
} from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { sendJson } from "../../../../lib/api-errors";
import { formatUtcAndVn } from "../../support-views";

export const POSTHOG_USER_PASTED_NOTE =
  "Link do người dùng dán, Control Center không kiểm tra nội dung replay";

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

export async function linkTicketPosthogEvidence(
  productId: string,
  ticketId: string,
  payload: { external_url: string; external_ref_id: string },
) {
  return sendJson<SupportTicketEvidenceLink>(
    "POST",
    `/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(ticketId)}/evidence-links`,
    {
      provider: "posthog",
      external_url: payload.external_url,
      external_ref_id: payload.external_ref_id,
    },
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
  const [linkingPosthog, setLinkingPosthog] = useState(false);
  const [posthogUrl, setPosthogUrl] = useState("");
  const [posthogSessionId, setPosthogSessionId] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);

  const showFetchButton = evidenceFeatureEnabled && canFetchEvidence && hasConsent;

  function upsertLink(updatedLink: SupportTicketEvidenceLink) {
    setLinks((prev) => {
      const idx = prev.findIndex((item) => item.id === updatedLink.id);
      if (idx === -1) return [updatedLink, ...prev];
      const next = [...prev];
      next[idx] = updatedLink;
      return next;
    });
  }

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
    upsertLink(updatedLink);

    const statusErr = formatEvidenceFetchError(
      updatedLink.fetch_status,
      updatedLink.last_error_code,
    );
    if (statusErr) {
      setActionError(statusErr);
    }
    router.refresh();
  }

  async function onAttachPosthog(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!showFetchButton || linkingPosthog) return;

    const trimmedUrl = posthogUrl.trim();
    const trimmedRefId = posthogSessionId.trim();
    const parsed = SupportTicketPosthogEvidenceLinkRequestSchema.safeParse({
      provider: "posthog",
      external_url: trimmedUrl,
      external_ref_id: trimmedRefId,
    });
    if (!parsed.success) {
      setActionError(
        "Link PostHog phải bắt đầu bằng https://us.posthog.com hoặc https://eu.posthog.com (tối đa 2048 ký tự, không userinfo/port) và Session ID chỉ gồm [A-Za-z0-9_-] (1–128 ký tự).",
      );
      return;
    }

    setLinkingPosthog(true);
    setActionError(null);

    const res = await linkTicketPosthogEvidence(productId, ticketId, {
      external_url: parsed.data.external_url,
      external_ref_id: parsed.data.external_ref_id,
    });
    setLinkingPosthog(false);

    if (!res.ok) {
      setActionError(res.error);
      return;
    }

    upsertLink(res.data);
    setPosthogUrl("");
    setPosthogSessionId("");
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
            <div className="stack-sm">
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

              <form
                onSubmit={onAttachPosthog}
                aria-label="Gắn link PostHog"
                className="card stack-xs"
                data-testid="posthog-evidence-form"
              >
                <h3>Gắn link PostHog</h3>
                <p className="text-sm muted" data-testid="posthog-evidence-note">
                  {POSTHOG_USER_PASTED_NOTE}. Chỉ chấp nhận{" "}
                  <code>https://us.posthog.com</code> hoặc <code>https://eu.posthog.com</code>.
                </p>
                <label className="field">
                  Link replay PostHog{" "}
                  <input
                    type="url"
                    name="external_url"
                    required
                    maxLength={2048}
                    value={posthogUrl}
                    onChange={(e) => setPosthogUrl(e.target.value)}
                    placeholder="https://us.posthog.com/project/42/replay/..."
                    data-testid="posthog-external-url-input"
                  />
                </label>
                <label className="field">
                  PostHog Session ID{" "}
                  <input
                    type="text"
                    name="external_ref_id"
                    required
                    maxLength={128}
                    value={posthogSessionId}
                    onChange={(e) => setPosthogSessionId(e.target.value)}
                    placeholder="0190a1b2-c3d4-7e5f-8a9b-0123456789ab"
                    data-testid="posthog-external-ref-input"
                  />
                </label>
                <div className="cluster">
                  <button
                    type="submit"
                    className="btn-secondary"
                    disabled={linkingPosthog}
                    data-testid="attach-posthog-evidence-btn"
                  >
                    {linkingPosthog ? "Đang gắn link..." : "Gắn link PostHog"}
                  </button>
                </div>
              </form>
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

                    {link.provider === "posthog" ? (
                      <p
                        className="text-sm muted"
                        data-testid={`evidence-link-posthog-note-${link.id}`}
                      >
                        {POSTHOG_USER_PASTED_NOTE}.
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
                          Xem chi tiết trên{" "}
                          {link.provider === "sentry"
                            ? "Sentry"
                            : link.provider === "posthog"
                              ? "PostHog"
                              : link.provider}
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
