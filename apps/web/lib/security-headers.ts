import { AllowedOriginSchema } from "@aidevteam/contracts";

/**
 * Baseline security headers for every non-embed response.
 */
export const securityHeaders: ReadonlyArray<{ key: string; value: string }> = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
];

/**
 * Security headers applied by next.config.ts to /embed and /embed/*.
 * X-Frame-Options is omitted and dynamic CSP is injected per request by proxy.ts.
 */
export const embedBaseSecurityHeaders: ReadonlyArray<{ key: string; value: string }> = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

/**
 * Matches every path except /embed and /embed/... (paths like /embedded or /embed-foo still match).
 */
export const NON_EMBED_HEADERS_SOURCE = "/:path((?!embed(?:/|$)).*)";
export const EMBED_HEADERS_SOURCE = "/embed/:path*";

export function isEmbedPath(pathname: string): boolean {
  return pathname === "/embed" || pathname.startsWith("/embed/");
}

const SAFE_NONCE_RE = /^[A-Za-z0-9+/=_-]{16,128}$/;

/**
 * Builds a strict dynamic Content-Security-Policy header for /embed*.
 * Filters out any malformed, wildcard, path, userinfo, or whitespace-containing origins.
 * Falls back to `frame-ancestors 'none'` when no valid origins remain.
 * Never emits `'unsafe-inline'` or `'unsafe-eval'` for scripts.
 */
export function buildEmbedCsp(allowedOrigins: readonly string[], nonce?: string): string {
  const validOrigins: string[] = [];
  const seen = new Set<string>();

  for (const origin of allowedOrigins) {
    if (seen.has(origin)) continue;
    if (!AllowedOriginSchema.safeParse(origin).success) continue;
    seen.add(origin);
    validOrigins.push(origin);
  }

  const frameAncestors = validOrigins.length > 0 ? validOrigins.join(" ") : "'none'";
  const scriptSrc =
    nonce !== undefined && SAFE_NONCE_RE.test(nonce) ? `'self' 'nonce-${nonce}'` : "'self'";

  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self'",
    `frame-ancestors ${frameAncestors}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; ");
}
