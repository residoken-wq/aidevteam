-- 0047_run_patch_proposals (up) — UXR-14: Store agent coding patch proposals for review on run detail page
CREATE TABLE run_patch_proposals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES orgs (id),
  run_id        uuid NOT NULL,
  summary       text NOT NULL,
  patch         text NOT NULL,
  touched_paths text[] NOT NULL,
  notes         text[] NOT NULL,
  redacted      boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT run_patch_proposals_run_same_org_fk
    FOREIGN KEY (run_id, org_id) REFERENCES agent_runs (id, org_id)
);

CREATE INDEX run_patch_proposals_org_run_created_idx
  ON run_patch_proposals (org_id, run_id, created_at DESC, id DESC);

CREATE TRIGGER run_patch_proposals_no_update_delete
  BEFORE UPDATE OR DELETE ON run_patch_proposals
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER run_patch_proposals_no_truncate
  BEFORE TRUNCATE ON run_patch_proposals
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
