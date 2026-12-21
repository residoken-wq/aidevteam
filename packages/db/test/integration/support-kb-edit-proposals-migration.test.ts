import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, tableNames, testPool } from "./helpers";

const VALID_SHA = "a".repeat(64);

describe(
  "0049_support_kb_edit_proposals migration up/down, four-eyes and immutability (P9-06B)",
  { timeout: 120_000 },
  () => {
    let pool: Pool;
    const target = loadMigrations().find((m) => m.name === "support_kb_edit_proposals");
    if (!target) throw new Error("support_kb_edit_proposals migration not found");
    const targetVersion = target.version;
    let migDir: string;

    beforeAll(() => {
      pool = testPool();
      migDir = migrationsDirUpTo(targetVersion);
    });

    beforeEach(async () => {
      await resetSchema(pool);
    });

    afterAll(async () => {
      cleanupMigrationsDir(migDir);
      await pool?.end();
    });

    it("applies 0049 up -> down -> up cleanly", async () => {
      expect(targetVersion).toBe("0049");

      await migrateUp(pool, migDir);
      const tablesAfterUp = await tableNames(pool);
      expect(tablesAfterUp).toContain("support_kb_edit_proposals");

      const reverted = await migrateDown(pool, 1, migDir);
      expect(reverted[reverted.length - 1]).toBe("0049");

      const tablesAfterDown = await tableNames(pool);
      expect(tablesAfterDown).not.toContain("support_kb_edit_proposals");

      const procRes = await pool.query<{ proname: string }>(
        `SELECT proname FROM pg_proc
          WHERE proname IN ('support_kb_edit_proposals_enforce_mutation', 'support_kb_edit_proposals_no_delete_reviewed')`,
      );
      expect(procRes.rows).toHaveLength(0);

      const reApplied = await migrateUp(pool, migDir);
      expect(reApplied).toEqual(["0049"]);
    });

    it("enforces same-org FK, four-eyes constraint, and immutability after approval/rejection", async () => {
      await migrateUp(pool, migDir);

      const orgA = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('prop-org-a', 'Prop Org A') RETURNING id")).rows[0]!.id;
      const orgB = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('prop-org-b', 'Prop Org B') RETURNING id")).rows[0]!.id;
      const projA = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'prop-proj-a', 'Prop Proj A') RETURNING id", [orgA])).rows[0]!.id;
      const projB = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'prop-proj-b', 'Prop Proj B') RETURNING id", [orgB])).rows[0]!.id;
      const prodA = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'prop-prod-a', 'Prop Prod A') RETURNING id", [orgA, projA])).rows[0]!.id;
      const prodB = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'prop-prod-b', 'Prop Prod B') RETURNING id", [orgB, projB])).rows[0]!.id;
      const envA = (await pool.query<{ id: string }>(
        `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
         VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_prop_org_a1', 'env:AIDEV_SECRET_PROP_STG') RETURNING id`,
        [orgA, prodA],
      )).rows[0]!.id;
      const convA = (await pool.query<{ id: string }>(
        `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
         VALUES ($1, $2, $3, $4, 'usr-1', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
        [orgA, projA, envA, VALID_SHA, createHash("sha256").update("tok-prop-a").digest()],
      )).rows[0]!.id;
      const ticketA = (await pool.query<{ id: string }>(
        `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
         VALUES ($1, $2, $3, $4, $5, $6, 'usr-1', 'bug', 'Ticket 01', 'Need step 2') RETURNING id`,
        [orgA, projA, prodA, envA, convA, VALID_SHA],
      )).rows[0]!.id;
      const docA = (await pool.query<{ id: string }>("INSERT INTO support_kb_documents (org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, created_by) VALUES ($1, $2, 'faq-1', 1, 'Doc 01', 'Body 01', $3, 900000001) RETURNING id", [orgA, prodA, VALID_SHA])).rows[0]!.id;

      // Cross-org product FK rejected
      await expect(
        pool.query(
          `INSERT INTO support_kb_edit_proposals (org_id, product_id, product, ticket_id, document_id, base_revision, base_content_sha256, change_kind, reviewer_notes, checks, warnings, untrusted_feedback_excerpt, created_by_github_user_id)
           VALUES ($1, $2, 'prop-prod-b', $3, $4, 1, $5, 'missing_step', '["review_missing_step"]'::jsonb, '{"product_matches":true}'::jsonb, '[]'::jsonb, '[BEGIN UNTRUSTED FEEDBACK]', 900000003)`,
          [orgA, prodB, ticketA, docA, VALID_SHA],
        ),
      ).rejects.toThrow();

      // Valid pending proposal
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO support_kb_edit_proposals (org_id, product_id, product, ticket_id, document_id, base_revision, base_content_sha256, change_kind, reviewer_notes, checks, warnings, untrusted_feedback_excerpt, created_by_github_user_id)
         VALUES ($1, $2, 'prop-prod-a', $3, $4, 1, $5, 'missing_step', '["review_missing_step"]'::jsonb, '{"product_matches":true}'::jsonb, '[]'::jsonb, '[BEGIN UNTRUSTED FEEDBACK]', 900000003)
         RETURNING id`,
        [orgA, prodA, ticketA, docA, VALID_SHA],
      );
      const proposalId = inserted.rows[0]!.id;

      // Four-eyes check: same reviewer as creator rejected
      await expect(
        pool.query(
          `UPDATE support_kb_edit_proposals
              SET status = 'approved', reviewed_by_github_user_id = 900000003, reviewed_at = now()
            WHERE id = $1`,
          [proposalId],
        ),
      ).rejects.toThrow();

      // Different reviewer succeeds
      await pool.query(
        `UPDATE support_kb_edit_proposals
            SET status = 'approved', reviewed_by_github_user_id = 900000001, reviewed_at = now()
          WHERE id = $1`,
        [proposalId],
      );

      // Approved record is immutable (update and delete rejected)
      await expect(
        pool.query(
          `UPDATE support_kb_edit_proposals
              SET status = 'rejected', reviewed_by_github_user_id = 900000002, reviewed_at = now()
            WHERE id = $1`,
          [proposalId],
        ),
      ).rejects.toThrow();

      await expect(
        pool.query(`DELETE FROM support_kb_edit_proposals WHERE id = $1`, [proposalId]),
      ).rejects.toThrow();
    });
  },
);
