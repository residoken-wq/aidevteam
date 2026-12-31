import type { AgentConfigVersion } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentVersionHistory, describeVersionChanges } from "./version-history";

const v1: AgentConfigVersion = {
  id: "a0000000-0000-4000-a000-000000000001",
  version: 1,
  name: "Backend Dev",
  title: "Engineer",
  model: "claude-opus-5-5",
  providerAccountSlug: "claude-main",
  providerAccountName: "Claude Main",
  description: "Builds APIs",
  capabilities: ["backend"],
  maxActiveTasks: 3,
  createdAt: "2026-12-31T08:00:00.000Z",
};

const v2: AgentConfigVersion = {
  ...v1,
  id: "a0000000-0000-4000-a000-000000000002",
  version: 2,
  title: "Senior Engineer",
  model: null,
  capabilities: ["backend", "sql"],
  maxActiveTasks: 5,
  createdAt: "2026-12-31T09:00:00.000Z",
};

describe("AgentVersionHistory & describeVersionChanges (P2-05B)", () => {
  it("describes initial version and field-by-field diffs in plain text", () => {
    const initText = describeVersionChanges(v1, undefined);
    expect(initText).toContain("Khởi tạo");
    expect(initText).toContain("Tên: Backend Dev");
    expect(initText).toContain("Model: claude-opus-5-5");
    expect(initText).toContain("Tài khoản provider: Claude Main");

    const diffText = describeVersionChanges(v2, v1);
    expect(diffText).toContain("Chức danh: Engineer → Senior Engineer");
    expect(diffText).toContain("Model: claude-opus-5-5 → (mặc định)");
    expect(diffText).toContain("Năng lực: backend → backend, sql");
    expect(diffText).toContain("Số việc tối đa: 3 → 5");
    expect(diffText).not.toContain("Tên:");
  });

  it("renders Lịch sử cấu hình table with version, timestamp, diff column, and escapes HTML as plain text", () => {
    const xssVersion: AgentConfigVersion = {
      ...v2,
      description: '<script>alert("xss")</script>',
    };
    const html = renderToStaticMarkup(
      createElement(AgentVersionHistory, {
        agents: [{ slug: "backend-dev", name: "Backend Dev" }],
        initialSlug: "backend-dev",
        initialVersions: [xssVersion, v1],
        timezone: "Asia/Ho_Chi_Minh",
      }),
    );

    expect(html).toContain("Lịch sử cấu hình");
    expect(html).toContain("Phiên bản");
    expect(html).toContain("Thời điểm");
    expect(html).toContain("Thay đổi so với bản trước");
    expect(html).toContain("v2");
    expect(html).toContain("v1");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("returns null when there are no agents", () => {
    const html = renderToStaticMarkup(
      createElement(AgentVersionHistory, {
        agents: [],
        initialSlug: null,
        initialVersions: [],
      }),
    );
    expect(html).toBe("");
  });
});
