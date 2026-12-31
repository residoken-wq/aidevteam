import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTempHomeDir, safeGit, type SafeGitOptions, type SafeGitResult } from "./git";
import { validateBranch } from "./validation";

/** `owner/repo` as GitHub returns `full_name`. */
const FULL_NAME_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
/** Installation tokens (`ghs_…`) and test tokens: no whitespace, no URL or shell metacharacters. */
const TOKEN_RE = /^[A-Za-z0-9_-]{20,255}$/;
/** Characters allowed in the credential file path that git hands to its credential helper. */
const SAFE_HELPER_PATH_RE = /^[A-Za-z0-9_.:\\/-]+$/;
const DEFAULT_FETCH_TIMEOUT_MS = 10 * 60 * 1000;
const FETCH_MAX_BUFFER = 4 * 1024 * 1024;

export class RepoMirrorError extends Error {
  constructor(
    readonly code: "invalid_repo" | "invalid_token" | "unsafe_path" | "fetch_failed" | "invalid_branch" | "push_failed",
  ) {
    super(`repo mirror ${code}`);
    this.name = "RepoMirrorError";
  }
}

function checkMirrorInputs(
  options: SyncRepoMirrorOptions,
  create = false,
): { git: (argv: string[], options: SafeGitOptions) => Promise<SafeGitResult>; rootReal: string; repoReal: string } {
  if (!FULL_NAME_RE.test(options.fullName) || options.fullName.includes("..")) {
    throw new RepoMirrorError("invalid_repo");
  }
  if (!TOKEN_RE.test(options.token)) {
    throw new RepoMirrorError("invalid_token");
  }
  const root = path.resolve(options.repoRoot);
  const repoPath = path.resolve(options.repoPath);
  const rel = path.relative(root, repoPath);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new RepoMirrorError("unsafe_path");
  }
  if (create) {
    fs.mkdirSync(repoPath, { recursive: true });
  } else if (!fs.existsSync(repoPath)) {
    throw new RepoMirrorError("unsafe_path");
  }
  const rootReal = fs.realpathSync(root);
  const repoReal = fs.realpathSync(repoPath);
  const relReal = path.relative(rootReal, repoReal);
  if (relReal === "" || relReal.startsWith("..") || path.isAbsolute(relReal)) {
    throw new RepoMirrorError("unsafe_path");
  }
  return { git: options.runGit ?? safeGit, rootReal, repoReal };
}

export interface SyncRepoMirrorOptions {
  /** Directory that holds every mirror; `repoPath` must be inside it. */
  repoRoot: string;
  /** Bare repository to create or update. */
  repoPath: string;
  /** GitHub `owner/repo`. */
  fullName: string;
  /** Short-lived installation token with read access to this repository only. */
  token: string;
  timeoutMs?: number;
  /** RUN-CANCEL-1: stops a running fetch. `pushRunBranch` ignores it: a started push ends in a known remote state. */
  signal?: AbortSignal;
  /** Tests only: fetch from a local `file://` URL instead of GitHub. */
  testRemoteUrl?: string;
  /** Tests only: observe git calls. */
  runGit?: (argv: string[], options: SafeGitOptions) => Promise<SafeGitResult>;
}

/**
 * D-6 slice D6-2: creates or updates a bare mirror of a product repository.
 * - Fetches `refs/heads/*` into `refs/remotes/origin/*` with `--prune`, so local `ai/*` branches made by
 *   coding runs are never overwritten or deleted.
 * - The token is written to a private credential file (mode 0600) read by git's built-in `store` helper;
 *   it never appears in argv, in the child environment, in the remote URL or in repository config,
 *   and the file is removed after the fetch.
 * - Only https is allowed, redirects are off, and errors carry a code only (git stderr is dropped).
 */
export async function syncRepoMirror(options: SyncRepoMirrorOptions): Promise<void> {
  const { git, rootReal, repoReal } = checkMirrorInputs(options, true);

  const homeDir = createTempHomeDir();
  try {
    if (!fs.existsSync(path.join(repoReal, "HEAD"))) {
      await git(["init", "-q", "--bare", repoReal], { cwd: rootReal, homeDir }).catch(() => {
        throw new RepoMirrorError("fetch_failed");
      });
    }
    await withGithubCredentials(options, async (authArgs) => {
      await git(
        [
          ...authArgs,
          "fetch",
          "--prune",
          "--no-tags",
          "--quiet",
          "--no-recurse-submodules",
          "--",
          remoteUrlFor(options),
          "+refs/heads/*:refs/remotes/origin/*",
        ],
        {
          cwd: repoReal,
          homeDir,
          timeout: options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
          maxBuffer: FETCH_MAX_BUFFER,
          signal: options.signal,
        },
      ).catch(() => {
        throw new RepoMirrorError("fetch_failed");
      });
    });
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
}

export interface PushRunBranchOptions extends SyncRepoMirrorOptions {
  /** Local branch made by the coding run; must be `ai/*` and not a protected name. */
  branch: string;
}

/**
 * D-6 slice D6-3 (Q1, D-2026-12-12-13): pushes exactly one `ai/*` branch to GitHub.
 * Never forces (no `+`), never pushes tags or other refs, hooks are off; same credential handling as the fetch.
 */
export async function pushRunBranch(options: PushRunBranchOptions): Promise<void> {
  try {
    validateBranch(options.branch);
  } catch {
    throw new RepoMirrorError("invalid_branch");
  }
  const { git, repoReal } = checkMirrorInputs(options);
  if (!fs.existsSync(path.join(repoReal, "HEAD"))) {
    throw new RepoMirrorError("unsafe_path");
  }
  const homeDir = createTempHomeDir();
  try {
    await withGithubCredentials(options, async (authArgs) => {
      const ref = `refs/heads/${options.branch}`;
      await git(
        [
          ...authArgs,
          "push",
          "--no-verify",
          "--quiet",
          "--no-follow-tags",
          "--",
          remoteUrlFor(options),
          `${ref}:${ref}`,
        ],
        { cwd: repoReal, homeDir, timeout: options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS, maxBuffer: FETCH_MAX_BUFFER },
      ).catch(() => {
        throw new RepoMirrorError("push_failed");
      });
    });
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
}

function remoteUrlFor(options: SyncRepoMirrorOptions): string {
  return options.testRemoteUrl ?? `https://github.com/${options.fullName}.git`;
}

/**
 * Writes the token to a private credential file for git's built-in `store` helper, runs `fn` with the git `-c`
 * arguments that use it (https only, no redirects), and always removes the file afterwards.
 */
async function withGithubCredentials(
  options: SyncRepoMirrorOptions,
  fn: (authArgs: string[]) => Promise<void>,
): Promise<void> {
  let credDir = fs.mkdtempSync(path.join(os.tmpdir(), "repo-cred-"));
  try {
    // realpathSync.native expands Windows 8.3 short names (e.g. ADMINI~1) that SAFE_HELPER_PATH_RE would reject.
    // Inside try so the directory is still removed in finally if resolving fails.
    credDir = fs.realpathSync.native(credDir);
    const credFile = path.join(credDir, "credentials");
    if (!SAFE_HELPER_PATH_RE.test(credFile)) {
      throw new RepoMirrorError("unsafe_path");
    }
    fs.writeFileSync(credFile, `https://x-access-token:${options.token}@github.com\n`, { mode: 0o600 });
    const allowFile = options.testRemoteUrl !== undefined && options.testRemoteUrl.startsWith("file://");
    // The helper string is run by git through its shell; the path is restricted to SAFE_HELPER_PATH_RE and quoted.
    const helperPath = credFile.replace(/\\/g, "/");
    await fn([
      "-c",
      "credential.helper=",
      "-c",
      `credential.helper=store --file='${helperPath}'`,
      "-c",
      "protocol.allow=never",
      "-c",
      "protocol.https.allow=always",
      ...(allowFile ? ["-c", "protocol.file.allow=always"] : []),
      "-c",
      "http.followRedirects=false",
    ]);
  } finally {
    fs.rmSync(credDir, { recursive: true, force: true });
  }
}
