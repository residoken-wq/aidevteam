-- 0025_github_sync (up) — P5-03a: GitHub sync tables and delivery processing state

ALTER TABLE github_webhook_deliveries ADD COLUMN process_state text;
ALTER TABLE github_webhook_deliveries ADD COLUMN process_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE github_webhook_deliveries ADD COLUMN processed_at timestamptz;
ALTER TABLE github_webhook_deliveries ADD COLUMN last_error text;
ALTER TABLE github_webhook_deliveries ADD COLUMN next_attempt_at timestamptz;

UPDATE github_webhook_deliveries
   SET process_state = CASE WHEN status = 'ignored' THEN 'skipped' ELSE 'pending' END;

ALTER TABLE github_webhook_deliveries ALTER COLUMN process_state SET NOT NULL;

ALTER TABLE github_webhook_deliveries
  ADD CONSTRAINT github_webhook_deliveries_process_state_check
  CHECK (process_state IN ('pending', 'done', 'skipped', 'failed'));

ALTER TABLE github_webhook_deliveries
  ADD CONSTRAINT github_webhook_deliveries_process_attempts_check
  CHECK (process_attempts >= 0);

ALTER TABLE github_webhook_deliveries
  ADD CONSTRAINT github_webhook_deliveries_last_error_len_check
  CHECK (last_error IS NULL OR char_length(last_error) <= 500);

CREATE OR REPLACE FUNCTION github_webhook_deliveries_default_process_state()
RETURNS trigger AS $$
BEGIN
  IF NEW.process_state IS NULL THEN
    NEW.process_state := CASE WHEN NEW.status = 'ignored' THEN 'skipped' ELSE 'pending' END;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER github_webhook_deliveries_set_process_state
  BEFORE INSERT ON github_webhook_deliveries
  FOR EACH ROW
  EXECUTE FUNCTION github_webhook_deliveries_default_process_state();

CREATE INDEX github_webhook_deliveries_pending_idx
  ON github_webhook_deliveries (received_at)
  WHERE process_state = 'pending';

CREATE TABLE github_repositories (
  id              bigint PRIMARY KEY,
  installation_id bigint,
  full_name       text NOT NULL UNIQUE,
  private         boolean,
  archived        boolean,
  default_branch  text,
  removed_at      timestamptz,
  gh_updated_at   timestamptz,
  synced_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE project_repositories (
  org_id                    uuid NOT NULL REFERENCES orgs(id),
  project_id                uuid NOT NULL,
  repo_id                   bigint NOT NULL REFERENCES github_repositories(id),
  created_at                timestamptz NOT NULL DEFAULT now(),
  created_by_github_user_id bigint,
  PRIMARY KEY (project_id, repo_id),
  UNIQUE (org_id, repo_id),
  CONSTRAINT project_repositories_project_same_org_fk
    FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id)
);

CREATE TABLE github_pull_requests (
  repo_id       bigint NOT NULL REFERENCES github_repositories(id),
  number        integer NOT NULL CHECK (number > 0),
  gh_id         bigint NOT NULL,
  title         text NOT NULL CHECK (char_length(title) <= 500),
  state         text NOT NULL CHECK (state IN ('open', 'closed')),
  merged        boolean NOT NULL DEFAULT false,
  draft         boolean NOT NULL DEFAULT false,
  head_ref      text NOT NULL,
  head_sha      text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  base_ref      text NOT NULL,
  base_sha      text NOT NULL CHECK (base_sha ~ '^[0-9a-f]{40}$'),
  author_login  text,
  html_url      text,
  gh_updated_at timestamptz NOT NULL,
  synced_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repo_id, number)
);

CREATE TABLE github_issues (
  repo_id       bigint NOT NULL REFERENCES github_repositories(id),
  number        integer NOT NULL CHECK (number > 0),
  gh_id         bigint NOT NULL,
  title         text NOT NULL CHECK (char_length(title) <= 500),
  state         text NOT NULL CHECK (state IN ('open', 'closed')),
  author_login  text,
  html_url      text,
  gh_updated_at timestamptz NOT NULL,
  synced_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repo_id, number)
);

CREATE TABLE github_check_runs (
  id           bigint PRIMARY KEY,
  repo_id      bigint NOT NULL REFERENCES github_repositories(id),
  head_sha     text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  name         text NOT NULL,
  status       text NOT NULL CHECK (status IN ('queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending')),
  conclusion   text,
  app_id       bigint,
  app_slug     text,
  started_at   timestamptz,
  completed_at timestamptz,
  synced_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX github_check_runs_repo_sha_idx ON github_check_runs (repo_id, head_sha);

CREATE TABLE github_commit_statuses (
  id            bigint PRIMARY KEY,
  repo_id       bigint NOT NULL REFERENCES github_repositories(id),
  sha           text NOT NULL CHECK (sha ~ '^[0-9a-f]{40}$'),
  context       text NOT NULL,
  state         text NOT NULL CHECK (state IN ('error', 'failure', 'pending', 'success')),
  gh_updated_at timestamptz NOT NULL,
  synced_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX github_commit_statuses_repo_sha_idx ON github_commit_statuses (repo_id, sha);
