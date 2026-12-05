import type { ReleaseManifestV1 } from "./release-manifest";

export const APPROVAL_COMMAND_ENVIRONMENTS = ["uat", "production"] as const;
export type ApprovalCommandEnvironment = (typeof APPROVAL_COMMAND_ENVIRONMENTS)[number];

export interface ParsedApprovalCommand {
  environment: ApprovalCommandEnvironment;
  digest: string;
}

const APPROVAL_COMMAND_RE = /^\/approve-(uat|production) (sha256:[0-9a-f]{64})$/;

/**
 * Strictly parses an approval command from a PR comment body.
 * Strips only trailing whitespace/newlines; leading whitespace, extra lines,
 * quotes, uppercase characters, or malformed digests return null.
 */
export function parseApprovalCommand(body: string): ParsedApprovalCommand | null {
  if (typeof body !== "string") return null;
  const trimmedEnd = body.trimEnd();
  const match = APPROVAL_COMMAND_RE.exec(trimmedEnd);
  if (!match) return null;
  return {
    environment: match[1] as ApprovalCommandEnvironment,
    digest: match[2]!,
  };
}

export const APPROVAL_REJECTION_REASONS = [
  "not_a_command",
  "allowlist_empty",
  "author_not_user",
  "approver_not_allowed",
  "comment_edited",
  "repo_not_linked",
  "manifest_not_found",
] as const;

export type ApprovalRejectionReason = (typeof APPROVAL_REJECTION_REASONS)[number];

export interface ApprovalCommentInput {
  id: number;
  user: { id: number; type: string } | null | undefined;
  created_at: string;
  updated_at: string;
  body: string;
  html_url: string;
}

export interface ApprovalLinkedProjectInput {
  org_id: string;
  project_id: string;
  repo_id: number;
}

export interface ApprovalManifestInput {
  id: string;
  target_sha: string;
  digest: string;
  pipeline_runs: ReleaseManifestV1["pipeline_runs"];
}

export interface DecideApprovalReceiptInput {
  comment: ApprovalCommentInput;
  allowedApproverIds: readonly number[];
  linkedProject: ApprovalLinkedProjectInput | null;
  manifest: ApprovalManifestInput | null;
}

export interface ApprovalReceipt {
  environment: ApprovalCommandEnvironment;
  decision: "approved";
  target_sha: string;
  release_manifest_digest: string;
  pipeline_run_id: string;
  approver_github_user_id: number;
  source_comment_id: number;
  source_comment_url: string;
  source_repo_id: number;
  project_id: string;
  org_id: string;
  manifest_id: string;
  decided_at: string;
}

export type DecideApprovalReceiptResult =
  | { readonly ok: true; readonly receipt: ApprovalReceipt }
  | { readonly ok: false; readonly reason: ApprovalRejectionReason };

function compareCodePoints(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length) {
    const ca = a.codePointAt(i)!;
    const cb = b.codePointAt(i)!;
    if (ca !== cb) return ca - cb;
    i += ca > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

/**
 * Selects the pipeline_run_id recorded on an approval receipt:
 * uses the run with `workflow === "ci"` (canonical order if multiple),
 * or falls back to the first run after canonical sorting by `(workflow, run_id)`.
 */
export function selectApprovalPipelineRunId(
  pipelineRuns: ReleaseManifestV1["pipeline_runs"],
): string | null {
  if (pipelineRuns.length === 0) return null;
  const sorted = [...pipelineRuns]
    .map((run) => ({
      workflow: run.workflow.normalize("NFC"),
      run_id: run.run_id.normalize("NFC"),
    }))
    .sort(
      (a, b) =>
        compareCodePoints(a.workflow, b.workflow) ||
        compareCodePoints(a.run_id, b.run_id),
    );
  const ciRun = sorted.find((r) => r.workflow === "ci");
  return (ciRun ?? sorted[0]!).run_id;
}

/**
 * Pure fail-closed decision function for PR comment release approvals.
 */
export function decideApprovalReceipt(input: DecideApprovalReceiptInput): DecideApprovalReceiptResult {
  const command = parseApprovalCommand(input.comment.body);
  if (!command) {
    return { ok: false, reason: "not_a_command" };
  }

  if (input.allowedApproverIds.length === 0) {
    return { ok: false, reason: "allowlist_empty" };
  }

  const user = input.comment.user;
  if (!user || user.type !== "User") {
    return { ok: false, reason: "author_not_user" };
  }

  if (!Number.isSafeInteger(user.id) || user.id <= 0 || !input.allowedApproverIds.includes(user.id)) {
    return { ok: false, reason: "approver_not_allowed" };
  }

  const createdMs = Date.parse(input.comment.created_at);
  const updatedMs = Date.parse(input.comment.updated_at);
  if (Number.isNaN(createdMs) || Number.isNaN(updatedMs) || updatedMs !== createdMs) {
    return { ok: false, reason: "comment_edited" };
  }

  if (!input.linkedProject) {
    return { ok: false, reason: "repo_not_linked" };
  }

  if (!input.manifest || input.manifest.digest !== command.digest) {
    return { ok: false, reason: "manifest_not_found" };
  }

  const pipelineRunId = selectApprovalPipelineRunId(input.manifest.pipeline_runs);
  if (!pipelineRunId) {
    return { ok: false, reason: "manifest_not_found" };
  }

  return {
    ok: true,
    receipt: {
      environment: command.environment,
      decision: "approved",
      target_sha: input.manifest.target_sha,
      release_manifest_digest: input.manifest.digest,
      pipeline_run_id: pipelineRunId,
      approver_github_user_id: user.id,
      source_comment_id: input.comment.id,
      source_comment_url: input.comment.html_url,
      source_repo_id: input.linkedProject.repo_id,
      project_id: input.linkedProject.project_id,
      org_id: input.linkedProject.org_id,
      manifest_id: input.manifest.id,
      decided_at: input.comment.created_at,
    },
  };
}
