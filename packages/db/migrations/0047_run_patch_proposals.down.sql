-- 0047_run_patch_proposals (down) — UXR-14
DROP TRIGGER IF EXISTS run_patch_proposals_no_truncate ON run_patch_proposals;
DROP TRIGGER IF EXISTS run_patch_proposals_no_update_delete ON run_patch_proposals;
DROP TABLE IF EXISTS run_patch_proposals;
