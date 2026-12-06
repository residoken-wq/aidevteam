#!/usr/bin/env node
/**
 * Generate a draft release dossier (`manifest.json` + `RELEASE_MANIFEST.md`) from read-only GitHub API data.
 * Usage:
 *   pnpm release:dossier --repo <owner/repo> --version X.Y.Z --sha <40hex> --prev-sha <40hex> --out <dir> [--json]
 *
 * Security invariants:
 * - Read-only GitHub API via `gh api --method GET` using execFileSync with argv array (no shell).
 * - Git inspection via `git ls-tree` using execFileSync with argv array (no shell).
 * - Never reads `.env` or secrets, never prints Authorization headers, never writes outside `--out` inside repo.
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

export async function loadReleaseManifestContracts(repoRoot = DEFAULT_REPO_ROOT) {
  let contracts;
  try {
    contracts = await import("@aidevteam/contracts");
  } catch {
    const distPath = path.resolve(repoRoot, "packages/contracts/dist/index.js");
    if (!fs.existsSync(distPath)) {
      throw new Error("@aidevteam/contracts is not built; run 'pnpm build:packages' first");
    }
    contracts = await import(`file://${distPath.replace(/\\/g, "/")}`);
  }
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

export function parseDossierCliArgs(argv, { repoRoot = DEFAULT_REPO_ROOT, cwd = process.cwd() } = {}) {
  let repo = null;
  let version = null;
  let sha = null;
  let prevSha = null;
  let outArg = null;
  let json = false;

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
    } else {
      throw new Error(`Unknown or unexpected argument: ${arg}`);
    }
  }

  if (!repo) throw new Error("--repo <owner/repo> is required");
  if (!version) throw new Error("--version X.Y.Z is required");
  if (!sha) throw new Error("--sha <40hex> is required");
  if (!prevSha) throw new Error("--prev-sha <40hex> is required");
  const outDir = validateOutDir(outArg, repoRoot, cwd);

  return { repo, version, sha, prevSha, outDir, json };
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

export function computeNewMigrations(prevList, currList) {
  const prevSet = new Set(prevList);
  return [...new Set(currList.filter((m) => !prevSet.has(m)))].sort();
}

function sha256Prefixed(content) {
  const hex = crypto.createHash("sha256").update(content, "utf8").digest("hex");
  return `sha256:${hex}`;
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
    `2. Nếu health check fail khi deploy, deploy.sh tự quay về release.prev.env.`,
    `3. Rollback chủ động về ${prevSha} (api: ${apiText}; web: ${webText}): sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready`,
    `4. Không chạy migrate down trên production; nếu lỗi dữ liệu, khôi phục backup bằng restore.sh vào DB rỗng.`,
  ].join("\n");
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
  outRelPath,
  policyVersion,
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
| \`release_manifest_digest\` | Không ghi trong file này vì sẽ tự thay đổi. Tính theo công thức §8 | — |
| \`manifest.json\` digest | \`${jsonDigest}\` | \`computeReleaseManifestDigest\` |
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

## 6. Biện pháp bù / ghi chú policy

- Policy đang hiệu lực: \`${policyVersion}\`. Nếu có ngoại lệ hoặc biện pháp bù (như D-2026-12-02-03), ghi rõ trước khi trình Owner duyệt.
- Mục approval: *(để trống — chỉ Owner duyệt qua comment \`/approve-*\` trên PR)*.

## 7. Kế hoạch rollback

${rollbackPlan}

## 8. Digest của manifest

SHA-256 của file này tại commit head của PR manifest:
\`\`\`bash
printf 'sha256:%s\\n' "$(git show <manifest_pr_head_sha>:${outRelPath}/RELEASE_MANIFEST.md | sha256sum | cut -d' ' -f1)"
\`\`\`
`;
}

export async function runReleaseDossier({
  argv = process.argv.slice(2),
  repoRoot = DEFAULT_REPO_ROOT,
  cwd = process.cwd(),
  ghApiGet = defaultGhApiGet,
  listMigrationsAtSha = defaultListMigrationsAtSha,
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

  const block = (workflow, reason) => {
    stderr.write(`BLOCKED: ${workflow} ${reason}\n`);
    return 1;
  };

  let contracts;
  try {
    contracts = await loadReleaseManifestContracts(repoRoot);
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
  try {
    const prevMigrations = listMigrationsAtSha(args.prevSha, repoRoot);
    const currMigrations = listMigrationsAtSha(args.sha, repoRoot);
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
  const outRelPath = path.relative(path.resolve(repoRoot), args.outDir).replace(/\\/g, "/");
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
    outRelPath,
    policyVersion: contracts.EFFECTIVE_POLICY_VERSION,
  });
  const manifestDigest = sha256Prefixed(mdContent);

  fs.mkdirSync(args.outDir, { recursive: true });
  const manifestJsonPath = path.join(args.outDir, "manifest.json");
  const manifestMdPath = path.join(args.outDir, "RELEASE_MANIFEST.md");
  fs.writeFileSync(manifestJsonPath, `${JSON.stringify(parsed.manifest, null, 2)}\n`, "utf8");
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
    stdout.write(`manifest_digest=${manifestDigest} json_digest=${jsonDigest}\n`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const code = await runReleaseDossier();
  process.exitCode = code;
}
