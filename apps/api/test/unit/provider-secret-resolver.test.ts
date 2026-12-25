import { describe, expect, it } from "vitest";
import {
  isAnthropicSecretRefAllowed,
  readAnthropicSecretRef,
} from "../../src/providers/provider-secret-resolver";

const fakeTestKey = (suffix: string) => ["sk", "-ant-test-fake-", suffix].join("");

describe("provider-secret-resolver (MO-06, ADR-007, ADR-010 §2.2)", () => {
  it("resolves env:AIDEV_SECRET_ANTHROPIC_<NAME> and file:/run/secrets/anthropic-<name> without caching", () => {
    const k1 = fakeTestKey("0001");
    const k2 = fakeTestKey("0002");
    const env: NodeJS.ProcessEnv = { AIDEV_SECRET_ANTHROPIC_ORG_A: k1 };

    expect(readAnthropicSecretRef("env:AIDEV_SECRET_ANTHROPIC_ORG_A", { env })).toBe(k1);

    // Mutating env reflects immediately (no cache)
    env.AIDEV_SECRET_ANTHROPIC_ORG_A = k2;
    expect(readAnthropicSecretRef("env:AIDEV_SECRET_ANTHROPIC_ORG_A", { env })).toBe(k2);

    delete env.AIDEV_SECRET_ANTHROPIC_ORG_A;
    expect(readAnthropicSecretRef("env:AIDEV_SECRET_ANTHROPIC_ORG_A", { env })).toBeNull();

    // File ref trims trailing newline
    const fileVal = readAnthropicSecretRef("file:/run/secrets/anthropic-org-a-01", {
      readFile: (filePath) => {
        expect(filePath).toBe("/run/secrets/anthropic-org-a-01");
        return `${k1}\n`;
      },
    });
    expect(fileVal).toBe(k1);
  });

  it("fails closed for refs outside allowlist, traversal, missing files, or blank values", () => {
    const env: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      DATABASE_URL: "postgres://unused",
      ANTHROPIC_API_KEY: fakeTestKey("default"),
      AIDEV_SECRET_OTHER: fakeTestKey("other"),
      AIDEV_SECRET_SUPPORT_DEMO: fakeTestKey("support"),
      AIDEV_SECRET_ANTHROPIC_EMPTY: "   ",
    };

    const disallowedRefs = [
      "env:PATH",
      "env:DATABASE_URL",
      "env:ANTHROPIC_API_KEY",
      "env:AIDEV_SECRET_OTHER",
      "env:AIDEV_SECRET_SUPPORT_DEMO",
      "env:AIDEV_SECRET_ANTHROPIC_",
      "env:AIDEV_SECRET_ANTHROPIC_bad",
      "file:/etc/passwd",
      "file:/run/secrets/anthropic-../x",
      "file:/run/secrets/anthropic-sub/key",
      "file:/run/secrets/anthropic-UPPER",
      "file:/run/secrets/anthropic-key.txt",
      "file:/run/secrets/anthropic-",
      "file:/run/secrets/github-app.pem",
      fakeTestKey("plaintext"),
      "",
    ];

    for (const ref of disallowedRefs) {
      expect(isAnthropicSecretRefAllowed(ref)).toBe(false);
      expect(
        readAnthropicSecretRef(ref, {
          env,
          readFile: () => fakeTestKey("should-not-read"),
        }),
      ).toBeNull();
    }

    expect(readAnthropicSecretRef("env:AIDEV_SECRET_ANTHROPIC_EMPTY", { env })).toBeNull();
    expect(readAnthropicSecretRef("env:AIDEV_SECRET_ANTHROPIC_MISSING", { env })).toBeNull();
    expect(
      readAnthropicSecretRef("file:/run/secrets/anthropic-missing", {
        readFile: () => {
          throw new Error("ENOENT: /run/secrets/anthropic-missing");
        },
      }),
    ).toBeNull();
    expect(
      readAnthropicSecretRef("file:/run/secrets/anthropic-empty", {
        readFile: () => "\n\r\n",
      }),
    ).toBeNull();

    // db:<uuid> is allowed in isAnthropicSecretRefAllowed (resolved via DB pool), not by sync readAnthropicSecretRef
    const dbRef = "db:11111111-2222-4333-8444-555555555555";
    expect(isAnthropicSecretRefAllowed(dbRef)).toBe(true);
    expect(readAnthropicSecretRef(dbRef, { env })).toBeNull();
  });
});
