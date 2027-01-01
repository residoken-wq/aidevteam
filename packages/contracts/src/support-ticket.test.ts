import { describe, expect, it } from "vitest";
import * as barrel from "./index";
import {
  SUPPORT_TICKET_DESCRIPTION_MAX_CHARS,
  SUPPORT_TICKET_EVIDENCE_MAX_BYTES,
  SUPPORT_TICKET_EVIDENCE_MAX_KEYS,
  SUPPORT_TICKET_TITLE_MAX_CHARS,
  SupportEmbedTicketSchema,
  SupportTicketCreateSchema,
} from "./support-ticket";

describe("support-ticket contracts (P8-04A)", () => {
  describe("SupportTicketCreateSchema", () => {
    it("accepts valid ticket without evidence (consent omitted or false)", () => {
      const a = SupportTicketCreateSchema.parse({
        kind: "bug",
        title: "  Login failed on staging  ",
        description: "  Button does not respond.  ",
      });
      expect(a.title).toBe("Login failed on staging");
      expect(a.description).toBe("Button does not respond.");
      expect(a.evidence).toBeUndefined();

      const b = SupportTicketCreateSchema.parse({
        kind: "feature",
        title: "Dark mode",
        description: "Support dark theme",
        evidence_consent: false,
        release_version: "1.4.0",
      });
      expect(b.evidence_consent).toBe(false);
      expect(b.release_version).toBe("1.4.0");
    });

    it("requires evidence_consent === true when evidence is provided", () => {
      const missingConsent = SupportTicketCreateSchema.safeParse({
        kind: "bug",
        title: "Crash",
        description: "App crashed",
        evidence: { page: "/dashboard" },
      });
      expect(missingConsent.success).toBe(false);

      const falseConsent = SupportTicketCreateSchema.safeParse({
        kind: "bug",
        title: "Crash",
        description: "App crashed",
        evidence: { page: "/dashboard" },
        evidence_consent: false,
      });
      expect(falseConsent.success).toBe(false);

      const withConsent = SupportTicketCreateSchema.safeParse({
        kind: "bug",
        title: "Crash",
        description: "App crashed",
        evidence: { page: "/dashboard", trace: { step: 1 } },
        evidence_consent: true,
      });
      expect(withConsent.success).toBe(true);
    });

    it("enforces title <= 200, description <= 8000, and strict keys", () => {
      expect(
        SupportTicketCreateSchema.safeParse({
          kind: "bug",
          title: "t".repeat(SUPPORT_TICKET_TITLE_MAX_CHARS + 1),
          description: "Valid",
        }).success,
      ).toBe(false);

      expect(
        SupportTicketCreateSchema.safeParse({
          kind: "bug",
          title: "Valid",
          description: "d".repeat(SUPPORT_TICKET_DESCRIPTION_MAX_CHARS + 1),
        }).success,
      ).toBe(false);

      expect(
        SupportTicketCreateSchema.safeParse({
          kind: "bug",
          title: "Valid",
          description: "Valid",
          org_id: "00000000-0000-0000-0000-000000000000",
        }).success,
      ).toBe(false);

      expect(
        SupportTicketCreateSchema.safeParse({
          kind: "bug",
          title: "Valid",
          description: "Valid",
          tenant_hash: "a".repeat(64),
        }).success,
      ).toBe(false);
    });

    it("enforces evidence depth <= 5, keys <= 200, size <= 64 KiB, and plain JSON object", () => {
      // Depth 5 allowed
      const depth5 = { a: { b: { c: { d: { e: "ok" } } } } };
      expect(
        SupportTicketCreateSchema.safeParse({
          kind: "bug",
          title: "Depth 5",
          description: "Desc",
          evidence: depth5,
          evidence_consent: true,
        }).success,
      ).toBe(true);

      // Depth 6 rejected
      const depth6 = { a: { b: { c: { d: { e: { f: "too deep" } } } } } };
      expect(
        SupportTicketCreateSchema.safeParse({
          kind: "bug",
          title: "Depth 6",
          description: "Desc",
          evidence: depth6,
          evidence_consent: true,
        }).success,
      ).toBe(false);

      // Array as top-level evidence rejected
      expect(
        SupportTicketCreateSchema.safeParse({
          kind: "bug",
          title: "Array evidence",
          description: "Desc",
          evidence: ["not-an-object"],
          evidence_consent: true,
        }).success,
      ).toBe(false);

      // 200 keys allowed, 201 keys rejected
      const ok200: Record<string, number> = {};
      for (let i = 0; i < SUPPORT_TICKET_EVIDENCE_MAX_KEYS; i++) ok200[`k${i}`] = i;
      expect(
        SupportTicketCreateSchema.safeParse({
          kind: "bug",
          title: "200 keys",
          description: "Desc",
          evidence: ok200,
          evidence_consent: true,
        }).success,
      ).toBe(true);

      const tooMany201 = { ...ok200, extra: 1 };
      expect(
        SupportTicketCreateSchema.safeParse({
          kind: "bug",
          title: "201 keys",
          description: "Desc",
          evidence: tooMany201,
          evidence_consent: true,
        }).success,
      ).toBe(false);

      // > 64 KiB rejected
      expect(
        SupportTicketCreateSchema.safeParse({
          kind: "bug",
          title: "Huge evidence",
          description: "Desc",
          evidence: { blob: "x".repeat(SUPPORT_TICKET_EVIDENCE_MAX_BYTES) },
          evidence_consent: true,
        }).success,
      ).toBe(false);
    });
  });

  describe("SupportEmbedTicketSchema & barrel", () => {
    it("strictly omits tenant_hash, end_user_ref, org_id from end-user DTO", () => {
      const base = {
        id: "00000000-0000-4000-8000-000000000001",
        conversation_id: "00000000-0000-4000-8000-000000000002",
        environment: "staging",
        release_version: "1.0.0",
        release_version_unverified: false,
        kind: "bug",
        title: "Title",
        description: "Desc",
        evidence: null,
        evidence_consent: false,
        consent_at: null,
        status: "open",
        created_at: "2026-12-07T00:00:00.000Z",
      };
      expect(SupportEmbedTicketSchema.safeParse(base).success).toBe(true);
      expect(SupportEmbedTicketSchema.safeParse({ ...base, tenant_hash: "a".repeat(64) }).success).toBe(false);
      expect(SupportEmbedTicketSchema.safeParse({ ...base, end_user_ref: "usr_01" }).success).toBe(false);
      expect(
        SupportEmbedTicketSchema.safeParse({ ...base, org_id: "00000000-0000-4000-8000-000000000003" }).success,
      ).toBe(false);
      expect(
        SupportEmbedTicketSchema.safeParse({
          ...base,
          sla: {
            state: "no_severity",
            severity: null,
            targets: null,
            first_response: null,
            next_update: null,
            active_due_at: null,
            remaining_minutes: null,
            overdue_minutes: null,
            clock_stopped_at: null,
            evaluated_at: "2026-12-07T00:00:00.000Z",
            continuous_24x7: true,
          },
        }).success,
      ).toBe(false);
      expect(
        SupportEmbedTicketSchema.safeParse({
          ...base,
          hotfix: {
            incident_id: "INC-20261231-001",
            severity: "SEV1",
            state: "INCIDENT_CONFIRMED",
          },
        }).success,
      ).toBe(false);
    });

    it("exports support-ticket schemas from barrel", () => {
      expect(barrel.SupportTicketCreateSchema).toBe(SupportTicketCreateSchema);
      expect(barrel.SupportEmbedTicketSchema).toBe(SupportEmbedTicketSchema);
    });

    it("FIX-02: rejects null bytes in ticket title, description, release_version, and nested evidence keys/strings", () => {
      expect(
        SupportTicketCreateSchema.safeParse({
          kind: "bug",
          title: "Lỗi\u0000đăng nhập",
          description: "Mô tả hợp lệ",
        }).success,
      ).toBe(false);
      expect(
        SupportTicketCreateSchema.safeParse({
          kind: "bug",
          title: "Tiêu đề hợp lệ",
          description: "Mô tả\u0000lỗi",
        }).success,
      ).toBe(false);
      expect(
        SupportTicketCreateSchema.safeParse({
          kind: "bug",
          title: "Tiêu đề hợp lệ",
          description: "Mô tả hợp lệ",
          release_version: "1.0.0\u0000",
        }).success,
      ).toBe(false);
      expect(
        SupportTicketCreateSchema.safeParse({
          kind: "bug",
          title: "Tiêu đề hợp lệ",
          description: "Mô tả hợp lệ",
          evidence: { "khóa\u0000lỗi": "giá trị" },
          evidence_consent: true,
        }).success,
      ).toBe(false);
      expect(
        SupportTicketCreateSchema.safeParse({
          kind: "bug",
          title: "Tiêu đề hợp lệ",
          description: "Mô tả hợp lệ",
          evidence: { nested: { items: ["hợp lệ", "chuỗi\u0000lỗi"] } },
          evidence_consent: true,
        }).success,
      ).toBe(false);
      expect(
        SupportTicketCreateSchema.safeParse({
          kind: "bug",
          title: "Tiêu đề hợp lệ",
          description: "Mô tả hợp lệ",
          evidence: { nested: { "sub\u0000key": "ok" } },
          evidence_consent: true,
        }).success,
      ).toBe(false);

      const valid = SupportTicketCreateSchema.parse({
        kind: "question",
        title: "  Không thể đồng bộ dữ liệu tiếng Việt  ",
        description: "  Khi bấm lưu biểu mẫu tiếng Việt có dấu thì báo lỗi.  ",
        release_version: "2.1.0-tiếng-Việt",
        evidence: { "màn_hình": "/bảng-điều-khiển", ghi_chú: ["Dòng 1 tiếng Việt", "Dòng 2 🚀"] },
        evidence_consent: true,
      });
      expect(valid.title).toBe("Không thể đồng bộ dữ liệu tiếng Việt");
      expect(valid.description).toBe("Khi bấm lưu biểu mẫu tiếng Việt có dấu thì báo lỗi.");
    });
  });
});
