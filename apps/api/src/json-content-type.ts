import type { NextFunction, Request, Response } from "express";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Explicit allowlist of routes that accept a non-JSON body, matched by exact HTTP method + path.
 * Keep this list minimal: every other write route with a body requires application/json.
 */
const NON_JSON_ALLOWLIST: ReadonlyArray<{
  readonly method: string;
  readonly path: string;
  readonly allowedMediaTypes: ReadonlySet<string>;
}> = [
  {
    method: "POST",
    path: "/auth/active-org",
    allowedMediaTypes: new Set(["application/x-www-form-urlencoded"]),
  },
];

function requestHasBody(req: Request): boolean {
  const te = req.headers["transfer-encoding"];
  if (typeof te === "string" && te.trim().length > 0) {
    return true;
  }
  const cl = req.headers["content-length"];
  if (typeof cl !== "string") return false;
  const trimmed = cl.trim();
  if (trimmed.length === 0) return false;
  if (/^\d+$/.test(trimmed)) return Number(trimmed) > 0;
  return true;
}

function parseMediaType(contentTypeHeader: string | string[] | undefined): string | null {
  if (typeof contentTypeHeader !== "string") return null;
  const semi = contentTypeHeader.indexOf(";");
  const mediaType = (semi >= 0 ? contentTypeHeader.slice(0, semi) : contentTypeHeader).trim().toLowerCase();
  return mediaType.length > 0 ? mediaType : null;
}

function isMediaTypeAllowed(method: string, path: string, mediaType: string | null): boolean {
  if (mediaType === null) return false;
  if (mediaType === "application/json") return true;
  for (const entry of NON_JSON_ALLOWLIST) {
    if (entry.method === method && entry.path === path && entry.allowedMediaTypes.has(mediaType)) {
      return true;
    }
  }
  return false;
}

/**
 * Enforces application/json Content-Type on write requests (POST/PUT/PATCH/DELETE) that carry a body.
 * Registered before Express body parsers so global express.urlencoded() cannot parse non-JSON payloads
 * on arbitrary API routes (F-05). Bodyless requests (e.g. POST /auth/logout) pass through untouched.
 */
export function jsonOnlyContentTypeMiddleware(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (!WRITE_METHODS.has(method) || !requestHasBody(req)) {
    next();
    return;
  }

  const mediaType = parseMediaType(req.headers["content-type"]);
  if (isMediaTypeAllowed(method, req.path, mediaType)) {
    next();
    return;
  }

  req.resume();
  res.status(415).json({ statusCode: 415, message: "unsupported_media_type" });
}
