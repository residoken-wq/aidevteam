import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

import { AgentModelCell, AgentRowActions, CreateAgentForm, formatAgentProviderError, isUnsupportedModel } from "./forms";

const MODELS = { provider: "anthropic" as const, models: ["claude-opus-5-5", "claude-model-b"], defaultModel: "claude-opus-5-5" };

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

describe("AGT-1 model select and unsupported-model warning", () => {
  it("create form offers only allowed models plus the default option, no free-text model input", () => {
    const html = renderToStaticMarkup(createElement(CreateAgentForm, { accounts: ["claude-main"], managers: [], models: MODELS }));
    expect(html).toContain('data-testid="agent-model-select"');
    expect(html).toContain('<option value="" selected="">(mặc định: claude-opus-5-5)</option>');
    expect(html).toContain('<option value="claude-opus-5-5">claude-opus-5-5</option>');
    expect(html).toContain('<option value="claude-model-b">claude-model-b</option>');
    expect(html).not.toMatch(/<input[^>]*name="model"/);
  });

  it("without the model list only the default option is offered (fail closed)", () => {
    const html = renderToStaticMarkup(createElement(CreateAgentForm, { accounts: ["claude-main"], managers: [], models: null }));
    expect(html).toContain('<option value="" selected="">(mặc định)</option>');
    expect(html).not.toContain('value="claude-opus-5-5"');
  });

  it("edit form preselects the agent's allowed model and falls back to default for a removed model", () => {
    const base = { slug: "dev", name: "Dev", enabled: true, reportsTo: null, managers: [], models: MODELS };
    const allowed = renderToStaticMarkup(createElement(AgentRowActions, { ...base, model: "claude-model-b" }));
    expect(allowed).toContain('aria-label="Đổi model dev"');
    expect(allowed).toContain('<option value="claude-model-b" selected="">claude-model-b</option>');
    const removed = renderToStaticMarkup(createElement(AgentRowActions, { ...base, model: "claude-old-1" }));
    expect(removed).not.toContain("claude-old-1");
    expect(removed).toContain('<option value="" selected="">(mặc định: claude-opus-5-5)</option>');
  });

  it("shows the warning label only for a stored model outside the allowed list", () => {
    expect(isUnsupportedModel("claude-old-1", MODELS)).toBe(true);
    expect(isUnsupportedModel("claude-model-b", MODELS)).toBe(false);
    expect(isUnsupportedModel(null, MODELS)).toBe(false);
    const warn = renderToStaticMarkup(createElement(AgentModelCell, { model: "claude-old-1", models: MODELS }));
    expect(warn).toContain("Model không còn được hỗ trợ");
    expect(warn).toContain("<code>claude-old-1</code>");
    const ok = renderToStaticMarkup(createElement(AgentModelCell, { model: "claude-model-b", models: MODELS }));
    expect(ok).not.toContain("Model không còn được hỗ trợ");
    const none = renderToStaticMarkup(createElement(AgentModelCell, { model: null, models: MODELS }));
    expect(none).toContain("(mặc định: claude-opus-5-5)");
  });

  it("formats model_not_allowed in Vietnamese with the code", () => {
    const msg = formatAgentProviderError("Fallback", [{ path: "model", message: "model_not_allowed" }]);
    expect(msg).toContain("model_not_allowed");
    expect(msg).toContain("không nằm trong danh sách được phép");
  });
});
