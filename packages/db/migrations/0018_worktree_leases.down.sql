-- 0018_worktree_leases (down) — P4-05
DROP TABLE IF EXISTS worktree_leases;
ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_id_org_unique;
