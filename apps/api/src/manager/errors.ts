export type ManagerErrorCode =
  | "manager_disabled"
  | "budget_exceeded"
  | "invalid_output"
  | "refused"
  | "provider_key_unavailable";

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
