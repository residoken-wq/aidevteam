import { spawn } from "node:child_process";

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
  /** Path of the docker CLI (default `docker` from PATH). */
  dockerPath?: string;
}

export interface TestCommandResult {
  index: number;
  exitCode: number | null;
  timedOut: boolean;
  /** Last bytes of combined stdout/stderr, control characters removed. Untrusted: produced by repository code. */
  outputTail: string;
}

export interface TestRunResult {
  status: "passed" | "failed" | "timeout" | "error";
  results: TestCommandResult[];
}

export interface ExecResult {
  exitCode: number | null;
  timedOut: boolean;
  output: string;
}

/** Runs one process (argv, no shell). Tests inject a fake. */
export type SandboxExec = (
  argv: string[],
  options: { env: Record<string, string>; timeoutMs: number; onTimeout: () => Promise<void> },
) => Promise<ExecResult>;

export class TestSandboxConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TestSandboxConfigError";
  }
}

const IMAGE_RE = /^[a-z0-9][a-z0-9._/:-]{0,200}@sha256:[0-9a-f]{64}$/;
const NETWORK_RE = /^[a-z0-9][a-z0-9_.-]{0,62}$/;
const FORBIDDEN_NETWORKS = new Set(["host", "bridge", "default"]);
const MEMORY_RE = /^[1-9][0-9]{0,5}[mg]$/;
const CPUS_RE = /^(?:[1-9][0-9]?(?:\.[0-9])?|0\.[1-9])$/;
const WORKSPACE_RE = /^\/[A-Za-z0-9._/-]{1,500}$/;
const RUN_ID_RE = /^[0-9a-f-]{36}$/;
const MAX_OUTPUT_BYTES = 64 * 1024;
const OUTPUT_TAIL_CHARS = 2_000;
const DOCKER_ENV_ALLOWLIST = ["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONFIG"] as const;
const CONTAINER_UID = "10001:10001";

export function validateTestSandboxConfig(config: TestSandboxConfig): void {
  if (!IMAGE_RE.test(config.image)) throw new TestSandboxConfigError("test image must be pinned by digest (@sha256:...)");
  if (config.network !== "none" && (!NETWORK_RE.test(config.network) || FORBIDDEN_NETWORKS.has(config.network))) {
    throw new TestSandboxConfigError("test network must be 'none' or a named firewalled network");
  }
  if (!MEMORY_RE.test(config.memory)) throw new TestSandboxConfigError("test memory must look like 2g or 512m");
  if (!CPUS_RE.test(config.cpus)) throw new TestSandboxConfigError("test cpus must look like 2 or 1.5");
  if (!Number.isInteger(config.pidsLimit) || config.pidsLimit < 16 || config.pidsLimit > 4096) {
    throw new TestSandboxConfigError("test pids limit must be 16..4096");
  }
  if (!Number.isInteger(config.timeoutMs) || config.timeoutMs < 10_000) {
    throw new TestSandboxConfigError("test timeout must be at least 10000 ms");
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
  if (!WORKSPACE_RE.test(input.workspacePath) || input.workspacePath.includes("..")) {
    throw new TestSandboxConfigError("workspace path is not a safe absolute path");
  }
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

export function buildDockerEnv(source: Record<string, string | undefined> = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of DOCKER_ENV_ALLOWLIST) {
    const value = source[key];
    if (typeof value === "string" && !value.includes("\0")) env[key] = value;
  }
  return env;
}

/**
 * Runs the commands in order and stops at the first failure. The time budget is shared by all commands;
 * on timeout the container is killed by name (killing the docker CLI alone would leave it running).
 */
export async function runTestCommands(options: {
  config: TestSandboxConfig;
  runId: string;
  workspacePath: string;
  commands: readonly (readonly string[])[];
  exec?: SandboxExec;
  env?: Record<string, string | undefined>;
}): Promise<TestRunResult> {
  validateTestSandboxConfig(options.config);
  if (!RUN_ID_RE.test(options.runId)) throw new TestSandboxConfigError("run id is invalid");
  const exec = options.exec ?? spawnExec;
  const docker = options.config.dockerPath ?? "docker";
  const env = buildDockerEnv(options.env ?? process.env);
  const deadline = Date.now() + options.config.timeoutMs;
  const results: TestCommandResult[] = [];

  for (const [index, command] of options.commands.entries()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      results.push({ index, exitCode: null, timedOut: true, outputTail: "" });
      return { status: "timeout", results };
    }
    const name = testContainerName(options.runId, index);
    const argv = [docker, ...buildTestDockerArgs(options.config, { workspacePath: options.workspacePath, command, name })];
    let res: ExecResult;
    try {
      res = await exec(argv, {
        env,
        timeoutMs: remaining,
        onTimeout: async () => {
          await exec([docker, "kill", name], { env, timeoutMs: 30_000, onTimeout: async () => undefined }).catch(() => undefined);
        },
      });
    } catch {
      results.push({ index, exitCode: null, timedOut: false, outputTail: "" });
      return { status: "error", results };
    }
    results.push({ index, exitCode: res.exitCode, timedOut: res.timedOut, outputTail: outputTail(res.output) });
    if (res.timedOut) return { status: "timeout", results };
    if (res.exitCode !== 0) return { status: "failed", results };
  }
  return { status: "passed", results };
}

function outputTail(output: string): string {
  // eslint-disable-next-line no-control-regex -- strip terminal escapes and control characters from untrusted output
  const clean = output.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
  return clean.slice(-OUTPUT_TAIL_CHARS);
}

/** Default exec: spawn without a shell, keep the last 64 KiB of output, kill on timeout. */
const spawnExec: SandboxExec = (argv, { env, timeoutMs, onTimeout }) =>
  new Promise<ExecResult>((resolve, reject) => {
    const [file, ...args] = argv;
    if (!file) {
      reject(new Error("empty argv"));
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
    const timer = setTimeout(() => {
      timedOut = true;
      void onTimeout().finally(() => child.kill("SIGKILL"));
    }, timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, timedOut, output: buf.toString("utf8") });
    });
  });
