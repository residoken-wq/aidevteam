-- 0026_task_contract_approval_issue (up) — P5-04: Task contract approval & GitHub issue link

ALTER TABLE tasks
  ADD COLUMN contract_approved_at timestamptz,
  ADD COLUMN contract_approved_by uuid REFERENCES users(id),
  ADD COLUMN contract_approved_sha256 text,
  ADD COLUMN github_issue_repo_id bigint REFERENCES github_repositories(id),
  ADD COLUMN github_issue_number integer,
  ADD COLUMN github_issue_url text,
  ADD COLUMN github_issue_created_at timestamptz;

ALTER TABLE tasks
  ADD CONSTRAINT tasks_contract_approved_sha256_check
  CHECK (contract_approved_sha256 IS NULL OR contract_approved_sha256 ~ '^[0-9a-f]{64}$');

ALTER TABLE tasks
  ADD CONSTRAINT tasks_contract_approval_group_check
  CHECK (
    (contract_approved_at IS NULL) = (contract_approved_by IS NULL) AND
    (contract_approved_at IS NULL) = (contract_approved_sha256 IS NULL)
  );

ALTER TABLE tasks
  ADD CONSTRAINT tasks_github_issue_number_check
  CHECK (github_issue_number IS NULL OR github_issue_number > 0);

ALTER TABLE tasks
  ADD CONSTRAINT tasks_github_issue_group_check
  CHECK (
    (github_issue_repo_id IS NULL) = (github_issue_number IS NULL) AND
    (github_issue_repo_id IS NULL) = (github_issue_url IS NULL) AND
    (github_issue_repo_id IS NULL) = (github_issue_created_at IS NULL)
  );

ALTER TABLE tasks
  ADD CONSTRAINT tasks_github_issue_repo_number_unique
  UNIQUE (github_issue_repo_id, github_issue_number);

CREATE OR REPLACE FUNCTION tasks_clear_contract_approval_on_change()
RETURNS trigger AS $$
BEGIN
  IF NEW.contract IS DISTINCT FROM OLD.contract THEN
    NEW.contract_approved_at := NULL;
    NEW.contract_approved_by := NULL;
    NEW.contract_approved_sha256 := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER tasks_clear_contract_approval_trg
  BEFORE UPDATE ON tasks
  FOR EACH ROW
  WHEN (NEW.contract IS DISTINCT FROM OLD.contract)
  EXECUTE FUNCTION tasks_clear_contract_approval_on_change();
