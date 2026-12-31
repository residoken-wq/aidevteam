import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { buildAgyEnv } from "./agy-runner.mjs";

export const GUARD_SOURCE_ONLY_PATH = ".agent/bin/agy-guard.js";
export const GUARD_COPY_PATHS = Object.freeze([
  ".agents/hooks.json",
  ".agent/AGENT_PROTOCOL.md",
  ".agent/bin/agy-settings.json",
]);
export const GUARD_ALL_SOURCE_PATHS = Object.freeze([
  ...GUARD_COPY_PATHS,
  GUARD_SOURCE_ONLY_PATH,
]);

function hashRegularFile(filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const buf = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function entryNamesAgyGuard(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (typeof entry.command === "string") {
    if ((entry.type === undefined || entry.type === "command") && entry.command.includes("agy-guard.js")) {
      return true;
    }
  }
  if (Array.isArray(entry.hooks)) {
    return entry.hooks.some(
      (h) =>
        h &&
        typeof h === "object" &&
        (h.type === undefined || h.type === "command") &&
        typeof h.command === "string" &&
        h.command.includes("agy-guard.js"),
    );
  }
  return false;
}

export function hasPreToolUseGuardCommand(hooksObj) {
  if (!hooksObj || typeof hooksObj !== "object" || Array.isArray(hooksObj)) {
    return false;
  }
  const arrays = [];
  if (Array.isArray(hooksObj.PreToolUse)) {
    arrays.push(hooksObj.PreToolUse);
  }
  for (const val of Object.values(hooksObj)) {
    if (val && typeof val === "object" && !Array.isArray(val) && Array.isArray(val.PreToolUse)) {
      arrays.push(val.PreToolUse);
    }
  }
  return arrays.some((arr) => arr.some((entry) => entryNamesAgyGuard(entry)));
}

function isPathGitIgnored(worktreeDir, relPath) {
  const res = spawnSync("git", ["check-ignore", "-q", "--", relPath], {
    cwd: worktreeDir,
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    env: buildAgyEnv(process.env),
  });
  return !res.error && res.status === 0;
}

/**
 * Copies .agents/hooks.json, .agent/AGENT_PROTOCOL.md, and .agent/bin/agy-settings.json from repoDir
 * into worktreeDir and verifies fail-closed preconditions before starting agy.
 */
export function prepareAndVerifyWorktreeGuard({ repoDir, worktreeDir }) {
  if (!repoDir || !worktreeDir || !fs.existsSync(repoDir) || !fs.existsSync(worktreeDir)) {
    return { ok: false, reason: "Missing repoDir or worktreeDir for guard setup" };
  }

  const sourceHashes = {};
  for (const rel of GUARD_ALL_SOURCE_PATHS) {
    const srcPath = path.join(repoDir, rel);
    const hash = hashRegularFile(srcPath);
    if (!hash) {
      return { ok: false, reason: `Missing required guard file in repoDir: ${rel}` };
    }
    sourceHashes[rel] = hash;
  }

  let parsedHooks;
  try {
    parsedHooks = JSON.parse(fs.readFileSync(path.join(repoDir, ".agents/hooks.json"), "utf8"));
  } catch {
    return { ok: false, reason: "Invalid JSON in .agents/hooks.json" };
  }
  if (!hasPreToolUseGuardCommand(parsedHooks)) {
    return {
      ok: false,
      reason: ".agents/hooks.json has no PreToolUse command naming agy-guard.js",
    };
  }

  const copyHashes = {};
  for (const rel of GUARD_COPY_PATHS) {
    const srcPath = path.join(repoDir, rel);
    const destPath = path.join(worktreeDir, rel);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.copyFileSync(srcPath, destPath);

    if (!isPathGitIgnored(worktreeDir, rel)) {
      return { ok: false, reason: `Copied guard path is not git-ignored: ${rel}` };
    }

    const copyHash = hashRegularFile(destPath);
    if (!copyHash || copyHash !== sourceHashes[rel]) {
      return { ok: false, reason: `Copied guard file hash mismatch: ${rel}` };
    }
    copyHashes[rel] = copyHash;
  }

  return {
    ok: true,
    repoDir,
    worktreeDir,
    sourceHashes,
    copyHashes,
  };
}

/**
 * Verifies all four source guard files and three worktree copies kept identical SHA-256 hashes across the agy run.
 */
export function verifyWorktreeGuardAfterRun(snapshot) {
  if (!snapshot || !snapshot.ok) {
    return { ok: false, reason: "Missing pre-run guard integrity snapshot" };
  }
  for (const rel of GUARD_ALL_SOURCE_PATHS) {
    const currentHash = hashRegularFile(path.join(snapshot.repoDir, rel));
    if (!currentHash || currentHash !== snapshot.sourceHashes[rel]) {
      return {
        ok: false,
        reason: `Guard source SHA-256 changed during agy run: ${rel}`,
      };
    }
  }
  for (const rel of GUARD_COPY_PATHS) {
    const currentHash = hashRegularFile(path.join(snapshot.worktreeDir, rel));
    if (!currentHash || currentHash !== snapshot.copyHashes[rel]) {
      return {
        ok: false,
        reason: `Guard copy SHA-256 changed during agy run: ${rel}`,
      };
    }
  }
  return { ok: true };
}
