import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runPostmortem } from "./postmortem.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const tempDirs = [];

function makeScratchDir(prefix = "p611-postmortem-") {
  const base = path.join(ROOT, ".tmp-test-p611");
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const base = path.join(ROOT, ".tmp-test-p611");
  if (fs.existsSync(base) && fs.readdirSync(base).length === 0) {
    fs.rmdirSync(base);
  }
});

function makeBufferStream() {
  let out = "";
  return {
    stream: {
      write(chunk) {
        out += String(chunk);
      },
    },
    read: () => out,
  };
}

function sha256Hex(content) {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

describe("postmortem (P6-11)", () => {
  it("1. generates all required sections, UTC timeline, CHƯA XÁC ĐỊNH root cause, and exact sha256 per evidence file", async () => {
    const scratch = makeScratchDir();
    const evDir = path.join(scratch, "evidence");
    fs.mkdirSync(evDir, { recursive: true });

    const resultTxt = "result=SMOKE_FAILED\nstep=7_smoke\ntimestamp_utc=2026-12-06T08:15:30Z\nexit_code=1\n";
    const summaryTxt = [
      "--- RELEASE SUMMARY (paste to Claude) ---",
      "timestamp_utc: 2026-12-06T08:14:00Z",
      `api_image: ghcr.io/example-org/aidevteam-api@sha256:${"a".repeat(64)}`,
      `web_image: ghcr.io/example-org/aidevteam-web@sha256:${"b".repeat(64)}`,
      "backup_file: aidevteam-20261206T081000Z.dump",
      `backup_sha256: ${"c".repeat(64)}`,
      "smoke_result: UNVERIFIED",
      "--- END RELEASE SUMMARY ---",
      "",
    ].join("\n");
    const deployLog = [
      "2026-12-06T08:12:00Z operator=root action=deploy result=OK",
      "2026-12-06T08:16:00Z operator=root action=rollback result=OK",
      "",
    ].join("\n");
    const healthTxt = "url=http://127.0.0.1:3001/health/ready status=503 curl_exit=0\n";
    const stepsLog = [
      "2026-12-06T08:15:00Z FAIL api-ready status=503",
      `${["SMTP", "PASSWORD"].join("_")}=should_be_redacted`,
      "untrusted <script>alert(1)</script> | `id`",
      "",
    ].join("\n");

    fs.writeFileSync(path.join(evDir, "result.txt"), resultTxt, "utf8");
    fs.writeFileSync(path.join(evDir, "summary.txt"), summaryTxt, "utf8");
    fs.writeFileSync(path.join(evDir, "deploy.log"), deployLog, "utf8");
    fs.writeFileSync(path.join(evDir, "health.txt"), healthTxt, "utf8");
    fs.writeFileSync(path.join(evDir, "steps.log"), stepsLog, "utf8");

    const outFile = path.join(scratch, "docs", "incidents", "INC-20261206-001.md");
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();

    const code = await runPostmortem({
      argv: [
        "--evidence",
        evDir,
        "--incident",
        "INC-20261206-001",
        "--version",
        "0.2.1",
        "--out",
        outFile,
        "--json",
      ],
      repoRoot: scratch,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0, stderr.read());
    const parsed = JSON.parse(stdout.read());
    assert.equal(parsed.ok, true);
    assert.equal(parsed.incident_report_ref, "docs/incidents/INC-20261206-001.md");

    const md = fs.readFileSync(outFile, "utf8");
    assert.match(md, /## 1\. Tóm tắt/);
    assert.match(md, /## 2\. Mốc thời gian \(UTC\)/);
    assert.match(md, /## 3\. Ảnh hưởng/);
    assert.match(md, /## 4\. Nguyên nhân/);
    assert.match(md, /CHƯA XÁC ĐỊNH/);
    assert.match(md, /## 5\. Rollback đã làm/);
    assert.match(md, /## 6\. Bằng chứng/);
    assert.match(md, /## 7\. Việc tiếp theo/);
    assert.match(md, /2026-12-06T08:15:30Z/);
    assert.match(md, /2026-12-06T08:16:00Z/);
    assert.match(md, /SMOKE_FAILED/);
    assert.match(md, /action=rollback result=OK/);
    assert.match(md, /docs\/incidents\/INC-20261206-001\.md/);
    assert.match(md, /regression_tests_and_followup_review/);

    // Verify exact sha256 for every file
    assert.equal(md.includes(sha256Hex(resultTxt)), true);
    assert.equal(md.includes(sha256Hex(summaryTxt)), true);
    assert.equal(md.includes(sha256Hex(deployLog)), true);
    assert.equal(md.includes(sha256Hex(healthTxt)), true);
    assert.equal(md.includes(sha256Hex(stepsLog)), true);
    // Never leak sensitive KV or raw HTML
    assert.equal(md.includes("should_be_redacted"), false);
    assert.equal(md.includes("<script>"), false);
  });

  it("2. accepts --incident none and refuses overwriting an existing --out file", async () => {
    const scratch = makeScratchDir();
    const evDir = path.join(scratch, "ev");
    fs.mkdirSync(evDir, { recursive: true });
    fs.writeFileSync(path.join(evDir, "result.txt"), "result=OK\nstep=8_summary\ntimestamp_utc=2026-12-06T09:00:00Z\n", "utf8");

    const outFile = path.join(scratch, "POSTMORTEM.md");
    fs.writeFileSync(outFile, "existing content\n", "utf8");

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const code = await runPostmortem({
      argv: [
        "--evidence",
        evDir,
        "--incident",
        "none",
        "--version",
        "0.2.0",
        "--out",
        outFile,
      ],
      repoRoot: ROOT,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 2);
    assert.match(stderr.read(), /already exists/);
    assert.equal(fs.readFileSync(outFile, "utf8"), "existing content\n");

    const freshOut = path.join(scratch, "POSTMORTEM_NONE.md");
    const stdout2 = makeBufferStream();
    const stderr2 = makeBufferStream();
    const code2 = await runPostmortem({
      argv: [
        "--evidence",
        evDir,
        "--incident",
        "none",
        "--version",
        "0.2.0",
        "--out",
        freshOut,
      ],
      repoRoot: ROOT,
      stdout: stdout2.stream,
      stderr: stderr2.stream,
    });
    assert.equal(code2, 0, stderr2.read());
    assert.match(fs.readFileSync(freshOut, "utf8"), /Postmortem: none \(v0\.2\.0\)/);
  });

  it("3. rejects invalid --incident and never uses network or child_process", async () => {
    const scratch = makeScratchDir();
    const evDir = path.join(scratch, "ev");
    fs.mkdirSync(evDir, { recursive: true });
    fs.writeFileSync(path.join(evDir, "result.txt"), "result=OK\n", "utf8");

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const code = await runPostmortem({
      argv: [
        "--evidence",
        evDir,
        "--incident",
        "BAD-ID",
        "--version",
        "0.2.0",
        "--out",
        path.join(scratch, "out.md"),
      ],
      repoRoot: ROOT,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    assert.equal(code, 2);
    assert.match(stderr.read(), /Invalid --incident/);

    const src = fs.readFileSync(path.join(ROOT, "scripts/postmortem.mjs"), "utf8");
    assert.equal(/\bfetch\s*\(|node:http|node:https|node:net|node:child_process/.test(src), false);
    assert.equal(/\bexecSync\b|\bspawnSync\b|\bghApiGet\b/.test(src), false);
  });
});
