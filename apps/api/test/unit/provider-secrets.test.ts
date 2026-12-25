import { describe, expect, it } from "vitest";
import {
  MAX_PROVIDER_API_KEY_LENGTH,
  MIN_PROVIDER_API_KEY_LENGTH,
  validateProviderApiKey,
} from "../../src/providers/provider-secrets";

describe("validateProviderApiKey (SEC-1)", () => {
  it("accepts printable ASCII keys within length bounds without enforcing a vendor prefix (UNVERIFIED)", () => {
    const valid1 = ["sk", "ant", "test"].join("-") + "-" + "A1b2C3d4E5f6G7h8";
    const valid2 = "custom_provider_key_" + "9".repeat(12);
    expect(() => validateProviderApiKey(valid1)).not.toThrow();
    expect(() => validateProviderApiKey(valid2)).not.toThrow();
    expect(() => validateProviderApiKey("x".repeat(MIN_PROVIDER_API_KEY_LENGTH))).not.toThrow();
    expect(() => validateProviderApiKey("x".repeat(MAX_PROVIDER_API_KEY_LENGTH))).not.toThrow();
  });

  it("rejects short, overly long, whitespace, or control-character keys without echoing input", () => {
    const badValues = [
      "",
      "short-key",
      "x".repeat(MIN_PROVIDER_API_KEY_LENGTH - 1),
      "x".repeat(MAX_PROVIDER_API_KEY_LENGTH + 1),
      " " + "x".repeat(20),
      "x".repeat(20) + " ",
      "x".repeat(10) + " " + "y".repeat(10),
      "x".repeat(10) + "\n" + "y".repeat(10),
      "x".repeat(10) + "\t" + "y".repeat(10),
      "x".repeat(10) + "\x00" + "y".repeat(10),
      "x".repeat(10) + "\x1f" + "y".repeat(10),
      "x".repeat(10) + "\x7f" + "y".repeat(10),
    ];

    for (const bad of badValues) {
      let caught: unknown;
      try {
        validateProviderApiKey(bad);
      } catch (err) {
        caught = err;
      }
      expect(caught).toMatchObject({ code: "invalid_api_key", message: "invalid_api_key" });
      if (bad.length > 0) {
        expect((caught as Error).message).not.toContain(bad);
      }
    }
  });
});
