/**
 * Fixed case-sensitive environment allowlist for AGY worker execution.
 * Prevents leaking host secrets/tokens (CLAUDE.md §6.2-1, §9).
 */
export const AGY_ENV_ALLOWLIST = Object.freeze([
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
] as const);

export type AgyAllowedEnvKey = (typeof AGY_ENV_ALLOWLIST)[number];

/**
 * Builds an isolated environment containing only exact-case allowlisted keys
 * whose values are defined strings without NUL bytes.
 */
export function buildAgyEnv(
  source: Record<string, string | undefined>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of AGY_ENV_ALLOWLIST) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    const value = source[key];
    if (typeof value !== "string" || value.includes("\0")) continue;
    out[key] = value;
  }
  return out;
}
