import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { computeEarliestWindow, runReleaseRunbook } from "./release-runbook.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SCRIPT_PATH = path.join(ROOT, "scripts/release-runbook.mjs");

const PREV_SHA = "1".repeat(40);
const TARGET_SHA = "2".repeat(40);
const PREV_API_REF = `ghcr.io/test-owner/aidevteam-api@sha256:${"a".repeat(64)}`;
const PREV_WEB_REF = `ghcr.io/test-owner/aidevteam-web@sha256:${"b".repeat(64)}`;
const CURR_API_REF = `ghcr.io/test-owner/aidevteam-api@sha256:${"c".repeat(64)}`;
const CURR_WEB_REF = `ghcr.io/test-owner/aidevteam-web@sha256:${"d".repeat(64)}`;

const tempDirs = [];

function makeTempDir(prefix = "ops13-runbook-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeFakeManifest({
  releaseVersion = "0.9.0",
  targetSha = TARGET_SHA,
  apiRef = CURR_API_REF,
  webRef = CURR_WEB_REF,
  migrations = [],
  pullRequests = [301, 302],
} = {}) {
  return {
    manifest_version: 1,
    project_slug: "aidevteam",
    release_version: releaseVersion,
    kind: "release_train",
    target_sha: targetSha,
    images: [
      { name: "api", ref: apiRef },
      { name: "web", ref: webRef },
    ],
    pipeline_runs: [
      { workflow: "ci", run_id: "100001" },
      { workflow: "build-image", run_id: "100002" },
    ],
    pull_requests: pullRequests,
    migrations,
    rollback_plan: "sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready",
    policy_version: "1.0.3",
  };
}

function writeManifest(dir, name, data) {
  const filePath = path.join(dir, name);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
  return filePath;
}

describe("release-runbook (OPS-13)", () => {
  it("1. exits 2 when required arguments are missing or invalid", () => {
    const res = spawnSync(process.execPath, [SCRIPT_PATH, "--manifest-pr", "255"], {
      encoding: "utf8",
    });
    assert.equal(res.status, 2);
    assert.match(res.stderr, /--manifest|required/i);
  });

  it("2. exits 2 when manifest.migrations is empty and --current-migration is missing", () => {
    const dir = makeTempDir();
    const prevPath = writeManifest(
      dir,
      "0.8/manifest.json",
      makeFakeManifest({ releaseVersion: "0.8.0", targetSha: PREV_SHA, apiRef: PREV_API_REF, webRef: PREV_WEB_REF }),
    );
    const currPath = writeManifest(dir, "0.9/manifest.json", makeFakeManifest({ migrations: [] }));
    const outPath = path.join(dir, "RUNBOOK.md");

    const res = spawnSync(
      process.execPath,
      [
        SCRIPT_PATH,
        "--manifest",
        currPath,
        "--prev-manifest",
        prevPath,
        "--manifest-pr",
        "310",
        "--window",
        "09:00 19/12/2026",
        "--expected-flags",
        "CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED",
        "--out",
        outPath,
      ],
      { encoding: "utf8" },
    );
    assert.equal(res.status, 2);
    assert.match(res.stderr, /--current-migration/);
    assert.equal(fs.existsSync(outPath), false);
  });

  it("3. generates correct A6, no D5, and DB-no-rollback note in G when migrations is empty", async () => {
    const dir = makeTempDir();
    const prevPath = writeManifest(
      dir,
      "0.8/manifest.json",
      makeFakeManifest({ releaseVersion: "0.8.0", targetSha: PREV_SHA, apiRef: PREV_API_REF, webRef: PREV_WEB_REF }),
    );
    const currPath = writeManifest(dir, "0.9/manifest.json", makeFakeManifest({ migrations: [] }));
    const outPath = path.join(dir, "RUNBOOK.md");

    const result = await runReleaseRunbook([
      "--manifest",
      currPath,
      "--prev-manifest",
      prevPath,
      "--manifest-pr",
      "310",
      "--window",
      "09:00 19/12/2026",
      "--expected-flags",
      "CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED",
      "--current-migration",
      "0046",
      "--out",
      outPath,
    ]);

    assert.equal(result.exitCode, 0);
    const content = fs.readFileSync(outPath, "utf8");
    assert.match(content, /\*\*A6\. Migration đang ở `0046`\.\*\*/);
    assert.doesNotMatch(content, /\*\*D5\./);
    assert.match(content, /\*\*không\*\* có gì cần đảo ở DB/i);
    assert.match(content, /IMAGE_\(API\|WEB\)=/);
    assert.match(content, /worker_instances/);
    assert.match(content, /last_heartbeat_at/);
    assert.doesNotMatch(content, /journalctl/);
    assert.match(content, /08:45/);
    assert.match(content, /CẦN CLAUDE ĐIỀN/);
    assert.match(content, /<domain>/);
    assert.match(content, /192\.168\.250\.40/);
  });

  it("4. generates A6 (previous migration), D5 (latest migration), and compatibility note in G when migrations are present", async () => {
    const dir = makeTempDir();
    const prevPath = writeManifest(
      dir,
      "0.8/manifest.json",
      makeFakeManifest({ releaseVersion: "0.8.0", targetSha: PREV_SHA, apiRef: PREV_API_REF, webRef: PREV_WEB_REF }),
    );
    const currPath = writeManifest(
      dir,
      "0.9/manifest.json",
      makeFakeManifest({
        migrations: ["0047_add_widget_table", "0048_widget_indexes"],
      }),
    );
    const outPath = path.join(dir, "RUNBOOK.md");

    const result = await runReleaseRunbook([
      "--manifest",
      currPath,
      "--prev-manifest",
      prevPath,
      "--manifest-pr",
      "311",
      "--window",
      "14:00 20/12/2026",
      "--expected-flags",
      "CLAUDE_MANAGER_ENABLED",
      "--out",
      outPath,
    ]);

    assert.equal(result.exitCode, 0);
    const content = fs.readFileSync(outPath, "utf8");
    assert.match(content, /\*\*A6\. Migration đang ở `0046`\.\*\*/);
    assert.match(content, /\*\*D5\. Migration sau deploy ở `0048` \(`0048_widget_indexes`\)\.\*\*/);
    assert.match(content, /\*\*không\*\* `migrate down` trên production/i);
    assert.match(content, /rollback image cũ phải tương thích với schema mới/i);
    assert.match(content, /CẦN CLAUDE ĐIỀN/);
    assert.match(content, /13:45/);
  });

  it("5. refuses to overwrite an existing --out file unless --force is passed", async () => {
    const dir = makeTempDir();
    const prevPath = writeManifest(
      dir,
      "0.8/manifest.json",
      makeFakeManifest({ releaseVersion: "0.8.0", targetSha: PREV_SHA, apiRef: PREV_API_REF, webRef: PREV_WEB_REF }),
    );
    const currPath = writeManifest(dir, "0.9/manifest.json", makeFakeManifest({ migrations: [] }));
    const outPath = path.join(dir, "RUNBOOK.md");
    fs.writeFileSync(outPath, "existing content", "utf8");

    const first = await runReleaseRunbook([
      "--manifest",
      currPath,
      "--prev-manifest",
      prevPath,
      "--manifest-pr",
      "310",
      "--window",
      "09:00 19/12/2026",
      "--expected-flags",
      "CLAUDE_MANAGER_ENABLED",
      "--current-migration",
      "0046",
      "--out",
      outPath,
    ]);
    assert.notEqual(first.exitCode, 0);
    assert.equal(fs.readFileSync(outPath, "utf8"), "existing content");

    const second = await runReleaseRunbook([
      "--manifest",
      currPath,
      "--prev-manifest",
      prevPath,
      "--manifest-pr",
      "310",
      "--window",
      "09:00 19/12/2026",
      "--expected-flags",
      "CLAUDE_MANAGER_ENABLED",
      "--current-migration",
      "0046",
      "--out",
      outPath,
      "--force",
    ]);
    assert.equal(second.exitCode, 0);
    assert.notEqual(fs.readFileSync(outPath, "utf8"), "existing content");
  });

  it("6. computes earliest deploy time (15 minutes prior) accurately", () => {
    assert.deepEqual(computeEarliestWindow("14:00 18/12/2026"), {
      time: "14:00",
      date: "18/12/2026",
      earliestTime: "13:45",
      earliestDate: "18/12/2026",
    });
    assert.deepEqual(computeEarliestWindow("09:00 19/12/2026"), {
      time: "09:00",
      date: "19/12/2026",
      earliestTime: "08:45",
      earliestDate: "19/12/2026",
    });
  });

  it("7. appends --manifest to A7 and C1 commands only when release.sh supports --manifest)", async () => {
    const dir = makeTempDir();
    const prevPath = writeManifest(
      dir,
      "0.8/manifest.json",
      makeFakeManifest({ releaseVersion: "0.8.0", targetSha: PREV_SHA, apiRef: PREV_API_REF, webRef: PREV_WEB_REF }),
    );
    const currPath = writeManifest(dir, "0.9/manifest.json", makeFakeManifest({ migrations: [] }));

    const releaseShWithManifest = path.join(dir, "release-with.sh");
    fs.writeFileSync(releaseShWithManifest, "#!/usr/bin/env bash\ncase \"$1\" in\n  --manifest) shift;;\nesac\n", "utf8");
    const outWith = path.join(dir, "RUNBOOK_WITH.md");

    const resWith = await runReleaseRunbook(
      [
        "--manifest",
        currPath,
        "--prev-manifest",
        prevPath,
        "--manifest-pr",
        "310",
        "--window",
        "09:00 19/12/2026",
        "--expected-flags",
        "CLAUDE_MANAGER_ENABLED",
        "--current-migration",
        "0046",
        "--out",
        outWith,
      ],
      { releaseShPath: releaseShWithManifest },
    );
    assert.equal(resWith.exitCode, 0);
    const contentWith = fs.readFileSync(outWith, "utf8");
    assert.match(contentWith, /--manifest \/tmp\/aidevteam-src\/docs\/releases\/0\.9\/manifest\.json/);

    const releaseShWithoutManifest = path.join(dir, "release-without.sh");
    fs.writeFileSync(releaseShWithoutManifest, "#!/usr/bin/env bash\necho ok\n", "utf8");
    const outWithout = path.join(dir, "RUNBOOK_WITHOUT.md");

    const resWithout = await runReleaseRunbook(
      [
        "--manifest",
        currPath,
        "--prev-manifest",
        prevPath,
        "--manifest-pr",
        "310",
        "--window",
        "09:00 19/12/2026",
        "--expected-flags",
        "CLAUDE_MANAGER_ENABLED",
        "--current-migration",
        "0046",
        "--out",
        outWithout,
      ],
      { releaseShPath: releaseShWithoutManifest },
    );
    assert.equal(resWithout.exitCode, 0);
    const contentWithout = fs.readFileSync(outWithout, "utf8");
    assert.doesNotMatch(contentWithout, /--manifest \/tmp\/aidevteam-src\/docs\/releases\/0\.9\/manifest\.json/);
  });
});

describe("release-runbook (OPS-14)", () => {
  async function generateSampleRunbook() {
    const dir = makeTempDir("ops14-runbook-");
    const prevPath = writeManifest(
      dir,
      "0.8/manifest.json",
      makeFakeManifest({ releaseVersion: "0.8.0", targetSha: PREV_SHA, apiRef: PREV_API_REF, webRef: PREV_WEB_REF }),
    );
    const currPath = writeManifest(dir, "0.9/manifest.json", makeFakeManifest({ migrations: [] }));
    const outPath = path.join(dir, "RUNBOOK.md");

    const result = await runReleaseRunbook([
      "--manifest",
      currPath,
      "--prev-manifest",
      prevPath,
      "--manifest-pr",
      "277",
      "--window",
      "14:00 20/12/2026",
      "--expected-flags",
      "CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED",
      "--current-migration",
      "0046",
      "--out",
      outPath,
    ]);
    assert.equal(result.exitCode, 0);
    return fs.readFileSync(outPath, "utf8");
  }

  it("8. includes single-command summary.txt reprint after C1 and references it in F", async () => {
    const content = await generateSampleRunbook();

    const cStart = content.indexOf("## C. Release");
    const dStart = content.indexOf("## D. Kiểm tra sau deploy");
    const fStart = content.indexOf("## F. Ghi nhận");
    const gStart = content.indexOf("## G. Rollback");
    assert.ok(cStart !== -1 && dStart > cStart);
    assert.ok(fStart > dStart && gStart > fStart);

    const sectionC = content.slice(cStart, dStart);
    assert.match(sectionC, /In lại khối tóm tắt/);
    assert.match(sectionC, /```bash\r?\n[ \t]*sudo cat <evidence_dir>\/summary\.txt\r?\n[ \t]*```/);
    assert.match(sectionC, /Evidence saved:/);
    assert.match(sectionC, /\/opt\/aidevteam\/evidence\/<YYYYMMDDTHHMMSSZ>/);
    const c1Idx = sectionC.indexOf("**C1.**");
    const summaryIdx = sectionC.indexOf("sudo cat <evidence_dir>/summary.txt");
    assert.ok(c1Idx !== -1 && summaryIdx > c1Idx);

    const sectionF = content.slice(fStart, gStart);
    assert.match(sectionF, /sudo cat <evidence_dir>\/summary\.txt/);
    assert.match(sectionF, /không.*dán toàn bộ output C1/i);
  });

  it("9. keeps bash curl and adds PowerShell 5.1 one-liner (marked UNVERIFIED) in E1", async () => {
    const content = await generateSampleRunbook();

    const eStart = content.indexOf("## E. Sau deploy");
    const fStart = content.indexOf("## F. Ghi nhận");
    assert.ok(eStart !== -1 && fStart > eStart);

    const sectionE = content.slice(eStart, fStart);
    const e1Idx = sectionE.indexOf("**E1.");
    const e2Idx = sectionE.indexOf("**E2.");
    assert.ok(e1Idx !== -1 && e2Idx > e1Idx);

    const sectionE1 = sectionE.slice(e1Idx, e2Idx);
    assert.match(sectionE1, /```bash\r?\n[ \t]*curl -sSI https:\/\/<domain>\/ \| grep -iE/);
    assert.match(sectionE1, /PowerShell 5\.1/);
    assert.match(sectionE1, /UNVERIFIED/);
    assert.match(sectionE1, /```powershell\r?\n[ \t]*[^\r\n]+\r?\n[ \t]*```/);
    assert.match(
      sectionE1,
      /Invoke-WebRequest -Uri https:\/\/<domain>\/ -Method Head -MaximumRedirection 0 -UseBasicParsing/,
    );
    assert.match(sectionE1, /try\s*\{[\s\S]*catch\s*\{[\s\S]*\$_\.Exception\.Response/);
    assert.match(sectionE1, /Strict-Transport-Security/);
    assert.match(sectionE1, /X-Content-Type-Options/);
    assert.match(sectionE1, /Content-Security-Policy/);
  });

  it("10. ensures every fenced code block contains exactly one non-empty command line", async () => {
    const content = await generateSampleRunbook();
    const fenceRegex = /^\s*```[a-z]*\r?\n([\s\S]*?)^\s*```/gm;
    const blocks = [...content.matchAll(fenceRegex)];
    assert.ok(blocks.length > 0);
    for (const match of blocks) {
      const inner = match[1].replace(/\r?\n$/, "");
      const lines = inner.split(/\r?\n/);
      assert.equal(lines.length, 1, `Expected 1 line in code block, got ${lines.length}: ${inner}`);
      assert.ok(lines[0].trim().length > 0, "Code block line must not be empty");
    }
  });
});
