import type { RunStatus } from "@aidevteam/contracts";

export const DEFAULT_RETRYABLE_ERROR_CODES = [
  "timeout",
  "interrupted",
  "lease_expired",
] as const;
export type RetryableErrorCode = (typeof DEFAULT_RETRYABLE_ERROR_CODES)[number];

export const DEFAULT_BACKOFF_DELAYS_MS = [30_000, 120_000, 600_000] as const;

export const DEFAULT_BREAKER_CONFIG = {
  thresholdCount: 5,
  windowMs: 10 * 60 * 1000, // 10 minutes
} as const;

export type DeadLetterReason = "max_retries" | "circuit_open";

export type RetryDecision =
  | { kind: "retry"; delayMs: number }
  | { kind: "dead_letter"; reason: DeadLetterReason }
  | { kind: "none" };

export interface RetryPolicyConfig {
  maxRetries: number;
  backoffDelaysMs: readonly number[];
  retryableErrorCodes: readonly string[];
}

export interface BreakerConfig {
  thresholdCount: number;
  windowMs: number;
  retryableErrorCodes: readonly string[];
}

export function isRetryableErrorCode(
  errorCode: string | null | undefined,
  retryableCodes: readonly string[] = DEFAULT_RETRYABLE_ERROR_CODES,
): boolean {
  if (!errorCode) return false;
  return retryableCodes.includes(errorCode);
}

/**
 * Circuit breaker for worker runs.
 * Opens when the most recent `thresholdCount` runs (ordered by finished_at DESC)
 * all ended with retryable errors, and the latest run finished within `windowMs`.
 */
export function isBreakerOpen(
  recentRuns: Array<{ errorCode: string | null; finishedAt: Date }>,
  now: Date = new Date(),
  config?: Partial<BreakerConfig>,
): boolean {
  const threshold = config?.thresholdCount ?? DEFAULT_BREAKER_CONFIG.thresholdCount;
  const windowMs = config?.windowMs ?? DEFAULT_BREAKER_CONFIG.windowMs;
  const retryable = config?.retryableErrorCodes ?? DEFAULT_RETRYABLE_ERROR_CODES;

  if (recentRuns.length < threshold) {
    return false;
  }

  const sample = recentRuns.slice(0, threshold);
  const allRetryable = sample.every(
    (r) => r.errorCode !== null && retryable.includes(r.errorCode),
  );
  if (!allRetryable) {
    return false;
  }

  const latest = sample[0];
  if (!latest) {
    return false;
  }

  const age = now.getTime() - latest.finishedAt.getTime();
  if (age < 0 || age > windowMs) {
    return false;
  }

  return true;
}

/**
 * Pure retry policy decision function.
 *
 * Inputs: errorCode, retryCount (0..3), breakerOpen.
 * Fixed outcomes:
 *   - CANCELLED, SUCCEEDED, run_failed, runner_error, invalid_output -> none
 * When retryable:
 *   - If breaker is open -> dead_letter (circuit_open)
 *   - If retryCount >= maxRetries (3) -> dead_letter (max_retries)
 *   - Otherwise -> retry with backoff delay (30s, 2m, 10m)
 */
export function computeRetryDecision(
  errorCode: string | null | undefined,
  retryCount: number,
  breakerOpen: boolean,
  options?: {
    status?: RunStatus;
    config?: Partial<RetryPolicyConfig>;
  },
): RetryDecision {
  if (options?.status === "SUCCEEDED" || options?.status === "CANCELLED") {
    return { kind: "none" };
  }

  const retryable = options?.config?.retryableErrorCodes ?? DEFAULT_RETRYABLE_ERROR_CODES;
  const maxRetries = options?.config?.maxRetries ?? 3;
  const delays = options?.config?.backoffDelaysMs ?? DEFAULT_BACKOFF_DELAYS_MS;

  if (!isRetryableErrorCode(errorCode, retryable)) {
    return { kind: "none" };
  }

  if (breakerOpen) {
    return { kind: "dead_letter", reason: "circuit_open" };
  }

  if (retryCount >= maxRetries) {
    return { kind: "dead_letter", reason: "max_retries" };
  }

  const delayMs = delays[retryCount] ?? delays[delays.length - 1] ?? 600_000;
  return { kind: "retry", delayMs };
}
