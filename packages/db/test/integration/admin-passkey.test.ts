import { createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listUserPasskeys, revokeUserPasskey } from "../../src/admin";
import { migrateUp } from "../../src/migrate";
import { seed } from "../../src/seed";
import { resetSchema, testPool } from "./helpers";

describe("admin passkey list & revoke (SEC-2)", { timeout: 60_000 }, () => {
  const pool: Pool = testPool();

  beforeAll(async () => {
    await resetSchema(pool);
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });
  });

  afterAll(() => pool.end());

  beforeEach(async () => {
    await pool.query("DELETE FROM sessions");
    await pool.query("DELETE FROM webauthn_credentials");
    await pool.query("DELETE FROM users");
    await pool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES (900000001, 'test-user-01'), (900000002, 'test-user-02')",
    );
  });

  it("lists passkeys without public_key, enforces allowlist for actor, revokes one or all, clears step-up, and audits", async () => {
    const u1 = (
      await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = 900000001")
    ).rows[0]!.id;
    const u2 = (
      await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = 900000002")
    ).rows[0]!.id;

    const c1 = (
      await pool.query<{ id: string }>(
        `INSERT INTO webauthn_credentials (user_id, credential_id, label, public_key, sign_count, transports)
         VALUES ($1, 'cred_user1_first_123456', 'Key 1', $2, 3, ARRAY['internal'])
         RETURNING id`,
        [u1, randomBytes(65)],
      )
    ).rows[0]!.id;

    const c2 = (
      await pool.query<{ id: string }>(
        `INSERT INTO webauthn_credentials (user_id, credential_id, label, public_key, sign_count, transports)
         VALUES ($1, 'cred_user1_second_12345', 'Key 2', $2, 0, ARRAY['usb'])
         RETURNING id`,
        [u1, randomBytes(65)],
      )
    ).rows[0]!.id;

    const cOther = (
      await pool.query<{ id: string }>(
        `INSERT INTO webauthn_credentials (user_id, credential_id, label, public_key, sign_count)
         VALUES ($1, 'cred_user2_only_1234567', 'User2 Key', $2, 1)
         RETURNING id`,
        [u2, randomBytes(65)],
      )
    ).rows[0]!.id;

    // Bind a session step-up to c1
    const s1 = (
      await pool.query<{ id: string }>(
        `INSERT INTO sessions (user_id, token_hash, expires_at, step_up_at, step_up_credential_id)
         VALUES ($1, $2, now() + interval '1 hour', now(), $3)
         RETURNING id`,
        [u1, createHash("sha256").update("tok-1").digest(), c1],
      )
    ).rows[0]!.id;

    const listed = await listUserPasskeys(pool, 900000001);
    expect(listed).toHaveLength(2);
    for (const item of listed) {
      expect("publicKey" in item).toBe(false);
      expect("public_key" in item).toBe(false);
    }

    // Actor not in allowlist -> rejected
    await expect(
      revokeUserPasskey(pool, {
        githubUserId: 900000001,
        target: c1,
        actorGithubUserId: 900000099,
      }),
    ).rejects.toThrow(/allowlist/);

    // Cannot revoke user2's credential under user1
    await expect(
      revokeUserPasskey(pool, {
        githubUserId: 900000001,
        target: cOther,
        actorGithubUserId: 900000002,
      }),
    ).rejects.toThrow(/passkey not found/);

    // Revoke c1 by UUID
    const r1 = await revokeUserPasskey(pool, {
      githubUserId: 900000001,
      target: c1,
      actorGithubUserId: 900000002,
    });
    expect(r1).toEqual({ githubUserId: 900000001, revokedCount: 1, revokedIds: [c1] });

    // Session step-up bound to c1 is cleared
    const sess = await pool.query<{ step_up_at: Date | null; step_up_credential_id: string | null }>(
      "SELECT step_up_at, step_up_credential_id FROM sessions WHERE id = $1",
      [s1],
    );
    expect(sess.rows[0]?.step_up_at).toBeNull();
    expect(sess.rows[0]?.step_up_credential_id).toBeNull();

    // Idempotent second revoke returns revokedCount 0
    const r1Again = await revokeUserPasskey(pool, {
      githubUserId: 900000001,
      target: c1,
      actorGithubUserId: 900000002,
    });
    expect(r1Again).toEqual({ githubUserId: 900000001, revokedCount: 0, revokedIds: [] });

    // Revoke remaining with 'all'
    const rAll = await revokeUserPasskey(pool, {
      githubUserId: 900000001,
      target: "all",
      actorGithubUserId: 900000002,
    });
    expect(rAll).toEqual({ githubUserId: 900000001, revokedCount: 1, revokedIds: [c2] });

    // User 2's passkey is untouched
    const u2List = await listUserPasskeys(pool, 900000002);
    expect(u2List).toHaveLength(1);
    expect(u2List[0]!.revokedAt).toBeNull();

    // Audit records exist and contain only ids
    const audits = await pool.query<{ action: string; target_id: string; actor_github_user_id: string; metadata: Record<string, unknown> }>(
      "SELECT action, target_id, actor_github_user_id::text, metadata FROM audit_events WHERE action = 'auth.passkey_revoked' ORDER BY id",
    );
    expect(audits.rows).toHaveLength(2);
    expect(audits.rows[0]).toMatchObject({
      action: "auth.passkey_revoked",
      target_id: c1,
      actor_github_user_id: "900000002",
      metadata: { source: "cli", credential_id: c1, scope: "admin" },
    });
    expect(audits.rows[1]).toMatchObject({
      action: "auth.passkey_revoked",
      target_id: c2,
      actor_github_user_id: "900000002",
      metadata: { source: "cli", credential_id: c2, scope: "admin_all" },
    });
  });
});
