import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

export interface RequestContext {
  readonly requestId: string;
}

const requestContextStorage = new AsyncLocalStorage<RequestContext>();
const accessLogger = new Logger("HttpAccess");

/** Returns the server-generated request ID for the active HTTP request, or undefined outside a request. */
export function currentRequestId(): string | undefined {
  return requestContextStorage.getStore()?.requestId;
}

/** Runs `fn` inside a request context with the given `requestId` (intended for unit tests). */
export function runWithRequestContext<T>(requestId: string, fn: () => T): T {
  return requestContextStorage.run({ requestId }, fn);
}

function formatRoute(req: Request): string {
  const routePath = (req.route as { path?: unknown } | undefined)?.path;
  const base = typeof req.baseUrl === "string" ? req.baseUrl : "";
  if (typeof routePath === "string") {
    return `${base}${routePath}` || "/";
  }
  if (Array.isArray(routePath) && routePath.length > 0 && typeof routePath[0] === "string") {
    return `${base}${routePath[0]}` || "/";
  }
  return "unmatched";
}

function isHealthRoute(route: string): boolean {
  return route === "/health" || route.startsWith("/health/");
}

/**
 * Establishes a server-generated per-request AsyncLocalStorage context, attaches X-Request-Id
 * to every response, strips any client-supplied X-Request-Id, and logs one summary line on finish/abort.
 */
export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const requestId = randomUUID();
  const startedAtMs = performance.now();

  // Client-supplied X-Request-Id is never trusted, used, or logged.
  if (req.headers) {
    delete req.headers["x-request-id"];
  }
  res.setHeader("X-Request-Id", requestId);

  requestContextStorage.run({ requestId }, () => {
    let finished = false;
    let logged = false;

    const logOnce = (status: string): void => {
      if (logged) return;
      logged = true;
      const route = formatRoute(req);
      if (isHealthRoute(route)) return;
      const durationMs = Math.max(0, Math.round(performance.now() - startedAtMs));
      const method = (req.method || "UNKNOWN").toUpperCase();
      accessLogger.log(`${method} ${route} ${status} ${durationMs}ms`);
    };

    res.on(
      "finish",
      AsyncResource.bind(() => {
        finished = true;
        logOnce(String(res.statusCode));
      }),
    );

    res.on(
      "close",
      AsyncResource.bind(() => {
        if (!finished) {
          logOnce("aborted");
        }
      }),
    );

    next();
  });
}
