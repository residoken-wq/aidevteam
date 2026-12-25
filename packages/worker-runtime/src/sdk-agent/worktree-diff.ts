import fs from "node:fs";
import path from "node:path";
import {
  isDenylistedPath,
  isProtectedDiffPath,
  isValidCodingPath,
  matchesAnyPathGlob,
  type TaskContract,
} from "@aidevteam/contracts";
import { createTempHomeDir, safeGit } from "../git";

/**
 * SDK-2b (ADR-013 §2.7): verifies the entire worktree diff after `sdk_agent` finishes, including files
 * created, modified, deleted, or chmodded via `Bash`. Fails closed with `patch_out_of_scope` on any violation.
 */

export type WorktreeDiffResult =
  | { ok: true; paths: string[]; diffLines: number }
  | { ok: false; errorCode: "empty_patch" | "patch_out_of_scope"; reason: string };

interface PorcelainEntry {
  status: string;
  path: string;
}

function parsePorcelainZ(stdout: string): PorcelainEntry[] {
  const tokens = stdout.split("\0");
  const entries: PorcelainEntry[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry) continue;
    const status = entry.slice(0, 2);
    const filePath = entry.slice(3);
    entries.push({ status, path: filePath });
    // Rename / copy entries in porcelain -z emit a second NUL-terminated path token.
    if ((status[0] === "R" || status[0] === "C") && i + 1 < tokens.length) {
      entries.push({ status, path: tokens[++i]! });
    }
  }
  return entries;
}

function hasModeOrSymlinkViolation(rawDiffZ: string): string | null {
  // `git diff --raw --no-renames -z HEAD` emits pairs: ":oldMode newMode oldSha newSha status\0path\0"
  const parts = rawDiffZ.split("\0");
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i];
    const filePath = parts[i + 1];
    if (!meta || !filePath) continue;
    const cols = meta.slice(1).split(" ");
    const oldMode = cols[0] ?? "";
    const newMode = cols[1] ?? "";
    const status = cols[4] ?? "";
    if (oldMode === "120000" || newMode === "120000") {
      return `symlink forbidden: ${filePath}`;
    }
    if (status === "M" && oldMode !== newMode && oldMode !== "000000" && newMode !== "000000") {
      return `file mode change forbidden (${oldMode} -> ${newMode}): ${filePath}`;
    }
    if (status === "A" && newMode === "100755") {
      return `executable file mode forbidden (${newMode}): ${filePath}`;
    }
  }
  return null;
}

function parseNumstatZ(numstatZ: string): { binaryPaths: string[]; diffLines: number } {
  // `git diff --numstat -z HEAD` emits "added\tdeleted\tpath\0" (with `-\t-\t` for binary files).
  const binaryPaths: string[] = [];
  let diffLines = 0;
  for (const record of numstatZ.split("\0")) {
    if (!record) continue;
    const tab1 = record.indexOf("\t");
    const tab2 = tab1 < 0 ? -1 : record.indexOf("\t", tab1 + 1);
    if (tab1 < 0 || tab2 < 0) continue;
    const added = record.slice(0, tab1);
    const deleted = record.slice(tab1 + 1, tab2);
    const filePath = record.slice(tab2 + 1);
    if (added === "-" || deleted === "-") {
      binaryPaths.push(filePath);
    } else {
      diffLines += Number(added) + Number(deleted);
    }
  }
  return { binaryPaths, diffLines };
}

function countUntrackedLines(filePath: string): { binary: boolean; symlink: boolean; lines: number } {
  const st = fs.lstatSync(filePath);
  if (st.isSymbolicLink()) return { binary: false, symlink: true, lines: 0 };
  if (!st.isFile()) return { binary: false, symlink: false, lines: 0 };
  const buf = fs.readFileSync(filePath);
  if (buf.includes(0)) return { binary: true, symlink: false, lines: 0 };
  const text = buf.toString("utf8").replace(/\r?\n$/, "");
  const lines = text.length === 0 ? 0 : text.split("\n").length;
  return { binary: false, symlink: false, lines };
}

function isPathAllowedByContract(
  relPath: string,
  contract: Pick<TaskContract, "allowedPaths" | "forbiddenPaths">,
): { ok: true } | { ok: false; reason: string } {
  const normalized = relPath.replace(/\\/g, "/");
  if (!isValidCodingPath(normalized) || isDenylistedPath(normalized) || isProtectedDiffPath(normalized)) {
    return { ok: false, reason: `protected or forbidden path: ${normalized}` };
  }
  if (contract.allowedPaths.length === 0 || !matchesAnyPathGlob(normalized, contract.allowedPaths)) {
    return { ok: false, reason: `path outside allowedPaths: ${normalized}` };
  }
  if (matchesAnyPathGlob(normalized, contract.forbiddenPaths)) {
    return { ok: false, reason: `path matches forbiddenPaths: ${normalized}` };
  }
  return { ok: true };
}

export async function verifyWorktreeDiff(options: {
  workspacePath: string;
  contract: Pick<TaskContract, "allowedPaths" | "forbiddenPaths">;
  homeDir?: string;
}): Promise<WorktreeDiffResult> {
  const ownHome = !options.homeDir;
  const homeDir = options.homeDir ?? createTempHomeDir();
  try {
    const statusRes = await safeGit(["status", "--porcelain=v1", "-z", "-uall"], {
      cwd: options.workspacePath,
      homeDir,
      maxBuffer: 16 * 1024 * 1024,
    });
    const entries = parsePorcelainZ(statusRes.stdout);
    if (entries.length === 0) {
      return { ok: false, errorCode: "empty_patch", reason: "No changes in worktree" };
    }

    const rawRes = await safeGit(["diff", "--raw", "--no-renames", "-z", "HEAD"], {
      cwd: options.workspacePath,
      homeDir,
      maxBuffer: 16 * 1024 * 1024,
    });
    const modeViolation = hasModeOrSymlinkViolation(rawRes.stdout);
    if (modeViolation) {
      return { ok: false, errorCode: "patch_out_of_scope", reason: modeViolation };
    }

    const numstatRes = await safeGit(["diff", "--numstat", "-z", "HEAD"], {
      cwd: options.workspacePath,
      homeDir,
      maxBuffer: 16 * 1024 * 1024,
    });
    const { binaryPaths, diffLines: trackedLines } = parseNumstatZ(numstatRes.stdout);
    if (binaryPaths.length > 0) {
      return { ok: false, errorCode: "patch_out_of_scope", reason: `binary file forbidden: ${binaryPaths[0]}` };
    }

    const realRoot = fs.realpathSync(options.workspacePath);
    const paths: string[] = [];
    let untrackedLines = 0;

    for (const entry of entries) {
      const normalized = entry.path.replace(/\\/g, "/");
      if (normalized.endsWith("/")) {
        return { ok: false, errorCode: "patch_out_of_scope", reason: `directory entry out of scope: ${normalized}` };
      }
      const allowed = isPathAllowedByContract(normalized, options.contract);
      if (!allowed.ok) {
        return { ok: false, errorCode: "patch_out_of_scope", reason: allowed.reason };
      }

      const full = path.join(realRoot, normalized);
      if (fs.existsSync(full) || (() => { try { fs.lstatSync(full); return true; } catch { return false; } })()) {
        const info = countUntrackedLines(full);
        if (info.symlink) {
          return { ok: false, errorCode: "patch_out_of_scope", reason: `symlink forbidden: ${normalized}` };
        }
        if (info.binary) {
          return { ok: false, errorCode: "patch_out_of_scope", reason: `binary file forbidden: ${normalized}` };
        }
        if (entry.status === "??") {
          untrackedLines += info.lines;
        }
      }

      if (!paths.includes(normalized)) paths.push(normalized);
    }

    return { ok: true, paths, diffLines: trackedLines + untrackedLines };
  } finally {
    if (ownHome) {
      fs.rmSync(homeDir, { recursive: true, force: true });
    }
  }
}
