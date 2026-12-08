import fs from "node:fs";
import path from "node:path";
import {
  parseReleasePolicy,
  type ParseReleasePolicyAnyResult,
  type ParseReleasePolicyResult,
  type SupportedPolicyVersion,
} from "@aidevteam/contracts";
import { parseDocument } from "yaml";

export const DEFAULT_APPROVAL_POLICY_RELATIVE_PATH = "policies/approval-policy.yaml";
export const MAX_POLICY_FILE_BYTES = 64 * 1024;
export const MAX_YAML_ALIAS_COUNT = 16;

export type ReadPolicyFileFn = (filePath: string, encoding: "utf8") => string;

export interface LoadReleasePolicyOptions {
  filePath?: string | null;
  readFile?: ReadPolicyFileFn;
  allowedVersions?: readonly SupportedPolicyVersion[];
}

function isEnoentError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "ENOENT"
  );
}

/**
 * Load and validate the release approval policy YAML file (fail-closed, never throws).
 * Rejects files > 64 KiB, custom YAML tags, excessive aliases, duplicate keys, and invalid schemas.
 */
export function loadReleasePolicy(
  options?: Omit<LoadReleasePolicyOptions, "allowedVersions">,
): ParseReleasePolicyResult;
export function loadReleasePolicy(
  options: LoadReleasePolicyOptions & { allowedVersions: readonly SupportedPolicyVersion[] },
): ParseReleasePolicyAnyResult;
export function loadReleasePolicy(
  options: LoadReleasePolicyOptions = {},
): ParseReleasePolicyResult | ParseReleasePolicyAnyResult {
  const configuredPath =
    typeof options.filePath === "string" && options.filePath.trim() !== ""
      ? options.filePath.trim()
      : null;

  if (configuredPath !== null && /[\r\n\0]/.test(configuredPath)) {
    return {
      ok: false,
      reason: "policy_invalid",
      message: "policy file path contains invalid control characters",
    };
  }

  const resolvedPath =
    configuredPath ?? path.resolve(process.cwd(), DEFAULT_APPROVAL_POLICY_RELATIVE_PATH);

  if (!options.readFile) {
    try {
      const stat = fs.statSync(resolvedPath);
      if (stat.size > MAX_POLICY_FILE_BYTES) {
        return {
          ok: false,
          reason: "policy_invalid",
          message: "policy file exceeds maximum allowed size",
        };
      }
    } catch (err) {
      if (isEnoentError(err)) {
        return {
          ok: false,
          reason: "policy_missing",
          message: "policy file not found",
        };
      }
      return {
        ok: false,
        reason: "policy_invalid",
        message: "policy file could not be inspected",
      };
    }
  }

  const readFile = options.readFile ?? ((p: string, enc: "utf8") => fs.readFileSync(p, enc));
  let rawText: string;
  try {
    rawText = readFile(resolvedPath, "utf8");
  } catch (err) {
    if (isEnoentError(err)) {
      return {
        ok: false,
        reason: "policy_missing",
        message: "policy file not found",
      };
    }
    return {
      ok: false,
      reason: "policy_invalid",
      message: "policy file could not be read",
    };
  }

  if (typeof rawText !== "string") {
    return {
      ok: false,
      reason: "policy_invalid",
      message: "policy content must be a UTF-8 string",
    };
  }

  if (Buffer.byteLength(rawText, "utf8") > MAX_POLICY_FILE_BYTES) {
    return {
      ok: false,
      reason: "policy_invalid",
      message: "policy file exceeds maximum allowed size",
    };
  }

  let parsed: unknown;
  try {
    const doc = parseDocument(rawText, {
      customTags: [],
      uniqueKeys: true,
      strict: true,
    });
    if (doc.errors.length > 0 || doc.warnings.length > 0) {
      return {
        ok: false,
        reason: "policy_invalid",
        message: "policy YAML contains syntax errors or unsupported tags",
      };
    }
    parsed = doc.toJS({ maxAliasCount: MAX_YAML_ALIAS_COUNT });
  } catch {
    return {
      ok: false,
      reason: "policy_invalid",
      message: "policy YAML failed to parse",
    };
  }

  if (options.allowedVersions) {
    return parseReleasePolicy(parsed, { allowedVersions: options.allowedVersions });
  }
  return parseReleasePolicy(parsed);
}
