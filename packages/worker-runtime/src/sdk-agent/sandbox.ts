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
  runDockerCleanup,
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
import { SDK_AGENT_CONTAINER_RELAY_DIR, SDK_AGENT_CONTAINER_RELAY_ENTRYPOINT } from "./relay";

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
/** Longest wait for a killed docker CLI to exit before its container is force-removed anyway. */
const CLI_EXIT_WAIT_MS = 5_000;
const CONTAINER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/;

export interface SdkAgentRelayConfig {
  /** Directory on host where per-run UDS sockets are created (e.g. `/run/user/<uid>/sdk-relay`). */
  socketDir: string;
  /** Loopback HTTP port inside the container (`ANTHROPIC_BASE_URL=http://127.0.0.1:<port>`). */
  port: number;
}

export interface SdkAgentRelayMount {
  hostSocketDir: string;
  containerSocketDir?: string;
  port: number;
}

export interface SdkAgentSandboxConfig {
  /** Image pinned by digest, e.g. `ghcr.io/example/aidevteam-runner@sha256:<64 hex>`. */
  image: string;
  /** `none` (when `relay` UDS is configured) or a named firewalled Docker network (never `host`, `bridge`, or `default`). */
  network: string;
  /** Per-run UDS relay config; required whenever `network === "none"`. */
  relay?: SdkAgentRelayConfig | null;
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
  if (config.network === "none") {
    if (!config.relay) {
      throw new TestSandboxConfigError("sdk agent network 'none' requires UDS relay configuration");
    }
    validateWorkspacePath(config.relay.socketDir);
    if (!Number.isInteger(config.relay.port) || config.relay.port < 1024 || config.relay.port > 65535) {
      throw new TestSandboxConfigError("sdk agent relay port must be an integer between 1024 and 65535");
    }
  } else {
    if (!NETWORK_RE.test(config.network) || FORBIDDEN_NETWORKS.has(config.network)) {
      throw new TestSandboxConfigError(
        "sdk agent network must be 'none' (with UDS relay) or a named firewalled network (never host, bridge, or default)",
      );
    }
    if (config.relay) {
      throw new TestSandboxConfigError("sdk agent UDS relay requires network 'none'");
    }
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
  relayMount?: SdkAgentRelayMount | null;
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
  if (config.network === "none") {
    if (!input.relayMount) {
      throw new TestSandboxConfigError("sdk agent network 'none' requires a per-run UDS relayMount");
    }
    validateWorkspacePath(input.relayMount.hostSocketDir);
    if (input.relayMount.port !== config.relay!.port) {
      throw new TestSandboxConfigError("sdk agent relayMount port does not match sandbox relay port");
    }
    const expectedPrefix = `http://127.0.0.1:${input.relayMount.port}`;
    if (
      validatedEnv.ANTHROPIC_BASE_URL !== expectedPrefix &&
      validatedEnv.ANTHROPIC_BASE_URL !== `${expectedPrefix}/llm-proxy`
    ) {
      throw new TestSandboxConfigError(
        `sdk agent ANTHROPIC_BASE_URL must target loopback relay (${expectedPrefix}) when UDS relay is active`,
      );
    }
  }
  const sanitizedArgs: string[] = [];
  for (const arg of input.cliArgs) {
    if (typeof arg !== "string" || arg.includes("\0")) {
      throw new TestSandboxConfigError("sdk agent CLI argument contains NUL byte");
    }
    sanitizedArgs.push(arg);
  }

  const mountArgs = ["--mount", `type=bind,source=${input.workspacePath},target=${SDK_AGENT_CONTAINER_WORKSPACE}`];
  if (input.relayMount) {
    const containerRelayDir = input.relayMount.containerSocketDir ?? SDK_AGENT_CONTAINER_RELAY_DIR;
    validateWorkspacePath(containerRelayDir);
    mountArgs.push("--mount", `type=bind,source=${input.relayMount.hostSocketDir},target=${containerRelayDir}`);
  }

  const entrypointArgs = input.relayMount
    ? ["--entrypoint", SDK_AGENT_CONTAINER_RELAY_ENTRYPOINT, config.image, executablePath, ...sanitizedArgs]
    : ["--entrypoint", executablePath, config.image, ...sanitizedArgs];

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
      ...mountArgs,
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
      ...entrypointArgs,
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
  signal?: AbortSignal;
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
    signal: options.signal,
  });
}

const defaultSpawnChild: SdkAgentSpawnChild = (file, args, options) =>
  spawn(file, args, options) as SdkAgentDockerChild;

export interface CreateSdkAgentContainerSpawnerOptions {
  config: SdkAgentSandboxConfig;
  runId: string;
  workspacePath: string;
  relayMount?: SdkAgentRelayMount | null;
  hostEnv?: Record<string, string | undefined>;
  abortSignal?: AbortSignal;
  onStderr?: (redactedChunk: string) => void;
  /** RUN-CANCEL-2: a stopped container could not be removed. `reason` never contains docker's output. */
  onCleanupFailure?: (containerName: string, reason: string) => void;
  spawnChild?: SdkAgentSpawnChild;
  exec?: SandboxExec;
}

export interface SdkAgentContainerSpawner {
  spawnClaudeCodeProcess: SdkSpawnClaudeCodeProcess;
  /** Stops every container still running and waits until all stopped ones are force-removed. Never rejects. */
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
  if (options.config.network === "none" && !options.relayMount) {
    throw new TestSandboxConfigError("sdk agent container spawner requires relayMount when network is 'none'");
  }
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
  /** Running containers with their stop function, and the removals of the stopped ones. */
  const activeContainers = new Map<string, () => void>();
  const removals = new Map<string, Promise<void>>();
  const spawnedNames: string[] = [];
  let seq = 0;

  /**
   * RUN-CANCEL-2, same order as the test sandbox: `docker kill` may find nothing while `docker run` is still creating
   * the container, so once the CLI has exited (it sends no further request) the same name is force-removed.
   */
  const removeContainer = async (containerName: string, cliExited: Promise<void>): Promise<void> => {
    await runDockerCleanup(exec, docker, dockerEnvBase, ["kill", containerName]);
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CLI_EXIT_WAIT_MS);
    });
    await Promise.race([cliExited, waited]);
    clearTimeout(timer);
    const failure = await runDockerCleanup(exec, docker, dockerEnvBase, ["rm", "--force", containerName]);
    if (failure === null) return;
    try {
      options.onCleanupFailure?.(containerName, failure);
    } catch {
      // Reporting must never mask the run outcome.
    }
  };

  const spawnClaudeCodeProcess: SdkSpawnClaudeCodeProcess = (spawnOpts: SdkSpawnOptions): SdkSpawnedProcess => {
    if (spawnOpts.command !== executablePath) {
      throw new TestSandboxConfigError(
        `refusing unexpected sdk agent command "${spawnOpts.command}"; expected "${executablePath}"`,
      );
    }

    if (spawnOpts.signal.aborted || options.abortSignal?.aborted) {
      throw new Error("run aborted before the sdk agent container started");
    }

    seq += 1;
    const containerName = sdkAgentContainerName(options.runId, seq);
    const { argv, dockerEnvAdditions } = buildSdkAgentDockerArgs(options.config, {
      workspacePath: options.workspacePath,
      containerName,
      env: spawnOpts.env,
      cliArgs: spawnOpts.args,
      claudeExecutablePath: executablePath,
      relayMount: options.relayMount,
    });

    const child = spawnChild(docker, argv, {
      env: { ...dockerEnvBase, ...dockerEnvAdditions },
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    spawnedNames.push(containerName);

    const emitter = new EventEmitter();
    let killed = false;
    let closed = false;
    let stderrBytes = 0;
    let cliExited: () => void = () => undefined;
    const cliExit = new Promise<void>((resolve) => {
      cliExited = resolve;
    });

    const terminateContainer = (signal: NodeJS.Signals = "SIGKILL"): boolean => {
      killed = true;
      if (!closed && !removals.has(containerName)) {
        removals.set(containerName, removeContainer(containerName, cliExit));
      }
      try {
        return child.kill(signal);
      } catch {
        return false;
      }
    };

    activeContainers.set(containerName, () => terminateContainer());

    const timeoutTimer = setTimeout(() => {
      terminateContainer("SIGKILL");
    }, options.config.timeoutMs);

    const onSignalAbort = () => {
      terminateContainer("SIGKILL");
    };
    spawnOpts.signal.addEventListener("abort", onSignalAbort, { once: true });
    options.abortSignal?.addEventListener("abort", onSignalAbort, { once: true });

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
      // The CLI could not be started: no "exit" event follows.
      cliExited();
      emitter.emit("error", err);
    });

    child.on("exit", (code, sig) => {
      closed = true;
      cliExited();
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
      for (const stop of activeContainers.values()) stop();
      await Promise.all(removals.values());
    },
    getSpawnedContainerNames: () => [...spawnedNames],
  };
}
