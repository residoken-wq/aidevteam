import { z } from "zod";
import { rejectNullBytes } from "./common";
import { SecretRefSchema } from "./secret-ref";
import { SupportSecretRefSchema } from "./support-gateway";

/**
 * Evidence connector contracts for Sentry & PostHog (P8-06B).
 * Pure Zod schemas only (safe for both browser and server bundles; no node:* imports).
 * Covers connector configs (secret_ref only, no plaintext secrets) and ticket evidence links.
 */

export const SUPPORT_EVIDENCE_PROVIDERS = ["sentry", "posthog"] as const;
export const SupportEvidenceProviderSchema = z.enum(SUPPORT_EVIDENCE_PROVIDERS);
export type SupportEvidenceProvider = z.infer<typeof SupportEvidenceProviderSchema>;

export const SUPPORT_EVIDENCE_FETCH_STATUSES = [
  "linked",
  "failed",
  "scope_mismatch",
  "not_found",
] as const;
export const SupportEvidenceFetchStatusSchema = z.enum(SUPPORT_EVIDENCE_FETCH_STATUSES);
export type SupportEvidenceFetchStatus = z.infer<typeof SupportEvidenceFetchStatusSchema>;

export const SUPPORT_EVIDENCE_EXTERNAL_REF_MAX_CHARS = 128;
export const SUPPORT_EVIDENCE_API_BASE_URL_MAX_CHARS = 255;
export const SUPPORT_EVIDENCE_EXTERNAL_URL_MAX_CHARS = 2048;
export const SUPPORT_EVIDENCE_SUMMARY_MAX_CHARS = 2000;
export const SUPPORT_EVIDENCE_METADATA_MAX_DEPTH = 4;
export const SUPPORT_EVIDENCE_METADATA_MAX_KEYS = 50;
export const SUPPORT_EVIDENCE_METADATA_MAX_BYTES = 16 * 1024;
export const SUPPORT_CONNECTOR_PROVIDER_REF_MAX_CHARS = 128;
export const SUPPORT_CONNECTOR_PROVIDER_ENV_MAX_CHARS = 64;
export const SUPPORT_EVIDENCE_ERROR_CODE_MAX_CHARS = 64;

const Utf8Encoder = (
  globalThis as unknown as { TextEncoder: new () => { encode(input: string): Uint8Array } }
).TextEncoder;

function utf8ByteLength(value: string): number {
  return new Utf8Encoder().encode(value).length;
}

const SENTRY_EVENT_ID_RE =
  /^(?:[0-9a-fA-F]{32}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
const POSTHOG_SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const EXTERNAL_REF_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const PROVIDER_REF_RE = /^[A-Za-z0-9._-]{1,128}$/;
const PROVIDER_ENV_RE = /^[A-Za-z0-9._-]{1,64}$/;
const ERROR_CODE_RE = /^[a-z0-9_]{1,64}$/;

export const SentryEventIdSchema = rejectNullBytes(
  z
    .string()
    .regex(SENTRY_EVENT_ID_RE, "sentry_event_id must be a 32-char hex string or UUID"),
);
export type SentryEventId = z.infer<typeof SentryEventIdSchema>;

export const PosthogSessionIdSchema = rejectNullBytes(
  z
    .string()
    .regex(POSTHOG_SESSION_ID_RE, "posthog_session_id must be 1-128 chars of [A-Za-z0-9_-]"),
);
export type PosthogSessionId = z.infer<typeof PosthogSessionIdSchema>;

export const SupportEvidenceExternalRefIdSchema = rejectNullBytes(
  z
    .string()
    .regex(EXTERNAL_REF_ID_RE, "external_ref_id must be 1-128 chars of [A-Za-z0-9_-]"),
);
export type SupportEvidenceExternalRefId = z.infer<typeof SupportEvidenceExternalRefIdSchema>;

export const SupportTicketEvidenceRefsSchema = z
  .object({
    sentry_event_id: SentryEventIdSchema.optional(),
    posthog_session_id: PosthogSessionIdSchema.optional(),
  })
  .strict();
export type SupportTicketEvidenceRefs = z.infer<typeof SupportTicketEvidenceRefsSchema>;

const DNS_HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const IPV4_LITERAL_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const DISALLOWED_LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain"];

function isValidHttpsConnectorHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host.length === 0 || host.length > 253) return false;
  if (host.includes("*") || host.startsWith("[")) return false;
  if (IPV4_LITERAL_RE.test(host)) return false;
  if (host === "localhost" || DISALLOWED_LOCAL_SUFFIXES.some((s) => host.endsWith(s))) {
    return false;
  }
  return DNS_HOSTNAME_RE.test(host);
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

function isValidApiBaseUrl(value: string): boolean {
  if (value.length === 0 || value.length > SUPPORT_EVIDENCE_API_BASE_URL_MAX_CHARS) return false;
  if (hasWhitespaceOrControlChar(value) || /[*?#@]/.test(value) || value.endsWith("/")) return false;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return false;
  if (url.origin !== value) return false;
  return isValidHttpsConnectorHost(url.hostname);
}

function isValidExternalHttpsUrl(value: string): boolean {
  if (value.length === 0 || value.length > SUPPORT_EVIDENCE_EXTERNAL_URL_MAX_CHARS) return false;
  if (hasWhitespaceOrControlChar(value)) return false;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  return isValidHttpsConnectorHost(url.hostname);
}

/**
 * Canonical HTTPS origin for connector API calls (no path, query, fragment, userinfo, or private/local hosts).
 */
export const SupportConnectorApiBaseUrlSchema = rejectNullBytes(
  z
    .string()
    .refine(
      isValidApiBaseUrl,
      "api_base_url must be a canonical https://host[:port] URL without path, query, userinfo, or local/IP host",
    ),
);

export const POSTHOG_ALLOWED_ORIGINS = [
  "https://us.posthog.com",
  "https://eu.posthog.com",
] as const;

export function isValidPosthogReplayUrl(value: string): boolean {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > SUPPORT_EVIDENCE_EXTERNAL_URL_MAX_CHARS) return false;
  if (hasWhitespaceOrControlChar(value)) return false;
  if (!value.startsWith("https://")) return false;

  const afterScheme = value.slice("https://".length);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  if (authority.includes("@") || authority.includes(":")) return false;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  if (url.port !== "") return false;
  if (!(POSTHOG_ALLOWED_ORIGINS as readonly string[]).includes(url.origin)) return false;
  if (authorityEnd !== -1 && afterScheme[authorityEnd] !== "/") return false;
  return true;
}

/**
 * External HTTPS deep-link URL to Sentry/PostHog detail pages (no userinfo, no non-HTTPS schemes, no local/IP hosts).
 */
export const SupportEvidenceExternalUrlSchema = rejectNullBytes(
  z
    .string()
    .refine(
      isValidExternalHttpsUrl,
      `external_url must be an https:// URL (${SUPPORT_EVIDENCE_EXTERNAL_URL_MAX_CHARS} chars max) without userinfo or local/IP host`,
    ),
);

/**
 * User-pasted PostHog replay URL (P8-06D): strict allowlist of https://us.posthog.com and https://eu.posthog.com
 * without userinfo or explicit port.
 */
export const PosthogReplayUrlSchema = rejectNullBytes(
  z
    .string()
    .refine(
      isValidPosthogReplayUrl,
      `external_url must be an https:// URL on us.posthog.com or eu.posthog.com (${SUPPORT_EVIDENCE_EXTERNAL_URL_MAX_CHARS} chars max) without userinfo or port`,
    ),
);

interface MetadataInspectResult {
  readonly ok: boolean;
  readonly reason?: string;
}

function inspectMetadataValue(
  value: unknown,
  depth: number,
  state: { keys: number },
): MetadataInspectResult {
  if (typeof value === "string") {
    return value.includes("\u0000")
      ? { ok: false, reason: "metadata must not contain null bytes" }
      : { ok: true };
  }
  if (value === null || typeof value === "boolean") {
    return { ok: true };
  }
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? { ok: true }
      : { ok: false, reason: "metadata numbers must be finite JSON numbers" };
  }
  if (typeof value !== "object") {
    return { ok: false, reason: "metadata must contain valid JSON values only" };
  }

  if (depth > SUPPORT_EVIDENCE_METADATA_MAX_DEPTH) {
    return {
      ok: false,
      reason: `metadata exceeds maximum nesting depth of ${SUPPORT_EVIDENCE_METADATA_MAX_DEPTH}`,
    };
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const child = inspectMetadataValue(item, depth + 1, state);
      if (!child.ok) return child;
    }
    return { ok: true };
  }

  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return { ok: false, reason: "metadata must contain plain JSON objects" };
  }

  const entries = Object.entries(value as Record<string, unknown>);
  state.keys += entries.length;
  if (state.keys > SUPPORT_EVIDENCE_METADATA_MAX_KEYS) {
    return {
      ok: false,
      reason: `metadata exceeds maximum of ${SUPPORT_EVIDENCE_METADATA_MAX_KEYS} keys`,
    };
  }

  for (const [k, v] of entries) {
    if (k.includes("\u0000")) {
      return { ok: false, reason: "metadata keys must not contain null bytes" };
    }
    const child = inspectMetadataValue(v, depth + 1, state);
    if (!child.ok) return child;
  }
  return { ok: true };
}

export const SupportEvidenceMetadataSchema = z
  .record(rejectNullBytes(z.string()), z.unknown())
  .superRefine((value, ctx) => {
    const state = { keys: 0 };
    const inspected = inspectMetadataValue(value, 1, state);
    if (!inspected.ok) {
      ctx.addIssue({
        code: "custom",
        message: inspected.reason ?? "invalid metadata structure",
      });
      return;
    }
    const serialized = JSON.stringify(value);
    if (utf8ByteLength(serialized) > SUPPORT_EVIDENCE_METADATA_MAX_BYTES) {
      ctx.addIssue({
        code: "custom",
        message: `metadata: at most ${SUPPORT_EVIDENCE_METADATA_MAX_BYTES} bytes`,
      });
    }
  });

const ProviderOrgSlugSchema = rejectNullBytes(
  z
    .string()
    .regex(
      PROVIDER_REF_RE,
      `provider_org_slug must be 1-${SUPPORT_CONNECTOR_PROVIDER_REF_MAX_CHARS} chars of [A-Za-z0-9._-]`,
    ),
);

const ProviderProjectRefSchema = rejectNullBytes(
  z
    .string()
    .regex(
      PROVIDER_REF_RE,
      `provider_project_ref must be 1-${SUPPORT_CONNECTOR_PROVIDER_REF_MAX_CHARS} chars of [A-Za-z0-9._-]`,
    ),
);

const ProviderEnvironmentNameSchema = rejectNullBytes(
  z
    .string()
    .regex(
      PROVIDER_ENV_RE,
      `provider_environment must be 1-${SUPPORT_CONNECTOR_PROVIDER_ENV_MAX_CHARS} chars of [A-Za-z0-9._-]`,
    ),
);

export const SupportProductConnectorConfigCreateSchema = z
  .object({
    provider: SupportEvidenceProviderSchema,
    enabled: z.boolean().default(false),
    api_base_url: SupportConnectorApiBaseUrlSchema,
    provider_org_slug: ProviderOrgSlugSchema.nullable().optional(),
    provider_project_ref: ProviderProjectRefSchema,
    provider_environment: ProviderEnvironmentNameSchema.nullable().optional(),
    read_token_secret_ref: SupportSecretRefSchema,
  })
  .strict();

export const SupportProductConnectorConfigUpdateSchema = z
  .object({
    enabled: z.boolean().optional(),
    api_base_url: SupportConnectorApiBaseUrlSchema.optional(),
    provider_org_slug: ProviderOrgSlugSchema.nullable().optional(),
    provider_project_ref: ProviderProjectRefSchema.optional(),
    provider_environment: ProviderEnvironmentNameSchema.nullable().optional(),
    read_token_secret_ref: SupportSecretRefSchema.optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.enabled !== undefined ||
      v.api_base_url !== undefined ||
      v.provider_org_slug !== undefined ||
      v.provider_project_ref !== undefined ||
      v.provider_environment !== undefined ||
      v.read_token_secret_ref !== undefined,
    "nothing to update",
  );

export const SupportProductConnectorConfigSchema = z
  .object({
    id: z.string().uuid(),
    product_id: z.string().uuid(),
    product_env_id: z.string().uuid(),
    provider: SupportEvidenceProviderSchema,
    enabled: z.boolean(),
    api_base_url: SupportConnectorApiBaseUrlSchema,
    provider_org_slug: ProviderOrgSlugSchema.nullable(),
    provider_project_ref: ProviderProjectRefSchema,
    provider_environment: ProviderEnvironmentNameSchema.nullable(),
    read_token_secret_ref: SecretRefSchema,
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();

export const SENTRY_DEFAULT_API_BASE_URL = "https://sentry.io";

export const SupportSentryConnectorConfigPutSchema = z
  .object({
    enabled: z.boolean().default(false),
    api_base_url: SupportConnectorApiBaseUrlSchema.refine(
      (v) => v === SENTRY_DEFAULT_API_BASE_URL,
      `api_base_url must be ${SENTRY_DEFAULT_API_BASE_URL}`,
    ).default(SENTRY_DEFAULT_API_BASE_URL),
    provider_org_slug: ProviderOrgSlugSchema,
    provider_project_ref: ProviderProjectRefSchema,
    provider_environment: ProviderEnvironmentNameSchema.nullable().optional().default(null),
    read_token_secret_ref: SupportSecretRefSchema,
  })
  .strict();

export const SupportTicketSentryEvidenceFetchRequestSchema = z
  .object({
    provider: z.literal("sentry"),
  })
  .strict();

export const SupportTicketPosthogEvidenceLinkRequestSchema = z
  .object({
    provider: z.literal("posthog"),
    external_url: PosthogReplayUrlSchema,
    external_ref_id: PosthogSessionIdSchema,
  })
  .strict();

export const SupportTicketEvidenceFetchRequestSchema = z.discriminatedUnion("provider", [
  SupportTicketSentryEvidenceFetchRequestSchema,
  SupportTicketPosthogEvidenceLinkRequestSchema,
]);

export const SupportTicketEvidenceLinkRequestSchema = z
  .object({
    provider: SupportEvidenceProviderSchema,
    external_ref_id: SupportEvidenceExternalRefIdSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.provider === "sentry" && !SentryEventIdSchema.safeParse(val.external_ref_id).success) {
      ctx.addIssue({
        code: "custom",
        path: ["external_ref_id"],
        message: "external_ref_id must be a valid Sentry event ID (32-char hex or UUID)",
      });
    } else if (
      val.provider === "posthog" &&
      !PosthogSessionIdSchema.safeParse(val.external_ref_id).success
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["external_ref_id"],
        message: "external_ref_id must be a valid PostHog session ID",
      });
    }
  });

export const SupportTicketEvidenceLinkSchema = z
  .object({
    id: z.string().uuid(),
    product_id: z.string().uuid(),
    product_env_id: z.string().uuid(),
    ticket_id: z.string().uuid(),
    provider: SupportEvidenceProviderSchema,
    external_ref_id: SupportEvidenceExternalRefIdSchema,
    external_url: SupportEvidenceExternalUrlSchema.nullable(),
    summary_redacted: rejectNullBytes(z.string().max(SUPPORT_EVIDENCE_SUMMARY_MAX_CHARS)).nullable(),
    metadata_redacted: SupportEvidenceMetadataSchema.nullable(),
    fetch_status: SupportEvidenceFetchStatusSchema,
    last_error_code: rejectNullBytes(
      z
        .string()
        .regex(
          ERROR_CODE_RE,
          `last_error_code must be 1-${SUPPORT_EVIDENCE_ERROR_CODE_MAX_CHARS} chars of [a-z0-9_]`,
        ),
    ).nullable(),
    fetched_by_user_id: z.string().uuid(),
    fetched_by_github_user_id: z.number().int().positive(),
    fetched_at: z.string(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();

export const SupportTicketEvidenceLinkListResponseSchema = z
  .object({
    items: z.array(SupportTicketEvidenceLinkSchema),
  })
  .strict();

export type SupportProductConnectorConfigCreate = z.infer<
  typeof SupportProductConnectorConfigCreateSchema
>;
export type SupportProductConnectorConfigUpdate = z.infer<
  typeof SupportProductConnectorConfigUpdateSchema
>;
export type SupportProductConnectorConfig = z.infer<typeof SupportProductConnectorConfigSchema>;
export type SupportSentryConnectorConfigPut = z.infer<typeof SupportSentryConnectorConfigPutSchema>;
export type SupportTicketSentryEvidenceFetchRequest = z.infer<
  typeof SupportTicketSentryEvidenceFetchRequestSchema
>;
export type SupportTicketPosthogEvidenceLinkRequest = z.infer<
  typeof SupportTicketPosthogEvidenceLinkRequestSchema
>;
export type SupportTicketEvidenceFetchRequest = z.infer<typeof SupportTicketEvidenceFetchRequestSchema>;
export type SupportTicketEvidenceLinkRequest = z.infer<
  typeof SupportTicketEvidenceLinkRequestSchema
>;
export type SupportTicketEvidenceLink = z.infer<typeof SupportTicketEvidenceLinkSchema>;
export type SupportTicketEvidenceLinkListResponse = z.infer<
  typeof SupportTicketEvidenceLinkListResponseSchema
>;
