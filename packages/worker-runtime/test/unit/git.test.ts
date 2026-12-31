import { getEventListeners } from "node:events";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildSafeGitEnv, execAllowlisted, safeGit } from "../../src/git";

describe("git execution & env allowlist (AC-3)", () => {
  it("buildSafeGitEnv strictly filters environment variables", () => {
    // Fake values are built at runtime so secret scanners do not flag the test source.
    const fake = (prefix: string) => `${prefix}${"x".repeat(8)}-fake-${Date.now()}`;
    const mockEnv: NodeJS.ProcessEnv = {
      PATH: "/usr/bin:/bin",
      SYSTEMROOT: "C:\\Windows",
      TEMP: "/tmp",
      TMP: "/tmp",
      FAKE_SECRET_FOR_TEST: fake("secret-"),
      GITHUB_TOKEN: fake(["gh", "p_"].join("")),
      DATABASE_URL: fake("postgres-url-"),
      ANTHROPIC_API_KEY: fake(["sk", "-ant-"].join("")),
    };

    const homeDir = path.join(os.tmpdir(), "test-home");
    const safeEnv = buildSafeGitEnv(homeDir, mockEnv);

    expect(safeEnv.FAKE_SECRET_FOR_TEST).toBeUndefined();
    expect(safeEnv.GITHUB_TOKEN).toBeUndefined();
    expect(safeEnv.DATABASE_URL).toBeUndefined();
    expect(safeEnv.ANTHROPIC_API_KEY).toBeUndefined();

    expect(safeEnv.GIT_TERMINAL_PROMPT).toBe("0");
    expect(safeEnv.GIT_CONFIG_NOSYSTEM).toBe("1");
    expect(safeEnv.HOME).toBe(homeDir);
    expect(safeEnv.PATH).toBe("/usr/bin:/bin");
    expect(safeEnv.SYSTEMROOT).toBe("C:\\Windows");
    expect(safeEnv.TEMP).toBe("/tmp");
    expect(safeEnv.TMP).toBe("/tmp");
  });

  it("FAKE_SECRET_FOR_TEST does not reach child process env", async () => {
    const secretName = "FAKE_SECRET_FOR_TEST";
    const secretValue = `secret-${Date.now()}`;
    process.env[secretName] = secretValue;

    try {
      // Execute node as child process to inspect its received process.env keys
      const script = "console.log(JSON.stringify(Object.keys(process.env)))";
      const result = await execAllowlisted(process.execPath, ["-e", script]);

      const childEnvKeys: string[] = JSON.parse(result.stdout.trim());
      expect(childEnvKeys).not.toContain(secretName);
      expect(childEnvKeys).not.toContain("FAKE_SECRET_FOR_TEST");

      // Verify required allowlist items were received
      expect(childEnvKeys).toContain("GIT_TERMINAL_PROMPT");
      expect(childEnvKeys).toContain("GIT_CONFIG_NOSYSTEM");
      expect(childEnvKeys).toContain("HOME");
    } finally {
      delete process.env[secretName];
    }
  });

  it("runs git command successfully without shell", async () => {
    const res = await safeGit(["--version"]);
    expect(res.stdout).toMatch(/^git version/i);
    expect(res.stderr).toBe("");
  });

  it("enforces maxBuffer limit", async () => {
    // Generate output that exceeds 100 bytes using node
    await expect(
      execAllowlisted(process.execPath, ["-e", "console.log('x'.repeat(200))"], {
        maxBuffer: 100,
      }),
    ).rejects.toThrow(/maxBuffer/i);
  });

  it("enforces timeout limit", async () => {
    // Run a script that sleeps 500ms with a 100ms timeout
    const sleepScript = "setTimeout(() => {}, 1000)";
    await expect(
      execAllowlisted(process.execPath, ["-e", sleepScript], {
        timeout: 100,
      }),
    ).rejects.toThrow();
  });

  it("RUN-CANCEL-1: an abort signal stops the process, never starts one when already aborted, and leaves no listener", async () => {
    const controller = new AbortController();
    const { signal } = controller;
    await execAllowlisted(process.execPath, ["-e", "0"], { signal });
    expect(getEventListeners(signal, "abort")).toHaveLength(0);

    const startedAt = Date.now();
    const running = execAllowlisted(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { signal });
    setTimeout(() => controller.abort(), 100);
    await expect(running).rejects.toThrow();
    expect(Date.now() - startedAt).toBeLessThan(10_000);
    expect(getEventListeners(signal, "abort")).toHaveLength(0);

    await expect(safeGit(["--version"], { signal })).rejects.toThrow(/abort/i);
  }, 20_000);
});
