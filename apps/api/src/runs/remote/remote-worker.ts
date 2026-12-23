import {
  canonicalContractSha256,
  redact,
  type CodingPatchInput,
  type CodingPatchProposal,
  type RunStatus,
  type WorkerApiClaimedRun,
} from "@aidevteam/contracts";
import {
  pushRunBranch,
  safeGit,
  syncRepoMirror,
  type PushRunBranchOptions,
  type SyncRepoMirrorOptions,
} from "@aidevteam/worker-runtime";
import {
  CodingRunner,
  type CodingPatchProposer,
  type CodingRunContext,
  type CodingRunnerOptions,
  type WorkspaceCleanupEvidence,
} from "../coding-runner";
import type { ClaimedRun, CompleteRunInput, CompleteRunResult, ReapedRun } from "../run-queue.service";
import type { RunQueuePort } from "../worker-process";
import { WorkerApiError, type HeldRunRef, type WorkerApiClient } from "./worker-api-client";

const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const SHA_RE = /^[0-9a-f]{40}$/;

/** A failure in the remote flow; the message is a short code that is safe to store in the run summary. */
export class RemoteRunError extends Error {
  constructor(code: string) {
    super(code);
    this.name = "RemoteRunError";
  }
}

type WorkerApiPort = Pick<
  WorkerApiClient,
  "register" | "heartbeat" | "stop" | "claim" | "complete" | "repoToken" | "proposePatch" | "pullRequest"
>;

export function formatWorkspaceCleanupLog(evidence: WorkspaceCleanupEvidence): string {
  const safePath = evidence.worktreePath.replace(/[\r\n\0]/g, "");
  return `worktree_cleanup path=${safePath} bytes_before=${evidence.bytesBefore} bytes_after=${evidence.bytesAfter} removed=${evidence.removed}`;
}

/**
 * D-6 slice D6-4c: the worker loop's queue on the runner VPS, backed by the Worker API instead of PostgreSQL.
 * Keeps the claim payload (task, approved contract, claim token) in memory for the coding runner; nothing is
 * written to disk. The reaper runs in Control Center, so `reapExpiredRuns` does nothing here.
 */
export class RemoteRunQueue implements RunQueuePort {
  private instanceId: string | null;
  private readonly claimed = new Map<string, WorkerApiClaimedRun>();
  private readonly cleanupEvidence = new Map<string, WorkspaceCleanupEvidence>();

  constructor(
    private readonly client: WorkerApiPort,
    options: { instanceId?: string } = {},
  ) {
    this.instanceId = options.instanceId ?? null;
  }

  async registerInstance(label: string, maxConcurrency = 1): Promise<string> {
    if (this.instanceId) return this.instanceId;
    this.instanceId = (await this.client.register(label, maxConcurrency)).instanceId;
    return this.instanceId;
  }

  async stopInstance(instanceId: string): Promise<void> {
    await this.client.stop(instanceId);
  }

  async claim(instanceId?: string): Promise<ClaimedRun | null> {
    if (!instanceId) return null;
    const run = await this.client.claim(instanceId);
    if (!run) return null;
    this.claimed.set(run.runId, run);
    return {
      id: run.runId,
      orgId: run.orgSlug,
      taskId: "",
      attempt: run.attempt,
      taskNumber: run.taskNumber,
      claimToken: run.claimToken,
      leaseOwner: instanceId,
      leaseExpiresAt: run.leaseExpiresAt ? new Date(run.leaseExpiresAt) : null,
    };
  }

  async heartbeat(
    instanceId: string,
    activeRuns: { runId: string; claimToken: string }[],
  ): Promise<{ renewed: string[]; lost: string[] }> {
    try {
      return await this.client.heartbeat(instanceId, activeRuns);
    } catch (err) {
      // 410: Control Center stopped this instance; every run it holds is lost.
      if (err instanceof WorkerApiError && err.status === 410) {
        return { renewed: [], lost: activeRuns.map((r) => r.runId) };
      }
      throw err;
    }
  }

  async reapExpiredRuns(): Promise<ReapedRun[]> {
    return [];
  }

  recordCleanupEvidence(evidence: WorkspaceCleanupEvidence): void {
    this.cleanupEvidence.set(evidence.runId, evidence);
  }

  async complete(runId: string, claimToken: string, result: CompleteRunInput): Promise<CompleteRunResult> {
    const instanceId = this.instanceId;
    this.claimed.delete(runId);
    const evidence = this.cleanupEvidence.get(runId);
    this.cleanupEvidence.delete(runId);
    if (!instanceId) return { applied: false };
    const status: "SUCCEEDED" | "FAILED" = result.status === "SUCCEEDED" ? "SUCCEEDED" : "FAILED";
    let finalLog = redact(result.log ?? "");
    if (evidence) {
      const cleanupLine = redact(formatWorkspaceCleanupLog(evidence));
      const maxBase = Math.max(0, 65_536 - cleanupLine.length - 1);
      const base = finalLog.slice(0, maxBase);
      finalLog = (base ? `${base}\n${cleanupLine}` : cleanupLine).slice(0, 65_536);
    } else {
      finalLog = finalLog.slice(0, 65_536);
    }
    const applied = await this.client.complete(runId, {
      instanceId,
      claimToken,
      status,
      summary: result.summary ?? "",
      log: finalLog,
      errorCode: result.errorCode ?? null,
    });
    return applied ? { applied, status: status as RunStatus } : { applied };
  }

  /** Run context from the claim payload. The contract is present only if Control Center verified its approval. */
  context(runId: string): CodingRunContext | null {
    const run = this.claimed.get(runId);
    if (!run) return null;
    return {
      orgId: run.orgSlug,
      orgSlug: run.orgSlug,
      projectSlug: run.projectSlug,
      taskNumber: run.taskNumber,
      title: run.title,
      description: run.description,
      contract: run.contract,
      contractApprovedSha256: run.contract ? canonicalContractSha256(run.contract) : null,
    };
  }

  held(runId: string): HeldRunRef {
    const run = this.claimed.get(runId);
    if (!run || !this.instanceId) throw new RemoteRunError("run_not_held");
    return { runId, instanceId: this.instanceId, claimToken: run.claimToken };
  }
}

export interface RemoteCodingRunnerOptions {
  repoRoot: string;
  worktreeRoot: string;
  /** Push the branch and open a draft PR (needs WORKER_API_PUBLISH_ENABLED on Control Center). */
  publish: boolean;
  /** Tests only: mirror from / push to a local `file://` repository instead of GitHub. */
  testRemoteUrl?: string;
  mirror?: (options: SyncRepoMirrorOptions) => Promise<void>;
  push?: (options: PushRunBranchOptions) => Promise<void>;
  /** D6-5: gVisor test runner; without it, contracts with test commands are never published. */
  runTests?: CodingRunnerOptions["runTests"];
}

/**
 * The D6-1 coding runner wired to the Worker API: repository tokens, the Claude proposal and the draft PR all come
 * from Control Center, so the runner VPS holds no DB credential, GitHub App key or Anthropic key.
 */
export function createRemoteCodingRunner(
  queue: RemoteRunQueue,
  client: WorkerApiPort,
  options: RemoteCodingRunnerOptions,
): CodingRunner {
  const mirror = options.mirror ?? syncRepoMirror;
  const push = options.push ?? pushRunBranch;

  const proposer: CodingPatchProposer = {
    async proposePatch(_orgId: string, input: CodingPatchInput, runId?: string): Promise<CodingPatchProposal> {
      if (!runId) throw new RemoteRunError("run_not_held");
      // Title and description are rebuilt by Control Center from the approved contract; only files are sent.
      return client.proposePatch(queue.held(runId), input.files);
    },
  };

  return new CodingRunner(null, proposer, {
    repoRoot: options.repoRoot,
    worktreeRoot: options.worktreeRoot,
    // Placeholder: syncRepo always returns the default branch of the linked repository.
    baseRef: "main",
    loadContext: async (runId) => queue.context(runId),
    runTests: options.runTests,
    onWorkspaceCleanup: (evidence) => queue.recordCleanupEvidence(evidence),
    syncRepo: async (target) => {
      const repo = await client.repoToken(queue.held(target.runId), "fetch");
      if (!BRANCH_RE.test(repo.defaultBranch) || repo.defaultBranch.includes("..")) {
        throw new RemoteRunError("repo_unavailable");
      }
      try {
        await mirror({
          repoRoot: target.repoRoot,
          repoPath: target.repoPath,
          fullName: repo.fullName,
          token: repo.token,
          testRemoteUrl: options.testRemoteUrl,
        });
      } catch {
        throw new RemoteRunError("repo_sync_failed");
      }
      return { baseRef: `refs/remotes/origin/${repo.defaultBranch}` };
    },
    publish: options.publish
      ? async (target) => {
          if (!SHA_RE.test(target.headSha)) throw new RemoteRunError("publish_branch_mismatch");
          // Push only what this run committed: the local branch must still point at the verified head.
          const local = await safeGit(
            ["rev-parse", "--verify", "--end-of-options", `refs/heads/${target.branch}^{commit}`],
            { cwd: target.repoPath },
          )
            .then((r) => r.stdout.trim())
            .catch(() => "");
          if (local !== target.headSha) throw new RemoteRunError("publish_branch_mismatch");
          const held = queue.held(target.runId);
          const repo = await client.repoToken(held, "push");
          try {
            await push({
              repoRoot: target.repoRoot,
              repoPath: target.repoPath,
              fullName: repo.fullName,
              token: repo.token,
              branch: target.branch,
              testRemoteUrl: options.testRemoteUrl,
            });
          } catch {
            throw new RemoteRunError("publish_push_failed");
          }
          return client.pullRequest(held, { branch: target.branch, headSha: target.headSha, summary: target.summary.slice(0, 2000) });
        }
      : undefined,
  });
}
