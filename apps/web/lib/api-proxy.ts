import { NextResponse, type NextRequest } from "next/server";
import { apiInternalUrl } from "./api";
import { securityHeaders } from "./security-headers";

/** Matches Express's default 100 KiB JSON body limit on browser-facing api routes. */
export const MAX_PROXY_BODY_BYTES = 100 * 1024;
export const UPSTREAM_TIMEOUT_MS = 30_000;

export interface ProxyContext {
  params: Promise<{ path: string[] }>;
}

const FORWARDED_REQUEST_HEADERS = new Set([
  "accept",
  "authorization",
  "content-type",
  "cookie",
  "idempotency-key",
  "origin",
  "user-agent",
  "x-csrf-token",
  "x-forwarded-for",
  "x-real-ip",
]);

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

function withSecurityHeaders(init?: HeadersInit): Headers {
  const headers = new Headers(init);
  for (const h of securityHeaders) {
    headers.set(h.key, h.value);
  }
  return headers;
}

function errorJson(status: number, error: string): NextResponse {
  const headers = withSecurityHeaders({
    "cache-control": "no-store",
    "content-type": "application/json",
  });
  return new NextResponse(JSON.stringify({ error }), { status, headers });
}

function isUnsafeSegment(seg: string): boolean {
  if (!seg || seg === "." || seg === "..") return true;
  if (seg.includes("//") || seg.includes("\\")) return true;
  let decoded: string;
  try {
    decoded = decodeURIComponent(seg);
  } catch {
    return true;
  }
  if (!decoded || decoded === "." || decoded === "..") return true;
  if (decoded.includes("/") || decoded.includes("\\")) return true;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decoded)) return true;
  return false;
}

function normalizePrefix(upstreamPrefix: string): string | null {
  if (!upstreamPrefix) return "";
  const trimmed = upstreamPrefix.replace(/^\/+|\/+$/g, "");
  if (!trimmed) return "";
  const parts = trimmed.split("/");
  for (const part of parts) {
    if (isUnsafeSegment(part)) return null;
  }
  return "/" + parts.map((part) => encodeURIComponent(part)).join("/");
}

function buildUpstreamUrl(segments: string[], search: string, upstreamPrefix = ""): URL | null {
  if (!Array.isArray(segments) || segments.length === 0) return null;
  const prefix = normalizePrefix(upstreamPrefix);
  if (prefix === null) return null;
  for (const seg of segments) {
    if (isUnsafeSegment(seg)) return null;
  }
  const base = apiInternalUrl();
  const encodedPath = prefix + "/" + segments.map((seg) => encodeURIComponent(seg)).join("/");
  const target = new URL(encodedPath + search, base);
  if (target.origin !== base) return null;
  return target;
}

async function readBodyWithLimit(
  req: NextRequest,
  maxBytes: number,
): Promise<{ ok: true; body: Uint8Array | undefined } | { ok: false }> {
  if (req.method === "GET" || req.method === "HEAD") {
    return { ok: true, body: undefined };
  }

  const contentLength = req.headers.get("content-length");
  if (contentLength !== null && /^\d+$/.test(contentLength) && Number(contentLength) > maxBytes) {
    return { ok: false };
  }

  if (!req.body) {
    return { ok: true, body: undefined };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false };
  }

  if (total === 0) {
    return { ok: true, body: undefined };
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, body: merged };
}

/**
 * Proxies browser-facing requests to the internal API service while enforcing path
 * validation, body limits, allowlisted headers, manual redirects, multi-cookie
 * preservation, and baseline security headers on both upstream and error responses.
 */
export async function proxyToApi(
  req: NextRequest,
  context: ProxyContext,
  upstreamPrefix = "",
): Promise<NextResponse> {
  const { path: segments } = await context.params;
  const targetUrl = buildUpstreamUrl(segments, req.nextUrl.search, upstreamPrefix);
  if (!targetUrl) {
    return errorJson(400, "invalid_path");
  }

  const bodyResult = await readBodyWithLimit(req, MAX_PROXY_BODY_BYTES);
  if (!bodyResult.ok) {
    return errorJson(413, "payload_too_large");
  }

  const outgoingHeaders = new Headers();
  for (const [key, value] of req.headers.entries()) {
    if (FORWARDED_REQUEST_HEADERS.has(key.toLowerCase())) {
      outgoingHeaders.set(key.toLowerCase(), value);
    }
  }

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(targetUrl, {
      method: req.method,
      headers: outgoingHeaders,
      body: bodyResult.body ? Buffer.from(bodyResult.body) : undefined,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      return errorJson(504, "upstream_timeout");
    }
    return errorJson(502, "upstream_unavailable");
  }

  const responseHeaders = withSecurityHeaders();
  const contentType = upstreamRes.headers.get("content-type");
  if (contentType !== null) responseHeaders.set("content-type", contentType);

  const location = upstreamRes.headers.get("location");
  if (location !== null) responseHeaders.set("location", location);

  const cacheControl = upstreamRes.headers.get("cache-control");
  if (cacheControl !== null) responseHeaders.set("cache-control", cacheControl);

  const retryAfter = upstreamRes.headers.get("retry-after");
  if (retryAfter !== null) responseHeaders.set("retry-after", retryAfter);

  const requestId = upstreamRes.headers.get("x-request-id");
  if (requestId !== null) responseHeaders.set("x-request-id", requestId);

  const setCookies =
    typeof upstreamRes.headers.getSetCookie === "function"
      ? upstreamRes.headers.getSetCookie()
      : [];
  for (const cookie of setCookies) {
    responseHeaders.append("set-cookie", cookie);
  }

  const body = NULL_BODY_STATUSES.has(upstreamRes.status) ? null : upstreamRes.body;
  return new NextResponse(body, {
    status: upstreamRes.status,
    headers: responseHeaders,
  });
}
