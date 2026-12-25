/**
 * SDK-2b (ADR-013 §2.3): strict environment allowlist and validation for the sdk_agent subprocess.
 * Never passes worker tokens, PostgreSQL variables, or GitHub tokens; refuses to start unless
 * CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 is present.
 */
export const SDK_AGENT_ENV_ALLOWLIST = Object.freeze([
  "PATH",
  "HOME",
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
  "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_API_KEY",
] as const);

export type SdkAgentAllowedEnvKey = (typeof SDK_AGENT_ENV_ALLOWLIST)[number];

const ALLOWLIST_SET = new Set<string>(SDK_AGENT_ENV_ALLOWLIST);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export class SdkAgentEnvError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "SdkAgentEnvError";
  }
}

export interface BuildAgentEnvInput {
  /** Host environment source; only `PATH` (when `path` is omitted) may be read from it. */
  sourceEnv?: Record<string, string | undefined>;
  path?: string;
  homeDir: string;
  configDir: string;
  anthropicBaseUrl: string;
  runToken: string;
  /** Must be `"1"`; anything else causes startup refusal (ADR-013 §2.3). */
  disableNonessentialTraffic?: string | undefined;
  disableAutoMemory?: string | undefined;
}

function assertSafeProxyUrl(raw: string): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SdkAgentEnvError("invalid_proxy_url", "ANTHROPIC_BASE_URL must be a valid URL");
  }
  const loopbackHttp = url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !loopbackHttp) {
    throw new SdkAgentEnvError("invalid_proxy_url", "ANTHROPIC_BASE_URL must use https (http only for loopback)");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new SdkAgentEnvError("invalid_proxy_url", "ANTHROPIC_BASE_URL must not carry credentials, query, or fragment");
  }
}

/**
 * Validates an environment map right before starting `query()`. Fails closed on missing
 * `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` or any non-allowlisted key.
 */
export function assertAgentEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (!ALLOWLIST_SET.has(key)) {
      throw new SdkAgentEnvError("forbidden_env_key", `Environment key "${key}" is not in the sdk_agent allowlist`);
    }
    if (value !== undefined) {
      if (typeof value !== "string" || value.includes("\0")) {
        throw new SdkAgentEnvError("invalid_env_value", `Environment key "${key}" has an invalid value`);
      }
      out[key] = value;
    }
  }

  if (out.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC !== "1") {
    throw new SdkAgentEnvError(
      "missing_disable_nonessential_traffic",
      "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 is required before starting sdk_agent",
    );
  }
  if (out.CLAUDE_CODE_DISABLE_AUTO_MEMORY !== "1") {
    throw new SdkAgentEnvError(
      "missing_disable_auto_memory",
      "CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 is required before starting sdk_agent",
    );
  }
  if (!out.HOME) {
    throw new SdkAgentEnvError("missing_home", "HOME is required for sdk_agent");
  }
  if (!out.CLAUDE_CONFIG_DIR) {
    throw new SdkAgentEnvError("missing_claude_config_dir", "CLAUDE_CONFIG_DIR is required for sdk_agent");
  }
  if (!out.ANTHROPIC_BASE_URL) {
    throw new SdkAgentEnvError("missing_anthropic_base_url", "ANTHROPIC_BASE_URL is required for sdk_agent");
  }
  assertSafeProxyUrl(out.ANTHROPIC_BASE_URL);
  if (!out.ANTHROPIC_API_KEY) {
    throw new SdkAgentEnvError("missing_run_token", "ANTHROPIC_API_KEY (run token) is required for sdk_agent");
  }
  return out;
}

/**
 * Builds the exact §2.3 allowlisted environment for the `sdk_agent` process.
 * Any secrets in `sourceEnv` (PG*, DATABASE_URL, GITHUB_*, WORKER_*) are ignored.
 */
export function buildAgentEnv(input: BuildAgentEnvInput): Record<string, string> {
  const pathValue =
    input.path ??
    (input.sourceEnv && Object.prototype.hasOwnProperty.call(input.sourceEnv, "PATH")
      ? input.sourceEnv.PATH
      : undefined) ??
    "";

  const candidate: Record<string, string | undefined> = {
    PATH: pathValue,
    HOME: input.homeDir,
    CLAUDE_CONFIG_DIR: input.configDir,
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: input.disableAutoMemory ?? "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:
      "disableNonessentialTraffic" in input ? input.disableNonessentialTraffic : "1",
    ANTHROPIC_BASE_URL: input.anthropicBaseUrl,
    ANTHROPIC_API_KEY: input.runToken,
  };

  return assertAgentEnv(candidate);
}
