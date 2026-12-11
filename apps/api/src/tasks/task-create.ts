import type { Task } from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";
import { writeAudit } from "../audit";

export interface TaskRow {
  id: string;
  number: number;
  project_slug: string;
  title: string;
  description: string | null;
  status: Task["status"];
  priority: Task["priority"];
  agent_id: string | null;
  agent_slug: string | null;
  cancel_reason: string | null;
  epic_slug: string | null;
  sprint_number: number | null;
  required_capabilities: string[];
  created_at: Date;
  updated_at: Date;
}

export const TASK_SELECT = `SELECT t.id, t.number, p.slug AS project_slug, t.title, t.description, t.status, t.priority,
                       t.agent_id, a.slug AS agent_slug,
                       t.cancel_reason, e.slug AS epic_slug, s.number AS sprint_number,
                       t.required_capabilities, t.created_at, t.updated_at
                  FROM tasks t
                  JOIN projects p ON p.id = t.project_id AND p.org_id = t.org_id
                  LEFT JOIN agents a ON a.id = t.agent_id AND a.org_id = t.org_id
                  LEFT JOIN epics e ON e.id = t.epic_id AND e.project_id = t.project_id
                  LEFT JOIN sprints s ON s.id = t.sprint_id AND s.project_id = t.project_id`;

export interface CreateTaskInTxParams {
  orgId: string;
  projectId: string;
  userId: string;
  githubUserId: number;
  title: string;
  description?: string | null;
  priority?: Task["priority"];
  agentId?: string | null;
  epicId?: string | null;
  sprintId?: string | null;
  requiredCapabilities?: string[];
}

export async function findTaskById(c: PoolClient | Pool, orgId: string, id: string): Promise<TaskRow> {
  const r = await c.query<TaskRow>(`${TASK_SELECT} WHERE t.org_id = $1 AND t.id = $2`, [orgId, id]);
  return r.rows[0]!;
}

/**
 * Shared transactional task creation helper (P3-02, reused by P8-08B).
 * Caller must hold an open transaction on `c` and have already verified project write scope + non-archived state.
 */
export async function createTaskInTx(c: PoolClient, params: CreateTaskInTxParams): Promise<TaskRow> {
  // Serialise numbering per project; the unique (project_id, number) constraint is the backstop.
  await c.query("SELECT pg_advisory_xact_lock(hashtext('tasks:' || $1::text))", [params.projectId]);
  const r = await c.query<{ id: string }>(
    `INSERT INTO tasks (org_id, project_id, number, title, description, priority, agent_id, epic_id, sprint_id, required_capabilities, created_by_user_id)
     SELECT $1, $2, COALESCE(MAX(number), 0) + 1, $3, $4, $5, $6, $7, $8, $9, $10 FROM tasks WHERE project_id = $2
     RETURNING id`,
    [
      params.orgId,
      params.projectId,
      params.title,
      params.description ?? null,
      params.priority ?? "medium",
      params.agentId ?? null,
      params.epicId ?? null,
      params.sprintId ?? null,
      params.requiredCapabilities ?? [],
      params.userId,
    ],
  );
  const created = await findTaskById(c, params.orgId, r.rows[0]!.id);
  await writeAudit(c, {
    action: "task.created",
    orgId: params.orgId,
    actorUserId: params.userId,
    actorGithubUserId: params.githubUserId,
    targetType: "task",
    targetId: created.id,
    metadata: { project: created.project_slug, number: String(created.number) },
  });
  return created;
}
