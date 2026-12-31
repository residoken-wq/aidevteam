"use client";

import {
  SUPPORT_TICKET_HOTFIX_INCIDENT_ID_REGEX,
  type SupportTicketHotfixLinkResponse,
  type SupportTicketHotfixSummary,
  type SupportTicketHotfixUnlinkResponse,
} from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { sendJson } from "../../../../lib/api-errors";
import { ConfirmDialog } from "../../../../lib/confirm-dialog";

export const TICKET_HOTFIX_POLICY_NOTE =
  "Hotfix do operator mở bằng CLI; gắn ticket không mở và không duyệt hotfix.";

export async function linkTicketHotfix(
  productId: string,
  ticketId: string,
  incidentId: string,
) {
  return sendJson<SupportTicketHotfixLinkResponse>(
    "POST",
    `/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(ticketId)}/hotfix`,
    { incident_id: incidentId },
  );
}

export async function unlinkTicketHotfix(productId: string, ticketId: string) {
  return sendJson<SupportTicketHotfixUnlinkResponse>(
    "DELETE",
    `/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(ticketId)}/hotfix`,
  );
}

export interface TicketHotfixActionsProps {
  productId: string;
  ticketId: string;
  hotfix: SupportTicketHotfixSummary | null;
  canManageHotfix: boolean;
}

export function TicketHotfixActions({
  productId,
  ticketId,
  hotfix,
  canManageHotfix,
}: TicketHotfixActionsProps) {
  const router = useRouter();
  const inputId = useId();
  const errorId = useId();
  const [incidentId, setIncidentId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [confirmUnlinkOpen, setConfirmUnlinkOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const trimmedIncidentId = incidentId.trim();
  const incidentIdValid = SUPPORT_TICKET_HOTFIX_INCIDENT_ID_REGEX.test(trimmedIncidentId);

  async function onLinkSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!incidentIdValid || submitting) return;

    setSubmitting(true);
    setError(null);
    setNotice(null);

    const r = await linkTicketHotfix(productId, ticketId, trimmedIncidentId);
    setSubmitting(false);

    if (!r.ok) {
      setError(r.error);
      return;
    }

    setIncidentId("");
    setNotice(
      r.data.created
        ? `Đã gắn ticket với hotfix ${r.data.hotfix.incident_id}.`
        : `Ticket đã gắn sẵn với hotfix ${r.data.hotfix.incident_id}.`,
    );
    router.refresh();
  }

  async function executeUnlink() {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);

    const r = await unlinkTicketHotfix(productId, ticketId);
    setSubmitting(false);
    setConfirmUnlinkOpen(false);

    if (!r.ok) {
      setError(r.error);
      return;
    }

    setNotice(`Đã gỡ liên kết hotfix ${r.data.incident_id}.`);
    router.refresh();
  }

  return (
    <div className="stack-xs">
      <p className="text-sm muted" data-testid="ticket-hotfix-policy-note">
        {TICKET_HOTFIX_POLICY_NOTE}
      </p>

      {hotfix ? (
        <div className="stack-xs" data-testid="ticket-hotfix-linked">
          <div className="cluster">
            <span>
              Mã sự cố:{" "}
              <code data-testid="ticket-hotfix-incident-id">{hotfix.incident_id}</code> · Mức:{" "}
              <code>{hotfix.severity}</code> · Trạng thái:{" "}
              <span className="badge badge-info" data-testid="ticket-hotfix-state">
                {hotfix.state}
              </span>
            </span>
            {canManageHotfix ? (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={submitting}
                onClick={() => {
                  setError(null);
                  setConfirmUnlinkOpen(true);
                }}
                data-testid="ticket-hotfix-unlink-btn"
              >
                Gỡ liên kết
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="stack-xs">
          <p className="text-sm muted" data-testid="ticket-hotfix-none">
            Chưa gắn hotfix nào.
          </p>
          {canManageHotfix ? (
            <form
              onSubmit={onLinkSubmit}
              aria-label="Gắn hotfix cho ticket"
              className="stack-xs"
              data-testid="ticket-hotfix-form"
            >
              <label htmlFor={inputId} className="field">
                Mã sự cố hotfix (<code>INC-YYYYMMDD-NNN</code>)
                <input
                  id={inputId}
                  type="text"
                  name="incident_id"
                  className="input input-mono"
                  required
                  placeholder="INC-20261231-001"
                  value={incidentId}
                  onChange={(e) => setIncidentId(e.target.value)}
                  disabled={submitting}
                  aria-describedby={error ? errorId : undefined}
                  data-testid="ticket-hotfix-input"
                />
              </label>
              <div className="cluster">
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={!incidentIdValid || submitting}
                  data-testid="ticket-hotfix-link-btn"
                >
                  {submitting ? "Đang gắn..." : "Gắn hotfix"}
                </button>
              </div>
            </form>
          ) : null}
        </div>
      )}

      {notice ? (
        <p role="status" className="alert-success" data-testid="ticket-hotfix-saved">
          {notice}
        </p>
      ) : null}

      {error ? (
        <p id={errorId} role="alert" className="alert-error" data-testid="ticket-hotfix-error">
          {error}
        </p>
      ) : null}

      {hotfix ? (
        <ConfirmDialog
          open={confirmUnlinkOpen}
          title="Xác nhận gỡ liên kết hotfix"
          message={`Xác nhận gỡ liên kết ticket này khỏi hotfix ${hotfix.incident_id}?`}
          confirmLabel="Xác nhận gỡ"
          cancelLabel="Không"
          loading={submitting}
          onConfirm={() => executeUnlink()}
          onCancel={() => setConfirmUnlinkOpen(false)}
        />
      ) : null}
    </div>
  );
}
