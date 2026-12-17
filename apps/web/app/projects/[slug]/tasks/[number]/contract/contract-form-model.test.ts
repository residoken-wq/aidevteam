import type { TaskContract } from "@aidevteam/contracts";
import { describe, expect, it } from "vitest";
import {
  addAcceptanceCriterion,
  contractToFormState,
  formStateToContract,
  parseTestCommands,
  removeAcceptanceCriterion,
  validateContractWithZod,
} from "./contract-form-model";

describe("contract-form-model (UXR-2)", () => {
  it("round-trips a full TaskContract through form state without data loss", () => {
    const contract: TaskContract = {
      version: 1,
      objective: "Implement structured contract form",
      acceptanceCriteria: [
        { id: "AC-1", text: "Form validates via Zod" },
        { id: "AC-2", text: "JSON toggle preserves data" },
      ],
      allowedPaths: ["apps/web/**", "packages/contracts/*.ts"],
      forbiddenPaths: ["apps/api/**"],
      testCommands: [
        ["pnpm", "--filter", "@aidevteam/web", "test"],
        ["pnpm", "lint"],
      ],
      outOfScope: ["Database migrations", "CI workflows"],
      notes: "Keep inline styles out",
    };

    const formState = contractToFormState(contract);
    const roundTripped = formStateToContract(formState);
    expect(roundTripped).toEqual(contract);
  });

  it("ignores blank lines and trims whitespace in multiline fields", () => {
    const formState = contractToFormState(null);
    formState.objective = "  Fix bug  ";
    formState.acceptanceCriteria = [{ id: "AC-1", text: "  Passes tests  " }];
    formState.allowedPathsText = "\n  apps/web/**  \n\n  docs/ux/**\n   ";
    formState.forbiddenPathsText = " \n  .env  \n";
    formState.outOfScopeText = "\n  API changes  \n\n";
    formState.notes = "   ";

    const contract = formStateToContract(formState);
    expect(contract.objective).toBe("Fix bug");
    expect(contract.acceptanceCriteria).toEqual([{ id: "AC-1", text: "Passes tests" }]);
    expect(contract.allowedPaths).toEqual(["apps/web/**", "docs/ux/**"]);
    expect(contract.forbiddenPaths).toEqual([".env"]);
    expect(contract.outOfScope).toEqual(["API changes"]);
    expect(contract.notes).toBeNull();
  });

  it("splits testCommands by whitespace and skips blank lines", () => {
    expect(parseTestCommands("  pnpm   test \n\n  pnpm --filter @aidevteam/web typecheck  \n")).toEqual([
      ["pnpm", "test"],
      ["pnpm", "--filter", "@aidevteam/web", "typecheck"],
    ]);
    expect(parseTestCommands("   \n  ")).toEqual([]);
  });

  it("auto-numbers acceptance criteria when adding and removing rows", () => {
    let items = [{ id: "AC-1", text: "First" }];
    items = addAcceptanceCriterion(items);
    expect(items).toEqual([
      { id: "AC-1", text: "First" },
      { id: "AC-2", text: "" },
    ]);
    items[1]!.text = "Second";
    items = addAcceptanceCriterion(items);
    expect(items).toEqual([
      { id: "AC-1", text: "First" },
      { id: "AC-2", text: "Second" },
      { id: "AC-3", text: "" },
    ]);

    // Remove middle row -> renumbers AC-1, AC-2
    items = removeAcceptanceCriterion(items, 1);
    expect(items).toEqual([
      { id: "AC-1", text: "First" },
      { id: "AC-2", text: "" },
    ]);

    // Removing last remaining row resets to empty AC-1
    items = removeAcceptanceCriterion([{ id: "AC-1", text: "Only" }], 0);
    expect(items).toEqual([{ id: "AC-1", text: "" }]);
  });

  it("validates with TaskContractSchema and returns Vietnamese field errors", () => {
    const invalid = formStateToContract({
      objective: "",
      acceptanceCriteria: [{ id: "AC-1", text: "" }],
      allowedPathsText: ".env\n../secret",
      forbiddenPathsText: "",
      testCommandsText: "pnpm test; rm -rf /",
      outOfScopeText: "",
      notes: "",
    });

    const result = validateContractWithZod(invalid);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.fieldErrors.objective).toContain("Mục tiêu");
      expect(result.fieldErrors.acceptanceCriteria).toContain("tiêu chí nghiệm thu");
      expect(result.fieldErrors.allowedPaths).toBeDefined();
      expect(result.fieldErrors.testCommands).toContain("ký tự shell");
    }
  });
});
