-- 0065_audit_seals (up) — P1-08D: hash-chained seals over append-only tables, one chain for all sources.
-- Design: docs/architecture/proposals/P1-08_AUDIT_TAMPER_EVIDENCE.md §4.1, §4.6. Needs PostgreSQL >= 14 (multirange).
-- Detection only: whoever owns the database can recompute the chain; an anchor kept elsewhere exposes that.

CREATE TABLE audit_seals (
  seq           bigint PRIMARY KEY CHECK (seq > 0),
  prev_digest   text UNIQUE CHECK (prev_digest ~ '^sha256:[0-9a-f]{64}$'), -- NULL only for seq 1
  source        text NOT NULL CHECK (source IN ('audit_events', 'release_approvals', 'release_manifests', 'hotfix_events')),
  covered       int8multirange, -- audit_events: exactly the ids in this seal
  row_ids       uuid[],         -- UUID-keyed sources: exactly the ids in this seal, ascending
  row_count     integer NOT NULL CHECK (row_count BETWEEN 1 AND 1000),
  max_id        bigint,         -- audit_events: largest id in this seal
  snap_xmin     xid8 NOT NULL,
  snap_xmax     xid8 NOT NULL,
  -- Transaction id of the sealing transaction, assigned after its snapshot was taken. snap_xmax cannot bound the
  -- transactions already running then: it is only "latest completed + 1".
  seal_xid      xid8 NOT NULL,
  canon_version smallint NOT NULL CHECK (canon_version > 0),
  rows_digest   text NOT NULL CHECK (rows_digest ~ '^sha256:[0-9a-f]{64}$'),
  seal_digest   text NOT NULL UNIQUE CHECK (seal_digest ~ '^sha256:[0-9a-f]{64}$'),
  sealed_at     timestamptz NOT NULL,
  CONSTRAINT audit_seals_first_has_no_prev CHECK ((seq = 1) = (prev_digest IS NULL)),
  CONSTRAINT audit_seals_coverage_by_source CHECK (
    (source = 'audit_events'
      AND covered IS NOT NULL AND NOT isempty(covered)
      AND max_id IS NOT NULL AND row_ids IS NULL)
    OR
    (source <> 'audit_events'
      AND covered IS NULL AND max_id IS NULL
      AND row_ids IS NOT NULL AND cardinality(row_ids) = row_count AND array_position(row_ids, NULL) IS NULL)
  )
);

CREATE TRIGGER audit_seals_no_update_delete BEFORE UPDATE OR DELETE ON audit_seals
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_seals_no_truncate BEFORE TRUNCATE ON audit_seals
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
