import { createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

/** SEC-2: migration 0060 (webauthn_credentials, webauthn_challenges, sessions.step_up_*). */
describe("Migration 0060_webauthn_passkeys (SEC-2)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "webauthn_passkeys");
  if (!target) throw new Error("webauthn_passkeys migration not found");
  const targetVersion = target.version;
  let migDir: string;

  beforeEach(async () => {
    migDir = migDir ?? migrationsDirUpTo(targetVersion);
    await resetSchema(pool);
  });

  afterAll(async () => {
    cleanupMigrationsDir(migDir);
    await pool.end();
  });

  it("applies up → enforces constraints → blocks down with credentials → rolls back cleanly after delete → reapplies up", async () => {
    const versions = loadMigrations(migDir).map((m) => m.version);
    expect(await migrateUp(pool, migDir)).toEqual(versions);

    const userId = (
      await pool.query<{ id: string }>(
        "INSERT INTO users (github_user_id, github_login) VALUES (900000001, 'test-user-01') RETURNING id",
      )
    ).rows[0]!.id;

    const sessionId = (
      await pool.query<{ id: string }>(
        `INSERT INTO sessions (user_id, token_hash, expires_at)
         VALUES ($1, $2, now() + interval '1 hour')
         RETURNING id`,
        [userId, createHash("sha256").update("fake-session-token").digest()],
      )
    ).rows[0]!.id;

    // Negative sign_count rejected
    await expect(
      pool.query(
        `INSERT INTO webauthn_credentials (user_id, credential_id, public_key, sign_count)
         VALUES ($1, $2, $3, -1)`,
        [userId, "credIdBase64url_123456", randomBytes(32)],
      ),
    ).rejects.toThrow(/check constraint/i);

    // Empty public_key rejected
    await expect(
      pool.query(
        `INSERT INTO webauthn_credentials (user_id, credential_id, public_key, sign_count)
         VALUES ($1, $2, $3, 0)`,
        [userId, "credIdBase64url_123456", Buffer.alloc(0)],
      ),
    ).rejects.toThrow(/check constraint/i);

    // Invalid challenge purpose rejected
    await expect(
      pool.query(
        `INSERT INTO webauthn_challenges (session_id, purpose, challenge, expires_at)
         VALUES ($1, 'login', 'challengeBase64url_1234', now() + interval '5 minutes')`,
        [sessionId],
      ),
    ).rejects.toThrow(/check constraint/i);

    // Valid credential & challenge succeed, session step-up columns work
    const credId = (
      await pool.query<{ id: string }>(
        `INSERT INTO webauthn_credentials (user_id, credential_id, label, public_key, sign_count, transports)
         VALUES ($1, 'credIdBase64url_123456', 'Test Key', $2, 0, ARRAY['internal'])
         RETURNING id`,
        [userId, randomBytes(65)],
      )
    ).rows[0]!.id;

    await pool.query(
      `INSERT INTO webauthn_challenges (session_id, purpose, challenge, expires_at)
       VALUES ($1, 'step_up', 'challengeBase64url_1234', now() + interval '5 minutes')`,
      [sessionId],
    );

    await pool.query(
      `UPDATE sessions SET step_up_at = now(), step_up_credential_id = $2 WHERE id = $1`,
      [sessionId, credId],
    );

    // Down migration fails closed while credentials exist
    await expect(migrateDown(pool, 1, migDir)).rejects.toThrow(/webauthn_credentials rows exist/);

    // Clear credentials and verify clean down -> up
    await pool.query("DELETE FROM webauthn_credentials WHERE id = $1", [credId]);
    expect(await migrateDown(pool, 1, migDir)).toEqual([targetVersion]);
    expect(await migrateUp(pool, migDir)).toEqual([targetVersion]);
  }, 120_000);
});
