import { Inject, Injectable } from "@nestjs/common";
import {
  buildApproveLink,
  derivePendingReleaseStatus,
  parseReleaseManifest,
  safeCommentUrl,
  safePipelineRunUrl,
  type ApprovalDecision,
  type ApprovalEnvironment,
  type PendingReleaseApproval,
  type PendingReleaseImage,
  type PendingReleaseItem,
  type PendingReleasePipelineRun,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import type { AppConfig } from "../config";
import { APP_CONFIG, DB_POOL } from "../tokens";

interface ManifestRow {
  id: string;
  digest: string;
  target_sha: string;
  release_version: string;
  kind: "release_train" | "emergency_hotfix";
  canonical_json: string;
  created_at: Date;
  project_slug: string;
  total_count: number;
}

interface ManifestApprovalRow {
  id: string;
  manifest_id: string;
  environment: ApprovalEnvironment;
  decision: ApprovalDecision;
  approver_github_user_id: string | number;
  source_comment_url: string;
  decided_at: Date;
}

export interface ListPendingReleasesOptions {
  limit: number;
  onlyPending: boolean;
}

/**
 * Read-only query service for release manifests and their derived approval state.
 * Org is always scoped from the caller's session.
 */
@Injectable()
export class PendingReleasesService {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async listForOrg(
    orgId: string,
    options: ListPendingReleasesOptions,
  ): Promise<{ items: PendingReleaseItem[]; totalCount: number }> {
    const pendingFilter = options.onlyPending
      ? `AND NOT EXISTS (
           SELECT 1 FROM release_approvals ra
            WHERE ra.manifest_id = m.id
              AND ra.org_id = m.org_id
              AND ra.decision = 'rejected'
         )
         AND NOT (
           (m.kind = 'emergency_hotfix' AND EXISTS (
             SELECT 1 FROM release_approvals ra
              WHERE ra.manifest_id = m.id
                AND ra.org_id = m.org_id
                AND ra.environment = 'production'
                AND ra.decision = 'approved'
           ))
           OR
           (m.kind = 'release_train'
             AND EXISTS (
               SELECT 1 FROM release_approvals ra
                WHERE ra.manifest_id = m.id
                  AND ra.org_id = m.org_id
                  AND ra.environment = 'uat'
                  AND ra.decision = 'approved'
             )
             AND EXISTS (
               SELECT 1 FROM release_approvals ra
                WHERE ra.manifest_id = m.id
                  AND ra.org_id = m.org_id
                  AND ra.environment = 'production'
                  AND ra.decision = 'approved'
             ))
         )`
      : "";

    const manifestRes = await this.pool.query<ManifestRow>(
      `SELECT m.id,
              m.digest,
              m.target_sha,
              m.release_version,
              m.kind,
              m.canonical_json,
              m.created_at,
              p.slug AS project_slug,
              COUNT(*) OVER()::int AS total_count
         FROM release_manifests m
         JOIN projects p ON p.id = m.project_id AND p.org_id = m.org_id
        WHERE m.org_id = $1
          ${pendingFilter}
        ORDER BY m.created_at DESC, m.id DESC
        LIMIT $2`,
      [orgId, options.limit],
    );

    if (manifestRes.rows.length === 0) {
      return { items: [], totalCount: 0 };
    }

    const totalCount = manifestRes.rows[0]!.total_count;
    const manifestIds = manifestRes.rows.map((m) => m.id);

    const approvalsRes = await this.pool.query<ManifestApprovalRow>(
      `SELECT id,
              manifest_id,
              environment,
              decision,
              approver_github_user_id,
              source_comment_url,
              decided_at
         FROM release_approvals
        WHERE org_id = $1
          AND manifest_id = ANY($2::uuid[])
        ORDER BY decided_at DESC, id DESC`,
      [orgId, manifestIds],
    );

    const approvalsByManifest = new Map<string, PendingReleaseApproval[]>();
    for (const row of approvalsRes.rows) {
      const list = approvalsByManifest.get(row.manifest_id) ?? [];
      list.push({
        id: row.id,
        environment: row.environment,
        decision: row.decision,
        approverGithubUserId: Number(row.approver_github_user_id),
        decidedAt: row.decided_at.toISOString(),
        sourceCommentUrl: safeCommentUrl(row.source_comment_url, this.config.approvalRepo),
      });
      approvalsByManifest.set(row.manifest_id, list);
    }

    const items: PendingReleaseItem[] = manifestRes.rows.map((row) => {
      let invalid = false;
      let images: PendingReleaseImage[] = [];
      let pipelineRuns: PendingReleasePipelineRun[] = [];
      let migrations: string[] = [];
      let pullRequests: number[] = [];
      let rollbackPlan: string | null = null;

      try {
        const rawJson: unknown = JSON.parse(row.canonical_json);
        const parsed = parseReleaseManifest(rawJson);
        if (!parsed.ok) {
          invalid = true;
        } else {
          const m = parsed.manifest;
          images = m.images.map((img) => ({ name: img.name, ref: img.ref }));
          pipelineRuns = m.pipeline_runs.map((run) => ({
            workflow: run.workflow,
            runId: run.run_id,
            url: safePipelineRunUrl(run.run_id, this.config.approvalRepo),
          }));
          migrations = [...m.migrations];
          pullRequests = [...m.pull_requests];
          rollbackPlan = m.rollback_plan;
        }
      } catch {
        invalid = true;
      }

      const approvals = approvalsByManifest.get(row.id) ?? [];
      const status = derivePendingReleaseStatus(row.kind, approvals);
      const approveLink = buildApproveLink({
        status,
        digest: row.digest,
        approvalRepo: this.config.approvalRepo,
        invalid,
      });

      return {
        id: row.id,
        digest: row.digest,
        releaseVersion: row.release_version,
        kind: row.kind,
        targetSha: row.target_sha,
        projectSlug: row.project_slug,
        createdAt: row.created_at.toISOString(),
        invalid,
        images,
        pipelineRuns,
        migrations,
        pullRequests,
        rollbackPlan,
        approvals,
        status,
        approveLink,
      };
    });

    return { items, totalCount };
  }
}
