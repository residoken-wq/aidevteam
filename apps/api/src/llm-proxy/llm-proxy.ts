import { createHash, timingSafeEqual } from "node:crypto";
import { Logger } from "@nestjs/common";
import type { Pool } from "@aidevteam/db";
import type { NextFunction, Request, Response } from "express";
import { writeAudit } from "../audit";
import type { AppConfig } from "../config";
import { calculateCostMicros, getPricingForModel } from "../manager/pricing";
import {
  completeProviderUsage,
  estimateReserveUsdMicros,
  failProviderUsage,
  reserveProviderBudget,
} from "../providers/budget";
import { resolveCodingProviderKey, type ProviderSecretResolverDeps } from "../providers/provider-secret-resolver";
import type { RunQueue } from "../runs/run-queue.service";
import { isSdkAgentOrgAllowed, loadSdkAgentOrgSettings } from "./sdk-agent-eligibility";
import { SseUsageTracker, readUsage, type StreamUsage } from "./sse-usage";

/**
 * SDK-1 (ADR-013 §2.2): LLM proxy for `sdk_agent` runs, mounted at /llm-proxy in the api process.
 *
 * - Off unless SDK_AGENT_ENABLED=true: the middleware then passes through and the route does not exist (404).
 * - Exactly `POST /llm-proxy/v1/messages` with an empty query or exactly `beta=true`; every other path or method under
 *   /llm-proxy is 404 (fail closed), another query is 400.
 * - Auth: the run token in `x-api-key` (Claude Code sends ANTHROPIC_API_KEY there, SDK-0 V1). `Authorization: Bearer`
 *   is not accepted. The token is never forwarded, logged or stored (only its SHA-256 is in the DB).
 * - Order: run token → org flags → model allowlist / max_tokens ceiling → provider key (MO-06) → budget reservation
 *   with the run cost cap in the same transaction (MO-05, ADR-010 lock order) → forward → finalize usage.
 * - Never stores or logs prompt or response bodies; only token counts and cost.
 */

const PROXY_PATH = "/llm-proxy/v1/messages";
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const ANTHROPIC_VERSION_RE = /^\d{4}-\d{2}-\d{2}$/;
const ANTHROPIC_BETA_RE = /^[a-z0-9][a-z0-9-]{0,99}(,\s?[a-z0-9][a-z0-9-]{0,99}){0,19}$/i;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
const UPSTREAM_TIMEOUT_MS = 15 * 60_000;
const MAX_UPSTREAM_JSON_BYTES = 32 * 1024 * 1024;

export interface LlmProxyDeps {
  pool: Pool;
  config: AppConfig;
  runQueue: Pick<RunQueue, "complete">;
  /** Tests may inject the secret resolver environment (MO-06). */
  secretResolverDeps?: ProviderSecretResolverDeps;
  fetchImpl?: typeof fetch;
}

interface RunTokenContext {
  runId: string;
  orgId: string;
  claimToken: string;
  providerAccountId: string | null;
}

type ErrorType = "invalid_request_error" | "authentication_error" | "permission_error" | "not_found_error" | "api_error";

function sendError(res: Response, status: number, type: ErrorType, message: string): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.status(status).json({ type: "error", error: { type, message } });
}

/** Identical body for every token failure so the response does not reveal whether a run exists (ADR-013 §2.2-1). */
function sendUnauthorized(res: Response): void {
  sendError(res, 401, "authentication_error", "invalid_run_token");
}

export function createLlmProxyMiddleware(deps: LlmProxyDeps): (req: Request, res: Response, next: NextFunction) => void {
  const logger = new Logger("LlmProxy");
  return (req, res, next) => {
    if (!deps.config.sdkAgent?.enabled) {
      next();
      return;
    }
    handle(deps, req, res).catch((err: unknown) => {
      // Never log the error object: it could carry request data. The code is enough to investigate.
      logger.error(`llm proxy request failed: ${err instanceof Error ? err.name : "unknown"}`);
      sendError(res, 500, "api_error", "internal_error");
    });
  };
}

async function handle(deps: LlmProxyDeps, req: Request, res: Response): Promise<void> {
  const { pool, config } = deps;
  const sdk = config.sdkAgent!;
  res.setHeader("Cache-Control", "no-store");

  // 0. Exact pathname and method; query empty or exactly beta=true.
  const url = req.originalUrl;
  const q = url.indexOf("?");
  const pathname = q < 0 ? url : url.slice(0, q);
  const query = q < 0 ? null : url.slice(q + 1);
  if (pathname !== PROXY_PATH || req.method !== "POST") {
    req.resume();
    sendError(res, 404, "not_found_error", "not_found");
    return;
  }
  if (query !== null && query !== "beta=true") {
    req.resume();
    sendError(res, 400, "invalid_request_error", "unsupported_query");
    return;
  }
  const beta = query === "beta=true";

  // 1. Run token: valid, not revoked/expired, run RUNNING under the same lease, worker sdk_agent, same org.
  const ctx = await authenticate(pool, req.headers["x-api-key"]);
  if (!ctx) {
    req.resume();
    sendUnauthorized(res);
    return;
  }

  // Org switches (ADR-013 §2.1/§2.8): flag on, run cap set, default org only. Checked on every request so turning the
  // flag off stops running agents at their next turn.
  const org = await loadSdkAgentOrgSettings(pool, ctx.orgId, config.defaultBudgetOrg ?? null);
  if (!isSdkAgentOrgAllowed(org)) {
    req.resume();
    sendError(res, 403, "permission_error", "sdk_agent_disabled_for_org");
    return;
  }

  // Request body (size-limited), parsed only to check model and max_tokens.
  const raw = await readBody(req, res, sdk.maxBodyBytes);
  if (raw === null) return;
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw.toString("utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
    body = parsed as Record<string, unknown>;
  } catch {
    sendError(res, 400, "invalid_request_error", "invalid_json");
    return;
  }

  // 5 (checked before any reservation, no side effects). Model allowlist and max_tokens ceiling, fail closed.
  const model = body.model;
  const maxTokens = body.max_tokens;
  if (typeof model !== "string" || !sdk.modelAllowlist.includes(model)) {
    sendError(res, 400, "invalid_request_error", "model_not_allowed");
    return;
  }
  if (
    typeof maxTokens !== "number" ||
    !Number.isInteger(maxTokens) ||
    maxTokens < 1 ||
    sdk.maxTokensCeiling === null ||
    maxTokens > sdk.maxTokensCeiling
  ) {
    sendError(res, 400, "invalid_request_error", "max_tokens_not_allowed");
    return;
  }
  if (body.stream !== undefined && typeof body.stream !== "boolean") {
    sendError(res, 400, "invalid_request_error", "invalid_stream_flag");
    return;
  }

  // 2. Provider key (MO-06): the run's agent provider account; only the default org may fall back to the default key.
  let apiKey: string;
  let providerAccountId: string | null;
  try {
    const resolverDeps: ProviderSecretResolverDeps | undefined =
      deps.secretResolverDeps?.kekStore ||
      deps.secretResolverDeps?.kekConfig ||
      deps.secretResolverDeps?.env ||
      !config.providerSecretKek
        ? deps.secretResolverDeps
        : { ...deps.secretResolverDeps, kekConfig: config.providerSecretKek };
    const key = await resolveCodingProviderKey(
      pool,
      {
        orgId: ctx.orgId,
        providerAccountId: ctx.providerAccountId,
        defaultApiKey: config.claudeManager.apiKey,
        defaultBudgetOrg: config.defaultBudgetOrg ?? null,
      },
      resolverDeps,
    );
    apiKey = key.apiKey;
    providerAccountId = key.providerAccountId;
  } catch {
    sendError(res, 403, "permission_error", "provider_key_unavailable");
    return;
  }

  // Forward exactly what was validated (re-serialized, so duplicate keys cannot smuggle another model through).
  const forwardBody = JSON.stringify(body);

  // 3 + 4. Budget reservation and run cost cap in one transaction (lock order instance → org → account).
  const reservation = await reserveProviderBudget(pool, {
    orgId: ctx.orgId,
    provider: "anthropic",
    model,
    purpose: "sdk_agent",
    reserveUsdMicros: estimateReserveUsdMicros(forwardBody.length, maxTokens, model),
    monthlyBudgetUsd: config.claudeManager.monthlyBudgetUsd ?? 100,
    defaultBudgetOrg: config.defaultBudgetOrg ?? null,
    providerAccountId,
    auditActionOnExceeded: "llm_proxy.budget_exceeded",
    runCap: { runId: ctx.runId, capUsdMicros: org.runBudgetUsdMicros! },
  });
  if (reservation.budgetExceeded || !reservation.usageId) {
    if (reservation.reason === "run_budget_exceeded") {
      // ADR-013 §2.2-4: the run stops; the transition revokes the run token (trigger, migration 0057).
      await deps.runQueue.complete(ctx.runId, ctx.claimToken, {
        status: "FAILED",
        summary: "run_budget_exceeded",
        errorCode: "run_budget_exceeded",
      });
      sendError(res, 403, "permission_error", "run_budget_exceeded");
      return;
    }
    sendError(res, 403, "permission_error", "budget_exceeded");
    return;
  }
  const usageId = reservation.usageId;

  // Upstream request: real key, allowlisted Anthropic headers only; the run token is never forwarded.
  const headers: Record<string, string> = { "content-type": "application/json", "x-api-key": apiKey };
  const version = req.headers["anthropic-version"];
  if (typeof version === "string" && ANTHROPIC_VERSION_RE.test(version)) headers["anthropic-version"] = version;
  const betaHeader = req.headers["anthropic-beta"];
  if (typeof betaHeader === "string" && ANTHROPIC_BETA_RE.test(betaHeader)) headers["anthropic-beta"] = betaHeader;

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), UPSTREAM_TIMEOUT_MS);
  res.on("close", () => {
    if (!res.writableFinished) abort.abort();
  });

  const doFetch = deps.fetchImpl ?? globalThis.fetch;
  let upstream: globalThis.Response;
  try {
    upstream = await doFetch(`${sdk.upstreamUrl.replace(/\/$/, "")}/v1/messages${beta ? "?beta=true" : ""}`, {
      method: "POST",
      headers,
      body: forwardBody,
      signal: abort.signal,
      redirect: "error",
    });
  } catch {
    clearTimeout(timer);
    await failProviderUsage(pool, { orgId: ctx.orgId, usageId, model, costUsdMicros: 0 });
    sendError(res, 502, "api_error", "upstream_unavailable");
    return;
  }

  const finalize = async (
    ok: boolean,
    actualModel: string | null,
    usage: StreamUsage | null,
    requestId: string | null,
  ): Promise<void> => {
    const billedModel = actualModel ?? model;
    const { pricing, isUnknown } = getPricingForModel(billedModel);
    if (isUnknown) {
      await writeAudit(pool, {
        action: "llm_proxy.unknown_model_price",
        orgId: ctx.orgId,
        targetType: "agent_run",
        targetId: ctx.runId,
        metadata: { usageId, model: billedModel.slice(0, 100) },
      });
    }
    const cost = usage
      ? calculateCostMicros(pricing, {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadTokens: usage.cacheReadTokens,
          cacheWriteTokens: usage.cacheWriteTokens,
        })
      : 0;
    if (ok && usage) {
      await completeProviderUsage(pool, {
        orgId: ctx.orgId,
        usageId,
        model: billedModel,
        costUsdMicros: cost,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        requestId,
      });
    } else {
      await failProviderUsage(pool, {
        orgId: ctx.orgId,
        usageId,
        model: billedModel,
        costUsdMicros: cost,
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        cacheReadTokens: usage?.cacheReadTokens ?? null,
        cacheWriteTokens: usage?.cacheWriteTokens ?? null,
        requestId,
      });
    }
  };

  const upstreamRequestId = upstream.headers.get("request-id");
  const requestId = upstreamRequestId && REQUEST_ID_RE.test(upstreamRequestId) ? upstreamRequestId : null;
  const contentType = upstream.headers.get("content-type") ?? "";
  res.status(upstream.status);
  if (requestId) res.setHeader("request-id", requestId);
  const retryAfter = upstream.headers.get("retry-after");
  if (retryAfter && /^\d{1,6}$/.test(retryAfter)) res.setHeader("retry-after", retryAfter);

  try {
    if (upstream.ok && /^text\/event-stream\b/i.test(contentType) && upstream.body) {
      // Streaming pass-through; usage is read from message_start / message_delta on the way.
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-store");
      res.flushHeaders();
      const tracker = new SseUsageTracker();
      let clientGone = false;
      try {
        for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
          tracker.push(chunk);
          if (!res.write(chunk)) {
            await new Promise<void>((resolve) => {
              res.once("drain", resolve);
              res.once("close", resolve);
            });
          }
          if (res.destroyed) {
            clientGone = true;
            break;
          }
        }
      } catch {
        clientGone = true;
      }
      const result = tracker.finish();
      await finalize(result.completed && !result.errored && !clientGone, result.model, result.usage, requestId ?? result.messageId);
      if (!res.destroyed) res.end();
      return;
    }

    // Non-streaming (or an error response): buffer, read usage, pass the body through.
    let bytes: Buffer | null;
    try {
      bytes = await readUpstreamBody(upstream, MAX_UPSTREAM_JSON_BYTES);
    } catch {
      // Upstream reset, timeout or client gone: the reservation must not stay "reserved".
      await finalize(false, null, null, requestId);
      sendError(res, 502, "api_error", "upstream_unavailable");
      return;
    }
    if (bytes === null) {
      await finalize(false, null, null, requestId);
      sendError(res, 502, "api_error", "upstream_response_too_large");
      return;
    }
    let actualModel: string | null = null;
    let usage: StreamUsage | null = null;
    let messageId: string | null = null;
    if (/^application\/json\b/i.test(contentType)) {
      try {
        const parsed = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
        if (typeof parsed.model === "string") actualModel = parsed.model.slice(0, 100);
        if (typeof parsed.id === "string") messageId = parsed.id.slice(0, 200);
        usage = readUsage(parsed.usage, null);
      } catch {
        usage = null;
      }
    }
    await finalize(upstream.ok && usage !== null, actualModel, usage, requestId ?? messageId);
    res.setHeader("Content-Type", contentType || "application/json");
    res.end(bytes);
  } finally {
    clearTimeout(timer);
  }
}

async function authenticate(pool: Pool, header: string | string[] | undefined): Promise<RunTokenContext | null> {
  if (typeof header !== "string" || !TOKEN_RE.test(header)) return null;
  const presented = createHash("sha256").update(header).digest();
  const res = await pool.query<{
    token_sha256: string;
    run_id: string;
    org_id: string;
    claim_token: string;
    provider_account_id: string | null;
  }>(
    `SELECT t.token_sha256, t.run_id, t.org_id, r.claim_token,
            CASE WHEN r.agent_config_version_id IS NOT NULL THEN v.provider_account_id ELSE a.provider_account_id END AS provider_account_id
       FROM run_llm_tokens t
       JOIN agent_runs r ON r.id = t.run_id AND r.org_id = t.org_id
       JOIN workers w ON w.id = r.worker_id AND w.org_id = r.org_id
       JOIN worker_instances wi ON wi.id = t.worker_instance_id AND wi.org_id = t.org_id
       JOIN tasks tk ON tk.id = r.task_id AND tk.org_id = r.org_id
       LEFT JOIN agents a ON a.id = tk.agent_id AND a.org_id = tk.org_id
       LEFT JOIN agent_config_versions v ON v.id = r.agent_config_version_id AND v.org_id = r.org_id
      WHERE t.token_sha256 = $1
        AND t.revoked_at IS NULL
        AND t.expires_at > now()
        AND r.status = 'RUNNING'
        AND r.lease_owner = t.worker_instance_id
        AND r.lease_expires_at > now()
        AND w.type = 'sdk_agent'
        AND wi.stopped_at IS NULL`,
    [presented.toString("hex")],
  );
  const row = res.rows[0];
  if (!row) return null;
  const expected = Buffer.from(row.token_sha256, "hex");
  if (expected.length !== presented.length || !timingSafeEqual(expected, presented)) return null;
  return { runId: row.run_id, orgId: row.org_id, claimToken: row.claim_token, providerAccountId: row.provider_account_id };
}

/** Reads the request body up to `maxBytes`; answers 413 and returns null above it. */
function readBody(req: Request, res: Response, maxBytes: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const declared = req.headers["content-length"];
    if (typeof declared === "string" && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
      res.setHeader("Connection", "close");
      sendError(res, 413, "invalid_request_error", "payload_too_large");
      req.resume();
      resolve(null);
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    req.on("data", (chunk: Buffer | string) => {
      if (done) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > maxBytes) {
        done = true;
        chunks.length = 0;
        res.setHeader("Connection", "close");
        sendError(res, 413, "invalid_request_error", "payload_too_large");
        req.resume();
        resolve(null);
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on("error", () => {
      if (done) return;
      done = true;
      resolve(null);
    });
  });
}

async function readUpstreamBody(upstream: globalThis.Response, maxBytes: number): Promise<Buffer | null> {
  if (!upstream.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.length;
    if (total > maxBytes) return null;
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
