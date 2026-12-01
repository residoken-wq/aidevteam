import { describe, expect, it } from "vitest";
import { AGY_ENV_ALLOWLIST, buildAgyEnv } from "../../../src/agy";

describe("buildAgyEnv (AC-2)", () => {
  it("strips secrets and non-allowlisted keys including case-mismatched 'path', keeping only 'PATH'", () => {
    const out = buildAgyEnv({
      ANTHROPIC_API_KEY: "sk-ant-fake-value",
      GITHUB_TOKEN: "ghp_fakevalue00000000000000000000000000",
      DATABASE_URL: "postgres://user:pass@127.0.0.1:5432/db",
      AWS_SECRET_ACCESS_KEY: "fake-aws-secret",
      path: "/lowercase/should/be/dropped",
      PATH: "/usr/local/bin:/usr/bin",
    });

    expect(out).toEqual({
      PATH: "/usr/local/bin:/usr/bin",
    });
  });

  it("drops undefined values and values containing NUL bytes", () => {
    const out = buildAgyEnv({
      PATH: "/usr/bin",
      HOME: undefined,
      TEMP: "/tmp\0evil",
      LANG: "C.UTF-8",
    });

    expect(out).toEqual({
      PATH: "/usr/bin",
      LANG: "C.UTF-8",
    });
  });

  it("matches the frozen allowlist snapshot", () => {
    expect(Object.isFrozen(AGY_ENV_ALLOWLIST)).toBe(true);
    expect(AGY_ENV_ALLOWLIST).toMatchInlineSnapshot(`
      [
        "PATH",
        "SYSTEMROOT",
        "SystemRoot",
        "WINDIR",
        "COMSPEC",
        "PATHEXT",
        "TEMP",
        "TMP",
        "HOME",
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
        "LANG",
        "LC_ALL",
        "TZ",
      ]
    `);
  });
});
