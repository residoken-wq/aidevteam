import type { Pool } from "@aidevteam/db";
import { RepoMirrorError, type SyncRepoMirrorOptions } from "@aidevteam/worker-runtime";
import { describe, expect, it } from "vitest";
import { GithubRepoSyncer, REPO_MIRROR_GITHUB_PERMISSIONS, RepoSyncError } from "../../src/github/repo-sync";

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
