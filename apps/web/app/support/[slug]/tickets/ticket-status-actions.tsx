"use client";

import {
  SUPPORT_TICKET_STATUS_CHANGE_REASON_MAX_CHARS,
  SUPPORT_TICKET_STATUS_CHANGE_REASON_MIN_CHARS,
  SUPPORT_TICKET_STATUS_TRANSITIONS,
  type SupportTicketStatus,
  type SupportTicketStatusChangeInput,
  type SupportTicketStatusChangeResponse,
} from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { sendJson } from "../../../../lib/api-errors";
import { ConfirmDialog } from "../../../../lib/confirm-dialog";

export const TICKET_STATUS_REASON_MIN_CHARS = SUPPORT_TICKET_STATUS_CHANGE_REASON_MIN_CHARS;
export const TICKET_STATUS_REASON_MAX_CHARS = SUPPORT_TICKET_STATUS_CHANGE_REASON_MAX_CHARS;

export const TICKET_STATUS_CLOSE_CONFIRM_MESSAGE =
  "Ticket đã đóng sẽ bị xoá sau thời hạn lưu trữ nếu job xoá dữ liệu được bật. Có thể mở lại trước đó.";

export async function changeTicketStatus(
  productId: string,
  ticketId: string,
  body: SupportTicketStatusChangeInput,
) {
  return sendJson<SupportTicketStatusChangeResponse>(
    "POST",
    `/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(ticketId)}/status`,
    body,
  );
}

function transitionActionLabel(
  from: SupportTicketStatus,
  to: SupportTicketStatus,
): string {
  if (to === "closed") return "Đóng ticket";
  if (to === "triaged") return "Đánh dấu đã phân loại";
  return from === "closed" ? "Mở lại ticket" : "Chuyển về Mở";
}

function transitionButtonClass(to: SupportTicketStatus): string {
  if (to === "closed") return "btn btn-danger btn-sm";
  if (to === "triaged") return "btn btn-primary btn-sm";
  return "btn btn-secondary btn-sm";
}

export interface TicketStatusActionsProps {
  productId: string;
  ticketId: string;
  currentStatus: SupportTicketStatus;
}

export function TicketStatusActions({
  productId,
  ticketId,
  currentStatus,
}: TicketStatusActionsProps) {
  const router = useRouter();
  const reasonId = useId();
  const errorId = useId();
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isConflict, setIsConflict] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const trimmedLen = reason.trim().length;
  const reasonOk =
    trimmedLen >= TICKET_STATUS_REASON_MIN_CHARS &&
    trimmedLen <= TICKET_STATUS_REASON_MAX_CHARS;
  const allowedTargets = SUPPORT_TICKET_STATUS_TRANSITIONS[currentStatus];

  async function executeTransition(to: SupportTicketStatus) {
    if (!reasonOk || submitting) return;
    setSubmitting(true);
    setError(null);
    setIsConflict(false);
    setSavedNotice(null);

    const r = await changeTicketStatus(productId, ticketId, {
      from: currentStatus,
      to,
      reason,
    });

    setSubmitting(false);
    setConfirmCloseOpen(false);

    if (!r.ok) {
      setError(r.error);
      setIsConflict(r.status === 409);
      return;
    }

    setReason("");
    setSavedNotice(`Đã chuyển trạng thái từ ${r.data.from} sang ${r.data.status}.`);
    router.refresh();
  }

  return (
    <div className="stack-xs" data-testid="ticket-status-form">
      <label htmlFor={reasonId} className="field">
        Lý do chuyển trạng thái ({TICKET_STATUS_REASON_MIN_CHARS}–{TICKET_STATUS_REASON_MAX_CHARS}{" "}
        ký tự, không ghi dữ liệu cá nhân)
        <textarea
          id={reasonId}
          className="textarea"
          name="reason"
          required
          rows={2}
          minLength={TICKET_STATUS_REASON_MIN_CHARS}
          maxLength={TICKET_STATUS_REASON_MAX_CHARS}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          disabled={submitting}
          aria-describedby={error ? errorId : undefined}
          data-testid="ticket-status-reason"
        />
      </label>

      <div className="cluster">
        {allowedTargets.map((target) => (
          <button
            key={target}
            type="button"
            className={transitionButtonClass(target)}
            disabled={!reasonOk || submitting}
            onClick={() => {
              if (target === "closed") {
                setError(null);
                setIsConflict(false);
                setConfirmCloseOpen(true);
              } else {
                void executeTransition(target);
              }
            }}
            data-testid={`ticket-status-btn-${target}`}
          >
            {submitting ? "Đang xử lý..." : transitionActionLabel(currentStatus, target)}
          </button>
        ))}
      </div>

      {savedNotice ? (
        <p role="status" className="alert-success" data-testid="ticket-status-saved">
          {savedNotice}
        </p>
      ) : null}

      {error ? (
        <div className="stack-xs">
          <p id={errorId} role="alert" className="alert-error" data-testid="ticket-status-error">
            {error}
          </p>
          {isConflict ? (
            <div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => router.refresh()}
                data-testid="ticket-status-reload-btn"
              >
                Tải lại trang
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmCloseOpen}
        title="Xác nhận đóng ticket"
        message={TICKET_STATUS_CLOSE_CONFIRM_MESSAGE}
        confirmLabel="Xác nhận đóng"
        cancelLabel="Không"
        loading={submitting}
        onConfirm={() => executeTransition("closed")}
        onCancel={() => setConfirmCloseOpen(false)}
      />
    </div>
  );
}
