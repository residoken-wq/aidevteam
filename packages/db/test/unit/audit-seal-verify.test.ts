import { describe, expect, it, vi } from "vitest";
import { CliUsageError } from "../../src/admin";
import {
  formatAnchorLine,
  parseAnchorFile,
  parseAuditSealVerifyArgs,
  runAuditSealHead,
  runAuditSealVerify,
} from "../../src/audit-seal-verify";

/** P1-08E: arguments and anchor file format. Fake data only. */
const head = { seq: "12", sealDigest: `sha256:${"a".repeat(64)}`, sealedAt: "2026-12-31T04:31:22.275576Z", rowCount: "7" };

describe("audit seal verify arguments", () => {
  it("parses the documented flags in any order", () => {
    expect(parseAuditSealVerifyArgs(["seal", "verify"])).toEqual({});
    expect(
      parseAuditSealVerifyArgs(["seal", "verify", "--restored-after-seq", "9", "--max-lag-minutes", "15", "--anchor", "a.jsonl"]),
    ).toEqual({ anchorFile: "a.jsonl", maxLagMinutes: 15, restoredAfterSeq: "9" });
  });

  it.each([
    [[]],
    [["seal"]],
    [["seal", "run"]],
    [["seal", "verify", "extra"]],
    [["seal", "verify", "--anchor"]],
    [["seal", "verify", "--anchor", "--max-lag-minutes"]],
    [["seal", "verify", "--anchor", "a", "--anchor", "b"]],
    [["seal", "verify", "--max-lag-minutes", "0"]],
    [["seal", "verify", "--max-lag-minutes", "1.5"]],
    [["seal", "verify", "--restored-after-seq", "-1", "--anchor", "a"]],
    [["seal", "verify", "--restored-after-seq", "5"]],
  ])("rejects %j", (args) => {
    expect(() => parseAuditSealVerifyArgs(args)).toThrow(CliUsageError);
  });
});

describe("anchor file", () => {
  it("round-trips, ignoring blank lines and CRLF", () => {
    const line = formatAnchorLine(head);
    expect(parseAnchorFile(`${line.replace("\n", "\r\n")}\n${formatAnchorLine({ ...head, seq: "13" })}`)).toEqual([
      { seq: "12", sealDigest: head.sealDigest },
      { seq: "13", sealDigest: head.sealDigest },
    ]);
  });

  it("rejects anything else, naming only the line number", () => {
    const good = JSON.parse(formatAnchorLine(head)) as Record<string, unknown>;
    const bad = [
      "",
      "\n",
      "not json",
      "[]",
      "null",
      JSON.stringify({ ...good, seq: 12 }),
      JSON.stringify({ ...good, seq: "0" }),
      JSON.stringify({ ...good, seal_digest: "sha256:abc" }),
      JSON.stringify({ ...good, format: "aidevteam.audit-anchor.v2" }),
      JSON.stringify({ ...good, sealed_at: "2026-12-31" }),
      JSON.stringify({ ...good, note: "x" }),
      JSON.stringify({ format: good.format, seq: "1" }),
    ];
    for (const b of bad) expect(() => parseAnchorFile(b), b).toThrow(/^MALFORMED_ANCHOR: (line 1|no anchor in file)$/);
  });
});

describe("audit seal head without a usable environment (P1-08F)", () => {
  it.each([[["seal", "head", "extra"]], [["seal", "head", "--anchor", "a"]]])("rejects %j before opening the database", async (args) => {
    const openPool = vi.fn();
    await expect(runAuditSealHead(args, { openPool, write: vi.fn(), writeError: vi.fn() })).rejects.toThrow(CliUsageError);
    expect(openPool).not.toHaveBeenCalled();
  });

  it("returns 3 and keeps stdout empty when DATABASE_URL is not set", async () => {
    const write = vi.fn();
    let err = "";
    const openPool = (): never => {
      throw new Error("DATABASE_URL is not set");
    };
    expect(await runAuditSealHead(["seal", "head"], { openPool, write, writeError: (t) => (err += t) })).toBe(3);
    expect(write).not.toHaveBeenCalled();
    expect(err).toBe("no anchor: DATABASE_ERROR: DATABASE_URL is not set or not valid\n");
  });
});

describe("runAuditSealVerify without a usable environment", () => {
  it("returns 3 for a missing anchor file without opening the database", async () => {
    const openPool = vi.fn();
    let out = "";
    const code = await runAuditSealVerify(["seal", "verify", "--anchor", "does/not/exist.jsonl"], {
      openPool,
      write: (t) => (out += t),
    });
    expect(code).toBe(3);
    expect(openPool).not.toHaveBeenCalled();
    expect(out).toBe("unverifiable MALFORMED_ANCHOR: file cannot be read\nresult=unverifiable\n");
  });

  it("returns 3 when DATABASE_URL is not set", async () => {
    let out = "";
    const openPool = (): never => {
      throw new Error("DATABASE_URL is not set");
    };
    expect(await runAuditSealVerify(["seal", "verify"], { openPool, write: (t) => (out += t) })).toBe(3);
    expect(out).toContain("DATABASE_URL is not set");
  });
});
