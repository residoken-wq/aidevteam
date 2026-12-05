import { Logger } from "@nestjs/common";
import { redact, type ApprovalCommandEnvironment } from "@aidevteam/contracts";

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

export interface ApprovalNotificationPort {
  notify(event: ApprovalNotificationEvent): Promise<void> | void;
}

/**
 * Default notification port for Phase 6 stage 1 (O-08 / R-11):
 * emits a single structured log line without comment body or tokens.
 * Real external notification channels are implemented separately (P6-10 / P7-06).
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
