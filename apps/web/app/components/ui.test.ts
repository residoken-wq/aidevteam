import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EmptyState, PageHeader } from "./ui";

describe("UI components (UX-04)", () => {
  it("PageHeader renders breadcrumbs when provided", () => {
    const html = renderToStaticMarkup(
      createElement(PageHeader, {
        breadcrumbs: [
          { label: "Tổng quan", href: "/dashboard" },
          { label: "Dự án" },
        ],
        title: "Dự án",
      }),
    );

    expect(html).toContain('aria-label="Breadcrumb"');
    expect(html).toContain('href="/dashboard"');
    expect(html).toContain('aria-current="page"');
  });

  it("EmptyState renders CTA only when action is provided (permission-aware)", () => {
    const canWrite = true;
    const withCta = renderToStaticMarkup(
      createElement(EmptyState, {
        testId: "empty-test",
        title: "Chưa có dữ liệu",
        description: "Hướng dẫn tạo mới",
        action: canWrite
          ? createElement("button", { type: "button" }, "Tạo mới")
          : undefined,
      }),
    );
    expect(withCta).toContain("empty-state-action");
    expect(withCta).toContain("Tạo mới");

    const cannotWrite = false;
    const withoutCta = renderToStaticMarkup(
      createElement(EmptyState, {
        testId: "empty-test",
        title: "Chưa có dữ liệu",
        description: "Chưa có mục nào",
        action: cannotWrite
          ? createElement("button", { type: "button" }, "Tạo mới")
          : undefined,
      }),
    );
    expect(withoutCta).not.toContain("empty-state-action");
    expect(withoutCta).not.toContain("Tạo mới");
  });
});
