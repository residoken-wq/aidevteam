-- 0027_task_pull_requests (down) — P5-05

DROP TABLE IF EXISTS task_pull_requests;
ALTER TABLE github_pull_requests DROP COLUMN IF EXISTS head_repo_id;
