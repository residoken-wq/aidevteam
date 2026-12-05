-- 0032_release_approval_receipts (down) — P6-05

DROP INDEX IF EXISTS release_approval_verifications_state_created_idx;
DROP TABLE IF EXISTS release_approval_verifications;

DROP INDEX IF EXISTS release_approvals_org_project_decided_idx;
ALTER TABLE release_approvals
  DROP CONSTRAINT IF EXISTS release_approvals_source_comment_id_unique,
  DROP CONSTRAINT IF EXISTS release_approvals_manifest_same_project_fk,
  DROP CONSTRAINT IF EXISTS release_approvals_project_same_org_fk,
  DROP COLUMN IF EXISTS source_repo_id,
  DROP COLUMN IF EXISTS source_comment_id,
  DROP COLUMN IF EXISTS manifest_id,
  DROP COLUMN IF EXISTS project_id;

ALTER TABLE release_manifests
  DROP CONSTRAINT IF EXISTS release_manifests_id_project_org_unique;
