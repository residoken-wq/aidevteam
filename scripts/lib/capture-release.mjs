/**
 * Release binding for documentation captures (P9-07C).
 *
 * The app does not expose its running version or SHA (`/health/*` never includes versions), so the values given at
 * capture time cannot be compared with the running build. They are recorded as operator-supplied and unverified.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { validateSemver, validateSha40 } from "./gh.mjs";

export const CAPTURE_MANIFEST_FILE = "manifest.json";
export const MAX_CAPTURE_MANIFEST_BYTES = 1024 * 1024;
export const RELEASE_SOURCE_OPERATOR = "operator_supplied";

export class ReleaseBindingError extends Error {}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Validates the explicit `--release-version` / `--release-sha` pair. Throws on anything but X.Y.Z + 40 lowercase hex. */
export function validateReleaseInput(version, sha) {
  if (version === null || version === undefined) throw new Error("--release-version X.Y.Z is required");
  if (sha === null || sha === undefined) throw new Error("--release-sha <40hex> is required");
  try {
    validateSemver(version);
  } catch {
    throw new Error(`Invalid --release-version value (expected X.Y.Z): ${String(version)}`);
  }
  validateSha40(sha, "--release-sha");
  return { version, sha };
}

function assertSameRelease(label, entry, requested) {
  if (typeof entry.release_version !== "string" || typeof entry.release_sha !== "string") {
    throw new ReleaseBindingError(`${label} has no release_version/release_sha; capture again with --release-version and --release-sha`);
  }
  if (entry.release_version !== requested.version || entry.release_sha !== requested.sha) {
    throw new ReleaseBindingError(
      `${label} was captured for ${entry.release_version}@${entry.release_sha}, requested ${requested.version}@${requested.sha}`,
    );
  }
}

/**
 * Checks that the capture manifest in `imageDir`, every file it lists and every image in `images` belong to `requested`.
 * All listed files are checked, not only the ones used, so a mixed capture directory is refused.
 *
 * @param {{ imageDir: string, images: { image: string, sha256: string }[], requested: { version: string, sha: string } }} input
 */
export function verifyCaptureRelease({ imageDir, images, requested }) {
  const manifestPath = path.join(imageDir, CAPTURE_MANIFEST_FILE);
  if (!fs.existsSync(manifestPath) || !fs.statSync(manifestPath).isFile()) {
    throw new ReleaseBindingError(`Capture manifest not found next to the images: ${CAPTURE_MANIFEST_FILE}`);
  }
  if (fs.statSync(manifestPath).size > MAX_CAPTURE_MANIFEST_BYTES) {
    throw new ReleaseBindingError(`Capture manifest exceeds max size (${MAX_CAPTURE_MANIFEST_BYTES} bytes)`);
  }
  const bytes = fs.readFileSync(manifestPath);
  let manifest;
  try {
    manifest = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new ReleaseBindingError("Capture manifest is not valid JSON");
  }
  if (!isPlainObject(manifest) || !Array.isArray(manifest.files)) {
    throw new ReleaseBindingError("Capture manifest must be an object with a 'files' array");
  }

  assertSameRelease("Capture manifest", manifest, requested);
  if (manifest.release_source !== RELEASE_SOURCE_OPERATOR || manifest.release_verified !== false) {
    throw new ReleaseBindingError(
      `Capture manifest must record release_source '${RELEASE_SOURCE_OPERATOR}' and release_verified false`,
    );
  }

  const byFile = new Map();
  for (const entry of manifest.files) {
    if (!isPlainObject(entry) || typeof entry.file !== "string") {
      throw new ReleaseBindingError("Capture manifest contains an invalid file entry");
    }
    if (byFile.has(entry.file)) {
      throw new ReleaseBindingError(`Capture manifest lists '${entry.file}' more than once`);
    }
    assertSameRelease(`Image '${entry.file}'`, entry, requested);
    byFile.set(entry.file, entry);
  }

  for (const { image, sha256 } of images) {
    const entry = byFile.get(path.posix.normalize(image.replace(/\\/g, "/")));
    if (!entry) {
      throw new ReleaseBindingError(`Image '${image}' is not listed in the capture manifest`);
    }
    if (entry.sha256 !== sha256) {
      throw new ReleaseBindingError(`Image '${image}' does not match its sha256 in the capture manifest`);
    }
  }

  return {
    release_version: requested.version,
    release_sha: requested.sha,
    release_source: RELEASE_SOURCE_OPERATOR,
    release_verified: false,
    capture_manifest: {
      file: CAPTURE_MANIFEST_FILE,
      sha256: `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}`,
    },
  };
}
