import type { Pool } from "@aidevteam/db";
import { RepoMirrorError, type SyncRepoMirrorOptions } from "@aidevteam/worker-runtime";
import { describe, expect, it } from "vitest";
import {
  GithubRepoSyncer,
  GithubRunPublisher,
  REPO_MIRROR_GITHUB_PERMISSIONS,
  RUN_PUBLISH_GITHUB_PERMISSIONS,
  RepoSyncError,
} from "../../src/github/repo-sync";
import type { PushRunBranchOptions } from "@aidevteam/worker-runtime";

const INSTALLATION = 4242;
const ORG = "11111111-1111-4111-8111-111111111111";
const target = { orgId: ORG, projectSlug: "shop", repoRoot: "/srv/repos", repoPath: "/srv/repos/acme/shop" };

const row = (over: Record<string, unknown> = {}) => ({
  repo_id: "777",
  full_name: "example-org/example-repo",
  installation_id: String(INSTALLATION),
  default_branch: "main",
  archived: false,
  removed_at: null,
  ...over,
});

function setup(rows: unknown[], mirrorError?: Error) {
  const queries: unknown[][] = [];
  const pool = {
    query: async (_sql: string, params: unknown[]) => {
      queries.push(params);
      return { rows };
    },
  } as unknown as Pool;
  const tokenCalls: unknown[][] = [];
  const tokens = {
    getToken: async (...args: unknown[]) => {
      tokenCalls.push(args);
      return "ghs_FAKEtokenFORtests0123456789";
    },
  };
  const mirrors: SyncRepoMirrorOptions[] = [];
  const mirror = async (o: SyncRepoMirrorOptions) => {
    mirrors.push(o);
    if (mirrorError) throw mirrorError;
  };
  return { syncer: new GithubRepoSyncer(pool, tokens, INSTALLATION, mirror), queries, tokenCalls, mirrors };
}

describe("GithubRepoSyncer (D6-2)", () => {
  it("mirrors the single linked repo with a read-only token scoped to that repo", async () => {
    const s = setup([row()]);
    await expect(s.syncer.sync(target)).resolves.toEqual({ baseRef: "refs/remotes/origin/main" });
    expect(s.queries).toEqual([[ORG, "shop"]]);
    expect(s.tokenCalls).toEqual([[REPO_MIRROR_GITHUB_PERMISSIONS, INSTALLATION, [777]]]);
    expect(REPO_MIRROR_GITHUB_PERMISSIONS).toEqual({ contents: "read", metadata: "read" });
    expect(s.mirrors).toEqual([
      { repoRoot: "/srv/repos", repoPath: "/srv/repos/acme/shop", fullName: "example-org/example-repo", token: "ghs_FAKEtokenFORtests0123456789" },
    ]);
  });

  it("fails closed when the project has no repo, several repos, or an unusable repo", async () => {
    await expect(setup([]).syncer.sync(target)).rejects.toThrow(new RepoSyncError("repo_not_linked"));
    await expect(setup([row(), row({ repo_id: "778" })]).syncer.sync(target)).rejects.toThrow(new RepoSyncError("repo_ambiguous"));
    for (const bad of [
      { archived: true },
      { removed_at: new Date() },
      { installation_id: null },
      { installation_id: "9999" },
      { default_branch: null },
      { default_branch: "-x" },
      { default_branch: "a..b" },
    ]) {
      const s = setup([row(bad)]);
      await expect(s.syncer.sync(target)).rejects.toThrow(new RepoSyncError("repo_unavailable"));
      expect(s.tokenCalls).toHaveLength(0);
    }
  });

  it("hides token and fetch errors behind repo_sync_failed", async () => {
    const s = setup([row()], new RepoMirrorError("fetch_failed"));
    await expect(s.syncer.sync(target)).rejects.toThrow(new RepoSyncError("repo_sync_failed"));
    const failingTokens = { getToken: async () => Promise.reject(new Error("401 Bad credentials token=ghs_x")) };
    const pool = { query: async () => ({ rows: [row()] }) } as unknown as Pool;
    const err = await new GithubRepoSyncer(pool, failingTokens, INSTALLATION, async () => undefined).sync(target).catch((e: unknown) => e);
    expect((err as Error).message).toBe("repo_sync_failed");
  });
});

describe("GithubRunPublisher (D6-3)", () => {
  const SHA = "a".repeat(40);
  const pubTarget = {
    ...target,
    branch: "ai/t7-doi-hang-so-000000000001",
    headSha: SHA,
    taskNumber: 7,
    taskTitle: "Đổi hằng số",
    runId: "3f2a9c1e-0000-4000-8000-000000000001",
    summary: "set a to 2 <script>alert(1)</script> @someone",
  };

  function setupPub(opts: { rows?: unknown[]; localSha?: string; pushError?: Error; prError?: Error } = {}) {
    const pool = { query: async () => ({ rows: opts.rows ?? [row()] }) } as unknown as Pool;
    const tokenCalls: unknown[][] = [];
    const tokens = {
      getToken: async (...args: unknown[]) => {
        tokenCalls.push(args);
        return "ghs_FAKEtokenFORtests0123456789";
      },
    };
    const pushes: PushRunBranchOptions[] = [];
    const prs: unknown[][] = [];
    const github = {
      createPullRequest: async (...args: unknown[]) => {
        prs.push(args);
        if (opts.prError) throw opts.prError;
        return { number: 12, html_url: "https://github.com/example-org/example-repo/pull/12" };
      },
    };
    const publisher = new GithubRunPublisher(
      pool,
      tokens,
      github as never,
      INSTALLATION,
      async (o) => {
        pushes.push(o);
        if (opts.pushError) throw opts.pushError;
      },
      async () => opts.localSha ?? SHA,
    );
    return { publisher, tokenCalls, pushes, prs };
  }

  it("pushes the run branch with a write token for that repo only and opens a sanitized draft PR", async () => {
    const s = setupPub();
    await expect(s.publisher.publish(pubTarget)).resolves.toEqual({
      prNumber: 12,
      htmlUrl: "https://github.com/example-org/example-repo/pull/12",
    });
    expect(RUN_PUBLISH_GITHUB_PERMISSIONS).toEqual({ contents: "write", pull_requests: "write", metadata: "read" });
    expect(s.tokenCalls).toEqual([[RUN_PUBLISH_GITHUB_PERMISSIONS, INSTALLATION, [777]]]);
    expect(s.pushes).toEqual([
      {
        repoRoot: "/srv/repos",
        repoPath: "/srv/repos/acme/shop",
        fullName: "example-org/example-repo",
        token: "ghs_FAKEtokenFORtests0123456789",
        branch: pubTarget.branch,
      },
    ]);
    expect(s.prs).toHaveLength(1);
    const [token, owner, repo, payload] = s.prs[0] as [string, string, string, Record<string, unknown>];
    expect([token, owner, repo]).toEqual(["ghs_FAKEtokenFORtests0123456789", "example-org", "example-repo"]);
    expect(payload).toMatchObject({ head: pubTarget.branch, base: "main", draft: true });
    expect(payload.title).toBe("[shop#7] Đổi hằng số");
    const body = String(payload.body);
    expect(body).toContain("Cần người review");
    expect(body).toContain(SHA);
    expect(body).not.toContain("<script>");
  });

  it("refuses to push when the local branch moved or is not an ai/* branch", async () => {
    const moved = setupPub({ localSha: "b".repeat(40) });
    await expect(moved.publisher.publish(pubTarget)).rejects.toThrow(new RepoSyncError("publish_branch_mismatch"));
    expect(moved.tokenCalls).toHaveLength(0);
    const notAi = setupPub();
    await expect(notAi.publisher.publish({ ...pubTarget, branch: "main" })).rejects.toThrow(new RepoSyncError("publish_branch_mismatch"));
    await expect(setupPub({ rows: [] }).publisher.publish(pubTarget)).rejects.toThrow(new RepoSyncError("repo_not_linked"));
  });

  it("reports push and PR failures by code and does not open a PR when the push failed", async () => {
    const pushFail = setupPub({ pushError: new Error("remote: Permission denied token=ghs_x") });
    await expect(pushFail.publisher.publish(pubTarget)).rejects.toThrow(new RepoSyncError("publish_push_failed"));
    expect(pushFail.prs).toHaveLength(0);
    const prFail = setupPub({ prError: new Error("422") });
    await expect(prFail.publisher.publish(pubTarget)).rejects.toThrow(new RepoSyncError("publish_pr_failed"));
  });

  it("RUN-CANCEL-1: never pushes, and never opens a PR, once an abort was observed", async () => {
    const before = setupPub();
    await expect(before.publisher.publish({ ...pubTarget, signal: AbortSignal.abort() })).rejects.toThrow(/abort/i);
    expect(before.pushes).toHaveLength(0);
    expect(before.prs).toHaveLength(0);

    // The abort lands while the push is running: the push finishes, but no PR is opened.
    const s = setupPub();
    const controller = new AbortController();
    const originalPush = s.pushes.push.bind(s.pushes);
    s.pushes.push = (...items) => {
      controller.abort();
      return originalPush(...items);
    };
    await expect(s.publisher.publish({ ...pubTarget, signal: controller.signal })).rejects.toThrow(/abort/i);
    expect(s.pushes).toHaveLength(1);
    expect(s.pushes[0]!.signal).toBeUndefined();
    expect(s.prs).toHaveLength(0);
  });
});
