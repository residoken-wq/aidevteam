import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { resetSchema, testPool } from "./helpers";

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("0037_notification_rules migration, dedupe_key constraint & down guard (P7-06)", { timeout: 120_000 }, () => {
  let pool: Pool;

  beforeAll(() => {
    pool = testPool();
  });

  beforeEach(async () => {
    await resetSchema(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("supports migration 0037 up -> down -> up cleanly when no new event_kind rows exist", async () => {
    const all = loadMigrations();
    const targetIdx = all.findIndex((m) => m.name === "notification_rules");
    expect(targetIdx).toBeGreaterThan(0);

    await migrateUp(pool);

    const colUp = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'notification_outbox' AND column_name = 'dedupe_key'
       ) AS exists`,
    );
    expect(colUp.rows[0]!.exists).toBe(true);

    const stepsDown = all.length - targetIdx;
    const reverted = await migrateDown(pool, stepsDown);
    expect(reverted[reverted.length - 1]).toBe(all[targetIdx]!.version);

    const colDown = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'notification_outbox' AND column_name = 'dedupe_key'
       ) AS exists`,
    );
    expect(colDown.rows[0]!.exists).toBe(false);

    const reApplied = await migrateUp(pool);
    expect(reApplied).toEqual(all.slice(targetIdx).map((m) => m.version));

    const colReUp = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'notification_outbox' AND column_name = 'dedupe_key'
       ) AS exists`,
    );
    expect(colReUp.rows[0]!.exists).toBe(true);
  });

  it("fails down migration clearly if run_alert_firing or daily_digest rows exist", async () => {
    const all = loadMigrations();
    const targetIdx = all.findIndex((m) => m.name === "notification_rules");
    await migrateUp(pool);

    await pool.query(
      `INSERT INTO notification_outbox (org_id, channel, event_kind, payload, dedupe_key)
       VALUES (NULL, 'email', 'run_alert_firing', '{"rule":"failure_rate_above"}'::jsonb, 'run_alert:test:failure_rate_above:2026-12-07')`,
    );

    const stepsDown = all.length - targetIdx;
    await expect(migrateDown(pool, stepsDown)).rejects.toThrow(/run_alert_firing|daily_digest/);

    // Data must not be silently deleted
    const countRes = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM notification_outbox WHERE event_kind = 'run_alert_firing'",
    );
    expect(countRes.rows[0]!.n).toBe(1);
  });

  it("enforces partial UNIQUE index on non-null dedupe_key, length <= 200, and immutability trigger", async () => {
    await migrateUp(pool);

    // Multiple NULL dedupe_key rows are allowed
    await pool.query(
      `INSERT INTO notification_outbox (org_id, channel, event_kind, payload, dedupe_key)
       VALUES (NULL, 'email', 'hotfix_opened', '{}'::jsonb, NULL),
              (NULL, 'email', 'hotfix_opened', '{}'::jsonb, NULL)`,
    );

    // Non-null dedupe_key inserts once and rejects duplicate
    const ins = await pool.query<{ id: string }>(
      `INSERT INTO notification_outbox (org_id, channel, event_kind, payload, dedupe_key)
       VALUES (NULL, 'email', 'daily_digest', '{}'::jsonb, 'digest:test:2026-12-07')
       RETURNING id`,
    );
    const id = ins.rows[0]!.id;

    await expect(
      pool.query(
        `INSERT INTO notification_outbox (org_id, channel, event_kind, payload, dedupe_key)
         VALUES (NULL, 'email', 'daily_digest', '{}'::jsonb, 'digest:test:2026-12-07')`,
      ),
    ).rejects.toThrow(/duplicate key|unique/i);

    // Length > 200 rejected
    await expect(
      pool.query(
        `INSERT INTO notification_outbox (org_id, channel, event_kind, payload, dedupe_key)
         VALUES (NULL, 'email', 'daily_digest', '{}'::jsonb, $1)`,
        ["k".repeat(201)],
      ),
    ).rejects.toThrow();

    // dedupe_key is immutable on UPDATE
    await expect(
      pool.query("UPDATE notification_outbox SET dedupe_key = 'digest:other:2026-12-07' WHERE id = $1", [id]),
    ).rejects.toThrow(/immutable/);
  });
});
