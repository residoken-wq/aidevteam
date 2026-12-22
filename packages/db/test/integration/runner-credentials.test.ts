import { createHash } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  CliUsageError,
  createOrg,
  createRunnerCredential,
  listRunnerCredentials,
  migrateUp,
  revokeRunnerCredential,
} from "../../src/index";
import { resetSchema, testPool } from "./helpers";

const ALLOWLIST_ID = 900000101;
const NON_ALLOWLIST_ID = 900000102;

describe("runner credentials admin (MO-04)", { timeout: 60_000 }, () => {
  const pool = testPool();

  beforeEach(async () => {
    await resetSchema(pool);
    await migrateUp(pool);
    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'Test User 01')", [ALLOWLIST_ID]);
    await createOrg(pool, "alpha-test", "Alpha Test Org");
  });

  afterAll(async () => {
    await pool.end();
  });

  it("creates, lists (prefix only), and revokes runner credentials with audit and no plaintext in DB", async () => {
    const created = await createRunnerCredential(pool, {
      orgSlug: "alpha-test",
      label: "runner-alpha-1",
      expiresDays: 30,
      githubUserId: ALLOWLIST_ID,
      maxConcurrency: 2,
    });

    expect(created.token).toMatch(/^rnr_[A-Za-z0-9_-]{43}$/);
    expect(created.maxConcurrency).toBe(2);
    const expectedSha = createHash("sha256").update(created.token).digest("hex");
    expect(created.tokenSha256Prefix).toBe(expectedSha.slice(0, 8));

    // Plaintext token must never appear in runner_credentials or audit_events.
    const dbRow = await pool.query<{ token_sha256: string }>(
      "SELECT token_sha256 FROM runner_credentials WHERE id = $1",
      [created.id],
    );
    expect(dbRow.rows[0]?.token_sha256).toBe(expectedSha);

    const audits = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
      "SELECT action, metadata FROM audit_events WHERE target_id = $1 ORDER BY occurred_at ASC",
      [created.id],
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]!.action).toBe("admin.runner_credential_created");
    expect(JSON.stringify(audits.rows[0]!.metadata)).not.toContain(created.token);
    expect(JSON.stringify(audits.rows[0]!.metadata)).not.toContain(expectedSha);

    const listed = await listRunnerCredentials(pool, "alpha-test");
    expect(listed).toHaveLength(1);
    expect(listed[0]!.id).toBe(created.id);
    expect(listed[0]!.tokenSha256Prefix).toBe(expectedSha.slice(0, 8));
    expect(JSON.stringify(listed[0])).not.toContain(created.token);
    expect(JSON.stringify(listed[0])).not.toContain(expectedSha);

    const revoked = await revokeRunnerCredential(pool, {
      credentialId: created.id,
      githubUserId: ALLOWLIST_ID,
    });
    expect(revoked.revoked).toBe(true);
    expect(revoked.revokedAt).not.toBeNull();

    const revokedAgain = await revokeRunnerCredential(pool, {
      credentialId: created.id,
      githubUserId: ALLOWLIST_ID,
    });
    expect(revokedAgain.revoked).toBe(false);

    const auditsAfter = await pool.query<{ action: string }>(
      "SELECT action FROM audit_events WHERE target_id = $1 ORDER BY occurred_at ASC",
      [created.id],
    );
    expect(auditsAfter.rows.map((r) => r.action)).toEqual([
      "admin.runner_credential_created",
      "admin.runner_credential_revoked",
    ]);
  });

  it("enforces allowlist, bounds, and DB constraints", async () => {
    await expect(
      createRunnerCredential(pool, {
        orgSlug: "alpha-test",
        label: "runner-1",
        expiresDays: 30,
        githubUserId: NON_ALLOWLIST_ID,
      }),
    ).rejects.toThrow(/allowlist/);

    await expect(
      createRunnerCredential(pool, {
        orgSlug: "alpha-test",
        label: "runner-1",
        expiresDays: 91,
        githubUserId: ALLOWLIST_ID,
      }),
    ).rejects.toThrow(CliUsageError);

    await expect(
      createRunnerCredential(pool, {
        orgSlug: "alpha-test",
        label: "runner-1",
        expiresDays: 10,
        githubUserId: ALLOWLIST_ID,
        maxConcurrency: 3,
      }),
    ).rejects.toThrow(CliUsageError);

    await expect(
      pool.query(
        `INSERT INTO runner_credentials (org_id, label, token_sha256, max_concurrency, created_by_github_user_id, expires_at)
         VALUES ((SELECT id FROM orgs WHERE slug = 'alpha-test'), 'bad', 'not-hex', 1, $1, now() + interval '1 day')`,
        [ALLOWLIST_ID],
      ),
    ).rejects.toThrow();
  });
});
