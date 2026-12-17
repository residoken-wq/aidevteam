import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

import { CreateAgentForm, formatAgentProviderError } from "./forms";

describe("CreateAgentForm & formatAgentProviderError (UXR-11)", () => {
  it("formats provider_account_not_licensed with Vietnamese explanation and original code", () => {
    const msg = formatAgentProviderError("Fallback error", [
      { path: "providerAccountSlug", message: "provider_account_not_licensed" },
    ]);
    expect(msg).toContain("provider_account_not_licensed");
    expect(msg).toContain("chưa được duyệt giấy phép");
  });

  it("falls back to original error for other issues", () => {
    expect(formatAgentProviderError("Mã agent đã tồn tại", [{ path: "slug", message: "agent_slug_taken" }])).toBe(
      "Mã agent đã tồn tại",
    );
    expect(formatAgentProviderError("Lỗi khác")).toBe("Lỗi khác");
  });

  it("shows guidance banner with link to /provider-accounts when no approved accounts exist", () => {
    const html = renderToStaticMarkup(createElement(CreateAgentForm, { accounts: [], managers: [] }));
    expect(html).toContain("Cần một tài khoản provider đã duyệt trước");
    expect(html).toContain('href="/provider-accounts"');
  });

  it("hides guidance banner when at least one approved account exists", () => {
    const html = renderToStaticMarkup(createElement(CreateAgentForm, { accounts: ["claude-main"], managers: [] }));
    expect(html).not.toContain("Cần một tài khoản provider đã duyệt trước");
  });
});
