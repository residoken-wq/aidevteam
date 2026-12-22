import type { INestApplication } from "@nestjs/common";
import { createPool, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, createHmac, randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/bootstrap";
import { GITHUB_WEBHOOK_RATE_LIMIT } from "../../src/github/webhook.service";
import { sha256 } from "../../src/crypto";
import { testConfig } from "../helpers";

const FAKE_SECRET = "fake-github-webhook-secret-at-least-32-chars";
const APP_ID = 900123;

function sign(raw: Buffer | string, secret: string = FAKE_SECRET): string {
  const buf = typeof raw === "string" ? Buffer.from(raw, "utf8") : raw;
  return `sha256=${createHmac("sha256", secret).update(buf).digest("hex")}`;
}

function testDbPool(): Pool {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  return createPool(url, { max: 15 });
}

describe("GitHub webhook receiver E2E (P5-02)", () => {
  let pool: Pool;
  let app: INestApplication;
  let baselineAuditId = 0;

  beforeAll(async () => {
    pool = testDbPool();
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });
    app = await createApp({
      config: testConfig({
        githubWebhook: {
          enabled: true,
          secret: FAKE_SECRET,
          appId: null,
        },
      }),
      pool,
    });
    await app.init();
    const orgId = (
      await pool.query<{ id: string }>(
        "INSERT INTO orgs (slug, name) VALUES ('webhook-test-org', 'Webhook Test Org') RETURNING id",
      )
    ).rows[0]!.id;
    await pool.query(
      `INSERT INTO org_github_installations (org_id, installation_id, account_login, created_by_github_user_id)
       VALUES ($1, 424242, 'example-org', 900000001), ($1, 77001234, 'example-org-2', 900000001)`,
      [orgId],
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    if (pool) await pool.end();
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM github_webhook_deliveries");
    await pool.query("DELETE FROM rate_limit_hits");
    const r = await pool.query<{ max_id: string }>("SELECT COALESCE(MAX(id), 0)::text AS max_id FROM audit_events");
    baselineAuditId = Number(r.rows[0]!.max_id);
  });

  it("AC-3: accepts valid signed allowlisted webhook -> 202 accepted, 1 DB row, no audit", async () => {
    const deliveryId = randomUUID();
    // Pretty-printed JSON proves signature verification uses exact raw bytes, not re-serialized JSON.
    const rawBody = JSON.stringify(
      {
        action: "opened",
        installation: { id: 424242 },
        repository: { full_name: "example-org/example-repo" },
      },
      null,
      2,
    );

    const res = await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "pull_request")
      .set("X-GitHub-Delivery", deliveryId)
      .set("X-GitHub-Hook-ID", "778899")
      .set("X-Hub-Signature-256", sign(rawBody))
      .send(rawBody)
      .expect(202);

    expect(res.body).toEqual({ status: "accepted" });

    const rows = await pool.query<{
      delivery_id: string;
      body_sha256: string;
      event: string;
      action: string | null;
      installation_id: string | null;
      hook_id: string | null;
      status: string;
      payload: unknown;
    }>("SELECT delivery_id, body_sha256, event, action, installation_id, hook_id, status, payload FROM github_webhook_deliveries");

    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]!.delivery_id).toBe(deliveryId);
    expect(rows.rows[0]!.body_sha256).toBe(createHash("sha256").update(rawBody, "utf8").digest("hex"));
    expect(rows.rows[0]!.event).toBe("pull_request");
    expect(rows.rows[0]!.action).toBe("opened");
    expect(Number(rows.rows[0]!.installation_id)).toBe(424242);
    expect(Number(rows.rows[0]!.hook_id)).toBe(778899);
    expect(rows.rows[0]!.status).toBe("received");
    expect(rows.rows[0]!.payload).toEqual({
      action: "opened",
      installation: { id: 424242 },
      repository: { full_name: "example-org/example-repo" },
    });

    const audits = await pool.query("SELECT action FROM audit_events WHERE id > $1", [baselineAuditId]);
    expect(audits.rows).toHaveLength(0);
  });

  it("AC-3: rejects tampered body -> 401, 0 DB rows, writes audit without body or signature", async () => {
    const deliveryId = randomUUID();
    const signedBody = '{"action":"opened","number":1}';
    const tamperedBody = '{"action":"opened","number":2}';

    const res = await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "issues")
      .set("X-GitHub-Delivery", deliveryId)
      .set("X-Hub-Signature-256", sign(signedBody))
      .send(tamperedBody)
      .expect(401);

    expect(JSON.stringify(res.body)).not.toContain(tamperedBody);

    const rows = await pool.query("SELECT id FROM github_webhook_deliveries");
    expect(rows.rows).toHaveLength(0);

    const audits = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
      "SELECT action, metadata FROM audit_events WHERE id > $1 AND action = 'github.webhook_signature_invalid'",
      [baselineAuditId],
    );
    expect(audits.rows).toHaveLength(1);
    const meta = audits.rows[0]!.metadata;
    expect(meta.event).toBe("issues");
    expect(meta.deliveryId).toBe(deliveryId);
    expect(typeof meta.ip).toBe("string");
    expect(JSON.stringify(meta)).not.toContain("sha256=");
    expect(JSON.stringify(meta)).not.toContain("number");
  });

  it("checks signature before JSON.parse: invalid JSON with bad sig -> 401; invalid JSON with valid sig -> 400", async () => {
    const brokenJson = "{not-valid-json";
    await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "ping")
      .set("X-GitHub-Delivery", randomUUID())
      .set("X-Hub-Signature-256", sign("something-else"))
      .send(brokenJson)
      .expect(401);

    await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "ping")
      .set("X-GitHub-Delivery", randomUUID())
      .set("X-Hub-Signature-256", sign(brokenJson))
      .send(brokenJson)
      .expect(400);
  });

  it("rejects missing or malformed required headers with 400", async () => {
    const body = '{"zen":"ok"}';
    const sig = sign(body);

    // Missing signature
    await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "ping")
      .set("X-GitHub-Delivery", randomUUID())
      .send(body)
      .expect(400);

    // Invalid event name (uppercase / hyphen)
    await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "Pull-Request")
      .set("X-GitHub-Delivery", randomUUID())
      .set("X-Hub-Signature-256", sig)
      .send(body)
      .expect(400);

    // Invalid delivery GUID
    await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "ping")
      .set("X-GitHub-Delivery", "not-a-guid")
      .set("X-Hub-Signature-256", sig)
      .send(body)
      .expect(400);
  });

  it("AC-3: redelivering identical payload and delivery ID returns 200 duplicate without extra rows or replay audit", async () => {
    const deliveryId = randomUUID();
    const body = '{"zen":"Keep it logically awesome."}';
    const sig = sign(body);

    await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "ping")
      .set("X-GitHub-Delivery", deliveryId)
      .set("X-Hub-Signature-256", sig)
      .send(body)
      .expect(202);

    const dup = await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "ping")
      .set("X-GitHub-Delivery", deliveryId)
      .set("X-Hub-Signature-256", sig)
      .send(body)
      .expect(200);

    expect(dup.body).toEqual({ status: "duplicate" });

    const rows = await pool.query("SELECT id FROM github_webhook_deliveries");
    expect(rows.rows).toHaveLength(1);

    const replayAudits = await pool.query(
      "SELECT id FROM audit_events WHERE id > $1 AND action = 'github.webhook_replay_suspected'",
      [baselineAuditId],
    );
    expect(replayAudits.rows).toHaveLength(0);
  });

  it("AC-3: replaying same body with different delivery ID returns 200 duplicate and records replay_suspected audit", async () => {
    const firstId = randomUUID();
    const secondId = randomUUID();
    const body = '{"action":"completed","check_run":{"id":101}}';
    const sig = sign(body);

    await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "check_run")
      .set("X-GitHub-Delivery", firstId)
      .set("X-Hub-Signature-256", sig)
      .send(body)
      .expect(202);

    const replayRes = await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "check_run")
      .set("X-GitHub-Delivery", secondId)
      .set("X-Hub-Signature-256", sig)
      .send(body)
      .expect(200);

    expect(replayRes.body).toEqual({ status: "duplicate" });

    const rows = await pool.query("SELECT id FROM github_webhook_deliveries");
    expect(rows.rows).toHaveLength(1);

    const replayAudits = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
      "SELECT action, metadata FROM audit_events WHERE id > $1 AND action = 'github.webhook_replay_suspected'",
      [baselineAuditId],
    );
    expect(replayAudits.rows).toHaveLength(1);
    expect(replayAudits.rows[0]!.metadata.deliveryId).toBe(secondId);
    expect(replayAudits.rows[0]!.metadata.originalDeliveryId).toBe(firstId);
  });

  it("AC-3: non-allowlisted event -> 202 ignored, stored with status='ignored' and payload=NULL", async () => {
    const deliveryId = randomUUID();
    const body = '{"action":"created","sender":{"login":"test-user-01"}}';

    const res = await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "star")
      .set("X-GitHub-Delivery", deliveryId)
      .set("X-Hub-Signature-256", sign(body))
      .send(body)
      .expect(202);

    expect(res.body).toEqual({ status: "ignored" });

    const rows = await pool.query<{ status: string; payload: unknown }>(
      "SELECT status, payload FROM github_webhook_deliveries WHERE delivery_id = $1",
      [deliveryId],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]!.status).toBe("ignored");
    expect(rows.rows[0]!.payload).toBeNull();
  });

  it("AC-4: redacts fake email and fake GitHub token from stored payload", async () => {
    const deliveryId = randomUUID();
    const fakeToken = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
    const fakeEmail = "dev@example.com";
    const body = JSON.stringify({
      action: "opened",
      installation: { id: 424242 },
      pusher: { email: fakeEmail },
      comment: { body: `leaked ${fakeToken} by ${fakeEmail}` },
    });

    await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "issue_comment")
      .set("X-GitHub-Delivery", deliveryId)
      .set("X-Hub-Signature-256", sign(body))
      .send(body)
      .expect(202);

    const rows = await pool.query<{ payload: unknown }>(
      "SELECT payload FROM github_webhook_deliveries WHERE delivery_id = $1",
      [deliveryId],
    );
    const serialized = JSON.stringify(rows.rows[0]!.payload);
    expect(serialized).not.toContain(fakeEmail);
    expect(serialized).not.toContain(fakeToken);
    expect(serialized).toContain("[REDACTED]");
  });

  it("QA: redaction keeps the fields P5-03 needs (commit SHAs, numeric IDs, refs)", async () => {
    const deliveryId = randomUUID();
    const headSha = "3f2a9c1e7b4d5a6f8e9d0c1b2a3f4e5d6c7b8a90";
    const baseSha = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
    const body = JSON.stringify({
      action: "synchronize",
      number: 42,
      installation: { id: 77001234 },
      repository: { id: 123456789012, full_name: "example-org/example-repo" },
      pull_request: {
        id: 9000000001,
        title: "[P5-03] Test PR",
        head: { ref: "ai/P5-03-sync", sha: headSha },
        base: { ref: "main", sha: baseSha },
        user: { login: "test-user", email: "test-user@example.com" },
      },
    });

    await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "pull_request")
      .set("X-GitHub-Delivery", deliveryId)
      .set("X-Hub-Signature-256", sign(body))
      .send(body)
      .expect(202);

    interface PrPayload {
      pull_request: { head: { ref: string; sha: string }; base: { sha: string } };
      repository: { id: number };
    }
    const rows = await pool.query<{ payload: PrPayload; installation_id: string | null; action: string | null }>(
      "SELECT payload, installation_id, action FROM github_webhook_deliveries WHERE delivery_id = $1",
      [deliveryId],
    );
    const row = rows.rows[0]!;
    expect(row.payload.pull_request.head.sha).toBe(headSha);
    expect(row.payload.pull_request.base.sha).toBe(baseSha);
    expect(row.payload.pull_request.head.ref).toBe("ai/P5-03-sync");
    expect(row.payload.repository.id).toBe(123456789012);
    expect(String(row.installation_id)).toBe("77001234");
    expect(row.action).toBe("synchronize");
    expect(JSON.stringify(row.payload)).not.toContain("test-user@example.com");
  });

  it("AC-5: 10 concurrent deliveries with same delivery ID produce exactly 1 row and only 202/200 (no 500)", async () => {
    const deliveryId = randomUUID();
    const body = JSON.stringify({ ref: "refs/heads/main", after: "0".repeat(40) });
    const sig = sign(body);

    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app.getHttpServer())
          .post("/webhooks/github")
          .set("Content-Type", "application/json")
          .set("X-GitHub-Event", "push")
          .set("X-GitHub-Delivery", deliveryId)
          .set("X-Hub-Signature-256", sig)
          .send(body),
      ),
    );

    const statuses = responses.map((r) => r.status);
    expect(statuses.every((s) => s === 202 || s === 200)).toBe(true);
    expect(statuses.filter((s) => s === 202)).toHaveLength(1);
    expect(statuses.filter((s) => s === 200)).toHaveLength(9);

    const rows = await pool.query("SELECT id FROM github_webhook_deliveries");
    expect(rows.rows).toHaveLength(1);
  });

  it("AC-3: enforces 5 MiB body limit on webhook (accepts <= 5 MiB, rejects > 5 MiB with 413)", async () => {
    // 200 KiB valid webhook succeeds
    const largeOkPadding = "x".repeat(200 * 1024);
    const largeOkBody = JSON.stringify({ action: "opened", padding: largeOkPadding });
    await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "issues")
      .set("X-GitHub-Delivery", randomUUID())
      .set("X-Hub-Signature-256", sign(largeOkBody))
      .send(largeOkBody)
      .expect(202);

    // > 5 MiB webhook returns 413
    const over5Mib = Buffer.alloc(5 * 1024 * 1024 + 1, "a");
    await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "push")
      .set("X-GitHub-Delivery", randomUUID())
      .set("X-Hub-Signature-256", sign(over5Mib))
      .send(over5Mib)
      .expect(413);
  });

  it("AC-3: other routes keep default (~100 KiB) body limit and RBAC protection", async () => {
    // Other API route rejects > 100 KiB JSON body with 413 (default express.json limit preserved)
    const over100KbJson = JSON.stringify({ orgSlug: "a".repeat(200 * 1024) });
    await request(app.getHttpServer())
      .post("/auth/active-org")
      .set("Content-Type", "application/json")
      .set("Origin", "https://cc.example.com")
      .send(over100KbJson)
      .expect(413);

    // Other API routes remain protected by RbacGuard
    await request(app.getHttpServer()).get("/projects").expect(401);
  });

  it("rate limits by IP under scope github.webhook (600/min), counting invalid signatures toward the limit", async () => {
    // Pre-seed bucket at 599 hits in current 60s window for local test IP variants so we reach 601 quickly.
    const windowMs = GITHUB_WEBHOOK_RATE_LIMIT.windowSeconds * 1000;
    const windowStart = new Date(Math.floor(Date.now() / windowMs) * windowMs);
    for (const ip of ["::ffff:127.0.0.1", "127.0.0.1", "::1", "unknown"]) {
      await pool.query(
        `INSERT INTO rate_limit_hits (scope, bucket, window_start, hits)
         VALUES ($1, $2, $3, 599)`,
        [GITHUB_WEBHOOK_RATE_LIMIT.scope, sha256(`${GITHUB_WEBHOOK_RATE_LIMIT.scope}|${ip}`), windowStart],
      );
    }

    // 600th request has invalid signature -> still allowed through rate limiter, returns 401 and increments hits to 600
    await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "ping")
      .set("X-GitHub-Delivery", randomUUID())
      .set("X-Hub-Signature-256", `sha256=${"0".repeat(64)}`)
      .send('{"zen":"1"}')
      .expect(401);

    // 601st request -> 429 with Retry-After
    const res429 = await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "ping")
      .set("X-GitHub-Delivery", randomUUID())
      .set("X-Hub-Signature-256", sign('{"zen":"2"}'))
      .send('{"zen":"2"}')
      .expect(429);

    expect(res429.headers["retry-after"]).toBeDefined();
  });

  it("AC-3: returns 404 when GITHUB_WEBHOOK_ENABLED=false without reading body or writing DB", async () => {
    const disabledApp = await createApp({
      config: testConfig({
        githubWebhook: { enabled: false, secret: null, appId: null },
      }),
      pool,
    });
    await disabledApp.init();
    try {
      const body = '{"zen":"disabled"}';
      await request(disabledApp.getHttpServer())
        .post("/webhooks/github")
        .set("Content-Type", "application/json")
        .set("X-GitHub-Event", "ping")
        .set("X-GitHub-Delivery", randomUUID())
        .set("X-Hub-Signature-256", sign(body))
        .send(body)
        .expect(404);

      const deliveries = await pool.query("SELECT id FROM github_webhook_deliveries");
      const rateHits = await pool.query("SELECT scope FROM rate_limit_hits");
      expect(deliveries.rows).toHaveLength(0);
      expect(rateHits.rows).toHaveLength(0);
    } finally {
      await disabledApp.close();
    }
  });

  it("AC-3: enforces GITHUB_APP_ID match (403 + audit on mismatch or missing headers, 202 on match)", async () => {
    const appWithId = await createApp({
      config: testConfig({
        githubWebhook: { enabled: true, secret: FAKE_SECRET, appId: APP_ID },
      }),
      pool,
    });
    await appWithId.init();
    try {
      const body = '{"action":"created"}';
      const sig = sign(body);

      // Missing target headers -> 403
      await request(appWithId.getHttpServer())
        .post("/webhooks/github")
        .set("Content-Type", "application/json")
        .set("X-GitHub-Event", "installation")
        .set("X-GitHub-Delivery", randomUUID())
        .set("X-Hub-Signature-256", sig)
        .send(body)
        .expect(403);

      // Mismatched App ID -> 403
      await request(appWithId.getHttpServer())
        .post("/webhooks/github")
        .set("Content-Type", "application/json")
        .set("X-GitHub-Event", "installation")
        .set("X-GitHub-Delivery", randomUUID())
        .set("X-GitHub-Hook-Installation-Target-Type", "integration")
        .set("X-GitHub-Hook-Installation-Target-ID", String(APP_ID + 1))
        .set("X-Hub-Signature-256", sig)
        .send(body)
        .expect(403);

      const mismatchAudits = await pool.query(
        "SELECT id FROM audit_events WHERE id > $1 AND action = 'github.webhook_app_mismatch'",
        [baselineAuditId],
      );
      expect(mismatchAudits.rows).toHaveLength(2);
      const deliveries = await pool.query("SELECT id FROM github_webhook_deliveries");
      expect(deliveries.rows).toHaveLength(0);

      // Matching App ID -> 202
      await request(appWithId.getHttpServer())
        .post("/webhooks/github")
        .set("Content-Type", "application/json")
        .set("X-GitHub-Event", "installation")
        .set("X-GitHub-Delivery", randomUUID())
        .set("X-GitHub-Hook-Installation-Target-Type", "integration")
        .set("X-GitHub-Hook-Installation-Target-ID", String(APP_ID))
        .set("X-Hub-Signature-256", sig)
        .send(body)
        .expect(202);
    } finally {
      await appWithId.close();
    }
  });
});
