-- 0022_provider_usage (down) — P4-09
DROP TRIGGER IF EXISTS provider_usage_no_truncate ON provider_usage;
DROP TRIGGER IF EXISTS provider_usage_enforce_mutation ON provider_usage;
DROP FUNCTION IF EXISTS provider_usage_enforce_mutation();
DROP TABLE IF EXISTS provider_usage;
