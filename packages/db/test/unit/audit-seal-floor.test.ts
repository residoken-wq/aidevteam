import { describe, expect, it } from "vitest";
import { computeSealFloor, prefixWithinBytes, type SealFloorInput } from "../../src/audit-seal";

/** P1-08D: floor rule (§4.3) and byte limit. Seals are [maxId, snapXmin, sealXid, seconds]. */
const floor = (...seals: [number, number, number, number][]): bigint | null =>
  computeSealFloor(
    seals.map(
      ([maxId, snapXmin, sealXid, s]): SealFloorInput => ({
        maxId: BigInt(maxId),
        snapXmin: BigInt(snapXmin),
        sealXid: BigInt(sealXid),
        sealedAtMicros: BigInt(s) * 1_000_000n,
      }),
    ),
  );

describe("computeSealFloor", () => {
  it("needs three seals and then trails the newest one", () => {
    expect(floor()).toBeNull();
    expect(floor([10, 100, 100, 0])).toBeNull();
    expect(floor([10, 100, 100, 0], [20, 101, 101, 60])).toBeNull();
    expect(floor([10, 100, 100, 0], [20, 101, 101, 60], [30, 102, 102, 120])).toBe(10n);
    expect(floor([10, 100, 100, 0], [20, 101, 101, 60], [30, 102, 102, 120], [40, 103, 103, 180])).toBe(20n);
  });

  it("requires 60 s between j and its marker, to the microsecond, not between consecutive seals", () => {
    expect(floor([10, 100, 100, 0], [20, 101, 101, 59], [30, 102, 102, 119])).toBeNull();
    expect(floor([10, 100, 100, 0], [20, 101, 101, 30], [30, 102, 102, 60], [40, 103, 103, 61])).toBe(10n);
    const at = (micros: bigint) =>
      computeSealFloor([
        { maxId: 10n, snapXmin: 100n, sealXid: 100n, sealedAtMicros: 0n },
        { maxId: 20n, snapXmin: 101n, sealXid: 101n, sealedAtMicros: micros },
        { maxId: 30n, snapXmin: 102n, sealXid: 102n, sealedAtMicros: micros },
      ]);
    expect(at(59_999_999n)).toBeNull();
    expect(at(60_000_000n)).toBe(10n);
  });

  it("does not move while a transaction older than the marker is still open, then catches up", () => {
    const held: [number, number, number, number][] = [
      [10, 90, 100, 0],
      [20, 90, 101, 60],
      [30, 90, 102, 120],
      [40, 90, 103, 180],
    ];
    expect(floor(...held)).toBeNull();
    expect(floor(...held, [50, 104, 104, 240])).toBe(30n);
  });

  it("never passes the newest id a size-limited seal reached", () => {
    // The last seal stopped at id 5 although id 20 was sealed long before: 6..20 may still hold visible rows.
    expect(floor([10, 90, 100, 0], [20, 90, 101, 60], [5, 102, 102, 120])).toBe(5n);
    expect(floor([10, 90, 100, 0], [20, 90, 101, 60], [5, 102, 102, 120], [15, 103, 103, 121])).toBe(15n);
  });

  it("does not report too much after a restore into a cluster with smaller or larger transaction ids", () => {
    const old: [number, number, number, number][] = [
      [10, 5000, 5000, 0],
      [20, 5001, 5001, 60],
      [30, 5002, 5002, 120],
    ];
    expect(floor(...old, [40, 700, 700, 180])).toBe(10n);
    expect(floor(...old, [40, 700, 700, 180], [50, 701, 701, 240], [60, 702, 702, 300])).toBe(40n);
    expect(floor(...old, [40, 90000, 90000, 180])).toBe(20n);
  });

  it("only gets later when the clock steps back", () => {
    expect(floor([10, 100, 100, 600], [20, 101, 101, 60], [30, 102, 102, 120])).toBeNull();
    expect(floor([10, 100, 100, 600], [20, 101, 101, 60], [30, 102, 102, 660], [40, 103, 103, 661])).toBe(20n);
  });
});

describe("prefixWithinBytes", () => {
  it("keeps the longest prefix that fits and always at least one row", () => {
    expect(prefixWithinBytes([], 10)).toBe(0);
    expect(prefixWithinBytes([4n, 6n, 1n], 10)).toBe(2);
    expect(prefixWithinBytes([400n, 1n], 10)).toBe(1);
  });
});
