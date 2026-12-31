import type { Pool, PoolClient } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AUDIT_SEAL_LOCK_KEY, sealAuditTables } from "../../src/audit-seal";
import { AUDIT_SEAL_SOURCES, canonSpec, computeRowsDigest, KNOWN_CANON_VERSIONS } from "../../src/audit-seal-canon";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import {
  addApproval,
  addEvent,
  addEvents,
  addEventWithId,
  addFullEvent,
  addHotfixEvent,
  addManifest,
  asOwner,
  clearTables,
  coverage,
  minute,
  sealAt,
  seals,
  sealSteps,
  settledSteps,
  seedBase,
  type Fixture,
} from "./audit-seal-helpers";
import { resetSchema, tableNames, testPool } from "./helpers";

/** P1-08D: migration 0065 and the sealing job. Fake data only. */
describe("audit sealing (P1-08D)", { timeout: 120_000 }, () => {
  let pool: Pool;
  let f: Fixture;

  // A failed test must not leave a transaction open: the next schema reset would wait for it.
  const open = new Set<PoolClient>();

  beforeAll(async () => {
    pool = testPool();
    await resetSchema(pool);
    await migrateUp(pool);
  });
  beforeEach(async () => {
    await clearTables(pool);
    f = await seedBase(pool);
  });
  afterEach(() => {
    for (const c of open) c.release(true);
    open.clear();
  });
  afterAll(async () => {
    await pool?.end();
  });

  async function openTx(): Promise<PoolClient> {
    const c = await pool.connect();
    open.add(c);
    await c.query("BEGIN");
    return c;
  }
  async function endTx(c: PoolClient, how: "COMMIT" | "ROLLBACK"): Promise<void> {
    await c.query(how);
    open.delete(c);
    c.release();
  }

  it("migration goes up, down and up again without touching audit_events", async () => {
    await addFullEvent(pool, f);
    await sealAt(pool, 0);
    const before = await pool.query("SELECT e.*, e.metadata::text AS m, e.occurred_at::text AS t FROM audit_events e");
    // Later migrations are rolled back first, so this test does not depend on 0065 being the newest one.
    const versions = (await loadMigrations()).map((m) => m.version);
    const fromSeal = versions.slice(versions.indexOf("0065"));
    expect(fromSeal[0]).toBe("0065");
    expect(await migrateDown(pool, fromSeal.length)).toEqual([...fromSeal].reverse());
    expect(await tableNames(pool)).not.toContain("audit_seals");
    const after = await pool.query("SELECT e.*, e.metadata::text AS m, e.occurred_at::text AS t FROM audit_events e");
    expect(after.rows).toEqual(before.rows);
    expect(await migrateUp(pool)).toEqual(fromSeal);
    expect(await sealAt(pool, 1)).toMatchObject({ seals: 1, rows: 1 });
  });

  it("audit_seals is append-only and rejects malformed rows", async () => {
    await addEvent(pool);
    await sealAt(pool, 0);
    await expect(pool.query("UPDATE audit_seals SET row_count = 2")).rejects.toThrow(/append-only/);
    await expect(pool.query("DELETE FROM audit_seals")).rejects.toThrow(/append-only/);
    await expect(pool.query("TRUNCATE audit_seals")).rejects.toThrow(/append-only/);

    const insert = (o: Record<string, unknown>) => {
      const row: Record<string, unknown> = {
        seq: 2,
        prev_digest: `sha256:${"1".repeat(64)}`,
        source: "audit_events",
        covered: "{[1,2)}",
        row_ids: null,
        row_count: 1,
        max_id: 1,
        snap_xmin: "1",
        snap_xmax: "1",
        seal_xid: "1",
        canon_version: 1,
        rows_digest: `sha256:${"2".repeat(64)}`,
        seal_digest: `sha256:${"3".repeat(64)}`,
        sealed_at: minute(0),
        ...o,
      };
      const keys = Object.keys(row);
      return pool.query(
        `INSERT INTO audit_seals (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})`,
        Object.values(row),
      );
    };
    const uuid = "00000000-0000-4000-8000-000000000001";
    const bad: Record<string, unknown>[] = [
      { seq: 0 },
      { prev_digest: null },
      { prev_digest: "sha256:x" },
      { source: "users" },
      { covered: null },
      { covered: "{}" },
      { max_id: null },
      { row_ids: [uuid] },
      { row_count: 0 },
      { row_count: 1001 },
      { source: "hotfix_events" },
      { source: "hotfix_events", covered: null, max_id: null },
      { source: "hotfix_events", covered: null, max_id: null, row_ids: [uuid], row_count: 2 },
      { source: "hotfix_events", covered: null, max_id: null, row_ids: [null] },
      { rows_digest: "x" },
      { seal_digest: "x" },
    ];
    for (const o of bad) await expect(insert(o), JSON.stringify(o)).rejects.toMatchObject({ code: "23514" });
    await insert({});
    expect(await seals(pool)).toHaveLength(2);
  });

  it("the canonical column lists match the real tables, so a new column cannot go unsealed unnoticed", async () => {
    for (const version of KNOWN_CANON_VERSIONS) {
      for (const source of AUDIT_SEAL_SOURCES) {
        const r = await pool.query<{ column_name: string; is_nullable: string }>(
          "SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
          [source],
        );
        const spec = canonSpec(version, source);
        expect(spec.columns.map((c) => `${c.name}:${c.nullable}`).sort()).toEqual(
          r.rows.map((c) => `${c.column_name}:${c.is_nullable === "YES"}`).sort(),
        );
      }
    }
  });

  it("first run seals all existing rows of the four tables in one chain; a second run adds nothing", async () => {
    await addEvent(pool);
    const gone = await openTx();
    await addEvent(gone);
    await endTx(gone, "ROLLBACK");
    const full = await addFullEvent(pool, f);
    const manifest = await addManifest(pool, f, 1);
    const manifest2 = await addManifest(pool, f, 2);
    const approval = await addApproval(pool, f, manifest, 1);
    const hotfix = await addHotfixEvent(pool, f, 1);
    const auditBefore = (await pool.query("SELECT count(*)::int AS n FROM audit_events")).rows[0].n;

    expect(await sealAuditTables(pool)).toEqual({ status: "ok", seals: 4, rows: 6, more: false });
    const chain = await seals(pool);
    expect(chain.map((s) => s.source)).toEqual([...AUDIT_SEAL_SOURCES]);
    expect(chain[0]!.prev_digest).toBeNull();
    chain.slice(1).forEach((s, i) => expect(s.prev_digest).toBe(chain[i]!.seal_digest));
    expect(chain[0]!.covered).toBe("{[1,2),[3,4)}"); // id 2 was rolled back
    expect(full).toBe("3");
    expect(chain[1]!.row_ids).toEqual([approval]);
    expect(chain[2]!.row_ids).toEqual([manifest, manifest2].sort());
    expect(chain[3]!.row_ids).toEqual([hotfix]);

    expect(await sealAuditTables(pool)).toEqual({ status: "ok", seals: 0, rows: 0, more: false });
    expect((await pool.query("SELECT count(*)::int AS n FROM audit_events")).rows[0].n).toBe(auditBefore);
  });

  it("extracts exact text: microseconds, big numbers, unicode, null versus empty", async () => {
    await pool.query(
      `INSERT INTO audit_events (org_id, action, target_id, request_id, metadata, occurred_at)
       VALUES (NULL, 'test.exact', E'é"\\n', '', '{"n": 12345678901234567890.10, "a": 1.0}', '2026-12-31 11:31:22.275576+07')`,
    );
    await sealAt(pool, 0);
    const spec = canonSpec(1, "audit_events");
    const expected = computeRowsDigest(spec, [
      ["1", null, null, null, "test.exact", null, 'é"\n', "", '{"a": 1.0, "n": 12345678901234567890.10}', "2026-12-31T04:31:22.275576Z"],
    ]);
    expect((await pool.query("SELECT rows_digest FROM audit_seals")).rows[0].rows_digest).toBe(expected);
  });

  describe("concurrent writers", () => {
    it("a smaller id that commits later goes into a later seal; a rollback leaves a gap", async () => {
      const late = await openTx();
      const lateId = await addEvent(late);
      const rolledBack = await openTx();
      const deadId = await addEvent(rolledBack);
      const early = await addEvent(pool);
      await sealAt(pool, 0);
      expect(await coverage(pool)).toEqual(new Map([[early, 1]]));
      await endTx(late, "COMMIT");
      await endTx(rolledBack, "ROLLBACK");
      await sealAt(pool, 1);
      expect(await coverage(pool)).toEqual(new Map([[lateId, 1], [early, 1]]));
      expect((await seals(pool)).some((s) => s.covered!.includes(`[${deadId},`))).toBe(false);
    });

    it("a transaction left open across many seals is still sealed when it commits", async () => {
      const late = await openTx();
      const lateId = await addEvent(late);
      await sealSteps(pool, [0, 2, 4, 6, 8]);
      await endTx(late, "COMMIT");
      await sealSteps(pool, [10, 12]);
      const cov = await coverage(pool);
      expect(cov.get(lateId)).toBe(1);
      expect([...cov.values()].every((n) => n === 1)).toBe(true);
    });

    /** A transaction that has allocated an id but has no transaction id yet. */
    async function pausedWriter(): Promise<{ c: PoolClient; id: string }> {
      const allocate = "SELECT nextval(pg_get_serial_sequence('audit_events', 'id'))::text AS id";
      // nextval assigns a transaction id only when it writes WAL: the first call, every 32nd, or after a checkpoint.
      for (let i = 0; i < 5; i++) {
        const c = await openTx();
        const id = (await c.query<{ id: string }>(allocate)).rows[0]!.id;
        const r = await c.query<{ x: string | null }>("SELECT pg_current_xact_id_if_assigned()::text AS x");
        if (r.rows[0]!.x === null) return { c, id };
        await endTx(c, "ROLLBACK");
      }
      throw new Error("nextval kept assigning a transaction id");
    }

    it("a paused writer that resumes before the marker seal and stays open past it still holds the floor", async () => {
      // B's transaction id is older than A's. When the marker seal runs, A is open and nothing newer than A has
      // completed, so the marker's snap_xmax is not above A's id and could not show that A was still running.
      const b = await openTx();
      const a = await pausedWriter();
      await sealSteps(pool, [0]);
      await b.query("SELECT pg_current_xact_id()");
      await addEventWithId(a.c, a.id);
      await addEvent(b);
      await endTx(b, "COMMIT");
      await sealAt(pool, 1);
      await sealSteps(pool, [2]);
      await endTx(a.c, "COMMIT");
      await sealSteps(pool, [3]);
      expect((await coverage(pool)).get(a.id)).toBe(1);
    });

    it("a large late commit is sealed completely although it needs several seals", async () => {
      const bulk = await openTx();
      await addEvents(bulk, 250);
      await sealSteps(pool, [0, 2]);
      await endTx(bulk, "COMMIT");
      // Each seal takes the 100 smallest ids. The newest seal must not declare the remaining ones dead.
      expect(await sealAt(pool, 4, { maxRows: 100, maxSeals: 1 })).toMatchObject({ rows: 100, more: true });
      expect(await sealAt(pool, 6, { maxRows: 100 })).toMatchObject({ rows: 150, more: false });
      const cov = await coverage(pool);
      expect(cov.size).toBe(252);
      expect([...cov.values()].every((n) => n === 1)).toBe(true);
    });

    it("a writer paused between nextval and INSERT for one cycle is still sealed", async () => {
      const paused = await pausedWriter();
      await sealSteps(pool, [0, 5]);
      await addEventWithId(paused.c, paused.id);
      await endTx(paused.c, "COMMIT");
      await sealSteps(pool, [10]);
      expect((await coverage(pool)).get(paused.id)).toBe(1);
    });

    it("never seals a row inserted into a dead gap", async () => {
      const gone = await openTx();
      const deadId = await addEvent(gone);
      await endTx(gone, "ROLLBACK");
      await settledSteps(pool, [0, 1, 2]);
      await addEventWithId(pool, deadId);
      await addEventWithId(pool, "-7");
      await sealSteps(pool, [3, 4]);
      const cov = await coverage(pool);
      expect(cov.get(deadId)).toBe(0);
      expect(cov.get("-7")).toBe(0);
      expect([...cov.values()].filter((n) => n === 1)).toHaveLength(5);
    });
  });

  describe("limits", () => {
    it("splits a backlog of more than 1,000 rows", async () => {
      await addEvents(pool, 2300);
      expect(await sealAt(pool, 0)).toEqual({ status: "ok", seals: 3, rows: 2300, more: false });
      expect((await seals(pool)).map((s) => s.row_count)).toEqual([1000, 1000, 300]);
      expect([...(await coverage(pool)).values()].every((n) => n === 1)).toBe(true);
      await expect(sealAuditTables(pool, { maxRows: 1001 })).rejects.toThrow(/maxRows/);
    });

    it("limits a seal by bytes, and gives a larger row its own seal", async () => {
      const big = JSON.stringify({ fake: "x".repeat(20_000) });
      for (let n = 1; n <= 3; n++) await addManifest(pool, f, n, big);
      expect(await sealAt(pool, 0, { maxBytes: 45_000 })).toMatchObject({ seals: 2, rows: 3 });
      expect((await seals(pool)).map((s) => s.row_count)).toEqual([2, 1]);
      await addManifest(pool, f, 4, big);
      await addManifest(pool, f, 5, big);
      expect(await sealAt(pool, 1, { maxBytes: 10 })).toMatchObject({ seals: 2, rows: 2 });
    });

    it("stops between seals when aborted or at maxSeals, and continues later", async () => {
      await addEvents(pool, 25);
      expect(await sealAt(pool, 0, { maxRows: 10, maxSeals: 1 })).toEqual({ status: "ok", seals: 1, rows: 10, more: true });
      const ac = new AbortController();
      const r = await sealAt(pool, 0, { maxRows: 10, signal: ac.signal, beforeCommit: async () => ac.abort() });
      expect(r).toEqual({ status: "ok", seals: 1, rows: 10, more: true });
      expect(await sealAt(pool, 0)).toMatchObject({ seals: 1, rows: 5, more: false });
    });
  });

  describe("two jobs and crashes", () => {
    it("does nothing while another session holds the lock", async () => {
      await addEvent(pool);
      const other = await pool.connect();
      try {
        await other.query("SELECT pg_advisory_lock($1)", [AUDIT_SEAL_LOCK_KEY]);
        expect(await sealAt(pool, 0)).toEqual({ status: "busy", seals: 0, rows: 0, more: false });
        expect(await seals(pool)).toHaveLength(0);
        await other.query("SELECT pg_advisory_unlock($1)", [AUDIT_SEAL_LOCK_KEY]);
      } finally {
        other.release();
      }
      expect(await sealAt(pool, 0)).toMatchObject({ status: "ok", seals: 1 });
    });

    it("two jobs at the same time produce one chain and no error", async () => {
      await addEvents(pool, 60);
      let overlap: Promise<unknown> | null = null;
      const first = await sealAt(pool, 0, {
        maxRows: 5,
        beforeCommit: async () => {
          // The second job starts while the first has an uncommitted seal.
          overlap ??= sealAt(pool, 0, { maxRows: 5 });
          if (overlap) await Promise.race([overlap, new Promise((r) => setTimeout(r, 300))]);
        },
      });
      expect(await overlap!).toMatchObject({ status: "busy", seals: 0 });
      expect(first).toMatchObject({ status: "ok", seals: 12, rows: 60 });
      const chain = await seals(pool);
      expect(chain.map((s) => s.seq)).toEqual(chain.map((_, i) => String(i + 1)));
      chain.slice(1).forEach((s, i) => expect(s.prev_digest).toBe(chain[i]!.seal_digest));
      expect([...(await coverage(pool)).values()].every((n) => n === 1)).toBe(true);
    });

    it("a job killed before COMMIT leaves no seal and no lock, and the next run continues the chain", async () => {
      await addEvents(pool, 30);
      const killed = sealAt(pool, 0, {
        maxRows: 10,
        beforeCommit: async (seq) => {
          if (seq !== "2") return;
          await pool.query(
            `SELECT pg_terminate_backend(l.pid) FROM pg_locks l
              WHERE l.locktype = 'advisory' AND l.granted AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
                AND ((l.classid::bigint << 32) | l.objid::bigint) = $1`,
            [AUDIT_SEAL_LOCK_KEY],
          );
        },
      });
      await expect(killed).rejects.toThrow(/DATABASE_ERROR: code=/);
      expect(await seals(pool)).toHaveLength(1);
      expect(await sealAt(pool, 1, { maxRows: 10 })).toEqual({ status: "ok", seals: 2, rows: 20, more: false });
      expect((await seals(pool)).map((s) => s.seq)).toEqual(["1", "2", "3"]);
    });
  });

  describe("fails closed", () => {
    it("refuses to extend a chain that has an unknown canon_version", async () => {
      await sealSteps(pool, [0]);
      await asOwner(pool, async (c) => {
        await c.query("UPDATE audit_seals SET canon_version = 2");
      });
      await addEvent(pool);
      await expect(sealAt(pool, 1)).rejects.toThrow("UNKNOWN_CANON_VERSION: canon_version=2");
      expect(await seals(pool)).toHaveLength(1);
    });

    it.each(["infinity", "-infinity", "2026-12-31 00:00:00+00 BC"])(
      "does not seal occurred_at = %s, but still seals the other tables",
      async (value) => {
        await pool.query("INSERT INTO audit_events (action, metadata, occurred_at) VALUES ('test.bad', '{\"note\": \"Test 01\"}', $1)", [value]);
        await addManifest(pool, f, 1);
        const err = await sealAt(pool, 0).catch((e: unknown) => e as Error);
        expect((err as Error).message).toBe("NOT_CANONICAL: aidevteam.audit-row.v1: column occurred_at of row id=1");
        expect((await seals(pool)).map((s) => s.source)).toEqual(["release_manifests"]);
      },
    );

    it("reports database errors by code only", async () => {
      await pool.query("ALTER TABLE audit_seals RENAME TO audit_seals_x");
      try {
        await expect(sealAt(pool, 0)).rejects.toThrow(/^DATABASE_ERROR: code=42P01$/);
      } finally {
        await pool.query("ALTER TABLE audit_seals_x RENAME TO audit_seals");
      }
    });
  });
});
