import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AllowedOriginSchema,
  IdentityTokenClaimsSchema,
  SupportEnvironmentSchema,
  SupportProductRegistryEntrySchema,
  SupportProductSlugSchema,
  SupportReleaseRefSchema,
  isOriginAllowed,
  isSdkVersionSupported,
  resolveReleaseVersion,
} from "./support-registry";
import { IDENTITY_TOKEN_FAILURE_REASONS, verifyIdentityToken } from "./support-identity";
import * as barrel from "./index";

function signTestToken(
  payload: Record<string, unknown>,
  secret: string | Uint8Array,
): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigB64 = createHmac("sha256", secret).update(payloadB64, "utf8").digest("base64url");
  return `${payloadB64}.${sigB64}`;
}

function makeRuntimeSecret(): Buffer {
  return randomBytes(32);
}

const SAMPLE_TENANT_HASH =
  "a3f1b2c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f80";
const SAMPLE_TARGET_SHA = "0123456789abcdef0123456789abcdef01234567";
const SAMPLE_MANIFEST_DIGEST = `sha256:${"f".repeat(64)}`;

describe("support-registry schemas", () => {
  it("validates product slug and environment", () => {
    expect(SupportProductSlugSchema.safeParse("demo-erp").success).toBe(true);
    expect(SupportProductSlugSchema.safeParse("demo-lms").success).toBe(true);
    expect(SupportProductSlugSchema.safeParse("Demo_ERP").success).toBe(false);
    expect(SupportProductSlugSchema.safeParse("a").success).toBe(false);

    expect(SupportEnvironmentSchema.safeParse("staging").success).toBe(true);
    expect(SupportEnvironmentSchema.safeParse("production").success).toBe(true);
    expect(SupportEnvironmentSchema.safeParse("dev").success).toBe(false);
  });

  it("validates AllowedOriginSchema strictly", () => {
    expect(AllowedOriginSchema.safeParse("https://app.example.com").success).toBe(true);
    expect(AllowedOriginSchema.safeParse("https://app.example.com:8443").success).toBe(true);
    expect(AllowedOriginSchema.safeParse("http://localhost:3000").success).toBe(true);
    expect(AllowedOriginSchema.safeParse("http://127.0.0.1:8080").success).toBe(true);

    expect(AllowedOriginSchema.safeParse("http://app.example.com").success).toBe(false);
    expect(AllowedOriginSchema.safeParse("https://*.example.com").success).toBe(false);
    expect(AllowedOriginSchema.safeParse("https://user@app.example.com").success).toBe(false);
    expect(AllowedOriginSchema.safeParse("https://app.example.com/path").success).toBe(false);
    expect(AllowedOriginSchema.safeParse("https://app.example.com/").success).toBe(false);
    expect(AllowedOriginSchema.safeParse("https://app.example.com?q=1").success).toBe(false);
    expect(AllowedOriginSchema.safeParse("https://app.example.com#hash").success).toBe(false);
    expect(AllowedOriginSchema.safeParse("https://app.example.com\u0000").success).toBe(false);
    expect(AllowedOriginSchema.safeParse("https://app\u0000.example.com").success).toBe(false);
  });

  it("validates SupportProductRegistryEntrySchema and rejects plaintext secret or extra keys", () => {
    const validEntry = {
      org_id: "11111111-1111-4111-8111-111111111111",
      project_id: "22222222-2222-4222-8222-222222222222",
      product_slug: "demo-erp",
      display_name: "Demo ERP",
      status: "active",
      environment: "production",
      allowed_origins: ["https://app.example.com"],
      publishable_key_id: "pk_prd_demoerp_0001",
      identity_verification_secret_ref: "env:AIDEV_SECRET_DEMO_ERP_PROD",
    };

    expect(SupportProductRegistryEntrySchema.safeParse(validEntry).success).toBe(true);

    expect(
      SupportProductRegistryEntrySchema.safeParse({
        ...validEntry,
        identity_verification_secret_ref: "not-a-valid-ref",
      }).success,
    ).toBe(false);

    expect(
      SupportProductRegistryEntrySchema.safeParse({
        ...validEntry,
        extra_field: true,
      }).success,
    ).toBe(false);
  });

  it("validates SupportReleaseRefSchema", () => {
    expect(
      SupportReleaseRefSchema.safeParse({
        release_version: "1.4.0",
        target_sha: SAMPLE_TARGET_SHA,
        release_manifest_digest: SAMPLE_MANIFEST_DIGEST,
        deployed_at: "2026-12-07T06:00:00Z",
      }).success,
    ).toBe(true);

    expect(
      SupportReleaseRefSchema.safeParse({
        release_version: "1.4.0-rc.1",
        target_sha: SAMPLE_TARGET_SHA,
        release_manifest_digest: null,
        deployed_at: "2026-12-07T06:00:00Z",
      }).success,
    ).toBe(true);

    expect(
      SupportReleaseRefSchema.safeParse({
        release_version: "v1.4.0",
        target_sha: SAMPLE_TARGET_SHA,
        deployed_at: "2026-12-07T06:00:00Z",
      }).success,
    ).toBe(false);
  });

  it("enforces strict IdentityTokenClaimsSchema with no PII and max 900s lifetime", () => {
    const base = {
      v: 1,
      product: "demo-lms",
      env: "staging",
      sub: "usr_pseudo_001",
      tenant: SAMPLE_TENANT_HASH,
      iat: 1_796_600_000,
      exp: 1_796_600_600,
      nonce: "nonce_demo_00000001",
    };

    expect(IdentityTokenClaimsSchema.safeParse(base).success).toBe(true);
    expect(IdentityTokenClaimsSchema.safeParse({ ...base, email: "u01@example.com" }).success).toBe(
      false,
    );
    expect(IdentityTokenClaimsSchema.safeParse({ ...base, name: "Học viên Test 01" }).success).toBe(
      false,
    );
    expect(IdentityTokenClaimsSchema.safeParse({ ...base, phone: "0900000001" }).success).toBe(
      false,
    );
    expect(
      IdentityTokenClaimsSchema.safeParse({ ...base, exp: base.iat + 901 }).success,
    ).toBe(false);
    expect(
      IdentityTokenClaimsSchema.safeParse({ ...base, tenant: "Acme Corp" }).success,
    ).toBe(false);
  });
});

describe("isOriginAllowed", () => {
  const allowed = ["https://app.example.com", "http://localhost:3000"];

  it("matches exact origin and rejects prefix/path/scheme/wildcard/userinfo tricks", () => {
    expect(isOriginAllowed("https://app.example.com", allowed)).toBe(true);
    expect(isOriginAllowed("http://localhost:3000", allowed)).toBe(true);

    expect(isOriginAllowed("https://app.example.com.evil.test", allowed)).toBe(false);
    expect(isOriginAllowed("https://evil.test/app.example.com", allowed)).toBe(false);
    expect(isOriginAllowed("http://app.example.com", allowed)).toBe(false);
    expect(isOriginAllowed("https://*.example.com", allowed)).toBe(false);
    expect(isOriginAllowed("https://user@app.example.com", allowed)).toBe(false);
    expect(isOriginAllowed("https://app.example.com/", allowed)).toBe(false);
  });
});

describe("verifyIdentityToken", () => {
  const now = 1_796_600_100;
  const baseClaims = {
    v: 1,
    product: "demo-erp",
    env: "production",
    sub: "usr_pseudo_9001",
    tenant: SAMPLE_TENANT_HASH,
    iat: now - 30,
    exp: now + 300,
    nonce: "nonce_valid_00000001",
  };

  it("accepts a valid token", () => {
    const secret = makeRuntimeSecret();
    const token = signTestToken(baseClaims, secret);
    const seen = new Set<string>();

    const res = verifyIdentityToken(token, {
      secret,
      now,
      expectedProduct: "demo-erp",
      expectedEnv: "production",
      clockSkewSec: 30,
      seenNonce: seen,
    });

    expect(res).toEqual({ ok: true, claims: baseClaims });
  });

  it("rejects malformed tokens", () => {
    const secret = makeRuntimeSecret();
    for (const bad of ["", "abc", "a.b.c", "not-base64!.sig", "eyJ.abc"]) {
      const res = verifyIdentityToken(bad, {
        secret,
        now,
        expectedProduct: "demo-erp",
        expectedEnv: "production",
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(["malformed_token", "invalid_signature"]).toContain(res.reason);
      }
    }
  });

  it("rejects wrong signature including tampered length without throwing", () => {
    const secret = makeRuntimeSecret();
    const token = signTestToken(baseClaims, secret);
    const [payloadB64, sigB64] = token.split(".") as [string, string];

    const wrongSecretToken = signTestToken(baseClaims, makeRuntimeSecret());
    expect(
      verifyIdentityToken(wrongSecretToken, {
        secret,
        now,
        expectedProduct: "demo-erp",
        expectedEnv: "production",
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });

    // Same-length flipped first char (always changes byte 0 of the 32-byte HMAC)
    const flippedFirst = sigB64.startsWith("A")
      ? `B${sigB64.slice(1)}`
      : `A${sigB64.slice(1)}`;
    expect(
      verifyIdentityToken(`${payloadB64}.${flippedFirst}`, {
        secret,
        now,
        expectedProduct: "demo-erp",
        expectedEnv: "production",
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });

    // Truncated signature length (catches missing length guard before timingSafeEqual)
    expect(
      verifyIdentityToken(`${payloadB64}.${sigB64.slice(0, 10)}`, {
        secret,
        now,
        expectedProduct: "demo-erp",
        expectedEnv: "production",
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });

    // Overlong signature length
    expect(
      verifyIdentityToken(`${payloadB64}.${sigB64}AAAA`, {
        secret,
        now,
        expectedProduct: "demo-erp",
        expectedEnv: "production",
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });
  });

  it("rejects expired token, future iat, product/env mismatch, replayed nonce, >900s ttl, and PII claims with exact reason", () => {
    const secret = makeRuntimeSecret();

    // Expired beyond clockSkewSec
    const expiredToken = signTestToken({ ...baseClaims, iat: now - 400, exp: now - 31 }, secret);
    expect(
      verifyIdentityToken(expiredToken, {
        secret,
        now,
        expectedProduct: "demo-erp",
        expectedEnv: "production",
        clockSkewSec: 30,
      }),
    ).toEqual({ ok: false, reason: "expired" });

    // iat in the future beyond clockSkewSec
    const futureToken = signTestToken({ ...baseClaims, iat: now + 31, exp: now + 300 }, secret);
    expect(
      verifyIdentityToken(futureToken, {
        secret,
        now,
        expectedProduct: "demo-erp",
        expectedEnv: "production",
        clockSkewSec: 30,
      }),
    ).toEqual({ ok: false, reason: "iat_in_future" });

    // product mismatch
    const wrongProductToken = signTestToken({ ...baseClaims, product: "demo-lms" }, secret);
    expect(
      verifyIdentityToken(wrongProductToken, {
        secret,
        now,
        expectedProduct: "demo-erp",
        expectedEnv: "production",
      }),
    ).toEqual({ ok: false, reason: "product_mismatch" });

    // env mismatch
    const wrongEnvToken = signTestToken({ ...baseClaims, env: "staging" }, secret);
    expect(
      verifyIdentityToken(wrongEnvToken, {
        secret,
        now,
        expectedProduct: "demo-erp",
        expectedEnv: "production",
      }),
    ).toEqual({ ok: false, reason: "env_mismatch" });

    // replayed nonce
    const seen = new Set<string>([baseClaims.nonce]);
    const replayedToken = signTestToken(baseClaims, secret);
    expect(
      verifyIdentityToken(replayedToken, {
        secret,
        now,
        expectedProduct: "demo-erp",
        expectedEnv: "production",
        seenNonce: seen,
      }),
    ).toEqual({ ok: false, reason: "replayed_nonce" });

    // exp - iat > 900
    const longLivedToken = signTestToken(
      { ...baseClaims, iat: now, exp: now + 901 },
      secret,
    );
    expect(
      verifyIdentityToken(longLivedToken, {
        secret,
        now,
        expectedProduct: "demo-erp",
        expectedEnv: "production",
      }),
    ).toEqual({ ok: false, reason: "invalid_claims" });

    // PII claim (email)
    const piiToken = signTestToken(
      { ...baseClaims, email: "student01@example.com" },
      secret,
    );
    expect(
      verifyIdentityToken(piiToken, {
        secret,
        now,
        expectedProduct: "demo-erp",
        expectedEnv: "production",
      }),
    ).toEqual({ ok: false, reason: "invalid_claims" });

    expect(IDENTITY_TOKEN_FAILURE_REASONS.length).toBeGreaterThanOrEqual(7);
  });
});

describe("resolveReleaseVersion & SDK compatibility", () => {
  const known = [
    {
      release_version: "1.4.0",
      target_sha: SAMPLE_TARGET_SHA,
      release_manifest_digest: SAMPLE_MANIFEST_DIGEST,
      deployed_at: "2026-12-07T06:00:00Z",
    },
  ];

  it("marks known version as verified and preserves unknown or null as unverified", () => {
    expect(resolveReleaseVersion("1.4.0", known)).toEqual({
      release_version: "1.4.0",
      verified: true,
    });

    expect(resolveReleaseVersion("9.9.9-custom", known)).toEqual({
      release_version: "9.9.9-custom",
      verified: false,
    });

    expect(resolveReleaseVersion(null, known)).toEqual({
      release_version: null,
      verified: false,
    });
  });

  it("checks SDK major compatibility fail-closed", () => {
    expect(isSdkVersionSupported("1.2.3", [1])).toBe(true);
    expect(isSdkVersionSupported("2.0.0", [1])).toBe(false);
    expect(isSdkVersionSupported("not-semver", [1])).toBe(false);
  });
});

describe("bundle safety", () => {
  it("barrel does not re-export node:crypto-based identity verification", () => {
    expect("verifyIdentityToken" in barrel).toBe(false);
    expect("isOriginAllowed" in barrel).toBe(true);
  });
});

describe("signature comparison is constant-time (static guard)", () => {
  // Behavioural tests cannot tell `===` from timingSafeEqual (same result, different timing),
  // so this guard inspects the source of the server-only verifier.
  const src = readFileSync(path.join(__dirname, "support-identity.ts"), "utf8");
  it("compares HMAC bytes with timingSafeEqual after an explicit length check", () => {
    expect(src).toMatch(/timingSafeEqual\(actualSig, expectedSig\)/);
    expect(src).toMatch(/actualSig\.length !== expectedSig\.length/);
  });
  it("never compares signatures with == / === / != / !==", () => {
    const sigCompare = /(actualSig|expectedSig|sigB64)[^\n;]*[!=]==?[^\n;]*(actualSig|expectedSig|sigB64)/g;
    const offending = (src.match(sigCompare) ?? []).filter(
      (m) => m !== "actualSig.length !== expectedSig",
    );
    expect(offending).toEqual([]);
  });
});
