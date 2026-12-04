-- 0028_pr_reviews (up) — P5-06: Claude PR review queue, structured verdicts, and provider_usage purpose
ALTER TABLE provider_usage DROP CONSTRAINT IF EXISTS provider_usage_purpose_check;
ALTER TABLE provider_usage ADD CONSTRAINT provider_usage_purpose_check
  CHECK (purpose IN ('manager_plan', 'manager_review', 'coding_patch', 'pr_review'));

CREATE TABLE pr_reviews (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES orgs (id),
  project_id          uuid NOT NULL,
  task_id             uuid NOT NULL,
  repo_id             bigint NOT NULL,
  pr_number           integer NOT NULL,
  head_sha            text CHECK (head_sha IS NULL OR head_sha ~ '^[0-9a-f]{40}$'),
  base_sha            text CHECK (base_sha IS NULL OR base_sha ~ '^[0-9a-f]{40}$'),
  status              text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  verdict             text CHECK (verdict IS NULL OR verdict IN ('PASS', 'CHANGES_REQUIRED', 'INCONCLUSIVE')),
  inconclusive_reason text,
  findings            jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(findings) = 'array'),
  acceptance          jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(acceptance) = 'array'),
  summary             text,
  truncated           boolean NOT NULL DEFAULT false,
  model               text,
  provider_usage_id   uuid,
  requested_by        uuid NOT NULL REFERENCES users (id),
  requested_at        timestamptz NOT NULL DEFAULT now(),
  started_at          timestamptz,
  completed_at        timestamptz,
  lease_expires_at    timestamptz,
  CONSTRAINT pr_reviews_completed_iff_verdict CHECK ((status = 'completed') = (verdict IS NOT NULL)),
  CONSTRAINT pr_reviews_failed_has_reason CHECK (status <> 'failed' OR inconclusive_reason IS NOT NULL),
  CONSTRAINT pr_reviews_task_same_org_fk
    FOREIGN KEY (task_id, org_id) REFERENCES tasks (id, org_id) ON DELETE CASCADE,
  CONSTRAINT pr_reviews_project_same_org_fk
    FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id),
  CONSTRAINT pr_reviews_pr_fk
    FOREIGN KEY (repo_id, pr_number) REFERENCES github_pull_requests (repo_id, number) ON DELETE CASCADE
);

CREATE UNIQUE INDEX pr_reviews_active_pr_uniq
  ON pr_reviews (repo_id, pr_number)
  WHERE status IN ('queued', 'running');

CREATE INDEX pr_reviews_org_task_requested_idx
  ON pr_reviews (org_id, task_id, requested_at DESC, id DESC);

CREATE INDEX pr_reviews_status_requested_idx
  ON pr_reviews (status, requested_at ASC, id ASC);
