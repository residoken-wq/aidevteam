import { describe, expect, it } from "vitest";
import { isLikelySecretValue, SECRET_LIKE_CLIENT_WARNING, validateSecretRefClient } from "./secret-ref-hint";

// Construct test values at runtime so no secret-like literal appears in source.
const makeToken = (parts: string[], tail = "TestValue1234567890abcd"): string => parts.join("") + tail;

describe("secret-ref-hint", () => {
  it("detects common API key prefixes constructed at runtime", () => {
    const samples = [
      makeToken(["sk-", "ant-", "api03-"]),
      makeToken(["sk-", "proj-"]),
      makeToken(["gh", "p_"], "1234567890abcdefghij"),
      makeToken(["github_", "pat_"], "1234567890abcdefghij"),
      makeToken(["xox", "b-"], "1234567890-abcdef"),
      makeToken(["AI", "za"], "SyFakeKeyForUnitTest123456789012345"),
      makeToken(["AK", "IA"], "1234567890ABCDEF"),
      makeToken(["-----BEGIN ", "PRIVATE KEY-----"], "\nfake\n"),
    ];
    for (const s of samples) {
      expect(isLikelySecretValue(s), `expected secret detection for prefix ${s.slice(0, 6)}`).toBe(true);
      expect(validateSecretRefClient(s)).toBe(SECRET_LIKE_CLIENT_WARNING);
    }
  });

  it("detects high-entropy long single tokens via contracts looksLikeSecret", () => {
    const longMixed = ["AbcDef12", "GhiJkl34", "MnoPqr56", "StuVwx78"].join("");
    expect(isLikelySecretValue(longMixed)).toBe(true);
    expect(validateSecretRefClient(longMixed)).toContain("Đây có vẻ là giá trị secret, không phải tham chiếu");
  });

  it("allows valid secret_ref forms and ordinary non-secret strings", () => {
    expect(isLikelySecretValue("env:AIDEV_SECRET_CLAUDE_MAIN")).toBe(false);
    expect(isLikelySecretValue("file:/run/secrets/claude-main")).toBe(false);
    expect(isLikelySecretValue("  env:AIDEV_SECRET_OPENAI  ")).toBe(false);
    expect(validateSecretRefClient("env:AIDEV_SECRET_CLAUDE_MAIN")).toBeNull();
    expect(validateSecretRefClient("file:/run/secrets/claude-main")).toBeNull();
  });
});
