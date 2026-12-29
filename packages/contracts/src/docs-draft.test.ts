import { describe, expect, it } from "vitest";
import {
  DOCS_DRAFT_MODEL,
  DOCS_DRAFT_STATUS_BANNER,
  DocsDraftContentSchema,
  DocsDraftGenerateRequestSchema,
  DocsDraftListQuerySchema,
} from "./docs-draft";

describe("docs-draft contracts (P9-01B)", () => {
  it("defines expected constants", () => {
    expect(DOCS_DRAFT_MODEL).toBe("claude-haiku-5-5");
    expect(DOCS_DRAFT_STATUS_BANNER).toBe("DRAFT — chưa được duyệt");
  });

  it("validates DocsDraftGenerateRequestSchema and rejects unknown keys or null bytes", () => {
    const valid = DocsDraftGenerateRequestSchema.parse({
      releaseVersion: "1.2.3",
      targetSha: "a".repeat(40),
    });
    expect(valid.releaseVersion).toBe("1.2.3");

    expect(() =>
      DocsDraftGenerateRequestSchema.parse({
        releaseVersion: "1.2.3",
        targetSha: "a".repeat(40),
        orgId: "00000000-0000-4000-8000-000000000001",
      }),
    ).toThrow();

    expect(() =>
      DocsDraftGenerateRequestSchema.parse({
        releaseVersion: "1.2.3\u0000",
        targetSha: "a".repeat(40),
      }),
    ).toThrow();
  });

  it("validates DocsDraftContentSchema", () => {
    const content = DocsDraftContentSchema.parse({
      statusBanner: DOCS_DRAFT_STATUS_BANNER,
      releaseNotes: {
        title: "Release 1.2.3",
        summary: "Summary of changes",
        highlights: [{ category: "feat", description: "Added feature X" }],
        knownIssues: [],
        rollbackNotes: "Revert to 1.2.2",
      },
      faqEntries: [
        {
          question: "How does X work?",
          answer: "See /projects/demo",
          affectedRoles: ["org_admin"],
          screenPath: "/projects/demo",
        },
      ],
      userDocChanges: [
        {
          changeSummary: "Added screen X",
          screenPath: "/projects/demo",
          affectedRoles: ["org_admin"],
          userGuideSection: "§4.1",
          updateGuidePage: true,
          status: "pending",
        },
      ],
    });
    expect(content.releaseNotes.title).toBe("Release 1.2.3");
  });

  it("validates DocsDraftListQuerySchema defaults and filters", () => {
    const q = DocsDraftListQuerySchema.parse({});
    expect(q).toEqual({ limit: 50, offset: 0 });
    const filtered = DocsDraftListQuerySchema.parse({
      limit: "10",
      offset: "5",
      state: "DRAFT",
      releaseVersion: "0.10.0",
    });
    expect(filtered).toEqual({
      limit: 10,
      offset: 5,
      state: "DRAFT",
      releaseVersion: "0.10.0",
    });
  });
});
