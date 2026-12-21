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

  it("contains unique, non-empty glossary terms including UXR-20, UX-05, and UX-07 terms", () => {
    expect(GUIDE_GLOSSARY.length).toBeGreaterThanOrEqual(18);
    const terms = GUIDE_GLOSSARY.map((item) => item.term.trim());
    expect(new Set(terms).size).toBe(terms.length);
    expect(terms).toContain("Hợp đồng đã đổi sau khi duyệt");
    expect(terms).toContain("Patch đề xuất");
    expect(terms).toContain("Đồng bộ từ GitHub");
    expect(terms).toContain("SEV1–SEV4");
    expect(terms).toContain("KB");
    expect(terms).toContain("Ticket");
    expect(terms).toContain("Bản nháp phản hồi");
    expect(terms).toContain("Ticket trùng");
    expect(terms).toContain("Đề xuất sửa KB");
    expect(terms).toContain("Nguyên tắc bốn mắt");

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

  it("contains unique FAQ ids and non-empty answers including UXR-20, UXR-22, UX-05, and UX-07 FAQs", () => {
    expect(GUIDE_FAQS).toHaveLength(13);
    const ids = GUIDE_FAQS.map((faq) => faq.id.trim());
    expect(new Set(ids).size).toBe(ids.length);
    const reapprovalFaq = GUIDE_FAQS.find((faq) => faq.id === "contract-reapproval-on-edit");
    expect(reapprovalFaq).toBeDefined();
    expect(reapprovalFaq?.question).toBe("Vì sao hợp đồng đã duyệt lại về Chờ duyệt?");
    expect(reapprovalFaq?.answer).toContain("tab Hợp đồng");

    expect(ids).toContain("support-ai-auto-reply");
    expect(ids).toContain("support-who-decides-sev");
    expect(ids).toContain("support-security-ticket-task");
    expect(ids).toContain("support-kb-proposal-self-review");
    expect(ids).toContain("support-widget-send-email");

    const selfReviewFaq = GUIDE_FAQS.find((faq) => faq.id === "support-kb-proposal-self-review");
    expect(selfReviewFaq?.question).toBe("Vì sao tôi không duyệt được đề xuất KB của mình?");
    expect(selfReviewFaq?.answer.toLowerCase()).toContain("bốn mắt");

    const widgetEmailFaq = GUIDE_FAQS.find((faq) => faq.id === "support-widget-send-email");
    expect(widgetEmailFaq?.question).toBe("Gửi vào widget có gửi email không?");
    expect(widgetEmailFaq?.answer.toLowerCase()).toContain("không");
    expect(widgetEmailFaq?.answer.toLowerCase()).toContain("widget");

    for (const faq of GUIDE_FAQS) {
      expect(faq.id.trim().length).toBeGreaterThan(0);
      expect(faq.question.trim().length).toBeGreaterThan(0);
      expect(faq.answer.trim().length).toBeGreaterThan(0);
    }
  });
});

describe("guide-content CSKH (UX-05 / UX-07)", () => {
  it("contains 8 ordered support steps with unique ids, preserved steps 1-5, and valid internal hrefs", () => {
    expect(GUIDE_SUPPORT_STEPS).toHaveLength(8);
    expect(GUIDE_SUPPORT_STEPS.map((s) => s.order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

    expect(GUIDE_SUPPORT_STEPS.slice(0, 5).map((s) => s.id)).toEqual([
      "support-product-config",
      "support-kb",
      "support-tickets",
      "support-triage-sev",
      "support-ticket-task",
    ]);
    expect(GUIDE_SUPPORT_STEPS[5]?.id).toBe("support-status-feedback");
    expect(GUIDE_SUPPORT_STEPS[6]?.id).toBe("support-duplicates");
    expect(GUIDE_SUPPORT_STEPS[7]?.id).toBe("support-kb-proposals");

    const supportIds = GUIDE_SUPPORT_STEPS.map((s) => s.id);
    expect(new Set(supportIds).size).toBe(supportIds.length);
    const allIds = [...GUIDE_STEPS.map((s) => s.id), ...supportIds];
    expect(new Set(allIds).size).toBe(allIds.length);

    for (const step of GUIDE_SUPPORT_STEPS) {
      expect(step.href).toBe("/support");
      expect(step.href).not.toContain("[slug]");
      expect(step.title.trim().length).toBeGreaterThan(0);
      expect(step.action.trim().length).toBeGreaterThan(0);
      expect(step.why.trim().length).toBeGreaterThan(0);
      expect(step.actionLabel.trim().length).toBeGreaterThan(0);
    }

    const step6 = GUIDE_SUPPORT_STEPS[5]!;
    expect(step6.action).toContain("Sao chép");
    expect(step6.action).toContain("Gửi vào widget");
    expect(step6.action.toLowerCase()).toContain("gateway");

    const step7 = GUIDE_SUPPORT_STEPS[6]!;
    expect(step7.title).toContain("Đánh dấu ticket trùng");
    expect(step7.action).toContain("Đánh dấu trùng với ticket này");
    expect(step7.action).toContain("Gỡ đánh dấu");

    const step8 = GUIDE_SUPPORT_STEPS[7]!;
    expect(step8.title).toContain("Đề xuất sửa KB");
    expect(step8.title.toLowerCase()).toContain("bốn mắt");
    expect(step8.action).toContain("org_admin");

    const hasHumanDecisionStep = GUIDE_SUPPORT_STEPS.some((step) => {
      const text = `${step.title} ${step.action} ${step.why}`.toLowerCase();
      return (text.includes("con người") || text.includes("người")) && text.includes("quyết định");
    });
    expect(hasHumanDecisionStep).toBe(true);
  });

  it("never promises auto-sending in any guide text", () => {
    const allStrings = [
      ...GUIDE_STEPS.flatMap((s) => [s.title, s.action, s.why, s.actionLabel, s.href]),
      ...GUIDE_SUPPORT_STEPS.flatMap((s) => [s.title, s.action, s.why, s.actionLabel, s.href]),
      ...GUIDE_GLOSSARY.flatMap((g) => [g.term, g.definition]),
      ...GUIDE_FAQS.flatMap((f) => [f.question, f.answer]),
    ];

    for (const text of allStrings) {
      const lower = text.toLowerCase();
      expect(lower).not.toContain("tự động gửi");
      expect(lower).not.toContain("tự gửi email");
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
