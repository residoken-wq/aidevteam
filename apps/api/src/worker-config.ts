import os from "node:os";
import { z } from "zod";

// Upper bound for every timing value: keeps setTimeout/setInterval below their 2^31-1 ms overflow.
const MAX_MS = 3_600_000;

const WorkerEnvSchema = z.object({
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
    .transform((v) => (v === undefined ? 30_000 : Number(v)))
    .refine((n) => n >= 100 && n <= MAX_MS, "WORKER_LEASE_MS must be between 100 ms and 1 hour"),
  WORKER_HEARTBEAT_MS: z
    .string()
    .regex(/^\d+$/, "WORKER_HEARTBEAT_MS must be a positive integer")
    .optional()
    .transform((v) => (v === undefined ? 10_000 : Number(v)))
    .refine((n) => n >= 50 && n <= MAX_MS, "WORKER_HEARTBEAT_MS must be between 50 ms and 1 hour"),
  RUNNER_TIMEOUT_MS: z
    .string()
    .regex(/^\d+$/, "RUNNER_TIMEOUT_MS must be a positive integer")
    .optional()
    .transform((v) => (v === undefined ? 30_000 : Number(v)))
    .refine((n) => n >= 100 && n <= MAX_MS, "RUNNER_TIMEOUT_MS must be between 100 ms and 1 hour"),
  GITHUB_SYNC_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
}).refine((e) => e.WORKER_HEARTBEAT_MS * 2 <= e.WORKER_LEASE_MS, {
  // At least two heartbeats per lease, so one slow heartbeat does not let a live run's lease expire.
  path: ["WORKER_HEARTBEAT_MS"],
  message: "WORKER_HEARTBEAT_MS must be at most half of WORKER_LEASE_MS",
});

export interface WorkerConfig {
  databaseUrl: string;
  workerLabel: string;
  concurrency: number;
  leaseMs: number;
  heartbeatMs: number;
  runnerTimeoutMs: number;
  githubSyncEnabled?: boolean;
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
  };
}
