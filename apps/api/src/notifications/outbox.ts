import type { PoolClient } from "@aidevteam/db";
import {
  ApprovalRecordedPayloadSchema,
  ApprovalRejectedPayloadSchema,
  HotfixOpenedPayloadSchema,
  NOTIFICATION_CHANNEL,
  sanitizeOutboxReason,
  type EnqueueNotificationInput,
} from "./types";

function buildStrictPayload(input: EnqueueNotificationInput): Record<string, unknown> {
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
 * Never stores comment bodies, email addresses, or tokens.
 */
export async function enqueueNotificationOutbox(
  client: PoolClient,
  input: EnqueueNotificationInput,
): Promise<string> {
  const payload = buildStrictPayload(input);
  const res = await client.query<{ id: string }>(
    `INSERT INTO notification_outbox (org_id, channel, event_kind, payload)
     VALUES ($1, $2, $3, $4::jsonb)
     RETURNING id`,
    [input.orgId, NOTIFICATION_CHANNEL, input.eventKind, JSON.stringify(payload)],
  );
  return res.rows[0]!.id;
}
