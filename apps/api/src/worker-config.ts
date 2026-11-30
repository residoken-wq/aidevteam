import os from "node:os";
import { z } from "zod";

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
    .refine((n) => n >= 100, "WORKER_LEASE_MS must be at least 100 ms"),
  WORKER_HEARTBEAT_MS: z
    .string()
    .regex(/^\d+$/, "WORKER_HEARTBEAT_MS must be a positive integer")
    .optional()
    .transform((v) => (v === undefined ? 10_000 : Number(v)))
    .refine((n) => n >= 50, "WORKER_HEARTBEAT_MS must be at least 50 ms"),
  RUNNER_TIMEOUT_MS: z
    .string()
    .regex(/^\d+$/, "RUNNER_TIMEOUT_MS must be a positive integer")
    .optional()
    .transform((v) => (v === undefined ? 30_000 : Number(v)))
    .refine((n) => n >= 100, "RUNNER_TIMEOUT_MS must be at least 100 ms"),
});

export interface WorkerConfig {
  databaseUrl: string;
  workerLabel: string;
  concurrency: number;
  leaseMs: number;
  heartbeatMs: number;
  runnerTimeoutMs: number;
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
  };
}
