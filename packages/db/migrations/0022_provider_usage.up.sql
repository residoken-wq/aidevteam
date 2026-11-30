-- 0022_provider_usage (up) — P4-09: Claude Manager provider usage and budget tracking
CREATE TABLE provider_usage (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                uuid NOT NULL REFERENCES orgs (id),
  provider              text NOT NULL CHECK (provider = 'anthropic'),
  model                 text NOT NULL,
  purpose               text NOT NULL CHECK (purpose IN ('manager_plan', 'manager_review')),
  status                text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'completed', 'failed')),
  reserved_usd_micros   bigint NOT NULL CHECK (reserved_usd_micros >= 0),
  cost_usd_micros       bigint CHECK (cost_usd_micros >= 0),
  input_tokens          integer CHECK (input_tokens >= 0),
  output_tokens         integer CHECK (output_tokens >= 0),
  cache_read_tokens     integer CHECK (cache_read_tokens >= 0),
  cache_write_tokens    integer CHECK (cache_write_tokens >= 0),
  request_id            text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  finished_at           timestamptz
);

CREATE INDEX provider_usage_created_at_idx ON provider_usage (created_at);

CREATE FUNCTION provider_usage_enforce_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'provider_usage is append-only: DELETE is not allowed' USING ERRCODE = 'insufficient_privilege';
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.org_id IS DISTINCT FROM OLD.org_id
       OR NEW.provider IS DISTINCT FROM OLD.provider
       OR NEW.purpose IS DISTINCT FROM OLD.purpose
       OR NEW.reserved_usd_micros IS DISTINCT FROM OLD.reserved_usd_micros
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'provider_usage: immutable fields cannot be updated' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.status <> 'reserved' OR NEW.status NOT IN ('completed', 'failed') THEN
      RAISE EXCEPTION 'provider_usage: transition from % to % is not allowed', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER provider_usage_no_truncate BEFORE TRUNCATE ON provider_usage
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER provider_usage_enforce_mutation BEFORE UPDATE OR DELETE ON provider_usage
  FOR EACH ROW EXECUTE FUNCTION provider_usage_enforce_mutation();
