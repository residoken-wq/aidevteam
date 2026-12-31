import { execFile, execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sealAuditTables } from "../../src/audit-seal";
import {
  AUDIT_SEAL_SOURCES,
  canonicalSelectList,
  canonSpec,
  computeRowsDigest,
  computeSealDigest,
  formatRanges,
  parseMultirange,
  timestampTextSql,
  type AuditSealSource,
  type SealFields,
} from "../../src/audit-seal-canon";
import {
  formatAnchorLine,
  formatVerifyResult,
  parseAnchorFile,
  verifyAuditSeals,
  type SealAnchor,
  type VerifyAuditSealsOptions,
} from "../../src/audit-seal-verify";
import { migrateUp } from "../../src/migrate";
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
  sealAt,
  seals,
  sealSteps,
  settledSteps,
  seedBase,
  type Fixture,
} from "./audit-seal-helpers";
import { resetSchema, testPool } from "./helpers";

const run = promisify(execFile);
const CLI = path.resolve(__dirname, "../../dist/admin-cli.js");

/** P1-08E: verification, mostly negative tests that act as the database owner. Fake data only. */
describe("admin audit seal verify (P1-08E)", { timeout: 120_000 }, () => {
  let pool: Pool;
  let f: Fixture;
  let tmp: string;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "audit-seal-"));
    pool = testPool();
    await resetSchema(pool);
    await migrateUp(pool);
  });
  beforeEach(async () => {
    await clearTables(pool);
    f = await seedBase(pool);
  });
  afterAll(async () => {
    await pool?.end();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** "CODE seal=2" for each finding, plus the exit code. */
  async function verify(options: VerifyAuditSealsOptions = {}, p: Pool = pool) {
    const r = await verifyAuditSeals(p, options);
    return {
      exit: r.exitCode,
      found: r.findings.map((x) => (x.seq === null ? x.code : `${x.code} seal=${x.seq}`)),
      r,
    };
  }

  async function headAnchor(): Promise<SealAnchor> {
    const h = (await verify()).r.head!;
    return { seq: h.seq, sealDigest: h.sealDigest };
  }

  /** What an owner who knows the algorithm would do: rebuild every digest from the current rows. */
  async function recomputeChain(xidShift: ((xid: bigint) => bigint) | null = null): Promise<void> {
    await asOwner(pool, async (c) => {
      const all = (
        await c.query(
          `SELECT seq::text, source, covered::text, row_ids::text[] AS row_ids, row_count::text, max_id::text, snap_xmin::text,
                  snap_xmax::text, seal_xid::text, canon_version, ${timestampTextSql("sealed_at")} AS sealed_at
             FROM audit_seals ORDER BY audit_seals.seq`,
        )
      ).rows;
      await c.query("DELETE FROM audit_seals");
      let prev: string | null = null;
      const shift = (x: string): string => (xidShift ? xidShift(BigInt(x)).toString() : x);
      for (const s of all) {
        const source = s.source as AuditSealSource;
        const spec = canonSpec(s.canon_version, source);
        const where = s.covered ? "$1::int8multirange @> e.id" : "e.id = ANY($1::uuid[])";
        const rows = await c.query<(string | null)[]>({
          rowMode: "array",
          text: `SELECT ${canonicalSelectList(spec, "e").join(", ")} FROM ${source} e WHERE ${where} ORDER BY e.id`,
          values: [s.covered ?? s.row_ids],
        });
        const fields: SealFields = {
          seq: s.seq,
          prevDigest: prev,
          source,
          covered: s.covered ? formatRanges(parseMultirange(s.covered)) : null,
          rowIds: s.row_ids,
          rowCount: s.row_count,
          maxId: s.max_id,
          snapXmin: shift(s.snap_xmin),
          snapXmax: shift(s.snap_xmax),
          sealXid: shift(s.seal_xid),
          canonVersion: String(s.canon_version),
          rowsDigest: computeRowsDigest(spec, rows.rows),
          sealedAt: s.sealed_at,
        };
        const digest = computeSealDigest(fields);
        await c.query(
          `INSERT INTO audit_seals (seq, prev_digest, source, covered, row_ids, row_count, max_id, snap_xmin, snap_xmax,
                                    seal_xid, canon_version, rows_digest, seal_digest, sealed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [s.seq, prev, source, s.covered, s.row_ids, s.row_count, s.max_id, fields.snapXmin, fields.snapXmax,
            fields.sealXid, s.canon_version, fields.rowsDigest, digest, s.sealed_at],
        );
        prev = digest;
      }
    });
  }

  describe("intact chain", () => {
    it("passes with all four tables, prints unsealed rows and says that no anchor proves nothing against the owner", async () => {
      await addFullEvent(pool, f);
      const m = await addManifest(pool, f, 1);
      await addApproval(pool, f, m, 1);
      await addHotfixEvent(pool, f, 1);
      await sealAt(pool, 0);
      await sealSteps(pool, [1, 2, 3]);
      await addEvents(pool, 2);
      const v = await verify();
      expect(v).toMatchObject({ exit: 0, found: [] });
      const out = formatVerifyResult(v.r);
      expect(out).toContain("anchor=none: không chứng minh được trước chủ DB");
      expect(out).toContain("unsealed source=audit_events rows=2");
      expect(out).toContain("unsealed source=hotfix_events rows=0");
      expect(out).toMatch(/result=ok seals=7 floor=\d+\n$/);
      expect(out).not.toMatch(/Test 01|Tên có dấu/);
      expect(await verify({ anchors: [await headAnchor()] })).toMatchObject({ exit: 0, r: { anchor: "matched" } });
    });

    it("does not depend on TimeZone, DateStyle or other session settings", async () => {
      await addFullEvent(pool, f);
      await addManifest(pool, f, 1);
      await sealAt(pool, 0);
      const other = new Pool({
        connectionString: process.env.TEST_DATABASE_URL!,
        options: "-c TimeZone=America/New_York -c DateStyle=German,DMY -c IntervalStyle=iso_8601 -c bytea_output=escape -c extra_float_digits=0",
      });
      try {
        expect((await other.query("SHOW TimeZone")).rows[0].TimeZone).toBe("America/New_York");
        expect(await verify({}, other)).toMatchObject({ exit: 0 });
        await addFullEvent(pool, f);
        await sealAt(other, 1);
      } finally {
        await other.end();
      }
      expect(await verify()).toMatchObject({ exit: 0, r: { seals: 3 } });
    });

    it("writes nothing and works in a read-only session", async () => {
      await sealSteps(pool, [0, 1, 2]);
      const snapshot = () =>
        pool.query("SELECT (SELECT count(*) FROM audit_events) AS e, (SELECT count(*) FROM audit_seals) AS s, (SELECT max(id) FROM audit_events) AS m");
      const before = (await snapshot()).rows;
      const ro = new Pool({ connectionString: process.env.TEST_DATABASE_URL!, options: "-c default_transaction_read_only=on" });
      try {
        expect(await verify({}, ro)).toMatchObject({ exit: 0 });
      } finally {
        await ro.end();
      }
      expect((await snapshot()).rows).toEqual(before);
    });

    it("raises no false alarm after rollbacks, late commits and a backlog", async () => {
      const late = await pool.connect();
      await late.query("BEGIN");
      await addEvents(late, 1500);
      const gone = await pool.connect();
      await gone.query("BEGIN");
      await addEvents(gone, 10);
      await gone.query("ROLLBACK");
      gone.release();
      await sealSteps(pool, [0, 2, 4]);
      expect(await verify()).toMatchObject({ exit: 0 });
      await late.query("COMMIT");
      late.release();
      await sealAt(pool, 6, { maxSeals: 1 });
      expect(await verify()).toMatchObject({ exit: 0, r: { unsealed: [{ rows: "500" }, {}, {}, {}] } });
      await sealAt(pool, 8);
      await sealSteps(pool, [10]);
      expect(await verify()).toMatchObject({ exit: 0, r: { unsealed: [{ rows: "0" }, {}, {}, {}] } });
    });
  });

  describe("edited rows", () => {
    const AUDIT_EDITS: Record<string, string> = {
      org_id: "NULL",
      actor_user_id: "NULL",
      actor_github_user_id: "actor_github_user_id + 1",
      action: "'test.other'",
      target_type: "NULL",
      target_id: "target_id || ' '",
      request_id: "NULL",
      metadata: `'{"n": 12345678901234567890.1, "s": "é"}'`,
      occurred_at: "occurred_at + interval '1 microsecond'",
    };
    const UUID = "'00000000-0000-4000-8000-0000000000ff'";
    const EDITS: Record<AuditSealSource, Record<string, string>> = {
      audit_events: AUDIT_EDITS,
      release_approvals: {
        org_id: UUID,
        project_id: UUID,
        manifest_id: UUID,
        environment: "'production'",
        decision: "'rejected'",
        target_sha: "repeat('f', 40)",
        release_manifest_digest: "'sha256:' || repeat('f', 64)",
        pipeline_run_id: "'2'",
        approver_github_user_id: "approver_github_user_id + 1",
        source_comment_id: "source_comment_id + 1",
        source_repo_id: "source_repo_id + 1",
        source_comment_url: "replace(source_comment_url, '1001', '1002')",
        decided_at: "decided_at - interval '1 microsecond'",
        recorded_at: "recorded_at + interval '1 microsecond'",
      },
      release_manifests: {
        org_id: UUID,
        project_id: UUID,
        digest: "'sha256:' || repeat('f', 64)",
        target_sha: "repeat('f', 40)",
        release_version: "'0.1.1'",
        kind: "'emergency_hotfix'",
        canonical_json: "canonical_json || ' '",
        created_by_github_user_id: "created_by_github_user_id + 1",
        created_at: "created_at + interval '1 microsecond'",
      },
      hotfix_events: {
        org_id: UUID,
        project_id: UUID,
        hotfix_id: UUID,
        from_state: "'INCIDENT_CONFIRMED'",
        to_state: "'CANCELLED'",
        actor_github_user_id: "actor_github_user_id + 1",
        evidence: `'{"k": 1.0}'`,
        created_at: "created_at + interval '1 microsecond'",
      },
    };

    it.each(AUDIT_SEAL_SOURCES.map((s) => [s] as const))("%s: a change to any single column is ROWS_MISMATCH", async (source) => {
      await addFullEvent(pool, f);
      const m = await addManifest(pool, f, 1);
      await addApproval(pool, f, m, 1);
      await addHotfixEvent(pool, f, 1);
      await sealAt(pool, 0);
      const seq = (await seals(pool)).find((s) => s.source === source)!.seq;
      const edits = EDITS[source];
      // Every canonical column except the key, which is covered by the "changed id" test.
      expect(Object.keys(edits).sort()).toEqual(
        canonSpec(1, source).columns.map((c) => c.name).filter((n) => n !== "id").sort(),
      );
      for (const [column, expression] of Object.entries(edits)) {
        await asOwner(pool, async (c) => {
          await c.query(`CREATE TABLE backup_${source} AS SELECT * FROM ${source}`);
          await c.query(`UPDATE ${source} SET ${column} = ${expression}`);
        });
        expect(await verify(), column).toMatchObject({ exit: 1, found: [`ROWS_MISMATCH seal=${seq}`] });
        await asOwner(pool, async (c) => {
          await c.query(`DELETE FROM ${source}`);
          const overriding = source === "audit_events" ? "OVERRIDING SYSTEM VALUE" : "";
          await c.query(`INSERT INTO ${source} ${overriding} SELECT * FROM backup_${source}`);
          await c.query(`DROP TABLE backup_${source}`);
        });
        expect(await verify(), `${column} restored`).toMatchObject({ exit: 0 });
      }
    });

    it("moving a timestamp to infinity or to the same date BC is ROWS_MISMATCH", async () => {
      await addFullEvent(pool, f);
      await sealAt(pool, 0);
      const original = (await pool.query("SELECT occurred_at::text AS t FROM audit_events")).rows[0].t as string;
      for (const value of ["infinity", `${original} BC`]) {
        await asOwner(pool, async (c) => {
          await c.query("UPDATE audit_events SET occurred_at = $1", [value]);
        });
        expect(await verify(), value).toMatchObject({ exit: 1, found: ["ROWS_MISMATCH seal=1"] });
      }
    });

    it("swapping the content of two rows is ROWS_MISMATCH", async () => {
      await addEvent(pool, "A");
      await addEvent(pool, "B");
      await sealAt(pool, 0);
      await asOwner(pool, async (c) => {
        await c.query("UPDATE audit_events e SET metadata = o.metadata, occurred_at = o.occurred_at FROM audit_events o WHERE o.id = 3 - e.id");
      });
      expect(await verify()).toMatchObject({ exit: 1, found: ["ROWS_MISMATCH seal=1"] });
    });
  });

  describe("deleted and inserted rows", () => {
    it.each([["1"], ["3"], ["5"]])("deleting row %s of a five-row seal is ROW_MISSING", async (id) => {
      await addEvents(pool, 5);
      await sealAt(pool, 0);
      await asOwner(pool, async (c) => {
        await c.query("DELETE FROM audit_events WHERE id = $1", [id]);
      });
      const v = await verify();
      expect(v).toMatchObject({ exit: 1, found: ["ROW_MISSING seal=1"] });
      expect(v.r.findings[0]).toMatchObject({ count: "1", ids: [id] });
    });

    it("deleting a row of a UUID-keyed table is ROW_MISSING; replacing it under the same id is ROWS_MISMATCH", async () => {
      const m = await addManifest(pool, f, 1);
      const approval = await addApproval(pool, f, m, 1);
      const m2 = await addManifest(pool, f, 2);
      const hotfix = await addHotfixEvent(pool, f, 1);
      await sealAt(pool, 0);
      await asOwner(pool, async (c) => {
        await c.query("DELETE FROM release_approvals WHERE id = $1", [approval]);
        await c.query("DELETE FROM release_manifests WHERE id = $1", [m2]);
        await c.query("DELETE FROM hotfix_events WHERE id = $1", [hotfix]);
      });
      const v = await verify();
      expect(v).toMatchObject({ exit: 1, found: ["ROW_MISSING seal=1", "ROW_MISSING seal=2", "ROW_MISSING seal=3"] });
      expect(v.r.findings.map((x) => x.ids)).toEqual([[approval], [m2], [hotfix]]);

      await asOwner(pool, async (c) => {
        await c.query(
          `INSERT INTO release_manifests (id, org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id)
           SELECT $1, org_id, project_id, 'sha256:' || repeat('e', 64), target_sha, release_version, kind, canonical_json, created_by_github_user_id
             FROM release_manifests LIMIT 1`,
          [m2],
        );
      });
      expect((await verify()).found).toContain("ROWS_MISMATCH seal=2");
    });

    it("a row added to a UUID-keyed table is sealed like a real one (documented limit)", async () => {
      await addManifest(pool, f, 1);
      await sealAt(pool, 0);
      await addManifest(pool, f, 2);
      await sealAt(pool, 1);
      expect(await verify()).toMatchObject({ exit: 0, r: { seals: 2 } });
    });

    it("a changed id is ROW_MISSING", async () => {
      await addEvents(pool, 2);
      await sealAt(pool, 0);
      await asOwner(pool, async (c) => {
        await c.query("DELETE FROM audit_events WHERE id = 2");
        await addEventWithId(c, "99");
      });
      expect(await verify()).toMatchObject({ exit: 1, found: ["ROW_MISSING seal=1"] });
    });

    it("a row inserted into a dead gap is ROW_UNCOVERED, before and after the next run", async () => {
      const c = await pool.connect();
      await c.query("BEGIN");
      const dead = await addEvent(c);
      await c.query("ROLLBACK");
      c.release();
      await settledSteps(pool, [0, 1, 2]);
      expect(await verify()).toMatchObject({ exit: 0 });
      // No owner rights needed: any INSERT privilege allows this.
      await addEventWithId(pool, dead);
      await addEventWithId(pool, "0");
      for (const step of [3, 4]) {
        const v = await verify();
        expect(v).toMatchObject({ exit: 1, found: ["ROW_UNCOVERED"] });
        expect(v.r.findings[0]).toMatchObject({ count: "2", ids: ["0", dead] });
        await sealSteps(pool, [step]);
      }
    });
  });

  describe("edited chain", () => {
    it.each([
      ["prev_digest", "'sha256:' || repeat('0', 64)"],
      ["row_count", "row_count + 1"],
      ["max_id", "max_id + 1"],
      ["snap_xmin", "'1'::xid8"],
      ["snap_xmax", "'1'::xid8"],
      ["seal_xid", "'1'::xid8"],
      ["seal_digest", "'sha256:' || repeat('0', 64)"],
      ["sealed_at", "sealed_at + interval '1 microsecond'"],
      ["sealed_at", "'infinity'"],
      ["covered", "'{[2,3),[90,91)}'"],
      ["covered", "'{(,)}'"],
    ])("a change to %s = %s is CHAIN_BROKEN", async (column, expression) => {
      await sealSteps(pool, [0, 1, 2]);
      await asOwner(pool, async (c) => {
        await c.query(`UPDATE audit_seals SET ${column} = ${expression} WHERE seq = 2`);
      });
      const v = await verify();
      expect(v.exit).toBe(1);
      expect(v.found).toContain("CHAIN_BROKEN seal=2");
    });

    it("a changed rows_digest is both CHAIN_BROKEN and ROWS_MISMATCH", async () => {
      await sealSteps(pool, [0]);
      await asOwner(pool, async (c) => {
        await c.query("UPDATE audit_seals SET rows_digest = 'sha256:' || repeat('0', 64)");
      });
      expect(await verify()).toMatchObject({ exit: 1, found: ["CHAIN_BROKEN seal=1", "ROWS_MISMATCH seal=1"] });
    });

    it("changed row_ids of a UUID-keyed seal are CHAIN_BROKEN", async () => {
      await addManifest(pool, f, 1);
      await sealAt(pool, 0);
      const other = await addManifest(pool, f, 2);
      await asOwner(pool, async (c) => {
        await c.query("UPDATE audit_seals SET row_ids = ARRAY[$1::uuid]", [other]);
      });
      expect((await verify()).found).toContain("CHAIN_BROKEN seal=1");
    });

    it.each([["1"], ["2"]])("deleting seal %s is CHAIN_BROKEN", async (seq) => {
      await sealSteps(pool, [0, 1, 2]);
      await asOwner(pool, async (c) => {
        await c.query("DELETE FROM audit_seals WHERE seq = $1", [seq]);
      });
      const v = await verify();
      expect(v.exit).toBe(1);
      expect(v.found).toContain(`CHAIN_BROKEN seal=${Number(seq) + 1}`);
    });

    it("swapping two seals is CHAIN_BROKEN", async () => {
      await sealSteps(pool, [0, 1, 2]);
      await asOwner(pool, async (c) => {
        await c.query("UPDATE audit_seals SET seq = 100 WHERE seq = 2");
        await c.query("UPDATE audit_seals SET seq = 2 WHERE seq = 3");
        await c.query("UPDATE audit_seals SET seq = 3 WHERE seq = 100");
      });
      expect(await verify()).toMatchObject({ exit: 1, found: expect.arrayContaining(["CHAIN_BROKEN seal=2", "CHAIN_BROKEN seal=3"]) });
    });

    it("a self-consistent seal that does not link to the one before it is CHAIN_BROKEN", async () => {
      // Each digest is valid on its own; only the prev_digest check can see this.
      await sealSteps(pool, [0, 1, 2]);
      const row = (await pool.query(
        `SELECT *, covered::text AS covered_text, max_id::text AS max_text, ${timestampTextSql("sealed_at")} AS at FROM audit_seals WHERE seq = 3`,
      )).rows[0];
      const prevDigest = `sha256:${"d".repeat(64)}`;
      const digest = computeSealDigest({
        seq: "3", prevDigest, source: "audit_events", covered: formatRanges(parseMultirange(row.covered_text)), rowIds: null,
        rowCount: String(row.row_count), maxId: row.max_text, snapXmin: String(row.snap_xmin), snapXmax: String(row.snap_xmax),
        sealXid: String(row.seal_xid), canonVersion: "1", rowsDigest: row.rows_digest, sealedAt: row.at,
      });
      await asOwner(pool, async (c) => {
        await c.query("UPDATE audit_seals SET prev_digest = $1, seal_digest = $2 WHERE seq = 3", [prevDigest, digest]);
      });
      expect(await verify()).toMatchObject({ exit: 1, found: ["CHAIN_BROKEN seal=3"] });
    });

    it("two seals covering the same row are CHAIN_BROKEN even when every digest is right", async () => {
      await sealSteps(pool, [0, 1]);
      await addManifest(pool, f, 1);
      await addManifest(pool, f, 2);
      await sealAt(pool, 2, { maxRows: 1 });
      await asOwner(pool, async (c) => {
        await c.query("UPDATE audit_seals SET covered = '{[1,2)}', max_id = 1 WHERE seq = 2");
        await c.query("UPDATE audit_seals SET row_ids = (SELECT row_ids FROM audit_seals WHERE seq = 3) WHERE seq = 4");
      });
      await recomputeChain();
      const v = await verify();
      expect(v.exit).toBe(1);
      expect(v.found.sort()).toEqual(["CHAIN_BROKEN seal=2", "CHAIN_BROKEN seal=4"]);
    });
  });

  describe("anchors", () => {
    it("cutting the tail: invisible without an anchor (documented limit), ANCHOR_AHEAD with one", async () => {
      await sealSteps(pool, [0, 1, 2, 3]);
      const anchor = await headAnchor();
      await asOwner(pool, async (c) => {
        await c.query("DELETE FROM audit_events WHERE id = 4");
        await c.query("DELETE FROM audit_seals WHERE seq = 4");
      });
      expect(await verify()).toMatchObject({ exit: 0, r: { anchor: "none" } });
      expect(await verify({ anchors: [anchor] })).toMatchObject({ exit: 1, found: ["ANCHOR_AHEAD seal=4"], r: { anchor: "failed" } });
      await sealSteps(pool, [4]); // the chain grows past the anchored number again
      expect(await verify({ anchors: [anchor] })).toMatchObject({ exit: 1, found: ["ANCHOR_MISMATCH seal=4"] });
    });

    it("editing a row and recomputing the chain: invisible without an anchor (documented limit), ANCHOR_MISMATCH with one", async () => {
      await sealSteps(pool, [0, 1, 2]);
      const anchor = await headAnchor();
      await asOwner(pool, async (c) => {
        await c.query("UPDATE audit_events SET action = 'test.forged' WHERE id = 1");
      });
      expect(await verify()).toMatchObject({ exit: 1 });
      await recomputeChain();
      expect(await verify()).toMatchObject({ exit: 0, r: { anchor: "none" } });
      expect(await verify({ anchors: [anchor] })).toMatchObject({ exit: 1, found: ["ANCHOR_MISMATCH seal=3"] });
    });

    it("deleting every seal is reported when there is an anchor, and unverifiable otherwise", async () => {
      await sealSteps(pool, [0]);
      const anchor = await headAnchor();
      await asOwner(pool, async (c) => {
        await c.query("DELETE FROM audit_seals");
      });
      expect(await verify()).toMatchObject({ exit: 3, r: { unverifiable: ["NO_SEALS"] } });
      expect(await verify({ anchors: [anchor] })).toMatchObject({ exit: 1, found: ["ANCHOR_AHEAD seal=1"] });
    });

    it("--restored-after-seq lists newer anchors as superseded instead of failing, and nothing else", async () => {
      await sealSteps(pool, [0, 1]);
      const kept = await headAnchor();
      await sealSteps(pool, [2, 3]);
      const lost = await headAnchor();
      await asOwner(pool, async (c) => {
        await c.query("DELETE FROM audit_events WHERE id > 2");
        await c.query("DELETE FROM audit_seals WHERE seq > 2");
      });
      expect(await verify({ anchors: [kept, lost] })).toMatchObject({ exit: 1, found: ["ANCHOR_AHEAD seal=4"] });
      const v = await verify({ anchors: [kept, lost], restoredAfterSeq: "2" });
      expect(v).toMatchObject({ exit: 0, r: { anchor: "matched", superseded: ["4"] } });
      const onlyLost = await verify({ anchors: [lost], restoredAfterSeq: "2" });
      expect(onlyLost).toMatchObject({ exit: 0, r: { anchor: "superseded" } });
      expect(formatVerifyResult(onlyLost.r)).toContain("không chứng minh được trước chủ DB");
      // An anchor at or below N must still match, and seal N itself must exist.
      const forged = { seq: "2", sealDigest: `sha256:${"0".repeat(64)}` };
      expect(await verify({ anchors: [forged], restoredAfterSeq: "2" })).toMatchObject({ exit: 1, found: ["ANCHOR_MISMATCH seal=2"] });
      expect(await verify({ anchors: [kept], restoredAfterSeq: "3" })).toMatchObject({ exit: 1, found: ["ANCHOR_AHEAD seal=3"] });
    });
  });

  describe("lag and backdating", () => {
    it("SEAL_LAG only with a threshold, for audit_events and the UUID-keyed tables", async () => {
      await sealSteps(pool, [0]);
      await pool.query("INSERT INTO audit_events (action, occurred_at) VALUES ('test.old', now() - interval '20 minutes')");
      await addManifest(pool, f, 1);
      expect(await verify()).toMatchObject({ exit: 0 });
      expect(await verify({ maxLagMinutes: 30 })).toMatchObject({ exit: 0 });
      const v = await verify({ maxLagMinutes: 15 });
      expect(v).toMatchObject({ exit: 1, found: ["SEAL_LAG"] });
      expect(v.r.findings[0]).toMatchObject({ source: "audit_events", count: "1" });
      await asOwner(pool, async (c) => {
        await c.query("UPDATE release_manifests SET created_at = now() - interval '20 minutes'");
      });
      expect(await verify({ maxLagMinutes: 15 })).toMatchObject({ found: ["SEAL_LAG", "SEAL_LAG"] });
    });

    it("BACKDATED is a warning with exit 0, above one hour only", async () => {
      await sealSteps(pool, [0]);
      await pool.query("INSERT INTO audit_events (action, occurred_at) SELECT 'test.back', occurred_at - interval '1 hour' FROM audit_events WHERE id = 1");
      await sealAt(pool, 1);
      expect(await verify()).toMatchObject({ exit: 0, r: { backdated: [] } });
      await sealSteps(pool, [2]);
      await pool.query("INSERT INTO audit_events (action, occurred_at) VALUES ('test.back', now() - interval '2 hours')");
      await sealAt(pool, 3);
      const v = await verify();
      expect(v).toMatchObject({ exit: 0, r: { backdated: [{ seq: "4", count: 1 }] } });
      expect(formatVerifyResult(v.r)).toContain("warning code=BACKDATED seal=4");
    });
  });

  describe("cannot verify", () => {
    it("an unknown canon_version is 3, but never hides something that was found", async () => {
      await sealSteps(pool, [0, 1, 2]);
      await asOwner(pool, async (c) => {
        await c.query("UPDATE audit_seals SET canon_version = 9 WHERE seq = 2");
      });
      expect(await verify()).toMatchObject({ exit: 3, r: { unverifiable: ["UNKNOWN_CANON_VERSION seal=2"] } });
      await asOwner(pool, async (c) => {
        await c.query("DELETE FROM audit_events WHERE id = 1");
      });
      expect(await verify()).toMatchObject({ exit: 1, found: ["ROW_MISSING seal=1"] });
    });
  });

  describe("command line", () => {
    async function cli(args: string[], url = process.env.TEST_DATABASE_URL!): Promise<{ code: number; out: string }> {
      try {
        const r = await run(process.execPath, [CLI, "audit", ...args], { env: { ...process.env, DATABASE_URL: url } });
        return { code: 0, out: r.stdout + r.stderr };
      } catch (err) {
        const e = err as { code: number; stdout: string; stderr: string };
        return { code: e.code, out: e.stdout + e.stderr };
      }
    }

    it("returns 0, 1, 2 and 3 as documented", async () => {
      expect(await cli(["seal", "verify"])).toMatchObject({ code: 3, out: expect.stringContaining("NO_SEALS") });
      await sealSteps(pool, [0, 1, 2]);
      const ok = await cli(["seal", "verify"]);
      expect(ok).toMatchObject({ code: 0, out: expect.stringContaining("result=ok seals=3") });

      const head = (await verify()).r.head!;
      const file = path.join(tmp, "anchor.jsonl");
      fs.writeFileSync(file, formatAnchorLine(head));
      expect(await cli(["seal", "verify", "--anchor", file])).toMatchObject({ code: 0, out: expect.stringContaining("anchor=matched matched=1") });
      fs.writeFileSync(file, "broken");
      expect(await cli(["seal", "verify", "--anchor", file])).toMatchObject({ code: 3, out: expect.stringContaining("MALFORMED_ANCHOR") });

      expect((await cli(["seal", "verify", "--nope"])).code).toBe(2);
      expect((await cli(["seal"])).code).toBe(2);
      expect((await cli([])).code).toBe(2);

      const u = new URL(process.env.TEST_DATABASE_URL!);
      u.pathname = "/does_not_exist_test";
      expect(await cli(["seal", "verify"], u.toString())).toMatchObject({ code: 3, out: expect.stringContaining("DATABASE_ERROR: code=3D000") });

      await asOwner(pool, async (c) => {
        await c.query("DELETE FROM audit_events WHERE id = 2");
      });
      expect(await cli(["seal", "verify"])).toMatchObject({ code: 1, out: expect.stringContaining("finding code=ROW_MISSING seal=2 source=audit_events rows=1 ids=2") });
    });
  });

  describe("audit seal head (P1-08F)", () => {
    async function head(url = process.env.TEST_DATABASE_URL!): Promise<{ code: number; out: string; err: string }> {
      try {
        const r = await run(process.execPath, [CLI, "audit", "seal", "head"], { env: { ...process.env, DATABASE_URL: url } });
        return { code: 0, out: r.stdout, err: r.stderr };
      } catch (e) {
        const x = e as { code: number; stdout: string; stderr: string };
        return { code: x.code, out: x.stdout, err: x.stderr };
      }
    }

    it("prints exactly the newest seal as one anchor line that verify accepts", async () => {
      await sealSteps(pool, [0, 1, 2]);
      const r = await head();
      expect(r).toEqual({ code: 0, out: formatAnchorLine((await verify()).r.head!), err: "" });
      expect(parseAnchorFile(r.out)).toMatchObject([{ seq: "3" }]);
      expect(await verify({ anchors: parseAnchorFile(r.out) })).toMatchObject({ exit: 0, r: { anchor: "matched" } });
    });

    it("orders seals by number, not as text", async () => {
      await sealSteps(pool, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(parseAnchorFile((await head()).out)).toMatchObject([{ seq: "10" }]);
    });

    it("no seals is 4, an unreadable database 3, an unusable head 3; stdout stays empty", async () => {
      expect(await head()).toEqual({ code: 4, out: "", err: expect.stringContaining("NO_SEALS") });
      const u = new URL(process.env.TEST_DATABASE_URL!);
      u.pathname = "/does_not_exist_test";
      expect(await head(u.toString())).toEqual({ code: 3, out: "", err: "no anchor: DATABASE_ERROR: code=3D000\n" });
      await sealSteps(pool, [0]);
      await asOwner(pool, async (c) => {
        await c.query("UPDATE audit_seals SET sealed_at = 'infinity'");
      });
      expect(await head()).toEqual({ code: 3, out: "", err: expect.stringContaining("MALFORMED_SEAL") });
    });

    it("missing table is 3 with the PostgreSQL code", async () => {
      await pool.query("ALTER TABLE audit_seals RENAME TO audit_seals_hidden");
      try {
        expect(await head()).toEqual({ code: 3, out: "", err: "no anchor: DATABASE_ERROR: code=42P01\n" });
      } finally {
        await pool.query("ALTER TABLE audit_seals_hidden RENAME TO audit_seals");
      }
    });

    it("works in a read-only session and writes nothing", async () => {
      await sealSteps(pool, [0]);
      const count = async () => (await pool.query("SELECT (SELECT count(*) FROM audit_events)::int AS e, (SELECT count(*) FROM audit_seals)::int AS s")).rows[0];
      const before = await count();
      const u = new URL(process.env.TEST_DATABASE_URL!);
      u.searchParams.set("options", "-c default_transaction_read_only=on");
      expect((await head(u.toString())).code).toBe(0);
      expect(await count()).toEqual(before);
    });
  });

  describe("restore", () => {
    it.each([
      ["smaller", (x: bigint) => x + 1_000_000n],
      ["larger", (x: bigint) => 3n + (x % 5n)],
    ])("a cluster whose transaction ids are %s than those in the seals: no false alarm, chain continues", async (_n, shift) => {
      await sealSteps(pool, [0, 1, 2]);
      const c = await pool.connect();
      await c.query("BEGIN");
      const dead = await addEvent(c);
      await c.query("ROLLBACK");
      c.release();
      await recomputeChain(shift);
      expect(await verify()).toMatchObject({ exit: 0 });
      await sealSteps(pool, [3]);
      expect(await verify()).toMatchObject({ exit: 0 });
      await settledSteps(pool, [4, 5, 6]);
      const v = await verify();
      expect(v).toMatchObject({ exit: 0, r: { seals: 7, unsealed: [{ rows: "0" }, {}, {}, {}] } });
      await addEventWithId(pool, dead);
      expect(await verify()).toMatchObject({ exit: 1, found: ["ROW_UNCOVERED"] });
    });

    const clientMajor = Number(/\) (\d+)/.exec(spawnSync("pg_dump", ["--version"], { encoding: "utf8" }).stdout ?? "")?.[1] ?? 0);
    const hasPsql = spawnSync("psql", ["--version"]).status === 0;
    it.skipIf(clientMajor < 16 || !hasPsql)("pg_dump and restore: verify passes without an anchor, then sealing continues", async () => {
      await addFullEvent(pool, f);
      const m = await addManifest(pool, f, 1);
      await addApproval(pool, f, m, 1);
      await addHotfixEvent(pool, f, 1);
      await sealAt(pool, 0);
      await sealSteps(pool, [1, 2]);
      const url = new URL(process.env.TEST_DATABASE_URL!);
      const kept = await headAnchor();
      const dump = path.join(tmp, "dump.sql");
      execFileSync("pg_dump", ["--no-owner", "--no-privileges", "--file", dump, url.toString()]);
      await sealSteps(pool, [3]);
      const lost = await headAnchor();

      const target = new URL(url);
      target.pathname = url.pathname.replace(/_test$/, "_restore_test");
      const name = target.pathname.slice(1);
      expect(name).toMatch(/^[a-z0-9_]+_restore_test$/);
      await pool.query(`DROP DATABASE IF EXISTS ${name}`);
      await pool.query(`CREATE DATABASE ${name}`);
      const restored = new Pool({ connectionString: target.toString() });
      try {
        // A newer pg_dump emits settings PostgreSQL 16 rejects, so errors are not fatal here; the checks below decide.
        execFileSync("psql", ["--quiet", "--no-psqlrc", "--file", dump, target.toString()], { stdio: "ignore" });
        expect(await verify({}, restored)).toMatchObject({ exit: 0, r: { seals: 6 } });
        expect(await verify({ anchors: [kept, lost] }, restored)).toMatchObject({ exit: 1, found: ["ANCHOR_AHEAD seal=7"] });
        expect(await verify({ anchors: [kept, lost], restoredAfterSeq: "6" }, restored)).toMatchObject({ exit: 0, r: { superseded: ["7"] } });
        await expect(restored.query("DELETE FROM audit_seals")).rejects.toThrow(/append-only/);
        await sealSteps(restored, [4, 5, 6]);
        expect(await sealAuditTables(restored)).toMatchObject({ seals: 0 });
        expect(await verify({}, restored)).toMatchObject({ exit: 0, r: { seals: 9 } });
      } finally {
        await restored.end();
        await pool.query(`DROP DATABASE IF EXISTS ${name}`);
      }
    });
  });
});
