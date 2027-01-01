import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CliUsageError } from "../../src/admin";
import { migrateUp } from "../../src/migrate";
import {
  parseSupportRetentionArgs,
  purgeExpiredSupportData,
  validateSupportRetentionDays,
} from "../../src/support-retention";
import { resetSchema, testPool } from "./helpers";

const NOW = new Date("2026-12-12T00:00:00.000Z");
const OLD = "2026-08-01T00:00:00.000Z"; // 133 days before NOW
const RECENT = "2026-12-01T00:00:00.000Z"; // 11 days before NOW
const TENANT = "c".repeat(64);
let tokenSeq = 0;

describe("support data retention (D-3)", { timeout: 30_000 }, () => {
  let pool: Pool;

  beforeAll(() => {
    pool = testPool();
  });

  beforeEach(async () => {
    await resetSchema(pool);
    await migrateUp(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  interface Org {
    orgId: string;
    projId: string;
    prodId: string;
    envId: string;
    userId: string;
  }

  async function org(slug: string, githubUserId: number): Promise<Org> {
    const userId = (
      await pool.query<{ id: string }>(
        "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) RETURNING id",
        [githubUserId, `test-user-${githubUserId}`],
      )
    ).rows[0]!.id;
    const orgId = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ($1, $1) RETURNING id", [slug])).rows[0]!.id;
    const projId = (
      await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, $2, $2) RETURNING id", [orgId, `${slug}-p`])
    ).rows[0]!.id;
    const prodId = (
      await pool.query<{ id: string }>(
        "INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, $3, $3) RETURNING id",
        [orgId, projId, `${slug}-prod`],
      )
    ).rows[0]!.id;
    const envId = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
         VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], $3, 'env:AIDEV_SECRET_SUPPORT_RET') RETURNING id`,
        [orgId, prodId, `pk_stg_${slug.replace(/-/g, "_")}_01`],
      )
    ).rows[0]!.id;
    return { orgId, projId, prodId, envId, userId };
  }

  async function conversation(o: Org, updatedAt: string): Promise<string> {
    return (
      await pool.query<{ id: string }>(
        `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version,
                                            token_hash, token_expires_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'usr_ret_01', false, '1.0.0', $5, now() + interval '1 hour', $6, $6) RETURNING id`,
        [o.orgId, o.projId, o.envId, TENANT, createHash("sha256").update(`tok-ret-${++tokenSeq}`).digest(), updatedAt],
      )
    ).rows[0]!.id;
  }

  async function message(o: Org, convId: string, createdAt: string, body: string): Promise<void> {
    await pool.query(
      "INSERT INTO support_messages (org_id, conversation_id, role, body, created_at) VALUES ($1, $2, 'end_user', $3, $4)",
      [o.orgId, convId, body, createdAt],
    );
  }

  async function ticket(
    o: Org,
    convId: string,
    createdAt: string,
    title: string,
    status: "open" | "triaged" | "closed" = "closed",
    closedAt: string | null = status === "closed" ? createdAt : null,
  ): Promise<string> {
    return (
      await pool.query<{ id: string }>(
        `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref,
                                      kind, title, description, created_at, status, closed_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'usr_ret_01', 'bug', $7, 'Mô tả lỗi giả', $8, $9, $10) RETURNING id`,
        [o.orgId, o.projId, o.prodId, o.envId, convId, TENANT, title, createdAt, status, closedAt],
      )
    ).rows[0]!.id;
  }

  async function count(table: string): Promise<number> {
    return Number((await pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`)).rows[0]!.n);
  }

  /** Org A: one old conversation with a ticket created and closed long ago (linked to a task, with a SEV decision) and old messages,
   *  one old conversation that still has a recent ticket, one old conversation whose old tickets are still open or
   *  triaged (kept, D-2026-12-12-11), and one active conversation with mixed-age messages.
   *  Org B: one old conversation with an old message only. */
  async function fixture() {
    const a = await org("ret-org-a", 900000301);
    const b = await org("ret-org-b", 900000302);

    const convOld = await conversation(a, OLD);
    await message(a, convOld, OLD, "Tin nhắn cũ của Học viên Test 01");
    const oldTicket = await ticket(a, convOld, OLD, "Ticket cũ");
    const taskId = (
      await pool.query<{ id: string }>("INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'Task từ ticket') RETURNING id", [
        a.orgId,
        a.projId,
      ])
    ).rows[0]!.id;
    await pool.query(
      "INSERT INTO support_ticket_task_links (org_id, ticket_id, task_id, created_by_user_id) VALUES ($1, $2, $3, $4)",
      [a.orgId, oldTicket, taskId, a.userId],
    );
    const hotfixId = (
      await pool.query<{ id: string }>(
        `INSERT INTO hotfixes (org_id, project_id, incident_id, severity, severity_justification, opened_by_github_user_id)
         VALUES ($1, $2, 'INC-20261201-001', 'SEV1', 'Lý do giả đủ hai mươi ký tự cho hotfix test', 900000301)
         RETURNING id`,
        [a.orgId, a.projId],
      )
    ).rows[0]!.id;
    await pool.query(
      "INSERT INTO support_ticket_hotfix_links (org_id, ticket_id, hotfix_id, project_id, created_by_user_id) VALUES ($1, $2, $3, $4, $5)",
      [a.orgId, oldTicket, hotfixId, a.projId, a.userId],
    );
    await pool.query(
      `INSERT INTO support_ticket_severity_decisions (org_id, ticket_id, suggested_severity, selected_severity, overridden, reason,
                                                     decided_by_user_id, decided_by_github_user_id)
       VALUES ($1, $2, 'SEV3', 'SEV4', true, 'Lý do giả đủ dài', $3, 900000301)`,
      [a.orgId, oldTicket, a.userId],
    );
    await pool.query(
      `INSERT INTO support_ticket_fix_verifications (org_id, ticket_id, project_id, outcome, reason, created_by_user_id)
       VALUES ($1, $2, $3, 'not_fixed', 'Chưa sửa xong trước khi đóng', $4)`,
      [a.orgId, oldTicket, a.projId, a.userId],
    );

    const convOldWithRecentTicket = await conversation(a, OLD);
    const recentTicket = await ticket(a, convOldWithRecentTicket, RECENT, "Ticket mới");

    const convOldOpen = await conversation(a, OLD);
    const oldOpenTicket = await ticket(a, convOldOpen, OLD, "Ticket cũ đang mở", "open");
    const oldTriagedTicket = await ticket(a, convOldOpen, OLD, "Ticket cũ đã phân loại", "triaged");

    // Created long ago but closed recently: the 90 days count from closing (D-2026-12-12-12), so it stays.
    const convOldRecentlyClosed = await conversation(a, OLD);
    const oldRecentlyClosedTicket = await ticket(a, convOldRecentlyClosed, OLD, "Ticket cũ vừa đóng", "closed", RECENT);

    const convActive = await conversation(a, RECENT);
    await message(a, convActive, OLD, "Tin nhắn cũ trong hội thoại còn hoạt động");
    await message(a, convActive, RECENT, "Tin nhắn mới");

    const convB = await conversation(b, OLD);
    await message(b, convB, OLD, "Tin nhắn cũ org B");

    return {
      a, b, convOld, oldTicket, taskId, hotfixId, convOldWithRecentTicket, recentTicket,
      convOldOpen, oldOpenTicket, oldTriagedTicket, convOldRecentlyClosed, oldRecentlyClosedTicket, convActive, convB,
    };
  }

  it("dry run counts per org and changes nothing", async () => {
    const f = await fixture();
    const before = await Promise.all(
      ["support_tickets", "support_messages", "support_conversations", "support_ticket_task_links", "support_ticket_hotfix_links", "audit_events"].map(count),
    );

    const r = await purgeExpiredSupportData(pool, { retentionDays: 90, now: NOW, dryRun: true, source: "cli" });

    expect(r.dryRun).toBe(true);
    expect(r.cutoff).toBe("2026-09-13T00:00:00.000Z");
    expect(r.byOrg[f.a.orgId]).toEqual({ tickets: 1, ticketTaskLinks: 1, ticketHotfixLinks: 1, severityDecisions: 1, fixVerifications: 1, messages: 2, conversations: 1 });
    expect(r.byOrg[f.b.orgId]).toEqual({ tickets: 0, ticketTaskLinks: 0, ticketHotfixLinks: 0, severityDecisions: 0, fixVerifications: 0, messages: 1, conversations: 1 });
    expect(r.total).toEqual({ tickets: 1, ticketTaskLinks: 1, ticketHotfixLinks: 1, severityDecisions: 1, fixVerifications: 1, messages: 3, conversations: 2 });
    const after = await Promise.all(
      ["support_tickets", "support_messages", "support_conversations", "support_ticket_task_links", "support_ticket_hotfix_links", "audit_events"].map(count),
    );
    expect(after).toEqual(before);
  });

  it("deletes expired rows, keeps recent ones and engineering tasks, and audits counts without content", async () => {
    const f = await fixture();

    const r = await purgeExpiredSupportData(pool, { retentionDays: 90, now: NOW, source: "worker", batchSize: 1 });

    // Same totals as the dry run (batch size 1 exercises the batching loops).
    expect(r.total).toEqual({ tickets: 1, ticketTaskLinks: 1, ticketHotfixLinks: 1, severityDecisions: 1, fixVerifications: 1, messages: 3, conversations: 2 });

    // Only the old CLOSED ticket goes; open and triaged tickets stay however old (D-2026-12-12-11).
    const tickets = (await pool.query<{ id: string }>("SELECT id FROM support_tickets")).rows.map((x) => x.id);
    expect(tickets.sort()).toEqual([f.recentTicket, f.oldOpenTicket, f.oldTriagedTicket, f.oldRecentlyClosedTicket].sort());
    expect(await count("support_ticket_task_links")).toBe(0);
    expect(await count("support_ticket_hotfix_links")).toBe(0);
    expect(await count("support_ticket_severity_decisions")).toBe(0);
    expect(await count("support_ticket_fix_verifications")).toBe(0);
    // The engineering task and hotfix stay.
    expect((await pool.query("SELECT 1 FROM tasks WHERE id = $1", [f.taskId])).rowCount).toBe(1);
    expect((await pool.query("SELECT 1 FROM hotfixes WHERE id = $1", [f.hotfixId])).rowCount).toBe(1);

    const convs = (await pool.query<{ id: string }>("SELECT id FROM support_conversations ORDER BY id")).rows.map((x) => x.id);
    expect(convs.sort()).toEqual([f.convOldWithRecentTicket, f.convOldOpen, f.convOldRecentlyClosed, f.convActive].sort());
    const msgs = (await pool.query<{ body: string }>("SELECT body FROM support_messages")).rows.map((x) => x.body);
    expect(msgs).toEqual(["Tin nhắn mới"]);

    const audit = await pool.query<{ org_id: string; metadata: Record<string, unknown> }>(
      "SELECT org_id::text, metadata FROM audit_events WHERE action = 'support.retention_purged' ORDER BY org_id",
    );
    expect(audit.rows).toHaveLength(2);
    const auditA = audit.rows.find((x) => x.org_id === f.a.orgId)!;
    expect(auditA.metadata).toMatchObject({
      source: "worker",
      retentionDays: 90,
      cutoff: "2026-09-13T00:00:00.000Z",
      tickets: 1,
      messages: 2,
      conversations: 1,
    });
    const auditText = JSON.stringify(audit.rows);
    expect(auditText).not.toContain("Học viên Test 01");
    expect(auditText).not.toContain("Ticket cũ");
    expect(auditText).not.toContain("usr_ret_01");

    // A second run finds nothing and writes no audit.
    const again = await purgeExpiredSupportData(pool, { retentionDays: 90, now: NOW, source: "worker" });
    expect(again.total).toEqual({ tickets: 0, ticketTaskLinks: 0, ticketHotfixLinks: 0, severityDecisions: 0, fixVerifications: 0, messages: 0, conversations: 0 });
    expect(await count("audit_events WHERE action = 'support.retention_purged'")).toBe(2);
  });

  it("validates retention days and CLI arguments (fail closed)", async () => {
    expect(validateSupportRetentionDays(90)).toBe(90);
    for (const bad of [0, 29, 3651, 1.5, Number.NaN]) {
      expect(() => validateSupportRetentionDays(bad)).toThrow(/between 30 and 3650/);
    }
    await expect(purgeExpiredSupportData(pool, { retentionDays: 7, source: "cli" })).rejects.toThrow(/between 30 and 3650/);

    expect(parseSupportRetentionArgs(["run", "--dry-run"])).toEqual({ dryRun: true, days: 90 });
    expect(parseSupportRetentionArgs(["run", "--yes-delete-data", "--days", "120"])).toEqual({ dryRun: false, days: 120 });
    for (const bad of [
      [],
      ["run"],
      ["run", "--dry-run", "--yes-delete-data"],
      ["run", "--dry-run", "--days"],
      ["run", "--dry-run", "--days", "7"],
      ["run", "--dry-run", "--days", "-90"],
      ["purge", "--dry-run"],
      ["run", "--dry-run", "--force"],
    ]) {
      expect(() => parseSupportRetentionArgs(bad)).toThrow(CliUsageError);
    }
  });
});
