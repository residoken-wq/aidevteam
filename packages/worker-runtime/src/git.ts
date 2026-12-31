import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface SafeGitOptions {
  cwd?: string;
  timeout?: number;
  maxBuffer?: number;
  homeDir?: string;
  /** RUN-CANCEL-1: terminates the process the same way as the timeout; nothing is started if already aborted. */
  signal?: AbortSignal;
}

export interface SafeGitResult {
  stdout: string;
  stderr: string;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_BUFFER = 1024 * 1024; // 1 MiB

/**
 * Constructs an allowlisted environment for git execution.
 * Only PATH, SYSTEMROOT, TEMP, and TMP from the source env are permitted,
 * plus forced overrides: GIT_TERMINAL_PROMPT=0, GIT_CONFIG_NOSYSTEM=1, and HOME.
 */
export function buildSafeGitEnv(
  homeDir: string,
  envSource: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const safeEnv: NodeJS.ProcessEnv = {
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    HOME: homeDir,
  };

  const pathKey = Object.keys(envSource).find((k) => k.toUpperCase() === "PATH");
  if (pathKey && envSource[pathKey] !== undefined) {
    safeEnv[pathKey] = envSource[pathKey];
  }

  const sysRootKey = Object.keys(envSource).find((k) => k.toUpperCase() === "SYSTEMROOT");
  if (sysRootKey && envSource[sysRootKey] !== undefined) {
    safeEnv[sysRootKey] = envSource[sysRootKey];
  }

  const tempKey = Object.keys(envSource).find((k) => k.toUpperCase() === "TEMP");
  if (tempKey && envSource[tempKey] !== undefined) {
    safeEnv[tempKey] = envSource[tempKey];
  }

  const tmpKey = Object.keys(envSource).find((k) => k.toUpperCase() === "TMP");
  if (tmpKey && envSource[tmpKey] !== undefined) {
    safeEnv[tmpKey] = envSource[tmpKey];
  }

  return safeEnv;
}

export function createTempHomeDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "wt-git-home-"));
}

/**
 * Runs a binary via execFile (no shell) with the allowlisted environment, a timeout and an output limit.
 * Exported for tests; production code calls git through safeGit.
 */
export function execAllowlisted(
  binary: string,
  argv: string[],
  options: SafeGitOptions = {},
): Promise<SafeGitResult> {
  const { signal } = options;
  if (signal?.aborted) return Promise.reject(new Error("aborted before start"));
  const timeout = options.timeout ?? DEFAULT_TIMEOUT_MS;
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;

  let createdTempHome: string | undefined;
  const homeDir = options.homeDir ?? (() => {
    createdTempHome = createTempHomeDir();
    return createdTempHome;
  })();

  const env = buildSafeGitEnv(homeDir);

  return new Promise<SafeGitResult>((resolve, reject) => {
    const onAbort = () => {
      // Like execFile's own timeout: SIGTERM lets git remove its lock files, and the callback runs after the exit.
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.kill("SIGTERM");
    };
    const child = execFile(
      binary,
      argv,
      {
        cwd: options.cwd,
        timeout,
        maxBuffer,
        windowsHide: true,
        shell: false,
        env,
      },
      (error, stdout, stderr) => {
        signal?.removeEventListener("abort", onAbort);
        if (createdTempHome) {
          try {
            fs.rmSync(createdTempHome, { recursive: true, force: true });
          } catch {
            // Ignore temp dir cleanup errors
          }
        }

        const outStr = typeof stdout === "string" ? stdout : Buffer.isBuffer(stdout) ? (stdout as Buffer).toString("utf8") : "";
        const errStr = typeof stderr === "string" ? stderr : Buffer.isBuffer(stderr) ? (stderr as Buffer).toString("utf8") : "";

        if (error) {
          const errWithOutput = Object.assign(error, {
            stdout: outStr,
            stderr: errStr,
          });
          return reject(errWithOutput);
        }

        resolve({ stdout: outStr, stderr: errStr });
      },
    );
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Safely executes git via execFile without invoking a shell.
 * Hooks and core.fsmonitor live in the repository's shared git dir, which an agent working in a worktree can
 * write to. They must never execute on the coordinator: every invocation points core.hooksPath at an empty
 * directory owned by the manager and turns fsmonitor off (command-line -c overrides repository config).
 */
export function safeGit(argv: string[], options: SafeGitOptions = {}): Promise<SafeGitResult> {
  const hooksBase = options.homeDir ?? os.tmpdir();
  const emptyHooksDir = fs.mkdtempSync(path.join(hooksBase, "no-hooks-"));
  const hardenedArgv = ["-c", `core.hooksPath=${emptyHooksDir}`, "-c", "core.fsmonitor=false", ...argv];
  return execAllowlisted("git", hardenedArgv, options).finally(() => {
    try {
      fs.rmSync(emptyHooksDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });
}
