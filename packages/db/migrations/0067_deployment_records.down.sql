-- 0067_deployment_records (down) — DEPLOY-REC-1. The deployment history is lost; audit events are kept.
DROP TABLE IF EXISTS deployment_records;
DROP INDEX IF EXISTS audit_events_deploy_gate_idx;
ALTER TABLE release_approvals DROP CONSTRAINT IF EXISTS release_approvals_id_project_org_unique;
