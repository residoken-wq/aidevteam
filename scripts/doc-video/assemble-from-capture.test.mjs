import assert from "node:assert/strict";
import { spawn as nodeSpawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { assembleFromCapture, parseAssembleArgs } from "./assemble-from-capture.mjs";
import { ArgumentError, sha256File } from "./build-video.mjs";
import { runCapture } from "../doc-capture/run-capture.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const ASSEMBLE_SCRIPT = path.join(__dirname, "assemble-from-capture.mjs");
const GETTING_STARTED_PLAN = path.join(__dirname, "plans", "getting-started.json");

const FAKE_VERSION = "9.9.1";
const FAKE_SHA = "a".repeat(40);
const RELEASE_ARGS = ["--release-version", FAKE_VERSION, "--release-sha", FAKE_SHA];

/** Same shape as the manifest.json written by run-capture.mjs. */
function writeCaptureManifest(dir, images, override = (m) => m) {
  const release = { release_version: FAKE_VERSION, release_sha: FAKE_SHA };
  const manifest = {
    plan_id: "fake-capture-plan",
    ...release,
    release_source: "operator_supplied",
    release_verified: false,
    files: images.map((image) => ({ file: image, sha256: sha256File(path.join(dir, image)), ...release })),
  };
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(override(manifest)), "utf8");
}

const tempDirs = [];

function makeScratchDir(prefix = "p903c-") {
  const base = path.join(ROOT, ".tmp-test-p903c");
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
  const base = path.join(ROOT, ".tmp-test-p903c");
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

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) {
    c ^= byte;
    for (let i = 0; i < 8; i++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makeSyntheticPng(width, height, [r, g, b]) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = r;
    row[2 + x * 3] = g;
    row[3 + x * 3] = b;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function writeFakeFfmpegScript(dir) {
  const scriptPath = path.join(dir, "fake-ffmpeg.mjs");
  const code = `
import fs from "node:fs";
const args = process.argv.slice(2);
if (args.includes("-version")) {
  process.stdout.write("ffmpeg version 8.1.1-fake-test\\n");
  process.exit(0);
}
const outPath = args[args.length - 1];
fs.writeFileSync(outPath, Buffer.from("FAKE_MP4_BYTES:" + args.join("|")));
process.exit(0);
`;
  fs.writeFileSync(scriptPath, code, "utf8");
  return scriptPath;
}

describe("doc-video assemble-from-capture (P9-03C)", () => {
  it("1. validates getting-started.json structure (5-8 scenes, Vietnamese captions, relative images)", () => {
    const plan = JSON.parse(fs.readFileSync(GETTING_STARTED_PLAN, "utf8"));
    assert.equal(plan.plan_id, "getting-started");
    assert.ok(Array.isArray(plan.scenes));
    assert.ok(plan.scenes.length >= 5 && plan.scenes.length <= 8);

    const expectedImages = new Set([
      "home.png",
      "dashboard.png",
      "projects-list.png",
      "project-tasks.png",
      "project-task-detail.png",
      "workers-list.png",
      "run-detail.png",
    ]);
    for (const scene of plan.scenes) {
      assert.equal(path.isAbsolute(scene.image), false);
      assert.equal(scene.image.includes(".."), false);
      assert.ok(expectedImages.has(scene.image), `Unexpected image ${scene.image}`);
      assert.ok(scene.duration_s >= 0.5 && scene.duration_s <= 60);
      assert.ok(scene.caption.trim().length > 0 && scene.caption.length <= 200);
    }
  });

  it("2. parses required flags and rejects invalid or missing arguments", () => {
    const parsed = parseAssembleArgs([
      "--plan",
      "scripts/doc-video/plans/getting-started.json",
      "--capture-dir",
      "/tmp/cap",
      "--out",
      "/tmp/out",
      ...RELEASE_ARGS,
      "--force",
    ]);
    assert.equal(parsed.plan, "scripts/doc-video/plans/getting-started.json");
    assert.equal(parsed.captureDir, "/tmp/cap");
    assert.equal(parsed.out, "/tmp/out");
    assert.equal(parsed.force, true);

    assert.throws(
      () => parseAssembleArgs(["--plan", "a.json", "--out", "o", ...RELEASE_ARGS]),
      ArgumentError,
    );
    assert.throws(
      () => parseAssembleArgs(["--plan", "a.json", "--capture-dir", "c", "--out", "o", ...RELEASE_ARGS, "--unknown", "x"]),
      ArgumentError,
    );
  });

  it("3. copies capture images into temp work dir, invokes fake ffmpeg, and cleans up temp dir", async () => {
    const scratch = makeScratchDir();
    const captureDir = path.join(scratch, "capture");
    const outDir = path.join(scratch, "video-out");
    fs.mkdirSync(captureDir, { recursive: true });

    const plan = JSON.parse(fs.readFileSync(GETTING_STARTED_PLAN, "utf8"));
    plan.scenes.forEach((scene, idx) => {
      fs.writeFileSync(
        path.join(captureDir, scene.image),
        makeSyntheticPng(64, 48, [(idx * 30) % 255, 80, 160]),
      );
    });

    writeCaptureManifest(captureDir, plan.scenes.map((scene) => scene.image));

    const fakeScript = writeFakeFfmpegScript(scratch);
    let stagedPlanDirSeen = null;
    const spawnCalls = [];
    const fakeSpawn = (cmd, args, opts) => {
      spawnCalls.push({ cmd, args: [...args], opts: { ...opts } });
      const concatIdx = args.indexOf("-i");
      if (concatIdx !== -1 && args[concatIdx + 1]?.endsWith(".ffconcat")) {
        const concatText = fs.readFileSync(args[concatIdx + 1], "utf8");
        const firstLine = concatText.split(/\r?\n/).find((l) => l.startsWith("file '"));
        if (firstLine) {
          const stagedFile = firstLine.slice("file '".length, -1);
          stagedPlanDirSeen = path.dirname(stagedFile);
          assert.equal(fs.existsSync(stagedFile), true);
        }
      }
      return nodeSpawn(process.execPath, [fakeScript, ...args], opts);
    };

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const code = await assembleFromCapture(
      [
        "--plan",
        GETTING_STARTED_PLAN,
        "--capture-dir",
        captureDir,
        "--out",
        outDir,
        ...RELEASE_ARGS,
        "--ffmpeg",
        "/fake/bin/ffmpeg",
      ],
      {
        cwd: ROOT,
        stdout: stdout.stream,
        stderr: stderr.stream,
        spawn: fakeSpawn,
      },
    );

    assert.equal(code, 0, stderr.read());
    assert.equal(spawnCalls.length, 2);
    assert.equal(spawnCalls[1].cmd, "/fake/bin/ffmpeg");
    assert.equal(spawnCalls[1].opts.shell, false);
    assert.ok(stagedPlanDirSeen, "expected staged temp dir during ffmpeg execution");
    assert.equal(fs.existsSync(stagedPlanDirSeen), false, "temp work dir must be cleaned up");

    const srt = fs.readFileSync(path.join(outDir, "subtitles.srt"), "utf8");
    assert.match(srt, /Bước 1: Đăng nhập Control Center/);
    assert.match(srt, /Bước 7: Theo dõi chi tiết lượt chạy/);

    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));
    assert.equal(manifest.plan_id, "getting-started");
    assert.equal(manifest.release_version, FAKE_VERSION);
    assert.equal(manifest.release_sha, FAKE_SHA);
    assert.equal(manifest.release_verified, false);
    assert.equal(manifest.capture_manifest.sha256, sha256File(path.join(captureDir, "manifest.json")));
    assert.equal(manifest.inputs.length, plan.scenes.length);
    assert.equal(manifest.inputs[0].image, "home.png");
    assert.equal(manifest.inputs[0].sha256, sha256File(path.join(captureDir, "home.png")));
    assert.equal(manifest.outputs.video.sha256, sha256File(path.join(outDir, "video.mp4")));
    assert.equal(manifest.outputs.subtitles.sha256, sha256File(path.join(outDir, "subtitles.srt")));
  });

  it("4. rejects missing capture-dir, path traversal in plan, and non-empty --out without --force", async () => {
    const scratch = makeScratchDir();
    const captureDir = path.join(scratch, "capture");
    fs.mkdirSync(captureDir, { recursive: true });
    fs.writeFileSync(path.join(captureDir, "home.png"), makeSyntheticPng(32, 32, [10, 20, 30]));
    fs.writeFileSync(path.join(scratch, "escape.png"), makeSyntheticPng(32, 32, [200, 0, 0]));

    const traversalPlan = path.join(scratch, "bad-traversal.json");
    fs.writeFileSync(
      traversalPlan,
      JSON.stringify({ scenes: [{ image: "../escape.png", duration_s: 1, caption: "Bad" }] }),
      "utf8",
    );

    let spawned = false;
    const noSpawn = () => {
      spawned = true;
      throw new Error("should not spawn");
    };

    const codeTraversal = await assembleFromCapture(
      ["--plan", traversalPlan, "--capture-dir", captureDir, "--out", path.join(scratch, "out1"), ...RELEASE_ARGS],
      { cwd: ROOT, stderr: makeBufferStream().stream, spawn: noSpawn },
    );
    assert.equal(codeTraversal, 2);
    assert.equal(spawned, false);

    const codeMissingCapture = await assembleFromCapture(
      ["--plan", GETTING_STARTED_PLAN, "--capture-dir", path.join(scratch, "missing"), "--out", path.join(scratch, "out2"), ...RELEASE_ARGS],
      { cwd: ROOT, stderr: makeBufferStream().stream, spawn: noSpawn },
    );
    assert.equal(codeMissingCapture, 2);
    assert.equal(spawned, false);

    const okPlan = path.join(scratch, "ok.json");
    fs.writeFileSync(
      okPlan,
      JSON.stringify({ scenes: [{ image: "home.png", duration_s: 1, caption: "OK" }] }),
      "utf8",
    );
    const nonEmptyOut = path.join(scratch, "existing-out");
    fs.mkdirSync(nonEmptyOut, { recursive: true });
    fs.writeFileSync(path.join(nonEmptyOut, "keep.txt"), "stay", "utf8");

    const codeOverwrite = await assembleFromCapture(
      ["--plan", okPlan, "--capture-dir", captureDir, "--out", nonEmptyOut, ...RELEASE_ARGS],
      { cwd: ROOT, stderr: makeBufferStream().stream, spawn: noSpawn },
    );
    assert.equal(codeOverwrite, 1);
    assert.equal(spawned, false);
  });

  it("5. CLI entry point returns exit 2 on missing required flags", () => {
    const res = spawnSync(process.execPath, [ASSEMBLE_SCRIPT], {
      shell: false,
      encoding: "utf8",
    });
    assert.equal(res.status, 2);
    assert.match(res.stderr, /Argument error/i);
  });

  it("6. requires the release flags and refuses a capture of another or unknown release (P9-07C)", async () => {
    assert.throws(
      () => parseAssembleArgs(["--plan", "a.json", "--capture-dir", "c", "--out", "o"]),
      /--release-version X\.Y\.Z is required/,
    );

    const scratch = makeScratchDir();
    fs.writeFileSync(path.join(scratch, "home.png"), makeSyntheticPng(32, 32, [10, 20, 30]));
    const planPath = path.join(scratch, "plan.json");
    fs.writeFileSync(planPath, JSON.stringify({ scenes: [{ image: "home.png", duration_s: 1, caption: "OK" }] }), "utf8");

    const run = async () => {
      const stderr = makeBufferStream();
      const outDir = path.join(scratch, "video-out");
      const code = await assembleFromCapture(
        ["--plan", planPath, "--capture-dir", scratch, "--out", outDir, ...RELEASE_ARGS],
        { cwd: ROOT, stderr: stderr.stream, spawn: () => assert.fail("ffmpeg must not run") },
      );
      assert.equal(fs.existsSync(outDir), false);
      return { code, stderr: stderr.read() };
    };

    const missing = await run();
    assert.equal(missing.code, 2);
    assert.match(missing.stderr, /Capture manifest not found/);

    writeCaptureManifest(scratch, ["home.png"], (m) => ({ ...m, release_sha: "b".repeat(40) }));
    const different = await run();
    assert.equal(different.code, 2);
    assert.match(different.stderr, /Release binding error: Capture manifest was captured for/);
  });

  it("7. accepts the manifest run-capture.mjs really writes, and refuses it for another version (P9-07C)", async () => {
    const scratch = makeScratchDir();
    const captureDir = path.join(scratch, "capture");
    const capturePlan = path.join(scratch, "capture-plan.json");
    fs.writeFileSync(
      capturePlan,
      JSON.stringify({
        plan_id: "fake-capture-plan",
        release_version: "0.1.0",
        dataset: "seed_demo_v1",
        viewport: { width: 1280, height: 800 },
        steps: [{ id: "home", route: "/", action: "visit", capture: "screenshot", masks: [] }],
      }),
      "utf8",
    );
    const page = {
      url: () => "http://localhost:3910/",
      goto: async () => ({ status: () => 200 }),
      waitForLoadState: async () => {},
      screenshot: async ({ path: out }) => fs.writeFileSync(out, makeSyntheticPng(32, 32, [1, 2, 3])),
    };
    const context = { addCookies: async () => {}, newPage: async () => page };
    const browser = { newContext: async () => context, close: async () => {} };
    const captureCode = await runCapture(
      ["--plan", capturePlan, "--base-url", "http://localhost:3910", "--out", captureDir, ...RELEASE_ARGS],
      {
        repoRoot: ROOT,
        stdout: makeBufferStream().stream,
        stderr: makeBufferStream().stream,
        loadPlaywright: async () => ({ chromium: { launch: async () => browser } }),
      },
    );
    assert.equal(captureCode, 0);

    const videoPlan = path.join(scratch, "video-plan.json");
    fs.writeFileSync(videoPlan, JSON.stringify({ scenes: [{ image: "home.png", duration_s: 1, caption: "OK" }] }), "utf8");
    const fakeScript = writeFakeFfmpegScript(scratch);
    const run = async (out, release) => {
      const stderr = makeBufferStream();
      const code = await assembleFromCapture(
        ["--plan", videoPlan, "--capture-dir", captureDir, "--out", path.join(scratch, out), ...release],
        {
          cwd: ROOT,
          stdout: makeBufferStream().stream,
          stderr: stderr.stream,
          spawn: (_cmd, args, opts) => nodeSpawn(process.execPath, [fakeScript, ...args], opts),
        },
      );
      return { code, stderr: stderr.read() };
    };

    const ok = await run("ok", RELEASE_ARGS);
    assert.equal(ok.code, 0, ok.stderr);

    // The plan's own release_version must not be accepted as the captured release.
    const planVersion = await run("bad", ["--release-version", "0.1.0", "--release-sha", FAKE_SHA]);
    assert.equal(planVersion.code, 2);
    assert.match(planVersion.stderr, /captured for 9\.9\.1@a+, requested 0\.1\.0/);
  });
});
