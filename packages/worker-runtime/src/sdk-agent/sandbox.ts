import { spawn, type ChildProcessByStdio } from "node:child_process";
import { EventEmitter } from "node:events";
import type { Readable, Writable } from "node:stream";
import { redact } from "@aidevteam/contracts";
import {
  buildDockerEnv,
  CONTAINER_UID,
  FORBIDDEN_NETWORKS,
  grantWorktreeAcl,
  MAX_HOST_UID,
  MAX_OUTPUT_BYTES,
  NETWORK_RE,
  RUN_ID_RE,
  spawnExec,
  TestSandboxConfigError,
  validateSandboxResourceLimits,
  validateWorkspacePath,
  type SandboxExec,
} from "../test-sandbox";
import { assertAgentEnv, SDK_AGENT_ENV_ALLOWLIST } from "./env";
import {
  DEFAULT_SDK_AGENT_EXECUTABLE_PATH,
  type SdkSpawnClaudeCodeProcess,
  type SdkSpawnedProcess,
  type SdkSpawnOptions,
} from "./policy";

/**
 * SDK-2c (ADR-013 §2.3): launches the `claude` CLI inside a per-org rootless Docker gVisor (`runsc`)
 * container via `spawnClaudeCodeProcess`, reusing `test-sandbox.ts` validation, env allowlisting,
 * worktree ACLs, bounded output, and container kill on cancel/timeout.
 */

export const SDK_AGENT_CONTAINER_WORKSPACE = "/workspace";
export const SDK_AGENT_CONTAINER_HOME = "/tmp/sdk-home";
export const SDK_AGENT_CONTAINER_CONFIG_DIR = "/tmp/sdk-config";
export const SDK_AGENT_CONTAINER_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

const EXECUTABLE_PATH_RE = /^\/[A-Za-z0-9._/-]{1,300}$/;
const CONTAINER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/;

export interface SdkAgentSandboxConfig {
  /** Image pinned by digest, e.g. `ghcr.io/example/aidevteam-runner@sha256:<64 hex>`. */
  image: string;
  /** Named firewalled Docker network (never `none`, `host`, `bridge`, or `default`). */
  network: string;
  timeoutMs: number;
  memory: string;
  cpus: string;
  pidsLimit: number;
  usernsUidBase?: number | null;
  claudeExecutablePath?: string;
  dockerPath?: string;
  setfaclPath?: string;
}

export type SdkAgentDockerChild = Pick<
  ChildProcessByStdio<Writable, Readable, Readable>,
  "stdin" | "stdout" | "stderr" | "killed" | "exitCode" | "signalCode" | "kill" | "on" | "once" | "off"
>;

export type SdkAgentSpawnChild = (
  file: string,
  args: string[],
  options: {
    env: Record<string, string>;
    shell: false;
    stdio: ["pipe", "pipe", "pipe"];
    windowsHide: true;
  },
) => SdkAgentDockerChild;

export function validateSdkAgentExecutablePath(rawPath: string): string {
  if (!EXECUTABLE_PATH_RE.test(rawPath) || rawPath.includes("..")) {
    throw new TestSandboxConfigError("sdk agent executable path must be a safe absolute POSIX path");
  }
  return rawPath;
}

export function validateSdkAgentSandboxConfig(config: SdkAgentSandboxConfig): void {
  validateSandboxResourceLimits(config);
  if (
    config.network === "none" ||
    !NETWORK_RE.test(config.network) ||
    FORBIDDEN_NETWORKS.has(config.network)
  ) {
    throw new TestSandboxConfigError(
      "sdk agent network must be a named firewalled network (never none, host, bridge, or default)",
    );
  }
  if (config.claudeExecutablePath !== undefined) {
    validateSdkAgentExecutablePath(config.claudeExecutablePath);
  }
}

export function sdkAgentContainerName(runId: string, seq = 1): string {
  if (!RUN_ID_RE.test(runId)) {
    throw new TestSandboxConfigError("run id is invalid");
  }
  if (!Number.isInteger(seq) || seq < 1) {
    throw new TestSandboxConfigError("container sequence must be a positive integer");
  }
  return `aidevteam-sdk-${runId.replace(/-/g, "").slice(-12)}-${seq}`;
}

/** Filters `env` strictly to `SDK_AGENT_ENV_ALLOWLIST` keys and validates values via `assertAgentEnv`. */
export function filterAllowlistedAgentEnv(env: Record<string, string | undefined>): Record<string, string> {
  const filtered: Record<string, string | undefined> = {};
  for (const key of SDK_AGENT_ENV_ALLOWLIST) {
    if (Object.prototype.hasOwnProperty.call(env, key)) {
      filtered[key] = env[key];
    }
  }
  return assertAgentEnv(filtered);
}

export interface BuildSdkAgentDockerArgsInput {
  workspacePath: string;
  containerName: string;
  env: Record<string, string | undefined>;
  cliArgs: readonly string[];
  claudeExecutablePath?: string;
}

export interface BuiltSdkAgentDockerCommand {
  argv: string[];
  /** Passed to `docker` CLI process env so the run token stays out of `docker run` argv. */
  dockerEnvAdditions: Record<string, string>;
}

/**
 * Pure builder for the `docker run` argv used to run `claude` inside gVisor.
 */
export function buildSdkAgentDockerArgs(
  config: SdkAgentSandboxConfig,
  input: BuildSdkAgentDockerArgsInput,
): BuiltSdkAgentDockerCommand {
  validateSdkAgentSandboxConfig(config);
  validateWorkspacePath(input.workspacePath);
  if (!CONTAINER_NAME_RE.test(input.containerName)) {
    throw new TestSandboxConfigError("container name is invalid");
  }
  const executablePath = validateSdkAgentExecutablePath(
    input.claudeExecutablePath ?? config.claudeExecutablePath ?? DEFAULT_SDK_AGENT_EXECUTABLE_PATH,
  );
  const validatedEnv = filterAllowlistedAgentEnv(input.env);
  const sanitizedArgs: string[] = [];
  for (const arg of input.cliArgs) {
    if (typeof arg !== "string" || arg.includes("\0")) {
      throw new TestSandboxConfigError("sdk agent CLI argument contains NUL byte");
    }
    sanitizedArgs.push(arg);
  }

  return {
    argv: [
      "run",
      "--rm",
      "-i",
      "--name",
      input.containerName,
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
      "/tmp:size=256m,noexec,nosuid,nodev,uid=10001,gid=10001",
      "--tmpfs",
      `${SDK_AGENT_CONTAINER_HOME}:size=32m,noexec,nosuid,nodev,uid=10001,gid=10001`,
      "--tmpfs",
      `${SDK_AGENT_CONTAINER_CONFIG_DIR}:size=32m,noexec,nosuid,nodev,uid=10001,gid=10001`,
      "--mount",
      `type=bind,source=${input.workspacePath},target=${SDK_AGENT_CONTAINER_WORKSPACE}`,
      "--workdir",
      SDK_AGENT_CONTAINER_WORKSPACE,
      "--env",
      `PATH=${SDK_AGENT_CONTAINER_PATH}`,
      "--env",
      `HOME=${SDK_AGENT_CONTAINER_HOME}`,
      "--env",
      `CLAUDE_CONFIG_DIR=${SDK_AGENT_CONTAINER_CONFIG_DIR}`,
      "--env",
      `CLAUDE_CODE_DISABLE_AUTO_MEMORY=${validatedEnv.CLAUDE_CODE_DISABLE_AUTO_MEMORY}`,
      "--env",
      `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=${validatedEnv.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC}`,
      "--env",
      `ANTHROPIC_BASE_URL=${validatedEnv.ANTHROPIC_BASE_URL}`,
      "--env",
      "ANTHROPIC_API_KEY",
      "--entrypoint",
      executablePath,
      config.image,
      ...sanitizedArgs,
    ],
    dockerEnvAdditions: {
      ANTHROPIC_API_KEY: validatedEnv.ANTHROPIC_API_KEY ?? "",
    },
  };
}

/**
 * Grants POSIX ACLs on the run's worktree when `usernsUidBase` is configured (rootless Docker / userns-remap),
 * reusing D6-7 `grantWorktreeAcl`.
 */
export async function prepareSdkAgentWorktreeAccess(options: {
  config: SdkAgentSandboxConfig;
  workspacePath: string;
  exec?: SandboxExec;
  env?: Record<string, string | undefined>;
  workerUid?: number;
  listDirectories?: (workspacePath: string) => string[];
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  validateSdkAgentSandboxConfig(options.config);
  validateWorkspacePath(options.workspacePath);
  const base = options.config.usernsUidBase;
  if (base === undefined || base === null) return { ok: true };

  const workerUid = options.workerUid ?? (typeof process.getuid === "function" ? process.getuid() : undefined);
  if (workerUid === undefined || !Number.isInteger(workerUid) || workerUid < 0 || workerUid > MAX_HOST_UID) {
    throw new TestSandboxConfigError("workerUid must be a valid non-negative UID when usernsUidBase is set");
  }
  return grantWorktreeAcl({
    usernsUidBase: base,
    workerUid,
    workspacePath: options.workspacePath,
    timeoutMs: Math.min(options.config.timeoutMs, 60_000),
    exec: options.exec ?? spawnExec,
    env: options.env ?? process.env,
    setfaclPath: options.config.setfaclPath,
    listDirectories: options.listDirectories,
  });
}

const defaultSpawnChild: SdkAgentSpawnChild = (file, args, options) =>
  spawn(file, args, options) as SdkAgentDockerChild;

export interface CreateSdkAgentContainerSpawnerOptions {
  config: SdkAgentSandboxConfig;
  runId: string;
  workspacePath: string;
  hostEnv?: Record<string, string | undefined>;
  abortSignal?: AbortSignal;
  onStderr?: (redactedChunk: string) => void;
  spawnChild?: SdkAgentSpawnChild;
  exec?: SandboxExec;
}

export interface SdkAgentContainerSpawner {
  spawnClaudeCodeProcess: SdkSpawnClaudeCodeProcess;
  killActiveContainers: () => Promise<void>;
  getSpawnedContainerNames: () => string[];
}

/**
 * Creates a `spawnClaudeCodeProcess` implementation that ALWAYS runs `claude` inside a gVisor container
 * via the org's Docker daemon (`DOCKER_HOST` from `buildDockerEnv`), never directly on the host.
 */
export function createSdkAgentContainerSpawner(
  options: CreateSdkAgentContainerSpawnerOptions,
): SdkAgentContainerSpawner {
  validateSdkAgentSandboxConfig(options.config);
  if (!RUN_ID_RE.test(options.runId)) {
    throw new TestSandboxConfigError("run id is invalid");
  }

  const docker = options.config.dockerPath ?? "docker";
  const executablePath = validateSdkAgentExecutablePath(
    options.config.claudeExecutablePath ?? DEFAULT_SDK_AGENT_EXECUTABLE_PATH,
  );
  const dockerEnvBase = buildDockerEnv(options.hostEnv ?? process.env);
  const exec = options.exec ?? spawnExec;
  const spawnChild = options.spawnChild ?? defaultSpawnChild;
  const activeContainers = new Set<string>();
  const spawnedNames: string[] = [];
  let seq = 0;

  const killContainer = async (containerName: string): Promise<void> => {
    await exec([docker, "kill", containerName], {
      env: dockerEnvBase,
      timeoutMs: 30_000,
      onTimeout: async () => undefined,
    }).catch(() => undefined);
  };

  const spawnClaudeCodeProcess: SdkSpawnClaudeCodeProcess = (spawnOpts: SdkSpawnOptions): SdkSpawnedProcess => {
    if (spawnOpts.command !== executablePath) {
      throw new TestSandboxConfigError(
        `refusing unexpected sdk agent command "${spawnOpts.command}"; expected "${executablePath}"`,
      );
    }

    seq += 1;
    const containerName = sdkAgentContainerName(options.runId, seq);
    const { argv, dockerEnvAdditions } = buildSdkAgentDockerArgs(options.config, {
      workspacePath: options.workspacePath,
      containerName,
      env: spawnOpts.env,
      cliArgs: spawnOpts.args,
      claudeExecutablePath: executablePath,
    });

    const child = spawnChild(docker, argv, {
      env: { ...dockerEnvBase, ...dockerEnvAdditions },
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    activeContainers.add(containerName);
    spawnedNames.push(containerName);

    const emitter = new EventEmitter();
    let killed = false;
    let closed = false;
    let stderrBytes = 0;
    let killIssued = false;

    const terminateContainer = (signal: NodeJS.Signals = "SIGKILL"): boolean => {
      killed = true;
      if (!killIssued && !closed) {
        killIssued = true;
        void killContainer(containerName);
      }
      try {
        return child.kill(signal);
      } catch {
        return false;
      }
    };

    const timeoutTimer = setTimeout(() => {
      terminateContainer("SIGKILL");
    }, options.config.timeoutMs);

    const onSignalAbort = () => {
      terminateContainer("SIGKILL");
    };
    if (spawnOpts.signal.aborted) {
      onSignalAbort();
    } else {
      spawnOpts.signal.addEventListener("abort", onSignalAbort, { once: true });
    }
    if (options.abortSignal) {
      if (options.abortSignal.aborted) {
        onSignalAbort();
      } else {
        options.abortSignal.addEventListener("abort", onSignalAbort, { once: true });
      }
    }

    child.stderr.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (stderrBytes >= MAX_OUTPUT_BYTES) return;
      const remaining = MAX_OUTPUT_BYTES - stderrBytes;
      const sliced = Buffer.byteLength(text, "utf8") > remaining ? text.slice(0, remaining) : text;
      stderrBytes += Buffer.byteLength(sliced, "utf8");
      if (options.onStderr && sliced) {
        options.onStderr(redact(sliced));
      }
    });

    child.on("error", (err) => {
      emitter.emit("error", err);
    });

    child.on("exit", (code, sig) => {
      closed = true;
      activeContainers.delete(containerName);
      clearTimeout(timeoutTimer);
      spawnOpts.signal.removeEventListener("abort", onSignalAbort);
      options.abortSignal?.removeEventListener("abort", onSignalAbort);
      emitter.emit("exit", code, sig);
    });

    return {
      stdin: child.stdin,
      stdout: child.stdout,
      get killed() {
        return killed || child.killed;
      },
      get exitCode() {
        return child.exitCode;
      },
      get signalCode() {
        return child.signalCode;
      },
      kill(signal: NodeJS.Signals) {
        return terminateContainer(signal);
      },
      on(
        event: "exit" | "error",
        listener: ((code: number | null, signal: NodeJS.Signals | null) => void) | ((error: Error) => void),
      ) {
        emitter.on(event, listener as (...args: unknown[]) => void);
      },
      once(
        event: "exit" | "error",
        listener: ((code: number | null, signal: NodeJS.Signals | null) => void) | ((error: Error) => void),
      ) {
        emitter.once(event, listener as (...args: unknown[]) => void);
      },
      off(
        event: "exit" | "error",
        listener: ((code: number | null, signal: NodeJS.Signals | null) => void) | ((error: Error) => void),
      ) {
        emitter.off(event, listener as (...args: unknown[]) => void);
      },
    };
  };

  return {
    spawnClaudeCodeProcess,
    killActiveContainers: async () => {
      const names = [...activeContainers];
      await Promise.all(names.map((n) => killContainer(n)));
    },
    getSpawnedContainerNames: () => [...spawnedNames],
  };
}
