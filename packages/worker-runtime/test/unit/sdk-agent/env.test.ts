import { describe, expect, it } from "vitest";
import {
  assertAgentEnv,
  buildAgentEnv,
  SDK_AGENT_ENV_ALLOWLIST,
  SdkAgentEnvError,
} from "../../../src/sdk-agent";

function fakeRunToken(): string {
  return "r".repeat(43);
}

function fakeSecret(prefix: string): string {
  return prefix + "x".repeat(24);
}

describe("sdk-agent env (ADR-013 §2.3)", () => {
  it("keeps only the frozen §2.3 allowlist and strips worker tokens, PG*, and GitHub tokens", () => {
    expect(Object.isFrozen(SDK_AGENT_ENV_ALLOWLIST)).toBe(true);
    expect(SDK_AGENT_ENV_ALLOWLIST).toEqual([
      "PATH",
      "HOME",
      "CLAUDE_CONFIG_DIR",
      "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
      "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
      "ANTHROPIC_BASE_URL",
      "ANTHROPIC_API_KEY",
    ]);

    const out = buildAgentEnv({
      sourceEnv: {
        PATH: "/usr/local/bin:/usr/bin",
        PGHOST: "127.0.0.1",
        PGPASSWORD: "fake-pg-password",
        DATABASE_URL: "postgres://user:pass@127.0.0.1:5432/db",
        WORKER_API_TOKEN: "wkr_fake_token_0001",
        WORKER_API_TOKEN_FILE: "/etc/aidevteam-runner/worker-token",
        GITHUB_TOKEN: fakeSecret(["gh", "p_"].join("")),
        ANTHROPIC_AUTH_TOKEN: fakeSecret(["sk", "-ant-"].join("")),
        AWS_SECRET_ACCESS_KEY: "fake-aws-secret",
      },
      homeDir: "/tmp/sdk-run-home",
      configDir: "/tmp/sdk-run-cfg",
      anthropicBaseUrl: "https://cc.example.com/llm-proxy",
      runToken: fakeRunToken(),
    });

    expect(out).toEqual({
      PATH: "/usr/local/bin:/usr/bin",
      HOME: "/tmp/sdk-run-home",
      CLAUDE_CONFIG_DIR: "/tmp/sdk-run-cfg",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      ANTHROPIC_BASE_URL: "https://cc.example.com/llm-proxy",
      ANTHROPIC_API_KEY: fakeRunToken(),
    });
    expect(Object.keys(out)).not.toContain("PGHOST");
    expect(Object.keys(out)).not.toContain("DATABASE_URL");
    expect(Object.keys(out)).not.toContain("WORKER_API_TOKEN");
    expect(Object.keys(out)).not.toContain("GITHUB_TOKEN");
  });

  it("refuses to start if CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 is missing or disabled", () => {
    expect(() =>
      buildAgentEnv({
        path: "/usr/bin",
        homeDir: "/tmp/home",
        configDir: "/tmp/cfg",
        anthropicBaseUrl: "http://127.0.0.1:3001/llm-proxy",
        runToken: fakeRunToken(),
        disableNonessentialTraffic: undefined,
      }),
    ).toThrowError(SdkAgentEnvError);

    expect(() =>
      buildAgentEnv({
        path: "/usr/bin",
        homeDir: "/tmp/home",
        configDir: "/tmp/cfg",
        anthropicBaseUrl: "http://127.0.0.1:3001/llm-proxy",
        runToken: fakeRunToken(),
        disableNonessentialTraffic: "0",
      }),
    ).toThrow(/CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1/);

    expect(() =>
      assertAgentEnv({
        PATH: "/usr/bin",
        HOME: "/tmp/home",
        CLAUDE_CONFIG_DIR: "/tmp/cfg",
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
        ANTHROPIC_BASE_URL: "http://127.0.0.1:3001/llm-proxy",
        ANTHROPIC_API_KEY: fakeRunToken(),
      }),
    ).toThrow(/CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1/);
  });

  it("rejects non-allowlisted keys, NUL bytes, and unsafe proxy URLs", () => {
    const valid = buildAgentEnv({
      path: "/usr/bin",
      homeDir: "/tmp/home",
      configDir: "/tmp/cfg",
      anthropicBaseUrl: "https://cc.example.com/llm-proxy",
      runToken: fakeRunToken(),
    });

    expect(() => assertAgentEnv({ ...valid, EXTRA_KEY: "1" })).toThrow(/not in the sdk_agent allowlist/);
    expect(() => assertAgentEnv({ ...valid, PATH: "/usr/bin\0/evil" })).toThrow(/invalid value/);
    expect(() =>
      buildAgentEnv({
        path: "/usr/bin",
        homeDir: "/tmp/home",
        configDir: "/tmp/cfg",
        anthropicBaseUrl: "http://cc.example.com/llm-proxy",
        runToken: fakeRunToken(),
      }),
    ).toThrow(/https/);
  });
});
