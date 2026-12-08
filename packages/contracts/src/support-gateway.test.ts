import { describe, expect, it } from "vitest";
import {
  SUPPORT_MESSAGE_MAX_CHARS,
  SupportEmbedFramePolicyQuerySchema,
  SupportEmbedFramePolicyResponseSchema,
  SupportEmbedHandshakeRequestSchema,
  SupportEmbedHostEventSchema,
  SupportEmbedInitMessageSchema,
  SupportEmbedMessageCreateSchema,
  SupportEmbedMessageListQuerySchema,
  SupportProductCreateSchema,
  SupportProductEnvironmentCreateSchema,
  SupportProductEnvironmentUpdateSchema,
  SupportProductReleaseCreateSchema,
  SupportProductUpdateSchema,
  SupportSecretRefSchema,
  isSupportSecretRefAllowed,
} from "./support-gateway";
import { IDENTITY_TOKEN_MAX_BYTES } from "./support-registry";

describe("support-gateway contracts (P8-02A)", () => {
  describe("SupportSecretRefSchema", () => {
    it("allows only env:AIDEV_SECRET_SUPPORT_* and file:/run/secrets/support-*", () => {
      expect(SupportSecretRefSchema.safeParse("env:AIDEV_SECRET_SUPPORT_DEMO_ERP_PROD").success).toBe(true);
      expect(SupportSecretRefSchema.safeParse("file:/run/secrets/support-demo-erp").success).toBe(true);
      expect(isSupportSecretRefAllowed("env:AIDEV_SECRET_SUPPORT_01")).toBe(true);

      // General AIDEV_SECRET_ without SUPPORT_ prefix is rejected by support allowlist
      expect(SupportSecretRefSchema.safeParse("env:AIDEV_SECRET_ANTHROPIC").success).toBe(false);
      expect(SupportSecretRefSchema.safeParse("file:/run/secrets/github-app.pem").success).toBe(false);
      expect(SupportSecretRefSchema.safeParse("file:/run/secrets/support-../escape").success).toBe(false);
      expect(SupportSecretRefSchema.safeParse("env:DATABASE_URL").success).toBe(false);
    });

    it("never echoes secret-like input in validation errors", () => {
      const fakeSecret = ["ghp", "_1234567890abcdefghijklmnopqrstuv"].join("");
      const res = SupportSecretRefSchema.safeParse(fakeSecret);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(JSON.stringify(res.error.issues)).not.toContain(fakeSecret);
        expect((res.error.issues[0] as { params?: { problem?: string } }).params?.problem).toBe("secret_like");
      }
    });
  });

  describe("strict registry CRUD schemas", () => {
    it("rejects extra fields including org_id and orgId on product/environment/release schemas", () => {
      expect(
        SupportProductCreateSchema.safeParse({
          product_slug: "demo-erp",
          display_name: "Demo ERP",
        }).success,
      ).toBe(true);

      expect(
        SupportProductCreateSchema.safeParse({
          product_slug: "demo-erp",
          display_name: "Demo ERP",
          org_id: "11111111-1111-4111-8111-111111111111",
        }).success,
      ).toBe(false);

      expect(
        SupportProductUpdateSchema.safeParse({}).success,
      ).toBe(false);

      expect(
        SupportProductEnvironmentCreateSchema.safeParse({
          environment: "staging",
          allowed_origins: ["https://app.example.com"],
          identity_verification_secret_ref: "env:AIDEV_SECRET_SUPPORT_STG",
        }).success,
      ).toBe(true);

      // Client cannot supply publishable_key_id
      expect(
        SupportProductEnvironmentCreateSchema.safeParse({
          environment: "staging",
          allowed_origins: ["https://app.example.com"],
          identity_verification_secret_ref: "env:AIDEV_SECRET_SUPPORT_STG",
          publishable_key_id: "pk_stg_clientchosen01",
        }).success,
      ).toBe(false);

      expect(SupportProductEnvironmentUpdateSchema.safeParse({}).success).toBe(false);

      expect(
        SupportProductReleaseCreateSchema.safeParse({
          release_version: "1.2.0",
          target_sha: "0".repeat(40),
          deployed_at: "2026-12-07T09:00:00Z",
        }).success,
      ).toBe(true);
    });
  });

  describe("strict embed gateway schemas and size limits", () => {
    it("validates handshake request and enforces strictness + token size limit", () => {
      const base = {
        publishable_key_id: "pk_stg_demoerp01",
        host_origin: "https://app.example.com",
        sdk_version: "1.0.0",
      };
      expect(SupportEmbedHandshakeRequestSchema.safeParse(base).success).toBe(true);

      // Extra org_id / project_id rejected
      expect(
        SupportEmbedHandshakeRequestSchema.safeParse({
          ...base,
          org_id: "11111111-1111-4111-8111-111111111111",
        }).success,
      ).toBe(false);

      // Over 4096-byte identity token rejected
      expect(
        SupportEmbedHandshakeRequestSchema.safeParse({
          ...base,
          identity_token: "a".repeat(IDENTITY_TOKEN_MAX_BYTES + 1),
        }).success,
      ).toBe(false);
    });

    it("enforces 4000-char message body limit and strictness", () => {
      expect(SupportEmbedMessageCreateSchema.safeParse({ body: "Hello support" }).success).toBe(true);
      expect(SupportEmbedMessageCreateSchema.safeParse({ body: "   " }).success).toBe(false);
      expect(
        SupportEmbedMessageCreateSchema.safeParse({
          body: "x".repeat(SUPPORT_MESSAGE_MAX_CHARS),
        }).success,
      ).toBe(true);
      expect(
        SupportEmbedMessageCreateSchema.safeParse({
          body: "x".repeat(SUPPORT_MESSAGE_MAX_CHARS + 1),
        }).success,
      ).toBe(false);
      expect(
        SupportEmbedMessageCreateSchema.safeParse({
          body: "Hello",
          role: "system",
        }).success,
      ).toBe(false);

      expect(SupportEmbedMessageListQuerySchema.safeParse({ limit: "100" }).success).toBe(true);
      expect(SupportEmbedMessageListQuerySchema.safeParse({ limit: "101" }).success).toBe(false);
    });

    it("validates frame-policy and postMessage schemas strictly (P8-02B)", () => {
      expect(
        SupportEmbedFramePolicyQuerySchema.safeParse({ publishable_key_id: "pk_stg_demoerp01" }).success,
      ).toBe(true);
      expect(SupportEmbedFramePolicyQuerySchema.safeParse({ publishable_key_id: "bad" }).success).toBe(false);
      expect(
        SupportEmbedFramePolicyQuerySchema.safeParse({
          publishable_key_id: "pk_stg_demoerp01",
          extra: "nope",
        }).success,
      ).toBe(false);

      expect(
        SupportEmbedFramePolicyResponseSchema.safeParse({
          allowed_origins: ["https://app.example.com"],
        }).success,
      ).toBe(true);
      expect(
        SupportEmbedFramePolicyResponseSchema.safeParse({
          allowed_origins: ["https://app.example.com"],
          org_id: "11111111-1111-4111-8111-111111111111",
        }).success,
      ).toBe(false);

      expect(
        SupportEmbedInitMessageSchema.safeParse({
          type: "aidev-support:init",
          publishable_key_id: "pk_stg_demoerp01",
          release_version: "1.0.0",
        }).success,
      ).toBe(true);
      expect(
        SupportEmbedInitMessageSchema.safeParse({
          type: "aidev-support:init",
          publishable_key_id: "pk_stg_demoerp01",
          extra: true,
        }).success,
      ).toBe(false);

      expect(
        SupportEmbedHostEventSchema.safeParse({ type: "aidev-support:ready", code: "ok" }).success,
      ).toBe(true);
      expect(
        SupportEmbedHostEventSchema.safeParse({
          type: "aidev-support:ready",
          code: "ok",
          conversation_token: "leak",
        }).success,
      ).toBe(false);
    });

    it("FIX-02: rejects null bytes in handshake, embed message, init, and host event strings while accepting valid Vietnamese", () => {
      const base = {
        publishable_key_id: "pk_stg_demoerp01",
        host_origin: "https://app.example.com",
        sdk_version: "1.0.0",
      };
      expect(
        SupportEmbedHandshakeRequestSchema.safeParse({ ...base, host_origin: "https://app.example.com\u0000" }).success,
      ).toBe(false);
      expect(
        SupportEmbedHandshakeRequestSchema.safeParse({ ...base, sdk_version: "1.0.0\u0000" }).success,
      ).toBe(false);
      expect(
        SupportEmbedHandshakeRequestSchema.safeParse({ ...base, release_version: "1.0.0\u0000" }).success,
      ).toBe(false);
      expect(
        SupportEmbedHandshakeRequestSchema.safeParse({ ...base, identity_token: "tok\u0000en" }).success,
      ).toBe(false);
      expect(
        SupportEmbedHandshakeRequestSchema.safeParse({
          ...base,
          release_version: "1.0.0-bản-tiếng-Việt",
          identity_token: "valid.token",
        }).success,
      ).toBe(true);

      expect(SupportEmbedMessageCreateSchema.safeParse({ body: "Tin nhắn\u0000lỗi" }).success).toBe(false);
      expect(SupportEmbedMessageCreateSchema.parse({ body: "  Xin chào đội hỗ trợ kỹ thuật!  " }).body).toBe(
        "Xin chào đội hỗ trợ kỹ thuật!",
      );

      expect(
        SupportEmbedInitMessageSchema.safeParse({
          type: "aidev-support:init",
          publishable_key_id: "pk_stg_demoerp01",
          identity_token: "tok\u0000en",
        }).success,
      ).toBe(false);
      expect(
        SupportEmbedInitMessageSchema.safeParse({
          type: "aidev-support:init",
          publishable_key_id: "pk_stg_demoerp01",
          release_version: "1.0\u0000",
        }).success,
      ).toBe(false);
      expect(
        SupportEmbedInitMessageSchema.safeParse({
          type: "aidev-support:init",
          publishable_key_id: "pk_stg_demoerp01",
          identity_token: "abc.def",
          release_version: "1.0.0-tiếng-Việt",
        }).success,
      ).toBe(true);

      expect(SupportEmbedHostEventSchema.safeParse({ type: "aidev-support:ready", code: "ok\u0000" }).success).toBe(false);
      expect(SupportEmbedHostEventSchema.safeParse({ type: "aidev-support:error", code: "err\u0000" }).success).toBe(false);
      expect(
        SupportEmbedHostEventSchema.safeParse({ type: "aidev-support:error", code: "lỗi_kết_nối" }).success,
      ).toBe(true);
    });
  });
});
