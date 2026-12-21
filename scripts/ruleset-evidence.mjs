#!/usr/bin/env node
/**
 * Read-only GitHub ruleset & branch protection evidence collector (P5-10, G-04).
 * Usage: node scripts/ruleset-evidence.mjs --repo residoken-wq/aidevteam [--branch main] [--json]
 *
 * Security invariants:
 * - Only GET calls via `gh api --method GET` using `child_process.execFile` with argv array (no shell).
 * - Strict regex validation of `--repo` and `--branch` before constructing argv.
 * - Never reads `.env` files and never prints tokens.
 */
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const BRANCH_RE = /^[A-Za-z0-9_./-]{1,200}$/;

// D-2026-12-21-02: required checks on main are ci + e2e. build-image does not run on docs-only PRs, so it is not required.
export const REQUIRED_STATUS_CHECKS = ["ci", "e2e"];
export const CLAUDE_REVIEW_CHECK_NAME = "claude-review";
export const CLAUDE_APP_ID = 6002521;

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

export function validateBranchArg(branch) {
  if (typeof branch !== "string" || !BRANCH_RE.test(branch)) {
    throw new Error(`Invalid --branch value: ${String(branch)}`);
  }
  if (
    branch.startsWith("/") ||
    branch.startsWith("-") ||
    branch.endsWith("/") ||
    branch.endsWith(".") ||
    branch.endsWith(".lock") ||
    branch.includes("..") ||
    branch.includes("//") ||
    branch.includes("@{")
  ) {
    throw new Error(`Invalid --branch format: ${branch}`);
  }
  return branch;
}

export function parseCliArgs(argv) {
  let repo = null;
  let branch = "main";
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--repo") {
      if (i + 1 >= argv.length || repo !== null) {
        throw new Error("Missing or duplicate --repo argument");
      }
      repo = validateRepoArg(argv[++i]);
    } else if (arg === "--branch") {
      if (i + 1 >= argv.length) {
        throw new Error("Missing --branch argument");
      }
      branch = validateBranchArg(argv[++i]);
    } else {
      throw new Error(`Unknown or unexpected argument: ${arg}`);
    }
  }

  if (!repo) {
    throw new Error("--repo <owner/name> is required");
  }
  return { repo, branch, json };
}

function rulesetTargetsBranch(rs, branch) {
  if (!rs || rs.enforcement !== "active") return false;
  if (rs.target && rs.target !== "branch") return false;
  const cond = rs.conditions?.ref_name;
  if (!cond) return true;

  const fullRef = `refs/heads/${branch}`;
  const matchesPattern = (patterns) =>
    Array.isArray(patterns) &&
    patterns.some(
      (p) =>
        p === fullRef ||
        p === branch ||
        p === "~ALL" ||
        (p === "~DEFAULT_BRANCH" && branch === "main"),
    );

  if (matchesPattern(cond.exclude)) return false;
  if (Array.isArray(cond.include) && cond.include.length > 0) {
    return matchesPattern(cond.include);
  }
  return true;
}

/**
 * Required checks with no source pinned (ruleset `integration_id` / branch protection `app_id`)
 * are satisfied by a same-named check from ANY app with checks:write, including our own GitHub App.
 */
function collectUnpinnedRequiredChecks(activeRules, branchProtection) {
  const unpinned = new Set();
  for (const rule of activeRules) {
    if (rule?.type !== "required_status_checks") continue;
    const checks = rule.parameters?.required_status_checks;
    if (!Array.isArray(checks)) continue;
    for (const item of checks) {
      if (typeof item?.context === "string" && item.context.length > 0 && item.integration_id == null) {
        unpinned.add(item.context);
      }
    }
  }
  const bpChecks = branchProtection?.required_status_checks;
  if (bpChecks && typeof bpChecks === "object") {
    if (Array.isArray(bpChecks.checks) && bpChecks.checks.length > 0) {
      for (const item of bpChecks.checks) {
        if (typeof item?.context === "string" && item.context.length > 0 && item.app_id == null) {
          unpinned.add(item.context);
        }
      }
    } else if (Array.isArray(bpChecks.contexts)) {
      for (const ctx of bpChecks.contexts) {
        if (typeof ctx === "string" && ctx.length > 0) unpinned.add(ctx);
      }
    }
  }
  return [...unpinned];
}

function collectRequiredChecks(activeRules, branchProtection) {
  const contexts = new Set();
  for (const rule of activeRules) {
    if (rule?.type === "required_status_checks") {
      const checks = rule.parameters?.required_status_checks;
      if (Array.isArray(checks)) {
        for (const item of checks) {
          if (typeof item?.context === "string" && item.context.length > 0) {
            contexts.add(item.context);
          }
        }
      }
    }
  }

  const bpChecks = branchProtection?.required_status_checks;
  if (bpChecks && typeof bpChecks === "object") {
    if (Array.isArray(bpChecks.contexts)) {
      for (const ctx of bpChecks.contexts) {
        if (typeof ctx === "string" && ctx.length > 0) contexts.add(ctx);
      }
    }
    if (Array.isArray(bpChecks.checks)) {
      for (const item of bpChecks.checks) {
        if (typeof item?.context === "string" && item.context.length > 0) {
          contexts.add(item.context);
        }
      }
    }
  }

  return contexts;
}

function collectBypassActors(activeRulesets, branchRules, branchProtection) {
  const bypassActors = [];
  let missingBypassInfo = false;

  if (branchRules.length > 0 && activeRulesets.length === 0) {
    missingBypassInfo = true;
  }

  for (const rs of activeRulesets) {
    if (!Object.prototype.hasOwnProperty.call(rs, "bypass_actors") || !Array.isArray(rs.bypass_actors)) {
      missingBypassInfo = true;
      continue;
    }
    for (const actor of rs.bypass_actors) {
      bypassActors.push({
        source: "ruleset",
        rulesetId: rs.id ?? null,
        actor_type: actor?.actor_type ?? "Unknown",
        actor_id: actor?.actor_id ?? null,
        bypass_mode: actor?.bypass_mode ?? null,
      });
    }
  }

  if (branchProtection && typeof branchProtection === "object") {
    if (!branchProtection.enforce_admins || typeof branchProtection.enforce_admins.enabled !== "boolean") {
      missingBypassInfo = true;
    } else if (branchProtection.enforce_admins.enabled !== true) {
      bypassActors.push({
        source: "branch_protection",
        actor_type: "Admin",
        actor_id: null,
        bypass_mode: "always",
      });
    }

    const allowances = branchProtection.required_pull_request_reviews?.bypass_pull_request_allowances;
    if (allowances && typeof allowances === "object") {
      for (const user of allowances.users ?? []) {
        bypassActors.push({
          source: "branch_protection",
          actor_type: "User",
          actor_id: user?.id ?? null,
          bypass_mode: "pull_request",
        });
      }
      for (const team of allowances.teams ?? []) {
        bypassActors.push({
          source: "branch_protection",
          actor_type: "Team",
          actor_id: team?.id ?? null,
          bypass_mode: "pull_request",
        });
      }
      for (const app of allowances.apps ?? []) {
        bypassActors.push({
          source: "branch_protection",
          actor_type: "Integration",
          actor_id: app?.id ?? null,
          bypass_mode: "pull_request",
        });
      }
    }
  }

  return { bypassActors, missingBypassInfo };
}

/**
 * Pure evaluator returning checklist E1..E6 and overall status ENFORCED / UNVERIFIED / NOT_ENFORCED.
 */
export function evaluateRulesetEvidence(data) {
  if (!data || typeof data !== "object") {
    throw new Error("evaluateRulesetEvidence input must be an object");
  }

  const branch = typeof data.branch === "string" && data.branch.length > 0 ? data.branch : "main";
  const branchRules = Array.isArray(data.branchRules) ? data.branchRules : [];
  const rulesets = Array.isArray(data.rulesets) ? data.rulesets : [];
  const rulesetsReadable = data.rulesetsReadable !== false;
  const branchProtection = data.branchProtection ?? null;
  const branchProtectionReadable = data.branchProtectionReadable !== false;

  const activeRulesets = rulesets.filter((rs) => rulesetTargetsBranch(rs, branch));
  const rulesFromRulesets = activeRulesets.flatMap((rs) => (Array.isArray(rs.rules) ? rs.rules : []));
  const allActiveRules = [...branchRules, ...rulesFromRulesets];

  const hasActiveRuleset = branchRules.length > 0 || activeRulesets.length > 0;
  const hasBranchProtection = branchProtection !== null && typeof branchProtection === "object";
  const hasProtection = hasActiveRuleset || hasBranchProtection;

  const contexts = collectRequiredChecks(allActiveRules, branchProtection);
  const missingChecks = REQUIRED_STATUS_CHECKS.filter((name) => !contexts.has(name));

  const requiresPr =
    allActiveRules.some((r) => r?.type === "pull_request") ||
    branchProtection?.required_pull_request_reviews != null;

  const blocksForcePush =
    allActiveRules.some((r) => r?.type === "non_fast_forward") ||
    branchProtection?.allow_force_pushes?.enabled === false;
  const blocksDeletion =
    allActiveRules.some((r) => r?.type === "deletion") ||
    branchProtection?.allow_deletions?.enabled === false;

  const { bypassActors, missingBypassInfo } = collectBypassActors(
    activeRulesets,
    branchRules,
    branchProtection,
  );
  const integrationBypasses = bypassActors.filter((a) => a.actor_type === "Integration");
  const hasClaudeReviewRequired = contexts.has(CLAUDE_REVIEW_CHECK_NAME);

  const e1 = hasProtection
    ? {
        id: "E1",
        title: "Active ruleset or branch protection",
        status: "PASS",
        detail: `${activeRulesets.length} active ruleset(s), branchProtection=${hasBranchProtection}`,
      }
    : !branchProtectionReadable || !rulesetsReadable
      ? { id: "E1", title: "Active ruleset or branch protection", status: "UNKNOWN", detail: "Insufficient permissions to inspect protection" }
      : { id: "E1", title: "Active ruleset or branch protection", status: "FAIL", detail: "No active ruleset and branch not protected" };

  const e2 = requiresPr
    ? { id: "E2", title: "Require PR before merge", status: "PASS", detail: "Pull request requirement active" }
    : !branchProtectionReadable && !hasActiveRuleset
      ? { id: "E2", title: "Require PR before merge", status: "UNKNOWN", detail: "Branch protection unreadable" }
      : { id: "E2", title: "Require PR before merge", status: "FAIL", detail: "Pull request before merge is not required" };

  const e3 =
    missingChecks.length === 0
      ? {
          id: "E3",
          title: "Required status checks",
          status: "PASS",
          detail: `Contains ${REQUIRED_STATUS_CHECKS.join(", ")}`,
        }
      : !branchProtectionReadable && !hasActiveRuleset
        ? { id: "E3", title: "Required status checks", status: "UNKNOWN", detail: "Branch protection unreadable" }
        : {
            id: "E3",
            title: "Required status checks",
            status: "FAIL",
            detail: `Missing required checks: ${missingChecks.join(", ")}`,
          };

  const e4 =
    blocksForcePush && blocksDeletion
      ? { id: "E4", title: "Block force pushes and deletions", status: "PASS", detail: "Force pushes and deletions blocked" }
      : !branchProtectionReadable && !hasActiveRuleset
        ? { id: "E4", title: "Block force pushes and deletions", status: "UNKNOWN", detail: "Branch protection unreadable" }
        : {
            id: "E4",
            title: "Block force pushes and deletions",
            status: "FAIL",
            detail: `blocksForcePush=${blocksForcePush}, blocksDeletion=${blocksDeletion}`,
          };

  const e5 =
    bypassActors.length > 0
      ? {
          id: "E5",
          title: "No bypass actors",
          status: "FAIL",
          detail: `Bypass actors configured: ${bypassActors.map((a) => `${a.actor_type}:${a.actor_id ?? "n/a"}`).join(", ")}`,
        }
      : !rulesetsReadable || !branchProtectionReadable || missingBypassInfo
        ? {
            id: "E5",
            title: "No bypass actors",
            status: "UNKNOWN",
            detail: "Cannot verify bypass_actors / enforce_admins (missing field or insufficient permissions)",
          }
        : { id: "E5", title: "No bypass actors", status: "PASS", detail: "No bypass actors configured" };

  const warnings = [];
  const unpinnedChecks = collectUnpinnedRequiredChecks(allActiveRules, branchProtection);
  if (unpinnedChecks.length > 0) {
    warnings.push(
      `Required checks without a pinned source (any app with checks:write can satisfy them): ${unpinnedChecks.join(", ")}. Pin them to GitHub Actions in the ruleset.`,
    );
  }
  if (hasClaudeReviewRequired) {
    warnings.push(
      "claude-review is listed in required checks: it is only an AI quality check and cannot replace Owner review/merge (CLAUDE.md §2-6).",
    );
  }

  let e6;
  if (integrationBypasses.length > 0) {
    const appIds = integrationBypasses.map((a) => String(a.actor_id ?? "unknown")).join(", ");
    e6 = {
      id: "E6",
      title: "claude-review cannot substitute human gate",
      status: "FAIL",
      detail: `Integration bypass actor(s) permitted: ${appIds} (App ${CLAUDE_APP_ID} or other Integration cannot bypass)`,
    };
  } else if (!rulesetsReadable || !branchProtectionReadable || missingBypassInfo) {
    e6 = {
      id: "E6",
      title: "claude-review cannot substitute human gate",
      status: "UNKNOWN",
      detail: "Cannot verify absence of Integration bypass actors",
    };
  } else {
    e6 = {
      id: "E6",
      title: "claude-review cannot substitute human gate",
      status: "PASS",
      detail: hasClaudeReviewRequired
        ? "claude-review required as quality check only; no Integration bypass"
        : "No Integration bypass actors",
    };
  }

  const checks = [e1, e2, e3, e4, e5, e6];
  const hasFail = checks.some((c) => c.status === "FAIL");
  const hasUnknown = checks.some((c) => c.status === "UNKNOWN");
  const status = hasFail ? "NOT_ENFORCED" : hasUnknown ? "UNVERIFIED" : "ENFORCED";

  return { branch, status, checks, warnings };
}

export function formatMarkdown(report, repo) {
  const lines = [
    `# Ruleset Evidence: \`${repo}\` (\`${report.branch}\`)`,
    "",
    `Overall status: **${report.status}**`,
    "",
    "| ID | Check | Status | Detail |",
    "|---|---|---|---|",
  ];
  for (const c of report.checks) {
    lines.push(`| ${c.id} | ${c.title} | ${c.status} | ${c.detail} |`);
  }
  if (report.warnings.length > 0) {
    lines.push("", "Warnings:");
    for (const w of report.warnings) {
      lines.push(`- ${w}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

async function defaultGhApiGet(endpoint) {
  const { stdout } = await execFileAsync("gh", ["api", "--method", "GET", endpoint], {
    shell: false,
    encoding: "utf8",
  });
  return JSON.parse(stdout);
}

function isStatusError(err, statusCode) {
  const text = `${err?.message ?? ""}\n${err?.stderr ?? ""}\n${err?.stdout ?? ""}`;
  return text.includes(`HTTP ${statusCode}`) || text.includes(`(${statusCode})`) || text.includes(`status ${statusCode}`);
}

function isBranchNotProtectedError(err) {
  const text = `${err?.message ?? ""}\n${err?.stderr ?? ""}\n${err?.stdout ?? ""}`;
  return isStatusError(err, 404) && text.toLowerCase().includes("branch not protected");
}

export async function collectRulesetData(repo, branch, ghApiGet = defaultGhApiGet) {
  const encodedBranch = encodeURIComponent(branch);
  const branchRules = await ghApiGet(`repos/${repo}/rules/branches/${encodedBranch}`);
  if (!Array.isArray(branchRules)) {
    throw new Error("Unexpected non-array response from rules/branches endpoint");
  }

  let rulesetsReadable = true;
  const rulesets = [];
  try {
    const summaryList = await ghApiGet(`repos/${repo}/rulesets`);
    if (!Array.isArray(summaryList)) {
      rulesetsReadable = false;
    } else {
      for (const item of summaryList) {
        if (!Number.isSafeInteger(item?.id) || item.id <= 0) {
          rulesetsReadable = false;
          continue;
        }
        try {
          const detail = await ghApiGet(`repos/${repo}/rulesets/${item.id}`);
          if (detail && typeof detail === "object") {
            rulesets.push(detail);
          } else {
            rulesetsReadable = false;
          }
        } catch (err) {
          if (isStatusError(err, 403)) {
            rulesetsReadable = false;
          } else {
            throw err;
          }
        }
      }
    }
  } catch (err) {
    if (isStatusError(err, 403)) {
      rulesetsReadable = false;
    } else {
      throw err;
    }
  }

  let branchProtection = null;
  let branchProtectionReadable = true;
  try {
    const bp = await ghApiGet(`repos/${repo}/branches/${encodedBranch}/protection`);
    if (bp && typeof bp === "object") {
      branchProtection = bp;
    }
  } catch (err) {
    if (isBranchNotProtectedError(err) || isStatusError(err, 404)) {
      branchProtection = null;
    } else if (isStatusError(err, 403)) {
      branchProtectionReadable = false;
    } else {
      throw err;
    }
  }

  return {
    branch,
    branchRules,
    rulesets,
    rulesetsReadable,
    branchProtection,
    branchProtectionReadable,
  };
}

export async function runRulesetEvidence({
  argv = process.argv.slice(2),
  ghApiGet = defaultGhApiGet,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid arguments";
    stderr.write(`Argument error: ${msg}\n`);
    return 2;
  }

  let data;
  try {
    data = await collectRulesetData(args.repo, args.branch, ghApiGet);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "gh api error";
    stderr.write(`GitHub API error: ${msg}\n`);
    return 2;
  }

  const report = evaluateRulesetEvidence(data);
  if (args.json) {
    stdout.write(`${JSON.stringify({ repo: args.repo, ...report }, null, 2)}\n`);
  } else {
    stdout.write(formatMarkdown(report, args.repo));
  }

  return report.status === "ENFORCED" ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = await runRulesetEvidence();
  process.exitCode = code;
}
