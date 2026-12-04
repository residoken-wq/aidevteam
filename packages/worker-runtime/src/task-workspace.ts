import { taskBranchName } from "@aidevteam/contracts";
import { createTempHomeDir, safeGit } from "./git";
import { validateBaseSha, validateBranch } from "./validation";
import { WorktreeManager, type WorktreeViolation } from "./worktree-manager";
import fs from "node:fs";

export interface PrepareTaskWorkspaceOptions {
  repoPath: string;
  worktreeRoot: string;
  runId: string;
  taskNumber: number;
  title: string;
  baseSha: string;
  /** Optional explicit branch name; defaults to `taskBranchName(taskNumber, title)`. */
  branch?: string;
  /** Optional existing WorktreeManager instance (caller owns lifecycle). */
  manager?: WorktreeManager;
}

export interface PreparedTaskWorkspace {
  path: string;
  branch: string;
  baseSha: string;
  protectedRefs: Record<string, string>;
}

export interface FinishTaskWorkspaceOptions {
  repoPath: string;
  path: string;
  branch: string;
  protectedRefs: Record<string, string>;
  /** Optional existing WorktreeManager instance (caller owns lifecycle). */
  manager?: WorktreeManager;
}

export interface FinishedTaskWorkspace {
  headSha: string;
}

export class TaskWorkspaceVerificationError extends Error {
  readonly violations: WorktreeViolation[];

  constructor(violations: WorktreeViolation[]) {
    super(`Task workspace verification failed: ${violations.join(", ")}`);
    this.name = "TaskWorkspaceVerificationError";
    this.violations = violations;
  }
}

async function withManager<T>(
  provided: WorktreeManager | undefined,
  fn: (manager: WorktreeManager) => Promise<T>,
): Promise<T> {
  if (provided) {
    return fn(provided);
  }
  const own = new WorktreeManager();
  try {
    return await fn(own);
  } finally {
    own.dispose();
  }
}

/**
 * Prepares an isolated git worktree on branch `ai/t<n>-<slug>` from `baseSha` and snapshots protected refs.
 * Does not push or perform any network operations.
 */
export async function prepareTaskWorkspace(
  options: PrepareTaskWorkspaceOptions,
): Promise<PreparedTaskWorkspace> {
  const branch = options.branch ?? taskBranchName(options.taskNumber, options.title);
  validateBranch(branch);
  validateBaseSha(options.baseSha);

  const created = await withManager(options.manager, (manager) =>
    manager.create({
      repoPath: options.repoPath,
      worktreeRoot: options.worktreeRoot,
      runId: options.runId,
      branch,
      baseSha: options.baseSha,
    }),
  );

  return {
    path: created.path,
    branch,
    baseSha: options.baseSha,
    protectedRefs: created.protectedRefs,
  };
}

/**
 * Verifies worktree branch & protected refs and returns the current `headSha` via `safeGit`.
 * Throws `TaskWorkspaceVerificationError` if any violation is detected.
 * Does not push or perform any network operations.
 */
export async function finishTaskWorkspace(
  options: FinishTaskWorkspaceOptions,
): Promise<FinishedTaskWorkspace> {
  validateBranch(options.branch);

  const verification = await withManager(options.manager, (manager) =>
    manager.verify({
      repoPath: options.repoPath,
      path: options.path,
      branch: options.branch,
      protectedRefs: options.protectedRefs,
    }),
  );

  if (!verification.ok) {
    throw new TaskWorkspaceVerificationError(verification.violations);
  }

  const tempHome = createTempHomeDir();
  try {
    const rev = await safeGit(["rev-parse", "HEAD"], {
      cwd: options.path,
      homeDir: tempHome,
    });
    const headSha = rev.stdout.trim();
    validateBaseSha(headSha);
    return { headSha };
  } finally {
    try {
      fs.rmSync(tempHome, { recursive: true, force: true });
    } catch {
      // Ignore temp home cleanup error
    }
  }
}
