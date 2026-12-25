export type ManagerErrorCode =
  | "manager_disabled"
  | "budget_exceeded"
  | "invalid_output"
  | "refused"
  | "provider_key_unavailable"
  /** AGT-1: the agent's model is not in CODING_MODEL_ALLOWLIST; the run fails instead of switching model. */
  | "model_not_allowed"
  /** AGT-1: no coding adapter is registered for the agent's provider account (e.g. google before GEM-1). */
  | "provider_adapter_unavailable"
  /** GEM-2: the adapter for the account's provider exists but is switched off (GEMINI_CODING_ENABLED=false). */
  | "provider_adapter_disabled"
  /** GEM-2: the agent's provider account has `usage_mode = 'assisted'`; the platform never calls the provider for it. */
  | "provider_usage_mode_assisted"
  /** GEM-1: the Gemini response is not valid JSON or does not match CodingPatchProposalSchema; never guessed. */
  | "invalid_model_output";

export class ManagerError extends Error {
  constructor(
    public readonly code: ManagerErrorCode,
    message: string,
    public readonly details?: {
      category?: string | null;
      cause?: unknown;
      usageId?: string | null;
      model?: string | null;
    },
  ) {
    super(message);
    this.name = "ManagerError";
  }
}
