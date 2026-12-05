import { describe, expect, it } from "vitest";
import { processDeliveryPayload, type DeliveryToProcess } from "../../src/github/sync/processor";

const SHA_1 = "1".repeat(40);
const SHA_2 = "2".repeat(40);
const NOW = new Date("2026-12-01T12:00:00Z");

function makeDelivery(
  event: string,
  payload: unknown,
  action: string | null = null,
  installationId: number | null = 77001,
): DeliveryToProcess {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    event,
    action,
    installationId,
    payload,
    receivedAt: NOW,
  };
}

describe("GitHub sync pure processor (AC-2)", () => {
  it("maps pull_request opened, synchronize, and closed+merged without storing body or email", () => {
    const basePr = {
      id: 5001,
      number: 42,
      title: "Implement sync",
      body: "SECRET_BODY_DO_NOT_STORE",
      state: "open" as const,
      merged: false,
      draft: true,
      head: { ref: "ai/P5-03", sha: SHA_1 },
      base: { ref: "main", sha: SHA_2 },
      user: { login: "test-user-01", email: "user01@example.com", avatar_url: "https://example.com/av.png" },
      html_url: "https://github.com/example-org/example-repo/pull/42",
      updated_at: "2026-12-01T10:00:00Z",
    };

    const opened = processDeliveryPayload(
      makeDelivery(
        "pull_request",
        {
          action: "opened",
          number: 42,
          repository: { id: 1001, full_name: "example-org/example-repo", private: true },
          pull_request: basePr,
        },
        "opened",
      ),
      NOW,
    );
    expect(opened.outcome).toBe("apply");
    if (opened.outcome !== "apply") throw new Error("expected apply");
    expect(opened.operations).toHaveLength(2);
    expect(opened.operations[0]).toMatchObject({
      kind: "upsert_repository",
      repo: { id: 1001, fullName: "example-org/example-repo", private: true },
    });
    expect(opened.operations[1]).toEqual({
      kind: "upsert_pull_request",
      pr: {
        repoId: 1001,
        number: 42,
        ghId: 5001,
        title: "Implement sync",
        state: "open",
        merged: false,
        draft: true,
        headRef: "ai/P5-03",
        headSha: SHA_1,
        headRepoId: null,
        baseRef: "main",
        baseSha: SHA_2,
        authorLogin: "test-user-01",
        htmlUrl: "https://github.com/example-org/example-repo/pull/42",
        ghUpdatedAt: new Date("2026-12-01T10:00:00Z"),
      },
    });
    const serialized = JSON.stringify(opened);
    expect(serialized).not.toContain("SECRET_BODY_DO_NOT_STORE");
    expect(serialized).not.toContain("user01@example.com");
    expect(serialized).not.toContain("avatar_url");

    const syncRes = processDeliveryPayload(
      makeDelivery(
        "pull_request",
        {
          action: "synchronize",
          number: 42,
          repository: { id: 1001, full_name: "example-org/example-repo" },
          pull_request: { ...basePr, head: { ref: "ai/P5-03", sha: SHA_2 }, updated_at: "2026-12-01T10:05:00Z" },
        },
        "synchronize",
      ),
      NOW,
    );
    expect(syncRes.outcome).toBe("apply");
    if (syncRes.outcome === "apply") {
      expect(syncRes.operations[1]).toMatchObject({ kind: "upsert_pull_request", pr: { headSha: SHA_2 } });
    }

    const mergedRes = processDeliveryPayload(
      makeDelivery(
        "pull_request",
        {
          action: "closed",
          number: 42,
          repository: { id: 1001, full_name: "example-org/example-repo" },
          pull_request: { ...basePr, state: "closed", merged: true, draft: false, updated_at: "2026-12-01T10:10:00Z" },
        },
        "closed",
      ),
      NOW,
    );
    expect(mergedRes.outcome).toBe("apply");
    if (mergedRes.outcome === "apply") {
      expect(mergedRes.operations[1]).toMatchObject({
        kind: "upsert_pull_request",
        pr: { state: "closed", merged: true, draft: false },
      });
    }
  });

  it("maps issues and skips issues that represent pull requests", () => {
    const issueRes = processDeliveryPayload(
      makeDelivery(
        "issues",
        {
          action: "opened",
          repository: { id: 1001, full_name: "example-org/example-repo" },
          issue: {
            id: 6001,
            number: 9,
            title: "Bug in sync",
            body: "IGNORE_ISSUE_BODY",
            state: "open",
            user: { login: "test-user-02", email: "user02@example.com" },
            html_url: "https://github.com/example-org/example-repo/issues/9",
            updated_at: "2026-12-01T10:00:00Z",
          },
        },
        "opened",
      ),
      NOW,
    );
    expect(issueRes.outcome).toBe("apply");
    if (issueRes.outcome !== "apply") throw new Error("expected apply");
    expect(issueRes.operations[1]).toEqual({
      kind: "upsert_issue",
      issue: {
        repoId: 1001,
        number: 9,
        ghId: 6001,
        title: "Bug in sync",
        state: "open",
        authorLogin: "test-user-02",
        htmlUrl: "https://github.com/example-org/example-repo/issues/9",
        ghUpdatedAt: new Date("2026-12-01T10:00:00Z"),
      },
    });
    expect(JSON.stringify(issueRes)).not.toContain("IGNORE_ISSUE_BODY");

    const prAsIssue = processDeliveryPayload(
      makeDelivery("issues", {
        action: "opened",
        repository: { id: 1001, full_name: "example-org/example-repo" },
        issue: {
          id: 6002,
          number: 42,
          title: "PR disguised as issue",
          state: "open",
          updated_at: "2026-12-01T10:00:00Z",
          pull_request: { url: "https://api.github.com/repos/example-org/example-repo/pulls/42" },
        },
      }),
      NOW,
    );
    expect(prAsIssue).toEqual({ outcome: "skip", reason: "issue_is_pull_request" });
  });

  it("maps check_run with app.id and app.slug and status events", () => {
    const cr = processDeliveryPayload(
      makeDelivery("check_run", {
        action: "completed",
        repository: { id: 1001, full_name: "example-org/example-repo" },
        check_run: {
          id: 9001,
          head_sha: SHA_1,
          name: "claude-review",
          status: "completed",
          conclusion: "success",
          started_at: "2026-12-01T10:00:00Z",
          completed_at: "2026-12-01T10:02:00Z",
          app: { id: 6002521, slug: "conixaicenter" },
        },
      }),
      NOW,
    );
    expect(cr.outcome).toBe("apply");
    if (cr.outcome === "apply") {
      expect(cr.operations[1]).toEqual({
        kind: "upsert_check_run",
        checkRun: {
          id: 9001,
          repoId: 1001,
          headSha: SHA_1,
          name: "claude-review",
          status: "completed",
          conclusion: "success",
          appId: 6002521,
          appSlug: "conixaicenter",
          startedAt: new Date("2026-12-01T10:00:00Z"),
          completedAt: new Date("2026-12-01T10:02:00Z"),
        },
      });
    }

    const st = processDeliveryPayload(
      makeDelivery("status", {
        id: 8001,
        sha: SHA_1,
        context: "ci/tests",
        state: "success",
        updated_at: "2026-12-01T10:03:00Z",
        repository: { id: 1001, full_name: "example-org/example-repo" },
      }),
      NOW,
    );
    expect(st.outcome).toBe("apply");
    if (st.outcome === "apply") {
      expect(st.operations[1]).toEqual({
        kind: "upsert_commit_status",
        commitStatus: {
          id: 8001,
          repoId: 1001,
          sha: SHA_1,
          context: "ci/tests",
          state: "success",
          ghUpdatedAt: new Date("2026-12-01T10:03:00Z"),
        },
      });
    }
  });

  it("maps installation_repositories added/removed, installation deleted, and repository deleted", () => {
    const added = processDeliveryPayload(
      makeDelivery("installation_repositories", {
        action: "added",
        installation: { id: 77001 },
        repositories_added: [{ id: 1001, full_name: "example-org/repo-a", private: true }],
      }),
      NOW,
    );
    expect(added.outcome).toBe("apply");
    if (added.outcome === "apply") {
      expect(added.operations[0]).toMatchObject({
        kind: "upsert_repository",
        repo: { id: 1001, installationId: 77001, clearRemoved: true, markRemoved: false, removedAt: null },
      });
    }

    const removed = processDeliveryPayload(
      makeDelivery("installation_repositories", {
        action: "removed",
        installation: { id: 77001 },
        repositories_removed: [{ id: 1001, full_name: "example-org/repo-a", private: true }],
      }),
      NOW,
    );
    expect(removed.outcome).toBe("apply");
    if (removed.outcome === "apply") {
      expect(removed.operations[0]).toMatchObject({
        kind: "upsert_repository",
        repo: { id: 1001, installationId: 77001, markRemoved: true, removedAt: NOW },
      });
    }

    const instDel = processDeliveryPayload(
      makeDelivery("installation", { action: "deleted", installation: { id: 77001 } }),
      NOW,
    );
    expect(instDel).toEqual({
      outcome: "apply",
      operations: [{ kind: "mark_installation_repositories_removed", installationId: 77001, removedAt: NOW }],
    });

    const repoDel = processDeliveryPayload(
      makeDelivery("repository", {
        action: "deleted",
        repository: { id: 1001, full_name: "example-org/repo-a", private: false, archived: true },
      }),
      NOW,
    );
    expect(repoDel.outcome).toBe("apply");
    if (repoDel.outcome === "apply") {
      expect(repoDel.operations[0]).toMatchObject({
        kind: "upsert_repository",
        repo: { id: 1001, markRemoved: true, removedAt: NOW, archived: true },
      });
    }
  });

  it("enqueues issue_comment only for created PR comments starting with /approve- without storing body or user", () => {
    const digest = `sha256:${"a".repeat(64)}`;
    const valid = processDeliveryPayload(
      makeDelivery("issue_comment", {
        action: "created",
        repository: { id: 1001, full_name: "example-org/example-repo" },
        issue: {
          number: 105,
          pull_request: { url: "https://api.github.com/repos/example-org/example-repo/pulls/105" },
        },
        comment: {
          id: 7433253427,
          body: `/approve-uat ${digest}\nSECRET_DO_NOT_STORE`,
          user: { id: 900000001, type: "User", login: "test-user-01" },
        },
      }),
      NOW,
    );
    expect(valid.outcome).toBe("apply");
    if (valid.outcome !== "apply") throw new Error("expected apply");
    expect(valid.operations).toHaveLength(2);
    expect(valid.operations[1]).toEqual({
      kind: "enqueue_approval_verification",
      verification: {
        repoId: 1001,
        commentId: 7433253427,
      },
    });
    const serialized = JSON.stringify(valid);
    expect(serialized).not.toContain("/approve-uat");
    expect(serialized).not.toContain("SECRET_DO_NOT_STORE");
    expect(serialized).not.toContain("900000001");

    // Edited comment -> skip
    expect(
      processDeliveryPayload(
        makeDelivery("issue_comment", {
          action: "edited",
          repository: { id: 1001, full_name: "example-org/example-repo" },
          issue: { number: 105, pull_request: {} },
          comment: { id: 7433253427, body: `/approve-uat ${digest}` },
        }),
      ),
    ).toEqual({ outcome: "skip", reason: "skipped_issue_comment_action:edited" });

    // Non-PR issue comment -> skip
    expect(
      processDeliveryPayload(
        makeDelivery("issue_comment", {
          action: "created",
          repository: { id: 1001, full_name: "example-org/example-repo" },
          issue: { number: 9 },
          comment: { id: 7433253428, body: `/approve-uat ${digest}` },
        }),
      ),
    ).toEqual({ outcome: "skip", reason: "issue_comment_not_pull_request" });

    // Non-command comment or leading space -> skip
    for (const body of ["LGTM", ` /approve-uat ${digest}`, `> /approve-uat ${digest}`]) {
      expect(
        processDeliveryPayload(
          makeDelivery("issue_comment", {
            action: "created",
            repository: { id: 1001, full_name: "example-org/example-repo" },
            issue: { number: 105, pull_request: {} },
            comment: { id: 7433253429, body },
          }),
        ),
      ).toEqual({ outcome: "skip", reason: "issue_comment_not_approval_command" });
    }
  });

  it("skips non-sync allowlisted events and rejects malformed payloads", () => {
    for (const ev of ["ping", "push", "pull_request_review", "check_suite", "workflow_run"]) {
      expect(processDeliveryPayload(makeDelivery(ev, { zen: "ok" })).outcome).toBe("skip");
    }

    const badPr = processDeliveryPayload(
      makeDelivery("pull_request", { action: "opened", repository: { id: 1001 } }),
    );
    expect(badPr.outcome).toBe("invalid");
    if (badPr.outcome === "invalid") {
      expect(badPr.error).toContain("invalid pull_request payload");
      expect(badPr.error.length).toBeLessThanOrEqual(500);
    }
  });
});
