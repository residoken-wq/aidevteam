import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AGY_REAL_EXECUTION_ALLOWED,
  AgyContractError,
  assertAgyExecutionAllowed,
} from "../../../src/agy";

describe("gate (AC-6)", () => {
  it("keeps AGY_REAL_EXECUTION_ALLOWED === false and throws execution_gated", () => {
    expect(AGY_REAL_EXECUTION_ALLOWED).toBe(false);
    expect(() => assertAgyExecutionAllowed()).toThrow(AgyContractError);

    try {
      assertAgyExecutionAllowed();
    } catch (err) {
      expect(err).toBeInstanceOf(AgyContractError);
      expect((err as AgyContractError).code).toBe("execution_gated");
    }
  });

  it("contains no process spawning primitives anywhere in src/agy/", () => {
    const agySrcDir = path.resolve(__dirname, "../../../src/agy");
    const files = fs.readdirSync(agySrcDir).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThanOrEqual(6);

    const forbidden = ["child_process", "spawn(", "exec("];
    for (const file of files) {
      const content = fs.readFileSync(path.join(agySrcDir, file), "utf8");
      for (const token of forbidden) {
        expect(content, `${file} must not contain ${token}`).not.toContain(token);
      }
    }
  });
});
