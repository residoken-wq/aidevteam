import { readFileSync } from "node:fs";
import { isSupportSecretRefAllowed } from "@aidevteam/contracts";

/**
 * Resolves support identity HMAC secrets from `secret_ref` (P8-02A decision 4).
 *
 * Security invariants:
 * - Allowlist strictly enforced: only `env:AIDEV_SECRET_SUPPORT_<NAME>` and `file:/run/secrets/support-<name>`.
 * - Fail closed (returns null) for any other reference, missing value, empty value, or read error.
 * - Never caches plaintext secrets beyond the single call/request.
 * - Never logs or echoes secret values or file paths.
 */
export type SupportSecretResolverFn = (secretRef: string) => string | null;

export interface ResolveSupportSecretDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly readFile?: (filePath: string, encoding: "utf8") => string;
}

export function resolveSupportSecret(
  secretRef: string,
  deps?: ResolveSupportSecretDeps,
): string | null {
  if (!isSupportSecretRefAllowed(secretRef)) {
    return null;
  }

  if (secretRef.startsWith("env:")) {
    const varName = secretRef.slice("env:".length);
    const env = deps?.env ?? process.env;
    const raw = env[varName];
    if (typeof raw !== "string" || raw.length === 0) {
      return null;
    }
    return raw;
  }

  if (secretRef.startsWith("file:")) {
    const filePath = secretRef.slice("file:".length);
    const readFile = deps?.readFile ?? ((p: string, enc: "utf8") => readFileSync(p, enc));
    let raw: string;
    try {
      raw = readFile(filePath, "utf8");
    } catch {
      return null;
    }
    const trimmed = raw.replace(/[\r\n]+$/, "");
    return trimmed.length > 0 ? trimmed : null;
  }

  return null;
}
