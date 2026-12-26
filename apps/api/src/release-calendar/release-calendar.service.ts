import { Inject, Injectable, UnprocessableEntityException } from "@nestjs/common";
import {
  APPROVAL_RECEIPTS_EXPORT_MAX_ROWS,
  buildApprovalReceiptsCsvExport,
  buildApprovalReceiptsFilename,
  buildApprovalReceiptsJsonExport,
  buildReleaseCalendarResponse,
  RELEASE_CALENDAR_TIMEZONE,
  type ApprovalDecision,
  type ApprovalEnvironment,
  type ApprovalReceiptExportRow,
  type ApprovalReceiptsExportFormat,
  type HotfixState,
  type ParsedTimeBound,
  type ReleaseCalendarResponse,
  type ReleaseTrainState,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { writeAudit } from "../audit";
import { hasOrgWideAccess } from "../rbac/project-scope";
import { DB_POOL } from "../tokens";

interface TrainRow {
  project_slug: string;
  train_date: string;
  train_window: string;
  state: ReleaseTrainState;
  manifest_digest: string | null;
}

interface ManifestRow {
  project_slug: string;
  digest: string;
  release_version: string;
  kind: "release_train" | "emergency_hotfix";
  created_at: Date;
}

interface ApprovalRow {
  project_slug: string;
  environment: ApprovalEnvironment;
  decision: ApprovalDecision;
  release_manifest_digest: string;
  decided_at: Date;
  approver_github_user_id: string;
}

interface HotfixRow {
  project_slug: string;
  incident_id: string;
  severity: "SEV1" | "SEV2";
  state: HotfixState;
  created_at: Date;
}

interface ExportReceiptDbRow {
  id: string;
  project_slug: string;
  environment: ApprovalEnvironment;
  decision: ApprovalDecision;
  target_sha: string;
  release_manifest_digest: string;
  pipeline_run_id: string;
  approver_github_user_id: string;
  decided_at: Date;
  recorded_at: Date;
  source_repo_id: string;
  source_comment_id: string;
  source_comment_url: string;
}

export interface ExportReceiptsResult {
  filename: string;
  contentType: string;
  body: string;
}

/**
 * Read-only release/approval calendar and immutable receipt archival export service (P7-05, O-07).
 * Never exposes audit metadata, manifest canonical_json, or hotfix severity_justification.
 * Never approves or mutates release state; export writes only an audit event.
 */
@Injectable()
export class ReleaseCalendarService {
  private readonly defaultExportMaxRows = APPROVAL_RECEIPTS_EXPORT_MAX_ROWS;

  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

  async getOrgTimezone(orgId: string): Promise<string> {
    const res = await this.pool.query<{ timezone: string }>(
      "SELECT timezone FROM orgs WHERE id = $1 AND archived_at IS NULL",
      [orgId],
    );
    return res.rows[0]?.timezone ?? RELEASE_CALENDAR_TIMEZONE;
  }

  async getOrgTimezoneAndNow(orgId: string): Promise<{ timezone: string; now: Date }> {
    const res = await this.pool.query<{ timezone: string; now: Date }>(
      "SELECT timezone, now() AS now FROM orgs WHERE id = $1 AND archived_at IS NULL",
      [orgId],
    );
    if (res.rows[0]) {
      return { timezone: res.rows[0].timezone, now: res.rows[0].now };
    }
    const nowRes = await this.pool.query<{ now: Date }>("SELECT now() AS now");
    return { timezone: RELEASE_CALENDAR_TIMEZONE, now: nowRes.rows[0]!.now };
  }

  async getCalendar(params: {
    orgId: string;
    userId: string;
    roles: readonly string[];
    month: string;
    timezone: string;
    rangeUtc: { from: string; to: string };
    startTimestampLocal: string;
    projectSlug?: string;
  }): Promise<ReleaseCalendarResponse> {
    const scoped = !hasOrgWideAccess(params.roles, "read");
    const monthStartDate = `${params.month}-01`;

    const buildScopeFilter = (
      baseParams: unknown[],
      projectAlias: string,
    ): { sql: string; params: unknown[] } => {
      const nextParams = [...baseParams];
      const clauses: string[] = [];

      if (params.projectSlug) {
        nextParams.push(params.projectSlug);
        clauses.push(`AND ${projectAlias}.slug = $${nextParams.length}`);
      }

      if (scoped) {
        nextParams.push(params.userId);
        clauses.push(`AND EXISTS (
          SELECT 1 FROM project_assignments pa
           WHERE pa.org_id = ${projectAlias}.org_id
             AND pa.project_id = ${projectAlias}.id
             AND pa.user_id = $${nextParams.length}
        )`);
      }

      return { sql: clauses.join("\n             "), params: nextParams };
    };

    const trainFilter = buildScopeFilter([params.orgId, monthStartDate], "p");
    const tsFilter = buildScopeFilter([params.orgId, params.startTimestampLocal, params.timezone], "p");

    const [trainsRes, manifestsRes, approvalsRes, hotfixesRes] = await Promise.all([
      this.pool.query<TrainRow>(
        `SELECT p.slug AS project_slug,
                rt.train_date::text AS train_date,
                rt.train_window,
                rt.state,
                rm.digest AS manifest_digest
           FROM release_trains rt
           JOIN projects p
             ON p.id = rt.project_id
            AND p.org_id = rt.org_id
           LEFT JOIN release_manifests rm
             ON rm.id = rt.manifest_id
            AND rm.project_id = rt.project_id
            AND rm.org_id = rt.org_id
          WHERE rt.org_id = $1
            AND rt.train_date >= $2::date
            AND rt.train_date < ($2::date + interval '1 month')::date
            ${trainFilter.sql}
          ORDER BY rt.train_date ASC, rt.train_window ASC, p.slug ASC, rt.id ASC`,
        trainFilter.params,
      ),
      this.pool.query<ManifestRow>(
        `SELECT p.slug AS project_slug,
                rm.digest,
                rm.release_version,
                rm.kind,
                rm.created_at
           FROM release_manifests rm
           JOIN projects p
             ON p.id = rm.project_id
            AND p.org_id = rm.org_id
          WHERE rm.org_id = $1
            AND rm.created_at >= ($2::timestamp AT TIME ZONE $3)
            AND rm.created_at < (($2::timestamp + interval '1 month') AT TIME ZONE $3)
            ${tsFilter.sql}
          ORDER BY rm.created_at ASC, p.slug ASC, rm.id ASC`,
        tsFilter.params,
      ),
      this.pool.query<ApprovalRow>(
        `SELECT p.slug AS project_slug,
                ra.environment,
                ra.decision,
                ra.release_manifest_digest,
                ra.decided_at,
                ra.approver_github_user_id::text AS approver_github_user_id
           FROM release_approvals ra
           JOIN projects p
             ON p.id = ra.project_id
            AND p.org_id = ra.org_id
          WHERE ra.org_id = $1
            AND ra.decided_at >= ($2::timestamp AT TIME ZONE $3)
            AND ra.decided_at < (($2::timestamp + interval '1 month') AT TIME ZONE $3)
            ${tsFilter.sql}
          ORDER BY ra.decided_at ASC, p.slug ASC, ra.id ASC`,
        tsFilter.params,
      ),
      this.pool.query<HotfixRow>(
        `SELECT p.slug AS project_slug,
                h.incident_id,
                h.severity,
                h.state,
                h.created_at
           FROM hotfixes h
           JOIN projects p
             ON p.id = h.project_id
            AND p.org_id = h.org_id
          WHERE h.org_id = $1
            AND h.created_at >= ($2::timestamp AT TIME ZONE $3)
            AND h.created_at < (($2::timestamp + interval '1 month') AT TIME ZONE $3)
            ${tsFilter.sql}
          ORDER BY h.created_at ASC, p.slug ASC, h.id ASC`,
        tsFilter.params,
      ),
    ]);

    return buildReleaseCalendarResponse({
      month: params.month,
      timezone: params.timezone,
      project: params.projectSlug ?? null,
      rangeUtc: params.rangeUtc,
      trains: trainsRes.rows,
      manifests: manifestsRes.rows,
      approvals: approvalsRes.rows,
      hotfixes: hotfixesRes.rows,
    });
  }

  async exportApprovalReceipts(
    params: {
      orgId: string;
      orgSlug: string;
      actorUserId: string;
      actorGithubUserId: number;
      format: ApprovalReceiptsExportFormat;
      from: ParsedTimeBound;
      to: ParsedTimeBound;
      projectSlug?: string;
    },
    maxRows: number = this.defaultExportMaxRows,
  ): Promise<ExportReceiptsResult> {
    const sqlParams: unknown[] = [params.orgId, params.from.queryIso, params.to.queryIso];
    const where: string[] = [
      "ra.org_id = $1",
      "ra.decided_at >= $2::timestamptz",
      params.to.exclusiveEnd
        ? "ra.decided_at < $3::timestamptz"
        : "ra.decided_at <= $3::timestamptz",
    ];

    if (params.projectSlug) {
      sqlParams.push(params.projectSlug);
      where.push(`p.slug = $${sqlParams.length}`);
    }

    sqlParams.push(maxRows + 1);
    const limitIdx = sqlParams.length;

    const res = await this.pool.query<ExportReceiptDbRow>(
      `SELECT ra.id,
              p.slug AS project_slug,
              ra.environment,
              ra.decision,
              ra.target_sha,
              ra.release_manifest_digest,
              ra.pipeline_run_id,
              ra.approver_github_user_id::text AS approver_github_user_id,
              ra.decided_at,
              ra.recorded_at,
              ra.source_repo_id::text AS source_repo_id,
              ra.source_comment_id::text AS source_comment_id,
              ra.source_comment_url
         FROM release_approvals ra
         JOIN projects p
           ON p.id = ra.project_id
          AND p.org_id = ra.org_id
        WHERE ${where.join(" AND ")}
        ORDER BY ra.decided_at ASC, ra.id ASC
        LIMIT $${limitIdx}::int`,
      sqlParams,
    );

    if (res.rows.length > maxRows) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: "export_row_limit_exceeded",
        issues: [
          {
            path: "from",
            message: `Số lượng biên nhận vượt quá giới hạn ${maxRows} dòng. Vui lòng thu hẹp khoảng thời gian.`,
          },
        ],
      });
    }

    const rows: ApprovalReceiptExportRow[] = res.rows.map((r) => ({
      id: r.id,
      project_slug: r.project_slug,
      environment: r.environment,
      decision: r.decision,
      target_sha: r.target_sha,
      release_manifest_digest: r.release_manifest_digest,
      pipeline_run_id: r.pipeline_run_id,
      approver_github_user_id: Number(r.approver_github_user_id),
      decided_at: r.decided_at.toISOString(),
      recorded_at: r.recorded_at.toISOString(),
      source_repo_id: Number(r.source_repo_id),
      source_comment_id: Number(r.source_comment_id),
      source_comment_url: r.source_comment_url,
    }));

    const range = {
      from: params.from.displayIso,
      to: params.to.displayIso,
    };

    await writeAudit(this.pool, {
      action: "approval.receipts_exported",
      orgId: params.orgId,
      actorUserId: params.actorUserId,
      actorGithubUserId: params.actorGithubUserId,
      targetType: "approval_receipts_export",
      targetId: params.projectSlug ?? null,
      metadata: {
        format: params.format,
        row_count: rows.length,
        range: `${range.from}..${range.to}`,
      },
    });

    const filename = buildApprovalReceiptsFilename({
      orgSlug: params.orgSlug,
      fromLabel: params.from.dateLabel,
      toLabel: params.to.dateLabel,
      format: params.format,
    });

    if (params.format === "json") {
      const payload = buildApprovalReceiptsJsonExport({
        orgSlug: params.orgSlug,
        range,
        rows,
      });
      return {
        filename,
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify(payload, null, 2),
      };
    }

    return {
      filename,
      contentType: "text/csv; charset=utf-8",
      body: buildApprovalReceiptsCsvExport(rows),
    };
  }
}
