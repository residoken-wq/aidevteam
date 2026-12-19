import { describe, expect, it } from "vitest";
import {
  LinkableGithubReposResponseSchema,
  LinkableGithubReposSyncBodySchema,
  LinkableGithubReposSyncResultSchema,
  ProjectGithubCheckSchema,
  ProjectGithubConnectionStatusSchema,
  ProjectGithubPullRequestSchema,
  ProjectGithubQuerySchema,
  ProjectGithubRepoLinkBodySchema,
  ProjectGithubRepoLinkResultSchema,
  ProjectGithubRepoSchema,
  ProjectGithubResponseSchema,
  ProjectGithubStatusSchema,
  computePullRequestCheckSummary,
  safeGithubHtmlUrl,
} from "./github-project";

const SHA40_A = "a".repeat(40);
const SHA40_B = "b".repeat(40);

describe("ProjectGithubQuerySchema", () => {
  it("defaults state to open and limit to 50", () => {
    const q = ProjectGithubQuerySchema.parse({});
    expect(q).toEqual({ state: "open", limit: 50 });
  });

  it("accepts valid state and limit with coercion", () => {
    expect(ProjectGithubQuerySchema.parse({ state: "closed", limit: "25" })).toEqual({
      state: "closed",
      limit: 25,
    });
    expect(ProjectGithubQuerySchema.parse({ state: "all", limit: 100 })).toEqual({
      state: "all",
      limit: 100,
    });
  });

  it("rejects invalid state, out-of-range limit, and unknown fields", () => {
    expect(ProjectGithubQuerySchema.safeParse({ state: "merged" }).success).toBe(false);
    expect(ProjectGithubQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(ProjectGithubQuerySchema.safeParse({ limit: "101" }).success).toBe(false);
    expect(ProjectGithubQuerySchema.safeParse({ orgId: "x" }).success).toBe(false);
  });
});

describe("ProjectGithubResponseSchema (.strict())", () => {
  const validResponse = {
    repos: [
      {
        id: 9000000901,
        fullName: "example-org/example-repo",
        private: false,
        archived: false,
        removed: false,
      },
    ],
    pulls: [
      {
        repoId: 9000000901,
        repoFullName: "example-org/example-repo",
        number: 1,
        title: "feat: example pr",
        state: "open",
        draft: false,
        merged: false,
        headRef: "feat/x",
        headSha: SHA40_A,
        baseRef: "main",
        baseSha: SHA40_B,
        authorLogin: "test-user-01",
        htmlUrl: "https://github.com/example-org/example-repo/pull/1",
        ghUpdatedAt: "2026-12-01T10:00:00.000Z",
        checks: [
          {
            id: 9000000921,
            name: "ci",
            status: "completed",
            conclusion: "success",
            appSlug: "example-app",
            appId: 9000000931,
            completedAt: "2026-12-01T10:00:00.000Z",
          },
        ],
        statuses: [
          {
            context: "ci/build",
            state: "success",
            ghUpdatedAt: "2026-12-01T10:00:00.000Z",
          },
        ],
        summary: "success",
      },
    ],
  };

  it("accepts a valid response and nullable fields", () => {
    expect(ProjectGithubResponseSchema.safeParse(validResponse).success).toBe(true);
    expect(
      ProjectGithubResponseSchema.safeParse({
        repos: [],
        pulls: [],
      }).success,
    ).toBe(true);
    expect(
      ProjectGithubPullRequestSchema.safeParse({
        ...validResponse.pulls[0],
        authorLogin: null,
        htmlUrl: null,
        checks: [{ ...validResponse.pulls[0]!.checks[0], conclusion: null, appSlug: null, appId: null, completedAt: null }],
        statuses: [],
        summary: "none",
      }).success,
    ).toBe(true);
  });

  it("rejects extra unknown keys at every level (.strict())", () => {
    expect(ProjectGithubResponseSchema.safeParse({ ...validResponse, extra: true }).success).toBe(false);
    expect(ProjectGithubRepoSchema.safeParse({ ...validResponse.repos[0], orgId: "x" }).success).toBe(false);
    expect(ProjectGithubPullRequestSchema.safeParse({ ...validResponse.pulls[0], body: "leak" }).success).toBe(false);
    expect(ProjectGithubCheckSchema.safeParse({ ...validResponse.pulls[0]!.checks[0], detailsUrl: "x" }).success).toBe(false);
    expect(ProjectGithubStatusSchema.safeParse({ ...validResponse.pulls[0]!.statuses[0], targetUrl: "x" }).success).toBe(false);
  });
});

describe("Project repo link contracts (UXR-13)", () => {
  it("accepts valid fullName and rejects orgId or invalid owner/name (.strict())", () => {
    expect(ProjectGithubRepoLinkBodySchema.parse({ fullName: "example-org/repo-1" })).toEqual({
      fullName: "example-org/repo-1",
    });
    expect(ProjectGithubRepoLinkBodySchema.safeParse({ fullName: "example-org/repo-1", orgId: "org-1" }).success).toBe(
      false,
    );
    expect(ProjectGithubRepoLinkBodySchema.safeParse({ fullName: "no-slash" }).success).toBe(false);
    expect(ProjectGithubRepoLinkBodySchema.safeParse({ fullName: "../evil" }).success).toBe(false);
    expect(ProjectGithubRepoLinkBodySchema.safeParse({ fullName: "owner/.." }).success).toBe(false);
  });

  it("validates linkable repos response and link result schemas", () => {
    expect(
      LinkableGithubReposResponseSchema.parse({
        repos: [
          { fullName: "example-org/repo-a", private: false, linkedProjectSlug: null },
          { fullName: "example-org/repo-b", private: true, linkedProjectSlug: "proj-1" },
        ],
      }).repos,
    ).toHaveLength(2);
    expect(LinkableGithubReposResponseSchema.safeParse({ repos: [], extra: 1 }).success).toBe(false);
    expect(ProjectGithubRepoLinkResultSchema.parse({ changed: true })).toEqual({ changed: true });
    expect(ProjectGithubRepoLinkResultSchema.safeParse({ changed: true, extra: 1 }).success).toBe(false);

    expect(LinkableGithubReposSyncBodySchema.parse({})).toEqual({});
    expect(LinkableGithubReposSyncBodySchema.safeParse({ orgId: "org-1" }).success).toBe(false);
    expect(LinkableGithubReposSyncBodySchema.safeParse({ extra: true }).success).toBe(false);
    expect(LinkableGithubReposSyncResultSchema.parse({ seen: 5, upserted: 5 })).toEqual({
      seen: 5,
      upserted: 5,
    });
    expect(LinkableGithubReposSyncResultSchema.safeParse({ seen: -1, upserted: 0 }).success).toBe(false);
    expect(LinkableGithubReposSyncResultSchema.safeParse({ seen: 1, upserted: 1, extra: 1 }).success).toBe(false);

    expect(
      ProjectGithubConnectionStatusSchema.parse({
        appConfigured: true,
        webhookEnabled: false,
        syncEnabled: true,
        lastWebhookAt: "2026-12-19T08:00:00.000Z",
        lastRepoSyncAt: null,
        linkableRepoCount: 3,
        linkedRepoCount: 1,
      }),
    ).toEqual({
      appConfigured: true,
      webhookEnabled: false,
      syncEnabled: true,
      lastWebhookAt: "2026-12-19T08:00:00.000Z",
      lastRepoSyncAt: null,
      linkableRepoCount: 3,
      linkedRepoCount: 1,
    });
    expect(
      ProjectGithubConnectionStatusSchema.safeParse({
        appConfigured: true,
        webhookEnabled: false,
        syncEnabled: false,
        lastWebhookAt: null,
        lastRepoSyncAt: null,
        linkableRepoCount: -1,
        linkedRepoCount: 0,
      }).success,
    ).toBe(false);
    expect(
      ProjectGithubConnectionStatusSchema.safeParse({
        appConfigured: true,
        webhookEnabled: false,
        syncEnabled: false,
        lastWebhookAt: null,
        lastRepoSyncAt: null,
        linkableRepoCount: 0,
        linkedRepoCount: 0,
        appId: 123,
      }).success,
    ).toBe(false);
  });
});

describe("safeGithubHtmlUrl", () => {
  it("allows https://github.com/ URLs", () => {
    const url = "https://github.com/example-org/example-repo/pull/1";
    expect(safeGithubHtmlUrl(url)).toBe(url);
  });

  it.each([
    null,
    undefined,
    "",
    "javascript:alert(1)",
    "https://evil.example/example-org/example-repo/pull/1",
    "https://github.com.evil.example/pull/1",
    "http://github.com/example-org/example-repo/pull/1",
    "https://user@github.com/example-org/example-repo/pull/1",
    "https://github.com:443/example-org/example-repo/pull/1",
    "https://github.com",
  ])("returns null for untrusted URL %s", (bad) => {
    expect(safeGithubHtmlUrl(bad)).toBeNull();
  });
});

describe("computePullRequestCheckSummary (AC-3)", () => {
  it("returns none when both checks and statuses are empty", () => {
    expect(computePullRequestCheckSummary([], [])).toBe("none");
  });

  it.each(["failure", "timed_out", "cancelled", "action_required", "startup_failure"])(
    "returns failure when a completed check has conclusion %s",
    (conclusion) => {
      expect(
        computePullRequestCheckSummary(
          [
            { status: "completed", conclusion: "success" },
            { status: "completed", conclusion },
          ],
          [{ state: "success" }],
        ),
      ).toBe("failure");
    },
  );

  it.each(["failure", "error"] as const)("returns failure when a commit status has state %s", (state) => {
    expect(
      computePullRequestCheckSummary(
        [{ status: "in_progress", conclusion: null }],
        [{ state }],
      ),
    ).toBe("failure");
  });

  it("failure takes precedence over pending and success", () => {
    expect(
      computePullRequestCheckSummary(
        [
          { status: "queued", conclusion: null },
          { status: "completed", conclusion: "failure" },
        ],
        [{ state: "pending" }, { state: "success" }],
      ),
    ).toBe("failure");
  });

  it.each(["queued", "in_progress", "waiting", "requested", "pending"] as const)(
    "returns pending when there is no failure and check has status %s",
    (status) => {
      expect(
        computePullRequestCheckSummary(
          [
            { status: "completed", conclusion: "success" },
            { status, conclusion: null },
          ],
          [{ state: "success" }],
        ),
      ).toBe("pending");
    },
  );

  it("returns pending when there is no failure and a commit status is pending", () => {
    expect(
      computePullRequestCheckSummary(
        [{ status: "completed", conclusion: "success" }],
        [{ state: "pending" }],
      ),
    ).toBe("pending");
  });

  it("returns success when all checks are completed with success/neutral/skipped and statuses are success", () => {
    expect(
      computePullRequestCheckSummary(
        [
          { status: "completed", conclusion: "success" },
          { status: "completed", conclusion: "neutral" },
          { status: "completed", conclusion: "skipped" },
        ],
        [{ state: "success" }],
      ),
    ).toBe("success");
  });

  it("treats neutral and skipped checks alone as success", () => {
    expect(
      computePullRequestCheckSummary([{ status: "completed", conclusion: "neutral" }], []),
    ).toBe("success");
    expect(
      computePullRequestCheckSummary([{ status: "completed", conclusion: "skipped" }], []),
    ).toBe("success");
  });

  it("returns success when only commit statuses are present and all are success", () => {
    expect(computePullRequestCheckSummary([], [{ state: "success" }])).toBe("success");
  });

  it("never counts untrusted claude-review success as passing", () => {
    expect(
      computePullRequestCheckSummary(
        [{ name: "claude-review", status: "completed", conclusion: "success", trusted: false }],
        [],
      ),
    ).toBe("none");

    expect(
      computePullRequestCheckSummary(
        [{ name: "claude-review", status: "completed", conclusion: "success" }],
        [],
      ),
    ).toBe("none");

    expect(
      computePullRequestCheckSummary(
        [{ name: "claude-review", status: "completed", conclusion: "success", trusted: true }],
        [],
      ),
    ).toBe("success");
  });
});
