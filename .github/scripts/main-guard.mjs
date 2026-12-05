#!/usr/bin/env node
/**
 * Post-push detection guard for `main` (P5-10, G-04 option 2).
 * Fail-closed: any API error, missing/malformed data, force push, direct push,
 * bot/non-allowlisted merger, or failed/missing required check returns exit code 1.
 * Only GET requests are issued to GitHub REST API; never prints tokens, headers, or PR bodies.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const GITHUB_API_ORIGIN = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const SHA_40_RE = /^[0-9a-f]{40}$/i;
const ZERO_SHA = "0000000000000000000000000000000000000000";
const POSITIVE_INT_RE = /^[1-9]\d*$/;

export const REQUIRED_CHECK_NAME = "ci";
export const GUARDED_OPTIONAL_CHECK_NAMES = ["e2e", "build (api)", "build (web)"];
export const NON_SUBSTITUTABLE_AI_CHECK = "claude-review";
// Only check runs created by GitHub Actions count. Any other app with checks:write (e.g. our own
// GitHub App) could otherwise post a same-named "ci" success and mask a failed Actions run.
export const TRUSTED_CHECK_APP_SLUG = "github-actions";

export function parseAllowedMergerIds(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error("ALLOWED_MERGER_IDS must be a non-empty comma-separated list of numeric user IDs");
  }
  const ids = new Set();
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!POSITIVE_INT_RE.test(trimmed)) {
      throw new Error(`Invalid numeric user ID in ALLOWED_MERGER_IDS: ${trimmed || "<empty>"}`);
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new Error(`Unsafe user ID in ALLOWED_MERGER_IDS: ${trimmed}`);
    }
    ids.add(parsed);
  }
  if (ids.size === 0) {
    throw new Error("ALLOWED_MERGER_IDS produced an empty set");
  }
  return ids;
}

function normalizeAllowedMergerIds(value) {
  if (typeof value === "string") {
    return parseAllowedMergerIds(value);
  }
  if (value instanceof Set || Array.isArray(value)) {
    const ids = new Set();
    for (const item of value) {
      if (typeof item !== "number" || !Number.isSafeInteger(item) || item <= 0) {
        throw new Error("allowedMergerIds must contain positive safe integers");
      }
      ids.add(item);
    }
    if (ids.size === 0) {
      throw new Error("allowedMergerIds cannot be empty");
    }
    return ids;
  }
  throw new Error("allowedMergerIds is required");
}

export function validateRepoSlug(repo) {
  if (typeof repo !== "string" || !REPO_SLUG_RE.test(repo)) {
    throw new Error("Invalid GITHUB_REPOSITORY format");
  }
  const [owner, name] = repo.split("/");
  if (owner === "." || owner === ".." || name === "." || name === "..") {
    throw new Error("Invalid GITHUB_REPOSITORY segment");
  }
  return repo;
}

export function validateSha(sha, label = "sha") {
  if (typeof sha !== "string" || !SHA_40_RE.test(sha)) {
    throw new Error(`Invalid 40-char hex SHA for ${label}`);
  }
  return sha.toLowerCase();
}

function checkRunTimestampMs(run) {
  const started = typeof run.started_at === "string" ? Date.parse(run.started_at) : Number.NaN;
  const completed = typeof run.completed_at === "string" ? Date.parse(run.completed_at) : Number.NaN;
  const values = [started, completed].filter((n) => Number.isFinite(n));
  return values.length > 0 ? Math.max(...values) : null;
}

export function pickLatestCheckRun(checkRuns, name) {
  if (!Array.isArray(checkRuns)) return null;
  let best = null;
  let bestIndex = -1;

  for (let i = 0; i < checkRuns.length; i++) {
    const candidate = checkRuns[i];
    if (!candidate || candidate.name !== name) continue;
    if (!best) {
      best = candidate;
      bestIndex = i;
      continue;
    }

    const candTs = checkRunTimestampMs(candidate);
    const bestTs = checkRunTimestampMs(best);
    if (candTs !== null && bestTs !== null && candTs !== bestTs) {
      if (candTs > bestTs) {
        best = candidate;
        bestIndex = i;
      }
      continue;
    }

    const candId = Number.isSafeInteger(candidate.id) ? candidate.id : null;
    const bestId = Number.isSafeInteger(best.id) ? best.id : null;
    if (candId !== null && bestId !== null && candId !== bestId) {
      if (candId > bestId) {
        best = candidate;
        bestIndex = i;
      }
      continue;
    }

    if (i > bestIndex) {
      best = candidate;
      bestIndex = i;
    }
  }

  return best;
}

function isMergedMainPr(pr, commitSha) {
  if (!pr || typeof pr !== "object") return false;
  if (!Number.isSafeInteger(pr.number) || pr.number <= 0) return false;
  if (typeof pr.merged_at !== "string" || pr.merged_at.trim().length === 0) return false;
  if (typeof pr.merge_commit_sha !== "string" || !SHA_40_RE.test(pr.merge_commit_sha)) return false;
  if (pr.merge_commit_sha.toLowerCase() !== commitSha.toLowerCase()) return false;
  return pr.base?.ref === "main";
}

function evaluateCommitChecks(pr, checkRuns, commitSha) {
  const violations = [];
  if (!Array.isArray(checkRuns)) {
    violations.push({ sha: commitSha, rule: "R4", reason: "missing check_runs data" });
    return violations;
  }

  // R6: claude-review is purely informational and must never substitute for `ci` (R4) or human merge (R3).
  const trustedRuns = checkRuns.filter((run) => run?.app?.slug === TRUSTED_CHECK_APP_SLUG);
  const ciRun = pickLatestCheckRun(trustedRuns, REQUIRED_CHECK_NAME);
  if (!ciRun) {
    violations.push({ sha: commitSha, rule: "R4", reason: "missing required check run ci from GitHub Actions" });
  } else if ((ciRun.status && ciRun.status !== "completed") || ciRun.conclusion !== "success") {
    violations.push({
      sha: commitSha,
      rule: "R4",
      reason: `check run ci conclusion is ${ciRun.conclusion ?? "null"}`,
    });
  }

  for (const name of GUARDED_OPTIONAL_CHECK_NAMES) {
    const run = pickLatestCheckRun(trustedRuns, name);
    if (!run) continue;
    const ok = (!run.status || run.status === "completed") &&
      (run.conclusion === "success" || run.conclusion === "skipped");
    if (!ok) {
      violations.push({
        sha: commitSha,
        rule: "R5",
        reason: `check run ${name} conclusion is ${run.conclusion ?? "null"}`,
      });
    }
  }

  return violations;
}

/**
 * Pure evaluator for a push event to `main`.
 */
export function evaluateMainPush(input) {
  if (!input || typeof input !== "object") {
    throw new Error("evaluateMainPush input must be an object");
  }
  if (typeof input.forced !== "boolean") {
    throw new Error("evaluateMainPush input.forced must be a boolean");
  }
  if (!Array.isArray(input.commits)) {
    throw new Error("evaluateMainPush input.commits must be an array");
  }

  const allowedIds = normalizeAllowedMergerIds(input.allowedMergerIds);
  const violations = [];
  const lines = [];
  const fallbackSha = typeof input.after === "string" && SHA_40_RE.test(input.after)
    ? input.after.toLowerCase()
    : input.commits[0]?.sha ?? "0000000";

  if (input.forced) {
    const sha7 = fallbackSha.slice(0, 7);
    violations.push({ sha: fallbackSha, rule: "R1", reason: "forced push to main" });
    lines.push(`VIOLATION ${sha7} R1 forced push to main`);
  }

  if (input.commits.length === 0) {
    if (!input.forced) {
      const sha7 = fallbackSha.slice(0, 7);
      violations.push({ sha: fallbackSha, rule: "R2", reason: "no commits found in push" });
      lines.push(`VIOLATION ${sha7} R2 no commits found in push`);
    }
    return { ok: false, violations, lines };
  }

  for (const commit of input.commits) {
    const commitSha = validateSha(commit?.sha, "commit.sha");
    const sha7 = commitSha.slice(0, 7);
    const cViolations = [];

    if (!isMergedMainPr(commit.pr, commitSha)) {
      cViolations.push({
        sha: commitSha,
        rule: "R2",
        reason: "commit has no merged PR into main",
      });
    } else {
      const mergedBy = commit.pr.merged_by;
      if (!mergedBy || mergedBy.type !== "User") {
        cViolations.push({
          sha: commitSha,
          rule: "R3",
          reason: `merged_by.type is ${mergedBy?.type ?? "missing"}, expected User`,
        });
      } else if (!Number.isSafeInteger(mergedBy.id) || !allowedIds.has(mergedBy.id)) {
        cViolations.push({
          sha: commitSha,
          rule: "R3",
          reason: `merged_by.id ${String(mergedBy.id ?? "missing")} not in ALLOWED_MERGER_IDS`,
        });
      }

      cViolations.push(...evaluateCommitChecks(commit.pr, commit.checkRuns, commitSha));
    }

    if (cViolations.length > 0) {
      for (const v of cViolations) {
        violations.push(v);
        lines.push(`VIOLATION ${sha7} ${v.rule} ${v.reason}`);
      }
    } else if (!input.forced) {
      lines.push(`OK ${sha7} PR #${commit.pr.number}`);
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    lines,
  };
}

function defaultGitRevList(before, after) {
  const out = execFileSync("git", ["rev-list", "--first-parent", `${before}..${after}`], {
    encoding: "utf8",
  });
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((sha) => validateSha(sha, "git rev-list sha"));
}

async function githubGetJson(fetchImpl, token, apiPath) {
  const url = new URL(apiPath, GITHUB_API_ORIGIN);
  const res = await fetchImpl(url.toString(), {
    method: "GET",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      "User-Agent": "aidevteam-main-guard",
    },
  });
  if (!res || !res.ok) {
    throw new Error(`GitHub GET ${apiPath} failed with status ${res?.status ?? "unknown"}`);
  }
  return await res.json();
}

export async function runMainGuard({
  env = process.env,
  fetchImpl = globalThis.fetch,
  gitRevListImpl = defaultGitRevList,
  readFileImpl = readFileSync,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  try {
    const allowedMergerIds = parseAllowedMergerIds(env.ALLOWED_MERGER_IDS);
    const repo = validateRepoSlug(env.GITHUB_REPOSITORY);
    const eventPath = typeof env.GITHUB_EVENT_PATH === "string" ? env.GITHUB_EVENT_PATH.trim() : "";
    if (!eventPath) {
      throw new Error("GITHUB_EVENT_PATH is required");
    }
    const token = typeof env.GITHUB_TOKEN === "string" ? env.GITHUB_TOKEN.trim() : "";
    if (!token) {
      throw new Error("GITHUB_TOKEN is required");
    }
    if (typeof fetchImpl !== "function") {
      throw new Error("fetch implementation is unavailable");
    }

    const event = JSON.parse(readFileImpl(eventPath, "utf8"));
    if (!event || typeof event !== "object" || typeof event.forced !== "boolean") {
      throw new Error("Invalid push event payload: missing boolean forced");
    }
    const after = validateSha(event.after, "event.after");
    if (after === ZERO_SHA) {
      throw new Error("Branch deletion push (zero after SHA) is forbidden");
    }
    const before = validateSha(event.before, "event.before");

    const commitShas = before === ZERO_SHA ? [after] : gitRevListImpl(before, after);
    const commits = [];

    for (const sha of commitShas) {
      const pulls = await githubGetJson(
        fetchImpl,
        token,
        `/repos/${repo}/commits/${sha}/pulls?per_page=100`,
      );
      if (!Array.isArray(pulls)) {
        throw new Error(`Unexpected non-array response from commits/${sha}/pulls`);
      }

      const matched = pulls.find((p) => isMergedMainPr(p, sha)) ?? null;
      if (!matched) {
        commits.push({ sha, pr: null, checkRuns: null });
        continue;
      }

      const fullPr = await githubGetJson(
        fetchImpl,
        token,
        `/repos/${repo}/pulls/${matched.number}`,
      );
      if (!fullPr || typeof fullPr !== "object") {
        throw new Error(`Invalid PR payload for PR #${matched.number}`);
      }

      const headSha = validateSha(fullPr.head?.sha, `PR #${matched.number} head.sha`);
      const checksPayload = await githubGetJson(
        fetchImpl,
        token,
        `/repos/${repo}/commits/${headSha}/check-runs?per_page=100`,
      );
      if (!checksPayload || !Array.isArray(checksPayload.check_runs)) {
        throw new Error(`Invalid check-runs payload for ${headSha}`);
      }

      commits.push({
        sha,
        pr: fullPr,
        checkRuns: checksPayload.check_runs,
      });
    }

    const result = evaluateMainPush({
      forced: event.forced,
      after,
      allowedMergerIds,
      commits,
    });

    for (const line of result.lines) {
      stdout.write(`${line}\n`);
    }
    return result.ok ? 0 : 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    stderr.write(`VIOLATION main-guard error: ${message}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = await runMainGuard();
  process.exitCode = code;
}
