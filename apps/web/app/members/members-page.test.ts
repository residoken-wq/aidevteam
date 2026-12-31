import { ROLE_KEYS, ROLE_PERMISSIONS, permissionsFor, type Member } from "@aidevteam/contracts";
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

import { PERMISSION_LABELS } from "../../lib/permission-labels";
import { buildRolePreview } from "../../lib/role-preview";
import { AssignRoleForm } from "./forms";
import MembersPage from "./page";
import { RolePreviewPanel } from "./role-preview-panel";

const me: Me = {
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

describe("MembersPage capture mask (P9-03C)", () => {
  beforeEach(() => {
    mockApiGet.mockReset();
  });

  it("renders data-capture-mask on GitHub ID and GitHub login cells", async () => {
    const members: Member[] = [
      {
        githubUserId: 900000002,
        githubLogin: "test-member-02",
        roles: ["viewer"],
      },
    ];
    mockApiGet.mockResolvedValueOnce(me);
    mockApiGet.mockResolvedValueOnce(members);

    const html = renderToStaticMarkup(await MembersPage());
    expect(html).toMatch(/<td[^>]*data-capture-mask=""[^>]*>900000002<\/td>/);
    expect(html).toMatch(/<td[^>]*data-capture-mask=""[^>]*>test-member-02<\/td>/);
  });
});

describe("Role permission preview (P2-04B)", () => {
  const member = (roles: Member["roles"]): Member => ({ githubUserId: 900000003, githubLogin: "test-member-03", roles });

  async function renderPage(viewer: Me, members: Member[] | null): Promise<string> {
    mockApiGet.mockReset();
    mockApiGet.mockResolvedValueOnce(viewer);
    mockApiGet.mockResolvedValueOnce(members);
    return renderToStaticMarkup(await MembersPage());
  }

  function row(html: string): string {
    return html.match(/<tr data-testid="member-900000003">.*?<\/tr>/)![0];
  }

  it("shows the preview of the default role inside the assign form, outside the select's label", async () => {
    const html = await renderPage(me, []);
    const form = html.match(/<form.*?<\/form>/)![0];
    expect(form).toContain('data-testid="role-preview"');
    expect(form).toContain(`Chỉ xem: ${ROLE_PERMISSIONS.viewer.size} quyền`);
    for (const label of form.match(/<label.*?<\/label>/g)!) expect(label).not.toContain("Không được");
    // E2E locates the select with getByLabel("Vai trò") and the page title with getByRole("heading"): stay unambiguous.
    expect(form).not.toMatch(/aria-label="[^"]*Vai trò/);
    expect(form).not.toMatch(/<h[1-6]/);
  });

  it.each(ROLE_KEYS)("renders every permission of %s from contracts and nothing else", (role) => {
    const html = renderToStaticMarkup(createElement(RolePreviewPanel, { preview: buildRolePreview([role]) }));
    const allowed = html.split("Không được")[0]!;
    for (const [p, { label }] of Object.entries(PERMISSION_LABELS)) {
      expect(allowed.includes(`<li>${label}</li>`), p).toBe((ROLE_PERMISSIONS[role] as ReadonlySet<string>).has(p));
    }
    expect(html.includes("Vai trò quyền cao")).toBe(role === "org_admin");
  });

  it("offers a preview for every option of the select", () => {
    const previews = Object.fromEntries(ROLE_KEYS.map((r) => [r, buildRolePreview([r])])) as Parameters<typeof AssignRoleForm>[0]["previews"];
    const html = renderToStaticMarkup(createElement(AssignRoleForm, { previews }));
    const options = [...html.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]!);
    expect(options.sort()).toEqual(Object.keys(previews).sort());
  });

  it("shows a collapsed union of permissions per member and keeps the role cell unchanged", async () => {
    const roles: Member["roles"] = ["viewer", "project_member"];
    const r = row(await renderPage(me, [member(roles)]));
    expect(r).toContain('<td data-label="Vai trò">Chỉ xem, Thành viên dự án</td>');
    expect(r).toMatch(/<details[^>]*><summary>/);
    expect(r).not.toContain("<details open");
    expect(r).toContain(`Xem ${permissionsFor(roles).size} quyền`);
    for (const p of permissionsFor(roles)) expect(r).toContain(`<li>${PERMISSION_LABELS[p].label}</li>`);
    expect(r).toContain("chỉ trên dự án được giao quyền ghi");
  });

  it("shows the collapsible to a reader without member:write, but no assign form", async () => {
    const reader: Me = { ...me, activeOrg: { ...me.activeOrg!, permissions: ["member:read"] } };
    const html = await renderPage(reader, [member(["maintainer"])]);
    expect(row(html)).toContain(`Xem ${ROLE_PERMISSIONS.maintainer.size} quyền`);
    expect(html).not.toContain("<form");
  });

  it("shows no preview when the API refuses the member list", async () => {
    const html = await renderPage(me, null);
    expect(html).not.toContain("role-preview");
    expect(html).not.toContain("<details");
  });
});
