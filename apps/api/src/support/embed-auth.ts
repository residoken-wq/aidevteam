import type { SupportEnvironment } from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { type Logger, UnauthorizedException } from "@nestjs/common";
import { writeAudit } from "../audit";
import {
  DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP,
  DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY,
  DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV,
  DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_IP,
  DEFAULT_SUPPORT_RATE_LIMIT_WINDOW_SECONDS,
  type AppConfig,
} from "../config";
import { sha256 } from "../crypto";

export interface AuthenticatedSupportConversation {
  id: string;
  org_id: string;
  project_id: string;
  product_id: string;
  product_env_id: string;
  environment: SupportEnvironment;
  product_slug: string;
  anonymous: boolean;
  tenant_hash: string | null;
  subject_ref: string | null;
  release_version: string | null;
  release_version_unverified: boolean;
}

export function getSupportRateLimitSettings(config: AppConfig) {
  return (
    config.supportGateway?.rateLimit ?? {
      windowSeconds: DEFAULT_SUPPORT_RATE_LIMIT_WINDOW_SECONDS,
      handshakePerIp: DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP,
      handshakePerKey: DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY,
      messagePerIp: DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_IP,
      messagePerConversation: DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV,
    }
  );
}

export function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (typeof authorizationHeader !== "string") return null;
  const m = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  if (!m) return null;
  const token = m[1]!;
  if (token.length === 0 || token.length > 256) return null;
  return token;
}

export async function authenticateSupportConversation(
  pool: Pool,
  authorizationHeader: string | undefined,
): Promise<AuthenticatedSupportConversation> {
  const token = extractBearerToken(authorizationHeader);
  if (!token) {
    throw new UnauthorizedException({ statusCode: 401, message: "unauthorized" });
  }

  const tokenHash = sha256(token);
  const r = await pool.query<AuthenticatedSupportConversation>(
    `SELECT c.id, c.org_id, c.project_id, e.product_id, c.product_env_id,
            e.environment, p.product_slug, c.anonymous, c.tenant_hash, c.subject_ref,
            c.release_version, c.release_version_unverified
       FROM support_conversations c
       JOIN support_product_environments e ON e.id = c.product_env_id AND e.org_id = c.org_id
       JOIN support_products p ON p.id = e.product_id AND p.org_id = e.org_id
      WHERE c.token_hash = $1
        AND c.token_expires_at > now()
        AND c.status = 'open'
        AND p.status = 'active'`,
    [tokenHash],
  );
  if (!r.rows[0]) {
    throw new UnauthorizedException({ statusCode: 401, message: "unauthorized" });
  }
  return r.rows[0];
}

/**
 * Public, unauthenticated endpoint: an attacker controls how often this runs. The audit table is
 * append-only, so only org-attributable security rejections (origin, token, replay, tenant, inactive
 * product, anonymous ticket attempt) are audited. Rate-limited requests and requests not tied to any
 * org are logged only, so hammering the endpoint cannot grow the audit log without bound.
 */
export async function recordSupportEmbedRejection(
  pool: Pool,
  logger: Logger,
  orgId: string | null,
  reason: string,
  targetId: string | null,
): Promise<void> {
  logger.warn(`support_embed_rejected reason=${reason}`);
  if (orgId === null || reason.includes("rate_limited")) return;
  await writeAudit(pool, {
    action: "support.embed_rejected",
    orgId,
    targetType: "support_embed",
    targetId: targetId ? targetId.slice(0, 128) : null,
    metadata: { reason },
  });
}
