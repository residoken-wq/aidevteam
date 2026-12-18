import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GuidedEmptyState } from "./empty-state";

describe("GuidedEmptyState (UXR-7)", () => {
  it("renders title, 1-sentence guidance, and primary action button when permitted", () => {
    const html = renderToStaticMarkup(
      createElement(GuidedEmptyState, {
        testId: "empty-test",
        title: "Chưa có agent nào.",
        description: "Tạo agent đầu tiên để phân công và thực thi task.",
        actionHref: "#create-agent",
        actionLabel: "Tạo agent",
        canAction: true,
      }),
    );

    expect(html).toContain('data-testid="empty-test"');
    expect(html).toContain("Chưa có agent nào.");
    expect(html).toContain("Tạo agent đầu tiên để phân công và thực thi task.");
    expect(html).toContain('href="#create-agent"');
    expect(html).toContain("btn-primary");
    expect(html).toContain("Tạo agent");
  });

  it("hides primary action button and uses fallback description when user lacks permission", () => {
    const html = renderToStaticMarkup(
      createElement(GuidedEmptyState, {
        testId: "empty-test-readonly",
        title: "Chưa có agent nào.",
        description: "Tạo agent đầu tiên để phân công và thực thi task.",
        readonlyDescription: "Chưa có agent nào trong tổ chức này.",
        actionHref: "#create-agent",
        actionLabel: "Tạo agent",
        canAction: false,
      }),
    );

    expect(html).toContain("Chưa có agent nào trong tổ chức này.");
    expect(html).not.toContain('href="#create-agent"');
    expect(html).not.toContain("Tạo agent");
    expect(html).not.toContain('href="/guide"');
  });

  it("renders guide link only when showGuideLink is true", () => {
    const html = renderToStaticMarkup(
      createElement(GuidedEmptyState, {
        testId: "empty-test-guide",
        title: "Chưa có task nào.",
        description: "Tạo task đầu tiên để giao cho agent.",
        showGuideLink: true,
      }),
    );

    expect(html).toContain('href="/guide"');
    expect(html).toContain("Xem hướng dẫn");
  });
});
