import fs from "node:fs";
import path from "node:path";
import { createTempHomeDir, safeGit } from "./git";
import {
  isForbiddenBranch,
  validateBaseSha,
  validateBranch,
  validatePathInsideRoot,
  validateRealpathInsideRoot,
  validateRunId,
  validateWorktreeRoot,
} from "./validation";

export interface CreateWorktreeOptions {
  repoPath: string;
  worktreeRoot: string;
  runId: string;
  branch: string;
  baseSha: string;
}

export interface CreateWorktreeResult {
  path: string;
  protectedRefs: Record<string, string>;
}

export interface VerifyWorktreeOptions {
  repoPath: string;
  path: string;
  branch: string;
  protectedRefs: Record<string, string>;
}

export type WorktreeViolation =
  | "detached_head"
  | "branch_changed"
  | "protected_ref_changed";

export interface VerifyWorktreeResult {
  ok: boolean;
  violations: WorktreeViolation[];
}

export interface RemoveWorktreeOptions {
  repoPath: string;
  worktreeRoot: string;
  path: string;
}

export class WorktreeManager {
  private readonly homeDir: string;
  private readonly ownHomeDir: boolean;

  constructor(options?: { homeDir?: string }) {
    if (options?.homeDir) {
      this.homeDir = options.homeDir;
      this.ownHomeDir = false;
    } else {
      this.homeDir = createTempHomeDir();
      this.ownHomeDir = true;
    }
  }

  dispose(): void {
    if (this.ownHomeDir && fs.existsSync(this.homeDir)) {
      try {
        fs.rmSync(this.homeDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup error
      }
    }
  }

  /**
   * Captures snapshots of all protected branch refs in the repository.
   */
  async snapshotProtectedRefs(repoPath: string): Promise<Record<string, string>> {
    const result = await safeGit(
      ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/"],
      { cwd: repoPath, homeDir: this.homeDir },
    );

    const protectedRefs: Record<string, string> = {};
    const lines = result.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0);

    for (const line of lines) {
      const spaceIdx = line.indexOf(" ");
      if (spaceIdx === -1) continue;
      const refname = line.slice(0, spaceIdx).trim();
      const sha = line.slice(spaceIdx + 1).trim();

      const shortName = refname.replace(/^refs\/heads\//, "");
      if (isForbiddenBranch(shortName)) {
        protectedRefs[refname] = sha;
      }
    }

    return protectedRefs;
  }

  /**
   * Creates a dedicated git worktree for a task run.
   */
  async create(options: CreateWorktreeOptions): Promise<CreateWorktreeResult> {
    const { repoPath, worktreeRoot, runId, branch, baseSha } = options;

    // Validate all inputs before touching git
    validateBranch(branch);
    validateBaseSha(baseSha);
    validateRunId(runId);
    validateWorktreeRoot(worktreeRoot, repoPath);

    const targetPath = path.join(worktreeRoot, runId);
    validatePathInsideRoot(worktreeRoot, targetPath);

    // Snapshot protected references prior to modifying the repository
    const protectedRefs = await this.snapshotProtectedRefs(repoPath);

    // Check if branch already exists
    try {
      await safeGit(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], {
        cwd: repoPath,
        homeDir: this.homeDir,
      });
      const err = new Error(`Branch "${branch}" already exists`);
      (err as unknown as { code: string }).code = "branch_exists";
      throw err;
    } catch (e: unknown) {
      if ((e as { code?: string })?.code === "branch_exists") {
        throw e;
      }
      // Non-zero exit code means branch does not exist, which is expected
    }

    // Ensure worktree root directory exists
    fs.mkdirSync(worktreeRoot, { recursive: true });

    // Execute git worktree add
    try {
      await safeGit(
        ["worktree", "add", "-b", branch, targetPath, baseSha],
        { cwd: repoPath, homeDir: this.homeDir },
      );
    } catch (err: unknown) {
      const errMessage = (err as Error)?.message ?? "";
      const stderr = (err as { stderr?: string })?.stderr ?? "";
      if (errMessage.includes("already exists") || stderr.includes("already exists")) {
        const branchErr = new Error(`Branch "${branch}" already exists`);
        (branchErr as unknown as { code: string }).code = "branch_exists";
        throw branchErr;
      }
      throw err;
    }

    // Verify realpath to guard against symlink path traversal
    try {
      validateRealpathInsideRoot(worktreeRoot, targetPath);
    } catch (symlinkErr) {
      // Cleanup on failure
      try {
        await safeGit(["worktree", "remove", "--force", targetPath], {
          cwd: repoPath,
          homeDir: this.homeDir,
        });
        await safeGit(["worktree", "prune"], { cwd: repoPath, homeDir: this.homeDir });
      } catch {
        // Ignore cleanup failure
      }
      throw symlinkErr;
    }

    return { path: targetPath, protectedRefs };
  }

  /**
   * Verifies worktree integrity and ref stability after an agent run completes.
   */
  async verify(options: VerifyWorktreeOptions): Promise<VerifyWorktreeResult> {
    const { repoPath, path: targetPath, branch, protectedRefs } = options;
    const violations: WorktreeViolation[] = [];

    // 1. Check if HEAD is detached or symbolic ref
    try {
      const refCheck = await safeGit(["symbolic-ref", "--short", "HEAD"], {
        cwd: targetPath,
        homeDir: this.homeDir,
      });
      const currentBranch = refCheck.stdout.trim();
      if (currentBranch !== branch) {
        violations.push("branch_changed");
      }
    } catch {
      // git symbolic-ref exits with non-zero when HEAD is detached
      violations.push("detached_head");
    }

    // 2. Check whether protected refs were modified in the repository
    const currentProtected = await this.snapshotProtectedRefs(repoPath);

    let protectedChanged = false;
    for (const [ref, sha] of Object.entries(protectedRefs)) {
      if (currentProtected[ref] !== sha) {
        protectedChanged = true;
        break;
      }
    }

    if (!protectedChanged) {
      for (const [ref, sha] of Object.entries(currentProtected)) {
        if (protectedRefs[ref] !== sha) {
          protectedChanged = true;
          break;
        }
      }
    }

    if (protectedChanged) {
      violations.push("protected_ref_changed");
    }

    return {
      ok: violations.length === 0,
      violations,
    };
  }

  /**
   * Removes a worktree and prunes git metadata. Idempotent.
   */
  async remove(options: RemoveWorktreeOptions): Promise<void> {
    const { repoPath, worktreeRoot, path: targetPath } = options;

    // Verify path is within worktree root
    validatePathInsideRoot(worktreeRoot, targetPath);

    try {
      await safeGit(["worktree", "remove", "--force", targetPath], {
        cwd: repoPath,
        homeDir: this.homeDir,
      });
    } catch {
      // Ignore git removal errors (e.g. worktree already deleted or not registered)
    }

    try {
      await safeGit(["worktree", "prune"], {
        cwd: repoPath,
        homeDir: this.homeDir,
      });
    } catch {
      // Ignore prune errors
    }

    // Ensure directory is deleted from disk. Re-check with realpath first: a symlink or junction planted inside the
    // root must not make us delete a directory outside it.
    if (fs.existsSync(targetPath)) {
      validateRealpathInsideRoot(worktreeRoot, targetPath);
      fs.rmSync(targetPath, { recursive: true, force: true });
    }
  }
}
