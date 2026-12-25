import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { RUN_ID_RE, TestSandboxConfigError, validateWorkspacePath } from "../test-sandbox";

/**
 * SDK-2d: host-side HTTP-over-UDS forwarder for `sdk_agent` containers running with `--network none`.
 * Each run gets a dedicated Unix domain socket inside an owner-only (`0700`) base directory; the forwarder
 * only accepts `POST /llm-proxy/v1/messages` (empty query or `beta=true`) and forwards strictly to the
 * configured Control Center LLM proxy URL (`redirect: "error"`). Never logs bodies or run tokens.
 */

export const SDK_AGENT_CONTAINER_RELAY_DIR = "/run/sdk-relay";
export const SDK_AGENT_CONTAINER_RELAY_SOCKET = "/run/sdk-relay/p.sock";
export const SDK_AGENT_CONTAINER_RELAY_ENTRYPOINT = "/usr/local/bin/sdk-relay";
export const SDK_AGENT_DEFAULT_RELAY_PORT = 18080;
export const SDK_AGENT_ALLOWED_PROXY_PATH = "/llm-proxy/v1/messages";
export const MAX_SUN_PATH_BYTES = 107;
export const MAX_RELAY_BODY_BYTES = 16 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 15 * 60_000;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const FORWARDED_REQ_HEADERS = ["content-type", "x-api-key", "anthropic-version", "anthropic-beta", "accept"] as const;
const FORWARDED_RES_HEADERS = ["content-type", "request-id", "retry-after", "cache-control"] as const;

export function validateUpstreamProxyBaseUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new TestSandboxConfigError("upstream proxyBaseUrl must be a valid URL");
  }
  const loopbackHttp = parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== "https:" && !loopbackHttp) {
    throw new TestSandboxConfigError("upstream proxyBaseUrl must use https (http only for loopback)");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new TestSandboxConfigError("upstream proxyBaseUrl must not contain credentials, query, or fragment");
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  if (cleanPath !== "/llm-proxy" && !cleanPath.endsWith("/llm-proxy")) {
    throw new TestSandboxConfigError("upstream proxyBaseUrl path must end with /llm-proxy");
  }
  return parsed;
}

export type ResolvedProxyTarget =
  | { ok: true; upstreamUrl: string }
  | { ok: false; status: number; errorType: "not_found_error" | "invalid_request_error"; message: string };

/**
 * Strictly validates the incoming request target against the LLM proxy allowlist (`POST /llm-proxy/v1/messages`,
 * empty query or `beta=true`) and resolves the exact configured Control Center upstream URL.
 */
export function resolveUpstreamProxyRequestUrl(
  proxyBaseUrl: string,
  method: string | undefined,
  requestTarget: string | undefined,
): ResolvedProxyTarget {
  const base = validateUpstreamProxyBaseUrl(proxyBaseUrl);
  if (method !== "POST") {
    return { ok: false, status: 404, errorType: "not_found_error", message: "not_found" };
  }
  if (
    typeof requestTarget !== "string" ||
    !requestTarget.startsWith("/") ||
    requestTarget.startsWith("//") ||
    // eslint-disable-next-line no-control-regex -- reject control chars in request target
    /[\x00-\x1f\x7f]/.test(requestTarget)
  ) {
    return { ok: false, status: 404, errorType: "not_found_error", message: "not_found" };
  }

  const qIdx = requestTarget.indexOf("?");
  const pathname = qIdx < 0 ? requestTarget : requestTarget.slice(0, qIdx);
  const query = qIdx < 0 ? null : requestTarget.slice(qIdx + 1);

  if (pathname.split("/").includes("..") || pathname !== SDK_AGENT_ALLOWED_PROXY_PATH) {
    return { ok: false, status: 404, errorType: "not_found_error", message: "not_found" };
  }
  if (query !== null && query !== "beta=true") {
    return { ok: false, status: 400, errorType: "invalid_request_error", message: "unsupported_query" };
  }

  const baseNormalized = `${base.origin}${base.pathname.replace(/\/+$/, "")}`;
  const upstreamUrl = `${baseNormalized}/v1/messages${query === "beta=true" ? "?beta=true" : ""}`;
  return { ok: true, upstreamUrl };
}

function writeJsonError(
  res: http.ServerResponse,
  status: number,
  errorType: "not_found_error" | "invalid_request_error" | "api_error",
  message: string,
): void {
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

function readRequestBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer | "too_large" | null> {
  return new Promise((resolve) => {
    const declared = req.headers["content-length"];
    if (typeof declared === "string" && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
      req.resume();
      resolve("too_large");
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    req.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > maxBytes) {
        settled = true;
        chunks.length = 0;
        req.resume();
        resolve("too_large");
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on("error", () => {
      if (settled) return;
      settled = true;
      resolve(null);
    });
  });
}

export interface SdkAgentRelayForwarder {
  hostSocketDir: string;
  hostSocketPath: string;
  listenTarget: string;
  containerSocketDir: string;
  containerSocketPath: string;
  close: () => Promise<void>;
}

export interface StartSdkAgentRelayForwarderOptions {
  runId: string;
  socketDir: string;
  proxyBaseUrl: string;
  fetchImpl?: typeof fetch;
  maxBodyBytes?: number;
}

/**
 * Starts a per-run HTTP forwarder listening on a dedicated host UDS (`p.sock` inside `<socketDir>/<run16>/`),
 * relaying allowlisted requests exclusively to `proxyBaseUrl`. Always call `close()` in `finally`.
 */
export async function startSdkAgentRelayForwarder(
  options: StartSdkAgentRelayForwarderOptions,
): Promise<SdkAgentRelayForwarder> {
  if (!RUN_ID_RE.test(options.runId)) {
    throw new TestSandboxConfigError("run id is invalid");
  }
  validateWorkspacePath(options.socketDir);
  validateUpstreamProxyBaseUrl(options.proxyBaseUrl);

  const cleanSocketDir = options.socketDir.replace(/\/+$/, "");
  const runSubdir = `${options.runId.replace(/-/g, "").slice(-12)}${crypto.randomBytes(2).toString("hex")}`;
  const hostSocketDir = path.posix.join(cleanSocketDir, runSubdir);
  const hostSocketPath = path.posix.join(hostSocketDir, "p.sock");
  if (Buffer.byteLength(hostSocketPath, "utf8") > MAX_SUN_PATH_BYTES) {
    throw new TestSandboxConfigError(
      `sdk agent relay socket path exceeds Linux sun_path limit (${MAX_SUN_PATH_BYTES} bytes)`,
    );
  }

  const isWin = process.platform === "win32";
  const listenTarget = isWin ? `\\\\.\\pipe\\aidevteam-sdk-${runSubdir}` : hostSocketPath;

  if (!isWin) {
    fs.mkdirSync(cleanSocketDir, { recursive: true, mode: 0o700 });
    const baseStat = fs.lstatSync(cleanSocketDir);
    if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) {
      throw new TestSandboxConfigError("sdk agent relay socketDir must be a real directory");
    }
    fs.chmodSync(cleanSocketDir, 0o700);
    fs.rmSync(hostSocketDir, { recursive: true, force: true });
    // Directory is 0755 inside a 0700 parent so only the org user on host can reach it while UID 10001 in gVisor can traverse /run/sdk-relay.
    fs.mkdirSync(hostSocketDir, { mode: 0o755 });
  }

  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_RELAY_BODY_BYTES;

  const server = http.createServer((req, res) => {
    void (async () => {
      const target = resolveUpstreamProxyRequestUrl(options.proxyBaseUrl, req.method, req.url);
      if (!target.ok) {
        req.resume();
        writeJsonError(res, target.status, target.errorType, target.message);
        return;
      }

      const body = await readRequestBody(req, maxBodyBytes);
      if (body === "too_large") {
        writeJsonError(res, 413, "invalid_request_error", "payload_too_large");
        return;
      }
      if (body === null) {
        writeJsonError(res, 400, "invalid_request_error", "invalid_request_body");
        return;
      }

      const headers: Record<string, string> = {};
      for (const h of FORWARDED_REQ_HEADERS) {
        const val = req.headers[h];
        if (typeof val === "string" && val.length > 0) {
          headers[h] = val;
        }
      }

      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), UPSTREAM_TIMEOUT_MS);
      res.on("close", () => {
        if (!res.writableFinished) abort.abort();
      });

      let upstream: globalThis.Response;
      try {
        upstream = await doFetch(target.upstreamUrl, {
          method: "POST",
          headers,
          body: new Uint8Array(body),
          signal: abort.signal,
          redirect: "error",
        });
      } catch {
        clearTimeout(timer);
        writeJsonError(res, 502, "api_error", "upstream_unavailable");
        return;
      }

      try {
        const resHeaders: Record<string, string> = {};
        for (const h of FORWARDED_RES_HEADERS) {
          const val = upstream.headers.get(h);
          if (val !== null) resHeaders[h] = val;
        }
        res.writeHead(upstream.status, resHeaders);
        if (!upstream.body) {
          res.end();
          return;
        }
        for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
          if (res.destroyed) break;
          if (!res.write(chunk)) {
            await new Promise<void>((resolve) => {
              res.once("drain", resolve);
              res.once("close", resolve);
            });
          }
        }
        if (!res.destroyed) res.end();
      } catch {
        if (!res.destroyed) res.destroy();
      } finally {
        clearTimeout(timer);
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(listenTarget);
  });

  if (!isWin) {
    try {
      // Allow container UID 10001 inside gVisor Sentry to connect (host access remains gated by 0700 socketDir).
      fs.chmodSync(hostSocketPath, 0o666);
    } catch (err) {
      server.close();
      fs.rmSync(hostSocketDir, { recursive: true, force: true });
      throw err;
    }
  }

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === "function") {
        server.closeAllConnections();
      }
    }).catch(() => undefined);
    if (!isWin) {
      fs.rmSync(hostSocketDir, { recursive: true, force: true });
    }
  };

  return {
    hostSocketDir,
    hostSocketPath,
    listenTarget,
    containerSocketDir: SDK_AGENT_CONTAINER_RELAY_DIR,
    containerSocketPath: SDK_AGENT_CONTAINER_RELAY_SOCKET,
    close,
  };
}
