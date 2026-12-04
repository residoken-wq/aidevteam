-- 0029_pr_review_publication (up) — P5-07: Track claude-review GitHub check run publication on pr_reviews

ALTER TABLE pr_reviews
  ADD COLUMN check_run_id bigint,
  ADD COLUMN check_run_url text,
  ADD COLUMN published_at timestamptz,
  ADD COLUMN published_by uuid REFERENCES users (id);

ALTER TABLE pr_reviews
  ADD CONSTRAINT pr_reviews_check_run_id_check
  CHECK (check_run_id IS NULL OR check_run_id > 0);

ALTER TABLE pr_reviews
  ADD CONSTRAINT pr_reviews_publication_group_check
  CHECK (
    (check_run_id IS NULL) = (published_at IS NULL) AND
    (check_run_id IS NULL) = (published_by IS NULL) AND
    (check_run_id IS NOT NULL OR check_run_url IS NULL)
  );

ALTER TABLE pr_reviews
  ADD CONSTRAINT pr_reviews_published_requires_completed_check
  CHECK (check_run_id IS NULL OR (status = 'completed' AND head_sha IS NOT NULL));

CREATE UNIQUE INDEX pr_reviews_repo_check_run_uniq
  ON pr_reviews (repo_id, check_run_id)
  WHERE check_run_id IS NOT NULL;
