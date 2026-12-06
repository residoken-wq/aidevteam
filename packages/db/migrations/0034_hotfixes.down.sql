-- 0034_hotfixes (down) — P6-04
DROP TRIGGER IF EXISTS hotfix_events_no_truncate ON hotfix_events;
DROP TRIGGER IF EXISTS hotfix_events_no_update_delete ON hotfix_events;
DROP TABLE IF EXISTS hotfix_events;

DROP TRIGGER IF EXISTS hotfixes_no_truncate ON hotfixes;
DROP TRIGGER IF EXISTS hotfixes_no_delete ON hotfixes;
DROP TRIGGER IF EXISTS hotfixes_enforce_transition ON hotfixes;
DROP TABLE IF EXISTS hotfixes;
DROP FUNCTION IF EXISTS hotfixes_enforce_transition();
