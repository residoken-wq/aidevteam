-- 0027_task_pull_requests (up) — P5-05: PR head repo tracking and task-PR linkage

ALTER TABLE github_pull_requests ADD COLUMN head_repo_id bigint;

CREATE TABLE task_pull_requests (
  org_id     uuid NOT NULL REFERENCES orgs (id),
  project_id uuid NOT NULL,
  task_id    uuid NOT NULL,
  repo_id    bigint NOT NULL,
  pr_number  integer NOT NULL,
  matched_by text NOT NULL CHECK (matched_by IN ('branch', 'title')),
  linked_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repo_id, pr_number, org_id),
  CONSTRAINT task_pull_requests_task_same_org_fk
    FOREIGN KEY (task_id, org_id) REFERENCES tasks (id, org_id) ON DELETE CASCADE,
  CONSTRAINT task_pull_requests_pr_fk
    FOREIGN KEY (repo_id, pr_number) REFERENCES github_pull_requests (repo_id, number) ON DELETE CASCADE,
  CONSTRAINT task_pull_requests_project_repo_fk
    FOREIGN KEY (project_id, repo_id) REFERENCES project_repositories (project_id, repo_id) ON DELETE CASCADE
);

CREATE INDEX task_pull_requests_org_task_idx ON task_pull_requests (org_id, task_id);
