-- 0042_release_train_windows (up) — P6-03B: Multiple release train windows per day

ALTER TABLE release_trains
  ADD COLUMN train_window text NOT NULL DEFAULT '14:00';

ALTER TABLE release_trains
  ADD CONSTRAINT release_trains_train_window_check
    CHECK (train_window ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

ALTER TABLE release_trains
  DROP CONSTRAINT release_trains_project_date_unique;

ALTER TABLE release_trains
  ADD CONSTRAINT release_trains_project_date_window_unique
    UNIQUE (project_id, train_date, train_window);

CREATE INDEX release_trains_org_project_date_window_idx
  ON release_trains (org_id, project_id, train_date DESC, train_window DESC, id DESC);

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
     OR NEW.train_window IS DISTINCT FROM OLD.train_window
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
