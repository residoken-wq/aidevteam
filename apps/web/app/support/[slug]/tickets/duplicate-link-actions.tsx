"use client";

import type {
  SupportDuplicateCandidateMatch,
  SupportDuplicateGlobalReason,
  SupportTicketDuplicateLinkResponse,
  SupportTicketDuplicateSummary,
  SupportTicketDuplicateUnlinkResponse,
} from "@aidevteam/contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiErrorMessage } from "../../../../lib/api-errors";

export const DUPLICATE_POLICY_NOTE = "Đánh dấu trùng không đóng hay gộp ticket.";

export type DuplicatePendingAction =
  | { kind: "link"; targetId: string }
  | { kind: "unlink"; targetId: string }
  | null;

export function formatPendingConfirmation(
  action: Exclude<DuplicatePendingAction, null>,
): string {
  if (action.kind === "link") {
    return `Xác nhận đánh dấu ticket này trùng với ticket #${action.targetId}?`;
  }
  return `Xác nhận gỡ đánh dấu trùng với ticket #${action.targetId}?`;
}

export async function linkDuplicateTicket(
  productId: string,
  ticketId: string,
  duplicateOfTicketId: string,
  fetchFn: typeof fetch = fetch,
): Promise<
  | { ok: true; data: SupportTicketDuplicateLinkResponse }
  | { ok: false; status: number; error: string }
> {
  try {
    const res = await fetchFn(
      `/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(ticketId)}/duplicate-of`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ duplicateOfTicketId }),
        credentials: "same-origin",
      },
    );
    if (res.ok) {
      const data = (await res.json()) as SupportTicketDuplicateLinkResponse;
      return { ok: true, data };
    }
    const errBody = await res.json().catch(() => null);
    return { ok: false, status: res.status, error: apiErrorMessage(res.status, errBody) };
  } catch {
    return { ok: false, status: 0, error: "Không thể cập nhật liên kết ticket trùng." };
  }
}

export async function unlinkDuplicateTicket(
  productId: string,
  ticketId: string,
  fetchFn: typeof fetch = fetch,
): Promise<
  | { ok: true; data: SupportTicketDuplicateUnlinkResponse }
  | { ok: false; status: number; error: string }
> {
  try {
    const res = await fetchFn(
      `/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(ticketId)}/duplicate-of`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
      },
    );
    if (res.ok) {
      const data = (await res.json()) as SupportTicketDuplicateUnlinkResponse;
      return { ok: true, data };
    }
    const errBody = await res.json().catch(() => null);
    return { ok: false, status: res.status, error: apiErrorMessage(res.status, errBody) };
  } catch {
    return { ok: false, status: 0, error: "Không thể gỡ liên kết ticket trùng." };
  }
}

export interface DuplicateSuggestionsSectionProps {
  productId: string;
  productSlug: string;
  ticketId: string;
  candidates: readonly SupportDuplicateCandidateMatch[];
  globalReasons: readonly SupportDuplicateGlobalReason[];
  initialDuplicateOf: SupportTicketDuplicateSummary | null;
  duplicates: readonly SupportTicketDuplicateSummary[];
  canManageDuplicates: boolean;
  /** Optional initial pending confirmation state (for unit testing). */
  initialPendingAction?: DuplicatePendingAction;
}

export function DuplicateSuggestionsSection({
  productId,
  productSlug,
  ticketId,
  candidates,
  globalReasons,
  initialDuplicateOf,
  duplicates,
  canManageDuplicates,
  initialPendingAction = null,
}: DuplicateSuggestionsSectionProps) {
  const router = useRouter();
  const [duplicateOf, setDuplicateOf] = useState<SupportTicketDuplicateSummary | null>(
    initialDuplicateOf,
  );
  const [pendingAction, setPendingAction] = useState<DuplicatePendingAction>(
    canManageDuplicates ? initialPendingAction : null,
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onConfirm() {
    if (!pendingAction || !canManageDuplicates) return;
    setSubmitting(true);
    setError(null);

    if (pendingAction.kind === "link") {
      const res = await linkDuplicateTicket(productId, ticketId, pendingAction.targetId);
      setSubmitting(false);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setDuplicateOf(res.data.duplicateOf);
      setPendingAction(null);
      router.refresh();
      return;
    }

    const res = await unlinkDuplicateTicket(productId, ticketId);
    setSubmitting(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setDuplicateOf(null);
    setPendingAction(null);
    router.refresh();
  }

  return (
    <div className="stack-xs" data-testid="suggestions-duplicates">
      <h3>Ticket có thể trùng</h3>
      <p className="text-sm muted" data-testid="duplicate-policy-note">
        {DUPLICATE_POLICY_NOTE}
      </p>

      {duplicateOf ? (
        <div className="banner-info stack-xs" data-testid="duplicate-of-current">
          <div className="cluster">
            <span>
              Trùng với ticket{" "}
              <Link
                href={`/support/${encodeURIComponent(productSlug)}/tickets/${encodeURIComponent(duplicateOf.id)}`}
                data-testid="duplicate-of-link"
              >
                #{duplicateOf.id}
              </Link>{" "}
              — {duplicateOf.title}
            </span>
            {canManageDuplicates ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={submitting}
                onClick={() => {
                  setError(null);
                  setPendingAction({ kind: "unlink", targetId: duplicateOf.id });
                }}
                data-testid="duplicate-unlink-btn"
              >
                Gỡ đánh dấu
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {canManageDuplicates && pendingAction ? (
        <div
          role="region"
          aria-label="Xác nhận liên kết ticket trùng"
          className="banner-warning stack-xs"
          data-testid="duplicate-confirm-box"
        >
          <p>{formatPendingConfirmation(pendingAction)}</p>
          <p className="text-sm muted">{DUPLICATE_POLICY_NOTE}</p>
          <div className="cluster">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={submitting}
              onClick={onConfirm}
              data-testid="duplicate-confirm-submit"
            >
              {submitting ? "Đang lưu..." : "Xác nhận"}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={submitting}
              onClick={() => setPendingAction(null)}
              data-testid="duplicate-confirm-cancel"
            >
              Huỷ
            </button>
          </div>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="banner-error" data-testid="duplicate-link-error">
          {error}
        </p>
      ) : null}

      {candidates.length === 0 ? (
        <p className="text-sm muted" data-testid="suggestions-duplicates-empty">
          Không có ticket trùng phù hợp
          {globalReasons.length > 0 ? ` (${globalReasons.join(", ")})` : ""}.
        </p>
      ) : (
        <ul>
          {candidates.map((cand) => {
            const isCurrentTarget = duplicateOf?.id === cand.id;
            return (
              <li key={cand.id} className="cluster">
                <span>
                  <Link
                    href={`/support/${encodeURIComponent(productSlug)}/tickets/${encodeURIComponent(cand.id)}`}
                  >
                    {cand.id}
                  </Link>{" "}
                  — Điểm: <code>{cand.score.toFixed(2)}</code> · Lý do:{" "}
                  {cand.reasons.join(", ")}
                  {isCurrentTarget ? (
                    <span className="badge badge-info"> (đang đánh dấu)</span>
                  ) : null}
                </span>
                {canManageDuplicates && !isCurrentTarget ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={submitting}
                    onClick={() => {
                      setError(null);
                      setPendingAction({ kind: "link", targetId: cand.id });
                    }}
                    data-testid={`duplicate-mark-btn-${cand.id}`}
                  >
                    Đánh dấu trùng với ticket này
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {duplicates.length > 0 ? (
        <div className="stack-xs" data-testid="duplicate-backlinks">
          <h4>Các ticket được đánh dấu trùng với ticket này ({duplicates.length})</h4>
          <ul>
            {duplicates.map((dup) => (
              <li key={dup.id}>
                <Link
                  href={`/support/${encodeURIComponent(productSlug)}/tickets/${encodeURIComponent(dup.id)}`}
                >
                  #{dup.id}
                </Link>{" "}
                — {dup.title}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
