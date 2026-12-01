import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyGithubSignature } from "../../src/github/signature";

const FAKE_SECRET = "fake-webhook-secret-for-unit-tests-only-32chars";

function sign(body: Buffer | string, secret: string = FAKE_SECRET): string {
  const buf = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  return `sha256=${createHmac("sha256", secret).update(buf).digest("hex")}`;
}

describe("verifyGithubSignature (AC-2)", () => {
  it("returns true for a valid HMAC-SHA256 signature on exact raw bytes", () => {
    const raw = Buffer.from('{"zen":"Keep it logically awesome.","hook_id":1}', "utf8");
    expect(verifyGithubSignature(raw, sign(raw), FAKE_SECRET)).toBe(true);
  });

  it("returns false when body is modified by 1 byte", () => {
    const raw = Buffer.from('{"zen":"Keep it logically awesome.","hook_id":1}', "utf8");
    const sig = sign(raw);
    const tampered = Buffer.from(raw);
    tampered[tampered.length - 2] = "2".charCodeAt(0);
    expect(verifyGithubSignature(tampered, sig, FAKE_SECRET)).toBe(false);
  });

  it("returns false when secret is wrong", () => {
    const raw = Buffer.from('{"action":"opened"}', "utf8");
    const sig = sign(raw, FAKE_SECRET);
    expect(verifyGithubSignature(raw, sig, "different-fake-webhook-secret-32chars!!")).toBe(false);
  });

  it("returns false without throwing for malformed, missing, uppercase, or wrong-length signatures", () => {
    const raw = Buffer.from('{"ok":true}', "utf8");
    const validHex = createHmac("sha256", FAKE_SECRET).update(raw).digest("hex");

    expect(verifyGithubSignature(raw, undefined, FAKE_SECRET)).toBe(false);
    expect(verifyGithubSignature(raw, "", FAKE_SECRET)).toBe(false);
    expect(verifyGithubSignature(raw, validHex, FAKE_SECRET)).toBe(false); // missing sha256=
    expect(verifyGithubSignature(raw, `sha256=${validHex.toUpperCase()}`, FAKE_SECRET)).toBe(false); // uppercase
    expect(verifyGithubSignature(raw, `sha256=${validHex.slice(0, 63)}`, FAKE_SECRET)).toBe(false); // too short
    expect(verifyGithubSignature(raw, `sha256=${validHex}0`, FAKE_SECRET)).toBe(false); // too long
    expect(verifyGithubSignature(raw, `sha256=${"g".repeat(64)}`, FAKE_SECRET)).toBe(false); // non-hex
    expect(verifyGithubSignature(raw, sign(raw), "")).toBe(false); // empty secret
  });
});
