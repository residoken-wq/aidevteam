import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { safeGit, type SafeGitOptions } from "../../src/git";
import { pushRunBranch, RepoMirrorError, syncRepoMirror } from "../../src/repo-mirror";

const TOKEN = "ghs_FAKEtokenFORtests0123456789";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

describe("syncRepoMirror (D6-2)", { timeout: 60_000 }, () => {
  let tmp: string;
  let source: string;
  let repoRoot: string;
  let mirror: string;
  let calls: string[][];

  const runGit = (argv: string[], options: SafeGitOptions) => {
    calls.push(argv);
    return safeGit(argv, options);
  };

  const sync = (over: Partial<Parameters<typeof syncRepoMirror>[0]> = {}) =>
    syncRepoMirror({
      repoRoot,
      repoPath: mirror,
      fullName: "example-org/example-repo",
      token: TOKEN,
      testRemoteUrl: pathToFileURL(source).href,
      runGit,
      ...over,
    });

  const commit = (file: string, content: string) => {
    fs.writeFileSync(path.join(source, file), content);
    git(source, "add", ".");
    git(source, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", file);
  };

  beforeEach(() => {
    calls = [];
    tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "repo-mirror-")));
    source = path.join(tmp, "source");
    repoRoot = path.join(tmp, "repos");
    mirror = path.join(repoRoot, "acme", "shop");
    fs.mkdirSync(source, { recursive: true });
    git(source, "init", "-q", "-b", "main");
    git(source, "config", "core.autocrlf", "false");
    commit("a.txt", "1\n");
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("creates a bare mirror, updates origin/* and prunes, without touching local ai/* branches", async () => {
    await sync();
    expect(fs.existsSync(path.join(mirror, "HEAD"))).toBe(true);
    expect(git(mirror, "rev-parse", "--is-bare-repository")).toBe("true");
    const first = git(mirror, "rev-parse", "refs/remotes/origin/main");
    expect(first).toBe(git(source, "rev-parse", "HEAD"));

    // A coding run left a local branch in the mirror.
    git(mirror, "branch", "ai/t1-x-000000000001", first);
    git(source, "branch", "feature-old");
    commit("b.txt", "2\n");
    await sync();
    expect(git(mirror, "rev-parse", "refs/remotes/origin/main")).toBe(git(source, "rev-parse", "HEAD"));
    expect(git(mirror, "rev-parse", "refs/remotes/origin/feature-old")).toBe(first);
    expect(git(mirror, "rev-parse", "refs/heads/ai/t1-x-000000000001")).toBe(first);

    git(source, "branch", "-D", "feature-old");
    await sync();
    expect(() => git(mirror, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/feature-old")).toThrow();
    expect(git(mirror, "rev-parse", "refs/heads/ai/t1-x-000000000001")).toBe(first);
  });

  it("keeps the token out of argv and removes the credential file after the fetch", async () => {
    await sync();
    const flat = calls.flat();
    expect(flat.some((a) => a.includes(TOKEN))).toBe(false);
    const helper = flat.find((a) => a.startsWith("credential.helper=store --file="));
    expect(helper).toBeDefined();
    const credFile = /--file='([^']+)'/.exec(helper!)![1]!;
    expect(fs.existsSync(credFile)).toBe(false);
    expect(flat).toContain("protocol.allow=never");
    expect(flat).toContain("http.followRedirects=false");
    // Nothing about the token or remote lands in the mirror's config.
    const config = fs.readFileSync(path.join(mirror, "config"), "utf8");
    expect(config).not.toContain(TOKEN);
    expect(config).not.toContain("x-access-token");
  });

  it("fails closed on bad input and reports fetch errors by code only", async () => {
    await expect(sync({ fullName: "../evil" })).rejects.toThrow(new RepoMirrorError("invalid_repo"));
    await expect(sync({ fullName: "a/b c" })).rejects.toThrow(new RepoMirrorError("invalid_repo"));
    await expect(sync({ token: "bad token\n" })).rejects.toThrow(new RepoMirrorError("invalid_token"));
    await expect(sync({ repoPath: path.join(tmp, "outside") })).rejects.toThrow(new RepoMirrorError("unsafe_path"));
    await expect(sync({ repoPath: repoRoot })).rejects.toThrow(new RepoMirrorError("unsafe_path"));
    const err = await sync({ testRemoteUrl: pathToFileURL(path.join(tmp, "missing")).href }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RepoMirrorError);
    expect((err as Error).message).toBe("repo mirror fetch_failed");
  });

  it("refuses non-https remotes unless a test file URL is given", async () => {
    // Real calls always build https://github.com/<full_name>.git; file:// is only enabled for testRemoteUrl.
    await sync();
    const flat = calls.flat();
    expect(flat).toContain("protocol.file.allow=always");
    calls = [];
    const err = await sync({ testRemoteUrl: "ext::sh -c touch% /tmp/pwned" }).catch((e: unknown) => e);
    expect((err as Error).message).toBe("repo mirror fetch_failed");
    expect(calls.flat()).not.toContain("protocol.file.allow=always");
  });

  it("RUN-CANCEL-1: passes the abort signal to the fetch only, and an aborted sync leaves no credentials and a usable mirror", async () => {
    const controller = new AbortController();
    let credFile = "";
    const aborted = await sync({
      signal: controller.signal,
      runGit: (argv, options) => {
        const isFetch = argv.includes("fetch");
        expect(options.signal).toBe(isFetch ? controller.signal : undefined);
        if (isFetch) {
          credFile = /--file='([^']+)'/.exec(argv.find((a) => a.startsWith("credential.helper=store"))!)![1]!;
          expect(fs.existsSync(credFile)).toBe(true);
          controller.abort();
        }
        return safeGit(argv, options);
      },
    }).catch((e: unknown) => e);
    expect((aborted as Error).message).toBe("repo mirror fetch_failed");
    expect(credFile).not.toBe("");
    expect(fs.existsSync(credFile)).toBe(false);

    await sync();
    expect(git(mirror, "rev-parse", "refs/remotes/origin/main")).toBe(git(source, "rev-parse", "HEAD"));
  });

  describe("pushRunBranch (D6-3)", () => {
    const BRANCH = "ai/t1-change-000000000001";
    const push = (over: Partial<Parameters<typeof pushRunBranch>[0]> = {}) =>
      pushRunBranch({
        repoRoot,
        repoPath: mirror,
        fullName: "example-org/example-repo",
        token: TOKEN,
        testRemoteUrl: pathToFileURL(source).href,
        runGit,
        branch: BRANCH,
        ...over,
      });

    const commitInMirror = async (): Promise<string> => {
      await sync();
      const base = git(mirror, "rev-parse", "refs/remotes/origin/main");
      const tree = git(mirror, "rev-parse", `${base}^{tree}`);
      const sha = execFileSync(
        "git",
        ["-c", "user.name=Bot", "-c", "user.email=bot@example.com", "commit-tree", tree, "-p", base, "-m", "agent change"],
        { cwd: mirror, encoding: "utf8" },
      ).trim();
      git(mirror, "branch", BRANCH, sha);
      return sha;
    };

    it("pushes exactly the run branch, without force and without the token in argv", async () => {
      const sha = await commitInMirror();
      calls = [];
      await push();
      expect(git(source, "rev-parse", `refs/heads/${BRANCH}`)).toBe(sha);
      const pushCall = calls.find((c) => c.includes("push"))!;
      expect(pushCall).toContain(`refs/heads/${BRANCH}:refs/heads/${BRANCH}`);
      expect(pushCall.some((a) => a.startsWith("+") || a === "--force" || a === "-f" || a.startsWith("--force"))).toBe(false);
      expect(pushCall).toContain("--no-verify");
      expect(calls.flat().some((a) => a.includes(TOKEN))).toBe(false);
    });

    it("refuses non-ai branches and fails (without overwriting) when the remote branch diverged", async () => {
      await expect(push({ branch: "main" })).rejects.toThrow(new RepoMirrorError("invalid_branch"));
      await expect(push({ branch: "feature/x" })).rejects.toThrow(new RepoMirrorError("invalid_branch"));
      await expect(push({ repoPath: path.join(repoRoot, "acme", "missing") })).rejects.toThrow(new RepoMirrorError("unsafe_path"));

      await commitInMirror();
      // Someone else already pushed a different commit under the same name.
      commit("c.txt", "3\n");
      git(source, "branch", BRANCH, "HEAD");
      const remoteBefore = git(source, "rev-parse", `refs/heads/${BRANCH}`);
      await expect(push()).rejects.toThrow(new RepoMirrorError("push_failed"));
      expect(git(source, "rev-parse", `refs/heads/${BRANCH}`)).toBe(remoteBefore);
    });
  });
});
