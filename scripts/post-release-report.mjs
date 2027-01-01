#!/usr/bin/env node
/**
 * Generate draft `POST_RELEASE_REPORT.md` and `APPROVAL_RECORD.md` from read-only GitHub PR comments
 * and untrusted operator-supplied deploy/smoke logs.
 *
 * Usage:
 *   pnpm release:report --repo <owner/repo> --manifest-pr <N> --manifest <path manifest.json> \
 *     --deploy-log <file> --smoke-log <file> --approver-ids <id1,id2> --out <dir> \
 *     [--digest-mode json|file-sha256] [--ttl-minutes <N>] [--audit-anchor <file>] [--json]
 *
 * --audit-anchor (P1-08F): the one line printed by `admin audit seal head`; without it the report says CHƯA CẤU HÌNH.
 *
 * Security invariants:
 * - Read-only GitHub API via `gh api --method GET` using execFileSync with argv array (no shell).
 * - Git object read via `git show <head>:<path>` using execFileSync with argv array (no shell).
 * - Never executes logs; rejects logs > 1 MiB; extracts only lines matching known regexes and escapes `|`, `<`, `` ` ``.
 * - Requires explicit `--approver-ids` numeric allowlist (no default).
 * - Verifies `user.type === "User"`, allowlisted `user.id`, `created_at === updated_at`, and digest vs PR head commit.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SHA40_RE,
  defaultGhApiGet,
  escapeUntrustedMarkdown,
  ghPaginate,
  validateOutDir,
  validatePositiveInt,
  validateRepoArg,
} from "./lib/gh.mjs";
import { loadAuditAnchorFormat, loadReleaseManifestContracts } from "./release-dossier.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

export const MAX_LOG_BYTES = 1024 * 1024; // 1 MiB
export const DEFAULT_APPROVAL_TTL_MINUTES = 120;
export const DIGEST_MODES = new Set(["json", "file-sha256"]);
export const APPROVE_COMMAND_RE = /^\/approve-(uat|production) (sha256:[0-9a-f]{64})$/;
const DEPLOY_LOG_LINE_RE = /\baction=(?:deploy|rollback|auto_rollback)\s+result=[A-Za-z0-9_.-]+/;
const DEPLOY_TIMESTAMP_LINE_RE =
  /(?:^|deploy_log_last:\s*)(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\b.*\baction=deploy\b/;
const SUMMARY_TIMESTAMP_LINE_RE = /^timestamp_utc:\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s*$/;
const SMOKE_LOG_LINE_RE = /^(PASS|FAIL)\s+([A-Za-z0-9_.-]+)(?:\s+(.*))?$/;
const SMOKE_RESULT_LINE_RE = /^smoke_result:\s*(PASS|FAIL)(?:\s+(.*))?$/;

export function parseApproverIds(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error("--approver-ids is required (comma-separated numeric GitHub user IDs)");
  }
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) {
    throw new Error("--approver-ids must contain at least one numeric GitHub user ID");
  }
  const ids = new Set();
  for (const part of parts) {
    ids.add(validatePositiveInt(part, "--approver-ids"));
  }
  return ids;
}

export function validateManifestRepoPath(manifestArg, repoRoot = DEFAULT_REPO_ROOT, cwd = process.cwd()) {
  if (typeof manifestArg !== "string" || manifestArg.trim().length === 0) {
    throw new Error("--manifest <path> is required");
  }
  if (manifestArg.startsWith("-") || manifestArg.includes(":") || /[\r\n\0]/.test(manifestArg)) {
    throw new Error(`Invalid --manifest path: ${manifestArg}`);
  }
  const resolvedRoot = path.resolve(repoRoot);
  // Treat path relative to repoRoot first if it exists or looks repo-relative, otherwise resolve from cwd
  const candidate = path.isAbsolute(manifestArg)
    ? path.resolve(manifestArg)
    : path.resolve(resolvedRoot, manifestArg);
  const rel = path.relative(resolvedRoot, candidate);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    // Try resolving from cwd in case caller passed cwd-relative inside repo
    const fromCwd = path.resolve(cwd, manifestArg);
    const relFromCwd = path.relative(resolvedRoot, fromCwd);
    if (relFromCwd === "" || relFromCwd.startsWith("..") || path.isAbsolute(relFromCwd)) {
      throw new Error(`--manifest must be inside repository: ${manifestArg}`);
    }
    return relFromCwd.replace(/\\/g, "/");
  }
  return rel.replace(/\\/g, "/");
}

export function readBoundedLogFile(filePath, flagName) {
  if (typeof filePath !== "string" || filePath.trim().length === 0) {
    throw new Error(`${flagName} <file> is required`);
  }
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`${flagName} file does not exist: ${filePath}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    throw new Error(`${flagName} must be a regular file: ${filePath}`);
  }
  if (stat.size > MAX_LOG_BYTES) {
    throw new Error(`${flagName} exceeds 1 MiB limit (${stat.size} bytes)`);
  }
  const buf = fs.readFileSync(resolved);
  if (buf.byteLength > MAX_LOG_BYTES) {
    throw new Error(`${flagName} exceeds 1 MiB limit (${buf.byteLength} bytes)`);
  }
  return buf.toString("utf8");
}

/** Returns the anchor as the canonical line. Throws unless the file holds exactly one valid anchor. */
export function parseSingleAnchor(content, { parseAnchorFile, formatAnchorLine }) {
  const text = content.replace(/^\uFEFF/, "");
  if (parseAnchorFile(text).length !== 1) {
    throw new Error("--audit-anchor must contain exactly one anchor line");
  }
  const a = JSON.parse(text);
  return formatAnchorLine({
    seq: a.seq,
    sealDigest: a.seal_digest,
    sealedAt: a.sealed_at,
    rowCount: a.row_count,
  }).trimEnd();
}

export function parseReportCliArgs(argv, { repoRoot = DEFAULT_REPO_ROOT, cwd = process.cwd() } = {}) {
  let repo = null;
  let manifestPr = null;
  let manifestArg = null;
  let deployLogPath = null;
  let smokeLogPath = null;
  let approverIdsRaw = null;
  let outArg = null;
  let digestMode = null;
  let ttlMinutes = null;
  let auditAnchorPath = null;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--repo") {
      if (i + 1 >= argv.length || repo !== null) throw new Error("Missing or duplicate --repo argument");
      repo = validateRepoArg(argv[++i]);
    } else if (arg === "--manifest-pr") {
      if (i + 1 >= argv.length || manifestPr !== null) throw new Error("Missing or duplicate --manifest-pr argument");
      manifestPr = validatePositiveInt(argv[++i], "--manifest-pr");
    } else if (arg === "--manifest") {
      if (i + 1 >= argv.length || manifestArg !== null) throw new Error("Missing or duplicate --manifest argument");
      manifestArg = argv[++i];
    } else if (arg === "--deploy-log") {
      if (i + 1 >= argv.length || deployLogPath !== null) throw new Error("Missing or duplicate --deploy-log argument");
      deployLogPath = argv[++i];
    } else if (arg === "--smoke-log") {
      if (i + 1 >= argv.length || smokeLogPath !== null) throw new Error("Missing or duplicate --smoke-log argument");
      smokeLogPath = argv[++i];
    } else if (arg === "--approver-ids") {
      if (i + 1 >= argv.length || approverIdsRaw !== null) throw new Error("Missing or duplicate --approver-ids argument");
      approverIdsRaw = argv[++i];
    } else if (arg === "--out") {
      if (i + 1 >= argv.length || outArg !== null) throw new Error("Missing or duplicate --out argument");
      outArg = argv[++i];
    } else if (arg === "--digest-mode") {
      if (i + 1 >= argv.length || digestMode !== null) throw new Error("Missing or duplicate --digest-mode argument");
      const mode = argv[++i];
      if (!DIGEST_MODES.has(mode)) {
        throw new Error(`Invalid --digest-mode value (expected json or file-sha256): ${String(mode)}`);
      }
      digestMode = mode;
    } else if (arg === "--ttl-minutes") {
      if (i + 1 >= argv.length || ttlMinutes !== null) throw new Error("Missing or duplicate --ttl-minutes argument");
      ttlMinutes = validatePositiveInt(argv[++i], "--ttl-minutes");
    } else if (arg === "--audit-anchor") {
      if (i + 1 >= argv.length || auditAnchorPath !== null) throw new Error("Missing or duplicate --audit-anchor argument");
      auditAnchorPath = argv[++i];
    } else {
      throw new Error(`Unknown or unexpected argument: ${arg}`);
    }
  }

  if (!repo) throw new Error("--repo <owner/repo> is required");
  if (manifestPr === null) throw new Error("--manifest-pr <N> is required");
  const manifestRelPath = validateManifestRepoPath(manifestArg, repoRoot, cwd);
  if (!deployLogPath) throw new Error("--deploy-log <file> is required");
  if (!smokeLogPath) throw new Error("--smoke-log <file> is required");
  const approverIds = parseApproverIds(approverIdsRaw);
  const outDir = validateOutDir(outArg, repoRoot, cwd);

  return {
    repo,
    manifestPr,
    manifestRelPath,
    deployLogPath,
    smokeLogPath,
    approverIds,
    outDir,
    digestMode: digestMode ?? "json",
    ttlMinutes: ttlMinutes ?? DEFAULT_APPROVAL_TTL_MINUTES,
    auditAnchorPath,
    json,
  };
}

export function defaultReadManifestAtCommit(headSha, manifestRelPath, repoRoot = DEFAULT_REPO_ROOT) {
  if (!SHA40_RE.test(headSha)) {
    throw new Error(`Invalid PR head SHA: ${String(headSha)}`);
  }
  return execFileSync("git", ["show", `${headSha}:${manifestRelPath}`], {
    shell: false,
    encoding: null,
    cwd: repoRoot,
    maxBuffer: 4 * 1024 * 1024,
  });
}

export function extractDeployEvents(deployLogText) {
  const events = [];
  for (const rawLine of deployLogText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const match = trimmed.match(DEPLOY_LOG_LINE_RE);
    if (!match) continue;
    events.push({
      safeLine: escapeUntrustedMarkdown(trimmed),
    });
  }
  return events;
}

export function extractDeployTimestamp(deployLogText) {
  let deployTs = null;
  let summaryTs = null;
  for (const rawLine of deployLogText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const deployMatch = trimmed.match(DEPLOY_TIMESTAMP_LINE_RE);
    if (deployMatch) {
      const ms = Date.parse(deployMatch[1]);
      if (!Number.isNaN(ms)) {
        deployTs = { iso: deployMatch[1], ms };
      }
    }
    const summaryMatch = trimmed.match(SUMMARY_TIMESTAMP_LINE_RE);
    if (summaryMatch) {
      const ms = Date.parse(summaryMatch[1]);
      if (!Number.isNaN(ms)) {
        summaryTs = { iso: summaryMatch[1], ms };
      }
    }
  }
  return deployTs ?? summaryTs;
}

export function extractSmokeResults(smokeLogText) {
  const results = [];
  for (const rawLine of smokeLogText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const lineMatch = trimmed.match(SMOKE_LOG_LINE_RE);
    if (lineMatch) {
      results.push({
        verdict: lineMatch[1],
        check: escapeUntrustedMarkdown(lineMatch[2]),
        detail: lineMatch[3] ? escapeUntrustedMarkdown(lineMatch[3]) : "",
        safeLine: escapeUntrustedMarkdown(trimmed),
      });
      continue;
    }
    const summaryMatch = trimmed.match(SMOKE_RESULT_LINE_RE);
    if (summaryMatch) {
      results.push({
        verdict: summaryMatch[1],
        check: "smoke_result",
        detail: summaryMatch[2] ? escapeUntrustedMarkdown(summaryMatch[2].trim()) : "",
        safeLine: escapeUntrustedMarkdown(trimmed),
      });
    }
  }
  return results;
}

export function evaluateApprovalComments(
  comments,
  approverIds,
  expectedDigest,
  { deployTimestampMs = null, ttlMinutes = DEFAULT_APPROVAL_TTL_MINUTES } = {},
) {
  const valid = [];
  const rejected = [];

  for (const c of comments) {
    const body = typeof c?.body === "string" ? c.body.trim() : "";
    const match = body.match(APPROVE_COMMAND_RE);
    if (!match) continue;

    const environment = match[1];
    const commentDigest = match[2];
    const reasons = [];

    if (c?.user?.type !== "User") {
      reasons.push(`user.type=${String(c?.user?.type ?? "unknown")} (expected User)`);
    }
    const userId = c?.user?.id;
    if (!Number.isSafeInteger(userId) || !approverIds.has(userId)) {
      reasons.push(`user.id=${String(userId ?? "unknown")} not in --approver-ids`);
    }
    if (typeof c?.created_at !== "string" || c.created_at.length === 0 || c.created_at !== c?.updated_at) {
      reasons.push("comment edited (created_at != updated_at)");
    }
    if (commentDigest !== expectedDigest) {
      reasons.push(`digest mismatch (comment=${commentDigest}, expected=${expectedDigest})`);
    }
    if (environment === "production" && deployTimestampMs !== null && typeof c?.created_at === "string") {
      const commentMs = Date.parse(c.created_at);
      if (Number.isNaN(commentMs)) {
        reasons.push("invalid comment created_at timestamp for TTL check");
      } else if (commentMs > deployTimestampMs) {
        reasons.push("production approval posted after deploy");
      } else if (deployTimestampMs - commentMs > ttlMinutes * 60_000) {
        reasons.push(`approval expired (TTL ${ttlMinutes}m exceeded before deploy)`);
      }
    }

    const record = {
      commentId: c?.id ?? null,
      commentUrl: typeof c?.html_url === "string" ? escapeUntrustedMarkdown(c.html_url) : "UNVERIFIED",
      userId: Number.isSafeInteger(userId) ? String(userId) : "UNVERIFIED",
      userType: escapeUntrustedMarkdown(c?.user?.type ?? "unknown"),
      environment,
      digest: commentDigest,
      createdAt: typeof c?.created_at === "string" ? escapeUntrustedMarkdown(c.created_at) : "UNVERIFIED",
    };

    if (reasons.length === 0) {
      valid.push({ ...record, status: "RECORDED" });
    } else {
      rejected.push({ ...record, status: "REJECTED", reasons });
    }
  }

  return { valid, rejected };
}

function parseManifestMetadata(manifestText) {
  const versionMatch = manifestText.match(/\|\s*Phiên bản\s*\|\s*`([^`]+)`/);
  const shaMatch = manifestText.match(/\|\s*`target_sha`\s*\|\s*`([0-9a-f]{40})`/);
  const apiMatch = manifestText.match(/\|\s*Image api\s*\|\s*`([^`]+)`/);
  const webMatch = manifestText.match(/\|\s*Image web\s*\|\s*`([^`]+)`/);
  const pipelineMatch = manifestText.match(/\|\s*`pipeline_run_id`\s*\|\s*([^|\n]+)\|/);

  return {
    version: versionMatch ? escapeUntrustedMarkdown(versionMatch[1]) : "UNVERIFIED",
    targetSha: shaMatch ? shaMatch[1] : "UNVERIFIED",
    apiImage: apiMatch ? escapeUntrustedMarkdown(apiMatch[1]) : "UNVERIFIED",
    webImage: webMatch ? escapeUntrustedMarkdown(webMatch[1]) : "UNVERIFIED",
    pipelineRuns: pipelineMatch ? escapeUntrustedMarkdown(pipelineMatch[1].trim()) : "UNVERIFIED",
  };
}

function extractJsonManifestMetadata(manifest) {
  const apiRef = manifest.images.find((img) => img.name === "api")?.ref;
  const webRef = manifest.images.find((img) => img.name === "web")?.ref;
  const pipelineRuns =
    manifest.pipeline_runs.length > 0
      ? manifest.pipeline_runs
          .map((r) => `\`${escapeUntrustedMarkdown(r.run_id)}\` (${escapeUntrustedMarkdown(r.workflow)})`)
          .join(" · ")
      : "UNVERIFIED";

  return {
    version: escapeUntrustedMarkdown(manifest.release_version),
    targetSha: manifest.target_sha,
    apiImage: apiRef ? escapeUntrustedMarkdown(apiRef) : "UNVERIFIED",
    webImage: webRef ? escapeUntrustedMarkdown(webRef) : "UNVERIFIED",
    pipelineRuns,
  };
}

function renderApprovalRecordMarkdown({
  repo,
  manifestPr,
  prHeadSha,
  manifestRelPath,
  expectedDigest,
  meta,
  approvals,
  deployTimestamp,
  ttlMinutes,
}) {
  const projectSlug = repo.split("/")[1] || "UNVERIFIED";
  const latestByEnv = new Map();
  for (const item of approvals.valid) {
    latestByEnv.set(item.environment, item);
  }
  const uat = latestByEnv.get("uat") ?? null;
  const prod = latestByEnv.get("production") ?? null;

  const checkRows = [
    `| Comment do tài khoản trong \`--approver-ids\` viết (ID số) | ${
      approvals.valid.length > 0
        ? `\`RECORDED\` (${approvals.valid.map((v) => `${v.environment}: ${v.userId}`).join("; ")})`
        : "UNVERIFIED (chưa có comment hợp lệ)"
    } |`,
    `| \`user.type == "User"\` và chưa bị sửa (\`created_at == updated_at\`) | ${
      approvals.valid.length > 0 ? "Đạt trên mọi comment RECORDED" : "UNVERIFIED"
    }${approvals.rejected.length > 0 ? `; có ${approvals.rejected.length} comment bị loại` : ""} |`,
    `| Digest trong comment = digest manifest tại head \`${prHeadSha.slice(0, 7)}\` | \`${expectedDigest}\` (\`git show ${prHeadSha.slice(0, 7)}:${manifestRelPath}\`) |`,
    `| \`target_sha\` + image trên VPS khớp manifest | UNVERIFIED (cần Owner xác nhận từ VPS) |`,
    `| \`pipeline_run_id\` là run xanh của đúng \`target_sha\` | UNVERIFIED (không đối chiếu lại CI run trong script report) |`,
    `| Deploy trong TTL | ${
      deployTimestamp && prod
        ? `Đạt (trong TTL ${ttlMinutes} phút trước deploy \`${escapeUntrustedMarkdown(deployTimestamp.iso)}\`)`
        : "UNVERIFIED"
    } |`,
  ];

  const fieldCell = (rec, fn) => (rec ? fn(rec) : "UNVERIFIED");

  const rejectedSection =
    approvals.rejected.length > 0
      ? `## 3. Comment \`/approve-*\` bị từ chối (không tính là approval)\n\n| Comment | User ID số | \`user.type\` | Môi trường | Lý do |\n|---|---|---|---|---|\n${approvals.rejected
          .map(
            (r) =>
              `| ${r.commentUrl} | \`${r.userId}\` | \`${r.userType}\` | \`${r.environment}\` | ${escapeUntrustedMarkdown(r.reasons.join("; "))} |`,
          )
          .join("\n")}\n`
      : "## 3. Comment `/approve-*` bị từ chối\n\nKhông có comment `/approve-*` nào bị từ chối.\n";

  return `# Release ${meta.version}: Approval record

> **Trạng thái: \`DRAFT — CHỜ OWNER XÁC NHẬN\`** · Soạn tự động từ GitHub API và log do Owner cung cấp.
> Bản ghi chỉ có hiệu lực khi Owner (con người) kiểm tra và xác nhận nội dung.
> Nguồn duy nhất là comment trên PR manifest #${manifestPr}. Teams/chat không phải nguồn approval (CLAUDE.md §2-7).
> Người duyệt chỉ ghi bằng GitHub user ID số, không ghi tên.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả |
|---|---|
${checkRows.join("\n")}

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| Trạng thái bản ghi | ${uat ? `\`${uat.status}\`` : "UNVERIFIED"} | ${prod ? `\`${prod.status}\`` : "UNVERIFIED"} |
| \`approval_id\` | ${uat ? `\`pr-${manifestPr}-uat-${uat.commentId ?? "0"}\`` : "UNVERIFIED"} | ${prod ? `\`pr-${manifestPr}-prod-${prod.commentId ?? "0"}\`` : "UNVERIFIED"} |
| \`approver_id\` (GitHub user ID số) | ${fieldCell(uat, (r) => `\`${r.userId}\``)} | ${fieldCell(prod, (r) => `\`${r.userId}\``)} |
| \`decision\` | ${uat ? "`APPROVE`" : "UNVERIFIED"} | ${prod ? "`APPROVE`" : "UNVERIFIED"} |
| \`timestamp\` | ${fieldCell(uat, (r) => `\`${r.createdAt}\``)} | ${fieldCell(prod, (r) => `\`${r.createdAt}\``)} |
| \`project_id\` | \`${escapeUntrustedMarkdown(projectSlug)}\` | \`${escapeUntrustedMarkdown(projectSlug)}\` |
| \`environment\` | \`uat\` | \`production\` |
| \`release_manifest_digest\` | \`${expectedDigest}\` | \`${expectedDigest}\` |
| \`target_sha\` | \`${meta.targetSha}\` | \`${meta.targetSha}\` |
| \`pipeline_run_id\` | UNVERIFIED | UNVERIFIED |
| \`source_comment_url\` | ${fieldCell(uat, (r) => r.commentUrl)} | ${fieldCell(prod, (r) => r.commentUrl)} |
| \`recorded_at\` | UNVERIFIED | UNVERIFIED |
| Người vận hành ghi (GitHub user ID số) | UNVERIFIED | UNVERIFIED |

${rejectedSection}`;
}

function renderPostReleaseReportMarkdown({
  repo,
  manifestPr,
  prHeadSha,
  expectedDigest,
  digestMode,
  meta,
  approvals,
  deployEvents,
  smokeResults,
  auditAnchor,
}) {
  const approvalRows =
    approvals.valid.length > 0
      ? approvals.valid
          .map(
            (a) =>
              `| \`${a.environment}\` | ${a.commentUrl} | \`${a.userId}\` | \`${a.createdAt}\` | \`${a.status}\` (digest khớp \`${prHeadSha.slice(0, 7)}\`, chưa sửa) |`,
          )
          .join("\n")
      : "| — | UNVERIFIED | UNVERIFIED | UNVERIFIED | Chưa có comment hợp lệ |";

  const deployRows =
    deployEvents.length > 0
      ? deployEvents.map((e) => `| UNVERIFIED | ${e.safeLine} | \`--deploy-log\` |`).join("\n")
      : "| — | UNVERIFIED (không có dòng `action=deploy result=...` trong log) | `deploy-log` |";

  const smokeRows =
    smokeResults.length > 0
      ? smokeResults
          .map(
            (s) =>
              `| Smoke \`${s.check}\` | ${s.verdict} | ${s.detail || "—"} |`,
          )
          .join("\n")
      : "| Smoke | UNVERIFIED | Không có dòng `PASS`/`FAIL` khớp mẫu trong `--smoke-log` |";

  const rejectedNote =
    approvals.rejected.length > 0
      ? `\n- Có ${approvals.rejected.length} comment \`/approve-*\` không hợp lệ (chi tiết tại \`APPROVAL_RECORD.md\` §3).\n`
      : "";

  const auditAnchorBlock =
    auditAnchor === null
      ? "`CHƯA CẤU HÌNH` (không có `--audit-anchor`)"
      : `Chép dòng dưới vào file để đối chiếu bằng \`admin audit seal verify --anchor <file>\` (\`docs/operations/AUDIT_SEAL.md\` §3). Script chỉ kiểm định dạng, không đối chiếu với DB.

\`\`\`json
${auditAnchor}
\`\`\``;

  const manifestFileNote = digestMode === "json" ? "`manifest.json`" : "`RELEASE_MANIFEST.md`";

  return `# Release ${meta.version}: Post-release report

> **Trạng thái: \`DRAFT — CHỜ OWNER XÁC NHẬN\`** · Soạn tự động từ GitHub API và log do Owner cung cấp (dữ liệu log đã được lọc theo mẫu và escape).
> File này không chứa secret nào. ${manifestFileNote} giữ nguyên để digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Repo | \`${repo}\` |
| Phiên bản | \`${meta.version}\` |
| \`target_sha\` | \`${meta.targetSha}\` |
| Image api | \`${meta.apiImage}\` |
| Image web | \`${meta.webImage}\` |
| \`pipeline_run_id\` | ${meta.pipelineRuns} |
| \`release_manifest_digest\` | \`${expectedDigest}\` (PR #${manifestPr}, head \`${prHeadSha}\`) |
| Môi trường | UNVERIFIED |
| Bản trước (để rollback) | UNVERIFIED |

## 2. Approval (nguồn: comment trên PR #${manifestPr}, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID số) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
${approvalRows}
${rejectedNote}
## 3. Diễn biến (trích từ \`--deploy-log\` theo mẫu đã biết)

| Thời điểm | Sự kiện | Nguồn |
|---|---|---|
${deployRows}

## 4. Smoke và UAT

| Mục | Kết quả | Ghi chú |
|---|---|---|
${smokeRows}
| UAT | UNVERIFIED | Chờ Owner xác nhận trong phiên |

## 5. Migration và backup

| Mục | Giá trị | Trạng thái |
|---|---|---|
| Migration áp | UNVERIFIED | Chưa xác minh trực tiếp trên VPS |
| Backup trước migrate | UNVERIFIED | Chưa xác minh trực tiếp trên VPS |

### 5.1 Neo niêm phong audit

${auditAnchorBlock}

## 6. Owner cần kiểm tra

- [ ] Xác nhận \`APPROVAL_RECORD.md\` và các giá trị \`UNVERIFIED\`.
- [ ] Xác nhận kết quả smoke/UAT và tình trạng backup trên VPS.
`;
}

export async function runPostReleaseReport({
  argv = process.argv.slice(2),
  repoRoot = DEFAULT_REPO_ROOT,
  cwd = process.cwd(),
  ghApiGet = defaultGhApiGet,
  readManifestAtCommit = defaultReadManifestAtCommit,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  let args;
  try {
    args = parseReportCliArgs(argv, { repoRoot, cwd });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid arguments";
    stderr.write(`Argument error: ${msg}\n`);
    return 2;
  }

  let deployLogText;
  let smokeLogText;
  try {
    deployLogText = readBoundedLogFile(args.deployLogPath, "--deploy-log");
    smokeLogText = readBoundedLogFile(args.smokeLogPath, "--smoke-log");
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Log file error";
    stderr.write(`Input file error: ${msg}\n`);
    return 2;
  }

  let auditAnchor = null;
  if (args.auditAnchorPath !== null) {
    let format;
    try {
      format = await loadAuditAnchorFormat(repoRoot);
    } catch (err) {
      stderr.write(`Anchor error: ${err instanceof Error ? err.message : "Failed to load anchor format"}\n`);
      return 1;
    }
    try {
      auditAnchor = parseSingleAnchor(readBoundedLogFile(args.auditAnchorPath, "--audit-anchor"), format);
    } catch (err) {
      stderr.write(`Input file error: ${err instanceof Error ? err.message : "Invalid anchor"}\n`);
      return 2;
    }
  }

  let pr;
  let comments;
  try {
    pr = await ghApiGet(`repos/${args.repo}/pulls/${args.manifestPr}`);
    comments = await ghPaginate(ghApiGet, `repos/${args.repo}/issues/${args.manifestPr}/comments`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "gh api error";
    stderr.write(`GitHub API error: ${msg}\n`);
    return 1;
  }

  const prHeadSha = pr?.head?.sha;
  if (typeof prHeadSha !== "string" || !SHA40_RE.test(prHeadSha)) {
    stderr.write(`Invalid or missing PR head SHA from GitHub API for PR #${args.manifestPr}\n`);
    return 1;
  }

  let manifestBuf;
  try {
    manifestBuf = readManifestAtCommit(prHeadSha, args.manifestRelPath, repoRoot);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "git show error";
    stderr.write(`Git error reading ${args.manifestRelPath} at ${prHeadSha}: ${msg}\n`);
    return 1;
  }

  let expectedDigest;
  let meta;
  const manifestText = Buffer.isBuffer(manifestBuf) ? manifestBuf.toString("utf8") : String(manifestBuf);
  if (args.digestMode === "file-sha256") {
    expectedDigest = `sha256:${crypto.createHash("sha256").update(manifestBuf).digest("hex")}`;
    meta = parseManifestMetadata(manifestText);
  } else {
    let contracts;
    try {
      contracts = await loadReleaseManifestContracts(repoRoot);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to load contracts";
      stderr.write(`Contract error: ${msg}\n`);
      return 1;
    }

    let rawManifest;
    try {
      rawManifest = JSON.parse(manifestText);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid JSON";
      stderr.write(`Invalid manifest JSON at ${args.manifestRelPath}: ${msg}\n`);
      return 1;
    }

    const parsed = contracts.parseReleaseManifest(rawManifest);
    if (!parsed.ok) {
      stderr.write(`Invalid release manifest at ${args.manifestRelPath}: ${parsed.issues.join(", ")}\n`);
      return 1;
    }

    expectedDigest = contracts.computeReleaseManifestDigest(parsed.manifest);
    meta = extractJsonManifestMetadata(parsed.manifest);
  }

  const deployTimestamp = extractDeployTimestamp(deployLogText);
  const approvals = evaluateApprovalComments(comments, args.approverIds, expectedDigest, {
    deployTimestampMs: deployTimestamp?.ms ?? null,
    ttlMinutes: args.ttlMinutes,
  });
  const deployEvents = extractDeployEvents(deployLogText);
  const smokeResults = extractSmokeResults(smokeLogText);

  const approvalRecordMd = renderApprovalRecordMarkdown({
    repo: args.repo,
    manifestPr: args.manifestPr,
    prHeadSha,
    manifestRelPath: args.manifestRelPath,
    expectedDigest,
    meta,
    approvals,
    deployTimestamp,
    ttlMinutes: args.ttlMinutes,
  });

  const postReleaseReportMd = renderPostReleaseReportMarkdown({
    repo: args.repo,
    manifestPr: args.manifestPr,
    prHeadSha,
    expectedDigest,
    digestMode: args.digestMode,
    meta,
    approvals,
    deployEvents,
    smokeResults,
    auditAnchor,
  });

  fs.mkdirSync(args.outDir, { recursive: true });
  const approvalPath = path.join(args.outDir, "APPROVAL_RECORD.md");
  const reportPath = path.join(args.outDir, "POST_RELEASE_REPORT.md");
  fs.writeFileSync(approvalPath, approvalRecordMd, "utf8");
  fs.writeFileSync(reportPath, postReleaseReportMd, "utf8");

  if (args.json) {
    stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          repo: args.repo,
          manifest_pr: args.manifestPr,
          pr_head_sha: prHeadSha,
          digest_mode: args.digestMode,
          ttl_minutes: args.ttlMinutes,
          deploy_timestamp: deployTimestamp?.iso ?? null,
          expected_digest: expectedDigest,
          approvals,
          deploy_events: deployEvents,
          smoke_results: smokeResults,
          audit_anchor: auditAnchor === null ? null : JSON.parse(auditAnchor),
          files: {
            approval_record_md: approvalPath,
            post_release_report_md: reportPath,
          },
        },
        null,
        2,
      )}\n`,
    );
  } else {
    stdout.write(`Wrote ${approvalPath}\n`);
    stdout.write(`Wrote ${reportPath}\n`);
    stdout.write(
      `recorded=${approvals.valid.length} rejected=${approvals.rejected.length} deploy_events=${deployEvents.length} smoke_results=${smokeResults.length}\n`,
    );
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const code = await runPostReleaseReport();
  process.exitCode = code;
}
