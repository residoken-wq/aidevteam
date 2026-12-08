import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  HOTFIX_EVIDENCE_ALLOWED_KEYS,
  HOTFIX_STATES,
  HOTFIX_TRANSITIONS,
  parseIncidentId,
  planHotfixTransition,
  sanitizeHotfixEvidence,
  validateHotfixBranch,
} from "./hotfix";
import type { ApprovalReceiptRow } from "./release-eligibility";
import { computeReleaseManifestDigest, type ReleaseManifestV1 } from "./release-manifest";
import type { ReleasePolicyV1_0_3 } from "./release-policy";
import { RELEASE_POLICY_V1_0_3_FIXTURE } from "./release-policy.fixture";

const APPROVER_ID = 900000001;
const REVIEWER_ID = 900000002;
const PROJECT_ID = "00000000-0000-4000-8000-000000000401";
const MANIFEST_ID_HOTFIX = "00000000-0000-4000-8000-000000000501";
const MANIFEST_ID_TRAIN = "00000000-0000-4000-8000-000000000502";
const RECEIPT_ID_1 = "00000000-0000-4000-8000-000000000601";
const RECEIPT_ID_2 = "00000000-0000-4000-8000-000000000602";
const TARGET_SHA = "0123456789abcdef0123456789abcdef01234567";
const TRAIN_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const IMG_DIGEST = `sha256:${"a".repeat(64)}`;
const BACKUP_SHA256 = "b".repeat(64);
const CI_RUN_ID = "900012345";
const INCIDENT_ID = "INC-20990101-001";
const JUSTIFICATION = "Critical production outage affecting all tenants on checkout.";
const DECIDED_AT = new Date("2026-12-06T10:00:00.000Z");

function makePolicy(overrides?: {
  enabled?: boolean;
  applicable_severities?: string[];
  ttl_minutes?: number | null;
  allowed_approver_user_ids?: number[];
}): ReleasePolicyV1_0_3 {
  const cloned = structuredClone(RELEASE_POLICY_V1_0_3_FIXTURE) as unknown as ReleasePolicyV1_0_3;
  const mutable = cloned as unknown as {
    owner_decision: { github_owner_user_id: number; github_owner_username: string };
    approval_channel: { allowed_approver_user_ids: number[] };
    approval_record: { ttl_minutes: number | null };
    emergency_hotfix: {
      enabled: boolean;
      applicable_severities: string[];
    };
  };
  mutable.owner_decision.github_owner_user_id = APPROVER_ID;
  mutable.owner_decision.github_owner_username = "test-user-01";
  mutable.approval_channel.allowed_approver_user_ids =
    overrides?.allowed_approver_user_ids ?? [APPROVER_ID];
  if (overrides?.enabled !== undefined) {
    mutable.emergency_hotfix.enabled = overrides.enabled;
  }
  if (overrides?.applicable_severities !== undefined) {
    mutable.emergency_hotfix.applicable_severities = overrides.applicable_severities;
  }
  if (overrides && "ttl_minutes" in overrides) {
    mutable.approval_record.ttl_minutes = overrides.ttl_minutes ?? null;
  }
  return cloned;
}

function makeManifest(overrides: Partial<ReleaseManifestV1> = {}): ReleaseManifestV1 {
  return {
    manifest_version: 1,
    project_slug: "proj-hotfix",
    release_version: "0.6.1",
    kind: "emergency_hotfix",
    incident_id: INCIDENT_ID,
    target_sha: TARGET_SHA,
    images: [{ name: "api", ref: `ghcr.io/example-org/api@${IMG_DIGEST}` }],
    pipeline_runs: [{ workflow: "ci", run_id: CI_RUN_ID }],
    pull_requests: [401],
    migrations: [],
    rollback_plan: "Revert image tag to previous digest and restore DB backup if needed.",
    policy_version: "1.0.3",
    ...overrides,
  };
}

const HOTFIX_MANIFEST = makeManifest();
const HOTFIX_DIGEST = computeReleaseManifestDigest(HOTFIX_MANIFEST);
const TRAIN_MANIFEST = makeManifest({
  kind: "release_train",
  incident_id: undefined,
  release_version: "0.6.0",
  target_sha: TRAIN_SHA,
});
const TRAIN_DIGEST = computeReleaseManifestDigest(TRAIN_MANIFEST);

function makeReceipt(overrides: Partial<ApprovalReceiptRow> = {}): ApprovalReceiptRow {
  return {
    id: RECEIPT_ID_1,
    project_id: PROJECT_ID,
    manifest_id: MANIFEST_ID_HOTFIX,
    environment: "production",
    decision: "approved",
    target_sha: TARGET_SHA,
    release_manifest_digest: HOTFIX_DIGEST,
    pipeline_run_id: CI_RUN_ID,
    approver_github_user_id: APPROVER_ID,
    decided_at: DECIDED_AT,
    ...overrides,
  };
}

describe("hotfix contracts & state machine (P6-04)", () => {
  it("defines the 8 policy §7 states plus CANCELLED and mirrors STATE_MACHINES.md §4", () => {
    expect(HOTFIX_STATES).toEqual([
      "INCIDENT_CONFIRMED",
      "HOTFIX_BRANCH",
      "TARGETED_TESTS",
      "SECURITY_QA_REVIEW",
      "AWAITING_SEPARATE_OWNER_APPROVAL",
      "PRODUCTION_DEPLOY",
      "HEALTHCHECK",
      "INCIDENT_POSTMORTEM",
      "CANCELLED",
    ]);
    expect(HOTFIX_TRANSITIONS.INCIDENT_POSTMORTEM).toEqual([]);
    expect(HOTFIX_TRANSITIONS.CANCELLED).toEqual([]);

    const md = readFileSync(
      path.join(__dirname, "../../../docs/architecture/STATE_MACHINES.md"),
      "utf8",
    );
    const sec4 = md.split("## 4. Hotfix")[1]!.split("## 5.")[0]!;
    expect(sec4).not.toContain("SOURCE_MISSING");
    for (const st of HOTFIX_STATES) {
      expect(sec4).toContain(st);
    }
  });

  it("1. rejects SEV3 and reads applicable_severities dynamically from policy (mutated [SEV1] rejects SEV2)", () => {
    const policyDefault = makePolicy();
    const sev3 = planHotfixTransition({
      policy: policyDefault,
      from: null,
      to: "INCIDENT_CONFIRMED",
      incidentId: INCIDENT_ID,
      evidence: {
        incident_id: INCIDENT_ID,
        severity: "SEV3",
        severity_justification: JUSTIFICATION,
      },
    });
    expect(sev3.ok).toBe(false);
    if (!sev3.ok) expect(sev3.reasons).toContain("severity_not_applicable");

    const sev1OnlyPolicy = makePolicy({ applicable_severities: ["SEV1"] });
    const sev2OnSev1Policy = planHotfixTransition({
      policy: sev1OnlyPolicy,
      from: null,
      to: "INCIDENT_CONFIRMED",
      incidentId: INCIDENT_ID,
      evidence: {
        incident_id: INCIDENT_ID,
        severity: "SEV2",
        severity_justification: JUSTIFICATION,
      },
    });
    expect(sev2OnSev1Policy.ok).toBe(false);
    if (!sev2OnSev1Policy.ok) {
      expect(sev2OnSev1Policy.reasons).toContain("severity_not_applicable");
    }

    const sev1OnSev1Policy = planHotfixTransition({
      policy: sev1OnlyPolicy,
      from: null,
      to: "INCIDENT_CONFIRMED",
      incidentId: INCIDENT_ID,
      evidence: {
        incident_id: INCIDENT_ID,
        severity: "SEV1",
        severity_justification: JUSTIFICATION,
      },
    });
    expect(sev1OnSev1Policy).toEqual({ ok: true });
  });

  it("2. validates hotfix branch format and rejects branch for another incident or feature/*", () => {
    expect(parseIncidentId("INC-20261206-001")).toEqual({
      incidentId: "INC-20261206-001",
      date: "20261206",
      sequence: "001",
    });
    expect(parseIncidentId("INC-2026-001")).toBeNull();
    expect(parseIncidentId("HOTFIX-20261206-001")).toBeNull();

    const wrongIncident = validateHotfixBranch("hotfix/INC-20261206-002-x", "INC-20261206-001");
    expect(wrongIncident.ok).toBe(false);

    const featureBranch = validateHotfixBranch("feature/fix-checkout", "INC-20261206-001");
    expect(featureBranch.ok).toBe(false);

    const badSlug = validateHotfixBranch("hotfix/INC-20261206-001-UPPER", "INC-20261206-001");
    expect(badSlug.ok).toBe(false);

    const valid = validateHotfixBranch("hotfix/INC-20261206-001-fix-checkout", "INC-20261206-001");
    expect(valid).toEqual({
      ok: true,
      branch: "hotfix/INC-20261206-001-fix-checkout",
      incidentId: "INC-20261206-001",
      slug: "fix-checkout",
    });

    const stepFail = planHotfixTransition({
      policy: makePolicy(),
      from: "INCIDENT_CONFIRMED",
      to: "HOTFIX_BRANCH",
      incidentId: "INC-20261206-001",
      evidence: { branch_name: "hotfix/INC-20261206-002-x" },
    });
    expect(stepFail.ok).toBe(false);
  });

  it("3. rejects skipping steps (INCIDENT_CONFIRMED -> TARGETED_TESTS)", () => {
    const skipped = planHotfixTransition({
      policy: makePolicy(),
      from: "INCIDENT_CONFIRMED",
      to: "TARGETED_TESTS",
      incidentId: INCIDENT_ID,
      evidence: { ci_run_id: CI_RUN_ID },
    });
    expect(skipped.ok).toBe(false);
    if (!skipped.ok) expect(skipped.reasons).toContain("invalid_transition");
  });

  it("4. rejects attaching a release_train manifest with manifest_kind_not_hotfix", () => {
    const res = planHotfixTransition({
      policy: makePolicy(),
      from: "SECURITY_QA_REVIEW",
      to: "AWAITING_SEPARATE_OWNER_APPROVAL",
      incidentId: INCIDENT_ID,
      manifest: TRAIN_MANIFEST,
      manifestDigest: TRAIN_DIGEST,
      evidence: {},
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reasons).toContain("manifest_kind_not_hotfix");
  });

  it("5. rejects PRODUCTION_DEPLOY when production receipt belongs to release_train manifest (different digest)", () => {
    const trainReceipt = makeReceipt({
      id: RECEIPT_ID_2,
      manifest_id: MANIFEST_ID_TRAIN,
      target_sha: TARGET_SHA,
      release_manifest_digest: TRAIN_DIGEST,
      pipeline_run_id: CI_RUN_ID,
    });

    const res = planHotfixTransition({
      policy: makePolicy(),
      from: "AWAITING_SEPARATE_OWNER_APPROVAL",
      to: "PRODUCTION_DEPLOY",
      incidentId: INCIDENT_ID,
      projectId: PROJECT_ID,
      manifest: HOTFIX_MANIFEST,
      manifestDigest: HOTFIX_DIGEST,
      receipts: [trainReceipt],
      now: new Date(DECIDED_AT.getTime() + 10 * 60_000),
      priorContext: {
        severity: "SEV1",
        severityJustification: JUSTIFICATION,
        ciRunId: CI_RUN_ID,
        reviewerGithubUserId: REVIEWER_ID,
      },
      evidence: {
        backup_file: "backup-20990101.dump",
        backup_sha256: BACKUP_SHA256,
      },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reasons).toContain("manifest_changed");
    }
  });

  it("6. allows PRODUCTION_DEPLOY when all gates pass and receipt matches exact hotfix manifest digest within TTL", () => {
    const hotfixReceipt = makeReceipt();

    const res = planHotfixTransition({
      policy: makePolicy(),
      from: "AWAITING_SEPARATE_OWNER_APPROVAL",
      to: "PRODUCTION_DEPLOY",
      incidentId: INCIDENT_ID,
      projectId: PROJECT_ID,
      manifest: HOTFIX_MANIFEST,
      manifestDigest: HOTFIX_DIGEST,
      receipts: [hotfixReceipt],
      now: new Date(DECIDED_AT.getTime() + 30 * 60_000),
      priorContext: {
        severity: "SEV1",
        severityJustification: JUSTIFICATION,
        ciRunId: CI_RUN_ID,
        reviewerGithubUserId: REVIEWER_ID,
      },
      evidence: {
        backup_file: "backup-20990101.dump",
        backup_sha256: BACKUP_SHA256,
      },
    });
    expect(res).toEqual({ ok: true });
  });

  it("7. refuses creation when emergency_hotfix.enabled is false", () => {
    const disabledPolicy = makePolicy({ enabled: false });
    const res = planHotfixTransition({
      policy: disabledPolicy,
      from: null,
      to: "INCIDENT_CONFIRMED",
      incidentId: INCIDENT_ID,
      evidence: {
        incident_id: INCIDENT_ID,
        severity: "SEV1",
        severity_justification: JUSTIFICATION,
      },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reasons).toContain("hotfix_disabled");
  });

  it("8. refuses CANCELLED from PRODUCTION_DEPLOY (and allows CANCELLED before PRODUCTION_DEPLOY)", () => {
    const policy = makePolicy();
    const blocked = planHotfixTransition({
      policy,
      from: "PRODUCTION_DEPLOY",
      to: "CANCELLED",
      incidentId: INCIDENT_ID,
      evidence: { cancel_reason: "False alarm after deploy started" },
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.reasons).toContain("invalid_transition");

    const allowed = planHotfixTransition({
      policy,
      from: "AWAITING_SEPARATE_OWNER_APPROVAL",
      to: "CANCELLED",
      incidentId: INCIDENT_ID,
      evidence: { cancel_reason: "Mitigated by config flag rollback" },
    });
    expect(allowed).toEqual({ ok: true });
  });

  it("validates unknown evidence keys, HEALTHCHECK, INCIDENT_POSTMORTEM, and redacts secrets in sanitized evidence", () => {
    const policy = makePolicy();
    const unknownKey = planHotfixTransition({
      policy,
      from: "HOTFIX_BRANCH",
      to: "TARGETED_TESTS",
      incidentId: INCIDENT_ID,
      evidence: { ci_run_id: CI_RUN_ID, extra_unknown: "nope" },
    });
    expect(unknownKey.ok).toBe(false);
    if (!unknownKey.ok) expect(unknownKey.reasons).toContain("unknown_evidence_key");

    const hc = planHotfixTransition({
      policy,
      from: "PRODUCTION_DEPLOY",
      to: "HEALTHCHECK",
      incidentId: INCIDENT_ID,
      evidence: { healthcheck_note: "API /healthz 200 OK for 5m", healthcheck_passed: true },
    });
    expect(hc).toEqual({ ok: true });

    const pmBadRef = planHotfixTransition({
      policy,
      from: "HEALTHCHECK",
      to: "INCIDENT_POSTMORTEM",
      incidentId: INCIDENT_ID,
      evidence: { postmortem_note: "Root cause documented", incident_report_ref: "https://evil.example.com/r" },
    });
    expect(pmBadRef.ok).toBe(false);

    const pmOk = planHotfixTransition({
      policy,
      from: "HEALTHCHECK",
      to: "INCIDENT_POSTMORTEM",
      incidentId: INCIDENT_ID,
      evidence: {
        postmortem_note: "Root cause documented and regression tests added",
        incident_report_ref: "docs/incidents/INC-20990101-001.md",
      },
    });
    expect(pmOk).toEqual({ ok: true });

    expect(HOTFIX_EVIDENCE_ALLOWED_KEYS.PRODUCTION_DEPLOY).not.toContain("owner_approval_valid");
    const fakeTok = ["gh", "p_"].join("") + "a".repeat(24);
    const sanitized = sanitizeHotfixEvidence("HEALTHCHECK", {
      healthcheck_note: `Check ok token=${fakeTok}`,
      extra: "dropped",
    });
    expect(sanitized).not.toHaveProperty("extra");
    expect(String(sanitized.healthcheck_note)).not.toContain(fakeTok);
  });
});
