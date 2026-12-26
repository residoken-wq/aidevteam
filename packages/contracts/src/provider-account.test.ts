import { describe, expect, it } from "vitest";
import {
  LicenseStatusSchema,
  ProviderAccountCreateSchema,
  ProviderAccountLicenseChangeSchema,
  ProviderAccountSchema,
  ProviderAccountSecretClearResponseSchema,
  ProviderAccountSecretSetResponseSchema,
  ProviderAccountSecretSetSchema,
  ProviderAccountUpdateSchema,
  ProviderAccountUsageModeChangeSchema,
  SecretRefStatusSchema,
} from "./provider-account";

const FAKE_KEY = ["sk", "-ant-", "api03-FAKEfakeFAKEfakeFAKEfake"].join("");
const valid = { slug: "claude-main", name: "Claude main", provider: "anthropic" };

describe("ProviderAccountCreateSchema", () => {
  it("accepts a provider account without secretRef", () => {
    expect(ProviderAccountCreateSchema.parse(valid)).toEqual(valid);
  });

  it.each([
    { provider: "aws" },
    { secretRef: "env:AIDEV_SECRET_CLAUDE_MAIN" },
    { secretRef: FAKE_KEY },
    { orgId: "x" },
    { apiKey: FAKE_KEY },
    { licenseStatus: "approved" },
    { usageMode: "api" },
  ])("rejects %j", (extra) => {
    expect(ProviderAccountCreateSchema.safeParse({ ...valid, ...extra }).success).toBe(false);
  });
});

describe("providers", () => {
  it.each(["anthropic", "openai", "google", "github", "other"])("accepts %s", (provider) => {
    expect(ProviderAccountCreateSchema.safeParse({ ...valid, provider }).success).toBe(true);
  });
});

describe("ProviderAccountUpdateSchema", () => {
  it("allows updating name and description, but rejects secretRef, provider, slug, or empty updates", () => {
    expect(ProviderAccountUpdateSchema.parse({ name: "Claude New" })).toEqual({ name: "Claude New" });
    expect(ProviderAccountUpdateSchema.parse({ description: null })).toEqual({ description: null });
    expect(ProviderAccountUpdateSchema.safeParse({ secretRef: "file:/run/secrets/claude-new" }).success).toBe(false);
    expect(ProviderAccountUpdateSchema.safeParse({ provider: "google" }).success).toBe(false);
    expect(ProviderAccountUpdateSchema.safeParse({ slug: "x-y" }).success).toBe(false);
    expect(ProviderAccountUpdateSchema.safeParse({ licenseStatus: "approved" }).success).toBe(false);
    expect(ProviderAccountUpdateSchema.safeParse({ usageMode: "api" }).success).toBe(false);
    expect(ProviderAccountUpdateSchema.safeParse({}).success).toBe(false);
  });
});

describe("LicenseStatus, SecretRefStatus, and ProviderAccountSchema (P2-09, MO-06b)", () => {
  it.each(["configured", "missing"])("SecretRefStatusSchema accepts %s", (status) => {
    expect(SecretRefStatusSchema.safeParse(status).success).toBe(true);
  });

  it.each(["env:AIDEV_SECRET_X", "ok", ""])("SecretRefStatusSchema rejects %s", (status) => {
    expect(SecretRefStatusSchema.safeParse(status).success).toBe(false);
  });

  it.each(["approved", "unverified", "prohibited"])("LicenseStatusSchema accepts %s", (status) => {
    expect(LicenseStatusSchema.safeParse(status).success).toBe(true);
  });

  it.each(["ok", "invalid", "", "ACTIVE"])("LicenseStatusSchema rejects %s", (status) => {
    expect(LicenseStatusSchema.safeParse(status).success).toBe(false);
  });

  it("ProviderAccountLicenseChangeSchema accepts valid license status", () => {
    expect(ProviderAccountLicenseChangeSchema.parse({ licenseStatus: "approved" })).toEqual({ licenseStatus: "approved" });
  });

  it.each([{ licenseStatus: "ok" }, { licenseStatus: "approved", orgId: "org-1" }, { licenseStatus: "approved", extra: true }, {}])(
    "ProviderAccountLicenseChangeSchema rejects %j (strict)",
    (input) => {
      expect(ProviderAccountLicenseChangeSchema.safeParse(input).success).toBe(false);
    },
  );

  it("ProviderAccountUsageModeChangeSchema accepts api/assisted and rejects invalid/extra fields (strict)", () => {
    expect(ProviderAccountUsageModeChangeSchema.parse({ usageMode: "api" })).toEqual({ usageMode: "api" });
    expect(ProviderAccountUsageModeChangeSchema.parse({ usageMode: "assisted" })).toEqual({ usageMode: "assisted" });
    for (const bad of [
      { usageMode: "subscription" },
      { usageMode: "api", orgId: "org-1" },
      { usageMode: "api", extra: true },
      {},
    ]) {
      expect(ProviderAccountUsageModeChangeSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("ProviderAccountSchema includes usageMode, secretRefStatus and keyHint and rejects secretRef", () => {
    const full = {
      ...valid,
      usageMode: "api",
      secretRefStatus: "missing",
      keyHint: null,
      description: null,
      licenseStatus: "unverified",
      createdAt: "2026-11-28T00:00:00.000Z",
      updatedAt: "2026-11-28T00:00:00.000Z",
      archivedAt: null,
    };
    expect(ProviderAccountSchema.parse(full)).toEqual(full);
    expect(ProviderAccountSchema.safeParse({ ...full, usageMode: "assisted" }).success).toBe(true);
    expect(ProviderAccountSchema.safeParse({ ...full, usageMode: "subscription" }).success).toBe(false);
    expect(ProviderAccountSchema.safeParse({ ...full, secretRefStatus: "configured", keyHint: "abcd" }).success).toBe(true);
    expect(ProviderAccountSchema.safeParse({ ...full, keyHint: "abc" }).success).toBe(false);
    expect(ProviderAccountSchema.safeParse({ ...full, secretRef: "env:AIDEV_SECRET_X" }).success).toBe(false);
    expect(ProviderAccountSchema.safeParse({ ...full, licenseStatus: "unknown" }).success).toBe(false);
  });

  it("ProviderAccountSecretSetSchema validates apiKey strictly without extra fields", () => {
    expect(ProviderAccountSecretSetSchema.parse({ apiKey: FAKE_KEY })).toEqual({ apiKey: FAKE_KEY });
    expect(ProviderAccountSecretSetSchema.safeParse({ apiKey: "short" }).success).toBe(false);
    expect(ProviderAccountSecretSetSchema.safeParse({ apiKey: `${FAKE_KEY} space` }).success).toBe(false);
    expect(ProviderAccountSecretSetSchema.safeParse({ apiKey: FAKE_KEY, orgId: "org-1" }).success).toBe(false);
    expect(ProviderAccountSecretSetSchema.safeParse({}).success).toBe(false);
  });

  it("ProviderAccountSecretSetResponseSchema and ClearResponseSchema match expected contracts", () => {
    expect(
      ProviderAccountSecretSetResponseSchema.parse({
        status: "configured",
        keyHint: "fake",
        kekVersion: 1,
        updatedAt: "2026-12-25T00:00:00.000Z",
      }),
    ).toBeDefined();
    expect(ProviderAccountSecretClearResponseSchema.parse({ status: "missing" })).toEqual({ status: "missing" });
  });
});
