import { describe, expect, it } from "vitest";
import { AGENT_TEMPLATES, getAgentTemplate } from "./agent-templates";

const FORM_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

describe("agent-templates (UXR-7)", () => {
  it("provides Dev, Reviewer, Viết tài liệu, and Tuỳ chỉnh templates", () => {
    const labels = AGENT_TEMPLATES.map((t) => t.label);
    expect(labels).toContain("Dev");
    expect(labels).toContain("Reviewer");
    expect(labels).toContain("Viết tài liệu");
    expect(labels).toContain("Tuỳ chỉnh");
  });

  it("ensures every non-custom template slug and capabilities match the form slug pattern", () => {
    for (const tpl of AGENT_TEMPLATES) {
      if (tpl.key === "custom") {
        expect(tpl.slug).toBe("");
        continue;
      }
      expect(tpl.slug).toMatch(FORM_SLUG_RE);
      expect(tpl.name.length).toBeGreaterThan(0);
      expect(tpl.description.length).toBeGreaterThan(0);
      const caps = tpl.capabilities
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
      expect(caps.length).toBeGreaterThan(0);
      for (const cap of caps) {
        expect(cap).toMatch(FORM_SLUG_RE);
      }
    }
  });

  it("falls back to custom template for unknown keys", () => {
    expect(getAgentTemplate("unknown").key).toBe("custom");
  });
});
