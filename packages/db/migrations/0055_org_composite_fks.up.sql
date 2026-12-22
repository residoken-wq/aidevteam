-- 0055_org_composite_fks (up) — MO-08: composite org-scoped FKs and required parent UNIQUE constraints

-- 1. Parent UNIQUE constraints required by the new composite FKs
ALTER TABLE support_kb_documents
  ADD CONSTRAINT support_kb_documents_id_org_unique UNIQUE (id, org_id);

ALTER TABLE milestones
  ADD CONSTRAINT milestones_id_project_org_unique UNIQUE (id, project_id, org_id);

ALTER TABLE epics
  ADD CONSTRAINT epics_id_project_org_unique UNIQUE (id, project_id, org_id);

ALTER TABLE sprints
  ADD CONSTRAINT sprints_id_project_org_unique UNIQUE (id, project_id, org_id);

ALTER TABLE project_repositories
  ADD CONSTRAINT project_repositories_project_repo_org_unique UNIQUE (project_id, repo_id, org_id);

ALTER TABLE runner_credentials
  ADD CONSTRAINT runner_credentials_id_org_unique UNIQUE (id, org_id);

-- 2. Add new composite FKs as NOT VALID first
ALTER TABLE support_kb_edit_proposals
  ADD CONSTRAINT support_kb_edit_proposals_document_same_org_fk
    FOREIGN KEY (document_id, org_id) REFERENCES support_kb_documents (id, org_id) NOT VALID;

ALTER TABLE tasks
  ADD CONSTRAINT tasks_epic_same_org_fk
    FOREIGN KEY (epic_id, project_id, org_id) REFERENCES epics (id, project_id, org_id) NOT VALID,
  ADD CONSTRAINT tasks_sprint_same_org_fk
    FOREIGN KEY (sprint_id, project_id, org_id) REFERENCES sprints (id, project_id, org_id) NOT VALID;

ALTER TABLE epics
  ADD CONSTRAINT epics_milestone_same_org_fk
    FOREIGN KEY (milestone_id, project_id, org_id) REFERENCES milestones (id, project_id, org_id) NOT VALID;

ALTER TABLE task_pull_requests
  ADD CONSTRAINT task_pull_requests_project_repo_same_org_fk
    FOREIGN KEY (project_id, repo_id, org_id) REFERENCES project_repositories (project_id, repo_id, org_id) ON DELETE CASCADE NOT VALID;

ALTER TABLE worker_instances
  ADD CONSTRAINT worker_instances_runner_credential_same_org_fk
    FOREIGN KEY (runner_credential_id, org_id) REFERENCES runner_credentials (id, org_id) MATCH SIMPLE NOT VALID;

-- 3. Pre-validate check: count violating rows for each FK without logging row data
DO $$
DECLARE
  v_count bigint;
BEGIN
  SELECT count(*)::bigint INTO v_count
    FROM support_kb_edit_proposals p
   WHERE p.document_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM support_kb_documents d
        WHERE d.id = p.document_id AND d.org_id = p.org_id
     );
  IF v_count > 0 THEN
    RAISE EXCEPTION 'Cannot validate support_kb_edit_proposals_document_same_org_fk: % violating row(s) found', v_count;
  END IF;

  SELECT count(*)::bigint INTO v_count
    FROM tasks t
   WHERE t.epic_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM epics e
        WHERE e.id = t.epic_id AND e.project_id = t.project_id AND e.org_id = t.org_id
     );
  IF v_count > 0 THEN
    RAISE EXCEPTION 'Cannot validate tasks_epic_same_org_fk: % violating row(s) found', v_count;
  END IF;

  SELECT count(*)::bigint INTO v_count
    FROM tasks t
   WHERE t.sprint_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM sprints s
        WHERE s.id = t.sprint_id AND s.project_id = t.project_id AND s.org_id = t.org_id
     );
  IF v_count > 0 THEN
    RAISE EXCEPTION 'Cannot validate tasks_sprint_same_org_fk: % violating row(s) found', v_count;
  END IF;

  SELECT count(*)::bigint INTO v_count
    FROM epics e
   WHERE e.milestone_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM milestones m
        WHERE m.id = e.milestone_id AND m.project_id = e.project_id AND m.org_id = e.org_id
     );
  IF v_count > 0 THEN
    RAISE EXCEPTION 'Cannot validate epics_milestone_same_org_fk: % violating row(s) found', v_count;
  END IF;

  SELECT count(*)::bigint INTO v_count
    FROM task_pull_requests tpr
   WHERE NOT EXISTS (
     SELECT 1 FROM project_repositories pr
      WHERE pr.project_id = tpr.project_id AND pr.repo_id = tpr.repo_id AND pr.org_id = tpr.org_id
   );
  IF v_count > 0 THEN
    RAISE EXCEPTION 'Cannot validate task_pull_requests_project_repo_same_org_fk: % violating row(s) found', v_count;
  END IF;

  SELECT count(*)::bigint INTO v_count
    FROM worker_instances wi
   WHERE wi.runner_credential_id IS NOT NULL
     AND wi.org_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM runner_credentials rc
        WHERE rc.id = wi.runner_credential_id AND rc.org_id = wi.org_id
     );
  IF v_count > 0 THEN
    RAISE EXCEPTION 'Cannot validate worker_instances_runner_credential_same_org_fk: % violating row(s) found', v_count;
  END IF;
END
$$;

-- 4. Validate the new composite FKs
ALTER TABLE support_kb_edit_proposals
  VALIDATE CONSTRAINT support_kb_edit_proposals_document_same_org_fk;

ALTER TABLE tasks
  VALIDATE CONSTRAINT tasks_epic_same_org_fk,
  VALIDATE CONSTRAINT tasks_sprint_same_org_fk;

ALTER TABLE epics
  VALIDATE CONSTRAINT epics_milestone_same_org_fk;

ALTER TABLE task_pull_requests
  VALIDATE CONSTRAINT task_pull_requests_project_repo_same_org_fk;

ALTER TABLE worker_instances
  VALIDATE CONSTRAINT worker_instances_runner_credential_same_org_fk;

-- 5. Drop superseded narrower FKs (keep worker_instances_runner_credential_id_fkey because org_id is nullable)
ALTER TABLE support_kb_edit_proposals
  DROP CONSTRAINT IF EXISTS support_kb_edit_proposals_document_id_fkey;

ALTER TABLE tasks
  DROP CONSTRAINT IF EXISTS tasks_epic_same_project_fk,
  DROP CONSTRAINT IF EXISTS tasks_sprint_same_project_fk;

ALTER TABLE epics
  DROP CONSTRAINT IF EXISTS epics_milestone_same_project_fk;

ALTER TABLE task_pull_requests
  DROP CONSTRAINT IF EXISTS task_pull_requests_project_repo_fk;
