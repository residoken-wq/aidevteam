#!/usr/bin/env node
/**
 * Seed realistic high-volume fake data into a *_test PostgreSQL database for P7-08 load testing.
 * Usage:
 *   TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/aidevteam_test node scripts/loadtest/seed-volume.mjs
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertTestDatabaseUrl, loadDbModule } from "./lib.mjs";

const ORG_SPECS = [
  { index: 1, slug: "loadtest-org-1", name: "Loadtest Org 1", runsCount: 50_000 },
  { index: 2, slug: "loadtest-org-2", name: "Loadtest Org 2", runsCount: 25_000 },
  { index: 3, slug: "loadtest-org-3", name: "Loadtest Org 3", runsCount: 25_000 },
];

const FAKE_USERS = [
  { githubUserId: 900000101, githubLogin: "test-loadtest-admin", role: "org_admin" },
  { githubUserId: 900000102, githubLogin: "test-loadtest-maint", role: "maintainer" },
  { githubUserId: 900000103, githubLogin: "test-loadtest-viewer", role: "viewer" },
];

const PROJECTS_PER_ORG = 20;
const AGENTS_PER_ORG = 10;
const WORKERS_PER_ORG = 5;
const TASKS_PER_ORG = 10_000;
const AUDIT_EVENTS_PER_ORG = 2_000;
const MANIFESTS_PER_ORG = 100;
const TRAINS_PER_ORG = 100;
const APPROVALS_PER_ORG = 200;
const HOTFIXES_PER_ORG = 6;
const PROVIDER_USAGE_PER_ORG = 1_000;
const MIN_TASKS_PER_ORG = 300;

export function assertMinTasksPerOrg(taskIds, orgSlug, minTasks = MIN_TASKS_PER_ORG) {
  if (taskIds.length < minTasks) {
    throw new Error(
      `Org ${orgSlug} has ${taskIds.length} tasks, but at least ${minTasks} tasks are required to seed active runs`,
    );
  }
}

export function parseSeedArgs(argv) {
  let databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || "";
  let reset = true;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--no-reset") {
      reset = false;
    } else if (arg === "--database-url" && argv[i + 1]) {
      databaseUrl = argv[++i];
    } else if (arg === "--help" || arg === "-h") {
      return { help: true, databaseUrl, reset };
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { help: false, databaseUrl, reset };
}

async function seedOrg(client, orgSpec, userIdsByRole, instanceIds) {
  const orgRes = await client.query(
    `INSERT INTO orgs (slug, name)
     VALUES ($1, $2)
     RETURNING id`,
    [orgSpec.slug, orgSpec.name],
  );
  const orgId = orgRes.rows[0].id;

  for (const roleKey of ["org_admin", "maintainer", "viewer", "project_member"]) {
    const roleRes = await client.query(
      `INSERT INTO roles (org_id, key, name)
       VALUES ($1, $2, $2)
       RETURNING id`,
      [orgId, roleKey],
    );
    const roleId = roleRes.rows[0].id;
    const userId = userIdsByRole.get(roleKey);
    if (userId) {
      await client.query(
        `INSERT INTO role_bindings (org_id, user_id, role_id)
         VALUES ($1, $2, $3)`,
        [orgId, userId, roleId],
      );
    }
  }

  const providerRes = await client.query(
    `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
     VALUES
       ($1, 'anthropic-main', 'Anthropic Main (Fake)', 'anthropic', 'env:AIDEV_SECRET_LOADTEST_ANTHROPIC', 'approved'),
       ($1, 'openai-main', 'OpenAI Main (Fake)', 'openai', 'env:AIDEV_SECRET_LOADTEST_OPENAI', 'approved')
     RETURNING id`,
    [orgId],
  );
  const primaryProviderId = providerRes.rows[0].id;

  const projectsRes = await client.query(
    `INSERT INTO projects (org_id, slug, name, description, created_by_user_id)
     SELECT $1,
            'proj-' || lpad(gs::text, 2, '0'),
            'Loadtest Project ' || lpad(gs::text, 2, '0'),
            'Synthetic volume test project ' || gs,
            $2
       FROM generate_series(1, $3) AS gs
     ORDER BY gs
     RETURNING id`,
    [orgId, userIdsByRole.get("org_admin"), PROJECTS_PER_ORG],
  );
  const projectIds = projectsRes.rows.map((r) => r.id);

  const agentsRes = await client.query(
    `INSERT INTO agents (org_id, slug, name, title, model, provider_account_id, enabled, created_by_user_id)
     SELECT $1,
            'agent-' || lpad(gs::text, 2, '0'),
            'Loadtest Agent ' || lpad(gs::text, 2, '0'),
            'Engineer',
            CASE WHEN gs % 2 = 0 THEN 'claude-sonnet-4-5' ELSE 'claude-haiku-4-5' END,
            $2,
            (gs <= 8),
            $3
       FROM generate_series(1, $4) AS gs
     ORDER BY gs
     RETURNING id`,
    [orgId, primaryProviderId, userIdsByRole.get("org_admin"), AGENTS_PER_ORG],
  );
  const agentIds = agentsRes.rows.map((r) => r.id);

  const workersRes = await client.query(
    `INSERT INTO workers (org_id, slug, name, type, workspace_path, project_id, enabled, created_by_user_id)
     SELECT $1,
            'worker-' || lpad(gs::text, 2, '0'),
            'Loadtest Worker ' || lpad(gs::text, 2, '0'),
            'mock',
            '/tmp/loadtest/' || $2 || '/worker-' || lpad(gs::text, 2, '0'),
            ($3::uuid[])[1 + ((gs - 1) % $4)],
            (gs <= 4),
            $5
       FROM generate_series(1, $6) AS gs
     ORDER BY gs
     RETURNING id`,
    [orgId, orgSpec.slug, projectIds, projectIds.length, userIdsByRole.get("org_admin"), WORKERS_PER_ORG],
  );
  const workerIds = workersRes.rows.map((r) => r.id);

  // 10,000 tasks per org (500 per project x 20 projects), inserted in BACKLOG then transitioned via valid updates.
  const tasksRes = await client.query(
    `INSERT INTO tasks (org_id, project_id, number, title, description, status, priority, agent_id, created_by_user_id, created_at, updated_at)
     SELECT $1,
            ($2::uuid[])[1 + ((gs - 1) % $3)],
            ((gs - 1) / $3) + 1,
            'Task ' || gs || ': loadtest feature-' || lpad((gs % 25)::text, 2, '0') || ' verification',
            'Synthetic task description for load testing #' || gs,
            'BACKLOG',
            (ARRAY['low', 'medium', 'high'])[1 + (gs % 3)],
            CASE WHEN gs % 10 = 0 THEN NULL ELSE ($4::uuid[])[1 + ((gs - 1) % $5)] END,
            $6,
            now() - ((gs % 43200) * interval '1 minute'),
            now() - ((gs % 20160) * interval '1 minute')
       FROM generate_series(1, $7) AS gs
     RETURNING id`,
    [orgId, projectIds, projectIds.length, agentIds, agentIds.length, userIdsByRole.get("org_admin"), TASKS_PER_ORG],
  );
  const taskIds = tasksRes.rows.map((r) => r.id);

  // Valid task status transitions:
  // number % 20 === 0 -> CANCELLED (5%)
  // number % 20 in 1..2 -> BACKLOG (10%)
  // number % 20 in 3..6 -> TODO (20%)
  // number % 20 in 7..9 -> IN_PROGRESS (15%)
  // number % 20 in 10..11 -> IN_REVIEW (10%)
  // number % 20 in 12..19 -> DONE (40%)
  await client.query(
    `UPDATE tasks
        SET status = 'CANCELLED',
            cancel_reason = 'Cancelled during synthetic loadtest seed'
      WHERE org_id = $1 AND (number % 20) = 0`,
    [orgId],
  );
  await client.query(
    `UPDATE tasks SET status = 'TODO' WHERE org_id = $1 AND (number % 20) >= 3`,
    [orgId],
  );
  await client.query(
    `UPDATE tasks SET status = 'IN_PROGRESS' WHERE org_id = $1 AND (number % 20) >= 7`,
    [orgId],
  );
  await client.query(
    `UPDATE tasks SET status = 'IN_REVIEW' WHERE org_id = $1 AND (number % 20) >= 10`,
    [orgId],
  );
  await client.query(
    `UPDATE tasks SET status = 'DONE' WHERE org_id = $1 AND (number % 20) >= 12`,
    [orgId],
  );

  // Agent runs: inserted in batches of at most taskIds.length so each task has at most 1 QUEUED/RUNNING
  // run at any time (agent_runs_one_active_per_task_uniq, migration 0050) while following agent_runs_enforce_transition.
  // Historical runs (gs > activeRunCeiling) are inserted and transitioned to terminal states first;
  // the 300 active runs (200 QUEUED, 100 RUNNING) are inserted last across 300 distinct tasks.
  assertMinTasksPerOrg(taskIds, orgSpec.slug);
  const activeRunCeiling = Math.min(300, orgSpec.runsCount);
  const activeQueuedCeiling = Math.min(200, activeRunCeiling);
  const createdByUserId = userIdsByRole.get("org_admin");

  for (let startGs = activeRunCeiling + 1; startGs <= orgSpec.runsCount; startGs += taskIds.length) {
    const endGs = Math.min(orgSpec.runsCount, startGs + taskIds.length - 1);
    await client.query(
      `INSERT INTO agent_runs (
         org_id, task_id, worker_id, status, attempt, queued_at, available_at,
         idempotency_key, retry_count, created_by_user_id
       )
       SELECT $1,
              ($2::uuid[])[1 + ((gs - 1) % $3)],
              ($4::uuid[])[1 + ((gs - 1) % $5)],
              'QUEUED',
              1,
              now() - ((((gs - $6)::numeric) / GREATEST(1, ($7 - $6))::numeric) * interval '30 days'),
              now() - ((((gs - $6)::numeric) / GREATEST(1, ($7 - $6))::numeric) * interval '30 days'),
              'lt_' || $8 || '_' || lpad(gs::text, 6, '0'),
              0,
              $9
         FROM generate_series($10::int, $11::int) AS gs`,
      [
        orgId,
        taskIds,
        taskIds.length,
        workerIds,
        workerIds.length,
        activeRunCeiling,
        orgSpec.runsCount,
        orgSpec.index,
        createdByUserId,
        startGs,
        endGs,
      ],
    );

    await client.query(
      `UPDATE agent_runs
          SET status = 'RUNNING',
              started_at = queued_at + ((1 + (split_part(idempotency_key, '_', 3)::int % 45)) * interval '1 second'),
              lease_owner = ($2::uuid[])[1 + (split_part(idempotency_key, '_', 3)::int % $3)]
        WHERE org_id = $1
          AND status = 'QUEUED'`,
      [orgId, instanceIds, instanceIds.length],
    );

    await client.query(
      `UPDATE agent_runs
          SET status = CASE
                WHEN (split_part(idempotency_key, '_', 3)::int % 100) < 78 THEN 'SUCCEEDED'
                WHEN (split_part(idempotency_key, '_', 3)::int % 100) < 93 THEN 'FAILED'
                WHEN (split_part(idempotency_key, '_', 3)::int % 100) < 98 THEN 'CANCELLED'
                ELSE 'INTERRUPTED'
              END,
              finished_at = started_at + ((5 + (split_part(idempotency_key, '_', 3)::int % 240)) * interval '1 second'),
              error_code = CASE
                WHEN (split_part(idempotency_key, '_', 3)::int % 100) BETWEEN 78 AND 92
                  THEN (ARRAY['worker_timeout', 'exit_nonzero', 'invalid_output', 'workspace_error', 'rate_limited'])[1 + (split_part(idempotency_key, '_', 3)::int % 5)]
                ELSE NULL
              END,
              output_summary = CASE
                WHEN (split_part(idempotency_key, '_', 3)::int % 100) < 78 THEN 'Synthetic run completed successfully'
                ELSE NULL
              END
        WHERE org_id = $1
          AND status = 'RUNNING'`,
      [orgId],
    );
  }

  if (activeRunCeiling > 0) {
    await client.query(
      `INSERT INTO agent_runs (
         org_id, task_id, worker_id, status, attempt, queued_at, available_at,
         idempotency_key, retry_count, created_by_user_id
       )
       SELECT $1,
              ($2::uuid[])[1 + ((gs - 1) % $3)],
              ($4::uuid[])[1 + ((gs - 1) % $5)],
              'QUEUED',
              CASE WHEN gs <= $6 AND gs % 2 = 0 THEN 2 ELSE 1 END,
              now() - ((gs % 30) * interval '1 minute'),
              CASE
                WHEN gs <= $6 AND gs % 2 = 0 THEN now() + interval '5 minutes'
                ELSE now() - ((gs % 30) * interval '1 minute')
              END,
              'lt_' || $7 || '_' || lpad(gs::text, 6, '0'),
              CASE WHEN gs <= $6 AND gs % 2 = 0 THEN 1 ELSE 0 END,
              $8
         FROM generate_series(1, $9::int) AS gs`,
      [
        orgId,
        taskIds,
        taskIds.length,
        workerIds,
        workerIds.length,
        activeQueuedCeiling,
        orgSpec.index,
        createdByUserId,
        activeRunCeiling,
      ],
    );

    if (activeRunCeiling > activeQueuedCeiling) {
      await client.query(
        `UPDATE agent_runs
            SET status = 'RUNNING',
                started_at = queued_at + interval '3 seconds',
                lease_owner = CASE
                  WHEN split_part(idempotency_key, '_', 3)::int % 10 = 0 THEN NULL
                  ELSE ($2::uuid[])[1 + (split_part(idempotency_key, '_', 3)::int % $3)]
                END,
                lease_expires_at = now() + interval '30 seconds'
          WHERE org_id = $1
            AND status = 'QUEUED'
            AND split_part(idempotency_key, '_', 3)::int > $4
            AND split_part(idempotency_key, '_', 3)::int <= $5`,
        [orgId, instanceIds, instanceIds.length, activeQueuedCeiling, activeRunCeiling],
      );
    }
  }

  // 2,000 audit_events per org
  await client.query(
    `INSERT INTO audit_events (org_id, actor_user_id, actor_github_user_id, action, target_type, target_id, request_id, metadata, occurred_at)
     SELECT $1,
            $2,
            $3,
            (ARRAY['task.created', 'task.transitioned', 'run.dispatched', 'run.finished', 'project.updated'])[1 + (gs % 5)],
            'task',
            'lt-target-' || gs,
            'req-lt-' || $4 || '-' || gs,
            jsonb_build_object('seq', gs, 'synthetic', true),
            now() - ((gs % 43200) * interval '1 minute')
       FROM generate_series(1, $5) AS gs`,
    [orgId, userIdsByRole.get("org_admin"), FAKE_USERS[0].githubUserId, orgSpec.index, AUDIT_EVENTS_PER_ORG],
  );

  // 100 release_manifests per org (5 per project)
  const manifestsRes = await client.query(
    `INSERT INTO release_manifests (
       org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id, created_at
     )
     SELECT $1,
            ($2::uuid[])[1 + ((gs - 1) % $3)],
            'sha256:' || lpad(to_hex($4 * 10000 + gs), 64, '0'),
            lpad(to_hex($4 * 10000 + gs), 40, 'a'),
            '1.' || ((gs - 1) / 10) || '.' || ((gs - 1) % 10),
            'release_train',
            jsonb_build_object('version', '1.' || ((gs - 1) / 10) || '.' || ((gs - 1) % 10), 'seq', gs)::text,
            $5,
            now() - ((gs % 30) * interval '1 day')
       FROM generate_series(1, $6) AS gs
     RETURNING id, project_id, digest, target_sha`,
    [orgId, projectIds, projectIds.length, orgSpec.index, FAKE_USERS[0].githubUserId, MANIFESTS_PER_ORG],
  );
  const manifestRows = manifestsRes.rows;

  // 100 release_trains per org (5 dates per project in last 14 days), inserted open then transitioned
  await client.query(
    `INSERT INTO release_trains (org_id, project_id, train_date, state, opened_by_github_user_id, created_at)
     SELECT $1,
            ($2::uuid[])[1 + ((gs - 1) % $3)],
            (CURRENT_DATE - (((gs - 1) / $3)::int))::date,
            'open',
            $4,
            now() - (((gs - 1) / $3) * interval '1 day')
       FROM generate_series(1, $5) AS gs`,
    [orgId, projectIds, projectIds.length, FAKE_USERS[0].githubUserId, TRAINS_PER_ORG],
  );

  await client.query(
    `UPDATE release_trains rt
        SET state = 'manifest_attached',
            manifest_id = sub.manifest_id
       FROM (
         SELECT DISTINCT ON (rt2.id)
                rt2.id AS train_id,
                rm.id AS manifest_id
           FROM release_trains rt2
           JOIN release_manifests rm
             ON rm.org_id = rt2.org_id
            AND rm.project_id = rt2.project_id
          WHERE rt2.org_id = $1
            AND rt2.train_date >= CURRENT_DATE - 3
          ORDER BY rt2.id, rm.created_at DESC
       ) sub
      WHERE rt.id = sub.train_id
        AND rt.state = 'open'`,
    [orgId],
  );

  // 200 release_approvals per org (100 uat, 100 production)
  const manifestIds = manifestRows.map((m) => m.id);
  const manifestProjectIds = manifestRows.map((m) => m.project_id);
  const manifestDigests = manifestRows.map((m) => m.digest);
  const manifestShas = manifestRows.map((m) => m.target_sha);

  await client.query(
    `INSERT INTO release_approvals (
       org_id, project_id, manifest_id, environment, decision, target_sha, release_manifest_digest,
       pipeline_run_id, approver_github_user_id, source_comment_id, source_repo_id, source_comment_url, decided_at
     )
     SELECT $1,
            ($2::uuid[])[1 + ((gs - 1) % $6)],
            ($3::uuid[])[1 + ((gs - 1) % $6)],
            CASE WHEN gs % 2 = 0 THEN 'production' ELSE 'uat' END,
            CASE WHEN gs % 20 = 0 THEN 'rejected' ELSE 'approved' END,
            ($4::text[])[1 + ((gs - 1) % $6)],
            ($5::text[])[1 + ((gs - 1) % $6)],
            'run-lt-' || $7 || '-' || gs,
            $8,
            ($7::bigint * 100000) + gs,
            9000000901,
            'https://github.com/example-org/example-repo/pull/' || gs || '#issuecomment-' || (($7::bigint * 100000) + gs),
            now() - ((gs % 30) * interval '1 day')
       FROM generate_series(1, $9) AS gs`,
    [
      orgId,
      manifestProjectIds,
      manifestIds,
      manifestShas,
      manifestDigests,
      manifestIds.length,
      orgSpec.index,
      FAKE_USERS[0].githubUserId,
      APPROVALS_PER_ORG,
    ],
  );

  // 6 hotfixes per org + hotfix_events
  const hotfixRes = await client.query(
    `INSERT INTO hotfixes (
       org_id, project_id, incident_id, severity, severity_justification, state, opened_by_github_user_id
     )
     SELECT $1,
            ($2::uuid[])[1 + ((gs - 1) % $3)],
            'INC-2026120' || ((gs - 1) % 7 + 1) || '-' || lpad(($4 * 100 + gs)::text, 3, '0'),
            CASE WHEN gs % 2 = 0 THEN 'SEV1' ELSE 'SEV2' END,
            'Synthetic loadtest incident justification for queue benchmark #' || gs,
            'INCIDENT_CONFIRMED',
            $5
       FROM generate_series(1, $6) AS gs
     RETURNING id, project_id, incident_id`,
    [orgId, projectIds, projectIds.length, orgSpec.index, FAKE_USERS[0].githubUserId, HOTFIXES_PER_ORG],
  );
  const hotfixIds = hotfixRes.rows.map((r) => r.id);
  const hotfixProjIds = hotfixRes.rows.map((r) => r.project_id);

  await client.query(
    `UPDATE hotfixes
        SET state = 'HOTFIX_BRANCH',
            branch_name = 'hotfix/' || incident_id || '-fix'
      WHERE org_id = $1
        AND id = ANY($2::uuid[])`,
    [orgId, hotfixIds.slice(0, 4)],
  );

  await client.query(
    `INSERT INTO hotfix_events (org_id, project_id, hotfix_id, from_state, to_state, actor_github_user_id, evidence)
     SELECT $1,
            ($2::uuid[])[gs],
            ($3::uuid[])[gs],
            NULL,
            'INCIDENT_CONFIRMED',
            $4,
            jsonb_build_object('synthetic', true, 'seq', gs)
       FROM generate_series(1, $5) AS gs`,
    [orgId, hotfixProjIds, hotfixIds, FAKE_USERS[0].githubUserId, hotfixIds.length],
  );

  // 1,000 provider_usage rows per org in the current Asia/Ho_Chi_Minh month
  await client.query(
    `INSERT INTO provider_usage (
       org_id, provider, model, purpose, status, reserved_usd_micros, cost_usd_micros,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, request_id, created_at, finished_at
     )
     SELECT $1,
            'anthropic',
            CASE WHEN gs % 3 = 0 THEN 'claude-haiku-4-5' ELSE 'claude-sonnet-4-5' END,
            (ARRAY['manager_plan', 'manager_review', 'coding_patch'])[1 + (gs % 3)],
            CASE WHEN gs % 20 = 0 THEN 'reserved' WHEN gs % 20 = 19 THEN 'failed' ELSE 'completed' END,
            50000,
            CASE WHEN gs % 20 = 0 THEN NULL ELSE 12000 + (gs % 40000) END,
            CASE WHEN gs % 20 = 0 THEN NULL ELSE 1500 + (gs % 5000) END,
            CASE WHEN gs % 20 = 0 THEN NULL ELSE 400 + (gs % 2000) END,
            CASE WHEN gs % 20 = 0 THEN NULL ELSE 200 + (gs % 1000) END,
            0,
            'req_lt_' || $2 || '_' || gs,
            (date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')
              + ((gs % 120) * interval '1 hour'),
            CASE WHEN gs % 20 = 0 THEN NULL ELSE now() - ((gs % 72) * interval '1 hour') END
       FROM generate_series(1, $3) AS gs`,
    [orgId, orgSpec.index, PROVIDER_USAGE_PER_ORG],
  );
}

export async function runSeedVolume(options) {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to seed volume data when NODE_ENV=production");
  }
  const { url, dbName } = assertTestDatabaseUrl(options.databaseUrl);
  const { createPool, migrateUp } = loadDbModule();
  const pool = createPool(url, { max: 4 });
  const t0 = performance.now();

  try {
    if (options.reset) {
      await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
      await migrateUp(pool);
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const userIdsByRole = new Map();
      for (const u of FAKE_USERS) {
        const userRes = await client.query(
          `INSERT INTO users (github_user_id, github_login)
           VALUES ($1, $2)
           ON CONFLICT (github_user_id) DO UPDATE SET github_login = EXCLUDED.github_login
           RETURNING id`,
          [u.githubUserId, u.githubLogin],
        );
        await client.query(
          `INSERT INTO user_allowlist (github_user_id, note)
           VALUES ($1, 'loadtest fake user')
           ON CONFLICT (github_user_id) DO NOTHING`,
          [u.githubUserId],
        );
        userIdsByRole.set(u.role, userRes.rows[0].id);
      }

      const instRes = await client.query(
        `INSERT INTO worker_instances (label, started_at, last_heartbeat_at, stopped_at, max_concurrency)
         SELECT 'loadtest-instance-' || gs,
                now() - interval '2 hours',
                CASE WHEN gs <= 4 THEN now() - interval '5 seconds' ELSE now() - interval '1 hour' END,
                CASE WHEN gs <= 4 THEN NULL ELSE now() - interval '1 hour' END,
                4
           FROM generate_series(1, 6) AS gs
         RETURNING id`,
      );
      const instanceIds = instRes.rows.slice(0, 4).map((r) => r.id);

      for (const orgSpec of ORG_SPECS) {
        await seedOrg(client, orgSpec, userIdsByRole, instanceIds);
      }

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }

    await pool.query("ANALYZE");

    const countsRes = await pool.query(`
      SELECT
        (SELECT count(*)::int FROM orgs) AS orgs,
        (SELECT count(*)::int FROM projects) AS projects,
        (SELECT count(*)::int FROM agents) AS agents,
        (SELECT count(*)::int FROM workers) AS workers,
        (SELECT count(*)::int FROM tasks) AS tasks,
        (SELECT count(*)::int FROM agent_runs) AS agent_runs,
        (SELECT count(*)::int FROM audit_events) AS audit_events,
        (SELECT count(*)::int FROM release_manifests) AS release_manifests,
        (SELECT count(*)::int FROM release_trains) AS release_trains,
        (SELECT count(*)::int FROM release_approvals) AS release_approvals,
        (SELECT count(*)::int FROM hotfixes) AS hotfixes,
        (SELECT count(*)::int FROM provider_usage) AS provider_usage
    `);

    const elapsedSec = ((performance.now() - t0) / 1000).toFixed(2);
    return { dbName, elapsedSec, counts: countsRes.rows[0] };
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseSeedArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(
      "Usage: TEST_DATABASE_URL=postgres://.../aidevteam_test node scripts/loadtest/seed-volume.mjs [--no-reset] [--database-url <url>]\n",
    );
    process.exit(0);
  }
  runSeedVolume(opts)
    .then((summary) => {
      process.stdout.write(`Seeded ${summary.dbName} in ${summary.elapsedSec}s\n`);
      process.stdout.write(`${JSON.stringify(summary.counts, null, 2)}\n`);
    })
    .catch((err) => {
      console.error("seed-volume failed:", err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
