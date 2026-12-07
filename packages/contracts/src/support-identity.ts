import { createHmac, timingSafeEqual } from "node:crypto";
import {
  DEFAULT_CLOCK_SKEW_SECONDS,
  IDENTITY_TOKEN_MAX_BYTES,
  IdentityTokenClaimsSchema,
  MAX_CLOCK_SKEW_SECONDS,
  type IdentityTokenClaims,
  type SupportEnvironment,
} from "./support-registry";

/**
 * Server-only widget identity token verification (P8-01, ADR-006).
 * Imports node:crypto, so it is deliberately NOT re-exported from the contracts barrel (index.ts),
 * which is also bundled into browser code. Server code imports it via
 * `@aidevteam/contracts/dist/support-identity`.
 */

const BASE64URL_SEGMENT_REGEX = /^[A-Za-z0-9_-]+$/;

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
