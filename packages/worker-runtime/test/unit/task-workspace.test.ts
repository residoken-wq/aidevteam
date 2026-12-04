import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { safeGit } from "../../src/git";
import {
  finishTaskWorkspace,
  prepareTaskWorkspace,
  TaskWorkspaceVerificationError,
} from "../../src/task-workspace";
import { WorktreeManager } from "../../src/worktree-manager";

describe("task-workspace (AC-5)", () => {
  let tmpBase: string;
  let testRepo: string;
  let worktreeRoot: string;
  let baseSha: string;

  beforeEach(async () => {
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "wt-task-ws-test-"));
    testRepo = path.join(tmpBase, "repo");
    worktreeRoot = path.join(tmpBase, "worktrees");
    fs.mkdirSync(testRepo);
    fs.mkdirSync(worktreeRoot);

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
    baseSha = (await safeGit(["rev-parse", "HEAD"], { cwd: testRepo })).stdout.trim();
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  });

  it("creates worktree with derived task branch from baseSha and returns new headSha on finish", async () => {
    const runId = "11111111-2222-4333-8444-555555555555";
    const prepared = await prepareTaskWorkspace({
      repoPath: testRepo,
      worktreeRoot,
      runId,
      taskNumber: 17,
      title: "Thêm worktree cho task",
      baseSha,
    });

    expect(prepared.branch).toBe("ai/t17-them-worktree-cho-task");
    expect(prepared.baseSha).toBe(baseSha);
    expect(prepared.path).toBe(path.join(worktreeRoot, runId));
    expect(fs.existsSync(prepared.path)).toBe(true);

    const headBefore = (await safeGit(["rev-parse", "HEAD"], { cwd: prepared.path })).stdout.trim();
    expect(headBefore).toBe(baseSha);

    // Make one commit in the prepared worktree
    fs.writeFileSync(path.join(prepared.path, "work.txt"), "hello\n", "utf8");
    await safeGit(["add", "work.txt"], { cwd: prepared.path });
    await safeGit(
      [
        "-c",
        "user.name=Test User 01",
        "-c",
        "user.email=test01@example.com",
        "commit",
        "-m",
        "Task work",
      ],
      { cwd: prepared.path },
    );
    const expectedHead = (await safeGit(["rev-parse", "HEAD"], { cwd: prepared.path })).stdout.trim();
    expect(expectedHead).not.toBe(baseSha);

    const finished = await finishTaskWorkspace({
      repoPath: testRepo,
      path: prepared.path,
      branch: prepared.branch,
      protectedRefs: prepared.protectedRefs,
    });
    expect(finished.headSha).toBe(expectedHead);
  });

  it("reports violation via verify and rejects finishTaskWorkspace if worktree switches branch", async () => {
    const runId = "22222222-2222-4333-8444-555555555555";
    const manager = new WorktreeManager();
    try {
      const prepared = await prepareTaskWorkspace({
        repoPath: testRepo,
        worktreeRoot,
        runId,
        taskNumber: 23,
        title: "Branch tamper test",
        baseSha,
        manager,
      });

      await safeGit(["checkout", "-b", "ai/other-branch"], { cwd: prepared.path });

      const verifyRes = await manager.verify({
        repoPath: testRepo,
        path: prepared.path,
        branch: prepared.branch,
        protectedRefs: prepared.protectedRefs,
      });
      expect(verifyRes.ok).toBe(false);
      expect(verifyRes.violations).toContain("branch_changed");

      await expect(
        finishTaskWorkspace({
          repoPath: testRepo,
          path: prepared.path,
          branch: prepared.branch,
          protectedRefs: prepared.protectedRefs,
          manager,
        }),
      ).rejects.toThrow(TaskWorkspaceVerificationError);
    } finally {
      manager.dispose();
    }
  });

  it("throws when branch name fails validation or taskNumber is invalid", async () => {
    const runId = "33333333-2222-4333-8444-555555555555";

    await expect(
      prepareTaskWorkspace({
        repoPath: testRepo,
        worktreeRoot,
        runId,
        taskNumber: 1,
        title: "Bad override",
        baseSha,
        branch: "main",
      }),
    ).rejects.toThrow(/Forbidden branch/);

    await expect(
      prepareTaskWorkspace({
        repoPath: testRepo,
        worktreeRoot,
        runId,
        taskNumber: 1,
        title: "Bad prefix",
        baseSha,
        branch: "feature/t1-bad",
      }),
    ).rejects.toThrow(/must match regex/);

    await expect(
      prepareTaskWorkspace({
        repoPath: testRepo,
        worktreeRoot,
        runId,
        taskNumber: 0,
        title: "Invalid number",
        baseSha,
      }),
    ).rejects.toThrow(/taskNumber/);
  });
});
