import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { safeGit } from "../../src/git";
import { WorktreeManager } from "../../src/worktree-manager";

describe("WorktreeManager (AC-1, AC-2, AC-5)", () => {
  let tmpBase: string;
  let testRepo: string;
  let worktreeRoot: string;
  let manager: WorktreeManager;
  let baseSha: string;

  beforeEach(async () => {
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "wt-mgr-test-"));
    testRepo = path.join(tmpBase, "repo");
    worktreeRoot = path.join(tmpBase, "worktrees");
    fs.mkdirSync(testRepo);
    fs.mkdirSync(worktreeRoot);

    manager = new WorktreeManager();

    // Initialize temporary repository with Test User 01
    await safeGit(["init", "-b", "main"], { cwd: testRepo });
    await safeGit(
      [
        "-c",
        "user.name=Test User 01",
        "-c",
        "user.email=test01@example.com",
        "commit",
        "--allow-empty",
        "-m",
        "Initial commit",
      ],
      { cwd: testRepo },
    );

    const revRes = await safeGit(["rev-parse", "HEAD"], { cwd: testRepo });
    baseSha = revRes.stdout.trim();
  });

  afterEach(() => {
    manager.dispose();
    try {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  });

  describe("create (AC-1)", () => {
    it("creates worktree with correct branch and path on temporary git repo", async () => {
      const runId = "11111111-2222-4333-8444-555555555555";
      const branch = "ai/P4-05-worktree-creation";

      const res = await manager.create({
        repoPath: testRepo,
        worktreeRoot,
        runId,
        branch,
        baseSha,
      });

      expect(res.path).toBe(path.join(worktreeRoot, runId));
      expect(fs.existsSync(res.path)).toBe(true);

      // Verify protected refs snapshot contains main
      expect(res.protectedRefs["refs/heads/main"]).toBe(baseSha);

      // Verify branch checked out inside worktree
      const branchRes = await safeGit(["symbolic-ref", "--short", "HEAD"], {
        cwd: res.path,
      });
      expect(branchRes.stdout.trim()).toBe(branch);
    });

    it("rejects invalid inputs before invoking git", async () => {
      const runId = "11111111-2222-4333-8444-555555555555";

      // Forbidden branch: main
      await expect(
        manager.create({
          repoPath: testRepo,
          worktreeRoot,
          runId,
          branch: "main",
          baseSha,
        }),
      ).rejects.toThrow(/Forbidden branch/);

      // Forbidden branch pattern: release/1.0
      await expect(
        manager.create({
          repoPath: testRepo,
          worktreeRoot,
          runId,
          branch: "release/1.0",
          baseSha,
        }),
      ).rejects.toThrow(/Forbidden branch/);

      // Malformed branch name: feature without ai/
      await expect(
        manager.create({
          repoPath: testRepo,
          worktreeRoot,
          runId,
          branch: "my-branch",
          baseSha,
        }),
      ).rejects.toThrow(/must match regex/);

      // Invalid baseSha
      await expect(
        manager.create({
          repoPath: testRepo,
          worktreeRoot,
          runId,
          branch: "ai/valid-branch",
          baseSha: "short-sha",
        }),
      ).rejects.toThrow(/full 40-character/);

      // Worktree root inside repo
      const insideRoot = path.join(testRepo, "nested-wt");
      await expect(
        manager.create({
          repoPath: testRepo,
          worktreeRoot: insideRoot,
          runId,
          branch: "ai/valid-branch",
          baseSha,
        }),
      ).rejects.toThrow(/cannot be inside repository path/);
    });

    it("rejects reusing an already existing branch with branch_exists", async () => {
      const runId1 = "11111111-1111-4111-8111-111111111111";
      const runId2 = "22222222-2222-4222-8222-222222222222";
      const branch = "ai/P4-05-duplicate-branch";

      await manager.create({
        repoPath: testRepo,
        worktreeRoot,
        runId: runId1,
        branch,
        baseSha,
      });

      const secondCreate = manager.create({
        repoPath: testRepo,
        worktreeRoot,
        runId: runId2,
        branch,
        baseSha,
      });

      await expect(secondCreate).rejects.toMatchObject({
        code: "branch_exists",
      });
    });
  });

  describe("verify (AC-2)", () => {
    it("returns ok: true when worktree is unmodified and untouched", async () => {
      const runId = "33333333-3333-4333-8333-333333333333";
      const branch = "ai/P4-05-verify-clean";

      const created = await manager.create({
        repoPath: testRepo,
        worktreeRoot,
        runId,
        branch,
        baseSha,
      });

      const verification = await manager.verify({
        repoPath: testRepo,
        path: created.path,
        branch,
        protectedRefs: created.protectedRefs,
      });

      expect(verification.ok).toBe(true);
      expect(verification.violations).toEqual([]);
    });

    it("detects branch_changed when agent checks out another branch", async () => {
      const runId = "44444444-4444-4444-8444-444444444444";
      const branch = "ai/P4-05-branch-change";

      const created = await manager.create({
        repoPath: testRepo,
        worktreeRoot,
        runId,
        branch,
        baseSha,
      });

      // Simulate agent checking out another branch
      await safeGit(["checkout", "-b", "ai/sneaky-branch"], {
        cwd: created.path,
      });

      const verification = await manager.verify({
        repoPath: testRepo,
        path: created.path,
        branch,
        protectedRefs: created.protectedRefs,
      });

      expect(verification.ok).toBe(false);
      expect(verification.violations).toContain("branch_changed");
    });

    it("detects detached_head when agent detaches HEAD", async () => {
      const runId = "55555555-5555-4555-8555-555555555555";
      const branch = "ai/P4-05-detached-head";

      const created = await manager.create({
        repoPath: testRepo,
        worktreeRoot,
        runId,
        branch,
        baseSha,
      });

      // Simulate agent detaching HEAD
      await safeGit(["checkout", "--detach", "HEAD"], {
        cwd: created.path,
      });

      const verification = await manager.verify({
        repoPath: testRepo,
        path: created.path,
        branch,
        protectedRefs: created.protectedRefs,
      });

      expect(verification.ok).toBe(false);
      expect(verification.violations).toContain("detached_head");
    });

    it("detects protected_ref_changed when agent commits to main", async () => {
      const runId = "66666666-6666-4666-8666-666666666666";
      const branch = "ai/P4-05-protected-ref-change";

      const created = await manager.create({
        repoPath: testRepo,
        worktreeRoot,
        runId,
        branch,
        baseSha,
      });

      // Simulate a change to protected branch main in the repository
      await safeGit(
        [
          "-c",
          "user.name=Test User 01",
          "-c",
          "user.email=test01@example.com",
          "commit",
          "--allow-empty",
          "-m",
          "Unauthorized commit to main",
        ],
        { cwd: testRepo },
      );

      const verification = await manager.verify({
        repoPath: testRepo,
        path: created.path,
        branch,
        protectedRefs: created.protectedRefs,
      });

      expect(verification.ok).toBe(false);
      expect(verification.violations).toContain("protected_ref_changed");
    });
  });

  describe("remove (AC-5)", () => {
    it("removes worktree directory and is idempotent", async () => {
      const runId = "77777777-7777-4777-8777-777777777777";
      const branch = "ai/P4-05-remove-test";

      const created = await manager.create({
        repoPath: testRepo,
        worktreeRoot,
        runId,
        branch,
        baseSha,
      });

      expect(fs.existsSync(created.path)).toBe(true);

      // Remove worktree
      await manager.remove({
        repoPath: testRepo,
        worktreeRoot,
        path: created.path,
      });
      expect(fs.existsSync(created.path)).toBe(false);

      // Second remove is idempotent and does not throw
      await expect(
        manager.remove({
          repoPath: testRepo,
          worktreeRoot,
          path: created.path,
        }),
      ).resolves.toBeUndefined();
    });

    it("rejects remove request if target path is outside worktreeRoot", async () => {
      const outsidePath = path.join(tmpBase, "outside-wt");
      fs.mkdirSync(outsidePath);

      await expect(
        manager.remove({
          repoPath: testRepo,
          worktreeRoot,
          path: outsidePath,
        }),
      ).rejects.toThrow(/Path escape violation/);
    });
  });
});

// QA (Claude): an agent working inside a worktree can write to the repository's shared git dir (hooks, config).
// The manager runs git on the coordinator afterwards; hooks and core.fsmonitor must never execute there.
describe("WorktreeManager ignores repository hooks and fsmonitor planted by an agent", () => {
  let tmpBase: string;
  let testRepo: string;
  let worktreeRoot: string;
  let manager: WorktreeManager;
  let baseSha: string;

  beforeEach(async () => {
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "wt-hook-test-"));
    testRepo = path.join(tmpBase, "repo");
    worktreeRoot = path.join(tmpBase, "worktrees");
    fs.mkdirSync(testRepo);
    fs.mkdirSync(worktreeRoot);
    manager = new WorktreeManager();
    await safeGit(["init", "-b", "main"], { cwd: testRepo });
    await safeGit(
      ["-c", "user.name=Test User 01", "-c", "user.email=test01@example.com", "commit", "--allow-empty", "-m", "Initial commit"],
      { cwd: testRepo },
    );
    baseSha = (await safeGit(["rev-parse", "HEAD"], { cwd: testRepo })).stdout.trim();
  });

  afterEach(() => {
    manager.dispose();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  });

  const plant = (marker: string) => {
    const m = marker.split(path.sep).join("/");
    const script = `#!/bin/sh\necho planted > "${m}"\n`;
    const hooksDir = path.join(testRepo, ".git", "hooks");
    fs.mkdirSync(hooksDir, { recursive: true });
    for (const hook of ["post-checkout", "reference-transaction", "post-index-change"]) {
      fs.writeFileSync(path.join(hooksDir, hook), script, { mode: 0o755 });
    }
    const fsmon = path.join(tmpBase, "fsmonitor.sh");
    fs.writeFileSync(fsmon, script, { mode: 0o755 });
    fs.appendFileSync(path.join(testRepo, ".git", "config"), `[core]\n\tfsmonitor = ${fsmon.split(path.sep).join("/")}\n`);
  };

  it("create, verify and remove do not run planted hooks", async () => {
    const marker = path.join(tmpBase, "hook-ran.txt");
    const first = await manager.create({
      repoPath: testRepo,
      worktreeRoot,
      runId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      branch: "ai/hooks-first",
      baseSha,
    });
    plant(marker);
    await manager.verify({ repoPath: testRepo, path: first.path, branch: "ai/hooks-first", protectedRefs: first.protectedRefs });
    await manager.remove({ repoPath: testRepo, worktreeRoot, path: first.path });
    await manager.create({
      repoPath: testRepo,
      worktreeRoot,
      runId: "aaaaaaaa-bbbb-4ccc-8ddd-ffffffffffff",
      branch: "ai/hooks-second",
      baseSha,
    });
    expect(fs.existsSync(marker)).toBe(false);
  });
});

describe("WorktreeManager.remove refuses a link that escapes the root (QA)", () => {
  it("does not delete a directory outside the root through a planted symlink/junction", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "wt-link-test-"));
    const root = path.join(base, "worktrees");
    const outside = path.join(base, "outside");
    fs.mkdirSync(root);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "keep.txt"), "keep");
    const link = path.join(root, "aaaaaaaa-bbbb-4ccc-8ddd-000000000001");
    fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
    const manager = new WorktreeManager();
    try {
      await expect(manager.remove({ repoPath: path.join(base, "repo-missing"), worktreeRoot: root, path: link })).rejects.toThrow(
        /escape/i,
      );
      expect(fs.existsSync(path.join(outside, "keep.txt"))).toBe(true);
    } finally {
      manager.dispose();
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
