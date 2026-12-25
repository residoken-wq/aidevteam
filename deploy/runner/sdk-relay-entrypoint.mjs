#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { fileURLToPath } from "node:url";

/**
 * SDK-2d: in-container loopback HTTP -> Unix domain socket relay for `sdk_agent` (`--network none`).
 * Listens on 127.0.0.1:<port>, accepts only POST (/v1/messages or /llm-proxy/v1/messages with empty
 * query or ?beta=true), forwards over /run/sdk-relay/p.sock to the host worker forwarder, and spawns
 * the pinned `claude` binary with stdio inherited.
 */

export const DEFAULT_RELAY_SOCKET_PATH = "/run/sdk-relay/p.sock";
export const DEFAULT_RELAY_PORT = 18080;
export const ALLOWED_CLAUDE_EXECUTABLES = new Set(["/usr/local/bin/claude"]);
const FORWARDED_HEADERS = [
  "content-type",
  "x-api-key",
  "anthropic-version",
  "anthropic-beta",
  "accept",
  "content-length",
  "transfer-encoding",
];

export function parseRelayPort(baseUrl) {
  if (!baseUrl) return DEFAULT_RELAY_PORT;
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error("invalid ANTHROPIC_BASE_URL");
  }
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1") {
    throw new Error("ANTHROPIC_BASE_URL must target http://127.0.0.1:<port>");
  }
  const port = Number(parsed.port || DEFAULT_RELAY_PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error("ANTHROPIC_BASE_URL port must be in 1024..65535");
  }
  return port;
}

export function mapRelayTarget(method, rawUrl) {
  if (method !== "POST") {
    return { ok: false, status: 404, errorType: "not_found_error", message: "not_found" };
  }
  if (
    typeof rawUrl !== "string" ||
    !rawUrl.startsWith("/") ||
    rawUrl.startsWith("//") ||
    // eslint-disable-next-line no-control-regex -- reject control characters in request target
    /[\x00-\x1f\x7f]/.test(rawUrl)
  ) {
    return { ok: false, status: 404, errorType: "not_found_error", message: "not_found" };
  }

  const qIdx = rawUrl.indexOf("?");
  const pathname = qIdx < 0 ? rawUrl : rawUrl.slice(0, qIdx);
  const query = qIdx < 0 ? null : rawUrl.slice(qIdx + 1);

  if (pathname.split("/").includes("..") || (pathname !== "/v1/messages" && pathname !== "/llm-proxy/v1/messages")) {
    return { ok: false, status: 404, errorType: "not_found_error", message: "not_found" };
  }
  if (query !== null && query !== "beta=true") {
    return { ok: false, status: 400, errorType: "invalid_request_error", message: "unsupported_query" };
  }

  return {
    ok: true,
    udsPath: `/llm-proxy/v1/messages${query === "beta=true" ? "?beta=true" : ""}`,
  };
}

function writeJsonError(res, status, errorType, message) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify({ type: "error", error: { type: errorType, message } }));
}

export function createContainerRelayServer(socketPath = DEFAULT_RELAY_SOCKET_PATH) {
  return http.createServer((req, res) => {
    const mapped = mapRelayTarget(req.method, req.url);
    if (!mapped.ok) {
      req.resume();
      writeJsonError(res, mapped.status, mapped.errorType, mapped.message);
      return;
    }

    const headers = {};
    for (const h of FORWARDED_HEADERS) {
      const val = req.headers[h];
      if (typeof val === "string" && val.length > 0) {
        headers[h] = val;
      }
    }

    const upstreamReq = http.request(
      {
        socketPath,
        method: "POST",
        path: mapped.udsPath,
        headers,
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );

    upstreamReq.on("error", () => {
      writeJsonError(res, 502, "api_error", "relay_upstream_unavailable");
    });

    req.on("error", () => {
      upstreamReq.destroy();
    });

    req.pipe(upstreamReq);
  });
}

async function main() {
  const targetExec = process.argv[2];
  const cliArgs = process.argv.slice(3);
  if (!targetExec || !ALLOWED_CLAUDE_EXECUTABLES.has(targetExec)) {
    console.error("sdk-relay: unexpected executable");
    process.exit(2);
  }

  const port = parseRelayPort(process.env.ANTHROPIC_BASE_URL);
  const server = createContainerRelayServer(DEFAULT_RELAY_SOCKET_PATH);

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });

  const child = spawn(targetExec, cliArgs, {
    env: process.env,
    shell: false,
    stdio: "inherit",
  });

  const forwardSignal = (sig) => {
    try {
      child.kill(sig);
    } catch {
      // ignore if already exited
    }
  };
  process.on("SIGTERM", () => forwardSignal("SIGTERM"));
  process.on("SIGINT", () => forwardSignal("SIGINT"));
  process.on("SIGHUP", () => forwardSignal("SIGHUP"));

  child.on("error", () => {
    server.close(() => process.exit(1));
  });
  child.on("exit", (code, signal) => {
    server.close(() => {
      if (signal) {
        process.kill(process.pid, signal);
        return;
      }
      process.exit(code ?? 1);
    });
    if (typeof server.closeAllConnections === "function") {
      server.closeAllConnections();
    }
  });
}

const isEntrypoint = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isEntrypoint) {
  main().catch((err) => {
    console.error("sdk-relay failed:", err instanceof Error ? err.message : "unknown error");
    process.exit(1);
  });
}
