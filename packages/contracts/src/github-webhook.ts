import { z } from "zod";

/**
 * GitHub webhook event allowlist (P5-02).
 * Events outside this set are persisted as status='ignored' with payload=NULL.
 */
export const GITHUB_WEBHOOK_EVENT_ALLOWLIST = [
  "ping",
  "installation",
  "installation_repositories",
  "repository",
  "issues",
  "issue_comment",
  "pull_request",
  "pull_request_review",
  "check_run",
  "check_suite",
  "status",
  "workflow_run",
  "push",
] as const;

export type GithubWebhookAllowedEvent = (typeof GITHUB_WEBHOOK_EVENT_ALLOWLIST)[number];

const ALLOWLIST_SET = new Set<string>(GITHUB_WEBHOOK_EVENT_ALLOWLIST);

export function isAllowedGithubWebhookEvent(event: string): event is GithubWebhookAllowedEvent {
  return ALLOWLIST_SET.has(event);
}

/** X-GitHub-Event header: lowercase ASCII letters and underscores, 1..64 chars. */
export const GithubWebhookEventSchema = z
  .string()
  .regex(/^[a-z_]{1,64}$/, "X-GitHub-Event must match ^[a-z_]{1,64}$");

/** X-GitHub-Delivery header: GUID (8-4-4-4-12 hex). */
export const GithubWebhookDeliveryIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "X-GitHub-Delivery must be a GUID");

/** X-Hub-Signature-256 header: sha256=<64 lowercase hex chars>. */
export const GithubWebhookSignatureSchema = z
  .string()
  .regex(/^sha256=[0-9a-f]{64}$/, "X-Hub-Signature-256 must be sha256=<64 lowercase hex>");

export const GithubWebhookHeadersSchema = z.object({
  signature256: GithubWebhookSignatureSchema,
  event: GithubWebhookEventSchema,
  deliveryId: GithubWebhookDeliveryIdSchema,
});

export const GithubWebhookResponseSchema = z.object({
  status: z.enum(["accepted", "duplicate", "ignored"]),
});

export type GithubWebhookResponse = z.infer<typeof GithubWebhookResponseSchema>;
