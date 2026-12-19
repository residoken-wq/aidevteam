import { describe, expect, it } from "vitest";
import { canonicalContractSha256 } from "./github-issue";
import {
  ApproveTaskContractRequestSchema,
  computeContractState,
  ProjectContractsQuerySchema,
  truncateContractObjective,
} from "./project-contracts";
import type { TaskContract } from "./task-contract";

const sampleContract: TaskContract = {
  version: 1,
  objective: "Implement project contracts review tab",
  acceptanceCriteria: [
    { id: "AC-1", text: "List contracts with filter" },
    { id: "AC-2", text: "Approve with expectedSha256" },
    { id: "AC-3", text: "Show warnings for weak contracts" },
  ],
  allowedPaths: ["apps/web/**"],
  forbiddenPaths: ["deploy/**"],
  testCommands: [["pnpm", "test"]],
  outOfScope: [],
  notes: null,
};

describe("computeContractState", () => {
  it("returns missing when contract is null or invalid", () => {
    expect(computeContractState(null, null, null)).toEqual({
      contractState: "missing",
      contractSha256: null,
      parsedContract: null,
    });
    expect(computeContractState({ invalid: true }, "2026-12-19T00:00:00.000Z", "a".repeat(64))).toEqual({
      contractState: "missing",
      contractSha256: null,
      parsedContract: null,
    });
  });

  it("returns pending when contract is valid and not approved", () => {
    const sha = canonicalContractSha256(sampleContract);
    const res = computeContractState(sampleContract, null, null);
    expect(res.contractState).toBe("pending");
    expect(res.contractSha256).toBe(sha);
    expect(res.parsedContract).not.toBeNull();
  });

  it("returns approved when approvedAt and approvedSha256 match current hash", () => {
    const sha = canonicalContractSha256(sampleContract);
    const res = computeContractState(sampleContract, new Date("2026-12-19T00:00:00.000Z"), sha);
    expect(res.contractState).toBe("approved");
    expect(res.contractSha256).toBe(sha);
  });

  it("returns stale when approvedSha256 differs from current contract hash", () => {
    const sha = canonicalContractSha256(sampleContract);
    const res = computeContractState(sampleContract, "2026-12-19T00:00:00.000Z", "0".repeat(64));
    expect(res.contractState).toBe("stale");
    expect(res.contractSha256).toBe(sha);
  });
});

describe("ProjectContractsQuerySchema & ApproveTaskContractRequestSchema", () => {
  it("defaults status to pending and limit to 50", () => {
    const parsed = ProjectContractsQuerySchema.parse({});
    expect(parsed).toEqual({ status: "pending", limit: 50 });
  });

  it("rejects limit > 100 and unknown keys", () => {
    expect(ProjectContractsQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(ProjectContractsQuerySchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it("accepts empty object or valid 64-hex expectedSha256, rejects unknown keys", () => {
    expect(ApproveTaskContractRequestSchema.safeParse({}).success).toBe(true);
    expect(ApproveTaskContractRequestSchema.safeParse({ expectedSha256: "a".repeat(64) }).success).toBe(true);
    expect(ApproveTaskContractRequestSchema.safeParse({ expectedSha256: "not-hex" }).success).toBe(false);
    const extra = ApproveTaskContractRequestSchema.safeParse({ expectedSha256: "a".repeat(64), foo: "bar" });
    expect(extra.success).toBe(false);
    if (!extra.success) {
      expect(extra.error.issues.some((i) => i.code === "unrecognized_keys")).toBe(true);
    }
  });

  it("truncates objective to 300 chars", () => {
    const longText = "x".repeat(350);
    expect(truncateContractObjective(longText)).toHaveLength(300);
    expect(truncateContractObjective("short")).toBe("short");
  });
});
