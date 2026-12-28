import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, tableNames, testPool } from "./helpers";

const TENANT_HASH_A = "a".repeat(64);
const TENANT_HASH_B = "b".repeat(64);

const INSERT_CONFIG = `INSERT INTO support_product_connector_configs
  (org_id, product_id, product_env_id, provider, api_base_url, provider_org_slug, provider_project_ref, read_token_secret_ref)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
  RETURNING id, enabled`;

const INSERT_LINK = `INSERT INTO support_ticket_evidence_links
  (org_id, product_id, product_env_id, ticket_id, provider, external_ref_id, external_url, summary_redacted, metadata_redacted, fetch_status, fetched_by_user_id, fetched_by_github_user_id)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12)
  RETURNING id`;

describe("0062_support_evidence_connectors migration up/down and constraints (P8-06B)", { timeout: 120_000 }, () => {
  let pool: Pool;
  const target = loadMigrations().find((m) => m.name === "support_evidence_connectors");
  if (!target) throw new Error("support_evidence_connectors migration not found");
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

  it("applies 0062 up -> down -> up cleanly", async () => {
    expect(targetVersion).toBe("0062");

    await migrateUp(pool, migDir);
    const tablesUp = await tableNames(pool);
    expect(tablesUp).toContain("support_product_connector_configs");
    expect(tablesUp).toContain("support_ticket_evidence_links");

    const reverted = await migrateDown(pool, 1, migDir);
    expect(reverted[reverted.length - 1]).toBe("0062");
    const tablesDown = await tableNames(pool);
    expect(tablesDown).not.toContain("support_ticket_evidence_links");
    expect(tablesDown).not.toContain("support_product_connector_configs");

    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual(["0062"]);
  });

  async function seedData() {
    const userA = (
      await pool.query<{ id: string }>(
        "INSERT INTO users (github_user_id, github_login) VALUES (900000601, 'test-user-01') RETURNING id",
      )
    ).rows[0]!.id;

    const orgA = (
      await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('ev-org-a', 'EV Org A') RETURNING id")
    ).rows[0]!.id;
    const orgB = (
      await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('ev-org-b', 'EV Org B') RETURNING id")
    ).rows[0]!.id;

    const projA1 = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'ev-proj-a1', 'EV Proj A1') RETURNING id",
        [orgA],
      )
    ).rows[0]!.id;
    const projA2 = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'ev-proj-a2', 'EV Proj A2') RETURNING id",
        [orgA],
      )
    ).rows[0]!.id;
    const projB = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'ev-proj-b', 'EV Proj B') RETURNING id",
        [orgB],
      )
    ).rows[0]!.id;

    const prodA1 = (
      await pool.query<{ id: string }>(
        "INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'ev-prod-a1', 'EV Prod A1') RETURNING id",
        [orgA, projA1],
      )
    ).rows[0]!.id;
    const prodA2 = (
      await pool.query<{ id: string }>(
        "INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'ev-prod-a2', 'EV Prod A2') RETURNING id",
        [orgA, projA2],
      )
    ).rows[0]!.id;
    const prodB = (
      await pool.query<{ id: string }>(
        "INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'ev-prod-b', 'EV Prod B') RETURNING id",
        [orgB, projB],
      )
    ).rows[0]!.id;

    const envA1 = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
         VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_ev_org_a1', 'env:AIDEV_SECRET_SUPPORT_EVA1') RETURNING id`,
        [orgA, prodA1],
      )
    ).rows[0]!.id;
    const envA2 = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
         VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_ev_org_a2', 'env:AIDEV_SECRET_SUPPORT_EVA2') RETURNING id`,
        [orgA, prodA2],
      )
    ).rows[0]!.id;
    const envB = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
         VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_ev_org_b1', 'env:AIDEV_SECRET_SUPPORT_EVB1') RETURNING id`,
        [orgB, prodB],
      )
    ).rows[0]!.id;

    const convA1 = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
         VALUES ($1, $2, $3, $4, 'usr_ev_01', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
        [orgA, projA1, envA1, TENANT_HASH_A, createHash("sha256").update("tok-ev-a1").digest()],
      )
    ).rows[0]!.id;
    const convA2 = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
         VALUES ($1, $2, $3, $4, 'usr_ev_02', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
        [orgA, projA2, envA2, TENANT_HASH_A, createHash("sha256").update("tok-ev-a2").digest()],
      )
    ).rows[0]!.id;
    const convB = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
         VALUES ($1, $2, $3, $4, 'usr_ev_03', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
        [orgB, projB, envB, TENANT_HASH_B, createHash("sha256").update("tok-ev-b1").digest()],
      )
    ).rows[0]!.id;

    const mkTicket = async (
      orgId: string,
      projId: string,
      prodId: string,
      envId: string,
      convId: string,
      tenant: string,
      title: string,
    ) =>
      (
        await pool.query<{ id: string }>(
          `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
           VALUES ($1, $2, $3, $4, $5, $6, 'usr_ev_01', 'bug', $7, 'Desc') RETURNING id`,
          [orgId, projId, prodId, envId, convId, tenant, title],
        )
      ).rows[0]!.id;

    const tA1 = await mkTicket(orgA, projA1, prodA1, envA1, convA1, TENANT_HASH_A, "Ticket A1");
    const tA2 = await mkTicket(orgA, projA2, prodA2, envA2, convA2, TENANT_HASH_A, "Ticket A2");
    const tB = await mkTicket(orgB, projB, prodB, envB, convB, TENANT_HASH_B, "Ticket B");

    return { userA, orgA, orgB, prodA1, prodA2, prodB, envA1, envA2, envB, tA1, tA2, tB };
  }

  it("enforces connector config defaults, secret_ref checks, same-org/product FK, uniqueness, and cascade delete", async () => {
    await migrateUp(pool, migDir);
    const { orgA, orgB, prodA1, prodA2, envA1, envB } = await seedData();

    // enabled defaults to false; supports both sentry and posthog
    const cfgSentry = await pool.query<{ id: string; enabled: boolean }>(INSERT_CONFIG, [
      orgA,
      prodA1,
      envA1,
      "sentry",
      "https://sentry.io",
      "acme-org",
      "web-app",
      "env:AIDEV_SECRET_SUPPORT_SENTRY_STG",
    ]);
    expect(cfgSentry.rows[0]!.enabled).toBe(false);

    const cfgPosthog = await pool.query<{ id: string; enabled: boolean }>(INSERT_CONFIG, [
      orgA,
      prodA1,
      envA1,
      "posthog",
      "https://us.posthog.com",
      null,
      "42",
      "file:/run/secrets/support-posthog-stg",
    ]);
    expect(cfgPosthog.rows[0]!.enabled).toBe(false);

    // Duplicate (org_id, product_env_id, provider) rejected
    await expect(
      pool.query(INSERT_CONFIG, [
        orgA,
        prodA1,
        envA1,
        "sentry",
        "https://sentry.io",
        "acme-org",
        "web-app",
        "env:AIDEV_SECRET_SUPPORT_SENTRY_STG",
      ]),
    ).rejects.toThrow(/unique|duplicate/i);

    // Cross-org product_env FK rejected
    await expect(
      pool.query(INSERT_CONFIG, [
        orgA,
        prodA1,
        envB,
        "sentry",
        "https://sentry.io",
        "acme-org",
        "web-app",
        "env:AIDEV_SECRET_SUPPORT_SENTRY_STG",
      ]),
    ).rejects.toThrow();

    // Cross-product product_env FK within same org rejected
    await expect(
      pool.query(INSERT_CONFIG, [
        orgA,
        prodA2,
        envA1,
        "sentry",
        "https://sentry.io",
        "acme-org",
        "web-app",
        "env:AIDEV_SECRET_SUPPORT_SENTRY_STG",
      ]),
    ).rejects.toThrow();

    // Plaintext secret rejected
    await expect(
      pool.query(INSERT_CONFIG, [
        orgB,
        prodA1,
        envB,
        "sentry",
        "https://sentry.io",
        "acme-org",
        "web-app",
        "plaintext-token",
      ]),
    ).rejects.toThrow();

    // Non-https URL rejected
    await expect(
      pool.query(INSERT_CONFIG, [
        orgA,
        prodA2,
        envA1,
        "sentry",
        "http://sentry.io",
        "acme-org",
        "web-app",
        "env:AIDEV_SECRET_SUPPORT_SENTRY_STG",
      ]),
    ).rejects.toThrow();
  });

  it("enforces same-org/same-product FKs, idempotency unique, checks, and ON DELETE CASCADE on support_tickets", async () => {
    await migrateUp(pool, migDir);
    const { userA, orgA, prodA1, envA1, envA2, envB, tA1, tA2, tB } = await seedData();

    // Cross-org ticket rejected
    await expect(
      pool.query(INSERT_LINK, [
        orgA,
        prodA1,
        envA1,
        tB,
        "sentry",
        "0123456789abcdef0123456789abcdef",
        "https://sentry.io/organizations/acme/issues/1/",
        "Summary",
        '{"release":"1.0.0"}',
        "linked",
        userA,
        900000601,
      ]),
    ).rejects.toThrow();

    // Cross-product ticket rejected
    await expect(
      pool.query(INSERT_LINK, [
        orgA,
        prodA1,
        envA1,
        tA2,
        "sentry",
        "0123456789abcdef0123456789abcdef",
        "https://sentry.io/organizations/acme/issues/1/",
        "Summary",
        '{"release":"1.0.0"}',
        "linked",
        userA,
        900000601,
      ]),
    ).rejects.toThrow();

    // Cross-org env rejected
    await expect(
      pool.query(INSERT_LINK, [
        orgA,
        prodA1,
        envB,
        tA1,
        "sentry",
        "0123456789abcdef0123456789abcdef",
        "https://sentry.io/organizations/acme/issues/1/",
        "Summary",
        '{"release":"1.0.0"}',
        "linked",
        userA,
        900000601,
      ]),
    ).rejects.toThrow();

    // Cross-product env rejected
    await expect(
      pool.query(INSERT_LINK, [
        orgA,
        prodA1,
        envA2,
        tA1,
        "sentry",
        "0123456789abcdef0123456789abcdef",
        "https://sentry.io/organizations/acme/issues/1/",
        "Summary",
        '{"release":"1.0.0"}',
        "linked",
        userA,
        900000601,
      ]),
    ).rejects.toThrow();

    // Non-https external_url rejected
    await expect(
      pool.query(INSERT_LINK, [
        orgA,
        prodA1,
        envA1,
        tA1,
        "sentry",
        "0123456789abcdef0123456789abcdef",
        "http://sentry.io/organizations/acme/issues/1/",
        "Summary",
        '{"release":"1.0.0"}',
        "linked",
        userA,
        900000601,
      ]),
    ).rejects.toThrow();

    // Oversized metadata (>16384 bytes) rejected
    await expect(
      pool.query(INSERT_LINK, [
        orgA,
        prodA1,
        envA1,
        tA1,
        "sentry",
        "0123456789abcdef0123456789abcdef",
        "https://sentry.io/organizations/acme/issues/1/",
        "Summary",
        JSON.stringify({ blob: "x".repeat(16384) }),
        "linked",
        userA,
        900000601,
      ]),
    ).rejects.toThrow();

    // Valid sentry and posthog links succeed
    await pool.query(INSERT_LINK, [
      orgA,
      prodA1,
      envA1,
      tA1,
      "sentry",
      "0123456789abcdef0123456789abcdef",
      "https://sentry.io/organizations/acme/issues/1/",
      "Summary redacted",
      '{"release":"1.0.0"}',
      "linked",
      userA,
      900000601,
    ]);

    await pool.query(INSERT_LINK, [
      orgA,
      prodA1,
      envA1,
      tA1,
      "posthog",
      "ph_sess_01",
      "https://us.posthog.com/project/42/replay/ph_sess_01",
      "Session metadata redacted",
      '{"duration_sec":42}',
      "linked",
      userA,
      900000601,
    ]);

    // Idempotency unique (org_id, ticket_id, provider, external_ref_id) rejects duplicate
    await expect(
      pool.query(INSERT_LINK, [
        orgA,
        prodA1,
        envA1,
        tA1,
        "sentry",
        "0123456789abcdef0123456789abcdef",
        "https://sentry.io/organizations/acme/issues/1/",
        "Summary redacted",
        '{"release":"1.0.0"}',
        "linked",
        userA,
        900000601,
      ]),
    ).rejects.toThrow(/unique|duplicate/i);

    // Cascade delete when support_tickets row is deleted
    await pool.query("DELETE FROM support_tickets WHERE id = $1", [tA1]);
    const remaining = await pool.query("SELECT 1 FROM support_ticket_evidence_links WHERE ticket_id = $1", [tA1]);
    expect(remaining.rowCount).toBe(0);
  });
});
