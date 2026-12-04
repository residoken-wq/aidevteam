-- 0026_task_contract_approval_issue (down)

DROP TRIGGER IF EXISTS tasks_clear_contract_approval_trg ON tasks;
DROP FUNCTION IF EXISTS tasks_clear_contract_approval_on_change();

ALTER TABLE tasks
  DROP CONSTRAINT IF EXISTS tasks_github_issue_repo_number_unique,
  DROP CONSTRAINT IF EXISTS tasks_github_issue_group_check,
  DROP CONSTRAINT IF EXISTS tasks_github_issue_number_check,
  DROP CONSTRAINT IF EXISTS tasks_contract_approval_group_check,
  DROP CONSTRAINT IF EXISTS tasks_contract_approved_sha256_check,
  DROP COLUMN IF EXISTS github_issue_created_at,
  DROP COLUMN IF EXISTS github_issue_url,
  DROP COLUMN IF EXISTS github_issue_number,
  DROP COLUMN IF EXISTS github_issue_repo_id,
  DROP COLUMN IF EXISTS contract_approved_sha256,
  DROP COLUMN IF EXISTS contract_approved_by,
  DROP COLUMN IF EXISTS contract_approved_at;
