-- 0029_pr_review_publication (down) — P5-07

DROP INDEX IF EXISTS pr_reviews_repo_check_run_uniq;

ALTER TABLE pr_reviews DROP CONSTRAINT IF EXISTS pr_reviews_published_requires_completed_check;
ALTER TABLE pr_reviews DROP CONSTRAINT IF EXISTS pr_reviews_publication_group_check;
ALTER TABLE pr_reviews DROP CONSTRAINT IF EXISTS pr_reviews_check_run_id_check;

ALTER TABLE pr_reviews
  DROP COLUMN IF EXISTS published_by,
  DROP COLUMN IF EXISTS published_at,
  DROP COLUMN IF EXISTS check_run_url,
  DROP COLUMN IF EXISTS check_run_id;
