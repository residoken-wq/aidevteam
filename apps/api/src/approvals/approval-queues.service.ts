import { Inject, Injectable } from "@nestjs/common";
import {
  APPROVAL_QUEUES_DISPLAY_ONLY_NOTE,
  APPROVAL_QUEUES_MAX_ITEMS,
  APPROVAL_QUEUES_MAX_RECEIPTS,
  APPROVAL_QUEUES_TRAIN_DAYS,
  buildApprovalQueueProjectTrainOverrides,
  buildApprovalQueueTrainWindow,
  evaluateApprovalWindow,
  safeManifestPrUrl,
  type ApprovalEnvironment,
  type ApprovalQueueHotfix,
  type ApprovalQueueTrain,
  type ApprovalQueueWindow,
  type ApprovalQueuesResponse,
  type ApprovalReceiptRow,
  type HotfixState,
  type ReleaseTrainState,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import type { AppConfig } from "../config";
import { PolicyService } from "../policy/policy.service";
import { APP_CONFIG, DB_POOL } from "../tokens";

interface TrainRow {
  project_slug: string;
  train_date: string;
  train_window: string;
  state: ReleaseTrainState;
  manifest_digest: string | null;
}

interface HotfixRow {
  project_slug: string;
  incident_id: string;
  severity: "SEV1" | "SEV2";
  state: HotfixState;
  manifest_digest: string | null;
  opened_at: Date;
  has_justification: boolean;
  latest_event_to_state: HotfixState | null;
  latest_event_at: Date | null;
  has_evidence: boolean;
}

interface ManifestWindowRow {
  id: string;
  project_id: string;
  project_slug: string;
  release_version: string;
  kind: "release_train" | "emergency_hotfix";
  digest: string;
  target_sha: string;
  canonical_json: string;
}

interface ReceiptRow {
  id: string;
  project_id: string;
  manifest_id: string;
  environment: string;
  decision: string;
  target_sha: string;
  release_manifest_digest: string;
  pipeline_run_id: string;
  approver_github_user_id: string;
  decided_at: Date;
}

/**
 * Read-only query service for Approval Center queues (P6-06b, O-07):
 * - Recent release trains (last 14 days)
 * - Unclosed emergency hotfixes (without exposing justification or evidence content)
 * - Display-only approval TTL windows evaluated against the active startup policy
 *
 * Org is always scoped from the caller's session. Never acts as a deploy gate.
 */
@Injectable()
export class ApprovalQueuesService {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly policyService: PolicyService,
  ) {}

  async getQueuesForOrg(orgId: string, now?: Date): Promise<ApprovalQueuesResponse> {
    const effectiveNow =
      now ?? (await this.pool.query<{ now: Date }>("SELECT now() AS now")).rows[0]!.now;
    const policyResult = this.policyService.getActivePolicy();
    const policyTz = policyResult.ok ? policyResult.policy.timezone : "UTC";
    const shouldLoadOrgSlug =
      policyResult.ok &&
      policyResult.policy.policy_version === "1.0.4" &&
      policyResult.policy.release_train.project_overrides.length > 0;

    const [trainsRes, hotfixesRes, manifestsRes, orgRes] = await Promise.all([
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
            AND rt.train_date >= (($4::timestamptz AT TIME ZONE $5)::date - ($2::int * INTERVAL '1 day'))::date
          ORDER BY rt.train_date DESC, rt.train_window DESC, rt.created_at DESC, rt.id DESC
          LIMIT $3`,
        [orgId, APPROVAL_QUEUES_TRAIN_DAYS, APPROVAL_QUEUES_MAX_ITEMS, effectiveNow, policyTz],
      ),
      this.pool.query<HotfixRow>(
        `SELECT p.slug AS project_slug,
                h.incident_id,
                h.severity,
                h.state,
                rm.digest AS manifest_digest,
                h.created_at AS opened_at,
                (char_length(btrim(h.severity_justification)) > 0) AS has_justification,
                le.to_state AS latest_event_to_state,
                le.created_at AS latest_event_at,
                EXISTS (
                  SELECT 1
                    FROM hotfix_events he2
                   WHERE he2.org_id = h.org_id
                     AND he2.project_id = h.project_id
                     AND he2.hotfix_id = h.id
                     AND he2.evidence <> '{}'::jsonb
                ) AS has_evidence
           FROM hotfixes h
           JOIN projects p
             ON p.id = h.project_id
            AND p.org_id = h.org_id
           LEFT JOIN release_manifests rm
             ON rm.id = h.manifest_id
            AND rm.project_id = h.project_id
            AND rm.org_id = h.org_id
           LEFT JOIN LATERAL (
             SELECT he.to_state,
                    he.created_at
               FROM hotfix_events he
              WHERE he.org_id = h.org_id
                AND he.project_id = h.project_id
                AND he.hotfix_id = h.id
              ORDER BY he.created_at DESC, he.id DESC
              LIMIT 1
           ) le ON true
          WHERE h.org_id = $1
            AND h.state NOT IN ('INCIDENT_POSTMORTEM', 'CANCELLED')
          ORDER BY h.created_at DESC, h.id DESC
          LIMIT $2`,
        [orgId, APPROVAL_QUEUES_MAX_ITEMS],
      ),
      this.pool.query<ManifestWindowRow>(
        `SELECT m.id,
                m.project_id,
                p.slug AS project_slug,
                m.release_version,
                m.kind,
                m.digest,
                m.target_sha,
                m.canonical_json
           FROM release_manifests m
           JOIN projects p
             ON p.id = m.project_id
            AND p.org_id = m.org_id
          WHERE m.org_id = $1
            AND EXISTS (
              SELECT 1
                FROM release_approvals ra
               WHERE ra.org_id = m.org_id
                 AND ra.manifest_id = m.id
                 AND ra.decision = 'approved'
                 AND ra.environment IN ('uat', 'production')
            )
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT $2`,
        [orgId, APPROVAL_QUEUES_MAX_ITEMS],
      ),
      shouldLoadOrgSlug
        ? this.pool.query<{ slug: string }>("SELECT slug FROM orgs WHERE id = $1", [orgId])
        : Promise.resolve({ rows: [] as Array<{ slug: string }> }),
    ]);

    const trains: ApprovalQueueTrain[] = trainsRes.rows.map((row) => ({
      project_slug: row.project_slug,
      train_date: row.train_date,
      train_window: row.train_window,
      state: row.state,
      manifest_digest: row.manifest_digest,
      manifest_pr_url: safeManifestPrUrl(row.manifest_digest, this.config.approvalRepo),
    }));

    const hotfixes: ApprovalQueueHotfix[] = hotfixesRes.rows.map((row) => ({
      project_slug: row.project_slug,
      incident_id: row.incident_id,
      severity: row.severity,
      state: row.state,
      manifest_digest: row.manifest_digest,
      manifest_pr_url: safeManifestPrUrl(row.manifest_digest, this.config.approvalRepo),
      opened_at: row.opened_at.toISOString(),
      latest_event:
        row.latest_event_to_state && row.latest_event_at
          ? {
              to_state: row.latest_event_to_state,
              recorded_at: row.latest_event_at.toISOString(),
            }
          : null,
      has_justification: Boolean(row.has_justification),
      has_evidence: Boolean(row.has_evidence),
    }));

    const trainWindow = buildApprovalQueueTrainWindow(policyResult, effectiveNow);
    const projectTrainOverrides = buildApprovalQueueProjectTrainOverrides({
      policyResult,
      orgSlug: orgRes.rows[0]?.slug ?? null,
      now: effectiveNow,
    });
    const approvalWindows: ApprovalQueueWindow[] = [];

    if (manifestsRes.rows.length > 0) {
      const manifestIds = manifestsRes.rows.map((m) => m.id);
      const receiptsRes = await this.pool.query<ReceiptRow>(
        `SELECT id,
                project_id,
                manifest_id,
                environment,
                decision,
                target_sha,
                release_manifest_digest,
                pipeline_run_id,
                approver_github_user_id::text,
                decided_at
           FROM release_approvals
          WHERE org_id = $1
            AND manifest_id = ANY($2::uuid[])
          ORDER BY decided_at DESC, id DESC
          LIMIT $3`,
        [orgId, manifestIds, APPROVAL_QUEUES_MAX_RECEIPTS],
      );

      const receiptsByManifest = new Map<string, ApprovalReceiptRow[]>();
      const approvedEnvsByManifest = new Map<string, Set<ApprovalEnvironment>>();

      for (const r of receiptsRes.rows) {
        const list = receiptsByManifest.get(r.manifest_id) ?? [];
        list.push({
          id: r.id,
          project_id: r.project_id,
          manifest_id: r.manifest_id,
          environment: r.environment,
          decision: r.decision,
          target_sha: r.target_sha,
          release_manifest_digest: r.release_manifest_digest,
          pipeline_run_id: r.pipeline_run_id,
          approver_github_user_id: Number(r.approver_github_user_id),
          decided_at: r.decided_at,
        });
        receiptsByManifest.set(r.manifest_id, list);

        if (
          r.decision === "approved" &&
          (r.environment === "uat" || r.environment === "production")
        ) {
          const envs = approvedEnvsByManifest.get(r.manifest_id) ?? new Set<ApprovalEnvironment>();
          envs.add(r.environment);
          approvedEnvsByManifest.set(r.manifest_id, envs);
        }
      }

      for (const m of manifestsRes.rows) {
        const envs = approvedEnvsByManifest.get(m.id);
        if (!envs) continue;
        const manifestReceipts = receiptsByManifest.get(m.id) ?? [];
        for (const env of ["production", "uat"] as const) {
          if (!envs.has(env)) continue;
          approvalWindows.push(
            evaluateApprovalWindow({
              policyResult,
              manifestId: m.id,
              projectId: m.project_id,
              projectSlug: m.project_slug,
              releaseVersion: m.release_version,
              kind: m.kind,
              digest: m.digest,
              targetSha: m.target_sha,
              canonicalJson: m.canonical_json,
              environment: env,
              receipts: manifestReceipts,
              now: effectiveNow,
            }),
          );
        }
      }
    }

    return {
      display_only: true,
      note: APPROVAL_QUEUES_DISPLAY_ONLY_NOTE,
      train_window: trainWindow,
      project_train_overrides: projectTrainOverrides,
      trains,
      hotfixes,
      approval_windows: approvalWindows,
    };
  }
}
