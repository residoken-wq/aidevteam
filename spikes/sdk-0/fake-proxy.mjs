import http from "node:http";

const AUTH_HEADER_NAMES = new Set([
  "x-api-key",
  "authorization",
  "proxy-authorization",
  "anthropic-api-key",
]);

/**
 * Redact an authentication header value to at most its first 8 characters.
 * @param {string | string[] | undefined} rawValue
 * @returns {string | undefined}
 */
export function redactAuthHeader(rawValue) {
  if (rawValue === undefined) return undefined;
  const str = Array.isArray(rawValue) ? rawValue[0] : String(rawValue);
  if (str.length <= 8) return str;
  return `${str.slice(0, 8)}...`;
}

/**
 * Default scripted conversation turns for the SDK-0 spike:
 * Turn 0 -> Read README.md
 * Turn 1 -> Bash `echo hi`
 * Turn 2 -> Final text response (end_turn)
 */
export function createDefaultTurns() {
  return [
    {
      stop_reason: "tool_use",
      content: [
        {
          type: "text",
          text: "I will read README.md first.",
        },
        {
          type: "tool_use",
          id: "toolu_spike_read_01",
          name: "Read",
          input: { file_path: "README.md" },
        },
      ],
      usage: { input_tokens: 150, output_tokens: 40 },
    },
    {
      stop_reason: "tool_use",
      content: [
        {
          type: "text",
          text: "Now I will run echo hi.",
        },
        {
          type: "tool_use",
          id: "toolu_spike_bash_01",
          name: "Bash",
          input: { command: "echo hi" },
        },
      ],
      usage: { input_tokens: 220, output_tokens: 35 },
    },
    {
      stop_reason: "end_turn",
      content: [
        {
          type: "text",
          text: "Spike scenario completed.",
        },
      ],
      usage: { input_tokens: 260, output_tokens: 20 },
    },
  ];
}

function writeSseEvent(res, eventName, data) {
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
}

function sendMessagesResponse(req, res, requestBody, turnSpec, callIndex) {
  const model = typeof requestBody.model === "string" ? requestBody.model : "claude-sonnet-4-5-20250929";
  const messageId = `msg_spike_${String(callIndex + 1).padStart(3, "0")}`;
  const usage = turnSpec.usage ?? { input_tokens: 120, output_tokens: 30 };
  const stopReason = turnSpec.stop_reason ?? "end_turn";
  const content = Array.isArray(turnSpec.content) ? turnSpec.content : [];

  if (requestBody.stream === true) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "x-spike-proxy": "1",
    });

    writeSseEvent(res, "message_start", {
      type: "message_start",
      message: {
        id: messageId,
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: usage.input_tokens ?? 120,
          output_tokens: 0,
        },
      },
    });

    content.forEach((block, index) => {
      if (block.type === "text") {
        writeSseEvent(res, "content_block_start", {
          type: "content_block_start",
          index,
          content_block: { type: "text", text: "" },
        });
        writeSseEvent(res, "content_block_delta", {
          type: "content_block_delta",
          index,
          delta: { type: "text_delta", text: block.text ?? "" },
        });
        writeSseEvent(res, "content_block_stop", {
          type: "content_block_stop",
          index,
        });
      } else if (block.type === "tool_use") {
        writeSseEvent(res, "content_block_start", {
          type: "content_block_start",
          index,
          content_block: {
            type: "tool_use",
            id: block.id,
            name: block.name,
            input: {},
          },
        });
        writeSseEvent(res, "content_block_delta", {
          type: "content_block_delta",
          index,
          delta: {
            type: "input_json_delta",
            partial_json: JSON.stringify(block.input ?? {}),
          },
        });
        writeSseEvent(res, "content_block_stop", {
          type: "content_block_stop",
          index,
        });
      }
    });

    writeSseEvent(res, "message_delta", {
      type: "message_delta",
      delta: {
        stop_reason: stopReason,
        stop_sequence: null,
      },
      usage: {
        output_tokens: usage.output_tokens ?? 30,
      },
    });

    writeSseEvent(res, "message_stop", { type: "message_stop" });
    res.end();
    return;
  }

  res.writeHead(200, {
    "Content-Type": "application/json",
    "x-spike-proxy": "1",
  });
  res.end(
    JSON.stringify({
      id: messageId,
      type: "message",
      role: "assistant",
      model,
      content,
      stop_reason: stopReason,
      stop_sequence: null,
      usage: {
        input_tokens: usage.input_tokens ?? 120,
        output_tokens: usage.output_tokens ?? 30,
      },
    }),
  );
}

/**
 * Create an in-process fake Anthropic Messages API + forward CONNECT proxy bound only to 127.0.0.1.
 * Never logs full auth header values or full prompt bodies.
 */
export function createFakeProxy(options = {}) {
  let turns = options.turns ?? createDefaultTurns();
  let markers = options.markers ?? [];
  let messagesCallCount = 0;

  const requests = [];
  const connectAttempts = [];

  const server = http.createServer((req, res) => {
    const rawUrl = req.url ?? "/";

    // If invoked as a plain HTTP forward proxy (absolute URI), record and block external egress.
    if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) {
      const headerNames = Object.keys(req.headers);
      const authHeaders = {};
      for (const name of headerNames) {
        if (AUTH_HEADER_NAMES.has(name.toLowerCase())) {
          authHeaders[name.toLowerCase()] = redactAuthHeader(req.headers[name]);
        }
      }
      connectAttempts.push({
        timestamp: new Date().toISOString(),
        method: req.method ?? "GET",
        target: rawUrl,
        blocked: true,
      });
      requests.push({
        seq: requests.length + 1,
        timestamp: new Date().toISOString(),
        method: req.method ?? "GET",
        path: rawUrl,
        pathname: rawUrl,
        headerNames,
        authHeaders,
        bodySize: 0,
        model: null,
        maxTokens: null,
        stream: null,
        toolNames: [],
        markerMatches: { inSystem: [], inMessages: [] },
        statusCode: 403,
      });
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "External HTTP proxy blocked by spike" }));
      return;
    }

    const parsedUrl = new URL(rawUrl, "http://127.0.0.1");
    const chunks = [];
    let bodyBytes = 0;

    req.on("data", (chunk) => {
      bodyBytes += chunk.length;
      chunks.push(chunk);
    });

    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const headerNames = Object.keys(req.headers);
      const authHeaders = {};
      for (const name of headerNames) {
        if (AUTH_HEADER_NAMES.has(name.toLowerCase())) {
          authHeaders[name.toLowerCase()] = redactAuthHeader(req.headers[name]);
        }
      }

      let parsedBody = null;
      if (rawBody.length > 0) {
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          parsedBody = null;
        }
      }

      const systemText = parsedBody?.system ? JSON.stringify(parsedBody.system) : "";
      const messagesText = parsedBody?.messages ? JSON.stringify(parsedBody.messages) : "";
      const markerMatches = {
        inSystem: markers.filter((m) => systemText.includes(m)),
        inMessages: markers.filter((m) => messagesText.includes(m)),
      };
      const firstMsgContent = Array.isArray(parsedBody?.messages) && parsedBody.messages.length > 0
        ? JSON.stringify(parsedBody.messages[0]?.content ?? "").slice(0, 120)
        : "";

      const toolNames = Array.isArray(parsedBody?.tools)
        ? parsedBody.tools.map((t) => (typeof t?.name === "string" ? t.name : String(t?.type ?? "unknown")))
        : [];

      const isMessagesEndpoint = req.method === "POST" && parsedUrl.pathname === "/v1/messages";
      const statusCode = isMessagesEndpoint && parsedBody ? 200 : 404;

      const record = {
        seq: requests.length + 1,
        timestamp: new Date().toISOString(),
        method: req.method ?? "GET",
        path: rawUrl,
        pathname: parsedUrl.pathname,
        headerNames,
        authHeaders,
        bodySize: bodyBytes,
        model: typeof parsedBody?.model === "string" ? parsedBody.model : null,
        maxTokens: typeof parsedBody?.max_tokens === "number" ? parsedBody.max_tokens : null,
        stream: typeof parsedBody?.stream === "boolean" ? parsedBody.stream : null,
        systemLength: systemText.length,
        firstMessagePreview: firstMsgContent,
        toolNames,
        markerMatches,
        statusCode,
      };
      requests.push(record);

      if (typeof options.onRequest === "function") {
        options.onRequest(record, parsedBody);
      }

      if (statusCode === 404) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            type: "error",
            error: {
              type: "not_found_error",
              message: `Unknown path: ${req.method} ${parsedUrl.pathname}`,
            },
          }),
        );
        return;
      }

      const callIndex = messagesCallCount;
      messagesCallCount += 1;

      const turnSpec =
        typeof turns === "function"
          ? turns({ callIndex, body: parsedBody, record })
          : turns[Math.min(callIndex, turns.length - 1)];

      sendMessagesResponse(req, res, parsedBody, turnSpec, callIndex);
    });
  });

  // Capture HTTP CONNECT tunnel attempts when HTTPS_PROXY / HTTP_PROXY points to this proxy.
  server.on("connect", (req, clientSocket) => {
    const target = req.url ?? "unknown";
    connectAttempts.push({
      timestamp: new Date().toISOString(),
      method: "CONNECT",
      target,
      blocked: true,
    });
    clientSocket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    clientSocket.destroy();
  });

  return {
    server,
    async start(port = 0) {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          server.removeListener("error", reject);
          resolve();
        });
      });
      const addr = server.address();
      return {
        host: "127.0.0.1",
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      };
    },
    async stop() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
    getRequests() {
      return requests;
    },
    getConnectAttempts() {
      return connectAttempts;
    },
    reset(nextConfig = {}) {
      requests.length = 0;
      connectAttempts.length = 0;
      messagesCallCount = 0;
      if (nextConfig.turns !== undefined) turns = nextConfig.turns;
      if (nextConfig.markers !== undefined) markers = nextConfig.markers;
    },
  };
}
