import fs from "node:fs";
import path from "node:path";

export const FORBIDDEN_BRANCH_NAMES = [
  "main",
  "master",
  "develop",
  "production",
  "release",
  "integration",
] as const;

export const FORBIDDEN_BRANCH_PATTERNS = [
  "release/*",
  "hotfix/*",
] as const;

const BRANCH_REGEX = /^ai\/[A-Za-z0-9._-]{1,100}$/;
const SHA40_REGEX = /^[0-9a-f]{40}$/i;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isForbiddenBranch(branch: string): boolean {
  if ((FORBIDDEN_BRANCH_NAMES as readonly string[]).includes(branch)) {
    return true;
  }
  if (branch.startsWith("release/") || branch.startsWith("hotfix/")) {
    return true;
  }
  return false;
}

export function validateBranch(branch: string): void {
  if (typeof branch !== "string" || branch.trim().length === 0) {
    throw new Error("Invalid branch: must be a non-empty string");
  }
  if (isForbiddenBranch(branch)) {
    throw new Error(`Forbidden branch name: "${branch}" is not allowed`);
  }
  if (branch.includes("..")) {
    throw new Error(`Invalid branch: "${branch}" must not contain ".."`);
  }
  if (branch.endsWith(".lock") || branch.endsWith("/")) {
    throw new Error(`Invalid branch: "${branch}" must not end with ".lock" or "/"`);
  }
  if (!BRANCH_REGEX.test(branch)) {
    throw new Error(`Invalid branch: "${branch}" must match regex ^ai/[A-Za-z0-9._-]{1,100}$`);
  }
}

export function validateBaseSha(baseSha: string): void {
  if (typeof baseSha !== "string" || !SHA40_REGEX.test(baseSha)) {
    throw new Error(`Invalid baseSha: "${baseSha}" must be a full 40-character hexadecimal SHA`);
  }
}

export function validateRunId(runId: string): void {
  if (typeof runId !== "string" || !UUID_REGEX.test(runId)) {
    throw new Error(`Invalid runId: "${runId}" must be a valid UUID`);
  }
}

export function validateWorktreeRoot(worktreeRoot: string, repoPath: string): void {
  if (typeof worktreeRoot !== "string" || worktreeRoot.trim().length === 0) {
    throw new Error("Invalid worktreeRoot: must be a non-empty string");
  }
  if (typeof repoPath !== "string" || repoPath.trim().length === 0) {
    throw new Error("Invalid repoPath: must be a non-empty string");
  }

  const absRoot = path.resolve(worktreeRoot);
  const absRepo = path.resolve(repoPath);

  // Normalize path casing for Windows comparisons
  const normRoot = process.platform === "win32" ? absRoot.toLowerCase() : absRoot;
  const normRepo = process.platform === "win32" ? absRepo.toLowerCase() : absRepo;

  const rel = path.relative(normRepo, normRoot);
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
    throw new Error(`Invalid worktreeRoot: "${worktreeRoot}" cannot be inside repository path "${repoPath}"`);
  }
}

export function validatePathInsideRoot(worktreeRoot: string, targetPath: string): void {
  const absRoot = path.resolve(worktreeRoot);
  const absTarget = path.resolve(targetPath);

  const normRoot = process.platform === "win32" ? absRoot.toLowerCase() : absRoot;
  const normTarget = process.platform === "win32" ? absTarget.toLowerCase() : absTarget;

  const rel = path.relative(normRoot, normTarget);
  if (rel.startsWith("..") || path.isAbsolute(rel) || rel === "") {
    throw new Error(`Path escape violation: path "${targetPath}" is outside worktreeRoot "${worktreeRoot}"`);
  }
}

export function validateRealpathInsideRoot(worktreeRoot: string, targetPath: string): void {
  validatePathInsideRoot(worktreeRoot, targetPath);

  if (fs.existsSync(worktreeRoot) && fs.existsSync(targetPath)) {
    const realRoot = fs.realpathSync(worktreeRoot);
    const realTarget = fs.realpathSync(targetPath);

    const normRealRoot = process.platform === "win32" ? realRoot.toLowerCase() : realRoot;
    const normRealTarget = process.platform === "win32" ? realTarget.toLowerCase() : realTarget;

    const rel = path.relative(normRealRoot, normRealTarget);
    if (rel.startsWith("..") || path.isAbsolute(rel) || rel === "") {
      throw new Error(`Symlink escape violation: realpath "${realTarget}" is outside worktreeRoot "${realRoot}"`);
    }
  }
}
