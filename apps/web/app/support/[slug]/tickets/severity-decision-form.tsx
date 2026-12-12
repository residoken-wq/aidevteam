"use client";

import {
  SUPPORT_SECURITY_SEVERITY_FLOOR,
  SUPPORT_SEVERITIES,
  type SupportSeverity,
  type SupportTicketSeverityDecision,
  type SupportTicketSeverityDecisionResponse,
} from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { sendJson } from "../../../../lib/api-errors";

/** Reason length bounds mirror the server contract (trimmed >= 10, <= 500). */
export const SEVERITY_REASON_MIN_CHARS = 10;
export const SEVERITY_REASON_MAX_CHARS = 500;

/** Severities a human may pick. Security tickets are floored at SEV2 (fail closed, same rule as the API). */
export function severityOptionsFor(isSecurity: boolean): readonly SupportSeverity[] {
  return isSecurity ? SUPPORT_SECURITY_SEVERITY_FLOOR : SUPPORT_SEVERITIES;
}

export interface SeverityDecisionFormProps {
  productId: string;
  ticketId: string;
  suggested: SupportSeverity;
  isSecurity: boolean;
}

export function SeverityDecisionForm({ productId, ticketId, suggested, isSecurity }: SeverityDecisionFormProps) {
  const router = useRouter();
  const errorId = useId();
  const options = severityOptionsFor(isSecurity);
  const [severity, setSeverity] = useState<SupportSeverity>(
    options.includes(suggested) ? suggested : options[options.length - 1]!,
  );
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<SupportTicketSeverityDecision | null>(null);

  const reasonOk = reason.trim().length >= SEVERITY_REASON_MIN_CHARS;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!reasonOk) return;

    setSubmitting(true);
    setError(null);
    const r = await sendJson<SupportTicketSeverityDecisionResponse>(
      "POST",
      `/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(ticketId)}/severity`,
      { severity, reason },
    );
    setSubmitting(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setSaved(r.data.decision);
    setReason("");
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label="Xác nhận mức độ SEV cho ticket"
      className="stack-xs"
      data-testid="severity-decision-form"
    >
      <label className="field">
        SEV chốt{" "}
        <select
          name="severity"
          value={severity}
          onChange={(e) => setSeverity(e.target.value as SupportSeverity)}
          data-testid="severity-decision-select"
        >
          {options.map((s) => (
            <option key={s} value={s}>
              {s}
              {s === suggested ? " (gợi ý)" : ""}
            </option>
          ))}
        </select>
      </label>
      {isSecurity ? (
        <p className="text-sm muted" data-testid="severity-decision-security-floor">
          Ticket bảo mật: chỉ được chọn SEV1 hoặc SEV2.
        </p>
      ) : null}

      <label className="field">
        Lý do (tối thiểu {SEVERITY_REASON_MIN_CHARS} ký tự, không ghi dữ liệu cá nhân){" "}
        <textarea
          name="reason"
          required
          rows={3}
          minLength={SEVERITY_REASON_MIN_CHARS}
          maxLength={SEVERITY_REASON_MAX_CHARS}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          aria-describedby={error ? errorId : undefined}
          data-testid="severity-decision-reason"
        />
      </label>

      <div className="cluster">
        <button
          type="submit"
          className="btn-primary"
          disabled={!reasonOk || submitting}
          data-testid="severity-decision-submit"
        >
          {submitting ? "Đang lưu..." : "Lưu quyết định SEV"}
        </button>
      </div>

      {saved ? (
        <p role="status" className="banner-info" data-testid="severity-decision-saved">
          Đã lưu: <code>{saved.selected}</code>
          {saved.overridden ? ` (khác gợi ý ${saved.suggested})` : " (đồng ý với gợi ý)"}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="banner-error" data-testid="severity-decision-error">
          {error}
        </p>
      ) : null}
    </form>
  );
}
