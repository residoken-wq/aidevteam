import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FilterToolbar } from "./filter-toolbar";
import { MobileCardList } from "./responsive-list";

describe("MobileCardList (UX-03)", () => {
  it("renders null when items is empty", () => {
    const html = renderToStaticMarkup(
      React.createElement(MobileCardList, {
        items: [],
        ariaLabel: "Danh sách trống",
      }),
    );
    expect(html).toBe("");
  });

  it("renders cards with title, badge, primary fields, details toggle, and actions", () => {
    const html = renderToStaticMarkup(
      React.createElement(MobileCardList, {
        ariaLabel: "Danh sách dự án",
        testId: "projects-mobile-list",
        items: [
          {
            key: "alpha",
            testId: "project-alpha-card",
            title: "Alpha Project",
            badge: React.createElement("span", { className: "badge badge-success" }, "Đang hoạt động"),
            fields: [
              { label: "Mã", value: "alpha" },
              { label: "Ưu tiên", value: "Cao" },
            ],
            details: [{ label: "Mô tả", value: "Dự án thử nghiệm" }],
            actions: React.createElement("button", { type: "button", className: "btn btn-sm" }, "Mở"),
          },
        ],
      }),
    );

    expect(html).toContain('data-testid="projects-mobile-list"');
    expect(html).toContain('aria-label="Danh sách dự án"');
    expect(html).toContain('data-testid="project-alpha-card"');
    expect(html).toContain("Alpha Project");
    expect(html).toContain("Đang hoạt động");
    expect(html).toContain("Mã");
    expect(html).toContain("alpha");
    expect(html).toContain("<details");
    expect(html).toContain("Chi tiết");
    expect(html).toContain("Dự án thử nghiệm");
    expect(html).toContain("Mở");
  });

  it("omits details block when details is undefined or empty", () => {
    const html = renderToStaticMarkup(
      React.createElement(MobileCardList, {
        ariaLabel: "Danh sách thành viên",
        items: [
          {
            key: "1",
            title: "Test User 01",
            fields: [{ label: "GitHub ID", value: 900000001 }],
          },
        ],
      }),
    );

    expect(html).toContain("Test User 01");
    expect(html).toContain("900000001");
    expect(html).not.toContain("<details");
  });
});

describe("FilterToolbar (UX-03)", () => {
  it("renders toggle button with active count badge and panel", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        FilterToolbar,
        {
          label: "Bộ lọc",
          activeCount: 2,
          testId: "runs-filter",
        },
        React.createElement("form", { method: "get" }, "Form fields"),
      ),
    );

    expect(html).toContain('data-testid="runs-filter"');
    expect(html).toContain('data-testid="runs-filter-toggle"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Bộ lọc");
    expect(html).toContain(">2<");
    expect(html).toContain("Form fields");
  });
});
