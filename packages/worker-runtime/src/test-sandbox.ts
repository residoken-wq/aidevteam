import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * D-6 slice D6-5: runs a task contract's `testCommands` against the agent's commit, each in its own gVisor
 * container (P4-06, `docs/operations/RUNNER_ISOLATION.md`). This is the only step that executes product-repository
 * code, so it is meant for the runner VPS only, never for the Control Center host.
 *
 * Container baseline (same as `deploy/compose.runner.yaml`): runtime `runsc`, non-root user, read-only root,
 * all capabilities dropped, no-new-privileges, pids/memory/CPU limits, `/tmp` tmpfs, no network unless a named
 * firewalled network is configured, and only the run's worktree mounted. The docker CLI gets an env allowlist and
 * every argument is passed as argv (no shell).
 */

export interface TestSandboxConfig {
  /** Image pinned by digest, e.g. `ghcr.io/example/runner@sha256:<64 hex>`. */
  image: string;
  /** `none` (default) or a named network guarded by `deploy/runner-firewall.sh`; never `host`/`bridge`/`default`. */
  network: string;
  /** Total time for all commands of one run. */
  timeoutMs: number;
  memory: string;
  cpus: string;
  pidsLimit: number;
  /** Base UID from `/etc/subuid` when Docker `userns-remap` is enabled; null/undefined disables worktree ACLs. */
  usernsUidBase?: number | null;
  /** Path of the docker CLI (default `docker` from PATH). */
  dockerPath?: string;
  /** Path of `setfacl` (default `setfacl` from PATH). */
  setfaclPath?: string;
}

export interface TestCommandResult {
  index: number;
  exitCode: number | null;
  timedOut: boolean;
  /** Last bytes of combined stdout/stderr, control characters removed. Untrusted: produced by repository code. */
  outputTail: string;
}

export interface TestRunResult {
  status: "passed" | "failed" | "timeout" | "error" | "acl_failed" | "aborted";
  results: TestCommandResult[];
  /** Short safe reason when `status === "acl_failed"` (host worktree paths stripped). */
  reason?: string;
}

export interface ExecResult {
  exitCode: number | null;
  timedOut: boolean;
  output: string;
}

/**
 * Runs one process (argv, no shell). Tests inject a fake. An abort of `signal` ends the process the same way as the
 * timeout (`onTimeout`, then SIGKILL) but leaves `timedOut` false; nothing is started if it is already aborted.
 */
export type SandboxExec = (
  argv: string[],
  options: { env: Record<string, string>; timeoutMs: number; onTimeout: () => Promise<void>; signal?: AbortSignal },
) => Promise<ExecResult>;

export class TestSandboxConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TestSandboxConfigError";
  }
}

export const IMAGE_RE = /^[a-z0-9][a-z0-9._/:-]{0,200}@sha256:[0-9a-f]{64}$/;
export const NETWORK_RE = /^[a-z0-9][a-z0-9_.-]{0,62}$/;
export const FORBIDDEN_NETWORKS = new Set(["host", "bridge", "default"]);
export const MEMORY_RE = /^[1-9][0-9]{0,5}[mg]$/;
export const CPUS_RE = /^(?:[1-9][0-9]?(?:\.[0-9])?|0\.[1-9])$/;
export const WORKSPACE_RE = /^\/[A-Za-z0-9._/-]{1,500}$/;
export const RUN_ID_RE = /^[0-9a-f-]{36}$/;
export const MAX_OUTPUT_BYTES = 64 * 1024;
const OUTPUT_TAIL_CHARS = 2_000;
const DOCKER_ENV_ALLOWLIST = ["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONFIG"] as const;
const ACL_ENV_ALLOWLIST = ["PATH"] as const;
export const CONTAINER_UID_NUM = 10001;
export const CONTAINER_UID = `${CONTAINER_UID_NUM}:${CONTAINER_UID_NUM}`;
export const MAX_HOST_UID = 4_294_967_294;
const ACL_TIMEOUT_MS = 60_000;
const ACL_DIR_BATCH_SIZE = 200;

export function validateSandboxResourceLimits(config: {
  image: string;
  timeoutMs: number;
  memory: string;
  cpus: string;
  pidsLimit: number;
  usernsUidBase?: number | null;
}): void {
  if (!IMAGE_RE.test(config.image)) throw new TestSandboxConfigError("test image must be pinned by digest (@sha256:...)");
  if (!MEMORY_RE.test(config.memory)) throw new TestSandboxConfigError("test memory must look like 2g or 512m");
  if (!CPUS_RE.test(config.cpus)) throw new TestSandboxConfigError("test cpus must look like 2 or 1.5");
  if (!Number.isInteger(config.pidsLimit) || config.pidsLimit < 16 || config.pidsLimit > 4096) {
    throw new TestSandboxConfigError("test pids limit must be 16..4096");
  }
  if (!Number.isInteger(config.timeoutMs) || config.timeoutMs < 10_000) {
    throw new TestSandboxConfigError("test timeout must be at least 10000 ms");
  }
  if (config.usernsUidBase !== undefined && config.usernsUidBase !== null) {
    if (
      !Number.isInteger(config.usernsUidBase) ||
      config.usernsUidBase < 0 ||
      config.usernsUidBase + CONTAINER_UID_NUM > MAX_HOST_UID
    ) {
      throw new TestSandboxConfigError("test userns uid base must keep mapped uid in 1..4294967294");
    }
  }
}

export function validateTestSandboxConfig(config: TestSandboxConfig): void {
  validateSandboxResourceLimits(config);
  if (config.network !== "none" && (!NETWORK_RE.test(config.network) || FORBIDDEN_NETWORKS.has(config.network))) {
    throw new TestSandboxConfigError("test network must be 'none' or a named firewalled network");
  }
}

export function validateWorkspacePath(workspacePath: string): void {
  if (!WORKSPACE_RE.test(workspacePath) || workspacePath.includes("..")) {
    throw new TestSandboxConfigError("workspace path is not a safe absolute path");
  }
}

/** Name of the container for one command, so a timeout can `docker kill` it. */
export function testContainerName(runId: string, index: number): string {
  return `aidevteam-test-${runId.replace(/-/g, "").slice(-12)}-${index + 1}`;
}

/** `docker run` argv for one test command. Pure; validated inputs only. */
export function buildTestDockerArgs(
  config: TestSandboxConfig,
  input: { workspacePath: string; command: readonly string[]; name: string },
): string[] {
  validateTestSandboxConfig(config);
  validateWorkspacePath(input.workspacePath);
  const [entrypoint, ...args] = input.command;
  if (!entrypoint) throw new TestSandboxConfigError("test command is empty");
  return [
    "run",
    "--rm",
    "--name",
    input.name,
    "--runtime",
    "runsc",
    "--network",
    config.network,
    "--user",
    CONTAINER_UID,
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges:true",
    "--pids-limit",
    String(config.pidsLimit),
    "--memory",
    config.memory,
    "--cpus",
    config.cpus,
    "--tmpfs",
    "/tmp:size=256m,noexec,nosuid,nodev",
    "--mount",
    `type=bind,source=${input.workspacePath},target=/workspace`,
    "--workdir",
    "/workspace",
    "--env",
    "HOME=/tmp",
    "--env",
    "CI=true",
    "--env",
    "GIT_TERMINAL_PROMPT=0",
    "--entrypoint",
    entrypoint,
    config.image,
    ...args,
  ];
}

function pickAllowlistedEnv(
  keys: readonly string[],
  source: Record<string, string | undefined>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && !value.includes("\0")) env[key] = value;
  }
  return env;
}

export function buildDockerEnv(source: Record<string, string | undefined> = process.env): Record<string, string> {
  return pickAllowlistedEnv(DOCKER_ENV_ALLOWLIST, source);
}

/** Env allowlist for `setfacl`: PATH only. */
export function buildAclEnv(source: Record<string, string | undefined> = process.env): Record<string, string> {
  return pickAllowlistedEnv(ACL_ENV_ALLOWLIST, source);
}

/** Collects real directories inside `root` without following symlinks (untrusted worktree content). */
export function listWorkspaceDirectories(root: string): string[] {
  const rootStat = fs.lstatSync(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error("workspace root is not a real directory");
  }
  const dirs: string[] = [root];
  const queue: string[] = [root];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      // Check isSymbolicLink() first; Node's Dirent.isDirectory() is false for symlinks, so symlinks are never followed.
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const child = path.join(current, entry.name);
      dirs.push(child);
      queue.push(child);
    }
  }
  return dirs;
}

/**
 * D6-7: grants POSIX ACLs on the worktree before starting the test container when Docker uses `userns-remap`.
 * Uses two separate commands without following symlinks (`-P`):
 *   1. `setfacl -R -P -m u:<mappedUid>:rwX -- <ws>` grants access on all existing files and directories.
 *   2. `setfacl -P -d -m u:<mappedUid>:rwX,u:<workerUid>:rwX -- <dirs...>` sets default ACLs on directories only,
 *      because `setfacl -d` fails on regular files ("Only directories can have default ACLs"). Default ACLs let the
 *      container write new files/dirs while ensuring the worker user keeps `rwX` to read and remove the worktree.
 */
export async function grantWorktreeAcl(options: {
  usernsUidBase: number;
  workerUid: number;
  workspacePath: string;
  timeoutMs: number;
  exec: SandboxExec;
  env?: Record<string, string | undefined>;
  setfaclPath?: string;
  listDirectories?: (workspacePath: string) => string[];
  signal?: AbortSignal;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  validateWorkspacePath(options.workspacePath);
  if (!Number.isInteger(options.usernsUidBase) || options.usernsUidBase < 0 || options.usernsUidBase + CONTAINER_UID_NUM > MAX_HOST_UID) {
    throw new TestSandboxConfigError("test userns uid base must keep mapped uid in 1..4294967294");
  }
  if (!Number.isInteger(options.workerUid) || options.workerUid < 0 || options.workerUid > MAX_HOST_UID) {
    throw new TestSandboxConfigError("workerUid must be a valid non-negative UID");
  }
  const mappedUid = options.usernsUidBase + CONTAINER_UID_NUM;
  const setfacl = options.setfaclPath ?? "setfacl";
  const env = buildAclEnv(options.env ?? process.env);
  const deadline = Date.now() + options.timeoutMs;

  const runSetfacl = async (argv: string[]): Promise<{ ok: true } | { ok: false; reason: string }> => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { ok: false, reason: "setfacl timed out" };
    let res: ExecResult;
    try {
      res = await options.exec(argv, {
        env,
        timeoutMs: Math.min(remaining, ACL_TIMEOUT_MS),
        onTimeout: async () => undefined,
        signal: options.signal,
      });
    } catch {
      return { ok: false, reason: "setfacl execution failed" };
    }
    if (res.timedOut) return { ok: false, reason: "setfacl timed out" };
    if (res.exitCode !== 0) {
      return { ok: false, reason: formatAclFailure(res.exitCode, res.output, options.workspacePath) };
    }
    return { ok: true };
  };

  const accessRes = await runSetfacl([setfacl, "-R", "-P", "-m", `u:${mappedUid}:rwX`, "--", options.workspacePath]);
  if (!accessRes.ok) return accessRes;

  let dirs: string[];
  try {
    dirs = (options.listDirectories ?? listWorkspaceDirectories)(options.workspacePath);
  } catch {
    return { ok: false, reason: "workspace directory walk failed" };
  }
  const defaultSpec = `u:${mappedUid}:rwX,u:${options.workerUid}:rwX`;
  for (let i = 0; i < dirs.length; i += ACL_DIR_BATCH_SIZE) {
    const batch = dirs.slice(i, i + ACL_DIR_BATCH_SIZE);
    const defaultRes = await runSetfacl([setfacl, "-P", "-d", "-m", defaultSpec, "--", ...batch]);
    if (!defaultRes.ok) return defaultRes;
  }
  return { ok: true };
}

/**
 * Runs one `docker kill` / `docker rm` with a 30 s limit; never throws. Takes no abort signal: it has to run after the
 * abort. Returns a short failure reason without docker's output, or null when done. A container that is already gone, or
 * that `--rm` is removing right now, counts as done.
 */
export async function runDockerCleanup(
  exec: SandboxExec,
  docker: string,
  env: Record<string, string>,
  args: readonly [command: "kill" | "rm", ...rest: string[]],
): Promise<string | null> {
  const label = `docker ${args[0]}`;
  try {
    const res = await exec([docker, ...args], { env, timeoutMs: 30_000, onTimeout: async () => undefined });
    if (res.timedOut) return `${label} timed out`;
    if (res.exitCode === 0 || /no such container|is already in progress/i.test(res.output)) return null;
    return `${label} exit ${res.exitCode ?? "unknown"}`;
  } catch {
    return `${label} could not run`;
  }
}

/**
 * Runs the commands in order and stops at the first failure. The time budget is shared by all commands
 * (including worktree ACL setup when `usernsUidBase` is configured); on timeout the container is killed by name
 * (killing the docker CLI alone would leave it running).
 *
 * RUN-CANCEL-1: an abort of `signal` stops the current container the same way and returns `aborted`. The abort can
 * land while `docker run` is still creating the container, when `docker kill` finds nothing yet, so once the CLI has
 * exited (it sends no further create or start request) the same name is also force-removed.
 */
export async function runTestCommands(options: {
  config: TestSandboxConfig;
  runId: string;
  workspacePath: string;
  commands: readonly (readonly string[])[];
  exec?: SandboxExec;
  env?: Record<string, string | undefined>;
  workerUid?: number;
  setfaclPath?: string;
  listDirectories?: (workspacePath: string) => string[];
  signal?: AbortSignal;
}): Promise<TestRunResult> {
  validateTestSandboxConfig(options.config);
  validateWorkspacePath(options.workspacePath);
  if (!RUN_ID_RE.test(options.runId)) throw new TestSandboxConfigError("run id is invalid");
  if (options.commands.length === 0) return { status: "passed", results: [] };
  const exec = options.exec ?? spawnExec;
  const docker = options.config.dockerPath ?? "docker";
  const env = buildDockerEnv(options.env ?? process.env);
  const deadline = Date.now() + options.config.timeoutMs;
  const results: TestCommandResult[] = [];
  const { signal } = options;
  if (signal?.aborted) return { status: "aborted", results };
  const dockerCleanup = async (...args: Parameters<typeof runDockerCleanup>[3]): Promise<void> => {
    await runDockerCleanup(exec, docker, env, args);
  };

  if (options.config.usernsUidBase !== undefined && options.config.usernsUidBase !== null) {
    const workerUid = options.workerUid ?? (typeof process.getuid === "function" ? process.getuid() : undefined);
    if (workerUid === undefined || !Number.isInteger(workerUid) || workerUid < 0 || workerUid > MAX_HOST_UID) {
      throw new TestSandboxConfigError("workerUid must be a valid non-negative UID when usernsUidBase is set");
    }
    const acl = await grantWorktreeAcl({
      usernsUidBase: options.config.usernsUidBase,
      workerUid,
      workspacePath: options.workspacePath,
      timeoutMs: Math.max(0, deadline - Date.now()),
      exec,
      env: options.env ?? process.env,
      setfaclPath: options.setfaclPath ?? options.config.setfaclPath,
      listDirectories: options.listDirectories,
      signal,
    });
    if (signal?.aborted) return { status: "aborted", results };
    if (!acl.ok) return { status: "acl_failed", results: [], reason: acl.reason };
  }

  for (const [index, command] of options.commands.entries()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      results.push({ index, exitCode: null, timedOut: true, outputTail: "" });
      return { status: "timeout", results };
    }
    const name = testContainerName(options.runId, index);
    const argv = [docker, ...buildTestDockerArgs(options.config, { workspacePath: options.workspacePath, command, name })];
    let res: ExecResult | null;
    try {
      res = await exec(argv, { env, timeoutMs: remaining, onTimeout: () => dockerCleanup("kill", name), signal });
    } catch {
      res = null;
    }
    if (signal?.aborted) {
      await dockerCleanup("rm", "--force", name);
      return { status: "aborted", results };
    }
    if (!res) {
      results.push({ index, exitCode: null, timedOut: false, outputTail: "" });
      return { status: "error", results };
    }
    results.push({ index, exitCode: res.exitCode, timedOut: res.timedOut, outputTail: outputTail(res.output) });
    if (res.timedOut) return { status: "timeout", results };
    if (res.exitCode !== 0) return { status: "failed", results };
  }
  return { status: "passed", results };
}

function formatAclFailure(exitCode: number | null, output: string, workspacePath: string): string {
  const base = exitCode === null ? "setfacl failed" : `setfacl exit ${exitCode}`;
  const trimmedWs = workspacePath.replace(/\/+$/, "");
  let clean = outputTail(output);
  if (workspacePath) clean = clean.split(workspacePath).join("<workspace>");
  if (trimmedWs && trimmedWs !== workspacePath) clean = clean.split(trimmedWs).join("<workspace>");
  const tail = clean.slice(-500).trim();
  return tail ? `${base} — ${tail}` : base;
}

export function outputTail(output: string): string {
  // eslint-disable-next-line no-control-regex -- strip terminal escapes and control characters from untrusted output
  const clean = output.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
  return clean.slice(-OUTPUT_TAIL_CHARS);
}

/** Default exec: spawn without a shell, keep the last 64 KiB of output, kill on timeout or abort. */
export const spawnExec: SandboxExec = (argv, { env, timeoutMs, onTimeout, signal }) =>
  new Promise<ExecResult>((resolve, reject) => {
    const [file, ...args] = argv;
    if (!file) {
      reject(new Error("empty argv"));
      return;
    }
    if (signal?.aborted) {
      resolve({ exitCode: null, timedOut: false, output: "" });
      return;
    }
    const child = spawn(file, args, { env, shell: false, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let buf = Buffer.alloc(0);
    let timedOut = false;
    const collect = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length > MAX_OUTPUT_BYTES) buf = buf.subarray(buf.length - MAX_OUTPUT_BYTES);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const release = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    // Timeout and abort share one stop: whichever comes first releases the other, so the kill hook runs once.
    const stop = () => {
      release();
      void onTimeout().finally(() => child.kill("SIGKILL"));
    };
    const onAbort = () => stop();
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", (err) => {
      release();
      reject(err);
    });
    child.on("close", (code) => {
      release();
      resolve({ exitCode: code, timedOut, output: buf.toString("utf8") });
    });
  });
