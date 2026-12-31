import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AUDIT_SEAL_SOURCES,
  AuditSealError,
  canonicalRow,
  canonicalSelectList,
  canonSpec,
  computeRowsDigest,
  computeSealDigest,
  countRanges,
  formatRanges,
  idsToRanges,
  parseMultirange,
  rangesToMultirange,
  type SealFields,
} from "../../src/audit-seal-canon";

/** P1-08C: canonical form and digests. Fake data only. */
const spec = canonSpec(1, "audit_events");
const VECTOR: (string | null)[] = [
  "1",
  "00000000-0000-4000-8000-000000000001",
  null,
  "1001",
  "test.example",
  "org",
  "Học viên Test 01\n",
  null,
  '{"a": 1.0, "bb": "x"}',
  "2026-12-31T04:31:22.275576Z",
];

describe("canonical audit row", () => {
  it("matches the test vector of the approved design (§4.2)", () => {
    const line = canonicalRow(spec, VECTOR);
    expect(line).toBe(
      '["aidevteam.audit-row.v1","1","00000000-0000-4000-8000-000000000001",null,"1001","test.example","org","Học viên Test 01\\n",null,"{\\"a\\": 1.0, \\"bb\\": \\"x\\"}","2026-12-31T04:31:22.275576Z"]\n',
    );
    expect(createHash("sha256").update(line, "utf8").digest("hex")).toBe(
      "11e4cb0f5eddb71cbc4f6474cb17e6ed7484aac60026a50932e73f11bc2b6e27",
    );
    expect(computeRowsDigest(spec, [VECTOR])).toBe(
      "sha256:11e4cb0f5eddb71cbc4f6474cb17e6ed7484aac60026a50932e73f11bc2b6e27",
    );
  });

  it("changes with every single field, including null versus empty string", () => {
    const base = computeRowsDigest(spec, [VECTOR]);
    const seen = new Set([base]);
    VECTOR.forEach((v, i) => {
      const changed = [...VECTOR];
      changed[i] = v === null ? "" : `${v}x`;
      seen.add(computeRowsDigest(spec, [changed]));
    });
    expect(seen.size).toBe(VECTOR.length + 1);
  });

  it("does not confuse field boundaries, row boundaries or row order", () => {
    const with2 = (a: string, b: string) => VECTOR.map((v, i) => (i === 5 ? a : i === 6 ? b : v));
    expect(computeRowsDigest(spec, [with2("ab", "c")])).not.toBe(computeRowsDigest(spec, [with2("a", "bc")]));
    const other = VECTOR.map((v, i) => (i === 0 ? "2" : v));
    expect(computeRowsDigest(spec, [VECTOR, other])).not.toBe(computeRowsDigest(spec, [other, VECTOR]));
  });

  it("refuses NULL in a NOT NULL column (infinite timestamp) without printing row content", () => {
    const row = VECTOR.map((v, i) => (i === 9 ? null : v));
    let err: unknown;
    try {
      canonicalRow(spec, row);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AuditSealError);
    expect((err as AuditSealError).code).toBe("NOT_CANONICAL");
    expect((err as AuditSealError).message).toContain("occurred_at of row id=1");
    expect((err as AuditSealError).message).not.toContain("Test 01");
    expect(() => canonicalRow(spec, VECTOR.slice(1))).toThrow(AuditSealError);
  });

  it("has a distinct tag per source and fails closed for unknown versions and sources", () => {
    const tags = AUDIT_SEAL_SOURCES.map((s) => canonSpec(1, s).tag);
    expect(new Set(tags).size).toBe(AUDIT_SEAL_SOURCES.length);
    for (const s of AUDIT_SEAL_SOURCES) expect(canonSpec(1, s).columns[0]!.name).toBe("id");
    expect(() => canonSpec(2, "audit_events")).toThrow(/UNKNOWN_CANON_VERSION/);
    expect(() => canonSpec(1, "users")).toThrow(/UNKNOWN_SOURCE/);
    expect(canonicalSelectList(spec, "e")[8]).toBe("e.metadata::text");
  });
});

describe("id ranges", () => {
  it("merges runs, keeps holes and round-trips beyond 2^53", () => {
    const ids = [1n, 2n, 3n, 4n, 9n, 10n, 9007199254740993n];
    const ranges = idsToRanges(ids);
    expect(formatRanges(ranges)).toBe("1-4,9-10,9007199254740993-9007199254740993");
    expect(countRanges(ranges)).toBe(7n);
    expect(rangesToMultirange(ranges)).toBe("{[1,5),[9,11),[9007199254740993,9007199254740994)}");
    expect(parseMultirange(rangesToMultirange(ranges))).toEqual(ranges);
    expect(parseMultirange("{}")).toEqual([]);
  });

  it("rejects unsorted or duplicate ids and unbounded ranges", () => {
    expect(() => idsToRanges([2n, 1n])).toThrow(AuditSealError);
    expect(() => idsToRanges([1n, 1n])).toThrow(AuditSealError);
    for (const bad of ["{(,)}", "{[1,)}", "{(,5)}", "[1,5)", ""]) expect(() => parseMultirange(bad)).toThrow(AuditSealError);
  });
});

describe("seal digest", () => {
  const seal: SealFields = {
    seq: "2",
    prevDigest: `sha256:${"a".repeat(64)}`,
    source: "audit_events",
    covered: "1-4,9-10",
    rowIds: null,
    rowCount: "6",
    maxId: "10",
    snapXmin: "700",
    snapXmax: "705",
    sealXid: "706",
    canonVersion: "1",
    rowsDigest: `sha256:${"b".repeat(64)}`,
    sealedAt: "2026-12-31T04:31:22.275576Z",
  };

  it("is stable (frozen vector) and depends on every field", () => {
    const base = computeSealDigest(seal);
    expect(base).toBe("sha256:99b4d49edf9370c228ab6e86f08e8873714b372847f18d05021520afc1a80ee3");
    const variants: Partial<SealFields>[] = [
      { seq: "3" },
      { prevDigest: null },
      { source: "hotfix_events" },
      { covered: "1-6" },
      { covered: null },
      { rowIds: ["00000000-0000-4000-8000-000000000001"] },
      { rowCount: "7" },
      { maxId: "11" },
      { snapXmin: "701" },
      { snapXmax: "704" },
      { sealXid: "707" },
      { canonVersion: "2" },
      { rowsDigest: `sha256:${"c".repeat(64)}` },
      { sealedAt: "2026-12-31T04:31:22.275577Z" },
    ];
    const digests = variants.map((v) => computeSealDigest({ ...seal, ...v }));
    expect(new Set([base, ...digests]).size).toBe(variants.length + 1);
  });
});
