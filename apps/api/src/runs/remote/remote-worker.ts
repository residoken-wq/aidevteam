import {
  canonicalContractSha256,
  redact,
  type CodingPatchInput,
  type CodingPatchProposal,
  RUN_MILESTONE_EVENT_KIND,
  type RunEventKind,
  type RunStatus,
  type WorkerApiClaimedRun,
  type WorkerApiToolApprovalCreateResponse,
  type WorkerApiToolApprovalStatusResponse,
  type WorkerType,
} from "@aidevteam/contracts";
import {
  pushRunBranch,
  safeGit,
  syncRepoMirror,
  type PushRunBranchOptions,
  type SandboxExec,
  type SdkAgentSandboxConfig,
  type SdkAgentSpawnChild,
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
import { SdkAgentRunner, type SdkAgentRunContext, type SdkQueryFn } from "./sdk-agent-runner";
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

type CodingWorkerApiPort = WorkerApiPort & Pick<WorkerApiClient, "appendRunEvents">;

type SdkWorkerApiPort = WorkerApiPort &
  Pick<WorkerApiClient, "createToolApproval" | "waitToolApproval" | "appendRunEvents">;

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
  private readonly sdkAgentEnabled: boolean;
  private preferSdkNext = false;
  private readonly claimed = new Map<string, { run: WorkerApiClaimedRun; workerType: "remote_coding" | "sdk_agent" }>();
  private readonly cleanupEvidence = new Map<string, WorkspaceCleanupEvidence>();
  private readonly recordedErrorCodes = new Map<string, string>();

  constructor(
    private readonly client: WorkerApiPort,
    options: { instanceId?: string; sdkAgentEnabled?: boolean } = {},
  ) {
    this.instanceId = options.instanceId ?? null;
    this.sdkAgentEnabled = options.sdkAgentEnabled === true;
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
    let claimedType: "remote_coding" | "sdk_agent" = "remote_coding";
    let run: WorkerApiClaimedRun | null = null;

    if (!this.sdkAgentEnabled) {
      run = await this.client.claim(instanceId);
    } else {
      const order: ("sdk_agent" | "remote_coding")[] = this.preferSdkNext
        ? ["sdk_agent", "remote_coding"]
        : ["remote_coding", "sdk_agent"];
      this.preferSdkNext = !this.preferSdkNext;

      for (const candidate of order) {
        try {
          run = await this.client.claim(instanceId, candidate as WorkerType);
        } catch (err) {
          // Control Center returns 404 for sdk_agent claims if its own SDK_AGENT_ENABLED is off.
          if (candidate === "sdk_agent" && err instanceof WorkerApiError && err.status === 404) {
            run = null;
          } else {
            throw err;
          }
        }
        if (run) {
          claimedType = candidate;
          break;
        }
      }
    }

    if (!run) return null;
    this.claimed.set(run.runId, { run, workerType: claimedType });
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

  workerType(runId: string): "remote_coding" | "sdk_agent" | null {
    return this.claimed.get(runId)?.workerType ?? null;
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

  /**
   * RUN-CANCEL-1: forgets a run the worker is done with. `complete()` does this for a finished run; a lost run is
   * never completed, and a timed-out runner can still record evidence after `complete()`.
   */
  releaseRun(runId: string): void {
    this.claimed.delete(runId);
    this.cleanupEvidence.delete(runId);
    this.recordedErrorCodes.delete(runId);
  }

  recordCleanupEvidence(evidence: WorkspaceCleanupEvidence): void {
    this.cleanupEvidence.set(evidence.runId, evidence);
  }

  recordErrorCode(runId: string, errorCode: string): void {
    if (/^[a-z0-9_]{1,64}$/.test(errorCode)) {
      this.recordedErrorCodes.set(runId, errorCode);
    }
  }

  async complete(runId: string, claimToken: string, result: CompleteRunInput): Promise<CompleteRunResult> {
    const instanceId = this.instanceId;
    this.claimed.delete(runId);
    const evidence = this.cleanupEvidence.get(runId);
    this.cleanupEvidence.delete(runId);
    const recordedCode = this.recordedErrorCodes.get(runId) ?? null;
    this.recordedErrorCodes.delete(runId);
    if (!instanceId) return { applied: false };
    const status: "SUCCEEDED" | "FAILED" = result.status === "SUCCEEDED" ? "SUCCEEDED" : "FAILED";
    const errorCode =
      status === "FAILED" && recordedCode && (!result.errorCode || result.errorCode === "run_failed")
        ? recordedCode
        : (result.errorCode ?? null);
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
      errorCode,
    });
    return applied ? { applied, status: status as RunStatus } : { applied };
  }

  /** Run context from the claim payload. The contract is present only if Control Center verified its approval. */
  context(runId: string): CodingRunContext | null {
    const entry = this.claimed.get(runId);
    if (!entry) return null;
    const { run } = entry;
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

  sdkContext(runId: string): SdkAgentRunContext | null {
    const entry = this.claimed.get(runId);
    if (!entry) return null;
    const base = this.context(runId);
    if (!base) return null;
    return { ...base, runToken: entry.run.runToken ?? null };
  }

  held(runId: string): HeldRunRef {
    const entry = this.claimed.get(runId);
    if (!entry || !this.instanceId) throw new RemoteRunError("run_not_held");
    return { runId, instanceId: this.instanceId, claimToken: entry.run.claimToken };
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

function buildRemoteSyncRepo(
  queue: RemoteRunQueue,
  client: WorkerApiPort,
  options: Pick<RemoteCodingRunnerOptions, "testRemoteUrl" | "mirror">,
): NonNullable<CodingRunnerOptions["syncRepo"]> {
  const mirror = options.mirror ?? syncRepoMirror;
  return async (target) => {
    const repo = await client.repoToken(queue.held(target.runId), "fetch", target.signal);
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
        signal: target.signal,
      });
    } catch {
      throw new RemoteRunError("repo_sync_failed");
    }
    return { baseRef: `refs/remotes/origin/${repo.defaultBranch}` };
  };
}

/**
 * RUN-CANCEL-1: the abort is checked right before the push and right before the PR request. A push or PR request that
 * is already running is left to finish: cutting it off would only hide whether the remote accepted it. An abort during
 * the push therefore leaves a complete `ai/*` branch without a PR (branches are per run, so a retry never collides);
 * an abort during the PR request is settled by Control Center, which refuses a run that is no longer RUNNING.
 */
function buildRemotePublish(
  queue: RemoteRunQueue,
  client: WorkerApiPort,
  options: Pick<RemoteCodingRunnerOptions, "publish" | "testRemoteUrl" | "push">,
): CodingRunnerOptions["publish"] {
  if (!options.publish) return undefined;
  const push = options.push ?? pushRunBranch;
  return async (target) => {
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
    target.signal?.throwIfAborted();
    const repo = await client.repoToken(held, "push", target.signal);
    target.signal?.throwIfAborted();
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
    target.onPushed?.();
    target.signal?.throwIfAborted();
    return client.pullRequest(held, { branch: target.branch, headSha: target.headSha, summary: target.summary.slice(0, 2000) });
  };
}

/**
 * RUN-PROGRESS-1: sends milestones one at a time in the background. A failed one is dropped, never retried. Nothing is
 * sent after an abort or after `complete()` (the run is then no longer held); Control Center also refuses it.
 */
function buildMilestoneSender(
  queue: RemoteRunQueue,
  client: CodingWorkerApiPort,
): NonNullable<CodingRunnerOptions["milestones"]> {
  return (runId, signal) => {
    let seq = 0;
    let sending = Promise.resolve();
    return (payload) => {
      seq += 1;
      const event = { seq, kind: RUN_MILESTONE_EVENT_KIND, payload } as const;
      sending = sending
        .then(async () => {
          if (signal?.aborted) return;
          await client.appendRunEvents(queue.held(runId), [event], signal);
        })
        .catch(() => undefined);
    };
  };
}

/**
 * The D6-1 coding runner wired to the Worker API: repository tokens, the Claude proposal and the draft PR all come
 * from Control Center, so the runner VPS holds no DB credential, GitHub App key or Anthropic key.
 */
export function createRemoteCodingRunner(
  queue: RemoteRunQueue,
  client: CodingWorkerApiPort,
  options: RemoteCodingRunnerOptions,
): CodingRunner {
  const proposer: CodingPatchProposer = {
    async proposePatch(
      _orgId: string,
      input: CodingPatchInput,
      runId?: string,
      signal?: AbortSignal,
    ): Promise<CodingPatchProposal> {
      if (!runId) throw new RemoteRunError("run_not_held");
      // Title and description are rebuilt by Control Center from the approved contract; only files are sent.
      return client.proposePatch(queue.held(runId), input.files, signal);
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
    milestones: buildMilestoneSender(queue, client),
    syncRepo: buildRemoteSyncRepo(queue, client, options),
    publish: buildRemotePublish(queue, client, options),
  });
}

export interface RemoteSdkAgentRunnerOptions extends RemoteCodingRunnerOptions {
  proxyBaseUrl: string;
  sdkQuery: SdkQueryFn;
  sandbox: SdkAgentSandboxConfig;
  model?: string | null;
  maxTurns?: number;
  maxBudgetUsd?: number | null;
  approvalWaitSeconds?: number;
  hostEnv?: Record<string, string | undefined>;
  spawnChild?: SdkAgentSpawnChild;
  sandboxExec?: SandboxExec;
}

/**
 * SDK-2b (ADR-013 §2.3-§2.7): `sdk_agent` runner wired to the Worker API and LLM proxy.
 * Uses the same repo sync, worktree isolation, sandbox test execution, bot commit, and draft PR flow as D-6.
 */
export function createRemoteSdkAgentRunner(
  queue: RemoteRunQueue,
  client: SdkWorkerApiPort,
  options: RemoteSdkAgentRunnerOptions,
): SdkAgentRunner {
  return new SdkAgentRunner(options.sdkQuery, {
    repoRoot: options.repoRoot,
    worktreeRoot: options.worktreeRoot,
    baseRef: "main",
    proxyBaseUrl: options.proxyBaseUrl,
    sandbox: options.sandbox,
    model: options.model,
    maxTurns: options.maxTurns,
    maxBudgetUsd: options.maxBudgetUsd,
    approvalWaitSeconds: options.approvalWaitSeconds,
    hostEnv: options.hostEnv,
    spawnChild: options.spawnChild,
    sandboxExec: options.sandboxExec,
    loadContext: async (runId) => queue.sdkContext(runId),
    runTests: options.runTests,
    onWorkspaceCleanup: (evidence) => queue.recordCleanupEvidence(evidence),
    onErrorCode: (runId, code) => queue.recordErrorCode(runId, code),
    syncRepo: buildRemoteSyncRepo(queue, client, options),
    publish: buildRemotePublish(queue, client, options),
    requestApproval: (runId, input): Promise<WorkerApiToolApprovalCreateResponse> =>
      client.createToolApproval(queue.held(runId), input),
    waitApproval: (runId, approvalId, waitSeconds, signal): Promise<WorkerApiToolApprovalStatusResponse> =>
      client.waitToolApproval(queue.held(runId), approvalId, waitSeconds, signal),
    appendEvents: async (runId, events: { seq: number; kind: RunEventKind; payload: Record<string, unknown> }[]) => {
      await client.appendRunEvents(queue.held(runId), events);
    },
  });
}
