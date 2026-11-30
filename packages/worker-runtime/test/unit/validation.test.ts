import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeLeasePath } from "../../src/leases";
import {
  FORBIDDEN_BRANCH_NAMES,
  FORBIDDEN_BRANCH_PATTERNS,
  isForbiddenBranch,
  validateBaseSha,
  validateBranch,
  validatePathInsideRoot,
  validateRunId,
  validateWorktreeRoot,
} from "../../src/validation";

describe("validation (AC-1)", () => {
  describe("exported constants", () => {
    it("exports FORBIDDEN_BRANCH_NAMES list", () => {
      expect(FORBIDDEN_BRANCH_NAMES).toContain("main");
      expect(FORBIDDEN_BRANCH_NAMES).toContain("master");
      expect(FORBIDDEN_BRANCH_NAMES).toContain("develop");
      expect(FORBIDDEN_BRANCH_NAMES).toContain("production");
      expect(FORBIDDEN_BRANCH_NAMES).toContain("release");
      expect(FORBIDDEN_BRANCH_NAMES).toContain("integration");
    });

    it("exports FORBIDDEN_BRANCH_PATTERNS list", () => {
      expect(FORBIDDEN_BRANCH_PATTERNS).toContain("release/*");
      expect(FORBIDDEN_BRANCH_PATTERNS).toContain("hotfix/*");
    });

    it("isForbiddenBranch detects forbidden branches and patterns", () => {
      expect(isForbiddenBranch("main")).toBe(true);
      expect(isForbiddenBranch("master")).toBe(true);
      expect(isForbiddenBranch("develop")).toBe(true);
      expect(isForbiddenBranch("production")).toBe(true);
      expect(isForbiddenBranch("release")).toBe(true);
      expect(isForbiddenBranch("integration")).toBe(true);
      expect(isForbiddenBranch("release/1.0.0")).toBe(true);
      expect(isForbiddenBranch("hotfix/patch-1")).toBe(true);

      expect(isForbiddenBranch("ai/P4-05-worktree-manager")).toBe(false);
      expect(isForbiddenBranch("feature-xyz")).toBe(false);
    });
  });

  describe("validateBranch", () => {
    it("accepts valid ai/* branches", () => {
      expect(() => validateBranch("ai/P4-05-worktree-manager")).not.toThrow();
      expect(() => validateBranch("ai/task-123_abc.DEF")).not.toThrow();
      expect(() => validateBranch("ai/a")).not.toThrow();
      expect(() => validateBranch(`ai/${"a".repeat(100)}`)).not.toThrow();
    });

    it("rejects branches without ai/ prefix", () => {
      expect(() => validateBranch("feature-branch")).toThrow(/must match regex/);
      expect(() => validateBranch("master")).toThrow(/Forbidden branch/);
      expect(() => validateBranch("main")).toThrow(/Forbidden branch/);
    });

    it("rejects forbidden branch names and patterns", () => {
      for (const name of FORBIDDEN_BRANCH_NAMES) {
        expect(() => validateBranch(name)).toThrow(/Forbidden branch/);
      }
      expect(() => validateBranch("release/v1.0")).toThrow(/Forbidden branch/);
      expect(() => validateBranch("hotfix/SEV1")).toThrow(/Forbidden branch/);
    });

    it("rejects branches containing '..'", () => {
      expect(() => validateBranch("ai/feature..test")).toThrow(/must not contain "\.\."/);
      expect(() => validateBranch("ai/../evil")).toThrow(/must not contain "\.\."/);
    });

    it("rejects branches ending with '.lock' or '/'", () => {
      expect(() => validateBranch("ai/feature.lock")).toThrow(/must not end with "\.lock" or "\/"/);
      expect(() => validateBranch("ai/feature/")).toThrow(/must not end with "\.lock" or "\/"/);
    });

    it("rejects branches longer than 100 characters after ai/", () => {
      expect(() => validateBranch(`ai/${"a".repeat(101)}`)).toThrow(/must match regex/);
    });

    it("rejects non-string or empty inputs", () => {
      expect(() => validateBranch("")).toThrow(/must be a non-empty string/);
      expect(() => validateBranch("   ")).toThrow(/must be a non-empty string/);
    });
  });

  describe("validateBaseSha", () => {
    it("accepts valid 40-character hex SHA", () => {
      expect(() => validateBaseSha("0123456789abcdef0123456789abcdef01234567")).not.toThrow();
      expect(() => validateBaseSha("ABCDEF0123456789ABCDEF0123456789ABCDEF01")).not.toThrow();
    });

    it("rejects invalid SHAs", () => {
      expect(() => validateBaseSha("")).toThrow(/full 40-character/);
      expect(() => validateBaseSha("12345")).toThrow(/full 40-character/);
      expect(() => validateBaseSha("g".repeat(40))).toThrow(/full 40-character/);
      expect(() => validateBaseSha("a".repeat(39))).toThrow(/full 40-character/);
      expect(() => validateBaseSha("a".repeat(41))).toThrow(/full 40-character/);
    });
  });

  describe("validateRunId", () => {
    it("accepts valid UUIDs", () => {
      expect(() => validateRunId("c3b9b4a4-1234-4a2a-8b1b-123456789abc")).not.toThrow();
    });

    it("rejects invalid UUIDs", () => {
      expect(() => validateRunId("not-a-uuid")).toThrow(/valid UUID/);
      expect(() => validateRunId("")).toThrow(/valid UUID/);
      expect(() => validateRunId("c3b9b4a4-1234-6a2a-8b1b-123456789abc")).toThrow(/valid UUID/);
    });
  });

  describe("validateWorktreeRoot", () => {
    it("accepts worktreeRoot outside repoPath", () => {
      const repoPath = path.join(os.tmpdir(), "my-test-repo");
      const worktreeRoot = path.join(os.tmpdir(), "my-test-worktrees");
      expect(() => validateWorktreeRoot(worktreeRoot, repoPath)).not.toThrow();
    });

    it("rejects worktreeRoot inside repoPath", () => {
      const repoPath = path.join(os.tmpdir(), "my-test-repo");
      const worktreeRoot = path.join(repoPath, "sub-worktree");
      expect(() => validateWorktreeRoot(worktreeRoot, repoPath)).toThrow(/cannot be inside repository path/);
    });

    it("rejects worktreeRoot identical to repoPath", () => {
      const repoPath = path.join(os.tmpdir(), "my-test-repo");
      expect(() => validateWorktreeRoot(repoPath, repoPath)).toThrow(/cannot be inside repository path/);
    });
  });

  describe("validatePathInsideRoot", () => {
    it("accepts target path strictly inside root", () => {
      const root = path.join(os.tmpdir(), "wt-root");
      const target = path.join(root, "run-123");
      expect(() => validatePathInsideRoot(root, target)).not.toThrow();
    });

    it("rejects target path escaping root with ..", () => {
      const root = path.join(os.tmpdir(), "wt-root");
      const target = path.join(root, "..", "escape");
      expect(() => validatePathInsideRoot(root, target)).toThrow(/Path escape violation/);
    });
  });
});

describe("normalizeLeasePath (QA)", () => {
  it("makes Windows paths case-insensitive and absolute", () => {
    expect(normalizeLeasePath("C:\\WT\\Run", "win32")).toBe(normalizeLeasePath("c:\\wt\\run", "win32"));
    expect(normalizeLeasePath("C:\\wt\\a\\..\\run", "win32")).toBe("c:\\wt\\run");
    expect(normalizeLeasePath("/srv/wt/Run", "linux")).toBe("/srv/wt/Run");
    expect(normalizeLeasePath("/srv/wt/a/../Run", "linux")).toBe("/srv/wt/Run");
  });
});
