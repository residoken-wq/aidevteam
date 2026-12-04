import { describe, expect, it } from "vitest";
import { ISSUE_TITLE_MAX_LENGTH } from "./github-issue";
import {
  parseTaskRefFromBranch,
  parseTaskRefFromPrTitle,
  resolveTaskRefFromPullRequest,
  TASK_BRANCH_SLUG_MAX_LENGTH,
  taskBranchName,
  taskPullRequestTitle,
} from "./task-branch";

const MIGRATION_0019_BRANCH_RE = /^ai\/[A-Za-z0-9._-]{1,100}$/;
const FORBIDDEN_BRANCHES = new Set(["main", "master", "develop", "production", "release", "integration"]);

function satisfiesMigration0019Check(branch: string): boolean {
  return (
    MIGRATION_0019_BRANCH_RE.test(branch) &&
    !branch.includes("..") &&
    !/(\.lock|\/)$/.test(branch) &&
    !FORBIDDEN_BRANCHES.has(branch) &&
    !branch.startsWith("release/") &&
    !branch.startsWith("hotfix/")
  );
}

describe("AC-1 task-branch pure naming & parsing helpers", () => {
  it("taskBranchName strips Vietnamese diacritics, handles đ/Đ, special chars, and long titles while matching 0019 CHECK", () => {
    const vn = taskBranchName(42, "Thêm API gắn PR ↔ task (tiếng Việt) Đặng");
    expect(vn).toBe("ai/t42-them-api-gan-pr-task-tieng-viet-dang");
    expect(vn.slice("ai/t42-".length).length).toBeLessThanOrEqual(TASK_BRANCH_SLUG_MAX_LENGTH);
    expect(satisfiesMigration0019Check(vn)).toBe(true);

    const specialOnly = taskBranchName(7, "!!! ??? @@@ ### --- ...");
    expect(specialOnly).toBe("ai/t7");
    expect(satisfiesMigration0019Check(specialOnly)).toBe(true);

    const veryLong = taskBranchName(999999999, "a".repeat(200) + "-tail");
    expect(veryLong.slice("ai/t999999999-".length).length).toBeLessThanOrEqual(TASK_BRANCH_SLUG_MAX_LENGTH);
    expect(satisfiesMigration0019Check(veryLong)).toBe(true);

    const lockSuffix = taskBranchName(5, "fix branch.lock");
    expect(lockSuffix).toBe("ai/t5-fix-branch-lock");
    expect(satisfiesMigration0019Check(lockSuffix)).toBe(true);
  });

  it("round-trips parseTaskRefFromBranch(taskBranchName(n, title))", () => {
    for (const [n, title] of [
      [1, "First task"],
      [15, "Đọc và xử lý tiếng Việt có dấu 100%"],
      [42, ""],
      [99, "!!!@@@"],
      [123456789, "very-long-title-" + "x".repeat(100)],
    ] as const) {
      const branch = taskBranchName(n, title);
      expect(parseTaskRefFromBranch(branch)).toEqual({ taskNumber: n });
    }
  });

  it("parseTaskRefFromBranch rejects invalid branch patterns", () => {
    for (const bad of [
      "ai/t0-x",
      "ai/t01-x",
      "ai/t0",
      "feature/t1",
      "ai/t1/x",
      "ai/T1",
      "ai/t1234567890",
      "ai/t1234567890-abc",
      "ai/t-1",
      " ai/t1",
      "ai/t1 ",
      "ai/t1_extra",
      "main",
    ]) {
      expect(parseTaskRefFromBranch(bad), `expected null for ${bad}`).toBeNull();
    }

    expect(parseTaskRefFromBranch("ai/t1")).toEqual({ taskNumber: 1 });
    expect(parseTaskRefFromBranch("ai/t42-fix-bug")).toEqual({ taskNumber: 42 });
  });

  it("taskPullRequestTitle formats [<slug>#<n>] <title> and truncates at 256 chars", () => {
    expect(taskPullRequestTitle("core-app", 12, "  Fix\nPR\tlinkage  ")).toBe("[core-app#12] Fix PR linkage");

    const longTitle = taskPullRequestTitle("core-app", 12, "x".repeat(300));
    expect(longTitle.length).toBe(ISSUE_TITLE_MAX_LENGTH);
    expect(longTitle.endsWith("...")).toBe(true);
    expect(parseTaskRefFromPrTitle(longTitle)).toEqual({ projectSlug: "core-app", taskNumber: 12 });
  });

  it("parseTaskRefFromPrTitle requires leading bracket and valid slug/number", () => {
    expect(parseTaskRefFromPrTitle("[proj-a#12] Implement feature")).toEqual({
      projectSlug: "proj-a",
      taskNumber: 12,
    });
    expect(parseTaskRefFromPrTitle("[a#1]")).toEqual({
      projectSlug: "a",
      taskNumber: 1,
    });

    for (const bad of [
      "Fix [proj-a#12] in middle",
      " [proj-a#12] leading space",
      "[proj-a#0] zero",
      "[proj-a#01] leading zero",
      "[proj-a#1234567890] too many digits",
      "[Proj-A#12] uppercase slug",
      "[-proj#12] leading hyphen",
      "proj-a#12 without brackets",
    ]) {
      expect(parseTaskRefFromPrTitle(bad), `expected null for ${bad}`).toBeNull();
    }
  });

  it("resolveTaskRefFromPullRequest prioritizes branch, checks slug match, and rejects conflicts", () => {
    expect(
      resolveTaskRefFromPullRequest({
        headRef: "ai/t12-feature",
        title: "[proj-a#12] Implement feature",
        projectSlug: "proj-a",
      }),
    ).toEqual({ taskNumber: 12, matchedBy: "branch" });

    expect(
      resolveTaskRefFromPullRequest({
        headRef: "feat/custom",
        title: "[proj-a#12] Implement feature",
        projectSlug: "proj-a",
      }),
    ).toEqual({ taskNumber: 12, matchedBy: "title" });

    // Slug mismatch on title ignored when branch matches
    expect(
      resolveTaskRefFromPullRequest({
        headRef: "ai/t12-feature",
        title: "[other-proj#99] Something",
        projectSlug: "proj-a",
      }),
    ).toEqual({ taskNumber: 12, matchedBy: "branch" });

    // Slug mismatch with no branch ref -> null
    expect(
      resolveTaskRefFromPullRequest({
        headRef: "feat/custom",
        title: "[other-proj#12] Something",
        projectSlug: "proj-a",
      }),
    ).toBeNull();

    // Conflicting branch and title for same project -> null (ambiguous)
    expect(
      resolveTaskRefFromPullRequest({
        headRef: "ai/t12-feature",
        title: "[proj-a#13] Different task",
        projectSlug: "proj-a",
      }),
    ).toBeNull();
  });
});
