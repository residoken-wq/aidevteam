import {
  SentryEventIdSchema,
  SupportProductConnectorConfigSchema,
  SupportSentryConnectorConfigPutSchema,
  SupportTicketEvidenceFetchRequestSchema,
  SupportTicketEvidenceLinkListResponseSchema,
  SupportTicketEvidenceLinkSchema,
  type Permission,
  type SupportEvidenceFetchStatus,
  type SupportProductConnectorConfig,
  type SupportTicketEvidenceLink,
  type SupportTicketEvidenceLinkListResponse,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { z } from "zod";
import { writeAudit } from "../../audit";
import type { AppConfig } from "../../config";
import { APP_CONFIG, DB_POOL, SENTRY_EVIDENCE_FETCH, SUPPORT_SECRET_RESOLVER } from "../../tokens";
import { parseOr422 } from "../../validation";
import type { SupportSecretResolverFn } from "../secret-resolver";
import {
  buildRedactedSentryEvidence,
  checkSentryScope,
  normalizeSentryEventId,
  SENTRY_ALLOWED_ORIGINS,
  SentryClientError,
  SentryHttpClient,
} from "./sentry-client";

const UuidSchema = z.string().uuid();

interface ConnectorConfigRow {
  id: string;
  product_id: string;
  product_env_id: string;
  provider: "sentry" | "posthog";
  enabled: boolean;
  api_base_url: string;
  provider_org_slug: string | null;
  provider_project_ref: string;
  provider_environment: string | null;
  read_token_secret_ref: string;
  created_at: Date;
  updated_at: Date;
}

interface EvidenceLinkRow {
  id: string;
  product_id: string;
  product_env_id: string;
  ticket_id: string;
  provider: "sentry" | "posthog";
  external_ref_id: string;
  external_url: string | null;
  summary_redacted: string | null;
  metadata_redacted: Record<string, unknown> | null;
  fetch_status: SupportEvidenceFetchStatus;
  last_error_code: string | null;
  fetched_by_user_id: string;
  fetched_by_github_user_id: string | number;
  fetched_at: Date;
  created_at: Date;
  updated_at: Date;
  inserted?: boolean;
}

interface TicketEvidenceSourceRow {
  id: string;
  product_id: string;
  product_env_id: string;
  evidence: Record<string, unknown> | null;
  evidence_consent: boolean;
}

const CONNECTOR_CONFIG_COLUMNS = `id, product_id, product_env_id, provider, enabled, api_base_url,
  provider_org_slug, provider_project_ref, provider_environment, read_token_secret_ref, created_at, updated_at`;

const EVIDENCE_LINK_COLUMNS = `id, product_id, product_env_id, ticket_id, provider, external_ref_id,
  external_url, summary_redacted, metadata_redacted, fetch_status, last_error_code,
  fetched_by_user_id, fetched_by_github_user_id, fetched_at, created_at, updated_at`;

const toConnectorConfigDto = (r: ConnectorConfigRow): SupportProductConnectorConfig =>
  SupportProductConnectorConfigSchema.parse({
    id: r.id,
    product_id: r.product_id,
    product_env_id: r.product_env_id,
    provider: r.provider,
    enabled: r.enabled,
    api_base_url: r.api_base_url,
    provider_org_slug: r.provider_org_slug,
    provider_project_ref: r.provider_project_ref,
    provider_environment: r.provider_environment,
    read_token_secret_ref: r.read_token_secret_ref,
    created_at: r.created_at.toISOString(),
    updated_at: r.updated_at.toISOString(),
  });

const toEvidenceLinkDto = (r: EvidenceLinkRow): SupportTicketEvidenceLink =>
  SupportTicketEvidenceLinkSchema.parse({
    id: r.id,
    product_id: r.product_id,
    product_env_id: r.product_env_id,
    ticket_id: r.ticket_id,
    provider: r.provider,
    external_ref_id: r.external_ref_id,
    external_url: r.external_url,
    summary_redacted: r.summary_redacted,
    metadata_redacted: r.metadata_redacted,
    fetch_status: r.fetch_status,
    last_error_code: r.last_error_code,
    fetched_by_user_id: r.fetched_by_user_id,
    fetched_by_github_user_id: Number(r.fetched_by_github_user_id),
    fetched_at: r.fetched_at.toISOString(),
    created_at: r.created_at.toISOString(),
    updated_at: r.updated_at.toISOString(),
  });

export interface SupportEvidenceActor {
  readonly userId: string;
  readonly githubUserId: number;
  readonly permissions: ReadonlySet<Permission>;
}

/**
 * Service for Sentry evidence connector config and ticket evidence linking (P8-06C).
 * Disabled unless SUPPORT_EVIDENCE_CONNECTORS_ENABLED=true.
 * Org scope comes strictly from session; cross-org/cross-product returns 404.
 * Audits contain IDs and outcome/error codes only (no URLs, tokens, summaries, or stacktraces).
 */
@Injectable()
export class SupportEvidenceService {
  private readonly sentryClient: SentryHttpClient;

  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SUPPORT_SECRET_RESOLVER) private readonly secretResolver: SupportSecretResolverFn,
    @Optional() @Inject(SENTRY_EVIDENCE_FETCH) fetchFn?: typeof fetch,
  ) {
    this.sentryClient = new SentryHttpClient({
      fetchFn: fetchFn ?? globalThis.fetch,
      allowedOrigins: SENTRY_ALLOWED_ORIGINS,
    });
  }

  private ensureEnabled(): void {
    if (!this.config.supportEvidenceConnectors?.enabled) {
      throw new NotFoundException({ statusCode: 404, message: "not_found" });
    }
  }

  async getSentryConnectorConfig(
    orgId: string,
    productId: string,
    envId: string,
  ): Promise<SupportProductConnectorConfig> {
    this.ensureEnabled();
    await this.requireProductEnvironment(orgId, productId, envId);

    const r = await this.pool.query<ConnectorConfigRow>(
      `SELECT ${CONNECTOR_CONFIG_COLUMNS}
         FROM support_product_connector_configs
        WHERE org_id = $1 AND product_id = $2 AND product_env_id = $3 AND provider = 'sentry'`,
      [orgId, productId, envId],
    );
    if (!r.rows[0]) {
      throw new NotFoundException({ statusCode: 404, message: "connector_not_configured" });
    }
    return toConnectorConfigDto(r.rows[0]);
  }

  async putSentryConnectorConfig(
    orgId: string,
    actor: { userId: string; githubUserId: number },
    productId: string,
    envId: string,
    rawBody: unknown,
  ): Promise<SupportProductConnectorConfig> {
    this.ensureEnabled();

    const parsed = SupportSentryConnectorConfigPutSchema.safeParse(rawBody);
    if (!parsed.success) {
      const secretLike = parsed.error.issues.some(
        (i) => (i as { params?: { problem?: string } }).params?.problem === "secret_like",
      );
      if (secretLike) {
        await writeAudit(this.pool, {
          action: "security.secret_like_rejected",
          orgId,
          actorUserId: actor.userId,
          actorGithubUserId: actor.githubUserId,
          targetType: "support_product_connector_config",
          metadata: {
            org_id: orgId,
            provider: "sentry",
            actor_github_user_id: actor.githubUserId,
            field: "read_token_secret_ref",
          },
        });
      }
    }
    const input = parseOr422(SupportSentryConnectorConfigPutSchema, rawBody);

    const env = await this.requireProductEnvironment(orgId, productId, envId);
    if (env.product_status === "archived") {
      throw new ConflictException({ statusCode: 409, message: "support_product_archived" });
    }

    const r = await this.pool.query<ConnectorConfigRow>(
      `INSERT INTO support_product_connector_configs (
         org_id, product_id, product_env_id, provider, enabled, api_base_url,
         provider_org_slug, provider_project_ref, provider_environment, read_token_secret_ref
       )
       VALUES ($1, $2, $3, 'sentry', $4, $5, $6, $7, $8, $9)
       ON CONFLICT (org_id, product_env_id, provider) DO UPDATE
         SET product_id = EXCLUDED.product_id,
             enabled = EXCLUDED.enabled,
             api_base_url = EXCLUDED.api_base_url,
             provider_org_slug = EXCLUDED.provider_org_slug,
             provider_project_ref = EXCLUDED.provider_project_ref,
             provider_environment = EXCLUDED.provider_environment,
             read_token_secret_ref = EXCLUDED.read_token_secret_ref,
             updated_at = now()
       RETURNING ${CONNECTOR_CONFIG_COLUMNS}`,
      [
        orgId,
        env.product_id,
        env.env_id,
        input.enabled,
        input.api_base_url,
        input.provider_org_slug,
        input.provider_project_ref,
        input.provider_environment,
        input.read_token_secret_ref,
      ],
    );
    const saved = r.rows[0]!;

    await writeAudit(this.pool, {
      action: "support_connector.configured",
      orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_product_connector_config",
      targetId: saved.id,
      metadata: {
        org_id: orgId,
        product_id: env.product_id,
        product_env_id: env.env_id,
        connector_config_id: saved.id,
        provider: "sentry",
        enabled: saved.enabled,
        actor_github_user_id: actor.githubUserId,
        outcome: "configured",
      },
    });

    return toConnectorConfigDto(saved);
  }

  async listTicketEvidenceLinks(
    orgId: string,
    actor: { userId: string; githubUserId: number },
    productId: string,
    ticketId: string,
  ): Promise<SupportTicketEvidenceLinkListResponse> {
    this.ensureEnabled();
    const ticket = await this.requireTicket(orgId, productId, ticketId);

    const r = await this.pool.query<EvidenceLinkRow>(
      `SELECT ${EVIDENCE_LINK_COLUMNS}
         FROM support_ticket_evidence_links
        WHERE org_id = $1 AND product_id = $2 AND ticket_id = $3
        ORDER BY created_at DESC, id DESC`,
      [orgId, ticket.product_id, ticket.id],
    );

    await writeAudit(this.pool, {
      action: "support_ticket.read",
      orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_ticket",
      targetId: ticket.id,
      metadata: {
        mode: "evidence_links",
        org_id: orgId,
        product_id: ticket.product_id,
        product_env_id: ticket.product_env_id,
        ticket_id: ticket.id,
        actor_github_user_id: actor.githubUserId,
        outcome: "ok",
        count: r.rows.length,
      },
    });

    return SupportTicketEvidenceLinkListResponseSchema.parse({
      items: r.rows.map(toEvidenceLinkDto),
    });
  }

  async fetchAndLinkTicketEvidence(
    orgId: string,
    actor: SupportEvidenceActor,
    productId: string,
    ticketId: string,
    rawBody: unknown,
  ): Promise<{ link: SupportTicketEvidenceLink; created: boolean }> {
    this.ensureEnabled();

    if (!actor.permissions.has("task:write")) {
      throw new ForbiddenException();
    }

    const input = parseOr422(SupportTicketEvidenceFetchRequestSchema, rawBody);
    const ticket = await this.requireTicket(orgId, productId, ticketId);

    if (ticket.evidence_consent !== true) {
      await this.auditFailure(
        orgId,
        actor,
        ticket,
        input.provider,
        input.provider === "posthog" ? input.external_ref_id : null,
        "rejected",
        "evidence_consent_required",
      );
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: "evidence_consent_required",
        issues: [
          {
            path: "evidence_consent",
            message: "evidence_consent must be true to fetch external evidence",
          },
        ],
      });
    }

    if (input.provider === "posthog") {
      return this.upsertEvidenceLinkAndAudit(orgId, actor, ticket, {
        provider: "posthog",
        externalRefId: input.external_ref_id,
        fetchStatus: "linked",
        lastErrorCode: null,
        externalUrl: input.external_url,
        summaryRedacted: null,
        metadataRedacted: { source: "user_pasted" },
      });
    }

    const rawEventId =
      ticket.evidence && typeof ticket.evidence === "object" && !Array.isArray(ticket.evidence)
        ? ticket.evidence.sentry_event_id
        : undefined;
    const parsedEventId = SentryEventIdSchema.safeParse(rawEventId);
    if (!parsedEventId.success) {
      await this.auditFailure(
        orgId,
        actor,
        ticket,
        "sentry",
        null,
        "rejected",
        "missing_or_invalid_sentry_event_id",
      );
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: "invalid_sentry_event_id",
        issues: [
          {
            path: "evidence.sentry_event_id",
            message: "ticket evidence does not contain a valid sentry_event_id",
          },
        ],
      });
    }
    const normalizedEventId = normalizeSentryEventId(parsedEventId.data);

    const cfgRes = await this.pool.query<ConnectorConfigRow>(
      `SELECT ${CONNECTOR_CONFIG_COLUMNS}
         FROM support_product_connector_configs
        WHERE org_id = $1 AND product_id = $2 AND product_env_id = $3 AND provider = 'sentry'`,
      [orgId, ticket.product_id, ticket.product_env_id],
    );
    const cfg = cfgRes.rows[0];
    if (!cfg || !cfg.enabled) {
      const code = !cfg ? "connector_not_configured" : "connector_disabled";
      await this.auditFailure(orgId, actor, ticket, "sentry", normalizedEventId, "rejected", code);
      throw new ConflictException({ statusCode: 409, message: code });
    }

    if (!cfg.provider_org_slug) {
      await this.auditFailure(
        orgId,
        actor,
        ticket,
        "sentry",
        normalizedEventId,
        "rejected",
        "connector_invalid_config",
      );
      throw new ConflictException({ statusCode: 409, message: "connector_invalid_config" });
    }

    // Resolve the read token only for this single request (never stored on `this` or logged).
    const token = this.secretResolver(cfg.read_token_secret_ref);
    if (token === null) {
      await this.auditFailure(
        orgId,
        actor,
        ticket,
        "sentry",
        normalizedEventId,
        "failed",
        "secret_unavailable",
      );
      throw new ServiceUnavailableException({
        statusCode: 503,
        message: "connector_secret_unavailable",
      });
    }

    const fetchOutcome = await this.fetchAndProcessSentryEvent(
      cfg,
      normalizedEventId,
      token,
    );

    return this.upsertEvidenceLinkAndAudit(orgId, actor, ticket, {
      provider: "sentry",
      externalRefId: normalizedEventId,
      ...fetchOutcome,
    });
  }

  private async upsertEvidenceLinkAndAudit(
    orgId: string,
    actor: SupportEvidenceActor,
    ticket: TicketEvidenceSourceRow,
    params: {
      provider: "sentry" | "posthog";
      externalRefId: string;
      fetchStatus: SupportEvidenceFetchStatus;
      lastErrorCode: string | null;
      externalUrl: string | null;
      summaryRedacted: string | null;
      metadataRedacted: Record<string, unknown> | null;
    },
  ): Promise<{ link: SupportTicketEvidenceLink; created: boolean }> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const ticketCheck = await client.query<{ id: string }>(
        `SELECT id FROM support_tickets
          WHERE org_id = $1 AND product_id = $2 AND id = $3
          FOR UPDATE`,
        [orgId, ticket.product_id, ticket.id],
      );
      if (!ticketCheck.rows[0]) {
        throw new NotFoundException();
      }

      const upsertRes = await client.query<EvidenceLinkRow>(
        `INSERT INTO support_ticket_evidence_links (
           org_id, product_id, product_env_id, ticket_id, provider, external_ref_id,
           external_url, summary_redacted, metadata_redacted, fetch_status, last_error_code,
           fetched_by_user_id, fetched_by_github_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13)
         ON CONFLICT (org_id, ticket_id, provider, external_ref_id) DO UPDATE
           SET product_id = EXCLUDED.product_id,
               product_env_id = EXCLUDED.product_env_id,
               external_url = EXCLUDED.external_url,
               summary_redacted = EXCLUDED.summary_redacted,
               metadata_redacted = EXCLUDED.metadata_redacted,
               fetch_status = EXCLUDED.fetch_status,
               last_error_code = EXCLUDED.last_error_code,
               fetched_by_user_id = EXCLUDED.fetched_by_user_id,
               fetched_by_github_user_id = EXCLUDED.fetched_by_github_user_id,
               fetched_at = now(),
               updated_at = now()
         RETURNING ${EVIDENCE_LINK_COLUMNS}, (xmax = 0) AS inserted`,
        [
          orgId,
          ticket.product_id,
          ticket.product_env_id,
          ticket.id,
          params.provider,
          params.externalRefId,
          params.externalUrl,
          params.summaryRedacted,
          params.metadataRedacted === null ? null : JSON.stringify(params.metadataRedacted),
          params.fetchStatus,
          params.lastErrorCode,
          actor.userId,
          actor.githubUserId,
        ],
      );
      const saved = upsertRes.rows[0]!;

      await writeAudit(client, {
        action: "support_ticket.evidence_linked",
        orgId,
        actorUserId: actor.userId,
        actorGithubUserId: actor.githubUserId,
        targetType: "support_ticket_evidence_link",
        targetId: saved.id,
        metadata: {
          org_id: orgId,
          product_id: ticket.product_id,
          product_env_id: ticket.product_env_id,
          ticket_id: ticket.id,
          evidence_link_id: saved.id,
          provider: params.provider,
          external_ref_id: params.externalRefId,
          actor_github_user_id: actor.githubUserId,
          outcome: saved.fetch_status,
          error_code: saved.last_error_code,
        },
      });

      await client.query("COMMIT");
      return {
        link: toEvidenceLinkDto(saved),
        created: Boolean(saved.inserted),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async fetchAndProcessSentryEvent(
    cfg: ConnectorConfigRow,
    normalizedEventId: string,
    token: string,
  ): Promise<{
    fetchStatus: SupportEvidenceFetchStatus;
    lastErrorCode: string | null;
    externalUrl: string | null;
    summaryRedacted: string | null;
    metadataRedacted: Record<string, unknown> | null;
  }> {
    try {
      const event = await this.sentryClient.fetchEvent({
        apiBaseUrl: cfg.api_base_url,
        orgSlug: cfg.provider_org_slug!,
        projectRef: cfg.provider_project_ref,
        eventId: normalizedEventId,
        token,
      });

      const scope = checkSentryScope(
        {
          providerProjectRef: cfg.provider_project_ref,
          providerEnvironment: cfg.provider_environment,
          expectedEventId: normalizedEventId,
        },
        event,
      );

      if (!scope.ok) {
        return {
          fetchStatus: "scope_mismatch",
          lastErrorCode: "scope_mismatch",
          externalUrl: null,
          summaryRedacted: null,
          metadataRedacted: null,
        };
      }

      const redacted = buildRedactedSentryEvidence(
        {
          apiBaseUrl: cfg.api_base_url,
          orgSlug: cfg.provider_org_slug!,
          normalizedEventId,
          environment: scope.environment,
        },
        event,
      );
      return {
        fetchStatus: "linked",
        lastErrorCode: null,
        externalUrl: redacted.externalUrl,
        summaryRedacted: redacted.summaryRedacted,
        metadataRedacted: redacted.metadataRedacted,
      };
    } catch (err) {
      if (err instanceof SentryClientError) {
        return {
          fetchStatus: err.code === "sentry_not_found" ? "not_found" : "failed",
          lastErrorCode: err.code,
          externalUrl: null,
          summaryRedacted: null,
          metadataRedacted: null,
        };
      }
      return {
        fetchStatus: "failed",
        lastErrorCode: "unexpected_error",
        externalUrl: null,
        summaryRedacted: null,
        metadataRedacted: null,
      };
    }
  }

  private async auditFailure(
    orgId: string,
    actor: SupportEvidenceActor,
    ticket: TicketEvidenceSourceRow,
    provider: "sentry" | "posthog",
    externalRefId: string | null,
    outcome: string,
    errorCode: string,
  ): Promise<void> {
    await writeAudit(this.pool, {
      action: "support_ticket.evidence_fetch_failed",
      orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_ticket",
      targetId: ticket.id,
      metadata: {
        org_id: orgId,
        product_id: ticket.product_id,
        product_env_id: ticket.product_env_id,
        ticket_id: ticket.id,
        evidence_link_id: null,
        provider,
        external_ref_id: externalRefId,
        actor_github_user_id: actor.githubUserId,
        outcome,
        error_code: errorCode,
      },
    });
  }

  private async requireProductEnvironment(
    orgId: string,
    productId: string,
    envId: string,
  ): Promise<{ env_id: string; product_id: string; product_status: string }> {
    if (!UuidSchema.safeParse(productId).success || !UuidSchema.safeParse(envId).success) {
      throw new NotFoundException();
    }
    const r = await this.pool.query<{
      env_id: string;
      product_id: string;
      product_status: string;
    }>(
      `SELECT e.id AS env_id, p.id AS product_id, p.status AS product_status
         FROM support_product_environments e
         JOIN support_products p ON p.id = e.product_id AND p.org_id = e.org_id
        WHERE e.org_id = $1 AND e.product_id = $2 AND e.id = $3`,
      [orgId, productId, envId],
    );
    if (!r.rows[0]) {
      throw new NotFoundException();
    }
    return r.rows[0];
  }

  private async requireTicket(
    orgId: string,
    productId: string,
    ticketId: string,
  ): Promise<TicketEvidenceSourceRow> {
    if (!UuidSchema.safeParse(productId).success || !UuidSchema.safeParse(ticketId).success) {
      throw new NotFoundException();
    }
    const r = await this.pool.query<TicketEvidenceSourceRow>(
      `SELECT t.id, t.product_id, t.product_env_id, t.evidence, t.evidence_consent
         FROM support_tickets t
         JOIN support_products p ON p.id = t.product_id AND p.org_id = t.org_id
        WHERE t.org_id = $1 AND t.product_id = $2 AND t.id = $3`,
      [orgId, productId, ticketId],
    );
    if (!r.rows[0]) {
      throw new NotFoundException();
    }
    return r.rows[0];
  }
}
