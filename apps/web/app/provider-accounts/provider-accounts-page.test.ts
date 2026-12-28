import { ROLE_PERMISSIONS, type ProviderAccount } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "../../lib/server-api";

const { mockApiGet } = vi.hoisted(() => ({
  mockApiGet: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("../../lib/server-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/server-api")>();
  return {
    ...actual,
    apiGet: mockApiGet,
  };
});

import {
  changeProviderUsageModeAction,
  CreateProviderAccountForm,
  deleteProviderSecretAction,
  ProviderAccountRowActions,
  ProviderSecretActions,
  ProviderUsageModeActions,
  submitProviderSecret,
} from "./forms";
import ProviderAccountsPage from "./page";

const adminMe: Me = {
  githubUserId: 900000001,
  githubLogin: "test-org-admin",
  orgs: [{ slug: "org-test-a", roles: ["org_admin"] }],
  activeOrg: {
    slug: "org-test-a",
    roles: ["org_admin"],
    permissions: Array.from(ROLE_PERMISSIONS.org_admin),
  },
  platformPermissions: [],
};

const maintainerMe: Me = {
  githubUserId: 900000003,
  githubLogin: "test-maintainer",
  orgs: [{ slug: "org-test-a", roles: ["maintainer"] }],
  activeOrg: {
    slug: "org-test-a",
    roles: ["maintainer"],
    permissions: Array.from(ROLE_PERMISSIONS.maintainer),
  },
  platformPermissions: [],
};

const sampleAccounts: ProviderAccount[] = [
  {
    slug: "claude-test-01",
    name: "Claude Test Configured",
    provider: "anthropic",
    usageMode: "api",
    secretRefStatus: "configured",
    keyHint: "abcd",
    description: null,
    licenseStatus: "approved",
    archivedAt: null,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-25T05:00:00.000Z",
  },
  {
    slug: "claude-test-02",
    name: "Claude Test Missing",
    provider: "anthropic",
    usageMode: "api",
    secretRefStatus: "missing",
    keyHint: null,
    description: "Pending org_admin setup",
    licenseStatus: "approved",
    archivedAt: null,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
  },
  {
    slug: "google-api-01",
    name: "Google API Missing",
    provider: "google",
    usageMode: "api",
    secretRefStatus: "missing",
    keyHint: null,
    description: null,
    licenseStatus: "approved",
    archivedAt: null,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
  },
  {
    slug: "google-agy-01",
    name: "Google Assisted",
    provider: "google",
    usageMode: "assisted",
    secretRefStatus: "missing",
    keyHint: null,
    description: null,
    licenseStatus: "approved",
    archivedAt: null,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
  },
  {
    slug: "claude-assisted-01",
    name: "Claude Assisted",
    provider: "anthropic",
    usageMode: "assisted",
    secretRefStatus: "missing",
    keyHint: null,
    description: null,
    licenseStatus: "approved",
    archivedAt: null,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
  },
  {
    slug: "openai-assisted-01",
    name: "OpenAI Assisted",
    provider: "openai",
    usageMode: "assisted",
    secretRefStatus: "missing",
    keyHint: null,
    description: null,
    licenseStatus: "approved",
    archivedAt: null,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
  },
  {
    slug: "google-archived-01",
    name: "Google Archived",
    provider: "google",
    usageMode: "assisted",
    secretRefStatus: "missing",
    keyHint: null,
    description: null,
    licenseStatus: "approved",
    archivedAt: "2026-12-21T00:00:00.000Z",
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-21T00:00:00.000Z",
  },
];

describe("ProviderAccountsPage write-only secret UI (SEC-3, GEM-3, GEM-5)", () => {
  beforeEach(() => {
    mockApiGet.mockReset();
  });

  it("renders usage modes, key actions for api (anthropic + google), Không cần for assisted, and Đổi chế độ for org_admin", async () => {
    mockApiGet.mockResolvedValueOnce(adminMe);
    mockApiGet.mockResolvedValueOnce({ items: sampleAccounts });

    const html = renderToStaticMarkup(
      await ProviderAccountsPage({ searchParams: Promise.resolve({}) }),
    );
    expect(html).toContain("API (nền tảng gọi bằng key)");
    expect(html).toContain("Hỗ trợ (người dùng tự chạy, không cần key)");
    expect(html).not.toContain("Đổi chế độ: liên hệ org_admin hoặc Platform Operator.");
    expect(html).toContain("Đã cấu hình · …abcd · ");
    expect(html).toContain("Chưa có");
    expect(html).toContain("Không cần");
    expect(html).not.toContain("Platform Operator đặt bằng admin CLI");
    expect(html).toContain('data-testid="set-secret-claude-test-02"');
    expect(html).toContain('data-testid="set-secret-google-api-01"');
    expect(html).not.toContain('data-testid="secret-actions-google-agy-01"');
    expect(html).not.toContain('data-testid="secret-actions-claude-assisted-01"');
    expect(html).toContain('data-testid="change-usage-mode-claude-test-01"');
    expect(html).toContain('data-testid="change-usage-mode-google-api-01"');
    expect(html).toContain('data-testid="change-usage-mode-google-agy-01"');
    expect(html).not.toContain('data-testid="change-usage-mode-openai-assisted-01"');
    expect(html).not.toContain('data-testid="change-usage-mode-google-archived-01"');
    expect(html).toContain("Đặt key");
    expect(html).toContain("Thay key");
    expect(html).toContain("Xoá key");
    expect(html).toContain("Đổi chế độ");
    expect(html).toContain('/profile#account-security-heading');
    expect(html).toContain("Bảo mật tài khoản");
    expect(html).not.toContain('name="secretRef"');
    expect(html).not.toContain('name="usageMode"');
    expect(html).not.toContain("AIDEV_SECRET_");
  });

  it("hides Đặt key / Thay key / Xoá key / Đổi chế độ buttons and shows contact hint when user lacks permissions (maintainer)", async () => {
    mockApiGet.mockResolvedValueOnce(maintainerMe);
    mockApiGet.mockResolvedValueOnce({ items: sampleAccounts });

    const html = renderToStaticMarkup(
      await ProviderAccountsPage({ searchParams: Promise.resolve({}) }),
    );
    expect(html).toContain("Đã cấu hình · …abcd · ");
    expect(html).toContain("Đổi chế độ: liên hệ org_admin hoặc Platform Operator.");
    expect(html).not.toContain("Đặt key");
    expect(html).not.toContain("Thay key");
    expect(html).not.toContain("Xoá key");
    expect(html).not.toContain('data-testid="change-usage-mode-');
  });

  it("marks every secret status cell with data-capture-mask so doc capture masks key hints (P9-03E)", async () => {
    mockApiGet.mockResolvedValueOnce(adminMe);
    mockApiGet.mockResolvedValueOnce({ items: sampleAccounts });

    const html = renderToStaticMarkup(
      await ProviderAccountsPage({ searchParams: Promise.resolve({}) }),
    );
    const masks = html.match(/data-capture-mask=""/g) ?? [];
    expect(masks.length).toBe(sampleAccounts.length);
    expect(html).toMatch(/<div class="stack-xs" data-capture-mask="">\s*<span data-testid="secret-ref-status"[^>]*>Đã cấu hình · …abcd/);
  });

  it("secret form uses password input with autocomplete=off and never renders secretRef inputs", () => {
    const formHtml = renderToStaticMarkup(
      createElement(ProviderSecretActions, {
        slug: "claude-test-01",
        secretRefStatus: "missing",
        defaultFormOpen: true,
      }),
    );
    expect(formHtml).toContain('type="password"');
    expect(formHtml).toMatch(/autocomplete="off"/i);

    const createHtml = renderToStaticMarkup(createElement(CreateProviderAccountForm));
    expect(createHtml).not.toContain('name="secretRef"');
    expect(createHtml).not.toContain("Platform Operator đặt bằng admin CLI");

    const rowHtml = renderToStaticMarkup(
      createElement(ProviderAccountRowActions, {
        slug: "claude-test-01",
        name: "Claude Test",
        description: "Desc",
      }),
    );
    expect(rowHtml).not.toContain('name="secretRef"');
  });

  it("submitProviderSecret calls performStepUp before PUT and clears input state on both success and failure", async () => {
    const fakeKey = ["sk", "ant", "web", "test", "0123456789abcdef"].join("-");

    // 1. Success path: clearInput runs, performStepUp runs BEFORE PUT
    const calls: string[] = [];
    let stateValue = fakeKey;
    const okRes = await submitProviderSecret({
      slug: "claude-test-01",
      apiKey: stateValue,
      clearInput: () => {
        stateValue = "";
        calls.push("clearInput");
      },
      deps: {
        performStepUpFn: async () => {
          calls.push("performStepUp");
          return { ok: true, stepUpExpiresAt: "2026-12-25T12:00:00.000Z" };
        },
        sendJsonFn: (async (method: string, url: string, body?: unknown) => {
          calls.push(`${method} ${url}`);
          expect(body).toEqual({ apiKey: fakeKey });
          return {
            ok: true,
            data: {
              status: "configured",
              keyHint: fakeKey.slice(-4),
              kekVersion: 1,
              updatedAt: "2026-12-25T12:00:00.000Z",
            },
          };
        }) as never,
      },
    });
    expect(okRes).toEqual({ ok: true });
    expect(stateValue).toBe("");
    expect(calls).toEqual([
      "clearInput",
      "performStepUp",
      "PUT /api/provider-accounts/claude-test-01/secret",
    ]);

    // 2. Step-up failure path: clearInput runs, PUT is NOT called
    stateValue = fakeKey;
    const failStepUpCalls: string[] = [];
    const stepFail = await submitProviderSecret({
      slug: "claude-test-01",
      apiKey: stateValue,
      clearInput: () => {
        stateValue = "";
      },
      deps: {
        performStepUpFn: async () => ({
          ok: false,
          status: 400,
          code: "step_up_failed",
          error: "Xác thực passkey thất bại.",
        }),
        sendJsonFn: (async () => {
          failStepUpCalls.push("unexpected_put");
          return { ok: true, data: null };
        }) as never,
      },
    });
    expect(stepFail).toEqual({ ok: false, error: "Xác thực passkey thất bại." });
    expect(stateValue).toBe("");
    expect(failStepUpCalls).toEqual([]);

    // 3. API 503 error path: clearInput runs, error propagated
    stateValue = fakeKey;
    const kekFail = await submitProviderSecret({
      slug: "claude-test-01",
      apiKey: stateValue,
      clearInput: () => {
        stateValue = "";
      },
      deps: {
        performStepUpFn: async () => ({ ok: true, stepUpExpiresAt: "2026-12-25T12:00:00.000Z" }),
        sendJsonFn: (async () => ({
          ok: false,
          status: 503,
          code: "secret_store_unavailable",
          error: "Máy chủ chưa cấu hình khoá mã hoá (KEK); liên hệ Platform Operator.",
        })) as never,
      },
    });
    expect(kekFail).toEqual({
      ok: false,
      error: "Máy chủ chưa cấu hình khoá mã hoá (KEK); liên hệ Platform Operator.",
    });
    expect(stateValue).toBe("");
  });

  it("deleteProviderSecretAction calls performStepUp before DELETE", async () => {
    const calls: string[] = [];
    const res = await deleteProviderSecretAction({
      slug: "claude-test-01",
      deps: {
        performStepUpFn: async () => {
          calls.push("performStepUp");
          return { ok: true, stepUpExpiresAt: "2026-12-25T12:00:00.000Z" };
        },
        sendJsonFn: (async (method: string, url: string) => {
          calls.push(`${method} ${url}`);
          return { ok: true, data: { status: "missing" } };
        }) as never,
      },
    });
    expect(res).toEqual({ ok: true });
    expect(calls).toEqual([
      "performStepUp",
      "DELETE /api/provider-accounts/claude-test-01/secret",
    ]);
  });

  it("ProviderUsageModeActions confirmation dialog states API billing/key consequence", () => {
    const toApiHtml = renderToStaticMarkup(
      createElement(ProviderUsageModeActions, {
        slug: "google-agy-01",
        currentMode: "assisted",
        defaultConfirmOpen: true,
      }),
    );
    expect(toApiHtml).toContain("API: nền tảng gọi provider bằng key và tính vào ngân sách");
    expect(toApiHtml).toContain("passkey");

    const toAssistedHtml = renderToStaticMarkup(
      createElement(ProviderUsageModeActions, {
        slug: "google-api-01",
        currentMode: "api",
        defaultConfirmOpen: true,
      }),
    );
    expect(toAssistedHtml).toContain("nền tảng gọi provider bằng key và tính vào ngân sách");
    expect(toAssistedHtml).toContain("Hỗ trợ");
  });

  it("changeProviderUsageModeAction runs performStepUp before PUT and handles errors without calling PUT on step-up failure", async () => {
    const calls: string[] = [];
    const okRes = await changeProviderUsageModeAction({
      slug: "google-agy-01",
      usageMode: "api",
      deps: {
        performStepUpFn: async () => {
          calls.push("performStepUp");
          return { ok: true, stepUpExpiresAt: "2026-12-26T12:00:00.000Z" };
        },
        sendJsonFn: (async (method: string, url: string, body?: unknown) => {
          calls.push(`${method} ${url}`);
          expect(body).toEqual({ usageMode: "api" });
          return {
            ok: true,
            data: { ...sampleAccounts[3]!, usageMode: "api" },
          };
        }) as never,
      },
    });
    expect(okRes.ok).toBe(true);
    expect(calls).toEqual([
      "performStepUp",
      "PUT /api/provider-accounts/google-agy-01/usage-mode",
    ]);

    const abortedCalls: string[] = [];
    const failStep = await changeProviderUsageModeAction({
      slug: "google-agy-01",
      usageMode: "api",
      deps: {
        performStepUpFn: async () => ({
          ok: false,
          status: 400,
          code: "step_up_failed",
          error: "Xác thực passkey thất bại.",
        }),
        sendJsonFn: (async () => {
          abortedCalls.push("unexpected_put");
          return { ok: true, data: null };
        }) as never,
      },
    });
    expect(failStep).toEqual({ ok: false, error: "Xác thực passkey thất bại." });
    expect(abortedCalls).toEqual([]);
  });
});
