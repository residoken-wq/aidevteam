import { type NextRequest, type NextResponse } from "next/server";
import { proxyToApi, type ProxyContext } from "../../../lib/api-proxy";

export const dynamic = "force-dynamic";
export { MAX_PROXY_BODY_BYTES, UPSTREAM_TIMEOUT_MS } from "../../../lib/api-proxy";

export async function GET(req: NextRequest, context: ProxyContext): Promise<NextResponse> {
  return proxyToApi(req, context);
}

export async function POST(req: NextRequest, context: ProxyContext): Promise<NextResponse> {
  return proxyToApi(req, context);
}

export async function PUT(req: NextRequest, context: ProxyContext): Promise<NextResponse> {
  return proxyToApi(req, context);
}

export async function PATCH(req: NextRequest, context: ProxyContext): Promise<NextResponse> {
  return proxyToApi(req, context);
}

export async function DELETE(req: NextRequest, context: ProxyContext): Promise<NextResponse> {
  return proxyToApi(req, context);
}
