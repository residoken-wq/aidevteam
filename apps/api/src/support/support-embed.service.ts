import {
  AllowedOriginSchema,
  DEFAULT_CLOCK_SKEW_SECONDS,
  SUPPORT_CONVERSATION_HISTORY_LIMIT,
  SUPPORT_CONVERSATION_TTL_SECONDS,
  SUPPORT_MESSAGE_MAX_CHARS,
  SupportEmbedFramePolicyQuerySchema,
  SupportEmbedHandshakeRequestSchema,
  SupportEmbedMessageCreateSchema,
  SupportEmbedMessageListQuerySchema,
  isOriginAllowed,
  isSdkVersionSupported,
  redact,
  resolveReleaseVersion,
  type SupportEmbedFramePolicyResponse,
  type SupportEmbedHandshakeResponse,
  type SupportEmbedMessage,
  type SupportEmbedMessageCreateResponse,
  type SupportEmbedMessageListResponse,
  type SupportEnvironment,
  type SupportProductStatus,
} from "@aidevteam/contracts";
import { verifyIdentityToken } from "@aidevteam/contracts/dist/support-identity";
import type { Pool, PoolClient } from "@aidevteam/db";
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { writeAudit } from "../audit";
import {
  DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP,
  DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY,
  DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV,
  DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_IP,
  DEFAULT_SUPPORT_RATE_LIMIT_WINDOW_SECONDS,
  type AppConfig,
} from "../config";
import { randomToken, sha256 } from "../crypto";
import { RateLimitService } from "../rate-limit";
import { APP_CONFIG, DB_POOL, SUPPORT_SECRET_RESOLVER } from "../tokens";
import type { SupportSecretResolverFn } from "./secret-resolver";

export const SUPPORT_FIXED_SYSTEM_REPLY =
  "Đã nhận, cảm ơn bạn đã liên hệ. Hệ thống hiện chỉ tiếp nhận hội thoại cơ bản (chưa bật trả lời tự động AI hay tạo phiếu báo lỗi).";

const EXPIRED_NONCE_CLEANUP_LIMIT = 100;

interface RegistryEnvLookupRow {
  env_id: string;
  org_id: string;
  project_id: string;
  product_id: string;
  product_slug: string;
  product_status: SupportProductStatus;
  environment: SupportEnvironment;
  allowed_origins: string[];
  identity_verification_secret_ref: string;
}

interface ConversationAuthRow {
  id: string;
  org_id: string;
  project_id: string;
  product_env_id: string;
}

interface MessageRow {
  id: string;
  role: SupportEmbedMessage["role"];
  body: string;
  created_at: Date;
}

interface FramePolicyLookupRow {
  allowed_origins: string[];
  product_status: SupportProductStatus;
  project_archived_at: Date | null;
}

export type FramePolicyResult =
  | { kind: "rate_limited"; retryAfterSeconds: number }
  | { kind: "ok"; body: SupportEmbedFramePolicyResponse };

export type HandshakeResult =
  | { kind: "rate_limited"; retryAfterSeconds: number }
  | { kind: "ok"; body: SupportEmbedHandshakeResponse };

export type PostMessageResult =
  | { kind: "rate_limited"; retryAfterSeconds: number }
  | { kind: "ok"; body: SupportEmbedMessageCreateResponse };

export type ListMessagesResult =
  | { kind: "rate_limited"; retryAfterSeconds: number }
  | { kind: "ok"; body: SupportEmbedMessageListResponse };

const toMessageDto = (r: MessageRow): SupportEmbedMessage => ({
  id: r.id,
  role: r.role,
  body: r.body,
  created_at: r.created_at.toISOString(),
});

function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (typeof authorizationHeader !== "string") return null;
  const m = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  if (!m) return null;
  const token = m[1]!;
  if (token.length === 0 || token.length > 256) return null;
  return token;
}

@Injectable()
export class SupportEmbedService {
  private readonly logger = new Logger(SupportEmbedService.name);

  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly rateLimit: RateLimitService,
    @Inject(SUPPORT_SECRET_RESOLVER) private readonly resolveSecret: SupportSecretResolverFn,
  ) {}

  private rateLimitSettings() {
    return (
      this.config.supportGateway?.rateLimit ?? {
        windowSeconds: DEFAULT_SUPPORT_RATE_LIMIT_WINDOW_SECONDS,
        handshakePerIp: DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP,
        handshakePerKey: DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY,
        messagePerIp: DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_IP,
        messagePerConversation: DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV,
      }
    );
  }

  /**
   * Public frame policy for the /embed page. Called server-side by the web proxy, so req.ip is the
   * web server, not the end user: an IP bucket would be shared by every visitor. Rate limit per
   * publishable key instead (keys are high-entropy; unknown keys get the same 404 as disabled ones).
   */
  async framePolicy(rawQuery: unknown): Promise<FramePolicyResult> {
    const parsedQuery = SupportEmbedFramePolicyQuerySchema.safeParse(rawQuery);
    if (!parsedQuery.success) {
      throw new NotFoundException({ statusCode: 404, message: "not_found" });
    }

    const rl = this.rateLimitSettings();
    const keyLimit = await this.rateLimit.hit(
      { scope: "support.frame_policy.key", limit: rl.handshakePerKey, windowSeconds: rl.windowSeconds },
      parsedQuery.data.publishable_key_id,
    );
    if (!keyLimit.allowed) {
      await this.recordRejection(null, "frame_policy_rate_limited_key", null);
      return { kind: "rate_limited", retryAfterSeconds: keyLimit.retryAfterSeconds };
    }

    const res = await this.pool.query<FramePolicyLookupRow>(
      `SELECT e.allowed_origins, p.status AS product_status, pr.archived_at AS project_archived_at
         FROM support_product_environments e
         JOIN support_products p ON p.id = e.product_id AND p.org_id = e.org_id
         JOIN projects pr ON pr.id = p.project_id AND pr.org_id = p.org_id
        WHERE e.publishable_key_id = $1`,
      [parsedQuery.data.publishable_key_id],
    );
    const row = res.rows[0];
    if (!row || row.product_status !== "active" || row.project_archived_at !== null) {
      throw new NotFoundException({ statusCode: 404, message: "not_found" });
    }

    const validOrigins = row.allowed_origins.filter((o) => AllowedOriginSchema.safeParse(o).success);
    if (validOrigins.length === 0) {
      throw new NotFoundException({ statusCode: 404, message: "not_found" });
    }

    return {
      kind: "ok",
      body: { allowed_origins: validOrigins },
    };
  }

  async handshake(rawBody: unknown, clientIp: string): Promise<HandshakeResult> {
    const rl = this.rateLimitSettings();

    // Step 1a: IP rate limit
    const ipLimit = await this.rateLimit.hit(
      { scope: "support.handshake.ip", limit: rl.handshakePerIp, windowSeconds: rl.windowSeconds },
      clientIp,
    );
    if (!ipLimit.allowed) {
      await this.recordRejection(null, "rate_limited_ip", null);
      return { kind: "rate_limited", retryAfterSeconds: ipLimit.retryAfterSeconds };
    }

    const parsedBody = SupportEmbedHandshakeRequestSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      await this.recordRejection(null, "invalid_body", null);
      throw new BadRequestException({ statusCode: 400, message: "invalid_request" });
    }
    const input = parsedBody.data;

    // Step 1b: publishable_key_id rate limit
    const keyLimit = await this.rateLimit.hit(
      { scope: "support.handshake.key", limit: rl.handshakePerKey, windowSeconds: rl.windowSeconds },
      input.publishable_key_id,
    );
    if (!keyLimit.allowed) {
      await this.recordRejection(null, "rate_limited_key", input.publishable_key_id);
      return { kind: "rate_limited", retryAfterSeconds: keyLimit.retryAfterSeconds };
    }

    // Step 2: publishable_key_id exists & product is active (generic 404 otherwise)
    const envRes = await this.pool.query<RegistryEnvLookupRow>(
      `SELECT e.id AS env_id, e.org_id, p.project_id, p.id AS product_id, p.product_slug,
              p.status AS product_status, e.environment, e.allowed_origins, e.identity_verification_secret_ref
         FROM support_product_environments e
         JOIN support_products p ON p.id = e.product_id AND p.org_id = e.org_id
        WHERE e.publishable_key_id = $1`,
      [input.publishable_key_id],
    );
    const registry = envRes.rows[0];
    if (!registry || registry.product_status !== "active") {
      await this.recordRejection(
        registry?.org_id ?? null,
        registry ? "product_inactive" : "unknown_publishable_key",
        input.publishable_key_id,
      );
      throw new NotFoundException({ statusCode: 404, message: "not_found" });
    }

    // Step 3: SDK version supported
    if (!isSdkVersionSupported(input.sdk_version)) {
      await this.recordRejection(registry.org_id, "unsupported_sdk_version", registry.env_id);
      throw new BadRequestException({ statusCode: 400, message: "invalid_request" });
    }

    // Step 4: host_origin allowed (defense-in-depth; frame-ancestors CSP enforces browser origin in P8-02B)
    if (!isOriginAllowed(input.host_origin, registry.allowed_origins)) {
      await this.recordRejection(registry.org_id, "origin_not_allowed", registry.env_id);
      throw new ForbiddenException({ statusCode: 403, message: "unauthorized" });
    }

    // Step 5: verify optional identity token & record nonce atomically
    let verifiedClaims: { sub: string; tenant: string; exp: number; nonce: string } | null = null;
    if (input.identity_token !== undefined) {
      const secret = this.resolveSecret(registry.identity_verification_secret_ref);
      if (secret === null) {
        await this.recordRejection(registry.org_id, "secret_ref_unavailable", registry.env_id);
        throw new UnauthorizedException({ statusCode: 401, message: "unauthorized" });
      }

      const nowSeconds = Math.floor(Date.now() / 1000);
      const verification = verifyIdentityToken(input.identity_token, {
        secret,
        now: nowSeconds,
        expectedProduct: registry.product_slug,
        expectedEnv: registry.environment,
        clockSkewSec: DEFAULT_CLOCK_SKEW_SECONDS,
      });
      if (!verification.ok) {
        await this.recordRejection(registry.org_id, `token_${verification.reason}`, registry.env_id);
        throw new UnauthorizedException({ statusCode: 401, message: "unauthorized" });
      }

      const claims = verification.claims;
      const nonceExpiresAt = new Date((claims.exp + DEFAULT_CLOCK_SKEW_SECONDS) * 1000);
      const nonceInsert = await this.pool.query<{ nonce: string }>(
        `INSERT INTO support_token_nonces (org_id, product_env_id, nonce, expires_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (product_env_id, nonce) DO NOTHING
         RETURNING nonce`,
        [registry.org_id, registry.env_id, claims.nonce, nonceExpiresAt],
      );
      if (nonceInsert.rowCount === 0) {
        await this.recordRejection(registry.org_id, "replayed_nonce", registry.env_id);
        throw new UnauthorizedException({ statusCode: 401, message: "unauthorized" });
      }

      // Bounded cleanup of expired nonces on handshake
      await this.pool.query(
        `DELETE FROM support_token_nonces
          WHERE ctid IN (
            SELECT ctid FROM support_token_nonces
             WHERE expires_at < now()
             LIMIT $1
          )`,
        [EXPIRED_NONCE_CLEANUP_LIMIT],
      );

      verifiedClaims = {
        sub: claims.sub,
        tenant: claims.tenant,
        exp: claims.exp,
        nonce: claims.nonce,
      };
    }

    // Resolve release_version against registered releases for this environment
    const releasesRes = await this.pool.query<{ release_version: string }>(
      `SELECT release_version
         FROM support_product_releases
        WHERE org_id = $1 AND product_env_id = $2`,
      [registry.org_id, registry.env_id],
    );
    const resolvedRelease = resolveReleaseVersion(input.release_version ?? null, releasesRes.rows);

    const conversationToken = randomToken();
    const tokenHash = sha256(conversationToken);
    const tokenExpiresAt = new Date(Date.now() + SUPPORT_CONVERSATION_TTL_SECONDS * 1000);

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      if (verifiedClaims !== null) {
        // Ensure tenant record exists and is not blocked
        await client.query(
          `INSERT INTO support_tenants (org_id, product_id, external_tenant_ref)
           VALUES ($1, $2, $3)
           ON CONFLICT (product_id, external_tenant_ref) DO NOTHING`,
          [registry.org_id, registry.product_id, verifiedClaims.tenant],
        );
        const tenantRow = await client.query<{ status: "active" | "blocked" }>(
          `SELECT status
             FROM support_tenants
            WHERE org_id = $1 AND product_id = $2 AND external_tenant_ref = $3`,
          [registry.org_id, registry.product_id, verifiedClaims.tenant],
        );
        if (tenantRow.rows[0]?.status === "blocked") {
          await client.query("ROLLBACK");
          await this.recordRejection(registry.org_id, "tenant_blocked", registry.env_id);
          throw new ForbiddenException({ statusCode: 403, message: "unauthorized" });
        }

        // Conversation continuity: resume latest open conversation for exact (org, product_env, tenant_hash, sub)
        const existingConv = await client.query<{ id: string }>(
          `SELECT id
             FROM support_conversations
            WHERE org_id = $1
              AND product_env_id = $2
              AND anonymous = false
              AND tenant_hash = $3
              AND subject_ref = $4
              AND status = 'open'
            ORDER BY updated_at DESC, created_at DESC, id DESC
            LIMIT 1
            FOR UPDATE`,
          [registry.org_id, registry.env_id, verifiedClaims.tenant, verifiedClaims.sub],
        );

        let conversationId: string;
        let messages: SupportEmbedMessage[] = [];

        if (existingConv.rows[0]) {
          conversationId = existingConv.rows[0].id;
          await client.query(
            `UPDATE support_conversations
                SET token_hash = $3,
                    token_expires_at = $4,
                    release_version = $5,
                    release_version_unverified = $6,
                    sdk_version = $7,
                    updated_at = now()
              WHERE org_id = $1 AND id = $2`,
            [
              registry.org_id,
              conversationId,
              tokenHash,
              tokenExpiresAt,
              resolvedRelease.release_version,
              !resolvedRelease.verified,
              input.sdk_version,
            ],
          );

          const msgRes = await client.query<MessageRow>(
            `SELECT id, role, body, created_at
               FROM (
                 SELECT id, role, body, created_at
                   FROM support_messages
                  WHERE org_id = $1 AND conversation_id = $2
                  ORDER BY created_at DESC, id DESC
                  LIMIT $3
               ) recent
              ORDER BY created_at ASC, id ASC`,
            [registry.org_id, conversationId, SUPPORT_CONVERSATION_HISTORY_LIMIT],
          );
          messages = msgRes.rows.map(toMessageDto);
        } else {
          const insertedConv = await client.query<{ id: string }>(
            `INSERT INTO support_conversations (
               org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous,
               release_version, release_version_unverified, sdk_version, token_hash, token_expires_at, status
             )
             VALUES ($1, $2, $3, $4, $5, false, $6, $7, $8, $9, $10, 'open')
             RETURNING id`,
            [
              registry.org_id,
              registry.project_id,
              registry.env_id,
              verifiedClaims.tenant,
              verifiedClaims.sub,
              resolvedRelease.release_version,
              !resolvedRelease.verified,
              input.sdk_version,
              tokenHash,
              tokenExpiresAt,
            ],
          );
          conversationId = insertedConv.rows[0]!.id;
        }

        await client.query("COMMIT");
        return {
          kind: "ok",
          body: {
            conversation_id: conversationId,
            conversation_token: conversationToken,
            expires_at: tokenExpiresAt.toISOString(),
            anonymous: false,
            product_slug: registry.product_slug,
            environment: registry.environment,
            release_version: resolvedRelease.release_version,
            release_version_unverified: !resolvedRelease.verified,
            messages,
          },
        };
      }

      // Anonymous: always create a fresh conversation with no history
      const insertedAnon = await client.query<{ id: string }>(
        `INSERT INTO support_conversations (
           org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous,
           release_version, release_version_unverified, sdk_version, token_hash, token_expires_at, status
         )
         VALUES ($1, $2, $3, NULL, NULL, true, $4, $5, $6, $7, $8, 'open')
         RETURNING id`,
        [
          registry.org_id,
          registry.project_id,
          registry.env_id,
          resolvedRelease.release_version,
          !resolvedRelease.verified,
          input.sdk_version,
          tokenHash,
          tokenExpiresAt,
        ],
      );

      await client.query("COMMIT");
      return {
        kind: "ok",
        body: {
          conversation_id: insertedAnon.rows[0]!.id,
          conversation_token: conversationToken,
          expires_at: tokenExpiresAt.toISOString(),
          anonymous: true,
          product_slug: registry.product_slug,
          environment: registry.environment,
          release_version: resolvedRelease.release_version,
          release_version_unverified: !resolvedRelease.verified,
          messages: [],
        },
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async postMessage(
    authorizationHeader: string | undefined,
    rawBody: unknown,
    clientIp: string,
  ): Promise<PostMessageResult> {
    const rl = this.rateLimitSettings();

    const ipLimit = await this.rateLimit.hit(
      { scope: "support.message.ip", limit: rl.messagePerIp, windowSeconds: rl.windowSeconds },
      clientIp,
    );
    if (!ipLimit.allowed) {
      await this.recordRejection(null, "message_rate_limited_ip", null);
      return { kind: "rate_limited", retryAfterSeconds: ipLimit.retryAfterSeconds };
    }

    const conv = await this.authenticateConversation(authorizationHeader);

    const convLimit = await this.rateLimit.hit(
      {
        scope: "support.message.conv",
        limit: rl.messagePerConversation,
        windowSeconds: rl.windowSeconds,
      },
      conv.id,
    );
    if (!convLimit.allowed) {
      await this.recordRejection(conv.org_id, "message_rate_limited_conv", conv.id);
      return { kind: "rate_limited", retryAfterSeconds: convLimit.retryAfterSeconds };
    }

    const parsedBody = SupportEmbedMessageCreateSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      throw new BadRequestException({ statusCode: 400, message: "invalid_request" });
    }

    const sanitizedBody = redact(parsedBody.data.body).slice(0, SUPPORT_MESSAGE_MAX_CHARS);
    if (sanitizedBody.length === 0) {
      throw new BadRequestException({ statusCode: 400, message: "invalid_request" });
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const userMsg = await this.insertMessage(client, conv.org_id, conv.id, "end_user", sanitizedBody);
      // Ensure system reply sorts strictly after the user message even within the same transaction.
      const systemCreatedAt = new Date(userMsg.created_at.getTime() + 1);
      const systemMsg = await this.insertMessage(
        client,
        conv.org_id,
        conv.id,
        "system",
        SUPPORT_FIXED_SYSTEM_REPLY,
        systemCreatedAt,
      );
      await client.query(
        "UPDATE support_conversations SET updated_at = now() WHERE org_id = $1 AND id = $2",
        [conv.org_id, conv.id],
      );
      await client.query("COMMIT");

      return {
        kind: "ok",
        body: {
          conversation_id: conv.id,
          user_message: toMessageDto(userMsg),
          system_message: toMessageDto(systemMsg),
        },
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listMessages(
    authorizationHeader: string | undefined,
    rawQuery: unknown,
    clientIp: string,
  ): Promise<ListMessagesResult> {
    const rl = this.rateLimitSettings();

    const ipLimit = await this.rateLimit.hit(
      { scope: "support.message.ip", limit: rl.messagePerIp, windowSeconds: rl.windowSeconds },
      clientIp,
    );
    if (!ipLimit.allowed) {
      await this.recordRejection(null, "message_list_rate_limited_ip", null);
      return { kind: "rate_limited", retryAfterSeconds: ipLimit.retryAfterSeconds };
    }

    const conv = await this.authenticateConversation(authorizationHeader);
    const parsedQuery = SupportEmbedMessageListQuerySchema.safeParse(rawQuery);
    if (!parsedQuery.success) {
      throw new BadRequestException({ statusCode: 400, message: "invalid_request" });
    }

    const r = await this.pool.query<MessageRow>(
      `SELECT id, role, body, created_at
         FROM (
           SELECT id, role, body, created_at
             FROM support_messages
            WHERE org_id = $1 AND conversation_id = $2
            ORDER BY created_at DESC, id DESC
            LIMIT $3
         ) recent
        ORDER BY created_at ASC, id ASC`,
      [conv.org_id, conv.id, parsedQuery.data.limit],
    );

    return {
      kind: "ok",
      body: {
        conversation_id: conv.id,
        items: r.rows.map(toMessageDto),
      },
    };
  }

  private async authenticateConversation(authorizationHeader: string | undefined): Promise<ConversationAuthRow> {
    const token = extractBearerToken(authorizationHeader);
    if (!token) {
      throw new UnauthorizedException({ statusCode: 401, message: "unauthorized" });
    }

    const tokenHash = sha256(token);
    const r = await this.pool.query<ConversationAuthRow>(
      `SELECT c.id, c.org_id, c.project_id, c.product_env_id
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

  private async insertMessage(
    client: PoolClient,
    orgId: string,
    conversationId: string,
    role: SupportEmbedMessage["role"],
    body: string,
    createdAt?: Date,
  ): Promise<MessageRow> {
    const r = createdAt
      ? await client.query<MessageRow>(
          `INSERT INTO support_messages (conversation_id, org_id, role, body, created_at)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, role, body, created_at`,
          [conversationId, orgId, role, body, createdAt],
        )
      : await client.query<MessageRow>(
          `INSERT INTO support_messages (conversation_id, org_id, role, body)
           VALUES ($1, $2, $3, $4)
           RETURNING id, role, body, created_at`,
          [conversationId, orgId, role, body],
        );
    return r.rows[0]!;
  }

  /**
   * Public, unauthenticated endpoint: an attacker controls how often this runs. The audit table is
   * append-only, so only org-attributable security rejections (origin, token, replay, tenant, inactive
   * product) are audited. Rate-limited requests and requests not tied to any org are logged only, so
   * hammering the endpoint cannot grow the audit log without bound.
   */
  private async recordRejection(
    orgId: string | null,
    reason: string,
    targetId: string | null,
  ): Promise<void> {
    this.logger.warn(`support_embed_rejected reason=${reason}`);
    if (orgId === null || reason.includes("rate_limited")) return;
    await writeAudit(this.pool, {
      action: "support.embed_rejected",
      orgId,
      targetType: "support_embed",
      targetId: targetId ? targetId.slice(0, 128) : null,
      metadata: { reason },
    });
  }
}
