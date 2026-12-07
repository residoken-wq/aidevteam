import type { NextFunction, Request, Response } from "express";

export const API_SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ["X-Content-Type-Options", "nosniff"],
  ["X-Frame-Options", "DENY"],
  ["Referrer-Policy", "no-referrer"],
  ["Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"],
  ["Cross-Origin-Resource-Policy", "same-origin"],
] as const;

export const DEFAULT_CACHE_CONTROL = "no-store";

function hasCacheControlInWriteHeadArgs(args: unknown[]): boolean {
  const maybeHeaders =
    args.length >= 3
      ? args[2]
      : args.length >= 2 && typeof args[1] !== "string"
        ? args[1]
        : undefined;
  if (!maybeHeaders || typeof maybeHeaders !== "object") {
    return false;
  }
  if (Array.isArray(maybeHeaders)) {
    for (let i = 0; i < maybeHeaders.length; i += 1) {
      const item = maybeHeaders[i];
      if (Array.isArray(item) && typeof item[0] === "string" && item[0].toLowerCase() === "cache-control") {
        return true;
      }
      if (i % 2 === 0 && typeof item === "string" && item.toLowerCase() === "cache-control") {
        return true;
      }
    }
    return false;
  }
  for (const key of Object.keys(maybeHeaders)) {
    if (key.toLowerCase() === "cache-control") {
      return true;
    }
  }
  return false;
}

/**
 * Attaches baseline defense-in-depth HTTP security headers to every API response.
 * Must be registered before all other middleware (including raw webhook and JSON
 * body parsers) so early 400/413/404/500 responses receive the headers too.
 *
 * Strict-Transport-Security is intentionally omitted here because TLS terminates at
 * the reverse proxy. Cache-Control: no-store is applied right before headers are sent,
 * only when the route has not already set Cache-Control.
 */
export function securityHeadersMiddleware(_req: Request, res: Response, next: NextFunction): void {
  for (const [name, value] of API_SECURITY_HEADERS) {
    res.setHeader(name, value);
  }

  if (typeof res.writeHead === "function") {
    const origWriteHead = res.writeHead as (...args: unknown[]) => Response;
    let checked = false;
    res.writeHead = function wrappedWriteHead(this: Response, ...args: unknown[]): Response {
      if (!checked) {
        checked = true;
        if (!res.hasHeader("Cache-Control") && !hasCacheControlInWriteHeadArgs(args)) {
          res.setHeader("Cache-Control", DEFAULT_CACHE_CONTROL);
        }
      }
      return origWriteHead.apply(this, args);
    } as Response["writeHead"];
  } else if (typeof res.hasHeader === "function" && !res.hasHeader("Cache-Control")) {
    res.setHeader("Cache-Control", DEFAULT_CACHE_CONTROL);
  }

  next();
}
