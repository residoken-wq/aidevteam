import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

const VALID_SHA = "a".repeat(64);
const SPLIT_MARKER = "-- Only after 0051";

function loadMo08PredeployQueries(): { pre0051Query: string; post0051Query: string } {
  const sqlPath = path.resolve(__dirname, "../../../../docs/operations/MO-08_PREDEPLOY_CHECK.sql");
  const raw = fs.readFileSync(sqlPath, "utf8");
  const idx = raw.indexOf(SPLIT_MARKER);
  if (idx === -1) {
    throw new Error(`Expected marker '${SPLIT_MARKER}' in ${sqlPath}`);
  }
  return {
    pre0051Query: raw.slice(0, idx).trim(),
    post0051Query: raw.slice(idx).trim(),
  };
}

interface CheckRow {
  constraint_name: string;
  violating_rows: string;
}

describe("MO-08_PREDEPLOY_CHECK.sql against migrations 0050 and 0054", { timeout: 120_000 }, () => {
  let pool: Pool;
  let migDir50: string;
  let migDir54: string;
  const { pre0051Query, post0051Query } = loadMo08PredeployQueries();

  beforeAll(() => {
    pool = testPool();
    migDir50 = migrationsDirUpTo("0050");
    migDir54 = migrationsDirUpTo("0054");
  });

  beforeEach(async () => {
    await resetSchema(pool);
  });

  afterAll(async () => {
    cleanupMigrationsDir(migDir50);
    cleanupMigrationsDir(migDir54);
    await pool?.end();
  });

  it("runs the first query on 0050 returning 0, and detects a pre-0055 cross-org row (> 0)", async () => {
    await migrateUp(pool, migDir50);

    const cleanRes = await pool.query<CheckRow>(pre0051Query);
    expect(cleanRes.rows.length).toBe(5);
    for (const row of cleanRes.rows) {
      expect(Number(row.violating_rows)).toBe(0);
    }

    // Seed 1 cross-org row created before composite FK 0055:
    // support_kb_edit_proposals (0049) pointing to a support_kb_documents row of another org.
    const orgA = (
      await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('mo08-sql-a', 'SQL Org A') RETURNING id")
    ).rows[0]!.id;
    const orgB = (
      await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('mo08-sql-b', 'SQL Org B') RETURNING id")
    ).rows[0]!.id;
    const projA = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'mo08-proj-a', 'Proj A') RETURNING id",
        [orgA],
      )
    ).rows[0]!.id;
    const projB = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'mo08-proj-b', 'Proj B') RETURNING id",
        [orgB],
      )
    ).rows[0]!.id;
    const prodA = (
      await pool.query<{ id: string }>(
        "INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'mo08-prod-a', 'Prod A') RETURNING id",
        [orgA, projA],
      )
    ).rows[0]!.id;
    const prodB = (
      await pool.query<{ id: string }>(
        "INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'mo08-prod-b', 'Prod B') RETURNING id",
        [orgB, projB],
      )
    ).rows[0]!.id;
    const envA = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
         VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_mo08_sql_a1', 'env:AIDEV_SECRET_MO08_STG') RETURNING id`,
        [orgA, prodA],
      )
    ).rows[0]!.id;
    const convA = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
         VALUES ($1, $2, $3, $4, 'usr-1', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
        [orgA, projA, envA, VALID_SHA, createHash("sha256").update("tok-mo08-a").digest()],
      )
    ).rows[0]!.id;
    const ticketA = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
         VALUES ($1, $2, $3, $4, $5, $6, 'usr-1', 'bug', 'Ticket MO08', 'Desc') RETURNING id`,
        [orgA, projA, prodA, envA, convA, VALID_SHA],
      )
    ).rows[0]!.id;
    const docB = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_kb_documents (org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, created_by)
         VALUES ($1, $2, 'faq-mo08-b', 1, 'Doc B', 'Body B', $3, 900000001) RETURNING id`,
        [orgB, prodB, VALID_SHA],
      )
    ).rows[0]!.id;

    await pool.query(
      `INSERT INTO support_kb_edit_proposals (
         org_id, product_id, product, ticket_id, document_id, base_revision, base_content_sha256,
         change_kind, reviewer_notes, checks, warnings, untrusted_feedback_excerpt, created_by_github_user_id
       ) VALUES ($1, $2, 'mo08-prod-a', $3, $4, 1, $5, 'missing_step', '["note"]'::jsonb, '{"ok":true}'::jsonb, '[]'::jsonb, 'excerpt', 900000003)`,
      [orgA, prodA, ticketA, docB, VALID_SHA],
    );

    const dirtyRes = await pool.query<CheckRow>(pre0051Query);
    const propRow = dirtyRes.rows.find((r) => r.constraint_name === "support_kb_edit_proposals_document_same_org_fk");
    expect(propRow).toBeDefined();
    expect(Number(propRow!.violating_rows)).toBe(1);
  });

  it("runs both queries cleanly on 0054 and detects cross-org worker_instances in the second query (> 0)", async () => {
    await migrateUp(pool, migDir54);

    const cleanPre = await pool.query<CheckRow>(pre0051Query);
    const cleanPost = await pool.query<CheckRow>(post0051Query);
    expect(cleanPre.rows.length).toBe(5);
    expect(cleanPost.rows.length).toBe(1);
    for (const row of [...cleanPre.rows, ...cleanPost.rows]) {
      expect(Number(row.violating_rows)).toBe(0);
    }

    const orgA = (
      await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('mo08-54-a', 'SQL 54 A') RETURNING id")
    ).rows[0]!.id;
    const orgB = (
      await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('mo08-54-b', 'SQL 54 B') RETURNING id")
    ).rows[0]!.id;
    const credB = (
      await pool.query<{ id: string }>(
        `INSERT INTO runner_credentials (org_id, label, token_sha256, max_concurrency, created_by_github_user_id, expires_at)
         VALUES ($1, 'runner-mo08-b', $2, 1, 900000001, now() + interval '7 days') RETURNING id`,
        [orgB, "c".repeat(64)],
      )
    ).rows[0]!.id;

    await pool.query(
      "INSERT INTO worker_instances (label, org_id, runner_credential_id) VALUES ('wi-mo08-cross', $1, $2)",
      [orgA, credB],
    );

    const dirtyPost = await pool.query<CheckRow>(post0051Query);
    expect(dirtyPost.rows).toEqual([
      {
        constraint_name: "worker_instances_runner_credential_same_org_fk",
        violating_rows: "1",
      },
    ]);
  });
});
