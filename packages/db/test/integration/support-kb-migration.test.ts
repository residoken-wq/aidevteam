import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, tableNames, testPool } from "./helpers";

const VALID_SHA = "a".repeat(64);
const OTHER_SHA = "b".repeat(64);

describe("0040_support_kb_documents migration up/down and immutability triggers (P8-03A)", { timeout: 120_000 }, () => {
  let pool: Pool;
  const target = loadMigrations().find((m) => m.name === "support_kb_documents");
  if (!target) throw new Error("support_kb_documents migration not found");
  const targetVersion = target.version;
  let migDir: string;

  beforeAll(async () => {
    pool = testPool();
    migDir = migrationsDirUpTo(targetVersion);
    await resetSchema(pool);
  });

  afterAll(async () => {
    cleanupMigrationsDir(migDir);
    await pool?.end();
  });

  it("applies 0040 up -> down -> up cleanly and creates GIN + status indexes", async () => {
    expect(targetVersion).toBe("0040");

    await migrateUp(pool, migDir);
    const tablesAfterUp = await tableNames(pool);
    expect(tablesAfterUp).toContain("support_kb_documents");

    const idxRes = await pool.query<{ indexname: string; indexdef: string }>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'support_kb_documents'",
    );
    const idxNames = idxRes.rows.map((r) => r.indexname);
    expect(idxNames).toContain("support_kb_documents_search_tsv_gin_idx");
    expect(idxNames).toContain("support_kb_documents_org_product_status_idx");
    expect(idxRes.rows.find((r) => r.indexname === "support_kb_documents_search_tsv_gin_idx")?.indexdef).toMatch(
      /USING gin/i,
    );

    const reverted = await migrateDown(pool, 1, migDir);
    expect(reverted[reverted.length - 1]).toBe("0040");

    const tablesAfterDown = await tableNames(pool);
    expect(tablesAfterDown).not.toContain("support_kb_documents");

    const procRes = await pool.query<{ proname: string }>(
      `SELECT proname FROM pg_proc
        WHERE proname IN ('support_kb_documents_enforce_mutation', 'support_kb_documents_no_delete_approved')`,
    );
    expect(procRes.rows).toHaveLength(0);

    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual(["0040"]);
  });

  it("enforces same-org FK, unique (product_id, doc_key, revision), check constraints, and generated search_tsv", async () => {
    await migrateUp(pool, migDir);

    const orgA = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('kb-org-a', 'KB Org A') RETURNING id")).rows[0]!.id;
    const orgB = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('kb-org-b', 'KB Org B') RETURNING id")).rows[0]!.id;
    const projA = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'kb-proj-a', 'KB Proj A') RETURNING id", [orgA])).rows[0]!.id;
    const projB = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'kb-proj-b', 'KB Proj B') RETURNING id", [orgB])).rows[0]!.id;
    const prodA = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'kb-prod-a', 'KB Prod A') RETURNING id", [orgA, projA])).rows[0]!.id;
    const prodB = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'kb-prod-b', 'KB Prod B') RETURNING id", [orgB, projB])).rows[0]!.id;

    // Cross-org product FK rejected
    await expect(
      pool.query(
        `INSERT INTO support_kb_documents (org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, created_by)
         VALUES ($1, $2, 'doc-1', 1, 'Title 01', 'Body 01', $3, 900000001)`,
        [orgA, prodB, VALID_SHA],
      ),
    ).rejects.toThrow();

    // Title > 200 chars rejected
    await expect(
      pool.query(
        `INSERT INTO support_kb_documents (org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, created_by)
         VALUES ($1, $2, 'doc-1', 1, $3, 'Body 01', $4, 900000001)`,
        [orgA, prodA, "x".repeat(201), VALID_SHA],
      ),
    ).rejects.toThrow();

    // Body > 64 KiB rejected
    await expect(
      pool.query(
        `INSERT INTO support_kb_documents (org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, created_by)
         VALUES ($1, $2, 'doc-1', 1, 'Title 01', $3, $4, 900000001)`,
        [orgA, prodA, "x".repeat(65537), VALID_SHA],
      ),
    ).rejects.toThrow();

    // Approved status requires approved_by and approved_at
    await expect(
      pool.query(
        `INSERT INTO support_kb_documents (org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, status, created_by)
         VALUES ($1, $2, 'doc-1', 1, 'Title 01', 'Body 01', $3, 'approved', 900000001)`,
        [orgA, prodA, VALID_SHA],
      ),
    ).rejects.toThrow();

    // Valid draft insert populates generated search_tsv
    const inserted = await pool.query<{ id: string; search_tsv: string }>(
      `INSERT INTO support_kb_documents (org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, created_by)
       VALUES ($1, $2, 'faq-login', 1, 'Tài liệu Test 01', 'Hướng dẫn đăng nhập sản phẩm giả lập', $3, 900000001)
       RETURNING id, search_tsv::text`,
      [orgA, prodA, VALID_SHA],
    );
    expect(inserted.rows[0]!.search_tsv).toContain("tài");
    expect(inserted.rows[0]!.search_tsv).toContain("liệu");

    // Duplicate (product_id, doc_key, revision) rejected
    await expect(
      pool.query(
        `INSERT INTO support_kb_documents (org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, created_by)
         VALUES ($1, $2, 'faq-login', 1, 'Other', 'Other body', $3, 900000001)`,
        [orgA, prodA, OTHER_SHA],
      ),
    ).rejects.toThrow(/unique|duplicate/i);
  });

  it("rejects content/version UPDATE and DELETE on approved or archived documents, allows only approved -> archived and draft DELETE", async () => {
    await migrateUp(pool, migDir);

    const orgA = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('kb-imm-org', 'KB Imm Org') RETURNING id")).rows[0]!.id;
    const projA = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'kb-imm-proj', 'KB Imm Proj') RETURNING id", [orgA])).rows[0]!.id;
    const prodA = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'kb-imm-prod', 'KB Imm Prod') RETURNING id", [orgA, projA])).rows[0]!.id;

    const draft1 = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_kb_documents (org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, min_release_version, max_release_version, created_by)
         VALUES ($1, $2, 'doc-imm', 1, 'Tài liệu Test 01', 'Nội dung ban đầu', $3, '1.0.0', '2.0.0', 900000001)
         RETURNING id`,
        [orgA, prodA, VALID_SHA],
      )
    ).rows[0]!.id;

    const draft2 = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_kb_documents (org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, created_by)
         VALUES ($1, $2, 'doc-draft-del', 1, 'Draft Deletable', 'Draft body', $3, 900000001)
         RETURNING id`,
        [orgA, prodA, VALID_SHA],
      )
    ).rows[0]!.id;

    // Draft deletion is allowed
    const delDraft = await pool.query("DELETE FROM support_kb_documents WHERE id = $1", [draft2]);
    expect(delDraft.rowCount).toBe(1);

    // Draft -> approved succeeds
    await pool.query(
      `UPDATE support_kb_documents
          SET status = 'approved', approved_by = 900000001, approved_at = now()
        WHERE id = $1`,
      [draft1],
    );

    // Mutating content/version fields on approved is rejected
    await expect(pool.query("UPDATE support_kb_documents SET title = 'Changed' WHERE id = $1", [draft1])).rejects.toThrow();
    await expect(pool.query("UPDATE support_kb_documents SET body_markdown = 'Changed body' WHERE id = $1", [draft1])).rejects.toThrow();
    await expect(pool.query("UPDATE support_kb_documents SET min_release_version = '1.1.0' WHERE id = $1", [draft1])).rejects.toThrow();
    await expect(pool.query("UPDATE support_kb_documents SET max_release_version = '2.5.0' WHERE id = $1", [draft1])).rejects.toThrow();
    await expect(pool.query("UPDATE support_kb_documents SET content_sha256 = $2 WHERE id = $1", [draft1, OTHER_SHA])).rejects.toThrow();
    await expect(pool.query("UPDATE support_kb_documents SET status = 'draft' WHERE id = $1", [draft1])).rejects.toThrow();
    await expect(pool.query("DELETE FROM support_kb_documents WHERE id = $1", [draft1])).rejects.toThrow();

    // Approved -> archived succeeds
    await pool.query("UPDATE support_kb_documents SET status = 'archived' WHERE id = $1", [draft1]);

    // Mutating content/version/status or deleting archived is rejected
    await expect(pool.query("UPDATE support_kb_documents SET title = 'Changed 2' WHERE id = $1", [draft1])).rejects.toThrow();
    await expect(pool.query("UPDATE support_kb_documents SET body_markdown = 'Changed 2' WHERE id = $1", [draft1])).rejects.toThrow();
    await expect(pool.query("UPDATE support_kb_documents SET min_release_version = NULL WHERE id = $1", [draft1])).rejects.toThrow();
    await expect(pool.query("UPDATE support_kb_documents SET max_release_version = NULL WHERE id = $1", [draft1])).rejects.toThrow();
    await expect(pool.query("UPDATE support_kb_documents SET content_sha256 = $2 WHERE id = $1", [draft1, OTHER_SHA])).rejects.toThrow();
    await expect(pool.query("UPDATE support_kb_documents SET status = 'approved' WHERE id = $1", [draft1])).rejects.toThrow();
    await expect(pool.query("DELETE FROM support_kb_documents WHERE id = $1", [draft1])).rejects.toThrow();
  });
});
