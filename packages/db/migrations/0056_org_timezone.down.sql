-- 0056_org_timezone (down) — MO-09: Per-org IANA timezone (F-04)

ALTER TABLE orgs DROP CONSTRAINT IF EXISTS orgs_timezone_check;
ALTER TABLE orgs DROP COLUMN IF EXISTS timezone;
