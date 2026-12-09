import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadReleaseManifestContracts } from "./release-dossier.mjs";
import { runReleaseNotes } from "./release-notes.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const TARGET_SHA = "a".repeat(40);
const API_DIGEST = `sha256:${"1".repeat(64)}`;
const WEB_DIGEST = `sha256:${"2".repeat(64)}`;
const API_REF = `ghcr.io/example-org/aidevteam-api@${API_DIGEST}`;
const WEB_REF = `ghcr.io/example-org/aidevteam-web@${WEB_DIGEST}`;
const FIXED_NOW = () => new Date("2026-12-08T01:30:00.000Z");

const tempDirs = [];

function makeScratchDir(prefix = "p902a-notes-") {
  const base = path.join(ROOT, ".tmp-test-p902a");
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
  const base = path.join(ROOT, ".tmp-test-p902a");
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

function makeValidManifest(overrides = {}) {
  return {
    manifest_version: 1,
    project_slug: "aidevteam",
    release_version: "0.3.0",
    kind: "release_train",
    target_sha: TARGET_SHA,
    images: [
      { name: "api", ref: API_REF },
      { name: "web", ref: WEB_REF },
    ],
    pipeline_runs: [
      { workflow: "ci", run_id: "7001" },
      { workflow: "build-image", run_id: "7002" },
    ],
    pull_requests: [101, 102, 103, 104, 105, 106, 107],
    migrations: ["0031_release_notes_meta"],
    rollback_plan: "Rollback to previous image digest via deploy.sh --rollback.",
    policy_version: "1.0.3",
    ...overrides,
  };
}

describe("release-notes (P9-02A)", () => {
  it("1. generates internal release notes snapshot from valid manifest with identity block, grouped PRs, and migrations", async () => {
    const scratch = makeScratchDir();
    const manifestPath = path.join(scratch, "manifest.json");
    const prsPath = path.join(scratch, "prs.json");
    const outPath = path.join(scratch, "RELEASE_NOTES_INTERNAL.md");

    const manifest = makeValidManifest();
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
    fs.writeFileSync(
      prsPath,
      JSON.stringify(
        [
          { number: 101, title: "feat(api): add release notes export [P9-02A]" },
          { number: 102, title: "fix(web): guard null manifest view [P9-02B]" },
          { number: 103, title: "perf(db): index release manifest digest" },
          { number: 104, title: "docs(ops): update release notes runbook" },
          { number: 105, title: "test(scripts): cover release notes escaping" },
          { number: 106, title: "chore(ci): tidy workflow cache key" },
          { number: 107, title: "refactor: normalize manifest parser output" },
        ],
        null,
        2,
      ),
      "utf8",
    );

    const { computeReleaseManifestDigest } = await loadReleaseManifestContracts(ROOT);
    const expectedManifestDigest = computeReleaseManifestDigest(manifest);

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const code = await runReleaseNotes({
      argv: [
        "--manifest",
        manifestPath,
        "--out",
        outPath,
        "--prs",
        prsPath,
        "--repo",
        "example-org/aidevteam",
        "--json",
      ],
      repoRoot: ROOT,
      now: FIXED_NOW,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0, stderr.read());
    const jsonOut = JSON.parse(stdout.read());
    assert.equal(jsonOut.ok, true);
    assert.equal(jsonOut.audience, "internal");
    assert.equal(jsonOut.target_sha, TARGET_SHA);
    assert.equal(jsonOut.manifest_digest, expectedManifestDigest);

    const md = fs.readFileSync(outPath, "utf8");
    const expectedSnapshot = [
      "# Release Notes 0.3.0 (Internal)",
      "",
      "> **Trạng thái: `DRAFT — chưa được duyệt`** · Sinh tự động từ `manifest.json` (chỉ đọc dữ liệu cục bộ, không gọi mạng). Bản nháp phải được người duyệt trước khi phát hành.",
      "",
      "## 1. Định danh",
      "",
      "| Trường | Giá trị |",
      "|---|---|",
      "| Phiên bản | `0.3.0` |",
      "| Dự án | `aidevteam` |",
      `| \`target_sha\` | \`${TARGET_SHA}\` |`,
      `| Image \`api\` | \`${API_REF}\` |`,
      `| Digest \`api\` | \`${API_DIGEST}\` |`,
      `| Image \`web\` | \`${WEB_REF}\` |`,
      `| Digest \`web\` | \`${WEB_DIGEST}\` |`,
      "| `pipeline_run_id` | `7001` (`ci`) · `7002` (`build-image`) |",
      `| \`release_manifest_digest\` | \`${expectedManifestDigest}\` |`,
      "| Ngày tạo | `2026-12-08` |",
      "| Trạng thái | `DRAFT — chưa được duyệt` |",
      "",
      "## 2. Thay đổi theo nhóm Conventional Commit",
      "",
      "### Tính năng mới (`feat`)",
      "",
      "- [#101](https://github.com/example-org/aidevteam/pull/101) — feat(api): add release notes export \\[P9-02A\\]",
      "",
      "### Sửa lỗi (`fix`)",
      "",
      "- [#102](https://github.com/example-org/aidevteam/pull/102) — fix(web): guard null manifest view \\[P9-02B\\]",
      "",
      "### Hiệu năng (`perf`)",
      "",
      "- [#103](https://github.com/example-org/aidevteam/pull/103) — perf(db): index release manifest digest",
      "",
      "### Tài liệu (`docs`)",
      "",
      "- [#104](https://github.com/example-org/aidevteam/pull/104) — docs(ops): update release notes runbook",
      "",
      "### Kiểm thử (`test`)",
      "",
      "- [#105](https://github.com/example-org/aidevteam/pull/105) — test(scripts): cover release notes escaping",
      "",
      "### Bảo trì (`chore`)",
      "",
      "- [#106](https://github.com/example-org/aidevteam/pull/106) — chore(ci): tidy workflow cache key",
      "",
      "### Thay đổi khác (`khác`)",
      "",
      "- [#107](https://github.com/example-org/aidevteam/pull/107) — refactor: normalize manifest parser output",
      "",
      "## 3. Migration",
      "",
      "- `0031_release_notes_meta`",
      "",
    ].join("\n");

    assert.equal(md, expectedSnapshot);
    assert.equal(md.includes(TARGET_SHA), true);
    assert.equal(md.includes(API_DIGEST), true);
    assert.equal(md.includes(WEB_DIGEST), true);
  });

  it("2. exits 2 and writes no file when manifest is missing/invalid SHA or invalid image digest", async () => {
    const cases = [
      { name: "short target_sha", patch: { target_sha: "abc1234" } },
      { name: "missing target_sha", patch: { target_sha: undefined } },
      { name: "mutable tag image", patch: { images: [{ name: "api", ref: "ghcr.io/example-org/aidevteam-api:main" }] } },
      { name: "bad digest hex", patch: { images: [{ name: "api", ref: "ghcr.io/example-org/aidevteam-api@sha256:xyz" }] } },
    ];

    for (const tc of cases) {
      const scratch = makeScratchDir("bad-manifest-");
      const manifestPath = path.join(scratch, "manifest.json");
      const outPath = path.join(scratch, "OUT.md");
      const badManifest = makeValidManifest(tc.patch);
      if (tc.patch.target_sha === undefined) delete badManifest.target_sha;
      fs.writeFileSync(manifestPath, JSON.stringify(badManifest), "utf8");

      const stdout = makeBufferStream();
      const stderr = makeBufferStream();
      const code = await runReleaseNotes({
        argv: ["--manifest", manifestPath, "--out", outPath],
        repoRoot: ROOT,
        now: FIXED_NOW,
        stdout: stdout.stream,
        stderr: stderr.stream,
      });

      assert.equal(code, 2, `expected exit 2 for ${tc.name}`);
      assert.equal(fs.existsSync(outPath), false, `no file should be written for ${tc.name}`);
      assert.match(stderr.read(), /manifest/i);
    }
  });

  it("3. escapes untrusted PR titles containing <script>, ](javascript:, @mention, and backticks", async () => {
    const scratch = makeScratchDir("xss-");
    const manifestPath = path.join(scratch, "manifest.json");
    const prsPath = path.join(scratch, "prs.json");
    const outPath = path.join(scratch, "NOTES.md");

    fs.writeFileSync(manifestPath, JSON.stringify(makeValidManifest({ pull_requests: [201, 202] })), "utf8");
    fs.writeFileSync(
      prsPath,
      JSON.stringify([
        {
          number: 201,
          title: "feat: <script>alert(1)</script> [click](javascript:alert(2)) @mention `whoami` | pipe",
        },
        {
          number: 202,
          title: "fix: @security-team <img src=x> [link](javascript:void(0)) `id`",
        },
      ]),
      "utf8",
    );

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const code = await runReleaseNotes({
      argv: ["--manifest", manifestPath, "--out", outPath, "--prs", prsPath, "--repo", "example-org/aidevteam"],
      repoRoot: ROOT,
      now: FIXED_NOW,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0, stderr.read());
    const md = fs.readFileSync(outPath, "utf8");
    assert.equal(md.includes("<script>"), false, "raw <script> must be escaped");
    assert.equal(md.includes("<img"), false, "raw <img must be escaped");
    assert.equal(md.includes("](javascript:"), false, "raw ](javascript: must be escaped");
    assert.equal(md.includes("@mention"), false, "raw @mention must be neutralized");
    assert.equal(md.includes("@security-team"), false, "raw @security-team must be neutralized");
    assert.equal(md.includes("`whoami`"), false, "raw backticks in PR title must be escaped");
    assert.equal(md.includes("\\`whoami\\`"), true, "backticks should be backslash-escaped");
    assert.equal(md.includes("&lt;script&gt;"), true, "<script> should be HTML-entity escaped");
    assert.equal(md.includes("\\]\\(javascript:"), true, "](javascript: should be escaped");
  });

  it("4. end-user audience includes only feat/fix/perf and strips PR numbers, task codes, branch names, and internal links", async () => {
    const scratch = makeScratchDir("enduser-");
    const manifestPath = path.join(scratch, "manifest.json");
    const prsPath = path.join(scratch, "prs.json");
    const outPath = path.join(scratch, "END_USER.md");

    fs.writeFileSync(
      manifestPath,
      JSON.stringify(makeValidManifest({ pull_requests: [301, 302, 303, 304, 305] })),
      "utf8",
    );
    fs.writeFileSync(
      prsPath,
      JSON.stringify([
        {
          number: 301,
          title: "feat(api): add export button [P9-02A] from ai/P9-02A-release-notes (#301)",
        },
        {
          number: 302,
          title: "fix(web): resolve blank screen P8-02B see https://github.com/example-org/aidevteam/pull/302",
        },
        {
          number: 303,
          title: "perf: speed up dashboard loading [OPS-03]",
        },
        {
          number: 304,
          title: "docs: internal architecture notes [P9-02A]",
        },
        {
          number: 305,
          title: "chore: update dev script [TEST-01]",
        },
      ]),
      "utf8",
    );

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const code = await runReleaseNotes({
      argv: [
        "--manifest",
        manifestPath,
        "--out",
        outPath,
        "--prs",
        prsPath,
        "--repo",
        "example-org/aidevteam",
        "--audience",
        "end-user",
      ],
      repoRoot: ROOT,
      now: FIXED_NOW,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0, stderr.read());
    const md = fs.readFileSync(outPath, "utf8");
    // AC-2: target_sha + digests still present in every draft
    assert.equal(md.includes(TARGET_SHA), true);
    assert.equal(md.includes(API_DIGEST), true);
    assert.equal(md.includes(WEB_DIGEST), true);
    assert.equal(md.includes("DRAFT — chưa được duyệt"), true);

    // Only feat / fix / perf
    assert.match(md, /feat/);
    assert.match(md, /fix/);
    assert.match(md, /perf/);
    assert.equal(md.includes("internal architecture notes"), false);
    assert.equal(md.includes("update dev script"), false);
    assert.equal(md.includes("0031_release_notes_meta"), false);

    // No PR numbers, no internal links, no branch names, no task codes
    assert.equal(/#\d+/.test(md), false, "end-user notes must not contain PR numbers");
    assert.equal(/https?:\/\/github\.com\//.test(md), false, "end-user notes must not contain GitHub links");
    assert.equal(/ai\/P9-02A/.test(md), false, "end-user notes must not contain branch names");
    assert.equal(/\b(P9-02A|P8-02B|OPS-03|TEST-01)\b/.test(md), false, "end-user notes must not contain task codes");
    assert.equal(md.includes("add export button"), true);
    assert.equal(md.includes("resolve blank screen"), true);
    assert.equal(md.includes("speed up dashboard loading"), true);
  });

  it("5. refuses to overwrite an existing --out file (exit 1) and rejects --out outside repo (exit 2)", async () => {
    const scratch = makeScratchDir("overwrite-");
    const manifestPath = path.join(scratch, "manifest.json");
    const outPath = path.join(scratch, "EXISTING.md");
    fs.writeFileSync(manifestPath, JSON.stringify(makeValidManifest()), "utf8");
    fs.writeFileSync(outPath, "DO NOT OVERWRITE\n", "utf8");

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const code = await runReleaseNotes({
      argv: ["--manifest", manifestPath, "--out", outPath],
      repoRoot: ROOT,
      now: FIXED_NOW,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 1);
    assert.match(stderr.read(), /overwrite|exists/i);
    assert.equal(fs.readFileSync(outPath, "utf8"), "DO NOT OVERWRITE\n");

    const outsidePath = path.resolve(ROOT, "..", "outside-release-notes.md");
    const stderrOut = makeBufferStream();
    const codeOut = await runReleaseNotes({
      argv: ["--manifest", manifestPath, "--out", outsidePath],
      repoRoot: ROOT,
      now: FIXED_NOW,
      stdout: makeBufferStream().stream,
      stderr: stderrOut.stream,
    });
    assert.equal(codeOut, 2);
    assert.match(stderrOut.read(), /inside the repository/i);
  });

  it("6. runs via CLI process returning exit codes 0, 1, 2 and never invokes network or gh", () => {
    const scratch = makeScratchDir("cli-");
    const manifestPath = path.join(scratch, "manifest.json");
    const outPath = path.join(scratch, "CLI_NOTES.md");
    fs.writeFileSync(manifestPath, JSON.stringify(makeValidManifest()), "utf8");

    const resOk = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts/release-notes.mjs"), "--manifest", manifestPath, "--out", outPath],
      { cwd: ROOT, encoding: "utf8" },
    );
    assert.equal(resOk.status, 0, resOk.stderr);
    assert.equal(fs.existsSync(outPath), true);

    const resExists = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts/release-notes.mjs"), "--manifest", manifestPath, "--out", outPath],
      { cwd: ROOT, encoding: "utf8" },
    );
    assert.equal(resExists.status, 1);

    const badManifestPath = path.join(scratch, "bad.json");
    fs.writeFileSync(badManifestPath, "{not-json", "utf8");
    const resBad = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts/release-notes.mjs"), "--manifest", badManifestPath, "--out", path.join(scratch, "NONE.md")],
      { cwd: ROOT, encoding: "utf8" },
    );
    assert.equal(resBad.status, 2);

    const src = fs.readFileSync(path.join(ROOT, "scripts/release-notes.mjs"), "utf8");
    assert.equal(/\bfetch\s*\(|node:https?\b|defaultGhApiGet|ghPaginate/.test(src), false);
  });

  it("7. resolves PR titles from sibling RELEASE_MANIFEST.md and local git log without network", async () => {
    const scratch = makeScratchDir("local-sources-");
    // Create a local scratch git repo with a merge commit for PR #401
    spawnSync("git", ["init"], { cwd: scratch, encoding: "utf8" });
    spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: scratch, encoding: "utf8" });
    spawnSync("git", ["config", "user.name", "Test User 01"], { cwd: scratch, encoding: "utf8" });
    fs.writeFileSync(path.join(scratch, "README.md"), "init\n", "utf8");
    spawnSync("git", ["add", "README.md"], { cwd: scratch, encoding: "utf8" });
    spawnSync(
      "git",
      ["commit", "-m", "Merge pull request #401 from example-org/ai/P9-02A-notes\n\nfeat: from local git log"],
      { cwd: scratch, encoding: "utf8" },
    );
    const headSha = spawnSync("git", ["rev-parse", "HEAD"], { cwd: scratch, encoding: "utf8" }).stdout.trim();

    const manifestPath = path.join(scratch, "manifest.json");
    const siblingMdPath = path.join(scratch, "RELEASE_MANIFEST.md");
    const outPath = path.join(scratch, "NOTES_FROM_LOCAL.md");

    fs.writeFileSync(
      manifestPath,
      JSON.stringify(makeValidManifest({ target_sha: headSha, pull_requests: [401, 402], migrations: [] })),
      "utf8",
    );
    fs.writeFileSync(
      siblingMdPath,
      [
        "| Repo | `example-org/aidevteam` | — |",
        "| #402 | 2026-12-08 | fix: from sibling manifest |",
      ].join("\n"),
      "utf8",
    );

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const code = await runReleaseNotes({
      argv: ["--manifest", manifestPath, "--out", outPath],
      repoRoot: scratch,
      now: FIXED_NOW,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0, stderr.read());
    const md = fs.readFileSync(outPath, "utf8");
    assert.equal(md.includes("[#401](https://github.com/example-org/aidevteam/pull/401) — feat: from local git log"), true);
    assert.equal(md.includes("[#402](https://github.com/example-org/aidevteam/pull/402) — fix: from sibling manifest"), true);
    assert.equal(md.includes("- (không có)"), true);
  });
});
