#!/usr/bin/env node
/**
 * Copies capture screenshots referenced by a doc-video plan into a temporary
 * working directory and invokes build-video.mjs (P9-03C).
 *
 * Usage:
 *   node scripts/doc-video/assemble-from-capture.mjs \
 *     --plan <plan.json> \
 *     --capture-dir <dir> \
 *     --out <dir> \
 *     --release-version <X.Y.Z> \
 *     --release-sha <40hex> \
 *     [--ffmpeg <path>] \
 *     [--force]
 *
 * The capture `manifest.json` is staged with the images; build-video.mjs refuses them unless every image belongs to
 * the requested version/SHA (P9-07C).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CAPTURE_MANIFEST_FILE, validateReleaseInput } from "../lib/capture-release.mjs";
import {
  ArgumentError,
  DEFAULT_FFMPEG_BIN,
  MAX_CAPTION_LENGTH,
  MAX_PLAN_BYTES,
  MAX_SCENES,
  MIN_DURATION_S,
  MAX_DURATION_S,
  PlanValidationError,
  buildVideo,
  resolveSafeSceneImagePath,
  validateOutTarget,
} from "./build-video.mjs";

const __filename = fileURLToPath(import.meta.url);
const ALLOWED_PLAN_KEYS = new Set(["plan_id", "scenes"]);
const ALLOWED_SCENE_KEYS = new Set(["image", "duration_s", "caption"]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasNullByte(value) {
  return typeof value === "string" && value.includes("\u0000");
}

/**
 * Parse CLI arguments for assemble-from-capture.mjs.
 */
export function parseAssembleArgs(argv) {
  const args = {
    plan: null,
    captureDir: null,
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
      flag === "--capture-dir" ||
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
      } else if (flag === "--capture-dir") {
        if (args.captureDir !== null) throw new ArgumentError("Duplicate --capture-dir flag");
        args.captureDir = value;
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
  if (!args.captureDir) throw new ArgumentError("--capture-dir <dir> is required");
  if (!args.out) throw new ArgumentError("--out <dir> is required");
  try {
    validateReleaseInput(args.releaseVersion, args.releaseSha);
  } catch (err) {
    throw new ArgumentError(err.message, { cause: err });
  }

  return args;
}

/**
 * Load a doc-video plan whose relative scene image paths resolve under captureDir.
 */
export function loadPlanAgainstCaptureDir(planArg, captureDirArg, cwd = process.cwd()) {
  if (typeof planArg !== "string" || planArg.trim().length === 0 || hasNullByte(planArg)) {
    throw new PlanValidationError("--plan <file.json> must be a valid path");
  }
  if (typeof captureDirArg !== "string" || captureDirArg.trim().length === 0 || hasNullByte(captureDirArg)) {
    throw new PlanValidationError("--capture-dir <dir> must be a valid path");
  }

  const resolvedCaptureDir = path.resolve(cwd, captureDirArg);
  if (!fs.existsSync(resolvedCaptureDir) || !fs.statSync(resolvedCaptureDir).isDirectory()) {
    throw new PlanValidationError(`Capture directory not found: ${captureDirArg}`);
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

  const scenes = raw.scenes.map((scene, idx) => {
    if (!isPlainObject(scene)) {
      throw new PlanValidationError(`Scene ${idx} must be an object`);
    }
    for (const key of Object.keys(scene)) {
      if (!ALLOWED_SCENE_KEYS.has(key)) {
        throw new PlanValidationError(`Scene ${idx} contains unknown property: ${key}`);
      }
    }

    const resolvedImage = resolveSafeSceneImagePath(scene.image, resolvedCaptureDir);
    const normalizedRel = scene.image.replace(/\\/g, "/");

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
      image: normalizedRel,
      resolved_image: resolvedImage,
      duration_s: scene.duration_s,
      caption: scene.caption,
    };
  });

  return {
    plan_id: planId,
    scenes,
  };
}

/**
 * Copy referenced capture images into a temp directory and invoke buildVideo.
 */
export async function assembleFromCapture(argv, deps = {}) {
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const cwd = deps.cwd ?? process.cwd();
  const buildVideoFn = deps.buildVideo ?? buildVideo;

  let args;
  try {
    args = parseAssembleArgs(argv);
  } catch (err) {
    stderr.write(`Argument error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  let plan;
  try {
    plan = loadPlanAgainstCaptureDir(args.plan, args.captureDir, cwd);
  } catch (err) {
    stderr.write(`Plan error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  let resolvedOut;
  try {
    resolvedOut = validateOutTarget(args.out, { force: args.force, cwd });
  } catch (err) {
    stderr.write(`Output error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  const tempWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), "doc-video-assemble-"));
  try {
    const copiedRelPaths = new Set();
    for (const scene of plan.scenes) {
      if (copiedRelPaths.has(scene.image)) continue;
      copiedRelPaths.add(scene.image);
      const destPath = path.join(tempWorkDir, scene.image);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.copyFileSync(scene.resolved_image, destPath);
    }

    // Without a capture manifest nothing is staged and build-video.mjs refuses the images.
    const captureManifestPath = path.join(path.resolve(cwd, args.captureDir), CAPTURE_MANIFEST_FILE);
    if (fs.existsSync(captureManifestPath)) {
      fs.copyFileSync(captureManifestPath, path.join(tempWorkDir, CAPTURE_MANIFEST_FILE));
    }

    const tempPlanPath = path.join(tempWorkDir, path.basename(args.plan));
    const stagedPlan = {
      ...(plan.plan_id ? { plan_id: plan.plan_id } : {}),
      scenes: plan.scenes.map((scene) => ({
        image: scene.image,
        duration_s: scene.duration_s,
        caption: scene.caption,
      })),
    };
    fs.writeFileSync(tempPlanPath, `${JSON.stringify(stagedPlan, null, 2)}\n`, "utf8");

    const buildArgv = [
      "--plan",
      tempPlanPath,
      "--out",
      resolvedOut,
      "--release-version",
      args.releaseVersion,
      "--release-sha",
      args.releaseSha,
      "--ffmpeg",
      args.ffmpeg,
      ...(args.force ? ["--force"] : []),
    ];

    return await buildVideoFn(buildArgv, {
      ...deps,
      cwd,
      stdout,
      stderr,
    });
  } finally {
    fs.rmSync(tempWorkDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  assembleFromCapture(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`Unexpected error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
