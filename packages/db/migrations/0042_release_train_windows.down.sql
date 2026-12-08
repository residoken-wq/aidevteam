-- 0042_release_train_windows (down) — P6-03B

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM release_trains
     GROUP BY project_id, train_date
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'cannot revert 0042_release_train_windows: release_trains has multiple windows for the same (project_id, train_date)'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION release_trains_enforce_transition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  manifest_kind text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'open' THEN
      RAISE EXCEPTION 'release train must start in open' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.train_date IS DISTINCT FROM OLD.train_date
     OR NEW.opened_by_github_user_id IS DISTINCT FROM OLD.opened_by_github_user_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'release train identity fields are immutable' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (
    OLD.state = 'open' AND NEW.state IN ('manifest_attached', 'cancelled')
  ) THEN
    RAISE EXCEPTION 'release train transition % -> % is not allowed', OLD.state, NEW.state
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.manifest_id IS NOT NULL AND NEW.manifest_id IS DISTINCT FROM OLD.manifest_id THEN
    RAISE EXCEPTION 'release train manifest_id is immutable once attached' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.manifest_id IS NOT NULL THEN
    SELECT rm.kind INTO manifest_kind
      FROM release_manifests rm
     WHERE rm.id = NEW.manifest_id;
    IF manifest_kind IS NOT NULL AND manifest_kind <> 'release_train' THEN
      RAISE EXCEPTION 'release train manifest must have kind release_train' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
    NEW.updated_at := now();
  END IF;

  RETURN NEW;
END;
$$;

DROP INDEX IF EXISTS release_trains_org_project_date_window_idx;

ALTER TABLE release_trains
  DROP CONSTRAINT IF EXISTS release_trains_project_date_window_unique;

ALTER TABLE release_trains
  ADD CONSTRAINT release_trains_project_date_unique
    UNIQUE (project_id, train_date);

ALTER TABLE release_trains
  DROP CONSTRAINT IF EXISTS release_trains_train_window_check;

ALTER TABLE release_trains
  DROP COLUMN IF EXISTS train_window;
