import { redact } from "@aidevteam/contracts";
import {
  ApprovalRecordedPayloadSchema,
  ApprovalRejectedPayloadSchema,
  DailyDigestPayloadSchema,
  HotfixOpenedPayloadSchema,
  RunAlertFiringPayloadSchema,
  type NotificationEventKind,
} from "./types";

export const NOTICE_NO_REPLY_APPROVAL =
  "Email này chỉ để thông báo. Không trả lời email để duyệt; duyệt chỉ bằng comment trên PR.";

export const NOTICE_INFO_ONLY_NO_APPROVAL =
  "Email này chỉ để báo tin. Không trả lời email để duyệt. Duyệt chỉ qua comment `/approve-*` trên PR.";

export const NOTICE_SECURITY_INCIDENT =
  "Nếu bạn không thực hiện lệnh này, hãy coi là sự cố bảo mật.";

export const NOTICE_OWNER_ABSENT_PAUSE =
  "Owner vắng mặt: hotfix dừng chờ; không tự duyệt khi email lỗi hoặc không có phản hồi.";

export interface RenderedEmail {
  subject: string;
  text: string;
}

function formatUtcTimestamp(rawIso: string): string {
  const parsed = new Date(rawIso);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("invalid occurred_at timestamp");
  }
  return parsed.toISOString();
}

function sanitizeLineValue(value: string): string {
  return redact(value).replace(/[\r\n\0]+/g, " ").trim();
}

/**
 * Render a plain-text notification email from a validated outbox event and payload.
 * Never includes HTML, comment body, tokens, or approval action links/buttons.
 */
export function renderNotificationEmail(eventKind: NotificationEventKind, rawPayload: unknown): RenderedEmail {
  if (eventKind === "release_approval_recorded") {
    const payload = ApprovalRecordedPayloadSchema.parse(rawPayload);
    const env = payload.environment ?? "unknown";
    const subject = `[Control Center] release_approval_recorded (${env})`;
    const text = [
      "Event: release_approval_recorded",
      `Environment: ${env}`,
      `Digest: ${payload.digest ?? "none"}`,
      `Approver GitHub User ID: ${payload.approver_github_user_id ?? "none"}`,
      `Comment/PR URL: ${sanitizeLineValue(payload.comment_url)}`,
      `Time (UTC): ${formatUtcTimestamp(payload.occurred_at)}`,
      "",
      NOTICE_NO_REPLY_APPROVAL,
      NOTICE_SECURITY_INCIDENT,
    ].join("\n");
    return { subject, text };
  }

  if (eventKind === "release_approval_rejected") {
    const payload = ApprovalRejectedPayloadSchema.parse(rawPayload);
    const env = payload.environment ?? "unknown";
    const subject = `[Control Center] release_approval_rejected (${env})`;
    const text = [
      "Event: release_approval_rejected",
      `Environment: ${env}`,
      `Digest: ${payload.digest ?? "none"}`,
      `Approver GitHub User ID: ${payload.approver_github_user_id ?? "none"}`,
      `Reason: ${sanitizeLineValue(payload.reason)}`,
      `Comment/PR URL: ${sanitizeLineValue(payload.comment_url)}`,
      `Time (UTC): ${formatUtcTimestamp(payload.occurred_at)}`,
      "",
      NOTICE_NO_REPLY_APPROVAL,
    ].join("\n");
    return { subject, text };
  }

  if (eventKind === "hotfix_opened") {
    const payload = HotfixOpenedPayloadSchema.parse(rawPayload);
    const subject = `[Control Center] hotfix_opened (${payload.incident_id} ${payload.severity})`;
    const text = [
      "Event: hotfix_opened",
      `Project: ${sanitizeLineValue(payload.project_slug)} (${payload.project_id})`,
      `Incident ID: ${payload.incident_id}`,
      `Severity: ${payload.severity}`,
      `Opened By GitHub User ID: ${payload.opened_by_github_user_id}`,
      `Hotfix ID: ${payload.hotfix_id}`,
      `Time (UTC): ${formatUtcTimestamp(payload.occurred_at)}`,
      "",
      NOTICE_OWNER_ABSENT_PAUSE,
      NOTICE_NO_REPLY_APPROVAL,
    ].join("\n");
    return { subject, text };
  }

  if (eventKind === "run_alert_firing") {
    const payload = RunAlertFiringPayloadSchema.parse(rawPayload);
    const orgSlug = sanitizeLineValue(payload.org_slug);
    const subject = `[Control Center] run_alert_firing (${orgSlug} / ${payload.rule})`;
    const text = [
      "Event: run_alert_firing",
      `Org: ${orgSlug}`,
      `Rule: ${payload.rule}`,
      `Value: ${payload.value}`,
      `Threshold: ${payload.threshold}`,
      `Window: ${payload.window}`,
      `Evaluated At (UTC): ${formatUtcTimestamp(payload.evaluated_at)}`,
      "Xem trang Số liệu thực thi run trong Control Center.",
      "",
      NOTICE_INFO_ONLY_NO_APPROVAL,
    ].join("\n");
    return { subject, text };
  }

  if (eventKind === "daily_digest") {
    const payload = DailyDigestPayloadSchema.parse(rawPayload);
    const orgSlug = sanitizeLineValue(payload.org_slug);
    const windowSummary =
      payload.trains.by_window && payload.trains.by_window.length > 0
        ? ` [${payload.trains.by_window.map((w) => `${w.train_window}: open=${w.open}, manifest_attached=${w.manifest_attached}`).join("; ")}]`
        : "";
    const subject = `[Control Center] daily_digest (${orgSlug} ${payload.date})`;
    const tz = payload.timezone ?? "Asia/Ho_Chi_Minh";
    const text = [
      "Event: daily_digest",
      `Org: ${orgSlug}`,
      `Date (${tz}): ${payload.date}`,
      `Runs (24h): succeeded=${payload.runs.succeeded}, failed=${payload.runs.failed}, cancelled=${payload.runs.cancelled}`,
      `Approvals (24h): uat=${payload.approvals.uat}, production=${payload.approvals.production}, rejected=${payload.approvals.rejected}`,
      `Hotfix Opened (24h): ${payload.hotfixes_opened}`,
      `Release Trains (24h): open=${payload.trains.open}, manifest_attached=${payload.trains.manifest_attached}${windowSummary}`,
      `Alerts Firing: ${payload.alerts_firing.length > 0 ? payload.alerts_firing.join(", ") : "none"}`,
      "Xem trang Số liệu thực thi run trong Control Center.",
      "",
      NOTICE_INFO_ONLY_NO_APPROVAL,
    ].join("\n");
    return { subject, text };
  }

  throw new Error(`unsupported notification event_kind: ${String(eventKind)}`);
}
