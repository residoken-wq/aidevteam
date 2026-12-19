import { describe, expect, it } from "vitest";
import { GUIDE_FAQS, GUIDE_GLOSSARY, GUIDE_STEPS } from "./guide-content";

describe("guide-content (UXR-20)", () => {
  it("contains 7 ordered steps with internal hrefs starting with /", () => {
    expect(GUIDE_STEPS).toHaveLength(7);
    expect(GUIDE_STEPS.map((s) => s.order)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const stepIds = GUIDE_STEPS.map((s) => s.id);
    expect(new Set(stepIds).size).toBe(stepIds.length);
    for (const step of GUIDE_STEPS) {
      expect(step.href.startsWith("/")).toBe(true);
      expect(step.title.trim().length).toBeGreaterThan(0);
      expect(step.action.trim().length).toBeGreaterThan(0);
      expect(step.why.trim().length).toBeGreaterThan(0);
      expect(step.actionLabel.trim().length).toBeGreaterThan(0);
    }
  });

  it("contains unique, non-empty glossary terms including UXR-20 terms", () => {
    expect(GUIDE_GLOSSARY.length).toBeGreaterThanOrEqual(11);
    const terms = GUIDE_GLOSSARY.map((item) => item.term.trim());
    expect(new Set(terms).size).toBe(terms.length);
    expect(terms).toContain("Hợp đồng đã đổi sau khi duyệt");
    expect(terms).toContain("Patch đề xuất");
    expect(terms).toContain("Đồng bộ từ GitHub");
    for (const item of GUIDE_GLOSSARY) {
      expect(item.term.trim().length).toBeGreaterThan(0);
      expect(item.definition.trim().length).toBeGreaterThan(0);
    }
  });

  it("contains unique FAQ ids and non-empty answers including UXR-20 and UXR-22 FAQs", () => {
    expect(GUIDE_FAQS).toHaveLength(8);
    const ids = GUIDE_FAQS.map((faq) => faq.id.trim());
    expect(new Set(ids).size).toBe(ids.length);
    const reapprovalFaq = GUIDE_FAQS.find((faq) => faq.id === "contract-reapproval-on-edit");
    expect(reapprovalFaq).toBeDefined();
    expect(reapprovalFaq?.question).toBe("Vì sao hợp đồng đã duyệt lại về Chờ duyệt?");
    expect(reapprovalFaq?.answer).toContain("tab Hợp đồng");
    for (const faq of GUIDE_FAQS) {
      expect(faq.id.trim().length).toBeGreaterThan(0);
      expect(faq.question.trim().length).toBeGreaterThan(0);
      expect(faq.answer.trim().length).toBeGreaterThan(0);
    }
  });
});
