-- 0033_release_trains (up) — P6-03: Daily release train per project

CREATE TABLE release_trains (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                    uuid NOT NULL REFERENCES orgs (id),
  project_id                uuid NOT NULL,
  train_date                date NOT NULL,
  state                     text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'manifest_attached', 'cancelled')),
  manifest_id               uuid,
  opened_by_github_user_id  bigint NOT NULL CHECK (opened_by_github_user_id > 0),
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT release_trains_project_same_org_fk
    FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id),
  CONSTRAINT release_trains_manifest_same_project_fk
    FOREIGN KEY (manifest_id, project_id, org_id) REFERENCES release_manifests (id, project_id, org_id),
  CONSTRAINT release_trains_project_date_unique
    UNIQUE (project_id, train_date),
  CONSTRAINT release_trains_manifest_iff_attached
    CHECK ((state = 'manifest_attached') = (manifest_id IS NOT NULL))
);

CREATE INDEX release_trains_org_project_date_idx
  ON release_trains (org_id, project_id, train_date DESC, id DESC);

CREATE FUNCTION release_trains_enforce_transition() RETURNS trigger LANGUAGE plpgsql AS $$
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

CREATE TRIGGER release_trains_enforce_transition
  BEFORE INSERT OR UPDATE ON release_trains
  FOR EACH ROW EXECUTE FUNCTION release_trains_enforce_transition();

CREATE TRIGGER release_trains_no_delete
  BEFORE DELETE ON release_trains
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER release_trains_no_truncate
  BEFORE TRUNCATE ON release_trains
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
