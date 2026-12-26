import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

import {
  AgentModelCell,
  AgentRowActions,
  CreateAgentForm,
  formatAgentProviderError,
  isUnsupportedModel,
  ModelSelect,
  nextModelAfterAccountChange,
  resolveModelsForProvider,
} from "./forms";

const MODELS = {
  provider: "anthropic" as const,
  models: ["claude-opus-5-5", "claude-model-b"],
  defaultModel: "claude-opus-5-5",
  byProvider: [
    { provider: "anthropic" as const, models: ["claude-opus-5-5", "claude-model-b"], defaultModel: "claude-opus-5-5" },
    { provider: "google" as const, models: ["gemini-test-model"], defaultModel: null },
  ],
};

const MODELS_GEMINI_EMPTY = {
  provider: "anthropic" as const,
  models: ["claude-opus-5-5", "claude-model-b"],
  defaultModel: "claude-opus-5-5",
  byProvider: [
    { provider: "anthropic" as const, models: ["claude-opus-5-5", "claude-model-b"], defaultModel: "claude-opus-5-5" },
    { provider: "google" as const, models: [], defaultModel: null },
  ],
};

const MODELS_GEMINI_OFF = {
  provider: "anthropic" as const,
  models: ["claude-opus-5-5", "claude-model-b"],
  defaultModel: "claude-opus-5-5",
  byProvider: [{ provider: "anthropic" as const, models: ["claude-opus-5-5", "claude-model-b"], defaultModel: "claude-opus-5-5" }],
};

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

describe("GEM-6 provider-filtered agent models", () => {
  const ACCOUNTS = [
    { slug: "claude-main", provider: "anthropic" },
    { slug: "gemini-main", provider: "google" },
  ];

  it("resolveModelsForProvider falls back to anthropic when provider is null or anthropic, and filters google", () => {
    expect(resolveModelsForProvider(null, "google")).toBeNull();
    expect(resolveModelsForProvider(MODELS, null)).toEqual({
      provider: "anthropic",
      models: ["claude-opus-5-5", "claude-model-b"],
      defaultModel: "claude-opus-5-5",
    });
    expect(resolveModelsForProvider(MODELS, "anthropic")).toEqual({
      provider: "anthropic",
      models: ["claude-opus-5-5", "claude-model-b"],
      defaultModel: "claude-opus-5-5",
    });
    expect(resolveModelsForProvider(MODELS, "google")).toEqual({
      provider: "google",
      models: ["gemini-test-model"],
      defaultModel: null,
    });
    expect(resolveModelsForProvider(MODELS_GEMINI_EMPTY, "google")).toEqual({
      provider: "google",
      models: [],
      defaultModel: null,
    });
    expect(resolveModelsForProvider(MODELS_GEMINI_OFF, "google")).toEqual({
      provider: "google",
      models: [],
      defaultModel: null,
    });
  });

  it("create form with no account selected uses anthropic list; with google account uses google list only", () => {
    const noAccount = renderToStaticMarkup(createElement(CreateAgentForm, { accounts: ACCOUNTS, managers: [], models: MODELS }));
    expect(noAccount).toContain("claude-opus-5-5");
    expect(noAccount).not.toContain("gemini-test-model");

    const googleAccount = renderToStaticMarkup(
      createElement(CreateAgentForm, {
        accounts: ACCOUNTS,
        managers: [],
        models: MODELS,
        defaultProviderAccountSlug: "gemini-main",
      }),
    );
    expect(googleAccount).toContain('<option value="gemini-main" selected="">gemini-main</option>');
    expect(googleAccount).toContain('<option value="gemini-test-model">gemini-test-model</option>');
    expect(googleAccount).toContain('<option value="" selected="">(để trống)</option>');
    expect(googleAccount).not.toContain("claude-opus-5-5");
    expect(googleAccount).not.toContain("Chưa có model Gemini được phép");
  });

  it("google account with empty Gemini list shows notice and only allows empty model", () => {
    for (const models of [MODELS_GEMINI_EMPTY, MODELS_GEMINI_OFF]) {
      const html = renderToStaticMarkup(
        createElement(CreateAgentForm, {
          accounts: ACCOUNTS,
          managers: [],
          models,
          defaultProviderAccountSlug: "gemini-main",
        }),
      );
      expect(html).toContain("Chưa có model Gemini được phép (cần cấu hình giá và allowlist)");
      expect(html).toContain('<option value="" selected="">(để trống)</option>');
      expect(html).not.toContain("claude-opus-5-5");
      expect(html).not.toContain("gemini-test-model");
    }

    const editHtml = renderToStaticMarkup(
      createElement(AgentRowActions, {
        slug: "gem-dev",
        name: "Gem Dev",
        enabled: true,
        reportsTo: null,
        managers: [],
        model: null,
        models: MODELS_GEMINI_EMPTY,
        provider: "google",
      }),
    );
    expect(editHtml).toContain("Chưa có model Gemini được phép (cần cấu hình giá và allowlist)");
    expect(editHtml).toContain('<option value="" selected="">(để trống)</option>');
    expect(editHtml).not.toContain("claude-opus-5-5");
  });

  it("edit form and cell filter models by the agent's provider", () => {
    const rowHtml = renderToStaticMarkup(
      createElement(AgentRowActions, {
        slug: "gem-dev",
        name: "Gem Dev",
        enabled: true,
        reportsTo: null,
        managers: [],
        model: "gemini-test-model",
        models: MODELS,
        provider: "google",
      }),
    );
    expect(rowHtml).toContain('<option value="gemini-test-model" selected="">gemini-test-model</option>');
    expect(rowHtml).not.toContain("claude-opus-5-5");

    expect(isUnsupportedModel("gemini-test-model", MODELS, "google")).toBe(false);
    expect(isUnsupportedModel("claude-opus-5-5", MODELS, "google")).toBe(true);
    expect(isUnsupportedModel("gemini-test-model", MODELS, "anthropic")).toBe(true);

    const gemCellOk = renderToStaticMarkup(
      createElement(AgentModelCell, { model: "gemini-test-model", models: MODELS, provider: "google" }),
    );
    expect(gemCellOk).not.toContain("Model không còn được hỗ trợ");
    const gemCellBad = renderToStaticMarkup(
      createElement(AgentModelCell, { model: "claude-opus-5-5", models: MODELS, provider: "google" }),
    );
    expect(gemCellBad).toContain("Model không còn được hỗ trợ");

    const modelSelectGoogle = renderToStaticMarkup(
      createElement(ModelSelect, { models: MODELS, provider: "google" }),
    );
    expect(modelSelectGoogle).toContain("gemini-test-model");
    expect(modelSelectGoogle).not.toContain("claude-opus-5-5");
  });

  it("nextModelAfterAccountChange clears selected model when switching to a provider that does not allow it", () => {
    expect(nextModelAfterAccountChange("claude-opus-5-5", MODELS, "google")).toBe("");
    expect(nextModelAfterAccountChange("gemini-test-model", MODELS, "google")).toBe("gemini-test-model");
    expect(nextModelAfterAccountChange("claude-opus-5-5", MODELS, "anthropic")).toBe("claude-opus-5-5");
    expect(nextModelAfterAccountChange("claude-opus-5-5", MODELS, null)).toBe("claude-opus-5-5");
  });
});
