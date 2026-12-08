import { describe, expect, it } from "vitest";
import { ManagerPlanSchema, ManagerReviewSchema } from "./manager";

describe("manager contracts (P4-09, AC-2)", () => {
  const validPlan = {
    summary: "Plan summary within limit",
    steps: [
      { title: "Step 1", detail: "Step 1 detail" },
      { title: "Step 2", detail: "Step 2 detail" },
    ],
    risks: ["Risk 1", "Risk 2"],
    suggestedAcceptance: ["AC 1", "AC 2"],
  };

  const validReview = {
    verdict: "suggest_approve" as const,
    findings: [
      { severity: "info" as const, text: "Looks clean" },
      { severity: "minor" as const, text: "Could add more comments" },
    ],
    summary: "Review summary within limit",
  };

  describe("ManagerPlanSchema", () => {
    it("accepts valid plan sample", () => {
      const parsed = ManagerPlanSchema.parse(validPlan);
      expect(parsed).toEqual(validPlan);
    });

    it("rejects extra fields on root and on steps (strict)", () => {
      expect(ManagerPlanSchema.safeParse({ ...validPlan, extraField: "not_allowed" }).success).toBe(false);
      expect(
        ManagerPlanSchema.safeParse({
          ...validPlan,
          steps: [{ title: "Step 1", detail: "Detail", extraStepProp: true }],
        }).success,
      ).toBe(false);
    });

    it("rejects empty steps array (< 1) and more than 20 steps", () => {
      expect(ManagerPlanSchema.safeParse({ ...validPlan, steps: [] }).success).toBe(false);

      const twentyOneSteps = Array.from({ length: 21 }, (_, i) => ({
        title: `Step ${i + 1}`,
        detail: `Detail ${i + 1}`,
      }));
      expect(ManagerPlanSchema.safeParse({ ...validPlan, steps: twentyOneSteps }).success).toBe(false);

      const twentySteps = Array.from({ length: 20 }, (_, i) => ({
        title: `Step ${i + 1}`,
        detail: `Detail ${i + 1}`,
      }));
      expect(ManagerPlanSchema.safeParse({ ...validPlan, steps: twentySteps }).success).toBe(true);
    });

    it("enforces length limits on summary, step title, and step detail", () => {
      expect(ManagerPlanSchema.safeParse({ ...validPlan, summary: "a".repeat(2001) }).success).toBe(false);
      expect(ManagerPlanSchema.safeParse({ ...validPlan, summary: "a".repeat(2000) }).success).toBe(true);

      expect(
        ManagerPlanSchema.safeParse({
          ...validPlan,
          steps: [{ title: "a".repeat(201), detail: "detail" }],
        }).success,
      ).toBe(false);

      expect(
        ManagerPlanSchema.safeParse({
          ...validPlan,
          steps: [{ title: "title", detail: "a".repeat(2001) }],
        }).success,
      ).toBe(false);
    });

    it("enforces length and count limits on risks", () => {
      const elevenRisks = Array.from({ length: 11 }, (_, i) => `Risk ${i + 1}`);
      expect(ManagerPlanSchema.safeParse({ ...validPlan, risks: elevenRisks }).success).toBe(false);

      const tenRisks = Array.from({ length: 10 }, (_, i) => `Risk ${i + 1}`);
      expect(ManagerPlanSchema.safeParse({ ...validPlan, risks: tenRisks }).success).toBe(true);

      expect(
        ManagerPlanSchema.safeParse({ ...validPlan, risks: ["a".repeat(501)] }).success,
      ).toBe(false);
      expect(
        ManagerPlanSchema.safeParse({ ...validPlan, risks: ["a".repeat(500)] }).success,
      ).toBe(true);
    });

    it("enforces length and count limits on suggestedAcceptance", () => {
      const twentyOneAC = Array.from({ length: 21 }, (_, i) => `AC ${i + 1}`);
      expect(ManagerPlanSchema.safeParse({ ...validPlan, suggestedAcceptance: twentyOneAC }).success).toBe(false);

      const twentyAC = Array.from({ length: 20 }, (_, i) => `AC ${i + 1}`);
      expect(ManagerPlanSchema.safeParse({ ...validPlan, suggestedAcceptance: twentyAC }).success).toBe(true);

      expect(
        ManagerPlanSchema.safeParse({ ...validPlan, suggestedAcceptance: ["a".repeat(501)] }).success,
      ).toBe(false);
      expect(
        ManagerPlanSchema.safeParse({ ...validPlan, suggestedAcceptance: ["a".repeat(500)] }).success,
      ).toBe(true);
    });
  });

  describe("ManagerReviewSchema", () => {
    it("accepts valid review sample with allowed verdicts", () => {
      for (const verdict of ["suggest_approve", "suggest_changes", "needs_human"] as const) {
        const parsed = ManagerReviewSchema.parse({ ...validReview, verdict });
        expect(parsed.verdict).toBe(verdict);
      }
    });

    it("rejects verdicts outside allowed list (e.g. 'approve', 'reject')", () => {
      expect(ManagerReviewSchema.safeParse({ ...validReview, verdict: "approve" }).success).toBe(false);
      expect(ManagerReviewSchema.safeParse({ ...validReview, verdict: "reject" }).success).toBe(false);
      expect(ManagerReviewSchema.safeParse({ ...validReview, verdict: "approved" }).success).toBe(false);
      expect(ManagerReviewSchema.safeParse({ ...validReview, verdict: "suggest_reject" }).success).toBe(false);
    });

    it("rejects extra fields on root and on findings (strict)", () => {
      expect(ManagerReviewSchema.safeParse({ ...validReview, extra: "bad" }).success).toBe(false);
      expect(
        ManagerReviewSchema.safeParse({
          ...validReview,
          findings: [{ severity: "info", text: "good", extra: 123 }],
        }).success,
      ).toBe(false);
    });

    it("enforces findings count limit (<= 30) and severities", () => {
      const thirtyOneFindings = Array.from({ length: 31 }, (_, i) => ({
        severity: "info" as const,
        text: `Finding ${i + 1}`,
      }));
      expect(ManagerReviewSchema.safeParse({ ...validReview, findings: thirtyOneFindings }).success).toBe(false);

      const thirtyFindings = Array.from({ length: 30 }, (_, i) => ({
        severity: "info" as const,
        text: `Finding ${i + 1}`,
      }));
      expect(ManagerReviewSchema.safeParse({ ...validReview, findings: thirtyFindings }).success).toBe(true);

      expect(
        ManagerReviewSchema.safeParse({
          ...validReview,
          findings: [{ severity: "critical" as unknown as "info", text: "Bad severity" }],
        }).success,
      ).toBe(false);

      expect(
        ManagerReviewSchema.safeParse({
          ...validReview,
          findings: [{ severity: "major", text: "a".repeat(1001) }],
        }).success,
      ).toBe(false);
    });

    it("enforces summary length limit (<= 2000)", () => {
      expect(ManagerReviewSchema.safeParse({ ...validReview, summary: "a".repeat(2001) }).success).toBe(false);
      expect(ManagerReviewSchema.safeParse({ ...validReview, summary: "a".repeat(2000) }).success).toBe(true);
    });

    it("FIX-02: rejects null bytes in ManagerPlanSchema and ManagerReviewSchema while accepting Vietnamese text", () => {
      expect(ManagerPlanSchema.safeParse({ ...validPlan, summary: "Tóm tắt\u0000" }).success).toBe(false);
      expect(
        ManagerPlanSchema.safeParse({
          ...validPlan,
          steps: [{ title: "Bước\u00001", detail: "Chi tiết" }],
        }).success,
      ).toBe(false);
      expect(
        ManagerPlanSchema.safeParse({
          ...validPlan,
          steps: [{ title: "Bước 1", detail: "Chi tiết\u0000" }],
        }).success,
      ).toBe(false);
      expect(ManagerPlanSchema.safeParse({ ...validPlan, risks: ["Rủi ro\u0000"] }).success).toBe(false);
      expect(ManagerPlanSchema.safeParse({ ...validPlan, suggestedAcceptance: ["Tiêu chí\u0000"] }).success).toBe(false);
      expect(
        ManagerPlanSchema.safeParse({
          summary: "Kế hoạch triển khai tiếng Việt",
          steps: [{ title: "Bước 1", detail: "Kiểm tra đầu vào có dấu" }],
          risks: ["Rủi ro thấp"],
          suggestedAcceptance: ["Đạt toàn bộ kiểm thử"],
        }).success,
      ).toBe(true);

      expect(ManagerReviewSchema.safeParse({ ...validReview, summary: "Đánh giá\u0000" }).success).toBe(false);
      expect(
        ManagerReviewSchema.safeParse({
          ...validReview,
          findings: [{ severity: "minor", text: "Phát hiện\u0000lỗi" }],
        }).success,
      ).toBe(false);
      expect(
        ManagerReviewSchema.safeParse({
          verdict: "suggest_approve",
          findings: [{ severity: "info", text: "Mã nguồn rõ ràng, tuân thủ quy chuẩn tiếng Việt." }],
          summary: "Đề xuất phê duyệt sau kiểm thử.",
        }).success,
      ).toBe(true);
    });
  });
});
