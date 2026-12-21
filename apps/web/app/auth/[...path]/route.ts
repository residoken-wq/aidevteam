import { type NextRequest, type NextResponse } from "next/server";
import { proxyToApi, type ProxyContext } from "../../../lib/api-proxy";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, context: ProxyContext): Promise<NextResponse> {
  return proxyToApi(req, context, "/auth");
}

export async function POST(req: NextRequest, context: ProxyContext): Promise<NextResponse> {
  return proxyToApi(req, context, "/auth");
}

export async function PUT(req: NextRequest, context: ProxyContext): Promise<NextResponse> {
  return proxyToApi(req, context, "/auth");
}

export async function PATCH(req: NextRequest, context: ProxyContext): Promise<NextResponse> {
  return proxyToApi(req, context, "/auth");
}

export async function DELETE(req: NextRequest, context: ProxyContext): Promise<NextResponse> {
  return proxyToApi(req, context, "/auth");
}
