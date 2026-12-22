import type { PoolClient } from "@aidevteam/db";
import {
  ApprovalRecordedPayloadSchema,
  ApprovalRejectedPayloadSchema,
  DailyDigestPayloadSchema,
  HotfixOpenedPayloadSchema,
  NOTIFICATION_CHANNEL,
  RunAlertFiringPayloadSchema,
  sanitizeOutboxReason,
  type EnqueueNotificationInput,
} from "./types";

function buildStrictPayload(input: EnqueueNotificationInput): Record<string, unknown> {
  if (input.eventKind === "run_alert_firing") {
    return RunAlertFiringPayloadSchema.parse({
      org_slug: input.orgSlug,
      rule: input.rule,
      value: input.value,
      threshold: input.threshold,
      window: input.window,
      evaluated_at: input.evaluatedAt.toISOString(),
    });
  }
  if (input.eventKind === "daily_digest") {
    return DailyDigestPayloadSchema.parse({
      org_slug: input.orgSlug,
      date: input.date,
      ...(input.timezone ? { timezone: input.timezone } : {}),
      runs: {
        succeeded: input.runs.succeeded,
        failed: input.runs.failed,
        cancelled: input.runs.cancelled,
      },
      approvals: {
        uat: input.approvals.uat,
        production: input.approvals.production,
        rejected: input.approvals.rejected,
      },
      hotfixes_opened: input.hotfixesOpened,
      trains: {
        open: input.trains.open,
        manifest_attached: input.trains.manifestAttached,
        ...(input.trains.byWindow && input.trains.byWindow.length > 0
          ? {
              by_window: input.trains.byWindow.map((w) => ({
                train_window: w.trainWindow,
                open: w.open,
                manifest_attached: w.manifestAttached,
              })),
            }
          : {}),
      },
      alerts_firing: input.alertsFiring,
    });
  }
  const occurredAt = (input.occurredAt ?? new Date()).toISOString();
  if (input.eventKind === "release_approval_recorded") {
    return ApprovalRecordedPayloadSchema.parse({
      environment: input.environment,
      digest: input.digest,
      approver_github_user_id: input.approverGithubUserId,
      comment_url: input.commentUrl,
      occurred_at: occurredAt,
    });
  }
  if (input.eventKind === "release_approval_rejected") {
    return ApprovalRejectedPayloadSchema.parse({
      environment: input.environment,
      digest: input.digest,
      approver_github_user_id: input.approverGithubUserId,
      comment_url: input.commentUrl,
      reason: sanitizeOutboxReason(input.reason),
      occurred_at: occurredAt,
    });
  }
  return HotfixOpenedPayloadSchema.parse({
    project_id: input.projectId,
    project_slug: input.projectSlug,
    hotfix_id: input.hotfixId,
    incident_id: input.incidentId,
    severity: input.severity,
    opened_by_github_user_id: input.openedByGithubUserId,
    occurred_at: occurredAt,
  });
}

/**
 * Insert a notification row into notification_outbox using the caller's transaction client.
 * Returns the inserted row ID, or null if skipped by dedupe_key conflict.
 * Never stores comment bodies, email addresses, or tokens.
 */
export async function enqueueNotificationOutbox(
  client: PoolClient,
  input: EnqueueNotificationInput,
): Promise<string | null> {
  const dedupeKey = input.dedupeKey ?? null;
  if (dedupeKey !== null && (dedupeKey.length === 0 || dedupeKey.length > 200)) {
    throw new Error("dedupeKey must be between 1 and 200 characters");
  }
  const payload = buildStrictPayload(input);
  const res = await client.query<{ id: string }>(
    `INSERT INTO notification_outbox (org_id, channel, event_kind, payload, dedupe_key)
     VALUES ($1, $2, $3, $4::jsonb, $5)
     ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [input.orgId, NOTIFICATION_CHANNEL, input.eventKind, JSON.stringify(payload), dedupeKey],
  );
  return res.rows[0]?.id ?? null;
}
