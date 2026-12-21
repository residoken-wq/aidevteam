import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, tableNames, testPool } from "./helpers";

const TENANT_HASH_A = "a".repeat(64);

describe("0041_support_tickets migration up/down and constraints (P8-04A)", { timeout: 120_000 }, () => {
  let pool: Pool;
  const target = loadMigrations().find((m) => m.name === "support_tickets");
  if (!target) throw new Error("support_tickets migration not found");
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

  it("applies 0041 up -> down -> up cleanly and creates required indexes", async () => {
    expect(targetVersion).toBe("0041");

    await migrateUp(pool, migDir);
    const tablesAfterUp = await tableNames(pool);
    expect(tablesAfterUp).toContain("support_tickets");

    const idxRes = await pool.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'support_tickets'",
    );
    const idxNames = idxRes.rows.map((r) => r.indexname);
    expect(idxNames).toContain("support_tickets_org_product_status_created_idx");
    expect(idxNames).toContain("support_tickets_embed_owner_created_idx");

    const reverted = await migrateDown(pool, 1, migDir);
    expect(reverted[reverted.length - 1]).toBe("0041");

    const tablesAfterDown = await tableNames(pool);
    expect(tablesAfterDown).not.toContain("support_tickets");

    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual(["0041"]);
  });

  it("enforces same-org FKs, evidence consent CHECK, size CHECK <= 65536, and text/enum constraints", async () => {
    await migrateUp(pool, migDir);

    const orgA = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('tk-org-a', 'TK Org A') RETURNING id")).rows[0]!.id;
    const orgB = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('tk-org-b', 'TK Org B') RETURNING id")).rows[0]!.id;
    const projA = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'tk-proj-a', 'TK Proj A') RETURNING id", [orgA])).rows[0]!.id;
    const projB = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'tk-proj-b', 'TK Proj B') RETURNING id", [orgB])).rows[0]!.id;
    const prodA = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'tk-prod-a', 'TK Prod A') RETURNING id", [orgA, projA])).rows[0]!.id;
    const prodB = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'tk-prod-b', 'TK Prod B') RETURNING id", [orgB, projB])).rows[0]!.id;
    const envA = (await pool.query<{ id: string }>(
      `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
       VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_tk_org_a01', 'env:AIDEV_SECRET_SUPPORT_TKA') RETURNING id`,
      [orgA, prodA],
    )).rows[0]!.id;
    const envB = (await pool.query<{ id: string }>(
      `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
       VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_tk_org_b01', 'env:AIDEV_SECRET_SUPPORT_TKB') RETURNING id`,
      [orgB, prodB],
    )).rows[0]!.id;
    const convA = (await pool.query<{ id: string }>(
      `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
       VALUES ($1, $2, $3, $4, 'usr_tk_01', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
      [orgA, projA, envA, TENANT_HASH_A, createHash("sha256").update("tok-a").digest()],
    )).rows[0]!.id;
    const convB = (await pool.query<{ id: string }>(
      `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
       VALUES ($1, $2, $3, $4, 'usr_tk_02', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
      [orgB, projB, envB, TENANT_HASH_A, createHash("sha256").update("tok-b").digest()],
    )).rows[0]!.id;

    // Cross-org product FK rejected
    await expect(
      pool.query(
        `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
         VALUES ($1, $2, $3, $4, $5, $6, 'usr_tk_01', 'bug', 'Title 01', 'Desc 01')`,
        [orgA, projB, prodB, envB, convA, TENANT_HASH_A],
      ),
    ).rejects.toThrow();

    // Cross-org conversation FK rejected
    await expect(
      pool.query(
        `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
         VALUES ($1, $2, $3, $4, $5, $6, 'usr_tk_01', 'bug', 'Title 01', 'Desc 01')`,
        [orgA, projA, prodA, envA, convB, TENANT_HASH_A],
      ),
    ).rejects.toThrow();

    // Evidence without consent rejected by CHECK (evidence IS NULL OR evidence_consent = true)
    await expect(
      pool.query(
        `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description, evidence, evidence_consent)
         VALUES ($1, $2, $3, $4, $5, $6, 'usr_tk_01', 'bug', 'Title 01', 'Desc 01', '{"page":"/home"}'::jsonb, false)`,
        [orgA, projA, prodA, envA, convA, TENANT_HASH_A],
      ),
    ).rejects.toThrow(/support_tickets_evidence_consent_check/);

    // Evidence > 65536 bytes rejected by CHECK
    const hugeEvidence = JSON.stringify({ data: "x".repeat(65536) });
    await expect(
      pool.query(
        `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description, evidence, evidence_consent, consent_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'usr_tk_01', 'bug', 'Title 01', 'Desc 01', $7::jsonb, true, now())`,
        [orgA, projA, prodA, envA, convA, TENANT_HASH_A, hugeEvidence],
      ),
    ).rejects.toThrow(/support_tickets_evidence_size_check/);

    // Title > 200 chars rejected
    await expect(
      pool.query(
        `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
         VALUES ($1, $2, $3, $4, $5, $6, 'usr_tk_01', 'bug', $7, 'Desc 01')`,
        [orgA, projA, prodA, envA, convA, TENANT_HASH_A, "t".repeat(201)],
      ),
    ).rejects.toThrow();

    // Description > 8000 chars rejected
    await expect(
      pool.query(
        `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
         VALUES ($1, $2, $3, $4, $5, $6, 'usr_tk_01', 'bug', 'Title 01', $7)`,
        [orgA, projA, prodA, envA, convA, TENANT_HASH_A, "d".repeat(8001)],
      ),
    ).rejects.toThrow();

    // Invalid kind rejected
    await expect(
      pool.query(
        `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
         VALUES ($1, $2, $3, $4, $5, $6, 'usr_tk_01', 'other', 'Title 01', 'Desc 01')`,
        [orgA, projA, prodA, envA, convA, TENANT_HASH_A],
      ),
    ).rejects.toThrow();

    // Valid insert without evidence succeeds
    const okNoEv = await pool.query<{ status: string; evidence: unknown; evidence_consent: boolean }>(
      `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
       VALUES ($1, $2, $3, $4, $5, $6, 'usr_tk_01', 'question', 'Title 01', 'Desc 01')
       RETURNING status, evidence, evidence_consent`,
      [orgA, projA, prodA, envA, convA, TENANT_HASH_A],
    );
    expect(okNoEv.rows[0]).toEqual({ status: "open", evidence: null, evidence_consent: false });

    // Valid insert with consented evidence succeeds
    const okEv = await pool.query<{ status: string; evidence_consent: boolean; consent_at: Date | null }>(
      `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description, evidence, evidence_consent, consent_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'usr_tk_01', 'bug', 'Title 02', 'Desc 02', '{"page":"/login"}'::jsonb, true, now())
       RETURNING status, evidence_consent, consent_at`,
      [orgA, projA, prodA, envA, convA, TENANT_HASH_A],
    );
    expect(okEv.rows[0]!.status).toBe("open");
    expect(okEv.rows[0]!.evidence_consent).toBe(true);
    expect(okEv.rows[0]!.consent_at).toBeInstanceOf(Date);
  });
});
