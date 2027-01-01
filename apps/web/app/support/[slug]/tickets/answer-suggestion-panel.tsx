"use client";

import {
  SUPPORT_ANSWER_QUERY_MAX_CHARS,
  SupportAnswerDisclaimerText,
  type SupportAnswerLocale,
  type SupportAnswerSuggestRequest,
  type SupportAnswerSuggestResponse,
} from "@aidevteam/contracts";
import { useId, useState, type FormEvent } from "react";
import { apiErrorMessage } from "../../../../lib/api-errors";

export function formatSupportAnswerError(status: number, body: unknown): string {
  const b = (typeof body === "object" && body !== null ? body : {}) as {
    message?: unknown;
    reason?: unknown;
  };
  if (status === 422 && b.message === "org_budget_not_configured") {
    return "Tổ chức chưa được cấu hình ngân sách AI (org_budgets), không thể soạn gợi ý trả lời.";
  }
  if (
    status === 422 &&
    (b.message === "provider_key_unavailable" || b.message === "provider_account_unavailable")
  ) {
    return "Chưa cấu hình tài khoản hoặc API key Anthropic hợp lệ cho tổ chức.";
  }
  if (status === 429 && b.message === "org_budget_exceeded") {
    return "Ngân sách AI hằng tháng của tổ chức đã vượt hạn mức, không thể soạn gợi ý trả lời.";
  }
  if (status === 429 && b.message === "account_budget_exceeded") {
    return "Ngân sách tài khoản provider Anthropic đã vượt hạn mức.";
  }
  if (status === 429 && b.message === "instance_budget_exceeded") {
    return "Ngân sách hệ thống đã vượt hạn mức.";
  }
  if (status === 429 && b.message === "purpose_budget_exceeded") {
    return "Ngân sách AI hằng tháng cho tính năng gợi ý trả lời đã vượt hạn mức.";
  }
  if (status === 503 && b.message === "support_answer_budget_not_configured") {
    return "Máy chủ chưa cấu hình trần ngân sách hằng tháng cho tính năng gợi ý trả lời.";
  }
  if (status === 403 && b.message === "provider_usage_mode_assisted") {
    return "Tài khoản Anthropic của tổ chức đang ở chế độ Hỗ trợ (assisted), không thể gọi API tự động.";
  }
  if (status === 403 && (b.message === "support_answer_disabled" || b.reason === "flag_disabled")) {
    return "Tính năng gợi ý trả lời từ tài liệu bằng AI chưa được bật trên máy chủ (SUPPORT_ANSWER_ENABLED=false).";
  }
  return apiErrorMessage(status, body);
}

export async function requestSupportAnswerSuggestion(
  productId: string,
  ticketId: string,
  body: SupportAnswerSuggestRequest,
  fetchFn: typeof fetch = fetch,
): Promise<
  | { ok: true; data: SupportAnswerSuggestResponse }
  | { ok: false; status: number; error: string }
> {
  try {
    const res = await fetchFn(
      `/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(ticketId)}/answer-suggestion`,
      {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (res.ok) {
      const data = (await res.json()) as SupportAnswerSuggestResponse;
      return { ok: true, data };
    }
    const errBody = await res.json().catch(() => null);
    return { ok: false, status: res.status, error: formatSupportAnswerError(res.status, errBody) };
  } catch {
    return { ok: false, status: 0, error: "Không thể kết nối tới máy chủ để soạn gợi ý trả lời." };
  }
}

export async function copySupportAnswerText(
  answer: string,
  clipboard: { writeText: (text: string) => Promise<void> } | undefined =
    typeof navigator !== "undefined" ? navigator.clipboard : undefined,
): Promise<boolean> {
  if (!clipboard || typeof clipboard.writeText !== "function") {
    return false;
  }
  try {
    await clipboard.writeText(answer);
    return true;
  } catch {
    return false;
  }
}

export interface AnswerSuggestionPanelProps {
  productId: string;
  ticketId: string;
  initialQuery: string;
  enabled: boolean;
  canSuggest: boolean;
  initialResult?: SupportAnswerSuggestResponse | null;
  initialError?: string | null;
}

export function AnswerSuggestionPanel({
  productId,
  ticketId,
  initialQuery,
  enabled,
  canSuggest,
  initialResult = null,
  initialError = null,
}: AnswerSuggestionPanelProps) {
  const queryId = useId();
  const localeId = useId();
  const errorId = useId();
  const [query, setQuery] = useState(initialQuery.slice(0, SUPPORT_ANSWER_QUERY_MAX_CHARS));
  const [locale, setLocale] = useState<SupportAnswerLocale>("vi");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<SupportAnswerSuggestResponse | null>(initialResult);
  const [error, setError] = useState<string | null>(initialError);
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");

  if (!enabled || !canSuggest) {
    return null;
  }

  const trimmedQuery = query.trim();

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!trimmedQuery || submitting) return;
    setSubmitting(true);
    setError(null);
    setCopied("idle");
    const res = await requestSupportAnswerSuggestion(productId, ticketId, {
      query: trimmedQuery,
      locale,
    });
    setSubmitting(false);
    if (!res.ok) {
      setResult(null);
      setError(res.error);
      return;
    }
    setResult(res.data);
  }

  async function onCopy() {
    if (result?.status !== "suggested") return;
    const ok = await copySupportAnswerText(result.answer);
    setCopied(ok ? "done" : "failed");
  }

  return (
    <section className="section-block card stack-sm" data-testid="support-answer-section">
      <h2>Gợi ý trả lời từ tài liệu</h2>

      <p role="status" className="banner-warning" data-testid="support-answer-disclaimer">
        {SupportAnswerDisclaimerText}
      </p>

      <form
        onSubmit={onSubmit}
        aria-label="Soạn gợi ý trả lời từ tài liệu KB"
        className="stack-sm"
        data-testid="support-answer-form"
      >
        <div className="field">
          <label htmlFor={queryId}>Câu hỏi tra cứu (chỉ gửi câu hỏi đã che PII và đoạn KB đã duyệt)</label>
          <textarea
            id={queryId}
            name="query"
            rows={2}
            maxLength={SUPPORT_ANSWER_QUERY_MAX_CHARS}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            disabled={submitting}
            aria-describedby={error ? errorId : undefined}
            data-testid="support-answer-query"
          />
        </div>

        <div className="cluster">
          <div className="field">
            <label htmlFor={localeId}>Ngôn ngữ gợi ý</label>
            <select
              id={localeId}
              name="locale"
              value={locale}
              onChange={(e) => setLocale(e.target.value as SupportAnswerLocale)}
              disabled={submitting}
              data-testid="support-answer-locale"
            >
              <option value="vi">Tiếng Việt (vi)</option>
              <option value="en">English (en)</option>
            </select>
          </div>
          <button
            type="submit"
            className="btn-primary"
            disabled={submitting || trimmedQuery.length === 0}
            data-testid="support-answer-submit"
          >
            {submitting ? "Đang soạn gợi ý…" : "Soạn gợi ý"}
          </button>
        </div>
      </form>

      {error ? (
        <p id={errorId} role="alert" className="alert-error" data-testid="support-answer-error">
          {error}
        </p>
      ) : null}

      {result?.status === "no_source" ? (
        <p role="status" className="banner-info" data-testid="support-answer-no-source">
          Không có nguồn tài liệu KB đã duyệt phù hợp cho câu hỏi và phiên bản đã xác minh của ticket này.
        </p>
      ) : null}

      {result?.status === "suggested" ? (
        <div className="stack-sm" data-testid="support-answer-result">
          <div className="cluster-between">
            <h3>Nội dung gợi ý (văn bản thuần)</h3>
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={onCopy}
              data-testid="support-answer-copy"
            >
              {copied === "done"
                ? "Đã sao chép"
                : copied === "failed"
                  ? "Không thể sao chép"
                  : "Sao chép"}
            </button>
          </div>
          <pre className="code-block pre-wrap" data-testid="support-answer-text">
            {result.answer}
          </pre>
          <div className="stack-xs" data-testid="support-answer-citations">
            <h3>Nguồn tài liệu đã trích dẫn</h3>
            <ul>
              {result.citations.map((c) => (
                <li key={`${c.doc_key}:${c.revision}`}>
                  <code>{c.doc_key}</code> (rev {c.revision}) — {c.title} ·{" "}
                  <code className="tabular-nums">{c.content_sha256}</code>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </section>
  );
}
