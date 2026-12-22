import assert from "node:assert/strict";
import http from "node:http";
import { afterEach, describe, it } from "node:test";
import { createFakeProxy, redactAuthHeader } from "./fake-proxy.mjs";

const activeProxies = [];

afterEach(async () => {
  while (activeProxies.length > 0) {
    const proxy = activeProxies.pop();
    await proxy.stop();
  }
});

describe("fake-proxy", () => {
  it("returns 404 for unknown paths and records request metadata without full auth keys", async () => {
    const proxy = createFakeProxy();
    activeProxies.push(proxy);
    const { baseUrl } = await proxy.start();

    const fakeKey = ["sk-ant-", "spike-fake-secret-9999"].join("");
    const res = await fetch(`${baseUrl}/v1/unknown-endpoint`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": fakeKey,
      },
      body: JSON.stringify({ hello: "world" }),
    });

    assert.equal(res.status, 404);
    const json = await res.json();
    assert.equal(json.error.type, "not_found_error");

    const logs = proxy.getRequests();
    assert.equal(logs.length, 1);
    assert.equal(logs[0].method, "POST");
    assert.equal(logs[0].pathname, "/v1/unknown-endpoint");
    assert.equal(logs[0].statusCode, 404);
    assert.ok(logs[0].headerNames.includes("x-api-key"));
    assert.equal(logs[0].authHeaders["x-api-key"], "sk-ant-s...");
    assert.equal(JSON.stringify(logs).includes(fakeKey), false);
    assert.equal(redactAuthHeader("short"), "short");
  });

  it("serves non-stream and SSE stream responses for POST /v1/messages", async () => {
    const proxy = createFakeProxy();
    activeProxies.push(proxy);
    const { baseUrl } = await proxy.start();

    // Non-stream turn 0 -> tool_use Read
    const res1 = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": ["sk-ant-", "spike-fake-0001"].join(""),
      },
      body: JSON.stringify({
        model: "claude-sonnet-4-5-20250929",
        max_tokens: 1024,
        stream: false,
        tools: [{ name: "Read" }, { name: "Bash" }],
        messages: [{ role: "user", content: "hi" }],
      }),
    });

    assert.equal(res1.status, 200);
    const msg1 = await res1.json();
    assert.equal(msg1.stop_reason, "tool_use");
    assert.equal(msg1.content[1].name, "Read");

    // SSE stream turn 1 -> tool_use Bash
    const res2 = await fetch(`${baseUrl}/v1/messages?beta=true`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        authorization: `Bearer ${["sk-ant-", "spike-fake-0001"].join("")}`,
      },
      body: JSON.stringify({
        model: "claude-sonnet-4-5-20250929",
        max_tokens: 2048,
        stream: true,
        messages: [{ role: "user", content: "continue" }],
      }),
    });

    assert.equal(res2.status, 200);
    assert.match(res2.headers.get("content-type") ?? "", /text\/event-stream/);
    const sseText = await res2.text();
    assert.match(sseText, /event: message_start/);
    assert.match(sseText, /event: content_block_delta/);
    assert.match(sseText, /"name":"Bash"/);
    assert.match(sseText, /event: message_stop/);

    const logs = proxy.getRequests();
    assert.equal(logs.length, 2);
    assert.equal(logs[0].model, "claude-sonnet-4-5-20250929");
    assert.equal(logs[0].maxTokens, 1024);
    assert.equal(logs[0].stream, false);
    assert.deepEqual(logs[0].toolNames, ["Read", "Bash"]);
    assert.equal(logs[1].stream, true);
    assert.equal(logs[1].authHeaders.authorization, "Bearer s...");
  });

  it("records and blocks CONNECT tunnel attempts", async () => {
    const proxy = createFakeProxy();
    activeProxies.push(proxy);
    const { port } = await proxy.start();

    const statusCode = await new Promise((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1",
        port,
        method: "CONNECT",
        path: "api.anthropic.com:443",
      });
      req.on("connect", (res, socket) => {
        socket.destroy();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.end();
    });

    assert.equal(statusCode, 403);
    const connects = proxy.getConnectAttempts();
    assert.equal(connects.length, 1);
    assert.equal(connects[0].target, "api.anthropic.com:443");
    assert.equal(connects[0].blocked, true);
  });
});
