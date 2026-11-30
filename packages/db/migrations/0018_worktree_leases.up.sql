-- 0018_worktree_leases (up) — P4-05: Git worktree leases and shared locks
ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_id_org_unique UNIQUE (id, org_id);

CREATE TABLE worktree_leases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs (id),
  worker_id uuid NOT NULL,
  run_id uuid NOT NULL,
  repo_key text NOT NULL CHECK (char_length(repo_key) <= 200 AND char_length(btrim(repo_key)) >= 1),
  path text NOT NULL CHECK (char_length(path) <= 1000 AND char_length(btrim(path)) >= 1),
  branch text NOT NULL CHECK (
    branch ~ '^ai/[A-Za-z0-9._-]{1,100}$'
    AND branch !~ '\.\.'
    AND branch !~ '(\.lock|/)$'
    AND branch NOT IN ('main', 'master', 'develop', 'production', 'release', 'integration')
    AND branch !~ '^release/'
    AND branch !~ '^hotfix/'
  ),
  acquired_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  CONSTRAINT worktree_leases_run_same_org_fk FOREIGN KEY (run_id, org_id) REFERENCES agent_runs (id, org_id),
  CONSTRAINT worktree_leases_worker_same_org_fk FOREIGN KEY (worker_id, org_id) REFERENCES workers (id, org_id)
);

CREATE UNIQUE INDEX worktree_leases_active_path_unique ON worktree_leases (path) WHERE released_at IS NULL;
CREATE UNIQUE INDEX worktree_leases_active_repo_branch_unique ON worktree_leases (repo_key, branch) WHERE released_at IS NULL;
CREATE INDEX worktree_leases_org_run_idx ON worktree_leases (org_id, run_id);
