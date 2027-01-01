import {
  applyHumanSeverityOverride,
  buildSupportSuggestionBundle,
  canonicalStatusFeedbackDraftSha256,
  computeTicketSla,
  DEFAULT_SUPPORT_SLA_TARGETS,
  draftStatusFeedback,
  isHotfixEligibleSeverity,
  redactDeep,
  resolveReleaseVersion,
  SUPPORT_DUPLICATE_BACKLINKS_MAX,
  SUPPORT_DUPLICATE_MAX_TICKETS,
  SUPPORT_FIX_VERIFICATION_ELIGIBLE_RELEASES_LIMIT,
  SUPPORT_FIX_VERIFICATION_REASON_MAX_CHARS,
  SUPPORT_TICKET_DESCRIPTION_MAX_CHARS,
  SUPPORT_TICKET_EVIDENCE_MAX_BYTES,
  SUPPORT_TICKET_STATUS_CHANGE_REASON_MAX_CHARS,
  SUPPORT_TICKET_TITLE_MAX_CHARS,
  SupportAdminTicketDetailSchema,
  SupportAdminTicketListQuerySchema,
  SupportEmbedTicketListQuerySchema,
  SUPPORT_SECURITY_SEVERITY_FLOOR,
  SupportTicketCreateSchema,
  SupportTicketDuplicateLinkPutSchema,
  SupportTicketDuplicateLinkResponseSchema,
  SupportTicketDuplicateUnlinkResponseSchema,
  SupportTicketFixVerificationCreateResponseSchema,
  SupportTicketFixVerificationCreateSchema,
  SupportTicketFixVerificationGetResponseSchema,
  SupportTicketFixVerificationRecordSchema,
  SupportTicketHotfixLinkCreateSchema,
  SupportTicketHotfixLinkResponseSchema,
  SupportTicketHotfixUnlinkResponseSchema,
  SupportTicketSeverityDecisionCreateSchema,
  SupportTicketSeverityDecisionResponseSchema,
  SupportTicketSeverityDecisionSchema,
  SupportTicketStatusChangeResponseSchema,
  SupportTicketStatusChangeSchema,
  SupportTicketStatusFeedbackPublishBodySchema,
  SupportTicketStatusFeedbackPublishResponseSchema,
  SupportTicketStatusFeedbackQuerySchema,
  SupportTicketStatusFeedbackResponseSchema,
  SupportTicketSuggestionsResponseSchema,
  SupportTicketTaskCreateResponseSchema,
  SupportTicketTaskCreateSchema,
  triageSupportReport,
  truncateDuplicateTitle,
  type DraftStatusFeedbackInput,
  type Permission,
  type SupportAdminTicket,
  type SupportAdminTicketDetail,
  type SupportAdminTicketListResponse,
  type SupportEmbedTicket,
  type SupportEmbedTicketListResponse,
  type SupportEnvironment,
  type SupportFeedbackLocale,
  type SupportFeedbackReleaseEvidence,
  type SupportFeedbackVerificationEvidence,
  type SupportFeedbackVerificationMethod,
  type SupportFixVerificationInvalidReason,
  type SupportFixVerificationOutcome,
  type SupportSeverity,
  type SupportSuggestionBundleOutput,
  type SupportTaskBridgeRole,
  type SupportTicketDuplicateLinkResponse,
  type SupportTicketDuplicateSummary,
  type SupportTicketDuplicateUnlinkResponse,
  type SupportTicketEligibleRelease,
  type SupportTicketFixVerificationCreateResponse,
  type SupportTicketFixVerificationGetResponse,
  type SupportTicketFixVerificationRecord,
  type SupportTicketHotfixLinkResponse,
  type SupportTicketHotfixSeverity,
  type SupportTicketHotfixState,
  type SupportTicketHotfixUnlinkResponse,
  type SupportTicketKind,
  type SupportTicketSeverityDecision,
  type SupportTicketSeverityDecisionResponse,
  type SupportTicketStatus,
  type SupportTicketStatusChangeResponse,
  type SupportTicketStatusFeedbackPublishResponse,
  type SupportTicketStatusFeedbackResponse,
  type SupportTicketSuggestionsResponse,
  type SupportTicketTaskCreateResponse,
} from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { z } from "zod";
import { writeAudit } from "../../audit";
import type { AppConfig } from "../../config";
import { RateLimitService } from "../../rate-limit";
import { verifyProjectScope } from "../../rbac/project-scope";
import { createTaskInTx } from "../../tasks/task-create";
import { APP_CONFIG, DB_POOL } from "../../tokens";
import { parseOr422 } from "../../validation";
import {
  authenticateSupportConversation,
  getSupportRateLimitSettings,
  recordSupportEmbedRejection,
} from "../embed-auth";

const UuidSchema = z.string().uuid();

type Queryable = Pool | PoolClient;

interface SeverityDecisionRow {
  suggested_severity: SupportSeverity;
  selected_severity: SupportSeverity;
  overridden: boolean;
  reason: string;
  decided_by_github_user_id: string | number;
  created_at: Date;
}

const toSeverityDecisionDto = (r: SeverityDecisionRow): SupportTicketSeverityDecision =>
  SupportTicketSeverityDecisionSchema.parse({
    suggested: r.suggested_severity,
    selected: r.selected_severity,
    overridden: r.overridden,
    reason: r.reason,
    sla_targets: { ...DEFAULT_SUPPORT_SLA_TARGETS[r.selected_severity] },
    hotfix_eligible: isHotfixEligibleSeverity(r.selected_severity),
    decided_by_github_user_id: Number(r.decided_by_github_user_id),
    decided_at: r.created_at.toISOString(),
  });

interface TicketRow {
  id: string;
  project_id: string;
  product_id: string;
  product_env_id: string;
  environment: SupportEnvironment;
  conversation_id: string;
  tenant_hash: string;
  end_user_ref: string;
  release_version: string | null;
  release_version_unverified: boolean;
  kind: SupportTicketKind;
  title: string;
  description: string;
  evidence: Record<string, unknown> | null;
  evidence_consent: boolean;
  consent_at: Date | null;
  status: SupportTicketStatus;
  created_at: Date;
}

interface AdminTicketRow extends TicketRow {
  closed_at: Date | null;
  db_now: Date;
  decided_severity: SupportSeverity | null;
  response_timestamps: readonly string[];
  hotfix_incident_id: string | null;
  hotfix_severity: SupportTicketHotfixSeverity | null;
  hotfix_state: SupportTicketHotfixState | null;
}

/**
 * `pageSql` is the WHERE/ORDER/LIMIT part on `support_tickets t`; $1 is always org_id. Published responses of the whole
 * page are read in one pass over the org's audit events since its oldest ticket: audit_events has no target_id index, so
 * a lookup per ticket would scan them again for every row.
 */
const adminTicketSql = (pageSql: string): string => `
  WITH page AS MATERIALIZED (
    SELECT t.id, t.org_id, t.project_id, t.product_id, t.product_env_id, e.environment, t.conversation_id,
           t.tenant_hash, t.end_user_ref, t.release_version, t.release_version_unverified,
           t.kind, t.title, t.description, t.evidence, t.evidence_consent, t.consent_at,
           t.status, t.created_at, t.closed_at
      FROM support_tickets t
      JOIN support_product_environments e
        ON e.id = t.product_env_id AND e.org_id = t.org_id AND e.product_id = t.product_id
      ${pageSql}
  ), resp AS MATERIALIZED (
    SELECT ae.target_id, jsonb_agg(ae.occurred_at ORDER BY ae.occurred_at ASC, ae.id ASC) AS response_timestamps
      FROM audit_events ae
     WHERE ae.org_id = $1
       AND ae.occurred_at >= (SELECT min(created_at) FROM page)
       AND ae.action = 'support_ticket.status_published'
       AND ae.target_type = 'support_ticket'
       AND ae.target_id IN (SELECT id::text FROM page)
     GROUP BY ae.target_id
  )
  SELECT page.*, now() AS db_now, sev.selected_severity AS decided_severity,
         COALESCE(resp.response_timestamps, '[]'::jsonb) AS response_timestamps,
         hf.incident_id AS hotfix_incident_id,
         hf.severity AS hotfix_severity,
         hf.state AS hotfix_state
    FROM page
    LEFT JOIN resp ON resp.target_id = page.id::text
    LEFT JOIN LATERAL (
      SELECT d.selected_severity
        FROM support_ticket_severity_decisions d
       WHERE d.org_id = $1 AND d.ticket_id = page.id
       ORDER BY d.created_at DESC, d.id DESC
       LIMIT 1
    ) sev ON true
    LEFT JOIN support_ticket_hotfix_links l
      ON l.org_id = $1 AND l.ticket_id = page.id
    LEFT JOIN hotfixes hf
      ON hf.id = l.hotfix_id AND hf.project_id = l.project_id AND hf.org_id = l.org_id
   ORDER BY page.created_at DESC, page.id DESC`;

export type CreateEmbedTicketResult =
  | { kind: "rate_limited"; retryAfterSeconds: number }
  | { kind: "ok"; body: SupportEmbedTicket };

export type ListEmbedTicketsResult =
  | { kind: "rate_limited"; retryAfterSeconds: number }
  | { kind: "ok"; body: SupportEmbedTicketListResponse };

const toEmbedTicketDto = (r: TicketRow): SupportEmbedTicket => ({
  id: r.id,
  conversation_id: r.conversation_id,
  environment: r.environment,
  release_version: r.release_version,
  release_version_unverified: r.release_version_unverified,
  kind: r.kind,
  title: r.title,
  description: r.description,
  evidence: r.evidence,
  evidence_consent: r.evidence_consent,
  consent_at: r.consent_at ? r.consent_at.toISOString() : null,
  status: r.status,
  created_at: r.created_at.toISOString(),
});

const toAdminTicketDto = (r: AdminTicketRow): SupportAdminTicket => ({
  id: r.id,
  product_id: r.product_id,
  product_env_id: r.product_env_id,
  environment: r.environment,
  conversation_id: r.conversation_id,
  tenant_hash: r.tenant_hash,
  end_user_ref: r.end_user_ref,
  release_version: r.release_version,
  release_version_unverified: r.release_version_unverified,
  kind: r.kind,
  title: r.title,
  description: r.description,
  evidence: r.evidence,
  evidence_consent: r.evidence_consent,
  consent_at: r.consent_at ? r.consent_at.toISOString() : null,
  status: r.status,
  created_at: r.created_at.toISOString(),
  sla: computeTicketSla({
    severity: r.decided_severity,
    status: r.status,
    createdAt: r.created_at.toISOString(),
    closedAt: r.closed_at ? r.closed_at.toISOString() : null,
    responses: (r.response_timestamps ?? []).map((ts) => new Date(ts).toISOString()),
    now: r.db_now.toISOString(),
  }),
  hotfix:
    r.hotfix_incident_id !== null && r.hotfix_severity !== null && r.hotfix_state !== null
      ? {
          incident_id: r.hotfix_incident_id,
          severity: r.hotfix_severity,
          state: r.hotfix_state,
        }
      : null,
});

function resolveSupportTaskBridgeRole(roles: readonly string[]): SupportTaskBridgeRole {
  if (roles.includes("org_admin")) return "org_admin";
  if (roles.includes("maintainer")) return "maintainer";
  return "viewer";
}

export interface StatusFeedbackTicketSource {
  id: string;
  kind: SupportTicketKind;
  status: SupportTicketStatus;
  release_version: string | null;
}

export interface StatusFeedbackVerifiedEvidence {
  release: SupportFeedbackReleaseEvidence;
  verification: SupportFeedbackVerificationEvidence;
}

/**
 * Builds the pure `draftStatusFeedback` input from a real `support_tickets` row (P8-10B / TICKET-FIXED-1).
 * `release_version` on `support_tickets` is unverified metadata and is ignored. Release/verification
 * evidence is only attached when `verifiedEvidence` is supplied from an effective post-deploy verification
 * bound to a non-withdrawn `deployment_records` row; otherwise evidence is omitted so `"fixed"` stays blocked.
 */
export function buildStatusFeedbackInputFromTicket(
  ticket: StatusFeedbackTicketSource,
  locale: SupportFeedbackLocale,
  verifiedEvidence?: StatusFeedbackVerifiedEvidence | null,
): DraftStatusFeedbackInput {
  void ticket.release_version;
  if (verifiedEvidence) {
    return {
      ticket: {
        id: ticket.id,
        kind: ticket.kind,
        status: ticket.status,
        locale,
      },
      evidence: {
        release: verifiedEvidence.release,
        verification: verifiedEvidence.verification,
      },
    };
  }
  return {
    ticket: {
      id: ticket.id,
      kind: ticket.kind,
      status: ticket.status,
      locale,
    },
  };
}

/**
 * SQL: is a release with a LOWER version than the one in deployment record `d` live now? Going back through the
 * gate leaves a `deployed` row, not a `withdrawn` one. Manifest versions are always numeric X.Y.Z (0031).
 */
const olderReleaseDeployed = (orgId: string, projectId: string) => `EXISTS (
                  SELECT 1
                    FROM (SELECT seq, release_manifest_digest
                            FROM deployment_records
                           WHERE org_id = ${orgId} AND project_id = ${projectId} AND kind = 'deployed'
                           ORDER BY seq DESC
                           LIMIT 1) cur
                    JOIN release_manifests cm
                      ON cm.org_id = ${orgId} AND cm.project_id = ${projectId} AND cm.digest = cur.release_manifest_digest
                    JOIN release_manifests vm
                      ON vm.org_id = ${orgId} AND vm.project_id = ${projectId} AND vm.digest = d.release_manifest_digest
                   WHERE cur.seq > d.seq
                     AND string_to_array(cm.release_version, '.')::numeric[]
                         < string_to_array(vm.release_version, '.')::numeric[]
                )`;

@Injectable()
export class SupportTicketsService {
  private readonly logger = new Logger(SupportTicketsService.name);

  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly rateLimit: RateLimitService,
  ) {}

  async createEmbedTicket(
    authorizationHeader: string | undefined,
    rawBody: unknown,
    clientIp: string,
  ): Promise<CreateEmbedTicketResult> {
    const rl = getSupportRateLimitSettings(this.config);

    const ipLimit = await this.rateLimit.hit(
      { scope: "support.ticket.ip", limit: rl.messagePerIp, windowSeconds: rl.windowSeconds },
      clientIp,
    );
    if (!ipLimit.allowed) {
      await recordSupportEmbedRejection(this.pool, this.logger, null, "ticket_rate_limited_ip", null);
      return { kind: "rate_limited", retryAfterSeconds: ipLimit.retryAfterSeconds };
    }

    const conv = await authenticateSupportConversation(this.pool, authorizationHeader);

    if (conv.anonymous || conv.tenant_hash === null || conv.subject_ref === null) {
      await recordSupportEmbedRejection(
        this.pool,
        this.logger,
        conv.org_id,
        "anonymous_ticket_not_allowed",
        conv.id,
      );
      throw new ForbiddenException({
        statusCode: 403,
        message: "anonymous_ticket_not_allowed",
      });
    }

    const convLimit = await this.rateLimit.hit(
      {
        scope: "support.ticket.conv",
        limit: rl.messagePerConversation,
        windowSeconds: rl.windowSeconds,
      },
      conv.id,
    );
    if (!convLimit.allowed) {
      await recordSupportEmbedRejection(
        this.pool,
        this.logger,
        conv.org_id,
        "ticket_rate_limited_conv",
        conv.id,
      );
      return { kind: "rate_limited", retryAfterSeconds: convLimit.retryAfterSeconds };
    }

    const parsed = SupportTicketCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      const consentIssue = parsed.error.issues.find(
        (i) => (i as { params?: { problem?: unknown } }).params?.problem === "evidence_consent_required",
      );
      if (consentIssue && parsed.error.issues.length === 1) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          message: "evidence_consent_required",
          issues: [
            {
              path: "evidence_consent",
              message: consentIssue.message,
              problem: "evidence_consent_required",
            },
          ],
        });
      }
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: "validation_failed",
        issues: parsed.error.issues.map((i) => {
          const problem = (i as { params?: { problem?: unknown } }).params?.problem;
          return {
            path: i.path.map(String).join("."),
            message: i.message,
            ...(typeof problem === "string" ? { problem } : {}),
          };
        }),
      });
    }

    const input = parsed.data;
    const redactedTitle = String(redactDeep(input.title)).slice(0, SUPPORT_TICKET_TITLE_MAX_CHARS);
    const redactedDescription = String(redactDeep(input.description)).slice(
      0,
      SUPPORT_TICKET_DESCRIPTION_MAX_CHARS,
    );
    const redactedEvidence =
      input.evidence !== undefined ? (redactDeep(input.evidence) as Record<string, unknown>) : null;

    if (
      redactedEvidence !== null &&
      Buffer.byteLength(JSON.stringify(redactedEvidence), "utf8") > SUPPORT_TICKET_EVIDENCE_MAX_BYTES
    ) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: "validation_failed",
        issues: [
          {
            path: "evidence",
            message: `evidence: at most ${SUPPORT_TICKET_EVIDENCE_MAX_BYTES} bytes`,
          },
        ],
      });
    }

    let releaseVersion = conv.release_version;
    let releaseVersionUnverified = conv.release_version_unverified;
    if (input.release_version !== undefined) {
      const releasesRes = await this.pool.query<{ release_version: string }>(
        `SELECT release_version
           FROM support_product_releases
          WHERE org_id = $1 AND product_env_id = $2`,
        [conv.org_id, conv.product_env_id],
      );
      const resolved = resolveReleaseVersion(input.release_version, releasesRes.rows);
      releaseVersion =
        resolved.release_version === null
          ? null
          : resolved.verified
            ? resolved.release_version
            : String(redactDeep(resolved.release_version)).slice(0, 128);
      releaseVersionUnverified = !resolved.verified;
    }

    const evidenceConsent = input.evidence !== undefined || input.evidence_consent === true;

    let row: TicketRow;
    try {
      const insertRes = await this.pool.query<TicketRow>(
        `INSERT INTO support_tickets (
           org_id, project_id, product_id, product_env_id, conversation_id,
           tenant_hash, end_user_ref, release_version, release_version_unverified,
           kind, title, description, evidence, evidence_consent, consent_at, status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, CASE WHEN $14 THEN now() ELSE NULL END, 'open')
         RETURNING id, project_id, product_id, product_env_id, $15::text AS environment, conversation_id,
                   tenant_hash, end_user_ref, release_version, release_version_unverified,
                   kind, title, description, evidence, evidence_consent, consent_at, status, created_at`,
        [
          conv.org_id,
          conv.project_id,
          conv.product_id,
          conv.product_env_id,
          conv.id,
          conv.tenant_hash,
          conv.subject_ref,
          releaseVersion,
          releaseVersionUnverified,
          input.kind,
          redactedTitle,
          redactedDescription,
          redactedEvidence === null ? null : JSON.stringify(redactedEvidence),
          evidenceConsent,
          conv.environment,
        ],
      );
      row = insertRes.rows[0]!;
    } catch (err) {
      if (
        typeof err === "object" &&
        err !== null &&
        (err as { code?: string; constraint?: string }).code === "23514" &&
        (err as { constraint?: string }).constraint === "support_tickets_evidence_size_check"
      ) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          message: "validation_failed",
          issues: [
            {
              path: "evidence",
              message: `evidence: at most ${SUPPORT_TICKET_EVIDENCE_MAX_BYTES} bytes`,
            },
          ],
        });
      }
      throw err;
    }

    this.logger.log(
      `support_ticket_created id=${row.id} kind=${row.kind} has_evidence=${row.evidence !== null}`,
    );

    return { kind: "ok", body: toEmbedTicketDto(row) };
  }

  async listEmbedTickets(
    authorizationHeader: string | undefined,
    rawQuery: unknown,
    clientIp: string,
  ): Promise<ListEmbedTicketsResult> {
    const rl = getSupportRateLimitSettings(this.config);

    const ipLimit = await this.rateLimit.hit(
      { scope: "support.ticket.ip", limit: rl.messagePerIp, windowSeconds: rl.windowSeconds },
      clientIp,
    );
    if (!ipLimit.allowed) {
      await recordSupportEmbedRejection(
        this.pool,
        this.logger,
        null,
        "ticket_list_rate_limited_ip",
        null,
      );
      return { kind: "rate_limited", retryAfterSeconds: ipLimit.retryAfterSeconds };
    }

    const conv = await authenticateSupportConversation(this.pool, authorizationHeader);

    if (conv.anonymous || conv.tenant_hash === null || conv.subject_ref === null) {
      await recordSupportEmbedRejection(
        this.pool,
        this.logger,
        conv.org_id,
        "anonymous_ticket_not_allowed",
        conv.id,
      );
      throw new ForbiddenException({
        statusCode: 403,
        message: "anonymous_ticket_not_allowed",
      });
    }

    const q = parseOr422(SupportEmbedTicketListQuerySchema, rawQuery);

    const r = await this.pool.query<TicketRow>(
      `SELECT t.id, t.project_id, t.product_id, t.product_env_id, e.environment, t.conversation_id,
              t.tenant_hash, t.end_user_ref, t.release_version, t.release_version_unverified,
              t.kind, t.title, t.description, t.evidence, t.evidence_consent, t.consent_at,
              t.status, t.created_at
         FROM support_tickets t
         JOIN support_product_environments e
           ON e.id = t.product_env_id AND e.org_id = t.org_id AND e.product_id = t.product_id
        WHERE t.org_id = $1
          AND t.product_env_id = $2
          AND t.tenant_hash = $3
          AND t.end_user_ref = $4
        ORDER BY t.created_at DESC, t.id DESC
        LIMIT $5 OFFSET $6`,
      [conv.org_id, conv.product_env_id, conv.tenant_hash, conv.subject_ref, q.limit, q.offset],
    );

    return {
      kind: "ok",
      body: {
        items: r.rows.map(toEmbedTicketDto),
        limit: q.limit,
        offset: q.offset,
      },
    };
  }

  async listAdminTickets(
    orgId: string,
    actor: { userId: string; githubUserId: number },
    productId: string,
    rawQuery: unknown,
  ): Promise<SupportAdminTicketListResponse> {
    const q = parseOr422(SupportAdminTicketListQuerySchema, rawQuery);
    const verifiedProductId = await this.requireProductId(orgId, productId);

    const r = await this.pool.query<AdminTicketRow>(
      adminTicketSql(`WHERE t.org_id = $1
          AND t.product_id = $2
          AND ($3::text IS NULL OR t.status = $3)
        ORDER BY t.created_at DESC, t.id DESC
        LIMIT $4 OFFSET $5`),
      [orgId, verifiedProductId, q.status ?? null, q.limit, q.offset],
    );

    await writeAudit(this.pool, {
      action: "support_ticket.read",
      orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_product",
      targetId: verifiedProductId,
      metadata: {
        mode: "list",
        productId: verifiedProductId,
        status: q.status ?? null,
        count: r.rows.length,
        limit: q.limit,
        offset: q.offset,
      },
    });

    return {
      items: r.rows.map(toAdminTicketDto),
      limit: q.limit,
      offset: q.offset,
    };
  }

  async getAdminTicket(
    orgId: string,
    actor: { userId: string; githubUserId: number },
    productId: string,
    ticketId: string,
  ): Promise<SupportAdminTicketDetail> {
    const verifiedProductId = await this.requireProductId(orgId, productId);
    if (!UuidSchema.safeParse(ticketId).success) {
      throw new NotFoundException();
    }

    const r = await this.pool.query<AdminTicketRow>(
      adminTicketSql("WHERE t.org_id = $1 AND t.product_id = $2 AND t.id = $3"),
      [orgId, verifiedProductId, ticketId],
    );
    const row = r.rows[0];
    if (!row) {
      throw new NotFoundException();
    }

    const [dupOfRes, dupListRes] = await Promise.all([
      this.pool.query<{ id: string; title: string }>(
        `SELECT target.id, target.title
           FROM support_ticket_duplicate_links l
           JOIN support_tickets target
             ON target.id = l.duplicate_of_ticket_id
            AND target.org_id = l.org_id
            AND target.product_id = l.product_id
          WHERE l.org_id = $1
            AND l.product_id = $2
            AND l.ticket_id = $3
          LIMIT 1`,
        [orgId, verifiedProductId, row.id],
      ),
      this.pool.query<{ id: string; title: string }>(
        `SELECT src.id, src.title
           FROM support_ticket_duplicate_links l
           JOIN support_tickets src
             ON src.id = l.ticket_id
            AND src.org_id = l.org_id
            AND src.product_id = l.product_id
          WHERE l.org_id = $1
            AND l.product_id = $2
            AND l.duplicate_of_ticket_id = $3
          ORDER BY l.created_at DESC, src.id ASC
          LIMIT $4`,
        [orgId, verifiedProductId, row.id, SUPPORT_DUPLICATE_BACKLINKS_MAX],
      ),
    ]);

    const duplicateOf: SupportTicketDuplicateSummary | null = dupOfRes.rows[0]
      ? {
          id: dupOfRes.rows[0].id,
          title: truncateDuplicateTitle(dupOfRes.rows[0].title),
        }
      : null;

    const duplicates: SupportTicketDuplicateSummary[] = dupListRes.rows.map((d) => ({
      id: d.id,
      title: truncateDuplicateTitle(d.title),
    }));

    await writeAudit(this.pool, {
      action: "support_ticket.read",
      orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_ticket",
      targetId: row.id,
      metadata: {
        mode: "detail",
        productId: verifiedProductId,
        ticketId: row.id,
        kind: row.kind,
        status: row.status,
      },
    });

    return SupportAdminTicketDetailSchema.parse({
      ...toAdminTicketDto(row),
      duplicateOf,
      duplicates,
    });
  }

  private async loadTicketRow(
    db: Queryable,
    orgId: string,
    productId: string,
    ticketId: string,
    forUpdate = false,
  ): Promise<TicketRow | undefined> {
    const r = await db.query<TicketRow>(
      `SELECT t.id, t.project_id, t.product_id, t.product_env_id, e.environment, t.conversation_id,
              t.tenant_hash, t.end_user_ref, t.release_version, t.release_version_unverified,
              t.kind, t.title, t.description, t.evidence, t.evidence_consent, t.consent_at,
              t.status, t.created_at
         FROM support_tickets t
         JOIN support_product_environments e
           ON e.id = t.product_env_id AND e.org_id = t.org_id AND e.product_id = t.product_id
        WHERE t.org_id = $1
          AND t.product_id = $2
          AND t.id = $3${forUpdate ? "\n          FOR UPDATE OF t" : ""}`,
      [orgId, productId, ticketId],
    );
    return r.rows[0];
  }

  /** Same bundle as the suggestions panel shows, so a severity decision compares against what the human saw. */
  private async buildTicketBundle(
    db: Queryable,
    orgId: string,
    product: { id: string; product_slug: string },
    row: TicketRow,
    actor: { githubUserId: number; roles: readonly string[] },
  ): Promise<{ bundle: SupportSuggestionBundleOutput; candidateCount: number }> {
    const candidateRes = await db.query<{
      id: string;
      title: string;
      description: string;
      kind: SupportTicketKind;
      release_version: string | null;
      status: SupportTicketStatus;
      created_at: Date;
    }>(
      `SELECT t.id, t.title, t.description, t.kind, t.release_version, t.status, t.created_at
         FROM support_tickets t
        WHERE t.org_id = $1
          AND t.product_id = $2
          AND t.id <> $3
        ORDER BY t.created_at DESC
        LIMIT $4`,
      [orgId, product.id, row.id, SUPPORT_DUPLICATE_MAX_TICKETS],
    );

    const bundle = buildSupportSuggestionBundle({
      ticket: {
        id: row.id,
        product: product.product_slug,
        kind: row.kind,
        title: row.title,
        description: row.description,
        release_version: row.release_version,
        status: row.status,
        has_evidence: row.evidence !== null,
        created_at: row.created_at.toISOString(),
      },
      candidates: candidateRes.rows.map((c) => ({
        id: c.id,
        product: product.product_slug,
        title: c.title,
        description: c.description,
        kind: c.kind,
        release_version: c.release_version,
        status: c.status,
        created_at: c.created_at.toISOString(),
      })),
      requested_by: {
        github_user_id: actor.githubUserId,
        role: resolveSupportTaskBridgeRole(actor.roles),
      },
      locale: "vi",
    });
    return { bundle, candidateCount: candidateRes.rows.length };
  }

  private async latestSeverityDecision(
    db: Queryable,
    orgId: string,
    ticketId: string,
  ): Promise<SupportTicketSeverityDecision | null> {
    const r = await db.query<SeverityDecisionRow>(
      `SELECT suggested_severity, selected_severity, overridden, reason, decided_by_github_user_id, created_at
         FROM support_ticket_severity_decisions
        WHERE org_id = $1 AND ticket_id = $2
        ORDER BY created_at DESC, id DESC
        LIMIT 1`,
      [orgId, ticketId],
    );
    return r.rows[0] ? toSeverityDecisionDto(r.rows[0]) : null;
  }

  async getTicketSuggestions(
    orgId: string,
    actor: { userId: string; githubUserId: number; roles: readonly string[] },
    productId: string,
    ticketId: string,
  ): Promise<SupportTicketSuggestionsResponse> {
    const product = await this.requireProduct(orgId, productId);
    if (!UuidSchema.safeParse(ticketId).success) {
      throw new NotFoundException();
    }

    const row = await this.loadTicketRow(this.pool, orgId, product.id, ticketId);
    if (!row) {
      throw new NotFoundException();
    }

    const { bundle, candidateCount } = await this.buildTicketBundle(this.pool, orgId, product, row, actor);

    const linkRes = await this.pool.query<{ project_slug: string; number: number }>(
      `SELECT p.slug AS project_slug, t.number
         FROM support_ticket_task_links l
         JOIN tasks t ON t.id = l.task_id AND t.org_id = l.org_id
         JOIN projects p ON p.id = t.project_id AND p.org_id = t.org_id
        WHERE l.org_id = $1 AND l.ticket_id = $2`,
      [orgId, row.id],
    );
    const linkedTask = linkRes.rows[0]
      ? { project_slug: linkRes.rows[0].project_slug, number: linkRes.rows[0].number }
      : null;

    const severityDecision = await this.latestSeverityDecision(this.pool, orgId, row.id);

    await writeAudit(this.pool, {
      action: "support_ticket.read",
      orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_ticket",
      targetId: row.id,
      metadata: {
        mode: "suggestions",
        productId: product.id,
        ticketId: row.id,
        kind: row.kind,
        status: row.status,
        candidateCount,
      },
    });

    return SupportTicketSuggestionsResponseSchema.parse({
      ticket_id: row.id,
      generated_at: new Date().toISOString(),
      bundle,
      linked_task: linkedTask,
      severity_decision: severityDecision,
      support_answer_enabled: Boolean(this.config.supportAnswer?.enabled),
      requiresHuman: true,
    });
  }

  /**
   * Loads the latest fix verification for `ticket` inside an active transaction, validates that any
   * `fixed` claim still has a matching non-withdrawn `deployment_records` row with `verified_at >= deployed_at`,
   * and returns both the DTO state and trusted `StatusFeedbackVerifiedEvidence` (or `null` when invalid).
   */
  private async loadFixVerificationState(
    db: Queryable,
    orgId: string,
    ticket: Pick<TicketRow, "id" | "project_id" | "product_id" | "product_env_id" | "kind">,
  ): Promise<{
    latest: SupportTicketFixVerificationRecord | null;
    effective: boolean;
    invalidReason: SupportFixVerificationInvalidReason | null;
    verifiedEvidence: StatusFeedbackVerifiedEvidence | null;
  }> {
    const res = await db.query<{
      id: string;
      seq: string | number;
      outcome: SupportFixVerificationOutcome;
      product_release_id: string | null;
      deployment_record_id: string | null;
      release_version: string | null;
      release_target_sha: string | null;
      release_manifest_digest_row: string | null;
      target_sha: string | null;
      release_manifest_digest: string | null;
      deployed_at: Date | null;
      method: SupportFeedbackVerificationMethod | null;
      reason: string | null;
      verified_by_github_user_id: string | number;
      created_at: Date;
      deployment_withdrawn: boolean;
      older_release_deployed: boolean;
    }>(
      `SELECT v.id,
              v.seq,
              v.outcome,
              v.product_release_id,
              v.deployment_record_id,
              r.release_version,
              r.target_sha AS release_target_sha,
              r.release_manifest_digest AS release_manifest_digest_row,
              d.target_sha,
              d.release_manifest_digest,
              d.deployed_at,
              v.method,
              v.reason,
              u.github_user_id AS verified_by_github_user_id,
              v.created_at,
              CASE
                WHEN v.outcome = 'fixed' AND d.id IS NOT NULL AND EXISTS (
                  SELECT 1
                    FROM deployment_records w
                   WHERE w.org_id = $1
                     AND w.project_id = $3
                     AND w.kind = 'withdrawn'
                     AND w.seq > d.seq
                ) THEN true
                ELSE false
              END AS deployment_withdrawn,
              (v.outcome = 'fixed' AND d.id IS NOT NULL AND ${olderReleaseDeployed("$1", "$3")}) AS older_release_deployed
         FROM support_ticket_fix_verifications v
         JOIN users u ON u.id = v.created_by_user_id
         LEFT JOIN support_product_releases r
           ON r.id = v.product_release_id
          AND r.org_id = v.org_id
          AND r.project_id = v.project_id
          AND r.product_id = $4
          AND r.product_env_id = $5
         LEFT JOIN deployment_records d
           ON d.id = v.deployment_record_id
          AND d.org_id = v.org_id
          AND d.project_id = v.project_id
          AND d.kind = 'deployed'
        WHERE v.org_id = $1
          AND v.ticket_id = $2
          AND v.project_id = $3
        ORDER BY v.seq DESC
        LIMIT 1`,
      [orgId, ticket.id, ticket.project_id, ticket.product_id, ticket.product_env_id],
    );
    const row = res.rows[0];
    if (!row) {
      return { latest: null, effective: false, invalidReason: null, verifiedEvidence: null };
    }

    const latest = SupportTicketFixVerificationRecordSchema.parse({
      id: row.id,
      seq: Number(row.seq),
      outcome: row.outcome,
      product_release_id: row.product_release_id,
      deployment_record_id: row.deployment_record_id,
      release_version: row.release_version,
      target_sha: row.target_sha,
      release_manifest_digest: row.release_manifest_digest,
      deployed_at: row.deployed_at ? row.deployed_at.toISOString() : null,
      method: row.method,
      reason: row.reason,
      verified_by_github_user_id: Number(row.verified_by_github_user_id),
      verified_at: row.created_at.toISOString(),
    });

    if (row.outcome === "not_fixed") {
      return { latest, effective: false, invalidReason: "not_fixed", verifiedEvidence: null };
    }

    if (row.deployment_withdrawn) {
      return { latest, effective: false, invalidReason: "deployment_withdrawn", verifiedEvidence: null };
    }

    if (row.older_release_deployed) {
      return { latest, effective: false, invalidReason: "older_release_deployed", verifiedEvidence: null };
    }

    const matchesDeployment =
      ticket.kind === "bug" &&
      row.release_version !== null &&
      row.release_manifest_digest_row !== null &&
      row.release_manifest_digest !== null &&
      row.target_sha !== null &&
      row.deployed_at !== null &&
      row.method !== null &&
      row.release_manifest_digest_row === row.release_manifest_digest &&
      row.release_target_sha === row.target_sha;

    if (!matchesDeployment) {
      return { latest, effective: false, invalidReason: "not_fixed", verifiedEvidence: null };
    }

    if (row.created_at.getTime() < row.deployed_at!.getTime()) {
      return {
        latest,
        effective: false,
        invalidReason: "verification_before_deploy",
        verifiedEvidence: null,
      };
    }

    return {
      latest,
      effective: true,
      invalidReason: null,
      verifiedEvidence: {
        release: {
          version: row.release_version!,
          target_sha: row.target_sha!,
          deployed_at: row.deployed_at!.toISOString(),
        },
        verification: {
          verified_by_github_user_id: Number(row.verified_by_github_user_id),
          verified_at: row.created_at.toISOString(),
          method: row.method!,
        },
      },
    };
  }

  private async loadEligibleReleasesForTicket(
    db: Queryable,
    orgId: string,
    ticket: Pick<TicketRow, "project_id" | "product_id" | "product_env_id">,
  ): Promise<SupportTicketEligibleRelease[]> {
    const res = await db.query<{
      product_release_id: string;
      deployment_record_id: string;
      release_version: string;
      target_sha: string;
      release_manifest_digest: string;
      deployed_at: Date;
    }>(
      `SELECT r.id AS product_release_id,
              d.id AS deployment_record_id,
              r.release_version,
              d.target_sha,
              d.release_manifest_digest,
              d.deployed_at
         FROM support_product_releases r
         JOIN LATERAL (
           SELECT dr.id, dr.seq, dr.target_sha, dr.release_manifest_digest, dr.deployed_at
             FROM deployment_records dr
            WHERE dr.org_id = $1
              AND dr.project_id = $2
              AND dr.kind = 'deployed'
              AND dr.release_manifest_digest = r.release_manifest_digest
              AND dr.target_sha = r.target_sha
            ORDER BY dr.seq DESC
            LIMIT 1
         ) d ON true
        WHERE r.org_id = $1
          AND r.project_id = $2
          AND r.product_id = $3
          AND r.product_env_id = $4
          AND r.release_manifest_digest IS NOT NULL
          AND NOT EXISTS (
            SELECT 1
              FROM deployment_records w
             WHERE w.org_id = $1
               AND w.project_id = $2
               AND w.kind = 'withdrawn'
               AND w.seq > d.seq
          )
          AND NOT ${olderReleaseDeployed("$1", "$2")}
        ORDER BY d.deployed_at DESC, d.seq DESC, r.id DESC
        LIMIT $5`,
      [
        orgId,
        ticket.project_id,
        ticket.product_id,
        ticket.product_env_id,
        SUPPORT_FIX_VERIFICATION_ELIGIBLE_RELEASES_LIMIT,
      ],
    );
    return res.rows.map((r) => ({
      product_release_id: r.product_release_id,
      deployment_record_id: r.deployment_record_id,
      release_version: r.release_version,
      target_sha: r.target_sha,
      release_manifest_digest: r.release_manifest_digest,
      deployed_at: r.deployed_at.toISOString(),
    }));
  }

  /**
   * Generates a read-only, human-reviewed status feedback draft for a ticket (P8-10B / TICKET-FIXED-1).
   * Reads ticket + effective post-deploy verification inside a transaction locking the ticket row FOR UPDATE.
   * Does not write to the ticket, send notifications, call AI/network, or include user PII/content.
   */
  async getTicketStatusFeedback(
    orgId: string,
    actor: { userId: string; githubUserId: number },
    productId: string,
    ticketId: string,
    rawQuery: unknown,
  ): Promise<SupportTicketStatusFeedbackResponse> {
    const parsedQuery = SupportTicketStatusFeedbackQuerySchema.safeParse(rawQuery ?? {});
    if (!parsedQuery.success) {
      throw new BadRequestException({ statusCode: 400, message: "invalid_locale" });
    }

    if (!UuidSchema.safeParse(productId).success || !UuidSchema.safeParse(ticketId).success) {
      throw new NotFoundException();
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const prodRes = await client.query<{ id: string }>(
        "SELECT id FROM support_products WHERE org_id = $1 AND id = $2",
        [orgId, productId],
      );
      const product = prodRes.rows[0];
      if (!product) {
        throw new NotFoundException();
      }

      const row = await this.loadTicketRow(client, orgId, product.id, ticketId, true);
      if (!row) {
        throw new NotFoundException();
      }

      const { verifiedEvidence } = await this.loadFixVerificationState(client, orgId, row);
      const input = buildStatusFeedbackInputFromTicket(
        row,
        parsedQuery.data.locale,
        verifiedEvidence,
      );
      const draft = draftStatusFeedback(input);

      await writeAudit(client, {
        action: "support_ticket.read",
        orgId,
        actorUserId: actor.userId,
        actorGithubUserId: actor.githubUserId,
        targetType: "support_ticket",
        targetId: row.id,
        metadata: {
          mode: "status_feedback",
          productId: product.id,
          ticketId: row.id,
          locale: parsedQuery.data.locale,
          messageKind: draft.messageKind,
        },
      });

      await client.query("COMMIT");

      return SupportTicketStatusFeedbackResponseSchema.parse({
        ...draft,
        draftSha256: canonicalStatusFeedbackDraftSha256(draft),
        generatedAt: new Date().toISOString(),
      });
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Publishes a human-approved status feedback draft as a plain-text system message
   * into the ticket's widget conversation (P8-10C).
   * - Requires support_ticket:read (controller) + task:write (here).
   * - Recomputes the draft server-side and rejects stale hashes with 409 draft_changed.
   * - Rejects blocked drafts with 422 status_feedback_blocked.
   * - Audits metadata only (no message content).
   */
  async publishTicketStatusFeedback(
    orgId: string,
    actor: {
      userId: string;
      githubUserId: number;
      permissions: ReadonlySet<Permission>;
    },
    productId: string,
    ticketId: string,
    rawBody: unknown,
  ): Promise<SupportTicketStatusFeedbackPublishResponse> {
    const input = parseOr422(SupportTicketStatusFeedbackPublishBodySchema, rawBody);
    if (!actor.permissions.has("task:write")) {
      throw new ForbiddenException();
    }
    if (!UuidSchema.safeParse(productId).success || !UuidSchema.safeParse(ticketId).success) {
      throw new NotFoundException();
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const prodRes = await client.query<{ id: string }>(
        "SELECT id FROM support_products WHERE org_id = $1 AND id = $2",
        [orgId, productId],
      );
      const product = prodRes.rows[0];
      if (!product) {
        throw new NotFoundException();
      }

      const row = await this.loadTicketRow(client, orgId, product.id, ticketId, true);
      if (!row) {
        throw new NotFoundException();
      }

      const { verifiedEvidence } = await this.loadFixVerificationState(client, orgId, row);
      const draft = draftStatusFeedback(
        buildStatusFeedbackInputFromTicket(row, input.locale, verifiedEvidence),
      );
      const draftSha256 = canonicalStatusFeedbackDraftSha256(draft);
      if (draftSha256 !== input.expectedDraftSha256 || draft.messageKind !== input.messageKind) {
        throw new ConflictException({ statusCode: 409, message: "draft_changed" });
      }

      if (draft.blocked.length > 0) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          message: "status_feedback_blocked",
          issues: draft.blocked.map((reason) => ({ path: "blocked", message: reason })),
        });
      }

      const messageBody = `${draft.subject}\n\n${draft.body}`;
      const insertedRes = await client.query<{ id: string; created_at: Date }>(
        `INSERT INTO support_messages (conversation_id, org_id, role, body)
         VALUES ($1, $2, 'system', $3)
         RETURNING id, created_at`,
        [row.conversation_id, orgId, messageBody],
      );
      const inserted = insertedRes.rows[0]!;

      await client.query(
        "UPDATE support_conversations SET updated_at = now() WHERE org_id = $1 AND id = $2",
        [orgId, row.conversation_id],
      );

      await writeAudit(client, {
        action: "support_ticket.status_published",
        orgId,
        actorUserId: actor.userId,
        actorGithubUserId: actor.githubUserId,
        targetType: "support_ticket",
        targetId: row.id,
        metadata: {
          productId: product.id,
          ticketId: row.id,
          conversationId: row.conversation_id,
          messageId: inserted.id,
          messageKind: draft.messageKind,
          locale: input.locale,
          draftSha256,
        },
      });

      await client.query("COMMIT");

      return SupportTicketStatusFeedbackPublishResponseSchema.parse({
        messageId: inserted.id,
        conversationId: row.conversation_id,
        ticketId: row.id,
        locale: input.locale,
        messageKind: draft.messageKind,
        draftSha256,
        publishedAt: inserted.created_at.toISOString(),
        publishedByGithubUserId: actor.githubUserId,
      });
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Records a human severity decision (P8-09B). Append-only: each call adds a row and the latest row wins.
   * The suggestion is recomputed server-side; the decider comes from the session. Security tickets cannot be
   * set below SEV2 (fail closed). Requires support_ticket:read (controller) and task:write (here), as for
   * creating a task from a ticket (D-2026-12-11-01).
   */
  async recordSeverityDecision(
    orgId: string,
    actor: {
      userId: string;
      githubUserId: number;
      roles: readonly string[];
      permissions: ReadonlySet<Permission>;
    },
    productId: string,
    ticketId: string,
    rawBody: unknown,
  ): Promise<SupportTicketSeverityDecisionResponse> {
    const input = parseOr422(SupportTicketSeverityDecisionCreateSchema, rawBody);
    if (!actor.permissions.has("task:write")) {
      throw new ForbiddenException();
    }
    if (!UuidSchema.safeParse(productId).success || !UuidSchema.safeParse(ticketId).success) {
      throw new NotFoundException();
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const prodRes = await client.query<{ id: string; product_slug: string }>(
        "SELECT id, product_slug FROM support_products WHERE org_id = $1 AND id = $2",
        [orgId, productId],
      );
      const product = prodRes.rows[0];
      if (!product) {
        throw new NotFoundException();
      }

      const row = await this.loadTicketRow(client, orgId, product.id, ticketId, true);
      if (!row) {
        throw new NotFoundException();
      }

      const { bundle } = await this.buildTicketBundle(client, orgId, product, row, actor);
      const isSecurity = (row.kind as string) === "security" || bundle.triage.category === "security";
      if (
        isSecurity &&
        !(SUPPORT_SECURITY_SEVERITY_FLOOR as readonly SupportSeverity[]).includes(input.severity)
      ) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          message: "security_ticket_severity_floor",
          issues: [{ path: "severity", message: "security tickets must stay at SEV1 or SEV2" }],
        });
      }

      const decided = applyHumanSeverityOverride(bundle.severity, {
        github_user_id: actor.githubUserId,
        severity: input.severity,
        reason: input.reason,
      });
      const reason = redactDeep(decided.overrideReason) as string;

      const ins = await client.query<SeverityDecisionRow>(
        `INSERT INTO support_ticket_severity_decisions
           (org_id, ticket_id, suggested_severity, selected_severity, overridden, reason,
            decided_by_user_id, decided_by_github_user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING suggested_severity, selected_severity, overridden, reason, decided_by_github_user_id, created_at`,
        [
          orgId,
          row.id,
          decided.suggested,
          decided.selected,
          decided.overridden,
          reason,
          actor.userId,
          actor.githubUserId,
        ],
      );

      await writeAudit(client, {
        action: "support_ticket.severity_decided",
        orgId,
        actorUserId: actor.userId,
        actorGithubUserId: actor.githubUserId,
        targetType: "support_ticket",
        targetId: row.id,
        metadata: {
          productId: product.id,
          ticketId: row.id,
          suggested: decided.suggested,
          selected: decided.selected,
          overridden: decided.overridden,
        },
      });

      await client.query("COMMIT");
      return SupportTicketSeverityDecisionResponseSchema.parse({
        ticket_id: row.id,
        decision: toSeverityDecisionDto(ins.rows[0]!),
        requiresHuman: true,
      });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Changes support ticket status (open | triaged | closed) with optimistic concurrency check (TICKET-STATUS-1).
   * Requires support_ticket:read (controller) + task:write (here).
   * - Validates transition against SUPPORT_TICKET_STATUS_TRANSITIONS (422 invalid_ticket_transition).
   * - Locks ticket row FOR UPDATE; if current status != from, throws 409 ticket_status_conflict with currentStatus.
   * - Executes conditional UPDATE ... WHERE org_id = $1 AND id = $2 AND status = $3; closed_at is maintained by DB trigger 0045.
   * - Writes support_ticket.status_changed audit in the same transaction with redacted reason only.
   * - Never sends end-user messages, calls AI providers, or touches GitHub.
   */
  async changeTicketStatus(
    orgId: string,
    actor: {
      userId: string;
      githubUserId: number;
      permissions: ReadonlySet<Permission>;
    },
    productId: string,
    ticketId: string,
    rawBody: unknown,
  ): Promise<SupportTicketStatusChangeResponse> {
    const parsed = SupportTicketStatusChangeSchema.safeParse(rawBody);
    if (!parsed.success) {
      const transitionIssue = parsed.error.issues.find(
        (i) => (i as { params?: { problem?: unknown } }).params?.problem === "invalid_ticket_transition",
      );
      if (transitionIssue && parsed.error.issues.length === 1) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          message: "invalid_ticket_transition",
          issues: [
            {
              path: "to",
              message: "invalid_ticket_transition",
              problem: "invalid_ticket_transition",
            },
          ],
        });
      }
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: "validation_failed",
        issues: parsed.error.issues.map((i) => {
          const problem = (i as { params?: { problem?: unknown } }).params?.problem;
          return {
            path: i.path.map(String).join("."),
            message: i.message,
            ...(typeof problem === "string" ? { problem } : {}),
          };
        }),
      });
    }
    const input = parsed.data;

    if (!actor.permissions.has("task:write")) {
      throw new ForbiddenException();
    }
    if (!UuidSchema.safeParse(productId).success || !UuidSchema.safeParse(ticketId).success) {
      throw new NotFoundException();
    }

    const redactedReason = String(redactDeep(input.reason)).slice(
      0,
      SUPPORT_TICKET_STATUS_CHANGE_REASON_MAX_CHARS,
    );

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const prodRes = await client.query<{ id: string }>(
        "SELECT id FROM support_products WHERE org_id = $1 AND id = $2",
        [orgId, productId],
      );
      const product = prodRes.rows[0];
      if (!product) {
        throw new NotFoundException();
      }

      const row = await this.loadTicketRow(client, orgId, product.id, ticketId, true);
      if (!row) {
        throw new NotFoundException();
      }

      if (row.status !== input.from) {
        throw new ConflictException({
          statusCode: 409,
          message: "ticket_status_conflict",
          currentStatus: row.status,
        });
      }

      const updateRes = await client.query<{ status: SupportTicketStatus; closed_at: Date | null }>(
        `UPDATE support_tickets
            SET status = $4
          WHERE org_id = $1
            AND id = $2
            AND status = $3
          RETURNING status, closed_at`,
        [orgId, row.id, input.from, input.to],
      );
      const updated = updateRes.rows[0];
      if (!updated) {
        throw new ConflictException({
          statusCode: 409,
          message: "ticket_status_conflict",
          currentStatus: row.status,
        });
      }

      await writeAudit(client, {
        action: "support_ticket.status_changed",
        orgId,
        actorUserId: actor.userId,
        actorGithubUserId: actor.githubUserId,
        targetType: "support_ticket",
        targetId: row.id,
        metadata: {
          productId: product.id,
          ticketId: row.id,
          from: input.from,
          to: input.to,
          reason: redactedReason,
        },
      });

      // Reopening a closed ticket invalidates any active post-deploy 'fixed' verification in the same tx.
      if (input.from === "closed" && input.to === "open") {
        const latestVerRes = await client.query<{ outcome: SupportFixVerificationOutcome }>(
          `SELECT outcome
             FROM support_ticket_fix_verifications
            WHERE org_id = $1 AND ticket_id = $2
            ORDER BY seq DESC
            LIMIT 1`,
          [orgId, row.id],
        );
        if (latestVerRes.rows[0]?.outcome === "fixed") {
          const revRes = await client.query<{ id: string }>(
            `INSERT INTO support_ticket_fix_verifications
               (org_id, ticket_id, project_id, outcome, reason, created_by_user_id)
             VALUES ($1, $2, $3, 'not_fixed', $4, $5)
             RETURNING id`,
            [orgId, row.id, row.project_id, redactedReason, actor.userId],
          );
          await writeAudit(client, {
            action: "support_ticket.fix_rejected",
            orgId,
            actorUserId: actor.userId,
            actorGithubUserId: actor.githubUserId,
            targetType: "support_ticket",
            targetId: row.id,
            metadata: {
              productId: product.id,
              ticketId: row.id,
              verificationId: revRes.rows[0]!.id,
            },
          });
        }
      }

      await client.query("COMMIT");

      return SupportTicketStatusChangeResponseSchema.parse({
        ticket_id: row.id,
        from: input.from,
        to: input.to,
        status: updated.status,
        closed_at: updated.closed_at ? updated.closed_at.toISOString() : null,
        reason: redactedReason,
        changed_by_github_user_id: actor.githubUserId,
        changed_at: new Date().toISOString(),
      });
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async createTaskFromTicket(
    orgId: string,
    actor: {
      userId: string;
      githubUserId: number;
      roles: readonly string[];
      permissions: ReadonlySet<Permission>;
    },
    productId: string,
    ticketId: string,
    rawBody: unknown,
  ): Promise<SupportTicketTaskCreateResponse> {
    const input = parseOr422(SupportTicketTaskCreateSchema, rawBody);
    if (!actor.permissions.has("task:write")) {
      throw new ForbiddenException();
    }
    if (!UuidSchema.safeParse(productId).success || !UuidSchema.safeParse(ticketId).success) {
      throw new NotFoundException();
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const prodRes = await client.query<{ id: string; product_slug: string; project_id: string | null }>(
        "SELECT id, product_slug, project_id FROM support_products WHERE org_id = $1 AND id = $2",
        [orgId, productId],
      );
      const product = prodRes.rows[0];
      if (!product) {
        throw new NotFoundException();
      }
      if (!product.project_id) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          message: "ticket_has_no_project",
          issues: [{ path: "ticket", message: "ticket_has_no_project" }],
        });
      }

      await verifyProjectScope({
        pool: client,
        orgId,
        userId: actor.userId,
        roles: actor.roles,
        requiredAccess: "write",
        projectId: product.project_id,
      });

      const projArchivedRes = await client.query<{ archived: boolean }>(
        "SELECT archived_at IS NOT NULL AS archived FROM projects WHERE org_id = $1 AND id = $2",
        [orgId, product.project_id],
      );
      if (projArchivedRes.rows[0]?.archived) {
        throw new ConflictException({ statusCode: 409, message: "project_archived" });
      }

      const ticketRes = await client.query<{
        id: string;
        project_id: string | null;
        kind: SupportTicketKind;
        title: string;
        description: string;
        evidence: Record<string, unknown> | null;
      }>(
        `SELECT id, project_id, kind, title, description, evidence
           FROM support_tickets
          WHERE org_id = $1 AND product_id = $2 AND id = $3
            FOR UPDATE`,
        [orgId, product.id, ticketId],
      );
      const ticket = ticketRes.rows[0];
      if (!ticket) {
        throw new NotFoundException();
      }
      if (!ticket.project_id) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          message: "ticket_has_no_project",
          issues: [{ path: "ticket", message: "ticket_has_no_project" }],
        });
      }

      const triage = triageSupportReport({
        text: `${ticket.title}\n${ticket.description}`,
        hasEvidence: ticket.evidence !== null,
        product: product.product_slug,
        locale: "vi",
      });
      if ((ticket.kind as string) === "security" || triage.category === "security") {
        throw new UnprocessableEntityException({
          statusCode: 422,
          message: "security_ticket_requires_manual_handling",
          issues: [{ path: "ticket", message: "security_ticket_requires_manual_handling" }],
        });
      }

      const existingLinkRes = await client.query<{ task_id: string; number: number; project_slug: string }>(
        `SELECT l.task_id, t.number, p.slug AS project_slug
           FROM support_ticket_task_links l
           JOIN tasks t ON t.id = l.task_id AND t.org_id = l.org_id
           JOIN projects p ON p.id = t.project_id AND p.org_id = t.org_id
          WHERE l.org_id = $1 AND l.ticket_id = $2`,
        [orgId, ticket.id],
      );
      const existing = existingLinkRes.rows[0];
      if (existing) {
        await client.query("COMMIT");
        return SupportTicketTaskCreateResponseSchema.parse({
          ticket_id: ticket.id,
          task: {
            project_slug: existing.project_slug,
            number: existing.number,
            id: existing.task_id,
          },
          created: false,
        });
      }

      const redactedTitle = redactDeep(input.title) as string;
      const redactedBody = redactDeep(input.body) as string;

      const createdTask = await createTaskInTx(client, {
        orgId,
        projectId: ticket.project_id,
        userId: actor.userId,
        githubUserId: actor.githubUserId,
        title: redactedTitle,
        description: redactedBody,
      });

      await client.query(
        `INSERT INTO support_ticket_task_links (org_id, ticket_id, task_id, created_by_user_id)
         VALUES ($1, $2, $3, $4)`,
        [orgId, ticket.id, createdTask.id, actor.userId],
      );

      await writeAudit(client, {
        action: "support_ticket.task_created",
        orgId,
        actorUserId: actor.userId,
        actorGithubUserId: actor.githubUserId,
        targetType: "support_ticket",
        targetId: ticket.id,
        metadata: {
          productId: product.id,
          ticketId: ticket.id,
          taskId: createdTask.id,
          projectSlug: createdTask.project_slug,
          taskNumber: createdTask.number,
        },
      });

      await client.query("COMMIT");
      return SupportTicketTaskCreateResponseSchema.parse({
        ticket_id: ticket.id,
        task: {
          project_slug: createdTask.project_slug,
          number: createdTask.number,
          id: createdTask.id,
        },
        created: true,
      });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Manually marks or updates `ticketId` as a duplicate of `duplicateOfTicketId` (P8-07C).
   * Does not close, merge, or mutate ticket status. Requires support_ticket:read (controller)
   * and task:write (here), matching existing ticket write actions.
   */
  async setDuplicateOf(
    orgId: string,
    actor: {
      userId: string;
      githubUserId: number;
      permissions: ReadonlySet<Permission>;
    },
    productId: string,
    ticketId: string,
    rawBody: unknown,
  ): Promise<SupportTicketDuplicateLinkResponse> {
    const input = parseOr422(SupportTicketDuplicateLinkPutSchema, rawBody);
    if (!actor.permissions.has("task:write")) {
      throw new ForbiddenException();
    }
    if (!UuidSchema.safeParse(productId).success || !UuidSchema.safeParse(ticketId).success) {
      throw new NotFoundException();
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const prodRes = await client.query<{ id: string }>(
        "SELECT id FROM support_products WHERE org_id = $1 AND id = $2",
        [orgId, productId],
      );
      const product = prodRes.rows[0];
      if (!product) {
        throw new NotFoundException();
      }

      const sourceCheck = await client.query<{ id: string }>(
        "SELECT id FROM support_tickets WHERE org_id = $1 AND product_id = $2 AND id = $3",
        [orgId, product.id, ticketId],
      );
      if (!sourceCheck.rows[0]) {
        throw new NotFoundException();
      }

      if (input.duplicateOfTicketId === ticketId) {
        throw new BadRequestException({
          statusCode: 400,
          message: "cannot_link_ticket_to_self",
        });
      }

      const sortedIds = [ticketId, input.duplicateOfTicketId].sort();
      const lockedRes = await client.query<{ id: string; title: string }>(
        `SELECT id, title
           FROM support_tickets
          WHERE org_id = $1 AND product_id = $2 AND id = ANY($3::uuid[])
          ORDER BY id ASC
          FOR UPDATE`,
        [orgId, product.id, sortedIds],
      );
      const sourceLocked = lockedRes.rows.find((r) => r.id === ticketId);
      const targetLocked = lockedRes.rows.find((r) => r.id === input.duplicateOfTicketId);
      if (!sourceLocked || !targetLocked) {
        throw new NotFoundException();
      }

      const prevRes = await client.query<{ duplicate_of_ticket_id: string }>(
        `SELECT duplicate_of_ticket_id
           FROM support_ticket_duplicate_links
          WHERE org_id = $1 AND ticket_id = $2`,
        [orgId, sourceLocked.id],
      );
      const previousDuplicateOfTicketId = prevRes.rows[0]?.duplicate_of_ticket_id ?? null;

      const upsertRes = await client.query<{
        linked_by_github_user_id: string | number;
        created_at: Date;
      }>(
        `INSERT INTO support_ticket_duplicate_links
           (org_id, product_id, ticket_id, duplicate_of_ticket_id, linked_by_github_user_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id, ticket_id) DO UPDATE
           SET product_id = EXCLUDED.product_id,
               duplicate_of_ticket_id = EXCLUDED.duplicate_of_ticket_id,
               linked_by_github_user_id = EXCLUDED.linked_by_github_user_id,
               created_at = now()
         RETURNING linked_by_github_user_id, created_at`,
        [orgId, product.id, sourceLocked.id, targetLocked.id, actor.githubUserId],
      );
      const saved = upsertRes.rows[0]!;

      await writeAudit(client, {
        action: "support_ticket.duplicate_linked",
        orgId,
        actorUserId: actor.userId,
        actorGithubUserId: actor.githubUserId,
        targetType: "support_ticket",
        targetId: sourceLocked.id,
        metadata: {
          productId: product.id,
          ticketId: sourceLocked.id,
          duplicateOfTicketId: targetLocked.id,
          previousDuplicateOfTicketId,
        },
      });

      await client.query("COMMIT");
      return SupportTicketDuplicateLinkResponseSchema.parse({
        ticket_id: sourceLocked.id,
        duplicateOf: {
          id: targetLocked.id,
          title: truncateDuplicateTitle(targetLocked.title),
        },
        linked_by_github_user_id: Number(saved.linked_by_github_user_id),
        created_at: saved.created_at.toISOString(),
        requiresHuman: true,
      });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Removes the manual duplicate-of link for `ticketId` (P8-07C).
   * Idempotent when no link exists; writes `support_ticket.duplicate_unlinked` audit when a row is deleted.
   */
  async removeDuplicateOf(
    orgId: string,
    actor: {
      userId: string;
      githubUserId: number;
      permissions: ReadonlySet<Permission>;
    },
    productId: string,
    ticketId: string,
  ): Promise<SupportTicketDuplicateUnlinkResponse> {
    if (!actor.permissions.has("task:write")) {
      throw new ForbiddenException();
    }
    if (!UuidSchema.safeParse(productId).success || !UuidSchema.safeParse(ticketId).success) {
      throw new NotFoundException();
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const prodRes = await client.query<{ id: string }>(
        "SELECT id FROM support_products WHERE org_id = $1 AND id = $2",
        [orgId, productId],
      );
      const product = prodRes.rows[0];
      if (!product) {
        throw new NotFoundException();
      }

      const ticketRes = await client.query<{ id: string }>(
        `SELECT id
           FROM support_tickets
          WHERE org_id = $1 AND product_id = $2 AND id = $3
          FOR UPDATE`,
        [orgId, product.id, ticketId],
      );
      const ticket = ticketRes.rows[0];
      if (!ticket) {
        throw new NotFoundException();
      }

      const delRes = await client.query<{ duplicate_of_ticket_id: string }>(
        `DELETE FROM support_ticket_duplicate_links
          WHERE org_id = $1 AND product_id = $2 AND ticket_id = $3
          RETURNING duplicate_of_ticket_id`,
        [orgId, product.id, ticket.id],
      );
      const removedRow = delRes.rows[0];
      if (removedRow) {
        await writeAudit(client, {
          action: "support_ticket.duplicate_unlinked",
          orgId,
          actorUserId: actor.userId,
          actorGithubUserId: actor.githubUserId,
          targetType: "support_ticket",
          targetId: ticket.id,
          metadata: {
            productId: product.id,
            ticketId: ticket.id,
            previousDuplicateOfTicketId: removedRow.duplicate_of_ticket_id,
          },
        });
      }

      await client.query("COMMIT");
      return SupportTicketDuplicateUnlinkResponseSchema.parse({
        ticket_id: ticket.id,
        removed: Boolean(removedRow),
        requiresHuman: true,
      });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Links a human-confirmed SEV1/SEV2 support ticket to an already-opened hotfix in the same
   * org and project (TICKET-HOTFIX-1). Never opens, transitions, or approves a hotfix.
   */
  async linkTicketHotfix(
    orgId: string,
    actor: {
      userId: string;
      githubUserId: number;
      roles: readonly string[];
      permissions: ReadonlySet<Permission>;
    },
    productId: string,
    ticketId: string,
    rawBody: unknown,
  ): Promise<SupportTicketHotfixLinkResponse> {
    const input = parseOr422(SupportTicketHotfixLinkCreateSchema, rawBody);
    if (!actor.permissions.has("task:write")) {
      throw new ForbiddenException();
    }
    if (!UuidSchema.safeParse(productId).success || !UuidSchema.safeParse(ticketId).success) {
      throw new NotFoundException();
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const prodRes = await client.query<{ id: string; project_id: string | null }>(
        "SELECT id, project_id FROM support_products WHERE org_id = $1 AND id = $2",
        [orgId, productId],
      );
      const product = prodRes.rows[0];
      if (!product) {
        throw new NotFoundException();
      }

      const ticketRes = await client.query<{
        id: string;
        project_id: string | null;
        status: SupportTicketStatus;
      }>(
        `SELECT id, project_id, status
           FROM support_tickets
          WHERE org_id = $1 AND product_id = $2 AND id = $3
          FOR UPDATE`,
        [orgId, product.id, ticketId],
      );
      const ticket = ticketRes.rows[0];
      if (!ticket) {
        throw new NotFoundException();
      }
      if (!product.project_id || !ticket.project_id) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          message: "ticket_has_no_project",
          issues: [{ path: "ticket", message: "ticket_has_no_project" }],
        });
      }

      await verifyProjectScope({
        pool: client,
        orgId,
        userId: actor.userId,
        roles: actor.roles,
        requiredAccess: "write",
        projectId: ticket.project_id,
      });

      const hotfixRes = await client.query<{
        id: string;
        incident_id: string;
        severity: SupportTicketHotfixSeverity;
        state: SupportTicketHotfixState;
      }>(
        `SELECT id, incident_id, severity, state
           FROM hotfixes
          WHERE org_id = $1 AND project_id = $2 AND incident_id = $3`,
        [orgId, ticket.project_id, input.incident_id],
      );
      const hotfix = hotfixRes.rows[0];
      if (!hotfix) {
        throw new NotFoundException();
      }

      if (ticket.status === "closed") {
        throw new ConflictException({ statusCode: 409, message: "ticket_closed" });
      }

      const sevRes = await client.query<{ selected_severity: SupportSeverity }>(
        `SELECT selected_severity
           FROM support_ticket_severity_decisions
          WHERE org_id = $1 AND ticket_id = $2
          ORDER BY created_at DESC, id DESC
          LIMIT 1`,
        [orgId, ticket.id],
      );
      const decidedSeverity = sevRes.rows[0]?.selected_severity ?? null;
      if (!decidedSeverity || !isHotfixEligibleSeverity(decidedSeverity)) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          message: "severity_not_hotfix_eligible",
          issues: [{ path: "severity", message: "severity_not_hotfix_eligible" }],
        });
      }

      if (hotfix.state === "CANCELLED") {
        throw new ConflictException({ statusCode: 409, message: "hotfix_cancelled" });
      }

      const existingRes = await client.query<{
        hotfix_id: string;
        created_at: Date;
        linked_by_github_user_id: string | number;
      }>(
        `SELECT l.hotfix_id, l.created_at, u.github_user_id AS linked_by_github_user_id
           FROM support_ticket_hotfix_links l
           JOIN users u ON u.id = l.created_by_user_id
          WHERE l.org_id = $1 AND l.ticket_id = $2`,
        [orgId, ticket.id],
      );
      const existing = existingRes.rows[0];
      if (existing) {
        if (existing.hotfix_id === hotfix.id) {
          await client.query("COMMIT");
          return SupportTicketHotfixLinkResponseSchema.parse({
            ticket_id: ticket.id,
            hotfix_id: hotfix.id,
            hotfix: {
              incident_id: hotfix.incident_id,
              severity: hotfix.severity,
              state: hotfix.state,
            },
            created: false,
            linked_by_github_user_id: Number(existing.linked_by_github_user_id),
            created_at: existing.created_at.toISOString(),
            requiresHuman: true,
          });
        }
        throw new ConflictException({ statusCode: 409, message: "ticket_hotfix_already_linked" });
      }

      const insRes = await client.query<{ created_at: Date }>(
        `INSERT INTO support_ticket_hotfix_links
           (org_id, ticket_id, hotfix_id, project_id, created_by_user_id)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING created_at`,
        [orgId, ticket.id, hotfix.id, ticket.project_id, actor.userId],
      );
      const inserted = insRes.rows[0]!;

      await writeAudit(client, {
        action: "support_ticket.hotfix_linked",
        orgId,
        actorUserId: actor.userId,
        actorGithubUserId: actor.githubUserId,
        targetType: "support_ticket",
        targetId: ticket.id,
        metadata: {
          productId: product.id,
          ticketId: ticket.id,
          hotfix_id: hotfix.id,
          incident_id: hotfix.incident_id,
        },
      });

      await client.query("COMMIT");
      return SupportTicketHotfixLinkResponseSchema.parse({
        ticket_id: ticket.id,
        hotfix_id: hotfix.id,
        hotfix: {
          incident_id: hotfix.incident_id,
          severity: hotfix.severity,
          state: hotfix.state,
        },
        created: true,
        linked_by_github_user_id: actor.githubUserId,
        created_at: inserted.created_at.toISOString(),
        requiresHuman: true,
      });
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Removes the hotfix link on `ticketId` (TICKET-HOTFIX-1). Returns 404 if no link exists.
   */
  async unlinkTicketHotfix(
    orgId: string,
    actor: {
      userId: string;
      githubUserId: number;
      roles: readonly string[];
      permissions: ReadonlySet<Permission>;
    },
    productId: string,
    ticketId: string,
  ): Promise<SupportTicketHotfixUnlinkResponse> {
    if (!actor.permissions.has("task:write")) {
      throw new ForbiddenException();
    }
    if (!UuidSchema.safeParse(productId).success || !UuidSchema.safeParse(ticketId).success) {
      throw new NotFoundException();
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const prodRes = await client.query<{ id: string }>(
        "SELECT id FROM support_products WHERE org_id = $1 AND id = $2",
        [orgId, productId],
      );
      const product = prodRes.rows[0];
      if (!product) {
        throw new NotFoundException();
      }

      const ticketRes = await client.query<{ id: string; project_id: string | null }>(
        `SELECT id, project_id
           FROM support_tickets
          WHERE org_id = $1 AND product_id = $2 AND id = $3
          FOR UPDATE`,
        [orgId, product.id, ticketId],
      );
      const ticket = ticketRes.rows[0];
      if (!ticket) {
        throw new NotFoundException();
      }
      if (ticket.project_id) {
        await verifyProjectScope({
          pool: client,
          orgId,
          userId: actor.userId,
          roles: actor.roles,
          requiredAccess: "write",
          projectId: ticket.project_id,
        });
      }

      const delRes = await client.query<{ hotfix_id: string; incident_id: string }>(
        `DELETE FROM support_ticket_hotfix_links l
          USING hotfixes h
          WHERE l.org_id = $1
            AND l.ticket_id = $2
            AND h.id = l.hotfix_id
            AND h.project_id = l.project_id
            AND h.org_id = l.org_id
          RETURNING l.hotfix_id, h.incident_id`,
        [orgId, ticket.id],
      );
      const removed = delRes.rows[0];
      if (!removed) {
        throw new NotFoundException();
      }

      await writeAudit(client, {
        action: "support_ticket.hotfix_unlinked",
        orgId,
        actorUserId: actor.userId,
        actorGithubUserId: actor.githubUserId,
        targetType: "support_ticket",
        targetId: ticket.id,
        metadata: {
          productId: product.id,
          ticketId: ticket.id,
          hotfix_id: removed.hotfix_id,
          incident_id: removed.incident_id,
        },
      });

      await client.query("COMMIT");
      return SupportTicketHotfixUnlinkResponseSchema.parse({
        ticket_id: ticket.id,
        hotfix_id: removed.hotfix_id,
        incident_id: removed.incident_id,
        removed: true,
        requiresHuman: true,
      });
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Returns the latest fix verification decision, whether it is currently effective, and up to 20
   * eligible deployed (non-withdrawn) releases for the ticket's environment (TICKET-FIXED-1).
   */
  async getFixVerification(
    orgId: string,
    actor: { userId: string; githubUserId: number },
    productId: string,
    ticketId: string,
  ): Promise<SupportTicketFixVerificationGetResponse> {
    if (!UuidSchema.safeParse(productId).success || !UuidSchema.safeParse(ticketId).success) {
      throw new NotFoundException();
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const prodRes = await client.query<{ id: string }>(
        "SELECT id FROM support_products WHERE org_id = $1 AND id = $2",
        [orgId, productId],
      );
      const product = prodRes.rows[0];
      if (!product) {
        throw new NotFoundException();
      }

      const row = await this.loadTicketRow(client, orgId, product.id, ticketId, true);
      if (!row) {
        throw new NotFoundException();
      }

      const { latest, effective, invalidReason } = await this.loadFixVerificationState(client, orgId, row);
      const eligibleReleases =
        row.kind === "bug" ? await this.loadEligibleReleasesForTicket(client, orgId, row) : [];

      await writeAudit(client, {
        action: "support_ticket.read",
        orgId,
        actorUserId: actor.userId,
        actorGithubUserId: actor.githubUserId,
        targetType: "support_ticket",
        targetId: row.id,
        metadata: {
          mode: "fix_verification",
          productId: product.id,
          ticketId: row.id,
        },
      });

      await client.query("COMMIT");

      return SupportTicketFixVerificationGetResponseSchema.parse({
        ticket_id: row.id,
        latest,
        effective,
        invalid_reason: invalidReason,
        eligible_releases: eligibleReleases,
        requiresHuman: true,
      });
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Records a human post-deploy fix verification decision (`fixed` or `not_fixed`) on a bug ticket
   * (TICKET-FIXED-1). Locks the ticket FOR UPDATE, requires `support_ticket:read` + `task:write`,
   * verifies `deployment_records` + non-withdrawn status, and audits IDs only in the same transaction.
   */
  async recordFixVerification(
    orgId: string,
    actor: {
      userId: string;
      githubUserId: number;
      roles: readonly string[];
      permissions: ReadonlySet<Permission>;
    },
    productId: string,
    ticketId: string,
    rawBody: unknown,
  ): Promise<SupportTicketFixVerificationCreateResponse> {
    const input = parseOr422(SupportTicketFixVerificationCreateSchema, rawBody);
    if (!actor.permissions.has("task:write")) {
      throw new ForbiddenException();
    }
    if (!UuidSchema.safeParse(productId).success || !UuidSchema.safeParse(ticketId).success) {
      throw new NotFoundException();
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const prodRes = await client.query<{ id: string }>(
        "SELECT id FROM support_products WHERE org_id = $1 AND id = $2",
        [orgId, productId],
      );
      const product = prodRes.rows[0];
      if (!product) {
        throw new NotFoundException();
      }

      const row = await this.loadTicketRow(client, orgId, product.id, ticketId, true);
      if (!row) {
        throw new NotFoundException();
      }

      await verifyProjectScope({
        pool: client,
        orgId,
        userId: actor.userId,
        roles: actor.roles,
        requiredAccess: "write",
        projectId: row.project_id,
      });

      if (row.kind !== "bug") {
        throw new UnprocessableEntityException({
          statusCode: 422,
          message: "ticket_not_a_bug",
          issues: [{ path: "ticket", message: "ticket_not_a_bug" }],
        });
      }

      if (input.outcome === "fixed") {
        const relRes = await client.query<{
          id: string;
          release_version: string;
          target_sha: string;
          release_manifest_digest: string | null;
        }>(
          `SELECT id, release_version, target_sha, release_manifest_digest
             FROM support_product_releases
            WHERE id = $1
              AND org_id = $2
              AND project_id = $3
              AND product_id = $4
              AND product_env_id = $5`,
          [input.product_release_id, orgId, row.project_id, row.product_id, row.product_env_id],
        );
        const release = relRes.rows[0];
        if (!release) {
          throw new NotFoundException();
        }
        if (release.release_manifest_digest === null) {
          throw new UnprocessableEntityException({
            statusCode: 422,
            message: "release_not_deployed",
            issues: [{ path: "product_release_id", message: "release_not_deployed" }],
          });
        }

        const depRes = await client.query<{
          id: string;
          seq: string | number;
          release_manifest_digest: string;
          target_sha: string;
          deployed_at: Date;
        }>(
          `SELECT id, seq, release_manifest_digest, target_sha, deployed_at
             FROM deployment_records
            WHERE org_id = $1
              AND project_id = $2
              AND kind = 'deployed'
              AND release_manifest_digest = $3
              AND target_sha = $4
            ORDER BY seq DESC
            LIMIT 1`,
          [orgId, row.project_id, release.release_manifest_digest, release.target_sha],
        );
        const dep = depRes.rows[0];
        if (!dep) {
          throw new UnprocessableEntityException({
            statusCode: 422,
            message: "release_not_deployed",
            issues: [{ path: "product_release_id", message: "release_not_deployed" }],
          });
        }

        const withdrawnRes = await client.query(
          `SELECT 1
             FROM deployment_records
            WHERE org_id = $1
              AND project_id = $2
              AND kind = 'withdrawn'
              AND seq > $3
            LIMIT 1`,
          [orgId, row.project_id, dep.seq],
        );
        if ((withdrawnRes.rowCount ?? 0) > 0) {
          throw new ConflictException({
            statusCode: 409,
            message: "deployment_withdrawn",
          });
        }

        const olderRes = await client.query<{ older: boolean }>(
          `SELECT ${olderReleaseDeployed("$1", "$2")} AS older FROM deployment_records d WHERE d.id = $3`,
          [orgId, row.project_id, dep.id],
        );
        if (olderRes.rows[0]?.older !== false) {
          throw new ConflictException({
            statusCode: 409,
            message: "older_release_deployed",
          });
        }

        // TICKET-REOPEN-1: If the ticket was previously verified fixed and subsequently reopened,
        // re-confirming fixed requires a different, newer deployment record (higher seq).
        const prevFixedBeforeReopenRes = await client.query<{
          deployment_record_id: string;
          deployment_seq: string | number;
        }>(
          `WITH latest_reopen AS (
             SELECT ae.id, ae.occurred_at
               FROM audit_events ae
              WHERE ae.org_id = $1
                AND ae.action = 'support_ticket.status_changed'
                AND ae.target_type = 'support_ticket'
                AND ae.target_id = $4
                AND ae.metadata->>'from' = 'closed'
                AND ae.metadata->>'to' = 'open'
              ORDER BY ae.id DESC
              LIMIT 1
           )
           SELECT v.deployment_record_id,
                  d.seq AS deployment_seq
             FROM latest_reopen reopen
             JOIN support_ticket_fix_verifications v
               ON v.org_id = $1
              AND v.ticket_id = $2
              AND v.project_id = $3
              AND v.outcome = 'fixed'
             JOIN deployment_records d
               ON d.id = v.deployment_record_id
              AND d.org_id = v.org_id
              AND d.project_id = v.project_id
             LEFT JOIN audit_events ae_fix
               ON ae_fix.org_id = $1
              AND ae_fix.action = 'support_ticket.fix_verified'
              AND ae_fix.target_type = 'support_ticket'
              AND ae_fix.target_id = $4
              AND ae_fix.metadata->>'verificationId' = v.id::text
            WHERE (
              (ae_fix.id IS NOT NULL AND ae_fix.id < reopen.id)
              OR (ae_fix.id IS NULL AND v.created_at <= reopen.occurred_at)
            )
            ORDER BY v.seq DESC
            LIMIT 1`,
          [orgId, row.id, row.project_id, row.id],
        );
        const prevFixedBeforeReopen = prevFixedBeforeReopenRes.rows[0];
        if (
          prevFixedBeforeReopen &&
          (dep.id === prevFixedBeforeReopen.deployment_record_id ||
            BigInt(dep.seq) <= BigInt(prevFixedBeforeReopen.deployment_seq))
        ) {
          throw new ConflictException({
            statusCode: 409,
            message: "newer_deployment_required",
          });
        }

        const insRes = await client.query<{ id: string; seq: string | number; created_at: Date }>(
          `INSERT INTO support_ticket_fix_verifications
             (org_id, ticket_id, project_id, outcome, product_release_id, deployment_record_id, method, reason, created_by_user_id)
           VALUES ($1, $2, $3, 'fixed', $4, $5, $6, NULL, $7)
           RETURNING id, seq, created_at`,
          [orgId, row.id, row.project_id, release.id, dep.id, input.method, actor.userId],
        );
        const inserted = insRes.rows[0]!;

        await writeAudit(client, {
          action: "support_ticket.fix_verified",
          orgId,
          actorUserId: actor.userId,
          actorGithubUserId: actor.githubUserId,
          targetType: "support_ticket",
          targetId: row.id,
          metadata: {
            productId: product.id,
            ticketId: row.id,
            verificationId: inserted.id,
            productReleaseId: release.id,
            deploymentRecordId: dep.id,
          },
        });

        await client.query("COMMIT");

        const verification = SupportTicketFixVerificationRecordSchema.parse({
          id: inserted.id,
          seq: Number(inserted.seq),
          outcome: "fixed",
          product_release_id: release.id,
          deployment_record_id: dep.id,
          release_version: release.release_version,
          target_sha: dep.target_sha,
          release_manifest_digest: dep.release_manifest_digest,
          deployed_at: dep.deployed_at.toISOString(),
          method: input.method,
          reason: null,
          verified_by_github_user_id: actor.githubUserId,
          verified_at: inserted.created_at.toISOString(),
        });
        const effective = inserted.created_at.getTime() >= dep.deployed_at.getTime();
        return SupportTicketFixVerificationCreateResponseSchema.parse({
          ticket_id: row.id,
          verification,
          effective,
          invalid_reason: effective ? null : "verification_before_deploy",
          requiresHuman: true,
        });
      }

      const redactedReason =
        input.reason !== undefined
          ? String(redactDeep(input.reason))
              .trim()
              .slice(0, SUPPORT_FIX_VERIFICATION_REASON_MAX_CHARS) || null
          : null;

      const insRes = await client.query<{ id: string; seq: string | number; created_at: Date }>(
        `INSERT INTO support_ticket_fix_verifications
           (org_id, ticket_id, project_id, outcome, product_release_id, deployment_record_id, method, reason, created_by_user_id)
         VALUES ($1, $2, $3, 'not_fixed', NULL, NULL, NULL, $4, $5)
         RETURNING id, seq, created_at`,
        [orgId, row.id, row.project_id, redactedReason, actor.userId],
      );
      const inserted = insRes.rows[0]!;

      await writeAudit(client, {
        action: "support_ticket.fix_rejected",
        orgId,
        actorUserId: actor.userId,
        actorGithubUserId: actor.githubUserId,
        targetType: "support_ticket",
        targetId: row.id,
        metadata: {
          productId: product.id,
          ticketId: row.id,
          verificationId: inserted.id,
        },
      });

      await client.query("COMMIT");

      const verification = SupportTicketFixVerificationRecordSchema.parse({
        id: inserted.id,
        seq: Number(inserted.seq),
        outcome: "not_fixed",
        product_release_id: null,
        deployment_record_id: null,
        release_version: null,
        target_sha: null,
        release_manifest_digest: null,
        deployed_at: null,
        method: null,
        reason: redactedReason,
        verified_by_github_user_id: actor.githubUserId,
        verified_at: inserted.created_at.toISOString(),
      });
      return SupportTicketFixVerificationCreateResponseSchema.parse({
        ticket_id: row.id,
        verification,
        effective: false,
        invalid_reason: "not_fixed",
        requiresHuman: true,
      });
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async requireProduct(
    orgId: string,
    productId: string,
  ): Promise<{ id: string; product_slug: string }> {
    if (!UuidSchema.safeParse(productId).success) {
      throw new NotFoundException();
    }
    const r = await this.pool.query<{ id: string; product_slug: string }>(
      "SELECT id, product_slug FROM support_products WHERE org_id = $1 AND id = $2",
      [orgId, productId],
    );
    if (!r.rows[0]) {
      throw new NotFoundException();
    }
    return r.rows[0];
  }

  private async requireProductId(orgId: string, productId: string): Promise<string> {
    const product = await this.requireProduct(orgId, productId);
    return product.id;
  }
}
