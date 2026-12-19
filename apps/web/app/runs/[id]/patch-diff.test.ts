import { describe, expect, it } from "vitest";
import { buildPatchFileName, diffLineClass, isLongPatch, parseDiffLines } from "./patch-diff";

describe("patch-diff helpers (UXR-14)", () => {
  it("classifies diff headers, hunks, additions, deletions, and context lines", () => {
    const patch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,3 +1,3 @@",
      " const keep = 1;",
      "-const oldVal = 2;",
      "+const newVal = 3;",
    ].join("\n");

    const lines = parseDiffLines(patch);
    expect(lines.map((l) => l.kind)).toEqual(["header", "header", "header", "hunk", "context", "del", "add"]);
    expect(lines.map((l) => diffLineClass(l.kind))).toEqual([
      "diff-line diff-line-header",
      "diff-line diff-line-header",
      "diff-line diff-line-header",
      "diff-line diff-line-hunk",
      "diff-line",
      "diff-line diff-line-del",
      "diff-line diff-line-add",
    ]);
  });

  it("builds safe .patch file names", () => {
    expect(buildPatchFileName("a0000000-0000-4000-a000-000000000001", 1)).toBe(
      "run-a0000000-0000-4000-a000-000000000001-1.patch",
    );
    expect(buildPatchFileName("../evil/id", 2)).toBe("run-evilid-2.patch");
  });

  it("detects long patches", () => {
    expect(isLongPatch("short patch")).toBe(false);
    expect(isLongPatch(Array.from({ length: 45 }, (_, i) => `+line ${i}`).join("\n"))).toBe(true);
    expect(isLongPatch("x".repeat(3100))).toBe(true);
  });
});
