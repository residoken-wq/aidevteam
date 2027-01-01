import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  buildSdkAgentDockerArgs,
  createSdkAgentContainerSpawner,
  DEFAULT_SDK_AGENT_EXECUTABLE_PATH,
  prepareSdkAgentWorktreeAccess,
  SDK_AGENT_CONTAINER_RELAY_DIR,
  SDK_AGENT_CONTAINER_RELAY_ENTRYPOINT,
  SDK_AGENT_ENV_ALLOWLIST,
  sdkAgentContainerName,
  validateSdkAgentSandboxConfig,
  type SdkAgentDockerChild,
  type SdkAgentSandboxConfig,
  type SdkAgentSpawnChild,
} from "../../../src/sdk-agent";
import type { ExecResult, SandboxExec } from "../../../src/test-sandbox";

const IMAGE = `ghcr.io/example-org/aidevteam-runner@sha256:${"a".repeat(64)}`;
const RUN_ID = "3f2a9c1e-0000-4000-8000-000000000001";
const WORKSPACE = "/srv/aidevteam-runner/orgs/acme/worktrees/3f2a9c1e-0000-4000-8000-000000000001";

const baseConfig: SdkAgentSandboxConfig = {
  image: IMAGE,
  network: "sdk_agent_egress",
  timeoutMs: 600_000,
  memory: "2g",
  cpus: "2",
  pidsLimit: 256,
};

function validAgentEnv(): Record<string, string> {
  return {
    PATH: "/usr/bin",
    HOME: "/tmp/host-home",
    CLAUDE_CONFIG_DIR: "/tmp/host-cfg",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ANTHROPIC_BASE_URL: "https://cc.example.com/api/llm-proxy",
    ANTHROPIC_API_KEY: "r".repeat(43),
  };
}

function makeFakeChild(): SdkAgentDockerChild & {
  stderr: PassThrough;
  emitExit: (code: number | null, sig?: NodeJS.Signals | null) => void;
} {
  const emitter = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let killed = false;
  let exitCode: number | null = null;
  let signalCode: NodeJS.Signals | null = null;
  const child = {
    stdin,
    stdout,
    stderr,
    get killed() {
      return killed;
    },
    get exitCode() {
      return exitCode;
    },
    get signalCode() {
      return signalCode;
    },
    kill(sig?: NodeJS.Signals | number) {
      killed = true;
      signalCode = typeof sig === "string" ? sig : "SIGTERM";
      return true;
    },
    on(event: string, listener: (...args: unknown[]) => void) {
      emitter.on(event, listener);
      return child;
    },
    once(event: string, listener: (...args: unknown[]) => void) {
      emitter.once(event, listener);
      return child;
    },
    off(event: string, listener: (...args: unknown[]) => void) {
      emitter.off(event, listener);
      return child;
    },
    emitExit(code: number | null, sig: NodeJS.Signals | null = null) {
      exitCode = code;
      signalCode = sig;
      emitter.emit("exit", code, sig);
    },
  } as unknown as SdkAgentDockerChild & {
    stderr: PassThrough;
    emitExit: (code: number | null, sig?: NodeJS.Signals | null) => void;
  };
  return child;
}

describe("sdk-agent gVisor sandbox (SDK-2c)", () => {
  it("builds docker run with --runtime=runsc, non-root user, --read-only, worktree mount, tmpfs HOME/CLAUDE_CONFIG_DIR, allowlisted env, and digest image", () => {
    const { argv, dockerEnvAdditions } = buildSdkAgentDockerArgs(baseConfig, {
      workspacePath: WORKSPACE,
      containerName: sdkAgentContainerName(RUN_ID, 1),
      env: {
        ...validAgentEnv(),
        // Extra keys injected by host or SDK must never reach container env
        DATABASE_URL: "postgres://bad",
        WORKER_API_TOKEN: "wkr_bad",
        GITHUB_TOKEN: ["gh", "p_"].join("") + "x".repeat(24),
        CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
      },
      cliArgs: ["--output-format", "stream-json", "--verbose"],
    });

    const pairs = (flag: string) => argv.flatMap((a, i) => (a === flag ? [argv[i + 1]] : []));
    expect(argv[0]).toBe("run");
    expect(argv).toContain("--rm");
    expect(argv).toContain("-i");
    expect(argv).toContain("--read-only");
    expect(pairs("--runtime")).toEqual(["runsc"]);
    expect(pairs("--network")).toEqual(["sdk_agent_egress"]);
    expect(pairs("--user")).toEqual(["10001:10001"]);
    expect(pairs("--cap-drop")).toEqual(["ALL"]);
    expect(pairs("--security-opt")).toEqual(["no-new-privileges:true"]);
    expect(pairs("--pids-limit")).toEqual(["256"]);
    expect(pairs("--memory")).toEqual(["2g"]);
    expect(pairs("--cpus")).toEqual(["2"]);
    expect(pairs("--mount")).toEqual([`type=bind,source=${WORKSPACE},target=/workspace`]);
    expect(pairs("--workdir")).toEqual(["/workspace"]);
    expect(pairs("--tmpfs")).toEqual([
      "/tmp:size=256m,noexec,nosuid,nodev,uid=10001,gid=10001",
      "/tmp/sdk-home:size=32m,noexec,nosuid,nodev,uid=10001,gid=10001",
      "/tmp/sdk-config:size=32m,noexec,nosuid,nodev,uid=10001,gid=10001",
    ]);
    expect(pairs("--entrypoint")).toEqual([DEFAULT_SDK_AGENT_EXECUTABLE_PATH]);

    const envPairs = pairs("--env");
    const envKeys = envPairs.map((entry) => (entry!.includes("=") ? entry!.slice(0, entry!.indexOf("=")) : entry!));
    expect(envKeys.every((k) => (SDK_AGENT_ENV_ALLOWLIST as readonly string[]).includes(k))).toBe(true);
    expect(envKeys).toEqual([
      "PATH",
      "HOME",
      "CLAUDE_CONFIG_DIR",
      "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
      "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
      "ANTHROPIC_BASE_URL",
      "ANTHROPIC_API_KEY",
    ]);
    // Run token stays out of docker run argv and is passed only in child env
    expect(argv.join(" ")).not.toContain("r".repeat(43));
    expect(dockerEnvAdditions).toEqual({ ANTHROPIC_API_KEY: "r".repeat(43) });
    expect(argv.slice(argv.indexOf(IMAGE) + 1)).toEqual(["--output-format", "stream-json", "--verbose"]);
  });

  it("refuses images without digest, forbidden networks (none/host/bridge/default), and unsafe paths", () => {
    expect(() => validateSdkAgentSandboxConfig({ ...baseConfig, image: "ghcr.io/example-org/aidevteam-runner:latest" })).toThrow(/digest/);
    expect(() => validateSdkAgentSandboxConfig({ ...baseConfig, image: "aidevteam-runner" })).toThrow(/digest/);
    for (const net of ["none", "host", "bridge", "default", "Bad Net"]) {
      expect(() => validateSdkAgentSandboxConfig({ ...baseConfig, network: net })).toThrow(/network/);
    }
    expect(() =>
      validateSdkAgentSandboxConfig({ ...baseConfig, claudeExecutablePath: "/usr/local/../bin/claude" }),
    ).toThrow(/executable path/);
    expect(() =>
      buildSdkAgentDockerArgs(baseConfig, {
        workspacePath: "/srv/wt/../etc",
        containerName: "c1",
        env: validAgentEnv(),
        cliArgs: [],
      }),
    ).toThrow(/workspace/);
  });

  it("always spawns through docker with DOCKER_HOST from hostEnv, bounds stderr, and kills container on cancel or timeout", async () => {
    vi.useFakeTimers();
    try {
      const spawnCalls: Array<{ file: string; args: string[]; env: Record<string, string> }> = [];
      const execCalls: Array<{ argv: string[]; env: Record<string, string> }> = [];
      const child = makeFakeChild();
      const spawnChild: SdkAgentSpawnChild = (file, args, opts) => {
        spawnCalls.push({ file, args, env: opts.env });
        return child;
      };
      const exec: SandboxExec = async (argv, opts): Promise<ExecResult> => {
        execCalls.push({ argv, env: opts.env });
        return { exitCode: 0, timedOut: false, output: "" };
      };
      const stderrChunks: string[] = [];
      const runAbort = new AbortController();
      const sdkAbort = new AbortController();

      const spawner = createSdkAgentContainerSpawner({
        config: { ...baseConfig, timeoutMs: 15_000, dockerPath: "/usr/bin/docker" },
        runId: RUN_ID,
        workspacePath: WORKSPACE,
        hostEnv: {
          PATH: "/usr/bin",
          HOME: "/home/adr-org",
          DOCKER_HOST: "unix:///run/user/1200/docker.sock",
          DATABASE_URL: "postgres://secret",
          WORKER_API_TOKEN: "wkr_secret",
        },
        abortSignal: runAbort.signal,
        onStderr: (chunk) => stderrChunks.push(chunk),
        spawnChild,
        exec,
      });

      const proc = spawner.spawnClaudeCodeProcess({
        command: DEFAULT_SDK_AGENT_EXECUTABLE_PATH,
        args: ["--output-format", "stream-json"],
        cwd: WORKSPACE,
        env: { ...validAgentEnv(), EXTRA_SECRET: "leak" },
        signal: sdkAbort.signal,
      });

      expect(spawnCalls).toHaveLength(1);
      expect(spawnCalls[0]!.file).toBe("/usr/bin/docker");
      expect(spawnCalls[0]!.args[0]).toBe("run");
      expect(spawnCalls[0]!.args).toContain("runsc");
      expect(spawnCalls[0]!.env).toEqual({
        PATH: "/usr/bin",
        HOME: "/home/adr-org",
        DOCKER_HOST: "unix:///run/user/1200/docker.sock",
        ANTHROPIC_API_KEY: "r".repeat(43),
      });

      // Bounded stderr redaction (max 64 KiB)
      const fakeTok = ["gh", "p_"].join("") + "z".repeat(24);
      child.stderr.write(`warn ${fakeTok}\n`);
      child.stderr.write("a".repeat(70 * 1024));
      expect(stderrChunks.join("")).not.toContain(fakeTok);
      expect(Buffer.byteLength(stderrChunks.join(""), "utf8")).toBeLessThanOrEqual(64 * 1024);

      // Timeout fires -> docker kill <container>
      vi.advanceTimersByTime(15_001);
      expect(proc.killed).toBe(true);
      expect(execCalls).toEqual([
        {
          argv: ["/usr/bin/docker", "kill", "aidevteam-sdk-000000000001-1"],
          env: {
            PATH: "/usr/bin",
            HOME: "/home/adr-org",
            DOCKER_HOST: "unix:///run/user/1200/docker.sock",
          },
        },
      ]);

      child.emitExit(137, "SIGKILL");
      // Refuses launching an unexpected host command directly
      expect(() =>
        spawner.spawnClaudeCodeProcess({
          command: "/bin/sh",
          args: [],
          env: validAgentEnv(),
          signal: sdkAbort.signal,
        }),
      ).toThrow(/refusing unexpected sdk agent command/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("kills active container when run abortSignal triggers (cancellation)", async () => {
    const execCalls: string[][] = [];
    const child = makeFakeChild();
    const runAbort = new AbortController();
    const spawner = createSdkAgentContainerSpawner({
      config: baseConfig,
      runId: RUN_ID,
      workspacePath: WORKSPACE,
      abortSignal: runAbort.signal,
      spawnChild: () => child,
      exec: async (argv) => {
        execCalls.push(argv);
        return { exitCode: 0, timedOut: false, output: "" };
      },
    });

    const proc = spawner.spawnClaudeCodeProcess({
      command: DEFAULT_SDK_AGENT_EXECUTABLE_PATH,
      args: [],
      env: validAgentEnv(),
      signal: new AbortController().signal,
    });

    runAbort.abort();
    child.emitExit(137, "SIGKILL");
    await spawner.killActiveContainers();
    expect(proc.killed).toBe(true);
    expect(execCalls.some((a) => a[0] === "docker" && a[1] === "kill" && a[2] === "aidevteam-sdk-000000000001-1")).toBe(true);
  });

  describe("RUN-CANCEL-2: removes a stopped container", () => {
    const NAME = "aidevteam-sdk-000000000001-1";

    function start(options: { rm?: () => Promise<ExecResult>; timeoutMs?: number; spawnChild?: SdkAgentSpawnChild } = {}) {
      const events: string[] = [];
      const failures: string[] = [];
      const child = makeFakeChild();
      const runAbort = new AbortController();
      const spawner = createSdkAgentContainerSpawner({
        config: { ...baseConfig, ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) },
        runId: RUN_ID,
        workspacePath: WORKSPACE,
        abortSignal: runAbort.signal,
        spawnChild: options.spawnChild ?? (() => child),
        exec: async (argv, opts) => {
          events.push(argv.join(" "));
          expect(opts.signal).toBeUndefined();
          expect(opts.timeoutMs).toBe(30_000);
          if (argv[1] === "rm" && options.rm) return options.rm();
          return { exitCode: 0, timedOut: false, output: "" };
        },
        onCleanupFailure: (name, reason) => failures.push(`${name}: ${reason}`),
      });
      const spawnIt = () =>
        spawner.spawnClaudeCodeProcess({
          command: DEFAULT_SDK_AGENT_EXECUTABLE_PATH,
          args: [],
          env: validAgentEnv(),
          signal: new AbortController().signal,
        });
      const exit = () => {
        events.push("cli exited");
        child.emitExit(137, "SIGKILL");
      };
      return { events, failures, child, runAbort, spawner, spawnIt, exit };
    }

    it("after an abort: kill, then the docker CLI exits, then rm --force of the same name, once", async () => {
      const t = start();
      t.spawnIt();
      t.runAbort.abort();
      await new Promise((r) => setTimeout(r, 20));
      expect(t.events).toEqual([`docker kill ${NAME}`]);
      t.exit();
      await Promise.all([t.spawner.killActiveContainers(), t.spawner.killActiveContainers()]);
      expect(t.events).toEqual([`docker kill ${NAME}`, "cli exited", `docker rm --force ${NAME}`]);
      expect(t.failures).toEqual([]);
    });

    it("after the container timeout, and even if the docker CLI never reports its exit", async () => {
      vi.useFakeTimers();
      try {
        const t = start({ timeoutMs: 15_000 });
        t.spawnIt();
        await vi.advanceTimersByTimeAsync(15_001);
        expect(t.events).toEqual([`docker kill ${NAME}`]);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(t.events).toEqual([`docker kill ${NAME}`, `docker rm --force ${NAME}`]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not touch docker for a container that ended by itself", async () => {
      const t = start();
      t.spawnIt();
      t.child.emitExit(0);
      t.runAbort.abort();
      await t.spawner.killActiveContainers();
      expect(t.events).toEqual([]);
    });

    it.each<[string, () => Promise<ExecResult>, string[]]>([
      ["exit code", async () => ({ exitCode: 1, timedOut: false, output: "daemon says: private detail" }), [`${NAME}: docker rm exit 1`]],
      ["timeout", async () => ({ exitCode: null, timedOut: true, output: "" }), [`${NAME}: docker rm timed out`]],
      ["spawn error", async () => Promise.reject(new Error("private detail")), [`${NAME}: docker rm could not run`]],
      ["already gone", async () => ({ exitCode: 1, timedOut: false, output: `Error: No such container: ${NAME}` }), []],
      ["being removed", async () => ({ exitCode: 1, timedOut: false, output: `removal of container ${NAME} is already in progress` }), []],
    ])("reports a failed removal (%s) without throwing", async (_label, rm, expected) => {
      const t = start({ rm });
      t.spawnIt();
      t.runAbort.abort();
      t.exit();
      await expect(t.spawner.killActiveContainers()).resolves.toBeUndefined();
      expect(t.failures).toEqual(expected);
    });

    it("never starts a container once the run is aborted", () => {
      let spawned = 0;
      const t = start({
        spawnChild: () => {
          spawned += 1;
          return makeFakeChild();
        },
      });
      t.runAbort.abort();
      expect(() => t.spawnIt()).toThrow(/aborted/);
      expect(spawned).toBe(0);
      expect(t.events).toEqual([]);
    });
  });

  it("grants worktree ACLs via setfacl when usernsUidBase is set (rootless Docker)", async () => {
    const calls: string[][] = [];
    const res = await prepareSdkAgentWorktreeAccess({
      config: { ...baseConfig, usernsUidBase: 199_999 },
      workspacePath: WORKSPACE,
      workerUid: 1005,
      listDirectories: (w) => [w],
      exec: async (argv) => {
        calls.push(argv);
        return { exitCode: 0, timedOut: false, output: "" };
      },
    });
    expect(res).toEqual({ ok: true });
    expect(calls).toEqual([
      ["setfacl", "-R", "-P", "-m", "u:210000:rwX", "--", WORKSPACE],
      ["setfacl", "-P", "-d", "-m", "u:210000:rwX,u:1005:rwX", "--", WORKSPACE],
    ]);
  });

  it("SDK-2d: allows --network none ONLY when UDS relay is configured, mounts /run/sdk-relay, and uses sdk-relay entrypoint", () => {
    const relayCfg: SdkAgentSandboxConfig = {
      ...baseConfig,
      network: "none",
      relay: { socketDir: "/run/user/1001/sdk-relay", port: 18080 },
    };
    expect(() => validateSdkAgentSandboxConfig(relayCfg)).not.toThrow();
    expect(() =>
      validateSdkAgentSandboxConfig({ ...baseConfig, network: "sdk_agent_egress", relay: relayCfg.relay }),
    ).toThrow(/requires network 'none'/);
    expect(() =>
      validateSdkAgentSandboxConfig({ ...baseConfig, network: "none", relay: { socketDir: "rel/dir", port: 18080 } }),
    ).toThrow(/workspace/);
    expect(() =>
      validateSdkAgentSandboxConfig({ ...baseConfig, network: "none", relay: { socketDir: "/run/user/1001/sdk-relay", port: 80 } }),
    ).toThrow(/port/);

    const hostSocketDir = "/run/user/1001/sdk-relay/000000000001abcd";
    const { argv } = buildSdkAgentDockerArgs(relayCfg, {
      workspacePath: WORKSPACE,
      containerName: sdkAgentContainerName(RUN_ID, 1),
      env: { ...validAgentEnv(), ANTHROPIC_BASE_URL: "http://127.0.0.1:18080" },
      cliArgs: ["--output-format", "stream-json"],
      relayMount: { hostSocketDir, port: 18080 },
    });

    const pairs = (flag: string) => argv.flatMap((a, i) => (a === flag ? [argv[i + 1]] : []));
    expect(pairs("--network")).toEqual(["none"]);
    expect(pairs("--mount")).toEqual([
      `type=bind,source=${WORKSPACE},target=/workspace`,
      `type=bind,source=${hostSocketDir},target=${SDK_AGENT_CONTAINER_RELAY_DIR}`,
    ]);
    expect(pairs("--entrypoint")).toEqual([SDK_AGENT_CONTAINER_RELAY_ENTRYPOINT]);
    expect(pairs("--env")).toContain("ANTHROPIC_BASE_URL=http://127.0.0.1:18080");
    expect(argv.slice(argv.indexOf(IMAGE) + 1)).toEqual([
      DEFAULT_SDK_AGENT_EXECUTABLE_PATH,
      "--output-format",
      "stream-json",
    ]);

    // Refuses --network none without relayMount or with non-loopback ANTHROPIC_BASE_URL
    expect(() =>
      buildSdkAgentDockerArgs(relayCfg, {
        workspacePath: WORKSPACE,
        containerName: sdkAgentContainerName(RUN_ID, 1),
        env: { ...validAgentEnv(), ANTHROPIC_BASE_URL: "http://127.0.0.1:18080" },
        cliArgs: [],
      }),
    ).toThrow(/relayMount/);
    expect(() =>
      buildSdkAgentDockerArgs(relayCfg, {
        workspacePath: WORKSPACE,
        containerName: sdkAgentContainerName(RUN_ID, 1),
        env: validAgentEnv(),
        cliArgs: [],
        relayMount: { hostSocketDir, port: 18080 },
      }),
    ).toThrow(/loopback relay/);
    expect(() =>
      createSdkAgentContainerSpawner({
        config: relayCfg,
        runId: RUN_ID,
        workspacePath: WORKSPACE,
      }),
    ).toThrow(/relayMount/);
  });
});
