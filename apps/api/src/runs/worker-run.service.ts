import { createHash } from "node:crypto";
import { HttpException, Inject, Injectable, Logger, NotFoundException, Optional } from "@nestjs/common";
import {
  REDACTED,
  looksLikeSecret,
  selectCodingFiles,
  taskPullRequestTitle,
  type CodingFile,
  type CodingPatchInput,
  type CodingPatchProposal,
  type TaskContract,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { writeAudit } from "../audit";
import type { AppConfig } from "../config";
import type { GithubHttpClient } from "../github/client/github-http";
import type { InstallationTokenProvider } from "../github/client/installation-token";
import {
  loadLinkedRepo,
  REPO_MIRROR_GITHUB_PERMISSIONS,
  RepoSyncError,
  RUN_PUBLISH_GITHUB_PERMISSIONS,
  runPullRequestBody,
} from "../github/repo-sync";
import { legacyInstallationFallbackFromConfig } from "../github/org-installation";
import { ManagerError } from "../manager/errors";
import { ClaudeCodingAdapter } from "../providers/claude-coding-adapter";
import { CodingAdapterResolver } from "../providers/coding-adapter-resolver";
import { APP_CONFIG, DB_POOL, WORKER_RUN_DEPS } from "../tokens";
import { approvedContract, describeTask, loadCodingRunContext, runBranchName, type CodingRunContext } from "./coding-runner";

const MAX_TITLE = 200;

/** Collaborators that hold the secrets the remote runner must never see (GitHub App key, Anthropic API key). */
interface CodingProposer {
  proposePatch(
    orgId: string,
    input: CodingPatchInput,
    options?: { providerAccountId?: string | null; model?: string | null },
  ): Promise<CodingPatchProposal>;
}

export interface WorkerRunDeps {
  tokens: Pick<InstallationTokenProvider, "getToken">;
  github: Pick<GithubHttpClient, "createPullRequest" | "getPullRequest">;
  /** Defaults to ClaudeCodingAdapter on the app pool (budget reserved per org, as for local runs). */
  proposer?: CodingProposer;
  installationId?: number | null;
}

export interface HeldRun {
  runId: string;
  instanceId: string;
  claimToken: string;
}

function fail(status: number, message: string): never {
  throw new HttpException({ statusCode: status, message }, status);
}

/**
 * Scans added (`+`) lines of a unified diff with `looksLikeSecret` and replaces matching
 * line contents with `[REDACTED]`. Diff file headers (`+++ ...`) are left untouched.
 */
export function redactPatchAddedLines(patch: string): { patch: string; redacted: boolean } {
  let redacted = false;
  const lines = patch.split("\n");
  const out = lines.map((line) => {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      const content = line.slice(1);
      if (looksLikeSecret(content)) {
        redacted = true;
        return `+${REDACTED}`;
      }
    }
    return line;
  });
  return { patch: out.join("\n"), redacted };
}

/**
 * D-6 slice D6-4b: run-scoped services for workers on the runner VPS (Q3, D-2026-12-12-14).
 * Every call requires the caller to hold the run (lease owner + claim token, status RUNNING) and an approved,
 * unchanged task contract. Tokens are scoped to the one linked repository; the Claude call and the draft PR are
 * made here so the runner holds neither the Anthropic key nor the GitHub App key.
 */
@Injectable()
export class WorkerRunService {
  private readonly logger = new Logger(WorkerRunService.name);

  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() @Inject(WORKER_RUN_DEPS) private readonly deps: WorkerRunDeps | null = null,
  ) {}

  /** fetch: contents read on the linked repo. push: contents write, only when publishing is enabled, once per claim. */
  async repoToken(
    held: HeldRun,
    purpose: "fetch" | "push",
  ): Promise<{ token: string; fullName: string; defaultBranch: string }> {
    const deps = this.requireCoding();
    if (purpose === "push" && !this.config.workerApi?.coding?.publishEnabled) fail(403, "publish_disabled");
    const ctx = await this.requireHeldRun(held);
    const repo = await this.linkedRepo(ctx);
    if (purpose === "push") await this.reserveOnce(held, ctx, "worker_api.push_token_issued", "push_token_already_issued");
    let token: string;
    try {
      token = await deps.tokens.getToken(
        purpose === "push" ? RUN_PUBLISH_GITHUB_PERMISSIONS : REPO_MIRROR_GITHUB_PERMISSIONS,
        repo.installationId,
        [repo.repoId],
      );
    } catch {
      fail(502, "github_token_failed");
    }
    if (purpose === "fetch") {
      // Push tokens are audited by reserveOnce; fetch tokens are read-only and may be asked for again on retry.
      await writeAudit(this.pool, {
        action: "worker_api.fetch_token_issued",
        orgId: ctx.orgId,
        targetType: "agent_run",
        targetId: held.runId,
        metadata: { instanceId: held.instanceId, repoId: repo.repoId },
      });
    }
    return { token, fullName: repo.fullName, defaultBranch: repo.defaultBranch };
  }

  /** One Claude proposal per claim (attempt), only for files the approved contract allows. */
  async proposePatch(held: HeldRun, files: CodingFile[]): Promise<CodingPatchProposal> {
    const deps = this.requireCoding();
    const ctx = await this.requireHeldRun(held);
    const contract = this.contract(ctx);
    const paths = files.map((f) => f.path);
    const selection = selectCodingFiles(paths, contract);
    if (new Set(paths).size !== paths.length || !selection.ok || selection.paths.length !== paths.length) {
      fail(422, "files_outside_contract");
    }
    await this.reserveOnce(held, ctx, "worker_api.patch_proposed", "proposal_already_used");
    let proposal: CodingPatchProposal;
    try {
      proposal = await this.proposer(deps).proposePatch(
        ctx.orgId,
        {
          taskTitle: ctx.title.slice(0, MAX_TITLE),
          taskDescription: describeTask(ctx, contract),
          files,
        },
        { providerAccountId: ctx.providerAccountId ?? null, model: ctx.agentModel ?? null },
      );
    } catch (err) {
      fail(502, err instanceof ManagerError ? `adapter_${err.code}` : "adapter_error");
    }
    const sent = new Set(paths);
    if (proposal.touchedPaths.length === 0 || proposal.touchedPaths.some((p) => !sent.has(p))) {
      fail(502, "patch_outside_selection");
    }
    await this.storePatchProposal(held, ctx, proposal);
    return proposal;
  }

  /**
   * Persists a secret-redacted copy of the proposal for human review on the run page.
   * Storage failures are logged and audited without patch content, and never fail the run.
   */
  private async storePatchProposal(
    held: HeldRun,
    ctx: CodingRunContext,
    proposal: CodingPatchProposal,
  ): Promise<void> {
    const claim = createHash("sha256").update(held.claimToken).digest("hex").slice(0, 16);
    const sanitized = redactPatchAddedLines(proposal.patch);
    try {
      const inserted = await this.pool.query<{ id: string }>(
        `INSERT INTO run_patch_proposals (org_id, run_id, summary, patch, touched_paths, notes, redacted)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [
          ctx.orgId,
          held.runId,
          proposal.summary,
          sanitized.patch,
          proposal.touchedPaths,
          proposal.notes,
          sanitized.redacted,
        ],
      );
      const proposalId = inserted.rows[0]!.id;
      await writeAudit(this.pool, {
        action: "worker_api.patch_proposal_stored",
        orgId: ctx.orgId,
        targetType: "agent_run",
        targetId: held.runId,
        metadata: { instanceId: held.instanceId, claim, proposalId },
      });
    } catch (err) {
      const errName = err instanceof Error ? err.name : "unknown_error";
      this.logger.warn(`Failed to store patch proposal for run ${held.runId}: ${errName}`);
      await writeAudit(this.pool, {
        action: "worker_api.patch_store_failed",
        orgId: ctx.orgId,
        targetType: "agent_run",
        targetId: held.runId,
        metadata: { instanceId: held.instanceId, claim, error: errName },
      }).catch(() => undefined);
    }
  }

  /**
   * Opens a **draft** PR for the run's branch (never merges). The branch name is fixed by the run, and the PR head
   * must be the commit the runner reports; on mismatch the draft stays for a person to inspect and the call fails.
   */
  async pullRequest(
    held: HeldRun,
    input: { branch: string; headSha: string; summary: string },
  ): Promise<{ prNumber: number; htmlUrl: string }> {
    const deps = this.requireCoding();
    if (!this.config.workerApi?.coding?.publishEnabled) fail(403, "publish_disabled");
    const ctx = await this.requireHeldRun(held);
    this.contract(ctx);
    if (input.branch !== runBranchName(ctx.taskNumber, ctx.title, held.runId)) fail(422, "branch_mismatch");
    const repo = await this.linkedRepo(ctx);
    await this.reserveOnce(held, ctx, "worker_api.pull_request_requested", "pull_request_already_requested");

    let token: string;
    try {
      token = await deps.tokens.getToken(RUN_PUBLISH_GITHUB_PERMISSIONS, repo.installationId, [repo.repoId]);
    } catch {
      fail(502, "github_token_failed");
    }
    const [owner, name] = repo.fullName.split("/") as [string, string];
    let pr: { number: number; html_url: string };
    try {
      pr = await deps.github.createPullRequest(token, owner, name, {
        title: taskPullRequestTitle(ctx.projectSlug, ctx.taskNumber, ctx.title),
        head: input.branch,
        base: repo.defaultBranch,
        body: runPullRequestBody({
          projectSlug: ctx.projectSlug,
          taskNumber: ctx.taskNumber,
          runId: held.runId,
          headSha: input.headSha,
          summary: input.summary,
        }),
        draft: true,
      });
    } catch {
      fail(502, "publish_pr_failed");
    }
    const headSha = await deps.github
      .getPullRequest(token, owner, name, pr.number)
      .then((p) => p.head.sha)
      .catch(() => null);
    await writeAudit(this.pool, {
      action: "worker_api.pull_request_opened",
      orgId: ctx.orgId,
      targetType: "agent_run",
      targetId: held.runId,
      metadata: { prNumber: pr.number, headSha: input.headSha, githubHeadSha: headSha, repoId: repo.repoId },
    });
    if (headSha !== input.headSha) fail(409, "pull_request_head_mismatch");
    return { prNumber: pr.number, htmlUrl: pr.html_url };
  }

  private proposerInstance: CodingProposer | null = null;

  private proposer(deps: WorkerRunDeps): CodingProposer {
    this.proposerInstance ??=
      deps.proposer ??
      new CodingAdapterResolver(this.pool, {
        adapters: { anthropic: new ClaudeCodingAdapter(this.pool, this.config) },
      });
    return this.proposerInstance;
  }

  private requireCoding(): WorkerRunDeps {
    if (!this.config.workerApi?.coding?.enabled || this.deps === null) throw new NotFoundException();
    return this.deps;
  }

  private async requireHeldRun(held: HeldRun): Promise<CodingRunContext> {
    const owned = await this.pool.query(
      `SELECT 1 FROM agent_runs WHERE id = $1 AND lease_owner = $2 AND claim_token = $3 AND status = 'RUNNING'`,
      [held.runId, held.instanceId, held.claimToken],
    );
    if ((owned.rowCount ?? 0) === 0) fail(409, "run_not_held");
    const ctx = await loadCodingRunContext(this.pool, held.runId);
    if (!ctx) fail(409, "run_not_held");
    return ctx;
  }

  private contract(ctx: CodingRunContext): TaskContract {
    try {
      return approvedContract(ctx);
    } catch {
      fail(422, "contract_not_approved");
    }
  }

  private async linkedRepo(ctx: CodingRunContext) {
    try {
      return await loadLinkedRepo(
        this.pool,
        { orgId: ctx.orgId, projectSlug: ctx.projectSlug },
        legacyInstallationFallbackFromConfig(this.config),
      );
    } catch (err) {
      if (err instanceof RepoSyncError) fail(409, err.code);
      throw err;
    }
  }

  /**
   * Records a one-shot action per claim (attempt) under a row lock, so two concurrent calls cannot both pass.
   * The audit row is the marker; it stores a hash prefix of the claim token, never the token itself.
   */
  private async reserveOnce(held: HeldRun, ctx: CodingRunContext, action: string, conflict: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const lock = await client.query(
        `SELECT 1 FROM agent_runs WHERE id = $1 AND lease_owner = $2 AND claim_token = $3 AND status = 'RUNNING' FOR UPDATE`,
        [held.runId, held.instanceId, held.claimToken],
      );
      if ((lock.rowCount ?? 0) === 0) {
        await client.query("ROLLBACK");
        fail(409, "run_not_held");
      }
      const claim = createHash("sha256").update(held.claimToken).digest("hex").slice(0, 16);
      const used = await client.query(
        `SELECT 1 FROM audit_events
          WHERE org_id = $1 AND target_type = 'agent_run' AND target_id = $2 AND action = $3 AND metadata->>'claim' = $4
          LIMIT 1`,
        [ctx.orgId, held.runId, action, claim],
      );
      if ((used.rowCount ?? 0) > 0) {
        await client.query("ROLLBACK");
        fail(409, conflict);
      }
      await writeAudit(client, {
        action,
        orgId: ctx.orgId,
        targetType: "agent_run",
        targetId: held.runId,
        metadata: { instanceId: held.instanceId, claim },
      });
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
