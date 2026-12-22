-- 0054_provider_secret_ref_nullable (up) — MO-06b (ADR-010 §2.2):
-- Org API creates provider_accounts without secret_ref (NULL = missing);
-- only Platform Operator sets/clears secret_ref via admin CLI.
-- Keep the existing CHECK constraint (NULL satisfies SQL CHECK; non-NULL values must match allowlist).
ALTER TABLE provider_accounts
  ALTER COLUMN secret_ref DROP NOT NULL;
