import { describe, expect, it } from "vitest";
import { AgyContractError, buildAgyArgv } from "../../../src/agy";

describe("buildAgyArgv (AC-1)", () => {
  const validOpts = {
    prompt: "Implement mock contract tests for P4-11",
    model: "gemini-4-hydrogen",
    settingsPath: ".agent/settings.json",
    timeout: "15m",
  };

  it("returns argv in exact observed flag order without binary or shell wrapper", () => {
    const argv = buildAgyArgv(validOpts);
    expect(argv).toEqual([
      "-p",
      "Implement mock contract tests for P4-11",
      "--model",
      "gemini-4-hydrogen",
      "--settings",
      ".agent/settings.json",
      "--output-format",
      "stream-json",
      "--print-timeout",
      "15m",
    ]);
  });

  it("does not include unverified flags --disable-slash-commands or --conversation", () => {
    const argv = buildAgyArgv(validOpts);
    expect(argv).not.toContain("--disable-slash-commands");
    expect(argv).not.toContain("--conversation");
  });

  it("rejects empty prompt, prompt starting with '-', prompt with NUL, and prompt > 20,000 chars", () => {
    expect(() => buildAgyArgv({ ...validOpts, prompt: "" })).toThrow(AgyContractError);
    expect(() => buildAgyArgv({ ...validOpts, prompt: "-p inject" })).toThrow(AgyContractError);
    expect(() => buildAgyArgv({ ...validOpts, prompt: "hello\0world" })).toThrow(AgyContractError);
    expect(() => buildAgyArgv({ ...validOpts, prompt: "a".repeat(20_001) })).toThrow(AgyContractError);

    try {
      buildAgyArgv({ ...validOpts, prompt: "" });
    } catch (err) {
      expect(err).toBeInstanceOf(AgyContractError);
      expect((err as AgyContractError).code).toBe("invalid_prompt");
    }
  });

  it("accepts prompt of length 20,000", () => {
    expect(() => buildAgyArgv({ ...validOpts, prompt: "a".repeat(20_000) })).not.toThrow();
  });

  it("rejects invalid model names such as 'Gemini; rm'", () => {
    expect(() => buildAgyArgv({ ...validOpts, model: "Gemini; rm" })).toThrow(AgyContractError);
    expect(() => buildAgyArgv({ ...validOpts, model: "" })).toThrow(AgyContractError);
    expect(() => buildAgyArgv({ ...validOpts, model: "-leading-dash" })).toThrow(AgyContractError);

    try {
      buildAgyArgv({ ...validOpts, model: "Gemini; rm" });
    } catch (err) {
      expect(err).toBeInstanceOf(AgyContractError);
      expect((err as AgyContractError).code).toBe("invalid_model");
    }
  });

  it("rejects traversal, absolute, Windows drive, non-.json, and NUL settingsPath", () => {
    for (const badPath of [
      "../x.json",
      "sub/../x.json",
      "/etc/x.json",
      "\\etc\\x.json",
      "C:\\x.json",
      "settings.yaml",
      "",
      "a\0.json",
    ]) {
      expect(() => buildAgyArgv({ ...validOpts, settingsPath: badPath })).toThrow(AgyContractError);
    }

    try {
      buildAgyArgv({ ...validOpts, settingsPath: "../x.json" });
    } catch (err) {
      expect(err).toBeInstanceOf(AgyContractError);
      expect((err as AgyContractError).code).toBe("invalid_settings_path");
    }
  });

  it("rejects invalid timeouts such as '0m', '10', '5d'", () => {
    for (const badTimeout of ["0m", "10", "5d", "00s", "10000s", ""]) {
      expect(() => buildAgyArgv({ ...validOpts, timeout: badTimeout })).toThrow(AgyContractError);
    }

    for (const okTimeout of ["1s", "30s", "15m", "2h", "9999s"]) {
      expect(() => buildAgyArgv({ ...validOpts, timeout: okTimeout })).not.toThrow();
    }

    try {
      buildAgyArgv({ ...validOpts, timeout: "0m" });
    } catch (err) {
      expect(err).toBeInstanceOf(AgyContractError);
      expect((err as AgyContractError).code).toBe("invalid_timeout");
    }
  });
});
