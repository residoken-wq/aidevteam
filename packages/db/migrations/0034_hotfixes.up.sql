-- 0034_hotfixes (up) — P6-04: SEV1/SEV2 emergency hotfix workflow & append-only events

CREATE TABLE hotfixes (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                     uuid NOT NULL REFERENCES orgs (id),
  project_id                 uuid NOT NULL,
  incident_id                text NOT NULL CHECK (incident_id ~ '^INC-[0-9]{8}-[0-9]{3}$'),
  severity                   text NOT NULL CHECK (severity IN ('SEV1', 'SEV2')),
  severity_justification     text NOT NULL CHECK (char_length(btrim(severity_justification)) BETWEEN 20 AND 2000),
  branch_name                text,
  state                      text NOT NULL DEFAULT 'INCIDENT_CONFIRMED' CHECK (
    state IN (
      'INCIDENT_CONFIRMED',
      'HOTFIX_BRANCH',
      'TARGETED_TESTS',
      'SECURITY_QA_REVIEW',
      'AWAITING_SEPARATE_OWNER_APPROVAL',
      'PRODUCTION_DEPLOY',
      'HEALTHCHECK',
      'INCIDENT_POSTMORTEM',
      'CANCELLED'
    )
  ),
  manifest_id                uuid,
  opened_by_github_user_id  bigint NOT NULL CHECK (opened_by_github_user_id > 0),
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hotfixes_project_same_org_fk
    FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id),
  CONSTRAINT hotfixes_manifest_same_project_fk
    FOREIGN KEY (manifest_id, project_id, org_id) REFERENCES release_manifests (id, project_id, org_id),
  CONSTRAINT hotfixes_project_incident_unique
    UNIQUE (project_id, incident_id),
  CONSTRAINT hotfixes_id_project_org_unique
    UNIQUE (id, project_id, org_id),
  CONSTRAINT hotfixes_branch_format_check
    CHECK (
      branch_name IS NULL
      OR (
        branch_name ~ '^hotfix/INC-[0-9]{8}-[0-9]{3}-[a-z0-9][a-z0-9-]{0,40}$'
        AND left(branch_name, 23) = ('hotfix/' || incident_id)
      )
    ),
  CONSTRAINT hotfixes_branch_iff_past_branch
    CHECK (
      (state = 'INCIDENT_CONFIRMED' AND branch_name IS NULL)
      OR (
        state IN (
          'HOTFIX_BRANCH',
          'TARGETED_TESTS',
          'SECURITY_QA_REVIEW',
          'AWAITING_SEPARATE_OWNER_APPROVAL',
          'PRODUCTION_DEPLOY',
          'HEALTHCHECK',
          'INCIDENT_POSTMORTEM'
        )
        AND branch_name IS NOT NULL
      )
      OR state = 'CANCELLED'
    ),
  CONSTRAINT hotfixes_manifest_required_from_approval
    CHECK (
      state NOT IN (
        'AWAITING_SEPARATE_OWNER_APPROVAL',
        'PRODUCTION_DEPLOY',
        'HEALTHCHECK',
        'INCIDENT_POSTMORTEM'
      )
      OR manifest_id IS NOT NULL
    )
);

CREATE INDEX hotfixes_org_project_created_idx
  ON hotfixes (org_id, project_id, created_at DESC, id DESC);

CREATE TABLE hotfix_events (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                 uuid NOT NULL REFERENCES orgs (id),
  project_id             uuid NOT NULL,
  hotfix_id              uuid NOT NULL,
  from_state             text CHECK (
    from_state IS NULL OR from_state IN (
      'INCIDENT_CONFIRMED',
      'HOTFIX_BRANCH',
      'TARGETED_TESTS',
      'SECURITY_QA_REVIEW',
      'AWAITING_SEPARATE_OWNER_APPROVAL',
      'PRODUCTION_DEPLOY',
      'HEALTHCHECK',
      'INCIDENT_POSTMORTEM',
      'CANCELLED'
    )
  ),
  to_state               text NOT NULL CHECK (
    to_state IN (
      'INCIDENT_CONFIRMED',
      'HOTFIX_BRANCH',
      'TARGETED_TESTS',
      'SECURITY_QA_REVIEW',
      'AWAITING_SEPARATE_OWNER_APPROVAL',
      'PRODUCTION_DEPLOY',
      'HEALTHCHECK',
      'INCIDENT_POSTMORTEM',
      'CANCELLED'
    )
  ),
  actor_github_user_id   bigint NOT NULL CHECK (actor_github_user_id > 0),
  evidence               jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(evidence) = 'object'),
  created_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hotfix_events_hotfix_same_project_fk
    FOREIGN KEY (hotfix_id, project_id, org_id) REFERENCES hotfixes (id, project_id, org_id)
);

CREATE INDEX hotfix_events_hotfix_created_idx
  ON hotfix_events (org_id, project_id, hotfix_id, created_at ASC, id ASC);

CREATE FUNCTION hotfixes_enforce_transition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  manifest_kind text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'INCIDENT_CONFIRMED' THEN
      RAISE EXCEPTION 'hotfix must start in INCIDENT_CONFIRMED' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.branch_name IS NOT NULL THEN
      RAISE EXCEPTION 'hotfix branch_name must be NULL on creation' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.manifest_id IS NOT NULL THEN
      RAISE EXCEPTION 'hotfix manifest_id must be NULL on creation' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.incident_id IS DISTINCT FROM OLD.incident_id
     OR NEW.severity IS DISTINCT FROM OLD.severity
     OR NEW.severity_justification IS DISTINCT FROM OLD.severity_justification
     OR NEW.opened_by_github_user_id IS DISTINCT FROM OLD.opened_by_github_user_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'hotfix identity fields are immutable' USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.branch_name IS NOT NULL AND NEW.branch_name IS DISTINCT FROM OLD.branch_name THEN
    RAISE EXCEPTION 'hotfix branch_name is immutable once set' USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.manifest_id IS NOT NULL AND NEW.manifest_id IS DISTINCT FROM OLD.manifest_id THEN
    RAISE EXCEPTION 'hotfix manifest_id is immutable once attached' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.manifest_id IS DISTINCT FROM OLD.manifest_id AND OLD.state IN (
    'AWAITING_SEPARATE_OWNER_APPROVAL',
    'PRODUCTION_DEPLOY',
    'HEALTHCHECK',
    'INCIDENT_POSTMORTEM',
    'CANCELLED'
  ) THEN
    RAISE EXCEPTION 'cannot attach hotfix manifest in state %', OLD.state USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (
       (OLD.state = 'INCIDENT_CONFIRMED'             AND NEW.state IN ('HOTFIX_BRANCH', 'CANCELLED'))
    OR (OLD.state = 'HOTFIX_BRANCH'                  AND NEW.state IN ('TARGETED_TESTS', 'CANCELLED'))
    OR (OLD.state = 'TARGETED_TESTS'                 AND NEW.state IN ('SECURITY_QA_REVIEW', 'CANCELLED'))
    OR (OLD.state = 'SECURITY_QA_REVIEW'             AND NEW.state IN ('AWAITING_SEPARATE_OWNER_APPROVAL', 'CANCELLED'))
    OR (OLD.state = 'AWAITING_SEPARATE_OWNER_APPROVAL' AND NEW.state IN ('PRODUCTION_DEPLOY', 'CANCELLED'))
    OR (OLD.state = 'PRODUCTION_DEPLOY'              AND NEW.state = 'HEALTHCHECK')
    OR (OLD.state = 'HEALTHCHECK'                    AND NEW.state = 'INCIDENT_POSTMORTEM')
  ) THEN
    RAISE EXCEPTION 'hotfix transition % -> % is not allowed', OLD.state, NEW.state
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.manifest_id IS NOT NULL THEN
    SELECT rm.kind INTO manifest_kind
      FROM release_manifests rm
     WHERE rm.id = NEW.manifest_id;
    IF manifest_kind IS NULL OR manifest_kind <> 'emergency_hotfix' THEN
      RAISE EXCEPTION 'hotfix manifest must have kind emergency_hotfix' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
    NEW.updated_at := now();
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER hotfixes_enforce_transition
  BEFORE INSERT OR UPDATE ON hotfixes
  FOR EACH ROW EXECUTE FUNCTION hotfixes_enforce_transition();

CREATE TRIGGER hotfixes_no_delete
  BEFORE DELETE ON hotfixes
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER hotfixes_no_truncate
  BEFORE TRUNCATE ON hotfixes
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER hotfix_events_no_update_delete
  BEFORE UPDATE OR DELETE ON hotfix_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER hotfix_events_no_truncate
  BEFORE TRUNCATE ON hotfix_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
