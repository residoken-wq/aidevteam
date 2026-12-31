import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildAgyEnv } from "./agy-runner.mjs";
import { validateTaskBranch, validateTaskId } from "./brief.mjs";
import {
  isPathAllowedByFiles,
  isPathExcluded,
  normalizeAndValidateRepoPath,
} from "./paths.mjs";
import { redactText } from "./redact.mjs";

function defaultExecGit(cwd, args, extraEnv = {}, tokenForRedact = "") {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    env: { ...buildAgyEnv(process.env), ...extraEnv },
  });
  if (res.error || res.status !== 0) {
    const msg = redactText(
      `${res.error?.message ?? `git exited with status ${res.status}`}\n${res.stderr ?? ""}`,
      tokenForRedact ? [tokenForRedact] : [],
    );
    throw new Error(msg);
  }
  return res.stdout ?? "";
}

function buildGitAuthEnv(token) {
  if (!token) return { GIT_TERMINAL_PROMPT: "0" };
  const basic = Buffer.from(`x-access-token:${token}`, "utf8").toString("base64");
  return {
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
  };
}

export function getHeadSha(worktreeDir) {
  return defaultExecGit(worktreeDir, ["rev-parse", "HEAD"]).trim().toLowerCase();
}

export function getOriginMainSha(worktreeDir) {
  return defaultExecGit(worktreeDir, ["rev-parse", "origin/main"]).trim().toLowerCase();
}

/**
 * Creates a fresh worktree at worktreeRoot/<taskId> checked out to <branch> from origin/main.
 */
export function createWorktree({
  repoDir,
  worktreeRoot,
  branch,
  taskId,
  token = "",
  fetchOrigin = false,
}) {
  validateTaskId(taskId);
  validateTaskBranch(branch);
  fs.mkdirSync(worktreeRoot, { recursive: true });
  const worktreeDir = path.join(worktreeRoot, taskId);

  if (fetchOrigin) {
    defaultExecGit(repoDir, ["fetch", "origin", "main"], buildGitAuthEnv(token), token);
  }

  if (fs.existsSync(worktreeDir)) {
    removeWorktree({ repoDir, worktreeDir });
  }
  defaultExecGit(repoDir, ["worktree", "prune"]);
  defaultExecGit(repoDir, ["worktree", "add", "-B", branch, worktreeDir, "origin/main"]);
  return worktreeDir;
}

export function removeWorktree({ repoDir, worktreeDir }) {
  if (!worktreeDir) return;
  try {
    if (fs.existsSync(repoDir)) {
      defaultExecGit(repoDir, ["worktree", "remove", "--force", worktreeDir]);
    }
  } catch {
    // Fall back to direct directory removal.
  }
  if (fs.existsSync(worktreeDir)) {
    fs.rmSync(worktreeDir, { recursive: true, force: true });
  }
}

export function resetWorktreeClean(worktreeDir) {
  defaultExecGit(worktreeDir, ["reset", "--hard", "HEAD"]);
  defaultExecGit(worktreeDir, ["clean", "-fd"]);
}

export function buildGitleaksArgv(baseRef = "origin/main") {
  return ["git", "--no-banner", "--redact", `--log-opts=${baseRef}..HEAD`, "."];
}

export function defaultExecGitleaks(gitleaksBin, cwd, baseRef = "origin/main", spawnSyncImpl = spawnSync) {
  const res = spawnSyncImpl(
    gitleaksBin,
    buildGitleaksArgv(baseRef),
    {
      cwd,
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      env: buildAgyEnv(process.env),
    },
  );
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function parseNullDelimitedPaths(raw) {
  if (!raw) return [];
  return raw.split("\0").filter((p) => p.length > 0);
}

/**
 * Verifies all pre-push invariants (item 8):
 * expected branch, clean tree, no merge commit, all changed paths in Files: & not excluded, gitleaks exits 0.
 */
export function verifyBeforePush({
  worktreeDir,
  expectedBranch,
  allowedFiles,
  gitleaksBin,
  execGitleaksImpl = (bin, cwd, base) => defaultExecGitleaks(bin, cwd, base),
  baseRef = "origin/main",
}) {
  let currentBranch;
  try {
    currentBranch = defaultExecGit(worktreeDir, ["symbolic-ref", "--short", "HEAD"]).trim();
  } catch {
    return { ok: false, reason: "Detached HEAD or invalid branch state" };
  }
  if (currentBranch !== expectedBranch || currentBranch === "main") {
    return {
      ok: false,
      reason: `Branch mismatch: expected '${expectedBranch}', got '${currentBranch}'`,
    };
  }

  const dirty = defaultExecGit(worktreeDir, ["status", "--porcelain=v1", "-z"]);
  if (dirty.length > 0) {
    return { ok: false, reason: "Working tree is not clean before push" };
  }

  const commitCount = Number(
    defaultExecGit(worktreeDir, ["rev-list", "--count", `${baseRef}..HEAD`]).trim(),
  );
  if (!Number.isFinite(commitCount) || commitCount <= 0) {
    return { ok: false, reason: `No commits ahead of ${baseRef}` };
  }

  const mergeCount = Number(
    defaultExecGit(worktreeDir, ["rev-list", "--merges", "--count", `${baseRef}..HEAD`]).trim(),
  );
  if (!Number.isFinite(mergeCount) || mergeCount > 0) {
    return { ok: false, reason: "Merge commits are forbidden on task branch" };
  }

  // Check both default diff and --no-renames so renames from/to out-of-scope paths are never hidden.
  const noRenameRaw = defaultExecGit(worktreeDir, [
    "-c",
    "core.quotepath=false",
    "diff",
    "--no-renames",
    "--name-only",
    "-z",
    `${baseRef}...HEAD`,
  ]);
  const defaultRaw = defaultExecGit(worktreeDir, [
    "-c",
    "core.quotepath=false",
    "diff",
    "--name-only",
    "-z",
    `${baseRef}...HEAD`,
  ]);
  const changedPaths = Array.from(
    new Set([
      ...parseNullDelimitedPaths(noRenameRaw),
      ...parseNullDelimitedPaths(defaultRaw),
    ]),
  );

  if (changedPaths.length === 0) {
    return { ok: false, reason: `No changed files compared to ${baseRef}` };
  }

  for (const rawPath of changedPaths) {
    let validPath;
    try {
      validPath = normalizeAndValidateRepoPath(rawPath);
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : "Invalid changed path" };
    }
    if (isPathExcluded(validPath)) {
      return { ok: false, reason: `Changed path is in excluded policy list: ${validPath}` };
    }
    if (!isPathAllowedByFiles(validPath, allowedFiles)) {
      return { ok: false, reason: `Changed path is outside brief Files: list: ${validPath}` };
    }
  }

  const gl = execGitleaksImpl(gitleaksBin, worktreeDir, baseRef);
  if (gl.status !== 0) {
    return {
      ok: false,
      reason: `gitleaks failed with exit status ${gl.status}`,
    };
  }

  return { ok: true, changedPaths };
}

/**
 * Pushes only refs/heads/ai/<slug>, never force, passing GitHub token via process-local env config.
 */
export function gitPushBranch({
  worktreeDir,
  branch,
  token,
  execGitImpl = null,
}) {
  validateTaskBranch(branch);
  if (typeof token !== "string" || token.trim().length === 0) {
    throw new Error("gitPushBranch requires a non-empty token");
  }
  const refspec = `refs/heads/${branch}:refs/heads/${branch}`;
  const args = ["push", "origin", refspec];
  const opts = {
    cwd: worktreeDir,
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    env: {
      ...buildAgyEnv(process.env),
      ...buildGitAuthEnv(token),
    },
  };

  if (execGitImpl) {
    return execGitImpl(args, opts);
  }
  const res = spawnSync("git", args, opts);
  if (res.error || res.status !== 0) {
    const safe = redactText(
      `${res.error?.message ?? `git push exited with status ${res.status}`}\n${res.stderr ?? ""}`,
      [token],
    );
    throw new Error(safe);
  }
  return res.stdout ?? "";
}
