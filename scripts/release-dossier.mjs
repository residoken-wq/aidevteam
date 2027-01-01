#!/usr/bin/env node
/**
 * Generate a draft release dossier (`manifest.json` + `RELEASE_MANIFEST.md`) from read-only GitHub API data.
 * Usage:
 *   pnpm release:dossier --repo <owner/repo> --version X.Y.Z --sha <40hex> --prev-sha <40hex> --out <dir> \
 *     [--window "YYYY-MM-DD HH:MM" --expected-flags <A,B|none> --prev-version X.Y.Z --github-user-id <digits>] [--json]
 *
 * Security invariants:
 * - Read-only GitHub API via `gh api --method GET` using execFileSync with argv array (no shell).
 * - Git inspection via `git ls-tree` / `git show` / `git diff` using execFileSync with argv array (no shell).
 * - Validates `--window` against `policies/approval-policy.yaml` via `@aidevteam/db` policy loader and `--expected-flags` against `deploy/release.sh`.
 * - Never reads `.env` or secrets, never prints Authorization headers, never writes outside `--out` inside repo.
 * - Prints the advisory `evaluateGoNoGo` result (P10-05B). What this script cannot read is passed as unknown, so the draft
 *   is NO_GO; a human decides. The result never changes `manifest.json`, its digest, the commands or the exit code.
 * - Fails closed (`BLOCKED: ...`, exit 1, no files written) if `ci` or `build-image` is missing/unsuccessful or digests are missing/invalid.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  IMAGE_DIGEST_REF_RE,
  defaultGhApiGet,
  escapeUntrustedMarkdown,
  ghPaginate,
  validateOutDir,
  validateRepoArg,
  validateSemver,
  validateSha40,
} from "./lib/gh.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

const MERGE_PR_RE = /^Merge pull request #(\d+)\b/m;
const DETAILS_RUN_JOB_RE = /\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/;
const MIGRATION_NAME_RE = /^\d{4}_[a-z0-9_]+$/;
const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const WINDOW_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/;
const FLAG_NAME_RE = /^[A-Z][A-Z0-9_]*$/;
const GITHUB_USER_ID_RE = /^[1-9]\d{0,19}$/;
const SAFE_DEPLOY_SCRIPT_NAME_RE = /^[A-Za-z0-9._-]+$/;

async function importWorkspaceDist(pkgName, relDistPath, repoRoot) {
  try {
    return await import(pkgName);
  } catch {
    const primary = path.resolve(repoRoot, relDistPath);
    if (fs.existsSync(primary)) {
      return await import(`file://${primary.replace(/\\/g, "/")}`);
    }
    const fallback = path.resolve(DEFAULT_REPO_ROOT, relDistPath);
    if (repoRoot !== DEFAULT_REPO_ROOT && fs.existsSync(fallback)) {
      return await import(`file://${fallback.replace(/\\/g, "/")}`);
    }
    throw new Error(`${pkgName} is not built; run 'pnpm build:packages' first`);
  }
}

export async function loadReleaseManifestContracts(repoRoot = DEFAULT_REPO_ROOT) {
  const contracts = await importWorkspaceDist(
    "@aidevteam/contracts",
    "packages/contracts/dist/index.js",
    repoRoot,
  );
  const { parseReleaseManifest, computeReleaseManifestDigest, EFFECTIVE_POLICY_VERSION } = contracts;
  if (
    typeof parseReleaseManifest !== "function" ||
    typeof computeReleaseManifestDigest !== "function" ||
    typeof EFFECTIVE_POLICY_VERSION !== "string"
  ) {
    throw new Error("Missing release manifest exports from @aidevteam/contracts");
  }
  return { parseReleaseManifest, computeReleaseManifestDigest, EFFECTIVE_POLICY_VERSION };
}

/** Anchor parser and writer of `admin audit seal` (P1-08F). */
export async function loadAuditAnchorFormat(repoRoot = DEFAULT_REPO_ROOT) {
  const { parseAnchorFile, formatAnchorLine } = await importWorkspaceDist(
    "@aidevteam/db/dist/audit-seal-verify.js",
    "packages/db/dist/audit-seal-verify.js",
    repoRoot,
  );
  if (typeof parseAnchorFile !== "function" || typeof formatAnchorLine !== "function") {
    throw new Error("Missing audit anchor exports from @aidevteam/db; run 'pnpm build:packages' first");
  }
  return { parseAnchorFile, formatAnchorLine };
}

export async function loadGoNoGoEvaluator(repoRoot = DEFAULT_REPO_ROOT) {
  const contracts = await importWorkspaceDist("@aidevteam/contracts", "packages/contracts/dist/index.js", repoRoot);
  if (typeof contracts.evaluateGoNoGo !== "function") {
    throw new Error("Missing evaluateGoNoGo export from @aidevteam/contracts; run 'pnpm build:packages'");
  }
  return contracts.evaluateGoNoGo;
}

/** Placeholder trigger: the input schema has no "unknown" for high risk, and an empty list would mean "none found". */
export const HIGH_RISK_NOT_ASSESSED = "not_assessed_by_release_dossier";

/**
 * Builds the `evaluateGoNoGo` input from what the dossier really read. Everything else is null/false (P10-05B):
 * the registered digest, the opened train and the backup evidence are in the production DB/VPS, and high-risk triggers
 * and exceptions are human decisions.
 */
export function buildGoNoGoInput({
  manifest,
  manifestDigest,
  ciRunId,
  ciCheckRun,
  buildRunId,
  buildCheckRuns,
  prevMigrations,
  currMigrations,
  prevImages,
}) {
  const ci = [];
  const addRun = (workflow, runId, checkRuns) => {
    const shas = checkRuns.map((cr) => cr?.head_sha);
    // Without the SHA reported by GitHub the run is left out, so the evaluator reports `ci_missing`.
    if (shas.some((sha) => typeof sha !== "string")) return;
    const failed = checkRuns.find((cr) => cr.conclusion !== "success");
    ci.push({
      workflow,
      run_id: runId,
      head_sha: shas.find((sha) => sha !== manifest.target_sha) ?? manifest.target_sha,
      conclusion: (failed ?? checkRuns[0]).conclusion,
    });
  };
  addRun("ci", ciRunId, [ciCheckRun]);
  addRun("build-image", buildRunId, buildCheckRuns);

  const sameMigrations = [...new Set(prevMigrations)].sort().join() === [...new Set(currMigrations)].sort().join();
  return {
    manifest,
    manifest_digest_claimed: manifestDigest,
    registered_digest: null,
    ci,
    evidence: {
      // The generated plan names the images to go back to only when the previous build was readable.
      rollback_plan_present: Boolean(prevImages?.api && prevImages?.web),
      backup_plan_present: false,
      migrations_additive: sameMigrations ? true : null,
      high_risk_triggers: [HIGH_RISK_NOT_ASSESSED],
      high_risk_acknowledged: false,
    },
    exceptions: [],
    train: null,
  };
}

const GO_NO_GO_REASON_NOTES = {
  manifest_not_registered: "Script không đọc DB production nên không biết digest đã đăng ký chưa. Bước 1 (`release-prepare.sh`, mục A8) đăng ký manifest.",
  train_missing: "Script không đọc DB nên không biết release train đã mở chưa. `--window` chỉ là khung dự kiến.",
  backup_plan_missing: "Chưa có bằng chứng backup trước migrate. §7 chỉ là văn bản mẫu.",
  high_risk_not_acknowledged: "Script không phân loại rủi ro cao. Người duyệt đối chiếu danh mục trong policy và xác nhận.",
  migrations_unknown: "Danh sách migration thay đổi so với bản trước, script chưa kiểm tính additive. Chạy `pnpm migration:compat`.",
  rollback_plan_missing: "Không đọc được image của bản trước nên kế hoạch rollback ở §7 còn thiếu.",
};

export function describeGoNoGo(result) {
  return {
    ...result,
    advisory: true,
    missing: result.reasons.map((reason) => ({
      reason,
      note: GO_NO_GO_REASON_NOTES[reason] ?? "Xem `docs/operations/GO_NO_GO.md` §3.",
    })),
    not_evaluated: ["approval_uat", "approval_production"],
  };
}

function renderGoNoGoSection(goNoGo) {
  const rows =
    goNoGo.missing.length > 0
      ? goNoGo.missing.map(({ reason, note }) => `| \`${reason}\` | ${note} |`).join("\n")
      : "| (không có) | — |";
  return `
## 9. Go/No-Go (gợi ý, người quyết định)

Kết quả \`evaluateGoNoGo\` lúc soạn nháp: **\`${goNoGo.verdict}\`**

- Đây chỉ là gợi ý. Kết quả này **không** phải approval, không thay gate lúc deploy; Owner là người quyết định.
- Những gì script không đọc được đều tính là chưa có, nên \`NO_GO\` ở bản nháp là bình thường.
- Approval UAT và production: **chưa có** ở bản nháp. \`evaluateGoNoGo\` không xét approval; \`admin release gate\` kiểm approval production lúc deploy.

| Lý do / còn thiếu | Giải thích |
|---|---|
${rows}
`;
}

export async function loadReleasePolicyLoader(repoRoot = DEFAULT_REPO_ROOT) {
  const mod = await importWorkspaceDist(
    "@aidevteam/db",
    "packages/db/dist/policy-loader.js",
    repoRoot,
  );
  const { loadReleasePolicy, DEFAULT_APPROVAL_POLICY_RELATIVE_PATH } = mod;
  if (typeof loadReleasePolicy !== "function" || typeof DEFAULT_APPROVAL_POLICY_RELATIVE_PATH !== "string") {
    throw new Error("Missing policy loader exports from @aidevteam/db");
  }
  return { loadReleasePolicy, DEFAULT_APPROVAL_POLICY_RELATIVE_PATH };
}

function parseBashReadonlyArray(scriptText, arrayName, sourceLabel) {
  const re = new RegExp(`readonly\\s+-a\\s+${arrayName}=\\(([^)]*)\\)`, "m");
  const match = scriptText.match(re);
  if (!match) {
    throw new Error(`Could not find bash array ${arrayName} in ${sourceLabel}`);
  }
  const items = match[1]
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, ""))
    .join(" ")
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (items.length === 0) {
    throw new Error(`Empty bash array ${arrayName} in ${sourceLabel}`);
  }
  return items;
}

export function loadAllowedFeatureFlags(repoRoot = DEFAULT_REPO_ROOT) {
  const releaseShPath = path.resolve(repoRoot, "deploy/release.sh");
  if (!fs.existsSync(releaseShPath)) {
    throw new Error(`Missing deploy/release.sh at ${releaseShPath}`);
  }
  const text = fs.readFileSync(releaseShPath, "utf8");
  const flags = parseBashReadonlyArray(text, "FEATURE_FLAGS", "deploy/release.sh");
  for (const flag of flags) {
    if (!FLAG_NAME_RE.test(flag)) {
      throw new Error(`Invalid flag name in deploy/release.sh: ${flag}`);
    }
  }
  return flags;
}

export function loadComparableDeployScripts(repoRoot = DEFAULT_REPO_ROOT) {
  const prepareShPath = path.resolve(repoRoot, "deploy/release-prepare.sh");
  if (!fs.existsSync(prepareShPath)) {
    throw new Error(`Missing deploy/release-prepare.sh at ${prepareShPath}`);
  }
  const text = fs.readFileSync(prepareShPath, "utf8");
  const scripts = parseBashReadonlyArray(text, "OTHER_SCRIPTS", "deploy/release-prepare.sh");
  for (const name of scripts) {
    if (!SAFE_DEPLOY_SCRIPT_NAME_RE.test(name) || name === "." || name === "..") {
      throw new Error(`Invalid script name in deploy/release-prepare.sh: ${name}`);
    }
  }
  return scripts;
}

export function validateWindowArg(raw) {
  if (typeof raw !== "string") {
    throw new Error('Invalid --window value (expected "YYYY-MM-DD HH:MM")');
  }
  const match = WINDOW_RE.exec(raw);
  if (!match) {
    throw new Error(`Invalid --window format (expected "YYYY-MM-DD HH:MM"): ${raw}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw new Error(`Invalid --window calendar date: ${raw}`);
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() + 1 !== month || dt.getUTCDate() !== day) {
    throw new Error(`Invalid --window calendar date: ${raw}`);
  }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error(`Invalid --window time: ${raw}`);
  }

  return {
    raw,
    yearStr: match[1],
    monthStr: match[2],
    dayStr: match[3],
    hhmm: `${match[4]}:${match[5]}`,
    hour,
    minute,
  };
}

export function parseExpectedFlagsSyntax(raw) {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new Error("Invalid --expected-flags value (expected FLAG1,FLAG2 or none)");
  }
  if (raw === "none") {
    return { canonical: "none", flags: [] };
  }
  const parts = raw.split(",");
  for (const part of parts) {
    if (!FLAG_NAME_RE.test(part)) {
      throw new Error(`Invalid flag name in --expected-flags: ${String(part)}`);
    }
  }
  const uniqueSorted = [...new Set(parts)].sort();
  return { canonical: uniqueSorted.join(","), flags: uniqueSorted };
}

function subtractMinutesFromHhmm(hour, minute, deltaMinutes) {
  const total = (((hour * 60 + minute - deltaMinutes) % 1440) + 1440) % 1440;
  const h = String(Math.floor(total / 60)).padStart(2, "0");
  const m = String(total % 60).padStart(2, "0");
  return `${h}:${m}`;
}

export function parseDossierCliArgs(argv, { repoRoot = DEFAULT_REPO_ROOT, cwd = process.cwd() } = {}) {
  let repo = null;
  let version = null;
  let sha = null;
  let prevSha = null;
  let outArg = null;
  let json = false;
  let windowRaw = null;
  let expectedFlagsRaw = null;
  let prevVersion = null;
  let githubUserId = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--repo") {
      if (i + 1 >= argv.length || repo !== null) throw new Error("Missing or duplicate --repo argument");
      repo = validateRepoArg(argv[++i]);
    } else if (arg === "--version") {
      if (i + 1 >= argv.length || version !== null) throw new Error("Missing or duplicate --version argument");
      version = validateSemver(argv[++i]);
    } else if (arg === "--sha") {
      if (i + 1 >= argv.length || sha !== null) throw new Error("Missing or duplicate --sha argument");
      sha = validateSha40(argv[++i], "--sha");
    } else if (arg === "--prev-sha") {
      if (i + 1 >= argv.length || prevSha !== null) throw new Error("Missing or duplicate --prev-sha argument");
      prevSha = validateSha40(argv[++i], "--prev-sha");
    } else if (arg === "--out") {
      if (i + 1 >= argv.length || outArg !== null) throw new Error("Missing or duplicate --out argument");
      outArg = argv[++i];
    } else if (arg === "--window") {
      if (i + 1 >= argv.length || windowRaw !== null) throw new Error("Missing or duplicate --window argument");
      windowRaw = argv[++i];
    } else if (arg === "--expected-flags") {
      if (i + 1 >= argv.length || expectedFlagsRaw !== null) {
        throw new Error("Missing or duplicate --expected-flags argument");
      }
      expectedFlagsRaw = argv[++i];
    } else if (arg === "--prev-version") {
      if (i + 1 >= argv.length || prevVersion !== null) {
        throw new Error("Missing or duplicate --prev-version argument");
      }
      prevVersion = argv[++i];
    } else if (arg === "--github-user-id") {
      if (i + 1 >= argv.length || githubUserId !== null) {
        throw new Error("Missing or duplicate --github-user-id argument");
      }
      githubUserId = argv[++i];
    } else {
      throw new Error(`Unknown or unexpected argument: ${arg}`);
    }
  }

  if (!repo) throw new Error("--repo <owner/repo> is required");
  if (!version) throw new Error("--version X.Y.Z is required");
  if (!sha) throw new Error("--sha <40hex> is required");
  if (!prevSha) throw new Error("--prev-sha <40hex> is required");
  const outDir = validateOutDir(outArg, repoRoot, cwd);

  const providedOperatorArgs = [windowRaw, expectedFlagsRaw, prevVersion, githubUserId].filter(
    (v) => v !== null,
  ).length;
  if (providedOperatorArgs > 0 && providedOperatorArgs < 4) {
    throw new Error(
      "--window, --expected-flags, --prev-version, and --github-user-id must all be provided together or omitted together",
    );
  }

  let operatorOptions = null;
  if (providedOperatorArgs === 4) {
    const windowInfo = validateWindowArg(windowRaw);
    const expectedFlags = parseExpectedFlagsSyntax(expectedFlagsRaw);
    try {
      validateSemver(prevVersion);
    } catch {
      throw new Error(`Invalid --prev-version value (expected X.Y.Z): ${String(prevVersion)}`);
    }
    if (prevVersion === version) {
      throw new Error(`Invalid --prev-version: must differ from --version (${version})`);
    }
    if (!GITHUB_USER_ID_RE.test(githubUserId)) {
      throw new Error(`Invalid --github-user-id value (expected positive integer digits): ${String(githubUserId)}`);
    }
    operatorOptions = {
      window: windowInfo,
      expectedFlags,
      prevVersion,
      githubUserId,
    };
  }

  return { repo, version, sha, prevSha, outDir, json, operatorOptions };
}

function selectLatestCheckRunsByName(checkRuns) {
  const byName = new Map();
  for (const cr of checkRuns) {
    if (!cr || cr.app?.slug !== "github-actions" || typeof cr.name !== "string") continue;
    const prev = byName.get(cr.name);
    if (!prev) {
      byName.set(cr.name, cr);
      continue;
    }
    const prevId = typeof prev.id === "number" ? prev.id : -1;
    const currId = typeof cr.id === "number" ? cr.id : -1;
    if (currId >= prevId) {
      byName.set(cr.name, cr);
    }
  }
  return byName;
}

function extractRunAndJobId(checkRun) {
  const urlCandidate = checkRun?.details_url || checkRun?.html_url || "";
  const match = typeof urlCandidate === "string" ? urlCandidate.match(DETAILS_RUN_JOB_RE) : null;
  const runId = match ? match[1] : null;
  const jobId = match?.[2] ?? (checkRun?.id != null ? String(checkRun.id) : null);
  return { runId, jobId };
}

async function resolveRunIdFromWorkflowRuns(ghApiGet, repo, sha, checkRun, workflowName) {
  const { runId } = extractRunAndJobId(checkRun);
  if (runId) return runId;

  const runs = await ghPaginate(ghApiGet, `repos/${repo}/actions/runs?head_sha=${sha}`, "workflow_runs");
  const suiteId = checkRun?.check_suite?.id;
  const matched =
    runs.find((r) => suiteId != null && r?.check_suite_id === suiteId) ??
    runs.find((r) => r?.name === workflowName);
  return matched?.id != null ? String(matched.id) : null;
}

export function extractImageRefFromLog(logText, app) {
  if (typeof logText !== "string" || logText.length === 0) return null;
  const clean = logText.replace(ANSI_ESCAPE_RE, "");

  // 1. Summary table pull line produced by build-image.yml
  const pullRowRe = new RegExp(`\\|\\s*pull\\s*\\|\\s*\`?(ghcr\\.io/[a-z0-9-]+/aidevteam-${app}@sha256:[0-9a-f]{64})\`?`);
  const pullMatch = clean.match(pullRowRe);
  if (pullMatch && IMAGE_DIGEST_REF_RE.test(pullMatch[1])) {
    return pullMatch[1];
  }

  // 2. Direct canonical image@sha256 ref in log
  const directRe = new RegExp(`\\b(ghcr\\.io/[a-z0-9-]+/aidevteam-${app}@sha256:[0-9a-f]{64})\\b`);
  const directMatch = clean.match(directRe);
  if (directMatch && IMAGE_DIGEST_REF_RE.test(directMatch[1])) {
    return directMatch[1];
  }

  // 3. Summary table separate image + digest rows
  const imageRowRe = new RegExp(`\\|\\s*image\\s*\\|\\s*\`?(ghcr\\.io/[a-z0-9-]+/aidevteam-${app})\`?`);
  const digestRowRe = /\|\s*digest\s*\|\s*`?(sha256:[0-9a-f]{64})`?/;
  const imgMatch = clean.match(imageRowRe);
  const digMatch = clean.match(digestRowRe);
  if (imgMatch && digMatch) {
    const candidate = `${imgMatch[1]}@${digMatch[1]}`;
    if (IMAGE_DIGEST_REF_RE.test(candidate)) return candidate;
  }

  // 4. BuildKit pushing manifest line with tag + @sha256
  const pushRe = new RegExp(
    `pushing manifest for (ghcr\\.io/[a-z0-9-]+/aidevteam-${app}):[^\\s@]+@(sha256:[0-9a-f]{64})`,
    "g",
  );
  let lastPushCandidate = null;
  for (const m of clean.matchAll(pushRe)) {
    const candidate = `${m[1]}@${m[2]}`;
    if (IMAGE_DIGEST_REF_RE.test(candidate)) {
      lastPushCandidate = candidate;
    }
  }
  return lastPushCandidate;
}

export function defaultListMigrationsAtSha(sha, repoRoot = DEFAULT_REPO_ROOT) {
  validateSha40(sha, "sha");
  const out = execFileSync(
    "git",
    ["ls-tree", "-r", "--name-only", sha, "--", "packages/db/migrations"],
    { shell: false, encoding: "utf8", cwd: repoRoot },
  );
  const names = [];
  for (const line of out.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.endsWith(".up.sql")) continue;
    const base = path.posix.basename(trimmed, ".up.sql");
    if (MIGRATION_NAME_RE.test(base)) {
      names.push(base);
    }
  }
  return names;
}

export function defaultGetReleaseShSha256(repoRoot = DEFAULT_REPO_ROOT) {
  const blob = execFileSync("git", ["show", "origin/main:deploy/release.sh"], {
    shell: false,
    encoding: null,
    cwd: repoRoot,
    maxBuffer: 4 * 1024 * 1024,
  });
  return crypto.createHash("sha256").update(blob).digest("hex");
}

/** release-prepare.sh installs scripts from `main`, not from the release target, so compare with origin/main. */
export function defaultListChangedDeployScripts(prevSha, repoRoot = DEFAULT_REPO_ROOT, currentRef = "origin/main") {
  validateSha40(prevSha, "--prev-sha");
  const comparableScripts = loadComparableDeployScripts(repoRoot);
  const paths = comparableScripts.map((name) => `deploy/${name}`);
  const out = execFileSync(
    "git",
    ["diff", "--name-only", prevSha, currentRef, "--", ...paths],
    { shell: false, encoding: "utf8", cwd: repoRoot },
  );
  const changedSet = new Set(
    out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((relPath) => path.posix.basename(relPath)),
  );
  return comparableScripts.filter((name) => changedSet.has(name));
}

export function computeNewMigrations(prevList, currList) {
  const prevSet = new Set(prevList);
  return [...new Set(currList.filter((m) => !prevSet.has(m)))].sort();
}

async function fetchComparePrs(ghApiGet, repo, prevSha, sha) {
  const prMap = new Map();
  let page = 1;
  while (page <= 20) {
    const data = await ghApiGet(`repos/${repo}/compare/${prevSha}...${sha}?per_page=100&page=${page}`);
    const commits = Array.isArray(data?.commits) ? data.commits : [];
    for (const c of commits) {
      const msg = c?.commit?.message ?? c?.message ?? "";
      const m = typeof msg === "string" ? msg.match(MERGE_PR_RE) : null;
      if (m) {
        const prNum = Number(m[1]);
        if (Number.isSafeInteger(prNum) && prNum > 0 && !prMap.has(prNum)) {
          const subject = msg.split(/\r?\n/).slice(1).find((l) => l.trim().length > 0)?.trim() ?? msg.split(/\r?\n/)[0];
          const date = typeof c?.commit?.committer?.date === "string" ? c.commit.committer.date.slice(0, 10) : "UNVERIFIED";
          prMap.set(prNum, { number: prNum, date, summary: subject });
        }
      }
    }
    if (commits.length < 100 || (typeof data?.total_commits === "number" && page * 100 >= data.total_commits)) {
      break;
    }
    page++;
  }
  const numbers = [...prMap.keys()].sort((a, b) => a - b);
  return { numbers, details: numbers.map((n) => prMap.get(n)) };
}

async function tryLookupPrevImages(ghApiGet, repo, prevSha) {
  try {
    const checkRuns = await ghPaginate(ghApiGet, `repos/${repo}/commits/${prevSha}/check-runs`, "check_runs");
    const byName = selectLatestCheckRunsByName(checkRuns);
    const apiCr = byName.get("build (api)");
    const webCr = byName.get("build (web)");
    if (
      apiCr?.status !== "completed" ||
      apiCr?.conclusion !== "success" ||
      webCr?.status !== "completed" ||
      webCr?.conclusion !== "success"
    ) {
      return null;
    }
    const apiJobId = extractRunAndJobId(apiCr).jobId;
    const webJobId = extractRunAndJobId(webCr).jobId;
    if (!apiJobId || !webJobId) return null;
    const [apiLog, webLog] = await Promise.all([
      ghApiGet(`repos/${repo}/actions/jobs/${apiJobId}/logs`, { raw: true }),
      ghApiGet(`repos/${repo}/actions/jobs/${webJobId}/logs`, { raw: true }),
    ]);
    const apiRef = extractImageRefFromLog(apiLog, "api");
    const webRef = extractImageRefFromLog(webLog, "web");
    if (!apiRef || !webRef) return null;
    return { api: apiRef, web: webRef };
  } catch {
    return null;
  }
}

function buildRollbackPlan(prevSha, prevImages) {
  const apiText = prevImages?.api ?? "CHƯA CẤU HÌNH";
  const webText = prevImages?.web ?? "CHƯA CẤU HÌNH";
  return [
    `1. Backup DB trước khi migrate bằng /opt/aidevteam/backup.sh và ghi checksum.`,
    `2. Nếu health check fail khi deploy, deploy.sh tự quay container về release.prev.env; DB vẫn ở migration mới, Owner quyết định tiếp theo mục 3.`,
    `3. Rollback chủ động về ${prevSha} (api: ${apiText}; web: ${webText}): theo docs/operations/ROLLBACK_WITH_DB_RESTORE.md (dừng ghi, khôi phục backup trước migrate vào DB rỗng, trỏ app sang DB đó, rồi chạy lại image cũ).`,
    `4. Không chạy migrate down trên production; nếu lỗi dữ liệu, khôi phục backup bằng restore.sh vào DB rỗng.`,
  ].join("\n");
}

function renderSection6({ prevShort, version, policyVersion, jsonDigest, operatorCommands }) {
  if (!operatorCommands) {
    return `## 6. Biện pháp bù / ghi chú policy

- Policy đang hiệu lực: \`${policyVersion}\`. Nếu có ngoại lệ hoặc biện pháp bù (như D-2026-12-02-03), ghi rõ trước khi trình Owner duyệt.
- Mục approval: *(để trống — chỉ Owner duyệt qua comment \`/approve-*\` trên PR)*.`;
  }

  const {
    window,
    earliestHhmm,
    ttlMinutes,
    expectedFlagsArg,
    prevVersion,
    githubUserId,
    manifestRelPath,
    manifestSha256,
    releaseShSha256,
    changedDeployScripts,
  } = operatorCommands;

  const changedScriptsNote =
    changedDeployScripts.length > 0
      ? `Script trên \`main\` đổi từ \`${prevShort}\` (trong danh sách so sánh của \`release-prepare.sh\`): ${changedDeployScripts.map((f) => `\`${f}\``).join(", ")}. \`--install-changed-scripts\` là bắt buộc.`
      : `Các script deploy trong danh sách so sánh của \`release-prepare.sh\` trên \`main\` không đổi từ \`${prevShort}\`.`;
  const installChangedFlag = changedDeployScripts.length > 0 ? " --install-changed-scripts" : "";
  const step1Cmd = [
    "/opt/aidevteam/release-prepare.sh",
    `--manifest-path ${manifestRelPath}`,
    `--manifest-sha256 ${manifestSha256}`,
    `--release-sh-sha256 ${releaseShSha256}`,
    `--manifest-digest ${jsonDigest}`,
    `--expected-flags ${expectedFlagsArg}`,
    `--prev-env /etc/aidevteam/release-${prevVersion}.env`,
    `--not-before "${window.raw}"`,
    `--github-user-id ${githubUserId}${installChangedFlag}`,
  ].join(" ");

  return `## 6. Biện pháp bù / ghi chú policy

- Policy đang hiệu lực: \`${policyVersion}\`. Lô này dùng khung \`${window.hhmm}\` ngày ${window.dayStr}/${window.monthStr}/${window.yearStr}. Nếu có ngoại lệ hoặc biện pháp bù (như D-2026-12-02-03), ghi rõ trước khi trình Owner duyệt.

### 6.1 Trước bước 1

- Merge PR hồ sơ này vào \`main\` trước. A1 dừng nếu \`main\` chưa có \`${manifestRelPath}\`.
- Không merge PR nào đổi \`deploy/**\` vào \`main\` cho tới khi deploy xong; nếu \`deploy/**\` thay đổi trên \`main\` trước bước 1, phải kiểm tra và cập nhật lại \`--release-sh-sha256\` của \`deploy/release.sh\` tại \`origin/main\`.
- Đảm bảo cờ đang bật trong app.env khớp \`--expected-flags ${expectedFlagsArg}\` (A5 dừng nếu khác).

### 6.2 Bước 1: chuẩn bị

${changedScriptsNote} Chạy bằng user thường, không \`sudo\`:

\`\`\`bash
${step1Cmd}
\`\`\`

### 6.3 Bước 2: Owner duyệt

Sau khi bước 1 xong, Owner comment đúng một dòng trên **PR của hồ sơ này**, không sửa sau khi gửi. Approval có hiệu lực ${ttlMinutes} phút:

\`\`\`text
/approve-production ${jsonDigest}
\`\`\`

### 6.4 Bước 3: deploy (từ ${earliestHhmm})

\`\`\`bash
/opt/aidevteam/release-run.sh --version ${version} --approval-ref <URL comment ở bước 2>
\`\`\`

### 6.5 UAT sau deploy (dữ liệu giả)

1. *(Claude/Owner điền các ca UAT cụ thể trước khi trình duyệt)*

Chỉ comment \`/approve-uat ${jsonDigest}\` **sau khi** làm xong các ca trên.

- Mục approval: *(để trống — chỉ Owner duyệt qua comment \`/approve-*\` trên PR)*.`;
}

function renderReleaseManifestMarkdown({
  repo,
  version,
  sha,
  prevSha,
  prevImages,
  apiImageRef,
  webImageRef,
  ciRun,
  buildRun,
  mainGuardRun,
  prDetails,
  migrations,
  rollbackPlan,
  jsonDigest,
  policyVersion,
  goNoGo,
  operatorCommands = null,
}) {
  const prevShort = prevSha.slice(0, 7);
  const prevApiText = prevImages?.api ? `\`${prevImages.api}\`` : "`CHƯA CẤU HÌNH`";
  const prevWebText = prevImages?.web ? `\`${prevImages.web}\`` : "`CHƯA CẤU HÌNH`";

  const pipelineIdParts = [`\`${ciRun.runId}\` (ci)`, `\`${buildRun.runId}\` (build-image)`];
  if (mainGuardRun) pipelineIdParts.push(`\`${mainGuardRun.runId}\` (main-guard)`);

  const prRows =
    prDetails.length > 0
      ? prDetails
          .map((pr) => `| #${pr.number} | ${escapeUntrustedMarkdown(pr.date)} | ${escapeUntrustedMarkdown(pr.summary)} |`)
          .join("\n")
      : "| — | — | Không có PR merge trong khoảng commit này |";

  const ciRows = [
    `| \`ci\` | ${ciRun.runId} | ${ciRun.status} / ${ciRun.conclusion} |`,
    `| \`build-image\` (\`build (api)\`, \`build (web)\`) | ${buildRun.runId} | ${buildRun.status} / ${buildRun.conclusion} |`,
  ];
  if (mainGuardRun) {
    ciRows.push(`| \`main-guard\` | ${mainGuardRun.runId} | ${mainGuardRun.status} / ${mainGuardRun.conclusion} |`);
  }

  const migrationRows =
    migrations.length > 0
      ? migrations.map((m) => `| \`${m}\` | — | — |`).join("\n")
      : "| (không có) | — | — |";

  return `# Release ${version}: Release manifest

> **Trạng thái: \`DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT\`** · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment \`/approve-production <digest>\` trên PR chứa manifest này (CLAUDE.md §5.5). Đổi SHA, image hay manifest thì approval hết hiệu lực.
> File này không chứa giá trị secret nào.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | \`${version}\` | — |
| Thời điểm production dự kiến | \`CHƯA CẤU HÌNH\` | Chờ Owner xác nhận |
| Repo | \`${repo}\` | — |
| \`target_sha\` | \`${sha}\` | DRAFT |
| Image api | \`${apiImageRef}\` | build-image run ${buildRun.runId} |
| Image web | \`${webImageRef}\` | build-image run ${buildRun.runId} |
| \`pipeline_run_id\` | ${pipelineIdParts.join(" · ")} | Từ GitHub API |
| \`release_manifest_digest\` | \`${jsonDigest}\` | \`computeReleaseManifestDigest\` (digest JSON chuẩn hoá) |
| Bản trước (để rollback) | \`${prevSha}\` (\`${prevShort}\`), api ${prevApiText}, web ${prevWebText} | Bản để rollback |
| Policy áp dụng | Release Policy v${policyVersion} | — |

## 2. Phạm vi: những gì thay đổi so với \`${prevShort}\`

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| Cần Claude/Owner điền | Tóm tắt phạm vi thay đổi giữa \`${prevShort}\` và \`${sha.slice(0, 7)}\` | \`CHƯA CẤU HÌNH\` |

## 3. PR merge từ \`${prevShort}\` tới \`target_sha\`

| PR | Ngày | Nội dung |
|---|---|---|
${prRows}

- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên \`target_sha\`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
${ciRows.join("\n")}

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
${migrationRows}

${renderSection6({ prevShort, version, policyVersion, jsonDigest, operatorCommands })}

## 7. Kế hoạch rollback

${rollbackPlan}

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest của \`manifest.json\` chuẩn hoá (\`computeReleaseManifestDigest\`):

\`\`\`text
${jsonDigest}
\`\`\`
${renderGoNoGoSection(goNoGo)}`;
}

export async function runReleaseDossier({
  argv = process.argv.slice(2),
  repoRoot = DEFAULT_REPO_ROOT,
  cwd = process.cwd(),
  ghApiGet = defaultGhApiGet,
  listMigrationsAtSha = defaultListMigrationsAtSha,
  getReleaseShSha256 = defaultGetReleaseShSha256,
  listChangedDeployScripts = defaultListChangedDeployScripts,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  let args;
  try {
    args = parseDossierCliArgs(argv, { repoRoot, cwd });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid arguments";
    stderr.write(`Argument error: ${msg}\n`);
    return 2;
  }

  let loadedPolicy = null;
  if (args.operatorOptions) {
    let policyLoader;
    try {
      policyLoader = await loadReleasePolicyLoader(repoRoot);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to load policy loader";
      stderr.write(`Policy error: ${msg}\n`);
      return 1;
    }

    const policyPath = path.resolve(repoRoot, policyLoader.DEFAULT_APPROVAL_POLICY_RELATIVE_PATH);
    const policyRes = policyLoader.loadReleasePolicy({ filePath: policyPath });
    if (!policyRes.ok) {
      stderr.write(`Policy error: ${policyRes.message}\n`);
      return 1;
    }
    loadedPolicy = policyRes.policy;

    const allowedWindows = loadedPolicy.release_train?.execution_windows_local ?? [];
    if (!allowedWindows.includes(args.operatorOptions.window.hhmm)) {
      stderr.write(
        `Argument error: Invalid --window time "${args.operatorOptions.window.hhmm}": must be one of policy release_train.execution_windows_local (${allowedWindows.join(", ")})\n`,
      );
      return 2;
    }

    let allowedFlags;
    try {
      allowedFlags = loadAllowedFeatureFlags(repoRoot);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to load feature flag allowlist";
      stderr.write(`Config error: ${msg}\n`);
      return 1;
    }
    const allowedFlagSet = new Set(allowedFlags);
    for (const flag of args.operatorOptions.expectedFlags.flags) {
      if (!allowedFlagSet.has(flag)) {
        stderr.write(`Argument error: Unknown flag in --expected-flags (not in deploy/release.sh allowlist): ${flag}\n`);
        return 2;
      }
    }
  }

  const block = (workflow, reason) => {
    stderr.write(`BLOCKED: ${workflow} ${reason}\n`);
    return 1;
  };

  let contracts;
  let evaluateGoNoGo;
  try {
    contracts = await loadReleaseManifestContracts(repoRoot);
    evaluateGoNoGo = await loadGoNoGoEvaluator(repoRoot);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to load contracts";
    stderr.write(`Contract error: ${msg}\n`);
    return 1;
  }

  let rawCheckRuns;
  try {
    rawCheckRuns = await ghPaginate(
      ghApiGet,
      `repos/${args.repo}/commits/${args.sha}/check-runs`,
      "check_runs",
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "gh api error";
    stderr.write(`GitHub API error: ${msg}\n`);
    return 1;
  }

  const byName = selectLatestCheckRunsByName(rawCheckRuns);

  const ciCr = byName.get("ci");
  if (!ciCr) return block("ci", "missing");
  if (ciCr.status !== "completed") return block("ci", ciCr.status ?? "incomplete");
  if (ciCr.conclusion !== "success") return block("ci", ciCr.conclusion ?? "unknown");

  const discoverCr = byName.get("discover");
  if (discoverCr && (discoverCr.status !== "completed" || discoverCr.conclusion !== "success")) {
    return block("build-image", discoverCr.conclusion ?? discoverCr.status ?? "unknown");
  }

  const buildApiCr = byName.get("build (api)");
  const buildWebCr = byName.get("build (web)");
  if (!buildApiCr || !buildWebCr) {
    const fallbackBuildCr = byName.get("build-image");
    if (fallbackBuildCr && fallbackBuildCr.conclusion && fallbackBuildCr.conclusion !== "success") {
      return block("build-image", fallbackBuildCr.conclusion);
    }
    return block("build-image", "missing");
  }
  if (buildApiCr.status !== "completed") return block("build-image", buildApiCr.status ?? "incomplete");
  if (buildApiCr.conclusion !== "success") return block("build-image", buildApiCr.conclusion ?? "unknown");
  if (buildWebCr.status !== "completed") return block("build-image", buildWebCr.status ?? "incomplete");
  if (buildWebCr.conclusion !== "success") return block("build-image", buildWebCr.conclusion ?? "unknown");

  const ciRunId = await resolveRunIdFromWorkflowRuns(ghApiGet, args.repo, args.sha, ciCr, "ci");
  const buildRunId = await resolveRunIdFromWorkflowRuns(ghApiGet, args.repo, args.sha, buildApiCr, "build-image");
  if (!ciRunId || !/^\d{1,20}$/.test(ciRunId)) return block("ci", "missing_run_id");
  if (!buildRunId || !/^\d{1,20}$/.test(buildRunId)) return block("build-image", "missing_run_id");

  const mainGuardCr = byName.get("main-guard");
  let mainGuardRun = null;
  if (mainGuardCr && mainGuardCr.status === "completed" && mainGuardCr.conclusion === "success") {
    const mgRunId = await resolveRunIdFromWorkflowRuns(ghApiGet, args.repo, args.sha, mainGuardCr, "main-guard");
    if (mgRunId && /^\d{1,20}$/.test(mgRunId)) {
      mainGuardRun = { runId: mgRunId, status: mainGuardCr.status, conclusion: mainGuardCr.conclusion };
    }
  }

  const apiJobId = extractRunAndJobId(buildApiCr).jobId;
  const webJobId = extractRunAndJobId(buildWebCr).jobId;
  if (!apiJobId || !webJobId) return block("build-image", "missing_job_id");

  let apiLog;
  let webLog;
  try {
    [apiLog, webLog] = await Promise.all([
      ghApiGet(`repos/${args.repo}/actions/jobs/${apiJobId}/logs`, { raw: true }),
      ghApiGet(`repos/${args.repo}/actions/jobs/${webJobId}/logs`, { raw: true }),
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "failed to fetch job logs";
    return block("build-image", `log_error (${msg})`);
  }

  const apiImageRef = extractImageRefFromLog(apiLog, "api");
  if (!apiImageRef) return block("build-image", "missing_or_invalid_digest_api");
  const webImageRef = extractImageRefFromLog(webLog, "web");
  if (!webImageRef) return block("build-image", "missing_or_invalid_digest_web");

  let compareData;
  try {
    compareData = await fetchComparePrs(ghApiGet, args.repo, args.prevSha, args.sha);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "compare error";
    stderr.write(`GitHub API error: ${msg}\n`);
    return 1;
  }

  let migrations;
  let prevMigrations;
  let currMigrations;
  try {
    prevMigrations = listMigrationsAtSha(args.prevSha, repoRoot);
    currMigrations = listMigrationsAtSha(args.sha, repoRoot);
    migrations = computeNewMigrations(prevMigrations, currMigrations);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "git ls-tree error";
    stderr.write(`Git error: ${msg}\n`);
    return 1;
  }

  const prevImages = await tryLookupPrevImages(ghApiGet, args.repo, args.prevSha);
  const rollbackPlan = buildRollbackPlan(args.prevSha, prevImages);

  const projectSlug = args.repo
    .split("/")[1]
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/^-+/, "")
    .slice(0, 63);

  const pipelineRuns = [
    { workflow: "ci", run_id: ciRunId },
    { workflow: "build-image", run_id: buildRunId },
  ];
  if (mainGuardRun) {
    pipelineRuns.push({ workflow: "main-guard", run_id: mainGuardRun.runId });
  }

  const manifestInput = {
    manifest_version: 1,
    project_slug: projectSlug,
    release_version: args.version,
    kind: "release_train",
    target_sha: args.sha,
    images: [
      { name: "api", ref: apiImageRef },
      { name: "web", ref: webImageRef },
    ],
    pipeline_runs: pipelineRuns,
    pull_requests: compareData.numbers,
    migrations,
    rollback_plan: rollbackPlan,
    policy_version: contracts.EFFECTIVE_POLICY_VERSION,
  };

  const parsed = contracts.parseReleaseManifest(manifestInput);
  if (!parsed.ok) {
    stderr.write(`BLOCKED: manifest_invalid (${parsed.issues.join(", ")})\n`);
    return 1;
  }

  const jsonDigest = contracts.computeReleaseManifestDigest(parsed.manifest);
  const manifestJsonText = `${JSON.stringify(parsed.manifest, null, 2)}\n`;
  const manifestJsonBytes = Buffer.from(manifestJsonText, "utf8");

  const goNoGo = describeGoNoGo(
    evaluateGoNoGo(
      buildGoNoGoInput({
        manifest: parsed.manifest,
        manifestDigest: jsonDigest,
        ciRunId,
        ciCheckRun: ciCr,
        buildRunId,
        buildCheckRuns: [buildApiCr, buildWebCr],
        prevMigrations,
        currMigrations,
        prevImages,
      }),
    ),
  );

  let operatorCommands = null;
  if (args.operatorOptions && loadedPolicy) {
    const manifestSha256 = crypto.createHash("sha256").update(manifestJsonBytes).digest("hex");
    let releaseShSha256;
    let changedDeployScripts;
    try {
      releaseShSha256 = getReleaseShSha256(repoRoot);
      if (typeof releaseShSha256 !== "string" || !/^[0-9a-f]{64}$/.test(releaseShSha256)) {
        throw new Error(`Invalid deploy/release.sh sha256: ${String(releaseShSha256)}`);
      }
      changedDeployScripts = listChangedDeployScripts(args.prevSha, repoRoot);
      if (!Array.isArray(changedDeployScripts)) {
        throw new Error("listChangedDeployScripts must return an array of filenames");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "git inspection error";
      stderr.write(`Git error: ${msg}\n`);
      return 1;
    }

    const toleranceMinutes = loadedPolicy.release_train?.early_deploy_tolerance_minutes;
    const ttlMinutes = loadedPolicy.approval_record?.ttl_minutes;
    if (!Number.isInteger(toleranceMinutes) || !Number.isInteger(ttlMinutes)) {
      stderr.write("Policy error: early_deploy_tolerance_minutes and ttl_minutes must be configured\n");
      return 1;
    }
    const earliestHhmm = subtractMinutesFromHhmm(
      args.operatorOptions.window.hour,
      args.operatorOptions.window.minute,
      toleranceMinutes,
    );
    const manifestRelPath = path
      .relative(path.resolve(repoRoot), path.join(args.outDir, "manifest.json"))
      .replace(/\\/g, "/");

    operatorCommands = {
      window: args.operatorOptions.window,
      earliestHhmm,
      ttlMinutes,
      expectedFlagsArg: args.operatorOptions.expectedFlags.canonical,
      prevVersion: args.operatorOptions.prevVersion,
      githubUserId: args.operatorOptions.githubUserId,
      manifestRelPath,
      manifestSha256,
      releaseShSha256,
      changedDeployScripts,
    };
  }

  const mdContent = renderReleaseManifestMarkdown({
    repo: args.repo,
    version: args.version,
    sha: args.sha,
    prevSha: args.prevSha,
    prevImages,
    apiImageRef,
    webImageRef,
    ciRun: { runId: ciRunId, status: ciCr.status, conclusion: ciCr.conclusion },
    buildRun: { runId: buildRunId, status: buildApiCr.status, conclusion: buildApiCr.conclusion },
    mainGuardRun,
    prDetails: compareData.details,
    migrations,
    rollbackPlan,
    jsonDigest,
    policyVersion: contracts.EFFECTIVE_POLICY_VERSION,
    goNoGo,
    operatorCommands,
  });
  const manifestDigest = jsonDigest;

  fs.mkdirSync(args.outDir, { recursive: true });
  const manifestJsonPath = path.join(args.outDir, "manifest.json");
  const manifestMdPath = path.join(args.outDir, "RELEASE_MANIFEST.md");
  fs.writeFileSync(manifestJsonPath, manifestJsonBytes);
  fs.writeFileSync(manifestMdPath, mdContent, "utf8");

  if (args.json) {
    stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          repo: args.repo,
          version: args.version,
          sha: args.sha,
          prev_sha: args.prevSha,
          out_dir: args.outDir,
          manifest_digest: manifestDigest,
          json_digest: jsonDigest,
          images: parsed.manifest.images,
          pipeline_runs: parsed.manifest.pipeline_runs,
          pull_requests: parsed.manifest.pull_requests,
          migrations: parsed.manifest.migrations,
          go_no_go: goNoGo,
          files: {
            manifest_json: manifestJsonPath,
            release_manifest_md: manifestMdPath,
          },
        },
        null,
        2,
      )}\n`,
    );
  } else {
    stdout.write(`Wrote ${manifestJsonPath}\n`);
    stdout.write(`Wrote ${manifestMdPath}\n`);
    stdout.write(`go_no_go=${goNoGo.verdict} (advisory, a human decides)\n`);
    for (const { reason } of goNoGo.missing) {
      stdout.write(`go_no_go_reason=${reason}\n`);
    }
    stdout.write(`manifest_digest=${manifestDigest} json_digest=${jsonDigest}\n`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const code = await runReleaseDossier();
  process.exitCode = code;
}
