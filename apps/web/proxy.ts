import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  PublishableKeyIdSchema,
  SupportEmbedFramePolicyResponseSchema,
} from "@aidevteam/contracts";
import { apiInternalUrl } from "./lib/api";
import { buildEmbedCsp, embedBaseSecurityHeaders, isEmbedPath } from "./lib/security-headers";

function embedNotFoundResponse(nonce: string): NextResponse {
  const headers = new Headers();
  for (const h of embedBaseSecurityHeaders) {
    headers.set(h.key, h.value);
  }
  headers.set("Content-Security-Policy", buildEmbedCsp([], nonce));
  headers.set("Cache-Control", "no-store");
  return new NextResponse("Not Found", { status: 404, headers });
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const requestHeaders = new Headers(request.headers);
  // Always strip internal embed headers so clients cannot spoof them on any route.
  requestHeaders.delete("x-embed-route");
  requestHeaders.delete("x-embed-allowed-origins");
  requestHeaders.delete("x-nonce");

  const pathname = request.nextUrl.pathname;
  if (!isEmbedPath(pathname)) {
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  const nonce = randomBytes(16).toString("base64url");
  if (pathname !== "/embed") {
    return embedNotFoundResponse(nonce);
  }

  const keyParam = request.nextUrl.searchParams.get("publishable_key_id") ?? "";
  if (!PublishableKeyIdSchema.safeParse(keyParam).success) {
    return embedNotFoundResponse(nonce);
  }

  let allowedOrigins: string[] | null = null;
  try {
    const policyUrl = `${apiInternalUrl()}/support/embed/frame-policy?publishable_key_id=${encodeURIComponent(keyParam)}`;
    const res = await fetch(policyUrl, { cache: "no-store" });
    if (res.ok) {
      const json: unknown = await res.json();
      const parsed = SupportEmbedFramePolicyResponseSchema.safeParse(json);
      if (parsed.success && parsed.data.allowed_origins.length > 0) {
        allowedOrigins = parsed.data.allowed_origins;
      }
    }
  } catch {
    allowedOrigins = null;
  }

  if (!allowedOrigins) {
    return embedNotFoundResponse(nonce);
  }

  const csp = buildEmbedCsp(allowedOrigins, nonce);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("content-security-policy", csp);
  requestHeaders.set("x-embed-route", "1");
  requestHeaders.set("x-embed-allowed-origins", JSON.stringify(allowedOrigins));

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
  for (const h of embedBaseSecurityHeaders) {
    response.headers.set(h.key, h.value);
  }
  response.headers.set("Content-Security-Policy", csp);
  response.headers.set("Cache-Control", "no-store");
  response.headers.delete("X-Frame-Options");
  return response;
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
};
