-- 0055_org_composite_fks (down) — MO-08: restore previous FKs and drop added composite FKs and UNIQUE constraints

-- 1. Restore replaced narrower FKs
ALTER TABLE task_pull_requests
  ADD CONSTRAINT task_pull_requests_project_repo_fk
    FOREIGN KEY (project_id, repo_id) REFERENCES project_repositories (project_id, repo_id) ON DELETE CASCADE;

ALTER TABLE epics
  ADD CONSTRAINT epics_milestone_same_project_fk
    FOREIGN KEY (milestone_id, project_id) REFERENCES milestones (id, project_id);

ALTER TABLE tasks
  ADD CONSTRAINT tasks_epic_same_project_fk
    FOREIGN KEY (epic_id, project_id) REFERENCES epics (id, project_id),
  ADD CONSTRAINT tasks_sprint_same_project_fk
    FOREIGN KEY (sprint_id, project_id) REFERENCES sprints (id, project_id);

ALTER TABLE support_kb_edit_proposals
  ADD CONSTRAINT support_kb_edit_proposals_document_id_fkey
    FOREIGN KEY (document_id) REFERENCES support_kb_documents (id);

-- 2. Drop composite FKs
ALTER TABLE worker_instances
  DROP CONSTRAINT IF EXISTS worker_instances_runner_credential_same_org_fk;

ALTER TABLE task_pull_requests
  DROP CONSTRAINT IF EXISTS task_pull_requests_project_repo_same_org_fk;

ALTER TABLE epics
  DROP CONSTRAINT IF EXISTS epics_milestone_same_org_fk;

ALTER TABLE tasks
  DROP CONSTRAINT IF EXISTS tasks_sprint_same_org_fk,
  DROP CONSTRAINT IF EXISTS tasks_epic_same_org_fk;

ALTER TABLE support_kb_edit_proposals
  DROP CONSTRAINT IF EXISTS support_kb_edit_proposals_document_same_org_fk;

-- 3. Drop parent UNIQUE constraints
ALTER TABLE runner_credentials
  DROP CONSTRAINT IF EXISTS runner_credentials_id_org_unique;

ALTER TABLE project_repositories
  DROP CONSTRAINT IF EXISTS project_repositories_project_repo_org_unique;

ALTER TABLE sprints
  DROP CONSTRAINT IF EXISTS sprints_id_project_org_unique;

ALTER TABLE epics
  DROP CONSTRAINT IF EXISTS epics_id_project_org_unique;

ALTER TABLE milestones
  DROP CONSTRAINT IF EXISTS milestones_id_project_org_unique;

ALTER TABLE support_kb_documents
  DROP CONSTRAINT IF EXISTS support_kb_documents_id_org_unique;
