export type AgyContractErrorCode =
  | "invalid_prompt"
  | "invalid_model"
  | "invalid_settings_path"
  | "invalid_timeout"
  | "execution_gated";

export class AgyContractError extends Error {
  readonly code: AgyContractErrorCode;

  constructor(code: AgyContractErrorCode, message?: string) {
    super(message ?? code);
    this.name = "AgyContractError";
    this.code = code;
  }
}

/**
 * Real AGY CLI execution is gated off until Google terms and CLI contract
 * are verified in writing (D-2026-11-30-14 / R-30).
 */
export const AGY_REAL_EXECUTION_ALLOWED = false;

/**
 * Fail-closed guard for any future real AGY execution path.
 * Always throws AgyContractError("execution_gated") while AGY_REAL_EXECUTION_ALLOWED is false.
 */
export function assertAgyExecutionAllowed(): void {
  if (!AGY_REAL_EXECUTION_ALLOWED) {
    throw new AgyContractError(
      "execution_gated",
      "Real AGY execution is disabled (D-2026-11-30-14 / R-30)",
    );
  }
}
