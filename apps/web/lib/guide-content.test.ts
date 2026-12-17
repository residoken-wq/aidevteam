import { describe, expect, it } from "vitest";
import { GUIDE_FAQS, GUIDE_GLOSSARY, GUIDE_STEPS } from "./guide-content";

describe("guide-content (UXR-9)", () => {
  it("contains 6 ordered steps with internal hrefs starting with /", () => {
    expect(GUIDE_STEPS).toHaveLength(6);
    expect(GUIDE_STEPS.map((s) => s.order)).toEqual([1, 2, 3, 4, 5, 6]);
    for (const step of GUIDE_STEPS) {
      expect(step.href.startsWith("/")).toBe(true);
      expect(step.title.trim().length).toBeGreaterThan(0);
      expect(step.action.trim().length).toBeGreaterThan(0);
      expect(step.why.trim().length).toBeGreaterThan(0);
      expect(step.actionLabel.trim().length).toBeGreaterThan(0);
    }
  });

  it("contains unique, non-empty glossary terms", () => {
    expect(GUIDE_GLOSSARY.length).toBeGreaterThanOrEqual(8);
    const terms = GUIDE_GLOSSARY.map((item) => item.term.trim());
    expect(new Set(terms).size).toBe(terms.length);
    for (const item of GUIDE_GLOSSARY) {
      expect(item.term.trim().length).toBeGreaterThan(0);
      expect(item.definition.trim().length).toBeGreaterThan(0);
    }
  });

  it("contains the expected FAQ items with non-empty answers", () => {
    expect(GUIDE_FAQS).toHaveLength(4);
    for (const faq of GUIDE_FAQS) {
      expect(faq.question.trim().length).toBeGreaterThan(0);
      expect(faq.answer.trim().length).toBeGreaterThan(0);
    }
  });
});
