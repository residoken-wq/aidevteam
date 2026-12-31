#!/usr/bin/env node
/**
 * Local FFmpeg documentation video builder (P9-04A).
 *
 * Builds `subtitles.srt`, soft-subbed `video.mp4` (`mov_text`), and `manifest.json`
 * from a validated JSON scene plan. No TTS, no network calls, no shell execution.
 *
 * Usage:
 *   node scripts/doc-video/build-video.mjs \
 *     --plan <plan.json> \
 *     --out <dir> \
 *     --release-version <X.Y.Z> \
 *     --release-sha <40hex> \
 *     [--ffmpeg <path>] \
 *     [--force]
 *
 * The plan directory must hold the capture `manifest.json` written by run-capture.mjs. Images whose version/SHA are
 * missing, mixed or different from the requested release are refused (P9-07C).
 */
import { spawn as nodeSpawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateReleaseInput, verifyCaptureRelease } from "../lib/capture-release.mjs";

const __filename = fileURLToPath(import.meta.url);

export const MAX_PLAN_BYTES = 512 * 1024;
export const MAX_SCENES = 200;
export const MIN_DURATION_S = 0.5;
export const MAX_DURATION_S = 60;
export const MAX_CAPTION_LENGTH = 200;
export const DEFAULT_FFMPEG_BIN = "ffmpeg";
export const DEFAULT_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_STDERR_BYTES = 256 * 1024;
export const DEFAULT_MAX_STDOUT_BYTES = 64 * 1024;

const ALLOWED_PLAN_KEYS = new Set(["plan_id", "scenes"]);
const ALLOWED_SCENE_KEYS = new Set(["image", "duration_s", "caption"]);
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;

export class ArgumentError extends Error {}
export class PlanValidationError extends Error {}
export class OverwriteError extends Error {}
export class FfmpegTimeoutError extends Error {}
export class FfmpegExecutionError extends Error {}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasNullByte(value) {
  return typeof value === "string" && value.includes("\u0000");
}

export function parseArgs(argv) {
  const args = {
    plan: null,
    out: null,
    ffmpeg: DEFAULT_FFMPEG_BIN,
    releaseVersion: null,
    releaseSha: null,
    force: false,
  };
  let seenFfmpeg = false;

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--force") {
      args.force = true;
      continue;
    }
    if (
      flag === "--plan" ||
      flag === "--out" ||
      flag === "--release-version" ||
      flag === "--release-sha" ||
      flag === "--ffmpeg"
    ) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new ArgumentError(`Missing value for ${flag}`);
      }
      i += 1;
      if (flag === "--plan") {
        if (args.plan !== null) throw new ArgumentError("Duplicate --plan flag");
        args.plan = value;
      } else if (flag === "--out") {
        if (args.out !== null) throw new ArgumentError("Duplicate --out flag");
        args.out = value;
      } else if (flag === "--release-version") {
        if (args.releaseVersion !== null) throw new ArgumentError("Duplicate --release-version flag");
        args.releaseVersion = value;
      } else if (flag === "--release-sha") {
        if (args.releaseSha !== null) throw new ArgumentError("Duplicate --release-sha flag");
        args.releaseSha = value;
      } else if (flag === "--ffmpeg") {
        if (seenFfmpeg) throw new ArgumentError("Duplicate --ffmpeg flag");
        if (value.trim().length === 0 || hasNullByte(value) || /[\r\n]/.test(value)) {
          throw new ArgumentError("Invalid --ffmpeg path");
        }
        seenFfmpeg = true;
        args.ffmpeg = value;
      }
    } else {
      throw new ArgumentError(`Unknown or unexpected argument: ${flag}`);
    }
  }

  if (!args.plan) throw new ArgumentError("--plan <file.json> is required");
  if (!args.out) throw new ArgumentError("--out <dir> is required");
  try {
    validateReleaseInput(args.releaseVersion, args.releaseSha);
  } catch (err) {
    throw new ArgumentError(err.message, { cause: err });
  }

  return args;
}

export function resolveSafeSceneImagePath(imageRel, planDir) {
  if (typeof imageRel !== "string" || imageRel.trim().length === 0) {
    throw new PlanValidationError("Scene image path must be a non-empty string");
  }
  if (hasNullByte(imageRel)) {
    throw new PlanValidationError("Scene image path must not contain null bytes");
  }
  if (
    path.isAbsolute(imageRel) ||
    path.win32.isAbsolute(imageRel) ||
    imageRel.startsWith("/") ||
    imageRel.startsWith("\\") ||
    WINDOWS_DRIVE_RE.test(imageRel)
  ) {
    throw new PlanValidationError(`Scene image path must be relative to plan directory: ${imageRel}`);
  }

  const segments = imageRel.split(/[/\\]/);
  for (const seg of segments) {
    if (seg === "..") {
      throw new PlanValidationError(`Scene image path must not contain '..': ${imageRel}`);
    }
  }

  const resolvedPlanDir = path.resolve(planDir);
  const resolvedImage = path.resolve(resolvedPlanDir, imageRel);
  const rel = path.relative(resolvedPlanDir, resolvedImage);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new PlanValidationError(`Scene image path escapes plan directory: ${imageRel}`);
  }

  if (!fs.existsSync(resolvedImage)) {
    throw new PlanValidationError(`Scene image file not found: ${imageRel}`);
  }
  const stat = fs.statSync(resolvedImage);
  if (!stat.isFile()) {
    throw new PlanValidationError(`Scene image path is not a regular file: ${imageRel}`);
  }

  const realPlanDir = fs.realpathSync(resolvedPlanDir);
  const realImage = fs.realpathSync(resolvedImage);
  const realRel = path.relative(realPlanDir, realImage);
  if (realRel === "" || realRel.startsWith("..") || path.isAbsolute(realRel)) {
    throw new PlanValidationError(`Scene image symlink escapes plan directory: ${imageRel}`);
  }

  return resolvedImage;
}

export function loadAndValidatePlan(planArg, cwd = process.cwd()) {
  if (typeof planArg !== "string" || planArg.trim().length === 0 || hasNullByte(planArg)) {
    throw new PlanValidationError("--plan <file.json> must be a valid path");
  }
  const resolvedPlanPath = path.resolve(cwd, planArg);
  if (!fs.existsSync(resolvedPlanPath)) {
    throw new PlanValidationError(`Plan file not found: ${planArg}`);
  }
  const stat = fs.statSync(resolvedPlanPath);
  if (!stat.isFile()) {
    throw new PlanValidationError(`Plan path is not a file: ${planArg}`);
  }
  if (stat.size > MAX_PLAN_BYTES) {
    throw new PlanValidationError(`Plan file exceeds max size (${MAX_PLAN_BYTES} bytes)`);
  }

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(resolvedPlanPath, "utf8"));
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid JSON";
    throw new PlanValidationError(`Failed to parse plan JSON: ${msg}`);
  }

  if (!isPlainObject(raw)) {
    throw new PlanValidationError("Plan root must be a JSON object");
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_PLAN_KEYS.has(key)) {
      throw new PlanValidationError(`Unknown plan property: ${key}`);
    }
  }

  let planId = null;
  if (raw.plan_id !== undefined) {
    if (
      typeof raw.plan_id !== "string" ||
      hasNullByte(raw.plan_id) ||
      raw.plan_id.trim().length === 0 ||
      raw.plan_id.length > 128
    ) {
      throw new PlanValidationError("plan_id must be a non-empty string (<= 128 chars)");
    }
    planId = raw.plan_id.trim();
  }

  if (!Array.isArray(raw.scenes)) {
    throw new PlanValidationError("Plan must contain a 'scenes' array");
  }
  if (raw.scenes.length === 0) {
    throw new PlanValidationError("Plan must contain at least 1 scene");
  }
  if (raw.scenes.length > MAX_SCENES) {
    throw new PlanValidationError(`Plan exceeds maximum of ${MAX_SCENES} scenes (got ${raw.scenes.length})`);
  }

  const planDir = path.dirname(resolvedPlanPath);
  const validatedScenes = raw.scenes.map((scene, idx) => {
    if (!isPlainObject(scene)) {
      throw new PlanValidationError(`Scene ${idx} must be an object`);
    }
    for (const key of Object.keys(scene)) {
      if (!ALLOWED_SCENE_KEYS.has(key)) {
        throw new PlanValidationError(`Scene ${idx} contains unknown property: ${key}`);
      }
    }

    const resolvedImage = resolveSafeSceneImagePath(scene.image, planDir);

    if (
      typeof scene.duration_s !== "number" ||
      !Number.isFinite(scene.duration_s) ||
      scene.duration_s < MIN_DURATION_S ||
      scene.duration_s > MAX_DURATION_S
    ) {
      throw new PlanValidationError(
        `Scene ${idx} duration_s must be between ${MIN_DURATION_S} and ${MAX_DURATION_S} (got ${String(scene.duration_s)})`,
      );
    }

    if (typeof scene.caption !== "string" || hasNullByte(scene.caption)) {
      throw new PlanValidationError(`Scene ${idx} caption must be a string without null bytes`);
    }
    if (scene.caption.trim().length === 0) {
      throw new PlanValidationError(`Scene ${idx} caption must not be empty`);
    }
    if (scene.caption.length > MAX_CAPTION_LENGTH) {
      throw new PlanValidationError(
        `Scene ${idx} caption exceeds ${MAX_CAPTION_LENGTH} characters (got ${scene.caption.length})`,
      );
    }

    return {
      scene_index: idx,
      image: scene.image,
      resolved_image: resolvedImage,
      duration_s: scene.duration_s,
      duration_ms: Math.round(scene.duration_s * 1000),
      caption: scene.caption,
    };
  });

  return {
    plan_id: planId,
    plan_path: resolvedPlanPath,
    plan_dir: planDir,
    scenes: validatedScenes,
  };
}

export function validateOutTarget(outArg, { force = false, cwd = process.cwd() } = {}) {
  if (typeof outArg !== "string" || outArg.trim().length === 0 || hasNullByte(outArg)) {
    throw new ArgumentError("--out <dir> is required");
  }
  const resolvedOut = path.resolve(cwd, outArg);
  if (fs.existsSync(resolvedOut)) {
    const stat = fs.statSync(resolvedOut);
    if (!stat.isDirectory()) {
      throw new OverwriteError(`--out exists and is not a directory: ${outArg}`);
    }
    if (!force) {
      const entries = fs.readdirSync(resolvedOut);
      if (entries.length > 0) {
        throw new OverwriteError(`--out directory already exists and is not empty (use --force to overwrite): ${outArg}`);
      }
    }
  }
  return resolvedOut;
}

export function formatSrtTimestamp(totalMs) {
  if (!Number.isInteger(totalMs) || totalMs < 0) {
    throw new Error(`Invalid SRT timestamp ms: ${totalMs}`);
  }
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const seconds = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return (
    `${String(hours).padStart(2, "0")}:` +
    `${String(minutes).padStart(2, "0")}:` +
    `${String(seconds).padStart(2, "0")},` +
    `${String(ms).padStart(3, "0")}`
  );
}

/**
 * Escape caption text for SubRip (.srt):
 * - Normalizes CRLF/CR to LF and strips ASCII control chars (except LF)
 * - Collapses blank lines so a cue block cannot be terminated early
 * - Escapes &, <, > so HTML/SRT tags and `-->` timing arrows cannot be injected
 */
export function escapeSrtCaption(caption) {
  const normalized = String(caption).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  let cleaned = "";
  for (const ch of normalized) {
    const code = ch.charCodeAt(0);
    if (ch === "\t") {
      cleaned += " ";
    } else if ((code < 0x20 && ch !== "\n") || code === 0x7f) {
      continue;
    } else {
      cleaned += ch;
    }
  }

  const lines = cleaned
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  return lines
    .join("\n")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function buildSrt(scenes) {
  let cursorMs = 0;
  const blocks = [];

  for (let i = 0; i < scenes.length; i++) {
    const scene = scenes[i];
    const durationMs = scene.duration_ms ?? Math.round(scene.duration_s * 1000);
    const startMs = cursorMs;
    const endMs = startMs + durationMs;
    cursorMs = endMs;

    const escaped = escapeSrtCaption(scene.caption);
    if (escaped.length === 0) {
      throw new PlanValidationError(`Scene ${i} caption is empty after sanitization`);
    }

    blocks.push(
      `${i + 1}\n${formatSrtTimestamp(startMs)} --> ${formatSrtTimestamp(endMs)}\n${escaped}\n`,
    );
  }

  return `${blocks.join("\n")}`;
}

export function buildFfconcatContent(scenes) {
  const lines = ["ffconcat version 1.0"];
  const escapeFfconcatPath = (p) => p.replace(/\\/g, "/").replace(/'/g, "'\\''");

  for (const scene of scenes) {
    const safePath = escapeFfconcatPath(scene.resolved_image);
    lines.push(`file '${safePath}'`);
    lines.push(`duration ${scene.duration_s.toFixed(3)}`);
  }
  // FFmpeg's concat demuxer requires repeating the final file entry so its duration takes effect.
  const lastScene = scenes[scenes.length - 1];
  lines.push(`file '${escapeFfconcatPath(lastScene.resolved_image)}'`);
  lines.push("");
  return lines.join("\n");
}

export function buildFfmpegArgs({ concatFilePath, srtPath, videoPath, totalDurationS, force = false }) {
  return [
    force ? "-y" : "-n",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    concatFilePath,
    "-i",
    srtPath,
    "-map",
    "0:v:0",
    "-map",
    "1:s:0",
    "-vf",
    "scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=30",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:s",
    "mov_text",
    "-t",
    totalDurationS.toFixed(3),
    "-movflags",
    "+faststart",
    videoPath,
  ];
}

export function runProcessWithLimits({
  command,
  args,
  cwd,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxStderrBytes = DEFAULT_MAX_STDERR_BYTES,
  maxStdoutBytes = DEFAULT_MAX_STDOUT_BYTES,
  spawnFn = nodeSpawn,
}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnFn(command, args, {
        cwd,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      reject(new FfmpegExecutionError(`Failed to spawn '${command}': ${err instanceof Error ? err.message : String(err)}`));
      return;
    }

    const stdoutChunks = [];
    let stdoutBytes = 0;
    const stderrChunks = [];
    let stderrBytes = 0;
    let stderrTruncated = false;
    let timedOut = false;
    let settled = false;
    let killGraceTimer = null;

    const cleanupTimers = () => {
      clearTimeout(timeoutTimer);
      if (killGraceTimer !== null) {
        clearTimeout(killGraceTimer);
        killGraceTimer = null;
      }
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore if already exited
      }
      killGraceTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Ignore if already exited
        }
      }, 1000);
      killGraceTimer.unref?.();
    }, timeoutMs);
    timeoutTimer.unref?.();

    if (child.stdout) {
      child.stdout.on("data", (chunk) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (stdoutBytes < maxStdoutBytes) {
          const remaining = maxStdoutBytes - stdoutBytes;
          const slice = buf.length <= remaining ? buf : buf.subarray(0, remaining);
          stdoutChunks.push(slice);
          stdoutBytes += slice.length;
        }
      });
    }

    if (child.stderr) {
      child.stderr.on("data", (chunk) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (!stderrTruncated) {
          const remaining = maxStderrBytes - stderrBytes;
          if (buf.length <= remaining) {
            stderrChunks.push(buf);
            stderrBytes += buf.length;
          } else {
            if (remaining > 0) {
              stderrChunks.push(buf.subarray(0, remaining));
              stderrBytes = maxStderrBytes;
            }
            stderrTruncated = true;
          }
        }
      });
    }

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      reject(new FfmpegExecutionError(`Failed to execute '${command}': ${err.message}`));
    });

    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      cleanupTimers();

      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");

      if (timedOut) {
        reject(new FfmpegTimeoutError(`Command '${command}' timed out after ${timeoutMs}ms`));
        return;
      }
      if (code !== 0) {
        const tail = stderr.trim().split(/\r?\n/).slice(-10).join("\n");
        reject(
          new FfmpegExecutionError(
            `Command '${command}' exited with code ${code ?? "null"}${signal ? ` (signal ${signal})` : ""}${tail ? `: ${tail}` : ""}`,
          ),
        );
        return;
      }
      resolve({ code, stdout, stderr, stderrTruncated });
    });
  });
}

export function parseFfmpegVersion(stdout) {
  const firstLine = String(stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) {
    return "unknown";
  }
  const match = /^ffmpeg version\s+([^\s]+)/i.exec(firstLine);
  return match ? match[1] : firstLine;
}

export function sha256File(filePath) {
  const data = fs.readFileSync(filePath);
  return `sha256:${crypto.createHash("sha256").update(data).digest("hex")}`;
}

export async function buildVideo(argv, deps = {}) {
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const cwd = deps.cwd ?? process.cwd();
  const spawnFn = deps.spawn ?? nodeSpawn;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxStderrBytes = deps.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;

  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    stderr.write(`Argument error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  let plan;
  try {
    plan = loadAndValidatePlan(args.plan, cwd);
  } catch (err) {
    stderr.write(`Plan error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  let release;
  try {
    release = verifyCaptureRelease({
      imageDir: plan.plan_dir,
      images: plan.scenes.map((scene) => ({ image: scene.image, sha256: sha256File(scene.resolved_image) })),
      requested: { version: args.releaseVersion, sha: args.releaseSha },
    });
  } catch (err) {
    stderr.write(`Release binding error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  let outDir;
  try {
    outDir = validateOutTarget(args.out, { force: args.force, cwd });
  } catch (err) {
    stderr.write(`Output error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  let ffmpegVersion;
  try {
    const verRes = await runProcessWithLimits({
      command: args.ffmpeg,
      args: ["-version"],
      cwd,
      timeoutMs: Math.min(timeoutMs, 10_000),
      maxStderrBytes,
      spawnFn,
    });
    ffmpegVersion = parseFfmpegVersion(verRes.stdout);
  } catch (err) {
    stderr.write(`FFmpeg version check failed: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  fs.mkdirSync(outDir, { recursive: true });

  const srtPath = path.join(outDir, "subtitles.srt");
  const videoPath = path.join(outDir, "video.mp4");
  const manifestPath = path.join(outDir, "manifest.json");

  const srtContent = buildSrt(plan.scenes);
  fs.writeFileSync(srtPath, srtContent, {
    encoding: "utf8",
    flag: args.force ? "w" : "wx",
  });

  const totalDurationMs = plan.scenes.reduce((sum, scene) => sum + scene.duration_ms, 0);
  const totalDurationS = totalDurationMs / 1000;

  const tempWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), "doc-video-"));
  const concatFilePath = path.join(tempWorkDir, "concat.ffconcat");
  try {
    fs.writeFileSync(concatFilePath, buildFfconcatContent(plan.scenes), "utf8");

    const ffmpegArgs = buildFfmpegArgs({
      concatFilePath,
      srtPath,
      videoPath,
      totalDurationS,
      force: args.force,
    });

    await runProcessWithLimits({
      command: args.ffmpeg,
      args: ffmpegArgs,
      cwd,
      timeoutMs,
      maxStderrBytes,
      spawnFn,
    });
  } catch (err) {
    if (!args.force) {
      fs.rmSync(srtPath, { force: true });
      fs.rmSync(videoPath, { force: true });
    }
    stderr.write(`FFmpeg build failed: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  } finally {
    fs.rmSync(tempWorkDir, { recursive: true, force: true });
  }

  if (!fs.existsSync(videoPath) || !fs.statSync(videoPath).isFile()) {
    stderr.write(`FFmpeg completed without producing ${videoPath}\n`);
    return 1;
  }

  const manifest = {
    schema_version: 1,
    ...(plan.plan_id ? { plan_id: plan.plan_id } : {}),
    plan: {
      file: path.basename(plan.plan_path),
      sha256: sha256File(plan.plan_path),
    },
    ...release,
    ffmpeg: {
      executable: args.ffmpeg,
      version: ffmpegVersion,
    },
    inputs: plan.scenes.map((scene) => ({
      scene_index: scene.scene_index,
      image: scene.image,
      duration_s: scene.duration_s,
      sha256: sha256File(scene.resolved_image),
    })),
    outputs: {
      subtitles: {
        file: "subtitles.srt",
        sha256: sha256File(srtPath),
        bytes: fs.statSync(srtPath).size,
      },
      video: {
        file: "video.mp4",
        sha256: sha256File(videoPath),
        bytes: fs.statSync(videoPath).size,
      },
    },
    total_duration_s: Number((totalDurationMs / 1000).toFixed(3)),
    generated_at: new Date().toISOString(),
  };

  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
    encoding: "utf8",
    flag: args.force ? "w" : "wx",
  });

  stdout.write(
    `Built video (${plan.scenes.length} scenes, ${manifest.total_duration_s}s) -> ${outDir}\n`,
  );
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  buildVideo(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`Unexpected error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
