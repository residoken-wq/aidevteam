import {
  decideReviewVerdict,
  PR_REVIEW_MAX_FILES,
  PR_REVIEW_MAX_PATCH_CHARS,
  redact,
  TaskContractSchema,
  type PrReviewAcceptanceItem,
  type PrReviewFinding,
  type PrReviewVerdict,
  type TaskContract,
} from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";
import { writeAudit } from "../../audit";
import type { ClaudeManager, ReviewPullRequestFileInput } from "../../manager/claude-manager";
import { ManagerError } from "../../manager/errors";
import { countFixLoopAttempts, recordFixLoopEscalation } from "../../runs/fix-loop.service";
import { GithubClientInputError, GithubHttpError } from "../client/errors";
import type {
  GithubApiPullRequest,
  GithubApiPullRequestFile,
  GithubHttpClient,
} from "../client/github-http";
import {
  InstallationTokenProvider,
  PR_REVIEW_GITHUB_PERMISSIONS,
} from "../client/installation-token";
import { installationForRepo, type LegacyInstallationFallback } from "../org-installation";

export const PR_REVIEW_LEASE_MINUTES = 15;
export const DEFAULT_PR_REVIEW_BATCH_SIZE = 10;

export interface PrReviewGithubClient {
  getReviewToken(repoId: number, installationId?: number): Promise<string>;
  getPullRequest(
    token: string,
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<GithubApiPullRequest>;
  listPullRequestFiles(
    token: string,
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<GithubApiPullRequestFile[]>;
}

export function createPrReviewGithubClient(
  httpClient: GithubHttpClient,
  tokenProvider: InstallationTokenProvider,
): PrReviewGithubClient {
  return {
    getReviewToken: (repoId: number, installationId?: number) =>
      tokenProvider.getToken(PR_REVIEW_GITHUB_PERMISSIONS, installationId, [repoId]),
    getPullRequest: (token, owner, repo, pullNumber) =>
      httpClient.getPullRequest(token, owner, repo, pullNumber),
    listPullRequestFiles: (token, owner, repo, pullNumber) =>
      httpClient.listPullRequestFiles(token, owner, repo, pullNumber),
  };
}

export interface ClaimedPrReview {
  id: string;
  orgId: string;
  projectId: string;
  taskId: string;
  repoId: number;
  prNumber: number;
}

export interface PrReviewServiceOptions {
  leaseMinutes?: number;
  maxAttempts?: number;
  installationFallback?: LegacyInstallationFallback;
}

export function classifyPrReviewGithubError(err: unknown): string {
  if (err instanceof GithubHttpError) return err.kind;
  if (err instanceof GithubClientInputError) return "invalid_input";
  return "github_error";
}

export function preparePrFilesForReview(rawFiles: readonly GithubApiPullRequestFile[]): {
  files: ReviewPullRequestFileInput[];
  truncated: boolean;
} {
  let truncated = false;
  let sliced = rawFiles;
  if (rawFiles.length > PR_REVIEW_MAX_FILES) {
    truncated = true;
    sliced = rawFiles.slice(0, PR_REVIEW_MAX_FILES);
  }

  const files: ReviewPullRequestFileInput[] = [];
  let totalChars = 0;

  for (const file of sliced) {
    const filename = redact(file.filename);
    const additions = file.additions ?? 0;
    const deletions = file.deletions ?? 0;

    if (file.patch === undefined || file.patch === null) {
      // Missing patch (binary or oversized on GitHub) counts as incomplete data.
      truncated = true;
      files.push({
        filename,
        status: file.status,
        additions,
        deletions,
        patch: null,
      });
      continue;
    }

    const redactedPatch = redact(file.patch);
    const remaining = PR_REVIEW_MAX_PATCH_CHARS - totalChars;
    const rawLen = file.patch.length;
    const redactedLen = redactedPatch.length;

    if (rawLen > remaining || redactedLen > remaining) {
      truncated = true;
      const clipped = remaining > 0 ? redactedPatch.slice(0, remaining) : null;
      if (clipped !== null) {
        totalChars += clipped.length;
      }
      files.push({
        filename,
        status: file.status,
        additions,
        deletions,
        patch: clipped,
      });
    } else {
      totalChars += Math.max(rawLen, redactedLen);
      files.push({
        filename,
        status: file.status,
        additions,
        deletions,
        patch: redactedPatch,
      });
    }
  }

  return { files, truncated };
}

export class PrReviewService {
  private readonly leaseMinutes: number;
  private readonly maxAttempts: number;
  private readonly installationFallback?: LegacyInstallationFallback;

  constructor(
    private readonly pool: Pool,
    private readonly githubClient: PrReviewGithubClient,
    private readonly claudeManager: Pick<ClaudeManager, "reviewPullRequest">,
    options?: PrReviewServiceOptions,
  ) {
    this.leaseMinutes = options?.leaseMinutes ?? PR_REVIEW_LEASE_MINUTES;
    this.maxAttempts = options?.maxAttempts ?? 2;
    this.installationFallback = options?.installationFallback;
  }

  async reapExpiredReviews(reason: "interrupted" | "lease_expired" = "lease_expired"): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query<{
        id: string;
        org_id: string;
        task_id: string;
        repo_id: string;
        pr_number: number;
      }>(
        `UPDATE pr_reviews
            SET status = 'failed',
                inconclusive_reason = $1,
                completed_at = now()
          WHERE status = 'running'
            AND (lease_expires_at IS NULL OR lease_expires_at < now())
          RETURNING id, org_id, task_id, repo_id::text AS repo_id, pr_number`,
        [reason],
      );

      for (const row of res.rows) {
        await writeAudit(client, {
          action: "pr_review.failed",
          orgId: row.org_id,
          targetType: "pr_review",
          targetId: row.id,
          metadata: {
            taskId: row.task_id,
            repoId: Number(row.repo_id),
            prNumber: row.pr_number,
            reason,
          },
        });
      }

      await client.query("COMMIT");
      return res.rows.length;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async claimNextReview(): Promise<ClaimedPrReview | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const sel = await client.query<{
        id: string;
        org_id: string;
        project_id: string;
        task_id: string;
        repo_id: string;
        pr_number: number;
      }>(
        `SELECT id, org_id, project_id, task_id, repo_id::text AS repo_id, pr_number
           FROM pr_reviews
          WHERE status = 'queued'
          ORDER BY requested_at ASC, id ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED`,
      );

      if (sel.rows.length === 0) {
        await client.query("ROLLBACK");
        return null;
      }

      const row = sel.rows[0]!;
      const upd = await client.query<{ id: string }>(
        `UPDATE pr_reviews
            SET status = 'running',
                started_at = now(),
                lease_expires_at = now() + ($3 || ' minutes')::interval
          WHERE id = $1 AND org_id = $2 AND status = 'queued'
          RETURNING id`,
        [row.id, row.org_id, String(this.leaseMinutes)],
      );

      if (upd.rows.length === 0) {
        await client.query("ROLLBACK");
        return null;
      }

      await client.query("COMMIT");
      return {
        id: row.id,
        orgId: row.org_id,
        projectId: row.project_id,
        taskId: row.task_id,
        repoId: Number(row.repo_id),
        prNumber: row.pr_number,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async processBatch(limit: number = DEFAULT_PR_REVIEW_BATCH_SIZE): Promise<number> {
    let processed = 0;
    for (let i = 0; i < limit; i++) {
      const didProcess = await this.processNextReview();
      if (!didProcess) break;
      processed++;
    }
    return processed;
  }

  async processNextReview(): Promise<boolean> {
    const claimed = await this.claimNextReview();
    if (!claimed) {
      return false;
    }

    try {
      await this.executeReview(claimed);
    } catch {
      await this.markFailed(claimed, "worker_error").catch(() => undefined);
    }
    return true;
  }

  private async executeReview(claimed: ClaimedPrReview): Promise<void> {
    const metaRes = await this.pool.query<{
      task_title: string;
      task_contract: unknown;
      repo_full_name: string;
    }>(
      `SELECT t.title AS task_title,
              t.contract AS task_contract,
              gr.full_name AS repo_full_name
         FROM tasks t
         JOIN github_repositories gr ON gr.id = $3
        WHERE t.id = $1 AND t.org_id = $2`,
      [claimed.taskId, claimed.orgId, claimed.repoId],
    );

    const meta = metaRes.rows[0];
    if (!meta) {
      const decision = decideReviewVerdict({ errorReason: "task_or_repo_not_found" });
      await this.completeReview(claimed, {
        headSha: null,
        baseSha: null,
        verdict: decision.verdict,
        inconclusiveReason: decision.inconclusiveReason,
        findings: [],
        acceptance: [],
        summary: null,
        truncated: false,
        model: null,
        providerUsageId: null,
      });
      return;
    }

    const parts = meta.repo_full_name.split("/");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      const decision = decideReviewVerdict({ errorReason: "invalid_input" });
      await this.completeReview(claimed, {
        headSha: null,
        baseSha: null,
        verdict: decision.verdict,
        inconclusiveReason: decision.inconclusiveReason,
        findings: [],
        acceptance: [],
        summary: null,
        truncated: false,
        model: null,
        providerUsageId: null,
      });
      return;
    }
    const [owner, repo] = parts as [string, string];

    let headSha: string | null = null;
    let baseSha: string | null = null;
    let pr1: GithubApiPullRequest;
    let rawFiles: GithubApiPullRequestFile[];

    try {
      const installationId = await installationForRepo(
        this.pool,
        claimed.orgId,
        claimed.repoId,
        this.installationFallback,
      );
      if (installationId === null) {
        const decision = decideReviewVerdict({ errorReason: "github_unavailable" });
        await this.completeReview(claimed, {
          headSha,
          baseSha,
          verdict: decision.verdict,
          inconclusiveReason: decision.inconclusiveReason,
          findings: [],
          acceptance: [],
          summary: null,
          truncated: false,
          model: null,
          providerUsageId: null,
        });
        return;
      }
      const token = await this.githubClient.getReviewToken(claimed.repoId, installationId);
      pr1 = await this.githubClient.getPullRequest(token, owner, repo, claimed.prNumber);
      headSha = pr1.head.sha;
      baseSha = pr1.base.sha;

      rawFiles = await this.githubClient.listPullRequestFiles(token, owner, repo, claimed.prNumber);
      const pr2 = await this.githubClient.getPullRequest(token, owner, repo, claimed.prNumber);
      if (pr2.head.sha !== pr1.head.sha) {
        const decision = decideReviewVerdict({ errorReason: "head_moved" });
        await this.completeReview(claimed, {
          headSha,
          baseSha,
          verdict: decision.verdict,
          inconclusiveReason: decision.inconclusiveReason,
          findings: [],
          acceptance: [],
          summary: null,
          truncated: false,
          model: null,
          providerUsageId: null,
        });
        return;
      }
    } catch (err) {
      const errorReason = classifyPrReviewGithubError(err);
      const decision = decideReviewVerdict({ errorReason });
      await this.completeReview(claimed, {
        headSha,
        baseSha,
        verdict: decision.verdict,
        inconclusiveReason: decision.inconclusiveReason,
        findings: [],
        acceptance: [],
        summary: null,
        truncated: false,
        model: null,
        providerUsageId: null,
      });
      return;
    }

    const prepared = preparePrFilesForReview(rawFiles);
    const parsedContract = TaskContractSchema.safeParse(meta.task_contract);
    const contract: TaskContract | null = parsedContract.success ? parsedContract.data : null;

    try {
      const claudeRes = await this.claudeManager.reviewPullRequest(claimed.orgId, {
        taskTitle: meta.task_title,
        prNumber: pr1.number,
        prTitle: pr1.title,
        baseRef: pr1.base.ref,
        headRef: pr1.head.ref,
        baseSha: pr1.base.sha,
        headSha: pr1.head.sha,
        contract,
        files: prepared.files,
      });

      const truncated = prepared.truncated || claudeRes.contentTruncated;
      const decision = decideReviewVerdict({
        modelOutput: claudeRes.output,
        truncated,
      });

      const findings: PrReviewFinding[] = claudeRes.output.findings.map((f) => ({
        ...f,
        ...(f.file !== undefined ? { file: redact(f.file) } : {}),
        text: redact(f.text),
      }));
      const acceptance: PrReviewAcceptanceItem[] = claudeRes.output.acceptance.map((a) => ({
        ...a,
        note: redact(a.note),
      }));
      const summary = redact(claudeRes.output.summary);

      await this.completeReview(claimed, {
        headSha,
        baseSha,
        verdict: decision.verdict,
        inconclusiveReason: decision.inconclusiveReason,
        findings,
        acceptance,
        summary,
        truncated,
        model: claudeRes.model,
        providerUsageId: claudeRes.usageId,
      });
    } catch (err) {
      let errorReason = "provider_error";
      let usageId: string | null = null;
      let model: string | null = null;

      if (err instanceof ManagerError) {
        errorReason = err.code;
        usageId = err.details?.usageId ?? null;
        model = err.details?.model ?? null;
      }

      const decision = decideReviewVerdict({ errorReason });
      await this.completeReview(claimed, {
        headSha,
        baseSha,
        verdict: decision.verdict,
        inconclusiveReason: decision.inconclusiveReason,
        findings: [],
        acceptance: [],
        summary: null,
        truncated: prepared.truncated,
        model,
        providerUsageId: usageId,
      });
    }
  }

  private async completeReview(
    claimed: ClaimedPrReview,
    result: {
      headSha: string | null;
      baseSha: string | null;
      verdict: PrReviewVerdict;
      inconclusiveReason: string | null;
      findings: PrReviewFinding[];
      acceptance: PrReviewAcceptanceItem[];
      summary: string | null;
      truncated: boolean;
      model: string | null;
      providerUsageId: string | null;
    },
  ): Promise<void> {
    await this.inTransaction(async (client) => {
      const upd = await client.query<{ id: string }>(
        `UPDATE pr_reviews
            SET status = 'completed',
                head_sha = $3,
                base_sha = $4,
                verdict = $5,
                inconclusive_reason = $6,
                findings = $7,
                acceptance = $8,
                summary = $9,
                truncated = $10,
                model = $11,
                provider_usage_id = $12,
                completed_at = now()
          WHERE id = $1
            AND org_id = $2
            AND status = 'running'
          RETURNING id`,
        [
          claimed.id,
          claimed.orgId,
          result.headSha,
          result.baseSha,
          result.verdict,
          result.inconclusiveReason,
          JSON.stringify(result.findings),
          JSON.stringify(result.acceptance),
          result.summary,
          result.truncated,
          result.model,
          result.providerUsageId,
        ],
      );

      if (upd.rows.length === 0) {
        return;
      }

      let infoCount = 0;
      let minorCount = 0;
      let majorCount = 0;
      for (const f of result.findings) {
        if (f.severity === "info") infoCount++;
        else if (f.severity === "minor") minorCount++;
        else if (f.severity === "major") majorCount++;
      }

      await writeAudit(client, {
        action: "pr_review.completed",
        orgId: claimed.orgId,
        targetType: "pr_review",
        targetId: claimed.id,
        metadata: {
          taskId: claimed.taskId,
          repoId: claimed.repoId,
          prNumber: claimed.prNumber,
          verdict: result.verdict,
          inconclusiveReason: result.inconclusiveReason,
          headSha: result.headSha,
          truncated: result.truncated,
          infoCount,
          minorCount,
          majorCount,
        },
      });

      if (result.verdict !== "PASS") {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtext('fix_loop:' || $1::text || ':' || $2::text || ':' || $3::text))",
          [claimed.taskId, String(claimed.repoId), String(claimed.prNumber)],
        );
        const attemptsUsed = await countFixLoopAttempts(client, {
          orgId: claimed.orgId,
          taskId: claimed.taskId,
          repoId: claimed.repoId,
          prNumber: claimed.prNumber,
        });
        if (result.verdict === "CHANGES_REQUIRED" && attemptsUsed >= this.maxAttempts) {
          await recordFixLoopEscalation(client, {
            orgId: claimed.orgId,
            taskId: claimed.taskId,
            repoId: claimed.repoId,
            prNumber: claimed.prNumber,
            reviewId: claimed.id,
            reason: "max_attempts",
            attemptsUsed,
            maxAttempts: this.maxAttempts,
          });
        } else if (result.verdict === "INCONCLUSIVE" && attemptsUsed >= 1) {
          await recordFixLoopEscalation(client, {
            orgId: claimed.orgId,
            taskId: claimed.taskId,
            repoId: claimed.repoId,
            prNumber: claimed.prNumber,
            reviewId: claimed.id,
            reason: "review_inconclusive",
            attemptsUsed,
            maxAttempts: this.maxAttempts,
          });
        }
      }
    });
  }

  private async markFailed(claimed: ClaimedPrReview, reason: string): Promise<void> {
    await this.inTransaction(async (client) => {
      const upd = await client.query<{ id: string }>(
        `UPDATE pr_reviews
            SET status = 'failed',
                inconclusive_reason = $3,
                completed_at = now()
          WHERE id = $1
            AND org_id = $2
            AND status = 'running'
          RETURNING id`,
        [claimed.id, claimed.orgId, reason],
      );

      if (upd.rows.length === 0) {
        return;
      }

      await writeAudit(client, {
        action: "pr_review.failed",
        orgId: claimed.orgId,
        targetType: "pr_review",
        targetId: claimed.id,
        metadata: {
          taskId: claimed.taskId,
          repoId: claimed.repoId,
          prNumber: claimed.prNumber,
          reason,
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
