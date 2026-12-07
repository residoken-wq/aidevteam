import { type ArgumentsHost, Catch, HttpStatus, Logger } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import { ErrorResponseSchema, redact } from "@aidevteam/contracts";
import type { Response } from "express";

/** Exact message thrown by pg-pool (`Pool.prototype.connect`) when `connectionTimeoutMillis` expires waiting for a client. */
export const POOL_CONNECT_TIMEOUT_MESSAGE = "timeout exceeded when trying to connect";
export const POOL_TIMEOUT_RETRY_AFTER_SECONDS = "5";

export function isPoolConnectTimeoutError(err: unknown): err is Error {
  if (!(err instanceof Error)) return false;
  if (err.message === POOL_CONNECT_TIMEOUT_MESSAGE) return true;
  const cause = (err as { cause?: unknown }).cause;
  return cause instanceof Error && cause.message === POOL_CONNECT_TIMEOUT_MESSAGE;
}

/**
 * Maps pg-pool connection checkout timeouts to HTTP 503 + Retry-After: 5 using the standard ErrorResponseSchema,
 * while delegating every other exception to Nest's BaseExceptionFilter (generic 500 + redacted logging).
 */
@Catch()
export class PoolTimeoutExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger(PoolTimeoutExceptionFilter.name);

  override catch(exception: unknown, host: ArgumentsHost): void {
    if (isPoolConnectTimeoutError(exception)) {
      const ctx = host.switchToHttp();
      const res = ctx.getResponse<Response>();
      const body = ErrorResponseSchema.parse({
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        message: "service_unavailable",
      });
      this.logger.warn(`database pool connection timeout: ${redact(exception.message)}`);
      if (!res.headersSent) {
        res.setHeader("Retry-After", POOL_TIMEOUT_RETRY_AFTER_SECONDS);
        res.status(HttpStatus.SERVICE_UNAVAILABLE).json(body);
      } else {
        res.end();
      }
      return;
    }
    super.catch(exception, host);
  }
}
