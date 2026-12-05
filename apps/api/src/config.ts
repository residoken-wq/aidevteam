import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { parseGithubAppPrivateKey } from "./github/client/app-jwt";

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

export const FixLoopMaxAttemptsSchema = z
  .string()
  .optional()
  .transform((v) => {
    if (v === undefined || v === "") return 2;
    if (!/^\d+$/.test(v)) return NaN;
    return Number(v);
  })
  .refine((n) => Number.isInteger(n) && n >= 1 && n <= 3, "FIX_LOOP_MAX_ATTEMPTS must be an integer between 1 and 3");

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
  if (data.GITHUB_WEBHOOK_ENABLED) {
    if (!data.GITHUB_WEBHOOK_SECRET || data.GITHUB_WEBHOOK_SECRET.trim().length < 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GITHUB_WEBHOOK_SECRET"],
        message: "GITHUB_WEBHOOK_SECRET must be at least 32 characters when GITHUB_WEBHOOK_ENABLED is true",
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
  trustedReviewAppId?: number | null;
  fixLoopMaxAttempts?: number;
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
    trustedReviewAppId,
    fixLoopMaxAttempts: e.FIX_LOOP_MAX_ATTEMPTS,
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
