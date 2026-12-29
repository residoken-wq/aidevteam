import { z } from "zod";
import { rejectNullBytes } from "./common";
import { sha256Hex } from "./github-issue";
import { ProjectSlugSchema } from "./project";
import {
  EFFECTIVE_POLICY_VERSION,
  KNOWN_POLICY_VERSIONS,
  POLICY_VERSION_1_0_4,
  type ReleasePolicy,
} from "./release-policy";

export const RELEASE_MANIFEST_MAX_BYTES = 256 * 1024;
const MAX_ISSUES = 10;

export const ReleaseManifestImageSchema = z
  .object({
    name: z.string().regex(/^[a-z0-9-]{1,40}$/),
    ref: z.string().regex(/^[a-z0-9./-]+@sha256:[0-9a-f]{64}$/),
  })
  .strict();

export const ReleaseManifestPipelineRunSchema = z
  .object({
    workflow: rejectNullBytes(z.string().min(1).max(120)),
    run_id: z.string().regex(/^\d{1,20}$/),
  })
  .strict();

function hasDuplicates<T>(items: readonly T[]): boolean {
  return new Set(items).size !== items.length;
}

export const ReleaseManifestV1Schema = z
  .object({
    manifest_version: z.literal(1),
    project_slug: ProjectSlugSchema,
    release_version: z.string().regex(/^\d+\.\d+\.\d+$/),
    kind: z.enum(["release_train", "emergency_hotfix"]),
    incident_id: rejectNullBytes(z.string().min(1).max(128)).optional(),
    target_sha: z.string().regex(/^[0-9a-f]{40}$/),
    images: z.array(ReleaseManifestImageSchema).min(1).max(10),
    pipeline_runs: z.array(ReleaseManifestPipelineRunSchema).min(1).max(10),
    pull_requests: z.array(z.number().int().positive()).max(500),
    migrations: z.array(z.string().regex(/^\d{4}_[a-z0-9_]+$/)).max(200),
    rollback_plan: rejectNullBytes(z.string().min(1).max(4000)),
    policy_version: z.enum(KNOWN_POLICY_VERSIONS),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.kind === "emergency_hotfix") {
      if (data.incident_id === undefined || data.incident_id.trim().length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["incident_id"],
          message: "incident_id is required for emergency_hotfix",
        });
      }
    } else if (data.incident_id !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["incident_id"],
        message: "incident_id must be absent for release_train",
      });
    }

    if (hasDuplicates(data.images.map((img) => img.name))) {
      ctx.addIssue({
        code: "custom",
        path: ["images"],
        message: "image names must be unique",
      });
    }

    if (hasDuplicates(data.pipeline_runs.map((run) => JSON.stringify([run.workflow, run.run_id])))) {
      ctx.addIssue({
        code: "custom",
        path: ["pipeline_runs"],
        message: "pipeline_runs must be unique",
      });
    }

    if (hasDuplicates(data.pull_requests)) {
      ctx.addIssue({
        code: "custom",
        path: ["pull_requests"],
        message: "pull_requests must be unique",
      });
    }

    if (hasDuplicates(data.migrations)) {
      ctx.addIssue({
        code: "custom",
        path: ["migrations"],
        message: "migrations must be unique",
      });
    }
  });

export type ReleaseManifestV1 = z.infer<typeof ReleaseManifestV1Schema>;

export type ParseReleaseManifestResult =
  | {
      readonly ok: true;
      readonly manifest: ReleaseManifestV1;
    }
  | {
      readonly ok: false;
      readonly reason: "manifest_invalid";
      readonly issues: string[];
    };

/**
 * Pure fail-closed parser for ReleaseManifestV1.
 * Returned `issues` contain field paths only (at most 10), never input values.
 */
export function parseReleaseManifest(raw: unknown): ParseReleaseManifestResult {
  const parsed = ReleaseManifestV1Schema.safeParse(raw);
  if (!parsed.success) {
    const paths = parsed.error.issues.map((issue) =>
      issue.path.length > 0 ? issue.path.join(".") : "root",
    );
    return {
      ok: false,
      reason: "manifest_invalid",
      issues: [...new Set(paths)].slice(0, MAX_ISSUES),
    };
  }
  return { ok: true, manifest: parsed.data };
}

function compareUnicodeCodePoints(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length) {
    const ca = a.codePointAt(i)!;
    const cb = b.codePointAt(i)!;
    if (ca !== cb) return ca - cb;
    i += ca > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

function serializeCanonicalValue(value: unknown): string {
  if (typeof value === "string") {
    return JSON.stringify(value.normalize("NFC"));
  }
  if (typeof value === "number") {
    if (!Number.isInteger(value) || !Number.isSafeInteger(value)) {
      throw new Error("canonicalizeReleaseManifest only supports safe integer numbers");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => serializeCanonicalValue(item)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const normalizedEntries: Array<[string, unknown]> = [];
    for (const key of Object.keys(obj)) {
      const propVal = obj[key];
      if (propVal === undefined) continue;
      normalizedEntries.push([key.normalize("NFC"), propVal]);
    }
    normalizedEntries.sort(([a], [b]) => compareUnicodeCodePoints(a, b));
    return `{${normalizedEntries
      .map(([k, v]) => `${JSON.stringify(k)}:${serializeCanonicalValue(v)}`)
      .join(",")}}`;
  }
  throw new Error("unsupported value type in release manifest");
}

/**
 * Deterministic canonical JSON serialization for ReleaseManifestV1.
 * Sorts object keys by Unicode code point, sorts set arrays, normalizes strings to NFC,
 * and omits whitespace. Does not mutate the input object.
 */
export function canonicalizeReleaseManifest(manifest: ReleaseManifestV1): string {
  const prepared: ReleaseManifestV1 = {
    ...manifest,
    images: [...manifest.images]
      .map((img) => ({ name: img.name.normalize("NFC"), ref: img.ref.normalize("NFC") }))
      .sort((a, b) => compareUnicodeCodePoints(a.name, b.name)),
    pipeline_runs: [...manifest.pipeline_runs]
      .map((run) => ({
        workflow: run.workflow.normalize("NFC"),
        run_id: run.run_id.normalize("NFC"),
      }))
      .sort(
        (a, b) =>
          compareUnicodeCodePoints(a.workflow, b.workflow) ||
          compareUnicodeCodePoints(a.run_id, b.run_id),
      ),
    pull_requests: [...manifest.pull_requests].sort((a, b) => a - b),
    migrations: [...manifest.migrations]
      .map((m) => m.normalize("NFC"))
      .sort(compareUnicodeCodePoints),
  };

  return serializeCanonicalValue(prepared);
}

/**
 * Computes `"sha256:" + lowercase hex(sha256(utf8(canonical)))` for a ReleaseManifestV1.
 */
export function computeReleaseManifestDigest(manifest: ReleaseManifestV1): string {
  return `sha256:${sha256Hex(canonicalizeReleaseManifest(manifest))}`;
}

/**
 * Returns true iff the manifest targets the same policy version as the active policy (1.0.3 or 1.0.4).
 * Enforces Q6 (no grace period between 1.0.3 and 1.0.4).
 */
export function manifestMatchesEffectivePolicy(
  manifest: Pick<ReleaseManifestV1, "policy_version">,
  policy: Pick<ReleasePolicy, "policy_version">,
): boolean {
  return (
    (policy.policy_version === EFFECTIVE_POLICY_VERSION ||
      policy.policy_version === POLICY_VERSION_1_0_4) &&
    manifest.policy_version === policy.policy_version
  );
}
