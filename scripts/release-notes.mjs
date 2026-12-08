#!/usr/bin/env node
/**
 * Generate draft release notes / changelog (`internal` or `end-user`) strictly from
 * local release manifest data (`manifest.json`) and optional local PR metadata / git log.
 *
 * Usage:
 *   pnpm release:notes --manifest <manifest.json> --out <file.md> [--audience internal|end-user] [--prs <file.json>] [--repo <owner/repo>] [--json]
 *
 * Security invariants:
 * - Strictly offline & local read-only (never calls network, `gh`, HTTP, or AI/LLM).
 * - Never overwrites an existing `--out` file (exits 1 via existence check + exclusive `wx` write).
 * - Rejects `--out` outside the repository (exit 2).
 * - Validates `manifest.json` via `@aidevteam/contracts` (`parseReleaseManifest`, SHA-40, image digests); invalid -> exit 2, writes nothing.
 * - Escapes all untrusted PR text via `escapeUntrustedMarkdown` + HTML/Markdown link/mention neutralization; links are constructed only from validated `repo` + integer PR number.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  escapeUntrustedMarkdown,
  validateOutDir,
  validateRepoArg,
  validateSha40,
} from "./lib/gh.mjs";
import { loadReleaseManifestContracts } from "./release-dossier.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

export const MAX_MANIFEST_BYTES = 256 * 1024;
export const MAX_PRS_FILE_BYTES = 1024 * 1024;
export const VALID_AUDIENCES = new Set(["internal", "end-user"]);

const IMAGE_SHA256_RE = /@(sha256:[0-9a-f]{64})$/;
const DATE_ARG_RE = /^\d{4}-\d{2}-\d{2}$/;
const CONV_COMMIT_RE = /^([a-z][a-z0-9-]*)(?:\(([^)]+)\))?(!)?:\s*(.+)$/i;
const MERGE_PR_RE = /^Merge pull request #(\d+)\b/i;
const SQUASH_PR_RE = /\(#(\d+)\)\s*$/;
const GITHUB_REMOTE_RE = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$|^git@github\.com:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/;

const INTERNAL_GROUPS = [
  { key: "feat", heading: "Tính năng mới (`feat`)" },
  { key: "fix", heading: "Sửa lỗi (`fix`)" },
  { key: "perf", heading: "Hiệu năng (`perf`)" },
  { key: "docs", heading: "Tài liệu (`docs`)" },
  { key: "test", heading: "Kiểm thử (`test`)" },
  { key: "chore", heading: "Bảo trì (`chore`)" },
  { key: "other", heading: "Thay đổi khác (`khác`)" },
];

const END_USER_GROUPS = [
  { key: "feat", heading: "Tính năng mới (`feat`)" },
  { key: "fix", heading: "Sửa lỗi (`fix`)" },
  { key: "perf", heading: "Cải thiện hiệu năng (`perf`)" },
];

const PRIMARY_PREFIXES = new Set(["feat", "fix", "perf", "docs", "test", "chore"]);

class ArgumentError extends Error {}
class OverwriteError extends Error {}

function resolveExistingAncestorRealpath(targetPath) {
  let cursor = path.resolve(targetPath);
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return fs.existsSync(cursor) ? fs.realpathSync(cursor) : cursor;
}

function isStrictlyInsideRepo(resolvedRoot, resolvedTarget) {
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    return false;
  }
  const realRoot = fs.existsSync(resolvedRoot) ? fs.realpathSync(resolvedRoot) : resolvedRoot;
  const realAncestor = resolveExistingAncestorRealpath(resolvedTarget);
  const ancestorRel = path.relative(realRoot, realAncestor);
  return !ancestorRel.startsWith("..") && !path.isAbsolute(ancestorRel);
}

export function validateOutFile(outArg, repoRoot = DEFAULT_REPO_ROOT, cwd = process.cwd()) {
  if (typeof outArg !== "string" || outArg.trim().length === 0) {
    throw new ArgumentError("--out <file.md> is required");
  }
  if (/[\r\n\0]/.test(outArg)) {
    throw new ArgumentError(`Invalid --out path: ${outArg}`);
  }
  const resolvedRoot = path.resolve(repoRoot);
  const resolvedOut = path.resolve(cwd, outArg);
  if (!isStrictlyInsideRepo(resolvedRoot, resolvedOut)) {
    throw new ArgumentError(`--out must be a file inside the repository: ${outArg}`);
  }
  let exists = fs.existsSync(resolvedOut);
  if (!exists) {
    try {
      fs.lstatSync(resolvedOut);
      exists = true;
    } catch {
      exists = false;
    }
  }
  if (exists) {
    throw new OverwriteError(`--out file already exists (refusing to overwrite): ${outArg}`);
  }
  // Reuse shared containment validation from scripts/lib/gh.mjs.
  return validateOutDir(outArg, repoRoot, cwd);
}

export function parseReleaseNotesCliArgs(argv, { repoRoot = DEFAULT_REPO_ROOT, cwd = process.cwd() } = {}) {
  let manifestArg = null;
  let outArg = null;
  let audience = null;
  let prsArg = null;
  let repo = null;
  let dateArg = null;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--manifest") {
      if (i + 1 >= argv.length || manifestArg !== null) throw new ArgumentError("Missing or duplicate --manifest argument");
      manifestArg = argv[++i];
    } else if (arg === "--out") {
      if (i + 1 >= argv.length || outArg !== null) throw new ArgumentError("Missing or duplicate --out argument");
      outArg = argv[++i];
    } else if (arg === "--audience") {
      if (i + 1 >= argv.length || audience !== null) throw new ArgumentError("Missing or duplicate --audience argument");
      const val = argv[++i];
      if (!VALID_AUDIENCES.has(val)) {
        throw new ArgumentError(`Invalid --audience value (expected internal or end-user): ${val}`);
      }
      audience = val;
    } else if (arg === "--prs") {
      if (i + 1 >= argv.length || prsArg !== null) throw new ArgumentError("Missing or duplicate --prs argument");
      prsArg = argv[++i];
    } else if (arg === "--repo") {
      if (i + 1 >= argv.length || repo !== null) throw new ArgumentError("Missing or duplicate --repo argument");
      repo = validateRepoArg(argv[++i]);
    } else if (arg === "--date") {
      if (i + 1 >= argv.length || dateArg !== null) throw new ArgumentError("Missing or duplicate --date argument");
      const val = argv[++i];
      if (!DATE_ARG_RE.test(val)) {
        throw new ArgumentError(`Invalid --date value (expected YYYY-MM-DD): ${val}`);
      }
      dateArg = val;
    } else {
      throw new ArgumentError(`Unknown or unexpected argument: ${arg}`);
    }
  }

  if (!manifestArg || manifestArg.trim().length === 0 || /[\r\n\0]/.test(manifestArg)) {
    throw new ArgumentError("--manifest <manifest.json> is required");
  }
  const manifestPath = path.resolve(cwd, manifestArg);
  const outFile = validateOutFile(outArg, repoRoot, cwd);
  const prsPath = prsArg ? path.resolve(cwd, prsArg) : null;
  if (prsArg !== null && (prsArg.trim().length === 0 || /[\r\n\0]/.test(prsArg))) {
    throw new ArgumentError("Invalid --prs path");
  }

  return {
    manifestPath,
    outFile,
    audience: audience ?? "internal",
    prsPath,
    repo,
    dateArg,
    json,
  };
}

function readBoundedUtf8File(filePath, maxBytes, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${label} file does not exist: ${filePath}`);
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    throw new Error(`${label} must be a regular file: ${filePath}`);
  }
  if (stat.size > maxBytes) {
    throw new Error(`${label} exceeds ${maxBytes} byte limit (${stat.size} bytes)`);
  }
  const buf = fs.readFileSync(filePath);
  if (buf.byteLength > maxBytes) {
    throw new Error(`${label} exceeds ${maxBytes} byte limit (${buf.byteLength} bytes)`);
  }
  return buf.toString("utf8");
}

export function escapeReleaseNotesText(text) {
  return escapeUntrustedMarkdown(text)
    .replace(/>/g, "&gt;")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/\\\](\s*)\(/g, "\\]$1\\(")
    .replace(/@(?!\u200B)/g, "@\u200B");
}

export function classifyPrTitle(rawTitle) {
  const normalized = String(rawTitle ?? "").replace(/[\r\n\t]+/g, " ").trim();
  const match = normalized.match(CONV_COMMIT_RE);
  if (!match) {
    return { group: "other", subject: normalized };
  }
  const prefix = match[1].toLowerCase();
  const group = PRIMARY_PREFIXES.has(prefix) ? prefix : "other";
  return { group, subject: match[4].trim(), rawTitle: normalized };
}

export function sanitizeEndUserSummary(rawSummary) {
  let text = String(rawSummary ?? "").replace(/[\r\n\t]+/g, " ").trim();
  // Strip merge commit boilerplate, markdown link targets, raw URLs, branch names, PR numbers, and task codes.
  text = text
    .replace(/^Merge pull request #\d+\s+from\s+\S+\s*/i, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\bfrom\s+[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+/gi, "")
    .replace(/\b(?:ai|hotfix|feat|fix|chore|release)\/[A-Za-z0-9_./-]+/gi, "")
    .replace(/\borigin\/[A-Za-z0-9_./-]+/gi, "")
    .replace(/(?:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)?#\d+\b/g, "")
    .replace(/\bPR\s*#?\d+\b/gi, "")
    .replace(/\[[A-Z]{1,8}-\d{1,8}[A-Z]?\]/g, "")
    .replace(/\b(?:P\d+-\d+[A-Z]?|OPS-\d+|TEST-\d+|QA-\d+|BL-\d+|INC-\d{8}-\d{3})\b/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\[\s*\]/g, "")
    .replace(/\b(?:see|at|from)\s*$/i, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^[-–—:\s]+|[-–—:\s]+$/g, "")
    .trim();

  if (text.length === 0) {
    return "Cải tiến hệ thống";
  }
  return escapeReleaseNotesText(text);
}

function unescapeDossierCell(text) {
  return String(text)
    .replace(/\\\|/g, "|")
    .replace(/&lt;/g, "<")
    .replace(/\\`/g, "`");
}

function loadPrMapFromFile(prsPath) {
  const rawText = readBoundedUtf8File(prsPath, MAX_PRS_FILE_BYTES, "--prs");
  const parsed = JSON.parse(rawText);
  const map = new Map();

  const entries = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.prs)
      ? parsed.prs
      : Array.isArray(parsed?.pull_requests)
        ? parsed.pull_requests
        : null;

  if (entries) {
    for (const item of entries) {
      if (!item || typeof item !== "object") continue;
      const num = Number(item.number);
      const title = typeof item.title === "string" ? item.title : typeof item.summary === "string" ? item.summary : null;
      if (Number.isSafeInteger(num) && num > 0 && title !== null) {
        map.set(num, title);
      }
    }
    return map;
  }

  if (parsed && typeof parsed === "object") {
    for (const [key, value] of Object.entries(parsed)) {
      const num = Number(key);
      if (!Number.isSafeInteger(num) || num <= 0) continue;
      if (typeof value === "string") {
        map.set(num, value);
      } else if (value && typeof value === "object") {
        const title = typeof value.title === "string" ? value.title : typeof value.summary === "string" ? value.summary : null;
        if (title !== null) map.set(num, title);
      }
    }
    return map;
  }

  throw new Error("--prs JSON must be an array or object mapping PR numbers to titles");
}

function loadPrMapFromGitLog(targetSha, prNumbers, repoRoot) {
  const map = new Map();
  if (prNumbers.length === 0) return map;
  const needed = new Set(prNumbers);

  try {
    const out = execFileSync(
      "git",
      ["log", "-n", "500", "--format=%s%x1f%b%x1e", targetSha],
      { shell: false, encoding: "utf8", cwd: repoRoot, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] },
    );
    for (const record of out.split("\x1e")) {
      const trimmed = record.trim();
      if (!trimmed) continue;
      const [subject = "", body = ""] = trimmed.split("\x1f");
      const mergeMatch = subject.match(MERGE_PR_RE);
      if (mergeMatch) {
        const num = Number(mergeMatch[1]);
        if (needed.has(num) && !map.has(num)) {
          const titleLine = body.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim();
          map.set(num, titleLine || subject.trim());
        }
        continue;
      }
      const squashMatch = subject.match(SQUASH_PR_RE);
      if (squashMatch) {
        const num = Number(squashMatch[1]);
        if (needed.has(num) && !map.has(num)) {
          map.set(num, subject.replace(SQUASH_PR_RE, "").trim());
        }
      }
    }
  } catch {
    // Target SHA may not exist in local git history (e.g. fixture manifest); ignore cleanly.
  }
  return map;
}

function loadSiblingReleaseManifestMetadata(manifestPath) {
  const siblingPath = path.join(path.dirname(manifestPath), "RELEASE_MANIFEST.md");
  if (!fs.existsSync(siblingPath)) {
    return { repo: null, prMap: new Map() };
  }
  try {
    const text = readBoundedUtf8File(siblingPath, MAX_PRS_FILE_BYTES, "RELEASE_MANIFEST.md");
    let repo = null;
    const repoMatch = text.match(/\|\s*Repo\s*\|\s*`([^`]+)`\s*\|/);
    if (repoMatch) {
      try {
        repo = validateRepoArg(repoMatch[1].trim());
      } catch {
        repo = null;
      }
    }
    const prMap = new Map();
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\|\s*#(\d+)\s*\|\s*[^|]+\|\s*(.+?)\s*\|$/);
      if (m) {
        const num = Number(m[1]);
        if (Number.isSafeInteger(num) && num > 0 && !prMap.has(num)) {
          prMap.set(num, unescapeDossierCell(m[2]));
        }
      }
    }
    return { repo, prMap };
  } catch {
    return { repo: null, prMap: new Map() };
  }
}

function detectRepoFromGitOrigin(repoRoot) {
  try {
    const remoteUrl = execFileSync("git", ["remote", "get-url", "origin"], {
      shell: false,
      encoding: "utf8",
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const match = remoteUrl.match(GITHUB_REMOTE_RE);
    const slug = match?.[1] ?? match?.[2] ?? null;
    return slug ? validateRepoArg(slug) : null;
  } catch {
    return null;
  }
}

function extractImageDigest(ref) {
  const match = String(ref).match(IMAGE_SHA256_RE);
  return match ? match[1] : null;
}

function validateAndLoadManifest(manifestPath, contracts) {
  const rawText = readBoundedUtf8File(manifestPath, MAX_MANIFEST_BYTES, "--manifest");
  let rawJson;
  try {
    rawJson = JSON.parse(rawText);
  } catch {
    throw new Error("Invalid manifest JSON");
  }

  const parsed = contracts.parseReleaseManifest(rawJson);
  if (!parsed.ok) {
    throw new Error(`Invalid manifest (${parsed.issues.join(", ")})`);
  }

  const manifest = parsed.manifest;
  validateSha40(manifest.target_sha, "target_sha");

  for (const img of manifest.images) {
    if (!extractImageDigest(img.ref)) {
      throw new Error(`Invalid manifest image digest for ${img.name}`);
    }
  }

  const manifestDigest = contracts.computeReleaseManifestDigest(manifest);
  return { manifest, manifestDigest };
}

function buildPrGroups(manifest, prTitleMap) {
  const groups = {
    feat: [],
    fix: [],
    perf: [],
    docs: [],
    test: [],
    chore: [],
    other: [],
  };

  for (const prNumber of manifest.pull_requests) {
    const rawTitle = prTitleMap.get(prNumber) ?? `PR #${prNumber}`;
    const classified = classifyPrTitle(rawTitle);
    groups[classified.group].push({
      number: prNumber,
      rawTitle: String(rawTitle).replace(/[\r\n\t]+/g, " ").trim(),
      subject: classified.subject,
    });
  }
  return groups;
}

function renderIdentityRows(manifest, manifestDigest, createdDate) {
  const apiImage = manifest.images.find((i) => i.name === "api") ?? null;
  const webImage = manifest.images.find((i) => i.name === "web") ?? null;
  const extraImages = manifest.images.filter((i) => i.name !== "api" && i.name !== "web");

  const pipelineText = manifest.pipeline_runs
    .map((r) => `\`${escapeUntrustedMarkdown(r.run_id)}\` (\`${escapeUntrustedMarkdown(r.workflow)}\`)`)
    .join(" · ");

  const rows = [
    `| Phiên bản | \`${manifest.release_version}\` |`,
    `| Dự án | \`${manifest.project_slug}\` |`,
    `| \`target_sha\` | \`${manifest.target_sha}\` |`,
    `| Image \`api\` | ${apiImage ? `\`${apiImage.ref}\`` : "`CHƯA CÓ`"} |`,
    `| Digest \`api\` | ${apiImage ? `\`${extractImageDigest(apiImage.ref)}\`` : "`CHƯA CÓ`"} |`,
    `| Image \`web\` | ${webImage ? `\`${webImage.ref}\`` : "`CHƯA CÓ`"} |`,
    `| Digest \`web\` | ${webImage ? `\`${extractImageDigest(webImage.ref)}\`` : "`CHƯA CÓ`"} |`,
  ];

  for (const img of extraImages) {
    rows.push(`| Image \`${img.name}\` | \`${img.ref}\` (\`${extractImageDigest(img.ref)}\`) |`);
  }

  rows.push(
    `| \`pipeline_run_id\` | ${pipelineText} |`,
    `| \`release_manifest_digest\` | \`${manifestDigest}\` |`,
    `| Ngày tạo | \`${createdDate}\` |`,
    `| Trạng thái | \`DRAFT — chưa được duyệt\` |`,
  );

  return rows.join("\n");
}

function renderInternalMarkdown({ manifest, manifestDigest, createdDate, repo, groups }) {
  const groupSections = [];
  for (const def of INTERNAL_GROUPS) {
    const items = groups[def.key];
    if (items.length === 0) continue;
    const lines = items.map((pr) => {
      const safeTitle = escapeReleaseNotesText(pr.rawTitle);
      const prLabel = repo
        ? `[#${pr.number}](https://github.com/${repo}/pull/${pr.number})`
        : `#${pr.number}`;
      return `- ${prLabel} — ${safeTitle}`;
    });
    groupSections.push(`### ${def.heading}\n\n${lines.join("\n")}`);
  }

  const prBody =
    groupSections.length > 0
      ? groupSections.join("\n\n")
      : "- Không có PR nào trong manifest.";

  const migrationLines =
    manifest.migrations.length > 0
      ? manifest.migrations.map((m) => `- \`${m}\``).join("\n")
      : "- (không có)";

  return [
    `# Release Notes ${manifest.release_version} (Internal)`,
    "",
    "> **Trạng thái: `DRAFT — chưa được duyệt`** · Sinh tự động từ `manifest.json` (chỉ đọc dữ liệu cục bộ, không gọi mạng). Bản nháp phải được người duyệt trước khi phát hành.",
    "",
    "## 1. Định danh",
    "",
    "| Trường | Giá trị |",
    "|---|---|",
    renderIdentityRows(manifest, manifestDigest, createdDate),
    "",
    "## 2. Thay đổi theo nhóm Conventional Commit",
    "",
    prBody,
    "",
    "## 3. Migration",
    "",
    migrationLines,
    "",
  ].join("\n");
}

function renderEndUserMarkdown({ manifest, manifestDigest, createdDate, groups }) {
  const groupSections = [];
  for (const def of END_USER_GROUPS) {
    const items = groups[def.key];
    if (items.length === 0) continue;
    const lines = items.map((pr) => `- ${sanitizeEndUserSummary(pr.subject)}`);
    groupSections.push(`### ${def.heading}\n\n${lines.join("\n")}`);
  }

  const body =
    groupSections.length > 0
      ? groupSections.join("\n\n")
      : "- Không có thay đổi hướng người dùng trong bản phát hành này.";

  return [
    `# Release Notes ${manifest.release_version}`,
    "",
    "> **Trạng thái: `DRAFT — chưa được duyệt`** · Bản nháp thông tin phát hành (chỉ đọc dữ liệu cục bộ). Phải được người duyệt trước khi công bố.",
    "",
    "## 1. Định danh",
    "",
    "| Trường | Giá trị |",
    "|---|---|",
    renderIdentityRows(manifest, manifestDigest, createdDate),
    "",
    "## 2. Điểm mới & Cải thiện",
    "",
    body,
    "",
  ].join("\n");
}

export async function runReleaseNotes({
  argv = process.argv.slice(2),
  repoRoot = DEFAULT_REPO_ROOT,
  cwd = process.cwd(),
  now = () => new Date(),
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  let args;
  try {
    args = parseReleaseNotesCliArgs(argv, { repoRoot, cwd });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid arguments";
    if (err instanceof OverwriteError) {
      stderr.write(`Overwrite refused: ${msg}\n`);
      return 1;
    }
    stderr.write(`Argument error: ${msg}\n`);
    return 2;
  }

  let contracts;
  try {
    contracts = await loadReleaseManifestContracts(repoRoot).catch(() =>
      loadReleaseManifestContracts(DEFAULT_REPO_ROOT),
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to load contracts";
    stderr.write(`Contract error: ${msg}\n`);
    return 2;
  }

  let loaded;
  try {
    loaded = validateAndLoadManifest(args.manifestPath, contracts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid manifest";
    stderr.write(`Manifest error: ${msg}\n`);
    return 2;
  }

  const { manifest, manifestDigest } = loaded;
  const siblingMeta = loadSiblingReleaseManifestMetadata(args.manifestPath);
  const resolvedRepo = args.repo ?? siblingMeta.repo ?? detectRepoFromGitOrigin(repoRoot);

  const prTitleMap = new Map();
  if (args.prsPath) {
    let filePrMap;
    try {
      filePrMap = loadPrMapFromFile(args.prsPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid --prs file";
      stderr.write(`PR metadata error: ${msg}\n`);
      return 2;
    }
    for (const [k, v] of filePrMap) prTitleMap.set(k, v);
  }

  const missingFromFile = manifest.pull_requests.filter((n) => !prTitleMap.has(n));
  if (missingFromFile.length > 0) {
    for (const [k, v] of loadPrMapFromGitLog(manifest.target_sha, missingFromFile, repoRoot)) {
      if (!prTitleMap.has(k)) prTitleMap.set(k, v);
    }
  }
  for (const [k, v] of siblingMeta.prMap) {
    if (!prTitleMap.has(k)) prTitleMap.set(k, v);
  }

  const createdDate = args.dateArg ?? now().toISOString().slice(0, 10);
  const groups = buildPrGroups(manifest, prTitleMap);
  const markdown =
    args.audience === "end-user"
      ? renderEndUserMarkdown({ manifest, manifestDigest, createdDate, groups })
      : renderInternalMarkdown({
          manifest,
          manifestDigest,
          createdDate,
          repo: resolvedRepo,
          groups,
        });

  try {
    fs.mkdirSync(path.dirname(args.outFile), { recursive: true });
    fs.writeFileSync(args.outFile, markdown, { encoding: "utf8", flag: "wx" });
  } catch (err) {
    const code = err && typeof err === "object" ? err.code : null;
    const msg = err instanceof Error ? err.message : "Write error";
    if (code === "EEXIST") {
      stderr.write(`Overwrite refused: --out file already exists: ${args.outFile}\n`);
      return 1;
    }
    stderr.write(`Output error: ${msg}\n`);
    return 1;
  }

  if (args.json) {
    stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          audience: args.audience,
          release_version: manifest.release_version,
          project_slug: manifest.project_slug,
          target_sha: manifest.target_sha,
          manifest_digest: manifestDigest,
          created_date: createdDate,
          images: manifest.images,
          pipeline_runs: manifest.pipeline_runs,
          pull_requests: manifest.pull_requests,
          migrations: manifest.migrations,
          groups: Object.fromEntries(
            Object.entries(groups).map(([k, list]) => [k, list.map((p) => p.number)]),
          ),
          out_file: args.outFile,
        },
        null,
        2,
      )}\n`,
    );
  } else {
    stdout.write(`Wrote ${args.outFile}\n`);
    stdout.write(
      `audience=${args.audience} version=${manifest.release_version} target_sha=${manifest.target_sha} manifest_digest=${manifestDigest}\n`,
    );
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const code = await runReleaseNotes();
  process.exitCode = code;
}
