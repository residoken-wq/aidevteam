import { DEFAULT_SUPPORT_SLA_TARGETS } from "@aidevteam/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./server-api", () => ({
  apiGet: vi.fn().mockResolvedValue(null),
}));

import GuidePage from "../app/guide/page";
import {
  GUIDE_FAQS,
  GUIDE_GLOSSARY,
  GUIDE_STEPS,
  GUIDE_SUPPORT_STEPS,
} from "./guide-content";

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

  it("contains unique, non-empty glossary terms including UXR-20 and UX-05 terms", () => {
    expect(GUIDE_GLOSSARY.length).toBeGreaterThanOrEqual(14);
    const terms = GUIDE_GLOSSARY.map((item) => item.term.trim());
    expect(new Set(terms).size).toBe(terms.length);
    expect(terms).toContain("Hợp đồng đã đổi sau khi duyệt");
    expect(terms).toContain("Patch đề xuất");
    expect(terms).toContain("Đồng bộ từ GitHub");
    expect(terms).toContain("SEV1–SEV4");
    expect(terms).toContain("KB");
    expect(terms).toContain("Ticket");
    expect(terms).toContain("Bản nháp phản hồi");

    const sevGlossary = GUIDE_GLOSSARY.find((item) => item.term === "SEV1–SEV4");
    expect(sevGlossary?.definition).toContain(
      String(DEFAULT_SUPPORT_SLA_TARGETS.SEV1.first_response_minutes),
    );
    expect(sevGlossary?.definition).toContain(
      String(DEFAULT_SUPPORT_SLA_TARGETS.SEV1.update_interval_minutes),
    );
    expect(sevGlossary?.definition).toContain(
      String(DEFAULT_SUPPORT_SLA_TARGETS.SEV2.first_response_minutes),
    );
    expect(sevGlossary?.definition).toContain(
      String(DEFAULT_SUPPORT_SLA_TARGETS.SEV2.update_interval_minutes),
    );
    expect(sevGlossary?.definition).toContain(
      String(DEFAULT_SUPPORT_SLA_TARGETS.SEV3.first_response_minutes),
    );
    expect(sevGlossary?.definition).toContain(
      String(DEFAULT_SUPPORT_SLA_TARGETS.SEV3.update_interval_minutes),
    );
    expect(sevGlossary?.definition).toContain(
      String(DEFAULT_SUPPORT_SLA_TARGETS.SEV4.first_response_minutes),
    );
    expect(sevGlossary?.definition).toContain(
      String(DEFAULT_SUPPORT_SLA_TARGETS.SEV4.update_interval_minutes),
    );

    for (const item of GUIDE_GLOSSARY) {
      expect(item.term.trim().length).toBeGreaterThan(0);
      expect(item.definition.trim().length).toBeGreaterThan(0);
    }
  });

  it("contains unique FAQ ids and non-empty answers including UXR-20, UXR-22, and UX-05 FAQs", () => {
    expect(GUIDE_FAQS).toHaveLength(11);
    const ids = GUIDE_FAQS.map((faq) => faq.id.trim());
    expect(new Set(ids).size).toBe(ids.length);
    const reapprovalFaq = GUIDE_FAQS.find((faq) => faq.id === "contract-reapproval-on-edit");
    expect(reapprovalFaq).toBeDefined();
    expect(reapprovalFaq?.question).toBe("Vì sao hợp đồng đã duyệt lại về Chờ duyệt?");
    expect(reapprovalFaq?.answer).toContain("tab Hợp đồng");

    expect(ids).toContain("support-ai-auto-reply");
    expect(ids).toContain("support-who-decides-sev");
    expect(ids).toContain("support-security-ticket-task");

    for (const faq of GUIDE_FAQS) {
      expect(faq.id.trim().length).toBeGreaterThan(0);
      expect(faq.question.trim().length).toBeGreaterThan(0);
      expect(faq.answer.trim().length).toBeGreaterThan(0);
    }
  });
});

describe("guide-content CSKH (UX-05)", () => {
  it("contains 5-7 ordered support steps with unique ids and valid internal hrefs", () => {
    expect(GUIDE_SUPPORT_STEPS.length).toBeGreaterThanOrEqual(5);
    expect(GUIDE_SUPPORT_STEPS.length).toBeLessThanOrEqual(7);
    expect(GUIDE_SUPPORT_STEPS.map((s) => s.order)).toEqual(
      GUIDE_SUPPORT_STEPS.map((_, idx) => idx + 1),
    );

    const supportIds = GUIDE_SUPPORT_STEPS.map((s) => s.id);
    expect(new Set(supportIds).size).toBe(supportIds.length);
    const allIds = [...GUIDE_STEPS.map((s) => s.id), ...supportIds];
    expect(new Set(allIds).size).toBe(allIds.length);

    for (const step of GUIDE_SUPPORT_STEPS) {
      expect(step.href.startsWith("/")).toBe(true);
      expect(step.href).not.toContain("[slug]");
      expect(step.title.trim().length).toBeGreaterThan(0);
      expect(step.action.trim().length).toBeGreaterThan(0);
      expect(step.why.trim().length).toBeGreaterThan(0);
      expect(step.actionLabel.trim().length).toBeGreaterThan(0);
    }

    const hasHumanDecisionStep = GUIDE_SUPPORT_STEPS.some((step) => {
      const text = `${step.title} ${step.action} ${step.why}`.toLowerCase();
      return (text.includes("con người") || text.includes("người")) && text.includes("quyết định");
    });
    expect(hasHumanDecisionStep).toBe(true);
  });

  it("never promises auto-sending or unreleased PR features in any guide text", () => {
    const allStrings = [
      ...GUIDE_STEPS.flatMap((s) => [s.title, s.action, s.why, s.actionLabel, s.href]),
      ...GUIDE_SUPPORT_STEPS.flatMap((s) => [s.title, s.action, s.why, s.actionLabel, s.href]),
      ...GUIDE_GLOSSARY.flatMap((g) => [g.term, g.definition]),
      ...GUIDE_FAQS.flatMap((f) => [f.question, f.answer]),
    ];

    for (const text of allStrings) {
      const lower = text.toLowerCase();
      expect(lower).not.toContain("tự động gửi");
      expect(lower).not.toContain("gửi vào widget");
      expect(lower).not.toContain("đánh dấu ticket trùng");
      expect(lower).not.toContain("đề xuất sửa kb");
    }
  });

  it("renders GuidePage with guide-support-steps section after guide-steps", async () => {
    const html = renderToStaticMarkup(await GuidePage());

    expect(html).toContain('data-testid="guide-steps"');
    expect(html).toContain('data-testid="guide-support-steps"');
    expect(html).toContain('aria-labelledby="guide-support-steps-heading"');
    expect(html).toContain('<h2 id="guide-support-steps-heading">Hỗ trợ khách hàng (CSKH)</h2>');
    expect(html).toContain('data-testid="guide-glossary"');
    expect(html).toContain('data-testid="guide-faq"');
    expect(html.indexOf('data-testid="guide-steps"')).toBeLessThan(
      html.indexOf('data-testid="guide-support-steps"'),
    );

    for (const step of GUIDE_SUPPORT_STEPS) {
      expect(html).toContain(`data-testid="guide-support-step-${step.order}"`);
      expect(html).toContain(`data-testid="guide-support-step-${step.order}-link"`);
    }
  });
});
