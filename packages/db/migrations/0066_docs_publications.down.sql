-- 0066_docs_publications (down) — P9-05C

DROP TRIGGER IF EXISTS docs_drafts_enforce_mutation ON docs_drafts;
DROP FUNCTION IF EXISTS docs_drafts_enforce_mutation();

DROP TABLE IF EXISTS docs_publications;

ALTER TABLE docs_drafts
  DROP CONSTRAINT IF EXISTS docs_drafts_reviewer_not_author_check,
  DROP CONSTRAINT IF EXISTS docs_drafts_editors_no_null_check,
  DROP CONSTRAINT IF EXISTS docs_drafts_review_complete_check,
  DROP CONSTRAINT IF EXISTS docs_drafts_reviewed_digest_check,
  DROP CONSTRAINT IF EXISTS docs_drafts_release_manifest_fk,
  DROP CONSTRAINT IF EXISTS docs_drafts_id_project_org_unique,
  DROP COLUMN IF EXISTS reviewed_at,
  DROP COLUMN IF EXISTS reviewed_by,
  DROP COLUMN IF EXISTS reviewed_digest,
  DROP COLUMN IF EXISTS editor_user_ids,
  DROP COLUMN IF EXISTS release_manifest_digest;
