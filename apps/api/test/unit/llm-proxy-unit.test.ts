import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config";
import { isSdkAgentOrgAllowed } from "../../src/llm-proxy/sdk-agent-eligibility";
import { SseUsageTracker } from "../../src/llm-proxy/sse-usage";

/** SDK-1: config validation, org eligibility and SSE usage parsing for the LLM proxy. Fake values only. */
const validEnv = {
  DATABASE_URL: "postgres://app@localhost:5432/aidevteam_dev",
  PUBLIC_BASE_URL: "https://cc.example.com",
  GITHUB_OAUTH_CLIENT_ID: "Iv1.testclientid",
  GITHUB_OAUTH_CLIENT_SECRET: "fake-client-secret-for-tests-only",
};
const enabledEnv = {
  ...validEnv,
  SDK_AGENT_ENABLED: "true",
  WORKER_API_ENABLED: "true",
  CLAUDE_MANAGER_ENABLED: "true",
  ANTHROPIC_API_KEY: "sk-ant-test-fake-0000",
  CLAUDE_MANAGER_MONTHLY_BUDGET_USD: "10",
  SDK_AGENT_MODEL_ALLOWLIST: "claude-opus-5-5, claude-sonnet-5-5",
  SDK_AGENT_MAX_TOKENS_CEILING: "32000",
};

describe("SDK_AGENT_* config", () => {
  it("is off by default with an empty allowlist and no ceiling", () => {
    const c = loadConfig(validEnv);
    expect(c.sdkAgent).toEqual({
      enabled: false,
      modelAllowlist: [],
      maxTokensCeiling: null,
      upstreamUrl: "https://api.anthropic.com",
      maxBodyBytes: 8 * 1024 * 1024,
    });
  });

  it("parses an enabled configuration", () => {
    const c = loadConfig({ ...enabledEnv, SDK_AGENT_UPSTREAM_URL: "https://llm.example.com" });
    expect(c.sdkAgent).toMatchObject({
      enabled: true,
      modelAllowlist: ["claude-opus-5-5", "claude-sonnet-5-5"],
      maxTokensCeiling: 32000,
      upstreamUrl: "https://llm.example.com",
    });
  });

  it.each([
    ["SDK_AGENT_MODEL_ALLOWLIST", ""],
    ["SDK_AGENT_MAX_TOKENS_CEILING", ""],
    ["WORKER_API_ENABLED", "false"],
    ["CLAUDE_MANAGER_ENABLED", "false"],
  ])("fails closed when enabled without %s", (name, value) => {
    expect(() => loadConfig({ ...enabledEnv, [name]: value })).toThrow(new RegExp(name));
  });

  it.each([
    ["SDK_AGENT_MAX_TOKENS_CEILING", "0"],
    ["SDK_AGENT_MAX_TOKENS_CEILING", "128001"],
    ["SDK_AGENT_MODEL_ALLOWLIST", "Claude Opus"],
    ["SDK_AGENT_UPSTREAM_URL", "http://api.example.com"],
    ["SDK_AGENT_UPSTREAM_URL", "https://api.example.com/v1"],
    ["SDK_AGENT_MAX_BODY_BYTES", "10"],
  ])("rejects %s=%s", (name, value) => {
    expect(() => loadConfig({ ...enabledEnv, [name]: value })).toThrow(new RegExp(name));
  });
});

describe("isSdkAgentOrgAllowed (ADR-013 §2.1/§2.8)", () => {
  it("needs the flag, a run cap and the default org", () => {
    expect(isSdkAgentOrgAllowed({ enabled: true, runBudgetUsdMicros: 1, isDefaultOrg: true })).toBe(true);
    expect(isSdkAgentOrgAllowed({ enabled: false, runBudgetUsdMicros: 1, isDefaultOrg: true })).toBe(false);
    expect(isSdkAgentOrgAllowed({ enabled: true, runBudgetUsdMicros: null, isDefaultOrg: true })).toBe(false);
    expect(isSdkAgentOrgAllowed({ enabled: true, runBudgetUsdMicros: 1, isDefaultOrg: false })).toBe(false);
  });
});

describe("SseUsageTracker", () => {
  const enc = new TextEncoder();
  const feed = (text: string, sizes: number[]) => {
    const t = new SseUsageTracker();
    let i = 0;
    let k = 0;
    while (i < text.length) {
      const n = sizes[k++ % sizes.length]!;
      t.push(enc.encode(text.slice(i, i + n)));
      i += n;
    }
    return t.finish();
  };
  const stream = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude-opus-5-5","usage":{"input_tokens":25,"output_tokens":1}}}\n\n',
    'event: ping\ndata: {"type": "ping"}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Xin chào"}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":30,"cache_read_input_tokens":5,"output_tokens":15}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");

  it.each([[[1]], [[3, 7]], [[stream.length]], [[64]]])("reads cumulative usage whatever the chunking (%j)", (sizes) => {
    expect(feed(stream, sizes)).toEqual({
      model: "claude-opus-5-5",
      messageId: "msg_1",
      usage: { inputTokens: 30, outputTokens: 15, cacheReadTokens: 5, cacheWriteTokens: null },
      completed: true,
      errored: false,
    });
  });

  it("handles CRLF lines and flags error events and missing message_stop", () => {
    const crlf = stream.replace(/\n/g, "\r\n");
    expect(feed(crlf, [5]).usage?.outputTokens).toBe(15);
    const withError = stream.split("event: message_stop")[0] + 'event: error\ndata: {"type":"error","error":{"type":"overloaded_error"}}\n\n';
    const r = feed(withError, [9]);
    expect(r.errored).toBe(true);
    expect(r.completed).toBe(false);
  });

  it("skips oversized lines without losing later usage", () => {
    const big = `data: {"type":"content_block_delta","delta":{"text":"${"x".repeat(200_000)}"}}\n\n`;
    const text = stream.replace("event: message_delta", `${big}event: message_delta`);
    expect(feed(text, [4096]).usage?.outputTokens).toBe(15);
  });
});
