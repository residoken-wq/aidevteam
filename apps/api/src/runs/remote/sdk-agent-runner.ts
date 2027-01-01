import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Logger } from "@nestjs/common";
import {
  buildAgentPrompt,
  redact,
  RUN_EVENT_MAX_BATCH,
  TOOL_APPROVAL_MAX_WAIT_SECONDS,
  type RunEventKind,
  type WorkerApiToolApprovalCreateResponse,
  type WorkerApiToolApprovalStatusResponse,
} from "@aidevteam/contracts";
import {
  buildAgentEnv,
  buildQueryOptions,
  checkInitTools,
  createSdkAgentContainerSpawner,
  createTempHomeDir,
  decideToolUse,
  DEFAULT_SDK_AGENT_EXECUTABLE_PATH,
  finishTaskWorkspace,
  fitEventPayload,
  prepareSdkAgentWorktreeAccess,
  prepareTaskWorkspace,
  safeGit,
  SDK_AGENT_CONTAINER_WORKSPACE,
  SdkAgentEnvError,
  startSdkAgentRelayForwarder,
  TaskWorkspaceVerificationError,
  toRunEvents,
  validateSdkAgentSandboxConfig,
  verifyWorktreeDiff,
  WorktreeManager,
  type SandboxExec,
  type SdkAgentContainerSpawner,
  type SdkAgentRelayForwarder,
  type SdkAgentSandboxConfig,
  type SdkAgentSpawnChild,
  type SdkQueryOptions,
} from "@aidevteam/worker-runtime";
import {
  approvedContract,
  BOT_EMAIL,
  BOT_NAME,
  CodingRunFailure,
  describeAclFailure,
  describeCodingFailure,
  describeTestFailure,
  measureDirectoryBytes,
  resolveCodingRepoCandidatePath,
  resolveCodingRepoPath,
  runBranchName,
  type CodingRunContext,
  type CodingRunOutput,
  type CodingRunnerOptions,
  type WorkspaceCleanupEvidence,
} from "../coding-runner";
import type { MockRunner, MockRunnerInput } from "../mock-runner";
import { WorkerApiError } from "./worker-api-client";

/**
 * SDK-2b (ADR-013 §2.3-§2.7): runs an `sdk_agent` job inside an isolated worktree using an injected `query()`
 * function, streaming redacted events and requesting human approval for non-test Bash commands while keeping
 * D-6's final worktree diff check, gVisor test sandbox, bot commit, and draft PR flow.
 */

export interface SdkQueryHandle extends AsyncIterable<unknown> {
  interrupt(): Promise<unknown>;
}

export type SdkQueryFn = (params: { prompt: string; options: SdkQueryOptions }) => SdkQueryHandle;

export interface SdkAgentRunContext extends CodingRunContext {
  runToken: string | null;
}

export interface SdkAgentRunnerOptions {
  repoRoot: string;
  worktreeRoot: string;
  baseRef: string;
  proxyBaseUrl: string;
  sandbox: SdkAgentSandboxConfig;
  model?: string | null;
  maxTurns?: number;
  maxBudgetUsd?: number | null;
  approvalWaitSeconds?: number;
  /** Tests may override or omit `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` to verify fail-closed refusal. */
  disableNonessentialTraffic?: string | undefined;
  hostEnv?: Record<string, string | undefined>;
  spawnChild?: SdkAgentSpawnChild;
  sandboxExec?: SandboxExec;
  startRelayForwarder?: typeof startSdkAgentRelayForwarder;
  loadContext: (runId: string) => Promise<SdkAgentRunContext | null>;
  syncRepo?: CodingRunnerOptions["syncRepo"];
  publish?: CodingRunnerOptions["publish"];
  runTests?: CodingRunnerOptions["runTests"];
  onWorkspaceCleanup?: (evidence: WorkspaceCleanupEvidence) => void;
  onErrorCode?: (runId: string, errorCode: string) => void;
  requestApproval: (
    runId: string,
    input: { tool: string; inputSummary: string; reason?: string },
  ) => Promise<WorkerApiToolApprovalCreateResponse>;
  waitApproval: (
    runId: string,
    approvalId: string,
    waitSeconds: number,
    signal?: AbortSignal,
  ) => Promise<WorkerApiToolApprovalStatusResponse>;
  appendEvents: (
    runId: string,
    events: { seq: number; kind: RunEventKind; payload: Record<string, unknown> }[],
  ) => Promise<void>;
}

const BASE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

class SdkAgentRunFailure extends CodingRunFailure {
  constructor(
    readonly errorCode: string,
    detail?: string,
  ) {
    super(errorCode, detail);
  }
}

export class SdkAgentRunner implements MockRunner {
  private readonly logger = new Logger("SdkAgentRunner");

  constructor(
    private readonly sdkQuery: SdkQueryFn,
    private readonly options: SdkAgentRunnerOptions,
  ) {
    if (!path.isAbsolute(options.repoRoot) || !path.isAbsolute(options.worktreeRoot)) {
      throw new Error("SdkAgentRunner requires absolute repoRoot and worktreeRoot");
    }
    if (!BASE_REF_RE.test(options.baseRef) || options.baseRef.includes("..")) {
      throw new Error("SdkAgentRunner baseRef is invalid");
    }
    validateSdkAgentSandboxConfig(options.sandbox);
  }

  async run(input: MockRunnerInput): Promise<CodingRunOutput> {
    try {
      return await this.execute(input);
    } catch (caught) {
      // RUN-CANCEL-1: whatever a stage failed with, the abort is the cause (same as CodingRunner).
      const err = input.signal?.aborted ? new SdkAgentRunFailure("run_interrupted") : caught;
      if (err instanceof SdkAgentRunFailure) {
        this.options.onErrorCode?.(input.runId, err.errorCode);
      } else if (err instanceof TaskWorkspaceVerificationError) {
        this.options.onErrorCode?.(input.runId, "protected_ref_changed");
      }
      return { status: "FAILED", summary: describeCodingFailure(err) };
    }
  }

  /**
   * RUN-CANCEL-2: like `CodingRunner`, `signal` is checked between stages and handed to the slow ones, so a run
   * cancelled before the query never starts it.
   */
  private async execute({ runId, signal }: MockRunnerInput): Promise<CodingRunOutput> {
    signal?.throwIfAborted();
    const ctx = await this.options.loadContext(runId);
    signal?.throwIfAborted();
    if (!ctx) throw new SdkAgentRunFailure("run_not_found");
    const contract = approvedContract(ctx);
    if (!ctx.runToken || ctx.runToken.trim() === "") {
      throw new SdkAgentRunFailure("missing_run_token");
    }

    let baseRef = this.options.baseRef;
    if (this.options.syncRepo) {
      const synced = await this.options.syncRepo({
        orgId: ctx.orgId,
        projectSlug: ctx.projectSlug,
        repoRoot: this.options.repoRoot,
        repoPath: resolveCodingRepoCandidatePath(this.options.repoRoot, ctx.orgSlug, ctx.projectSlug),
        runId,
        signal,
      });
      signal?.throwIfAborted();
      if (!BASE_REF_RE.test(synced.baseRef) || synced.baseRef.includes("..")) {
        throw new SdkAgentRunFailure("base_ref_not_found");
      }
      baseRef = synced.baseRef;
    }

    const repoPath = resolveCodingRepoPath(this.options.repoRoot, ctx.orgSlug, ctx.projectSlug);
    const homeDir = createTempHomeDir();
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-agent-cfg-"));
    const manager = new WorktreeManager({ homeDir });
    let workspacePath: string | null = null;
    const abortController = new AbortController();
    let activeQuery: SdkQueryHandle | null = null;
    let spawner: SdkAgentContainerSpawner | null = null;
    let relayForwarder: SdkAgentRelayForwarder | null = null;

    const onAbort = () => {
      abortController.abort();
      void activeQuery?.interrupt().catch(() => undefined);
      void spawner?.killActiveContainers().catch(() => undefined);
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    try {
      const baseSha = (
        await safeGit(["rev-parse", "--verify", "--end-of-options", `${baseRef}^{commit}`], {
          cwd: repoPath,
          homeDir,
        }).catch(() => {
          throw new SdkAgentRunFailure("base_ref_not_found");
        })
      ).stdout.trim();

      const branch = runBranchName(ctx.taskNumber, ctx.title, runId);
      const workspace = await prepareTaskWorkspace({
        repoPath,
        worktreeRoot: this.options.worktreeRoot,
        runId,
        taskNumber: ctx.taskNumber,
        title: ctx.title,
        baseSha,
        branch,
        manager,
      });
      workspacePath = workspace.path;
      signal?.throwIfAborted();

      if (this.options.sandbox.usernsUidBase !== undefined && this.options.sandbox.usernsUidBase !== null) {
        const acl = await prepareSdkAgentWorktreeAccess({
          config: this.options.sandbox,
          workspacePath: workspace.path,
          exec: this.options.sandboxExec,
          env: this.options.hostEnv,
          signal,
        });
        signal?.throwIfAborted();
        if (!acl.ok) {
          throw new SdkAgentRunFailure("sdk_sandbox_acl_failed", acl.reason);
        }
      }

      const relayCfg = this.options.sandbox.relay ?? null;
      if (this.options.sandbox.network === "none") {
        if (!relayCfg) {
          throw new SdkAgentRunFailure("sdk_relay_not_configured");
        }
        relayForwarder = await (this.options.startRelayForwarder ?? startSdkAgentRelayForwarder)({
          runId,
          socketDir: relayCfg.socketDir,
          proxyBaseUrl: this.options.proxyBaseUrl,
        });
        signal?.throwIfAborted();
      }
      const agentProxyUrl = relayCfg ? `http://127.0.0.1:${relayCfg.port}` : this.options.proxyBaseUrl;

      let env: Record<string, string>;
      try {
        env = buildAgentEnv({
          sourceEnv: this.options.hostEnv ?? process.env,
          homeDir,
          configDir,
          anthropicBaseUrl: agentProxyUrl,
          runToken: ctx.runToken,
          ...("disableNonessentialTraffic" in this.options
            ? { disableNonessentialTraffic: this.options.disableNonessentialTraffic }
            : {}),
        });
      } catch (err) {
        if (err instanceof SdkAgentEnvError) throw new SdkAgentRunFailure(err.code, err.message);
        throw err;
      }

      const seqState = { next: 1 };
      let emitChain = Promise.resolve();
      const enqueueEvents = (batch: { seq: number; kind: RunEventKind; payload: Record<string, unknown> }[]) => {
        if (batch.length === 0) return;
        emitChain = emitChain.then(async () => {
          for (let i = 0; i < batch.length; i += RUN_EVENT_MAX_BATCH) {
            await this.options.appendEvents(runId, batch.slice(i, i + RUN_EVENT_MAX_BATCH)).catch(() => undefined);
          }
        });
      };
      const emitCustom = (kind: RunEventKind, rawPayload: Record<string, unknown>) => {
        const fitted = fitEventPayload(rawPayload);
        const seq = seqState.next;
        seqState.next += 1;
        enqueueEvents([{ seq, kind, payload: fitted.payload }]);
      };

      const waitSeconds = Math.max(
        1,
        Math.min(TOOL_APPROVAL_MAX_WAIT_SECONDS, this.options.approvalWaitSeconds ?? TOOL_APPROVAL_MAX_WAIT_SECONDS),
      );

      const canUseTool: SdkQueryOptions["canUseTool"] = async (toolName, toolInput, toolOptions) => {
        if (abortController.signal.aborted || toolOptions.signal.aborted) {
          return { behavior: "deny", message: "Run cancelled or interrupted", interrupt: true };
        }
        const decision = decideToolUse({
          toolName,
          input: toolInput,
          worktreePath: workspace.path,
          contract,
          decisionReason: toolOptions.decisionReason,
          containerWorkspacePath: SDK_AGENT_CONTAINER_WORKSPACE,
        });
        if (decision.action === "allow") {
          return { behavior: "allow", updatedInput: toolInput };
        }
        if (decision.action === "deny") {
          return { behavior: "deny", message: decision.message };
        }

        let created: WorkerApiToolApprovalCreateResponse;
        try {
          created = await this.options.requestApproval(runId, {
            tool: decision.tool,
            inputSummary: decision.inputSummary,
            ...(decision.reason ? { reason: decision.reason } : {}),
          });
        } catch (err) {
          if (err instanceof WorkerApiError && (err.status === 404 || err.status === 409)) {
            onAbort();
            return { behavior: "deny", message: "Run is no longer active", interrupt: true };
          }
          return { behavior: "deny", message: "Failed to request tool approval" };
        }

        emitCustom("approval_requested", {
          approvalId: created.id,
          tool: decision.tool,
          summary: decision.inputSummary,
        });

        const combinedSignal = AbortSignal.any([abortController.signal, toolOptions.signal]);
        let finalStatus: WorkerApiToolApprovalStatusResponse | null = null;
        while (!combinedSignal.aborted) {
          try {
            const res = await this.options.waitApproval(runId, created.id, waitSeconds, combinedSignal);
            if (res.status !== "pending") {
              finalStatus = res;
              break;
            }
          } catch (err) {
            if (combinedSignal.aborted) break;
            if (err instanceof WorkerApiError && (err.status === 404 || err.status === 409)) {
              onAbort();
              return { behavior: "deny", message: "Run is no longer active", interrupt: true };
            }
            // Brief pause before retrying a transient wait failure.
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        }

        if (combinedSignal.aborted || !finalStatus) {
          onAbort();
          return { behavior: "deny", message: "Run cancelled while awaiting tool approval", interrupt: true };
        }

        emitCustom("approval_decided", {
          approvalId: created.id,
          tool: decision.tool,
          status: finalStatus.status,
          note: finalStatus.note,
        });

        if (finalStatus.status === "allowed") {
          return { behavior: "allow", updatedInput: toolInput };
        }
        const message =
          finalStatus.status === "expired"
            ? "Tool approval expired after 30 minutes (treated as denied)"
            : `Tool denied by reviewer${finalStatus.note ? `: ${redact(finalStatus.note)}` : ""}`;
        return { behavior: "deny", message };
      };

      const prompt = buildAgentPrompt(
        { number: ctx.taskNumber, title: ctx.title, description: ctx.description },
        contract,
      );
      spawner = createSdkAgentContainerSpawner({
        config: this.options.sandbox,
        runId,
        workspacePath: workspace.path,
        relayMount: relayForwarder
          ? {
              hostSocketDir: relayForwarder.hostSocketDir,
              containerSocketDir: relayForwarder.containerSocketDir,
              port: relayCfg!.port,
            }
          : null,
        hostEnv: this.options.hostEnv,
        abortSignal: abortController.signal,
        spawnChild: this.options.spawnChild,
        exec: this.options.sandboxExec,
        onCleanupFailure: (name, reason) =>
          this.logger.warn(`sdk_agent container ${name} of run ${runId} was not removed: ${reason}`),
      });
      const queryOptions = buildQueryOptions({
        worktreePath: workspace.path,
        env,
        canUseTool,
        maxTurns: this.options.maxTurns,
        maxBudgetUsd: this.options.maxBudgetUsd,
        model: this.options.model,
        abortController,
        pathToClaudeCodeExecutable: this.options.sandbox.claudeExecutablePath ?? DEFAULT_SDK_AGENT_EXECUTABLE_PATH,
        spawnClaudeCodeProcess: spawner.spawnClaudeCodeProcess,
      });

      let policyViolation: string[] | null = null;
      interface SdkResultSnapshot {
        subtype?: string;
        is_error?: boolean;
        result?: string;
        errors?: unknown[];
        num_turns?: number;
        total_cost_usd?: number;
      }
      let lastResult: SdkResultSnapshot | null = null;

      activeQuery = this.sdkQuery({ prompt, options: queryOptions });
      try {
        for await (const rawMsg of activeQuery) {
          if (abortController.signal.aborted) {
            await activeQuery.interrupt().catch(() => undefined);
            break;
          }
          if (rawMsg !== null && typeof rawMsg === "object") {
            const msg = rawMsg as Record<string, unknown>;
            if (msg.type === "system" && msg.subtype === "init") {
              const initCheck = checkInitTools(msg.tools);
              if (!initCheck.ok) {
                policyViolation = initCheck.unexpectedTools;
                await activeQuery.interrupt().catch(() => undefined);
                break;
              }
            }
            const events = toRunEvents(msg, seqState, { maxTurns: queryOptions.maxTurns });
            enqueueEvents(events.map(({ seq, kind, payload }) => ({ seq, kind, payload })));
            if (msg.type === "result") {
              lastResult = msg as SdkResultSnapshot;
            }
          }
        }
      } finally {
        await emitChain;
      }

      if (policyViolation) {
        throw new SdkAgentRunFailure("sdk_tool_policy_violation", policyViolation.join(", "));
      }
      if (abortController.signal.aborted) {
        throw new SdkAgentRunFailure("run_interrupted");
      }
      if (!lastResult || lastResult.is_error || lastResult.subtype !== "success") {
        const sub = lastResult?.subtype ?? "unknown";
        const code =
          sub === "error_max_turns"
            ? "max_turns_exceeded"
            : sub === "error_max_budget_usd"
              ? "run_budget_exceeded"
              : "sdk_run_failed";
        const detail =
          typeof lastResult?.result === "string"
            ? lastResult.result
            : Array.isArray(lastResult?.errors)
              ? lastResult.errors.map(String).join("; ")
              : sub;
        throw new SdkAgentRunFailure(code, detail);
      }

      // §2.7 step 1: protected refs unchanged, agent did not commit, and whole worktree diff within contract scope.
      const verify = await manager.verify({
        repoPath,
        path: workspace.path,
        branch: workspace.branch,
        protectedRefs: workspace.protectedRefs,
      });
      if (!verify.ok) {
        throw new TaskWorkspaceVerificationError(verify.violations);
      }
      const headNow = (await safeGit(["rev-parse", "HEAD"], { cwd: workspace.path, homeDir })).stdout.trim();
      if (headNow !== baseSha) {
        throw new SdkAgentRunFailure("patch_out_of_scope", "agent_committed");
      }

      const diffCheck = await verifyWorktreeDiff({
        workspacePath: workspace.path,
        contract,
        homeDir,
      });
      if (!diffCheck.ok) {
        throw new SdkAgentRunFailure(diffCheck.errorCode, diffCheck.reason);
      }

      // §2.7 step 3a: commit verified changes using bot identity before running sandbox tests (matches D-6).
      await commitVerifiedChanges(workspace.path, homeDir, diffCheck.paths, ctx, runId);
      const { headSha } = await finishTaskWorkspace({
        repoPath,
        path: workspace.path,
        branch: workspace.branch,
        protectedRefs: workspace.protectedRefs,
        manager,
      });
      signal?.throwIfAborted();

      const turnsUsed = typeof lastResult.num_turns === "number" ? lastResult.num_turns : 0;
      const costText =
        typeof lastResult.total_cost_usd === "number" ? `, $${lastResult.total_cost_usd.toFixed(4)}` : "";
      let counts = `${diffCheck.paths.length} file(s), ${diffCheck.diffLines} diff line(s), ${turnsUsed} turn(s)${costText}`;

      // §2.7 step 2: worker independently runs contract.testCommands in gVisor sandbox.
      const commands = contract.testCommands.map((c) => [...c]);
      let testsRequiredButNotRun = false;
      if (commands.length > 0) {
        if (!this.options.runTests) {
          testsRequiredButNotRun = true;
          counts += `; ${commands.length} test command(s) not run (no sandbox)`;
        } else {
          const tests = await this.options.runTests({ runId, workspacePath: workspace.path, commands, signal });
          if (tests.status === "acl_failed") {
            throw new SdkAgentRunFailure("tests_sandbox_acl_failed", describeAclFailure(tests, workspace.path));
          }
          if (tests.status !== "passed") {
            throw new SdkAgentRunFailure("tests_failed", describeTestFailure(tests));
          }
          counts += `; ${commands.length} test command(s) passed`;
        }
      }

      signal?.throwIfAborted();
      if (this.options.publish && !testsRequiredButNotRun) {
        const pr = await this.options.publish({
          orgId: ctx.orgId,
          projectSlug: ctx.projectSlug,
          repoRoot: this.options.repoRoot,
          repoPath,
          branch: workspace.branch,
          headSha,
          taskNumber: ctx.taskNumber,
          taskTitle: ctx.title,
          runId,
          summary: `${ctx.title} (${counts})`,
          signal,
        });
        return {
          status: "SUCCESS",
          summary: `draft PR #${pr.prNumber} ${pr.htmlUrl} from ${workspace.branch} at ${headSha}: ${counts}; needs human review`,
        };
      }

      return {
        status: "SUCCESS",
        summary: `patch committed on ${workspace.branch} at ${headSha}: ${counts}; not pushed`,
      };
    } finally {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
      if (spawner) {
        await spawner.killActiveContainers().catch(() => undefined);
      }
      if (relayForwarder) {
        await relayForwarder.close().catch(() => undefined);
      }
      if (workspacePath) {
        const recordCleanup = this.options.onWorkspaceCleanup;
        const bytesBefore = recordCleanup ? measureDirectoryBytes(workspacePath) : 0;
        await manager
          .remove({ repoPath, worktreeRoot: this.options.worktreeRoot, path: workspacePath })
          .catch(() => undefined);
        if (recordCleanup) {
          const existsAfter = fs.existsSync(workspacePath);
          const bytesAfter = existsAfter ? measureDirectoryBytes(workspacePath) : 0;
          try {
            recordCleanup({
              runId,
              worktreePath: workspacePath,
              bytesBefore,
              bytesAfter,
              removed: !existsAfter,
            });
          } catch {
            // Never let cleanup logging mask the run outcome.
          }
        }
      }
      manager.dispose();
      fs.rmSync(homeDir, { recursive: true, force: true });
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  }
}

async function commitVerifiedChanges(
  cwd: string,
  homeDir: string,
  paths: readonly string[],
  ctx: SdkAgentRunContext,
  runId: string,
): Promise<void> {
  await safeGit(["add", "--all", "--", ...paths], { cwd, homeDir }).catch(() => {
    throw new SdkAgentRunFailure("commit_failed");
  });
  const message = `chore(agent): ${ctx.projectSlug}#${ctx.taskNumber} ${ctx.title}`.slice(0, 200).replace(/\s+/g, " ");
  await safeGit(
    [
      "-c",
      `user.name=${BOT_NAME}`,
      "-c",
      `user.email=${BOT_EMAIL}`,
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--no-verify",
      "-m",
      message,
      "-m",
      `Run: ${runId}\nExecuted by sdk_agent (ADR-013). Needs human review before merge.`,
    ],
    { cwd, homeDir },
  ).catch(() => {
    throw new SdkAgentRunFailure("commit_failed");
  });
}
