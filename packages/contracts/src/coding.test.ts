import { describe, expect, it } from "vitest";
import {
  CodingPatchInputSchema,
  CodingPatchProposalSchema,
  verifyCodingPatch,
} from "./coding";

describe("Coding contracts and patch verification (P4-10, AC-2, AC-3)", () => {
  const validInput = {
    taskTitle: "Implement feature X",
    taskDescription: "Detailed task description for feature X",
    files: [
      {
        path: "src/utils.ts",
        content: "export function add(a: number, b: number) { return a + b; }",
      },
      {
        path: "src/index.ts",
        content: "import { add } from './utils';",
      },
    ],
  };

  const validProposal = {
    summary: "Fix add function to handle negative numbers",
    patch: [
      "--- a/src/utils.ts",
      "+++ b/src/utils.ts",
      "@@ -1,1 +1,1 @@",
      "-export function add(a: number, b: number) { return a + b; }",
      "+export function add(a: number, b: number) { return Number(a) + Number(b); }",
    ].join("\n"),
    touchedPaths: ["src/utils.ts"],
    notes: ["Coerced parameters to numbers"],
  };

  describe("AC-2: CodingPatchInputSchema", () => {
    it("accepts valid input sample", () => {
      const parsed = CodingPatchInputSchema.parse(validInput);
      expect(parsed).toEqual(validInput);
    });

    it("rejects extra fields on root and file objects (strict)", () => {
      expect(CodingPatchInputSchema.safeParse({ ...validInput, extraField: "bad" }).success).toBe(false);
      expect(
        CodingPatchInputSchema.safeParse({
          ...validInput,
          files: [{ path: "src/utils.ts", content: "code", extraFileField: 123 }],
        }).success,
      ).toBe(false);
    });

    it("rejects forbidden paths: ../x, /etc/passwd, .git/config, .env.local, a\\0b", () => {
      const badPaths = [
        "../x",
        "/etc/passwd",
        ".git/config",
        ".env.local",
        "a\0b",
        "\\windows\\system32",
        "C:/autoexec.bat",
        ".github/workflows/ci.yml",
        "node_modules/package/index.js",
        "foo/.git/HEAD",
        "bar/.env",
        "sub/.env.production",
      ];

      for (const badPath of badPaths) {
        const res = CodingPatchInputSchema.safeParse({
          ...validInput,
          files: [{ path: badPath, content: "something" }],
        });
        expect(res.success, `Expected path "${badPath}" to be rejected`).toBe(false);
      }
    });

    it("rejects empty files array and more than 20 files", () => {
      expect(CodingPatchInputSchema.safeParse({ ...validInput, files: [] }).success).toBe(false);

      const twentyOneFiles = Array.from({ length: 21 }, (_, i) => ({
        path: `src/file_${i}.ts`,
        content: "const x = 1;",
      }));
      expect(CodingPatchInputSchema.safeParse({ ...validInput, files: twentyOneFiles }).success).toBe(false);

      const twentyFiles = Array.from({ length: 20 }, (_, i) => ({
        path: `src/file_${i}.ts`,
        content: "const x = 1;",
      }));
      expect(CodingPatchInputSchema.safeParse({ ...validInput, files: twentyFiles }).success).toBe(true);
    });

    it("enforces length limits on taskTitle and taskDescription", () => {
      expect(CodingPatchInputSchema.safeParse({ ...validInput, taskTitle: "a".repeat(201) }).success).toBe(false);
      expect(CodingPatchInputSchema.safeParse({ ...validInput, taskTitle: "a".repeat(200) }).success).toBe(true);

      expect(CodingPatchInputSchema.safeParse({ ...validInput, taskDescription: "a".repeat(20_001) }).success).toBe(false);
      expect(CodingPatchInputSchema.safeParse({ ...validInput, taskDescription: "a".repeat(20_000) }).success).toBe(true);
    });

    it("enforces individual file content (<= 200,000) and total content (<= 400,000)", () => {
      // Single file exceeding 200,000
      expect(
        CodingPatchInputSchema.safeParse({
          ...validInput,
          files: [{ path: "src/big.ts", content: "a".repeat(200_001) }],
        }).success,
      ).toBe(false);

      // Single file with 200,000 is allowed
      expect(
        CodingPatchInputSchema.safeParse({
          ...validInput,
          files: [{ path: "src/big.ts", content: "a".repeat(200_000) }],
        }).success,
      ).toBe(true);

      // 3 files with 150,000 each = 450,000 total > 400,000 limit
      expect(
        CodingPatchInputSchema.safeParse({
          ...validInput,
          files: [
            { path: "src/f1.ts", content: "a".repeat(150_000) },
            { path: "src/f2.ts", content: "a".repeat(150_000) },
            { path: "src/f3.ts", content: "a".repeat(150_000) },
          ],
        }).success,
      ).toBe(false);

      // 2 files with 200,000 each = 400,000 total <= 400,000 limit
      expect(
        CodingPatchInputSchema.safeParse({
          ...validInput,
          files: [
            { path: "src/f1.ts", content: "a".repeat(200_000) },
            { path: "src/f2.ts", content: "a".repeat(200_000) },
          ],
        }).success,
      ).toBe(true);
    });
  });

  describe("AC-2: CodingPatchProposalSchema", () => {
    it("accepts valid proposal sample", () => {
      const parsed = CodingPatchProposalSchema.parse(validProposal);
      expect(parsed).toEqual(validProposal);
    });

    it("rejects extra fields on proposal (strict)", () => {
      expect(CodingPatchProposalSchema.safeParse({ ...validProposal, extraField: "bad" }).success).toBe(false);
    });

    it("enforces length limits on summary and patch", () => {
      expect(CodingPatchProposalSchema.safeParse({ ...validProposal, summary: "a".repeat(2001) }).success).toBe(false);
      expect(CodingPatchProposalSchema.safeParse({ ...validProposal, summary: "a".repeat(2000) }).success).toBe(true);

      expect(CodingPatchProposalSchema.safeParse({ ...validProposal, patch: "a".repeat(400_001) }).success).toBe(false);
      expect(CodingPatchProposalSchema.safeParse({ ...validProposal, patch: "a".repeat(400_000) }).success).toBe(true);
    });

    it("enforces count and item limits on touchedPaths and notes", () => {
      const twentyOnePaths = Array.from({ length: 21 }, (_, i) => `src/file_${i}.ts`);
      expect(CodingPatchProposalSchema.safeParse({ ...validProposal, touchedPaths: twentyOnePaths }).success).toBe(false);

      const twentyOneNotes = Array.from({ length: 21 }, (_, i) => `Note ${i}`);
      expect(CodingPatchProposalSchema.safeParse({ ...validProposal, notes: twentyOneNotes }).success).toBe(false);

      expect(
        CodingPatchProposalSchema.safeParse({
          ...validProposal,
          notes: ["a".repeat(501)],
        }).success,
      ).toBe(false);

      expect(
        CodingPatchProposalSchema.safeParse({
          ...validProposal,
          notes: ["a".repeat(500)],
        }).success,
      ).toBe(true);
    });
  });

  describe("AC-3: verifyCodingPatch pure function", () => {
    const allowed = ["src/utils.ts", "src/index.ts"];

    it("accepts valid patch modifying a single file present in input", () => {
      const patch = [
        "--- a/src/utils.ts",
        "+++ b/src/utils.ts",
        "@@ -1,1 +1,1 @@",
        "-old",
        "+new",
      ].join("\n");

      const res = verifyCodingPatch(patch, ["src/utils.ts"], allowed);
      expect(res.valid).toBe(true);
      expect(res.paths).toEqual(["src/utils.ts"]);
    });

    it("accepts valid patch modifying multiple files present in input", () => {
      const patch = [
        "--- a/src/utils.ts",
        "+++ b/src/utils.ts",
        "@@ -1,1 +1,1 @@",
        "-old1",
        "+new1",
        "--- a/src/index.ts",
        "+++ b/src/index.ts",
        "@@ -1,1 +1,1 @@",
        "-old2",
        "+new2",
      ].join("\n");

      const res = verifyCodingPatch(patch, ["src/utils.ts", "src/index.ts"], allowed);
      expect(res.valid).toBe(true);
      expect(res.paths).toEqual(["src/utils.ts", "src/index.ts"]);
    });

    it("rejects patch modifying a file NOT in input (path_not_in_input)", () => {
      const patch = [
        "--- a/src/secret.ts",
        "+++ b/src/secret.ts",
        "@@ -1,1 +1,1 @@",
        "-old",
        "+new",
      ].join("\n");

      const res = verifyCodingPatch(patch, ["src/secret.ts"], allowed);
      expect(res.valid).toBe(false);
      expect(res.error).toBe("path_not_in_input");
    });

    it("rejects new file creation (--- /dev/null)", () => {
      const patch = [
        "--- /dev/null",
        "+++ b/src/utils.ts",
        "@@ -0,0 +1,1 @@",
        "+new file content",
      ].join("\n");

      const res = verifyCodingPatch(patch, ["src/utils.ts"], allowed);
      expect(res.valid).toBe(false);
      expect(res.error).toBe("file_creation");
    });

    it("rejects file deletion (+++ /dev/null)", () => {
      const patch = [
        "--- a/src/utils.ts",
        "+++ /dev/null",
        "@@ -1,1 +0,0 @@",
        "-deleted content",
      ].join("\n");

      const res = verifyCodingPatch(patch, ["src/utils.ts"], allowed);
      expect(res.valid).toBe(false);
      expect(res.error).toBe("file_deletion");
    });

    it("rejects file renaming (rename headers or differing old/new paths)", () => {
      const patchWithRenameHeaders = [
        "rename from src/utils.ts",
        "rename to src/index.ts",
        "--- a/src/utils.ts",
        "+++ b/src/index.ts",
      ].join("\n");
      const res1 = verifyCodingPatch(patchWithRenameHeaders, ["src/index.ts"], allowed);
      expect(res1.valid).toBe(false);
      expect(res1.error).toBe("file_rename");

      const patchDifferingPaths = [
        "--- a/src/utils.ts",
        "+++ b/src/index.ts",
        "@@ -1,1 +1,1 @@",
        "-a",
        "+b",
      ].join("\n");
      const res2 = verifyCodingPatch(patchDifferingPaths, ["src/index.ts"], allowed);
      expect(res2.valid).toBe(false);
      expect(res2.error).toBe("file_rename");
    });

    it("rejects binary patches (Binary files or GIT binary patch or null byte)", () => {
      const binaryPatch1 = "Binary files a/src/utils.ts and b/src/utils.ts differ\n";
      const res1 = verifyCodingPatch(binaryPatch1, ["src/utils.ts"], allowed);
      expect(res1.valid).toBe(false);
      expect(res1.error).toBe("binary_patch");

      const binaryPatch2 = "GIT binary patch\nliteral 1234\n";
      const res2 = verifyCodingPatch(binaryPatch2, ["src/utils.ts"], allowed);
      expect(res2.valid).toBe(false);
      expect(res2.error).toBe("binary_patch");

      const binaryPatch3 = "--- a/src/utils.ts\n+++ b/src/utils.ts\n\0bad";
      const res3 = verifyCodingPatch(binaryPatch3, ["src/utils.ts"], allowed);
      expect(res3.valid).toBe(false);
      expect(res3.error).toBe("binary_patch");
    });

    it("rejects mode changes and symlinks (new mode, old mode, 120000)", () => {
      const modePatch = [
        "old mode 100644",
        "new mode 100755",
        "--- a/src/utils.ts",
        "+++ b/src/utils.ts",
      ].join("\n");
      const res1 = verifyCodingPatch(modePatch, ["src/utils.ts"], allowed);
      expect(res1.valid).toBe(false);
      expect(res1.error).toBe("mode_change");

      const symlinkPatch = [
        "new file mode 120000",
        "--- a/src/utils.ts",
        "+++ b/src/utils.ts",
      ].join("\n");
      const res2 = verifyCodingPatch(symlinkPatch, ["src/utils.ts"], allowed);
      expect(res2.valid).toBe(false);
      expect(res2.error).toBe("mode_change");
    });

    it("rejects path traversal (..)", () => {
      const traversalPatch = [
        "--- a/src/../src/utils.ts",
        "+++ b/src/../src/utils.ts",
        "@@ -1,1 +1,1 @@",
        "-a",
        "+b",
      ].join("\n");
      const res = verifyCodingPatch(traversalPatch, ["src/utils.ts"], allowed);
      expect(res.valid).toBe(false);
      expect(res.error).toBe("path_traversal");
    });

    it("rejects patches touching protected paths: .github/, .env, deploy/, migrations/", () => {
      const protectedCases = [
        ".github/workflows/ci.yml",
        ".env",
        ".env.production",
        "deploy/helm/values.yaml",
        "packages/db/migrations/0024_test.up.sql",
        "migrations/0001.sql",
      ];

      for (const p of protectedCases) {
        const patch = [
          `--- a/${p}`,
          `+++ b/${p}`,
          "@@ -1,1 +1,1 @@",
          "-a",
          "+b",
        ].join("\n");
        const res = verifyCodingPatch(patch, [p], [...allowed, p]);
        expect(res.valid, `Expected protected path ${p} to be rejected`).toBe(false);
        expect(res.error).toBe("protected_path");
      }
    });

    it("rejects when touchedPaths does not match patch paths", () => {
      const patch = [
        "--- a/src/utils.ts",
        "+++ b/src/utils.ts",
        "@@ -1,1 +1,1 @@",
        "-old",
        "+new",
      ].join("\n");

      // touchedPaths has extra path
      const res1 = verifyCodingPatch(patch, ["src/utils.ts", "src/index.ts"], allowed);
      expect(res1.valid).toBe(false);
      expect(res1.error).toBe("touched_paths_mismatch");

      // touchedPaths is empty
      const res2 = verifyCodingPatch(patch, [], allowed);
      expect(res2.valid).toBe(false);
      expect(res2.error).toBe("touched_paths_mismatch");

      // touchedPaths has wrong path
      const res3 = verifyCodingPatch(patch, ["src/index.ts"], allowed);
      expect(res3.valid).toBe(false);
      expect(res3.error).toBe("touched_paths_mismatch");
    });
  });

  describe("QA: false positives and case variants", () => {
    it("accepts a patch whose content merely contains the number 120000", () => {
      const patch = [
        "--- a/src/utils.ts",
        "+++ b/src/utils.ts",
        "@@ -1,1 +1,1 @@",
        "-export const TIMEOUT_MS = 60000;",
        "+export const TIMEOUT_MS = 120000;",
      ].join("\n");
      const res = verifyCodingPatch(patch, ["src/utils.ts"], ["src/utils.ts"]);
      expect(res.valid).toBe(true);
    });

    it("rejects a symlink index header (mode 120000)", () => {
      const patch = [
        "diff --git a/src/utils.ts b/src/utils.ts",
        "index 1111111..2222222 120000",
        "--- a/src/utils.ts",
        "+++ b/src/utils.ts",
        "@@ -1 +1 @@",
        "-a",
        "+b",
      ].join("\n");
      const res = verifyCodingPatch(patch, ["src/utils.ts"], ["src/utils.ts"]);
      expect(res.valid).toBe(false);
      expect(res.error).toBe("mode_change");
    });

    it.each([".GitHub/workflows/ci.yml", ".ENV", "app/.Env.local", "Deploy/deploy.sh", "packages/db/Migrations/0001.sql"])(
      "treats protected paths case-insensitively: %s",
      (p) => {
        const patch = [`--- a/${p}`, `+++ b/${p}`, "@@ -1 +1 @@", "-a", "+b"].join("\n");
        const res = verifyCodingPatch(patch, [p], [p]);
        expect(res.valid).toBe(false);
        expect(res.error).toBe("protected_path");
      },
    );

    it.each([".GIT/config", "NODE_MODULES/x/index.js", ".Env"])("input schema rejects %s case-insensitively", (p) => {
      const res = CodingPatchInputSchema.safeParse({
        taskTitle: "t",
        taskDescription: "d",
        files: [{ path: p, content: "x" }],
      });
      expect(res.success).toBe(false);
    });

    it("FIX-02: rejects null bytes in CodingPatchInputSchema and CodingPatchProposalSchema while accepting Vietnamese text", () => {
      expect(CodingPatchInputSchema.safeParse({ ...validInput, taskTitle: "Tiêu đề\u0000" }).success).toBe(false);
      expect(CodingPatchInputSchema.safeParse({ ...validInput, taskDescription: "Mô tả\u0000" }).success).toBe(false);
      expect(
        CodingPatchInputSchema.safeParse({
          ...validInput,
          taskTitle: "Sửa lỗi xác thực tiếng Việt",
          taskDescription: "Bổ sung kiểm tra đầu vào cho biểu mẫu tiếng Việt",
        }).success,
      ).toBe(true);

      const baseProposal = {
        summary: "Tóm tắt bản vá tiếng Việt",
        patch: "--- a/src/utils.ts\n+++ b/src/utils.ts\n@@ -1 +1 @@\n-a\n+b",
        touchedPaths: ["src/utils.ts"],
        notes: ["Đã kiểm tra trường hợp biên tiếng Việt"],
      };
      expect(CodingPatchProposalSchema.safeParse(baseProposal).success).toBe(true);
      expect(CodingPatchProposalSchema.safeParse({ ...baseProposal, summary: "Tóm tắt\u0000" }).success).toBe(false);
      expect(CodingPatchProposalSchema.safeParse({ ...baseProposal, patch: "diff\u0000" }).success).toBe(false);
      expect(CodingPatchProposalSchema.safeParse({ ...baseProposal, touchedPaths: ["src/\u0000a.ts"] }).success).toBe(false);
      expect(CodingPatchProposalSchema.safeParse({ ...baseProposal, notes: ["Ghi chú\u0000"] }).success).toBe(false);
    });
  });
});
