import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

const VALID_SHA = "a".repeat(64);
const SHA40 = "b".repeat(40);

describe("0055_org_composite_fks migration up/down, validation, and cross-org FK enforcement (MO-08)", { timeout: 120_000 }, () => {
  let pool: Pool;
  const target = loadMigrations().find((m) => m.name === "org_composite_fks");
  if (!target) throw new Error("org_composite_fks migration not found");
  const targetVersion = target.version;
  let migDir54: string;
  let migDir55: string;

  beforeAll(() => {
    pool = testPool();
    migDir54 = migrationsDirUpTo("0054");
    migDir55 = migrationsDirUpTo(targetVersion);
  });

  beforeEach(async () => {
    await resetSchema(pool);
  });

  afterAll(async () => {
    cleanupMigrationsDir(migDir54);
    cleanupMigrationsDir(migDir55);
    await pool?.end();
  });

  it("applies 0055 up -> down -> up cleanly", async () => {
    expect(targetVersion).toBe("0055");

    await migrateUp(pool, migDir55);

    const fksAfterUp = await pool.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
        WHERE conname IN (
          'support_kb_edit_proposals_document_same_org_fk',
          'tasks_epic_same_org_fk',
          'tasks_sprint_same_org_fk',
          'epics_milestone_same_org_fk',
          'task_pull_requests_project_repo_same_org_fk',
          'worker_instances_runner_credential_same_org_fk'
        )
        ORDER BY conname`,
    );
    expect(fksAfterUp.rows).toHaveLength(6);

    const reverted = await migrateDown(pool, 1, migDir55);
    expect(reverted).toEqual(["0055"]);

    const fksAfterDown = await pool.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
        WHERE conname IN (
          'support_kb_edit_proposals_document_same_org_fk',
          'tasks_epic_same_org_fk',
          'tasks_sprint_same_org_fk',
          'epics_milestone_same_org_fk',
          'task_pull_requests_project_repo_same_org_fk',
          'worker_instances_runner_credential_same_org_fk'
        )`,
    );
    expect(fksAfterDown.rows).toHaveLength(0);

    const restoredFks = await pool.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
        WHERE conname IN (
          'support_kb_edit_proposals_document_id_fkey',
          'tasks_epic_same_project_fk',
          'tasks_sprint_same_project_fk',
          'epics_milestone_same_project_fk',
          'task_pull_requests_project_repo_fk'
        )`,
    );
    expect(restoredFks.rows).toHaveLength(5);

    const reApplied = await migrateUp(pool, migDir55);
    expect(reApplied).toEqual(["0055"]);
  });

  it("blocks cross-org references on all 6 new composite FKs and allows NULLs for worker_instances (MATCH SIMPLE)", async () => {
    await migrateUp(pool, migDir55);

    const orgA = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('fk-org-a', 'FK Org A') RETURNING id")).rows[0]!.id;
    const orgB = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('fk-org-b', 'FK Org B') RETURNING id")).rows[0]!.id;
    const projA = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'fk-proj-a', 'FK Proj A') RETURNING id", [orgA])).rows[0]!.id;
    const projB = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'fk-proj-b', 'FK Proj B') RETURNING id", [orgB])).rows[0]!.id;

    // 1. support_kb_edit_proposals_document_same_org_fk
    const prodA = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'fk-prod-a', 'FK Prod A') RETURNING id", [orgA, projA])).rows[0]!.id;
    const prodB = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'fk-prod-b', 'FK Prod B') RETURNING id", [orgB, projB])).rows[0]!.id;
    const envA = (await pool.query<{ id: string }>(
      `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
       VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_fk_org_a1', 'env:AIDEV_SECRET_FK_STG') RETURNING id`,
      [orgA, prodA],
    )).rows[0]!.id;
    const convA = (await pool.query<{ id: string }>(
      `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
       VALUES ($1, $2, $3, $4, 'usr-1', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
      [orgA, projA, envA, VALID_SHA, createHash("sha256").update("tok-fk-a").digest()],
    )).rows[0]!.id;
    const ticketA = (await pool.query<{ id: string }>(
      `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
       VALUES ($1, $2, $3, $4, $5, $6, 'usr-1', 'bug', 'Ticket FK', 'Desc') RETURNING id`,
      [orgA, projA, prodA, envA, convA, VALID_SHA],
    )).rows[0]!.id;
    const docB = (await pool.query<{ id: string }>(
      "INSERT INTO support_kb_documents (org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, created_by) VALUES ($1, $2, 'faq-b', 1, 'Doc B', 'Body B', $3, 900000001) RETURNING id",
      [orgB, prodB, VALID_SHA],
    )).rows[0]!.id;

    await expect(
      pool.query(
        `INSERT INTO support_kb_edit_proposals (org_id, product_id, product, ticket_id, document_id, base_revision, base_content_sha256, change_kind, reviewer_notes, checks, warnings, untrusted_feedback_excerpt, created_by_github_user_id)
         VALUES ($1, $2, 'fk-prod-a', $3, $4, 1, $5, 'missing_step', '["note"]'::jsonb, '{"ok":true}'::jsonb, '[]'::jsonb, 'excerpt', 900000003)`,
        [orgA, prodA, ticketA, docB, VALID_SHA],
      ),
    ).rejects.toThrow(/support_kb_edit_proposals_document_same_org_fk/);

    // 2. epics_milestone_same_org_fk
    const msB = (await pool.query<{ id: string }>(
      "INSERT INTO milestones (org_id, project_id, slug, title) VALUES ($1, $2, 'fk-ms-b', 'MS B') RETURNING id",
      [orgB, projB],
    )).rows[0]!.id;
    await expect(
      pool.query("INSERT INTO epics (org_id, project_id, slug, title, milestone_id) VALUES ($1, $2, 'fk-epic-a', 'Epic A', $3)", [orgA, projA, msB]),
    ).rejects.toThrow(/epics_milestone_same_org_fk/);

    // 3. tasks_epic_same_org_fk & 4. tasks_sprint_same_org_fk
    const epicB = (await pool.query<{ id: string }>(
      "INSERT INTO epics (org_id, project_id, slug, title) VALUES ($1, $2, 'fk-epic-b', 'Epic B') RETURNING id",
      [orgB, projB],
    )).rows[0]!.id;
    const sprintB = (await pool.query<{ id: string }>(
      "INSERT INTO sprints (org_id, project_id, number, name, start_date, end_date, status) VALUES ($1, $2, 1, 'Sprint B', '2026-01-01', '2026-01-14', 'PLANNED') RETURNING id",
      [orgB, projB],
    )).rows[0]!.id;

    await expect(
      pool.query("INSERT INTO tasks (org_id, project_id, number, title, epic_id) VALUES ($1, $2, 1, 'Task 1', $3)", [orgA, projA, epicB]),
    ).rejects.toThrow(/tasks_epic_same_org_fk/);

    await expect(
      pool.query("INSERT INTO tasks (org_id, project_id, number, title, sprint_id) VALUES ($1, $2, 2, 'Task 2', $3)", [orgA, projA, sprintB]),
    ).rejects.toThrow(/tasks_sprint_same_org_fk/);

    // 5. task_pull_requests_project_repo_same_org_fk
    const taskA = (await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 3, 'Task A') RETURNING id",
      [orgA, projA],
    )).rows[0]!.id;
    await pool.query("INSERT INTO github_repositories (id, full_name) VALUES (900001, 'org-b/repo-b')");
    await pool.query("INSERT INTO project_repositories (org_id, project_id, repo_id) VALUES ($1, $2, 900001)", [orgB, projB]);
    await pool.query(
      `INSERT INTO github_pull_requests (repo_id, number, gh_id, title, state, head_ref, head_sha, base_ref, base_sha, gh_updated_at)
       VALUES (900001, 10, 900010, 'PR 10', 'open', 'feat/x', $1, 'main', $1, now())`,
      [SHA40],
    );
    await expect(
      pool.query(
        `INSERT INTO task_pull_requests (org_id, project_id, task_id, repo_id, pr_number, matched_by)
         VALUES ($1, $2, $3, 900001, 10, 'branch')`,
        [orgA, projA, taskA],
      ),
    ).rejects.toThrow(/task_pull_requests_project_repo_same_org_fk/);

    // 6. worker_instances_runner_credential_same_org_fk
    const credB = (await pool.query<{ id: string }>(
      `INSERT INTO runner_credentials (org_id, label, token_sha256, max_concurrency, created_by_github_user_id, expires_at)
       VALUES ($1, 'runner-b', $2, 1, 900000001, now() + interval '7 days') RETURNING id`,
      [orgB, "c".repeat(64)],
    )).rows[0]!.id;

    await expect(
      pool.query(
        "INSERT INTO worker_instances (label, org_id, runner_credential_id) VALUES ('wi-cross', $1, $2)",
        [orgA, credB],
      ),
    ).rejects.toThrow(/worker_instances_runner_credential_same_org_fk/);

    // MATCH SIMPLE allows NULL runner_credential_id or NULL org_id
    await expect(
      pool.query("INSERT INTO worker_instances (label, org_id, runner_credential_id) VALUES ('wi-null-cred', $1, NULL)", [orgA]),
    ).resolves.toBeDefined();
    await expect(
      pool.query("INSERT INTO worker_instances (label, org_id, runner_credential_id) VALUES ('wi-null-org', NULL, $1)", [credB]),
    ).resolves.toBeDefined();
  });

  it("fails clearly during migration when pre-existing cross-org data violates a composite FK", async () => {
    await migrateUp(pool, migDir54);

    const orgA = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('viol-org-a', 'Viol Org A') RETURNING id")).rows[0]!.id;
    const orgB = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('viol-org-b', 'Viol Org B') RETURNING id")).rows[0]!.id;
    const projA = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'viol-proj-a', 'Viol Proj A') RETURNING id", [orgA])).rows[0]!.id;
    const projB = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'viol-proj-b', 'Viol Proj B') RETURNING id", [orgB])).rows[0]!.id;

    const prodA = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'viol-prod-a', 'Viol Prod A') RETURNING id", [orgA, projA])).rows[0]!.id;
    const prodB = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'viol-prod-b', 'Viol Prod B') RETURNING id", [orgB, projB])).rows[0]!.id;
    const envA = (await pool.query<{ id: string }>(
      `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
       VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_viol_a1', 'env:AIDEV_SECRET_VIOL_STG') RETURNING id`,
      [orgA, prodA],
    )).rows[0]!.id;
    const convA = (await pool.query<{ id: string }>(
      `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
       VALUES ($1, $2, $3, $4, 'usr-1', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
      [orgA, projA, envA, VALID_SHA, createHash("sha256").update("tok-viol-a").digest()],
    )).rows[0]!.id;
    const ticketA = (await pool.query<{ id: string }>(
      `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
       VALUES ($1, $2, $3, $4, $5, $6, 'usr-1', 'bug', 'Ticket Viol', 'Desc') RETURNING id`,
      [orgA, projA, prodA, envA, convA, VALID_SHA],
    )).rows[0]!.id;
    const docB = (await pool.query<{ id: string }>(
      "INSERT INTO support_kb_documents (org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, created_by) VALUES ($1, $2, 'faq-viol-b', 1, 'Doc Viol B', 'Body Viol B', $3, 900000001) RETURNING id",
      [orgB, prodB, VALID_SHA],
    )).rows[0]!.id;

    // Allowed under 0054 because 0049 only checked document_id
    await pool.query(
      `INSERT INTO support_kb_edit_proposals (org_id, product_id, product, ticket_id, document_id, base_revision, base_content_sha256, change_kind, reviewer_notes, checks, warnings, untrusted_feedback_excerpt, created_by_github_user_id)
       VALUES ($1, $2, 'viol-prod-a', $3, $4, 1, $5, 'missing_step', '["note"]'::jsonb, '{"ok":true}'::jsonb, '[]'::jsonb, 'excerpt', 900000003)`,
      [orgA, prodA, ticketA, docB, VALID_SHA],
    );

    await expect(migrateUp(pool, migDir55)).rejects.toThrow(
      /Cannot validate support_kb_edit_proposals_document_same_org_fk: 1 violating row\(s\) found/,
    );
  });
});
