import { redact, REDACTED } from "@aidevteam/contracts";

export type GithubHttpErrorKind =
  | "rate_limited"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "server_error"
  | "network"
  | "invalid_response";

/** Redact standard secret patterns plus any explicit active secrets (e.g. test/installation tokens). */
export function redactGithubText(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const s of secrets) {
    if (s.length > 0) {
      out = out.split(s).join(REDACTED);
    }
  }
  return redact(out);
}

export class GithubClientInputError extends Error {
  constructor(message: string) {
    super(redact(message));
    this.name = "GithubClientInputError";
  }
}

export class GithubAppJwtError extends Error {
  constructor(message: string) {
    super(redact(message));
    this.name = "GithubAppJwtError";
  }
}

export class GithubHttpError extends Error {
  readonly kind: GithubHttpErrorKind;
  readonly status: number | null;
  readonly resetAt: Date | null;
  readonly endpoint: string;

  constructor(opts: {
    kind: GithubHttpErrorKind;
    message: string;
    status?: number | null;
    resetAt?: Date | null;
    endpoint: string;
    secrets?: readonly string[];
  }) {
    super(redactGithubText(opts.message, opts.secrets));
    this.name = "GithubHttpError";
    this.kind = opts.kind;
    this.status = opts.status ?? null;
    this.resetAt = opts.resetAt ?? null;
    this.endpoint = opts.endpoint;
  }
}

export function classifyGithubClientError(err: unknown): string {
  if (err instanceof GithubHttpError) return err.kind;
  if (err instanceof GithubClientInputError) return "invalid_input";
  return "github_error";
}
