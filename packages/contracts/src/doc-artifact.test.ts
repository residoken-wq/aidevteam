import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalizeDocArtifactManifest,
  computeDocArtifactManifestDigest,
  diffDocArtifactManifests,
  DOC_ARTIFACT_MAX_AUTHORS,
  DOC_PUBLISH_BLOCKED_REASONS,
  DocArtifactManifestSchema,
  DocPublishReadinessResultSchema,
  EvaluateDocPublishReadinessInputSchema,
  evaluateDocPublishReadiness,
  parseDocArtifactManifest,
  type DocArtifactManifest,
} from "./doc-artifact";

const VALID_SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const RELEASE_MANIFEST_DIGEST = `sha256:${"c".repeat(64)}`;
const ARTIFACT_SHA_1 = "a".repeat(64);
const ARTIFACT_SHA_2 = "b".repeat(64);
const ARTIFACT_SHA_3 = "d".repeat(64);

const AUTHOR_ID = 900000001;
const REVIEWER_ID = 900000002;
const REVIEWER_2_ID = 900000003;

function makeValidManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: 1,
    release_version: "1.2.0",
    target_sha: VALID_SHA,
    release_manifest_digest: RELEASE_MANIFEST_DIGEST,
    artifacts: [
      {
        path: "docs/release-notes.vi.md",
        kind: "release_notes",
        sha256: ARTIFACT_SHA_1,
        bytes: 1024,
        locale: "vi",
      },
      {
        path: "docs/guide.en.md",
        kind: "guide",
        sha256: ARTIFACT_SHA_2,
        bytes: 2048,
        locale: "en",
      },
    ],
    ...overrides,
  };
}

function parseOrThrow(raw: Record<string, unknown>): DocArtifactManifest {
  return DocArtifactManifestSchema.parse(raw);
}

describe("DocArtifactManifestSchema & digest (P9-05A)", () => {
  it("1. accepts a valid manifest and parses with ok=true", () => {
    const res = parseDocArtifactManifest(makeValidManifest());
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("expected valid manifest");
    expect(res.manifest.schema_version).toBe(1);
    expect(res.manifest.artifacts).toHaveLength(2);
  });

  it("2. produces the exact same digest regardless of artifact array order or key order", () => {
    const mA = parseOrThrow(makeValidManifest());
    const mB = parseOrThrow({
      artifacts: [
        {
          locale: "en",
          bytes: 2048,
          sha256: ARTIFACT_SHA_2,
          kind: "guide",
          path: "docs/guide.en.md",
        },
        {
          locale: "vi",
          bytes: 1024,
          sha256: ARTIFACT_SHA_1,
          kind: "release_notes",
          path: "docs/release-notes.vi.md",
        },
      ],
      release_manifest_digest: RELEASE_MANIFEST_DIGEST,
      target_sha: VALID_SHA,
      release_version: "1.2.0",
      schema_version: 1,
    });

    const copyBefore = JSON.stringify(mA);
    expect(canonicalizeDocArtifactManifest(mA)).toBe(canonicalizeDocArtifactManifest(mB));
    expect(computeDocArtifactManifestDigest(mA)).toBe(computeDocArtifactManifestDigest(mB));
    // Must not mutate input array order
    expect(JSON.stringify(mA)).toBe(copyBefore);
  });

  it("3. matches independent node:crypto SHA-256 over canonical JSON", () => {
    const manifest = parseOrThrow(makeValidManifest());
    const canonical = canonicalizeDocArtifactManifest(manifest);
    const expected = `sha256:${createHash("sha256").update(canonical, "utf8").digest("hex")}`;
    expect(computeDocArtifactManifestDigest(manifest)).toBe(expected);
  });

  it("4. changes digest when a single hex char changes in artifact sha256 or target_sha", () => {
    const base = parseOrThrow(makeValidManifest());
    const baseDigest = computeDocArtifactManifestDigest(base);

    const changedArtifactSha = parseOrThrow(
      makeValidManifest({
        artifacts: [
          {
            path: "docs/release-notes.vi.md",
            kind: "release_notes",
            sha256: `${"a".repeat(63)}f`,
            bytes: 1024,
            locale: "vi",
          },
          {
            path: "docs/guide.en.md",
            kind: "guide",
            sha256: ARTIFACT_SHA_2,
            bytes: 2048,
            locale: "en",
          },
        ],
      }),
    );
    expect(computeDocArtifactManifestDigest(changedArtifactSha)).not.toBe(baseDigest);

    const changedTargetSha = parseOrThrow(makeValidManifest({ target_sha: OTHER_SHA }));
    expect(computeDocArtifactManifestDigest(changedTargetSha)).not.toBe(baseDigest);
  });

  it("5. rejects path traversal '..', leading '/', trailing '/', '//', and '.' segments", () => {
    const badPaths = [
      "../secret.md",
      "docs/../secret.md",
      "docs/..",
      "foo..bar.md",
      "/docs/guide.md",
      "docs/guide.md/",
      "docs//guide.md",
      "./docs/guide.md",
      "docs/./guide.md",
      ".",
    ];
    for (const badPath of badPaths) {
      const res = parseDocArtifactManifest(
        makeValidManifest({
          artifacts: [
            {
              path: badPath,
              kind: "guide",
              sha256: ARTIFACT_SHA_1,
              bytes: 100,
              locale: "en",
            },
          ],
        }),
      );
      expect(res.ok).toBe(false);
    }
  });

  it("6. rejects disallowed characters in artifact path (spaces, backslash, unicode, query chars)", () => {
    const badPaths = [
      "docs/release notes.md",
      "docs\\guide.md",
      "docs/tài-liệu.md",
      "docs/guide.md?v=1",
      "docs/guide.md#sec",
    ];
    for (const badPath of badPaths) {
      const res = parseDocArtifactManifest(
        makeValidManifest({
          artifacts: [
            {
              path: badPath,
              kind: "guide",
              sha256: ARTIFACT_SHA_1,
              bytes: 100,
              locale: "en",
            },
          ],
        }),
      );
      expect(res.ok).toBe(false);
    }
  });

  it("7. rejects duplicate artifact paths", () => {
    const res = parseDocArtifactManifest(
      makeValidManifest({
        artifacts: [
          {
            path: "docs/guide.en.md",
            kind: "guide",
            sha256: ARTIFACT_SHA_1,
            bytes: 100,
            locale: "en",
          },
          {
            path: "docs/guide.en.md",
            kind: "faq",
            sha256: ARTIFACT_SHA_2,
            bytes: 200,
            locale: "en",
          },
        ],
      }),
    );
    expect(res.ok).toBe(false);
  });

  it("8. rejects null byte (\\u0000) across manifest and review fields", () => {
    expect(
      parseDocArtifactManifest(
        makeValidManifest({ release_version: "1.2.0\u0000" }),
      ).ok,
    ).toBe(false);
    expect(
      parseDocArtifactManifest(
        makeValidManifest({ target_sha: `${VALID_SHA.slice(0, 39)}\u0000` }),
      ).ok,
    ).toBe(false);
    expect(
      parseDocArtifactManifest(
        makeValidManifest({
          artifacts: [
            {
              path: "docs/guide\u0000.md",
              kind: "guide",
              sha256: ARTIFACT_SHA_1,
              bytes: 100,
              locale: "en",
            },
          ],
        }),
      ).ok,
    ).toBe(false);

    const validManifest = parseOrThrow(makeValidManifest());
    const validDigest = computeDocArtifactManifestDigest(validManifest);
    expect(() =>
      evaluateDocPublishReadiness({
        manifest: validManifest,
        reviews: [
          {
            reviewer_github_user_id: REVIEWER_ID,
            manifest_digest: `${validDigest}\u0000`,
            decision: "approve",
            reviewed_at: "2026-12-09T01:00:00Z",
          },
        ],
        author_github_user_ids: [AUTHOR_ID],
        deployed: { version: "1.2.0", target_sha: VALID_SHA },
      }),
    ).toThrow();
    expect(() =>
      evaluateDocPublishReadiness({
        manifest: validManifest,
        reviews: [
          {
            reviewer_github_user_id: REVIEWER_ID,
            manifest_digest: validDigest,
            decision: "approve",
            reviewed_at: "2026-12-09T01:00:00Z\u0000",
          },
        ],
        author_github_user_ids: [AUTHOR_ID],
        deployed: { version: "1.2.0", target_sha: VALID_SHA },
      }),
    ).toThrow();
  });

  it("9. enforces strict bounds on schema_version, artifacts count (1..200), bytes (>=1), kind, locale, and unknown keys", () => {
    expect(parseDocArtifactManifest(makeValidManifest({ schema_version: 2 })).ok).toBe(false);
    expect(parseDocArtifactManifest(makeValidManifest({ artifacts: [] })).ok).toBe(false);
    expect(parseDocArtifactManifest(makeValidManifest({ extra_key: true })).ok).toBe(false);
    expect(parseDocArtifactManifest(makeValidManifest({ release_version: "v1.2.0" })).ok).toBe(false);

    const tooMany = Array.from({ length: 201 }, (_, i) => ({
      path: `docs/file-${i}.md`,
      kind: "guide",
      sha256: ARTIFACT_SHA_1,
      bytes: 10,
      locale: "en",
    }));
    expect(parseDocArtifactManifest(makeValidManifest({ artifacts: tooMany })).ok).toBe(false);

    const zeroBytes = parseDocArtifactManifest(
      makeValidManifest({
        artifacts: [
          {
            path: "docs/empty.md",
            kind: "guide",
            sha256: ARTIFACT_SHA_1,
            bytes: 0,
            locale: "vi",
          },
        ],
      }),
    );
    expect(zeroBytes.ok).toBe(false);
  });

  it("10. supports all valid artifact kinds (release_notes|changelog|faq|guide|screenshot|video) and locales (vi|en)", () => {
    const kinds = ["release_notes", "changelog", "faq", "guide", "screenshot", "video"] as const;
    const artifacts = kinds.map((kind, i) => ({
      path: `assets/item-${i}.dat`,
      kind,
      sha256: ARTIFACT_SHA_1,
      bytes: 1 + i,
      locale: i % 2 === 0 ? "vi" : "en",
    }));
    const res = parseDocArtifactManifest(makeValidManifest({ artifacts }));
    expect(res.ok).toBe(true);
  });
});

describe("evaluateDocPublishReadiness (P9-05A)", () => {
  const manifest = parseOrThrow(makeValidManifest());
  const currentDigest = computeDocArtifactManifestDigest(manifest);
  const oldDigest = `sha256:${"9".repeat(64)}`;

  it("11. returns ready=true and requiresHuman=true when non-author approved current digest and version+sha deployed", () => {
    const res = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });

    expect(res).toEqual({
      ready: true,
      blocked: [],
      overrides: [],
      requiresHuman: true,
    });
  });

  it("12. blocks with review_missing when there are no reviews", () => {
    const res = evaluateDocPublishReadiness({
      manifest,
      reviews: [],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });

    expect(res.ready).toBe(false);
    expect(res.requiresHuman).toBe(true);
    expect(res.blocked).toEqual(["review_missing"]);
  });

  it("13. blocks with review_for_stale_digest when approve is only for an older digest", () => {
    const res = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: oldDigest,
          decision: "approve",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });

    expect(res.ready).toBe(false);
    expect(res.requiresHuman).toBe(true);
    expect(res.blocked).toEqual(["review_for_stale_digest"]);
  });

  it("14. becomes ready=true when stale approve exists alongside a fresh non-author approve for current digest", () => {
    const res = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: oldDigest,
          decision: "approve",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
        {
          id: 2,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-09T01:10:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });

    expect(res).toEqual({
      ready: true,
      blocked: [],
      overrides: [],
      requiresHuman: true,
    });
  });

  it("15. blocks with self_review_only when all current approvals come from authors", () => {
    const res = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: AUTHOR_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });

    expect(res.ready).toBe(false);
    expect(res.requiresHuman).toBe(true);
    expect(res.blocked).toEqual(["self_review_only"]);
  });

  it("16. allows publish when an author approved AND a non-author also approved current digest", () => {
    const res = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: AUTHOR_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
        {
          id: 2,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-09T01:05:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });

    expect(res.ready).toBe(true);
    expect(res.blocked).toEqual([]);
    expect(res.requiresHuman).toBe(true);
  });

  it("17. blocks with changes_requested_latest when latest review (by reviewed_at, then id) of any reviewer is request_changes", () => {
    // Same reviewer approves first, then requests changes later -> request_changes wins
    const sameReviewerLaterReq = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
        {
          id: 2,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "request_changes",
          reviewed_at: "2026-12-09T01:05:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });
    expect(sameReviewerLaterReq.ready).toBe(false);
    expect(sameReviewerLaterReq.requiresHuman).toBe(true);
    expect(sameReviewerLaterReq.blocked).toContain("changes_requested_latest");

    // Equal reviewed_at timestamp: higher id wins (id=20 request_changes beats id=10 approve)
    const tieBreakById = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 20,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "request_changes",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
        {
          id: 10,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });
    expect(tieBreakById.ready).toBe(false);
    expect(tieBreakById.blocked).toContain("changes_requested_latest");

    // Reviewer 2 requests changes at 01:00, Reviewer 1 approves at 01:05 -> Reviewer 2's latest is still request_changes
    const otherReviewerBlocks = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: REVIEWER_2_ID,
          manifest_digest: currentDigest,
          decision: "request_changes",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
        {
          id: 2,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-09T01:05:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });
    expect(otherReviewerBlocks.ready).toBe(false);
    expect(otherReviewerBlocks.blocked).toEqual(["changes_requested_latest"]);
  });

  it("18. allows publish when a reviewer resolves their earlier request_changes with a newer approve", () => {
    const res = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 10,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "request_changes",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
        {
          id: 11,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });

    expect(res).toEqual({
      ready: true,
      blocked: [],
      overrides: [],
      requiresHuman: true,
    });
  });

  it("19. blocks with version_not_deployed when deployed is null or version mismatches", () => {
    const notDeployed = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      deployed: null,
    });
    expect(notDeployed.ready).toBe(false);
    expect(notDeployed.requiresHuman).toBe(true);
    expect(notDeployed.blocked).toEqual(["version_not_deployed"]);

    const wrongVersion = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.1.0", target_sha: VALID_SHA },
    });
    expect(wrongVersion.ready).toBe(false);
    expect(wrongVersion.blocked).toEqual(["version_not_deployed"]);
  });

  it("20. blocks with target_sha_mismatch when deployed version matches but target_sha differs", () => {
    const res = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.2.0", target_sha: OTHER_SHA },
    });

    expect(res.ready).toBe(false);
    expect(res.requiresHuman).toBe(true);
    expect(res.blocked).toEqual(["target_sha_mismatch"]);
  });

  it("21. is completely deterministic regardless of review input order and timezone format", () => {
    const reviewA = {
      id: 1,
      reviewer_github_user_id: REVIEWER_ID,
      manifest_digest: currentDigest,
      decision: "approve" as const,
      reviewed_at: "2026-12-09T08:00:00+07:00", // 01:00:00Z
    };
    const reviewB = {
      id: 2,
      reviewer_github_user_id: REVIEWER_2_ID,
      manifest_digest: currentDigest,
      decision: "request_changes" as const,
      reviewed_at: "2026-12-09T01:05:00Z",
    };

    const res1 = evaluateDocPublishReadiness({
      manifest,
      reviews: [reviewA, reviewB],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });
    const res2 = evaluateDocPublishReadiness({
      manifest,
      reviews: [reviewB, reviewA],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });

    expect(res1).toEqual(res2);
    expect(res1.requiresHuman).toBe(true);
    expect(res1.blocked.every((code) => DOC_PUBLISH_BLOCKED_REASONS.includes(code))).toBe(true);
  });
});

describe("diffDocArtifactManifests (P9-05A)", () => {
  it("22. detects added, removed, and sha-changed paths and proves any edit changes digest to invalidate old review", () => {
    const manifestA = parseOrThrow(makeValidManifest());
    const digestA = computeDocArtifactManifestDigest(manifestA);

    const manifestB = parseOrThrow(
      makeValidManifest({
        artifacts: [
          {
            path: "docs/release-notes.vi.md",
            kind: "release_notes",
            sha256: ARTIFACT_SHA_3, // changed sha
            bytes: 1030,
            locale: "vi",
          },
          {
            path: "docs/faq.vi.md", // added
            kind: "faq",
            sha256: ARTIFACT_SHA_2,
            bytes: 512,
            locale: "vi",
          },
          // docs/guide.en.md removed
        ],
      }),
    );
    const digestB = computeDocArtifactManifestDigest(manifestB);

    const diff = diffDocArtifactManifests(manifestA, manifestB);
    expect(diff.added).toEqual(["docs/faq.vi.md"]);
    expect(diff.removed).toEqual(["docs/guide.en.md"]);
    expect(diff.changed).toEqual([
      {
        path: "docs/release-notes.vi.md",
        before_sha256: ARTIFACT_SHA_1,
        after_sha256: ARTIFACT_SHA_3,
      },
    ]);
    expect(diff.digest_changed).toBe(true);
    expect(diff.before_digest).toBe(digestA);
    expect(diff.after_digest).toBe(digestB);

    // Proves old review for manifestA becomes review_for_stale_digest for manifestB
    const readiness = evaluateDocPublishReadiness({
      manifest: manifestB,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: digestA,
          decision: "approve",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });
    expect(readiness.ready).toBe(false);
    expect(readiness.blocked).toEqual(["review_for_stale_digest"]);
  });

  it("23. reports empty diff when two manifests differ only in artifact array ordering", () => {
    const manifestA = parseOrThrow(makeValidManifest());
    const manifestB = parseOrThrow(
      makeValidManifest({
        artifacts: [...(makeValidManifest().artifacts as unknown[])].reverse(),
      }),
    );

    const diff = diffDocArtifactManifests(manifestA, manifestB);
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(diff.changed).toEqual([]);
    expect(diff.metadata_changed).toBe(false);
    expect(diff.digest_changed).toBe(false);
    expect(diff.before_digest).toBe(diff.after_digest);
  });

  it("24. reports metadata_changed and digest_changed when version or bytes change without path/sha change", () => {
    const manifestA = parseOrThrow(makeValidManifest());
    const manifestB = parseOrThrow(makeValidManifest({ release_version: "1.2.1" }));

    const diff = diffDocArtifactManifests(manifestA, manifestB);
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(diff.changed).toEqual([]);
    expect(diff.metadata_changed).toBe(true);
    expect(diff.digest_changed).toBe(true);
  });

  it("25. never leaks field values in parseDocArtifactManifest issues and reports both version_not_deployed and target_sha_mismatch when both differ", () => {
    const marker = "SECRET_MARKER_DO_NOT_LEAK_12345";
    const invalid = parseDocArtifactManifest(
      makeValidManifest({
        release_version: marker,
        target_sha: marker,
      }),
    );
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.issues.length).toBeGreaterThan(0);
      expect(invalid.issues.length).toBeLessThanOrEqual(10);
      expect(JSON.stringify(invalid.issues)).not.toContain(marker);
    }

    const valid = parseOrThrow(makeValidManifest());
    const digest = computeDocArtifactManifestDigest(valid);
    const res = evaluateDocPublishReadiness({
      manifest: valid,
      reviews: [
        {
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: digest,
          decision: "approve",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.1.0", target_sha: OTHER_SHA },
    });
    expect(res.ready).toBe(false);
    expect(res.blocked).toEqual(["version_not_deployed", "target_sha_mismatch"]);
  });
});

describe("evaluateDocPublishReadiness D-2026-12-20-14 eligibility & self-review exception (P9-05B)", () => {
  const manifest = parseOrThrow(makeValidManifest());
  const currentDigest = computeDocArtifactManifestDigest(manifest);
  const oldDigest = `sha256:${"9".repeat(64)}`;
  const INELIGIBLE_USER_ID = 900000004;
  const OVERRIDE_APPROVER_ID = 900000005;
  const VALID_EXCEPTION = {
    enabled: true as const,
    approved_by_github_user_id: OVERRIDE_APPROVER_ID,
    reason: "Solo author emergency hotfix documentation approved by Owner override",
    recorded_at: "2026-12-20T10:00:00Z",
  };

  it("26. keeps DOC_PUBLISH_BLOCKED_REASONS legacy order and appends new codes at the end", () => {
    expect(DOC_PUBLISH_BLOCKED_REASONS).toEqual([
      "review_missing",
      "review_for_stale_digest",
      "self_review_only",
      "changes_requested_latest",
      "version_not_deployed",
      "target_sha_mismatch",
      "reviewer_not_eligible",
      "self_review_exception_invalid",
    ]);
  });

  it("27. matches legacy behavior when optional fields are omitted (with overrides: [])", () => {
    const res = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-09T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });

    expect(res).toEqual({
      ready: true,
      blocked: [],
      overrides: [],
      requiresHuman: true,
    });
    expect(DocPublishReadinessResultSchema.parse(res)).toEqual(res);
  });

  it("28. blocks with reviewer_not_eligible (not review_missing) when approval comes from outside eligible list", () => {
    const res = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: INELIGIBLE_USER_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-20T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      eligible_reviewer_github_user_ids: [REVIEWER_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });

    expect(res).toEqual({
      ready: false,
      blocked: ["reviewer_not_eligible"],
      overrides: [],
      requiresHuman: true,
    });
  });

  it("29. fails closed with reviewer_not_eligible when eligible_reviewer_github_user_ids is empty", () => {
    const res = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-20T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      eligible_reviewer_github_user_ids: [],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });

    expect(res).toEqual({
      ready: false,
      blocked: ["reviewer_not_eligible"],
      overrides: [],
      requiresHuman: true,
    });
  });

  it("30. becomes ready when one eligible non-author approval and one ineligible approval exist", () => {
    const res = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: INELIGIBLE_USER_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-20T01:00:00Z",
        },
        {
          id: 2,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-20T01:05:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      eligible_reviewer_github_user_ids: [REVIEWER_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });

    expect(res).toEqual({
      ready: true,
      blocked: [],
      overrides: [],
      requiresHuman: true,
    });
  });

  it("31. blocks with self_review_only when author self-approves without exception (including when self_review_exception is null)", () => {
    const resOmitted = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: AUTHOR_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-20T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      eligible_reviewer_github_user_ids: [AUTHOR_ID, OVERRIDE_APPROVER_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });
    expect(resOmitted).toEqual({
      ready: false,
      blocked: ["self_review_only"],
      overrides: [],
      requiresHuman: true,
    });

    const resNull = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: AUTHOR_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-20T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      eligible_reviewer_github_user_ids: [AUTHOR_ID, OVERRIDE_APPROVER_ID],
      self_review_exception: null,
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });
    expect(resNull).toEqual({
      ready: false,
      blocked: ["self_review_only"],
      overrides: [],
      requiresHuman: true,
    });
  });

  it("32. waives self_review_only and records overrides when author self-approves with a valid exception", () => {
    const res = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: AUTHOR_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-20T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      eligible_reviewer_github_user_ids: [AUTHOR_ID, OVERRIDE_APPROVER_ID],
      self_review_exception: VALID_EXCEPTION,
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });

    expect(res).toEqual({
      ready: true,
      blocked: [],
      overrides: ["self_review_exception"],
      requiresHuman: true,
    });
  });

  it("33. keeps self_review_only and adds self_review_exception_invalid when exception is approved by an author", () => {
    const res = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: AUTHOR_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-20T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      eligible_reviewer_github_user_ids: [AUTHOR_ID, OVERRIDE_APPROVER_ID],
      self_review_exception: {
        ...VALID_EXCEPTION,
        approved_by_github_user_id: AUTHOR_ID,
      },
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });

    expect(res).toEqual({
      ready: false,
      blocked: ["self_review_only", "self_review_exception_invalid"],
      overrides: [],
      requiresHuman: true,
    });
  });

  it("34. keeps self_review_only and adds self_review_exception_invalid when exception approver is not in eligible list", () => {
    const res = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: AUTHOR_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-20T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      eligible_reviewer_github_user_ids: [AUTHOR_ID, REVIEWER_ID],
      self_review_exception: {
        ...VALID_EXCEPTION,
        approved_by_github_user_id: INELIGIBLE_USER_ID,
      },
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });

    expect(res).toEqual({
      ready: false,
      blocked: ["self_review_only", "self_review_exception_invalid"],
      overrides: [],
      requiresHuman: true,
    });
  });

  it("35. never allows self_review_exception to waive changes_requested_latest, version_not_deployed, review_for_stale_digest, review_missing, reviewer_not_eligible, or target_sha_mismatch", () => {
    // 1) changes_requested_latest
    const changesRequested = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: AUTHOR_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-20T01:00:00Z",
        },
        {
          id: 2,
          reviewer_github_user_id: REVIEWER_ID,
          manifest_digest: currentDigest,
          decision: "request_changes",
          reviewed_at: "2026-12-20T01:05:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      eligible_reviewer_github_user_ids: [AUTHOR_ID, OVERRIDE_APPROVER_ID],
      self_review_exception: VALID_EXCEPTION,
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });
    expect(changesRequested.ready).toBe(false);
    expect(changesRequested.blocked).toEqual(["changes_requested_latest"]);
    expect(changesRequested.overrides).toEqual(["self_review_exception"]);
    expect(changesRequested.requiresHuman).toBe(true);

    // 2) version_not_deployed
    const notDeployed = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: AUTHOR_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-20T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      eligible_reviewer_github_user_ids: [AUTHOR_ID, OVERRIDE_APPROVER_ID],
      self_review_exception: VALID_EXCEPTION,
      deployed: null,
    });
    expect(notDeployed.ready).toBe(false);
    expect(notDeployed.blocked).toEqual(["version_not_deployed"]);
    expect(notDeployed.overrides).toEqual(["self_review_exception"]);

    // 3) review_for_stale_digest
    const staleDigest = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: AUTHOR_ID,
          manifest_digest: oldDigest,
          decision: "approve",
          reviewed_at: "2026-12-20T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      eligible_reviewer_github_user_ids: [AUTHOR_ID, OVERRIDE_APPROVER_ID],
      self_review_exception: VALID_EXCEPTION,
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });
    expect(staleDigest.ready).toBe(false);
    expect(staleDigest.blocked).toEqual(["review_for_stale_digest"]);
    expect(staleDigest.overrides).toEqual([]);

    // 4) review_missing
    const reviewMissing = evaluateDocPublishReadiness({
      manifest,
      reviews: [],
      author_github_user_ids: [AUTHOR_ID],
      eligible_reviewer_github_user_ids: [AUTHOR_ID, OVERRIDE_APPROVER_ID],
      self_review_exception: VALID_EXCEPTION,
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });
    expect(reviewMissing.ready).toBe(false);
    expect(reviewMissing.blocked).toEqual(["review_missing"]);
    expect(reviewMissing.overrides).toEqual([]);

    // 5) reviewer_not_eligible
    const notEligible = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: INELIGIBLE_USER_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-20T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      eligible_reviewer_github_user_ids: [OVERRIDE_APPROVER_ID],
      self_review_exception: VALID_EXCEPTION,
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    });
    expect(notEligible.ready).toBe(false);
    expect(notEligible.blocked).toEqual(["reviewer_not_eligible"]);
    expect(notEligible.overrides).toEqual([]);

    // 6) target_sha_mismatch
    const shaMismatch = evaluateDocPublishReadiness({
      manifest,
      reviews: [
        {
          id: 1,
          reviewer_github_user_id: AUTHOR_ID,
          manifest_digest: currentDigest,
          decision: "approve",
          reviewed_at: "2026-12-20T01:00:00Z",
        },
      ],
      author_github_user_ids: [AUTHOR_ID],
      eligible_reviewer_github_user_ids: [AUTHOR_ID, OVERRIDE_APPROVER_ID],
      self_review_exception: VALID_EXCEPTION,
      deployed: { version: "1.2.0", target_sha: OTHER_SHA },
    });
    expect(shaMismatch.ready).toBe(false);
    expect(shaMismatch.blocked).toEqual(["target_sha_mismatch"]);
    expect(shaMismatch.overrides).toEqual(["self_review_exception"]);
  });

  it("36. rejects invalid self_review_exception and eligible_reviewer_github_user_ids schemas (fail closed)", () => {
    const baseInput = {
      manifest,
      reviews: [],
      author_github_user_ids: [AUTHOR_ID],
      deployed: { version: "1.2.0", target_sha: VALID_SHA },
    };

    // reason shorter than 10 chars (including whitespace-only padding)
    expect(
      EvaluateDocPublishReadinessInputSchema.safeParse({
        ...baseInput,
        self_review_exception: { ...VALID_EXCEPTION, reason: "too short" },
      }).success,
    ).toBe(false);
    expect(
      EvaluateDocPublishReadinessInputSchema.safeParse({
        ...baseInput,
        self_review_exception: { ...VALID_EXCEPTION, reason: "          " },
      }).success,
    ).toBe(false);

    // reason longer than 500 chars
    expect(
      EvaluateDocPublishReadinessInputSchema.safeParse({
        ...baseInput,
        self_review_exception: { ...VALID_EXCEPTION, reason: "x".repeat(501) },
      }).success,
    ).toBe(false);

    // null byte in reason or recorded_at
    expect(
      EvaluateDocPublishReadinessInputSchema.safeParse({
        ...baseInput,
        self_review_exception: { ...VALID_EXCEPTION, reason: "valid reason\u0000text" },
      }).success,
    ).toBe(false);
    expect(
      EvaluateDocPublishReadinessInputSchema.safeParse({
        ...baseInput,
        self_review_exception: {
          ...VALID_EXCEPTION,
          recorded_at: "2026-12-20T10:00:00Z\u0000",
        },
      }).success,
    ).toBe(false);

    // enabled: false
    expect(
      EvaluateDocPublishReadinessInputSchema.safeParse({
        ...baseInput,
        self_review_exception: { ...VALID_EXCEPTION, enabled: false },
      }).success,
    ).toBe(false);

    // extra key (strict)
    expect(
      EvaluateDocPublishReadinessInputSchema.safeParse({
        ...baseInput,
        self_review_exception: { ...VALID_EXCEPTION, extra_key: "nope" },
      }).success,
    ).toBe(false);

    // invalid recorded_at or approved_by_github_user_id
    expect(
      EvaluateDocPublishReadinessInputSchema.safeParse({
        ...baseInput,
        self_review_exception: { ...VALID_EXCEPTION, recorded_at: "2026-12-20" },
      }).success,
    ).toBe(false);
    expect(
      EvaluateDocPublishReadinessInputSchema.safeParse({
        ...baseInput,
        self_review_exception: { ...VALID_EXCEPTION, approved_by_github_user_id: 0 },
      }).success,
    ).toBe(false);

    // eligible_reviewer_github_user_ids max bound and positive int check
    const tooManyEligible = Array.from(
      { length: DOC_ARTIFACT_MAX_AUTHORS + 1 },
      (_, i) => 900000100 + i,
    );
    expect(
      EvaluateDocPublishReadinessInputSchema.safeParse({
        ...baseInput,
        eligible_reviewer_github_user_ids: tooManyEligible,
      }).success,
    ).toBe(false);
    expect(
      EvaluateDocPublishReadinessInputSchema.safeParse({
        ...baseInput,
        eligible_reviewer_github_user_ids: [-1],
      }).success,
    ).toBe(false);

    // valid self_review_exception and null are accepted
    expect(
      EvaluateDocPublishReadinessInputSchema.safeParse({
        ...baseInput,
        self_review_exception: VALID_EXCEPTION,
      }).success,
    ).toBe(true);
    expect(
      EvaluateDocPublishReadinessInputSchema.safeParse({
        ...baseInput,
        self_review_exception: null,
      }).success,
    ).toBe(true);
  });
});
