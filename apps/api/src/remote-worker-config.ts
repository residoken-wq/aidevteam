import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { parseControlCenterUrl } from "./runs/remote/worker-api-client";

const MIN_RUNNER_TIMEOUT_MS = 300_000;
const MAX_RUNNER_TIMEOUT_MS = 3_600_000;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,256}$/;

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

export interface RemoteWorkerConfig {
  controlCenterUrl: string;
  tokenFile: string;
  workerLabel: string;
  concurrency: number;
  runnerTimeoutMs: number;
  repoRoot: string;
  worktreeRoot: string;
  publishEnabled: boolean;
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
