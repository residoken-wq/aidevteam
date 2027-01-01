import { Inject, Injectable } from "@nestjs/common";
import {
  AgentMonitorResponseSchema,
  deriveLiveStatus,
  type ActiveRunHeartbeatInput,
  type AgentMonitorAgent,
  type AgentMonitorResponse,
  type AgentMonitorWorker,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { DEFAULT_WORKER_LEASE_MS, type AppConfig } from "../config";
import { APP_CONFIG, DB_POOL } from "../tokens";

const MONITOR_ENTITY_LIMIT = 200;
const MONITOR_ACTIVE_RUNS_LIMIT = 1000;
const MONITOR_LIVE_INSTANCE_LIMIT = 1000;

interface ActiveRunRow {
  worker_id: string;
  agent_id: string | null;
  status: string;
  queued_at: Date;
  lease_expires_at: Date | null;
  last_heartbeat_at: Date | null;
  stopped_at: Date | null;
}

interface WorkerMonitorRow {
  id: string;
  slug: string;
  name: string;
  enabled: boolean;
  archived_at: Date | null;
  last_run_finished_at: Date | null;
}

interface AgentMonitorRow {
  id: string;
  slug: string;
  name: string;
  enabled: boolean;
  archived_at: Date | null;
}

@Injectable()
export class AgentMonitorService {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async getMonitor(orgId: string): Promise<AgentMonitorResponse> {
    const staleMs = this.config.agentMonitorStaleMs ?? DEFAULT_WORKER_LEASE_MS;
    const nowRes = await this.pool.query<{ now: Date }>("SELECT now() AS now");
    const now = nowRes.rows[0]!.now;

    const [instanceRes, activeRunsRes] = await Promise.all([
      // org_id is NULL for the shared in-process worker, which serves every org; a remote runner
      // belongs to one org and must not be visible to the others.
      this.pool.query<{ count: number }>(
        `SELECT count(*)::int AS count
           FROM (
             SELECT 1
               FROM worker_instances
              WHERE stopped_at IS NULL
                AND last_heartbeat_at > $1::timestamptz - ($2::bigint * interval '1 millisecond')
                AND (org_id = $4 OR org_id IS NULL)
              LIMIT $3
           ) sub`,
        [now, staleMs, MONITOR_LIVE_INSTANCE_LIMIT, orgId],
      ),
      this.pool.query<ActiveRunRow>(
        `SELECT ar.worker_id,
                t.agent_id,
                ar.status,
                ar.queued_at,
                ar.lease_expires_at,
                wi.last_heartbeat_at,
                wi.stopped_at
           FROM agent_runs ar
           INNER JOIN tasks t ON t.id = ar.task_id AND t.org_id = $1
           LEFT JOIN worker_instances wi ON wi.id = ar.lease_owner
          WHERE ar.org_id = $1
            AND ar.status IN ('QUEUED', 'RUNNING')
            AND ar.execution_mode = 'worker' -- assisted runs (MO-16C) have no worker, lease or heartbeat
          ORDER BY ar.queued_at ASC, ar.id ASC
          LIMIT $2`,
        [orgId, MONITOR_ACTIVE_RUNS_LIMIT],
      ),
    ]);

    const liveInstanceCount = Number(instanceRes.rows[0]?.count ?? 0);

    const runsByWorkerId = new Map<string, ActiveRunHeartbeatInput[]>();
    const oldestQueuedByWorkerId = new Map<string, Date>();
    const runsByAgentId = new Map<string, ActiveRunHeartbeatInput[]>();

    for (const r of activeRunsRes.rows) {
      const runInput: ActiveRunHeartbeatInput = {
        status: r.status,
        lease_expires_at: r.lease_expires_at,
        instance:
          r.last_heartbeat_at !== null
            ? {
                last_heartbeat_at: r.last_heartbeat_at,
                stopped_at: r.stopped_at,
              }
            : null,
      };

      const workerRuns = runsByWorkerId.get(r.worker_id);
      if (workerRuns) {
        workerRuns.push(runInput);
      } else {
        runsByWorkerId.set(r.worker_id, [runInput]);
      }

      if (r.status === "QUEUED" && !oldestQueuedByWorkerId.has(r.worker_id)) {
        oldestQueuedByWorkerId.set(r.worker_id, r.queued_at);
      }

      if (r.agent_id) {
        const agentRuns = runsByAgentId.get(r.agent_id);
        if (agentRuns) {
          agentRuns.push(runInput);
        } else {
          runsByAgentId.set(r.agent_id, [runInput]);
        }
      }
    }

    const activeWorkerIds = Array.from(runsByWorkerId.keys());
    const activeAgentIds = Array.from(runsByAgentId.keys());

    const [workersRes, agentsRes] = await Promise.all([
      this.pool.query<WorkerMonitorRow>(
        `SELECT w.id,
                w.slug,
                w.name,
                w.enabled,
                w.archived_at,
                (SELECT max(ar.finished_at)
                   FROM agent_runs ar
                  WHERE ar.org_id = $1
                    AND ar.worker_id = w.id
                    AND ar.status IN ('SUCCEEDED', 'FAILED', 'CANCELLED', 'INTERRUPTED')) AS last_run_finished_at
           FROM workers w
          WHERE w.org_id = $1
            AND (w.archived_at IS NULL OR w.id = ANY($2::uuid[]))
          ORDER BY w.created_at DESC, w.id ASC
          LIMIT $3`,
        [orgId, activeWorkerIds, MONITOR_ENTITY_LIMIT],
      ),
      this.pool.query<AgentMonitorRow>(
        `SELECT a.id,
                a.slug,
                a.name,
                a.enabled,
                a.archived_at
           FROM agents a
          WHERE a.org_id = $1
            AND (a.archived_at IS NULL OR a.id = ANY($2::uuid[]))
          ORDER BY a.created_at DESC, a.id ASC
          LIMIT $3`,
        [orgId, activeAgentIds, MONITOR_ENTITY_LIMIT],
      ),
    ]);

    const workers: AgentMonitorWorker[] = workersRes.rows.map((w) => {
      const derived = deriveLiveStatus({
        runs: runsByWorkerId.get(w.id) ?? [],
        enabled: w.enabled,
        archived: w.archived_at !== null,
        liveInstanceCount,
        now,
        staleMs,
      });
      const oldestQueued = oldestQueuedByWorkerId.get(w.id) ?? null;
      return {
        slug: w.slug,
        name: w.name,
        status: derived.status,
        disabled: derived.disabled,
        running_confirmed: derived.running_confirmed,
        running_unconfirmed: derived.running_unconfirmed,
        queued: derived.queued,
        oldest_queued_at: oldestQueued ? oldestQueued.toISOString() : null,
        last_run_finished_at: w.last_run_finished_at ? w.last_run_finished_at.toISOString() : null,
      };
    });

    const agents: AgentMonitorAgent[] = agentsRes.rows.map((a) => {
      const derived = deriveLiveStatus({
        runs: runsByAgentId.get(a.id) ?? [],
        enabled: a.enabled,
        archived: a.archived_at !== null,
        liveInstanceCount,
        now,
        staleMs,
      });
      return {
        slug: a.slug,
        name: a.name,
        status: derived.status,
        disabled: derived.disabled,
        running_confirmed: derived.running_confirmed,
        running_unconfirmed: derived.running_unconfirmed,
        queued: derived.queued,
      };
    });

    return AgentMonitorResponseSchema.parse({
      generated_at: now.toISOString(),
      stale_ms: staleMs,
      live_instance_count: liveInstanceCount,
      workers,
      agents,
    });
  }
}
