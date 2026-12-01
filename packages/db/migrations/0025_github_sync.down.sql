-- 0025_github_sync (down) — P5-03a

DROP TABLE IF EXISTS github_commit_statuses;
DROP TABLE IF EXISTS github_check_runs;
DROP TABLE IF EXISTS github_issues;
DROP TABLE IF EXISTS github_pull_requests;
DROP TABLE IF EXISTS project_repositories;
DROP TABLE IF EXISTS github_repositories;

DROP TRIGGER IF EXISTS github_webhook_deliveries_set_process_state ON github_webhook_deliveries;
DROP FUNCTION IF EXISTS github_webhook_deliveries_default_process_state();
DROP INDEX IF EXISTS github_webhook_deliveries_pending_idx;
ALTER TABLE github_webhook_deliveries DROP CONSTRAINT IF EXISTS github_webhook_deliveries_last_error_len_check;
ALTER TABLE github_webhook_deliveries DROP CONSTRAINT IF EXISTS github_webhook_deliveries_process_attempts_check;
ALTER TABLE github_webhook_deliveries DROP CONSTRAINT IF EXISTS github_webhook_deliveries_process_state_check;
ALTER TABLE github_webhook_deliveries DROP COLUMN IF EXISTS next_attempt_at;
ALTER TABLE github_webhook_deliveries DROP COLUMN IF EXISTS last_error;
ALTER TABLE github_webhook_deliveries DROP COLUMN IF EXISTS processed_at;
ALTER TABLE github_webhook_deliveries DROP COLUMN IF EXISTS process_attempts;
ALTER TABLE github_webhook_deliveries DROP COLUMN IF EXISTS process_state;
