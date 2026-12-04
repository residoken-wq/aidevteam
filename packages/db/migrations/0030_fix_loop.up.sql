-- 0030_fix_loop (up) — P5-08: Fix-review loop columns, partial unique index, and escalations table
ALTER TABLE pr_reviews
  ADD CONSTRAINT pr_reviews_id_org_unique UNIQUE (id, org_id);

ALTER TABLE agent_runs ADD COLUMN fix_review_id uuid;

ALTER TABLE agent_runs
  ADD CONSTRAINT agent_runs_fix_review_same_org_fk
    FOREIGN KEY (fix_review_id, org_id) REFERENCES pr_reviews (id, org_id);

CREATE UNIQUE INDEX agent_runs_active_or_succeeded_fix_review_uniq
  ON agent_runs (fix_review_id)
  WHERE fix_review_id IS NOT NULL AND status IN ('QUEUED', 'RUNNING', 'SUCCEEDED');

CREATE TABLE fix_loop_escalations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES orgs (id),
  task_id      uuid NOT NULL,
  repo_id      bigint NOT NULL,
  pr_number    integer NOT NULL,
  review_id    uuid NOT NULL,
  escalated_at timestamptz NOT NULL DEFAULT now(),
  reason       text NOT NULL CHECK (reason IN ('max_attempts', 'review_inconclusive')),
  CONSTRAINT fix_loop_escalations_task_same_org_fk
    FOREIGN KEY (task_id, org_id) REFERENCES tasks (id, org_id) ON DELETE CASCADE,
  CONSTRAINT fix_loop_escalations_review_same_org_fk
    FOREIGN KEY (review_id, org_id) REFERENCES pr_reviews (id, org_id) ON DELETE CASCADE,
  CONSTRAINT fix_loop_escalations_pr_fk
    FOREIGN KEY (repo_id, pr_number) REFERENCES github_pull_requests (repo_id, number) ON DELETE CASCADE,
  CONSTRAINT fix_loop_escalations_task_pr_review_unique
    UNIQUE (task_id, repo_id, pr_number, review_id)
);

CREATE INDEX fix_loop_escalations_org_task_pr_idx
  ON fix_loop_escalations (org_id, task_id, repo_id, pr_number, escalated_at DESC);
