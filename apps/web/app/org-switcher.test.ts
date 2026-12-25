import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

import { OrgSwitcher, switchActiveOrg } from "./org-switcher";

describe("OrgSwitcher (MO-15)", () => {
  it("does not render selector when user has 0 or 1 membership", () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(OrgSwitcher, {
        memberships: [],
        activeOrgSlug: null,
      }),
    );
    expect(emptyHtml).toBe("");

    const singleHtml = renderToStaticMarkup(
      createElement(OrgSwitcher, {
        memberships: [{ slug: "alpha-org", name: "Alpha", roles: ["org_admin"] }],
        activeOrgSlug: "alpha-org",
      }),
    );
    expect(singleHtml).toBe("");
  });

  it("renders org selector with all user memberships when user has > 1 membership", () => {
    const html = renderToStaticMarkup(
      createElement(OrgSwitcher, {
        memberships: [
          { slug: "alpha-org", name: "Alpha", roles: ["org_admin"] },
          { slug: "beta-org", name: "Beta", roles: ["viewer"] },
        ],
        activeOrgSlug: "alpha-org",
      }),
    );

    expect(html).toContain('data-testid="header-org-switcher"');
    expect(html).toContain('value="alpha-org"');
    expect(html).toContain("Alpha (alpha-org)");
    expect(html).toContain('value="beta-org"');
    expect(html).toContain("Beta (beta-org)");
    expect(html).toContain("selected");
  });

  it("renders placeholder option when user has > 1 membership and no active org yet", () => {
    const html = renderToStaticMarkup(
      createElement(OrgSwitcher, {
        memberships: [
          { slug: "alpha-org", name: "Alpha", roles: ["org_admin"] },
          { slug: "beta-org", name: "Beta", roles: ["viewer"] },
        ],
        activeOrgSlug: null,
      }),
    );

    expect(html).toContain("— Chọn tổ chức —");
  });

  it("switchActiveOrg calls POST /auth/active-org and returns Vietnamese error on 403", async () => {
    const okFetch = vi.fn(async () => new Response(null, { status: 200 }));
    const okResult = await switchActiveOrg("beta-org", okFetch as unknown as typeof fetch);
    expect(okResult).toEqual({ ok: true });
    expect(okFetch).toHaveBeenCalledWith("/auth/active-org", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orgSlug: "beta-org" }),
      credentials: "same-origin",
    });

    const forbiddenFetch = vi.fn(async () => new Response(JSON.stringify({ statusCode: 403 }), { status: 403 }));
    const forbiddenResult = await switchActiveOrg("gamma-org", forbiddenFetch as unknown as typeof fetch);
    expect(forbiddenResult).toEqual({
      ok: false,
      status: 403,
      error: "Bạn không có quyền truy cập tổ chức này (không phải thành viên).",
    });

    const unauthFetch = vi.fn(async () => new Response(null, { status: 401 }));
    const unauthResult = await switchActiveOrg("beta-org", unauthFetch as unknown as typeof fetch);
    expect(unauthResult).toEqual({
      ok: false,
      status: 401,
      error: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
    });
  });
});
