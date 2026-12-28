import {
  redact,
  redactDeep,
  rejectNullBytes,
  SUPPORT_EVIDENCE_SUMMARY_MAX_CHARS,
  SupportEvidenceExternalUrlSchema,
  SupportEvidenceMetadataSchema,
} from "@aidevteam/contracts";
import { z } from "zod";

/**
 * Default Sentry Cloud origin allowlist (P8-06C).
 * Official Sentry REST API docs specify https://sentry.io; regional or self-hosted
 * origins are NOT added automatically and require an explicit Owner decision.
 */
export const SENTRY_ALLOWED_ORIGINS: ReadonlySet<string> = new Set(["https://sentry.io"]);
export const SENTRY_DEFAULT_TIMEOUT_MS = 8_000;
export const SENTRY_MAX_TIMEOUT_MS = 15_000;
export const SENTRY_MAX_RESPONSE_BYTES = 256 * 1024;
/** Minimum documented Sentry auth token scope for reading project events. */
export const SENTRY_REQUIRED_SCOPE = "project:read";

const SENTRY_HEX_32_RE = /^[0-9a-f]{32}$/;
const SENTRY_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PATH_REF_RE = /^[A-Za-z0-9._-]{1,128}$/;
const SAFE_GROUP_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const NUMERIC_PROJECT_REF_RE = /^\d+$/;
const DNS_HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const IPV4_LITERAL_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const DISALLOWED_LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain"];

export type SentryClientErrorCode =
  | "disallowed_host"
  | "invalid_input"
  | "redirect_blocked"
  | "timeout"
  | "network_error"
  | "unauthorized"
  | "forbidden"
  | "sentry_not_found"
  | "rate_limited"
  | "upstream_error"
  | "response_too_large"
  | "invalid_response";

export class SentryClientError extends Error {
  constructor(
    readonly code: SentryClientErrorCode,
    message: string,
    readonly status?: number,
  ) {
    super(redact(message));
    this.name = "SentryClientError";
  }
}

const SentryTagSchema = z.object({
  key: rejectNullBytes(z.string().max(256)),
  value: rejectNullBytes(z.string().max(1024)).nullable().optional(),
});

/**
 * Strict schema for the Sentry Retrieve an Event response.
 * Only parses the 7 documented fields (`projectID`, `eventID`, `groupID`, `title`,
 * `dateCreated`, `platform`, `tags`); unknown fields (such as stacktraces, entries,
 * user objects, or contexts) are stripped automatically and never retained.
 */
export const SentryEventApiResponseSchema = z.object({
  projectID: rejectNullBytes(z.string().min(1).max(64)),
  eventID: rejectNullBytes(z.string().min(1).max(128)),
  groupID: rejectNullBytes(z.string().min(1).max(64)).nullable().optional(),
  title: rejectNullBytes(z.string().max(10_000)).nullable().optional(),
  dateCreated: rejectNullBytes(z.string().max(64)).nullable().optional(),
  platform: rejectNullBytes(z.string().max(64)).nullable().optional(),
  tags: z
    .array(SentryTagSchema)
    .max(200)
    .nullable()
    .optional()
    .transform((v) => v ?? []),
});

export type SentryEventApiResponse = z.infer<typeof SentryEventApiResponseSchema>;

export interface FetchSentryEventInput {
  apiBaseUrl: string;
  orgSlug: string;
  projectRef: string;
  eventId: string;
  token: string;
}

export interface SentryHttpClientOptions {
  fetchFn?: typeof fetch;
  allowedOrigins?: ReadonlySet<string>;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface SentryScopeCheckResult {
  readonly ok: boolean;
  readonly environment: string | null;
  readonly reason?:
    | "project_scope_mismatch"
    | "environment_scope_mismatch"
    | "event_id_mismatch";
}

export interface RedactedSentryEvidence {
  readonly externalUrl: string | null;
  readonly summaryRedacted: string | null;
  readonly metadataRedacted: Record<string, unknown>;
}

function hasWhitespaceOrControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || /\s/.test(value[i]!)) {
      return true;
    }
  }
  return false;
}

function isSafeHttpsDnsHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host.length === 0 || host.length > 253) return false;
  if (host.includes("*") || host.startsWith("[") || host.includes(":")) return false;
  if (IPV4_LITERAL_RE.test(host)) return false;
  if (host === "localhost" || DISALLOWED_LOCAL_SUFFIXES.some((s) => host.endsWith(s))) {
    return false;
  }
  return DNS_HOSTNAME_RE.test(host);
}

/**
 * Validates and canonicalizes a Sentry API base URL against the configured origin allowlist.
 * Blocks non-HTTPS, userinfo, paths/queries/fragments, IP literals, internal hostnames,
 * and any origin not explicitly present in `allowedOrigins` (compared via `new URL().origin`).
 */
export function validateSentryApiBaseUrl(
  rawUrl: string,
  allowedOrigins: ReadonlySet<string> = SENTRY_ALLOWED_ORIGINS,
): URL {
  if (
    typeof rawUrl !== "string" ||
    rawUrl.length === 0 ||
    rawUrl.length > 255 ||
    rawUrl.includes("\u0000") ||
    hasWhitespaceOrControlChar(rawUrl) ||
    /[*?#@]/.test(rawUrl) ||
    rawUrl.endsWith("/")
  ) {
    throw new SentryClientError("disallowed_host", "Sentry API base URL is invalid or disallowed");
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SentryClientError("disallowed_host", "Sentry API base URL could not be parsed");
  }

  if (parsed.protocol !== "https:") {
    throw new SentryClientError("disallowed_host", "Sentry API base URL must use https");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new SentryClientError("disallowed_host", "Sentry API base URL must not contain userinfo");
  }
  if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "" || parsed.origin !== rawUrl) {
    throw new SentryClientError("disallowed_host", "Sentry API base URL must be a canonical origin");
  }
  if (!isSafeHttpsDnsHost(parsed.hostname)) {
    throw new SentryClientError("disallowed_host", "Sentry API base URL hostname is not permitted");
  }
  if (!allowedOrigins.has(parsed.origin)) {
    throw new SentryClientError("disallowed_host", "Sentry API base URL origin is outside allowlist");
  }

  return parsed;
}

export function normalizeSentryEventId(rawEventId: string): string {
  if (typeof rawEventId !== "string" || rawEventId.includes("\u0000")) {
    throw new SentryClientError("invalid_input", "Sentry event_id is invalid");
  }
  const lower = rawEventId.toLowerCase();
  if (SENTRY_HEX_32_RE.test(lower)) {
    return lower;
  }
  if (SENTRY_UUID_RE.test(lower)) {
    return lower.replace(/-/g, "");
  }
  throw new SentryClientError("invalid_input", "Sentry event_id must be a 32-char hex string or UUID");
}

function validatePathRef(value: string, label: string): string {
  if (
    typeof value !== "string" ||
    value.includes("\u0000") ||
    !PATH_REF_RE.test(value) ||
    value === "." ||
    value === ".."
  ) {
    throw new SentryClientError("invalid_input", `invalid Sentry ${label}`);
  }
  return value;
}

function canonicalizeEventId(rawEventId: string): string {
  return rawEventId.toLowerCase().replace(/-/g, "");
}

function eventIdsMatch(expectedEventId: string, actualEventId: string): boolean {
  if (typeof expectedEventId !== "string" || typeof actualEventId !== "string") {
    return false;
  }
  const expected = canonicalizeEventId(expectedEventId);
  const actual = canonicalizeEventId(actualEventId);
  return SENTRY_HEX_32_RE.test(expected) && SENTRY_HEX_32_RE.test(actual) && expected === actual;
}

/**
 * Scope verification rule (P8-06C, P8-06G):
 * 1. `provider_project_ref`: Sentry's event response only includes numeric `projectID` (top-level string),
 *    not the project slug. Therefore, if the connector config stores a non-numeric slug, we CANNOT verify
 *    that the returned event belongs to the configured project and MUST fail closed (`scope_mismatch`),
 *    unless `provider_project_ref` is numeric (`/^\d+$/`) and strictly equals `event.projectID`.
 * 2. `provider_environment`: When configured (non-null), Sentry's `tags` array must include
 *    `{ key: "environment", value }` and every `environment` tag value must strictly equal `provider_environment`.
 * 3. `expectedEventId`: Normalized (lowercase, dashes stripped, 32-char hex) requested `sentry_event_id`
 *    must strictly equal normalized `event.eventID`; otherwise fail closed (`event_id_mismatch`).
 */
export function checkSentryScope(
  config: {
    providerProjectRef: string;
    providerEnvironment: string | null;
    expectedEventId: string;
  },
  event: SentryEventApiResponse,
): SentryScopeCheckResult {
  const envTags = event.tags.filter((t) => t.key === "environment");
  const distinctEnvs = new Set(envTags.map((t) => t.value ?? null));
  const environment =
    distinctEnvs.size === 1 ? (envTags[0]?.value ?? null) : null;

  if (
    !NUMERIC_PROJECT_REF_RE.test(config.providerProjectRef) ||
    event.projectID !== config.providerProjectRef
  ) {
    return {
      ok: false,
      environment,
      reason: "project_scope_mismatch",
    };
  }

  if (config.providerEnvironment !== null) {
    if (
      envTags.length === 0 ||
      distinctEnvs.size !== 1 ||
      environment !== config.providerEnvironment
    ) {
      return {
        ok: false,
        environment,
        reason: "environment_scope_mismatch",
      };
    }
  }

  if (!eventIdsMatch(config.expectedEventId, event.eventID)) {
    return {
      ok: false,
      environment,
      reason: "event_id_mismatch",
    };
  }

  return { ok: true, environment };
}

/**
 * Extracts and redacts the minimal allowed fields from a scope-verified Sentry event.
 * Never retains raw stacktraces, user objects, breadcrumbs, or unverified external URLs.
 */
export function buildRedactedSentryEvidence(
  params: {
    apiBaseUrl: string;
    orgSlug: string;
    normalizedEventId: string;
    environment: string | null;
    allowedOrigins?: ReadonlySet<string>;
  },
  event: SentryEventApiResponse,
): RedactedSentryEvidence {
  const allowedOrigins = params.allowedOrigins ?? SENTRY_ALLOWED_ORIGINS;

  const trimmedTitle = typeof event.title === "string" ? event.title.trim() : "";
  const summaryRedacted =
    trimmedTitle.length > 0
      ? redact(trimmedTitle).slice(0, SUPPORT_EVIDENCE_SUMMARY_MAX_CHARS)
      : null;

  const rawMetadata = {
    eventID: event.eventID,
    groupID: event.groupID ?? null,
    projectID: event.projectID,
    platform: event.platform ?? null,
    dateCreated: event.dateCreated ?? null,
    environment: params.environment,
  };
  const metadataRedacted = SupportEvidenceMetadataSchema.parse(redactDeep(rawMetadata));

  let externalUrl: string | null = null;
  if (typeof event.groupID === "string" && SAFE_GROUP_ID_RE.test(event.groupID)) {
    const base = validateSentryApiBaseUrl(params.apiBaseUrl, allowedOrigins);
    const candidate = `${base.origin}/organizations/${encodeURIComponent(params.orgSlug)}/issues/${encodeURIComponent(event.groupID)}/events/${encodeURIComponent(params.normalizedEventId)}/`;
    if (SupportEvidenceExternalUrlSchema.safeParse(candidate).success) {
      try {
        if (allowedOrigins.has(new URL(candidate).origin)) {
          externalUrl = candidate;
        }
      } catch {
        externalUrl = null;
      }
    }
  }

  return {
    externalUrl,
    summaryRedacted,
    metadataRedacted,
  };
}

/**
 * Read-only Sentry HTTP client (P8-06C).
 * Enforces GET-only, origin allowlist, `redirect: "error"`, bounded timeout (default 8000ms, max 15000ms),
 * 256 KiB response size cap (Content-Length + streaming byte counter), and zero token retention/logging.
 */
export class SentryHttpClient {
  private readonly fetchFn: typeof fetch;
  private readonly allowedOrigins: ReadonlySet<string>;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(options?: SentryHttpClientOptions) {
    this.fetchFn = options?.fetchFn ?? globalThis.fetch;
    this.allowedOrigins = options?.allowedOrigins ?? SENTRY_ALLOWED_ORIGINS;
    const requestedTimeout = options?.timeoutMs ?? SENTRY_DEFAULT_TIMEOUT_MS;
    this.timeoutMs = Math.max(1, Math.min(Math.floor(requestedTimeout), SENTRY_MAX_TIMEOUT_MS));
    const requestedBytes = options?.maxResponseBytes ?? SENTRY_MAX_RESPONSE_BYTES;
    this.maxResponseBytes = Math.max(1, Math.min(Math.floor(requestedBytes), SENTRY_MAX_RESPONSE_BYTES));
  }

  async fetchEvent(input: FetchSentryEventInput): Promise<SentryEventApiResponse> {
    if (typeof input.token !== "string" || input.token.trim().length === 0) {
      throw new SentryClientError("invalid_input", "Sentry read token is missing");
    }

    const baseOrigin = validateSentryApiBaseUrl(input.apiBaseUrl, this.allowedOrigins);
    const orgSlug = validatePathRef(input.orgSlug, "orgSlug");
    const projectRef = validatePathRef(input.projectRef, "projectRef");
    const eventId = normalizeSentryEventId(input.eventId);

    const targetUrl = new URL(
      `/api/0/projects/${encodeURIComponent(orgSlug)}/${encodeURIComponent(projectRef)}/events/${encodeURIComponent(eventId)}/`,
      baseOrigin,
    );
    if (targetUrl.origin !== baseOrigin.origin || !this.allowedOrigins.has(targetUrl.origin)) {
      throw new SentryClientError("disallowed_host", "Sentry target URL origin mismatch");
    }

    let response: Response;
    try {
      response = await this.fetchFn(targetUrl.toString(), {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${input.token}`,
        },
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      if (isTimeoutError(err)) {
        throw new SentryClientError("timeout", "Sentry request timed out");
      }
      if (isRedirectFetchError(err)) {
        throw new SentryClientError("redirect_blocked", "Sentry redirect was blocked");
      }
      throw new SentryClientError("network_error", "Sentry network request failed");
    }

    if (response.status >= 300 && response.status < 400) {
      await cancelBodySafely(response);
      throw new SentryClientError("redirect_blocked", "Sentry redirect response blocked", response.status);
    }

    if (!response.ok) {
      await cancelBodySafely(response);
      throw mapHttpStatusError(response.status);
    }

    const rawText = await readResponseTextWithLimit(response, this.maxResponseBytes);
    if (rawText.length === 0) {
      throw new SentryClientError("invalid_response", "Empty JSON response from Sentry", response.status);
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      throw new SentryClientError("invalid_response", "Invalid JSON from Sentry", response.status);
    }

    const parsedEvent = SentryEventApiResponseSchema.safeParse(parsedJson);
    if (!parsedEvent.success) {
      throw new SentryClientError(
        "invalid_response",
        "Sentry response failed schema validation",
        response.status,
      );
    }

    return parsedEvent.data;
  }
}

function mapHttpStatusError(status: number): SentryClientError {
  if (status === 401) {
    return new SentryClientError("unauthorized", "Sentry API returned 401", status);
  }
  if (status === 403) {
    return new SentryClientError("forbidden", "Sentry API returned 403", status);
  }
  if (status === 404) {
    return new SentryClientError("sentry_not_found", "Sentry event was not found", status);
  }
  if (status === 429) {
    return new SentryClientError("rate_limited", "Sentry API rate limit exceeded", status);
  }
  return new SentryClientError("upstream_error", `Sentry API returned ${status}`, status);
}

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  const cause = (err as { cause?: unknown }).cause;
  return cause instanceof Error && (cause.name === "TimeoutError" || cause.name === "AbortError");
}

function isRedirectFetchError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  if (msg.includes("redirect")) return true;
  const cause = (err as { cause?: unknown }).cause;
  return cause instanceof Error && cause.message.toLowerCase().includes("redirect");
}

async function cancelBodySafely(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Ignore cancellation errors on rejected responses.
  }
}

async function readResponseTextWithLimit(response: Response, maxBytes: number): Promise<string> {
  const clHeader = response.headers.get("content-length");
  if (clHeader !== null && /^\d+$/.test(clHeader.trim())) {
    const declaredBytes = Number(clHeader.trim());
    if (declaredBytes > maxBytes) {
      await cancelBodySafely(response);
      throw new SentryClientError(
        "response_too_large",
        `Sentry response exceeded ${maxBytes} byte limit`,
        response.status,
      );
    }
  }

  if (!response.body) {
    const buf = await response.arrayBuffer();
    if (buf.byteLength > maxBytes) {
      throw new SentryClientError(
        "response_too_large",
        `Sentry response exceeded ${maxBytes} byte limit`,
        response.status,
      );
    }
    return new TextDecoder("utf-8").decode(buf);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new SentryClientError(
            "response_too_large",
            `Sentry response exceeded ${maxBytes} byte limit`,
            response.status,
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(combined);
}
