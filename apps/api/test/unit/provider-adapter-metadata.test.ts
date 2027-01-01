import type { CodingPatchProposal } from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { describe, expect, it } from "vitest";
import type { AppConfig } from "../../src/config";
import { ClaudeCodingAdapter } from "../../src/providers/claude-coding-adapter";
import { buildCodingAdapterRegistry } from "../../src/providers/coding-adapter-resolver";
import { GeminiCodingAdapter } from "../../src/providers/gemini-coding-adapter";
import {
  ADAPTER_CAPABILITIES,
  AdapterMetadataSchema,
  buildAdapterMetadata,
  type AdapterMetadata,
  type ProviderAdapter,
} from "../../src/providers/provider-adapter";

const fakePool = {
  async query() {
    return { rows: [], rowCount: 0 };
  },
} as unknown as Pool;

const fakeProposal: CodingPatchProposal = {
  summary: "Test",
  patch: ["--- a/a.ts", "+++ b/a.ts", "@@ -1,1 +1,1 @@", "-a", "+b"].join("\n"),
  touchedPaths: ["a.ts"],
  notes: [],
};

const fakeClaudeKey = ["sk", "-ant-", "test-", "0000000000"].join("");

function makeClaudeAdapter(): ClaudeCodingAdapter {
  const config = {
    claudeManager: { enabled: true, apiKey: fakeClaudeKey, monthlyBudgetUsd: 50 },
    defaultBudgetOrg: "org-test-a",
    providerSecretKek: { dir: null, currentVersion: 1 },
  } as Pick<AppConfig, "claudeManager" | "defaultBudgetOrg" | "providerSecretKek">;
  return new ClaudeCodingAdapter(fakePool, config);
}

function makeGeminiAdapter(): GeminiCodingAdapter {
  return new GeminiCodingAdapter(fakePool, {
    resolveKey: async () => null,
    monthlyBudgetUsd: 50,
  });
}

function makeFakeAdapter(metadata: AdapterMetadata): ProviderAdapter {
  return {
    metadata,
    proposePatch: async () => fakeProposal,
  };
}

describe("P4-01B ProviderAdapter metadata & registry validation", () => {
  it("ADAPTER_CAPABILITIES is a closed enum containing only implemented capabilities", () => {
    expect(ADAPTER_CAPABILITIES).toEqual(["propose_patch"]);
  });

  it("ClaudeCodingAdapter and GeminiCodingAdapter expose valid, deeply frozen metadata without secrets", () => {
    const claude = makeClaudeAdapter();
    const gemini = makeGeminiAdapter();

    expect(AdapterMetadataSchema.parse(claude.metadata)).toEqual({
      id: "anthropic-claude",
      provider: "anthropic",
      capabilities: ["propose_patch"],
      auth: { kind: "org_api_key", secretSource: "secret_ref" },
      license: {
        provider: "anthropic",
        termsUrl: "https://www.anthropic.com/legal/commercial-terms",
        approvedBy: "D-2026-11-30-13",
        accountBinding: "org_api_key",
      },
    });

    expect(AdapterMetadataSchema.parse(gemini.metadata)).toEqual({
      id: "google-gemini",
      provider: "google",
      capabilities: ["propose_patch"],
      auth: { kind: "org_api_key", secretSource: "secret_ref" },
      license: {
        provider: "google",
        termsUrl: "UNVERIFIED",
        approvedBy: "UNVERIFIED",
        accountBinding: "org_api_key",
      },
    });

    for (const adapter of [claude, gemini] as ProviderAdapter[]) {
      expect(Object.isFrozen(adapter.metadata)).toBe(true);
      expect(Object.isFrozen(adapter.metadata.capabilities)).toBe(true);
      expect(Object.isFrozen(adapter.metadata.auth)).toBe(true);
      expect(Object.isFrozen(adapter.metadata.license)).toBe(true);

      expect(() => {
        (adapter as unknown as { metadata: unknown }).metadata = {};
      }).toThrow(TypeError);
      expect(() => {
        (adapter.metadata as unknown as { id: string }).id = "tampered";
      }).toThrow(TypeError);
      expect(() => {
        (adapter.metadata.capabilities as string[]).push("propose_patch");
      }).toThrow(TypeError);
      expect(() => {
        (adapter.metadata.auth as unknown as { kind: string }).kind = "oauth";
      }).toThrow(TypeError);
      expect(() => {
        (adapter.metadata.license as unknown as { approvedBy: string }).approvedBy = "tampered";
      }).toThrow(TypeError);

      const serialized = JSON.stringify(adapter.metadata);
      expect(serialized).not.toContain(fakeClaudeKey);
      expect(serialized).not.toMatch(/\bsk-|\bAIza|\bdb:|\benv:|\bfile:/);
    }
  });

  it("buildCodingAdapterRegistry accepts valid Claude and Gemini adapters", () => {
    const claude = makeClaudeAdapter();
    const gemini = makeGeminiAdapter();

    const anthropicOnly = buildCodingAdapterRegistry({ anthropic: claude });
    expect(anthropicOnly.anthropic).toBe(claude);
    expect(anthropicOnly.google).toBeUndefined();
    expect(Object.isFrozen(anthropicOnly)).toBe(true);

    const both = buildCodingAdapterRegistry({ anthropic: claude, gemini });
    expect(both.anthropic).toBe(claude);
    expect(both.google).toBe(gemini);
    expect(Object.isFrozen(both)).toBe(true);
  });

  it("buildCodingAdapterRegistry fails closed when metadata.provider mismatches registry key", () => {
    const claude = makeClaudeAdapter();
    const gemini = makeGeminiAdapter();

    expect(() => buildCodingAdapterRegistry({ anthropic: gemini })).toThrow(/provider/i);
    expect(() => buildCodingAdapterRegistry({ anthropic: claude, gemini: claude })).toThrow(/provider/i);
  });

  it("buildCodingAdapterRegistry fails closed when propose_patch capability is missing", () => {
    const claude = makeClaudeAdapter();
    const noCapAnthropic = makeFakeAdapter(
      buildAdapterMetadata({
        id: "fake-anthropic",
        provider: "anthropic",
        capabilities: [],
        auth: { kind: "org_api_key", secretSource: "secret_ref" },
        license: {
          provider: "anthropic",
          termsUrl: "UNVERIFIED",
          approvedBy: "UNVERIFIED",
          accountBinding: "org_api_key",
        },
      }),
    );
    const noCapGemini = makeFakeAdapter(
      buildAdapterMetadata({
        id: "fake-gemini",
        provider: "google",
        capabilities: [],
        auth: { kind: "org_api_key", secretSource: "secret_ref" },
        license: {
          provider: "google",
          termsUrl: "UNVERIFIED",
          approvedBy: "UNVERIFIED",
          accountBinding: "org_api_key",
        },
      }),
    );

    expect(() => buildCodingAdapterRegistry({ anthropic: noCapAnthropic })).toThrow(/propose_patch/);
    expect(() => buildCodingAdapterRegistry({ anthropic: claude, gemini: noCapGemini })).toThrow(/propose_patch/);
  });

  it.each([
    ["missing metadata", undefined],
    ["empty id", { id: "" }],
    ["unknown capability", { capabilities: ["exec_shell"] }],
    ["invalid auth kind", { auth: { kind: "oauth", secretSource: "secret_ref" } }],
    ["invalid secretSource", { auth: { kind: "org_api_key", secretSource: "env" } }],
    ["http termsUrl", { license: { provider: "anthropic", termsUrl: "http://example.com", approvedBy: "D-2026-11-30-13", accountBinding: "org_api_key" } }],
    ["empty approvedBy", { license: { provider: "anthropic", termsUrl: "UNVERIFIED", approvedBy: "", accountBinding: "org_api_key" } }],
    ["extra secret field", { apiKey: fakeClaudeKey }],
  ])("buildCodingAdapterRegistry fails closed on invalid metadata (%s)", (_label, override) => {
    const claude = makeClaudeAdapter();
    const badMetadata = override === undefined ? undefined : { ...claude.metadata, ...override };
    const badAdapter = {
      metadata: badMetadata,
      proposePatch: async () => fakeProposal,
    } as unknown as ProviderAdapter;
    expect(() => buildCodingAdapterRegistry({ anthropic: badAdapter })).toThrow(/metadata/i);

    if (override !== undefined) {
      const badGemini = {
        metadata: { ...claude.metadata, provider: "google", ...override },
        proposePatch: async () => fakeProposal,
      } as unknown as ProviderAdapter;
      expect(() => buildCodingAdapterRegistry({ anthropic: claude, gemini: badGemini })).toThrow(/metadata/i);
    }
  });
});
