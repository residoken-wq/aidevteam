import { describe, expect, it } from "vitest";
import {
  GithubCheckRunEventPayloadSchema,
  GithubInstallationEventPayloadSchema,
  GithubInstallationRepositoriesEventPayloadSchema,
  GithubIssuesEventPayloadSchema,
  GithubPullRequestEventPayloadSchema,
  GithubRepositoryEventPayloadSchema,
  GithubStatusEventPayloadSchema,
} from "./github-sync";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

describe("GitHub sync payload Zod schemas (P5-03)", () => {
  it("accepts minimal pull_request payload with extra unknown fields via passthrough", () => {
    const parsed = GithubPullRequestEventPayloadSchema.safeParse({
      action: "opened",
      number: 12,
      sender: { login: "test-user-01", avatar_url: "https://example.com/a.png" },
      repository: {
        id: 1001,
        full_name: "example-org/example-repo",
        private: true,
        extra_field: "ignored",
      },
      pull_request: {
        id: 5001,
        number: 12,
        title: "Add feature",
        body: "Should be ignored by processor",
        state: "open",
        merged: false,
        draft: false,
        head: { ref: "feat/x", sha: SHA_A, label: "example-org:feat/x" },
        base: { ref: "main", sha: SHA_B },
        user: { login: "test-user-01", id: 900000001 },
        html_url: "https://github.com/example-org/example-repo/pull/12",
        updated_at: "2026-12-01T10:00:00Z",
      },
    });
    expect(parsed.success).toBe(true);
  });

  it("accepts pull_request head.repo with id, null, or omitted", () => {
    const base = {
      action: "opened",
      repository: { id: 1001, full_name: "example-org/example-repo" },
      pull_request: {
        id: 5001,
        number: 12,
        title: "Add feature",
        state: "open",
        base: { ref: "main", sha: SHA_B },
        updated_at: "2026-12-01T10:00:00Z",
      },
    };
    expect(
      GithubPullRequestEventPayloadSchema.safeParse({
        ...base,
        pull_request: { ...base.pull_request, head: { ref: "ai/t1", sha: SHA_A, repo: { id: 1001 } } },
      }).success,
    ).toBe(true);
    expect(
      GithubPullRequestEventPayloadSchema.safeParse({
        ...base,
        pull_request: { ...base.pull_request, head: { ref: "ai/t1", sha: SHA_A, repo: null } },
      }).success,
    ).toBe(true);
    expect(
      GithubPullRequestEventPayloadSchema.safeParse({
        ...base,
        pull_request: { ...base.pull_request, head: { ref: "ai/t1", sha: SHA_A } },
      }).success,
    ).toBe(true);
  });

  it("rejects pull_request payload with invalid 40-char hex sha or wrong state", () => {
    const badSha = GithubPullRequestEventPayloadSchema.safeParse({
      action: "opened",
      repository: { id: 1001, full_name: "example-org/example-repo" },
      pull_request: {
        id: 5001,
        number: 12,
        title: "Add feature",
        state: "open",
        head: { ref: "feat/x", sha: "not-a-sha" },
        base: { ref: "main", sha: SHA_B },
        updated_at: "2026-12-01T10:00:00Z",
      },
    });
    expect(badSha.success).toBe(false);
  });

  it("validates check_run with app.id/app.slug and status enum", () => {
    const ok = GithubCheckRunEventPayloadSchema.safeParse({
      action: "completed",
      repository: { id: 1001, full_name: "example-org/example-repo" },
      check_run: {
        id: 8001,
        head_sha: SHA_A,
        name: "claude-review",
        status: "completed",
        conclusion: "success",
        started_at: "2026-12-01T10:00:00Z",
        completed_at: "2026-12-01T10:01:00Z",
        app: { id: 6002521, slug: "conixaicenter", extra: true },
      },
    });
    expect(ok.success).toBe(true);

    const badStatus = GithubCheckRunEventPayloadSchema.safeParse({
      action: "created",
      repository: { id: 1001, full_name: "example-org/example-repo" },
      check_run: {
        id: 8001,
        head_sha: SHA_A,
        name: "ci",
        status: "unknown_state",
      },
    });
    expect(badStatus.success).toBe(false);
  });

  it("validates issues, status, repository, installation, and installation_repositories", () => {
    expect(
      GithubIssuesEventPayloadSchema.safeParse({
        action: "opened",
        repository: { id: 1001, full_name: "example-org/example-repo" },
        issue: {
          id: 3001,
          number: 7,
          title: "Bug report",
          state: "open",
          updated_at: "2026-12-01T10:00:00+07:00",
        },
      }).success,
    ).toBe(true);

    expect(
      GithubStatusEventPayloadSchema.safeParse({
        id: 9001,
        sha: SHA_A,
        context: "ci/build",
        state: "success",
        updated_at: "2026-12-01T10:00:00Z",
        repository: { id: 1001, full_name: "example-org/example-repo" },
      }).success,
    ).toBe(true);

    expect(
      GithubRepositoryEventPayloadSchema.safeParse({
        action: "deleted",
        repository: { id: 1001, full_name: "example-org/example-repo", private: true, archived: false },
      }).success,
    ).toBe(true);

    expect(
      GithubInstallationEventPayloadSchema.safeParse({
        action: "deleted",
        installation: { id: 77001 },
      }).success,
    ).toBe(true);

    expect(
      GithubInstallationRepositoriesEventPayloadSchema.safeParse({
        action: "added",
        installation: { id: 77001 },
        repositories_added: [{ id: 1001, full_name: "example-org/example-repo", private: true }],
      }).success,
    ).toBe(true);

    expect(
      GithubInstallationRepositoriesEventPayloadSchema.safeParse({
        action: "added",
        installation: { id: 77001 },
      }).success,
    ).toBe(false);
  });

  it("FIX-02: rejects null bytes in GitHub sync webhook text fields while accepting Vietnamese titles", () => {
    const basePr = {
      action: "opened",
      repository: { id: 1001, full_name: "example-org/example-repo", default_branch: "main" },
      pull_request: {
        id: 2001,
        number: 12,
        title: "Cập nhật tài liệu tiếng Việt",
        state: "open",
        head: { ref: "ai/t12-docs", sha: SHA_A },
        base: { ref: "main", sha: SHA_B },
        user: { login: "test-user-01" },
        updated_at: "2026-12-08T00:00:00Z",
      },
    };
    expect(GithubPullRequestEventPayloadSchema.safeParse(basePr).success).toBe(true);
    expect(
      GithubPullRequestEventPayloadSchema.safeParse({
        ...basePr,
        pull_request: { ...basePr.pull_request, title: "PR\u0000lỗi" },
      }).success,
    ).toBe(false);
    expect(
      GithubPullRequestEventPayloadSchema.safeParse({
        ...basePr,
        pull_request: { ...basePr.pull_request, head: { ref: "ai/\u0000bad", sha: SHA_A } },
      }).success,
    ).toBe(false);

    expect(
      GithubIssuesEventPayloadSchema.safeParse({
        action: "opened",
        repository: { id: 1001, full_name: "example-org/example-repo" },
        issue: {
          id: 3001,
          number: 5,
          title: "Lỗi\u0000hiển thị",
          state: "open",
          updated_at: "2026-12-08T00:00:00Z",
        },
      }).success,
    ).toBe(false);

    expect(
      GithubCheckRunEventPayloadSchema.safeParse({
        action: "completed",
        repository: { id: 1001, full_name: "example-org/example-repo" },
        check_run: {
          id: 4001,
          head_sha: SHA_A,
          name: "ci\u0000check",
          status: "completed",
        },
      }).success,
    ).toBe(false);

    expect(
      GithubStatusEventPayloadSchema.safeParse({
        id: 5001,
        sha: SHA_A,
        context: "ci/\u0000lint",
        state: "success",
        updated_at: "2026-12-08T00:00:00Z",
        repository: { id: 1001, full_name: "example-org/example-repo" },
      }).success,
    ).toBe(false);
  });
});
