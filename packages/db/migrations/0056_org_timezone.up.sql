-- 0056_org_timezone (up) — MO-09: Per-org IANA timezone (F-04)

ALTER TABLE orgs
  ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh';

ALTER TABLE orgs
  DROP CONSTRAINT IF EXISTS orgs_timezone_check;

ALTER TABLE orgs
  ADD CONSTRAINT orgs_timezone_check
  CHECK (
    char_length(timezone) BETWEEN 1 AND 64
    AND timezone ~ '^([A-Za-z]+(/[A-Za-z0-9_+-]+){1,2}|UTC)$'
  );
