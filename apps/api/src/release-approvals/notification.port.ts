import { redact, type ApprovalCommandEnvironment } from "@aidevteam/contracts";
import type { PoolClient } from "@aidevteam/db";
import { Logger } from "@nestjs/common";
import { enqueueNotificationOutbox } from "../notifications/outbox";

export type ApprovalNotificationOutcome = "recorded" | "rejected";

export interface ApprovalNotificationEvent {
  kind: "release_approval";
  environment: ApprovalCommandEnvironment | null;
  digest: string | null;
  approverId: number | null;
  commentUrl: string;
  outcome: ApprovalNotificationOutcome;
  reason?: string | null;
}

export interface ApprovalNotificationContext {
  orgId?: string | null;
}

export interface ApprovalNotificationPort {
  notify(
    event: ApprovalNotificationEvent,
    client?: PoolClient,
    context?: ApprovalNotificationContext,
  ): Promise<void> | void;
}

/**
 * Transactional outbox notification port (P6-10 / O-08):
 * writes the notification row into notification_outbox using the caller's transaction client
 * so any failure rolls back the approval receipt / rejection atomically.
 */
export class OutboxApprovalNotificationPort implements ApprovalNotificationPort {
  constructor(
    private readonly enqueueFn: typeof enqueueNotificationOutbox = enqueueNotificationOutbox,
  ) {}

  async notify(
    event: ApprovalNotificationEvent,
    client?: PoolClient,
    context?: ApprovalNotificationContext,
  ): Promise<void> {
    if (!client) {
      throw new Error("OutboxApprovalNotificationPort requires an active transaction client");
    }
    const orgId = context?.orgId ?? null;
    if (event.outcome === "recorded") {
      await this.enqueueFn(client, {
        orgId,
        eventKind: "release_approval_recorded",
        environment: event.environment,
        digest: event.digest,
        approverGithubUserId: event.approverId,
        commentUrl: event.commentUrl,
      });
      return;
    }
    await this.enqueueFn(client, {
      orgId,
      eventKind: "release_approval_rejected",
      environment: event.environment,
      digest: event.digest,
      approverGithubUserId: event.approverId,
      commentUrl: event.commentUrl,
      reason: event.reason ?? "rejected",
    });
  }
}

/**
 * Fallback log-only port for standalone unit tests that do not exercise the DB outbox.
 */
export class LogApprovalNotificationPort implements ApprovalNotificationPort {
  private readonly logger = new Logger("ApprovalNotification");

  notify(event: ApprovalNotificationEvent): void {
    const parts = [
      `kind=${event.kind}`,
      `outcome=${event.outcome}`,
      `environment=${event.environment ?? "unknown"}`,
      `digest=${event.digest ?? "none"}`,
      `approverId=${event.approverId ?? "none"}`,
      `commentUrl=${event.commentUrl}`,
    ];
    if (event.reason) {
      parts.push(`reason=${event.reason}`);
    }
    this.logger.log(redact(parts.join(" ")));
  }
}
