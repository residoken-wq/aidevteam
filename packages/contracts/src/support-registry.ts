import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { NameSchema, SlugSchema } from "./common";
import { SecretRefSchema } from "./secret-ref";

/**
 * Product Registry & Support Widget SDK contracts (P8-01).
 * Pure schemas and verification helpers; no env access, no I/O, no runtime state.
 */

export const IDENTITY_TOKEN_MAX_TTL_SECONDS = 900;
export const DEFAULT_CLOCK_SKEW_SECONDS = 30;
export const MAX_CLOCK_SKEW_SECONDS = 300;
export const IDENTITY_TOKEN_MAX_BYTES = 4096;
export const SUPPORTED_SDK_MAJORS = [1] as const;

const ISO_DATETIME_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const BASE64URL_SEGMENT_REGEX = /^[A-Za-z0-9_-]+$/;

export const SupportProductSlugSchema = SlugSchema;
export type SupportProductSlug = z.infer<typeof SupportProductSlugSchema>;

export const SupportEnvironmentSchema = z.enum(["staging", "production"]);
export type SupportEnvironment = z.infer<typeof SupportEnvironmentSchema>;

export const SupportProductStatusSchema = z.enum(["active", "disabled", "archived"]);
export type SupportProductStatus = z.infer<typeof SupportProductStatusSchema>;

export const PublishableKeyIdSchema = z
  .string()
  .regex(
    /^pk_[a-z0-9][a-z0-9_-]{7,63}$/,
    "publishable_key_id must start with pk_ followed by 8-64 lowercase alphanumeric/_/- characters",
  );

export const SupportTenantHashSchema = z
  .string()
  .regex(
    /^(?:sha256:)?[0-9a-f]{64}$/,
    "tenant hash must be 64 lowercase hex chars (optionally prefixed with sha256:)",
  );

export const SupportSemverSchema = z
  .string()
  .regex(
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/,
    "version must be valid semver (MAJOR.MINOR.PATCH[-prerelease])",
  );

function isValidAllowedOrigin(value: string): boolean {
  if (value.length === 0 || value.length > 255) return false;
  if (/[\s*?#@]/.test(value) || value.endsWith("/")) return false;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (url.username !== "" || url.password !== "") return false;
  if (url.search !== "" || url.hash !== "" || url.pathname !== "/") return false;
  if (url.origin !== value) return false;

  if (url.protocol === "https:") {
    return url.hostname.length > 0 && !url.hostname.includes("*");
  }
  if (url.protocol === "http:") {
    return url.hostname === "localhost" || url.hostname === "127.0.0.1";
  }
  return false;
}

/**
 * Strict origin schema: https://host[:port] without path/query/userinfo/wildcard,
 * or http://localhost[:port] / http://127.0.0.1[:port] for local development.
 */
export const AllowedOriginSchema = z
  .string()
  .refine(
    isValidAllowedOrigin,
    "origin must be canonical https://host[:port] or http://localhost[:port]|http://127.0.0.1[:port] without path, query, userinfo or wildcard",
  );

export const SupportProductRegistryEntrySchema = z
  .object({
    org_id: z.string().uuid(),
    project_id: z.string().uuid(),
    product_slug: SupportProductSlugSchema,
    display_name: NameSchema,
    status: SupportProductStatusSchema,
    environment: SupportEnvironmentSchema,
    allowed_origins: z
      .array(AllowedOriginSchema)
      .min(1)
      .max(20)
      .refine((origins) => new Set(origins).size === origins.length, "allowed_origins must be unique"),
    publishable_key_id: PublishableKeyIdSchema,
    identity_verification_secret_ref: SecretRefSchema,
  })
  .strict();

export type SupportProductRegistryEntry = z.infer<typeof SupportProductRegistryEntrySchema>;

export const SupportReleaseRefSchema = z
  .object({
    release_version: SupportSemverSchema,
    target_sha: z.string().regex(/^[0-9a-f]{40}$/),
    release_manifest_digest: z
      .string()
      .regex(/^sha256:[0-9a-f]{64}$/)
      .nullable()
      .optional(),
    deployed_at: z
      .string()
      .regex(ISO_DATETIME_REGEX, "deployed_at must be an ISO-8601 datetime")
      .refine((v) => !Number.isNaN(Date.parse(v)), "deployed_at must be a valid date"),
  })
  .strict();

export type SupportReleaseRef = z.infer<typeof SupportReleaseRefSchema>;

export const SupportTenantRecordSchema = z
  .object({
    org_id: z.string().uuid(),
    product_id: z.string().uuid(),
    external_tenant_ref: SupportTenantHashSchema,
  })
  .strict();

export type SupportTenantRecord = z.infer<typeof SupportTenantRecordSchema>;

export const IdentityTokenClaimsSchema = z
  .object({
    v: z.literal(1),
    product: SupportProductSlugSchema,
    env: SupportEnvironmentSchema,
    sub: z
      .string()
      .regex(/^[A-Za-z0-9._:-]{1,128}$/, "sub must be a pseudonymized identifier (no PII/email)"),
    tenant: SupportTenantHashSchema,
    iat: z.number().int().positive(),
    exp: z.number().int().positive(),
    nonce: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
  })
  .strict()
  .superRefine((claims, ctx) => {
    if (claims.exp <= claims.iat) {
      ctx.addIssue({
        code: "custom",
        path: ["exp"],
        message: "exp must be greater than iat",
      });
    } else if (claims.exp - claims.iat > IDENTITY_TOKEN_MAX_TTL_SECONDS) {
      ctx.addIssue({
        code: "custom",
        path: ["exp"],
        message: "token lifetime must not exceed 900 seconds",
      });
    }
  });

export type IdentityTokenClaims = z.infer<typeof IdentityTokenClaimsSchema>;

export const IDENTITY_TOKEN_FAILURE_REASONS = [
  "malformed_token",
  "invalid_signature",
  "invalid_claims",
  "product_mismatch",
  "env_mismatch",
  "expired",
  "iat_in_future",
  "replayed_nonce",
] as const;

export type IdentityTokenFailureReason = (typeof IDENTITY_TOKEN_FAILURE_REASONS)[number];

export type VerifyIdentityTokenResult =
  | { readonly ok: true; readonly claims: IdentityTokenClaims }
  | { readonly ok: false; readonly reason: IdentityTokenFailureReason };

export interface VerifyIdentityTokenOptions {
  readonly secret: string | Uint8Array;
  readonly now: number;
  readonly expectedProduct: string;
  readonly expectedEnv: SupportEnvironment;
  readonly clockSkewSec?: number;
  readonly seenNonce?: ((nonce: string) => boolean) | ReadonlySet<string>;
}

/**
 * Exact scheme + host + port origin match. Fails closed for malformed origins,
 * wildcards, paths, userinfo, or prefix tricks.
 */
export function isOriginAllowed(origin: string, allowed: readonly string[]): boolean {
  if (!AllowedOriginSchema.safeParse(origin).success) {
    return false;
  }
  for (const entry of allowed) {
    if (AllowedOriginSchema.safeParse(entry).success && entry === origin) {
      return true;
    }
  }
  return false;
}

/**
 * Verifies a widget identity token (`base64url(payloadJSON).base64url(hmacSha256)`).
 * Signature is verified first using HMAC-SHA256 and `timingSafeEqual` with explicit length guard.
 */
export function verifyIdentityToken(
  token: string,
  options: VerifyIdentityTokenOptions,
): VerifyIdentityTokenResult {
  if (typeof token !== "string" || token.length === 0 || token.length > IDENTITY_TOKEN_MAX_BYTES) {
    return { ok: false, reason: "malformed_token" };
  }

  const secretLen =
    typeof options.secret === "string"
      ? Buffer.byteLength(options.secret, "utf8")
      : options.secret.byteLength;
  if (secretLen === 0) {
    return { ok: false, reason: "malformed_token" };
  }

  const parts = token.split(".");
  if (parts.length !== 2) {
    return { ok: false, reason: "malformed_token" };
  }
  const [payloadB64, sigB64] = parts as [string, string];
  if (
    !BASE64URL_SEGMENT_REGEX.test(payloadB64) ||
    !BASE64URL_SEGMENT_REGEX.test(sigB64)
  ) {
    return { ok: false, reason: "malformed_token" };
  }

  const actualSig = Buffer.from(sigB64, "base64url");
  const expectedSig = createHmac("sha256", options.secret).update(payloadB64, "utf8").digest();

  if (actualSig.length !== expectedSig.length) {
    return { ok: false, reason: "invalid_signature" };
  }
  if (!timingSafeEqual(actualSig, expectedSig)) {
    return { ok: false, reason: "invalid_signature" };
  }

  let parsedPayload: unknown;
  try {
    const jsonText = Buffer.from(payloadB64, "base64url").toString("utf8");
    parsedPayload = JSON.parse(jsonText);
  } catch {
    return { ok: false, reason: "malformed_token" };
  }

  const claimsResult = IdentityTokenClaimsSchema.safeParse(parsedPayload);
  if (!claimsResult.success) {
    return { ok: false, reason: "invalid_claims" };
  }
  const claims = claimsResult.data;

  if (claims.product !== options.expectedProduct) {
    return { ok: false, reason: "product_mismatch" };
  }
  if (claims.env !== options.expectedEnv) {
    return { ok: false, reason: "env_mismatch" };
  }

  const skew = options.clockSkewSec ?? DEFAULT_CLOCK_SKEW_SECONDS;
  if (
    !Number.isFinite(options.now) ||
    !Number.isFinite(skew) ||
    skew < 0 ||
    skew > MAX_CLOCK_SKEW_SECONDS
  ) {
    return { ok: false, reason: "invalid_claims" };
  }

  if (claims.iat > options.now + skew) {
    return { ok: false, reason: "iat_in_future" };
  }
  if (options.now >= claims.exp + skew) {
    return { ok: false, reason: "expired" };
  }

  if (options.seenNonce !== undefined) {
    const alreadySeen =
      typeof options.seenNonce === "function"
        ? options.seenNonce(claims.nonce)
        : options.seenNonce.has(claims.nonce);
    if (alreadySeen) {
      return { ok: false, reason: "replayed_nonce" };
    }
  }

  return { ok: true, claims };
}

export interface ResolveReleaseVersionResult {
  readonly release_version: string | null;
  readonly verified: boolean;
}

/**
 * Resolves a client-reported release_version against registered product releases.
 * Preserves the reported string (or null) and marks verified=false when unknown.
 */
export function resolveReleaseVersion(
  reported: string | null | undefined,
  knownReleases: readonly Pick<SupportReleaseRef, "release_version">[],
): ResolveReleaseVersionResult {
  if (reported === null || reported === undefined) {
    return { release_version: null, verified: false };
  }

  const isKnown =
    SupportSemverSchema.safeParse(reported).success &&
    knownReleases.some((release) => release.release_version === reported);

  return {
    release_version: reported,
    verified: isKnown,
  };
}

/**
 * Checks SDK version compatibility against supported major versions (fail-closed).
 */
export function isSdkVersionSupported(
  sdkVersion: string,
  supportedMajors: readonly number[] = SUPPORTED_SDK_MAJORS,
): boolean {
  if (!SupportSemverSchema.safeParse(sdkVersion).success) {
    return false;
  }
  const major = Number(sdkVersion.split(".")[0]);
  return Number.isInteger(major) && supportedMajors.includes(major);
}
