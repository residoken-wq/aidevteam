import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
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

/** Parse PORT from the environment. Fails closed on invalid values instead of guessing. */
export function parsePort(raw: string | undefined, fallback = 3001): number {
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d{1,5}$/.test(raw)) throw new Error("PORT must be an integer between 1 and 65535");
  const port = Number(raw);
  if (port < 1 || port > 65535) throw new Error("PORT must be an integer between 1 and 65535");
  return port;
}

const httpsOrigin = z
  .string()
  .url()
  .refine((v) => {
    const u = new URL(v);
    return (u.protocol === "https:" || u.hostname === "localhost" || u.hostname === "127.0.0.1") && u.pathname === "/" && !u.search && !u.hash;
  }, "must be an https origin without path, e.g. https://cc.example.com");

// Upper bound for every timing value: keeps setTimeout/setInterval below their 2^31-1 ms overflow.
export const MAX_TIMING_MS = 3_600_000;
export const DEFAULT_WORKER_LEASE_MS = 30_000;
/** D6-4a: remote workers run long coding runs; leases are renewed by heartbeat, a third of the lease apart. */
export const DEFAULT_WORKER_API_LEASE_MS = 120_000;

export const DefaultBudgetOrgSchema = z
  .string()
  .optional()
  .transform((v) => {
    if (v === undefined) return null;
    const t = v.trim();
    return t === "" ? null : t;
  })
  .refine(
    (v) => v === null || /^[a-z0-9][a-z0-9-]{1,62}$/.test(v),
    "DEFAULT_BUDGET_ORG must match ^[a-z0-9][a-z0-9-]{1,62}$",
  );

export const GithubAppInstallationOrgSchema = z
  .string()
  .optional()
  .transform((v) => {
    if (v === undefined) return null;
    const t = v.trim();
    return t === "" ? null : t;
  })
  .refine(
    (v) => v === null || /^[a-z0-9][a-z0-9-]{1,62}$/.test(v),
    "GITHUB_APP_INSTALLATION_ORG must match ^[a-z0-9][a-z0-9-]{1,62}$",
  );

export const AgentMonitorStaleMsSchema = z
  .string()
  .optional()
  .transform((v) => {
    if (v === undefined || v === "") return DEFAULT_WORKER_LEASE_MS;
    if (!/^\d+$/.test(v)) return NaN;
    return Number(v);
  })
  .refine(
    (n) => Number.isInteger(n) && n >= 100 && n <= MAX_TIMING_MS,
    `AGENT_MONITOR_STALE_MS must be an integer between 100 and ${MAX_TIMING_MS} ms`,
  );

export const FixLoopMaxAttemptsSchema = z
  .string()
  .optional()
  .transform((v) => {
    if (v === undefined || v === "") return 2;
    if (!/^\d+$/.test(v)) return NaN;
    return Number(v);
  })
  .refine((n) => Number.isInteger(n) && n >= 1 && n <= 3, "FIX_LOOP_MAX_ATTEMPTS must be an integer between 1 and 3");

export const MAX_RUN_ALERT_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_RUN_ALERT_COUNT = 1_000_000;

export const RunAlertFailureRateSchema = z
  .string()
  .optional()
  .transform((v) => {
    if (v === undefined || v === "") return null;
    if (!/^\d+(?:\.\d+)?$/.test(v)) return NaN;
    return Number(v);
  })
  .refine(
    (n) => n === null || (Number.isFinite(n) && n >= 0 && n <= 1),
    "RUN_ALERT_FAILURE_RATE must be a number between 0 and 1",
  );

function optionalNonNegativeIntEnvSchema(varName: string, max: number) {
  return z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v === "") return null;
      if (!/^\d+$/.test(v)) return NaN;
      return Number(v);
    })
    .refine(
      (n) => n === null || (Number.isInteger(n) && n >= 0 && n <= max),
      `${varName} must be a non-negative integer up to ${max}`,
    );
}

export const RunAlertQueueWaitP95MsSchema = optionalNonNegativeIntEnvSchema(
  "RUN_ALERT_QUEUE_WAIT_P95_MS",
  MAX_RUN_ALERT_MS,
);
export const RunAlertQueuedMaxAgeMsSchema = optionalNonNegativeIntEnvSchema(
  "RUN_ALERT_QUEUED_MAX_AGE_MS",
  MAX_RUN_ALERT_MS,
);
export const RunAlertRunningUnconfirmedSchema = optionalNonNegativeIntEnvSchema(
  "RUN_ALERT_RUNNING_UNCONFIRMED",
  MAX_RUN_ALERT_COUNT,
);

export function boundedIntEnvSchema(varName: string, defaultValue: number, min: number, max: number) {
  return z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v.trim() === "") return defaultValue;
      if (!/^\d+$/.test(v.trim())) return NaN;
      return Number(v.trim());
    })
    .refine(
      (n) => Number.isInteger(n) && n >= min && n <= max,
      `${varName} must be an integer between ${min} and ${max}`,
    );
}

// Proposed rate limit defaults for P8-02A support gateway (adjustable via env).
export const DEFAULT_SUPPORT_RATE_LIMIT_WINDOW_SECONDS = 60;
export const DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP = 30;
export const DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY = 300;
export const DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_IP = 60;
export const DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV = 20;

export interface SupportGatewayConfig {
  enabled: boolean;
  rateLimit: {
    windowSeconds: number;
    handshakePerIp: number;
    handshakePerKey: number;
    messagePerIp: number;
    messagePerConversation: number;
  };
}

export function parseApproverGithubIds(
  raw: string | null | undefined,
): { ok: true; ids: number[] } | { ok: false; message: string } {
  if (raw === undefined || raw === null || raw.trim() === "") {
    return { ok: true, ids: [] };
  }
  const parts = raw.split(",").map((s) => s.trim());
  const ids: number[] = [];
  for (const part of parts) {
    if (!/^[1-9]\d{0,15}$/.test(part) || !Number.isSafeInteger(Number(part))) {
      return {
        ok: false,
        message: "RELEASE_APPROVER_GITHUB_IDS must be a comma-separated list of positive GitHub user IDs",
      };
    }
    ids.push(Number(part));
  }
  return { ok: true, ids: Array.from(new Set(ids)) };
}

export function validateReleaseApprovalVerifyEnv(
  data: {
    RELEASE_APPROVAL_VERIFY_ENABLED?: boolean;
    RELEASE_APPROVER_GITHUB_IDS?: string | null;
    NOTIFICATION_EMAIL_ENABLED?: boolean;
  },
  ctx: z.RefinementCtx,
): void {
  const parsed = parseApproverGithubIds(data.RELEASE_APPROVER_GITHUB_IDS);
  if (!parsed.ok) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["RELEASE_APPROVER_GITHUB_IDS"],
      message: parsed.message,
    });
    return;
  }
  if (data.RELEASE_APPROVAL_VERIFY_ENABLED && parsed.ids.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["RELEASE_APPROVER_GITHUB_IDS"],
      message: "RELEASE_APPROVER_GITHUB_IDS is required when RELEASE_APPROVAL_VERIFY_ENABLED is true",
    });
  }
  if (data.RELEASE_APPROVAL_VERIFY_ENABLED && !data.NOTIFICATION_EMAIL_ENABLED) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["NOTIFICATION_EMAIL_ENABLED"],
      message: "NOTIFICATION_EMAIL_ENABLED=true is required when RELEASE_APPROVAL_VERIFY_ENABLED is true",
    });
  }
}

const SIMPLE_EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const SMTP_HOST_RE = /^[A-Za-z0-9.-]+$/;

export function isValidEmailAddress(raw: string): boolean {
  return raw.length >= 3 && raw.length <= 254 && SIMPLE_EMAIL_RE.test(raw);
}

export function parseNotificationEmailTo(
  raw: string | null | undefined,
): { ok: true; addresses: string[] } | { ok: false; message: string } {
  if (raw === undefined || raw === null || raw.trim() === "") {
    return { ok: true, addresses: [] };
  }
  const parts = raw.split(",").map((s) => s.trim());
  if (parts.length > 3 || parts.some((p) => !isValidEmailAddress(p))) {
    return {
      ok: false,
      message: "NOTIFICATION_EMAIL_TO must contain 1 to 3 valid email addresses",
    };
  }
  return { ok: true, addresses: Array.from(new Set(parts)) };
}

export const notificationEmailEnvShape = {
  NOTIFICATION_EMAIL_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  SMTP_HOST: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim())),
  SMTP_PORT: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim())),
  SMTP_SECURE: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim())),
  SMTP_REQUIRE_TLS: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim())),
  SMTP_IGNORE_TLS: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim())),
  SMTP_USER: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim())),
  SMTP_PASSWORD_FILE: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim())),
  SMTP_PASSWORD: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim())),
  NOTIFICATION_EMAIL_FROM: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim())),
  NOTIFICATION_EMAIL_TO: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim())),
};

export interface NotificationEmailEnvInput {
  NOTIFICATION_EMAIL_ENABLED: boolean;
  SMTP_HOST: string | null;
  SMTP_PORT: string | null;
  SMTP_SECURE: string | null;
  SMTP_REQUIRE_TLS: string | null;
  SMTP_IGNORE_TLS: string | null;
  SMTP_USER: string | null;
  SMTP_PASSWORD_FILE: string | null;
  SMTP_PASSWORD: string | null;
  NOTIFICATION_EMAIL_FROM: string | null;
  NOTIFICATION_EMAIL_TO: string | null;
}

export interface NotificationEmailConfig {
  enabled: boolean;
  host: string | null;
  port: number | null;
  secure: boolean;
  requireTls: boolean;
  user: string | null;
  passwordFile: string | null;
  from: string | null;
  to: string[];
}

export function validateNotificationEmailEnv(data: NotificationEmailEnvInput, ctx: z.RefinementCtx): void {
  if (data.SMTP_PASSWORD !== null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["SMTP_PASSWORD"],
      message: "SMTP_PASSWORD is not allowed; use SMTP_PASSWORD_FILE",
    });
  }
  if (data.SMTP_IGNORE_TLS !== null && data.SMTP_IGNORE_TLS !== "false") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["SMTP_IGNORE_TLS"],
      message: "SMTP_IGNORE_TLS is not allowed; unencrypted SMTP is forbidden",
    });
  }
  if (data.SMTP_REQUIRE_TLS !== null && data.SMTP_REQUIRE_TLS !== "true") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["SMTP_REQUIRE_TLS"],
      message: "SMTP_REQUIRE_TLS must be true; unencrypted SMTP is forbidden",
    });
  }
  if (
    data.SMTP_PASSWORD_FILE !== null &&
    (data.SMTP_PASSWORD_FILE.includes("\n") ||
      data.SMTP_PASSWORD_FILE.includes("\r") ||
      data.SMTP_PASSWORD_FILE.includes("\0"))
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["SMTP_PASSWORD_FILE"],
      message: "SMTP_PASSWORD_FILE must be a single-line file path",
    });
  }
  if (data.SMTP_PORT !== null) {
    const portNum = Number(data.SMTP_PORT);
    if (!/^\d{1,5}$/.test(data.SMTP_PORT) || portNum < 1 || portNum > 65535) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SMTP_PORT"],
        message: "SMTP_PORT must be an integer between 1 and 65535",
      });
    }
  }
  if (data.SMTP_HOST !== null && !SMTP_HOST_RE.test(data.SMTP_HOST)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["SMTP_HOST"],
      message: "SMTP_HOST must be a valid hostname or IP",
    });
  }
  if (data.SMTP_SECURE !== null && data.SMTP_SECURE !== "true" && data.SMTP_SECURE !== "false") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["SMTP_SECURE"],
      message: "SMTP_SECURE must be 'true' or 'false'",
    });
  }
  if (data.NOTIFICATION_EMAIL_FROM !== null && !isValidEmailAddress(data.NOTIFICATION_EMAIL_FROM)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["NOTIFICATION_EMAIL_FROM"],
      message: "NOTIFICATION_EMAIL_FROM must be a valid email address",
    });
  }
  const parsedTo = parseNotificationEmailTo(data.NOTIFICATION_EMAIL_TO);
  if (!parsedTo.ok) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["NOTIFICATION_EMAIL_TO"],
      message: parsedTo.message,
    });
  }

  if (!data.NOTIFICATION_EMAIL_ENABLED) {
    return;
  }

  if (data.SMTP_HOST === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["SMTP_HOST"],
      message: "SMTP_HOST is required when NOTIFICATION_EMAIL_ENABLED is true",
    });
  }
  if (data.SMTP_PORT === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["SMTP_PORT"],
      message: "SMTP_PORT is required when NOTIFICATION_EMAIL_ENABLED is true",
    });
  }
  if (data.SMTP_SECURE === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["SMTP_SECURE"],
      message: "SMTP_SECURE must be 'true' or 'false' when NOTIFICATION_EMAIL_ENABLED is true",
    });
  }
  if (data.SMTP_USER === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["SMTP_USER"],
      message: "SMTP_USER is required when NOTIFICATION_EMAIL_ENABLED is true",
    });
  } else if (/[\r\n\0]/.test(data.SMTP_USER)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["SMTP_USER"],
      message: "SMTP_USER contains invalid control characters",
    });
  }
  if (data.SMTP_PASSWORD_FILE === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["SMTP_PASSWORD_FILE"],
      message: "SMTP_PASSWORD_FILE is required when NOTIFICATION_EMAIL_ENABLED is true",
    });
  }
  if (data.NOTIFICATION_EMAIL_FROM === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["NOTIFICATION_EMAIL_FROM"],
      message: "NOTIFICATION_EMAIL_FROM is required when NOTIFICATION_EMAIL_ENABLED is true",
    });
  }
  if (parsedTo.ok && parsedTo.addresses.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["NOTIFICATION_EMAIL_TO"],
      message: "NOTIFICATION_EMAIL_TO is required when NOTIFICATION_EMAIL_ENABLED is true",
    });
  }
}

export function buildNotificationEmailConfig(data: NotificationEmailEnvInput): NotificationEmailConfig {
  if (!data.NOTIFICATION_EMAIL_ENABLED) {
    return {
      enabled: false,
      host: null,
      port: null,
      secure: true,
      requireTls: true,
      user: null,
      passwordFile: null,
      from: null,
      to: [],
    };
  }
  const secure = data.SMTP_SECURE === "true";
  const parsedTo = parseNotificationEmailTo(data.NOTIFICATION_EMAIL_TO);
  return {
    enabled: true,
    host: data.SMTP_HOST,
    port: data.SMTP_PORT !== null ? Number(data.SMTP_PORT) : null,
    secure,
    requireTls: !secure,
    user: data.SMTP_USER,
    passwordFile: data.SMTP_PASSWORD_FILE,
    from: data.NOTIFICATION_EMAIL_FROM,
    to: parsedTo.ok ? parsedTo.addresses : [],
  };
}

export interface WorkerApiConfig {
  enabled: boolean;
  /** SHA-256 (hex) of accepted legacy worker tokens. */
  tokenSha256: string[];
  /** MO-04: org slug required for legacy WORKER_API_TOKEN_SHA256; missing -> 401 (fail closed). */
  legacyTokenOrg?: string | null;
  /** MO-04: global VPS cap on concurrently RUNNING leased runs across all orgs (1..10, default 3). */
  globalMaxConcurrency?: number;
  leaseMs: number;
  heartbeatMs: number;
  /** D6-4b: repo tokens and Claude proposals for remote runs (GitHub App + Claude manager in Control Center). */
  coding?: {
    enabled: boolean;
    publishEnabled: boolean;
    appId: number | null;
    installationId: number | null;
    privateKeyFile: string | null;
  };
}

export const workerApiEnvShape = {
  // D6-4a (Q3, D-2026-12-12-14): HTTP API for workers on the runner VPS. Off unless explicitly enabled.
  WORKER_API_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  // Comma-separated SHA-256 (hex) of accepted worker tokens; the token itself is never stored server-side.
  WORKER_API_TOKEN_SHA256: z
    .string()
    .optional()
    .transform((v) => (v ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean)),
  WORKER_API_LEGACY_TOKEN_ORG: z
    .string()
    .optional()
    .transform((v) => {
      const t = v?.trim();
      return t ? t : null;
    }),
  RUNNER_GLOBAL_MAX_CONCURRENCY: boundedIntEnvSchema("RUNNER_GLOBAL_MAX_CONCURRENCY", 3, 1, 10),
  WORKER_API_LEASE_MS: boundedIntEnvSchema("WORKER_API_LEASE_MS", DEFAULT_WORKER_API_LEASE_MS, 30_000, MAX_TIMING_MS),
  // D6-4b: run-scoped repo tokens and Claude patch proposals for remote workers (keys stay in Control Center).
  WORKER_API_CODING_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  // D6-4b: push tokens and draft PRs for remote workers (needs App Contents: write, D-2026-12-12-13).
  WORKER_API_PUBLISH_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
};

export interface WorkerApiEnvInput {
  WORKER_API_ENABLED: boolean;
  WORKER_API_TOKEN_SHA256: string[];
  WORKER_API_LEGACY_TOKEN_ORG: string | null;
  RUNNER_GLOBAL_MAX_CONCURRENCY: number;
  WORKER_API_LEASE_MS: number;
  WORKER_API_CODING_ENABLED: boolean;
  WORKER_API_PUBLISH_ENABLED: boolean;
  CLAUDE_MANAGER_ENABLED: boolean;
  GITHUB_APP_ID: string | null;
  GITHUB_APP_INSTALLATION_ID: string | null;
  GITHUB_APP_PRIVATE_KEY_FILE: string | null;
}

export function validateWorkerApiEnv(data: WorkerApiEnvInput, ctx: z.RefinementCtx): void {
  if (data.WORKER_API_CODING_ENABLED && !data.WORKER_API_ENABLED) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["WORKER_API_ENABLED"],
      message: "WORKER_API_ENABLED=true is required when WORKER_API_CODING_ENABLED is true",
    });
  }
  if (data.WORKER_API_CODING_ENABLED && !data.CLAUDE_MANAGER_ENABLED) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["CLAUDE_MANAGER_ENABLED"],
      message: "CLAUDE_MANAGER_ENABLED=true is required when WORKER_API_CODING_ENABLED is true",
    });
  }
  if (data.WORKER_API_CODING_ENABLED) {
    if (data.GITHUB_APP_ID === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GITHUB_APP_ID"],
        message: "GITHUB_APP_ID is required when WORKER_API_CODING_ENABLED is true",
      });
    }
    if (data.GITHUB_APP_INSTALLATION_ID === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GITHUB_APP_INSTALLATION_ID"],
        message: "GITHUB_APP_INSTALLATION_ID is required when WORKER_API_CODING_ENABLED is true",
      });
    }
    if (data.GITHUB_APP_PRIVATE_KEY_FILE === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GITHUB_APP_PRIVATE_KEY_FILE"],
        message: "GITHUB_APP_PRIVATE_KEY_FILE is required when WORKER_API_CODING_ENABLED is true",
      });
    }
  }
  if (data.WORKER_API_PUBLISH_ENABLED && !data.WORKER_API_CODING_ENABLED) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["WORKER_API_CODING_ENABLED"],
      message: "WORKER_API_CODING_ENABLED=true is required when WORKER_API_PUBLISH_ENABLED is true",
    });
  }
  if (data.WORKER_API_LEGACY_TOKEN_ORG !== null && !/^[a-z0-9][a-z0-9-]{1,62}$/.test(data.WORKER_API_LEGACY_TOKEN_ORG)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["WORKER_API_LEGACY_TOKEN_ORG"],
      message: "WORKER_API_LEGACY_TOKEN_ORG must be a valid org slug (^[a-z0-9][a-z0-9-]{1,62}$)",
    });
  }
  if (data.WORKER_API_ENABLED && data.WORKER_API_TOKEN_SHA256.some((h) => !/^[0-9a-f]{64}$/.test(h))) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["WORKER_API_TOKEN_SHA256"],
      message: "WORKER_API_TOKEN_SHA256 must be comma-separated 64-character hex SHA-256 values",
    });
  }
}

export function buildWorkerApiConfig(data: WorkerApiEnvInput): WorkerApiConfig {
  const githubAppId = data.GITHUB_APP_ID !== null ? Number(data.GITHUB_APP_ID) : null;
  const githubInstallationId =
    data.GITHUB_APP_INSTALLATION_ID !== null ? Number(data.GITHUB_APP_INSTALLATION_ID) : null;
  return {
    enabled: data.WORKER_API_ENABLED,
    tokenSha256: data.WORKER_API_ENABLED ? data.WORKER_API_TOKEN_SHA256 : [],
    legacyTokenOrg: data.WORKER_API_ENABLED ? data.WORKER_API_LEGACY_TOKEN_ORG : null,
    globalMaxConcurrency: data.RUNNER_GLOBAL_MAX_CONCURRENCY,
    leaseMs: data.WORKER_API_LEASE_MS,
    heartbeatMs: Math.floor(data.WORKER_API_LEASE_MS / 3),
    coding: {
      enabled: data.WORKER_API_CODING_ENABLED,
      publishEnabled: data.WORKER_API_PUBLISH_ENABLED,
      appId: githubAppId,
      installationId: githubInstallationId,
      privateKeyFile: data.GITHUB_APP_PRIVATE_KEY_FILE ?? null,
    },
  };
}

/** SDK-1 (ADR-013 §2.2): LLM proxy for sdk_agent runs. Off unless SDK_AGENT_ENABLED=true; fails closed when unset. */
export interface SdkAgentConfig {
  enabled: boolean;
  /** Exact model ids the proxy forwards; empty = every request refused. */
  modelAllowlist: string[];
  /** Highest `max_tokens` a request may ask for; null = every request refused. */
  maxTokensCeiling: number | null;
  /** Anthropic origin the proxy forwards to (tests point it at a local fake server). */
  upstreamUrl: string;
  /** Largest request body accepted (bytes). */
  maxBodyBytes: number;
}

export const DEFAULT_SDK_AGENT_UPSTREAM_URL = "https://api.anthropic.com";
export const DEFAULT_SDK_AGENT_MAX_BODY_BYTES = 8 * 1024 * 1024;
const SDK_AGENT_MODEL_RE = /^[a-z0-9][a-z0-9.-]{0,99}$/;

export const sdkAgentEnvShape = {
  SDK_AGENT_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  SDK_AGENT_MODEL_ALLOWLIST: z
    .string()
    .optional()
    .transform((v) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean)),
  SDK_AGENT_MAX_TOKENS_CEILING: z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v.trim() === "") return null;
      if (!/^\d+$/.test(v.trim())) return NaN;
      return Number(v.trim());
    })
    .refine(
      (n) => n === null || (Number.isInteger(n) && n >= 1 && n <= 128_000),
      "SDK_AGENT_MAX_TOKENS_CEILING must be an integer between 1 and 128000",
    ),
  SDK_AGENT_UPSTREAM_URL: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? DEFAULT_SDK_AGENT_UPSTREAM_URL : v.trim()))
    .pipe(httpsOrigin),
  SDK_AGENT_MAX_BODY_BYTES: boundedIntEnvSchema(
    "SDK_AGENT_MAX_BODY_BYTES",
    DEFAULT_SDK_AGENT_MAX_BODY_BYTES,
    64 * 1024,
    32 * 1024 * 1024,
  ),
};

export interface SdkAgentEnvInput {
  SDK_AGENT_ENABLED: boolean;
  SDK_AGENT_MODEL_ALLOWLIST: string[];
  SDK_AGENT_MAX_TOKENS_CEILING: number | null;
  SDK_AGENT_UPSTREAM_URL: string;
  SDK_AGENT_MAX_BODY_BYTES: number;
  WORKER_API_ENABLED: boolean;
  CLAUDE_MANAGER_ENABLED: boolean;
}

export function validateSdkAgentEnv(data: SdkAgentEnvInput, ctx: z.RefinementCtx): void {
  if (data.SDK_AGENT_MODEL_ALLOWLIST.some((m) => !SDK_AGENT_MODEL_RE.test(m))) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["SDK_AGENT_MODEL_ALLOWLIST"],
      message: "SDK_AGENT_MODEL_ALLOWLIST must be comma-separated model ids (lowercase letters, digits, . and -)",
    });
  }
  if (!data.SDK_AGENT_ENABLED) return;
  const required: [boolean, string, string][] = [
    [data.WORKER_API_ENABLED, "WORKER_API_ENABLED", "WORKER_API_ENABLED=true is required when SDK_AGENT_ENABLED is true"],
    [data.CLAUDE_MANAGER_ENABLED, "CLAUDE_MANAGER_ENABLED", "CLAUDE_MANAGER_ENABLED=true is required when SDK_AGENT_ENABLED is true"],
    [
      data.SDK_AGENT_MODEL_ALLOWLIST.length > 0,
      "SDK_AGENT_MODEL_ALLOWLIST",
      "SDK_AGENT_MODEL_ALLOWLIST is required when SDK_AGENT_ENABLED is true",
    ],
    [
      data.SDK_AGENT_MAX_TOKENS_CEILING !== null,
      "SDK_AGENT_MAX_TOKENS_CEILING",
      "SDK_AGENT_MAX_TOKENS_CEILING is required when SDK_AGENT_ENABLED is true",
    ],
  ];
  for (const [ok, path, message] of required) {
    if (!ok) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
  }
}

export function buildSdkAgentConfig(data: SdkAgentEnvInput): SdkAgentConfig {
  return {
    enabled: data.SDK_AGENT_ENABLED,
    modelAllowlist: data.SDK_AGENT_ENABLED ? data.SDK_AGENT_MODEL_ALLOWLIST : [],
    maxTokensCeiling: data.SDK_AGENT_ENABLED ? data.SDK_AGENT_MAX_TOKENS_CEILING : null,
    upstreamUrl: data.SDK_AGENT_UPSTREAM_URL,
    maxBodyBytes: data.SDK_AGENT_MAX_BODY_BYTES,
  };
}

export interface ProviderSecretKekConfig {
  dir: string | null;
  currentVersion: number | null;
}

export interface WebAuthnConfig {
  enabled: boolean;
  rpId: string | null;
  rpName: string | null;
  origins: string[];
}

const WEBAUTHN_RP_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

export function isAllowedWebAuthnOrigin(origin: string, isProduction: boolean): boolean {
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  if (u.origin !== origin || u.pathname !== "/" || u.search !== "" || u.hash !== "" || u.username !== "" || u.password !== "") {
    return false;
  }
  if (u.protocol === "https:") {
    return true;
  }
  if (!isProduction && u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")) {
    return true;
  }
  return false;
}

export const webAuthnEnvShape = {
  NODE_ENV: z.string().optional(),
  WEBAUTHN_RP_ID: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim())),
  WEBAUTHN_RP_NAME: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim())),
  WEBAUTHN_ORIGIN: z
    .string()
    .optional()
    .transform((v) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean)),
};

export function validateWebAuthnEnv(
  data: {
    NODE_ENV?: string;
    WEBAUTHN_RP_ID: string | null;
    WEBAUTHN_RP_NAME: string | null;
    WEBAUTHN_ORIGIN: string[];
  },
  ctx: z.RefinementCtx,
): void {
  const isProduction = data.NODE_ENV === "production";
  if (
    data.WEBAUTHN_RP_ID !== null &&
    (data.WEBAUTHN_RP_ID.length > 253 || !WEBAUTHN_RP_ID_RE.test(data.WEBAUTHN_RP_ID))
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["WEBAUTHN_RP_ID"],
      message: "WEBAUTHN_RP_ID must be a valid lowercase domain hostname (e.g. cc.example.com)",
    });
  }
  if (
    data.WEBAUTHN_RP_NAME !== null &&
    (data.WEBAUTHN_RP_NAME.length > 120 || /[\r\n\0]/.test(data.WEBAUTHN_RP_NAME))
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["WEBAUTHN_RP_NAME"],
      message: "WEBAUTHN_RP_NAME must be 1..120 single-line characters",
    });
  }
  for (const origin of data.WEBAUTHN_ORIGIN) {
    if (!isAllowedWebAuthnOrigin(origin, isProduction)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["WEBAUTHN_ORIGIN"],
        message: isProduction
          ? "WEBAUTHN_ORIGIN must contain only https origins without path"
          : "WEBAUTHN_ORIGIN must contain only https origins (or http://localhost / http://127.0.0.1 outside production)",
      });
      break;
    }
    if (data.WEBAUTHN_RP_ID !== null && WEBAUTHN_RP_ID_RE.test(data.WEBAUTHN_RP_ID)) {
      const host = new URL(origin).hostname;
      if (host !== data.WEBAUTHN_RP_ID && !host.endsWith(`.${data.WEBAUTHN_RP_ID}`)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["WEBAUTHN_ORIGIN"],
          message: "WEBAUTHN_ORIGIN host must match or be a subdomain of WEBAUTHN_RP_ID",
        });
        break;
      }
    }
  }
}

export function buildWebAuthnConfig(data: {
  WEBAUTHN_RP_ID: string | null;
  WEBAUTHN_RP_NAME: string | null;
  WEBAUTHN_ORIGIN: string[];
}): WebAuthnConfig {
  const enabled = data.WEBAUTHN_RP_ID !== null && data.WEBAUTHN_RP_NAME !== null && data.WEBAUTHN_ORIGIN.length > 0;
  return {
    enabled,
    rpId: data.WEBAUTHN_RP_ID,
    rpName: data.WEBAUTHN_RP_NAME,
    origins: data.WEBAUTHN_ORIGIN,
  };
}

export const providerSecretKekEnvShape = {
  PROVIDER_SECRET_KEK_DIR: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim())),
  PROVIDER_SECRET_KEK_CURRENT: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim())),
};

export function validateProviderSecretKekEnv(
  data: { PROVIDER_SECRET_KEK_DIR: string | null; PROVIDER_SECRET_KEK_CURRENT: string | null },
  ctx: z.RefinementCtx,
): void {
  if (
    data.PROVIDER_SECRET_KEK_DIR !== null &&
    (data.PROVIDER_SECRET_KEK_DIR.includes("\n") ||
      data.PROVIDER_SECRET_KEK_DIR.includes("\r") ||
      data.PROVIDER_SECRET_KEK_DIR.includes("\0") ||
      !path.isAbsolute(data.PROVIDER_SECRET_KEK_DIR))
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PROVIDER_SECRET_KEK_DIR"],
      message: "PROVIDER_SECRET_KEK_DIR must be an absolute directory path",
    });
  }
  if (data.PROVIDER_SECRET_KEK_CURRENT !== null) {
    const n = Number(data.PROVIDER_SECRET_KEK_CURRENT);
    if (!/^[1-9]\d{0,9}$/.test(data.PROVIDER_SECRET_KEK_CURRENT) || !Number.isSafeInteger(n) || n <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["PROVIDER_SECRET_KEK_CURRENT"],
        message: "PROVIDER_SECRET_KEK_CURRENT must be a positive integer",
      });
    }
  }
}

export function buildProviderSecretKekConfig(data: {
  PROVIDER_SECRET_KEK_DIR: string | null;
  PROVIDER_SECRET_KEK_CURRENT: string | null;
}): ProviderSecretKekConfig {
  return {
    dir: data.PROVIDER_SECRET_KEK_DIR,
    currentVersion:
      data.PROVIDER_SECRET_KEK_CURRENT !== null ? Number(data.PROVIDER_SECRET_KEK_CURRENT) : null,
  };
}

const EnvSchema = z.object({
  PORT: z.string().optional(),
  MOCK_WORKER_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  PUBLIC_BASE_URL: httpsOrigin,
  GITHUB_OAUTH_CLIENT_ID: z.string().regex(/^[A-Za-z0-9._-]{8,64}$/, "GITHUB_OAUTH_CLIENT_ID looks invalid"),
  GITHUB_OAUTH_CLIENT_SECRET: z.string().min(20, "GITHUB_OAUTH_CLIENT_SECRET is required"),
  SESSION_TTL_MINUTES: z
    .string()
    .regex(/^\d+$/)
    .optional()
    .transform((v) => (v === undefined ? 480 : Number(v)))
    .refine((n) => n >= 5 && n <= 7 * 24 * 60, "SESSION_TTL_MINUTES must be between 5 and 10080"),
  TRUSTED_PROXY_IPS: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []))
    .refine((ips) => ips.every((ip) => /^[0-9a-fA-F.:/]+$/.test(ip)), "TRUSTED_PROXY_IPS must be a comma-separated list of IPs/CIDRs"),
  APPROVAL_REPO: z
    .string()
    .optional()
    .transform((v) => {
      if (!v) return null;
      const trimmed = v.trim();
      return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed) ? trimmed : null;
    }),
  APPROVAL_POLICY_FILE: z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v.trim() === "") return null;
      return v.trim();
    }),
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
  GITHUB_WEBHOOK_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  GITHUB_WEBHOOK_SECRET: z.string().optional(),
  GITHUB_APP_ID: z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v.trim() === "") return null;
      return v.trim();
    }),
  GITHUB_ISSUES_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  CLAUDE_PR_REVIEW_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  GITHUB_CHECKS_PUBLISH_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  RELEASE_APPROVAL_VERIFY_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  RELEASE_APPROVER_GITHUB_IDS: z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v.trim() === "") return null;
      return v.trim();
    }),
  GITHUB_TRUSTED_REVIEW_APP_ID: z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v.trim() === "") return null;
      return v.trim();
    }),
  GITHUB_APP_INSTALLATION_ID: z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v.trim() === "") return null;
      return v.trim();
    }),
  GITHUB_APP_PRIVATE_KEY_FILE: z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v.trim() === "") return null;
      return v.trim();
    }),
  GITHUB_APP_PRIVATE_KEY: z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v.trim() === "") return null;
      return v.trim();
    }),
  GITHUB_APP_PRIVATE_KEY_PEM: z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v.trim() === "") return null;
      return v.trim();
    }),
  FIX_LOOP_MAX_ATTEMPTS: FixLoopMaxAttemptsSchema,
  AGENT_MONITOR_STALE_MS: AgentMonitorStaleMsSchema,
  RUN_ALERT_FAILURE_RATE: RunAlertFailureRateSchema,
  RUN_ALERT_QUEUE_WAIT_P95_MS: RunAlertQueueWaitP95MsSchema,
  RUN_ALERT_QUEUED_MAX_AGE_MS: RunAlertQueuedMaxAgeMsSchema,
  RUN_ALERT_RUNNING_UNCONFIRMED: RunAlertRunningUnconfirmedSchema,
  SUPPORT_GATEWAY_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  SUPPORT_EVIDENCE_CONNECTORS_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  SUPPORT_ANSWER_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  SUPPORT_ANSWER_MAX_TOKENS: boundedIntEnvSchema("SUPPORT_ANSWER_MAX_TOKENS", 1024, 128, 4096),
  SUPPORT_ANSWER_MONTHLY_BUDGET_USD: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? undefined : Number(v.trim()))),
  DOCS_DRAFT_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  DOCS_DRAFT_MAX_TOKENS: boundedIntEnvSchema("DOCS_DRAFT_MAX_TOKENS", 4096, 256, 8192),
  ...workerApiEnvShape,
  ...sdkAgentEnvShape,
  ...codingModelEnvShape,
  ...geminiModelEnvShape,
  ...geminiCodingEnvShape,
  ...providerSecretKekEnvShape,
  ...webAuthnEnvShape,
  // Read here only to enforce D-2 (D-2026-12-12-03); the worker runs the purge (D-3).
  SUPPORT_RETENTION_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  SUPPORT_RATE_LIMIT_WINDOW_SECONDS: boundedIntEnvSchema(
    "SUPPORT_RATE_LIMIT_WINDOW_SECONDS",
    DEFAULT_SUPPORT_RATE_LIMIT_WINDOW_SECONDS,
    10,
    3600,
  ),
  SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP: boundedIntEnvSchema(
    "SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP",
    DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP,
    1,
    10000,
  ),
  SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY: boundedIntEnvSchema(
    "SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY",
    DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY,
    1,
    100000,
  ),
  SUPPORT_RATE_LIMIT_MESSAGE_PER_IP: boundedIntEnvSchema(
    "SUPPORT_RATE_LIMIT_MESSAGE_PER_IP",
    DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_IP,
    1,
    10000,
  ),
  SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV: boundedIntEnvSchema(
    "SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV",
    DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV,
    1,
    1000,
  ),
  ...notificationEmailEnvShape,
}).superRefine((data, ctx) => {
  if (data.GITHUB_APP_PRIVATE_KEY !== null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["GITHUB_APP_PRIVATE_KEY"],
      message: "GITHUB_APP_PRIVATE_KEY is not allowed; use GITHUB_APP_PRIVATE_KEY_FILE",
    });
  }
  if (data.GITHUB_APP_PRIVATE_KEY_PEM !== null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["GITHUB_APP_PRIVATE_KEY_PEM"],
      message: "GITHUB_APP_PRIVATE_KEY_PEM is not allowed; use GITHUB_APP_PRIVATE_KEY_FILE",
    });
  }
  if (data.GITHUB_APP_ID !== null) {
    if (!/^[1-9]\d{0,15}$/.test(data.GITHUB_APP_ID) || !Number.isSafeInteger(Number(data.GITHUB_APP_ID))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GITHUB_APP_ID"],
        message: "GITHUB_APP_ID must be a positive integer",
      });
    }
  }
  if (data.GITHUB_TRUSTED_REVIEW_APP_ID !== null) {
    if (
      !/^[1-9]\d{0,15}$/.test(data.GITHUB_TRUSTED_REVIEW_APP_ID) ||
      !Number.isSafeInteger(Number(data.GITHUB_TRUSTED_REVIEW_APP_ID))
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GITHUB_TRUSTED_REVIEW_APP_ID"],
        message: "GITHUB_TRUSTED_REVIEW_APP_ID must be a positive integer",
      });
    }
  }
  if (data.GITHUB_APP_INSTALLATION_ID !== null) {
    if (
      !/^[1-9]\d{0,15}$/.test(data.GITHUB_APP_INSTALLATION_ID) ||
      !Number.isSafeInteger(Number(data.GITHUB_APP_INSTALLATION_ID))
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GITHUB_APP_INSTALLATION_ID"],
        message: "GITHUB_APP_INSTALLATION_ID must be a positive integer",
      });
    }
  }
  if (
    data.APPROVAL_POLICY_FILE !== null &&
    (data.APPROVAL_POLICY_FILE.includes("\n") ||
      data.APPROVAL_POLICY_FILE.includes("\r") ||
      data.APPROVAL_POLICY_FILE.includes("\0") ||
      !path.isAbsolute(data.APPROVAL_POLICY_FILE))
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["APPROVAL_POLICY_FILE"],
      message: "APPROVAL_POLICY_FILE must be an absolute file path",
    });
  }
  if (
    data.GITHUB_APP_PRIVATE_KEY_FILE !== null &&
    (data.GITHUB_APP_PRIVATE_KEY_FILE.includes("-----BEGIN") ||
      data.GITHUB_APP_PRIVATE_KEY_FILE.includes("\n") ||
      data.GITHUB_APP_PRIVATE_KEY_FILE.includes("\r"))
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["GITHUB_APP_PRIVATE_KEY_FILE"],
      message: "GITHUB_APP_PRIVATE_KEY_FILE must be a file path, not inline PEM content",
    });
  }
  if (
    data.GITHUB_ISSUES_ENABLED ||
    data.CLAUDE_PR_REVIEW_ENABLED ||
    data.GITHUB_CHECKS_PUBLISH_ENABLED ||
    data.RELEASE_APPROVAL_VERIFY_ENABLED
  ) {
    const flagName = data.GITHUB_ISSUES_ENABLED
      ? "GITHUB_ISSUES_ENABLED"
      : data.CLAUDE_PR_REVIEW_ENABLED
        ? "CLAUDE_PR_REVIEW_ENABLED"
        : data.GITHUB_CHECKS_PUBLISH_ENABLED
          ? "GITHUB_CHECKS_PUBLISH_ENABLED"
          : "RELEASE_APPROVAL_VERIFY_ENABLED";
    if (data.GITHUB_APP_ID === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GITHUB_APP_ID"],
        message: `GITHUB_APP_ID is required when ${flagName} is true`,
      });
    }
    if (data.GITHUB_APP_INSTALLATION_ID === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GITHUB_APP_INSTALLATION_ID"],
        message: `GITHUB_APP_INSTALLATION_ID is required when ${flagName} is true`,
      });
    }
    if (data.GITHUB_APP_PRIVATE_KEY_FILE === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GITHUB_APP_PRIVATE_KEY_FILE"],
        message: `GITHUB_APP_PRIVATE_KEY_FILE is required when ${flagName} is true`,
      });
    }
  }
  if (data.CLAUDE_PR_REVIEW_ENABLED && !data.CLAUDE_MANAGER_ENABLED) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["CLAUDE_MANAGER_ENABLED"],
      message: "CLAUDE_MANAGER_ENABLED=true is required when CLAUDE_PR_REVIEW_ENABLED is true",
    });
  }
  validateReleaseApprovalVerifyEnv(data, ctx);
  validateNotificationEmailEnv(data, ctx);
  validateWorkerApiEnv(data, ctx);
  validateSdkAgentEnv(data, ctx);
  validateCodingModelEnv(data, ctx);
  validateGeminiCodingEnv(data, ctx);
  validateProviderSecretKekEnv(data, ctx);
  validateWebAuthnEnv(data, ctx);
  if (data.SUPPORT_GATEWAY_ENABLED && !data.SUPPORT_RETENTION_ENABLED) {
    // D-2026-12-12-03: the gateway collects real end-user data, so it may only run once the
    // D-3 retention purge is enabled for the same deployment (shared app.env).
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["SUPPORT_RETENTION_ENABLED"],
      message: "SUPPORT_RETENTION_ENABLED=true is required when SUPPORT_GATEWAY_ENABLED is true",
    });
  }
  if (data.GITHUB_WEBHOOK_ENABLED) {
    if (!data.GITHUB_WEBHOOK_SECRET || data.GITHUB_WEBHOOK_SECRET.trim().length < 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GITHUB_WEBHOOK_SECRET"],
        message: "GITHUB_WEBHOOK_SECRET must be at least 32 characters when GITHUB_WEBHOOK_ENABLED is true",
      });
    }
  }
  if (data.SUPPORT_ANSWER_ENABLED) {
    const b = data.SUPPORT_ANSWER_MONTHLY_BUDGET_USD;
    if (b === undefined || !Number.isFinite(b) || b <= 0 || b > 10000) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SUPPORT_ANSWER_MONTHLY_BUDGET_USD"],
        message:
          "SUPPORT_ANSWER_MONTHLY_BUDGET_USD must be a positive number up to 10000 when SUPPORT_ANSWER_ENABLED is true",
      });
    }
  }
  if (data.CLAUDE_MANAGER_ENABLED) {
    if (!data.ANTHROPIC_API_KEY || data.ANTHROPIC_API_KEY.trim() === "") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ANTHROPIC_API_KEY"],
        message: "ANTHROPIC_API_KEY is required when CLAUDE_MANAGER_ENABLED is true",
      });
    }
    if (
      data.CLAUDE_MANAGER_MONTHLY_BUDGET_USD === undefined ||
      isNaN(data.CLAUDE_MANAGER_MONTHLY_BUDGET_USD) ||
      data.CLAUDE_MANAGER_MONTHLY_BUDGET_USD <= 0 ||
      data.CLAUDE_MANAGER_MONTHLY_BUDGET_USD > 10000
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CLAUDE_MANAGER_MONTHLY_BUDGET_USD"],
        message: "CLAUDE_MANAGER_MONTHLY_BUDGET_USD must be a positive number up to 10000 when CLAUDE_MANAGER_ENABLED is true",
      });
    }
  }
});

export interface AppConfig {
  port: number;
  mockWorkerEnabled: boolean;
  runnerTimeoutMs?: number;
  databaseUrl: string;
  /** Public origin users see (behind the NPM proxy), e.g. https://cc.example.com */
  publicBaseUrl: string;
  github: {
    clientId: string;
    clientSecret: string;
    /** Must equal the callback URL registered on the GitHub OAuth App. */
    callbackUrl: string;
  };
  sessionTtlMinutes: number;
  /** Express "trust proxy" list. Only these hops may set X-Forwarded-* (e.g. NPM 192.168.250.10). */
  trustedProxies: string[];
  /** Optional GitHub repo (owner/repo) for deep-linking PR comment approvals (P6-06). */
  approvalRepo: string | null;
  /** Optional absolute path override for policies/approval-policy.yaml (P6-01). */
  approvalPolicyFile?: string | null;
  claudeManager: {
    enabled: boolean;
    apiKey: string | null;
    monthlyBudgetUsd: number | null;
  };
  defaultBudgetOrg?: string | null;
  githubAppInstallationOrg?: string | null;
  githubWebhook: {
    enabled: boolean;
    secret: string | null;
    appId: number | null;
  };
  githubIssues: {
    enabled: boolean;
    appId: number | null;
    installationId: number | null;
    privateKeyFile: string | null;
  };
  claudePrReview?: {
    enabled: boolean;
    appId: number | null;
    installationId: number | null;
    privateKeyFile: string | null;
  };
  githubChecksPublish?: {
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
  trustedReviewAppId?: number | null;
  fixLoopMaxAttempts?: number;
  agentMonitorStaleMs?: number;
  runMetricsAlerts?: {
    failureRateAbove: number | null;
    queueWaitP95AboveMs: number | null;
    queuedMaxAgeMs: number | null;
    runningUnconfirmedAbove: number | null;
  };
  runMetricsRowLimit?: number;
  supportGateway?: SupportGatewayConfig;
  supportEvidenceConnectors?: {
    enabled: boolean;
  };
  supportAnswer?: {
    enabled: boolean;
    maxTokens: number;
    monthlyBudgetUsd?: number | null;
  };
  docsDraft?: {
    enabled: boolean;
    maxTokens: number;
  };
  workerApi?: WorkerApiConfig;
  sdkAgent?: SdkAgentConfig;
  /** AGT-1: allowed coding/manager models; absent = built-in defaults (model-config.ts). */
  codingModels?: CodingModelConfig;
  /** GEM-1: allowed Gemini models (empty by default = every Gemini run fails with model_not_allowed). */
  geminiModels?: GeminiModelConfig;
  /** GEM-2: GEMINI_CODING_ENABLED, instance cap and config-driven Gemini prices (all off/empty by default). */
  geminiCoding?: GeminiCodingConfig;
  providerSecretKek?: ProviderSecretKekConfig;
  webauthn?: WebAuthnConfig;
}

/**
 * Load configuration from the environment and fail closed on anything missing or malformed.
 * Error messages name the variable but never echo its value.
 */
export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`invalid configuration: ${problems}`);
  }
  const e = parsed.data;
  const origin = new URL(e.PUBLIC_BASE_URL).origin;
  const githubAppId = e.GITHUB_APP_ID !== null ? Number(e.GITHUB_APP_ID) : null;
  const githubInstallationId =
    e.GITHUB_APP_INSTALLATION_ID !== null ? Number(e.GITHUB_APP_INSTALLATION_ID) : null;
  const trustedReviewAppId =
    e.GITHUB_TRUSTED_REVIEW_APP_ID !== null ? Number(e.GITHUB_TRUSTED_REVIEW_APP_ID) : githubAppId;
  return {
    port: parsePort(e.PORT),
    mockWorkerEnabled: e.MOCK_WORKER_ENABLED ?? false,
    databaseUrl: e.DATABASE_URL,
    publicBaseUrl: origin,
    github: {
      clientId: e.GITHUB_OAUTH_CLIENT_ID,
      clientSecret: e.GITHUB_OAUTH_CLIENT_SECRET,
      callbackUrl: `${origin}/auth/github/callback`,
    },
    sessionTtlMinutes: e.SESSION_TTL_MINUTES,
    trustedProxies: e.TRUSTED_PROXY_IPS,
    approvalRepo: e.APPROVAL_REPO ?? null,
    approvalPolicyFile: e.APPROVAL_POLICY_FILE ?? null,
    claudeManager: {
      enabled: e.CLAUDE_MANAGER_ENABLED ?? false,
      apiKey: e.CLAUDE_MANAGER_ENABLED ? (e.ANTHROPIC_API_KEY ?? null) : null,
      monthlyBudgetUsd: e.CLAUDE_MANAGER_ENABLED ? (e.CLAUDE_MANAGER_MONTHLY_BUDGET_USD ?? null) : null,
    },
    defaultBudgetOrg: e.DEFAULT_BUDGET_ORG,
    githubAppInstallationOrg: e.GITHUB_APP_INSTALLATION_ORG,
    githubWebhook: {
      enabled: e.GITHUB_WEBHOOK_ENABLED ?? false,
      secret: e.GITHUB_WEBHOOK_ENABLED ? (e.GITHUB_WEBHOOK_SECRET ?? null) : null,
      appId: githubAppId,
    },
    githubIssues: {
      enabled: e.GITHUB_ISSUES_ENABLED ?? false,
      appId: githubAppId,
      installationId: githubInstallationId,
      privateKeyFile: e.GITHUB_APP_PRIVATE_KEY_FILE ?? null,
    },
    claudePrReview: {
      enabled: e.CLAUDE_PR_REVIEW_ENABLED ?? false,
      appId: githubAppId,
      installationId: githubInstallationId,
      privateKeyFile: e.GITHUB_APP_PRIVATE_KEY_FILE ?? null,
    },
    githubChecksPublish: {
      enabled: e.GITHUB_CHECKS_PUBLISH_ENABLED ?? false,
      appId: githubAppId,
      installationId: githubInstallationId,
      privateKeyFile: e.GITHUB_APP_PRIVATE_KEY_FILE ?? null,
    },
    releaseApprovalVerify: {
      enabled: e.RELEASE_APPROVAL_VERIFY_ENABLED ?? false,
      appId: githubAppId,
      installationId: githubInstallationId,
      privateKeyFile: e.GITHUB_APP_PRIVATE_KEY_FILE ?? null,
      approverGithubIds: (() => {
        const res = parseApproverGithubIds(e.RELEASE_APPROVER_GITHUB_IDS);
        return res.ok ? res.ids : [];
      })(),
    },
    notificationEmail: buildNotificationEmailConfig(e),
    trustedReviewAppId,
    fixLoopMaxAttempts: e.FIX_LOOP_MAX_ATTEMPTS,
    agentMonitorStaleMs: e.AGENT_MONITOR_STALE_MS,
    runMetricsAlerts: {
      failureRateAbove: e.RUN_ALERT_FAILURE_RATE,
      queueWaitP95AboveMs: e.RUN_ALERT_QUEUE_WAIT_P95_MS,
      queuedMaxAgeMs: e.RUN_ALERT_QUEUED_MAX_AGE_MS,
      runningUnconfirmedAbove: e.RUN_ALERT_RUNNING_UNCONFIRMED,
    },
    supportGateway: {
      enabled: e.SUPPORT_GATEWAY_ENABLED ?? false,
      rateLimit: {
        windowSeconds: e.SUPPORT_RATE_LIMIT_WINDOW_SECONDS,
        handshakePerIp: e.SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP,
        handshakePerKey: e.SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY,
        messagePerIp: e.SUPPORT_RATE_LIMIT_MESSAGE_PER_IP,
        messagePerConversation: e.SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV,
      },
    },
    supportEvidenceConnectors: {
      enabled: e.SUPPORT_EVIDENCE_CONNECTORS_ENABLED ?? false,
    },
    supportAnswer: {
      enabled: e.SUPPORT_ANSWER_ENABLED ?? false,
      maxTokens: e.SUPPORT_ANSWER_MAX_TOKENS,
      monthlyBudgetUsd: e.SUPPORT_ANSWER_ENABLED ? (e.SUPPORT_ANSWER_MONTHLY_BUDGET_USD ?? null) : null,
    },
    docsDraft: {
      enabled: e.DOCS_DRAFT_ENABLED ?? false,
      maxTokens: e.DOCS_DRAFT_MAX_TOKENS,
    },
    workerApi: buildWorkerApiConfig(e),
    sdkAgent: buildSdkAgentConfig(e),
    codingModels: buildCodingModelConfig(e),
    geminiModels: buildGeminiModelConfig(e),
    geminiCoding: buildGeminiCodingConfig(e),
    providerSecretKek: buildProviderSecretKekConfig(e),
    webauthn: buildWebAuthnConfig(e),
  };
}

export type ReadFileUtf8Fn = (filePath: string, encoding: "utf8") => string;

function readGithubAppPrivateKey(
  enabled: boolean,
  flagName: string,
  privateKeyFile: string | null,
  readFileFn: ReadFileUtf8Fn = (p, enc) => fs.readFileSync(p, enc),
): string | null {
  if (!enabled) {
    return null;
  }
  if (!privateKeyFile) {
    throw new Error(`GITHUB_APP_PRIVATE_KEY_FILE is required when ${flagName} is true`);
  }
  let pem: string;
  try {
    pem = readFileFn(privateKeyFile, "utf8");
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

/**
 * Read and validate the GitHub App RSA private key PEM from GITHUB_APP_PRIVATE_KEY_FILE when GITHUB_ISSUES_ENABLED is true.
 * Never reads the file when GITHUB_ISSUES_ENABLED is false, and never echoes the path or key contents in errors.
 */
export function readGithubIssuesPrivateKey(
  config: AppConfig,
  readFileFn: ReadFileUtf8Fn = (p, enc) => fs.readFileSync(p, enc),
): string | null {
  return readGithubAppPrivateKey(
    config.githubIssues.enabled,
    "GITHUB_ISSUES_ENABLED",
    config.githubIssues.privateKeyFile,
    readFileFn,
  );
}

/** D6-4b: GitHub App key for run-scoped repo tokens; read only when WORKER_API_CODING_ENABLED is true. */
export function readWorkerApiPrivateKey(
  config: AppConfig,
  readFileFn: ReadFileUtf8Fn = (p, enc) => fs.readFileSync(p, enc),
): string | null {
  return readGithubAppPrivateKey(
    Boolean(config.workerApi?.coding?.enabled),
    "WORKER_API_CODING_ENABLED",
    config.workerApi?.coding?.privateKeyFile ?? null,
    readFileFn,
  );
}

/**
 * Read and validate the GitHub App RSA private key PEM when GITHUB_CHECKS_PUBLISH_ENABLED is true.
 * Never reads the file when GITHUB_CHECKS_PUBLISH_ENABLED is false, and never echoes the path or key contents in errors.
 */
export function readGithubChecksPublishPrivateKey(
  config: AppConfig,
  readFileFn: ReadFileUtf8Fn = (p, enc) => fs.readFileSync(p, enc),
): string | null {
  return readGithubAppPrivateKey(
    Boolean(config.githubChecksPublish?.enabled),
    "GITHUB_CHECKS_PUBLISH_ENABLED",
    config.githubChecksPublish?.privateKeyFile ?? null,
    readFileFn,
  );
}

/**
 * Read and validate the SMTP password from SMTP_PASSWORD_FILE when NOTIFICATION_EMAIL_ENABLED is true.
 * Never reads the file when disabled, and never echoes the path or password contents in errors.
 */
export function readSmtpPassword(
  config: { notificationEmail?: NotificationEmailConfig },
  readFileFn: ReadFileUtf8Fn = (p, enc) => fs.readFileSync(p, enc),
): string | null {
  if (!config.notificationEmail?.enabled) {
    return null;
  }
  const passwordFile = config.notificationEmail.passwordFile;
  if (!passwordFile) {
    throw new Error("SMTP_PASSWORD_FILE is required when NOTIFICATION_EMAIL_ENABLED is true");
  }
  let raw: string;
  try {
    raw = readFileFn(passwordFile, "utf8");
  } catch {
    throw new Error("failed to read SMTP_PASSWORD_FILE");
  }
  const trimmed = raw.replace(/[\r\n]+$/, "");
  if (trimmed.length === 0) {
    throw new Error("SMTP_PASSWORD_FILE is empty");
  }
  return trimmed;
}
