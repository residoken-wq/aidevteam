-- 0063_docs_drafts (down) — P9-01B

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM provider_usage WHERE purpose = 'docs_draft') THEN
    RAISE EXCEPTION 'cannot revert 0063_docs_drafts: provider_usage contains docs_draft records';
  END IF;
END;
$$;

DROP TABLE IF EXISTS docs_drafts;

ALTER TABLE provider_usage DROP CONSTRAINT IF EXISTS provider_usage_id_org_unique;

ALTER TABLE provider_usage DROP CONSTRAINT IF EXISTS provider_usage_purpose_check;
ALTER TABLE provider_usage ADD CONSTRAINT provider_usage_purpose_check
  CHECK (purpose IN ('manager_plan', 'manager_review', 'coding_patch', 'pr_review', 'sdk_agent'));
