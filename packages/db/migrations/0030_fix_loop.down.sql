-- 0030_fix_loop (down) — P5-08
DROP TABLE IF EXISTS fix_loop_escalations;

DROP INDEX IF EXISTS agent_runs_active_or_succeeded_fix_review_uniq;

ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_fix_review_same_org_fk;
ALTER TABLE agent_runs DROP COLUMN IF EXISTS fix_review_id;

ALTER TABLE pr_reviews DROP CONSTRAINT IF EXISTS pr_reviews_id_org_unique;
