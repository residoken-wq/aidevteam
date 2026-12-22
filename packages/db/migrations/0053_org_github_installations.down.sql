-- 0053_org_github_installations (down) — MO-07 (ADR-011)
DROP INDEX IF EXISTS github_webhook_deliveries_org_received_idx;
ALTER TABLE github_webhook_deliveries DROP COLUMN IF EXISTS org_id;

DROP INDEX IF EXISTS github_repositories_installation_idx;
-- Note: github_repositories.installation_id was originally created in 0025_github_sync; do not drop it here.

DROP TABLE IF EXISTS org_github_installations;
