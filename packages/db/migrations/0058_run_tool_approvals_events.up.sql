-- 0058_run_tool_approvals_events (up) — SDK-2a (ADR-013 §2.5, §2.6): tool approvals and run events for sdk_agent runs.
--
-- No new run status (STATE_MACHINES §2 unchanged): a run waiting for a human stays RUNNING and carries
-- agent_runs.awaiting_approval_since. Approvals are human operational decisions (PACE 6), never automatic here.

-- 1. Waiting-for-approval marker on the run
ALTER TABLE agent_runs ADD COLUMN awaiting_approval_since timestamptz NULL;

-- 2. Tool approvals (one row per canUseTool request)
CREATE TABLE run_tool_approvals (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id                     uuid NOT NULL,
  org_id                     uuid NOT NULL REFERENCES orgs (id),
  tool                       text NOT NULL,
  input_summary              text NOT NULL,
  status                     text NOT NULL DEFAULT 'pending',
  requested_at               timestamptz NOT NULL DEFAULT now(),
  decided_by_github_user_id  bigint NULL,
  decided_at                 timestamptz NULL,
  note                       text NULL,
  CONSTRAINT run_tool_approvals_status_check CHECK (status IN ('pending', 'allowed', 'denied', 'expired')),
  CONSTRAINT run_tool_approvals_tool_check CHECK (char_length(tool) BETWEEN 1 AND 100),
  CONSTRAINT run_tool_approvals_input_summary_check CHECK (char_length(input_summary) <= 2000),
  CONSTRAINT run_tool_approvals_note_check CHECK (note IS NULL OR char_length(note) <= 500),
  -- pending ⇔ not decided; only a person (allowed/denied) carries a decider; expiry has none.
  CONSTRAINT run_tool_approvals_decision_check CHECK (
    (status = 'pending' AND decided_at IS NULL AND decided_by_github_user_id IS NULL)
    OR (status IN ('allowed', 'denied') AND decided_at IS NOT NULL AND decided_by_github_user_id IS NOT NULL
        AND decided_by_github_user_id > 0)
    OR (status = 'expired' AND decided_at IS NOT NULL AND decided_by_github_user_id IS NULL)
  ),
  CONSTRAINT run_tool_approvals_run_same_org_fk
    FOREIGN KEY (run_id, org_id) REFERENCES agent_runs (id, org_id)
);

CREATE INDEX run_tool_approvals_pending_run_idx ON run_tool_approvals (run_id, requested_at) WHERE status = 'pending';
CREATE INDEX run_tool_approvals_pending_org_idx ON run_tool_approvals (org_id, requested_at) WHERE status = 'pending';
CREATE INDEX run_tool_approvals_run_idx ON run_tool_approvals (run_id, requested_at DESC);

-- 3. Run events (redacted SDK messages). The 8 KB payload limit is enforced by the API (truncate + truncated=true).
CREATE TABLE run_events (
  run_id            uuid NOT NULL,
  org_id            uuid NOT NULL REFERENCES orgs (id),
  seq               integer NOT NULL,
  kind              text NOT NULL,
  payload_redacted  jsonb NOT NULL,
  truncated         boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT run_events_pkey PRIMARY KEY (run_id, seq),
  CONSTRAINT run_events_seq_check CHECK (seq >= 1),
  CONSTRAINT run_events_kind_check CHECK (kind IN (
    'assistant_text', 'tool_call', 'tool_result', 'approval_requested', 'approval_decided', 'cost', 'turn', 'finished'
  )),
  CONSTRAINT run_events_run_same_org_fk
    FOREIGN KEY (run_id, org_id) REFERENCES agent_runs (id, org_id)
);

CREATE INDEX run_events_org_created_idx ON run_events (org_id, created_at);

-- Append-only like audit_events, except the retention job: it sets the transaction-local GUC
-- aidevteam.run_events_purge = 'on' and may only delete rows older than 30 days (minimum retention).
CREATE FUNCTION run_events_enforce_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('aidevteam.run_events_purge', true) = 'on'
     AND OLD.created_at < now() - interval '30 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'run_events is append-only: % is not allowed', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER run_events_no_update_delete BEFORE UPDATE OR DELETE ON run_events
  FOR EACH ROW EXECUTE FUNCTION run_events_enforce_append_only();
CREATE TRIGGER run_events_no_truncate BEFORE TRUNCATE ON run_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- 4. When a run leaves RUNNING or loses its lease/claim (finish, cancel, reaper, bootstrap recovery), its pending
--    approvals become `expired` (the agent treats that as a deny, ADR-013 §2.5) and the waiting marker is cleared.
--    Done in the database so every code path that updates agent_runs is covered, like the 0057 token revoke.
CREATE FUNCTION run_tool_approvals_expire_on_run_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  reason text;
  r record;
BEGIN
  IF OLD.status = 'RUNNING' AND (
       NEW.status IS DISTINCT FROM OLD.status
       OR NEW.lease_owner IS DISTINCT FROM OLD.lease_owner
       OR NEW.claim_token IS DISTINCT FROM OLD.claim_token
     ) THEN
    reason := CASE
      WHEN NEW.status = 'CANCELLED' THEN 'run_cancelled'
      WHEN NEW.status = 'INTERRUPTED' THEN 'run_interrupted'
      WHEN NEW.status = 'RUNNING' THEN 'lease_lost'
      ELSE 'run_finished'
    END;
    FOR r IN
      UPDATE run_tool_approvals
         SET status = 'expired', decided_at = now(), note = reason
       WHERE run_id = NEW.id AND org_id = NEW.org_id AND status = 'pending'
      RETURNING id, tool
    LOOP
      INSERT INTO audit_events (org_id, action, target_type, target_id, metadata)
      VALUES (NEW.org_id, 'run_tool_approval.expired', 'run_tool_approval', r.id::text,
              jsonb_build_object('runId', NEW.id, 'approvalId', r.id, 'tool', r.tool, 'reason', reason));
    END LOOP;
    NEW.awaiting_approval_since := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER agent_runs_expire_tool_approvals
  BEFORE UPDATE OF status, lease_owner, claim_token ON agent_runs
  FOR EACH ROW EXECUTE FUNCTION run_tool_approvals_expire_on_run_change();
