import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, tableNames, testPool } from "./helpers";

const TENANT_HASH_A = "a".repeat(64);
const DIGEST_A = `sha256:${"d".repeat(64)}`;
const SHA_A = "e".repeat(40);
const API_IMG = `ghcr.io/example/api@sha256:${"1".repeat(64)}`;
const WEB_IMG = `ghcr.io/example/web@sha256:${"2".repeat(64)}`;

describe(
  "support_ticket_fix_verifications migration up/down and constraints (TICKET-FIXED-1)",
  { timeout: 120_000 },
  () => {
    let pool: Pool;
    const target = loadMigrations().find((m) => m.name === "support_ticket_fix_verifications");
    if (!target) throw new Error("support_ticket_fix_verifications migration not found");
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

    it("applies up -> down -> up cleanly when empty", async () => {
      await migrateUp(pool, migDir);
      expect(await tableNames(pool)).toContain("support_ticket_fix_verifications");

      const reverted = await migrateDown(pool, 1, migDir);
      expect(reverted[reverted.length - 1]).toBe(targetVersion);
      expect(await tableNames(pool)).not.toContain("support_ticket_fix_verifications");

      const reApplied = await migrateUp(pool, migDir);
      expect(reApplied).toEqual([targetVersion]);
    });

    async function seedFixture() {
      const userId = (
        await pool.query<{ id: string }>(
          "INSERT INTO users (github_user_id, github_login) VALUES (900000121, 'test-user-01') RETURNING id",
        )
      ).rows[0]!.id;

      const orgA = (
        await pool.query<{ id: string }>(
          "INSERT INTO orgs (slug, name) VALUES ('sfv-org-a', 'SFV Org A') RETURNING id",
        )
      ).rows[0]!.id;
      const orgB = (
        await pool.query<{ id: string }>(
          "INSERT INTO orgs (slug, name) VALUES ('sfv-org-b', 'SFV Org B') RETURNING id",
        )
      ).rows[0]!.id;

      const projA1 = (
        await pool.query<{ id: string }>(
          "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'sfv-proj-a1', 'SFV Proj A1') RETURNING id",
          [orgA],
        )
      ).rows[0]!.id;
      const projA2 = (
        await pool.query<{ id: string }>(
          "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'sfv-proj-a2', 'SFV Proj A2') RETURNING id",
          [orgA],
        )
      ).rows[0]!.id;
      const projB = (
        await pool.query<{ id: string }>(
          "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'sfv-proj-b', 'SFV Proj B') RETURNING id",
          [orgB],
        )
      ).rows[0]!.id;

      const setupSupportAndDeploy = async (
        orgId: string,
        projId: string,
        suffix: string,
        digestSuffix: string,
      ) => {
        const prodId = (
          await pool.query<{ id: string }>(
            "INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, $3, $3) RETURNING id",
            [orgId, projId, `sfv-prod-${suffix}`],
          )
        ).rows[0]!.id;
        const envId = (
          await pool.query<{ id: string }>(
            `INSERT INTO support_product_environments
               (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
             VALUES ($1, $2, 'production', ARRAY['https://app.example.com'], $3, 'env:AIDEV_SECRET_SUPPORT_SFV')
             RETURNING id`,
            [orgId, prodId, `pk_prd_sfv_${suffix}`],
          )
        ).rows[0]!.id;
        const digest = `sha256:${digestSuffix.repeat(64)}`;
        const relId = (
          await pool.query<{ id: string }>(
            `INSERT INTO support_product_releases
               (org_id, project_id, product_id, product_env_id, release_version, target_sha, release_manifest_digest, deployed_at)
             VALUES ($1, $2, $3, $4, '1.0.0', $5, $6, now())
             RETURNING id`,
            [orgId, projId, prodId, envId, SHA_A, digest],
          )
        ).rows[0]!.id;
        const manifestId = (
          await pool.query<{ id: string }>(
            `INSERT INTO release_manifests
               (org_id, project_id, release_version, target_sha, digest, kind, canonical_json, created_by_github_user_id)
             VALUES ($1, $2, '1.0.0', $3, $4, 'release_train', '{}', 900000121)
             RETURNING id`,
            [orgId, projId, SHA_A, digest],
          )
        ).rows[0]!.id;
        const commentId = Math.floor(Math.random() * 1_000_000) + 10;
        const approvalId = (
          await pool.query<{ id: string }>(
            `INSERT INTO release_approvals
               (org_id, project_id, manifest_id, environment, release_manifest_digest, target_sha, pipeline_run_id,
                decision, approver_github_user_id, source_comment_id, source_repo_id, source_comment_url, decided_at)
             VALUES ($1, $2, $3, 'production', $4, $5, 'run-1', 'approved', 900000121, $6, $7,
                     'https://github.com/org/repo/pull/1#issuecomment-1', now())
             RETURNING id`,
            [orgId, projId, manifestId, digest, SHA_A, commentId, commentId + 500],
          )
        ).rows[0]!.id;
        const gateId = Math.floor(Math.random() * 1_000_000) + 1000;
        const depId = (
          await pool.query<{ id: string }>(
            `INSERT INTO deployment_records
               (org_id, project_id, kind, release_manifest_digest, target_sha, api_image, web_image, pipeline_run_id,
                approval_receipt_id, gate_check_id, health_outcome, smoke_outcome, public_smoke_outcome, deployed_at)
             VALUES ($1, $2, 'deployed', $3, $4, $5, $6, 'run-1', $7, $8, 'passed', 'passed', 'passed', now())
             RETURNING id`,
            [orgId, projId, digest, SHA_A, API_IMG, WEB_IMG, approvalId, gateId],
          )
        ).rows[0]!.id;
        const convId = (
          await pool.query<{ id: string }>(
            `INSERT INTO support_conversations
               (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
             VALUES ($1, $2, $3, $4, 'usr_sfv_01', false, '1.0.0', $5, now() + interval '1 hour')
             RETURNING id`,
            [orgId, projId, envId, TENANT_HASH_A, createHash("sha256").update(`tok-sfv-${suffix}`).digest()],
          )
        ).rows[0]!.id;
        const ticketId = (
          await pool.query<{ id: string }>(
            `INSERT INTO support_tickets
               (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
             VALUES ($1, $2, $3, $4, $5, $6, 'usr_sfv_01', 'bug', 'Ticket SFV', 'Desc SFV')
             RETURNING id`,
            [orgId, projId, prodId, envId, convId, TENANT_HASH_A],
          )
        ).rows[0]!.id;
        return { prodId, envId, relId, depId, convId, ticketId };
      };

      const a1 = await setupSupportAndDeploy(orgA, projA1, "a1", "a");
      const a2 = await setupSupportAndDeploy(orgA, projA2, "a2", "b");
      const b = await setupSupportAndDeploy(orgB, projB, "b1", "c");
      void DIGEST_A;
      return { userId, orgA, orgB, projA1, projA2, projB, a1, a2, b };
    }

    it("enforces outcome field CHECKs, composite org/project FKs, immutability on UPDATE, cascade delete with ticket, and non-empty down refusal", async () => {
      await migrateUp(pool, migDir);
      const f = await seedFixture();

      // 1. CHECK constraints by outcome & method & reason
      const badChecks: Array<() => Promise<unknown>> = [
        // fixed missing product_release_id / deployment_record_id / method
        () =>
          pool.query(
            `INSERT INTO support_ticket_fix_verifications (org_id, ticket_id, project_id, outcome, created_by_user_id)
             VALUES ($1, $2, $3, 'fixed', $4)`,
            [f.orgA, f.a1.ticketId, f.projA1, f.userId],
          ),
        () =>
          pool.query(
            `INSERT INTO support_ticket_fix_verifications
               (org_id, ticket_id, project_id, outcome, product_release_id, deployment_record_id, method, created_by_user_id)
             VALUES ($1, $2, $3, 'fixed', $4, NULL, 'uat', $5)`,
            [f.orgA, f.a1.ticketId, f.projA1, f.a1.relId, f.userId],
          ),
        // not_fixed must have those 3 columns null
        () =>
          pool.query(
            `INSERT INTO support_ticket_fix_verifications
               (org_id, ticket_id, project_id, outcome, product_release_id, created_by_user_id)
             VALUES ($1, $2, $3, 'not_fixed', $4, $5)`,
            [f.orgA, f.a1.ticketId, f.projA1, f.a1.relId, f.userId],
          ),
        () =>
          pool.query(
            `INSERT INTO support_ticket_fix_verifications
               (org_id, ticket_id, project_id, outcome, method, created_by_user_id)
             VALUES ($1, $2, $3, 'not_fixed', 'smoke', $4)`,
            [f.orgA, f.a1.ticketId, f.projA1, f.userId],
          ),
        // invalid method / invalid outcome / blank or oversized reason
        () =>
          pool.query(
            `INSERT INTO support_ticket_fix_verifications
               (org_id, ticket_id, project_id, outcome, product_release_id, deployment_record_id, method, created_by_user_id)
             VALUES ($1, $2, $3, 'fixed', $4, $5, 'invalid_method', $6)`,
            [f.orgA, f.a1.ticketId, f.projA1, f.a1.relId, f.a1.depId, f.userId],
          ),
        () =>
          pool.query(
            `INSERT INTO support_ticket_fix_verifications
               (org_id, ticket_id, project_id, outcome, reason, created_by_user_id)
             VALUES ($1, $2, $3, 'not_fixed', '   ', $4)`,
            [f.orgA, f.a1.ticketId, f.projA1, f.userId],
          ),
        () =>
          pool.query(
            `INSERT INTO support_ticket_fix_verifications
               (org_id, ticket_id, project_id, outcome, reason, created_by_user_id)
             VALUES ($1, $2, $3, 'not_fixed', $4, $5)`,
            [f.orgA, f.a1.ticketId, f.projA1, "x".repeat(501), f.userId],
          ),
      ];
      for (const q of badChecks) {
        await expect(q()).rejects.toThrow();
      }

      // 2. Composite FK rejections: cross-org and cross-project (same org)
      const badFks: Array<() => Promise<unknown>> = [
        // ticket belongs to orgA, passed orgB
        () =>
          pool.query(
            `INSERT INTO support_ticket_fix_verifications (org_id, ticket_id, project_id, outcome, created_by_user_id)
             VALUES ($1, $2, $3, 'not_fixed', $4)`,
            [f.orgB, f.a1.ticketId, f.projB, f.userId],
          ),
        // ticket belongs to projA1, passed projA2
        () =>
          pool.query(
            `INSERT INTO support_ticket_fix_verifications (org_id, ticket_id, project_id, outcome, created_by_user_id)
             VALUES ($1, $2, $3, 'not_fixed', $4)`,
            [f.orgA, f.a1.ticketId, f.projA2, f.userId],
          ),
        // release belongs to projA2, ticket belongs to projA1
        () =>
          pool.query(
            `INSERT INTO support_ticket_fix_verifications
               (org_id, ticket_id, project_id, outcome, product_release_id, deployment_record_id, method, created_by_user_id)
             VALUES ($1, $2, $3, 'fixed', $4, $5, 'uat', $6)`,
            [f.orgA, f.a1.ticketId, f.projA1, f.a2.relId, f.a1.depId, f.userId],
          ),
        // deployment belongs to projA2, ticket belongs to projA1
        () =>
          pool.query(
            `INSERT INTO support_ticket_fix_verifications
               (org_id, ticket_id, project_id, outcome, product_release_id, deployment_record_id, method, created_by_user_id)
             VALUES ($1, $2, $3, 'fixed', $4, $5, 'uat', $6)`,
            [f.orgA, f.a1.ticketId, f.projA1, f.a1.relId, f.a2.depId, f.userId],
          ),
        // deployment belongs to orgB
        () =>
          pool.query(
            `INSERT INTO support_ticket_fix_verifications
               (org_id, ticket_id, project_id, outcome, product_release_id, deployment_record_id, method, created_by_user_id)
             VALUES ($1, $2, $3, 'fixed', $4, $5, 'uat', $6)`,
            [f.orgA, f.a1.ticketId, f.projA1, f.a1.relId, f.b.depId, f.userId],
          ),
      ];
      for (const q of badFks) {
        await expect(q()).rejects.toThrow();
      }

      // 3. Valid inserts (fixed + not_fixed) succeed with monotonic seq
      const ins1 = await pool.query<{ id: string; seq: string }>(
        `INSERT INTO support_ticket_fix_verifications
           (org_id, ticket_id, project_id, outcome, product_release_id, deployment_record_id, method, created_by_user_id)
         VALUES ($1, $2, $3, 'fixed', $4, $5, 'uat', $6)
         RETURNING id, seq::text`,
        [f.orgA, f.a1.ticketId, f.projA1, f.a1.relId, f.a1.depId, f.userId],
      );
      const ins2 = await pool.query<{ id: string; seq: string }>(
        `INSERT INTO support_ticket_fix_verifications
           (org_id, ticket_id, project_id, outcome, reason, created_by_user_id)
         VALUES ($1, $2, $3, 'not_fixed', 'Vẫn còn lỗi', $4)
         RETURNING id, seq::text`,
        [f.orgA, f.a1.ticketId, f.projA1, f.userId],
      );
      expect(Number(ins2.rows[0]!.seq)).toBeGreaterThan(Number(ins1.rows[0]!.seq));

      // 4. UPDATE is forbidden by trigger
      await expect(
        pool.query(
          "UPDATE support_ticket_fix_verifications SET outcome = 'not_fixed' WHERE id = $1",
          [ins1.rows[0]!.id],
        ),
      ).rejects.toThrow();

      // 5. Down migration refuses while table has data
      await expect(migrateDown(pool, 1, migDir)).rejects.toThrow(/contains records/);
      expect(await tableNames(pool)).toContain("support_ticket_fix_verifications");

      // 6. Deleting the ticket cascades to fix verifications (so retention works)
      await pool.query("DELETE FROM support_tickets WHERE id = $1", [f.a1.ticketId]);
      const left = await pool.query(
        "SELECT 1 FROM support_ticket_fix_verifications WHERE ticket_id = $1",
        [f.a1.ticketId],
      );
      expect(left.rowCount).toBe(0);
    });
  },
);
