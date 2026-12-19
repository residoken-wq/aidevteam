import { describe, expect, it } from "vitest";
import { GENERIC_AC_TEMPLATES, getContractWarnings } from "./contract-warnings";

describe("getContractWarnings (UXR-17)", () => {
  it("returns no warnings when contract is missing", () => {
    expect(
      getContractWarnings({
        contractState: "missing",
        allowedPaths: [],
        acceptanceCriteria: [],
        testCommands: [],
      }),
    ).toEqual([]);
  });

  it("returns no warnings for a complete contract with >= 3 non-generic ACs, allowedPaths, and testCommands", () => {
    expect(
      getContractWarnings({
        contractState: "pending",
        allowedPaths: ["apps/web/**"],
        acceptanceCriteria: [
          { id: "AC-1", text: "Render contracts tab between Tasks and Planning" },
          { id: "AC-2", text: "Filter contracts by pending/stale/approved/missing/all" },
          { id: "AC-3", text: "Send expectedSha256 on approve and handle 409" },
        ],
        testCommands: [["pnpm", "--filter", "@aidevteam/web", "test"]],
      }),
    ).toEqual([]);
  });

  it("warns when allowedPaths is empty, AC < 3, testCommands is empty, and AC matches generic template", () => {
    const warnings = getContractWarnings({
      contractState: "pending",
      allowedPaths: [],
      acceptanceCriteria: [
        { id: "AC-1", text: GENERIC_AC_TEMPLATES[0]! },
        { id: "AC-2", text: "Custom criterion" },
      ],
      testCommands: [],
    });

    expect(warnings).toHaveLength(4);
    expect(warnings[0]).toContain("allowedPaths");
    expect(warnings[1]).toContain("Ít hơn 3 tiêu chí");
    expect(warnings[2]).toContain("trùng nguyên văn mẫu chung");
    expect(warnings[3]).toContain("testCommands");
  });

  it("detects every generic AC template string", () => {
    for (const tpl of GENERIC_AC_TEMPLATES) {
      const warnings = getContractWarnings({
        contractState: "approved",
        allowedPaths: ["apps/api/**"],
        acceptanceCriteria: [
          { id: "AC-1", text: tpl },
          { id: "AC-2", text: "Specific check two" },
          { id: "AC-3", text: "Specific check three" },
        ],
        testCommands: [["pnpm", "test"]],
      });
      expect(warnings).toEqual(["Có tiêu chí nghiệm thu trùng nguyên văn mẫu chung."]);
    }
  });
});
