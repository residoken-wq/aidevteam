import { describe, expect, it } from "vitest";
import { DOCS_DRAFT_MODEL } from "@aidevteam/contracts";
import { loadConfig } from "../../src/config";

const baseEnv = {
  DATABASE_URL: "postgres://app@localhost:5432/aidevteam_dev",
  PUBLIC_BASE_URL: "https://cc.example.com",
  GITHUB_OAUTH_CLIENT_ID: "Iv1.testclientid",
  GITHUB_OAUTH_CLIENT_SECRET: "fake-client-secret-for-tests-only",
};

describe("Docs Draft config (P9-01B)", () => {
  it("exports expected constant DOCS_DRAFT_MODEL", () => {
    expect(DOCS_DRAFT_MODEL).toBe("claude-haiku-5-5");
  });

  it("DOCS_DRAFT_ENABLED defaults to false and is true only for exact 'true'", () => {
    expect(loadConfig(baseEnv).docsDraft?.enabled).toBe(false);
    expect(loadConfig({ ...baseEnv, DOCS_DRAFT_ENABLED: "" }).docsDraft?.enabled).toBe(false);
    expect(loadConfig({ ...baseEnv, DOCS_DRAFT_ENABLED: "false" }).docsDraft?.enabled).toBe(false);
    expect(loadConfig({ ...baseEnv, DOCS_DRAFT_ENABLED: "1" }).docsDraft?.enabled).toBe(false);
    expect(loadConfig({ ...baseEnv, DOCS_DRAFT_ENABLED: "TRUE" }).docsDraft?.enabled).toBe(false);
    expect(loadConfig({ ...baseEnv, DOCS_DRAFT_ENABLED: "true " }).docsDraft?.enabled).toBe(false);
    expect(loadConfig({ ...baseEnv, DOCS_DRAFT_ENABLED: "true" }).docsDraft?.enabled).toBe(true);
  });

  it("DOCS_DRAFT_MAX_TOKENS defaults to 4096 and enforces integer 256..8192", () => {
    expect(loadConfig(baseEnv).docsDraft?.maxTokens).toBe(4096);
    expect(loadConfig({ ...baseEnv, DOCS_DRAFT_MAX_TOKENS: "" }).docsDraft?.maxTokens).toBe(4096);
    expect(loadConfig({ ...baseEnv, DOCS_DRAFT_MAX_TOKENS: "256" }).docsDraft?.maxTokens).toBe(256);
    expect(loadConfig({ ...baseEnv, DOCS_DRAFT_MAX_TOKENS: "8192" }).docsDraft?.maxTokens).toBe(8192);
    expect(loadConfig({ ...baseEnv, DOCS_DRAFT_MAX_TOKENS: "2048" }).docsDraft?.maxTokens).toBe(2048);

    for (const invalid of ["255", "8193", "0", "-10", "4096.5", "abc"]) {
      expect(() =>
        loadConfig({ ...baseEnv, DOCS_DRAFT_MAX_TOKENS: invalid }),
      ).toThrow(/DOCS_DRAFT_MAX_TOKENS/);
    }
  });
});
