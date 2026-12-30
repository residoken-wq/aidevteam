import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalizeReleaseManifest,
  computeReleaseManifestDigest,
  manifestMatchesEffectivePolicy,
  parseReleaseManifest,
  ReleaseManifestV1Schema,
  type ReleaseManifestV1,
} from "./release-manifest";
import { parseReleasePolicy } from "./release-policy";
import { RELEASE_POLICY_V1_0_4_FIXTURE } from "./release-policy.fixture";

const VALID_SHA = "0123456789abcdef0123456789abcdef01234567";
const DIGEST_A = `sha256:${"a".repeat(64)}`;
const DIGEST_B = `sha256:${"b".repeat(64)}`;

function makeValidManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    manifest_version: 1,
    project_slug: "demo-app",
    release_version: "0.3.0",
    kind: "release_train",
    target_sha: VALID_SHA,
    images: [
      { name: "web", ref: `ghcr.io/example-org/demo-web@${DIGEST_B}` },
      { name: "api", ref: `ghcr.io/example-org/demo-api@${DIGEST_A}` },
    ],
    pipeline_runs: [
      { workflow: "ci", run_id: "1002" },
      { workflow: "build-image", run_id: "1001" },
    ],
    pull_requests: [12, 3, 45],
    migrations: ["0031_release_manifests", "0001_init"],
    rollback_plan: "Rollback to previous image digest and restore backup if needed.",
    policy_version: "1.0.1",
    ...overrides,
  };
}

describe("ReleaseManifestV1Schema & parseReleaseManifest (P6-02)", () => {
  it("1. produces the same canonical JSON and digest regardless of key order or set array order", () => {
    const manifestA = parseReleaseManifest(makeValidManifest());
    expect(manifestA.ok).toBe(true);
    if (!manifestA.ok) throw new Error("expected valid manifestA");

    const manifestB = parseReleaseManifest({
      policy_version: "1.0.1",
      rollback_plan: "Rollback to previous image digest and restore backup if needed.",
      migrations: ["0001_init", "0031_release_manifests"],
      pull_requests: [45, 12, 3],
      pipeline_runs: [
        { run_id: "1001", workflow: "build-image" },
        { run_id: "1002", workflow: "ci" },
      ],
      images: [
        { ref: `ghcr.io/example-org/demo-api@${DIGEST_A}`, name: "api" },
        { ref: `ghcr.io/example-org/demo-web@${DIGEST_B}`, name: "web" },
      ],
      target_sha: VALID_SHA,
      kind: "release_train",
      release_version: "0.3.0",
      project_slug: "demo-app",
      manifest_version: 1,
    });
    expect(manifestB.ok).toBe(true);
    if (!manifestB.ok) throw new Error("expected valid manifestB");

    expect(canonicalizeReleaseManifest(manifestA.manifest)).toBe(canonicalizeReleaseManifest(manifestB.manifest));
    expect(computeReleaseManifestDigest(manifestA.manifest)).toBe(computeReleaseManifestDigest(manifestB.manifest));

    // Also ensure pipeline_runs tie-breaking by run_id works deterministically
    const mRuns1 = ReleaseManifestV1Schema.parse(
      makeValidManifest({
        pipeline_runs: [
          { workflow: "ci", run_id: "20" },
          { workflow: "ci", run_id: "10" },
        ],
      }),
    );
    const mRuns2 = ReleaseManifestV1Schema.parse(
      makeValidManifest({
        pipeline_runs: [
          { workflow: "ci", run_id: "10" },
          { workflow: "ci", run_id: "20" },
        ],
      }),
    );
    expect(computeReleaseManifestDigest(mRuns1)).toBe(computeReleaseManifestDigest(mRuns2));
  });

  it("2. changes digest when a single character changes in target_sha, rollback_plan, or image ref", () => {
    const base = ReleaseManifestV1Schema.parse(makeValidManifest());
    const baseDigest = computeReleaseManifestDigest(base);

    const changedSha = ReleaseManifestV1Schema.parse(
      makeValidManifest({ target_sha: `${VALID_SHA.slice(0, -1)}8` }),
    );
    expect(computeReleaseManifestDigest(changedSha)).not.toBe(baseDigest);

    const changedRollback = ReleaseManifestV1Schema.parse(
      makeValidManifest({
        rollback_plan: "Rollback to previous image digest and restore backup if needed!",
      }),
    );
    expect(computeReleaseManifestDigest(changedRollback)).not.toBe(baseDigest);

    const changedRef = ReleaseManifestV1Schema.parse(
      makeValidManifest({
        images: [
          { name: "web", ref: `ghcr.io/example-org/demo-web@${DIGEST_B}` },
          {
            name: "api",
            ref: `ghcr.io/example-org/demo-api@sha256:${"a".repeat(63)}c`,
          },
        ],
      }),
    );
    expect(computeReleaseManifestDigest(changedRef)).not.toBe(baseDigest);
  });

  it("3. matches the hardcoded fixed canonical string and SHA-256 digest vector", () => {
    // Expected digest computed with:
    // node -e 'const {createHash}=require("node:crypto"); const s=process.argv[1]; console.log("sha256:"+createHash("sha256").update(s,"utf8").digest("hex"));' '<canonical>'
    const expectedCanonical =
      '{"images":[{"name":"api","ref":"ghcr.io/example-org/demo-api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},{"name":"web","ref":"ghcr.io/example-org/demo-web@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}],"kind":"release_train","manifest_version":1,"migrations":["0001_init","0031_release_manifests"],"pipeline_runs":[{"run_id":"1001","workflow":"build-image"},{"run_id":"1002","workflow":"ci"}],"policy_version":"1.0.1","project_slug":"demo-app","pull_requests":[3,12,45],"release_version":"0.3.0","rollback_plan":"Rollback to previous image digest and restore backup if needed.","target_sha":"0123456789abcdef0123456789abcdef01234567"}';
    const expectedDigest = "sha256:39497ba5fcb69539915b8a760a9e719205ea48d7923c0f9fe30fd06fa4cddab5";

    const parsed = parseReleaseManifest(makeValidManifest());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error("expected valid manifest");

    const actualCanonical = canonicalizeReleaseManifest(parsed.manifest);
    const actualDigest = computeReleaseManifestDigest(parsed.manifest);

    expect(actualCanonical).toBe(expectedCanonical);
    expect(actualDigest).toBe(expectedDigest);
    expect(`sha256:${createHash("sha256").update(actualCanonical, "utf8").digest("hex")}`).toBe(expectedDigest);
  });

  it("rejects duplicate pipeline_runs entries (would otherwise change the digest for the same release)", () => {
    const res = parseReleaseManifest(
      makeValidManifest({
        pipeline_runs: [
          { workflow: "ci", run_id: "1002" },
          { workflow: "ci", run_id: "1002" },
        ],
      }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.issues).toContain("pipeline_runs");
  });

  it("4. rejects tag-based image ref, unknown keys, and unsupported policy_version", () => {
    const tagRef = parseReleaseManifest(
      makeValidManifest({
        images: [{ name: "api", ref: "ghcr.io/example-org/demo-api:latest" }],
      }),
    );
    expect(tagRef.ok).toBe(false);
    if (!tagRef.ok) {
      expect(tagRef.reason).toBe("manifest_invalid");
      expect(tagRef.issues).toContain("images.0.ref");
    }

    const tagAndDigestRef = parseReleaseManifest(
      makeValidManifest({
        images: [{ name: "api", ref: `ghcr.io/example-org/demo-api:v1.0.0@${DIGEST_A}` }],
      }),
    );
    expect(tagAndDigestRef.ok).toBe(false);
    if (!tagAndDigestRef.ok) expect(tagAndDigestRef.reason).toBe("manifest_invalid");

    const unknownRootKey = parseReleaseManifest(makeValidManifest({ extra_field: "unexpected" }));
    expect(unknownRootKey.ok).toBe(false);
    if (!unknownRootKey.ok) expect(unknownRootKey.reason).toBe("manifest_invalid");

    const unknownNestedKey = parseReleaseManifest(
      makeValidManifest({
        images: [{ name: "api", ref: `ghcr.io/example-org/demo-api@${DIGEST_A}`, extra: 1 }],
      }),
    );
    expect(unknownNestedKey.ok).toBe(false);
    if (!unknownNestedKey.ok) expect(unknownNestedKey.reason).toBe("manifest_invalid");

    const unsupportedPolicy = parseReleaseManifest(makeValidManifest({ policy_version: "2.0.0" }));
    expect(unsupportedPolicy.ok).toBe(false);
    if (!unsupportedPolicy.ok) {
      expect(unsupportedPolicy.reason).toBe("manifest_invalid");
      expect(unsupportedPolicy.issues).toContain("policy_version");
    }

    const v102Policy = parseReleaseManifest(makeValidManifest({ policy_version: "1.0.2" }));
    expect(v102Policy.ok).toBe(true);

    const v103Policy = parseReleaseManifest(makeValidManifest({ policy_version: "1.0.3" }));
    expect(v103Policy.ok).toBe(true);

    const v104Policy = parseReleaseManifest(makeValidManifest({ policy_version: "1.0.4" }));
    expect(v104Policy.ok).toBe(true);
  });

  it("matches effective policy 1.0.4 only when manifest policy_version is 1.0.4, while keeping 1.0.1, 1.0.2, and 1.0.3 digests intact", () => {
    const parsedPolicy = parseReleasePolicy(RELEASE_POLICY_V1_0_4_FIXTURE);
    expect(parsedPolicy.ok).toBe(true);
    if (!parsedPolicy.ok) throw new Error("expected valid v1.0.4 policy");

    const m101 = parseReleaseManifest(makeValidManifest({ policy_version: "1.0.1" }));
    expect(m101.ok).toBe(true);
    if (!m101.ok) throw new Error("expected valid 1.0.1 manifest");
    expect(computeReleaseManifestDigest(m101.manifest)).toBe(
      "sha256:39497ba5fcb69539915b8a760a9e719205ea48d7923c0f9fe30fd06fa4cddab5",
    );
    expect(manifestMatchesEffectivePolicy(m101.manifest, parsedPolicy.policy)).toBe(false);

    const m102 = parseReleaseManifest(makeValidManifest({ policy_version: "1.0.2" }));
    expect(m102.ok).toBe(true);
    if (!m102.ok) throw new Error("expected valid 1.0.2 manifest");
    expect(manifestMatchesEffectivePolicy(m102.manifest, parsedPolicy.policy)).toBe(false);

    const m103 = parseReleaseManifest(makeValidManifest({ policy_version: "1.0.3" }));
    expect(m103.ok).toBe(true);
    if (!m103.ok) throw new Error("expected valid 1.0.3 manifest");
    expect(computeReleaseManifestDigest(m103.manifest)).toBe(
      `sha256:${createHash("sha256").update(canonicalizeReleaseManifest(m103.manifest)).digest("hex")}`,
    );
    expect(manifestMatchesEffectivePolicy(m103.manifest, parsedPolicy.policy)).toBe(false);
    expect(manifestMatchesEffectivePolicy(m103.manifest, { policy_version: "1.0.3" })).toBe(false);

    const m104 = parseReleaseManifest(makeValidManifest({ policy_version: "1.0.4" }));
    expect(m104.ok).toBe(true);
    if (!m104.ok) throw new Error("expected valid 1.0.4 manifest");
    expect(manifestMatchesEffectivePolicy(m104.manifest, parsedPolicy.policy)).toBe(true);
  });

  it("5. enforces incident_id presence for emergency_hotfix and absence for release_train", () => {
    const hotfixMissingIncident = parseReleaseManifest(makeValidManifest({ kind: "emergency_hotfix" }));
    expect(hotfixMissingIncident.ok).toBe(false);
    if (!hotfixMissingIncident.ok) {
      expect(hotfixMissingIncident.reason).toBe("manifest_invalid");
      expect(hotfixMissingIncident.issues).toContain("incident_id");
    }

    const hotfixEmptyIncident = parseReleaseManifest(
      makeValidManifest({ kind: "emergency_hotfix", incident_id: "" }),
    );
    expect(hotfixEmptyIncident.ok).toBe(false);
    if (!hotfixEmptyIncident.ok) {
      expect(hotfixEmptyIncident.reason).toBe("manifest_invalid");
      expect(hotfixEmptyIncident.issues).toContain("incident_id");
    }

    const hotfixValid = parseReleaseManifest(
      makeValidManifest({ kind: "emergency_hotfix", incident_id: "INC-2026-001" }),
    );
    expect(hotfixValid.ok).toBe(true);

    const trainWithIncident = parseReleaseManifest(
      makeValidManifest({ kind: "release_train", incident_id: "INC-2026-001" }),
    );
    expect(trainWithIncident.ok).toBe(false);
    if (!trainWithIncident.ok) {
      expect(trainWithIncident.reason).toBe("manifest_invalid");
      expect(trainWithIncident.issues).toContain("incident_id");
    }
  });

  it("6. normalizes Unicode NFC and NFD strings to the same canonical JSON and digest", () => {
    const nfcRollback = "Ho\u00e0n t\u00e1c v\u1ec1 b\u1ea3n tr\u01b0\u1edbc";
    const nfdRollback = nfcRollback.normalize("NFD");
    expect(nfcRollback).not.toBe(nfdRollback);

    const mNfc = ReleaseManifestV1Schema.parse(makeValidManifest({ rollback_plan: nfcRollback }));
    const mNfd = ReleaseManifestV1Schema.parse(makeValidManifest({ rollback_plan: nfdRollback }));

    expect(canonicalizeReleaseManifest(mNfc)).toBe(canonicalizeReleaseManifest(mNfd));
    expect(computeReleaseManifestDigest(mNfc)).toBe(computeReleaseManifestDigest(mNfd));
  });

  it("7. never leaks field values in issues and caps issues at 10", () => {
    const marker = "SECRET_MARKER_DO_NOT_LEAK_998877";
    const invalidWithMarker = parseReleaseManifest(
      makeValidManifest({
        manifest_version: 2,
        project_slug: "BAD",
        release_version: "bad",
        kind: "bad",
        target_sha: "bad",
        images: [{ name: "BAD", ref: "bad:latest" }],
        pipeline_runs: [{ workflow: "", run_id: "abc" }],
        pull_requests: [-1, 0],
        migrations: ["bad_mig"],
        rollback_plan: `${marker}${"x".repeat(4001)}`,
        policy_version: "9.9.9",
      }),
    );

    expect(invalidWithMarker.ok).toBe(false);
    if (!invalidWithMarker.ok) {
      expect(invalidWithMarker.reason).toBe("manifest_invalid");
      expect(invalidWithMarker.issues.length).toBeGreaterThan(0);
      expect(invalidWithMarker.issues.length).toBeLessThanOrEqual(10);
      expect(invalidWithMarker.issues).not.toContain(marker);
      expect(JSON.stringify(invalidWithMarker.issues)).not.toContain(marker);
    }
  });

  it("rejects duplicate image names, pull_requests, migrations, and invalid bounds", () => {
    const dupImages = parseReleaseManifest(
      makeValidManifest({
        images: [
          { name: "api", ref: `ghcr.io/example-org/demo-api@${DIGEST_A}` },
          { name: "api", ref: `ghcr.io/example-org/demo-api@${DIGEST_B}` },
        ],
      }),
    );
    expect(dupImages.ok).toBe(false);

    const dupPrs = parseReleaseManifest(makeValidManifest({ pull_requests: [10, 10] }));
    expect(dupPrs.ok).toBe(false);

    const dupMigs = parseReleaseManifest(
      makeValidManifest({ migrations: ["0001_init", "0001_init"] }),
    );
    expect(dupMigs.ok).toBe(false);

    const emptyImages = parseReleaseManifest(makeValidManifest({ images: [] }));
    expect(emptyImages.ok).toBe(false);

    const emptyRuns = parseReleaseManifest(makeValidManifest({ pipeline_runs: [] }));
    expect(emptyRuns.ok).toBe(false);

    // Ensure canonicalizeReleaseManifest does not mutate input arrays
    const parsed = ReleaseManifestV1Schema.parse(makeValidManifest());
    const copyBefore = JSON.stringify(parsed);
    const _: string = canonicalizeReleaseManifest(parsed as ReleaseManifestV1);
    void _;
    expect(JSON.stringify(parsed)).toBe(copyBefore);
  });

  it("FIX-02: rejects null bytes in pipeline_runs.workflow, incident_id, and rollback_plan while accepting Vietnamese rollback_plan", () => {
    const badWorkflow = parseReleaseManifest(
      makeValidManifest({ pipeline_runs: [{ workflow: "ci\u0000build", run_id: "1002" }] }),
    );
    expect(badWorkflow.ok).toBe(false);

    const badIncident = parseReleaseManifest(
      makeValidManifest({ kind: "emergency_hotfix", incident_id: "INC-2026\u0000-001" }),
    );
    expect(badIncident.ok).toBe(false);

    const badRollback = parseReleaseManifest(
      makeValidManifest({ rollback_plan: "Hoàn tác\u0000ngay lập tức" }),
    );
    expect(badRollback.ok).toBe(false);

    const validVn = parseReleaseManifest(
      makeValidManifest({
        kind: "emergency_hotfix",
        incident_id: "INC-20261208-001",
        rollback_plan: "Hoàn tác về bản dựng trước đó và khôi phục dữ liệu an toàn.",
      }),
    );
    expect(validVn.ok).toBe(true);
  });
});
