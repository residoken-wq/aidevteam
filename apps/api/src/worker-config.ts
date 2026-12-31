import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  DEFAULT_SUPPORT_RETENTION_DAYS,
  DEFAULT_WORKER_INSTANCE_RETENTION_DAYS,
  MAX_SUPPORT_RETENTION_DAYS,
  MIN_SUPPORT_RETENTION_DAYS,
} from "@aidevteam/db";
import {
  boundedIntEnvSchema,
  buildNotificationEmailConfig,
  buildProviderSecretKekConfig,
  buildWorkerApiConfig,
  DefaultBudgetOrgSchema,
  GithubAppInstallationOrgSchema,
  DEFAULT_WORKER_LEASE_MS,
  FixLoopMaxAttemptsSchema,
  MAX_TIMING_MS,
  type NotificationEmailConfig,
  notificationEmailEnvShape,
  parseApproverGithubIds,
  type ProviderSecretKekConfig,
  providerSecretKekEnvShape,
  validateNotificationEmailEnv,
  validateProviderSecretKekEnv,
  validateReleaseApprovalVerifyEnv,
  validateWorkerApiEnv,
  type WorkerApiConfig,
  workerApiEnvShape,
} from "./config";
import { parseGithubAppPrivateKey } from "./github/client/app-jwt";
import {
  buildCodingModelConfig,
  buildGeminiCodingConfig,
  buildGeminiModelConfig,
  codingModelEnvShape,
  type CodingModelConfig,
  geminiCodingEnvShape,
  type GeminiCodingConfig,
  geminiModelEnvShape,
  type GeminiModelConfig,
  validateCodingModelEnv,
  validateGeminiCodingEnv,
} from "./model-config";

const DEFAULT_RECONCILE_INTERVAL_SECONDS = 900;
/** D-3: how often the worker runs the support retention purge (default hourly). */
export const DEFAULT_SUPPORT_RETENTION_INTERVAL_SECONDS = 3600;
/** OPS-21 (D-2026-12-29-04): how often the worker runs the stale worker_instances retention purge (hourly). */
export const DEFAULT_WORKER_INSTANCE_RETENTION_INTERVAL_SECONDS = 3600;
/** P1-08D (Q4 = A, D-2026-12-31-12): how often the worker seals audit rows. */
export const DEFAULT_AUDIT_SEAL_INTERVAL_SECONDS = 300;
const MIN_RECONCILE_INTERVAL_SECONDS = 60;
const MAX_RECONCILE_INTERVAL_SECONDS = 86_400;

const optionalTrimmedString = z
  .string()
  .optional()
  .transform((v) => {
    if (v === undefined) return null;
    const t = v.trim();
    return t === "" ? null : t;
  });

const WorkerEnvSchema = z
  .object({
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
    WORKER_LABEL: z
      .string()
      .regex(/^[A-Za-z0-9._:-]{1,100}$/, "WORKER_LABEL must match ^[A-Za-z0-9._:-]{1,100}$")
      .optional(),
    WORKER_CONCURRENCY: z
      .string()
      .regex(/^\d+$/, "WORKER_CONCURRENCY must be an integer between 1 and 16")
      .optional()
      .transform((v) => (v === undefined ? 1 : Number(v)))
      .refine((n) => n >= 1 && n <= 16, "WORKER_CONCURRENCY must be between 1 and 16"),
    WORKER_LEASE_MS: z
      .string()
      .regex(/^\d+$/, "WORKER_LEASE_MS must be a positive integer")
      .optional()
      .transform((v) => (v === undefined ? DEFAULT_WORKER_LEASE_MS : Number(v)))
      .refine((n) => n >= 100 && n <= MAX_TIMING_MS, "WORKER_LEASE_MS must be between 100 ms and 1 hour"),
    WORKER_HEARTBEAT_MS: z
      .string()
      .regex(/^\d+$/, "WORKER_HEARTBEAT_MS must be a positive integer")
      .optional()
      .transform((v) => (v === undefined ? 10_000 : Number(v)))
      .refine((n) => n >= 50 && n <= MAX_TIMING_MS, "WORKER_HEARTBEAT_MS must be between 50 ms and 1 hour"),
    RUNNER_TIMEOUT_MS: z
      .string()
      .regex(/^\d+$/, "RUNNER_TIMEOUT_MS must be a positive integer")
      .optional()
      .transform((v) => (v === undefined ? 30_000 : Number(v)))
      .refine((n) => n >= 100 && n <= MAX_TIMING_MS, "RUNNER_TIMEOUT_MS must be between 100 ms and 1 hour"),
    // D-3 (D-2026-12-12-04): support data retention purge, off unless explicitly enabled.
    SUPPORT_RETENTION_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    SUPPORT_RETENTION_DAYS: boundedIntEnvSchema(
      "SUPPORT_RETENTION_DAYS",
      DEFAULT_SUPPORT_RETENTION_DAYS,
      MIN_SUPPORT_RETENTION_DAYS,
      MAX_SUPPORT_RETENTION_DAYS,
    ),
    SUPPORT_RETENTION_INTERVAL_SECONDS: boundedIntEnvSchema(
      "SUPPORT_RETENTION_INTERVAL_SECONDS",
      DEFAULT_SUPPORT_RETENTION_INTERVAL_SECONDS,
      300,
      86_400,
    ),
    // D-2026-12-29-04 (OPS-21, KI-031): stale worker_instances retention purge, off unless explicitly "true".
    WORKER_INSTANCE_RETENTION_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    // P1-08D: hash-chained seals over audit tables, off unless explicitly "true".
    AUDIT_SEAL_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    GITHUB_SYNC_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    GITHUB_RECONCILE_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    GITHUB_RECONCILE_INTERVAL_SECONDS: optionalTrimmedString,
    GITHUB_APP_ID: optionalTrimmedString,
    GITHUB_APP_INSTALLATION_ID: optionalTrimmedString,
    GITHUB_APP_PRIVATE_KEY_FILE: optionalTrimmedString,
    // Explicitly reject any attempt to supply PEM content directly via environment variables.
    GITHUB_APP_PRIVATE_KEY: optionalTrimmedString,
    GITHUB_APP_PRIVATE_KEY_PEM: optionalTrimmedString,
    CLAUDE_MANAGER_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    ANTHROPIC_API_KEY: z.string().optional(),
    CLAUDE_MANAGER_MONTHLY_BUDGET_USD: z
      .string()
      .optional()
      .transform((v) => (v === undefined || v === "" ? undefined : Number(v))),
    DEFAULT_BUDGET_ORG: DefaultBudgetOrgSchema,
    GITHUB_APP_INSTALLATION_ORG: GithubAppInstallationOrgSchema,
    CLAUDE_PR_REVIEW_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    // D-6 slice D6-1 (D-2026-12-12-07): real coding runs instead of the mock runner, off unless explicitly enabled.
    CODING_RUNNER_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    CODING_RUNNER_REPO_ROOT: optionalTrimmedString,
    CODING_RUNNER_WORKTREE_ROOT: optionalTrimmedString,
    CODING_RUNNER_BASE_REF: optionalTrimmedString,
    // D6-2: fetch the project's linked GitHub repository before each coding run (GitHub App, Contents: read).
    CODING_RUNNER_REPO_SYNC_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    // D6-3 (Q1, D-2026-12-12-13): push the run's ai/* branch and open a draft PR (GitHub App Contents: write).
    CODING_RUNNER_PUBLISH_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    RELEASE_APPROVAL_VERIFY_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    RELEASE_APPROVER_GITHUB_IDS: optionalTrimmedString,
    FIX_LOOP_MAX_ATTEMPTS: FixLoopMaxAttemptsSchema,
    ...notificationEmailEnvShape,
    ...workerApiEnvShape,
    ...codingModelEnvShape,
    ...geminiModelEnvShape,
    ...geminiCodingEnvShape,
    ...providerSecretKekEnvShape,
  })
  .refine((e) => e.WORKER_HEARTBEAT_MS * 2 <= e.WORKER_LEASE_MS, {
    // At least two heartbeats per lease, so one slow heartbeat does not let a live run's lease expire.
    path: ["WORKER_HEARTBEAT_MS"],
    message: "WORKER_HEARTBEAT_MS must be at most half of WORKER_LEASE_MS",
  })
  .superRefine((e, ctx) => {
    if (e.GITHUB_APP_PRIVATE_KEY !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GITHUB_APP_PRIVATE_KEY"],
        message: "GITHUB_APP_PRIVATE_KEY is not allowed; use GITHUB_APP_PRIVATE_KEY_FILE",
      });
    }
    if (e.GITHUB_APP_PRIVATE_KEY_PEM !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GITHUB_APP_PRIVATE_KEY_PEM"],
        message: "GITHUB_APP_PRIVATE_KEY_PEM is not allowed; use GITHUB_APP_PRIVATE_KEY_FILE",
      });
    }

    if (e.GITHUB_RECONCILE_INTERVAL_SECONDS !== null) {
      if (!/^\d+$/.test(e.GITHUB_RECONCILE_INTERVAL_SECONDS)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["GITHUB_RECONCILE_INTERVAL_SECONDS"],
          message: "GITHUB_RECONCILE_INTERVAL_SECONDS must be an integer between 60 and 86400",
        });
      } else {
        const secs = Number(e.GITHUB_RECONCILE_INTERVAL_SECONDS);
        if (secs < MIN_RECONCILE_INTERVAL_SECONDS || secs > MAX_RECONCILE_INTERVAL_SECONDS) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["GITHUB_RECONCILE_INTERVAL_SECONDS"],
            message: "GITHUB_RECONCILE_INTERVAL_SECONDS must be between 60 and 86400",
          });
        }
      }
    }

    for (const [key, raw] of [
      ["GITHUB_APP_ID", e.GITHUB_APP_ID],
      ["GITHUB_APP_INSTALLATION_ID", e.GITHUB_APP_INSTALLATION_ID],
    ] as const) {
      if (raw !== null && (!/^[1-9]\d{0,15}$/.test(raw) || !Number.isSafeInteger(Number(raw)))) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} must be a positive integer`,
        });
      }
    }

    if (
      e.GITHUB_APP_PRIVATE_KEY_FILE !== null &&
      (e.GITHUB_APP_PRIVATE_KEY_FILE.includes("-----BEGIN") ||
        e.GITHUB_APP_PRIVATE_KEY_FILE.includes("\n") ||
        e.GITHUB_APP_PRIVATE_KEY_FILE.includes("\r"))
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GITHUB_APP_PRIVATE_KEY_FILE"],
        message: "GITHUB_APP_PRIVATE_KEY_FILE must be a file path, not inline PEM content",
      });
    }

    if (
      e.GITHUB_RECONCILE_ENABLED ||
      e.CLAUDE_PR_REVIEW_ENABLED ||
      e.RELEASE_APPROVAL_VERIFY_ENABLED ||
      e.CODING_RUNNER_REPO_SYNC_ENABLED
    ) {
      const flagName = e.GITHUB_RECONCILE_ENABLED
        ? "GITHUB_RECONCILE_ENABLED"
        : e.CLAUDE_PR_REVIEW_ENABLED
          ? "CLAUDE_PR_REVIEW_ENABLED"
          : e.RELEASE_APPROVAL_VERIFY_ENABLED
            ? "RELEASE_APPROVAL_VERIFY_ENABLED"
            : "CODING_RUNNER_REPO_SYNC_ENABLED";
      if (e.GITHUB_APP_ID === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["GITHUB_APP_ID"],
          message: `GITHUB_APP_ID is required when ${flagName} is true`,
        });
      }
      if (e.GITHUB_APP_INSTALLATION_ID === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["GITHUB_APP_INSTALLATION_ID"],
          message: `GITHUB_APP_INSTALLATION_ID is required when ${flagName} is true`,
        });
      }
      if (e.GITHUB_APP_PRIVATE_KEY_FILE === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["GITHUB_APP_PRIVATE_KEY_FILE"],
          message: `GITHUB_APP_PRIVATE_KEY_FILE is required when ${flagName} is true`,
        });
      }
    }
    if (e.CLAUDE_MANAGER_ENABLED) {
      if (!e.ANTHROPIC_API_KEY || e.ANTHROPIC_API_KEY.trim() === "") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["ANTHROPIC_API_KEY"],
          message: "ANTHROPIC_API_KEY is required when CLAUDE_MANAGER_ENABLED is true",
        });
      }
      if (
        e.CLAUDE_MANAGER_MONTHLY_BUDGET_USD === undefined ||
        isNaN(e.CLAUDE_MANAGER_MONTHLY_BUDGET_USD) ||
        e.CLAUDE_MANAGER_MONTHLY_BUDGET_USD <= 0 ||
        e.CLAUDE_MANAGER_MONTHLY_BUDGET_USD > 10000
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["CLAUDE_MANAGER_MONTHLY_BUDGET_USD"],
          message: "CLAUDE_MANAGER_MONTHLY_BUDGET_USD must be a positive number up to 10000 when CLAUDE_MANAGER_ENABLED is true",
        });
      }
    }
    if (e.CODING_RUNNER_ENABLED) {
      validateCodingRunnerEnv(e, ctx);
    }
    if (e.CODING_RUNNER_PUBLISH_ENABLED && !e.CODING_RUNNER_REPO_SYNC_ENABLED) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CODING_RUNNER_REPO_SYNC_ENABLED"],
        message: "CODING_RUNNER_REPO_SYNC_ENABLED=true is required when CODING_RUNNER_PUBLISH_ENABLED is true",
      });
    }
    if (e.CODING_RUNNER_REPO_SYNC_ENABLED && !e.CODING_RUNNER_ENABLED) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CODING_RUNNER_ENABLED"],
        message: "CODING_RUNNER_ENABLED=true is required when CODING_RUNNER_REPO_SYNC_ENABLED is true",
      });
    }
    if (e.CLAUDE_PR_REVIEW_ENABLED && !e.CLAUDE_MANAGER_ENABLED) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CLAUDE_MANAGER_ENABLED"],
        message: "CLAUDE_MANAGER_ENABLED=true is required when CLAUDE_PR_REVIEW_ENABLED is true",
      });
    }
    validateReleaseApprovalVerifyEnv(e, ctx);
    validateNotificationEmailEnv(e, ctx);
    validateWorkerApiEnv(e, ctx);
    validateCodingModelEnv(e, ctx);
    validateGeminiCodingEnv(e, ctx);
    validateProviderSecretKekEnv(e, ctx);
  });

export interface GithubReconcileConfig {
  enabled: boolean;
  intervalSeconds: number;
  appId: number | null;
  installationId: number | null;
  privateKeyFile: string | null;
}

export interface WorkerConfig {
  databaseUrl: string;
  workerLabel: string;
  concurrency: number;
  leaseMs: number;
  heartbeatMs: number;
  runnerTimeoutMs: number;
  githubSyncEnabled?: boolean;
  supportRetention?: { enabled: boolean; retentionDays: number; intervalSeconds: number };
  workerInstanceRetention?: { enabled: boolean; retentionDays: number; intervalSeconds: number };
  auditSeal?: { enabled: boolean; intervalSeconds: number };
  githubReconcile?: GithubReconcileConfig;
  claudeManager?: {
    enabled: boolean;
    apiKey: string | null;
    monthlyBudgetUsd: number | null;
  };
  defaultBudgetOrg?: string | null;
  githubAppInstallationOrg?: string | null;
  claudePrReview?: {
    enabled: boolean;
    appId: number | null;
    installationId: number | null;
    privateKeyFile: string | null;
  };
  releaseApprovalVerify?: {
    enabled: boolean;
    appId: number | null;
    installationId: number | null;
    privateKeyFile: string | null;
    approverGithubIds: number[];
  };
  notificationEmail?: NotificationEmailConfig;
  fixLoopMaxAttempts?: number;
  codingRunner?: CodingRunnerConfig;
  workerApi?: WorkerApiConfig;
  /** AGT-1: allowed coding/manager models; absent = built-in defaults (model-config.ts). */
  codingModels?: CodingModelConfig;
  /** GEM-1: allowed Gemini models (empty by default). */
  geminiModels?: GeminiModelConfig;
  /** GEM-2: GEMINI_CODING_ENABLED, instance cap and config-driven Gemini prices (all off/empty by default). */
  geminiCoding?: GeminiCodingConfig;
  providerSecretKek?: ProviderSecretKekConfig;
}

export interface CodingRunnerConfig {
  enabled: boolean;
  repoRoot: string | null;
  worktreeRoot: string | null;
  baseRef: string;
  /** D6-2: mirror the linked GitHub repository before each run; the run then starts from its default branch. */
  repoSync: {
    enabled: boolean;
    appId: number | null;
    installationId: number | null;
    privateKeyFile: string | null;
  };
  /** D6-3: push the run branch and open a draft PR; requires repoSync. */
  publishEnabled: boolean;
}

/** Coding runs call Claude at high effort; anything shorter than this would time out most runs. */
export const MIN_CODING_RUNNER_TIMEOUT_MS = 300_000;
const DEFAULT_CODING_RUNNER_BASE_REF = "main";
const CODING_BASE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

function validateCodingRunnerEnv(
  e: {
    CODING_RUNNER_REPO_ROOT: string | null;
    CODING_RUNNER_WORKTREE_ROOT: string | null;
    CODING_RUNNER_BASE_REF: string | null;
    CLAUDE_MANAGER_ENABLED: boolean;
    RUNNER_TIMEOUT_MS: number;
  },
  ctx: z.RefinementCtx,
): void {
  const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
  if (!e.CLAUDE_MANAGER_ENABLED) {
    issue("CLAUDE_MANAGER_ENABLED", "CLAUDE_MANAGER_ENABLED=true is required when CODING_RUNNER_ENABLED is true");
  }
  const repoRoot = e.CODING_RUNNER_REPO_ROOT;
  const worktreeRoot = e.CODING_RUNNER_WORKTREE_ROOT;
  if (repoRoot === null || !path.isAbsolute(repoRoot)) {
    issue("CODING_RUNNER_REPO_ROOT", "CODING_RUNNER_REPO_ROOT must be an absolute path when CODING_RUNNER_ENABLED is true");
  }
  if (worktreeRoot === null || !path.isAbsolute(worktreeRoot)) {
    issue("CODING_RUNNER_WORKTREE_ROOT", "CODING_RUNNER_WORKTREE_ROOT must be an absolute path when CODING_RUNNER_ENABLED is true");
  }
  if (repoRoot !== null && worktreeRoot !== null && path.isAbsolute(repoRoot) && path.isAbsolute(worktreeRoot)) {
    const rel = path.relative(path.resolve(repoRoot), path.resolve(worktreeRoot));
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
      issue("CODING_RUNNER_WORKTREE_ROOT", "CODING_RUNNER_WORKTREE_ROOT must be outside CODING_RUNNER_REPO_ROOT");
    }
  }
  const baseRef = e.CODING_RUNNER_BASE_REF;
  if (baseRef !== null && (!CODING_BASE_REF_RE.test(baseRef) || baseRef.includes(".."))) {
    issue("CODING_RUNNER_BASE_REF", "CODING_RUNNER_BASE_REF must be a plain branch or ref name");
  }
  if (e.RUNNER_TIMEOUT_MS < MIN_CODING_RUNNER_TIMEOUT_MS) {
    issue("RUNNER_TIMEOUT_MS", `RUNNER_TIMEOUT_MS must be at least ${MIN_CODING_RUNNER_TIMEOUT_MS} when CODING_RUNNER_ENABLED is true`);
  }
}

export function defaultWorkerLabel(): string {
  const host = os.hostname().replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 50) || "worker";
  const pid = process.pid;
  return `${host}-${pid}`.slice(0, 100);
}

/**
 * Load worker configuration from the environment and fail closed on anything missing or malformed.
 * Error messages name the variable but never echo secret values.
 * Does NOT require OAuth, session, or publicBaseUrl variables.
 */
export function loadWorkerConfig(env: NodeJS.ProcessEnv): WorkerConfig {
  const parsed = WorkerEnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`invalid worker configuration: ${problems}`);
  }
  const e = parsed.data;
  return {
    databaseUrl: e.DATABASE_URL,
    workerLabel: e.WORKER_LABEL ?? defaultWorkerLabel(),
    concurrency: e.WORKER_CONCURRENCY,
    leaseMs: e.WORKER_LEASE_MS,
    heartbeatMs: e.WORKER_HEARTBEAT_MS,
    runnerTimeoutMs: e.RUNNER_TIMEOUT_MS,
    githubSyncEnabled: e.GITHUB_SYNC_ENABLED,
    supportRetention: {
      enabled: e.SUPPORT_RETENTION_ENABLED,
      retentionDays: e.SUPPORT_RETENTION_DAYS,
      intervalSeconds: e.SUPPORT_RETENTION_INTERVAL_SECONDS,
    },
    workerInstanceRetention: {
      enabled: e.WORKER_INSTANCE_RETENTION_ENABLED,
      retentionDays: DEFAULT_WORKER_INSTANCE_RETENTION_DAYS,
      intervalSeconds: DEFAULT_WORKER_INSTANCE_RETENTION_INTERVAL_SECONDS,
    },
    auditSeal: {
      enabled: e.AUDIT_SEAL_ENABLED,
      intervalSeconds: DEFAULT_AUDIT_SEAL_INTERVAL_SECONDS,
    },
    githubReconcile: {
      enabled: e.GITHUB_RECONCILE_ENABLED,
      intervalSeconds:
        e.GITHUB_RECONCILE_INTERVAL_SECONDS !== null
          ? Number(e.GITHUB_RECONCILE_INTERVAL_SECONDS)
          : DEFAULT_RECONCILE_INTERVAL_SECONDS,
      appId: e.GITHUB_APP_ID !== null ? Number(e.GITHUB_APP_ID) : null,
      installationId: e.GITHUB_APP_INSTALLATION_ID !== null ? Number(e.GITHUB_APP_INSTALLATION_ID) : null,
      privateKeyFile: e.GITHUB_APP_PRIVATE_KEY_FILE,
    },
    claudeManager: {
      enabled: e.CLAUDE_MANAGER_ENABLED ?? false,
      apiKey: e.CLAUDE_MANAGER_ENABLED ? (e.ANTHROPIC_API_KEY ?? null) : null,
      monthlyBudgetUsd: e.CLAUDE_MANAGER_ENABLED ? (e.CLAUDE_MANAGER_MONTHLY_BUDGET_USD ?? null) : null,
    },
    defaultBudgetOrg: e.DEFAULT_BUDGET_ORG,
    githubAppInstallationOrg: e.GITHUB_APP_INSTALLATION_ORG,
    codingRunner: {
      enabled: e.CODING_RUNNER_ENABLED,
      repoRoot: e.CODING_RUNNER_REPO_ROOT,
      worktreeRoot: e.CODING_RUNNER_WORKTREE_ROOT,
      baseRef: e.CODING_RUNNER_BASE_REF ?? DEFAULT_CODING_RUNNER_BASE_REF,
      repoSync: {
        enabled: e.CODING_RUNNER_REPO_SYNC_ENABLED,
        appId: e.GITHUB_APP_ID !== null ? Number(e.GITHUB_APP_ID) : null,
        installationId: e.GITHUB_APP_INSTALLATION_ID !== null ? Number(e.GITHUB_APP_INSTALLATION_ID) : null,
        privateKeyFile: e.GITHUB_APP_PRIVATE_KEY_FILE,
      },
      publishEnabled: e.CODING_RUNNER_PUBLISH_ENABLED,
    },
    claudePrReview: {
      enabled: e.CLAUDE_PR_REVIEW_ENABLED ?? false,
      appId: e.GITHUB_APP_ID !== null ? Number(e.GITHUB_APP_ID) : null,
      installationId: e.GITHUB_APP_INSTALLATION_ID !== null ? Number(e.GITHUB_APP_INSTALLATION_ID) : null,
      privateKeyFile: e.GITHUB_APP_PRIVATE_KEY_FILE,
    },
    releaseApprovalVerify: {
      enabled: e.RELEASE_APPROVAL_VERIFY_ENABLED ?? false,
      appId: e.GITHUB_APP_ID !== null ? Number(e.GITHUB_APP_ID) : null,
      installationId: e.GITHUB_APP_INSTALLATION_ID !== null ? Number(e.GITHUB_APP_INSTALLATION_ID) : null,
      privateKeyFile: e.GITHUB_APP_PRIVATE_KEY_FILE,
      approverGithubIds: (() => {
        const res = parseApproverGithubIds(e.RELEASE_APPROVER_GITHUB_IDS);
        return res.ok ? res.ids : [];
      })(),
    },
    notificationEmail: buildNotificationEmailConfig(e),
    fixLoopMaxAttempts: e.FIX_LOOP_MAX_ATTEMPTS,
    workerApi: buildWorkerApiConfig(e),
    codingModels: buildCodingModelConfig(e),
    geminiModels: buildGeminiModelConfig(e),
    geminiCoding: buildGeminiCodingConfig(e),
    providerSecretKek: buildProviderSecretKekConfig(e),
  };
}

export type ReadFileUtf8Fn = (filePath: string, encoding: "utf8") => string;

/**
 * Read and validate the GitHub App RSA private key PEM from GITHUB_APP_PRIVATE_KEY_FILE at startup.
 * Never reads the file when reconcile is disabled, and never logs or echoes the path or key contents.
 */
export function readGithubAppPrivateKey(
  config: WorkerConfig,
  readFileFn: ReadFileUtf8Fn = (p, enc) => fs.readFileSync(p, enc),
): string | null {
  const needsKey = Boolean(
    config.githubReconcile?.enabled ||
    config.claudePrReview?.enabled ||
    config.releaseApprovalVerify?.enabled ||
    config.codingRunner?.repoSync.enabled,
  );
  if (!needsKey) {
    return null;
  }
  const keyFile =
    config.githubReconcile?.privateKeyFile ??
    config.claudePrReview?.privateKeyFile ??
    config.releaseApprovalVerify?.privateKeyFile ??
    config.codingRunner?.repoSync.privateKeyFile ??
    null;
  if (!keyFile) {
    const flagName = config.githubReconcile?.enabled
      ? "GITHUB_RECONCILE_ENABLED"
      : config.claudePrReview?.enabled
        ? "CLAUDE_PR_REVIEW_ENABLED"
        : config.releaseApprovalVerify?.enabled
          ? "RELEASE_APPROVAL_VERIFY_ENABLED"
          : "CODING_RUNNER_REPO_SYNC_ENABLED";
    throw new Error(`GITHUB_APP_PRIVATE_KEY_FILE is required when ${flagName} is true`);
  }
  let pem: string;
  try {
    pem = readFileFn(keyFile, "utf8");
  } catch {
    throw new Error("failed to read GITHUB_APP_PRIVATE_KEY_FILE");
  }
  try {
    parseGithubAppPrivateKey(pem);
  } catch {
    throw new Error("invalid RSA private key in GITHUB_APP_PRIVATE_KEY_FILE");
  }
  return pem;
}
