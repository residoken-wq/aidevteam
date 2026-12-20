import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Unit suites (git, task-workspace, worktree-manager) spawn real `git` subprocesses in beforeEach
    // hooks and test bodies. Under repo-wide parallel `pnpm test` on Windows, process creation and
    // NTFS contention can exceed Vitest's 5s testTimeout / 10s hookTimeout defaults; 30s gives ~25x
    // headroom over normal (~1.2s) runs while still catching genuine hangs.
    hookTimeout: 30_000,
    testTimeout: 30_000,
  },
});
