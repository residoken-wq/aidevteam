import {
  computeReleaseManifestDigest,
  decideApprovalReceipt,
  parseApprovalCommand,
  parseReleaseManifest,
  redact,
  type ApprovalLinkedProjectInput,
  type ApprovalManifestInput,
} from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";
import { writeAudit } from "../audit";
import { GithubClientInputError, GithubHttpError } from "../github/client/errors";
import type { GithubApiIssueComment, GithubHttpClient } from "../github/client/github-http";
import {
  APPROVAL_VERIFY_GITHUB_PERMISSIONS,
  type InstallationTokenProvider,
} from "../github/client/installation-token";
import type { ApprovalNotificationPort } from "./notification.port";

export const APPROVAL_VERIFY_LEASE_MINUTES = 5;
export const APPROVAL_VERIFY_MAX_ATTEMPTS = 5;
export const DEFAULT_APPROVAL_VERIFY_BATCH_SIZE = 10;

const PR_COMMENT_URL_RE =
  /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[0-9]+#issuecomment-[0-9]+$/;

export interface ApprovalVerifyGithubClient {
  getApprovalVerifyToken(repoId: number, installationId?: number): Promise<string>;
  getIssueComment(
    token: string,
    owner: string,
    repo: string,
    commentId: number,
  ): Promise<GithubApiIssueComment>;
}

export function createApprovalVerifyGithubClient(
  httpClient: GithubHttpClient,
  tokenProvider: InstallationTokenProvider,
): ApprovalVerifyGithubClient {
  return {
    // Platform exception (MO-07): release approval comment verification (/approve-*) for Control Center
    // intentionally keeps the platform-global GitHub App installation rather than per-org installations.
    getApprovalVerifyToken: (repoId: number, installationId?: number) =>
      tokenProvider.getToken(APPROVAL_VERIFY_GITHUB_PERMISSIONS, installationId, [repoId]),
    getIssueComment: (token, owner, repo, commentId) =>
      httpClient.getIssueComment(token, owner, repo, commentId),
  };
}

export interface ClaimedApprovalVerification {
  id: string;
  orgId: string | null;
  repoId: number;
  commentId: number;
  attempts: number;
}

export interface ApprovalVerifyServiceOptions {
  leaseMinutes?: number;
  maxAttempts?: number;
}

function safeReasonCode(raw: string): string {
  return redact(raw).slice(0, 64);
}

function isRetryableGithubError(err: unknown): boolean {
  if (!(err instanceof GithubHttpError)) return false;
  return err.kind === "network" || err.kind === "server_error" || err.kind === "rate_limited";
}

function classifyErrorReason(err: unknown): string {
  if (err instanceof GithubHttpError) return err.kind;
  if (err instanceof GithubClientInputError) return "invalid_input";
  return "verify_error";
}

export class ApprovalVerifyService {
  private readonly leaseMinutes: number;
  private readonly maxAttempts: number;

  constructor(
    private readonly pool: Pool,
    private readonly githubClient: ApprovalVerifyGithubClient,
    private readonly notificationPort: ApprovalNotificationPort,
    private readonly allowedApproverIds: readonly number[],
    options?: ApprovalVerifyServiceOptions,
  ) {
    this.leaseMinutes = options?.leaseMinutes ?? APPROVAL_VERIFY_LEASE_MINUTES;
    this.maxAttempts = options?.maxAttempts ?? APPROVAL_VERIFY_MAX_ATTEMPTS;
  }

  async reapExpiredVerifications(reason: "interrupted" | "lease_expired" = "lease_expired"): Promise<number> {
    return this.inTransaction(async (client) => {
      const res = await client.query<{
        id: string;
        org_id: string | null;
        repo_id: string;
        comment_id: string;
        state: string;
        attempts: number;
      }>(
        `UPDATE release_approval_verifications
            SET attempts = attempts + 1,
                state = CASE WHEN attempts + 1 < $1 THEN 'pending' ELSE 'failed' END,
                reason = $2,
                lease_until = NULL,
                updated_at = now()
          WHERE state = 'running'
            AND (lease_until IS NULL OR lease_until < now())
          RETURNING id, org_id, repo_id::text AS repo_id, comment_id::text AS comment_id, state, attempts`,
        [this.maxAttempts, safeReasonCode(reason)],
      );

      for (const row of res.rows) {
        if (row.state === "failed") {
          await writeAudit(client, {
            action: "release.approval_failed",
            orgId: row.org_id,
            targetType: "release_approval_verification",
            targetId: row.id,
            metadata: {
              repo_id: Number(row.repo_id),
              comment_id: Number(row.comment_id),
              reason: safeReasonCode(reason),
              attempts: row.attempts,
            },
          });
        }
      }

      return res.rows.length;
    });
  }

  async claimNextVerification(excludeIds: readonly string[] = []): Promise<ClaimedApprovalVerification | null> {
    return this.inTransaction(async (client) => {
      const sel = await client.query<{
        id: string;
        org_id: string | null;
        repo_id: string;
        comment_id: string;
        attempts: number;
      }>(
        `SELECT id, org_id, repo_id::text AS repo_id, comment_id::text AS comment_id, attempts
           FROM release_approval_verifications
          WHERE state = 'pending'
            AND NOT (id = ANY($1::uuid[]))
          ORDER BY created_at ASC, id ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED`,
        [excludeIds],
      );

      if (sel.rows.length === 0) {
        return null;
      }

      const row = sel.rows[0]!;
      const upd = await client.query<{ id: string }>(
        `UPDATE release_approval_verifications
            SET state = 'running',
                lease_until = now() + ($2 || ' minutes')::interval,
                updated_at = now()
          WHERE id = $1 AND state = 'pending'
          RETURNING id`,
        [row.id, String(this.leaseMinutes)],
      );

      if (upd.rows.length === 0) {
        return null;
      }

      return {
        id: row.id,
        orgId: row.org_id,
        repoId: Number(row.repo_id),
        commentId: Number(row.comment_id),
        attempts: row.attempts,
      };
    });
  }

  async processBatch(limit: number = DEFAULT_APPROVAL_VERIFY_BATCH_SIZE): Promise<number> {
    let processed = 0;
    const seenIds: string[] = [];
    for (let i = 0; i < limit; i++) {
      const claimedId = await this.processNextVerification(seenIds);
      if (!claimedId) break;
      seenIds.push(claimedId);
      processed++;
    }
    return processed;
  }

  async processNextVerification(excludeIds: readonly string[] = []): Promise<string | null> {
    const claimed = await this.claimNextVerification(excludeIds);
    if (!claimed) {
      return null;
    }

    try {
      await this.executeVerification(claimed);
    } catch (err: unknown) {
      const reason = safeReasonCode(classifyErrorReason(err));
      await this.markFailed(claimed, reason, claimed.attempts + 1).catch(() => undefined);
    }
    return claimed.id;
  }

  private async executeVerification(claimed: ClaimedApprovalVerification): Promise<void> {
    const repoRes = await this.pool.query<{
      full_name: string;
      installation_id: string | null;
    }>(
      `SELECT full_name, installation_id::text AS installation_id
         FROM github_repositories
        WHERE id = $1`,
      [claimed.repoId],
    );

    const repoRow = repoRes.rows[0];
    if (!repoRow) {
      await this.markFailed(claimed, "repo_not_found", claimed.attempts + 1);
      return;
    }

    const parts = repoRow.full_name.split("/");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      await this.markFailed(claimed, "invalid_repo_name", claimed.attempts + 1);
      return;
    }
    const [owner, repo] = parts as [string, string];
    const installationId = repoRow.installation_id !== null ? Number(repoRow.installation_id) : undefined;

    let comment: GithubApiIssueComment;
    try {
      const token = await this.githubClient.getApprovalVerifyToken(claimed.repoId, installationId);
      comment = await this.githubClient.getIssueComment(token, owner, repo, claimed.commentId);
    } catch (err: unknown) {
      const reason = safeReasonCode(classifyErrorReason(err));
      if (isRetryableGithubError(err)) {
        await this.recordRetryOrFail(claimed, reason);
      } else {
        await this.markFailed(claimed, reason, claimed.attempts + 1);
      }
      return;
    }

    const body = comment.body ?? "";
    const parsedCmd = parseApprovalCommand(body);

    const linkedRes = await this.pool.query<{ org_id: string; project_id: string }>(
      `SELECT org_id, project_id
         FROM project_repositories
        WHERE repo_id = $1`,
      [claimed.repoId],
    );
    const linkedProject: ApprovalLinkedProjectInput | null =
      linkedRes.rows.length === 1
        ? {
            org_id: linkedRes.rows[0]!.org_id,
            project_id: linkedRes.rows[0]!.project_id,
            repo_id: claimed.repoId,
          }
        : null;

    let manifest: ApprovalManifestInput | null = null;
    if (linkedProject && parsedCmd) {
      const manRes = await this.pool.query<{
        id: string;
        target_sha: string;
        digest: string;
        canonical_json: string;
      }>(
        `SELECT id, target_sha, digest, canonical_json
           FROM release_manifests
          WHERE org_id = $1 AND project_id = $2 AND digest = $3`,
        [linkedProject.org_id, linkedProject.project_id, parsedCmd.digest],
      );
      const manRow = manRes.rows[0];
      if (manRow) {
        try {
          const parsedJson: unknown = JSON.parse(manRow.canonical_json);
          const parsedManifest = parseReleaseManifest(parsedJson);
          if (
            parsedManifest.ok &&
            computeReleaseManifestDigest(parsedManifest.manifest) === manRow.digest &&
            parsedManifest.manifest.target_sha === manRow.target_sha
          ) {
            manifest = {
              id: manRow.id,
              target_sha: manRow.target_sha,
              digest: manRow.digest,
              pipeline_runs: parsedManifest.manifest.pipeline_runs,
            };
          }
        } catch {
          manifest = null;
        }
      }
    }

    // The comment must be a PR comment in exactly the linked repository we fetched it from.
    const expectedPrefix = `https://github.com/${owner}/${repo}/pull/`;
    if (PR_COMMENT_URL_RE.test(comment.html_url) && !comment.html_url.startsWith(expectedPrefix)) {
      await this.markRejected(claimed, {
        orgId: linkedProject?.org_id ?? claimed.orgId,
        approverId: comment.user?.id ?? null,
        commentUrl: comment.html_url,
        environment: parsedCmd?.environment ?? null,
        digest: parsedCmd?.digest ?? null,
        reason: "comment_repo_mismatch",
      });
      return;
    }

    if (!PR_COMMENT_URL_RE.test(comment.html_url)) {
      await this.markRejected(claimed, {
        orgId: linkedProject?.org_id ?? claimed.orgId,
        approverId: comment.user?.id ?? null,
        commentUrl: comment.html_url,
        environment: parsedCmd?.environment ?? null,
        digest: parsedCmd?.digest ?? null,
        reason: "not_a_command",
      });
      return;
    }

    const decision = decideApprovalReceipt({
      comment: {
        id: comment.id,
        user: comment.user,
        created_at: comment.created_at,
        updated_at: comment.updated_at,
        body,
        html_url: comment.html_url,
      },
      allowedApproverIds: this.allowedApproverIds,
      linkedProject,
      manifest,
    });

    if (!decision.ok) {
      await this.markRejected(claimed, {
        orgId: linkedProject?.org_id ?? claimed.orgId,
        approverId: comment.user?.id ?? null,
        commentUrl: comment.html_url,
        environment: parsedCmd?.environment ?? null,
        digest: parsedCmd?.digest ?? null,
        reason: decision.reason,
      });
      return;
    }

    const { receipt } = decision;
    await this.inTransaction(async (client) => {
      // Settle the claim first: a worker that lost its lease must not leave a receipt without audit and notification.
      const upd = await client.query<{ id: string }>(
        `UPDATE release_approval_verifications
            SET state = 'recorded',
                org_id = $2,
                reason = NULL,
                lease_until = NULL,
                updated_at = now()
          WHERE id = $1 AND state = 'running'
          RETURNING id`,
        [claimed.id, receipt.org_id],
      );

      if (upd.rows.length === 0) {
        return false;
      }

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO release_approvals (
           org_id, project_id, manifest_id, environment, decision, target_sha,
           release_manifest_digest, pipeline_run_id, approver_github_user_id,
           source_comment_id, source_repo_id, source_comment_url, decided_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (source_comment_id) DO NOTHING
         RETURNING id`,
        [
          receipt.org_id,
          receipt.project_id,
          receipt.manifest_id,
          receipt.environment,
          receipt.decision,
          receipt.target_sha,
          receipt.release_manifest_digest,
          receipt.pipeline_run_id,
          receipt.approver_github_user_id,
          receipt.source_comment_id,
          receipt.source_repo_id,
          receipt.source_comment_url,
          receipt.decided_at,
        ],
      );

      if (inserted.rows.length > 0) {
        await writeAudit(client, {
          action: "release.approval_recorded",
          orgId: receipt.org_id,
          actorGithubUserId: receipt.approver_github_user_id,
          targetType: "release_approval",
          targetId: inserted.rows[0]!.id,
          metadata: {
            environment: receipt.environment,
            digest: receipt.release_manifest_digest,
            target_sha: receipt.target_sha,
            pipeline_run_id: receipt.pipeline_run_id,
            approver_github_user_id: receipt.approver_github_user_id,
            source_comment_id: receipt.source_comment_id,
            source_comment_url: receipt.source_comment_url,
            project_id: receipt.project_id,
            manifest_id: receipt.manifest_id,
          },
        });

        await this.notificationPort.notify(
          {
            kind: "release_approval",
            environment: receipt.environment,
            digest: receipt.release_manifest_digest,
            approverId: receipt.approver_github_user_id,
            commentUrl: receipt.source_comment_url,
            outcome: "recorded",
          },
          client,
          { orgId: receipt.org_id },
        );
      }

      return true;
    });
  }

  private async markRejected(
    claimed: ClaimedApprovalVerification,
    info: {
      orgId: string | null;
      approverId: number | null;
      commentUrl: string;
      environment: "uat" | "production" | null;
      digest: string | null;
      reason: string;
    },
  ): Promise<void> {
    const safeReason = safeReasonCode(info.reason);
    await this.inTransaction(async (client) => {
      const upd = await client.query<{ id: string }>(
        `UPDATE release_approval_verifications
            SET state = 'rejected',
                org_id = COALESCE($2, org_id),
                reason = $3,
                lease_until = NULL,
                updated_at = now()
          WHERE id = $1 AND state = 'running'
          RETURNING id`,
        [claimed.id, info.orgId, safeReason],
      );

      if (upd.rows.length === 0) {
        return false;
      }

      await writeAudit(client, {
        action: "release.approval_rejected",
        orgId: info.orgId,
        actorGithubUserId: info.approverId,
        targetType: "release_approval_verification",
        targetId: claimed.id,
        metadata: {
          reason: safeReason,
          repo_id: claimed.repoId,
          comment_id: claimed.commentId,
          source_comment_url: info.commentUrl,
        },
      });

      await this.notificationPort.notify(
        {
          kind: "release_approval",
          environment: info.environment,
          digest: info.digest,
          approverId: info.approverId,
          commentUrl: info.commentUrl,
          outcome: "rejected",
          reason: safeReason,
        },
        client,
        { orgId: info.orgId },
      );

      return true;
    });
  }

  private async recordRetryOrFail(claimed: ClaimedApprovalVerification, reason: string): Promise<void> {
    const safeReason = safeReasonCode(reason);
    await this.inTransaction(async (client) => {
      const upd = await client.query<{ state: string; attempts: number; org_id: string | null }>(
        `UPDATE release_approval_verifications
            SET attempts = attempts + 1,
                state = CASE WHEN attempts + 1 < $2 THEN 'pending' ELSE 'failed' END,
                reason = $3,
                lease_until = NULL,
                updated_at = now()
          WHERE id = $1 AND state = 'running'
          RETURNING state, attempts, org_id`,
        [claimed.id, this.maxAttempts, safeReason],
      );

      const row = upd.rows[0];
      if (!row) return;

      if (row.state === "failed") {
        await writeAudit(client, {
          action: "release.approval_failed",
          orgId: row.org_id,
          targetType: "release_approval_verification",
          targetId: claimed.id,
          metadata: {
            repo_id: claimed.repoId,
            comment_id: claimed.commentId,
            reason: safeReason,
            attempts: row.attempts,
          },
        });
      }
    });
  }

  private async markFailed(
    claimed: ClaimedApprovalVerification,
    reason: string,
    attempts: number,
  ): Promise<void> {
    const safeReason = safeReasonCode(reason);
    await this.inTransaction(async (client) => {
      const upd = await client.query<{ org_id: string | null }>(
        `UPDATE release_approval_verifications
            SET state = 'failed',
                attempts = $2,
                reason = $3,
                lease_until = NULL,
                updated_at = now()
          WHERE id = $1 AND state = 'running'
          RETURNING org_id`,
        [claimed.id, attempts, safeReason],
      );

      if (upd.rows.length === 0) return;

      await writeAudit(client, {
        action: "release.approval_failed",
        orgId: upd.rows[0]!.org_id,
        targetType: "release_approval_verification",
        targetId: claimed.id,
        metadata: {
          repo_id: claimed.repoId,
          comment_id: claimed.commentId,
          reason: safeReason,
          attempts,
        },
      });
    });
  }

  private async inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
