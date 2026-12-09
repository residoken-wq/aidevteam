import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as barrel from "./index";
import {
  applyHumanSeverityOverride,
  DEFAULT_SUPPORT_SLA_TARGETS,
  SUPPORT_SEVERITIES,
  SUPPORT_SEVERITY_OVERRIDE_REASON_MAX_CHARS,
  SUPPORT_SEVERITY_OVERRIDE_REASON_MIN_CHARS,
  SUPPORT_SEVERITY_RULES_TABLE,
  SUPPORT_SLA_APPROVAL_STATUS,
  SupportSeverityInputSchema,
  SupportSeverityOverrideInputSchema,
  SupportSeverityOverrideResultSchema,
  SupportSeveritySuggestionSchema,
  suggestSeverity,
  type SupportSeverity,
  type SupportSeverityInput,
} from "./support-severity";
import {
  SUPPORT_TICKET_DESCRIPTION_MAX_CHARS,
  SUPPORT_TICKET_TITLE_MAX_CHARS,
} from "./support-ticket";

const SEVERITY_RANK: Record<SupportSeverity, number> = {
  SEV1: 1,
  SEV2: 2,
  SEV3: 3,
  SEV4: 4,
};

function makeBaseInput(overrides: Partial<SupportSeverityInput> = {}): SupportSeverityInput {
  return {
    kind: "question",
    title: "Hỏi cách dùng cho Học viên Test 01",
    description: "Xin hướng dẫn thao tác trên product-alpha",
    ...overrides,
  };
}

describe("support-severity suggestion and human override contracts (P8-09A)", () => {
  describe("schemas, constants, and validation", () => {
    it("exports SLA targets approved by the Owner (D-2026-12-09-02) for every severity level", () => {
      expect(SUPPORT_SLA_APPROVAL_STATUS).toBe("OWNER_APPROVED");
      for (const sev of SUPPORT_SEVERITIES) {
        const sla = DEFAULT_SUPPORT_SLA_TARGETS[sev];
        expect(sla.first_response_minutes).toBeGreaterThan(0);
        expect(sla.update_interval_minutes).toBeGreaterThan(0);
      }
      expect(DEFAULT_SUPPORT_SLA_TARGETS.SEV1.first_response_minutes).toBeLessThan(
        DEFAULT_SUPPORT_SLA_TARGETS.SEV2.first_response_minutes,
      );
      expect(DEFAULT_SUPPORT_SLA_TARGETS.SEV2.first_response_minutes).toBeLessThan(
        DEFAULT_SUPPORT_SLA_TARGETS.SEV3.first_response_minutes,
      );
      expect(DEFAULT_SUPPORT_SLA_TARGETS.SEV3.first_response_minutes).toBeLessThan(
        DEFAULT_SUPPORT_SLA_TARGETS.SEV4.first_response_minutes,
      );
    });

    it("enforces strict keys, ticket length limits, non-negative integer users, and rejects null bytes", () => {
      // Unknown extra field rejected
      expect(
        SupportSeverityInputSchema.safeParse({
          ...makeBaseInput(),
          severity: "SEV1",
        }).success,
      ).toBe(false);

      // Title > 200 rejected
      expect(
        SupportSeverityInputSchema.safeParse(
          makeBaseInput({ title: "a".repeat(SUPPORT_TICKET_TITLE_MAX_CHARS + 1) }),
        ).success,
      ).toBe(false);

      // Description > 8000 rejected
      expect(
        SupportSeverityInputSchema.safeParse(
          makeBaseInput({ description: "b".repeat(SUPPORT_TICKET_DESCRIPTION_MAX_CHARS + 1) }),
        ).success,
      ).toBe(false);

      // Whitespace-only title/description rejected
      expect(
        SupportSeverityInputSchema.safeParse(makeBaseInput({ title: "   " })).success,
      ).toBe(false);
      expect(
        SupportSeverityInputSchema.safeParse(makeBaseInput({ description: " \n\t " })).success,
      ).toBe(false);

      // Null byte rejected in title and description
      expect(
        SupportSeverityInputSchema.safeParse(makeBaseInput({ title: "Bad\u0000Title" })).success,
      ).toBe(false);
      expect(
        SupportSeverityInputSchema.safeParse(makeBaseInput({ description: "Bad\u0000Desc" }))
          .success,
      ).toBe(false);

      // Negative or float affected_users_estimate rejected
      expect(
        SupportSeverityInputSchema.safeParse(makeBaseInput({ affected_users_estimate: -1 }))
          .success,
      ).toBe(false);
      expect(
        SupportSeverityInputSchema.safeParse(makeBaseInput({ affected_users_estimate: 1.5 }))
          .success,
      ).toBe(false);

      // Zero affected_users_estimate accepted
      expect(
        SupportSeverityInputSchema.safeParse(makeBaseInput({ affected_users_estimate: 0 }))
          .success,
      ).toBe(true);
    });

    it("requires requiresHuman === true in suggestion and override output schemas", () => {
      expect(
        SupportSeveritySuggestionSchema.safeParse({
          suggested: "SEV4",
          reasons: ["baseline_question_or_feature"],
          slaTargets: DEFAULT_SUPPORT_SLA_TARGETS.SEV4,
          hotfixEligible: false,
          requiresHuman: false,
        }).success,
      ).toBe(false);

      expect(
        SupportSeverityOverrideResultSchema.safeParse({
          suggested: "SEV4",
          selected: "SEV3",
          overridden: true,
          reasons: ["baseline_question_or_feature"],
          slaTargets: DEFAULT_SUPPORT_SLA_TARGETS.SEV3,
          suggestedSlaTargets: DEFAULT_SUPPORT_SLA_TARGETS.SEV4,
          hotfixEligible: false,
          suggestedHotfixEligible: false,
          overrideReason: "Verified reproducible issue with customer impact.",
          decidedByGithubUserId: 900000001,
          requiresHuman: false,
        }).success,
      ).toBe(false);
    });
  });

  describe("rules table coverage (every row)", () => {
    const ruleCases: Array<{
      ruleId: string;
      input: SupportSeverityInput;
      expectedSeverity: SupportSeverity;
      expectedHotfixEligible: boolean;
    }> = [
      {
        ruleId: "baseline_question_or_feature",
        input: makeBaseInput({ kind: "feature" }),
        expectedSeverity: "SEV4",
        expectedHotfixEligible: false,
      },
      {
        ruleId: "baseline_bug",
        input: makeBaseInput({
          kind: "bug",
          title: "Căn lề lệch nhẹ",
          description: "Khoảng cách padding hơi lệch trên màn hình hồ sơ",
        }),
        expectedSeverity: "SEV3",
        expectedHotfixEligible: false,
      },
      {
        ruleId: "triage_category_bug",
        input: makeBaseInput({ kind: "question", triage_category: "bug" }),
        expectedSeverity: "SEV3",
        expectedHotfixEligible: false,
      },
      {
        ruleId: "triage_category_security",
        input: makeBaseInput({ kind: "question", triage_category: "security" }),
        expectedSeverity: "SEV2",
        expectedHotfixEligible: true,
      },
      {
        ruleId: "security_reported_floor",
        input: makeBaseInput({
          kind: "question",
          security_reported: true,
          production: false,
          workaround_available: true,
        }),
        expectedSeverity: "SEV2",
        expectedHotfixEligible: true,
      },
      {
        ruleId: "security_production_unmitigated",
        input: makeBaseInput({
          kind: "bug",
          title: "Kiểm tra phân quyền",
          description: "Tài khoản Test User 01 thấy cảnh báo bảo mật",
          security_reported: true,
          production: true,
          workaround_available: false,
        }),
        expectedSeverity: "SEV1",
        expectedHotfixEligible: true,
      },
      {
        ruleId: "data_loss_reported_floor",
        input: makeBaseInput({
          kind: "question",
          data_loss_reported: true,
          production: false,
          workaround_available: true,
        }),
        expectedSeverity: "SEV2",
        expectedHotfixEligible: true,
      },
      {
        ruleId: "data_loss_production_no_workaround",
        input: makeBaseInput({
          kind: "bug",
          title: "Kiểm tra bản ghi",
          description: "Bản ghi của Học viên Test 01 biến mất sau thao tác",
          data_loss_reported: true,
          production: true,
          workaround_available: false,
        }),
        expectedSeverity: "SEV1",
        expectedHotfixEligible: true,
      },
      {
        ruleId: "payment_production_no_workaround",
        input: makeBaseInput({
          kind: "bug",
          title: "Không thanh toán được",
          description: "Giao dịch trên product-alpha thất bại hoàn toàn",
          payment_or_billing: true,
          production: true,
          workaround_available: false,
        }),
        expectedSeverity: "SEV1",
        expectedHotfixEligible: true,
      },
      {
        ruleId: "payment_production_with_workaround",
        input: makeBaseInput({
          kind: "bug",
          title: "Cổng phụ hoạt động",
          description: "Cổng chính bận nhưng chuyển khoản thủ công vẫn được",
          payment_or_billing: true,
          production: true,
          workaround_available: true,
        }),
        expectedSeverity: "SEV2",
        expectedHotfixEligible: true,
      },
      {
        ruleId: "payment_non_production",
        input: makeBaseInput({
          kind: "question",
          payment_or_billing: true,
          production: false,
        }),
        expectedSeverity: "SEV3",
        expectedHotfixEligible: false,
      },
      {
        ruleId: "prod_mass_outage_no_workaround",
        input: makeBaseInput({
          kind: "bug",
          title: "Ảnh hưởng diện rộng",
          description: "Nhiều tài khoản gặp gián đoạn",
          production: true,
          affected_users_estimate: 100,
          workaround_available: false,
        }),
        expectedSeverity: "SEV1",
        expectedHotfixEligible: true,
      },
      {
        ruleId: "mass_users_affected",
        input: makeBaseInput({
          kind: "question",
          production: false,
          affected_users_estimate: 120,
        }),
        expectedSeverity: "SEV2",
        expectedHotfixEligible: true,
      },
      {
        ruleId: "prod_multi_users_no_workaround",
        input: makeBaseInput({
          kind: "bug",
          title: "Nhiều tài khoản bị chặn",
          description: "12 học viên không mở được bài tập",
          production: true,
          affected_users_estimate: 12,
          workaround_available: false,
        }),
        expectedSeverity: "SEV2",
        expectedHotfixEligible: true,
      },
      {
        ruleId: "prod_bug_no_workaround",
        input: makeBaseInput({
          kind: "bug",
          title: "Kẹt bước xác nhận",
          description: "Một người dùng không qua được bước xác nhận",
          production: true,
          affected_users_estimate: 1,
          workaround_available: false,
        }),
        expectedSeverity: "SEV2",
        expectedHotfixEligible: true,
      },
      {
        ruleId: "multi_users_affected",
        input: makeBaseInput({
          kind: "question",
          production: false,
          affected_users_estimate: 3,
        }),
        expectedSeverity: "SEV3",
        expectedHotfixEligible: false,
      },
      {
        ruleId: "kw_critical_outage",
        input: makeBaseInput({
          kind: "question",
          title: "Hệ thống sập toàn bộ",
          description: "Mọi người không truy cập được product-alpha",
        }),
        expectedSeverity: "SEV2",
        expectedHotfixEligible: true,
      },
      {
        ruleId: "kw_security_indicator",
        input: makeBaseInput({
          kind: "question",
          title: "Cảnh báo lộ mật khẩu",
          description: "Nghi ngờ rò rỉ dữ liệu người dùng test",
        }),
        expectedSeverity: "SEV2",
        expectedHotfixEligible: true,
      },
      {
        ruleId: "kw_data_loss_indicator",
        input: makeBaseInput({
          kind: "question",
          title: "Mất dữ liệu đơn hàng",
          description: "Sau khi lưu thì dữ liệu bị mất",
        }),
        expectedSeverity: "SEV2",
        expectedHotfixEligible: true,
      },
      {
        ruleId: "kw_major_impact",
        input: makeBaseInput({
          kind: "question",
          title: "Không đăng nhập được",
          description: "Trang trả về lỗi 500 liên tục",
        }),
        expectedSeverity: "SEV2",
        expectedHotfixEligible: true,
      },
      {
        ruleId: "kw_bug_indicator",
        input: makeBaseInput({
          kind: "question",
          title: "Nút lưu không bấm được",
          description: "Học viên Test 01 gặp lỗi khi bấm nút lưu",
        }),
        expectedSeverity: "SEV3",
        expectedHotfixEligible: false,
      },
    ];

    it("has a dedicated test case for every rule ID in SUPPORT_SEVERITY_RULES_TABLE", () => {
      const tableRuleIds = SUPPORT_SEVERITY_RULES_TABLE.map((r) => r.id).sort();
      const testedRuleIds = ruleCases.map((c) => c.ruleId).sort();
      expect(testedRuleIds).toEqual(tableRuleIds);
    });

    it.each(ruleCases)(
      "rule $ruleId suggests $expectedSeverity (hotfixEligible=$expectedHotfixEligible)",
      ({ ruleId, input, expectedSeverity, expectedHotfixEligible }) => {
        const result = suggestSeverity(input);
        expect(result.suggested).toBe(expectedSeverity);
        expect(result.reasons).toContain(ruleId);
        expect(result.hotfixEligible).toBe(expectedHotfixEligible);
        expect(result.slaTargets).toEqual(DEFAULT_SUPPORT_SLA_TARGETS[expectedSeverity]);
        expect(result.requiresHuman).toBe(true);
      },
    );
  });

  describe("security and data_loss floor invariants", () => {
    it("never suggests lower than SEV2 when security_reported, triage_category=security, or data_loss_reported is set", () => {
      const floorInputs: SupportSeverityInput[] = [
        makeBaseInput({
          kind: "question",
          triage_category: "faq",
          security_reported: true,
          production: false,
          workaround_available: true,
          affected_users_estimate: 0,
          title: "Câu hỏi nhỏ không gấp (minor sev4)",
          description: "Hướng dẫn cách kiểm tra bảo mật thông thường",
        }),
        makeBaseInput({
          kind: "feature",
          triage_category: "security",
          production: false,
          workaround_available: true,
          title: "Đề xuất tính năng mới",
          description: "Gợi ý cải tiến giao diện mức độ thấp",
        }),
        makeBaseInput({
          kind: "question",
          triage_category: "user_error",
          data_loss_reported: true,
          production: false,
          workaround_available: true,
          affected_users_estimate: 1,
          title: "Minor question about backup",
          description: "Low priority typo and minor question",
        }),
      ];

      for (const input of floorInputs) {
        const res = suggestSeverity(input);
        expect(SEVERITY_RANK[res.suggested]).toBeLessThanOrEqual(SEVERITY_RANK.SEV2);
        expect(res.hotfixEligible).toBe(true);
        expect(res.requiresHuman).toBe(true);
      }
    });

    it("escalates security_reported or data_loss_reported on production to at least SEV2 (SEV1 without workaround)", () => {
      const secProdWithWorkaround = suggestSeverity(
        makeBaseInput({
          kind: "question",
          security_reported: true,
          production: true,
          workaround_available: true,
        }),
      );
      expect(secProdWithWorkaround.suggested).toBe("SEV2");

      const secProdNoWorkaround = suggestSeverity(
        makeBaseInput({
          kind: "question",
          security_reported: true,
          production: true,
          workaround_available: false,
        }),
      );
      expect(secProdNoWorkaround.suggested).toBe("SEV1");

      const dataProdWithWorkaround = suggestSeverity(
        makeBaseInput({
          kind: "question",
          data_loss_reported: true,
          production: true,
          workaround_available: true,
        }),
      );
      expect(dataProdWithWorkaround.suggested).toBe("SEV2");

      const dataProdNoWorkaround = suggestSeverity(
        makeBaseInput({
          kind: "question",
          data_loss_reported: true,
          production: true,
          workaround_available: false,
        }),
      );
      expect(dataProdNoWorkaround.suggested).toBe("SEV1");
    });
  });

  describe("monotonic keyword rules (vi with/without diacritics, en, never downgrade)", () => {
    it("matches Vietnamese with diacritics, Vietnamese without diacritics, and English consistently", () => {
      const viDiacritics = suggestSeverity(
        makeBaseInput({
          kind: "question",
          title: "Cảnh báo lộ mật khẩu trên product-alpha",
          description: "Học viên Test 01 báo cáo truy cập trái phép",
        }),
      );
      const viNoDiacritics = suggestSeverity(
        makeBaseInput({
          kind: "question",
          title: "Canh bao lo mat khau tren product-alpha",
          description: "Hoc vien Test 01 bao cao truy cap trai phep",
        }),
      );
      const en = suggestSeverity(
        makeBaseInput({
          kind: "question",
          title: "Alert: leaked password on product-alpha",
          description: "Test User 01 reported unauthorized access",
        }),
      );

      expect(viDiacritics.suggested).toBe("SEV2");
      expect(viNoDiacritics.suggested).toBe("SEV2");
      expect(en.suggested).toBe("SEV2");
      expect(viDiacritics.reasons).toContain("kw_security_indicator");
      expect(viNoDiacritics.reasons).toContain("kw_security_indicator");
      expect(en.reasons).toContain("kw_security_indicator");
    });

    it("matches critical outage keywords in vi (with/without diacritics) and en, capped at SEV2 (D-2026-12-09-03)", () => {
      expect(
        suggestSeverity(
          makeBaseInput({
            kind: "question",
            title: "Hệ thống sập",
            description: "Toàn bộ hệ thống ngừng hoạt động hoàn toàn",
          }),
        ).suggested,
      ).toBe("SEV2");

      expect(
        suggestSeverity(
          makeBaseInput({
            kind: "question",
            title: "He thong sap",
            description: "Toan bo he thong ngung hoat dong hoan toan",
          }),
        ).suggested,
      ).toBe("SEV2");

      expect(
        suggestSeverity(
          makeBaseInput({
            kind: "question",
            title: "Complete outage",
            description: "Production down for all customers",
          }),
        ).suggested,
      ).toBe("SEV2");
    });

    it("keywords alone never reach SEV1; structured signals still do (D-2026-12-09-03)", () => {
      const kwOnly = suggestSeverity(
        makeBaseInput({ kind: "bug", title: "Complete outage", description: "Production down for all customers" }),
      );
      expect(kwOnly.suggested).toBe("SEV2");
      expect(kwOnly.reasons).toContain("kw_critical_outage");
      const structured = suggestSeverity(
        makeBaseInput({
          kind: "bug",
          title: "Complete outage",
          description: "Production down for all customers",
          production: true,
          affected_users_estimate: 150,
          workaround_available: false,
        }),
      );
      expect(structured.suggested).toBe("SEV1");
    });

    it("never allows low-severity, FAQ, feature, or lower-tier bug keywords to downgrade structured signals", () => {
      // Structured SEV1 (payment + prod + no workaround) + minor/bug keywords + FAQ text
      const sev1WithDowngradeText = suggestSeverity(
        makeBaseInput({
          kind: "bug",
          payment_or_billing: true,
          production: true,
          workaround_available: false,
          triage_category: "faq",
          title: "Câu hỏi nhỏ (minor, low priority, sev4, typo)",
          description:
            "Chỉ là góp ý đề xuất tính năng mới, bị lỗi nhỏ không gấp, làm sao để kiểm tra",
        }),
      );
      expect(sev1WithDowngradeText.suggested).toBe("SEV1");

      // Structured SEV2 (security_reported) + minor bug keyword (SEV3) + cosmetic/sev4 text
      const sev2WithDowngradeText = suggestSeverity(
        makeBaseInput({
          kind: "question",
          security_reported: true,
          production: false,
          triage_category: "faq",
          title: "How to fix minor cosmetic typo (sev4, low priority)",
          description: "Gặp lỗi nhỏ hiển thị sai nhưng chỉ là câu hỏi hướng dẫn",
        }),
      );
      expect(sev2WithDowngradeText.suggested).toBe("SEV2");

      // Baseline SEV3 bug + FAQ/feature text cannot drop to SEV4
      const sev3BugWithFaqText = suggestSeverity(
        makeBaseInput({
          kind: "bug",
          triage_category: "faq",
          title: "Câu hỏi đề xuất nhỏ (minor, sev4)",
          description: "How to use this feature, just a suggestion",
        }),
      );
      expect(sev3BugWithFaqText.suggested).toBe("SEV3");
    });

    it("does not misclassify Vietnamese FAQ words like 'trả lời' as bug keyword 'lỗi'", () => {
      const faqRes = suggestSeverity(
        makeBaseInput({
          kind: "question",
          title: "Câu trả lời mẫu ở đâu?",
          description: "Xin hỏi cách xem lời nhắn và lời khuyên sử dụng",
        }),
      );
      expect(faqRes.suggested).toBe("SEV4");
      expect(faqRes.reasons).toEqual(["baseline_question_or_feature"]);
    });

    it("is deterministic and never mutates caller input", () => {
      const input = Object.freeze(
        makeBaseInput({
          kind: "bug",
          production: true,
          payment_or_billing: true,
          workaround_available: false,
          title: "Lỗi thanh toán trên production",
          description: "Học viên Test 01 không thanh toán được",
        }),
      );
      const first = suggestSeverity(input);
      const second = suggestSeverity(input);
      expect(first).toEqual(second);
    });
  });

  describe("applyHumanSeverityOverride", () => {
    it("preserves original suggestion, marks overridden=true when changed, and keeps requiresHuman=true", () => {
      const suggestion = suggestSeverity(
        makeBaseInput({
          kind: "bug",
          title: "Lỗi hiển thị nhỏ",
          description: "Nút hủy hơi lệch trên trình duyệt",
        }),
      );
      expect(suggestion.suggested).toBe("SEV3");

      const overridden = applyHumanSeverityOverride(suggestion, {
        github_user_id: 900000001,
        severity: "SEV2",
        reason: "Affects checkout confirmation modal for all mobile users on production.",
      });

      expect(overridden.suggested).toBe("SEV3");
      expect(overridden.selected).toBe("SEV2");
      expect(overridden.overridden).toBe(true);
      expect(overridden.reasons).toEqual(suggestion.reasons);
      expect(overridden.slaTargets).toEqual(DEFAULT_SUPPORT_SLA_TARGETS.SEV2);
      expect(overridden.suggestedSlaTargets).toEqual(DEFAULT_SUPPORT_SLA_TARGETS.SEV3);
      expect(overridden.hotfixEligible).toBe(true);
      expect(overridden.suggestedHotfixEligible).toBe(false);
      expect(overridden.decidedByGithubUserId).toBe(900000001);
      expect(overridden.requiresHuman).toBe(true);
      // Original suggestion object remains untouched
      expect(suggestion.suggested).toBe("SEV3");
    });

    it("sets overridden=false when human confirms the same severity", () => {
      const suggestion = suggestSeverity(
        makeBaseInput({
          kind: "bug",
          security_reported: true,
          production: true,
          workaround_available: false,
        }),
      );
      expect(suggestion.suggested).toBe("SEV1");

      const confirmed = applyHumanSeverityOverride(suggestion, {
        github_user_id: 900000002,
        severity: "SEV1",
        reason: "Confirmed active security issue on production; escalating to hotfix review.",
      });

      expect(confirmed.suggested).toBe("SEV1");
      expect(confirmed.selected).toBe("SEV1");
      expect(confirmed.overridden).toBe(false);
      expect(confirmed.hotfixEligible).toBe(true);
      expect(confirmed.requiresHuman).toBe(true);
    });

    it("rejects short reason (<10 chars), overlong reason (>500 chars), null bytes, non-numeric/invalid github_user_id, and extra keys", () => {
      const suggestion = suggestSeverity(makeBaseInput());

      // Short reason (even when padded with spaces)
      expect(() =>
        applyHumanSeverityOverride(suggestion, {
          github_user_id: 900000001,
          severity: "SEV2",
          reason: "too short",
        }),
      ).toThrow();
      expect(() =>
        applyHumanSeverityOverride(suggestion, {
          github_user_id: 900000001,
          severity: "SEV2",
          reason: "   short   ",
        }),
      ).toThrow();

      // Reason > 500 chars
      expect(() =>
        applyHumanSeverityOverride(suggestion, {
          github_user_id: 900000001,
          severity: "SEV2",
          reason: "x".repeat(SUPPORT_SEVERITY_OVERRIDE_REASON_MAX_CHARS + 1),
        }),
      ).toThrow();

      // Null byte in reason
      expect(() =>
        applyHumanSeverityOverride(suggestion, {
          github_user_id: 900000001,
          severity: "SEV2",
          reason: "Valid length reason with\u0000null byte",
        }),
      ).toThrow();

      // Non-numeric / non-positive / float github_user_id
      expect(
        SupportSeverityOverrideInputSchema.safeParse({
          github_user_id: "900000001",
          severity: "SEV2",
          reason: "Valid override reason text here.",
        }).success,
      ).toBe(false);
      expect(
        SupportSeverityOverrideInputSchema.safeParse({
          github_user_id: 0,
          severity: "SEV2",
          reason: "Valid override reason text here.",
        }).success,
      ).toBe(false);
      expect(
        SupportSeverityOverrideInputSchema.safeParse({
          github_user_id: -5,
          severity: "SEV2",
          reason: "Valid override reason text here.",
        }).success,
      ).toBe(false);
      expect(
        SupportSeverityOverrideInputSchema.safeParse({
          github_user_id: 12.34,
          severity: "SEV2",
          reason: "Valid override reason text here.",
        }).success,
      ).toBe(false);

      // Extra unknown key rejected (.strict())
      expect(
        SupportSeverityOverrideInputSchema.safeParse({
          github_user_id: 900000001,
          severity: "SEV2",
          reason: "Valid override reason text here.",
          auto_open_hotfix: true,
        }).success,
      ).toBe(false);

      // Boundary valid 10 chars and 500 chars
      expect(SUPPORT_SEVERITY_OVERRIDE_REASON_MIN_CHARS).toBe(10);
      expect(SUPPORT_SEVERITY_OVERRIDE_REASON_MAX_CHARS).toBe(500);
      expect(
        applyHumanSeverityOverride(suggestion, {
          github_user_id: 900000001,
          severity: "SEV3",
          reason: "1234567890",
        }).overrideReason,
      ).toBe("1234567890");
    });
  });

  describe("bundle safety", () => {
    it("exports support-severity symbols through barrel without node:* imports", () => {
      expect("suggestSeverity" in barrel).toBe(true);
      expect("applyHumanSeverityOverride" in barrel).toBe(true);
      expect("DEFAULT_SUPPORT_SLA_TARGETS" in barrel).toBe(true);
      expect("SupportSeverityInputSchema" in barrel).toBe(true);
      expect("SupportSeveritySuggestionSchema" in barrel).toBe(true);
      expect("SupportSeverityOverrideInputSchema" in barrel).toBe(true);
      expect("SupportSeverityOverrideResultSchema" in barrel).toBe(true);
      const src = readFileSync(path.join(__dirname, "support-severity.ts"), "utf8");
      expect(src).not.toMatch(/["']node:/);
    });
  });
});
