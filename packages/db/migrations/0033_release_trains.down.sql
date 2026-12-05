-- 0033_release_trains (down) — P6-03
DROP TRIGGER IF EXISTS release_trains_no_truncate ON release_trains;
DROP TRIGGER IF EXISTS release_trains_no_delete ON release_trains;
DROP TRIGGER IF EXISTS release_trains_enforce_transition ON release_trains;
DROP TABLE IF EXISTS release_trains;
DROP FUNCTION IF EXISTS release_trains_enforce_transition();
