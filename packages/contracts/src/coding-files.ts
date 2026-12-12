import { isProtectedDiffPath, isValidCodingPath } from "./coding";
import { isDenylistedPath, type TaskContract } from "./task-contract";

/** Upper bounds that match `CodingPatchInputSchema` (D-6, D6-1). */
export const CODING_MAX_FILES = 20;
export const CODING_MAX_FILE_CHARS = 200_000;
export const CODING_MAX_TOTAL_CHARS = 400_000;

const GLOB_CHARS = /[*?]/;

/**
 * Converts a contract path glob into an anchored RegExp.
 * - `**` matches any number of path segments (also zero), `*` matches within one segment, `?` one character.
 * - A plain path without glob characters matches that file or, if it names a directory, everything below it.
 * Matching is case-sensitive, like git on Linux.
 */
export function pathGlobToRegExp(glob: string): RegExp {
  const g = glob.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!GLOB_CHARS.test(g)) {
    const base = g.replace(/\/+$/, "");
    return new RegExp(`^${escapeRegExp(base)}(?:/.*)?$`);
  }
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === "*") {
      if (g[i + 1] === "*") {
        if (g[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else {
      re += escapeRegExp(c);
    }
  }
  return new RegExp(`^${re}$`);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

export function matchesAnyPathGlob(path: string, globs: readonly string[]): boolean {
  return globs.some((g) => pathGlobToRegExp(g).test(path));
}

export type CodingFileSelection =
  | { ok: true; paths: string[] }
  | { ok: false; code: "no_allowed_paths" | "no_matching_files" | "too_many_files"; count: number };

/**
 * Picks the repository files an agent may read and change for a task (fail closed):
 * only files matched by `allowedPaths`, never `forbiddenPaths`, the contract denylist or paths a patch may not touch.
 * An empty `allowedPaths` selects nothing: the agent never gets the whole repository by default.
 */
export function selectCodingFiles(
  repoFiles: readonly string[],
  contract: Pick<TaskContract, "allowedPaths" | "forbiddenPaths">,
  maxFiles: number = CODING_MAX_FILES,
): CodingFileSelection {
  if (contract.allowedPaths.length === 0) {
    return { ok: false, code: "no_allowed_paths", count: 0 };
  }
  const allowed = contract.allowedPaths.map(pathGlobToRegExp);
  const forbidden = contract.forbiddenPaths.map(pathGlobToRegExp);
  const paths = [...new Set(repoFiles)]
    .filter(
      (p) =>
        isValidCodingPath(p) &&
        !isDenylistedPath(p) &&
        !isProtectedDiffPath(p) &&
        allowed.some((re) => re.test(p)) &&
        !forbidden.some((re) => re.test(p)),
    )
    .sort();
  if (paths.length === 0) {
    return { ok: false, code: "no_matching_files", count: 0 };
  }
  if (paths.length > maxFiles) {
    return { ok: false, code: "too_many_files", count: paths.length };
  }
  return { ok: true, paths };
}
