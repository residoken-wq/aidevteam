import { Inject, Injectable } from "@nestjs/common";
import {
  buildPortfolioLinks,
  PORTFOLIO_WINDOW_MS,
  PortfolioResponseSchema,
  type PortfolioItem,
  type PortfolioResponse,
  type PortfolioWindow,
  type ReleaseTrainState,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { type AppConfig } from "../config";
import { hasOrgWideAccess } from "../rbac/project-scope";
import { EMPTY_PORTFOLIO_RUNS, queryPortfolioRunSummaries } from "../run-metrics/run-metrics.sql";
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

interface LastTrainRow {
  project_id: string;
  train_date: string;
  train_window: string;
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

    const [tasksRes, runsByProject, trainsRes, manifestsRes, hotfixesRes, approvalsRes] = await Promise.all([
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
      queryPortfolioRunSummaries(this.pool, {
        orgId: params.orgId,
        projectIds,
        now,
        windowMs,
      }),
      this.pool.query<LastTrainRow>(
        `SELECT DISTINCT ON (rt.project_id)
                rt.project_id,
                rt.train_date::text AS train_date,
                rt.train_window,
                rt.state
           FROM release_trains rt
          WHERE rt.org_id = $1
            AND rt.project_id = ANY($2::uuid[])
          ORDER BY rt.project_id, rt.train_date DESC, rt.train_window DESC, rt.created_at DESC, rt.id DESC`,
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
        runs: runsByProject.get(p.id) ?? EMPTY_PORTFOLIO_RUNS,
        releases: {
          last_train: train
            ? {
                train_date: train.train_date,
                train_window: train.train_window,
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
