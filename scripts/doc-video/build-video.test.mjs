import assert from "node:assert/strict";
import { spawn as nodeSpawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  MAX_SCENES,
  buildSrt,
  buildVideo,
  escapeSrtCaption,
  formatSrtTimestamp,
  runProcessWithLimits,
  sha256File,
} from "./build-video.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const BUILD_VIDEO_PATH = path.join(__dirname, "build-video.mjs");
const SAMPLE_PLAN_PATH = path.join(__dirname, "sample-plan.json");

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

function makeScratchDir(prefix = "p904a-") {
  const base = path.join(ROOT, ".tmp-test-p904a");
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
  const base = path.join(ROOT, ".tmp-test-p904a");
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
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

function prepareSamplePlanWithPngs(targetDir) {
  const samplePlan = JSON.parse(fs.readFileSync(SAMPLE_PLAN_PATH, "utf8"));
  const colors = [
    [30, 64, 175],
    [15, 118, 110],
    [180, 83, 9],
  ];
  samplePlan.scenes.forEach((scene, idx) => {
    const imgPath = path.join(targetDir, scene.image);
    fs.mkdirSync(path.dirname(imgPath), { recursive: true });
    fs.writeFileSync(imgPath, makeSyntheticPng(128, 80, colors[idx % colors.length]));
  });
  writeCaptureManifest(targetDir, samplePlan.scenes.map((scene) => scene.image));
  const planPath = path.join(targetDir, "sample-plan.json");
  fs.writeFileSync(planPath, `${JSON.stringify(samplePlan, null, 2)}\n`, "utf8");
  return { planPath, samplePlan };
}

function hasRealFfmpegAndFfprobe() {
  const ff = spawnSync("ffmpeg", ["-version"], { shell: false, stdio: "ignore" });
  const fp = spawnSync("ffprobe", ["-version"], { shell: false, stdio: "ignore" });
  return ff.status === 0 && fp.status === 0;
}

function writeFakeFfmpegScript(dir, mode = "ok") {
  const scriptPath = path.join(dir, "fake-ffmpeg.mjs");
  const code = `
import fs from "node:fs";
const args = process.argv.slice(2);
const mode = ${JSON.stringify(mode)};
if (args.includes("-version")) {
  process.stdout.write("ffmpeg version 8.1.1-fake-test\\n");
  process.exit(0);
}
if (mode === "sleep") {
  setTimeout(() => process.exit(0), 10000);
} else if (mode === "noisy-fail") {
  process.stderr.write("X".repeat(64 * 1024));
  process.exit(1);
} else {
  const outPath = args[args.length - 1];
  fs.writeFileSync(outPath, Buffer.from("FAKE_MP4_BYTES:" + args.join("|")));
  process.exit(0);
}
`;
  fs.writeFileSync(scriptPath, code, "utf8");
  return scriptPath;
}

describe("doc-video build-video (P9-04A)", () => {
  it("1. formats SRT timestamps, calculates cumulative timings, and escapes SRT markup/arrows/blank lines", () => {
    assert.equal(formatSrtTimestamp(0), "00:00:00,000");
    assert.equal(formatSrtTimestamp(1500), "00:00:01,500");
    assert.equal(formatSrtTimestamp(3_661_042), "01:01:01,042");

    assert.equal(
      escapeSrtCaption("<b>Alert</b> --> next\r\n\r\nLine 2 & more"),
      "&lt;b&gt;Alert&lt;/b&gt; --&gt; next\nLine 2 &amp; more",
    );

    const srt = buildSrt([
      { duration_s: 1.5, caption: "First <i>scene</i>" },
      { duration_s: 2.25, caption: "Second --> scene\n\nAfter blank" },
      { duration_s: 1.0, caption: "Third & final" },
    ]);

    const expected = [
      "1",
      "00:00:00,000 --> 00:00:01,500",
      "First &lt;i&gt;scene&lt;/i&gt;",
      "",
      "2",
      "00:00:01,500 --> 00:00:03,750",
      "Second --&gt; scene",
      "After blank",
      "",
      "3",
      "00:00:03,750 --> 00:00:04,750",
      "Third &amp; final",
      "",
    ].join("\n");

    assert.equal(srt, expected);
  });

  it("2. passes exact argv array to fake ffmpeg with shell: false and writes manifest with sha256 hashes", async () => {
    const scratch = makeScratchDir();
    const planDir = path.join(scratch, "plan");
    fs.mkdirSync(planDir, { recursive: true });
    const { planPath, samplePlan } = prepareSamplePlanWithPngs(planDir);
    const outDir = path.join(scratch, "out");
    const fakeScript = writeFakeFfmpegScript(scratch, "ok");

    const spawnCalls = [];
    const fakeSpawn = (cmd, args, opts) => {
      spawnCalls.push({ cmd, args: [...args], opts: { ...opts } });
      return nodeSpawn(process.execPath, [fakeScript, ...args], opts);
    };

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const code = await buildVideo(
      ["--plan", planPath, "--out", outDir, ...RELEASE_ARGS, "--ffmpeg", "/custom/bin/ffmpeg"],
      { cwd: ROOT, stdout: stdout.stream, stderr: stderr.stream, spawn: fakeSpawn },
    );

    assert.equal(code, 0, stderr.read());
    assert.equal(spawnCalls.length, 2);

    assert.equal(spawnCalls[0].cmd, "/custom/bin/ffmpeg");
    assert.deepEqual(spawnCalls[0].args, ["-version"]);
    assert.equal(spawnCalls[0].opts.shell, false);

    const buildCall = spawnCalls[1];
    assert.equal(buildCall.cmd, "/custom/bin/ffmpeg");
    assert.equal(buildCall.opts.shell, false);
    assert.equal(buildCall.args[0], "-n");
    assert.ok(buildCall.args.includes("-f"));
    assert.ok(buildCall.args.includes("concat"));
    assert.ok(buildCall.args.includes(path.join(outDir, "subtitles.srt")));
    assert.equal(buildCall.args[buildCall.args.indexOf("-c:s") + 1], "mov_text");
    assert.equal(buildCall.args[buildCall.args.length - 1], path.join(outDir, "video.mp4"));

    const srt = fs.readFileSync(path.join(outDir, "subtitles.srt"), "utf8");
    assert.match(srt, /^1\n00:00:00,000 --> 00:00:01,500\n/);
    assert.match(srt, /Step 3: Inspect release calendar &amp; approval status\./);

    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));
    assert.equal(manifest.plan_id, samplePlan.plan_id);
    assert.equal(manifest.ffmpeg.executable, "/custom/bin/ffmpeg");
    assert.equal(manifest.ffmpeg.version, "8.1.1-fake-test");
    assert.equal(manifest.plan.sha256, sha256File(planPath));
    assert.equal(manifest.inputs.length, 3);
    assert.equal(manifest.inputs[0].sha256, sha256File(path.join(planDir, "scene-01.png")));
    assert.equal(manifest.outputs.subtitles.sha256, sha256File(path.join(outDir, "subtitles.srt")));
    assert.equal(manifest.outputs.video.sha256, sha256File(path.join(outDir, "video.mp4")));
    assert.equal(manifest.total_duration_s, 5);
    assert.equal(manifest.release_version, FAKE_VERSION);
    assert.equal(manifest.release_sha, FAKE_SHA);
    assert.equal(manifest.release_source, "operator_supplied");
    assert.equal(manifest.release_verified, false);
    assert.deepEqual(manifest.capture_manifest, {
      file: "manifest.json",
      sha256: sha256File(path.join(planDir, "manifest.json")),
    });

    const src = fs.readFileSync(BUILD_VIDEO_PATH, "utf8");
    assert.match(src, /shell:\s*false/);
    assert.equal(/shell:\s*true/.test(src), false);
    assert.equal(/\bexecSync\b|(?<!\.)\bexec\(/.test(src), false);
  });

  it("3. rejects path traversal, invalid durations, bad captions, and >200 scenes with exit 2", async () => {
    const scratch = makeScratchDir();
    const planDir = path.join(scratch, "plan");
    fs.mkdirSync(planDir, { recursive: true });
    fs.writeFileSync(path.join(planDir, "ok.png"), makeSyntheticPng(32, 32, [0, 0, 0]));
    fs.writeFileSync(path.join(scratch, "outside.png"), makeSyntheticPng(32, 32, [255, 0, 0]));

    const runWithPlan = async (planObj, tag) => {
      const planPath = path.join(planDir, `${tag}.json`);
      fs.writeFileSync(planPath, JSON.stringify(planObj), "utf8");
      const outDir = path.join(scratch, `out-${tag}`);
      let spawned = false;
      const stderr = makeBufferStream();
      const code = await buildVideo(
        ["--plan", planPath, "--out", outDir, ...RELEASE_ARGS],
        {
          cwd: ROOT,
          stderr: stderr.stream,
          spawn: () => {
            spawned = true;
            throw new Error("should not spawn");
          },
        },
      );
      assert.match(stderr.read(), /^Plan error: /, `${tag} must be refused by plan validation`);
      assert.equal(spawned, false, `${tag} must not invoke ffmpeg`);
      assert.equal(fs.existsSync(outDir), false, `${tag} must not create outDir`);
      return { code, stderr: stderr.read() };
    };

    const traversalDotDot = await runWithPlan(
      { scenes: [{ image: "../outside.png", duration_s: 1, caption: "Escape" }] },
      "dotdot",
    );
    assert.equal(traversalDotDot.code, 2);

    const traversalAbs = await runWithPlan(
      { scenes: [{ image: path.join(scratch, "outside.png"), duration_s: 1, caption: "Abs" }] },
      "abs",
    );
    assert.equal(traversalAbs.code, 2);

    const traversalPosixAbs = await runWithPlan(
      { scenes: [{ image: "/etc/passwd", duration_s: 1, caption: "PosixAbs" }] },
      "posix-abs",
    );
    assert.equal(traversalPosixAbs.code, 2);

    const traversalWinDrive = await runWithPlan(
      { scenes: [{ image: "C:\\Windows\\win.ini", duration_s: 1, caption: "WinAbs" }] },
      "win-drive",
    );
    assert.equal(traversalWinDrive.code, 2);

    const tooShort = await runWithPlan(
      { scenes: [{ image: "ok.png", duration_s: 0.4, caption: "Short" }] },
      "short",
    );
    assert.equal(tooShort.code, 2);

    const tooLong = await runWithPlan(
      { scenes: [{ image: "ok.png", duration_s: 60.1, caption: "Long" }] },
      "long",
    );
    assert.equal(tooLong.code, 2);

    const emptyCaption = await runWithPlan(
      { scenes: [{ image: "ok.png", duration_s: 1, caption: "   " }] },
      "empty-cap",
    );
    assert.equal(emptyCaption.code, 2);

    const longCaption = await runWithPlan(
      { scenes: [{ image: "ok.png", duration_s: 1, caption: "a".repeat(201) }] },
      "long-cap",
    );
    assert.equal(longCaption.code, 2);

    const tooManyScenes = await runWithPlan(
      {
        scenes: Array.from({ length: MAX_SCENES + 1 }, () => ({
          image: "ok.png",
          duration_s: 1,
          caption: "Scene",
        })),
      },
      "too-many",
    );
    assert.equal(tooManyScenes.code, 2);
  });

  it("4. kills ffmpeg on timeout and caps captured stderr size", async () => {
    const scratch = makeScratchDir();
    const planDir = path.join(scratch, "plan");
    fs.mkdirSync(planDir, { recursive: true });
    const { planPath } = prepareSamplePlanWithPngs(planDir);
    const outDir = path.join(scratch, "out-timeout");
    const sleepScript = writeFakeFfmpegScript(scratch, "sleep");

    let lastChild = null;
    const fakeSleepSpawn = (_cmd, args, opts) => {
      const child = nodeSpawn(process.execPath, [sleepScript, ...args], opts);
      lastChild = child;
      return child;
    };

    const stderr = makeBufferStream();
    const code = await buildVideo(["--plan", planPath, "--out", outDir, ...RELEASE_ARGS], {
      cwd: ROOT,
      stderr: stderr.stream,
      spawn: fakeSleepSpawn,
      timeoutMs: 120,
    });
    assert.equal(code, 1);
    assert.match(stderr.read(), /timed out/i);
    assert.ok(lastChild?.killed || lastChild?.signalCode !== null || lastChild?.exitCode !== null);
    assert.equal(fs.existsSync(path.join(outDir, "manifest.json")), false);

    // Stderr cap check using runProcessWithLimits directly
    const noisyScript = writeFakeFfmpegScript(scratch, "noisy-fail");
    await assert.rejects(
      () =>
        runProcessWithLimits({
          command: process.execPath,
          args: [noisyScript],
          cwd: ROOT,
          timeoutMs: 5000,
          maxStderrBytes: 512,
        }),
      (err) => {
        assert.match(err.message, /exited with code 1/);
        // Message includes at most the capped stderr tail (far less than 64 KiB)
        assert.ok(err.message.length < 2048);
        return true;
      },
    );
  });

  it("5. refuses to overwrite non-empty --out unless --force is passed", async () => {
    const scratch = makeScratchDir();
    const planDir = path.join(scratch, "plan");
    fs.mkdirSync(planDir, { recursive: true });
    const { planPath } = prepareSamplePlanWithPngs(planDir);
    const outDir = path.join(scratch, "out");
    const fakeScript = writeFakeFfmpegScript(scratch, "ok");

    const fakeSpawn = (_cmd, args, opts) => nodeSpawn(process.execPath, [fakeScript, ...args], opts);

    const code1 = await buildVideo(["--plan", planPath, "--out", outDir, ...RELEASE_ARGS], {
      cwd: ROOT,
      stdout: makeBufferStream().stream,
      stderr: makeBufferStream().stream,
      spawn: fakeSpawn,
    });
    assert.equal(code1, 0);

    const sentinelPath = path.join(outDir, "keep.txt");
    fs.writeFileSync(sentinelPath, "do-not-touch", "utf8");
    const firstSrt = fs.readFileSync(path.join(outDir, "subtitles.srt"), "utf8");

    const stderr2 = makeBufferStream();
    const code2 = await buildVideo(["--plan", planPath, "--out", outDir, ...RELEASE_ARGS], {
      cwd: ROOT,
      stdout: makeBufferStream().stream,
      stderr: stderr2.stream,
      spawn: fakeSpawn,
    });
    assert.equal(code2, 1);
    assert.match(stderr2.read(), /already exists/i);
    assert.equal(fs.readFileSync(sentinelPath, "utf8"), "do-not-touch");
    assert.equal(fs.readFileSync(path.join(outDir, "subtitles.srt"), "utf8"), firstSrt);

    const code3 = await buildVideo(["--plan", planPath, "--out", outDir, ...RELEASE_ARGS, "--force"], {
      cwd: ROOT,
      stdout: makeBufferStream().stream,
      stderr: makeBufferStream().stream,
      spawn: fakeSpawn,
    });
    assert.equal(code3, 0);
  });

  it("6. round-trip with real ffmpeg + ffprobe produces 1 video stream and 1 mov_text subtitle stream", {
    skip: !hasRealFfmpegAndFfprobe() ? "ffmpeg/ffprobe not installed on PATH" : false,
  }, async () => {
    const scratch = makeScratchDir();
    const planDir = path.join(scratch, "plan");
    fs.mkdirSync(planDir, { recursive: true });
    const { planPath } = prepareSamplePlanWithPngs(planDir);
    const outDir = path.join(scratch, "out-real");

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const code = await buildVideo(["--plan", planPath, "--out", outDir, ...RELEASE_ARGS], {
      cwd: ROOT,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    assert.equal(code, 0, stderr.read());

    const videoPath = path.join(outDir, "video.mp4");
    const srtPath = path.join(outDir, "subtitles.srt");
    const manifestPath = path.join(outDir, "manifest.json");
    assert.equal(fs.existsSync(videoPath), true);
    assert.equal(fs.existsSync(srtPath), true);
    assert.equal(fs.existsSync(manifestPath), true);

    const probe = spawnSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "stream=index,codec_type,codec_name",
        "-show_entries",
        "format=duration",
        "-of",
        "json",
        videoPath,
      ],
      { shell: false, encoding: "utf8" },
    );
    assert.equal(probe.status, 0, probe.stderr);
    const probed = JSON.parse(probe.stdout);
    const videoStreams = probed.streams.filter((s) => s.codec_type === "video");
    const subtitleStreams = probed.streams.filter((s) => s.codec_type === "subtitle");
    assert.equal(videoStreams.length, 1);
    assert.equal(subtitleStreams.length, 1);
    assert.equal(subtitleStreams[0].codec_name, "mov_text");

    const duration = Number(probed.format.duration);
    assert.ok(duration >= 4.5 && duration <= 5.5, `Expected ~5s duration, got ${duration}`);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const actualVideoSha = `sha256:${crypto.createHash("sha256").update(fs.readFileSync(videoPath)).digest("hex")}`;
    assert.equal(manifest.outputs.video.sha256, actualVideoSha);
  });

  it("7. CLI entry point returns exit 2 on invalid plan or missing required flags", () => {
    const scratch = makeScratchDir();
    const badPlanPath = path.join(scratch, "bad.json");
    fs.writeFileSync(badPlanPath, JSON.stringify({ scenes: [] }), "utf8");

    const resBadPlan = spawnSync(
      process.execPath,
      [BUILD_VIDEO_PATH, "--plan", badPlanPath, "--out", path.join(scratch, "out"), ...RELEASE_ARGS],
      { shell: false, encoding: "utf8" },
    );
    assert.equal(resBadPlan.status, 2);
    assert.match(resBadPlan.stderr, /Plan error/i);

    const resMissingArgs = spawnSync(process.execPath, [BUILD_VIDEO_PATH], {
      shell: false,
      encoding: "utf8",
    });
    assert.equal(resMissingArgs.status, 2);
    assert.match(resMissingArgs.stderr, /Argument error/i);
  });

  it("8. refuses images whose release is missing, mixed, different or not proven by the capture manifest (P9-07C)", async () => {
    const other = { release_version: "9.9.2", release_sha: "b".repeat(40) };
    const patchFile = (idx, patch) => (m) => ({
      ...m,
      files: m.files.map((f, i) => (i === idx ? { ...f, ...patch } : f)),
    });
    const cases = [
      ["no manifest", null, /Capture manifest not found/],
      ["version missing", (m) => ({ ...m, release_version: undefined }), /Capture manifest has no release_version/],
      ["sha missing", (m) => ({ ...m, release_sha: undefined }), /Capture manifest has no release_version/],
      ["different version", (m) => ({ ...m, release_version: "9.9.2" }), /captured for 9\.9\.2@a+, requested 9\.9\.1/],
      ["different sha", (m) => ({ ...m, release_sha: other.release_sha }), /captured for 9\.9\.1@b+, requested/],
      ["all different", (m) => ({ ...m, ...other, files: m.files.map((f) => ({ ...f, ...other })) }), /Capture manifest was captured for 9\.9\.2/],
      ["one image without release", patchFile(1, { release_sha: undefined }), /Image 'scene-02\.png' has no release_version/],
      ["one image of another version", patchFile(1, { release_version: "9.9.2" }), /Image 'scene-02\.png' was captured for 9\.9\.2/],
      ["one image of another sha", patchFile(2, { release_sha: other.release_sha }), /Image 'scene-03\.png' was captured for/],
      ["unused image of another release", (m) => ({ ...m, files: [...m.files, { file: "unused.png", sha256: "x", ...other }] }), /Image 'unused\.png' was captured for/],
      ["image not listed", (m) => ({ ...m, files: m.files.slice(0, 2) }), /'scene-03\.png' is not listed/],
      ["image swapped after capture", patchFile(0, { sha256: `sha256:${"0".repeat(64)}` }), /'scene-01\.png' does not match its sha256/],
      ["duplicate entry", (m) => ({ ...m, files: [...m.files, m.files[0]] }), /more than once/],
      ["claims to be verified", (m) => ({ ...m, release_verified: true }), /release_verified false/],
      ["unknown source", (m) => ({ ...m, release_source: "app" }), /release_source 'operator_supplied'/],
      ["no files array", (m) => ({ ...m, files: undefined }), /'files' array/],
    ];
    for (const [name, override, pattern] of cases) {
      const scratch = makeScratchDir();
      const { planPath, samplePlan } = prepareSamplePlanWithPngs(scratch);
      if (override === null) {
        fs.rmSync(path.join(scratch, "manifest.json"));
      } else {
        writeCaptureManifest(scratch, samplePlan.scenes.map((scene) => scene.image), override);
      }
      const outDir = path.join(scratch, "out");
      const stderr = makeBufferStream();
      const code = await buildVideo(["--plan", planPath, "--out", outDir, ...RELEASE_ARGS], {
        cwd: ROOT,
        stderr: stderr.stream,
        spawn: () => assert.fail(`${name}: ffmpeg must not run`),
      });
      assert.equal(code, 2, name);
      assert.match(stderr.read(), /^Release binding error: /, name);
      assert.match(stderr.read(), pattern, name);
      assert.equal(fs.existsSync(outDir), false, name);
    }
  });

  it("9. requires --release-version and --release-sha", async () => {
    for (const [extra, pattern] of [
      [[], /--release-version X\.Y\.Z is required/],
      [["--release-version", FAKE_VERSION], /--release-sha <40hex> is required/],
      [["--release-version", FAKE_VERSION, "--release-sha", "abc"], /Invalid --release-sha/],
    ]) {
      const stderr = makeBufferStream();
      assert.equal(await buildVideo(["--plan", "p.json", "--out", "o", ...extra], { stderr: stderr.stream }), 2);
      assert.match(stderr.read(), pattern);
    }
  });
});
