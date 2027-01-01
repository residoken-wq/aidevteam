import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  canonicalContractSha256,
  CODING_MAX_FILE_CHARS,
  CODING_MAX_TOTAL_CHARS,
  redact,
  selectCodingFiles,
  taskBranchName,
  TaskContractSchema,
  type CodingFile,
  type CodingPatchInput,
  type CodingPatchProposal,
  type RunMilestonePayload,
  type TaskContract,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import {
  createTempHomeDir,
  finishTaskWorkspace,
  prepareTaskWorkspace,
  safeGit,
  WorktreeManager,
  type TestRunResult,
} from "@aidevteam/worker-runtime";
import { ManagerError } from "../manager/errors";
import type { MockRunner, MockRunnerInput } from "./mock-runner";

/** The part of `ClaudeCodingAdapter` the runner needs; tests pass a fake. */
export interface CodingPatchProposer {
  /**
   * `runId` lets the remote worker (D6-4c) ask Control Center for the proposal of that run. `signal` (RUN-CANCEL-1)
   * is optional to honour: the in-process adapters ignore it, because cutting the provider call off would record its
   * usage as free; the runner checks the signal again when the proposal arrives.
   */
  proposePatch(orgId: string, input: CodingPatchInput, runId?: string, signal?: AbortSignal): Promise<CodingPatchProposal>;
}

export interface CodingRunContext {
  orgId: string;
  orgSlug: string;
  projectSlug: string;
  taskNumber: number;
  title: string;
  description: string | null;
  contract: unknown;
  contractApprovedSha256: string | null;
  providerAccountId?: string | null;
  /** AGT-1: the assigned agent's model (null = CODING_DEFAULT_MODEL). */
  agentModel?: string | null;
}

export interface CodingRunnerOptions {
  /** Absolute directory holding one clone per project at `<repoRoot>/<org_slug>/<project_slug>`. */
  repoRoot: string;
  /** Absolute directory for per-run worktrees; must be outside every repository. */
  worktreeRoot: string;
  /** Branch or ref the agent starts from, e.g. `main`. */
  baseRef: string;
  loadContext?: (runId: string) => Promise<CodingRunContext | null>;
  /**
   * D6-2: refreshes the project's repository before the run (creates it on first use) and returns the
   * ref to start from. Without it the runner uses an existing repository and `baseRef`.
   */
  syncRepo?: (target: {
    orgId: string;
    projectSlug: string;
    repoRoot: string;
    repoPath: string;
    runId: string;
    signal?: AbortSignal;
  }) => Promise<{ baseRef: string }>;
  /**
   * D6-3: pushes the run branch and opens a draft PR. Without it the commit stays local ("not pushed").
   * Implementations must not start the push or the PR request once `signal` is aborted (RUN-CANCEL-1).
   */
  publish?: (target: {
    orgId: string;
    projectSlug: string;
    repoRoot: string;
    repoPath: string;
    branch: string;
    headSha: string;
    taskNumber: number;
    taskTitle: string;
    runId: string;
    summary: string;
    signal?: AbortSignal;
    /** RUN-PROGRESS-1: called once the branch is on the remote, before the PR request. */
    onPushed?: () => void;
  }) => Promise<{ prNumber: number; htmlUrl: string }>;
  /**
   * D6-5: runs `contract.testCommands` against the committed worktree in a gVisor sandbox (runner VPS only).
   * Without it, a contract with test commands is never published: the commit stays local.
   */
  runTests?: (input: {
    runId: string;
    workspacePath: string;
    commands: string[][];
    signal?: AbortSignal;
  }) => Promise<TestRunResult>;
  /**
   * RUN-PROGRESS-1: creates the milestone sender of one run. Sending must return at once (the runner never waits for
   * it) and its failures are ignored.
   */
  milestones?: (runId: string, signal?: AbortSignal) => (milestone: RunMilestonePayload) => void;
  /** MO-10: optional hook invoked after removing the per-run worktree directory with path and byte counts. */
  onWorkspaceCleanup?: (evidence: WorkspaceCleanupEvidence) => void;
}

export interface WorkspaceCleanupEvidence {
  runId: string;
  worktreePath: string;
  bytesBefore: number;
  bytesAfter: number;
  removed: boolean;
}

/** Output accepted by `MockOutputSchema` (status + summary only); details stay in the summary text. */
export interface CodingRunOutput {
  status: "SUCCESS" | "FAILED";
  summary: string;
}

export const BOT_NAME = "aidevteam-agent";
export const BOT_EMAIL = "aidevteam-agent@users.noreply.example.com";
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const BASE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 20_000;

export class CodingRunFailure extends Error {
  constructor(readonly code: string, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

export function resolveCodingRepoCandidatePath(repoRoot: string, orgSlug: string, projectSlug: string): string {
  if (!SLUG_RE.test(orgSlug) || !SLUG_RE.test(projectSlug)) {
    throw new CodingRunFailure("repo_not_found");
  }
  return path.join(repoRoot, orgSlug, projectSlug);
}

export function resolveCodingRepoPath(repoRoot: string, orgSlug: string, projectSlug: string): string {
  const candidate = resolveCodingRepoCandidatePath(repoRoot, orgSlug, projectSlug);
  let real: string;
  let rootReal: string;
  try {
    real = fs.realpathSync(candidate);
    rootReal = fs.realpathSync(repoRoot);
  } catch {
    throw new CodingRunFailure("repo_not_found");
  }
  const rel = path.relative(rootReal, real);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel) || !fs.statSync(real).isDirectory()) {
    throw new CodingRunFailure("repo_not_found");
  }
  return real;
}

/**
 * D-6 slice D6-1 (D-2026-12-12-07): turns a claimed run into a commit on its own `ai/*` branch.
 * Reads the task's approved contract, picks files by `allowedPaths`, asks the coding adapter for a patch,
 * applies it in an isolated worktree and commits it. It never pushes, never runs repository code and never
 * stores file contents or the patch in the run record; only counts, branch and SHA reach the summary.
 */
export class CodingRunner implements MockRunner {
  private readonly loadContext: (runId: string) => Promise<CodingRunContext | null>;

  constructor(
    private readonly pool: Pool | null,
    private readonly proposer: CodingPatchProposer,
    private readonly options: CodingRunnerOptions,
  ) {
    if (!path.isAbsolute(options.repoRoot) || !path.isAbsolute(options.worktreeRoot)) {
      throw new Error("CodingRunner requires absolute repoRoot and worktreeRoot");
    }
    if (!BASE_REF_RE.test(options.baseRef) || options.baseRef.includes("..")) {
      throw new Error("CodingRunner baseRef is invalid");
    }
    if (!options.loadContext && !pool) throw new Error("CodingRunner needs a database pool or loadContext");
    this.loadContext = options.loadContext ?? ((runId) => loadCodingRunContext(pool as Pool, runId));
  }

  async run(input: MockRunnerInput): Promise<CodingRunOutput> {
    try {
      return await this.execute(input);
    } catch (err) {
      // RUN-CANCEL-1: whatever a stage failed with, the abort is the cause. The worker loop drops this result, so
      // the run keeps the status Control Center gave it (CANCELLED / INTERRUPTED).
      if (input.signal?.aborted) return { status: "FAILED", summary: "run_interrupted" };
      return { status: "FAILED", summary: describeFailure(err) };
    }
  }

  /**
   * RUN-CANCEL-1: `signal` is checked between stages and handed to the slow ones (sync, proposal, tests, publish).
   * Local git steps are short and always finish, so the worktree and repository stay consistent for the cleanup.
   */
  private async execute({ runId, signal }: MockRunnerInput): Promise<CodingRunOutput> {
    const report = this.milestoneReporter(runId, signal);
    signal?.throwIfAborted();
    const ctx = await this.loadContext(runId);
    signal?.throwIfAborted();
    if (!ctx) throw new CodingRunFailure("run_not_found");
    const contract = approvedContract(ctx);
    let baseRef = this.options.baseRef;
    if (this.options.syncRepo) {
      const synced = await this.options.syncRepo({
        orgId: ctx.orgId,
        projectSlug: ctx.projectSlug,
        repoRoot: this.options.repoRoot,
        repoPath: this.repoCandidatePath(ctx),
        runId,
        signal,
      });
      signal?.throwIfAborted();
      if (!BASE_REF_RE.test(synced.baseRef) || synced.baseRef.includes("..")) {
        throw new CodingRunFailure("base_ref_not_found");
      }
      baseRef = synced.baseRef;
    }
    const repoPath = this.resolveRepoPath(ctx);

    const homeDir = createTempHomeDir();
    const manager = new WorktreeManager({ homeDir });
    let workspacePath: string | null = null;
    try {
      const baseSha = (
        await safeGit(["rev-parse", "--verify", "--end-of-options", `${baseRef}^{commit}`], {
          cwd: repoPath,
          homeDir,
        }).catch(() => {
          throw new CodingRunFailure("base_ref_not_found");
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
      report({ milestone: "repo_prepared" });

      const listed = await safeGit(["ls-files", "-z"], { cwd: workspace.path, homeDir, maxBuffer: 16 * 1024 * 1024 });
      const selection = selectCodingFiles(listed.stdout.split("\0").filter(Boolean), contract);
      if (!selection.ok) {
        throw new CodingRunFailure(selection.code, selection.count > 0 ? `${selection.count} files` : undefined);
      }
      const files = readSelectedFiles(workspace.path, selection.paths);
      signal?.throwIfAborted();
      report({ milestone: "agent_started" });

      const proposal = await this.proposer.proposePatch(
        ctx.orgId,
        {
          taskTitle: ctx.title.slice(0, MAX_TITLE),
          taskDescription: describeTask(ctx, contract),
          files,
        },
        runId,
        signal,
      );
      signal?.throwIfAborted();

      const sent = new Set(selection.paths);
      if (proposal.touchedPaths.length === 0 || proposal.touchedPaths.some((p) => !sent.has(p))) {
        throw new CodingRunFailure("patch_outside_selection");
      }

      await applyAndCommit(workspace.path, homeDir, proposal, ctx, runId);
      const { headSha } = await finishTaskWorkspace({
        repoPath,
        path: workspace.path,
        branch: workspace.branch,
        protectedRefs: workspace.protectedRefs,
        manager,
      });
      signal?.throwIfAborted();
      report({ milestone: "patch_ready" });

      const patchLines = proposal.patch.split("\n").length;
      let counts = `${proposal.touchedPaths.length} file(s), ${patchLines} patch line(s)`;
      const commands = contract.testCommands.map((c) => [...c]);
      let testsRequiredButNotRun = false;
      if (commands.length > 0) {
        if (!this.options.runTests) {
          testsRequiredButNotRun = true;
          counts += `; ${commands.length} test command(s) not run (no sandbox)`;
        } else {
          report({ milestone: "tests_started" });
          const tests = await this.options.runTests({ runId, workspacePath: workspace.path, commands, signal });
          report({ milestone: "tests_finished", exitCode: testExitCode(tests) });
          if (tests.status === "acl_failed") {
            throw new CodingRunFailure("tests_sandbox_acl_failed", describeAclFailure(tests, workspace.path));
          }
          if (tests.status !== "passed") throw new CodingRunFailure("tests_failed", describeTestFailure(tests));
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
          summary: proposal.summary,
          signal,
          onPushed: () => report({ milestone: "push_done" }),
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
      // The commit stays on the run's branch in the repository; only the working directory is removed.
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
            // Never let cleanup logging mask the run outcome or throw from finally.
          }
        }
      }
      manager.dispose();
      fs.rmSync(homeDir, { recursive: true, force: true });
    }
  }

  /** Never throws, and stays silent once the run was told to stop. */
  private milestoneReporter(runId: string, signal?: AbortSignal): (milestone: RunMilestonePayload) => void {
    let send: ((milestone: RunMilestonePayload) => void) | undefined;
    try {
      send = this.options.milestones?.(runId, signal);
    } catch {
      return () => undefined;
    }
    return (milestone) => {
      if (signal?.aborted) return;
      try {
        send?.(milestone);
      } catch {
        // Progress is informative only: it must not change the run.
      }
    };
  }

  private repoCandidatePath(ctx: CodingRunContext): string {
    return resolveCodingRepoCandidatePath(this.options.repoRoot, ctx.orgSlug, ctx.projectSlug);
  }

  private resolveRepoPath(ctx: CodingRunContext): string {
    return resolveCodingRepoPath(this.options.repoRoot, ctx.orgSlug, ctx.projectSlug);
  }
}

/** Exit code of the last test command that ran; null when it timed out, gave none, or gave one outside 0..255. */
function testExitCode(tests: TestRunResult): number | null {
  const last = tests.results.at(-1);
  if (!last || last.timedOut || last.exitCode === null) return null;
  return Number.isInteger(last.exitCode) && last.exitCode >= 0 && last.exitCode <= 255 ? last.exitCode : null;
}

/** Branch per run so a retry (a new run row) never collides with an earlier attempt: `ai/t<n>-<slug>-<last 12 hex of run id>`. */
export function runBranchName(taskNumber: number, title: string, runId: string): string {
  const hex = runId.replace(/[^0-9a-f]/gi, "").toLowerCase();
  if (hex.length !== 32) throw new CodingRunFailure("invalid_run_id");
  const suffix = hex.slice(-12);
  const base = taskBranchName(taskNumber, title);
  return `${base.slice(0, 103 - 13).replace(/[-.]+$/, "")}-${suffix}`;
}

export function parseApprovedContract(contract: unknown, contractApprovedSha256: string | null): TaskContract | null {
  const parsed = TaskContractSchema.safeParse(contract);
  if (
    !parsed.success ||
    contractApprovedSha256 === null ||
    canonicalContractSha256(parsed.data) !== contractApprovedSha256
  ) {
    return null;
  }
  return parsed.data;
}

export function measureDirectoryBytes(root: string): number {
  let total = 0;
  const stack: string[] = [root];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let st: fs.Stats;
    try {
      st = fs.lstatSync(current);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) {
      total += st.size;
      continue;
    }
    if (st.isDirectory()) {
      let entries: string[];
      try {
        entries = fs.readdirSync(current);
      } catch {
        continue;
      }
      for (const name of entries) {
        stack.push(path.join(current, name));
      }
    } else {
      total += st.size;
    }
  }
  return total;
}

export function approvedContract(ctx: CodingRunContext): TaskContract {
  const contract = parseApprovedContract(ctx.contract, ctx.contractApprovedSha256);
  if (!contract) {
    throw new CodingRunFailure("contract_not_approved");
  }
  return contract;
}

function readSelectedFiles(root: string, paths: string[]): CodingFile[] {
  const rootReal = fs.realpathSync(root);
  let total = 0;
  return paths.map((p) => {
    const full = path.join(rootReal, p);
    const real = fs.realpathSync(full);
    const rel = path.relative(rootReal, real);
    if (rel.startsWith("..") || path.isAbsolute(rel) || !fs.lstatSync(full).isFile()) {
      throw new CodingRunFailure("file_not_regular", p);
    }
    const buf = fs.readFileSync(real);
    if (buf.includes(0)) throw new CodingRunFailure("binary_file", p);
    const content = buf.toString("utf8");
    if (content.length > CODING_MAX_FILE_CHARS) throw new CodingRunFailure("file_too_large", p);
    total += content.length;
    if (total > CODING_MAX_TOTAL_CHARS) throw new CodingRunFailure("files_too_large");
    return { path: p, content };
  });
}

export function describeTask(ctx: CodingRunContext, contract: TaskContract): string {
  const parts = [
    `Objective: ${contract.objective}`,
    "Acceptance criteria:",
    ...contract.acceptanceCriteria.map((ac) => `- ${ac.id}: ${ac.text}`),
  ];
  if (contract.outOfScope.length > 0) parts.push("Out of scope:", ...contract.outOfScope.map((o) => `- ${o}`));
  if (contract.notes) parts.push(`Notes: ${contract.notes}`);
  if (ctx.description) parts.push(`Task description: ${ctx.description}`);
  return parts.join("\n").slice(0, MAX_DESCRIPTION);
}

async function applyAndCommit(
  cwd: string,
  homeDir: string,
  proposal: CodingPatchProposal,
  ctx: CodingRunContext,
  runId: string,
): Promise<void> {
  // The patch goes through a private temp file outside the worktree, never through argv.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "coding-patch-"));
  const patchFile = path.join(tmpDir, "change.patch");
  try {
    fs.writeFileSync(patchFile, proposal.patch.endsWith("\n") ? proposal.patch : `${proposal.patch}\n`, { mode: 0o600 });
    for (const check of [true, false]) {
      await safeGit(["apply", ...(check ? ["--check"] : []), "--whitespace=nowarn", "--", patchFile], { cwd, homeDir }).catch(
        () => {
          throw new CodingRunFailure("patch_does_not_apply");
        },
      );
    }
    await safeGit(["add", "--", ...proposal.touchedPaths], { cwd, homeDir });
    const message = `chore(agent): ${ctx.projectSlug}#${ctx.taskNumber} ${proposal.summary}`.slice(0, 200).replace(/\s+/g, " ");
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
        `Run: ${runId}\nProposed by the Claude coding adapter (D-6). Needs human review before merge.`,
      ],
      { cwd, homeDir },
    ).catch(() => {
      throw new CodingRunFailure("commit_failed");
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** Short safe summary for ACL setup failures; never leaks the host worktree path. */
export function describeAclFailure(tests: TestRunResult, workspacePath: string): string {
  const trimmedWs = workspacePath.replace(/\/+$/, "");
  let safe = tests.reason ?? "acl_failed";
  if (workspacePath) safe = safe.split(workspacePath).join("<workspace>");
  if (trimmedWs && trimmedWs !== workspacePath) safe = safe.split(trimmedWs).join("<workspace>");
  return safe.slice(-500).trim() || "acl_failed";
}

/** Which command failed and how, plus a short tail of its (untrusted, redacted later) output. */
export function describeTestFailure(tests: TestRunResult): string {
  const last = tests.results.at(-1);
  if (!last) return tests.status;
  const how = last.timedOut ? "timed out" : last.exitCode === null ? tests.status : `exit ${last.exitCode}`;
  const tail = last.outputTail.slice(-500).trim();
  return `command ${last.index + 1} ${how}${tail ? ` — ${tail}` : ""}`;
}

export function describeCodingFailure(err: unknown): string {
  if (err instanceof CodingRunFailure) return redact(err.message).slice(0, 2000);
  if (err instanceof ManagerError) return `adapter_${err.code}`;
  if (err instanceof Error && err.name === "RepoSyncError") return err.message;
  // D6-4c: Worker API and remote mirror errors carry only short codes (never tokens or URLs).
  if (err instanceof Error && (err.name === "WorkerApiError" || err.name === "RemoteRunError")) return err.message.slice(0, 200);
  if (err instanceof Error && err.name === "TaskWorkspaceVerificationError") return redact(err.message).slice(0, 2000);
  if (err instanceof Error && (err as { code?: string }).code === "branch_exists") return "branch_exists";
  // Unknown errors may carry paths or provider details: keep only a generic code.
  return "runner_error";
}

function describeFailure(err: unknown): string {
  return describeCodingFailure(err);
}

export async function loadCodingRunContext(pool: Pool, runId: string): Promise<CodingRunContext | null> {
  const r = await pool.query<{
    org_id: string;
    org_slug: string;
    project_slug: string;
    task_number: number;
    title: string;
    description: string | null;
    contract: unknown;
    contract_approved_sha256: string | null;
    provider_account_id: string | null;
    agent_model: string | null;
  }>(
    `SELECT r.org_id, o.slug AS org_slug, p.slug AS project_slug, t.number AS task_number, t.title, t.description,
            t.contract, t.contract_approved_sha256,
            CASE WHEN r.agent_config_version_id IS NOT NULL THEN v.provider_account_id ELSE a.provider_account_id END AS provider_account_id,
            CASE WHEN r.agent_config_version_id IS NOT NULL THEN v.model ELSE a.model END AS agent_model
       FROM agent_runs r
       JOIN tasks t ON t.id = r.task_id AND t.org_id = r.org_id
       JOIN projects p ON p.id = t.project_id AND p.org_id = r.org_id
       JOIN orgs o ON o.id = r.org_id
       LEFT JOIN agents a ON a.id = t.agent_id AND a.org_id = t.org_id
       LEFT JOIN agent_config_versions v ON v.id = r.agent_config_version_id AND v.org_id = r.org_id
      WHERE r.id = $1`,
    [runId],
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    orgId: row.org_id,
    orgSlug: row.org_slug,
    projectSlug: row.project_slug,
    taskNumber: row.task_number,
    title: row.title,
    description: row.description,
    contract: row.contract,
    contractApprovedSha256: row.contract_approved_sha256,
    providerAccountId: row.provider_account_id,
    agentModel: row.agent_model,
  };
}
