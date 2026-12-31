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

const DIGEST = `sha256:${"d".repeat(64)}`;
const AUTHOR_ID = 900000011;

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
    releaseManifestDigest: `sha256:${"b".repeat(64)}`,
    contentDigest: DIGEST,
    authors: [{ githubUserId: AUTHOR_ID, githubLogin: "test-author" }],
    review: null,
    publication: null,
    publishBlocked: ["review_missing"],
    ...overrides,
  };
}

function makeReviewed(overrides: Partial<DocsDraft> = {}): DocsDraft {
  return makeDraft({
    state: "REVIEWED",
    review: {
      contentDigest: DIGEST,
      reviewer: { githubUserId: 900000012, githubLogin: "test-reviewer" },
      reviewedAt: "2026-12-30T02:00:00.000Z",
      current: true,
    },
    publishBlocked: [],
    ...overrides,
  });
}

function makePublished(): DocsDraft {
  const reviewed = makeReviewed();
  return {
    ...reviewed,
    state: "PUBLISHED",
    publishBlocked: null,
    publication: {
      version: 2,
      contentDigest: DIGEST,
      releaseManifestDigest: reviewed.releaseManifestDigest!,
      targetSha: reviewed.targetSha,
      reviewer: reviewed.review!.reviewer,
      reviewedAt: reviewed.review!.reviewedAt,
      publisher: { githubUserId: 900000013, githubLogin: null },
      publishedAt: "2026-12-31T02:00:00.000Z",
    },
  };
}

function detailHtml(
  draft: DocsDraft,
  o: { viewer?: number; canReview?: boolean; canPublish?: boolean } = {},
): string {
  return renderToStaticMarkup(
    createElement(DocsDraftDetailView, {
      slug: "proj-a",
      draft,
      viewerGithubUserId: o.viewer ?? 900000001,
      canReview: o.canReview ?? true,
      canPublish: o.canPublish ?? true,
    }),
  );
}

const buttonTag = (html: string, testId: string) =>
  html.match(new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`))?.[0] ?? "";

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
        viewerGithubUserId: 900000001,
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
    const reviewedItem = makeReviewed();
    const publishedItem = makePublished();

    // viewer on DRAFT: no transition buttons
    const viewerDraft = renderToStaticMarkup(
      createElement(DocsDraftDetailView, {
        slug: "proj-a",
        draft: draftItem,
        viewerGithubUserId: 900000001,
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
        viewerGithubUserId: 900000001,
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
        viewerGithubUserId: 900000001,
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
        viewerGithubUserId: 900000001,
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
        viewerGithubUserId: 900000001,
        canReview: true,
        canPublish: true,
      }),
    );
    expect(adminPublished).toContain('data-testid="docs-draft-published-banner"');
    expect(adminPublished).not.toContain('data-testid="docs-draft-unapproved-banner"');
    expect(adminPublished).not.toContain('data-testid="docs-draft-review-btn"');
    expect(adminPublished).not.toContain('data-testid="docs-draft-publish-btn"');
  });

  it("shows digest, authors, reviewer and publisher (P9-05C)", () => {
    const html = detailHtml(makePublished());
    expect(html).toContain(DIGEST);
    expect(html).toContain("test-author");
    expect(html).toContain("test-reviewer");
    expect(html).toContain("GitHub ID 900000013");
    expect(html).toContain("phiên bản tài liệu 2");
  });

  it("disables review and publish for an author and says why (P9-05C)", () => {
    const review = detailHtml(makeDraft(), { viewer: AUTHOR_ID });
    expect(buttonTag(review, "docs-draft-review-btn")).toMatch(/disabled=""/);
    expect(review).toContain("không được tự rà soát");
    const publish = detailHtml(makeReviewed(), { viewer: AUTHOR_ID });
    expect(buttonTag(publish, "docs-draft-publish-btn")).toMatch(/disabled=""/);
    expect(publish).toContain("không được tự xuất bản");

    // Somebody else gets working buttons and no reasons.
    for (const [draft, id] of [
      [makeDraft(), "docs-draft-review-btn"],
      [makeReviewed(), "docs-draft-publish-btn"],
    ] as const) {
      const html = detailHtml(draft);
      expect(buttonTag(html, id)).not.toBe("");
      expect(buttonTag(html, id)).not.toMatch(/disabled/);
      expect(html).not.toContain('data-testid="docs-draft-action-reasons"');
    }
  });

  it("disables publishing while the deployment is not proven (P9-05C)", () => {
    const html = detailHtml(makeReviewed({ publishBlocked: ["version_not_deployed"] }));
    expect(buttonTag(html, "docs-draft-publish-btn")).toMatch(/disabled=""/);
    expect(html).toContain("chưa có bằng chứng bản phát hành này đã được triển khai");
  });

  it("asks for a new review on legacy or changed rows, and explains a missing manifest (P9-05C)", () => {
    for (const draft of [
      makeDraft({ state: "REVIEWED" }),
      makeDraft({ state: "PUBLISHED" }),
      makeReviewed({ review: { ...makeReviewed().review!, current: false } }),
    ]) {
      const html = detailHtml(draft);
      expect(html).toContain('data-testid="docs-draft-review-stale-banner"');
      expect(html).toContain('data-testid="docs-draft-review-btn"');
      expect(html).not.toContain('data-testid="docs-draft-publish-btn"');
    }
    const unbound = detailHtml(makeDraft({ contentDigest: null, releaseManifestDigest: null, publishBlocked: null }));
    expect(buttonTag(unbound, "docs-draft-review-btn")).toMatch(/disabled=""/);
    expect(unbound).toContain("Chưa có release manifest nào khớp");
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

    const draft = makeReviewed();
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
