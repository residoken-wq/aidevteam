-- 0024_github_webhook_deliveries (up) — P5-02: GitHub webhook deliveries with signature/replay dedupe
CREATE TABLE github_webhook_deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id     text NOT NULL UNIQUE,
  body_sha256     text NOT NULL UNIQUE CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  event           text NOT NULL,
  action          text,
  installation_id bigint,
  hook_id         bigint,
  status          text NOT NULL CHECK (status IN ('received', 'ignored')),
  payload         jsonb,
  received_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX github_webhook_deliveries_received_at_idx ON github_webhook_deliveries (received_at);
