-- MO-08 Pre-deploy check (read-only).
-- Run against production before applying migration 0055_org_composite_fks.
-- Expected result: all counts = 0. If any count > 0, resolve data inconsistency before migrating.
-- The first query works on any schema. The second query needs migration 0051 (runner_credentials);
-- before 0051 the column does not exist and that check is trivially 0, so skip it.

SELECT
  'support_kb_edit_proposals_document_same_org_fk' AS constraint_name,
  count(*)::bigint AS violating_rows
FROM support_kb_edit_proposals p
WHERE p.document_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM support_kb_documents d
    WHERE d.id = p.document_id AND d.org_id = p.org_id
  )
UNION ALL
SELECT
  'tasks_epic_same_org_fk' AS constraint_name,
  count(*)::bigint AS violating_rows
FROM tasks t
WHERE t.epic_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM epics e
    WHERE e.id = t.epic_id AND e.project_id = t.project_id AND e.org_id = t.org_id
  )
UNION ALL
SELECT
  'tasks_sprint_same_org_fk' AS constraint_name,
  count(*)::bigint AS violating_rows
FROM tasks t
WHERE t.sprint_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM sprints s
    WHERE s.id = t.sprint_id AND s.project_id = t.project_id AND s.org_id = t.org_id
  )
UNION ALL
SELECT
  'epics_milestone_same_org_fk' AS constraint_name,
  count(*)::bigint AS violating_rows
FROM epics e
WHERE e.milestone_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM milestones m
    WHERE m.id = e.milestone_id AND m.project_id = e.project_id AND m.org_id = e.org_id
  )
UNION ALL
SELECT
  'task_pull_requests_project_repo_same_org_fk' AS constraint_name,
  count(*)::bigint AS violating_rows
FROM task_pull_requests tpr
WHERE NOT EXISTS (
  SELECT 1 FROM project_repositories pr
  WHERE pr.project_id = tpr.project_id AND pr.repo_id = tpr.repo_id AND pr.org_id = tpr.org_id
)
;

-- Only after 0051_runner_credentials has been applied:
SELECT
  'worker_instances_runner_credential_same_org_fk' AS constraint_name,
  count(*)::bigint AS violating_rows
FROM worker_instances wi
WHERE wi.runner_credential_id IS NOT NULL
  AND wi.org_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM runner_credentials rc
    WHERE rc.id = wi.runner_credential_id AND rc.org_id = wi.org_id
  );
