import { getEventListeners } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildAclEnv,
  buildDockerEnv,
  buildTestDockerArgs,
  listWorkspaceDirectories,
  runTestCommands,
  spawnExec,
  testContainerName,
  validateTestSandboxConfig,
  type ExecResult,
  type SandboxExec,
  type TestSandboxConfig,
} from "../../src/test-sandbox";

/** D-6 slice D6-5: argv and flow only. Docker and gVisor are faked here; a real runner check is UNVERIFIED. */
const IMAGE = `ghcr.io/example-org/runner@sha256:${"a".repeat(64)}`;
const RUN_ID = "3f2a9c1e-0000-4000-8000-000000000001";
const config: TestSandboxConfig = { image: IMAGE, network: "none", timeoutMs: 60_000, memory: "2g", cpus: "2", pidsLimit: 256 };

function fakeExec(results: Array<ExecResult | Error>, calls: string[][] = []): SandboxExec {
  return async (argv, options) => {
    calls.push(argv);
    if (argv[1] === "kill") return { exitCode: 0, timedOut: false, output: "" };
    const next = results.shift() ?? { exitCode: 0, timedOut: false, output: "" };
    if (next instanceof Error) throw next;
    if (next.timedOut) await options.onTimeout();
    return next;
  };
}

describe("test sandbox (D6-5)", () => {
  it("builds a gVisor docker run with the runner baseline and only the worktree mounted", () => {
    const argv = buildTestDockerArgs(config, {
      workspacePath: "/srv/runner/worktrees/run-1",
      command: ["pnpm", "test", "--", "a b"],
      name: testContainerName(RUN_ID, 0),
    });
    const pairs = (flag: string) => argv.flatMap((a, i) => (a === flag ? [argv[i + 1]] : []));
    expect(argv[0]).toBe("run");
    expect(argv).toContain("--rm");
    expect(argv).toContain("--read-only");
    expect(pairs("--runtime")).toEqual(["runsc"]);
    expect(pairs("--network")).toEqual(["none"]);
    expect(pairs("--user")).toEqual(["10001:10001"]);
    expect(pairs("--cap-drop")).toEqual(["ALL"]);
    expect(pairs("--security-opt")).toEqual(["no-new-privileges:true"]);
    expect(pairs("--mount")).toEqual(["type=bind,source=/srv/runner/worktrees/run-1,target=/workspace"]);
    expect(pairs("--name")).toEqual(["aidevteam-test-000000000001-1"]);
    expect(pairs("--env")).toEqual(["HOME=/tmp", "CI=true", "GIT_TERMINAL_PROMPT=0"]);
    // The command is argv after the image; the first element is the entrypoint. No shell anywhere.
    expect(pairs("--entrypoint")).toEqual(["pnpm"]);
    expect(argv.slice(argv.indexOf(IMAGE) + 1)).toEqual(["test", "--", "a b"]);
    expect(argv.join(" ")).not.toMatch(/docker\.sock|--privileged|sh -c/);
  });

  it("rejects unpinned images, host networking, unsafe paths and bad limits", () => {
    expect(() => validateTestSandboxConfig({ ...config, image: "ghcr.io/example-org/runner:latest" })).toThrow(/digest/);
    for (const network of ["host", "bridge", "default", "Bad Net"]) {
      expect(() => validateTestSandboxConfig({ ...config, network })).toThrow(/network/);
    }
    expect(() => validateTestSandboxConfig({ ...config, network: "runner_egress" })).not.toThrow();
    expect(() => validateTestSandboxConfig({ ...config, memory: "lots" })).toThrow(/memory/);
    expect(() => validateTestSandboxConfig({ ...config, cpus: "0" })).toThrow(/cpus/);
    expect(() => validateTestSandboxConfig({ ...config, pidsLimit: 1 })).toThrow(/pids/);
    for (const workspacePath of ["relative/path", "/srv/a,source=/etc", "/srv/../etc", "/srv/a b"]) {
      expect(() => buildTestDockerArgs(config, { workspacePath, command: ["pnpm"], name: "n" })).toThrow(/workspace/);
    }
  });

  it("passes the docker CLI only an env allowlist", () => {
    expect(buildDockerEnv({ PATH: "/usr/bin", HOME: "/home/runner", DOCKER_HOST: "unix:///run/docker.sock", AWS_SECRET: "x", WORKER_TOKEN: "y" })).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/runner",
      DOCKER_HOST: "unix:///run/docker.sock",
    });
  });

  it("runs commands in order, stops at the first failure and keeps a cleaned output tail", async () => {
    const calls: string[][] = [];
    const ok = await runTestCommands({
      config,
      runId: RUN_ID,
      workspacePath: "/srv/w",
      commands: [["pnpm", "lint"], ["pnpm", "test"]],
      exec: fakeExec([], calls),
      env: {},
    });
    expect(ok).toEqual({
      status: "passed",
      results: [
        { index: 0, exitCode: 0, timedOut: false, outputTail: "" },
        { index: 1, exitCode: 0, timedOut: false, outputTail: "" },
      ],
    });
    expect(calls.map((c) => c[0])).toEqual(["docker", "docker"]);

    calls.length = 0;
    const failed = await runTestCommands({
      config,
      runId: RUN_ID,
      workspacePath: "/srv/w",
      commands: [["pnpm", "test"], ["pnpm", "e2e"]],
      exec: fakeExec([{ exitCode: 1, timedOut: false, output: `\u001b[31mFAIL\u001b[0m a.test.ts\u0007\n${"x".repeat(5000)}` }], calls),
      env: {},
    });
    expect(failed.status).toBe("failed");
    expect(failed.results).toHaveLength(1);
    expect(failed.results[0]!.outputTail.length).toBe(2000);
    expect(failed.results[0]!.outputTail.includes("\u001b")).toBe(false);
    expect(failed.results[0]!.outputTail.includes("\u0007")).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("kills the container by name on timeout and reports spawn errors", async () => {
    const calls: string[][] = [];
    const timedOut = await runTestCommands({
      config,
      runId: RUN_ID,
      workspacePath: "/srv/w",
      commands: [["pnpm", "test"]],
      exec: fakeExec([{ exitCode: null, timedOut: true, output: "" }], calls),
      env: {},
    });
    expect(timedOut.status).toBe("timeout");
    expect(calls[1]).toEqual(["docker", "kill", "aidevteam-test-000000000001-1"]);

    const error = await runTestCommands({
      config,
      runId: RUN_ID,
      workspacePath: "/srv/w",
      commands: [["pnpm", "test"]],
      exec: fakeExec([new Error("spawn docker ENOENT")]),
      env: {},
    });
    expect(error.status).toBe("error");
    await expect(
      runTestCommands({ config, runId: "not-a-run", workspacePath: "/srv/w", commands: [["x"]], exec: fakeExec([]), env: {} }),
    ).rejects.toThrow(/run id/);
  });

  it("D6-7: grants worktree ACLs before docker run when usernsUidBase is set, without shell or symlink traversal", async () => {
    const calls: Array<{ argv: string[]; env: Record<string, string>; timeoutMs: number }> = [];
    const exec: SandboxExec = async (argv, options) => {
      calls.push({ argv, env: options.env, timeoutMs: options.timeoutMs });
      return { exitCode: 0, timedOut: false, output: "" };
    };
    const res = await runTestCommands({
      config: { ...config, usernsUidBase: 100_000 },
      runId: RUN_ID,
      workspacePath: "/srv/w",
      commands: [["pnpm", "test"]],
      exec,
      env: { PATH: "/usr/bin", HOME: "/home/runner", DOCKER_HOST: "unix:///run/docker.sock", SECRET_TOKEN: "nope" },
      workerUid: 998,
      setfaclPath: "/usr/bin/setfacl",
      listDirectories: (ws) => [ws, `${ws}/src`],
    });
    expect(res.status).toBe("passed");
    expect(calls).toHaveLength(3);
    // 1. Access ACL recursively without following symlinks (-R -P) for mapped UID (100000 + 10001 = 110001).
    expect(calls[0]!.argv).toEqual(["/usr/bin/setfacl", "-R", "-P", "-m", "u:110001:rwX", "--", "/srv/w"]);
    // 2. Default ACL on directories only (with -P) for both container UID and worker UID.
    expect(calls[1]!.argv).toEqual([
      "/usr/bin/setfacl",
      "-P",
      "-d",
      "-m",
      "u:110001:rwX,u:998:rwX",
      "--",
      "/srv/w",
      "/srv/w/src",
    ]);
    // 3. First docker run happens strictly after both ACL commands.
    expect(calls[2]!.argv[0]).toBe("docker");
    expect(calls[2]!.argv[1]).toBe("run");
    // Env allowlist for setfacl contains PATH only (no HOME/DOCKER_HOST/secrets).
    expect(calls[0]!.env).toEqual({ PATH: "/usr/bin" });
    expect(calls[1]!.env).toEqual({ PATH: "/usr/bin" });
    expect(buildAclEnv({ PATH: "/bin", HOME: "/root", SECRET: "x" })).toEqual({ PATH: "/bin" });
  });

  it("D6-7: runs no setfacl when usernsUidBase is null", async () => {
    const calls: string[][] = [];
    const res = await runTestCommands({
      config: { ...config, usernsUidBase: null },
      runId: RUN_ID,
      workspacePath: "/srv/w",
      commands: [["pnpm", "test"]],
      exec: fakeExec([], calls),
      env: {},
    });
    expect(res.status).toBe("passed");
    expect(calls.map((c) => c[0])).toEqual(["docker"]);
  });

  it("D6-7: fails closed without running docker on setfacl error, non-zero exit, or timeout, and strips workspacePath", async () => {
    const ws = "/srv/runner/worktrees/run-1";
    const cases: Array<{ name: string; exec: SandboxExec; needle: RegExp }> = [
      {
        name: "non-zero exit",
        exec: fakeExec([{ exitCode: 1, timedOut: false, output: `setfacl: ${ws}/src: Operation not supported\u0007` }]),
        needle: /setfacl exit 1.*<workspace>\/src: Operation not supported/,
      },
      {
        name: "timeout",
        exec: fakeExec([{ exitCode: null, timedOut: true, output: `hanging on ${ws}` }]),
        needle: /timed out/,
      },
      {
        name: "spawn error",
        exec: fakeExec([new Error(`spawn setfacl ENOENT ${ws}`)]),
        needle: /execution failed/,
      },
    ];
    for (const c of cases) {
      const calls: string[][] = [];
      const wrapped: SandboxExec = async (argv, opts) => {
        calls.push(argv);
        return c.exec(argv, opts);
      };
      const res = await runTestCommands({
        config: { ...config, usernsUidBase: 100_000 },
        runId: RUN_ID,
        workspacePath: ws,
        commands: [["pnpm", "test"]],
        exec: wrapped,
        env: {},
        workerUid: 998,
        listDirectories: (w) => [w],
      });
      expect(res.status, c.name).toBe("acl_failed");
      expect(res.results, c.name).toEqual([]);
      expect(res.reason, c.name).toMatch(c.needle);
      expect(res.reason, c.name).not.toContain(ws);
      expect(calls.every((a) => a[0] !== "docker"), c.name).toBe(true);
    }
  });

  it("D6-7: validates usernsUidBase bounds and skips symlinks when listing workspace directories", () => {
    expect(() => validateTestSandboxConfig({ ...config, usernsUidBase: -1 })).toThrow(/userns/);
    expect(() => validateTestSandboxConfig({ ...config, usernsUidBase: 1.5 })).toThrow(/userns/);
    expect(() => validateTestSandboxConfig({ ...config, usernsUidBase: 4_294_957_294 })).toThrow(/userns/);
    expect(() => validateTestSandboxConfig({ ...config, usernsUidBase: 4_294_957_293 })).not.toThrow();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "acl-dirs-"));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "acl-outside-"));
    try {
      fs.mkdirSync(path.join(tmp, "sub", "nested"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "file.txt"), "hi");
      let symlinkCreated = false;
      try {
        fs.symlinkSync(outside, path.join(tmp, "escape-link"), "dir");
        symlinkCreated = true;
      } catch {
        // Windows without Developer Mode may disallow directory symlinks; skip symlink assertion if unavailable.
      }
      const dirs = listWorkspaceDirectories(tmp);
      expect(dirs).toContain(tmp);
      expect(dirs).toContain(path.join(tmp, "sub"));
      expect(dirs).toContain(path.join(tmp, "sub", "nested"));
      if (symlinkCreated) {
        expect(dirs.some((d) => d.includes("escape-link"))).toBe(false);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("RUN-CANCEL-1: aborting the test sandbox", () => {
  const NAME = "aidevteam-test-000000000001-1";
  const SLEEP = [process.execPath, "-e", "setInterval(() => {}, 1000)"];
  const base = { config, runId: RUN_ID, workspacePath: "/srv/w", env: {} };

  /** `docker run` is a real long-running process (the docker CLI stand-in); every other docker call is recorded. */
  function sleepingDocker(events: string[], started: () => void, killExitCode = 0): SandboxExec {
    return async (argv, options) => {
      if (argv[1] === "run") {
        const running = spawnExec(SLEEP, options);
        started();
        const res = await running;
        events.push("cli closed");
        return res;
      }
      events.push(argv.join(" "));
      expect(options.signal).toBeUndefined();
      return { exitCode: killExitCode, timedOut: false, output: "" };
    };
  }

  it("kills this run's container by name, then the docker CLI, then force-removes the same container", async () => {
    // Exit code 1: the container did not exist yet when the kill was sent; the removal afterwards covers that race.
    for (const killExitCode of [0, 1]) {
      const controller = new AbortController();
      const events: string[] = [];
      const res = await runTestCommands({
        ...base,
        commands: [["pnpm", "test"], ["pnpm", "e2e"]],
        exec: sleepingDocker(events, () => setTimeout(() => controller.abort(), 50), killExitCode),
        signal: controller.signal,
      });
      expect(res.status).toBe("aborted");
      expect(events).toEqual([`docker kill ${NAME}`, "cli closed", `docker rm --force ${NAME}`]);
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    }
  }, 20_000);

  it("starts nothing when the signal is already aborted", async () => {
    const calls: string[][] = [];
    const res = await runTestCommands({
      ...base,
      config: { ...config, usernsUidBase: 100_000 },
      workerUid: 998,
      listDirectories: (ws) => [ws],
      commands: [["pnpm", "test"]],
      exec: fakeExec([], calls),
      signal: AbortSignal.abort(),
    });
    expect(res).toEqual({ status: "aborted", results: [] });
    expect(calls).toEqual([]);
  });

  it("does not start a container after an abort during ACL setup or between two commands", async () => {
    const duringAcl = new AbortController();
    const aclCalls: string[][] = [];
    const acl = await runTestCommands({
      ...base,
      config: { ...config, usernsUidBase: 100_000 },
      workerUid: 998,
      listDirectories: (ws) => [ws],
      commands: [["pnpm", "test"]],
      exec: async (argv, options) => {
        aclCalls.push(argv);
        expect(options.signal).toBe(duringAcl.signal);
        duringAcl.abort();
        return { exitCode: null, timedOut: false, output: "" };
      },
      signal: duringAcl.signal,
    });
    expect(acl.status).toBe("aborted");
    expect(aclCalls.map((c) => c[0])).toEqual(["setfacl"]);

    const between = new AbortController();
    const calls: string[][] = [];
    const res = await runTestCommands({
      ...base,
      commands: [["pnpm", "lint"], ["pnpm", "test"]],
      exec: async (argv) => {
        calls.push(argv);
        between.abort();
        return { exitCode: 0, timedOut: false, output: "" };
      },
      signal: between.signal,
    });
    expect(res.status).toBe("aborted");
    expect(calls.filter((c) => c[1] === "run")).toHaveLength(1);
  });

  it("reports an abort even if stopping the container fails", async () => {
    const controller = new AbortController();
    const res = await runTestCommands({
      ...base,
      commands: [["pnpm", "test"]],
      exec: async (argv) => {
        if (argv[1] !== "run") throw new Error("docker daemon unreachable");
        controller.abort();
        throw new Error("docker CLI failed");
      },
      signal: controller.signal,
    });
    expect(res.status).toBe("aborted");
  });

  it("leaves the timeout path unchanged when a signal is passed but never aborted", async () => {
    const controller = new AbortController();
    const calls: string[][] = [];
    const res = await runTestCommands({
      ...base,
      commands: [["pnpm", "test"]],
      exec: fakeExec([{ exitCode: null, timedOut: true, output: "" }], calls),
      signal: controller.signal,
    });
    expect(res.status).toBe("timeout");
    expect(calls.map((c) => c[1])).toEqual(["run", "kill"]);
    expect(calls[1]).toEqual(["docker", "kill", NAME]);
  });

  it("spawnExec runs the kill hook once for timeout or abort and removes its abort listener on every exit", async () => {
    let hooks = 0;
    const onTimeout = async () => {
      hooks += 1;
    };
    const env = { PATH: process.env.PATH ?? "" };
    const controller = new AbortController();
    const { signal } = controller;

    const timedOut = await spawnExec(SLEEP, { env, timeoutMs: 100, onTimeout, signal });
    expect(timedOut.timedOut).toBe(true);
    expect(hooks).toBe(1);
    expect(getEventListeners(signal, "abort")).toHaveLength(0);

    const ok = await spawnExec([process.execPath, "-e", "0"], { env, timeoutMs: 20_000, onTimeout, signal });
    expect(ok).toMatchObject({ exitCode: 0, timedOut: false });
    await expect(spawnExec(["/nonexistent/fake-docker"], { env, timeoutMs: 20_000, onTimeout, signal })).rejects.toThrow();
    expect(getEventListeners(signal, "abort")).toHaveLength(0);

    // The timer fires while the abort's kill hook is still running: no second kill, and it is not a timeout.
    let release: (() => void) | undefined;
    const slowHook = () =>
      new Promise<void>((resolve) => {
        hooks += 1;
        release = resolve;
      });
    const running = spawnExec(SLEEP, { env, timeoutMs: 200, onTimeout: slowHook, signal });
    controller.abort();
    await new Promise((r) => setTimeout(r, 400));
    release!();
    expect((await running).timedOut).toBe(false);
    expect(hooks).toBe(2);
    expect(getEventListeners(signal, "abort")).toHaveLength(0);

    // Already aborted: the process is never spawned, so the hook has nothing to kill.
    expect(await spawnExec(SLEEP, { env, timeoutMs: 20_000, onTimeout, signal })).toEqual({
      exitCode: null,
      timedOut: false,
      output: "",
    });
    expect(hooks).toBe(2);
  }, 30_000);
});
