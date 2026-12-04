import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GithubAppJwtError, GithubAppJwtSigner, signAppJwt } from "../../src/github/client/app-jwt";

describe("GithubAppJwtSigner / signAppJwt (AC-1)", () => {
  it("signs an RS256 JWT verifiable by the corresponding RSA public key with expected claims", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });

    const nowMs = 1_796_140_800_000; // 2026-12-01T16:00:00Z
    const nowSec = Math.floor(nowMs / 1000);
    const token = signAppJwt({
      appId: 6002521,
      privateKey,
      nowMs,
    });

    const parts = token.split(".");
    expect(parts).toHaveLength(3);

    const header = JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8")) as Record<string, unknown>;
    const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as Record<string, unknown>;

    expect(header).toEqual({ alg: "RS256", typ: "JWT" });
    expect(payload.iss).toBe(6002521);
    expect(payload.iat).toBe(nowSec - 60);
    expect(payload.exp).toBe(nowSec + 9 * 60);
    expect((payload.exp as number) - nowSec).toBeLessThanOrEqual(10 * 60);

    const signingInput = Buffer.from(`${parts[0]!}.${parts[1]!}`, "utf8");
    const signature = Buffer.from(parts[2]!, "base64url");
    const ok = verify("RSA-SHA256", signingInput, createPublicKey(publicKey), signature);
    expect(ok).toBe(true);
  });

  it("throws a clear error without leaking key material when private key is malformed or non-RSA", () => {
    const header = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
    const footer = ["-----END", "PRIVATE KEY-----"].join(" ");
    const badKey = `${header}\nNOT_A_REAL_KEY_MATERIAL_SECRET_XYZ\n${footer}`;
    try {
      new GithubAppJwtSigner(6002521, badKey);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(GithubAppJwtError);
      const msg = (err as Error).message;
      expect(msg).toMatch(/private key/i);
      expect(msg).not.toContain("NOT_A_REAL_KEY_MATERIAL_SECRET_XYZ");
      expect(msg).not.toContain("BEGIN PRIVATE KEY");
    }

    const ec = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    expect(() => new GithubAppJwtSigner(6002521, ec.privateKey)).toThrow(GithubAppJwtError);
  });
});
