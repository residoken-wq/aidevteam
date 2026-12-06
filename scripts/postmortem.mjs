#!/usr/bin/env node
/**
 * Generate a draft `POSTMORTEM.md` from a local evidence directory produced by
 * `deploy/release.sh` and/or `deploy/collect-evidence.sh`.
 *
 * Usage:
 *   pnpm release:postmortem --evidence <dir> --incident <INC-YYYYMMDD-NNN|none> --version <x.y.z> --out <file> [--json]
 *
 * Security invariants:
 * - Strictly read-only on `--evidence` (never executes anything, never spawns subprocesses, never calls network).
 * - Never overwrites `--out` (refuses if `--out` already exists via exists check + exclusive `wx` write).
 * - Redacts `KEY=VALUE` lines whose KEY contains PASSWORD|SECRET|TOKEN|KEY and escapes Markdown-active characters.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { escapeUntrustedMarkdown, validateSemver } from "./lib/gh.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

export const MAX_EVIDENCE_FILES = 64;
export const MAX_FILE_BYTES = 2 * 1024 * 1024; // 2 MiB
export const INCIDENT_ID_RE = /^INC-\d{8}-\d{3}$/;
export const DOCS_REPORT_REF_RE = /^docs\/[A-Za-z0-9._/-]{1,200}$/;
const ISO_UTC_RE = /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\b/;
const SENSITIVE_KV_RE = /(?:^|\s)(?:export\s+)?[A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|KEY)[A-Z0-9_]*=/i;
const SAFE_EVENT_LINE_RE =
  /(?:action=(?:deploy|rollback|auto_rollback)|result=[A-Z0-9_]+|^(?:PASS|FAIL)\s|ERROR:|url=https?:\/\/)/;

export function validateIncidentArg(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error("--incident <INC-YYYYMMDD-NNN|none> is required");
  }
  const trimmed = raw.trim();
  if (trimmed === "none" || INCIDENT_ID_RE.test(trimmed)) {
    return trimmed;
  }
  throw new Error(`Invalid --incident value (expected INC-YYYYMMDD-NNN or 'none'): ${raw}`);
}

export function validateEvidenceDir(dirArg, cwd = process.cwd()) {
  if (typeof dirArg !== "string" || dirArg.trim().length === 0) {
    throw new Error("--evidence <dir> is required");
  }
  if (/[\r\n\0]/.test(dirArg)) {
    throw new Error(`Invalid --evidence path: ${dirArg}`);
  }
  const resolved = path.resolve(cwd, dirArg);
  if (!fs.existsSync(resolved)) {
    throw new Error(`--evidence directory does not exist: ${dirArg}`);
  }
  const lstat = fs.lstatSync(resolved);
  if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
    throw new Error(`--evidence must be a real directory (not a symlink or file): ${dirArg}`);
  }
  return resolved;
}

export function validateOutFile(outArg, repoRoot = DEFAULT_REPO_ROOT, cwd = process.cwd()) {
  if (typeof outArg !== "string" || outArg.trim().length === 0) {
    throw new Error("--out <file> is required");
  }
  if (/[\r\n\0]/.test(outArg)) {
    throw new Error(`Invalid --out path: ${outArg}`);
  }
  const resolvedOut = path.resolve(cwd, outArg);
  if (fs.existsSync(resolvedOut)) {
    throw new Error(`--out file already exists (refusing to overwrite): ${outArg}`);
  }
  const parentDir = path.dirname(resolvedOut);
  if (fs.existsSync(parentDir) && !fs.statSync(parentDir).isDirectory()) {
    throw new Error(`--out parent path is not a directory: ${parentDir}`);
  }

  const relFromRepo = path.relative(path.resolve(repoRoot), resolvedOut).replace(/\\/g, "/");
  const incidentReportRef =
    !relFromRepo.startsWith("..") && !path.isAbsolute(relFromRepo) && DOCS_REPORT_REF_RE.test(relFromRepo)
      ? relFromRepo
      : null;

  return { resolvedOut, incidentReportRef };
}

export function parsePostmortemCliArgs(argv, { repoRoot = DEFAULT_REPO_ROOT, cwd = process.cwd() } = {}) {
  let evidenceArg = null;
  let incidentArg = null;
  let versionArg = null;
  let outArg = null;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--evidence") {
      if (i + 1 >= argv.length || evidenceArg !== null) throw new Error("Missing or duplicate --evidence argument");
      evidenceArg = argv[++i];
    } else if (arg === "--incident") {
      if (i + 1 >= argv.length || incidentArg !== null) throw new Error("Missing or duplicate --incident argument");
      incidentArg = argv[++i];
    } else if (arg === "--version") {
      if (i + 1 >= argv.length || versionArg !== null) throw new Error("Missing or duplicate --version argument");
      versionArg = argv[++i];
    } else if (arg === "--out") {
      if (i + 1 >= argv.length || outArg !== null) throw new Error("Missing or duplicate --out argument");
      outArg = argv[++i];
    } else {
      throw new Error(`Unknown or unexpected argument: ${arg}`);
    }
  }

  const evidenceDir = validateEvidenceDir(evidenceArg, cwd);
  const incident = validateIncidentArg(incidentArg);
  if (!versionArg) throw new Error("--version <x.y.z> is required");
  const version = validateSemver(versionArg);
  const { resolvedOut, incidentReportRef } = validateOutFile(outArg, repoRoot, cwd);

  return {
    evidenceDir,
    incident,
    version,
    outFile: resolvedOut,
    incidentReportRef,
    json,
  };
}

function redactAndEscapeLine(line) {
  if (SENSITIVE_KV_RE.test(line)) {
    return "[REDACTED_SENSITIVE_KV]";
  }
  return escapeUntrustedMarkdown(line);
}

export function readEvidenceFiles(evidenceDir) {
  const entries = fs.readdirSync(evidenceDir, { withFileTypes: true })
    .filter((d) => !d.isSymbolicLink() && d.isFile())
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b));

  if (entries.length === 0) {
    throw new Error(`--evidence directory contains no regular files: ${evidenceDir}`);
  }
  if (entries.length > MAX_EVIDENCE_FILES) {
    throw new Error(`--evidence directory exceeds maximum file count (${MAX_EVIDENCE_FILES})`);
  }

  const files = [];
  for (const name of entries) {
    const fullPath = path.join(evidenceDir, name);
    const lstat = fs.lstatSync(fullPath);
    if (lstat.isSymbolicLink() || !lstat.isFile()) continue;
    if (lstat.size > MAX_FILE_BYTES) {
      throw new Error(`Evidence file exceeds ${MAX_FILE_BYTES} bytes limit: ${name}`);
    }
    const buf = fs.readFileSync(fullPath);
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    files.push({
      name,
      path: fullPath,
      sizeBytes: buf.byteLength,
      sha256,
      text: buf.toString("utf8"),
    });
  }
  return files;
}

function parseKeyValueMap(text) {
  const map = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq > 0) {
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim();
      if (!SENSITIVE_KV_RE.test(line)) {
        map.set(k, v);
      }
      continue;
    }
    const colon = line.indexOf(":");
    if (colon > 0) {
      const k = line.slice(0, colon).trim();
      const v = line.slice(colon + 1).trim();
      if (!SENSITIVE_KV_RE.test(`${k}=${v}`)) {
        map.set(k, v);
      }
    }
  }
  return map;
}

export function extractEvidenceSummary(files) {
  const byName = new Map(files.map((f) => [f.name, f]));

  const resultMap = byName.has("result.txt") ? parseKeyValueMap(byName.get("result.txt").text) : new Map();
  const summaryMap = byName.has("summary.txt") ? parseKeyValueMap(byName.get("summary.txt").text) : new Map();
  const metaMap = byName.has("meta.txt") ? parseKeyValueMap(byName.get("meta.txt").text) : new Map();

  const extractImages = (fileName) => {
    const f = byName.get(fileName);
    if (!f) return [];
    return f.text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^IMAGE_[A-Z0-9_]+=/.test(l) && !SENSITIVE_KV_RE.test(l))
      .map((l) => escapeUntrustedMarkdown(l));
  };

  const timeline = [];
  const rollbackEvents = [];
  const healthLines = [];
  const errorClues = [];

  for (const f of files) {
    const lines = f.text.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      if (f.name === "health.txt" && /^url=/.test(line)) {
        healthLines.push(redactAndEscapeLine(line));
      }

      if (/\baction=(?:auto_rollback|rollback)\b/.test(line)) {
        rollbackEvents.push({
          source: f.name,
          text: redactAndEscapeLine(line),
        });
      }

      if (/^(?:ERROR:|FAIL\s)/.test(line) || /\bresult=(?:[A-Z_]*FAILED|HEALTH_FAILED)\b/.test(line)) {
        if (errorClues.length < 20) {
          errorClues.push({
            source: f.name,
            text: redactAndEscapeLine(line),
          });
        }
      }

      const tsMatch = line.match(ISO_UTC_RE);
      if (tsMatch) {
        const ts = tsMatch[1];
        const safeLine = redactAndEscapeLine(line);
        if (
          f.name === "result.txt" ||
          f.name === "meta.txt" ||
          f.name === "summary.txt" ||
          SAFE_EVENT_LINE_RE.test(line) ||
          line.startsWith("==> ")
        ) {
          timeline.push({ ts, source: f.name, detail: safeLine });
        }
      }
    }
  }

  timeline.sort((a, b) => a.ts.localeCompare(b.ts) || a.source.localeCompare(b.source));

  const seenTimeline = new Set();
  const dedupedTimeline = [];
  for (const item of timeline) {
    const key = `${item.ts}|${item.source}|${item.detail}`;
    if (seenTimeline.has(key)) continue;
    seenTimeline.add(key);
    dedupedTimeline.push(item);
    if (dedupedTimeline.length >= 50) break;
  }

  return {
    releaseResult: resultMap.get("result") ? escapeUntrustedMarkdown(resultMap.get("result")) : "UNVERIFIED",
    stoppedStep: resultMap.get("step") ? escapeUntrustedMarkdown(resultMap.get("step")) : "UNVERIFIED",
    exitCode: resultMap.get("exit_code") ? escapeUntrustedMarkdown(resultMap.get("exit_code")) : "UNVERIFIED",
    apiImage: summaryMap.get("api_image") ? escapeUntrustedMarkdown(summaryMap.get("api_image")) : null,
    webImage: summaryMap.get("web_image") ? escapeUntrustedMarkdown(summaryMap.get("web_image")) : null,
    backupFile: summaryMap.get("backup_file") ? escapeUntrustedMarkdown(summaryMap.get("backup_file")) : "UNVERIFIED",
    backupSha256: summaryMap.get("backup_sha256") ? escapeUntrustedMarkdown(summaryMap.get("backup_sha256")) : "UNVERIFIED",
    smokeResult: summaryMap.get("smoke_result") ? escapeUntrustedMarkdown(summaryMap.get("smoke_result")) : "UNVERIFIED",
    metaTimestamp: metaMap.get("timestamp_utc") ? escapeUntrustedMarkdown(metaMap.get("timestamp_utc")) : null,
    currentImages: extractImages("release.env"),
    previousImages: extractImages("release.prev.env"),
    healthLines,
    rollbackEvents,
    errorClues,
    timeline: dedupedTimeline,
  };
}

export function renderPostmortemMarkdown({
  incident,
  version,
  evidenceDir,
  incidentReportRef,
  files,
  summary,
}) {
  const refDisplay = incidentReportRef
    ? `\`${incidentReportRef}\``
    : "UNVERIFIED (đặt file dưới `docs/` hoặc URL GitHub để làm `incident_report_ref`)";

  const imageLines = [];
  if (summary.apiImage) imageLines.push(`- \`api_image\`: \`${summary.apiImage}\``);
  if (summary.webImage) imageLines.push(`- \`web_image\`: \`${summary.webImage}\``);
  if (summary.currentImages.length > 0) {
    for (const img of summary.currentImages) imageLines.push(`- \`release.env\`: \`${img}\``);
  }
  if (summary.previousImages.length > 0) {
    for (const img of summary.previousImages) imageLines.push(`- \`release.prev.env\`: \`${img}\``);
  }
  if (imageLines.length === 0) {
    imageLines.push("- Images: UNVERIFIED");
  }

  const timelineRows =
    summary.timeline.length > 0
      ? summary.timeline
          .map((t) => `| \`${t.ts}\` | \`${escapeUntrustedMarkdown(t.source)}\` | ${t.detail} |`)
          .join("\n")
      : "| `UNVERIFIED` | — | Không tìm thấy mốc thời gian UTC chuẩn trong thư mục bằng chứng |";

  const healthBlock =
    summary.healthLines.length > 0
      ? summary.healthLines.map((h) => `- \`health.txt\`: ${h}`).join("\n")
      : "- Kết quả `health.txt`: UNVERIFIED (không có trong bằng chứng)";

  const cluesBlock =
    summary.errorClues.length > 0
      ? `\nDấu hiệu lỗi ghi nhận từ log (dữ liệu chưa xác minh, cần đối chiếu):\n${summary.errorClues
          .map((c) => `- \`${escapeUntrustedMarkdown(c.source)}\`: ${c.text}`)
          .join("\n")}\n`
      : "";

  const rollbackBlock =
    summary.rollbackEvents.length > 0
      ? summary.rollbackEvents.map((r) => `- \`${escapeUntrustedMarkdown(r.source)}\`: ${r.text}`).join("\n")
      : "- Chưa ghi nhận dòng `action=rollback` / `action=auto_rollback` trong bằng chứng (`UNVERIFIED` — kiểm tra `deploy.log` nếu đã rollback thủ công).";

  const evidenceRows = files
    .map(
      (f) =>
        `| \`${escapeUntrustedMarkdown(f.name)}\` | \`${f.sha256}\` | ${f.sizeBytes} |`,
    )
    .join("\n");

  const incidentLabel = incident === "none" ? "Không gắn incident (`none`)" : `\`${incident}\``;

  return `# Postmortem: ${incident} (v${version})

> **Trạng thái: \`DRAFT — CHỜ OWNER XÁC NHẬN\`** · Sinh tự động từ thư mục bằng chứng (chỉ đọc, không gọi mạng; dữ liệu log đã lọc và escape).

| Trường | Giá trị |
|---|---|
| Mã sự cố (\`incident_id\`) | ${incidentLabel} |
| Phiên bản | \`${version}\` |
| Kết quả release (\`result.txt\`) | \`${summary.releaseResult}\` (bước: \`${summary.stoppedStep}\`, exit: \`${summary.exitCode}\`) |
| \`incident_report_ref\` | ${refDisplay} |

## 1. Tóm tắt

- Sự cố / đợt triển khai phiên bản \`${version}\` (incident: ${incidentLabel}).
- Trạng thái ghi nhận tại \`result.txt\`: \`${summary.releaseResult}\` tại bước \`${summary.stoppedStep}\`.
${imageLines.join("\n")}
- Tóm tắt tác động tới người dùng và trạng thái dịch vụ hiện tại: \`CHƯA XÁC ĐỊNH\` *(người vận hành điền)*.

## 2. Mốc thời gian (UTC)

| Thời điểm (UTC) | Nguồn | Sự kiện |
|---|---|---|
${timelineRows}

## 3. Ảnh hưởng

- Smoke check (\`summary.txt\`): \`${summary.smokeResult}\`
${healthBlock}
- Phạm vi ảnh hưởng người dùng / dữ liệu / SLA: \`CHƯA XÁC ĐỊNH\` *(người vận hành điền)*.

## 4. Nguyên nhân

\`CHƯA XÁC ĐỊNH\` *(để người vận hành / kỹ sư điền sau khi điều tra; không tự suy đoán)*.
${cluesBlock}
## 5. Rollback đã làm

${rollbackBlock}
- Bản backup trước migrate (\`summary.txt\`): file \`${summary.backupFile}\`, sha256 \`${summary.backupSha256}\`.
- Ghi chú DB: **không** chạy \`migrate down\` trên production; nếu cần khôi phục dữ liệu phải dùng \`restore.sh\` vào DB rỗng.

## 6. Bằng chứng

Thư mục nguồn: \`${escapeUntrustedMarkdown(evidenceDir)}\`

| File | SHA-256 | Kích thước (bytes) |
|---|---|---|
${evidenceRows}

## 7. Việc tiếp theo

- [ ] Bổ sung kiểm thử hồi quy (\`regression_tests_and_followup_review\` theo \`RELEASE_POLICY.md\` §7).
- [ ] Review theo dõi sau sự cố và cập nhật \`POST_DEPLOY_RUNBOOK.md\` nếu phát hiện thiếu sót.
- [ ] Nếu là hotfix SEV1/SEV2: dùng ${refDisplay} làm \`incident_report_ref\` cho bước \`INCIDENT_POSTMORTEM\`.
- [ ] Owner (\`residoken-wq\`) xác nhận nguyên nhân và đóng postmortem.
`;
}

export async function runPostmortem({
  argv = process.argv.slice(2),
  repoRoot = DEFAULT_REPO_ROOT,
  cwd = process.cwd(),
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  let args;
  try {
    args = parsePostmortemCliArgs(argv, { repoRoot, cwd });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid arguments";
    stderr.write(`Argument error: ${msg}\n`);
    return 2;
  }

  let files;
  try {
    files = readEvidenceFiles(args.evidenceDir);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Evidence read error";
    stderr.write(`Evidence error: ${msg}\n`);
    return 2;
  }

  const summary = extractEvidenceSummary(files);
  const markdown = renderPostmortemMarkdown({
    incident: args.incident,
    version: args.version,
    evidenceDir: args.evidenceDir,
    incidentReportRef: args.incidentReportRef,
    files,
    summary,
  });

  try {
    fs.mkdirSync(path.dirname(args.outFile), { recursive: true });
    fs.writeFileSync(args.outFile, markdown, { encoding: "utf8", flag: "wx" });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Write error";
    stderr.write(`Output error: ${msg}\n`);
    return 2;
  }

  if (args.json) {
    stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          incident: args.incident,
          version: args.version,
          evidence_dir: args.evidenceDir,
          out_file: args.outFile,
          incident_report_ref: args.incidentReportRef,
          evidence_files: files.map((f) => ({ name: f.name, sha256: f.sha256, size_bytes: f.sizeBytes })),
        },
        null,
        2,
      )}\n`,
    );
  } else {
    stdout.write(`Wrote ${args.outFile}\n`);
    if (args.incidentReportRef) {
      stdout.write(`incident_report_ref=${args.incidentReportRef}\n`);
    }
    stdout.write(`evidence_files=${files.length}\n`);
  }

  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const code = await runPostmortem();
  process.exitCode = code;
}
