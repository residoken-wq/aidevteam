import type { INestApplication } from "@nestjs/common";
import { DOCS_DRAFT_MODEL, DOCS_DRAFT_STATUS_BANNER } from "@aidevteam/contracts";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import type { DocsDeploymentEvidenceSource } from "../../src/docs/docs-draft.service";
import { testConfig } from "../helpers";

/**
 * P9-05C: digest-bound reviews, no self-approval (D-2026-12-31-11) and immutable publications.
 * Drafts are inserted directly: DOCS_DRAFT_ENABLED stays off and no provider is called.
 */
const ORIGIN = "https://cc.example.com";
const SLUG = "docs-pub-a";
const SHA = "a".repeat(40);
const MANIFEST = `sha256:${"c".repeat(64)}`;
const CONTENT_MARKER = "FAKE_DOC_CONTENT_MARKER";

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("unused in tests");
  },
};

const USERS = {
  author: [900000401, "org_admin"],
  editor: [900000402, "org_admin"],
  reviewer: [900000403, "maintainer"],
  publisher: [900000404, "org_admin"],
} as const;
type Who = keyof typeof USERS;

function testDbPool(): Pool {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  return createPool(url, { max: 10 });
}

describe("Docs publications (P9-05C)", { timeout: 60_000 }, () => {
  let pool: Pool;
  let app: INestApplication;
  let orgId = "";
  let projectId = "";
  const ids = {} as Record<Who, string>;
  const tokens = {} as Record<Who, string>;
  let evidence: DocsDeploymentEvidenceSource | null = null;

  const deployed: DocsDeploymentEvidenceSource = async (q) => ({
    version: q.releaseVersion,
    target_sha: q.targetSha,
  });

  const content = (summary = CONTENT_MARKER) => ({
    statusBanner: DOCS_DRAFT_STATUS_BANNER,
    releaseNotes: { title: "Release", summary, highlights: [], knownIssues: [], rollbackNotes: "" },
    faqEntries: [],
    userDocChanges: [],
  });

  async function insertDraft(
    o: { version?: string; sha?: string; state?: string; manifest?: string | null } = {},
  ): Promise<string> {
    const r = await pool.query<{ id: string }>(
      `INSERT INTO docs_drafts (org_id, project_id, release_version, target_sha, state, content, model,
                                created_by, release_manifest_digest)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9) RETURNING id`,
      [
        orgId,
        projectId,
        o.version ?? "1.0.0",
        o.sha ?? SHA,
        o.state ?? "DRAFT",
        JSON.stringify(content()),
        DOCS_DRAFT_MODEL,
        ids.author,
        o.manifest === undefined ? MANIFEST : o.manifest,
      ],
    );
    return r.rows[0]!.id;
  }

  /** There is no edit endpoint yet; this is what one would write. */
  const edit = (id: string, editor: Who, summary: string) =>
    pool.query(
      `UPDATE docs_drafts SET content = $2::jsonb, editor_user_ids = array_append(editor_user_ids, $3::uuid)
        WHERE id = $1`,
      [id, JSON.stringify(content(summary)), ids[editor]],
    );

  const cookie = (who: Who) => `${SESSION_COOKIE}=${tokens[who]}`;
  const get = async (id: string, who: Who = "reviewer", target = app) =>
    (
      await request(target.getHttpServer())
        .get(`/projects/${SLUG}/docs-drafts/${id}`)
        .set("Cookie", cookie(who))
        .expect(200)
    ).body;
  const post = (id: string, action: "review" | "publish", who: Who, body: object = {}, target = app) =>
    request(target.getHttpServer())
      .post(`/projects/${SLUG}/docs-drafts/${id}/${action}`)
      .set("Origin", ORIGIN)
      .set("Cookie", cookie(who))
      .send(body);
  const review = async (id: string, who: Who = "reviewer") =>
    post(id, "review", who, { contentDigest: (await get(id)).contentDigest });

  const rejected = async (id: string) =>
    (
      await pool.query<{ metadata: Record<string, unknown> }>(
        "SELECT metadata FROM audit_events WHERE action = 'docs_draft.rejected' AND target_id = $1",
        [id],
      )
    ).rows.map((r) => r.metadata);
  const stateOf = async (id: string) =>
    (await pool.query<{ state: string }>("SELECT state FROM docs_drafts WHERE id = $1", [id])).rows[0]!.state;
  const publicationCount = async () => (await pool.query("SELECT 1 FROM docs_publications")).rowCount;

  beforeAll(async () => {
    pool = testDbPool();
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });
    orgId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;

    for (const [who, [ghId, role]] of Object.entries(USERS) as Array<[Who, (typeof USERS)[Who]]>) {
      await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake')", [ghId]);
      ids[who] = (
        await pool.query<{ id: string }>(
          "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) RETURNING id",
          [ghId, `test-${who}`],
        )
      ).rows[0]!.id;
      await grantRole(pool, ghId, "org-test-a", role);
      tokens[who] = randomBytes(32).toString("base64url");
      await pool.query(
        "INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')",
        [ids[who], createHash("sha256").update(tokens[who]).digest()],
      );
    }

    projectId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, $2, 'Docs Pub A') RETURNING id",
        [orgId, SLUG],
      )
    ).rows[0]!.id;
    await pool.query(
      `INSERT INTO release_manifests (org_id, project_id, release_version, target_sha, kind, digest,
                                      canonical_json, created_by_github_user_id)
       VALUES ($1, $2, '1.0.0', $3, 'release_train', $4, '{}', 900000401)`,
      [orgId, projectId, SHA, MANIFEST],
    );

    app = await createApp({
      pool,
      config: testConfig({ docsDraft: { enabled: false, maxTokens: 4096 } }),
      githubClient: noGithub,
      docsDraftOptions: { deploymentEvidence: async (q, db) => (evidence ? evidence(q, db) : null) },
    });
    await app.init();
  });

  beforeEach(async () => {
    evidence = deployed;
    await pool.query("ALTER TABLE docs_publications DISABLE TRIGGER USER");
    await pool.query("DELETE FROM docs_publications");
    await pool.query("ALTER TABLE docs_publications ENABLE TRIGGER USER");
    await pool.query("DELETE FROM docs_drafts");
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  it("publishes a reviewed document as an immutable, versioned record", async () => {
    const id = await insertDraft();
    const draft = await get(id);
    expect(draft).toMatchObject({
      releaseManifestDigest: MANIFEST,
      review: null,
      publication: null,
      publishBlocked: ["review_missing"],
      authors: [{ githubUserId: 900000401, githubLogin: "test-author" }],
    });

    const reviewed = await review(id);
    expect(reviewed.status).toBe(200);
    expect(reviewed.body).toMatchObject({
      state: "REVIEWED",
      publishBlocked: [],
      review: { contentDigest: draft.contentDigest, current: true, reviewer: { githubUserId: 900000403 } },
    });

    const published = await post(id, "publish", "publisher");
    expect(published.status).toBe(200);
    expect(published.body).toMatchObject({
      state: "PUBLISHED",
      publishBlocked: null,
      publication: {
        version: 1,
        contentDigest: draft.contentDigest,
        releaseManifestDigest: MANIFEST,
        targetSha: SHA,
        reviewer: { githubUserId: 900000403 },
        publisher: { githubUserId: 900000404 },
      },
    });

    // Neither the record nor the document behind it can change, even with direct SQL.
    for (const sql of [
      "UPDATE docs_publications SET version = 9 WHERE draft_id = $1",
      "DELETE FROM docs_publications WHERE draft_id = $1",
      "UPDATE docs_drafts SET content = '{}'::jsonb WHERE id = $1",
      "UPDATE docs_drafts SET state = 'DRAFT' WHERE id = $1",
      "DELETE FROM docs_drafts WHERE id = $1",
    ]) {
      await expect(pool.query(sql, [id]), sql).rejects.toThrow();
    }
    expect((await get(id)).contentDigest).toBe(draft.contentDigest);

    // A second document of the same release gets the next version.
    const second = await insertDraft();
    await review(second);
    expect((await post(second, "publish", "publisher")).body.publication.version).toBe(2);
  });

  it("gives concurrent publications of one release different versions and one draft a single record", async () => {
    const [a, b] = [await insertDraft(), await insertDraft()];
    await review(a);
    await review(b);
    const results = await Promise.all(
      [a, b, a, b].map((id) => post(id, "publish", "publisher")),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 409, 409]);
    for (const r of results.filter((x) => x.status === 409)) {
      expect(r.body.message).toBe("docs_draft_already_published");
    }
    const versions = await pool.query<{ version: number }>(
      "SELECT version FROM docs_publications ORDER BY version",
    );
    expect(versions.rows.map((r) => r.version)).toEqual([1, 2]);
  });

  it("refuses a review by the author", async () => {
    const id = await insertDraft();
    const res = await review(id, "author");
    expect(res.status).toBe(403);
    expect(res.body.message).toBe("docs_draft_self_review");
    expect(await stateOf(id)).toBe("DRAFT");
    expect(await rejected(id)).toEqual([{ reason: "docs_draft_self_review", draftId: id, projectId }]);
  });

  it("refuses publishing by the author even after somebody else reviewed", async () => {
    const id = await insertDraft();
    await review(id);
    const res = await post(id, "publish", "author");
    expect(res.status).toBe(403);
    expect(res.body.message).toBe("docs_draft_self_publish");
    expect(await stateOf(id)).toBe("REVIEWED");
    expect(await publicationCount()).toBe(0);
    expect(await rejected(id)).toEqual([{ reason: "docs_draft_self_publish", draftId: id, projectId }]);
  });

  it("treats every editor as an author, next to the person who requested the draft", async () => {
    const id = await insertDraft();
    await edit(id, "editor", "edited text");
    expect((await get(id)).authors.map((a: { githubUserId: number }) => a.githubUserId)).toEqual([
      900000401, 900000402,
    ]);
    for (const who of ["author", "editor"] as const) {
      expect((await review(id, who)).body.message).toBe("docs_draft_self_review");
    }
    expect((await review(id)).status).toBe(200);
    for (const who of ["author", "editor"] as const) {
      expect((await post(id, "publish", who)).body.message).toBe("docs_draft_self_publish");
    }
    expect((await post(id, "publish", "publisher")).status).toBe(200);
  });

  it("refuses a review that names another digest than the current one", async () => {
    const id = await insertDraft();
    const seen = (await get(id)).contentDigest;
    await edit(id, "editor", "changed while the reviewer was reading");

    const res = await post(id, "review", "reviewer", { contentDigest: seen });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe("docs_draft_digest_mismatch");
    expect(await stateOf(id)).toBe("DRAFT");
    expect((await post(id, "review", "reviewer", {})).status).toBe(422);
  });

  it("drops the review when the document is edited", async () => {
    const id = await insertDraft();
    await review(id);
    await edit(id, "editor", "edited after review");

    expect(await get(id)).toMatchObject({ state: "DRAFT", review: null });
    expect((await post(id, "publish", "publisher")).body.message).toBe("docs_draft_not_reviewed");
    expect((await review(id)).status).toBe(200);
  });

  it("refuses publishing when the stored content no longer matches the reviewed digest", async () => {
    const id = await insertDraft();
    await review(id);
    // Bypasses the trigger that would drop the review: the service must not rely on it.
    await pool.query("ALTER TABLE docs_drafts DISABLE TRIGGER docs_drafts_enforce_mutation");
    try {
      await pool.query("UPDATE docs_drafts SET content = $2::jsonb WHERE id = $1", [
        id,
        JSON.stringify(content("tampered")),
      ]);
    } finally {
      await pool.query("ALTER TABLE docs_drafts ENABLE TRIGGER docs_drafts_enforce_mutation");
    }
    expect((await get(id)).review.current).toBe(false);
    const res = await post(id, "publish", "publisher");
    expect(res.status).toBe(409);
    expect(res.body.message).toBe("docs_draft_review_stale");
    expect(await publicationCount()).toBe(0);
  });

  it.each(["REVIEWED", "PUBLISHED"])(
    "fails closed on a legacy %s row without a digest until it is reviewed again",
    async (state) => {
      const id = await insertDraft({ state, manifest: null });
      expect(await get(id)).toMatchObject({ state, review: null, publication: null });
      const refused = await post(id, "publish", "publisher");
      expect(refused.status).toBe(409);
      expect(refused.body.message).toBe("docs_draft_review_stale");

      const again = await review(id);
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ state: "REVIEWED", releaseManifestDigest: MANIFEST });
      expect((await post(id, "publish", "publisher")).status).toBe(200);
    },
  );

  it("cannot review a document whose release has no registered manifest", async () => {
    const id = await insertDraft({ version: "9.9.9", manifest: null });
    expect(await get(id)).toMatchObject({ contentDigest: null, releaseManifestDigest: null });
    const res = await post(id, "review", "reviewer", { contentDigest: MANIFEST });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe("docs_draft_manifest_missing");
  });

  it("refuses publishing while nothing proves the deployment, whatever approvals or registrations exist", async () => {
    // The app as production builds it: no evidence source is injected.
    const plain = await createApp({
      pool,
      config: testConfig({ docsDraft: { enabled: false, maxTokens: 4096 } }),
      githubClient: noGithub,
    });
    await plain.init();
    try {
      const id = await insertDraft();
      await review(id);
      // A production approval is permission to deploy, not proof that it happened.
      await pool.query(
        `INSERT INTO release_approvals (
           org_id, project_id, manifest_id, environment, decision, target_sha, release_manifest_digest,
           pipeline_run_id, approver_github_user_id, decided_at, source_comment_url, source_comment_id, source_repo_id
         )
         SELECT org_id, project_id, id, 'production', 'approved', target_sha, digest, '1001', 900000404, now(),
                'https://github.com/example-org/example-repo/pull/12#issuecomment-1001', 1001, 7001
           FROM release_manifests WHERE digest = $1`,
        [MANIFEST],
      );

      expect((await get(id, "publisher", plain)).publishBlocked).toEqual(["version_not_deployed"]);
      const res = await post(id, "publish", "publisher", {}, plain);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        message: "docs_publish_blocked",
        blocked: ["version_not_deployed"],
      });
      expect(await stateOf(id)).toBe("REVIEWED");
      expect(await publicationCount()).toBe(0);
      expect(await rejected(id)).toEqual([
        { reason: "docs_publish_blocked", draftId: id, projectId, blocked: "version_not_deployed" },
      ]);
    } finally {
      await plain.close();
    }
  });

  describe("with deployment records as the evidence (DEPLOY-REC-1)", () => {
    const img = (name: string) => `ghcr.io/example-org/aidevteam-${name}@sha256:${"d".repeat(64)}`;
    const OTHER = `sha256:${"e".repeat(64)}`;
    let plain: INestApplication;
    let comment = 2000;

    /** Rows as `release deployment record` writes them; the command itself is tested in packages/db. */
    async function deploy(digest: string, publicSmoke = "passed", inOrg = orgId, inProject = projectId) {
      comment += 1;
      await pool.query(
        `WITH m AS (SELECT * FROM release_manifests WHERE digest = $1 AND org_id = $5 AND project_id = $6),
              receipt AS (
                INSERT INTO release_approvals (org_id, project_id, manifest_id, environment, decision, target_sha,
                  release_manifest_digest, pipeline_run_id, approver_github_user_id, decided_at, source_comment_url,
                  source_comment_id, source_repo_id)
                SELECT org_id, project_id, id, 'production', 'approved', target_sha, digest, '1001', 900000404, now(),
                       'https://github.com/example-org/example-repo/pull/12#issuecomment-' || $2::text, $2::bigint, 7001
                  FROM m RETURNING id),
              gate AS (
                INSERT INTO audit_events (org_id, action, target_type, target_id, metadata)
                SELECT org_id, 'release.deploy_gate_checked', 'release_manifest', id::text, '{"ok": true}' FROM m
                RETURNING id)
         INSERT INTO deployment_records (org_id, project_id, kind, release_manifest_digest, target_sha, api_image,
           web_image, pipeline_run_id, approval_receipt_id, gate_check_id, health_outcome, smoke_outcome,
           public_smoke_outcome, deployed_at)
         SELECT m.org_id, m.project_id, 'deployed', m.digest, m.target_sha, $3, $4, '1001', receipt.id, gate.id,
                'passed', 'passed', $7, now()
           FROM m, receipt, gate`,
        [digest, comment, img("api"), img("web"), inOrg, inProject, publicSmoke],
      );
    }
    const manifestIn = (digest: string, version: string, sha: string, inOrg = orgId, inProject = projectId) =>
      pool.query(
        `INSERT INTO release_manifests (org_id, project_id, release_version, target_sha, kind, digest,
                                        canonical_json, created_by_github_user_id)
         VALUES ($1, $2, $3, $4, 'release_train', $5, '{}', 900000401) ON CONFLICT DO NOTHING`,
        [inOrg, inProject, version, sha, digest],
      );
    const blockers = async (id: string) => (await get(id, "publisher", plain)).publishBlocked;

    beforeAll(async () => {
      plain = await createApp({
        pool,
        config: testConfig({ docsDraft: { enabled: false, maxTokens: 4096 } }),
        githubClient: noGithub,
      });
      await plain.init();
    });
    afterAll(() => plain?.close());
    beforeEach(async () => {
      await pool.query("ALTER TABLE deployment_records DISABLE TRIGGER USER");
      await pool.query("DELETE FROM deployment_records");
      await pool.query("ALTER TABLE deployment_records ENABLE TRIGGER USER");
    });

    it("publishes only while the record of exactly this release is current", async () => {
      const id = await insertDraft();
      await review(id);
      await manifestIn(OTHER, "1.1.0", "b".repeat(40));

      await deploy(MANIFEST, "skipped");
      expect(await blockers(id)).toEqual(["version_not_deployed"]);
      await deploy(MANIFEST);
      expect(await blockers(id)).toEqual([]);

      await deploy(OTHER);
      expect(await blockers(id)).toEqual(["version_not_deployed"]);
      expect((await post(id, "publish", "publisher", {}, plain)).status).toBe(409);

      await deploy(MANIFEST);
      await pool.query(
        `INSERT INTO deployment_records (org_id, project_id, kind, withdrawn_reason, actor_github_user_id)
         VALUES ($1, $2, 'withdrawn', 'rollback', 900000404)`,
        [orgId, projectId],
      );
      expect(await blockers(id)).toEqual(["version_not_deployed"]);

      await deploy(MANIFEST);
      expect((await post(id, "publish", "publisher", {}, plain)).body).toMatchObject({ state: "PUBLISHED" });
    });

    it("refuses publishing when the deployment is withdrawn while the publish waits for the project lock", async () => {
      const id = await insertDraft();
      await review(id);
      await deploy(MANIFEST);

      const withdrawing = await pool.connect();
      try {
        await withdrawing.query("BEGIN");
        await withdrawing.query("SELECT 1 FROM projects WHERE id = $1 FOR NO KEY UPDATE", [projectId]);
        await withdrawing.query(
          `INSERT INTO deployment_records (org_id, project_id, kind, withdrawn_reason, actor_github_user_id)
           VALUES ($1, $2, 'withdrawn', 'rollback', 900000404)`,
          [orgId, projectId],
        );
        const publishing = post(id, "publish", "publisher", {}, plain).then((r) => r);
        await expect
          .poll(
            async () =>
              (
                await pool.query(
                  `SELECT 1 FROM pg_stat_activity
                    WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%FROM projects%'`,
                )
              ).rowCount,
            { timeout: 10_000 },
          )
          .toBe(1);
        await withdrawing.query("COMMIT");
        expect((await publishing).status).toBe(409);
      } finally {
        await withdrawing.query("ROLLBACK");
        withdrawing.release();
      }
      expect(await stateOf(id)).toBe("REVIEWED");
    });

    it("does not accept the same version and SHA under another manifest, or a record of another org or project", async () => {
      const id = await insertDraft();
      await review(id);
      const sameRelease = `sha256:${"f".repeat(64)}`;
      await manifestIn(sameRelease, "1.0.0", SHA);
      await deploy(sameRelease);
      expect(await blockers(id)).toEqual(["version_not_deployed"]);

      await pool.query("ALTER TABLE deployment_records DISABLE TRIGGER USER");
      await pool.query("DELETE FROM deployment_records");
      await pool.query("ALTER TABLE deployment_records ENABLE TRIGGER USER");
      const orgB = (await pool.query("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0].id;
      for (const org of [orgId, orgB]) {
        const project = (
          await pool.query("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'docs-pub-x', 'X') RETURNING id", [org])
        ).rows[0].id;
        await manifestIn(MANIFEST, "1.0.0", SHA, org, project);
        await deploy(MANIFEST, "passed", org, project);
      }
      expect(await blockers(id)).toEqual(["version_not_deployed"]);
    });
  });

  it("refuses publishing when another version or SHA is what was deployed", async () => {
    const id = await insertDraft();
    await review(id);
    evidence = async () => ({ version: "1.0.1", target_sha: "b".repeat(40) });
    const res = await post(id, "publish", "publisher");
    expect(res.status).toBe(409);
    expect(res.body.blocked).toEqual(["version_not_deployed", "target_sha_mismatch"]);
  });

  it("refuses publishing when the reviewer lost the review role in the meantime", async () => {
    const id = await insertDraft();
    await review(id);
    await pool.query("DELETE FROM user_allowlist WHERE github_user_id = 900000403");
    try {
      const res = await post(id, "publish", "publisher");
      expect(res.status).toBe(409);
      expect(res.body.blocked).toEqual(["reviewer_not_eligible"]);
    } finally {
      await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES (900000403, 'fake')");
    }
  });

  it("writes ids and digests to the audit log, never document content", async () => {
    const id = await insertDraft();
    await review(id, "author");
    await review(id);
    await post(id, "publish", "publisher");
    const rows = await pool.query("SELECT action, metadata FROM audit_events WHERE target_id = $1", [id]);
    expect(rows.rows.map((r) => r.action).sort()).toEqual([
      "docs_draft.published",
      "docs_draft.rejected",
      "docs_draft.reviewed",
    ]);
    const text = JSON.stringify(rows.rows);
    expect(text).toContain((await get(id)).contentDigest);
    expect(text).not.toContain(CONTENT_MARKER);
  });
});
