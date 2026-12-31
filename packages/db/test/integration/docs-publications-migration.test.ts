import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, tableNames, testPool } from "./helpers";

/** P9-05C: migration docs_publications (digest-bound review columns + append-only publications). Fake data only. */
describe("Migration docs_publications (P9-05C)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "docs_publications");
  if (!target) throw new Error("docs_publications migration not found");
  const dirs: string[] = [];
  const SHA = "a".repeat(40);
  const MANIFEST = `sha256:${"b".repeat(64)}`;
  const DIGEST = `sha256:${"c".repeat(64)}`;
  let org = "";
  let project = "";
  let legacy = "";
  const user: string[] = [];

  const columns = async () =>
    (
      await pool.query<{ c: string }>(
        `SELECT column_name AS c FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'docs_drafts' ORDER BY column_name`,
      )
    ).rows.map((r) => r.c);

  const insertDraft = async () =>
    (
      await pool.query<{ id: string }>(
        `INSERT INTO docs_drafts (org_id, project_id, release_version, target_sha, content, model, created_by,
                                  release_manifest_digest)
         VALUES ($1, $2, '1.0.0', $3, '{"n":1}'::jsonb, 'fake-model', $4, $5) RETURNING id`,
        [org, project, SHA, user[0], MANIFEST],
      )
    ).rows[0]!.id;

  const review = (id: string, by: string | undefined) =>
    pool.query(
      `UPDATE docs_drafts SET state = 'REVIEWED', reviewed_digest = $2, reviewed_by = $3, reviewed_at = now()
        WHERE id = $1`,
      [id, DIGEST, by],
    );

  const publish = (id: string, o: { authors?: unknown[]; reviewer?: string; publisher?: string; version?: number } = {}) =>
    pool.query(
      `INSERT INTO docs_publications (org_id, project_id, draft_id, release_version, version, content_digest,
         release_manifest_digest, target_sha, author_user_ids, reviewer_user_id, reviewed_at, publisher_user_id)
       VALUES ($1, $2, $3, '1.0.0', $4, $5, $6, $7, $8::uuid[], $9, now(), $10)`,
      [
        org, project, id, o.version ?? 1, DIGEST, MANIFEST, SHA,
        o.authors ?? [user[0]], o.reviewer ?? user[1], o.publisher ?? user[1],
      ],
    );

  beforeAll(async () => {
    const before = String(Number(target.version) - 1).padStart(4, "0");
    dirs.push(migrationsDirUpTo(before), migrationsDirUpTo(target.version));
    await resetSchema(pool);
    await migrateUp(pool, dirs[0]);

    org = (await pool.query("INSERT INTO orgs (slug, name) VALUES ('org-pub', 'Org Pub') RETURNING id")).rows[0].id;
    project = (
      await pool.query("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-pub', 'P') RETURNING id", [org])
    ).rows[0].id;
    for (const gh of [900000501, 900000502, 900000503]) {
      user.push((await pool.query("INSERT INTO users (github_user_id) VALUES ($1) RETURNING id", [gh])).rows[0].id);
    }
    await pool.query(
      `INSERT INTO release_manifests (org_id, project_id, release_version, target_sha, kind, digest,
                                      canonical_json, created_by_github_user_id)
       VALUES ($1, $2, '1.0.0', $3, 'release_train', $4, '{}', 900000501)`,
      [org, project, SHA, MANIFEST],
    );
    legacy = (
      await pool.query(
        `INSERT INTO docs_drafts (org_id, project_id, release_version, target_sha, state, content, model, created_by)
         VALUES ($1, $2, '1.0.0', $3, 'REVIEWED', '{"n":0}'::jsonb, 'fake-model', $4) RETURNING id`,
        [org, project, SHA, user[0]],
      )
    ).rows[0].id;
  });

  afterAll(async () => {
    dirs.forEach(cleanupMigrationsDir);
    await pool.end();
  });

  it("applies up → down → up and keeps legacy rows without inventing a review", async () => {
    const before = await columns();
    expect(await migrateUp(pool, dirs[1])).toEqual([target.version]);
    const after = await columns();
    const row = await pool.query("SELECT state, reviewed_digest, reviewed_by FROM docs_drafts WHERE id = $1", [legacy]);
    expect(row.rows[0]).toEqual({ state: "REVIEWED", reviewed_digest: null, reviewed_by: null });

    expect(await migrateDown(pool, 1, dirs[1])).toEqual([target.version]);
    expect(await columns()).toEqual(before);
    expect(await tableNames(pool)).not.toContain("docs_publications");
    expect(
      (await pool.query("SELECT 1 FROM pg_proc WHERE proname = 'docs_drafts_enforce_mutation'")).rowCount,
    ).toBe(0);

    expect(await migrateUp(pool, dirs[1])).toEqual([target.version]);
    expect(await columns()).toEqual(after);
    expect((await pool.query("SELECT 1 FROM docs_drafts WHERE id = $1", [legacy])).rowCount).toBe(1);
  });

  it("refuses a review by the author or an editor, and an incomplete review", async () => {
    const id = await insertDraft();
    await expect(review(id, user[0])).rejects.toThrow(/reviewer_not_author/);
    await pool.query("UPDATE docs_drafts SET editor_user_ids = ARRAY[$2]::uuid[] WHERE id = $1", [id, user[2]]);
    await expect(review(id, user[2])).rejects.toThrow(/reviewer_not_author/);
    await expect(
      pool.query("UPDATE docs_drafts SET state = 'REVIEWED', reviewed_digest = $2 WHERE id = $1", [id, DIGEST]),
    ).rejects.toThrow(/review_complete/);
    // A NULL editor would neutralise the "<> ALL" comparison.
    await expect(
      pool.query("UPDATE docs_drafts SET editor_user_ids = editor_user_ids || NULL::uuid WHERE id = $1", [id]),
    ).rejects.toThrow(/editors_no_null/);
    await review(id, user[1]);
  });

  it("drops the review on a content change, needs an editor, and never forgets one", async () => {
    const id = await insertDraft();
    await review(id, user[1]);
    await expect(
      pool.query(`UPDATE docs_drafts SET content = '{"n":2}'::jsonb WHERE id = $1`, [id]),
    ).rejects.toThrow(/must record its editor/);
    await pool.query(
      `UPDATE docs_drafts SET content = '{"n":2}'::jsonb, editor_user_ids = ARRAY[$2]::uuid[] WHERE id = $1`,
      [id, user[2]],
    );
    const row = await pool.query("SELECT state, reviewed_digest, reviewed_by, reviewed_at FROM docs_drafts WHERE id = $1", [id]);
    expect(row.rows[0]).toEqual({ state: "DRAFT", reviewed_digest: null, reviewed_by: null, reviewed_at: null });
    await expect(
      pool.query("UPDATE docs_drafts SET editor_user_ids = '{}' WHERE id = $1", [id]),
    ).rejects.toThrow(/cannot be removed/);
    await expect(
      pool.query("UPDATE docs_drafts SET created_by = $2 WHERE id = $1", [id, user[2]]),
    ).rejects.toThrow(/identity fields are immutable/);
  });

  it("needs a publication record to publish, refuses authors in it, and then freezes both", async () => {
    const id = await insertDraft();
    await review(id, user[1]);
    await expect(pool.query("UPDATE docs_drafts SET state = 'PUBLISHED' WHERE id = $1", [id])).rejects.toThrow(
      /needs a publication record/,
    );
    await expect(publish(id, { reviewer: user[0] })).rejects.toThrow(/reviewer_not_author/);
    await expect(publish(id, { publisher: user[0] })).rejects.toThrow(/publisher_not_author/);
    await expect(publish(id, { authors: [] })).rejects.toThrow(/authors_check/);
    await expect(publish(id, { authors: [null] })).rejects.toThrow(/authors_check/);

    await publish(id);
    await pool.query("UPDATE docs_drafts SET state = 'PUBLISHED' WHERE id = $1", [id]);

    await expect(pool.query("UPDATE docs_publications SET version = 2")).rejects.toMatchObject({ code: "42501" });
    await expect(pool.query("DELETE FROM docs_publications")).rejects.toMatchObject({ code: "42501" });
    await expect(pool.query("TRUNCATE docs_publications")).rejects.toMatchObject({ code: "42501" });
    await expect(pool.query("TRUNCATE docs_drafts CASCADE")).rejects.toMatchObject({ code: "42501" });
    await expect(pool.query("UPDATE docs_drafts SET state = 'DRAFT' WHERE id = $1", [id])).rejects.toThrow(
      /immutable/,
    );
    await expect(pool.query("DELETE FROM docs_drafts WHERE id = $1", [id])).rejects.toThrow(
      /docs_publications_draft_same_project_fk/,
    );

    const other = await insertDraft();
    await expect(publish(other)).rejects.toThrow(/release_version_unique/);
  });
});
