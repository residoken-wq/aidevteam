import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import {
  PublishableKeyIdSchema,
  SupportAllowedOriginsSchema,
  SupportEmbedFramePolicyResponseSchema,
} from "@aidevteam/contracts";
import { apiInternalUrl } from "../../lib/api";
import { EmbedChatClient } from "./embed-chat-client";

export const dynamic = "force-dynamic";

interface EmbedPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

async function loadAllowedOrigins(publishableKeyId: string): Promise<string[] | null> {
  const reqHeaders = await headers();
  const fromProxy = reqHeaders.get("x-embed-allowed-origins");
  if (fromProxy) {
    try {
      const parsed = SupportAllowedOriginsSchema.safeParse(JSON.parse(fromProxy));
      if (parsed.success) return parsed.data;
    } catch {
      return null;
    }
  }

  try {
    const res = await fetch(
      `${apiInternalUrl()}/support/embed/frame-policy?publishable_key_id=${encodeURIComponent(publishableKeyId)}`,
      { cache: "no-store" },
    );
    if (!res.ok) return null;
    const json: unknown = await res.json();
    const parsed = SupportEmbedFramePolicyResponseSchema.safeParse(json);
    return parsed.success ? parsed.data.allowed_origins : null;
  } catch {
    return null;
  }
}

export default async function EmbedPage({ searchParams }: EmbedPageProps) {
  await connection();
  const params = await searchParams;
  const rawKey = params.publishable_key_id;
  const publishableKeyId = typeof rawKey === "string" ? rawKey : "";

  if (!PublishableKeyIdSchema.safeParse(publishableKeyId).success) {
    notFound();
  }

  const allowedOrigins = await loadAllowedOrigins(publishableKeyId);
  if (!allowedOrigins || allowedOrigins.length === 0) {
    notFound();
  }

  return (
    <EmbedChatClient
      publishableKeyId={publishableKeyId}
      allowedOrigins={allowedOrigins}
    />
  );
}
