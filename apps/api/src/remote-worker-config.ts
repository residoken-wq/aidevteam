import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_SDK_AGENT_EXECUTABLE_PATH,
  MAX_SUN_PATH_BYTES,
  SDK_AGENT_DEFAULT_RELAY_PORT,
  TestSandboxConfigError,
  validateSdkAgentSandboxConfig,
  validateTestSandboxConfig,
  type SdkAgentSandboxConfig,
  type TestSandboxConfig,
} from "@aidevteam/worker-runtime";
import { z } from "zod";
import { parseControlCenterUrl } from "./runs/remote/worker-api-client";

const MIN_RUNNER_TIMEOUT_MS = 300_000;
const MAX_RUNNER_TIMEOUT_MS = 3_600_000;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,256}$/;
const SDK_MODEL_RE = /^[a-z0-9][a-z0-9.-]{0,99}$/;

/**
 * D-6 slice D6-4c: configuration of the worker on the runner VPS. It talks to Control Center only through the
 * Worker API (Q3, D-2026-12-12-14): no DATABASE_URL, no GitHub App key, no ANTHROPIC_API_KEY. The worker token is
 * read from a file (`WORKER_API_TOKEN_FILE`), never from the environment, so child processes cannot inherit it.
 */
const RemoteWorkerEnvSchema = z
  .object({
    CONTROL_CENTER_URL: z.string().min(1, "CONTROL_CENTER_URL is required"),
    WORKER_API_TOKEN_FILE: z.string().min(1, "WORKER_API_TOKEN_FILE is required"),
    WORKER_LABEL: z
      .string()
      .regex(/^[A-Za-z0-9._:-]{1,100}$/, "WORKER_LABEL must match ^[A-Za-z0-9._:-]{1,100}$")
      .default("runner"),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(1),
    RUNNER_TIMEOUT_MS: z.coerce.number().int().min(MIN_RUNNER_TIMEOUT_MS).max(MAX_RUNNER_TIMEOUT_MS).default(900_000),
    CODING_RUNNER_REPO_ROOT: z.string().min(1, "CODING_RUNNER_REPO_ROOT is required"),
    CODING_RUNNER_WORKTREE_ROOT: z.string().min(1, "CODING_RUNNER_WORKTREE_ROOT is required"),
    WORKER_REMOTE_PUBLISH_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    // D6-5: run contract.testCommands in gVisor containers (docker runtime `runsc`) on this VPS.
    CODING_TEST_SANDBOX_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    CODING_TEST_IMAGE: z.string().optional(),
    CODING_TEST_NETWORK: z.string().default("none"),
    CODING_TEST_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(1_800_000).default(600_000),
    CODING_TEST_MEMORY: z.string().default("2g"),
    CODING_TEST_CPUS: z.string().default("2"),
    CODING_TEST_PIDS_LIMIT: z.coerce.number().int().min(16).max(4096).default(256),
    CODING_TEST_USERNS_UID_BASE: z.string().optional(),
    // SDK-2b (ADR-013 §2.1, §2.3): sdk_agent worker execution on the runner VPS; defaults to off (false).
    SDK_AGENT_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    SDK_AGENT_MODEL: z
      .string()
      .optional()
      .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim()))
      .refine((v) => v === null || SDK_MODEL_RE.test(v), "SDK_AGENT_MODEL must match ^[a-z0-9][a-z0-9.-]{0,99}$"),
    SDK_AGENT_MAX_TURNS: z.coerce.number().int().min(1).max(500).default(40),
    SDK_AGENT_MAX_BUDGET_USD: z
      .string()
      .optional()
      .transform((v) => {
        if (v === undefined || v.trim() === "") return null;
        if (!/^\d+(?:\.\d+)?$/.test(v.trim())) return NaN;
        return Number(v.trim());
      })
      .refine(
        (n) => n === null || (Number.isFinite(n) && n > 0 && n <= 1000),
        "SDK_AGENT_MAX_BUDGET_USD must be a positive number up to 1000",
      ),
    SDK_AGENT_IMAGE: z.string().optional(),
    SDK_AGENT_NETWORK: z.string().default("none"),
    SDK_AGENT_RELAY_SOCKET_DIR: z
      .string()
      .optional()
      .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim())),
    SDK_AGENT_RELAY_PORT: z.coerce.number().int().min(1024).max(65535).default(SDK_AGENT_DEFAULT_RELAY_PORT),
    SDK_AGENT_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(600_000),
    SDK_AGENT_MEMORY: z.string().default("2g"),
    SDK_AGENT_CPUS: z.string().default("2"),
    SDK_AGENT_PIDS_LIMIT: z.coerce.number().int().min(16).max(4096).default(256),
    SDK_AGENT_USERNS_UID_BASE: z.string().optional(),
    SDK_AGENT_EXECUTABLE_PATH: z.string().default(DEFAULT_SDK_AGENT_EXECUTABLE_PATH),
    SDK_AGENT_SDK_PATH: z
      .string()
      .optional()
      .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim())),
  })
  .superRefine((data, ctx) => {
    try {
      parseControlCenterUrl(data.CONTROL_CENTER_URL);
    } catch (err) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["CONTROL_CENTER_URL"], message: (err as Error).message });
    }
    for (const key of ["WORKER_API_TOKEN_FILE", "CODING_RUNNER_REPO_ROOT", "CODING_RUNNER_WORKTREE_ROOT"] as const) {
      if (!path.isAbsolute(data[key])) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `${key} must be an absolute path` });
      }
    }
    if (data.CODING_TEST_SANDBOX_ENABLED) {
      try {
        validateTestSandboxConfig(sandboxFromEnv(data));
      } catch (err) {
        if (!(err instanceof TestSandboxConfigError)) throw err;
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["CODING_TEST_SANDBOX_ENABLED"], message: err.message });
      }
      if (data.RUNNER_TIMEOUT_MS < data.CODING_TEST_TIMEOUT_MS + MIN_RUNNER_TIMEOUT_MS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["RUNNER_TIMEOUT_MS"],
          message: "RUNNER_TIMEOUT_MS must be at least CODING_TEST_TIMEOUT_MS + 300000",
        });
      }
    } else if (data.CODING_TEST_USERNS_UID_BASE !== undefined && data.CODING_TEST_USERNS_UID_BASE !== "") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CODING_TEST_USERNS_UID_BASE"],
        message: "CODING_TEST_USERNS_UID_BASE requires CODING_TEST_SANDBOX_ENABLED=true",
      });
    }
    if (data.SDK_AGENT_RELAY_SOCKET_DIR !== null) {
      if (!path.isAbsolute(data.SDK_AGENT_RELAY_SOCKET_DIR) || data.SDK_AGENT_RELAY_SOCKET_DIR.includes("..")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["SDK_AGENT_RELAY_SOCKET_DIR"],
          message: "SDK_AGENT_RELAY_SOCKET_DIR must be a safe absolute path",
        });
      } else if (Buffer.byteLength(data.SDK_AGENT_RELAY_SOCKET_DIR.replace(/\/+$/, ""), "utf8") + 24 > MAX_SUN_PATH_BYTES) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["SDK_AGENT_RELAY_SOCKET_DIR"],
          message: `SDK_AGENT_RELAY_SOCKET_DIR is too long for Linux sun_path (${MAX_SUN_PATH_BYTES} bytes)`,
        });
      }
    }
    if (data.SDK_AGENT_ENABLED) {
      try {
        validateSdkAgentSandboxConfig(sdkSandboxFromEnv(data));
      } catch (err) {
        if (!(err instanceof TestSandboxConfigError)) throw err;
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["SDK_AGENT_ENABLED"], message: err.message });
      }
      if (data.RUNNER_TIMEOUT_MS < data.SDK_AGENT_TIMEOUT_MS + MIN_RUNNER_TIMEOUT_MS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["RUNNER_TIMEOUT_MS"],
          message: "RUNNER_TIMEOUT_MS must be at least SDK_AGENT_TIMEOUT_MS + 300000",
        });
      }
      if (data.SDK_AGENT_SDK_PATH !== null && !path.isAbsolute(data.SDK_AGENT_SDK_PATH)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["SDK_AGENT_SDK_PATH"],
          message: "SDK_AGENT_SDK_PATH must be an absolute path",
        });
      }
    } else if (data.SDK_AGENT_USERNS_UID_BASE !== undefined && data.SDK_AGENT_USERNS_UID_BASE !== "") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SDK_AGENT_USERNS_UID_BASE"],
        message: "SDK_AGENT_USERNS_UID_BASE requires SDK_AGENT_ENABLED=true",
      });
    }
    const repo = path.resolve(data.CODING_RUNNER_REPO_ROOT);
    const wt = path.resolve(data.CODING_RUNNER_WORKTREE_ROOT);
    const nested = (a: string, b: string) => a === b || !path.relative(a, b).startsWith("..");
    if (nested(repo, wt) || nested(wt, repo)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CODING_RUNNER_WORKTREE_ROOT"],
        message: "CODING_RUNNER_REPO_ROOT and CODING_RUNNER_WORKTREE_ROOT must be separate, non-nested directories",
      });
    }
  });

export interface RemoteSdkAgentConfig {
  enabled: boolean;
  model: string | null;
  maxTurns: number;
  maxBudgetUsd: number | null;
  sdkPath: string | null;
  sandbox: SdkAgentSandboxConfig | null;
}

export interface RemoteWorkerConfig {
  controlCenterUrl: string;
  tokenFile: string;
  workerLabel: string;
  concurrency: number;
  runnerTimeoutMs: number;
  repoRoot: string;
  worktreeRoot: string;
  publishEnabled: boolean;
  /** D6-5: null when the sandbox is off (test commands are then not run and the run is never published). */
  testSandbox: TestSandboxConfig | null;
  /** SDK-2b: sdk_agent runner settings; defaults to disabled (`enabled: false`). */
  sdkAgent: RemoteSdkAgentConfig;
}

export function sdkProxyBaseUrl(controlCenterUrl: string): string {
  const base = parseControlCenterUrl(controlCenterUrl);
  return new URL("llm-proxy", base.href.endsWith("/") ? base : `${base.href}/`).href;
}

function parseUsernsUidBase(raw: string | undefined): number | null {
  if (raw === undefined || raw === "") return null;
  if (!/^[0-9]+$/.test(raw)) {
    throw new TestSandboxConfigError("CODING_TEST_USERNS_UID_BASE must be a non-negative decimal integer");
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n + 10001 < 1 || n + 10001 > 4_294_967_294) {
    throw new TestSandboxConfigError("CODING_TEST_USERNS_UID_BASE + 10001 must be in 1..4294967294");
  }
  return n;
}

function sandboxFromEnv(e: {
  CODING_TEST_IMAGE?: string;
  CODING_TEST_NETWORK: string;
  CODING_TEST_TIMEOUT_MS: number;
  CODING_TEST_MEMORY: string;
  CODING_TEST_CPUS: string;
  CODING_TEST_PIDS_LIMIT: number;
  CODING_TEST_USERNS_UID_BASE?: string;
}): TestSandboxConfig {
  return {
    image: e.CODING_TEST_IMAGE ?? "",
    network: e.CODING_TEST_NETWORK,
    timeoutMs: e.CODING_TEST_TIMEOUT_MS,
    memory: e.CODING_TEST_MEMORY,
    cpus: e.CODING_TEST_CPUS,
    pidsLimit: e.CODING_TEST_PIDS_LIMIT,
    usernsUidBase: parseUsernsUidBase(e.CODING_TEST_USERNS_UID_BASE),
  };
}

function sdkSandboxFromEnv(e: {
  SDK_AGENT_IMAGE?: string;
  SDK_AGENT_NETWORK: string;
  SDK_AGENT_RELAY_SOCKET_DIR: string | null;
  SDK_AGENT_RELAY_PORT: number;
  SDK_AGENT_TIMEOUT_MS: number;
  SDK_AGENT_MEMORY: string;
  SDK_AGENT_CPUS: string;
  SDK_AGENT_PIDS_LIMIT: number;
  SDK_AGENT_USERNS_UID_BASE?: string;
  SDK_AGENT_EXECUTABLE_PATH: string;
}): SdkAgentSandboxConfig {
  return {
    image: e.SDK_AGENT_IMAGE ?? "",
    network: e.SDK_AGENT_NETWORK,
    relay: e.SDK_AGENT_RELAY_SOCKET_DIR
      ? { socketDir: e.SDK_AGENT_RELAY_SOCKET_DIR, port: e.SDK_AGENT_RELAY_PORT }
      : null,
    timeoutMs: e.SDK_AGENT_TIMEOUT_MS,
    memory: e.SDK_AGENT_MEMORY,
    cpus: e.SDK_AGENT_CPUS,
    pidsLimit: e.SDK_AGENT_PIDS_LIMIT,
    usernsUidBase: parseUsernsUidBase(e.SDK_AGENT_USERNS_UID_BASE),
    claudeExecutablePath: e.SDK_AGENT_EXECUTABLE_PATH,
  };
}

export function loadRemoteWorkerConfig(env: NodeJS.ProcessEnv): RemoteWorkerConfig {
  const parsed = RemoteWorkerEnvSchema.safeParse(env);
  if (!parsed.success) {
    // Messages name variables only; values (URLs, paths) are not echoed.
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`invalid remote worker config: ${issues}`);
  }
  const e = parsed.data;
  return {
    controlCenterUrl: e.CONTROL_CENTER_URL,
    tokenFile: e.WORKER_API_TOKEN_FILE,
    workerLabel: e.WORKER_LABEL,
    concurrency: e.WORKER_CONCURRENCY,
    runnerTimeoutMs: e.RUNNER_TIMEOUT_MS,
    repoRoot: e.CODING_RUNNER_REPO_ROOT,
    worktreeRoot: e.CODING_RUNNER_WORKTREE_ROOT,
    publishEnabled: e.WORKER_REMOTE_PUBLISH_ENABLED,
    testSandbox: e.CODING_TEST_SANDBOX_ENABLED ? sandboxFromEnv(e) : null,
    sdkAgent: {
      enabled: e.SDK_AGENT_ENABLED,
      model: e.SDK_AGENT_ENABLED ? e.SDK_AGENT_MODEL : null,
      maxTurns: e.SDK_AGENT_MAX_TURNS,
      maxBudgetUsd: e.SDK_AGENT_ENABLED ? e.SDK_AGENT_MAX_BUDGET_USD : null,
      sdkPath: e.SDK_AGENT_ENABLED ? e.SDK_AGENT_SDK_PATH : null,
      sandbox: e.SDK_AGENT_ENABLED ? sdkSandboxFromEnv(e) : null,
    },
  };
}

/** Reads the worker token; errors never include the file path or its contents. */
export function readWorkerToken(
  file: string,
  readFileFn: (p: string, enc: "utf8") => string = (p, enc) => fs.readFileSync(p, enc),
): string {
  let raw: string;
  try {
    raw = readFileFn(file, "utf8");
  } catch {
    throw new Error("WORKER_API_TOKEN_FILE could not be read");
  }
  const token = raw.trim();
  if (!TOKEN_RE.test(token)) throw new Error("WORKER_API_TOKEN_FILE does not contain a valid worker token");
  return token;
}
