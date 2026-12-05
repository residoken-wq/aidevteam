/**
 * Read-only GitHub REST API helper (GET only, no shell, no token/env reading).
 * Used by release automation scripts run manually by Claude on the coordinator machine.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const SHA40_RE = /^[0-9a-f]{40}$/;
export const SEMVER_RE = /^\d+\.\d+\.\d+$/;
export const IMAGE_DIGEST_REF_RE = /^ghcr\.io\/[a-z0-9-]+\/aidevteam-(api|web)@sha256:[0-9a-f]{64}$/;

export function validateRepoArg(repo) {
  if (typeof repo !== "string" || !REPO_RE.test(repo)) {
    throw new Error(`Invalid --repo value: ${String(repo)}`);
  }
  const [owner, name] = repo.split("/");
  if (owner === "." || owner === ".." || name === "." || name === "..") {
    throw new Error(`Invalid --repo segment: ${repo}`);
  }
  return repo;
}

export function validateSha40(sha, flagName = "--sha") {
  if (typeof sha !== "string" || !SHA40_RE.test(sha)) {
    throw new Error(`Invalid ${flagName} value (expected 40 lowercase hex chars): ${String(sha)}`);
  }
  return sha;
}

export function validateSemver(version) {
  if (typeof version !== "string" || !SEMVER_RE.test(version)) {
    throw new Error(`Invalid --version value (expected X.Y.Z): ${String(version)}`);
  }
  return version;
}

export function validatePositiveInt(raw, flagName) {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) {
    throw new Error(`Invalid ${flagName} value (expected positive integer): ${String(raw)}`);
  }
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new Error(`Invalid ${flagName} value (out of range): ${String(raw)}`);
  }
  return num;
}

/**
 * Resolve `--out` and ensure it stays strictly inside `repoRoot` and is either non-existent or empty.
 */
export function validateOutDir(outArg, repoRoot, cwd = process.cwd()) {
  if (typeof outArg !== "string" || outArg.trim().length === 0) {
    throw new Error("--out <dir> is required");
  }
  const resolvedRoot = path.resolve(repoRoot);
  const resolvedOut = path.resolve(cwd, outArg);
  const rel = path.relative(resolvedRoot, resolvedOut);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`--out must be a subdirectory inside the repository: ${outArg}`);
  }
  if (fs.existsSync(resolvedOut)) {
    const stat = fs.statSync(resolvedOut);
    if (!stat.isDirectory()) {
      throw new Error(`--out exists and is not a directory: ${outArg}`);
    }
    const entries = fs.readdirSync(resolvedOut);
    if (entries.length > 0) {
      throw new Error(`--out directory is not empty: ${outArg}`);
    }
  }
  return resolvedOut;
}

/**
 * Default GET-only `gh api` caller using execFileSync with argv array (never shell).
 */
export function defaultGhApiGet(endpoint, { raw = false } = {}) {
  if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.startsWith("-")) {
    throw new Error(`Invalid GitHub API endpoint: ${String(endpoint)}`);
  }
  // Raw job logs contain ANSI colour codes; gh refuses to print them without this flag
  // (gh >= 2.x, verified with `gh api --help` on gh 2.102.0). Callers strip ANSI before parsing.
  const argv = ["api", "--method", "GET", endpoint];
  if (raw) argv.push("--allow-escape-sequences");
  const stdout = execFileSync("gh", argv, {
    shell: false,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return raw ? stdout : JSON.parse(stdout);
}

/**
 * Paginate GitHub endpoints that return either an array or `{ [arrayKey]: [...] }`.
 */
export async function ghPaginate(ghApiGet, baseEndpoint, arrayKey = null) {
  const results = [];
  const separator = baseEndpoint.includes("?") ? "&" : "?";
  const maxPages = 50;

  for (let page = 1; page <= maxPages; page++) {
    const endpoint = `${baseEndpoint}${separator}per_page=100&page=${page}`;
    const payload = await ghApiGet(endpoint);
    const items = arrayKey ? payload?.[arrayKey] : payload;
    if (!Array.isArray(items)) {
      throw new Error(`Unexpected response shape from ${baseEndpoint}`);
    }
    results.push(...items);
    if (items.length < 100) {
      break;
    }
    if (arrayKey && typeof payload?.total_count === "number" && results.length >= payload.total_count) {
      break;
    }
  }

  return results;
}

/**
 * Strip control/newline characters and escape Markdown-active characters from untrusted text.
 */
export function escapeUntrustedMarkdown(text) {
  let stripped = "";
  for (const ch of String(text)) {
    const code = ch.charCodeAt(0);
    if ((code < 0x20 && code !== 0x09) || code === 0x7f) {
      stripped += " ";
    } else {
      stripped += ch;
    }
  }
  return stripped
    .replace(/\|/g, "\\|")
    .replace(/</g, "&lt;")
    .replace(/`/g, "\\`");
}

