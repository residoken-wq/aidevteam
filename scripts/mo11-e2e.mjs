#!/usr/bin/env node
/**
 * MO-11a: operator harness for the real E2E run of MO-11 (multi-org plan v1.1, Gate G2).
 * Drives a bounded_patch run on a remote_coding worker through the session-authenticated REST API and records
 * redacted evidence. It never approves, merges or deploys anything: the task contract is approved by a human in
 * the UI, the PR stays draft, and crash/late-callback faults are injected by the operator on the runner VPS.
 *
 * Usage:
 *   node scripts/mo11-e2e.mjs --base-url https://<control-center> --session-cookie-file <path> \
 *     --org <slug> --project <slug> --worker <slug> \
 *     --scenario happy|cancel|crash-observe|late-callback-observe \
 *     --contract <file.json> --allow-repo <owner/name> --out <dir> \
 *     [--json] [--timeout-min N] [--approval-wait-min N] [--observe-min N] [--poll-sec N] \
 *     [--task N] [--runner-unit <systemd unit>] [--cancel-retries] [--origin <url>]
 *
 *   node scripts/mo11-e2e.mjs --preflight --base-url https://<control-center> --session-cookie-file <path> \
 *     --org <slug> --project <slug> [--worker <slug>] [--task N] [--agent <slug>] [--allow-repo <owner/name>] [--json]
 *
 * Endpoints used (apps/api, all session-cookie authenticated; GET unless stated):
 *   /auth/me · /workers/:slug · /projects/:slug/github
 *   POST /projects/:p/tasks · PUT /projects/:p/tasks/:n/contract · POST /projects/:p/tasks/:n/transitions
 *   /projects/:p/tasks/:n · /projects/:p/tasks/:n/contract · POST /projects/:p/tasks/:n/dispatch
 *   /runs/:id · POST /runs/:id/cancel · /projects/:p/tasks/:n/runs · /projects/:p/tasks/:n/pull-requests
 *   /usage · /budgets
 *
 * Security invariants:
 * - The session cookie file is read once; its content is never printed or written to evidence. On POSIX the
 *   file must not be group/other accessible (mode & 0o077 === 0).
 * - https only (http allowed for loopback hosts), redirects are never followed (the cookie must not leave the host).
 * - Every server-provided text goes through `redact` from @aidevteam/contracts plus a literal cookie scrub.
 * - Exit codes: 0 PASS, 1 FAIL, 2 bad arguments / refused precondition, 3 UNVERIFIED.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { escapeUntrustedMarkdown } from "./lib/gh.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

export const SCENARIOS = ["happy", "cancel", "crash-observe", "late-callback-observe"];
export const SESSION_COOKIE_NAME = "__Host-cc_session";
export const TERMINAL_RUN_STATUSES = new Set(["SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"]);
export const DEFAULT_RUNNER_UNIT = "aidevteam-remote-worker.service";
/** A test repository name must carry one of these words; anything else is treated as a product repo (fail closed). */
export const TEST_REPO_NAME_RE = /(?:^|[-_.])(test|tests|sandbox|e2e|demo|playground|scratch|pilot)(?:$|[-_.])/i;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const COOKIE_VALUE_RE = /^[A-Za-z0-9._~+/=-]{16,4096}$/;
const UNIT_RE = /^[A-Za-z0-9@._-]{1,200}$/;
const SHA40_RE = /^[0-9a-f]{40}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DRAFT_PR_SUMMARY_RE =
  /^draft PR #(\d{1,9}) (https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d{1,9}) from (ai\/[A-Za-z0-9._/-]{1,200}) at ([0-9a-f]{40}): (.*); needs human review$/s;
const TESTS_PASSED_RE = /(\d+) test command\(s\) passed/;
const TESTS_NOT_RUN_RE = /(\d+) test command\(s\) not run/;
const MAX_LOG_CHARS = 4000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export class UsageError extends Error {}

// ---------------------------------------------------------------------------------------------------------------
// Argument parsing

function intArg(raw, flag, min, max) {
  if (typeof raw !== "string" || !/^\d{1,6}$/.test(raw)) throw new UsageError(`${flag} must be an integer`);
  const n = Number(raw);
  if (n < min || n > max) throw new UsageError(`${flag} must be between ${min} and ${max}`);
  return n;
}

export function parseMo11Args(argv) {
  const out = {
    preflight: false,
    baseUrl: null,
    cookieFile: null,
    org: null,
    project: null,
    worker: null,
    scenario: null,
    contract: null,
    allowRepo: null,
    out: null,
    json: false,
    timeoutMin: 30,
    approvalWaitMin: 30,
    observeMin: 3,
    pollSec: 5,
    task: null,
    agent: null,
    runnerUnit: DEFAULT_RUNNER_UNIT,
    cancelRetries: false,
    origin: null,
  };
  const valueFlags = {
    "--base-url": "baseUrl",
    "--session-cookie-file": "cookieFile",
    "--org": "org",
    "--project": "project",
    "--worker": "worker",
    "--scenario": "scenario",
    "--contract": "contract",
    "--allow-repo": "allowRepo",
    "--out": "out",
    "--timeout-min": "timeoutMin",
    "--approval-wait-min": "approvalWaitMin",
    "--observe-min": "observeMin",
    "--poll-sec": "pollSec",
    "--task": "task",
    "--agent": "agent",
    "--runner-unit": "runnerUnit",
    "--origin": "origin",
  };
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--json" || flag === "--cancel-retries" || flag === "--preflight") {
      if (seen.has(flag)) throw new UsageError(`${flag} given twice`);
      seen.add(flag);
      const key = flag === "--json" ? "json" : flag === "--preflight" ? "preflight" : "cancelRetries";
      out[key] = true;
      continue;
    }
    const key = valueFlags[flag];
    if (!key) throw new UsageError(`Unknown argument: ${flag}`);
    if (seen.has(flag)) throw new UsageError(`${flag} given twice`);
    seen.add(flag);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new UsageError(`${flag} needs a value`);
    i++;
    out[key] = value;
  }

  for (const [flag, key] of [
    ["--base-url", "baseUrl"],
    ["--session-cookie-file", "cookieFile"],
    ["--org", "org"],
    ["--project", "project"],
  ]) {
    if (out[key] === null) throw new UsageError(`${flag} is required`);
  }
  if (!out.preflight) {
    for (const [flag, key] of [
      ["--worker", "worker"],
      ["--scenario", "scenario"],
      ["--contract", "contract"],
      ["--allow-repo", "allowRepo"],
      ["--out", "out"],
    ]) {
      if (out[key] === null) throw new UsageError(`${flag} is required`);
    }
  }
  for (const [flag, key] of [
    ["--org", "org"],
    ["--project", "project"],
  ]) {
    if (!SLUG_RE.test(out[key])) throw new UsageError(`${flag} must be a slug`);
  }
  for (const [flag, key] of [
    ["--worker", "worker"],
    ["--agent", "agent"],
  ]) {
    if (out[key] !== null && !SLUG_RE.test(out[key])) throw new UsageError(`${flag} must be a slug`);
  }
  if (out.scenario !== null && !SCENARIOS.includes(out.scenario)) {
    throw new UsageError(`--scenario must be one of ${SCENARIOS.join("|")}`);
  }
  if (out.allowRepo !== null && (!REPO_RE.test(out.allowRepo) || out.allowRepo.split("/").some((p) => p === "." || p === ".."))) {
    throw new UsageError("--allow-repo must be owner/name");
  }
  if (out.preflight && out.contract !== null && out.allowRepo === null) {
    throw new UsageError("--allow-repo is required when --contract is given");
  }
  if (!UNIT_RE.test(out.runnerUnit)) throw new UsageError("--runner-unit has invalid characters");
  out.baseUrl = validateBaseUrl(out.baseUrl, "--base-url");
  out.origin = out.origin === null ? new URL(out.baseUrl).origin : validateBaseUrl(out.origin, "--origin").replace(/\/$/, "");
  if (new URL(out.origin).origin !== out.origin) throw new UsageError("--origin must be an origin (scheme://host[:port])");
  out.timeoutMin = intArg(String(out.timeoutMin), "--timeout-min", 1, 240);
  out.approvalWaitMin = intArg(String(out.approvalWaitMin), "--approval-wait-min", 1, 240);
  out.observeMin = intArg(String(out.observeMin), "--observe-min", 1, 60);
  out.pollSec = intArg(String(out.pollSec), "--poll-sec", 1, 60);
  if (out.task !== null) out.task = intArg(out.task, "--task", 1, 999_999_999);
  if (out.preflight && out.cancelRetries) {
    throw new UsageError("--cancel-retries does not apply with --preflight");
  }
  if (!out.preflight && out.cancelRetries && (out.scenario === "happy" || out.scenario === "cancel")) {
    throw new UsageError("--cancel-retries only applies to crash-observe and late-callback-observe");
  }
  return out;
}

export function validateBaseUrl(raw, flag) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new UsageError(`${flag} is not a valid URL`);
  }
  if (url.username || url.password) throw new UsageError(`${flag} must not contain credentials`);
  if (url.search || url.hash) throw new UsageError(`${flag} must not contain a query or fragment`);
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new UsageError(`${flag} must use https (http only for loopback)`);
  }
  return url.toString().replace(/\/$/, "");
}

// ---------------------------------------------------------------------------------------------------------------
// Session cookie and contract file

/** Pure permission check so it can be tested on every platform. */
export function checkCookieFileMode(mode, platform) {
  if (platform === "win32") return;
  if ((mode & 0o077) !== 0) {
    throw new UsageError("--session-cookie-file must not be readable by group/other (chmod 600)");
  }
}

export function readSessionCookie(file, { platform = process.platform } = {}) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new UsageError("--session-cookie-file cannot be read");
  }
  if (!stat.isFile()) throw new UsageError("--session-cookie-file is not a regular file");
  if (stat.size > 8192) throw new UsageError("--session-cookie-file is too large");
  checkCookieFileMode(stat.mode, platform);
  let raw = fs.readFileSync(file, "utf8").trim();
  const prefix = `${SESSION_COOKIE_NAME}=`;
  if (raw.startsWith(prefix)) raw = raw.slice(prefix.length);
  // Never echo the content: the error says only that the format is wrong.
  if (!COOKIE_VALUE_RE.test(raw)) throw new UsageError("--session-cookie-file content has an unexpected format");
  return raw;
}

/**
 * Harness input file: `{ "repo": "owner/name", "task": { "title", "description"? }, "contract": TaskContract }`.
 * The task contract schema has no repo field, so the repo binding lives here and must equal --allow-repo.
 */
export function readHarnessContract(file, allowRepo) {
  let parsed;
  try {
    const stat = fs.statSync(file);
    if (stat.size > 256 * 1024) throw new UsageError("--contract file is too large");
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (err instanceof UsageError) throw err;
    throw new UsageError("--contract is not a readable JSON file");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new UsageError("--contract must be a JSON object");
  const allowedKeys = new Set(["repo", "task", "contract"]);
  for (const k of Object.keys(parsed)) if (!allowedKeys.has(k)) throw new UsageError(`--contract has unknown key: ${k}`);
  if (typeof parsed.repo !== "string" || !REPO_RE.test(parsed.repo)) throw new UsageError("--contract repo must be owner/name");
  if (parsed.repo.toLowerCase() !== allowRepo.toLowerCase()) {
    throw new UsageError("--allow-repo does not match the repo in --contract");
  }
  const repoName = allowRepo.split("/")[1];
  if (!TEST_REPO_NAME_RE.test(repoName)) {
    throw new UsageError(
      "--allow-repo does not look like a test repository (name must contain test/sandbox/e2e/demo/playground/scratch/pilot)",
    );
  }
  const task = parsed.task;
  if (!task || typeof task !== "object" || typeof task.title !== "string" || task.title.trim().length === 0) {
    throw new UsageError("--contract task.title is required");
  }
  if (task.description !== undefined && typeof task.description !== "string") {
    throw new UsageError("--contract task.description must be a string");
  }
  const contract = parsed.contract;
  if (!contract || typeof contract !== "object" || Array.isArray(contract)) throw new UsageError("--contract contract is required");
  if (typeof contract.objective !== "string" || !Array.isArray(contract.acceptanceCriteria)) {
    throw new UsageError("--contract contract needs objective and acceptanceCriteria (server validates the rest)");
  }
  return { repo: parsed.repo, task: { title: task.title, description: task.description }, contract };
}

// ---------------------------------------------------------------------------------------------------------------
// Redaction

export async function loadRedactor(repoRoot = DEFAULT_REPO_ROOT) {
  let contracts;
  try {
    contracts = await import("@aidevteam/contracts");
  } catch {
    const distPath = path.resolve(repoRoot, "packages/contracts/dist/index.js");
    if (!fs.existsSync(distPath)) throw new Error("@aidevteam/contracts is not built; run 'pnpm build:packages' first");
    contracts = await import(`file://${distPath.replace(/\\/g, "/")}`);
  }
  if (typeof contracts.redact !== "function") throw new Error("Missing redact export from @aidevteam/contracts");
  return contracts.redact;
}

export function makeScrubber(redact, secrets) {
  const literal = secrets.filter((s) => typeof s === "string" && s.length >= 8);
  return (value) => {
    if (value === null || value === undefined) return value;
    let s = String(value);
    for (const secret of literal) s = s.split(secret).join("[REDACTED]");
    return redact(s);
  };
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP client

export class ApiError extends Error {
  constructor(method, route, status, code) {
    super(`api_${status}_${code} (${method} ${route})`);
    this.status = status;
    this.code = code;
    this.route = route;
  }
}

function makeClient({ baseUrl, origin, cookie, fetchImpl, scrub }) {
  return async function call(method, route, body, extraHeaders = {}) {
    const headers = {
      Accept: "application/json",
      Cookie: `${SESSION_COOKIE_NAME}=${cookie}`,
      "X-Request-Id": `mo11-${crypto.randomUUID()}`,
      ...extraHeaders,
    };
    if (method !== "GET") headers.Origin = origin;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let res;
    try {
      res = await fetchImpl(`${baseUrl}${route}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
      });
    } catch {
      throw new ApiError(method, route, 0, "network_error");
    }
    const text = await res.text();
    if (text.length > MAX_RESPONSE_BYTES) throw new ApiError(method, route, res.status, "response_too_large");
    if (res.status >= 300 && res.status < 400) throw new ApiError(method, route, res.status, "redirect_refused");
    let json = null;
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        throw new ApiError(method, route, res.status, "invalid_json");
      }
    }
    if (res.status < 200 || res.status >= 300) {
      const raw = json && typeof json.message === "string" ? json.message : "error";
      const code = scrub(raw).replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 80) || "error";
      throw new ApiError(method, route, res.status, code);
    }
    return json;
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Cost snapshot (no per-run REST endpoint exists: provider_usage.run_id is not exposed, so we use deltas)

function microsOrNull(v) {
  return typeof v === "string" && /^\d{1,30}$/.test(v) ? BigInt(v) : null;
}

export async function snapshotCost(call) {
  const snap = { usage: null, budgets: null, error: null };
  try {
    const usage = await call("GET", "/usage");
    const coding = Array.isArray(usage?.by_purpose) ? usage.by_purpose.find((p) => p && p.purpose === "coding_patch") : null;
    const total = microsOrNull(usage?.totals?.estimated_cost_usd_micros);
    if (total === null || typeof usage?.month !== "string") throw new ApiError("GET", "/usage", 200, "unexpected_shape");
    snap.usage = {
      month: usage.month,
      totalMicros: total,
      reservedOpenMicros: microsOrNull(usage?.totals?.reserved_open_usd_micros) ?? 0n,
      codingPatchMicros: coding ? (microsOrNull(coding.estimated_cost_usd_micros) ?? 0n) : 0n,
      codingPatchRequests: coding?.requests ? Number(coding.requests.completed ?? 0) + Number(coding.requests.failed ?? 0) : 0,
    };
    const budgets = await call("GET", "/budgets");
    if (!Array.isArray(budgets?.orgBudgets) || typeof budgets?.month !== "string") {
      throw new ApiError("GET", "/budgets", 200, "unexpected_shape");
    }
    let used = 0n;
    for (const b of budgets.orgBudgets) {
      const m = microsOrNull(b?.usedUsdMicros);
      if (m === null) throw new ApiError("GET", "/budgets", 200, "unexpected_shape");
      used += m;
    }
    snap.budgets = { month: budgets.month, usedMicros: used };
  } catch (err) {
    snap.error = err instanceof ApiError ? `api_${err.status}_${err.code}` : "snapshot_failed";
  }
  return snap;
}

export function reconcileCost(before, after) {
  const out = {
    status: "UNVERIFIED",
    reason: null,
    usageDeltaMicros: null,
    budgetsDeltaMicros: null,
    codingPatchDeltaMicros: null,
    codingPatchRequestsDelta: null,
    runCostAttributable: false,
    reservedOpenMicrosAfter: null,
  };
  if (before.error || after.error || !before.usage || !after.usage || !before.budgets || !after.budgets) {
    out.reason = before.error || after.error || "snapshot_missing";
    return out;
  }
  if (before.usage.month !== after.usage.month || before.budgets.month !== after.budgets.month || after.usage.month !== after.budgets.month) {
    out.reason = "month_changed_between_snapshots";
    return out;
  }
  const usageDelta = after.usage.totalMicros - before.usage.totalMicros;
  const budgetsDelta = after.budgets.usedMicros - before.budgets.usedMicros;
  out.usageDeltaMicros = usageDelta.toString();
  out.budgetsDeltaMicros = budgetsDelta.toString();
  out.codingPatchDeltaMicros = (after.usage.codingPatchMicros - before.usage.codingPatchMicros).toString();
  out.codingPatchRequestsDelta = after.usage.codingPatchRequests - before.usage.codingPatchRequests;
  out.runCostAttributable = out.codingPatchRequestsDelta <= 1 && usageDelta === after.usage.codingPatchMicros - before.usage.codingPatchMicros;
  out.reservedOpenMicrosAfter = after.usage.reservedOpenMicros.toString();
  if (usageDelta < 0n || budgetsDelta < 0n) {
    out.status = "FAIL";
    out.reason = "negative_delta";
  } else if (usageDelta !== budgetsDelta) {
    out.status = "FAIL";
    out.reason = "usage_and_budgets_disagree";
  } else {
    out.status = "PASS";
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Evidence

function check(id, label, status, detail) {
  return { id, label, status, detail: detail ?? "" };
}

export function overallStatus(checks) {
  if (checks.some((c) => c.status === "FAIL")) return "FAIL";
  if (checks.some((c) => c.status === "UNVERIFIED")) return "UNVERIFIED";
  return "PASS";
}

const T_ID_MAP = {
  happy: [
    ["T10", "Nghĩa không có trong repo (UAT v1.0 SOURCE_MISSING; kế hoạch v1.1 chỉ ghi T10 ở Gate G2). Bằng chứng run thật dưới đây chỉ là đầu vào, Owner chốt nghĩa."],
    ["T12", "Nghĩa không có trong repo (UAT v1.0 SOURCE_MISSING). Như T10."],
    ["T13", "ADR-011 §5: run không push được vào `main` (ruleset) và chỉ tạo PR nháp. Phần PR nháp quan sát được ở đây; phần ruleset `main` của repo thử cần `pnpm ruleset:evidence`."],
    ["T08", "D-2026-12-23-03: credential runner (thu hồi/hết hạn → 401, cap). Run thật chứng minh credential org hoạt động; thu hồi/hết hạn không kiểm ở kịch bản này."],
  ],
  cancel: [["T10/T12", "Nghĩa không có trong repo (UAT v1.0 SOURCE_MISSING). Ghi nhận hủy run và không có PR."]],
  "crash-observe": [
    ["T08", "D-2026-12-23-03: lease hết hạn qua reaper sau khi worker mất (một phần của T08)."],
    ["T10/T12", "Nghĩa không có trong repo (UAT v1.0 SOURCE_MISSING)."],
  ],
  "late-callback-observe": [
    ["T08", "D-2026-12-23-03: worker không hoàn tất được run sau khi mất lease."],
    ["T10/T12", "Nghĩa không có trong repo (UAT v1.0 SOURCE_MISSING)."],
  ],
};

function fenceSafe(text) {
  return String(text).replace(/`{3,}/g, "'''");
}

export function renderEvidenceMarkdown(ev) {
  const cell = (v) => escapeUntrustedMarkdown(v === null || v === undefined ? "—" : String(v));
  const lines = [];
  lines.push(`# Bằng chứng MO-11 — kịch bản \`${ev.scenario}\``);
  lines.push("");
  lines.push(`> Sinh bởi \`scripts/mo11-e2e.mjs\` (MO-11a). Kết quả tổng: **${ev.overall}** (tính trên mục 2). Mục không quan sát được ghi \`UNVERIFIED\`.`);
  lines.push("");
  lines.push("## 1. Thông tin chung");
  lines.push("");
  lines.push("| Mục | Giá trị |");
  lines.push("|---|---|");
  lines.push(`| Thời điểm bắt đầu (UTC) | ${cell(ev.startedAt)} |`);
  lines.push(`| Thời điểm kết thúc (UTC) | ${cell(ev.finishedAt)} |`);
  lines.push(`| Org | ${cell(ev.org)} |`);
  lines.push(`| Project | ${cell(ev.project)} |`);
  lines.push(`| Worker | ${cell(ev.worker)} |`);
  lines.push(`| Repo thử | ${cell(ev.repo)} |`);
  lines.push(`| Task | ${cell(ev.taskNumber)} |`);
  lines.push(`| Run ID | ${cell(ev.run?.id)} |`);
  lines.push(`| Trạng thái run | ${cell(ev.run?.status)} |`);
  lines.push(`| error_code | ${cell(ev.run?.errorCode)} |`);
  lines.push(`| Head SHA | ${cell(ev.result?.headSha)} |`);
  lines.push(`| PR nháp | ${cell(ev.result?.prUrl)} |`);
  lines.push(`| Kết quả test | ${cell(ev.result?.tests)} |`);
  lines.push("");
  lines.push("## 2. Kiểm tra");
  lines.push("");
  lines.push("| ID | Kiểm tra | Kết quả | Chi tiết |");
  lines.push("|---|---|---|---|");
  for (const c of ev.checks) lines.push(`| ${cell(c.id)} | ${cell(c.label)} | **${c.status}** | ${cell(c.detail)} |`);
  lines.push("");
  lines.push("### Mục harness không quan sát được (không tính vào kết quả tổng)");
  lines.push("");
  if (ev.notObserved.length === 0) lines.push("- (không có)");
  for (const c of ev.notObserved) lines.push(`- ${cell(c.id)} ${cell(c.label)}: **${c.status}** — ${cell(c.detail)}`);
  lines.push("");
  lines.push("## 3. Đối soát chi phí");
  lines.push("");
  const cost = ev.cost;
  lines.push("Không có endpoint REST cho chi phí từng run, nên so delta giữa `GET /usage` và `GET /budgets` trước và sau run.");
  lines.push("");
  lines.push("| Mục | Giá trị (micro USD) |");
  lines.push("|---|---|");
  lines.push(`| Delta \`/usage\` totals.estimated_cost_usd_micros | ${cell(cost?.usageDeltaMicros)} |`);
  lines.push(`| Delta \`/budgets\` tổng orgBudgets[].usedUsdMicros | ${cell(cost?.budgetsDeltaMicros)} |`);
  lines.push(`| Delta purpose \`coding_patch\` | ${cell(cost?.codingPatchDeltaMicros)} |`);
  lines.push(`| Số request \`coding_patch\` tăng | ${cell(cost?.codingPatchRequestsDelta)} |`);
  lines.push(`| Gán được cho run này (không có hoạt động khác) | ${cell(cost ? (cost.runCostAttributable ? "có" : "không / UNVERIFIED") : null)} |`);
  lines.push(`| reserved còn mở sau run | ${cell(cost?.reservedOpenMicrosAfter)} |`);
  lines.push(`| Kết quả | **${cost?.status ?? "UNVERIFIED"}** ${cell(cost?.reason ?? "")} |`);
  lines.push("");
  if (ev.operatorSteps.length > 0) {
    lines.push("## 4. Bước operator đã được nhắc");
    lines.push("");
    lines.push("Harness không tự gây lỗi runner. Việc operator có làm đúng bước hay không: `UNVERIFIED` (đối chiếu journal runner).");
    lines.push("");
    for (const s of ev.operatorSteps) lines.push(`- ${cell(s.at)}: ${cell(s.text)}`);
    lines.push("");
  }
  if (ev.retries.length > 0) {
    lines.push("## 5. Run retry sinh ra");
    lines.push("");
    lines.push("| Run ID | Trạng thái | Hủy bởi harness |");
    lines.push("|---|---|---|");
    for (const r of ev.retries) lines.push(`| ${cell(r.id)} | ${cell(r.status)} | ${cell(r.cancelled ? "có" : "không")} |`);
    lines.push("");
  }
  lines.push("## 6. Log run (đã redact, cắt ngắn)");
  lines.push("");
  lines.push("```text");
  lines.push(fenceSafe(ev.run?.summary ?? "(không có summary)"));
  lines.push("---");
  lines.push(fenceSafe(ev.run?.log ?? "(không có log)"));
  lines.push("```");
  lines.push("");
  lines.push("## 7. Ánh xạ T-ID (Gate G2)");
  lines.push("");
  lines.push("| T-ID | Nguồn nghĩa và phạm vi bằng chứng |");
  lines.push("|---|---|");
  for (const [t, text] of T_ID_MAP[ev.scenario]) lines.push(`| ${t} | ${cell(text)} |`);
  lines.push("");
  lines.push("## 8. Owner cần kiểm tra");
  lines.push("");
  lines.push("- Mở link PR nháp (nếu có), xác nhận PR vẫn draft và không merge.");
  lines.push("- Đối chiếu Run ID với màn hình run trong Control Center.");
  lines.push("- Mọi mục `UNVERIFIED` ở trên.");
  lines.push("");
  return lines.join("\n");
}

function writeEvidence(outDir, ev) {
  const dir = path.join(outDir, "evidence");
  fs.mkdirSync(dir, { recursive: true });
  const base = `${ev.run?.id ?? `no-run-${Date.now()}`}-${ev.scenario}`;
  const mdPath = path.join(dir, `${base}.md`);
  const jsonPath = path.join(dir, `${base}.json`);
  if (fs.existsSync(mdPath) || fs.existsSync(jsonPath)) throw new Error(`evidence already exists: ${mdPath}`);
  fs.writeFileSync(mdPath, renderEvidenceMarkdown(ev), { encoding: "utf8", flag: "wx", mode: 0o644 });
  fs.writeFileSync(jsonPath, `${JSON.stringify(ev, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o644 });
  return { mdPath, jsonPath };
}

// ---------------------------------------------------------------------------------------------------------------
// Scenario helpers

export function parseRunSummary(summary) {
  if (typeof summary !== "string") return null;
  const m = DRAFT_PR_SUMMARY_RE.exec(summary);
  if (!m) return null;
  const counts = m[5];
  let tests = "không có testCommands";
  const passed = TESTS_PASSED_RE.exec(counts);
  const notRun = TESTS_NOT_RUN_RE.exec(counts);
  if (passed) tests = `${passed[1]} lệnh test passed`;
  else if (notRun) tests = `${notRun[1]} lệnh test không chạy`;
  return { prNumber: Number(m[1]), prUrl: m[2], branch: m[3], headSha: m[4], tests, testsPassed: Boolean(passed), testsNotRun: Boolean(notRun) };
}

function encodeSeg(s) {
  return encodeURIComponent(s);
}

/** Map a run DTO to the fields evidence keeps; free text is scrubbed and cut. */
function runView(run, scrub) {
  if (!run || typeof run !== "object") return null;
  const id = typeof run.id === "string" && UUID_RE.test(run.id) ? run.id : null;
  return {
    id,
    status: typeof run.status === "string" ? run.status.replace(/[^A-Z_]/g, "") : null,
    attempt: Number.isInteger(run.attempt) ? run.attempt : null,
    errorCode: typeof run.errorCode === "string" ? scrub(run.errorCode).slice(0, 100) : null,
    queuedAt: typeof run.queuedAt === "string" ? run.queuedAt.slice(0, 40) : null,
    startedAt: typeof run.startedAt === "string" ? run.startedAt.slice(0, 40) : null,
    finishedAt: typeof run.finishedAt === "string" ? run.finishedAt.slice(0, 40) : null,
    retryOf: typeof run.retryOf === "string" ? run.retryOf.slice(0, 40) : null,
    summary: typeof run.outputSummary === "string" ? scrub(run.outputSummary).slice(0, 2000) : null,
    log: typeof run.log === "string" ? scrub(run.log).slice(-MAX_LOG_CHARS) : null,
  };
}

async function pollRun(ctx, runId, untilFn, deadlineMs) {
  let last = null;
  while (ctx.now() < deadlineMs) {
    last = await ctx.call("GET", `/runs/${runId}`);
    if (untilFn(last)) return { run: last, timedOut: false };
    await ctx.sleep(ctx.pollMs);
  }
  if (last === null) last = await ctx.call("GET", `/runs/${runId}`);
  return { run: last, timedOut: !untilFn(last) };
}

async function listTaskPrs(ctx, taskNumber) {
  const res = await ctx.call("GET", `/projects/${encodeSeg(ctx.args.project)}/tasks/${taskNumber}/pull-requests`);
  return Array.isArray(res?.items) ? res.items : [];
}

function prKey(pr) {
  return `${pr?.repoFullName}#${pr?.number}`;
}

async function prepareTask(ctx, input) {
  const p = encodeSeg(ctx.args.project);
  let taskNumber = ctx.args.task;
  if (taskNumber === null) {
    const created = await ctx.call("POST", `/projects/${p}/tasks`, {
      title: input.task.title,
      ...(input.task.description !== undefined ? { description: input.task.description } : {}),
      priority: "low",
    });
    if (!Number.isInteger(created?.number)) throw new ApiError("POST", "/projects/:p/tasks", 201, "unexpected_shape");
    taskNumber = created.number;
    ctx.log(`Đã tạo task #${taskNumber}.`);
    await ctx.call("PUT", `/projects/${p}/tasks/${taskNumber}/contract`, input.contract);
    ctx.log("Đã ghi contract.");
  }
  const task = await ctx.call("GET", `/projects/${p}/tasks/${taskNumber}`);
  if (task?.status === "BACKLOG") {
    await ctx.call("POST", `/projects/${p}/tasks/${taskNumber}/transitions`, { expectedFrom: "BACKLOG", to: "TODO" });
  } else if (task?.status !== "TODO" && task?.status !== "IN_PROGRESS") {
    throw new UsageError(`task #${taskNumber} is not dispatchable (status ${String(task?.status).slice(0, 20)})`);
  }

  // Contract approval is a human decision (UI). The harness only waits for it.
  const deadline = ctx.now() + ctx.args.approvalWaitMin * 60_000;
  let prompted = false;
  for (;;) {
    const c = await ctx.call("GET", `/projects/${p}/tasks/${taskNumber}/contract`);
    if (ctx.args.task !== null && JSON.stringify(canonical(c?.contract)) !== JSON.stringify(canonical(input.contract))) {
      throw new UsageError(`task #${taskNumber} contract differs from --contract`);
    }
    if (c?.approval?.matchesCurrentContract === true) break;
    if (!prompted) {
      ctx.operatorStep(
        `Duyệt contract của task #${taskNumber} trong Control Center (người duyệt, không phải harness). Harness chờ tối đa ${ctx.args.approvalWaitMin} phút.`,
      );
      prompted = true;
    }
    if (ctx.now() >= deadline) throw new UsageError(`contract of task #${taskNumber} was not approved in time`);
    await ctx.sleep(ctx.pollMs);
  }
  return taskNumber;
}

function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    const out = {};
    for (const k of Object.keys(v).sort()) if (v[k] !== undefined && v[k] !== null) out[k] = canonical(v[k]);
    return out;
  }
  return v;
}

async function preflight(ctx) {
  const me = await ctx.call("GET", "/auth/me");
  const active = me?.activeOrg;
  if (!active || active.slug !== ctx.args.org) {
    throw new UsageError(`active org of the session is not ${ctx.args.org}; switch org in the UI first`);
  }
  const perms = new Set(Array.isArray(active.permissions) ? active.permissions : []);
  for (const need of ["task:write", "dispatch:execute", "run:read", "worker:read", "project:read"]) {
    if (!perms.has(need)) throw new UsageError(`session lacks permission ${need} in org ${ctx.args.org}`);
  }
  const worker = await ctx.call("GET", `/workers/${encodeSeg(ctx.args.worker)}`);
  if (worker?.type !== "remote_coding") throw new UsageError("--worker is not a remote_coding worker");
  if (worker.enabled !== true || worker.archivedAt) throw new UsageError("--worker is disabled or archived");
  if (worker.projectSlug !== null && worker.projectSlug !== ctx.args.project) throw new UsageError("--worker is bound to another project");
  const gh = await ctx.call("GET", `/projects/${encodeSeg(ctx.args.project)}/github`);
  const linked = (Array.isArray(gh?.repos) ? gh.repos : []).filter((r) => r && !r.removed && !r.archived);
  if (linked.length !== 1) throw new UsageError("project must have exactly one linked, active repository");
  if (String(linked[0].fullName).toLowerCase() !== ctx.args.allowRepo.toLowerCase()) {
    throw new UsageError("repository linked to the project does not match --allow-repo");
  }
  return { costReadable: perms.has("provider_account:read") };
}

function preflightApiFailure(err, scrub) {
  if (err instanceof ApiError && err.status === 403) {
    return { status: "UNVERIFIED", detail: scrub(`api_403_${err.code} (thiếu quyền đọc)`) };
  }
  if (err instanceof ApiError) {
    return { status: "FAIL", detail: scrub(`api_${err.status}_${err.code}`) };
  }
  return { status: "FAIL", detail: "error" };
}

export function renderPreflightTable(checks, overall, { org, project }) {
  const cleanCell = (v) => String(v ?? "").replace(/[\r\n|]+/g, " ").trim();
  const lines = [
    `MO-11 Preflight (GET-only) — org=${org}, project=${project}`,
    "| ID | Kiểm tra | Kết quả | Chi tiết |",
    "|---|---|---|---|",
  ];
  for (const c of checks) {
    lines.push(`| ${cleanCell(c.id)} | ${cleanCell(c.label)} | ${c.status} | ${cleanCell(c.detail)} |`);
  }
  lines.push(`Kết quả tổng: ${overall}`);
  return `${lines.join("\n")}\n`;
}

/**
 * Read-only G2 preflight (`--preflight`): issues ONLY GET requests and prints a PASS/FAIL/UNVERIFIED table.
 * Exit codes: 0 all PASS, 1 any FAIL, 2 bad arguments, 3 any UNVERIFIED (no FAIL).
 */
async function runPreflightMode(ctx, stdout) {
  const get = (route) => ctx.call("GET", route);
  const p = encodeSeg(ctx.args.project);
  const checks = [];
  const pushCheck = (id, label, status, detail) => {
    checks.push(check(id, label, status, ctx.scrub(String(detail ?? ""))));
  };

  let me = null;
  let orgOk = false;
  try {
    me = await get("/auth/me");
    if (!me?.activeOrg || me.activeOrg.slug !== ctx.args.org) {
      pushCheck("P1", "Session hợp lệ, active org khớp --org", "FAIL", `activeOrg=${me?.activeOrg?.slug ?? "none"}, expected=${ctx.args.org}`);
    } else {
      orgOk = true;
      pushCheck("P1", "Session hợp lệ, active org khớp --org", "PASS", `org=${me.activeOrg.slug}`);
    }
  } catch (err) {
    const detail = err instanceof ApiError ? `api_${err.status}_${err.code}` : "error";
    pushCheck("P1", "Session hợp lệ, active org khớp --org", "FAIL", detail);
  }

  if (!me || !orgOk) {
    pushCheck("P2", "Session có đủ quyền theo runbook §1", "UNVERIFIED", "session hoặc active org chưa khớp --org");
    for (const [id, label] of [
      ["P3", "Project và repo thử tồn tại (G2-1)"],
      ["P4", "Provider account anthropic đã đặt key dạng db: (G2-3)"],
      ["P5", "Org có trần ngân sách tháng anthropic (G2-2)"],
      ["P6", "Model của agent hợp lệ theo GET /agent-models (G2-4)"],
      ["P7", "Có ít nhất 1 worker online cho org"],
    ]) {
      pushCheck(id, label, "UNVERIFIED", "bỏ qua vì session/org chưa hợp lệ");
    }
  } else {
    const rawPerms = me.activeOrg?.permissions;
    if (!Array.isArray(rawPerms)) {
      pushCheck("P2", "Session có đủ quyền theo runbook §1", "UNVERIFIED", "GET /auth/me không trả permissions");
    } else {
      const perms = new Set(rawPerms);
      const required = ["task:write", "dispatch:execute", "run:read", "worker:read", "project:read"];
      const missing = required.filter((need) => !perms.has(need));
      if (missing.length > 0) {
        pushCheck("P2", "Session có đủ quyền theo runbook §1", "FAIL", `thiếu quyền: ${missing.join(", ")}`);
      } else {
        const optMissing = ["provider_account:read", "agent:read"].filter((need) => !perms.has(need));
        pushCheck(
          "P2",
          "Session có đủ quyền theo runbook §1",
          "PASS",
          optMissing.length === 0 ? "đủ quyền dispatch và đối soát" : `đủ 5 quyền dispatch; thiếu ${optMissing.join(", ")}`,
        );
      }
    }

    // P3: project and test repository exist
    try {
      const proj = await get(`/projects/${p}`);
      const gh = await get(`/projects/${p}/github`);
      if (proj?.archivedAt) {
        pushCheck("P3", "Project và repo thử tồn tại (G2-1)", "FAIL", `project ${ctx.args.project} đã archived`);
      } else {
        const linked = (Array.isArray(gh?.repos) ? gh.repos : []).filter((r) => r && !r.removed && !r.archived);
        if (linked.length !== 1) {
          pushCheck("P3", "Project và repo thử tồn tại (G2-1)", "FAIL", `project có ${linked.length} repo active, cần đúng 1`);
        } else {
          const repoName = String(linked[0].fullName);
          const shortName = repoName.split("/")[1] ?? "";
          if (ctx.args.allowRepo && repoName.toLowerCase() !== ctx.args.allowRepo.toLowerCase()) {
            pushCheck("P3", "Project và repo thử tồn tại (G2-1)", "FAIL", `repo gắn (${repoName}) khác --allow-repo (${ctx.args.allowRepo})`);
          } else if (!TEST_REPO_NAME_RE.test(shortName)) {
            pushCheck("P3", "Project và repo thử tồn tại (G2-1)", "FAIL", `repo ${repoName} không mang tên repo thử`);
          } else {
            pushCheck("P3", "Project và repo thử tồn tại (G2-1)", "PASS", `project=${ctx.args.project}, repo=${repoName} (ruleset main kiểm bằng pnpm ruleset:evidence)`);
          }
        }
      }
    } catch (err) {
      const f = preflightApiFailure(err, ctx.scrub);
      pushCheck("P3", "Project và repo thử tồn tại (G2-1)", f.status, f.detail);
    }

    // Resolve optional task/agent upfront so P4 and P6 can both inspect the task's agent if specified.
    let taskDto = null;
    let taskErr = null;
    let targetAgentSlug = ctx.args.agent;
    if (ctx.args.task !== null) {
      try {
        taskDto = await get(`/projects/${p}/tasks/${ctx.args.task}`);
        if (typeof taskDto?.agentSlug === "string" && taskDto.agentSlug.length > 0) {
          targetAgentSlug = taskDto.agentSlug;
        }
      } catch (err) {
        taskErr = err;
      }
    }
    let targetAgent = null;
    let targetAgentErr = null;
    if (!taskErr && targetAgentSlug) {
      try {
        targetAgent = await get(`/agents/${encodeSeg(targetAgentSlug)}`);
      } catch (err) {
        targetAgentErr = err;
      }
    }

    // P4: anthropic provider account has secretRefStatus=configured and keyHint (db: in provider_secrets)
    let accounts = null;
    try {
      const res = await get("/provider-accounts?limit=100");
      accounts = Array.isArray(res?.items) ? res.items : [];
      if (targetAgent?.providerAccountSlug) {
        const acct = accounts.find((a) => a && a.slug === targetAgent.providerAccountSlug);
        if (!acct || acct.archivedAt) {
          pushCheck("P4", "Provider account anthropic đã đặt key dạng db: (G2-3)", "FAIL", `account ${targetAgent.providerAccountSlug} không tồn tại hoặc đã archived`);
        } else if (acct.provider !== "anthropic") {
          pushCheck("P4", "Provider account anthropic đã đặt key dạng db: (G2-3)", "FAIL", `account ${acct.slug} có provider=${acct.provider}, cần anthropic`);
        } else if (acct.licenseStatus !== "approved") {
          pushCheck("P4", "Provider account anthropic đã đặt key dạng db: (G2-3)", "FAIL", `account ${acct.slug} có licenseStatus=${acct.licenseStatus}`);
        } else if (acct.usageMode !== "api") {
          pushCheck("P4", "Provider account anthropic đã đặt key dạng db: (G2-3)", "FAIL", `account ${acct.slug} có usageMode=${acct.usageMode}, cần api`);
        } else if (acct.secretRefStatus !== "configured") {
          pushCheck("P4", "Provider account anthropic đã đặt key dạng db: (G2-3)", "FAIL", `account ${acct.slug} có secretRefStatus=${acct.secretRefStatus}`);
        } else if (typeof acct.keyHint !== "string" || acct.keyHint.length !== 4) {
          pushCheck("P4", "Provider account anthropic đã đặt key dạng db: (G2-3)", "FAIL", `account ${acct.slug} có secretRefStatus=configured nhưng keyHint trống (chưa đặt key dạng db:)`);
        } else {
          pushCheck("P4", "Provider account anthropic đã đặt key dạng db: (G2-3)", "PASS", `account=${acct.slug}, secretRefStatus=configured, keyHint=present (db:)`);
        }
      } else {
        const anthropicActive = accounts.filter((a) => a && a.provider === "anthropic" && !a.archivedAt);
        const ready = anthropicActive.find(
          (a) =>
            a.licenseStatus === "approved" &&
            a.usageMode === "api" &&
            a.secretRefStatus === "configured" &&
            typeof a.keyHint === "string" &&
            a.keyHint.length === 4,
        );
        if (ready) {
          pushCheck("P4", "Provider account anthropic đã đặt key dạng db: (G2-3)", "PASS", `account=${ready.slug}, secretRefStatus=configured, keyHint=present (db:)`);
        } else if (anthropicActive.some((a) => a.licenseStatus === "approved" && a.usageMode === "api" && a.secretRefStatus === "configured" && !a.keyHint)) {
          pushCheck("P4", "Provider account anthropic đã đặt key dạng db: (G2-3)", "FAIL", "account anthropic có secretRefStatus=configured nhưng keyHint=null (env:/file:, chưa đặt key dạng db:)");
        } else if (anthropicActive.length === 0) {
          pushCheck("P4", "Provider account anthropic đã đặt key dạng db: (G2-3)", "FAIL", "org chưa có provider account anthropic");
        } else {
          pushCheck("P4", "Provider account anthropic đã đặt key dạng db: (G2-3)", "FAIL", "chưa có account anthropic approved/api với secretRefStatus=configured");
        }
      }
    } catch (err) {
      const f = preflightApiFailure(err, ctx.scrub);
      pushCheck("P4", "Provider account anthropic đã đặt key dạng db: (G2-3)", f.status, f.detail);
    }

    // P5: monthly anthropic budget cap from GET /budgets
    try {
      const budgets = await get("/budgets");
      if (!Array.isArray(budgets?.orgBudgets)) {
        pushCheck("P5", "Org có trần ngân sách tháng anthropic (G2-2)", "FAIL", "unexpected_shape");
      } else {
        const b = budgets.orgBudgets.find((item) => item && item.provider === "anthropic");
        if (!b) {
          pushCheck("P5", "Org có trần ngân sách tháng anthropic (G2-2)", "FAIL", "không có mục anthropic trong orgBudgets");
        } else if (typeof b.limitUsdMicros !== "string" || !/^\d{1,30}$/.test(b.limitUsdMicros) || BigInt(b.limitUsdMicros) <= 0n) {
          pushCheck("P5", "Org có trần ngân sách tháng anthropic (G2-2)", "FAIL", `trần tháng chưa đặt (limitUsdMicros=${b.limitUsdMicros ?? "null"})`);
        } else if (b.alertLevel === "exceeded") {
          pushCheck("P5", "Org có trần ngân sách tháng anthropic (G2-2)", "FAIL", `ngân sách anthropic đã vượt trần (alertLevel=exceeded)`);
        } else {
          pushCheck("P5", "Org có trần ngân sách tháng anthropic (G2-2)", "PASS", `limitUsdMicros=${b.limitUsdMicros}, source=${b.source ?? "—"}, alertLevel=${b.alertLevel ?? "—"}`);
        }
      }
    } catch (err) {
      const f = preflightApiFailure(err, ctx.scrub);
      pushCheck("P5", "Org có trần ngân sách tháng anthropic (G2-2)", f.status, f.detail);
    }

    // P6: task/org agent model is empty or in GET /agent-models
    try {
      const modelsRes = await get("/agent-models");
      const anthropicSet = new Set(Array.isArray(modelsRes?.models) ? modelsRes.models : []);
      const byProvider = new Map();
      if (Array.isArray(modelsRes?.byProvider)) {
        for (const entry of modelsRes.byProvider) {
          if (entry && typeof entry.provider === "string" && Array.isArray(entry.models)) {
            byProvider.set(entry.provider, new Set(entry.models));
          }
        }
      }
      const accountProviderBySlug = new Map();
      if (Array.isArray(accounts)) {
        for (const a of accounts) {
          if (a && typeof a.slug === "string" && typeof a.provider === "string") {
            accountProviderBySlug.set(a.slug, a.provider);
          }
        }
      }
      const isModelValid = (model, providerAccountSlug) => {
        if (model === null || model === undefined || model === "") return true;
        const provider = providerAccountSlug ? (accountProviderBySlug.get(providerAccountSlug) ?? "anthropic") : "anthropic";
        if (provider === "google") return byProvider.get("google")?.has(model) ?? false;
        return anthropicSet.has(model) || (byProvider.get("anthropic")?.has(model) ?? false);
      };

      if (taskErr) {
        const f = preflightApiFailure(taskErr, ctx.scrub);
        pushCheck("P6", "Model của agent hợp lệ theo GET /agent-models (G2-4)", f.status, f.detail);
      } else if (targetAgentErr) {
        const f = preflightApiFailure(targetAgentErr, ctx.scrub);
        pushCheck("P6", "Model của agent hợp lệ theo GET /agent-models (G2-4)", f.status, f.detail);
      } else if (ctx.args.task !== null && !taskDto?.agentSlug && !ctx.args.agent) {
        pushCheck("P6", "Model của agent hợp lệ theo GET /agent-models (G2-4)", "PASS", `task #${ctx.args.task} chưa gán agent (dùng mặc định ${modelsRes?.defaultModel ?? "default"})`);
      } else if (targetAgent) {
        if (targetAgent.archivedAt || targetAgent.enabled !== true) {
          pushCheck("P6", "Model của agent hợp lệ theo GET /agent-models (G2-4)", "FAIL", `agent ${targetAgent.slug} đang disabled hoặc archived`);
        } else if (!isModelValid(targetAgent.model, targetAgent.providerAccountSlug)) {
          pushCheck("P6", "Model của agent hợp lệ theo GET /agent-models (G2-4)", "FAIL", `agent=${targetAgent.slug}, model=${targetAgent.model} không có trong GET /agent-models`);
        } else {
          pushCheck("P6", "Model của agent hợp lệ theo GET /agent-models (G2-4)", "PASS", `agent=${targetAgent.slug}, model=${targetAgent.model || "(mặc định)"}`);
        }
      } else {
        const agentsRes = await get("/agents?limit=100");
        const activeAgents = (Array.isArray(agentsRes?.items) ? agentsRes.items : []).filter((a) => a && a.enabled === true && !a.archivedAt);
        const bad = activeAgents.filter((a) => !isModelValid(a.model, a.providerAccountSlug));
        if (bad.length > 0) {
          pushCheck(
            "P6",
            "Model của agent hợp lệ theo GET /agent-models (G2-4)",
            "FAIL",
            `model không hợp lệ: ${bad.map((a) => `${a.slug}:${a.model}`).join(", ")}`,
          );
        } else if (activeAgents.length === 0) {
          pushCheck("P6", "Model của agent hợp lệ theo GET /agent-models (G2-4)", "PASS", `chưa có agent active (mặc định ${modelsRes?.defaultModel ?? "default"})`);
        } else {
          pushCheck("P6", "Model của agent hợp lệ theo GET /agent-models (G2-4)", "PASS", `${activeAgents.length} agent active có model trống hoặc hợp lệ`);
        }
      }
    } catch (err) {
      const f = preflightApiFailure(err, ctx.scrub);
      pushCheck("P6", "Model của agent hợp lệ theo GET /agent-models (G2-4)", f.status, f.detail);
    }

    // P7: at least one worker online for the org
    try {
      const monitor = await get("/agents/monitor");
      const onlineStatuses = new Set(["idle", "running", "queued"]);
      const liveInstances = Number(monitor?.live_instance_count ?? 0);
      const monitorWorkers = Array.isArray(monitor?.workers) ? monitor.workers : [];

      if (ctx.args.worker) {
        const worker = await get(`/workers/${encodeSeg(ctx.args.worker)}`);
        if (worker?.type !== "remote_coding" || worker.enabled !== true || worker.archivedAt) {
          pushCheck("P7", "Có ít nhất 1 worker online cho org", "FAIL", `worker ${ctx.args.worker} không phải remote_coding đang bật`);
        } else if (worker.projectSlug !== null && worker.projectSlug !== ctx.args.project) {
          pushCheck("P7", "Có ít nhất 1 worker online cho org", "FAIL", `worker ${ctx.args.worker} gắn project khác (${worker.projectSlug})`);
        } else {
          const mw = monitorWorkers.find((w) => w && w.slug === ctx.args.worker);
          if (liveInstances <= 0 || !mw || !onlineStatuses.has(mw.status)) {
            pushCheck("P7", "Có ít nhất 1 worker online cho org", "FAIL", `live_instance_count=${liveInstances}, status=${mw?.status ?? "missing"}`);
          } else {
            pushCheck("P7", "Có ít nhất 1 worker online cho org", "PASS", `worker=${ctx.args.worker}, status=${mw.status}, live_instance_count=${liveInstances}`);
          }
        }
      } else {
        const workersRes = await get("/workers?limit=100");
        const eligible = (Array.isArray(workersRes?.items) ? workersRes.items : []).filter(
          (w) => w && w.type === "remote_coding" && w.enabled === true && !w.archivedAt && (w.projectSlug === null || w.projectSlug === ctx.args.project),
        );
        const eligibleSlugs = new Set(eligible.map((w) => w.slug));
        const onlineWorkers = monitorWorkers.filter((w) => w && eligibleSlugs.has(w.slug) && onlineStatuses.has(w.status));
        if (liveInstances <= 0 || onlineWorkers.length === 0) {
          pushCheck("P7", "Có ít nhất 1 worker online cho org", "FAIL", `live_instance_count=${liveInstances}, online_remote_coding=${onlineWorkers.length}`);
        } else {
          pushCheck("P7", "Có ít nhất 1 worker online cho org", "PASS", `${onlineWorkers.length} worker remote_coding online (live_instance_count=${liveInstances})`);
        }
      }
    } catch (err) {
      const f = preflightApiFailure(err, ctx.scrub);
      pushCheck("P7", "Có ít nhất 1 worker online cho org", f.status, f.detail);
    }
  }

  const overall = overallStatus(checks);
  if (ctx.args.json) {
    stdout.write(`${JSON.stringify({ mode: "preflight", overall, org: ctx.args.org, project: ctx.args.project, checks })}\n`);
  } else {
    stdout.write(renderPreflightTable(checks, overall, ctx.args));
  }
  return overall === "PASS" ? 0 : overall === "FAIL" ? 1 : 3;
}

async function dispatch(ctx, taskNumber) {
  const key = `mo11-${crypto.randomUUID()}`;
  const run = await ctx.call(
    "POST",
    `/projects/${encodeSeg(ctx.args.project)}/tasks/${taskNumber}/dispatch`,
    { workerSlug: ctx.args.worker },
    { "Idempotency-Key": key },
  );
  if (typeof run?.id !== "string" || !UUID_RE.test(run.id)) throw new ApiError("POST", "/dispatch", 201, "unexpected_shape");
  ctx.log(`Đã dispatch run ${run.id}.`);
  return run.id;
}

async function collectRetries(ctx, taskNumber, runId) {
  const res = await ctx.call("GET", `/projects/${encodeSeg(ctx.args.project)}/tasks/${taskNumber}/runs`);
  const items = Array.isArray(res?.items) ? res.items : [];
  const out = [];
  for (const r of items) {
    if (r?.retryOf !== runId || typeof r.id !== "string" || !UUID_RE.test(r.id)) continue;
    let cancelled = false;
    let status = String(r.status).replace(/[^A-Z_]/g, "");
    if (ctx.args.cancelRetries && (status === "QUEUED" || status === "RUNNING")) {
      try {
        const c = await ctx.call("POST", `/runs/${r.id}/cancel`, {});
        status = String(c?.status).replace(/[^A-Z_]/g, "");
        cancelled = status === "CANCELLED";
      } catch {
        cancelled = false;
      }
    }
    out.push({ id: r.id, status, cancelled });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Scenarios

async function scenarioHappy(ctx, ev, runId, taskNumber, prsBefore) {
  const deadline = ctx.now() + ctx.args.timeoutMin * 60_000;
  const { run, timedOut } = await pollRun(ctx, runId, (r) => TERMINAL_RUN_STATUSES.has(r?.status), deadline);
  ev.run = runView(run, ctx.scrub);
  if (timedOut) {
    ev.checks.push(check("H1", "Run kết thúc trong thời hạn", "FAIL", `vẫn ${ev.run?.status} sau ${ctx.args.timeoutMin} phút`));
    return;
  }
  ev.checks.push(check("H1", "Run SUCCEEDED", run.status === "SUCCEEDED" ? "PASS" : "FAIL", `status=${ev.run.status} error_code=${ev.run.errorCode ?? "—"}`));
  const parsed = parseRunSummary(run.outputSummary);
  if (!parsed) {
    ev.checks.push(check("H2", "Summary có PR nháp, branch ai/*, head SHA", "FAIL", "summary không khớp mẫu draft PR"));
    return;
  }
  ev.result = { headSha: parsed.headSha, prUrl: parsed.prUrl, prNumber: parsed.prNumber, branch: parsed.branch, tests: parsed.tests };
  ev.checks.push(check("H2", "Summary có PR nháp, branch ai/*, head SHA", "PASS", `${parsed.branch} @ ${parsed.headSha}`));
  const urlRepo = parsed.prUrl.replace(/^https:\/\/github\.com\//, "").replace(/\/pull\/\d+$/, "");
  ev.checks.push(
    check("H3", "PR thuộc repo thử --allow-repo", urlRepo.toLowerCase() === ctx.args.allowRepo.toLowerCase() ? "PASS" : "FAIL", urlRepo),
  );

  // Webhook sync may lag: look for the PR in the task's PR list for a short while.
  const prDeadline = ctx.now() + Math.min(ctx.args.observeMin, 5) * 60_000;
  let pr;
  for (;;) {
    const items = await listTaskPrs(ctx, taskNumber);
    pr = items.find((i) => i?.number === parsed.prNumber && String(i?.repoFullName).toLowerCase() === urlRepo.toLowerCase()) ?? null;
    if (pr || ctx.now() >= prDeadline) break;
    await ctx.sleep(ctx.pollMs);
  }
  if (!pr) {
    ev.checks.push(check("H4", "PR draft, mở, chưa merge, head SHA khớp (theo Control Center)", "UNVERIFIED", "PR chưa đồng bộ về task (webhook)"));
  } else {
    const ok = pr.draft === true && pr.merged === false && pr.state === "open" && pr.headSha === parsed.headSha && SHA40_RE.test(pr.headSha);
    ev.checks.push(
      check(
        "H4",
        "PR draft, mở, chưa merge, head SHA khớp (theo Control Center)",
        ok ? "PASS" : "FAIL",
        `draft=${pr.draft} state=${ctx.scrub(String(pr.state)).slice(0, 20)} merged=${pr.merged} headSha=${String(pr.headSha).slice(0, 40)}`,
      ),
    );
  }
  const newPrs = (await listTaskPrs(ctx, taskNumber)).filter((i) => !prsBefore.has(prKey(i)));
  ev.checks.push(check("H5", "Chỉ một PR mới cho task", newPrs.length <= 1 ? "PASS" : "FAIL", `${newPrs.length} PR mới`));
  const contractHasTests = Array.isArray(ctx.input.contract.testCommands) && ctx.input.contract.testCommands.length > 0;
  if (!contractHasTests) {
    ev.checks.push(check("H6", "Test trong sandbox", "UNVERIFIED", "contract không có testCommands"));
  } else {
    ev.checks.push(check("H6", "Test trong sandbox passed", parsed.testsPassed ? "PASS" : "FAIL", parsed.tests));
  }
  ev.notObserved.push(
    check("H7", "Không push được vào main của repo thử (ruleset, T13)", "UNVERIFIED", `chạy pnpm ruleset:evidence --repo ${ctx.args.allowRepo} --branch main`),
  );
}

async function scenarioCancel(ctx, ev, runId, taskNumber, prsBefore) {
  const deadline = ctx.now() + ctx.args.timeoutMin * 60_000;
  const { run, timedOut } = await pollRun(ctx, runId, (r) => r?.status !== "QUEUED", deadline);
  if (timedOut || run.status !== "RUNNING") {
    ev.run = runView(run, ctx.scrub);
    ev.checks.push(check("C1", "Run vào RUNNING trước khi hủy", "FAIL", `status=${ev.run?.status}`));
    return;
  }
  ev.checks.push(check("C1", "Run vào RUNNING trước khi hủy", "PASS", ""));
  let cancelled;
  try {
    cancelled = await ctx.call("POST", `/runs/${runId}/cancel`, {});
  } catch (err) {
    ev.run = runView(await ctx.call("GET", `/runs/${runId}`), ctx.scrub);
    ev.checks.push(check("C2", "POST /runs/:id/cancel trả CANCELLED", "FAIL", err instanceof ApiError ? `api_${err.status}_${err.code}` : "error"));
    return;
  }
  ev.checks.push(check("C2", "POST /runs/:id/cancel trả CANCELLED", cancelled?.status === "CANCELLED" ? "PASS" : "FAIL", `status=${String(cancelled?.status).slice(0, 20)}`));
  const finishedAt = cancelled?.finishedAt ?? null;
  // Observe: a runner still working must not flip the run or open a PR (pull-request needs RUNNING).
  const observeEnd = ctx.now() + ctx.args.observeMin * 60_000;
  let last = cancelled;
  let stable = true;
  while (ctx.now() < observeEnd) {
    await ctx.sleep(ctx.pollMs);
    last = await ctx.call("GET", `/runs/${runId}`);
    if (last?.status !== "CANCELLED" || (last?.finishedAt ?? null) !== finishedAt) {
      stable = false;
      break;
    }
  }
  ev.run = runView(last, ctx.scrub);
  ev.checks.push(check("C3", `Run giữ CANCELLED trong ${ctx.args.observeMin} phút quan sát`, stable ? "PASS" : "FAIL", `status=${ev.run?.status}`));
  const newPrs = (await listTaskPrs(ctx, taskNumber)).filter((i) => !prsBefore.has(prKey(i)));
  ev.checks.push(check("C4", "Không có PR mới cho task", newPrs.length === 0 ? "PASS" : "FAIL", `${newPrs.length} PR mới`));
  const runnerDiscard = "xem journal runner: kết quả bị bỏ (worker_api_409_run_not_held / heartbeat 410)";
  ev.notObserved.push(check("C5", "Runner bỏ kết quả sau khi bị hủy", "UNVERIFIED", runnerDiscard));
}

async function waitRunning(ctx, ev, runId, id) {
  const deadline = ctx.now() + ctx.args.timeoutMin * 60_000;
  const { run, timedOut } = await pollRun(ctx, runId, (r) => r?.status !== "QUEUED", deadline);
  if (timedOut || run.status !== "RUNNING") {
    ev.run = runView(run, ctx.scrub);
    ev.checks.push(check(id, "Run vào RUNNING", "FAIL", `status=${ev.run?.status}`));
    return false;
  }
  ev.checks.push(check(id, "Run vào RUNNING", "PASS", ""));
  return true;
}

async function waitInterrupted(ctx, ev, runId, id) {
  const deadline = ctx.now() + ctx.args.timeoutMin * 60_000;
  const { run, timedOut } = await pollRun(ctx, runId, (r) => TERMINAL_RUN_STATUSES.has(r?.status), deadline);
  ev.run = runView(run, ctx.scrub);
  if (timedOut) {
    ev.checks.push(check(id, "Lease hết hạn → INTERRUPTED (lease_expired)", "FAIL", `vẫn ${ev.run?.status} sau ${ctx.args.timeoutMin} phút`));
    return null;
  }
  const ok = run.status === "INTERRUPTED" && run.errorCode === "lease_expired";
  ev.checks.push(
    check(id, "Lease hết hạn → INTERRUPTED (lease_expired), STATE_MACHINES §2", ok ? "PASS" : "FAIL", `status=${ev.run.status} error_code=${ev.run.errorCode ?? "—"}`),
  );
  return ok ? run : null;
}

async function scenarioCrash(ctx, ev, runId, taskNumber, prsBefore) {
  if (!(await waitRunning(ctx, ev, runId, "K1"))) return;
  const unit = ctx.args.runnerUnit;
  ctx.operatorStep(`Trên VPS runner, giả lập crash: sudo systemctl kill --signal=SIGKILL ${unit} (unit tự khởi động lại theo Restart=on-failure).`);
  const run = await waitInterrupted(ctx, ev, runId, "K2");
  if (!run) return;
  ev.checks.push(check("K3", "finished_at được ghi", run.finishedAt ? "PASS" : "FAIL", String(run.finishedAt ?? "—").slice(0, 40)));
  ev.retries = await collectRetries(ctx, taskNumber, runId);
  ev.checks.push(
    check("K4", "Run retry (lease_expired là mã retry được) được ghi lại", "PASS", `${ev.retries.length} run retry${ctx.args.cancelRetries ? ", đã yêu cầu hủy" : ""}`),
  );
  const newPrs = (await listTaskPrs(ctx, taskNumber)).filter((i) => !prsBefore.has(prKey(i)));
  ev.checks.push(
    check("K5", "Không có PR từ run bị crash", newPrs.length === 0 ? "PASS" : "UNVERIFIED", `${newPrs.length} PR mới (có thể từ run retry)`),
  );
}

async function scenarioLateCallback(ctx, ev, runId, taskNumber) {
  if (!(await waitRunning(ctx, ev, runId, "L1"))) return;
  const unit = ctx.args.runnerUnit;
  ctx.operatorStep(`Trên VPS runner, treo worker để mất lease: sudo systemctl kill --signal=SIGSTOP ${unit}. Chưa SIGCONT cho tới khi harness báo INTERRUPTED.`);
  const run = await waitInterrupted(ctx, ev, runId, "L2");
  if (!run) return;
  ctx.operatorStep(
    `Run đã INTERRUPTED. Bây giờ cho worker chạy tiếp để gửi callback muộn: sudo systemctl kill --signal=SIGCONT ${unit}. Harness quan sát ${ctx.args.observeMin} phút.`,
  );
  const finishedAt = run.finishedAt ?? null;
  const observeEnd = ctx.now() + ctx.args.observeMin * 60_000;
  let last = run;
  let stable = true;
  while (ctx.now() < observeEnd) {
    await ctx.sleep(ctx.pollMs);
    last = await ctx.call("GET", `/runs/${runId}`);
    if (last?.status !== "INTERRUPTED" || (last?.finishedAt ?? null) !== finishedAt || last?.errorCode !== "lease_expired") {
      stable = false;
      break;
    }
  }
  ev.run = runView(last, ctx.scrub);
  ev.checks.push(
    check("L3", "Callback muộn không đổi run (giữ INTERRUPTED, finished_at, error_code)", stable ? "PASS" : "FAIL", `status=${ev.run?.status} error_code=${ev.run?.errorCode ?? "—"}`),
  );
  ev.notObserved.push(
    check("L4", "Runner thực sự gửi callback muộn và bị từ chối", "UNVERIFIED", "server không ghi audit cho complete applied:false; xem journal runner"),
  );
  ev.retries = await collectRetries(ctx, taskNumber, runId);
}

// ---------------------------------------------------------------------------------------------------------------
// Main

function realSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runMo11E2e(argv, opts = {}) {
  const stdout = opts.stdout ?? process.stdout;
  const stderr = opts.stderr ?? process.stderr;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? realSleep;
  const platform = opts.platform ?? process.platform;

  let args;
  let cookie;
  let input = null;
  try {
    args = parseMo11Args(argv);
    cookie = readSessionCookie(args.cookieFile, { platform });
    if (!args.preflight || args.contract !== null) {
      input = readHarnessContract(args.contract, args.allowRepo);
    }
  } catch (err) {
    stderr.write(`Argument error: ${err instanceof Error ? err.message : "invalid arguments"}\n`);
    return 2;
  }

  let redact;
  try {
    redact = opts.redact ?? (await loadRedactor(opts.repoRoot));
  } catch (err) {
    stderr.write(`Redaction helper error: ${err instanceof Error ? err.message : "unavailable"}\n`);
    return 2;
  }
  const scrub = makeScrubber(redact, [cookie]);
  const call = makeClient({ baseUrl: args.baseUrl, origin: args.origin, cookie, fetchImpl, scrub });
  if (args.preflight) {
    return runPreflightMode({ args, call, scrub }, stdout);
  }
  const ev = {
    tool: "mo11-e2e",
    version: 1,
    scenario: args.scenario,
    overall: "UNVERIFIED",
    startedAt: new Date(now()).toISOString(),
    finishedAt: null,
    org: args.org,
    project: args.project,
    worker: args.worker,
    repo: args.allowRepo,
    taskNumber: null,
    run: null,
    result: null,
    checks: [],
    cost: null,
    notObserved: [],
    operatorSteps: [],
    retries: [],
  };
  const ctx = {
    args,
    input,
    call,
    scrub,
    now,
    sleep,
    pollMs: args.pollSec * 1000,
    log: (msg) => {
      if (!args.json) stdout.write(`${msg}\n`);
    },
    operatorStep: (text) => {
      ev.operatorSteps.push({ at: new Date(now()).toISOString(), text });
      if (!ev.notObserved.some((c) => c.id === "OP")) {
        ev.notObserved.push(check("OP", "Operator đã làm đúng các bước được nhắc", "UNVERIFIED", "đối chiếu journal runner / audit UI"));
      }
      // Operator prompts go to stderr so --json stdout stays machine-readable.
      stderr.write(`\n>>> BƯỚC OPERATOR: ${text}\n\n`);
    },
  };

  let runId = null;
  let costBefore = null;
  try {
    const pre = await preflight(ctx);
    const taskNumber = await prepareTask(ctx, input);
    ev.taskNumber = taskNumber;
    const prsBefore = new Set((await listTaskPrs(ctx, taskNumber)).map(prKey));
    costBefore = pre.costReadable ? await snapshotCost(call) : { error: "missing_permission_provider_account_read" };
    runId = await dispatch(ctx, taskNumber);
    ev.run = { id: runId, status: "QUEUED" };
    if (args.scenario === "happy") await scenarioHappy(ctx, ev, runId, taskNumber, prsBefore);
    else if (args.scenario === "cancel") await scenarioCancel(ctx, ev, runId, taskNumber, prsBefore);
    else if (args.scenario === "crash-observe") await scenarioCrash(ctx, ev, runId, taskNumber, prsBefore);
    else await scenarioLateCallback(ctx, ev, runId, taskNumber);
  } catch (err) {
    if (runId === null) {
      const msg = err instanceof ApiError ? err.message : err instanceof Error ? scrub(err.message) : "error";
      stderr.write(`Precondition failed, nothing dispatched: ${msg}\n`);
      return err instanceof UsageError ? 2 : 1;
    }
    ev.checks.push(check("E1", "Harness quan sát run không lỗi API", "FAIL", err instanceof ApiError ? `api_${err.status}_${err.code}` : "error"));
  }

  const costAfter = costBefore && !costBefore.error ? await snapshotCost(call) : costBefore;
  ev.cost = reconcileCost(costBefore ?? { error: "snapshot_missing" }, costAfter ?? { error: "snapshot_missing" });
  ev.checks.push(check("COST", "Đối soát /usage và /budgets", ev.cost.status, ev.cost.reason ?? ""));
  ev.finishedAt = new Date(now()).toISOString();
  ev.overall = overallStatus(ev.checks);

  let paths;
  try {
    paths = writeEvidence(path.resolve(args.out), ev);
  } catch (err) {
    stderr.write(`Evidence write error: ${err instanceof Error ? err.message : "error"}\n`);
    return 1;
  }
  if (args.json) {
    stdout.write(`${JSON.stringify({ overall: ev.overall, runId, evidence: paths })}\n`);
  } else {
    stdout.write(`Kết quả: ${ev.overall}\nBằng chứng: ${paths.mdPath}\n           ${paths.jsonPath}\n`);
  }
  return ev.overall === "PASS" ? 0 : ev.overall === "FAIL" ? 1 : 3;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runMo11E2e(process.argv.slice(2)).then(
    (code) => process.exit(code),
    () => {
      process.stderr.write("Unexpected error\n");
      process.exit(1);
    },
  );
}
