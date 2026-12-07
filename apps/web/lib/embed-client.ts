import {
  AllowedOriginSchema,
  SupportEmbedHostEventSchema,
  SupportEmbedInitMessageSchema,
  isOriginAllowed,
  type SupportEmbedHostEvent,
  type SupportEmbedInitMessage,
} from "@aidevteam/contracts";

export interface PostMessageLikeEvent {
  readonly origin: string;
  readonly source: unknown;
  readonly data: unknown;
}

export interface PostMessageTarget {
  postMessage(message: unknown, targetOrigin: string): void;
}

/**
 * Strictly validates an incoming `aidev-support:init` postMessage event inside /embed.
 * Rejects silently (returns null) unless:
 * - event.source === parentWindow (non-null)
 * - event.origin exactly matches allowedOrigins via isOriginAllowed
 * - event.data passes strict SupportEmbedInitMessageSchema
 * - publishable_key_id matches the key loaded for this /embed page
 */
export function parseEmbedInitEvent(
  event: PostMessageLikeEvent,
  parentWindow: unknown,
  expectedPublishableKeyId: string,
  allowedOrigins: readonly string[],
): SupportEmbedInitMessage | null {
  if (!parentWindow || event.source !== parentWindow) {
    return null;
  }
  if (!isOriginAllowed(event.origin, allowedOrigins)) {
    return null;
  }
  const parsed = SupportEmbedInitMessageSchema.safeParse(event.data);
  if (!parsed.success) {
    return null;
  }
  if (parsed.data.publishable_key_id !== expectedPublishableKeyId) {
    return null;
  }
  return parsed.data;
}

/**
 * Sends a strictly typed `ready` or `error` event from /embed to the verified parent origin.
 * Never uses `"*"` as targetOrigin and never includes tokens.
 */
export function postEmbedHostEvent(
  parentWindow: PostMessageTarget | null | undefined,
  targetOrigin: string,
  event: SupportEmbedHostEvent,
): boolean {
  if (!parentWindow) return false;
  if (!AllowedOriginSchema.safeParse(targetOrigin).success) return false;
  const parsed = SupportEmbedHostEventSchema.safeParse(event);
  if (!parsed.success) return false;
  parentWindow.postMessage(parsed.data, targetOrigin);
  return true;
}
