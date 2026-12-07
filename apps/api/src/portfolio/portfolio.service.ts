import { Inject, Injectable } from "@nestjs/common";
import {
  buildPortfolioLinks,
  computePortfolioRunSummary,
  PORTFOLIO_WINDOW_MS,
  PortfolioResponseSchema,
  type PortfolioItem,
  type PortfolioResponse,
  type PortfolioWindow,
  type ReleaseTrainState,
  type RunMetricRow,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { DEFAULT_WORKER_LEASE_MS, type AppConfig } from "../config";
import { hasOrgWideAccess } from "../rbac/project-scope";
import { APP_CONFIG, DB_POOL } from "../tokens";

interface ProjectRow {
  id: string;
  slug: string;
  name: string;
}

interface TaskCountsRow {
  project_id: string;
  backlog_count: number;
  todo_count: number;
  in_progress_count: number;
  in_review_count: number;
  done_count: number;
  cancelled_count: number;
  total: number;
}

interface RunDbRow {
  project_id: string;
  status: string;
  queued_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  available_at: Date;
  error_code: string | null;
  lease_expires_at: Date | null;
  last_heartbeat_at: Date | null;
  stopped_at: Date | null;
}

interface LastTrainRow {
  project_id: string;
  train_date: string;
  state: ReleaseTrainState;
}

interface LastManifestRow {
  project_id: string;
  digest: string;
  release_version: string;
  created_at: Date;
}

interface OpenHotfixRow {
  project_id: string;
  open_count: number;
}

interface ApprovalsCountRow {
  project_id: string;
  uat_count: number;
  production_count: number;
}

export interface GetPortfolioParams {
  orgId: string;
  userId: string;
  roles: readonly string[];
  window: PortfolioWindow;
  projectSlugs: readonly string[];
}

/**
 * Read-only executive portfolio service (P7-04).
 * Scopes every table by session org_id and applies project_assignments filtering
 * when the caller lacks org-wide read access. Never executes N+1 queries per project.
 */
@Injectable()
export class PortfolioService {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async getPortfolio(params: GetPortfolioParams): Promise<PortfolioResponse> {
    const windowMs = PORTFOLIO_WINDOW_MS[params.window];
    const staleMs = this.config.agentMonitorStaleMs ?? DEFAULT_WORKER_LEASE_MS;

    const nowRes = await this.pool.query<{ now: Date }>("SELECT now() AS now");
    const now = nowRes.rows[0]!.now;
    const rangeUtc = {
      from: new Date(now.getTime() - windowMs).toISOString(),
      to: now.toISOString(),
    };

    const scoped = !hasOrgWideAccess(params.roles, "read");
    const projectParams: unknown[] = [params.orgId];
    const projectClauses: string[] = ["p.org_id = $1", "p.archived_at IS NULL"];

    if (params.projectSlugs.length > 0) {
      projectParams.push([...new Set(params.projectSlugs)]);
      projectClauses.push(`p.slug = ANY($${projectParams.length}::text[])`);
    }

    if (scoped) {
      projectParams.push(params.userId);
      projectClauses.push(
        `EXISTS (
           SELECT 1
             FROM project_assignments pa
            WHERE pa.org_id = p.org_id
              AND pa.project_id = p.id
              AND pa.user_id = $${projectParams.length}
         )`,
      );
    }

    const projectsRes = await this.pool.query<ProjectRow>(
      `SELECT p.id, p.slug, p.name
         FROM projects p
        WHERE ${projectClauses.join(" AND ")}
        ORDER BY p.slug ASC, p.id ASC`,
      projectParams,
    );

    if (projectsRes.rows.length === 0) {
      return PortfolioResponseSchema.parse({
        generated_at: now.toISOString(),
        window: params.window,
        range_utc: rangeUtc,
        items: [],
      });
    }

    const projectIds = projectsRes.rows.map((p) => p.id);

    const [tasksRes, runsRes, trainsRes, manifestsRes, hotfixesRes, approvalsRes] = await Promise.all([
      this.pool.query<TaskCountsRow>(
        `SELECT t.project_id,
                COUNT(*) FILTER (WHERE t.status = 'BACKLOG')::int AS backlog_count,
                COUNT(*) FILTER (WHERE t.status = 'TODO')::int AS todo_count,
                COUNT(*) FILTER (WHERE t.status = 'IN_PROGRESS')::int AS in_progress_count,
                COUNT(*) FILTER (WHERE t.status = 'IN_REVIEW')::int AS in_review_count,
                COUNT(*) FILTER (WHERE t.status = 'DONE')::int AS done_count,
                COUNT(*) FILTER (WHERE t.status = 'CANCELLED')::int AS cancelled_count,
                COUNT(*)::int AS total
           FROM tasks t
          WHERE t.org_id = $1
            AND t.project_id = ANY($2::uuid[])
          GROUP BY t.project_id`,
        [params.orgId, projectIds],
      ),
      this.pool.query<RunDbRow>(
        `SELECT t.project_id,
                ar.status,
                ar.queued_at,
                ar.started_at,
                ar.finished_at,
                ar.available_at,
                ar.error_code,
                ar.lease_expires_at,
                wi.last_heartbeat_at,
                wi.stopped_at
           FROM agent_runs ar
           JOIN tasks t
             ON t.id = ar.task_id
            AND t.org_id = ar.org_id
           LEFT JOIN worker_instances wi
             ON wi.id = ar.lease_owner
          WHERE ar.org_id = $1
            AND t.project_id = ANY($2::uuid[])
            AND (
              ar.status IN ('QUEUED', 'RUNNING')
              OR (
                ar.finished_at > $3::timestamptz - ($4::bigint * interval '1 millisecond')
                AND ar.finished_at <= $3::timestamptz
              )
            )
          ORDER BY ar.queued_at DESC, ar.id DESC`,
        [params.orgId, projectIds, now, windowMs],
      ),
      this.pool.query<LastTrainRow>(
        `SELECT DISTINCT ON (rt.project_id)
                rt.project_id,
                rt.train_date::text AS train_date,
                rt.state
           FROM release_trains rt
          WHERE rt.org_id = $1
            AND rt.project_id = ANY($2::uuid[])
          ORDER BY rt.project_id, rt.train_date DESC, rt.created_at DESC, rt.id DESC`,
        [params.orgId, projectIds],
      ),
      this.pool.query<LastManifestRow>(
        `SELECT DISTINCT ON (rm.project_id)
                rm.project_id,
                rm.digest,
                rm.release_version,
                rm.created_at
           FROM release_manifests rm
          WHERE rm.org_id = $1
            AND rm.project_id = ANY($2::uuid[])
          ORDER BY rm.project_id, rm.created_at DESC, rm.id DESC`,
        [params.orgId, projectIds],
      ),
      this.pool.query<OpenHotfixRow>(
        `SELECT h.project_id,
                COUNT(*)::int AS open_count
           FROM hotfixes h
          WHERE h.org_id = $1
            AND h.project_id = ANY($2::uuid[])
            AND h.state NOT IN ('INCIDENT_POSTMORTEM', 'CANCELLED')
          GROUP BY h.project_id`,
        [params.orgId, projectIds],
      ),
      this.pool.query<ApprovalsCountRow>(
        `SELECT ra.project_id,
                COUNT(*) FILTER (WHERE ra.environment = 'uat')::int AS uat_count,
                COUNT(*) FILTER (WHERE ra.environment = 'production')::int AS production_count
           FROM release_approvals ra
          WHERE ra.org_id = $1
            AND ra.project_id = ANY($2::uuid[])
            AND ra.decision = 'approved'
            AND ra.decided_at > $3::timestamptz - ($4::bigint * interval '1 millisecond')
            AND ra.decided_at <= $3::timestamptz
          GROUP BY ra.project_id`,
        [params.orgId, projectIds, now, windowMs],
      ),
    ]);

    const tasksByProject = new Map(tasksRes.rows.map((r) => [r.project_id, r]));
    const runsByProject = new Map<string, RunMetricRow[]>();
    for (const r of runsRes.rows) {
      const list = runsByProject.get(r.project_id) ?? [];
      list.push({
        status: r.status,
        queued_at: r.queued_at,
        started_at: r.started_at,
        finished_at: r.finished_at,
        available_at: r.available_at,
        error_code: r.error_code,
        lease_expires_at: r.lease_expires_at,
        instance:
          r.last_heartbeat_at !== null
            ? { last_heartbeat_at: r.last_heartbeat_at, stopped_at: r.stopped_at }
            : null,
      });
      runsByProject.set(r.project_id, list);
    }
    const trainByProject = new Map(trainsRes.rows.map((r) => [r.project_id, r]));
    const manifestByProject = new Map(manifestsRes.rows.map((r) => [r.project_id, r]));
    const hotfixesByProject = new Map(hotfixesRes.rows.map((r) => [r.project_id, r.open_count]));
    const approvalsByProject = new Map(approvalsRes.rows.map((r) => [r.project_id, r]));

    const items: PortfolioItem[] = projectsRes.rows.map((p) => {
      const t = tasksByProject.get(p.id);
      const train = trainByProject.get(p.id);
      const manifest = manifestByProject.get(p.id);
      const approvals = approvalsByProject.get(p.id);

      return {
        project: {
          slug: p.slug,
          name: p.name,
        },
        tasks: {
          BACKLOG: t?.backlog_count ?? 0,
          TODO: t?.todo_count ?? 0,
          IN_PROGRESS: t?.in_progress_count ?? 0,
          IN_REVIEW: t?.in_review_count ?? 0,
          DONE: t?.done_count ?? 0,
          CANCELLED: t?.cancelled_count ?? 0,
          total: t?.total ?? 0,
        },
        runs: computePortfolioRunSummary(runsByProject.get(p.id) ?? [], {
          now,
          windowMs,
          staleMs,
        }),
        releases: {
          last_train: train
            ? {
                train_date: train.train_date,
                state: train.state,
              }
            : null,
          last_manifest: manifest
            ? {
                digest: manifest.digest,
                release_version: manifest.release_version,
                created_at:
                  manifest.created_at instanceof Date
                    ? manifest.created_at.toISOString()
                    : new Date(manifest.created_at).toISOString(),
              }
            : null,
          open_hotfixes: hotfixesByProject.get(p.id) ?? 0,
          approvals_in_window: {
            uat: approvals?.uat_count ?? 0,
            production: approvals?.production_count ?? 0,
          },
        },
        links: buildPortfolioLinks(p.slug, params.window),
      };
    });

    return PortfolioResponseSchema.parse({
      generated_at: now.toISOString(),
      window: params.window,
      range_utc: rangeUtc,
      items,
    });
  }
}
