import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RELEASE_POLICY_V1_0_2_FIXTURE } from "@aidevteam/contracts";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { createOrg, openHotfix } from "../../src/admin";
import { addToAllowlist } from "../../src/allowlist";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { resetSchema, testPool } from "./helpers";

const ALLOWLISTED_USER_ID = 900000081;
const INCIDENT_ID = "INC-20261206-001";
const INCIDENT_ID_CLI = "INC-20261206-002";
const JUSTIFICATION = "SEV1 payment gateway outage affecting checkout across production.";

const tmpDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "p6-10-"));
  tmpDirs.push(dir);
  return dir;
}

function writeTempPolicy(): string {
  const dir = makeTempDir();
  const filePath = path.join(dir, "policy.yaml");
  const draft = structuredClone(RELEASE_POLICY_V1_0_2_FIXTURE) as unknown as Record<string, unknown>;
  (draft.owner_decision as Record<string, unknown>).github_owner_user_id = ALLOWLISTED_USER_ID;
  (draft.owner_decision as Record<string, unknown>).github_owner_username = "test-user-01";
  (draft.approval_channel as Record<string, unknown>).allowed_approver_user_ids = [
    ALLOWLISTED_USER_ID,
  ];
  writeFileSync(filePath, stringify(draft), "utf8");
  return filePath;
}

function writeTempFile(name: string, content: string): string {
  const dir = makeTempDir();
  const filePath = path.join(dir, name);
  writeFileSync(filePath, content, "utf8");
  return filePath;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("0035_notification_outbox migration, triggers & hotfix enqueue (P6-10)", { timeout: 120_000 }, () => {
  let pool: Pool;

  beforeAll(() => {
    pool = testPool();
  });

  beforeEach(async () => {
    await resetSchema(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("supports migration 0035 up -> down -> up cleanly", async () => {
    const all = loadMigrations();
    const targetIdx = all.findIndex((m) => m.name === "notification_outbox");
    expect(targetIdx).toBeGreaterThan(0);

    await migrateUp(pool);

    const existsUp = await pool.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'notification_outbox') AS exists",
    );
    expect(existsUp.rows[0]!.exists).toBe(true);

    const stepsDown = all.length - targetIdx;
    const reverted = await migrateDown(pool, stepsDown);
    expect(reverted[reverted.length - 1]).toBe(all[targetIdx]!.version);

    const existsDown = await pool.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'notification_outbox') AS exists",
    );
    expect(existsDown.rows[0]!.exists).toBe(false);

    const reApplied = await migrateUp(pool);
    expect(reApplied).toEqual(all.slice(targetIdx).map((m) => m.version));

    const existsReUp = await pool.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'notification_outbox') AS exists",
    );
    expect(existsReUp.rows[0]!.exists).toBe(true);
  });

  it("blocks UPDATE on payload/event_kind and DELETE/TRUNCATE on notification_outbox", async () => {
    await migrateUp(pool);

    const ins = await pool.query<{ id: string }>(
      `INSERT INTO notification_outbox (org_id, channel, event_kind, payload)
       VALUES (NULL, 'email', 'release_approval_recorded', $1::jsonb)
       RETURNING id`,
      [JSON.stringify({ environment: "uat", digest: `sha256:${"a".repeat(64)}`, approver_github_user_id: 900000001 })],
    );
    const id = ins.rows[0]!.id;

    // Allowed: delivery state update
    await pool.query(
      "UPDATE notification_outbox SET state = 'sending', attempts = 1, last_error_code = 'timeout' WHERE id = $1",
      [id],
    );

    // Blocked: immutable payload, event_kind, channel
    await expect(
      pool.query("UPDATE notification_outbox SET payload = '{}'::jsonb WHERE id = $1", [id]),
    ).rejects.toThrow(/immutable/);

    await expect(
      pool.query("UPDATE notification_outbox SET event_kind = 'hotfix_opened' WHERE id = $1", [id]),
    ).rejects.toThrow(/immutable/);

    // Blocked: DELETE and TRUNCATE
    await expect(pool.query("DELETE FROM notification_outbox WHERE id = $1", [id])).rejects.toThrow(
      /append-only/,
    );
    await expect(pool.query("TRUNCATE notification_outbox")).rejects.toThrow(/append-only/);

    // Blocked: forbidden payload keys (body, email, token)
    await expect(
      pool.query(
        `INSERT INTO notification_outbox (org_id, channel, event_kind, payload)
         VALUES (NULL, 'email', 'release_approval_recorded', '{"body":"secret"}'::jsonb)`,
      ),
    ).rejects.toThrow();
  });

  it("enqueues hotfix_opened in the same transaction on openHotfix even when email is disabled, and CLI prints notification=queued", async () => {
    await migrateUp(pool);
    const orgId = await createOrg(pool, "org-notif", "Org Notif");
    await pool.query("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-notif', 'Proj Notif')", [
      orgId,
    ]);
    await addToAllowlist(pool, ALLOWLISTED_USER_ID, "owner");
    const policyPath = writeTempPolicy();

    const opened = await openHotfix(pool, {
      orgSlug: "org-notif",
      projectSlug: "proj-notif",
      incidentId: INCIDENT_ID,
      severity: "SEV1",
      justificationText: JUSTIFICATION,
      githubUserId: ALLOWLISTED_USER_ID,
      policyFilePath: policyPath,
    });
    expect(opened.status).toBe("opened");

    const rows = await pool.query<{
      org_id: string;
      channel: string;
      event_kind: string;
      state: string;
      payload: Record<string, unknown>;
    }>(
      "SELECT org_id, channel, event_kind, state, payload FROM notification_outbox WHERE payload->>'incident_id' = $1",
      [INCIDENT_ID],
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0]).toMatchObject({
      org_id: orgId,
      channel: "email",
      event_kind: "hotfix_opened",
      state: "pending",
    });
    expect(rows.rows[0]!.payload).toMatchObject({
      project_slug: "proj-notif",
      incident_id: INCIDENT_ID,
      severity: "SEV1",
      opened_by_github_user_id: ALLOWLISTED_USER_ID,
    });

    const justFile = writeTempFile("just.txt", JUSTIFICATION);
    const cliPath = path.resolve(__dirname, "../../dist/admin-cli.js");
    const cli = spawnSync(
      process.execPath,
      [
        cliPath,
        "release",
        "hotfix",
        "open",
        "org-notif",
        "proj-notif",
        INCIDENT_ID_CLI,
        "SEV2",
        justFile,
        String(ALLOWLISTED_USER_ID),
      ],
      {
        env: {
          ...process.env,
          DATABASE_URL: process.env.TEST_DATABASE_URL,
          APPROVAL_POLICY_FILE: policyPath,
          NOTIFICATION_EMAIL_ENABLED: "false",
        },
        encoding: "utf8",
      },
    );
    expect(cli.status).toBe(0);
    expect(cli.stdout).toContain("notification=queued");
  });
});
