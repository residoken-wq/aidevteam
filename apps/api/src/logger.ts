import { ConsoleLogger } from "@nestjs/common";
import { redact, redactDeep } from "@aidevteam/contracts";
import { currentRequestId } from "./request-context";

const clean = (v: unknown): unknown => (typeof v === "string" ? redact(v) : redactDeep(v));

function formatMessage(message: unknown): unknown {
  const cleaned = clean(message);
  if (typeof cleaned === "string") {
    const requestId = currentRequestId();
    if (requestId) {
      return `[req:${requestId}] ${cleaned}`;
    }
  }
  return cleaned;
}

/**
 * Nest logger that redacts tokens, credentials, emails, VN phone numbers and CCCD before anything is written
 * (CLAUDE.md §9). Covers framework logs too, e.g. the stack trace Nest prints for an unhandled 500.
 */
export class RedactingLogger extends ConsoleLogger {
  override log(message: unknown, ...rest: unknown[]): void {
    super.log(formatMessage(message), ...rest.map(clean));
  }
  override error(message: unknown, ...rest: unknown[]): void {
    super.error(formatMessage(message), ...rest.map(clean));
  }
  override warn(message: unknown, ...rest: unknown[]): void {
    super.warn(formatMessage(message), ...rest.map(clean));
  }
  override debug(message: unknown, ...rest: unknown[]): void {
    super.debug(formatMessage(message), ...rest.map(clean));
  }
  override verbose(message: unknown, ...rest: unknown[]): void {
    super.verbose(formatMessage(message), ...rest.map(clean));
  }
  override fatal(message: unknown, ...rest: unknown[]): void {
    super.fatal(formatMessage(message), ...rest.map(clean));
  }
}
