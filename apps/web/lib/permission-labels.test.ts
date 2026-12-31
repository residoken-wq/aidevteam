import { PERMISSIONS } from "@aidevteam/contracts";
import { describe, expect, it } from "vitest";
import { PERMISSION_AREAS, PERMISSION_LABELS } from "./permission-labels";

describe("PERMISSION_LABELS (P2-04B)", () => {
  it("covers exactly the permissions declared in contracts", () => {
    expect(Object.keys(PERMISSION_LABELS).sort()).toEqual([...PERMISSIONS].sort());
  });

  it.each(PERMISSIONS)("has a readable, known-area label for %s", (p) => {
    const { area, label } = PERMISSION_LABELS[p];
    expect(PERMISSION_AREAS).toContain(area);
    expect(label.trim()).not.toBe("");
    expect(label).not.toContain(p);
  });

  it("uses a distinct label per permission", () => {
    const labels = PERMISSIONS.map((p) => PERMISSION_LABELS[p].label);
    expect(new Set(labels).size).toBe(labels.length);
  });
});
