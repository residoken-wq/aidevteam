import { describe, expect, it } from "vitest";
import { matchesAnyPathGlob, pathGlobToRegExp, selectCodingFiles } from "./coding-files";

describe("pathGlobToRegExp", () => {
  it("matches globs by segment", () => {
    expect(pathGlobToRegExp("src/*.ts").test("src/a.ts")).toBe(true);
    expect(pathGlobToRegExp("src/*.ts").test("src/sub/a.ts")).toBe(false);
    expect(pathGlobToRegExp("src/**/*.ts").test("src/a.ts")).toBe(true);
    expect(pathGlobToRegExp("src/**/*.ts").test("src/x/y/a.ts")).toBe(true);
    expect(pathGlobToRegExp("src/**").test("src/x/y/a.md")).toBe(true);
    expect(pathGlobToRegExp("src/?.ts").test("src/a.ts")).toBe(true);
    expect(pathGlobToRegExp("src/?.ts").test("src/ab.ts")).toBe(false);
  });

  it("treats a plain path as the file or the directory below it", () => {
    expect(pathGlobToRegExp("src/app").test("src/app")).toBe(true);
    expect(pathGlobToRegExp("src/app").test("src/app/page.tsx")).toBe(true);
    expect(pathGlobToRegExp("src/app/").test("src/app/page.tsx")).toBe(true);
    expect(pathGlobToRegExp("src/app").test("src/apple.ts")).toBe(false);
  });

  it("escapes regex characters and is case-sensitive", () => {
    expect(pathGlobToRegExp("a.b(c)/x+y.ts").test("a.b(c)/x+y.ts")).toBe(true);
    expect(pathGlobToRegExp("a.ts").test("aXts")).toBe(false);
    expect(pathGlobToRegExp("Src/a.ts").test("src/a.ts")).toBe(false);
  });

  it("matchesAnyPathGlob", () => {
    expect(matchesAnyPathGlob("lib/x.ts", ["src/**", "lib/*.ts"])).toBe(true);
    expect(matchesAnyPathGlob("lib/x.ts", [])).toBe(false);
  });
});

describe("selectCodingFiles", () => {
  const repo = [
    "src/app/page.tsx",
    "src/app/layout.tsx",
    "src/lib/util.ts",
    "src/lib/secret.key",
    "src/secrets/token.ts",
    ".env.local",
    ".github/workflows/ci.yml",
    "deploy/compose.yaml",
    "db/migrations/0001_init.sql",
    "README.md",
  ];

  it("selects only allowed files, sorted, minus forbidden, denylisted and protected paths", () => {
    const r = selectCodingFiles(repo, { allowedPaths: ["src/**", "**/*.yml", "**/*.sql", ".env.local"], forbiddenPaths: ["src/app/layout.tsx"] });
    expect(r).toEqual({ ok: true, paths: ["src/app/page.tsx", "src/lib/util.ts"] });
  });

  it("fails closed when allowedPaths is empty", () => {
    expect(selectCodingFiles(repo, { allowedPaths: [], forbiddenPaths: [] })).toEqual({ ok: false, code: "no_allowed_paths", count: 0 });
  });

  it("fails when nothing matches", () => {
    expect(selectCodingFiles(repo, { allowedPaths: ["docs/**"], forbiddenPaths: [] })).toEqual({
      ok: false,
      code: "no_matching_files",
      count: 0,
    });
  });

  it("fails instead of truncating when too many files match", () => {
    const many = Array.from({ length: 25 }, (_, i) => `src/f${String(i).padStart(2, "0")}.ts`);
    expect(selectCodingFiles(many, { allowedPaths: ["src/**"], forbiddenPaths: [] })).toEqual({
      ok: false,
      code: "too_many_files",
      count: 25,
    });
    expect(selectCodingFiles(many, { allowedPaths: ["src/**"], forbiddenPaths: [] }, 30).ok).toBe(true);
  });
});
