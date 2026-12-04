import { z } from "zod";
import { formatTaskBracketTitle } from "./github-issue";
import { ProjectGithubCheckSchema } from "./github-project";
import { GITHUB_ISSUE_PR_STATES, GithubSha40Schema } from "./github-sync";

export const TASK_BRANCH_SLUG_MAX_LENGTH = 40;
export const TASK_NUMBER_MAX = 999_999_999;

const BRANCH_REF_RE = /^ai\/t([1-9][0-9]{0,8})(?:-[a-z0-9-]*)?$/;
const PR_TITLE_REF_RE = /^\[([a-z0-9][a-z0-9-]{0,62})#([1-9][0-9]{0,8})\]/;
const PROJECT_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

function assertValidTaskNumber(taskNumber: number): void {
  if (!Number.isInteger(taskNumber) || taskNumber < 1 || taskNumber > TASK_NUMBER_MAX) {
    throw new RangeError(`taskNumber must be an integer between 1 and ${TASK_NUMBER_MAX}`);
  }
}

/**
 * Converts a task title into a safe ASCII branch slug (max 40 chars).
 */
export function slugifyTaskTitle(title: string): string {
  const normalized = title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return normalized.slice(0, TASK_BRANCH_SLUG_MAX_LENGTH).replace(/-+$/g, "");
}

/**
 * Generates deterministic branch name `ai/t<number>-<slug>` (or `ai/t<number>` when slug is empty).
 * Output satisfies migration 0019 `worktree_leases.branch` CHECK and worker-runtime `validateBranch`.
 */
export function taskBranchName(taskNumber: number, title: string): string {
  assertValidTaskNumber(taskNumber);
  const slug = slugifyTaskTitle(title);
  return slug.length > 0 ? `ai/t${taskNumber}-${slug}` : `ai/t${taskNumber}`;
}

/**
 * Generates PR title `[<project-slug>#<n>] <title>` (max 256 chars), matching P5-04 issue title format.
 */
export function taskPullRequestTitle(projectSlug: string, taskNumber: number, title: string): string {
  if (!PROJECT_SLUG_RE.test(projectSlug)) {
    throw new Error("projectSlug must match ^[a-z0-9][a-z0-9-]{0,62}$");
  }
  assertValidTaskNumber(taskNumber);
  return formatTaskBracketTitle(projectSlug, taskNumber, title);
}

/**
 * Parses `{ taskNumber }` from a branch name `ai/t<n>` or `ai/t<n>-<slug>`, or returns null.
 */
export function parseTaskRefFromBranch(headRef: string): { taskNumber: number } | null {
  if (typeof headRef !== "string") return null;
  const m = BRANCH_REF_RE.exec(headRef);
  if (!m) return null;
  return { taskNumber: Number(m[1]) };
}

/**
 * Parses `{ projectSlug, taskNumber }` from a PR title starting with `[<project-slug>#<n>]`, or returns null.
 */
export function parseTaskRefFromPrTitle(title: string): { projectSlug: string; taskNumber: number } | null {
  if (typeof title !== "string") return null;
  const m = PR_TITLE_REF_RE.exec(title);
  if (!m) return null;
  return { projectSlug: m[1]!, taskNumber: Number(m[2]) };
}

export const TASK_PR_MATCHED_BY = ["branch", "title"] as const;
export type TaskPrMatchedBy = (typeof TASK_PR_MATCHED_BY)[number];

export const TaskPullRequestSchema = z
  .object({
    repoId: z.number().int().positive().optional(),
    repoFullName: z.string(),
    number: z.number().int().positive(),
    title: z.string(),
    state: z.enum(GITHUB_ISSUE_PR_STATES),
    merged: z.boolean(),
    draft: z.boolean(),
    headRef: z.string(),
    headSha: GithubSha40Schema,
    baseRef: z.string(),
    baseSha: GithubSha40Schema,
    matchedBy: z.enum(TASK_PR_MATCHED_BY),
    htmlUrl: z.string().nullable(),
    ghUpdatedAt: z.string(),
    checks: z.array(ProjectGithubCheckSchema).optional(),
  })
  .strict();
export type TaskPullRequest = z.infer<typeof TaskPullRequestSchema>;

export const TaskPullRequestsResponseSchema = z
  .object({
    items: z.array(TaskPullRequestSchema),
  })
  .strict();
export type TaskPullRequestsResponse = z.infer<typeof TaskPullRequestsResponseSchema>;

/**
 * Resolves a task number and match source from PR metadata for a specific project slug.
 * Returns null if neither matches, title slug differs, or branch and title point to different tasks.
 */
export function resolveTaskRefFromPullRequest(input: {
  headRef: string;
  title: string;
  projectSlug: string;
}): { taskNumber: number; matchedBy: TaskPrMatchedBy } | null {
  const fromBranch = parseTaskRefFromBranch(input.headRef)?.taskNumber ?? null;
  const parsedTitle = parseTaskRefFromPrTitle(input.title);
  const fromTitle = parsedTitle && parsedTitle.projectSlug === input.projectSlug ? parsedTitle.taskNumber : null;

  if (fromBranch !== null && fromTitle !== null && fromBranch !== fromTitle) {
    return null;
  }

  const taskNumber = fromBranch ?? fromTitle;
  if (taskNumber === null) {
    return null;
  }

  return {
    taskNumber,
    matchedBy: fromBranch !== null ? "branch" : "title",
  };
}
