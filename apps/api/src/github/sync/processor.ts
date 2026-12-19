import {
  GITHUB_SYNC_HANDLED_EVENTS,
  GithubCheckRunEventPayloadSchema,
  GithubInstallationEventPayloadSchema,
  GithubInstallationRepositoriesEventPayloadSchema,
  GithubIssueCommentEventPayloadSchema,
  GithubIssuesEventPayloadSchema,
  GithubPullRequestEventPayloadSchema,
  GithubRepositoryEventPayloadSchema,
  GithubStatusEventPayloadSchema,
  redact,
  type GithubCheckRunStatus,
  type GithubCommitStatusState,
  type GithubIssuePrState,
} from "@aidevteam/contracts";
import type { ZodError } from "zod";

export interface DeliveryToProcess {
  id: string;
  event: string;
  action: string | null;
  installationId: number | null;
  payload: unknown;
  receivedAt: Date;
}

export interface RepositoryUpsertData {
  id: number;
  installationId: number | null;
  fullName: string;
  private: boolean | null;
  archived: boolean | null;
  defaultBranch: string | null;
  removedAt: Date | null;
  markRemoved: boolean;
  clearRemoved: boolean;
  ghUpdatedAt: Date | null;
}

export interface PullRequestUpsertData {
  repoId: number;
  number: number;
  ghId: number;
  title: string;
  state: GithubIssuePrState;
  merged: boolean;
  draft: boolean;
  headRef: string;
  headSha: string;
  headRepoId: number | null;
  baseRef: string;
  baseSha: string;
  authorLogin: string | null;
  htmlUrl: string | null;
  ghUpdatedAt: Date;
}

export interface IssueUpsertData {
  repoId: number;
  number: number;
  ghId: number;
  title: string;
  state: GithubIssuePrState;
  authorLogin: string | null;
  htmlUrl: string | null;
  ghUpdatedAt: Date;
}

export interface CheckRunUpsertData {
  id: number;
  repoId: number;
  headSha: string;
  name: string;
  status: GithubCheckRunStatus;
  conclusion: string | null;
  appId: number | null;
  appSlug: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
}

export interface CommitStatusUpsertData {
  id: number;
  repoId: number;
  sha: string;
  context: string;
  state: GithubCommitStatusState;
  ghUpdatedAt: Date;
}

export interface ApprovalVerificationEnqueueData {
  repoId: number;
  commentId: number;
}

export type SyncOperation =
  | { kind: "upsert_repository"; repo: RepositoryUpsertData }
  | { kind: "mark_installation_repositories_removed"; installationId: number; removedAt: Date }
  | { kind: "upsert_pull_request"; pr: PullRequestUpsertData }
  | { kind: "upsert_issue"; issue: IssueUpsertData }
  | { kind: "upsert_check_run"; checkRun: CheckRunUpsertData }
  | { kind: "upsert_commit_status"; commitStatus: CommitStatusUpsertData }
  | { kind: "enqueue_approval_verification"; verification: ApprovalVerificationEnqueueData };

export type ProcessPayloadResult =
  | { outcome: "skip"; reason: string }
  | { outcome: "invalid"; error: string }
  | { outcome: "apply"; operations: SyncOperation[] };

const HANDLED_EVENT_SET = new Set<string>(GITHUB_SYNC_HANDLED_EVENTS);
const MAX_TITLE_LENGTH = 500;
const MAX_ERROR_LENGTH = 500;

function formatZodError(event: string, err: ZodError): string {
  const details = err.issues
    .slice(0, 4)
    .map((issue) => `${issue.path.join(".") || "payload"}: ${issue.message}`)
    .join("; ");
  return redact(`invalid ${event} payload: ${details}`).slice(0, MAX_ERROR_LENGTH);
}

function parseOptionalIsoDate(val: string | number | null | undefined): Date | null {
  if (typeof val !== "string") return null;
  const ms = Date.parse(val);
  return Number.isNaN(ms) ? null : new Date(ms);
}

export function buildMinimalRepoOp(
  repo: {
    id: number;
    full_name: string;
    private?: boolean | null;
    archived?: boolean | null;
    default_branch?: string | null;
    updated_at?: string | number | null;
  },
  installationId: number | null,
  flags: { markRemoved: boolean; clearRemoved: boolean; removedAt: Date | null },
): Extract<SyncOperation, { kind: "upsert_repository" }> {
  return {
    kind: "upsert_repository",
    repo: {
      id: repo.id,
      installationId,
      fullName: repo.full_name,
      private: repo.private ?? null,
      archived: repo.archived ?? null,
      defaultBranch: repo.default_branch ?? null,
      removedAt: flags.removedAt,
      markRemoved: flags.markRemoved,
      clearRemoved: flags.clearRemoved,
      ghUpdatedAt: parseOptionalIsoDate(repo.updated_at),
    },
  };
}

/**
 * Pure function transforming a stored GitHub webhook delivery into sync operations.
 * Deliberately ignores body/description, comment content, email, and avatar URLs.
 */
export function processDeliveryPayload(
  delivery: DeliveryToProcess,
  now: Date = new Date(),
): ProcessPayloadResult {
  if (!HANDLED_EVENT_SET.has(delivery.event)) {
    return { outcome: "skip", reason: `skipped_event:${delivery.event}` };
  }

  if (delivery.payload === null || typeof delivery.payload !== "object" || Array.isArray(delivery.payload)) {
    return { outcome: "invalid", error: `invalid ${delivery.event} payload: expected object` };
  }

  switch (delivery.event) {
    case "repository": {
      const parsed = GithubRepositoryEventPayloadSchema.safeParse(delivery.payload);
      if (!parsed.success) {
        return { outcome: "invalid", error: formatZodError("repository", parsed.error) };
      }
      const data = parsed.data;
      const isDeleted = data.action === "deleted";
      return {
        outcome: "apply",
        operations: [
          buildMinimalRepoOp(
            data.repository,
            data.installation?.id ?? delivery.installationId ?? null,
            {
              markRemoved: isDeleted,
              clearRemoved: false,
              removedAt: isDeleted ? now : null,
            },
          ),
        ],
      };
    }

    case "installation_repositories": {
      const parsed = GithubInstallationRepositoriesEventPayloadSchema.safeParse(delivery.payload);
      if (!parsed.success) {
        return { outcome: "invalid", error: formatZodError("installation_repositories", parsed.error) };
      }
      const data = parsed.data;
      if (data.action === "added") {
        const ops = (data.repositories_added ?? []).map((repo) =>
          buildMinimalRepoOp(repo, data.installation.id, {
            markRemoved: false,
            clearRemoved: true,
            removedAt: null,
          }),
        );
        return { outcome: "apply", operations: ops };
      }
      const ops = (data.repositories_removed ?? []).map((repo) =>
        buildMinimalRepoOp(repo, data.installation.id, {
          markRemoved: true,
          clearRemoved: false,
          removedAt: now,
        }),
      );
      return { outcome: "apply", operations: ops };
    }

    case "installation": {
      const parsed = GithubInstallationEventPayloadSchema.safeParse(delivery.payload);
      if (!parsed.success) {
        return { outcome: "invalid", error: formatZodError("installation", parsed.error) };
      }
      const data = parsed.data;
      if (data.action === "deleted" || data.action === "suspend") {
        return {
          outcome: "apply",
          operations: [
            {
              kind: "mark_installation_repositories_removed",
              installationId: data.installation.id,
              removedAt: now,
            },
          ],
        };
      }
      if (data.action === "created" || data.action === "unsuspend") {
        const ops = (data.repositories ?? []).map((repo) =>
          buildMinimalRepoOp(repo, data.installation.id, {
            markRemoved: false,
            clearRemoved: true,
            removedAt: null,
          }),
        );
        return { outcome: "apply", operations: ops };
      }
      return { outcome: "skip", reason: `skipped_installation_action:${data.action}` };
    }

    case "pull_request": {
      const parsed = GithubPullRequestEventPayloadSchema.safeParse(delivery.payload);
      if (!parsed.success) {
        return { outcome: "invalid", error: formatZodError("pull_request", parsed.error) };
      }
      const data = parsed.data;
      const pr = data.pull_request;
      return {
        outcome: "apply",
        operations: [
          buildMinimalRepoOp(
            data.repository,
            data.installation?.id ?? delivery.installationId ?? null,
            { markRemoved: false, clearRemoved: false, removedAt: null },
          ),
          {
            kind: "upsert_pull_request",
            pr: {
              repoId: data.repository.id,
              number: pr.number,
              ghId: pr.id,
              title: pr.title.slice(0, MAX_TITLE_LENGTH),
              state: pr.state,
              merged: pr.merged,
              draft: pr.draft,
              headRef: pr.head.ref,
              headSha: pr.head.sha,
              headRepoId: pr.head.repo?.id ?? null,
              baseRef: pr.base.ref,
              baseSha: pr.base.sha,
              authorLogin: pr.user?.login ?? null,
              htmlUrl: pr.html_url ?? null,
              ghUpdatedAt: new Date(pr.updated_at),
            },
          },
        ],
      };
    }

    case "issues": {
      const parsed = GithubIssuesEventPayloadSchema.safeParse(delivery.payload);
      if (!parsed.success) {
        return { outcome: "invalid", error: formatZodError("issues", parsed.error) };
      }
      const data = parsed.data;
      if (data.issue.pull_request !== undefined && data.issue.pull_request !== null) {
        return { outcome: "skip", reason: "issue_is_pull_request" };
      }
      const issue = data.issue;
      return {
        outcome: "apply",
        operations: [
          buildMinimalRepoOp(
            data.repository,
            data.installation?.id ?? delivery.installationId ?? null,
            { markRemoved: false, clearRemoved: false, removedAt: null },
          ),
          {
            kind: "upsert_issue",
            issue: {
              repoId: data.repository.id,
              number: issue.number,
              ghId: issue.id,
              title: issue.title.slice(0, MAX_TITLE_LENGTH),
              state: issue.state,
              authorLogin: issue.user?.login ?? null,
              htmlUrl: issue.html_url ?? null,
              ghUpdatedAt: new Date(issue.updated_at),
            },
          },
        ],
      };
    }

    case "issue_comment": {
      const parsed = GithubIssueCommentEventPayloadSchema.safeParse(delivery.payload);
      if (!parsed.success) {
        return { outcome: "invalid", error: formatZodError("issue_comment", parsed.error) };
      }
      const data = parsed.data;
      if (data.action !== "created") {
        return { outcome: "skip", reason: `skipped_issue_comment_action:${data.action}` };
      }
      if (data.issue.pull_request === undefined || data.issue.pull_request === null) {
        return { outcome: "skip", reason: "issue_comment_not_pull_request" };
      }
      if (typeof data.comment.body !== "string" || !data.comment.body.startsWith("/approve-")) {
        return { outcome: "skip", reason: "issue_comment_not_approval_command" };
      }
      return {
        outcome: "apply",
        operations: [
          buildMinimalRepoOp(
            data.repository,
            data.installation?.id ?? delivery.installationId ?? null,
            { markRemoved: false, clearRemoved: false, removedAt: null },
          ),
          {
            kind: "enqueue_approval_verification",
            verification: {
              repoId: data.repository.id,
              commentId: data.comment.id,
            },
          },
        ],
      };
    }

    case "check_run": {
      const parsed = GithubCheckRunEventPayloadSchema.safeParse(delivery.payload);
      if (!parsed.success) {
        return { outcome: "invalid", error: formatZodError("check_run", parsed.error) };
      }
      const data = parsed.data;
      const cr = data.check_run;
      return {
        outcome: "apply",
        operations: [
          buildMinimalRepoOp(
            data.repository,
            data.installation?.id ?? delivery.installationId ?? null,
            { markRemoved: false, clearRemoved: false, removedAt: null },
          ),
          {
            kind: "upsert_check_run",
            checkRun: {
              id: cr.id,
              repoId: data.repository.id,
              headSha: cr.head_sha,
              name: cr.name,
              status: cr.status,
              conclusion: cr.conclusion ?? null,
              appId: cr.app?.id ?? null,
              appSlug: cr.app?.slug ?? null,
              startedAt: parseOptionalIsoDate(cr.started_at),
              completedAt: parseOptionalIsoDate(cr.completed_at),
            },
          },
        ],
      };
    }

    case "status": {
      const parsed = GithubStatusEventPayloadSchema.safeParse(delivery.payload);
      if (!parsed.success) {
        return { outcome: "invalid", error: formatZodError("status", parsed.error) };
      }
      const data = parsed.data;
      return {
        outcome: "apply",
        operations: [
          buildMinimalRepoOp(
            data.repository,
            data.installation?.id ?? delivery.installationId ?? null,
            { markRemoved: false, clearRemoved: false, removedAt: null },
          ),
          {
            kind: "upsert_commit_status",
            commitStatus: {
              id: data.id,
              repoId: data.repository.id,
              sha: data.sha,
              context: data.context,
              state: data.state,
              ghUpdatedAt: new Date(data.updated_at),
            },
          },
        ],
      };
    }

    default:
      return { outcome: "skip", reason: `skipped_event:${delivery.event}` };
  }
}
