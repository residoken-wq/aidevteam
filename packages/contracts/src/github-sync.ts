import { z } from "zod";
import { rejectNullBytes } from "./common";

export const GITHUB_SYNC_HANDLED_EVENTS = [
  "repository",
  "installation_repositories",
  "installation",
  "pull_request",
  "issues",
  "issue_comment",
  "check_run",
  "status",
] as const;

export type GithubSyncHandledEvent = (typeof GITHUB_SYNC_HANDLED_EVENTS)[number];

export const GITHUB_SYNC_SKIPPED_EVENTS = [
  "ping",
  "push",
  "pull_request_review",
  "check_suite",
  "workflow_run",
] as const;

export const GITHUB_DELIVERY_PROCESS_STATES = ["pending", "done", "skipped", "failed"] as const;
export type GithubDeliveryProcessState = (typeof GITHUB_DELIVERY_PROCESS_STATES)[number];

export const GITHUB_CHECK_RUN_STATUSES = [
  "queued",
  "in_progress",
  "completed",
  "waiting",
  "requested",
  "pending",
] as const;
export type GithubCheckRunStatus = (typeof GITHUB_CHECK_RUN_STATUSES)[number];

export const GITHUB_COMMIT_STATUS_STATES = ["error", "failure", "pending", "success"] as const;
export type GithubCommitStatusState = (typeof GITHUB_COMMIT_STATUS_STATES)[number];

export const GITHUB_ISSUE_PR_STATES = ["open", "closed"] as const;
export type GithubIssuePrState = (typeof GITHUB_ISSUE_PR_STATES)[number];

export const GithubIdSchema = z.number().int().positive();

export const GithubSha40Schema = z
  .string()
  .regex(/^[0-9a-f]{40}$/, "expected 40 lowercase hex characters");

export const GithubTimestampSchema = z
  .string()
  .refine(
    (v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(v) && !Number.isNaN(Date.parse(v)),
    "invalid ISO-8601 timestamp",
  );

export const GithubRepoFullNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/, "expected owner/repo");

export const GithubRepositoryPayloadSchema = z
  .object({
    id: GithubIdSchema,
    full_name: GithubRepoFullNameSchema,
    private: z.boolean().optional(),
    archived: z.boolean().optional(),
    default_branch: rejectNullBytes(z.string().min(1)).optional(),
    updated_at: z.union([GithubTimestampSchema, z.number().int().nonnegative()]).nullable().optional(),
  })
  .passthrough();

export const GithubInstallationRefSchema = z
  .object({
    id: GithubIdSchema,
  })
  .passthrough();

export const GithubRepoListItemSchema = z
  .object({
    id: GithubIdSchema,
    full_name: GithubRepoFullNameSchema,
    private: z.boolean().optional(),
  })
  .passthrough();

export const GithubUserRefSchema = z
  .object({
    login: rejectNullBytes(z.string().min(1)),
  })
  .passthrough();

export const GithubRepositoryEventPayloadSchema = z
  .object({
    action: rejectNullBytes(z.string().min(1)),
    repository: GithubRepositoryPayloadSchema,
    installation: GithubInstallationRefSchema.optional(),
  })
  .passthrough();

export const GithubInstallationRepositoriesEventPayloadSchema = z
  .object({
    action: z.enum(["added", "removed"]),
    installation: GithubInstallationRefSchema,
    repositories_added: z.array(GithubRepoListItemSchema).optional(),
    repositories_removed: z.array(GithubRepoListItemSchema).optional(),
  })
  .passthrough()
  .superRefine((val, ctx) => {
    if (val.action === "added" && !val.repositories_added) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["repositories_added"],
        message: "repositories_added is required when action is 'added'",
      });
    }
    if (val.action === "removed" && !val.repositories_removed) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["repositories_removed"],
        message: "repositories_removed is required when action is 'removed'",
      });
    }
  });

export const GithubInstallationEventPayloadSchema = z
  .object({
    action: rejectNullBytes(z.string().min(1)),
    installation: GithubInstallationRefSchema,
    repositories: z.array(GithubRepoListItemSchema).optional(),
  })
  .passthrough();

export const GithubPullRequestEventPayloadSchema = z
  .object({
    action: rejectNullBytes(z.string().min(1)),
    number: z.number().int().positive().optional(),
    repository: GithubRepositoryPayloadSchema,
    installation: GithubInstallationRefSchema.optional(),
    pull_request: z
      .object({
        id: GithubIdSchema,
        number: z.number().int().positive(),
        title: rejectNullBytes(z.string().min(1)),
        state: z.enum(GITHUB_ISSUE_PR_STATES),
        merged: z.boolean().default(false),
        draft: z.boolean().default(false),
        head: z
          .object({
            ref: rejectNullBytes(z.string().min(1)),
            sha: GithubSha40Schema,
            // GitHub pull_request webhook docs: `head.repo` is null when the head fork repository was deleted;
            // whether `head.repo` or `head.repo.id` can be omitted on partial payloads is UNVERIFIED, so accept nullish.
            // Ref: https://docs.github.com/en/webhooks/webhook-events-and-payloads#pull_request
            repo: z
              .object({
                id: GithubIdSchema.nullable().optional(),
              })
              .passthrough()
              .nullable()
              .optional(),
          })
          .passthrough(),
        base: z
          .object({
            ref: rejectNullBytes(z.string().min(1)),
            sha: GithubSha40Schema,
          })
          .passthrough(),
        user: GithubUserRefSchema.nullable().optional(),
        html_url: z.string().url().optional(),
        updated_at: GithubTimestampSchema,
      })
      .passthrough(),
  })
  .passthrough();

export const GithubIssuesEventPayloadSchema = z
  .object({
    action: rejectNullBytes(z.string().min(1)),
    repository: GithubRepositoryPayloadSchema,
    installation: GithubInstallationRefSchema.optional(),
    issue: z
      .object({
        id: GithubIdSchema,
        number: z.number().int().positive(),
        title: rejectNullBytes(z.string().min(1)),
        state: z.enum(GITHUB_ISSUE_PR_STATES),
        user: GithubUserRefSchema.nullable().optional(),
        html_url: z.string().url().optional(),
        updated_at: GithubTimestampSchema,
        pull_request: z.unknown().optional(),
      })
      .passthrough(),
  })
  .passthrough();

export const GithubIssueCommentEventPayloadSchema = z
  .object({
    action: rejectNullBytes(z.string().min(1)),
    repository: GithubRepositoryPayloadSchema,
    installation: GithubInstallationRefSchema.optional(),
    issue: z
      .object({
        number: z.number().int().positive(),
        pull_request: z.unknown().optional(),
      })
      .passthrough(),
    comment: z
      .object({
        id: GithubIdSchema,
        body: z.string().nullable().optional(),
      })
      .passthrough(),
  })
  .passthrough();

export const GithubCheckRunEventPayloadSchema = z
  .object({
    action: rejectNullBytes(z.string().min(1)),
    repository: GithubRepositoryPayloadSchema,
    installation: GithubInstallationRefSchema.optional(),
    check_run: z
      .object({
        id: GithubIdSchema,
        head_sha: GithubSha40Schema,
        name: rejectNullBytes(z.string().min(1)),
        status: z.enum(GITHUB_CHECK_RUN_STATUSES),
        conclusion: rejectNullBytes(z.string().min(1)).nullable().optional(),
        started_at: GithubTimestampSchema.nullable().optional(),
        completed_at: GithubTimestampSchema.nullable().optional(),
        app: z
          .object({
            id: GithubIdSchema,
            slug: rejectNullBytes(z.string().min(1)).nullable().optional(),
          })
          .passthrough()
          .nullable()
          .optional(),
      })
      .passthrough(),
  })
  .passthrough();

export const GithubStatusEventPayloadSchema = z
  .object({
    id: GithubIdSchema,
    sha: GithubSha40Schema,
    context: rejectNullBytes(z.string().min(1)),
    state: z.enum(GITHUB_COMMIT_STATUS_STATES),
    updated_at: GithubTimestampSchema,
    repository: GithubRepositoryPayloadSchema,
    installation: GithubInstallationRefSchema.optional(),
  })
  .passthrough();

export type GithubRepositoryEventPayload = z.infer<typeof GithubRepositoryEventPayloadSchema>;
export type GithubInstallationRepositoriesEventPayload = z.infer<
  typeof GithubInstallationRepositoriesEventPayloadSchema
>;
export type GithubInstallationEventPayload = z.infer<typeof GithubInstallationEventPayloadSchema>;
export type GithubPullRequestEventPayload = z.infer<typeof GithubPullRequestEventPayloadSchema>;
export type GithubIssuesEventPayload = z.infer<typeof GithubIssuesEventPayloadSchema>;
export type GithubIssueCommentEventPayload = z.infer<typeof GithubIssueCommentEventPayloadSchema>;
export type GithubCheckRunEventPayload = z.infer<typeof GithubCheckRunEventPayloadSchema>;
export type GithubStatusEventPayload = z.infer<typeof GithubStatusEventPayloadSchema>;
