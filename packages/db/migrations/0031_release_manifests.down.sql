-- 0031_release_manifests (down) — P6-02
DROP TRIGGER IF EXISTS release_manifests_no_truncate ON release_manifests;
DROP TRIGGER IF EXISTS release_manifests_no_update_delete ON release_manifests;
DROP TABLE IF EXISTS release_manifests;
