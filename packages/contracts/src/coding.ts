import { z } from "zod";
import { rejectNullBytes } from "./common";

export function isValidCodingPath(p: string): boolean {
  if (!p || typeof p !== "string") return false;
  if (p.includes("\0")) return false;
  if (p.includes("..")) return false;
  if (p.startsWith("/") || p.startsWith("\\")) return false;
  if (/^[a-zA-Z]:/.test(p)) return false;

  // Lower-cased: on case-insensitive checkouts (Windows, macOS) ".GIT" and ".git" are the same directory.
  const normalized = p.replace(/\\/g, "/").toLowerCase();
  const segments = normalized.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") return false;
    if (seg === ".git" || seg.startsWith(".git/")) return false;
    if (seg === ".github" || seg.startsWith(".github/")) return false;
    if (seg === "node_modules" || seg.startsWith("node_modules/")) return false;
    if (seg === ".env" || seg.startsWith(".env.")) return false;
    if (seg.startsWith(".env")) return false;
  }

  if (normalized.startsWith(".git/") || normalized === ".git") return false;
  if (normalized.startsWith(".github/") || normalized === ".github") return false;
  if (normalized.startsWith("node_modules/") || normalized === "node_modules") return false;
  if (normalized.startsWith(".env")) return false;

  return true;
}

export const CodingFileSchema = z
  .object({
    path: z
      .string()
      .min(1)
      .refine(isValidCodingPath, {
        message: "Invalid file path: must be a relative path and not point to .git/, .env*, .github/, or node_modules/",
      }),
    content: z.string().max(200_000),
  })
  .strict();

export const CodingPatchInputSchema = z
  .object({
    taskTitle: rejectNullBytes(z.string().min(1).max(200)),
    taskDescription: rejectNullBytes(z.string().max(20_000)),
    files: z.array(CodingFileSchema).min(1).max(20),
  })
  .strict()
  .superRefine((val, ctx) => {
    const totalChars = val.files.reduce((sum, f) => sum + f.content.length, 0);
    if (totalChars > 400_000) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["files"],
        message: `Total files content length (${totalChars}) exceeds 400,000 characters limit`,
      });
    }
  });

export const CodingPatchProposalSchema = z
  .object({
    summary: rejectNullBytes(z.string().max(2000)),
    patch: rejectNullBytes(z.string().max(400_000)),
    touchedPaths: z.array(rejectNullBytes(z.string())).max(20),
    notes: z.array(rejectNullBytes(z.string().max(500))).max(20),
  })
  .strict();

export type CodingFile = z.infer<typeof CodingFileSchema>;
export type CodingPatchInput = z.infer<typeof CodingPatchInputSchema>;
export type CodingPatchProposal = z.infer<typeof CodingPatchProposalSchema>;

export type PatchValidationErrorCode =
  | "empty_patch"
  | "binary_patch"
  | "mode_change"
  | "file_creation"
  | "file_deletion"
  | "file_rename"
  | "path_traversal"
  | "protected_path"
  | "path_not_in_input"
  | "touched_paths_mismatch"
  | "invalid_diff_header";

export interface PatchValidationResult {
  valid: boolean;
  error?: PatchValidationErrorCode;
  reason?: string;
  paths?: string[];
}

function cleanDiffPath(raw: string): string {
  let p = raw.split("\t")[0]!.trim();
  if (p.startsWith('"') && p.endsWith('"')) {
    p = p.slice(1, -1);
  }
  return p;
}

/** Paths a coding patch may never touch (`.github/`, `.env*`, `deploy/`, `migrations/`). */
export function isProtectedDiffPath(p: string): boolean {
  // Case-insensitive for the same reason as isValidCodingPath.
  const norm = p.replace(/\\/g, "/").toLowerCase();
  const segments = norm.split("/");
  if (segments.some((seg) => seg === ".github" || seg.startsWith(".github/"))) return true;
  if (segments.some((seg) => seg === ".env" || seg.startsWith(".env.") || seg.startsWith(".env"))) return true;
  if (segments.some((seg) => seg === "deploy" || seg.startsWith("deploy/"))) return true;
  if (segments.some((seg) => seg === "migrations" || seg.startsWith("migrations/"))) return true;
  if (norm.startsWith(".github/") || norm.startsWith(".github")) return true;
  if (norm.startsWith(".env")) return true;
  if (norm.startsWith("deploy/") || norm === "deploy") return true;
  if (norm.startsWith("packages/db/migrations/") || norm.startsWith("migrations/")) return true;
  return false;
}

/**
 * Pure verification function for unified diff patches.
 * Fails closed on any violation.
 */
export function verifyCodingPatch(
  patch: string,
  touchedPaths: string[],
  allowedInputPaths: string[],
): PatchValidationResult {
  if (!patch || patch.trim() === "") {
    return { valid: false, error: "empty_patch", reason: "Patch is empty" };
  }

  // 1. Binary check
  if (patch.includes("\0") || /GIT binary patch/m.test(patch) || /^Binary files\s+/m.test(patch)) {
    return { valid: false, error: "binary_patch", reason: "Binary patches are forbidden" };
  }

  // 2. Mode changes, symlinks, rename/copy headers
  if (
    /^old mode\s+/m.test(patch) ||
    /^new mode\s+/m.test(patch) ||
    /^new file mode\s+/m.test(patch) ||
    /^deleted file mode\s+/m.test(patch) ||
    // Symlink mode only in the git "index" header, not anywhere in the content (a 120000 ms
    // timeout in code must not reject the patch).
    /^index [0-9a-f]+\.\.[0-9a-f]+ 120000\s*$/m.test(patch)
  ) {
    return { valid: false, error: "mode_change", reason: "File mode changes and symlinks are forbidden" };
  }

  if (
    /^rename from\s+/m.test(patch) ||
    /^rename to\s+/m.test(patch) ||
    /^copy from\s+/m.test(patch) ||
    /^copy to\s+/m.test(patch)
  ) {
    return { valid: false, error: "file_rename", reason: "File renames or copies are forbidden" };
  }

  // 3. Parse file headers (--- a/... and +++ b/...)
  const lines = patch.split("\n");
  const extractedPaths: string[] = [];
  const allowedSet = new Set(allowedInputPaths);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith("--- ")) {
      // Find matching +++ line
      let j = i + 1;
      while (j < lines.length && !lines[j]!.startsWith("+++ ")) {
        // If another --- appears before +++, invalid header structure
        if (lines[j]!.startsWith("--- ")) {
          return { valid: false, error: "invalid_diff_header", reason: "Malformed diff: consecutive --- headers" };
        }
        j++;
      }
      if (j >= lines.length) {
        return { valid: false, error: "invalid_diff_header", reason: "Malformed diff: missing +++ header after ---" };
      }

      const rawOld = cleanDiffPath(line.slice(4));
      const rawNew = cleanDiffPath(lines[j]!.slice(4));

      // Check file creation / deletion
      if (rawOld === "/dev/null" || rawOld === "a//dev/null" || rawOld === "dev/null") {
        return { valid: false, error: "file_creation", reason: "Creating new files (/dev/null) is forbidden" };
      }
      if (rawNew === "/dev/null" || rawNew === "b//dev/null" || rawNew === "dev/null") {
        return { valid: false, error: "file_deletion", reason: "Deleting files (/dev/null) is forbidden" };
      }

      // Check path traversal
      if (rawOld.includes("..") || rawNew.includes("..")) {
        return { valid: false, error: "path_traversal", reason: "Path traversal (..) is forbidden" };
      }

      // Strip git a/ and b/ prefixes
      const oldPath = rawOld.startsWith("a/") && (allowedSet.has(rawOld.slice(2)) || !allowedSet.has(rawOld))
        ? rawOld.slice(2)
        : rawOld;
      const newPath = rawNew.startsWith("b/") && (allowedSet.has(rawNew.slice(2)) || !allowedSet.has(rawNew))
        ? rawNew.slice(2)
        : rawNew;

      if (oldPath !== newPath) {
        return {
          valid: false,
          error: "file_rename",
          reason: `Rename detected: ${oldPath} -> ${newPath}`,
        };
      }

      // Check protected paths
      if (isProtectedDiffPath(oldPath)) {
        return {
          valid: false,
          error: "protected_path",
          reason: `Patch touches protected path: ${oldPath}`,
        };
      }

      // Check path in input
      if (!allowedSet.has(oldPath)) {
        return {
          valid: false,
          error: "path_not_in_input",
          reason: `Path not in input files: ${oldPath}`,
        };
      }

      if (!extractedPaths.includes(oldPath)) {
        extractedPaths.push(oldPath);
      }

      i = j; // Advance outer loop past +++
    }
  }

  if (extractedPaths.length === 0) {
    return { valid: false, error: "invalid_diff_header", reason: "No valid file diff headers found in patch" };
  }

  // 4. Verify touchedPaths matches extracted paths exactly
  const touchedSet = new Set(touchedPaths);
  const diffSet = new Set(extractedPaths);

  if (
    touchedPaths.length !== extractedPaths.length ||
    touchedSet.size !== diffSet.size ||
    !extractedPaths.every((p) => touchedSet.has(p))
  ) {
    return {
      valid: false,
      error: "touched_paths_mismatch",
      reason: `touchedPaths (${touchedPaths.join(", ")}) does not match patch paths (${extractedPaths.join(", ")})`,
    };
  }

  return { valid: true, paths: extractedPaths };
}
