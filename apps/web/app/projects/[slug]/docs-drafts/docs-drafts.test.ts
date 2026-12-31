import fs from "node:fs";
import path from "node:path";
import {
  DOCS_DRAFT_MODEL,
  DOCS_DRAFT_STATUS_BANNER,
  ROLE_PERMISSIONS,
  type DocsDraft,
  type Project,
} from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "../../../../lib/server-api";

const { mockApiGet } = vi.hoisted(() => ({
  mockApiGet: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/projects/proj-a/docs-drafts",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

vi.mock("../../../../lib/server-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../lib/server-api")>();
  return {
    ...actual,
    apiGet: mockApiGet,
  };
});

import { ProjectTabs } from "../project-tabs";
import ProjectDocsDraftDetailPage from "./[id]/page";
import { DocsDraftDetailView, DocsDraftsListView } from "./docs-drafts-views";
import ProjectDocsDraftsPage from "./page";

function makeMe(role: "org_admin" | "maintainer" | "viewer" | "project_member"): Me {
  const idMap = {
    org_admin: 900000001,
    viewer: 900000002,
    maintainer: 900000003,
    project_member: 900000005,
  };
  return {
    githubUserId: idMap[role],
    githubLogin: `test-${role}`,
    orgs: [{ slug: "org-test-a", roles: [role] }],
    activeOrg: {
      slug: "org-test-a",
      roles: [role],
      permissions: Array.from(ROLE_PERMISSIONS[role]),
    },
    platformPermissions: [],
  };
}

const sampleProject: Project = {
  slug: "proj-a",
  name: "Project A",
  description: null,
  archivedAt: null,
  createdAt: "2026-12-28T00:00:00.000Z",
  updatedAt: "2026-12-28T00:00:00.000Z",
};

const SAMPLE_ORG_ID = "22222222-2222-4222-8222-222222222222";
const SAMPLE_PROJECT_ID = "11111111-1111-4111-8111-111111111111";

function makeDraft(overrides: Partial<DocsDraft> = {}): DocsDraft {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    orgId: SAMPLE_ORG_ID,
    projectId: SAMPLE_PROJECT_ID,
    projectSlug: sampleProject.slug,
    releaseVersion: "1.4.0",
    targetSha: "a".repeat(40),
    state: "DRAFT",
    content: {
      statusBanner: DOCS_DRAFT_STATUS_BANNER,
      releaseNotes: {
        title: "Release 1.4.0 <script>alert(1)</script>",
        summary: "Summary text for <b>release</b>.",
        highlights: [{ category: "feat", description: "Added release docs UI" }],
        knownIssues: ["None"],
        rollbackNotes: "Revert to 1.3.0",
      },
      faqEntries: [
        {
          question: "Ai được xuất bản?",
          answer: "Chỉ org_admin sau khi đã rà soát.",
          affectedRoles: ["org_admin", "maintainer"],
          screenPath: "/projects/proj-a/docs-drafts",
        },
      ],
      userDocChanges: [
        {
          changeSummary: "Thêm mục Tài liệu phát hành",
          screenPath: "/projects/proj-a/docs-drafts",
          affectedRoles: ["org_admin", "maintainer", "viewer"],
          userGuideSection: "§4.x",
          updateGuidePage: true,
          status: "pending",
        },
      ],
    },
    model: DOCS_DRAFT_MODEL,
    usageId: "44444444-4444-4444-8444-444444444444",
    contentTruncated: false,
    createdBy: "55555555-5555-4555-8555-555555555555",
    createdAt: "2026-12-29T02:00:00.000Z",
    updatedAt: "2026-12-29T02:00:00.000Z",
    ...overrides,
  };
}

describe("Project Docs Drafts UI (P9-01C)", () => {
  beforeEach(() => {
    mockApiGet.mockReset();
  });

  it("does not use dangerouslySetInnerHTML, innerHTML, or static inline styles", () => {
    for (const file of ["./docs-drafts-views.tsx", "./docs-draft-actions.tsx"]) {
      const code = fs.readFileSync(path.resolve(__dirname, file), "utf-8");
      expect(code).not.toContain("dangerouslySetInnerHTML");
      expect(code).not.toContain(".innerHTML");
      expect(code).not.toContain("style={{");
    }
  });

  it("shows Tài liệu phát hành tab in ProjectTabs only when canReadDocsDrafts is true", () => {
    const visibleHtml = renderToStaticMarkup(
      createElement(ProjectTabs, {
        slug: "proj-a",
        canReadTasks: true,
        canReadWorkers: false,
        canAssign: false,
        canReadDocsDrafts: true,
      }),
    );
    expect(visibleHtml).toContain('data-testid="project-tab-docs-drafts"');
    expect(visibleHtml).toContain("Tài liệu phát hành");

    const hiddenHtml = renderToStaticMarkup(
      createElement(ProjectTabs, {
        slug: "proj-a",
        canReadTasks: true,
        canReadWorkers: false,
        canAssign: false,
        canReadDocsDrafts: false,
      }),
    );
    expect(hiddenHtml).not.toContain('data-testid="project-tab-docs-drafts"');
  });

  it("shows Sinh bản nháp form only with docs_draft:generate permission and renders DRAFT banner", () => {
    const draft = makeDraft({ state: "DRAFT" });

    const viewerHtml = renderToStaticMarkup(
      createElement(DocsDraftsListView, {
        slug: "proj-a",
        projectName: "Project A",
        drafts: [draft],
        stateFilter: "",
        canGenerate: false,
      }),
    );
    expect(viewerHtml).not.toContain('data-testid="docs-draft-generate-form"');
    expect(viewerHtml).toContain(DOCS_DRAFT_STATUS_BANNER);
    expect(viewerHtml).toContain("1.4.0");
    expect(viewerHtml).toContain(DOCS_DRAFT_MODEL);

    const maintainerHtml = renderToStaticMarkup(
      createElement(DocsDraftsListView, {
        slug: "proj-a",
        projectName: "Project A",
        drafts: [draft],
        stateFilter: "",
        canGenerate: true,
      }),
    );
    expect(maintainerHtml).toContain('data-testid="docs-draft-generate-form"');
    expect(maintainerHtml).toContain("Sinh bản nháp");
    expect(maintainerHtml).toContain("release manifest đã đăng ký");
  });

  it("shows DRAFT banner and escapes content as plain text on detail view", () => {
    const draft = makeDraft({ state: "DRAFT" });
    const html = renderToStaticMarkup(
      createElement(DocsDraftDetailView, {
        slug: "proj-a",
        draft,
        canReview: true,
        canPublish: false,
      }),
    );

    expect(html).toContain('data-testid="docs-draft-unapproved-banner"');
    expect(html).toContain("DRAFT — chưa được duyệt");
    expect(html).toContain("1.4.0");
    expect(html).toContain("a".repeat(40));
    expect(html).toContain(DOCS_DRAFT_MODEL);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<b>release</b>");
    expect(html).toContain("&lt;b&gt;release&lt;/b&gt;");
  });

  it("controls review and publish button visibility strictly by permission and state", () => {
    const draftItem = makeDraft({ state: "DRAFT" });
    const reviewedItem = makeDraft({ state: "REVIEWED" });
    const publishedItem = makeDraft({ state: "PUBLISHED" });

    // viewer on DRAFT: no transition buttons
    const viewerDraft = renderToStaticMarkup(
      createElement(DocsDraftDetailView, {
        slug: "proj-a",
        draft: draftItem,
        canReview: false,
        canPublish: false,
      }),
    );
    expect(viewerDraft).not.toContain('data-testid="docs-draft-review-btn"');
    expect(viewerDraft).not.toContain('data-testid="docs-draft-publish-btn"');

    // maintainer on DRAFT: sees "Đánh dấu đã rà soát", never "Xuất bản"
    const maintainerDraft = renderToStaticMarkup(
      createElement(DocsDraftDetailView, {
        slug: "proj-a",
        draft: draftItem,
        canReview: true,
        canPublish: false,
      }),
    );
    expect(maintainerDraft).toContain('data-testid="docs-draft-review-btn"');
    expect(maintainerDraft).toContain("Đánh dấu đã rà soát");
    expect(maintainerDraft).not.toContain('data-testid="docs-draft-publish-btn"');

    // maintainer on REVIEWED: cannot publish
    const maintainerReviewed = renderToStaticMarkup(
      createElement(DocsDraftDetailView, {
        slug: "proj-a",
        draft: reviewedItem,
        canReview: true,
        canPublish: false,
      }),
    );
    expect(maintainerReviewed).not.toContain('data-testid="docs-draft-unapproved-banner"');
    expect(maintainerReviewed).not.toContain('data-testid="docs-draft-review-btn"');
    expect(maintainerReviewed).not.toContain('data-testid="docs-draft-publish-btn"');

    // org_admin on REVIEWED: sees "Xuất bản"
    const adminReviewed = renderToStaticMarkup(
      createElement(DocsDraftDetailView, {
        slug: "proj-a",
        draft: reviewedItem,
        canReview: true,
        canPublish: true,
      }),
    );
    expect(adminReviewed).toContain('data-testid="docs-draft-publish-btn"');
    expect(adminReviewed).toContain("Xuất bản");
    expect(adminReviewed).not.toContain('data-testid="docs-draft-review-btn"');

    // org_admin on PUBLISHED: no transition buttons, shows published banner
    const adminPublished = renderToStaticMarkup(
      createElement(DocsDraftDetailView, {
        slug: "proj-a",
        draft: publishedItem,
        canReview: true,
        canPublish: true,
      }),
    );
    expect(adminPublished).toContain('data-testid="docs-draft-published-banner"');
    expect(adminPublished).not.toContain('data-testid="docs-draft-unapproved-banner"');
    expect(adminPublished).not.toContain('data-testid="docs-draft-review-btn"');
    expect(adminPublished).not.toContain('data-testid="docs-draft-publish-btn"');
  });

  it("denies project_member on list and detail pages and passes role permissions on page render", async () => {
    mockApiGet.mockResolvedValueOnce(makeMe("project_member")).mockResolvedValueOnce(sampleProject);
    const forbiddenHtml = renderToStaticMarkup(
      await ProjectDocsDraftsPage({
        params: Promise.resolve({ slug: "proj-a" }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(forbiddenHtml).toContain('data-testid="docs-drafts-forbidden"');

    const draft = makeDraft({ state: "REVIEWED" });
    mockApiGet
      .mockResolvedValueOnce(makeMe("org_admin"))
      .mockResolvedValueOnce(sampleProject)
      .mockResolvedValueOnce(draft);
    const adminDetailHtml = renderToStaticMarkup(
      await ProjectDocsDraftDetailPage({
        params: Promise.resolve({ slug: "proj-a", id: draft.id }),
      }),
    );
    expect(adminDetailHtml).toContain('data-testid="docs-draft-publish-btn"');
  });
});
