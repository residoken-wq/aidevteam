import { z } from "zod";
import { rejectNullBytes } from "./common";
import { computeReleaseManifestDigest, ReleaseManifestV1Schema } from "./release-manifest";

/**
 * Pure release Go/No-Go evaluator (P10-05A).
 * - Advisory pre-approval checklist only: never deploys, never writes approvals,
 *   never calls GitHub/AI/network/DB, and never imports `node:*`.
 * - Fail-closed on every schema or verification error.
 * - `requiresHuman` is always `true`.
 */

export const SHA40_LOWER_RE = /^[0-9a-f]{40}$/;
export const SHA256_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const LOCAL_TIME_HH_MM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const DECISION_REF_RE = /^D-\d{4}-\d{2}-\d{2}-\d{2}$/;

export const GO_NO_GO_REQUIRED_WORKFLOWS = ["ci", "build-image"] as const;
export type GoNoGoRequiredWorkflow = (typeof GO_NO_GO_REQUIRED_WORKFLOWS)[number];

export const GO_NO_GO_CI_CONCLUSIONS = [
  "success",
  "failure",
  "cancelled",
  "pending",
] as const;
export type GoNoGoCiConclusion = (typeof GO_NO_GO_CI_CONCLUSIONS)[number];

export const WAIVABLE_REASONS = [
  "migrations_unknown",
  "backup_plan_missing",
] as const;
export type WaivableReason = (typeof WAIVABLE_REASONS)[number];

export const NON_WAIVABLE_REASONS = [
  "input_invalid",
  "digest_mismatch",
  "manifest_not_registered",
  "registered_digest_mismatch",
  "ci_missing:ci",
  "ci_missing:build-image",
  "ci_not_success:ci",
  "ci_not_success:build-image",
  "ci_sha_mismatch:ci",
  "ci_sha_mismatch:build-image",
  "ci_run_mismatch:ci",
  "ci_run_mismatch:build-image",
  "rollback_plan_missing",
  "migrations_not_additive",
  "high_risk_not_acknowledged",
  "train_missing",
] as const;
export type NonWaivableReason = (typeof NON_WAIVABLE_REASONS)[number];

const WAIVABLE_REASON_SET = new Set<string>(WAIVABLE_REASONS);
const NON_WAIVABLE_REASON_SET = new Set<string>(NON_WAIVABLE_REASONS);

function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

const LowercaseSha40Schema = z.string().regex(SHA40_LOWER_RE, "must be 40 lowercase hex chars");
const Sha256DigestSchema = z
  .string()
  .regex(SHA256_DIGEST_RE, "must be sha256: followed by 64 lowercase hex chars");

const BoundedNonEmptyStringSchema = (max: number) =>
  rejectNullBytes(
    z
      .string()
      .transform((v) => v.trim())
      .pipe(z.string().min(1).max(max)),
  );

export const GoNoGoCiRunSchema = z
  .object({
    workflow: BoundedNonEmptyStringSchema(120),
    run_id: z.string().regex(/^\d{1,20}$/),
    head_sha: LowercaseSha40Schema,
    conclusion: z.enum(GO_NO_GO_CI_CONCLUSIONS),
  })
  .strict();

export type GoNoGoCiRun = z.infer<typeof GoNoGoCiRunSchema>;

export const GoNoGoEvidenceSchema = z
  .object({
    rollback_plan_present: z.boolean(),
    backup_plan_present: z.boolean(),
    migrations_additive: z.boolean().nullable(),
    high_risk_triggers: z.array(BoundedNonEmptyStringSchema(120)).max(100),
    high_risk_acknowledged: z.boolean(),
  })
  .strict();

export type GoNoGoEvidence = z.infer<typeof GoNoGoEvidenceSchema>;

export const GoNoGoExceptionSchema = z
  .object({
    id: BoundedNonEmptyStringSchema(120),
    description: rejectNullBytes(
      z
        .string()
        .transform((v) => v.trim())
        .pipe(z.string().min(10).max(500)),
    ),
    decided_by_github_user_id: z.number().int().positive(),
    decision_ref: BoundedNonEmptyStringSchema(120),
  })
  .strict();

export type GoNoGoException = z.infer<typeof GoNoGoExceptionSchema>;

export const GoNoGoTrainSchema = z
  .object({
    date: z
      .string()
      .regex(ISO_DATE_RE, "must be YYYY-MM-DD")
      .refine(isValidIsoDate, "must be a valid calendar date"),
    window: z.string().regex(LOCAL_TIME_HH_MM_RE, "must be HH:MM"),
  })
  .strict();

export type GoNoGoTrain = z.infer<typeof GoNoGoTrainSchema>;

export const GoNoGoInputSchema = z
  .object({
    manifest: ReleaseManifestV1Schema,
    manifest_digest_claimed: Sha256DigestSchema,
    registered_digest: Sha256DigestSchema.nullable(),
    ci: z
      .array(GoNoGoCiRunSchema)
      .max(50)
      .superRefine((runs, ctx) => {
        const seen = new Set<string>();
        for (const run of runs) {
          if (seen.has(run.workflow)) {
            ctx.addIssue({
              code: "custom",
              message: "duplicate workflow entry in ci",
            });
            return;
          }
          seen.add(run.workflow);
        }
      }),
    evidence: GoNoGoEvidenceSchema,
    exceptions: z.array(GoNoGoExceptionSchema).max(50),
    train: GoNoGoTrainSchema.nullable(),
  })
  .strict();

export type GoNoGoInput = z.infer<typeof GoNoGoInputSchema>;

export const GoNoGoVerdictSchema = z.enum(["GO", "NO_GO"]);
export type GoNoGoVerdict = z.infer<typeof GoNoGoVerdictSchema>;

export const GoNoGoResultSchema = z
  .object({
    verdict: GoNoGoVerdictSchema,
    reasons: z.array(z.string()),
    exceptions_applied: z.array(z.string()),
    requiresHuman: z.literal(true),
  })
  .strict();

export type GoNoGoResult = z.infer<typeof GoNoGoResultSchema>;

function compareCodePoints(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length) {
    const ca = a.codePointAt(i)!;
    const cb = b.codePointAt(i)!;
    if (ca !== cb) return ca - cb;
    i += ca > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

function sortUnique(items: readonly string[]): string[] {
  return [...new Set(items)].sort(compareCodePoints);
}

function isNonWaivableIdentifier(value: string): boolean {
  return NON_WAIVABLE_REASON_SET.has(value) || value.startsWith("ci_");
}

function canExceptionWaiveReason(ex: GoNoGoException, reason: WaivableReason): boolean {
  if (!DECISION_REF_RE.test(ex.decision_ref)) {
    return false;
  }
  if (isNonWaivableIdentifier(ex.id)) {
    return false;
  }
  // D-2026-12-09-05: an exception waives exactly one reason, named by its id (e.g. `migrations_unknown`).
  // A free-form id waives nothing.
  return WAIVABLE_REASON_SET.has(ex.id) && ex.id === reason;
}

/**
 * Evaluates pre-approval release readiness (Go/No-Go) in pure deterministic logic.
 * Fails closed (`NO_GO`) on any validation or verification mismatch and always returns `requiresHuman: true`.
 */
export function evaluateGoNoGo(input: GoNoGoInput): GoNoGoResult;
export function evaluateGoNoGo(input: unknown): GoNoGoResult;
export function evaluateGoNoGo(input: unknown): GoNoGoResult {
  const parsed = GoNoGoInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      verdict: "NO_GO",
      reasons: ["input_invalid"],
      exceptions_applied: [],
      requiresHuman: true,
    };
  }

  const {
    manifest,
    manifest_digest_claimed,
    registered_digest,
    ci,
    evidence,
    exceptions,
    train,
  } = parsed.data;

  const rawReasons: string[] = [];

  // 1. Canonical manifest digest verification.
  const computedDigest = computeReleaseManifestDigest(manifest);
  if (computedDigest !== manifest_digest_claimed) {
    rawReasons.push("digest_mismatch");
  }

  // 2. Registered manifest digest verification against release_manifests.
  if (registered_digest === null) {
    rawReasons.push("manifest_not_registered");
  } else if (registered_digest !== computedDigest) {
    rawReasons.push("registered_digest_mismatch");
  }

  // 3. Required CI workflows (`ci`, `build-image`) bound to target_sha and manifest.pipeline_runs.
  const ciByWorkflow = new Map<string, GoNoGoCiRun>();
  for (const run of ci) {
    ciByWorkflow.set(run.workflow, run);
  }

  for (const workflowName of GO_NO_GO_REQUIRED_WORKFLOWS) {
    const ciRun = ciByWorkflow.get(workflowName);
    if (!ciRun) {
      rawReasons.push(`ci_missing:${workflowName}`);
      continue;
    }
    if (ciRun.conclusion !== "success") {
      rawReasons.push(`ci_not_success:${workflowName}`);
    }
    if (ciRun.head_sha !== manifest.target_sha) {
      rawReasons.push(`ci_sha_mismatch:${workflowName}`);
    }
    const manifestRuns = manifest.pipeline_runs.filter((r) => r.workflow === workflowName);
    if (manifestRuns.length > 0 && !manifestRuns.some((r) => r.run_id === ciRun.run_id)) {
      rawReasons.push(`ci_run_mismatch:${workflowName}`);
    }
  }

  // 4. Evidence checks (rollback, backup, migration additivity, high-risk acknowledgement).
  if (!evidence.rollback_plan_present || manifest.rollback_plan.trim().length === 0) {
    rawReasons.push("rollback_plan_missing");
  }
  if (!evidence.backup_plan_present) {
    rawReasons.push("backup_plan_missing");
  }
  if (evidence.migrations_additive === null) {
    rawReasons.push("migrations_unknown");
  } else if (evidence.migrations_additive === false) {
    rawReasons.push("migrations_not_additive");
  }
  if (evidence.high_risk_triggers.length > 0 && !evidence.high_risk_acknowledged) {
    rawReasons.push("high_risk_not_acknowledged");
  }

  // 5. Release train presence when manifest kind is release_train.
  if (manifest.kind === "release_train" && train === null) {
    rawReasons.push("train_missing");
  }

  // 6. Apply documented exceptions ONLY to waivable reasons (`migrations_unknown`, `backup_plan_missing`).
  const finalReasons: string[] = [];
  const exceptionsApplied: string[] = [];

  for (const reason of rawReasons) {
    if (!WAIVABLE_REASON_SET.has(reason) || isNonWaivableIdentifier(reason)) {
      finalReasons.push(reason);
      continue;
    }

    const waivableReason = reason as WaivableReason;
    const matchingExceptions = exceptions.filter((ex) =>
      canExceptionWaiveReason(ex, waivableReason),
    );
    if (matchingExceptions.length > 0) {
      for (const ex of matchingExceptions) {
        exceptionsApplied.push(ex.id);
      }
    } else {
      finalReasons.push(reason);
    }
  }

  const sortedReasons = sortUnique(finalReasons);
  const sortedExceptions = sortUnique(exceptionsApplied);

  return {
    verdict: sortedReasons.length === 0 ? "GO" : "NO_GO",
    reasons: sortedReasons,
    exceptions_applied: sortedExceptions,
    requiresHuman: true,
  };
}
