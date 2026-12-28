import { describe, expect, it } from "vitest";
import * as barrel from "./index";
import {
  POSTHOG_ALLOWED_ORIGINS,
  PosthogReplayUrlSchema,
  PosthogSessionIdSchema,
  SUPPORT_EVIDENCE_API_BASE_URL_MAX_CHARS,
  SUPPORT_EVIDENCE_EXTERNAL_URL_MAX_CHARS,
  SUPPORT_EVIDENCE_METADATA_MAX_BYTES,
  SUPPORT_EVIDENCE_METADATA_MAX_KEYS,
  SUPPORT_EVIDENCE_SUMMARY_MAX_CHARS,
  SentryEventIdSchema,
  SupportConnectorApiBaseUrlSchema,
  SupportEvidenceExternalRefIdSchema,
  SupportEvidenceExternalUrlSchema,
  SupportEvidenceFetchStatusSchema,
  SupportEvidenceMetadataSchema,
  SupportEvidenceProviderSchema,
  SupportProductConnectorConfigCreateSchema,
  SupportProductConnectorConfigSchema,
  SupportProductConnectorConfigUpdateSchema,
  SupportTicketEvidenceFetchRequestSchema,
  SupportTicketEvidenceLinkRequestSchema,
  SupportTicketEvidenceLinkSchema,
  SupportTicketEvidenceRefsSchema,
  SupportTicketPosthogEvidenceLinkRequestSchema,
  SupportTicketSentryEvidenceFetchRequestSchema,
} from "./support-evidence";

describe("support-evidence contracts (P8-06B)", () => {
  describe("enums", () => {
    it("supports sentry and posthog providers", () => {
      expect(SupportEvidenceProviderSchema.safeParse("sentry").success).toBe(true);
      expect(SupportEvidenceProviderSchema.safeParse("posthog").success).toBe(true);
      expect(SupportEvidenceProviderSchema.safeParse("datadog").success).toBe(false);
    });

    it("supports expected fetch_status values", () => {
      for (const s of ["linked", "failed", "scope_mismatch", "not_found"]) {
        expect(SupportEvidenceFetchStatusSchema.safeParse(s).success).toBe(true);
      }
      expect(SupportEvidenceFetchStatusSchema.safeParse("pending").success).toBe(false);
    });
  });

  describe("sentry_event_id and posthog_session_id", () => {
    it("accepts valid 32-hex and UUID Sentry event IDs and rejects invalid/malicious ones", () => {
      expect(SentryEventIdSchema.safeParse("0123456789abcdef0123456789abcdef").success).toBe(true);
      expect(SentryEventIdSchema.safeParse("11111111-2222-4333-8444-555555555555").success).toBe(true);

      expect(SentryEventIdSchema.safeParse("").success).toBe(false);
      expect(SentryEventIdSchema.safeParse("0123456789abcdef0123456789abcde\u0000").success).toBe(false);
      expect(SentryEventIdSchema.safeParse("not-a-sentry-id").success).toBe(false);
      expect(SentryEventIdSchema.safeParse("../other-endpoint").success).toBe(false);
      expect(SentryEventIdSchema.safeParse("0123456789abcdef0123456789abcdef?x=1").success).toBe(false);
      expect(SentryEventIdSchema.safeParse("a".repeat(33)).success).toBe(false);
    });

    it("accepts valid PostHog session IDs and rejects null bytes, path traversal, and overly long strings", () => {
      expect(PosthogSessionIdSchema.safeParse("0190a1b2-c3d4-7e5f-8a9b-0123456789ab").success).toBe(true);
      expect(PosthogSessionIdSchema.safeParse("ph_session_01-abc").success).toBe(true);

      expect(PosthogSessionIdSchema.safeParse("").success).toBe(false);
      expect(PosthogSessionIdSchema.safeParse("sess\u0000id").success).toBe(false);
      expect(PosthogSessionIdSchema.safeParse("a".repeat(129)).success).toBe(false);
      expect(PosthogSessionIdSchema.safeParse("../sessions/1").success).toBe(false);
      expect(PosthogSessionIdSchema.safeParse("sess?token=1").success).toBe(false);
      expect(PosthogSessionIdSchema.safeParse("sess with space").success).toBe(false);
    });

    it("validates SupportTicketEvidenceRefsSchema strictly", () => {
      expect(
        SupportTicketEvidenceRefsSchema.safeParse({
          sentry_event_id: "0123456789abcdef0123456789abcdef",
          posthog_session_id: "ph_sess_01",
        }).success,
      ).toBe(true);

      expect(
        SupportTicketEvidenceRefsSchema.safeParse({
          sentry_event_id: "0123456789abcdef0123456789abcdef",
          extra: "rejected",
        }).success,
      ).toBe(false);
    });
  });

  describe("HTTPS URL validation", () => {
    it("accepts valid https:// api_base_url origins and rejects non-https, userinfo, paths, queries, IPs, and null bytes", () => {
      expect(SupportConnectorApiBaseUrlSchema.safeParse("https://sentry.io").success).toBe(true);
      expect(SupportConnectorApiBaseUrlSchema.safeParse("https://us.posthog.com").success).toBe(true);
      expect(SupportConnectorApiBaseUrlSchema.safeParse("https://eu.posthog.com:8443").success).toBe(true);

      const urlWithUserInfo = ["https://", "user", ":", "pass", "@sentry.io"].join("");
      expect(SupportConnectorApiBaseUrlSchema.safeParse(urlWithUserInfo).success).toBe(false);
      expect(SupportConnectorApiBaseUrlSchema.safeParse("http://sentry.io").success).toBe(false);
      expect(SupportConnectorApiBaseUrlSchema.safeParse("javascript:alert(1)").success).toBe(false);
      expect(SupportConnectorApiBaseUrlSchema.safeParse("data:text/html,hi").success).toBe(false);
      expect(SupportConnectorApiBaseUrlSchema.safeParse("https://sentry.io/api/0").success).toBe(false);
      expect(SupportConnectorApiBaseUrlSchema.safeParse("https://sentry.io/").success).toBe(false);
      expect(SupportConnectorApiBaseUrlSchema.safeParse("https://sentry.io?q=1").success).toBe(false);
      expect(SupportConnectorApiBaseUrlSchema.safeParse("https://sentry.io#frag").success).toBe(false);
      expect(SupportConnectorApiBaseUrlSchema.safeParse("https://*.sentry.io").success).toBe(false);
      expect(SupportConnectorApiBaseUrlSchema.safeParse("https://localhost").success).toBe(false);
      expect(SupportConnectorApiBaseUrlSchema.safeParse("https://127.0.0.1").success).toBe(false);
      expect(SupportConnectorApiBaseUrlSchema.safeParse("https://169.254.169.254").success).toBe(false);
      expect(SupportConnectorApiBaseUrlSchema.safeParse("https://10.0.0.1").success).toBe(false);
      expect(SupportConnectorApiBaseUrlSchema.safeParse("https://[::1]").success).toBe(false);
      expect(SupportConnectorApiBaseUrlSchema.safeParse("https://sentry.io\u0000").success).toBe(false);
      expect(
        SupportConnectorApiBaseUrlSchema.safeParse(
          `https://${"a".repeat(SUPPORT_EVIDENCE_API_BASE_URL_MAX_CHARS)}.example.com`,
        ).success,
      ).toBe(false);
    });

    it("accepts valid https:// external_url and rejects http, javascript, userinfo, private hosts, null bytes, and >2048 chars", () => {
      expect(
        SupportEvidenceExternalUrlSchema.safeParse("https://sentry.io/organizations/acme/issues/123/?project=1").success,
      ).toBe(true);
      expect(
        SupportEvidenceExternalUrlSchema.safeParse("https://us.posthog.com/project/42/replay/sess-01").success,
      ).toBe(true);

      const urlWithUserInfo = ["https://", "token", "@sentry.io/issues/1"].join("");
      expect(SupportEvidenceExternalUrlSchema.safeParse(urlWithUserInfo).success).toBe(false);
      expect(SupportEvidenceExternalUrlSchema.safeParse("http://sentry.io/issues/1").success).toBe(false);
      expect(SupportEvidenceExternalUrlSchema.safeParse("javascript:alert(1)").success).toBe(false);
      expect(SupportEvidenceExternalUrlSchema.safeParse("https://127.0.0.1/issues/1").success).toBe(false);
      expect(SupportEvidenceExternalUrlSchema.safeParse("https://localhost/issues/1").success).toBe(false);
      expect(SupportEvidenceExternalUrlSchema.safeParse("https://sentry.io/issues/1\u0000").success).toBe(false);
      expect(
        SupportEvidenceExternalUrlSchema.safeParse(
          `https://sentry.io/${"x".repeat(SUPPORT_EVIDENCE_EXTERNAL_URL_MAX_CHARS)}`,
        ).success,
      ).toBe(false);
    });
  });

  describe("metadata depth and size limits", () => {
    it("enforces depth <= 4, keys <= 50, bytes <= 16384, finite numbers, and no null bytes", () => {
      // Depth 4 allowed
      expect(
        SupportEvidenceMetadataSchema.safeParse({ a: { b: { c: { d: "ok" } } } }).success,
      ).toBe(true);

      // Depth 5 rejected
      expect(
        SupportEvidenceMetadataSchema.safeParse({ a: { b: { c: { d: { e: "too-deep" } } } } }).success,
      ).toBe(false);

      // Keys <= 50 allowed, 51 rejected
      const ok50: Record<string, number> = {};
      for (let i = 0; i < SUPPORT_EVIDENCE_METADATA_MAX_KEYS; i++) ok50[`k${i}`] = i;
      expect(SupportEvidenceMetadataSchema.safeParse(ok50).success).toBe(true);
      expect(SupportEvidenceMetadataSchema.safeParse({ ...ok50, extra: 1 }).success).toBe(false);

      // > 16384 bytes rejected
      expect(
        SupportEvidenceMetadataSchema.safeParse({ blob: "x".repeat(SUPPORT_EVIDENCE_METADATA_MAX_BYTES) }).success,
      ).toBe(false);

      // Null byte in key or nested string rejected
      expect(SupportEvidenceMetadataSchema.safeParse({ "bad\u0000key": "v" }).success).toBe(false);
      expect(SupportEvidenceMetadataSchema.safeParse({ nested: ["ok", "bad\u0000val"] }).success).toBe(false);

      // Non-finite numbers and non-plain objects rejected
      expect(SupportEvidenceMetadataSchema.safeParse({ count: Number.NaN }).success).toBe(false);
      expect(SupportEvidenceMetadataSchema.safeParse({ dt: new Date() }).success).toBe(false);
      expect(SupportEvidenceMetadataSchema.safeParse(["not-an-object"]).success).toBe(false);
    });
  });

  describe("connector config & secret_ref schemas", () => {
    it("defaults enabled to false, validates secret_ref without echoing secret-like values, and rejects plaintext fields", () => {
      const parsed = SupportProductConnectorConfigCreateSchema.parse({
        provider: "sentry",
        api_base_url: "https://sentry.io",
        provider_org_slug: "acme-org",
        provider_project_ref: "web-app",
        read_token_secret_ref: "env:AIDEV_SECRET_SUPPORT_SENTRY_STG",
      });
      expect(parsed.enabled).toBe(false);

      // Secret-like value rejected without leaking the secret in error
      const fakeSecret = ["gh", "p_"].join("") + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
      const badSecretRes = SupportProductConnectorConfigCreateSchema.safeParse({
        provider: "sentry",
        api_base_url: "https://sentry.io",
        provider_project_ref: "web-app",
        read_token_secret_ref: fakeSecret,
      });
      expect(badSecretRes.success).toBe(false);
      if (!badSecretRes.success) {
        expect(JSON.stringify(badSecretRes.error.issues)).not.toContain(fakeSecret);
      }

      // Non-support env ref or traversal rejected
      expect(
        SupportProductConnectorConfigCreateSchema.safeParse({
          provider: "posthog",
          api_base_url: "https://us.posthog.com",
          provider_project_ref: "12345",
          read_token_secret_ref: "env:DATABASE_URL",
        }).success,
      ).toBe(false);

      expect(
        SupportProductConnectorConfigCreateSchema.safeParse({
          provider: "posthog",
          api_base_url: "https://us.posthog.com",
          provider_project_ref: "12345",
          read_token_secret_ref: "file:/run/secrets/support-../escape",
        }).success,
      ).toBe(false);

      // Plaintext secret fields or tenant spoofing rejected by .strict()
      expect(
        SupportProductConnectorConfigCreateSchema.safeParse({
          provider: "sentry",
          api_base_url: "https://sentry.io",
          provider_project_ref: "web-app",
          read_token_secret_ref: "env:AIDEV_SECRET_SUPPORT_SENTRY_STG",
          read_token: "plaintext",
        }).success,
      ).toBe(false);

      expect(
        SupportProductConnectorConfigCreateSchema.safeParse({
          provider: "sentry",
          api_base_url: "https://sentry.io",
          provider_project_ref: "web-app",
          read_token_secret_ref: "env:AIDEV_SECRET_SUPPORT_SENTRY_STG",
          org_id: "11111111-1111-4111-8111-111111111111",
        }).success,
      ).toBe(false);

      // Empty update rejected
      expect(SupportProductConnectorConfigUpdateSchema.safeParse({}).success).toBe(false);
      expect(
        SupportProductConnectorConfigUpdateSchema.safeParse({
          enabled: true,
          read_token_secret_ref: "file:/run/secrets/support-posthog-stg",
        }).success,
      ).toBe(true);
    });
  });

  describe("evidence link schemas & barrel exports", () => {
    it("validates link request per provider and DTO limits", () => {
      expect(
        SupportTicketEvidenceLinkRequestSchema.safeParse({
          provider: "sentry",
          external_ref_id: "0123456789abcdef0123456789abcdef",
        }).success,
      ).toBe(true);
      expect(
        SupportTicketEvidenceLinkRequestSchema.safeParse({
          provider: "sentry",
          external_ref_id: "not-hex-or-uuid",
        }).success,
      ).toBe(false);
      expect(
        SupportTicketEvidenceLinkRequestSchema.safeParse({
          provider: "posthog",
          external_ref_id: "ph_sess_01",
        }).success,
      ).toBe(true);

      const dto = {
        id: "11111111-1111-4111-8111-111111111111",
        product_id: "22222222-2222-4222-8222-222222222222",
        product_env_id: "33333333-3333-4333-8333-333333333333",
        ticket_id: "44444444-4444-4444-8444-444444444444",
        provider: "sentry",
        external_ref_id: "0123456789abcdef0123456789abcdef",
        external_url: "https://sentry.io/organizations/acme/issues/99/",
        summary_redacted: "TypeError in checkout [REDACTED]",
        metadata_redacted: { release: "1.2.0", event_count: 3 },
        fetch_status: "linked",
        last_error_code: null,
        fetched_by_user_id: "55555555-5555-4555-8555-555555555555",
        fetched_by_github_user_id: 900000001,
        fetched_at: "2026-12-27T09:00:00.000Z",
        created_at: "2026-12-27T09:00:00.000Z",
        updated_at: "2026-12-27T09:00:00.000Z",
      };
      expect(SupportTicketEvidenceLinkSchema.safeParse(dto).success).toBe(true);
      expect(
        SupportTicketEvidenceLinkSchema.safeParse({
          ...dto,
          summary_redacted: "s".repeat(SUPPORT_EVIDENCE_SUMMARY_MAX_CHARS + 1),
        }).success,
      ).toBe(false);
      expect(
        SupportTicketEvidenceLinkSchema.safeParse({
          ...dto,
          summary_redacted: "bad\u0000summary",
        }).success,
      ).toBe(false);
    });

    it("validates discriminated union SupportTicketEvidenceFetchRequestSchema for sentry and posthog", () => {
      expect(POSTHOG_ALLOWED_ORIGINS).toEqual(["https://us.posthog.com", "https://eu.posthog.com"]);

      expect(SupportTicketEvidenceFetchRequestSchema.safeParse({ provider: "sentry" }).success).toBe(true);
      expect(
        SupportTicketEvidenceFetchRequestSchema.safeParse({
          provider: "sentry",
          external_url: "https://sentry.io",
        }).success,
      ).toBe(false);

      expect(
        SupportTicketEvidenceFetchRequestSchema.safeParse({
          provider: "posthog",
          external_url: "https://us.posthog.com/project/42/replay/0190a1b2-c3d4-7e5f-8a9b-0123456789ab",
          external_ref_id: "0190a1b2-c3d4-7e5f-8a9b-0123456789ab",
        }).success,
      ).toBe(true);
      expect(
        SupportTicketEvidenceFetchRequestSchema.safeParse({
          provider: "posthog",
          external_url: "https://eu.posthog.com/replay/ph_sess_01?t=12",
          external_ref_id: "ph_sess_01",
        }).success,
      ).toBe(true);

      // Missing required fields or wrong host/scheme/userinfo/port/length
      expect(SupportTicketEvidenceFetchRequestSchema.safeParse({ provider: "posthog" }).success).toBe(false);
      expect(
        SupportTicketEvidenceFetchRequestSchema.safeParse({
          provider: "posthog",
          external_url: "http://us.posthog.com/replay/ph_sess_01",
          external_ref_id: "ph_sess_01",
        }).success,
      ).toBe(false);
      expect(
        SupportTicketEvidenceFetchRequestSchema.safeParse({
          provider: "posthog",
          external_url: "https://evil.posthog.com/replay/ph_sess_01",
          external_ref_id: "ph_sess_01",
        }).success,
      ).toBe(false);
      expect(
        SupportTicketEvidenceFetchRequestSchema.safeParse({
          provider: "posthog",
          external_url: "https://us.posthog.com:8443/replay/ph_sess_01",
          external_ref_id: "ph_sess_01",
        }).success,
      ).toBe(false);
      expect(
        SupportTicketEvidenceFetchRequestSchema.safeParse({
          provider: "posthog",
          external_url: "https://us.posthog.com:443/replay/ph_sess_01",
          external_ref_id: "ph_sess_01",
        }).success,
      ).toBe(false);
      const userinfoUrl = ["https://", "u", ":", "p", "@us.posthog.com/replay/1"].join("");
      expect(PosthogReplayUrlSchema.safeParse(userinfoUrl).success).toBe(false);
      expect(
        PosthogReplayUrlSchema.safeParse(
          `https://us.posthog.com/replay/${"x".repeat(SUPPORT_EVIDENCE_EXTERNAL_URL_MAX_CHARS)}`,
        ).success,
      ).toBe(false);
      expect(
        SupportTicketEvidenceFetchRequestSchema.safeParse({
          provider: "posthog",
          external_url: "https://us.posthog.com/replay/ph_sess_01",
          external_ref_id: "bad session id!",
        }).success,
      ).toBe(false);
      expect(
        SupportTicketEvidenceFetchRequestSchema.safeParse({
          provider: "datadog",
          external_url: "https://us.posthog.com/replay/ph_sess_01",
          external_ref_id: "ph_sess_01",
        }).success,
      ).toBe(false);
    });

    it("exports schemas from barrel index", () => {
      expect(barrel.SentryEventIdSchema).toBe(SentryEventIdSchema);
      expect(barrel.PosthogSessionIdSchema).toBe(PosthogSessionIdSchema);
      expect(barrel.PosthogReplayUrlSchema).toBe(PosthogReplayUrlSchema);
      expect(barrel.SupportTicketSentryEvidenceFetchRequestSchema).toBe(
        SupportTicketSentryEvidenceFetchRequestSchema,
      );
      expect(barrel.SupportTicketPosthogEvidenceLinkRequestSchema).toBe(
        SupportTicketPosthogEvidenceLinkRequestSchema,
      );
      expect(barrel.SupportTicketEvidenceFetchRequestSchema).toBe(
        SupportTicketEvidenceFetchRequestSchema,
      );
      expect(barrel.SupportEvidenceExternalRefIdSchema).toBe(SupportEvidenceExternalRefIdSchema);
      expect(barrel.SupportProductConnectorConfigCreateSchema).toBe(SupportProductConnectorConfigCreateSchema);
      expect(barrel.SupportProductConnectorConfigSchema).toBe(SupportProductConnectorConfigSchema);
      expect(barrel.SupportTicketEvidenceLinkSchema).toBe(SupportTicketEvidenceLinkSchema);
    });
  });
});
