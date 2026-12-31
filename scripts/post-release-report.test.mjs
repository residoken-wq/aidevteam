import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runPostReleaseReport } from "./post-release-report.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const REPO = "test-owner/test-repo";
const PR_NUM = 105;
const PR_HEAD_SHA = "3".repeat(40);
const MANIFEST_REL = "docs/releases/0.3/RELEASE_MANIFEST.md";
const MANIFEST_CONTENT = [
  "# Release 0.3.0: Release manifest",
  "| Phiên bản | `0.3.0` | — |",
  `| \`target_sha\` | \`${"4".repeat(40)}\` | DRAFT |`,
  `| Image api | \`ghcr.io/test-owner/aidevteam-api@sha256:${"a".repeat(64)}\` | build-image run 7002 |`,
  `| Image web | \`ghcr.io/test-owner/aidevteam-web@sha256:${"b".repeat(64)}\` | build-image run 7002 |`,
  "| `pipeline_run_id` | `7001` (ci) · `7002` (build-image) | Từ GitHub API |",
].join("\n");
const EXPECTED_DIGEST = `sha256:${crypto.createHash("sha256").update(MANIFEST_CONTENT, "utf8").digest("hex")}`;
const WRONG_DIGEST = `sha256:${"f".repeat(64)}`;

const tempDirs = [];

function makeScratchDir(prefix = "ops03-report-") {
  const base = path.join(ROOT, ".tmp-test-ops03-report");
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
  const base = path.join(ROOT, ".tmp-test-ops03-report");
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

describe("post-release-report (OPS-03)", () => {
  it("6. marks valid comment RECORDED and rejects edited, Bot, non-allowlisted, and digest-mismatch comments with reasons", async () => {
    const scratch = makeScratchDir();
    const deployLog = path.join(scratch, "deploy.log");
    const smokeLog = path.join(scratch, "smoke.log");
    const outDir = path.join(scratch, "out");
    fs.writeFileSync(deployLog, "2026-12-05T06:00:17Z operator=test action=deploy result=OK\n", "utf8");
    fs.writeFileSync(smokeLog, "PASS api-live\nPASS api-ready\n", "utf8");

    const comments = [
      // Valid production approval
      {
        id: 5001,
        body: `/approve-production ${EXPECTED_DIGEST}`,
        user: { id: 900000001, login: "TestUser01", type: "User" },
        created_at: "2026-12-05T05:49:16Z",
        updated_at: "2026-12-05T05:49:16Z",
        html_url: `https://github.com/${REPO}/pull/${PR_NUM}#issuecomment-5001`,
      },
      // Edited comment (created_at != updated_at)
      {
        id: 5002,
        body: `/approve-uat ${EXPECTED_DIGEST}`,
        user: { id: 900000001, login: "TestUser01", type: "User" },
        created_at: "2026-12-05T06:10:00Z",
        updated_at: "2026-12-05T06:11:00Z",
        html_url: `https://github.com/${REPO}/pull/${PR_NUM}#issuecomment-5002`,
      },
      // Bot comment
      {
        id: 5003,
        body: `/approve-uat ${EXPECTED_DIGEST}`,
        user: { id: 900000001, login: "fake-bot", type: "Bot" },
        created_at: "2026-12-05T06:12:00Z",
        updated_at: "2026-12-05T06:12:00Z",
        html_url: `https://github.com/${REPO}/pull/${PR_NUM}#issuecomment-5003`,
      },
      // ID outside allowlist
      {
        id: 5004,
        body: `/approve-uat ${EXPECTED_DIGEST}`,
        user: { id: 900000099, login: "Outsider02", type: "User" },
        created_at: "2026-12-05T06:13:00Z",
        updated_at: "2026-12-05T06:13:00Z",
        html_url: `https://github.com/${REPO}/pull/${PR_NUM}#issuecomment-5004`,
      },
      // Digest mismatch
      {
        id: 5005,
        body: `/approve-uat ${WRONG_DIGEST}`,
        user: { id: 900000001, login: "TestUser01", type: "User" },
        created_at: "2026-12-05T06:14:00Z",
        updated_at: "2026-12-05T06:14:00Z",
        html_url: `https://github.com/${REPO}/pull/${PR_NUM}#issuecomment-5005`,
      },
    ];

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();

    const code = await runPostReleaseReport({
      argv: [
        "--repo",
        REPO,
        "--manifest-pr",
        String(PR_NUM),
        "--manifest",
        MANIFEST_REL,
        "--deploy-log",
        deployLog,
        "--smoke-log",
        smokeLog,
        "--approver-ids",
        "900000001",
        "--out",
        outDir,
        "--digest-mode",
        "file-sha256",
        "--json",
      ],
      repoRoot: ROOT,
      ghApiGet: async (endpoint) => {
        if (endpoint === `repos/${REPO}/pulls/${PR_NUM}`) {
          return { number: PR_NUM, head: { sha: PR_HEAD_SHA } };
        }
        if (endpoint.startsWith(`repos/${REPO}/issues/${PR_NUM}/comments`)) {
          return comments;
        }
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      },
      readManifestAtCommit: (headSha, relPath) => {
        assert.equal(headSha, PR_HEAD_SHA);
        assert.equal(relPath, MANIFEST_REL);
        return Buffer.from(MANIFEST_CONTENT, "utf8");
      },
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0, stderr.read());
    const result = JSON.parse(stdout.read());
    assert.equal(result.approvals.valid.length, 1);
    assert.equal(result.approvals.valid[0].status, "RECORDED");
    assert.equal(result.approvals.valid[0].environment, "production");
    assert.equal(result.approvals.valid[0].userId, "900000001");
    assert.equal(result.approvals.rejected.length, 4);

    const approvalMd = fs.readFileSync(path.join(outDir, "APPROVAL_RECORD.md"), "utf8");
    const reportMd = fs.readFileSync(path.join(outDir, "POST_RELEASE_REPORT.md"), "utf8");

    assert.match(approvalMd, /DRAFT — CHỜ OWNER XÁC NHẬN/);
    assert.match(reportMd, /DRAFT — CHỜ OWNER XÁC NHẬN/);
    assert.match(approvalMd, /RECORDED/);
    assert.match(approvalMd, /900000001/);
    assert.match(approvalMd, /created_at != updated_at/);
    assert.match(approvalMd, /user\.type=Bot/);
    assert.match(approvalMd, /not in --approver-ids/);
    assert.match(approvalMd, /digest mismatch/);
    // Never write usernames/logins in output docs
    assert.equal(/TestUser01|fake-bot|Outsider02/.test(approvalMd + reportMd), false);
  });

  it("7. escapes <script>, |, and backticks in matched log lines and drops non-matching lines", async () => {
    const scratch = makeScratchDir();
    const deployLog = path.join(scratch, "deploy.log");
    const smokeLog = path.join(scratch, "smoke.log");
    const outDir = path.join(scratch, "out");

    fs.writeFileSync(
      deployLog,
      [
        "untrusted noise line <script>alert('drop')</script>",
        "2026-12-05T06:00:17Z action=deploy result=OK | <script>alert(1)</script> `whoami`",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      smokeLog,
      [
        "arbitrary non-matching stdout | <img src=x>",
        "FAIL public-root curl_exit=28 | <script>xss</script> `id`",
      ].join("\n"),
      "utf8",
    );

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();

    const code = await runPostReleaseReport({
      argv: [
        "--repo",
        REPO,
        "--manifest-pr",
        String(PR_NUM),
        "--manifest",
        MANIFEST_REL,
        "--deploy-log",
        deployLog,
        "--smoke-log",
        smokeLog,
        "--approver-ids",
        "900000001",
        "--out",
        outDir,
        "--digest-mode",
        "file-sha256",
      ],
      repoRoot: ROOT,
      ghApiGet: async (endpoint) => {
        if (endpoint === `repos/${REPO}/pulls/${PR_NUM}`) return { number: PR_NUM, head: { sha: PR_HEAD_SHA } };
        if (endpoint.startsWith(`repos/${REPO}/issues/${PR_NUM}/comments`)) return [];
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      },
      readManifestAtCommit: () => Buffer.from(MANIFEST_CONTENT, "utf8"),
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0, stderr.read());
    const reportMd = fs.readFileSync(path.join(outDir, "POST_RELEASE_REPORT.md"), "utf8");

    // Non-matching lines must not appear at all
    assert.equal(reportMd.includes("untrusted noise line"), false);
    assert.equal(reportMd.includes("arbitrary non-matching stdout"), false);
    // Raw <script> must not appear; escaped form must appear
    assert.equal(reportMd.includes("<script>"), false);
    assert.match(reportMd, /&lt;script>alert\(1\)&lt;\/script>/);
    assert.match(reportMd, /\\\| &lt;script>xss&lt;\/script> \\`id\\`/);
  });

  it("8. errors when --approver-ids is missing", async () => {
    const scratch = makeScratchDir();
    const deployLog = path.join(scratch, "deploy.log");
    const smokeLog = path.join(scratch, "smoke.log");
    const outDir = path.join(scratch, "out");
    fs.writeFileSync(deployLog, "action=deploy result=OK\n", "utf8");
    fs.writeFileSync(smokeLog, "PASS api-live\n", "utf8");

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    let apiCalled = false;

    const code = await runPostReleaseReport({
      argv: [
        "--repo",
        REPO,
        "--manifest-pr",
        String(PR_NUM),
        "--manifest",
        MANIFEST_REL,
        "--deploy-log",
        deployLog,
        "--smoke-log",
        smokeLog,
        "--out",
        outDir,
      ],
      repoRoot: ROOT,
      ghApiGet: async () => {
        apiCalled = true;
        return {};
      },
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 2);
    assert.equal(apiCalled, false);
    assert.match(stderr.read(), /--approver-ids/);
    assert.equal(fs.existsSync(outDir), false);
  });

  it("rejects log files exceeding 1 MiB", async () => {
    const scratch = makeScratchDir();
    const deployLog = path.join(scratch, "deploy-big.log");
    const smokeLog = path.join(scratch, "smoke.log");
    const outDir = path.join(scratch, "out");
    fs.writeFileSync(deployLog, "x".repeat(1024 * 1024 + 1), "utf8");
    fs.writeFileSync(smokeLog, "PASS api-live\n", "utf8");

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();

    const code = await runPostReleaseReport({
      argv: [
        "--repo",
        REPO,
        "--manifest-pr",
        String(PR_NUM),
        "--manifest",
        MANIFEST_REL,
        "--deploy-log",
        deployLog,
        "--smoke-log",
        smokeLog,
        "--approver-ids",
        "900000001",
        "--out",
        outDir,
        "--digest-mode",
        "file-sha256",
      ],
      repoRoot: ROOT,
      ghApiGet: async () => {
        throw new Error("should not call API");
      },
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 2);
    assert.match(stderr.read(), /1 MiB/);
  });

  it("enforces GET-only and does not read .env or execute logs", () => {
    const src = fs.readFileSync(path.join(ROOT, "scripts/post-release-report.mjs"), "utf8");
    assert.equal(/\bdotenv\b|["']\.env/.test(src), false);
    assert.equal(/\b(POST|PATCH|PUT|DELETE)\b/.test(src), false);
    assert.equal(/\bexecSync\b|\bspawnSync\b/.test(src), false);
  });

  it("9. defaults to JSON digest mode (computeReleaseManifestDigest), rejects file-sha256 digest, and populates §1 from manifest.json", async () => {
    const scratch = makeScratchDir("ops07-json-");
    const deployLog = path.join(scratch, "deploy.log");
    const smokeLog = path.join(scratch, "smoke.log");
    const outDir = path.join(scratch, "out");
    fs.writeFileSync(deployLog, "2026-12-08T06:56:20Z operator=root action=deploy result=OK\n", "utf8");
    fs.writeFileSync(smokeLog, "smoke_result: PASS (public smoke skipped)\n", "utf8");

    const manifestJsonPath = path.join(ROOT, "docs/releases/0.4/manifest.json");
    const manifestJsonText = fs.readFileSync(manifestJsonPath, "utf8");
    const fileSha256Digest = `sha256:${crypto.createHash("sha256").update(manifestJsonText, "utf8").digest("hex")}`;
    const expectedJsonDigest = "sha256:442e343c998a449d4115a8af11d8840abccf4b38209d52002a0345ae1c12f5bc";
    assert.notEqual(fileSha256Digest, expectedJsonDigest);

    const comments = [
      {
        id: 7508552942,
        body: `/approve-production ${expectedJsonDigest}`,
        user: { id: 900000001, login: "TestUser01", type: "User" },
        created_at: "2026-12-08T06:42:22Z",
        updated_at: "2026-12-08T06:42:22Z",
        html_url: `https://github.com/${REPO}/pull/${PR_NUM}#issuecomment-7508552942`,
      },
      {
        id: 7508552999,
        body: `/approve-uat ${fileSha256Digest}`,
        user: { id: 900000001, login: "TestUser01", type: "User" },
        created_at: "2026-12-08T07:04:18Z",
        updated_at: "2026-12-08T07:04:18Z",
        html_url: `https://github.com/${REPO}/pull/${PR_NUM}#issuecomment-7508552999`,
      },
    ];

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const code = await runPostReleaseReport({
      argv: [
        "--repo",
        REPO,
        "--manifest-pr",
        String(PR_NUM),
        "--manifest",
        "docs/releases/0.4/manifest.json",
        "--deploy-log",
        deployLog,
        "--smoke-log",
        smokeLog,
        "--approver-ids",
        "900000001",
        "--out",
        outDir,
        "--json",
      ],
      repoRoot: ROOT,
      ghApiGet: async (endpoint) => {
        if (endpoint === `repos/${REPO}/pulls/${PR_NUM}`) return { number: PR_NUM, head: { sha: PR_HEAD_SHA } };
        if (endpoint.startsWith(`repos/${REPO}/issues/${PR_NUM}/comments`)) return comments;
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      },
      readManifestAtCommit: () => Buffer.from(manifestJsonText, "utf8"),
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0, stderr.read());
    const result = JSON.parse(stdout.read());
    assert.equal(result.digest_mode, "json");
    assert.equal(result.expected_digest, expectedJsonDigest);
    assert.equal(result.approvals.valid.length, 1);
    assert.equal(result.approvals.valid[0].commentId, 7508552942);
    assert.equal(result.approvals.rejected.length, 1);
    assert.equal(result.approvals.rejected[0].commentId, 7508552999);
    assert.match(result.approvals.rejected[0].reasons[0], /digest mismatch/);

    const reportMd = fs.readFileSync(path.join(outDir, "POST_RELEASE_REPORT.md"), "utf8");
    assert.match(reportMd, /\| Phiên bản \| `0\.4\.0` \|/);
    assert.match(reportMd, /\| `target_sha` \| `2c96348ed055ca32fadab6f81d1b5fd9c6aa5149` \|/);
    assert.match(reportMd, /\| Image api \| `ghcr\.io\/residoken-wq\/aidevteam-api@sha256:fff02444/);
    assert.match(reportMd, /\| Image web \| `ghcr\.io\/residoken-wq\/aidevteam-web@sha256:c3af543e/);
    assert.match(reportMd, /\| `pipeline_run_id` \| `47959664816` \(ci\) · `47959664803` \(build-image\) \|/);
    assert.match(reportMd, /\| Smoke `smoke_result` \| PASS \| \(public smoke skipped\) \|/);
  });

  it("10. handles 0.4 summary block and TTL expiry (recorded=2 rejected=1) and escapes smoke_result detail", async () => {
    const scratch = makeScratchDir("ops07-ttl-");
    const summaryLog = path.join(scratch, "summary.log");
    const outDir = path.join(scratch, "out");
    fs.writeFileSync(
      summaryLog,
      [
        "--- RELEASE SUMMARY (paste to Claude) ---",
        "timestamp_utc: 2026-12-08T06:56:20Z",
        "gate: manual",
        "backup_file: aidevteam-20261208T065553Z.dump",
        "deploy_log_last: 2026-12-08T06:56:20Z operator=root action=deploy result=OK",
        "smoke_result: PASS (public smoke skipped) | <script>xss</script> `id`",
        "--- END RELEASE SUMMARY ---",
      ].join("\n"),
      "utf8",
    );

    const manifestJsonText = fs.readFileSync(path.join(ROOT, "docs/releases/0.4/manifest.json"), "utf8");
    const digest = "sha256:442e343c998a449d4115a8af11d8840abccf4b38209d52002a0345ae1c12f5bc";
    const comments = [
      {
        id: 7505933358,
        body: `/approve-production ${digest}`,
        user: { id: 900000001, login: "TestUser01", type: "User" },
        created_at: "2026-12-08T04:28:29Z",
        updated_at: "2026-12-08T04:28:29Z",
        html_url: `https://github.com/${REPO}/pull/178#issuecomment-7505933358`,
      },
      {
        id: 7508552942,
        body: `/approve-production ${digest}`,
        user: { id: 900000001, login: "TestUser01", type: "User" },
        created_at: "2026-12-08T06:42:22Z",
        updated_at: "2026-12-08T06:42:22Z",
        html_url: `https://github.com/${REPO}/pull/178#issuecomment-7508552942`,
      },
      {
        id: 7509048779,
        body: `/approve-uat ${digest}`,
        user: { id: 900000001, login: "TestUser01", type: "User" },
        created_at: "2026-12-08T07:04:18Z",
        updated_at: "2026-12-08T07:04:18Z",
        html_url: `https://github.com/${REPO}/pull/178#issuecomment-7509048779`,
      },
    ];

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const code = await runPostReleaseReport({
      argv: [
        "--repo",
        REPO,
        "--manifest-pr",
        "178",
        "--manifest",
        "docs/releases/0.4/manifest.json",
        "--deploy-log",
        summaryLog,
        "--smoke-log",
        summaryLog,
        "--approver-ids",
        "900000001",
        "--out",
        outDir,
      ],
      repoRoot: ROOT,
      ghApiGet: async (endpoint) => {
        if (endpoint === `repos/${REPO}/pulls/178`) return { number: 178, head: { sha: PR_HEAD_SHA } };
        if (endpoint.startsWith(`repos/${REPO}/issues/178/comments`)) return comments;
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      },
      readManifestAtCommit: () => Buffer.from(manifestJsonText, "utf8"),
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0, stderr.read());
    assert.match(stdout.read(), /recorded=2 rejected=1 deploy_events=1 smoke_results=1/);

    const approvalMd = fs.readFileSync(path.join(outDir, "APPROVAL_RECORD.md"), "utf8");
    const reportMd = fs.readFileSync(path.join(outDir, "POST_RELEASE_REPORT.md"), "utf8");
    assert.match(approvalMd, /approval expired \(TTL 120m exceeded before deploy\)/);
    assert.match(approvalMd, /Đạt \(trong TTL 120 phút trước deploy `2026-12-08T06:56:20Z`\)/);
    assert.equal(reportMd.includes("<script>"), false);
    assert.match(reportMd, /&lt;script>xss&lt;\/script> \\`id\\`/);
  });

  it("11. rejects invalid --digest-mode and non-JSON manifest in default json mode", async () => {
    const scratch = makeScratchDir("ops07-badmode-");
    const deployLog = path.join(scratch, "deploy.log");
    const smokeLog = path.join(scratch, "smoke.log");
    const outDir = path.join(scratch, "out");
    fs.writeFileSync(deployLog, "action=deploy result=OK\n", "utf8");
    fs.writeFileSync(smokeLog, "PASS api-live\n", "utf8");

    const badArgStderr = makeBufferStream();
    const badArgCode = await runPostReleaseReport({
      argv: [
        "--repo",
        REPO,
        "--manifest-pr",
        String(PR_NUM),
        "--manifest",
        MANIFEST_REL,
        "--deploy-log",
        deployLog,
        "--smoke-log",
        smokeLog,
        "--approver-ids",
        "900000001",
        "--out",
        outDir,
        "--digest-mode",
        "unknown",
      ],
      repoRoot: ROOT,
      stdout: makeBufferStream().stream,
      stderr: badArgStderr.stream,
    });
    assert.equal(badArgCode, 2);
    assert.match(badArgStderr.read(), /--digest-mode/);

    const badManifestStderr = makeBufferStream();
    const badManifestCode = await runPostReleaseReport({
      argv: [
        "--repo",
        REPO,
        "--manifest-pr",
        String(PR_NUM),
        "--manifest",
        MANIFEST_REL,
        "--deploy-log",
        deployLog,
        "--smoke-log",
        smokeLog,
        "--approver-ids",
        "900000001",
        "--out",
        outDir,
      ],
      repoRoot: ROOT,
      ghApiGet: async (endpoint) => {
        if (endpoint === `repos/${REPO}/pulls/${PR_NUM}`) return { number: PR_NUM, head: { sha: PR_HEAD_SHA } };
        if (endpoint.startsWith(`repos/${REPO}/issues/${PR_NUM}/comments`)) return [];
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      },
      readManifestAtCommit: () => Buffer.from(MANIFEST_CONTENT, "utf8"),
      stdout: makeBufferStream().stream,
      stderr: badManifestStderr.stream,
    });
    assert.equal(badManifestCode, 1);
    assert.match(badManifestStderr.read(), /Invalid manifest JSON/);
  });

  describe("--audit-anchor (P1-08F)", () => {
    const anchor = {
      format: "aidevteam.audit-anchor.v1",
      seq: "12",
      seal_digest: `sha256:${"a".repeat(64)}`,
      sealed_at: "2026-12-31T04:31:22.275576Z",
      row_count: "7",
    };
    const line = JSON.stringify(anchor);

    /** Runs the report with an anchor file holding `content`, or without the argument when it is undefined. */
    async function report(content, extra = []) {
      const scratch = makeScratchDir();
      const file = (name, text) => {
        const p = path.join(scratch, name);
        fs.writeFileSync(p, text, "utf8");
        return p;
      };
      const outDir = path.join(scratch, "out");
      const stdout = makeBufferStream();
      const stderr = makeBufferStream();
      let apiCalls = 0;
      const code = await runPostReleaseReport({
        argv: [
          "--repo", REPO, "--manifest-pr", String(PR_NUM), "--manifest", MANIFEST_REL,
          "--deploy-log", file("deploy.log", "2026-12-05T06:00:17Z action=deploy result=OK\n"),
          "--smoke-log", file("smoke.log", "PASS api-live\n"),
          "--approver-ids", "900000001", "--out", outDir, "--digest-mode", "file-sha256", "--json",
          ...(content === undefined ? [] : ["--audit-anchor", file("anchor.jsonl", content)]),
          ...extra,
        ],
        repoRoot: ROOT,
        ghApiGet: async (endpoint) => {
          apiCalls++;
          return endpoint.includes("/comments") ? [] : { number: PR_NUM, head: { sha: PR_HEAD_SHA } };
        },
        readManifestAtCommit: () => Buffer.from(MANIFEST_CONTENT, "utf8"),
        stdout: stdout.stream,
        stderr: stderr.stream,
      });
      const reportPath = path.join(outDir, "POST_RELEASE_REPORT.md");
      const md = fs.existsSync(reportPath) ? fs.readFileSync(reportPath, "utf8") : null;
      return { code, md, apiCalls, err: stderr.read(), json: code === 0 ? JSON.parse(stdout.read()) : null };
    }

    it("writes CHƯA CẤU HÌNH when the argument is absent", async () => {
      const r = await report(undefined);
      assert.equal(r.code, 0, r.err);
      assert.match(r.md, /### 5\.1 Neo niêm phong audit\n\n`CHƯA CẤU HÌNH`/);
      assert.equal(r.json.audit_anchor, null);
      assert.equal(r.md.includes("aidevteam.audit-anchor"), false);
    });

    it("includes the anchor as a line that can be copied back into an anchor file", async () => {
      const spaced = JSON.stringify(anchor, null, 1).replace(/\n/g, "");
      for (const content of [`${line}\n`, `\uFEFF${line}\r\n`, spaced]) {
        const r = await report(content);
        assert.equal(r.code, 0, r.err);
        assert.equal(r.md.includes(`\n\`\`\`json\n${line}\n\`\`\`\n`), true);
        assert.equal(r.md.includes("CHƯA CẤU HÌNH"), false);
        assert.deepEqual(r.json.audit_anchor, anchor);
      }
    });

    it("rejects a bad, empty, repeated or missing anchor with exit 2, before any network call or output", async () => {
      const bad = ["", "not json", JSON.stringify({ ...anchor, seq: "0" }), JSON.stringify({ ...anchor, note: "x" }), `${line}\n${line}\n`];
      for (const content of bad) {
        const r = await report(content);
        assert.equal(r.code, 2, content);
        assert.match(r.err, /^Input file error: (MALFORMED_ANCHOR|--audit-anchor)/);
        assert.equal(r.md, null);
        assert.equal(r.apiCalls, 0);
      }
      assert.equal((await report(undefined, ["--audit-anchor", "does/not/exist.jsonl"])).code, 2);
      assert.equal((await report(undefined, ["--audit-anchor"])).code, 2);
      assert.equal((await report(line, ["--audit-anchor", "again"])).code, 2);
    });
  });
});
