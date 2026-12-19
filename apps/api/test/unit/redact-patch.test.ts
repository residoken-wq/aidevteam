import { describe, expect, it } from "vitest";
import { redactPatchAddedLines } from "../../src/runs/worker-run.service";

describe("redactPatchAddedLines (UXR-14)", () => {
  it("keeps normal diffs and +++ headers intact with redacted=false", () => {
    const patch = [
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1 +1 @@",
      "-const x = 1;",
      "+const x = 2;",
      "",
    ].join("\n");
    const res = redactPatchAddedLines(patch);
    expect(res.redacted).toBe(false);
    expect(res.patch).toBe(patch);
  });

  it("redacts secret-like added lines while leaving +++ headers and context intact", () => {
    const token = ["sk", "ant", "testvalue", "1234567890abcdef1234"].join("-");
    const patch = [
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1 +1,2 @@",
      " const ok = true;",
      `+const secret = "${token}";`,
      "+const safe = 42;",
      "",
    ].join("\n");
    const res = redactPatchAddedLines(patch);
    expect(res.redacted).toBe(true);
    expect(res.patch).not.toContain(token);
    expect(res.patch).toContain("+++ b/src/a.ts");
    expect(res.patch).toContain("+[REDACTED]");
    expect(res.patch).toContain("+const safe = 42;");
  });
});
