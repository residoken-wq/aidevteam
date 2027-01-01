import { createPool, migrateUp, setOrgBudget, type Pool } from "@aidevteam/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  completeProviderUsage,
  failProviderUsage,
  reserveProviderBudget,
} from "../../src/providers/budget";

describe("Per-org & per-account provider budgets (MO-05: T06, T07, T09)", { timeout: 60_000 }, () => {
  let pool: Pool;
  let orgAId: string;
  let orgBId: string;
  let acctAId: string;
  let acctBId: string;
  const allowlistedUserId = 900000201;

  beforeAll(async () => {
    const url = process.env.TEST_DATABASE_URL;
    if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
      throw new Error("TEST_DATABASE_URL with a *_test database is required");
    }
    pool = createPool(url, { max: 20 });
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);

    orgAId = (
      await pool.query<{ id: string }>(
        "INSERT INTO orgs (slug, name) VALUES ('budget-org-a', 'Budget Org A') RETURNING id",
      )
    ).rows[0]!.id;
    orgBId = (
      await pool.query<{ id: string }>(
        "INSERT INTO orgs (slug, name) VALUES ('budget-org-b', 'Budget Org B') RETURNING id",
      )
    ).rows[0]!.id;

    await pool.query(
      "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'Test User 01')",
      [allowlistedUserId],
    );

    acctAId = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status, monthly_budget_usd)
         VALUES ($1, 'claude-shared-slug', 'Claude A', 'anthropic', 'env:AIDEV_SECRET_BUDGET_A', 'approved', 5.0)
         RETURNING id`,
        [orgAId],
      )
    ).rows[0]!.id;

    acctBId = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status, monthly_budget_usd)
         VALUES ($1, 'claude-shared-slug', 'Claude B', 'anthropic', 'env:AIDEV_SECRET_BUDGET_B', 'approved', 5.0)
         RETURNING id`,
        [orgBId],
      )
    ).rows[0]!.id;
  });

  beforeEach(async () => {
    await pool.query("DROP TRIGGER IF EXISTS provider_usage_enforce_mutation ON provider_usage");
    await pool.query("DROP TRIGGER IF EXISTS provider_usage_no_truncate ON provider_usage");
    await pool.query("TRUNCATE TABLE provider_usage");
    await pool.query(`
      CREATE TRIGGER provider_usage_no_truncate BEFORE TRUNCATE ON provider_usage
        FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
      CREATE TRIGGER provider_usage_enforce_mutation BEFORE UPDATE OR DELETE ON provider_usage
        FOR EACH ROW EXECUTE FUNCTION provider_usage_enforce_mutation();
    `);
    await pool.query("DELETE FROM org_budgets");
    await pool.query("UPDATE provider_accounts SET monthly_budget_usd = 5.0 WHERE id IN ($1, $2)", [acctAId, acctBId]);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("fail-closed: rejects org with no org_budgets row when DEFAULT_BUDGET_ORG is unset or different", async () => {
    const noDefault = await reserveProviderBudget(pool, {
      orgId: orgAId,
      provider: "anthropic",
      model: "claude-opus-5-5",
      purpose: "manager_plan",
      reserveUsdMicros: 100_000,
      monthlyBudgetUsd: 100,
    });
    expect(noDefault).toEqual({
      budgetExceeded: true,
      usageId: null,
      reason: "org_budget_not_configured",
    });

    const otherDefault = await reserveProviderBudget(pool, {
      orgId: orgAId,
      provider: "anthropic",
      model: "claude-opus-5-5",
      purpose: "manager_plan",
      reserveUsdMicros: 100_000,
      monthlyBudgetUsd: 100,
      defaultBudgetOrg: "budget-org-b",
    });
    expect(otherDefault).toEqual({
      budgetExceeded: true,
      usageId: null,
      reason: "org_budget_not_configured",
    });

    const countRes = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM provider_usage");
    expect(countRes.rows[0]?.n).toBe(0);
  });

  it("default org falls back to CLAUDE_MANAGER_MONTHLY_BUDGET_USD until org_budgets row exists", async () => {
    // Org A is DEFAULT_BUDGET_ORG with instance budget $1.00 -> reserving $0.80 succeeds, next $0.30 fails
    const okRes = await reserveProviderBudget(pool, {
      orgId: orgAId,
      provider: "anthropic",
      model: "claude-opus-5-5",
      purpose: "manager_plan",
      reserveUsdMicros: 800_000,
      monthlyBudgetUsd: 1,
      defaultBudgetOrg: "budget-org-a",
    });
    expect(okRes.budgetExceeded).toBe(false);
    expect(okRes.usageId).not.toBeNull();

    const blockedByFallback = await reserveProviderBudget(pool, {
      orgId: orgAId,
      provider: "anthropic",
      model: "claude-opus-5-5",
      purpose: "manager_plan",
      reserveUsdMicros: 300_000,
      monthlyBudgetUsd: 1,
      defaultBudgetOrg: "budget-org-a",
    });
    expect(blockedByFallback.budgetExceeded).toBe(true);
    expect(blockedByFallback.reason).toBe("org_budget_exceeded");

    // Once org_budgets row is set (e.g. $5.00) with instance cap $10.00, org A uses the row limit ($5.00)
    await setOrgBudget(pool, {
      orgSlug: "budget-org-a",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 5_000_000n,
      githubUserId: allowlistedUserId,
    });

    const afterRow = await reserveProviderBudget(pool, {
      orgId: orgAId,
      provider: "anthropic",
      model: "claude-opus-5-5",
      purpose: "manager_plan",
      reserveUsdMicros: 300_000,
      monthlyBudgetUsd: 10,
      defaultBudgetOrg: "budget-org-a",
    });
    expect(afterRow.budgetExceeded).toBe(false);
  });

  it("T06: org A near its org/account limit does NOT block org B with same provider and account slug", async () => {
    await setOrgBudget(pool, {
      orgSlug: "budget-org-a",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 10_000_000n,
      githubUserId: allowlistedUserId,
    });
    await setOrgBudget(pool, {
      orgSlug: "budget-org-b",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 10_000_000n,
      githubUserId: allowlistedUserId,
    });

    // Org A spends $4.90 on account A (account cap $5.00, org cap $10.00)
    const a1 = await reserveProviderBudget(pool, {
      orgId: orgAId,
      provider: "anthropic",
      providerAccountId: acctAId,
      model: "claude-opus-5-5",
      purpose: "coding_patch",
      reserveUsdMicros: 4_900_000,
      monthlyBudgetUsd: 100,
    });
    expect(a1.budgetExceeded).toBe(false);

    // Org A next $0.20 on account A hits account_budget_exceeded
    const a2 = await reserveProviderBudget(pool, {
      orgId: orgAId,
      provider: "anthropic",
      providerAccountId: acctAId,
      model: "claude-opus-5-5",
      purpose: "coding_patch",
      reserveUsdMicros: 200_000,
      monthlyBudgetUsd: 100,
    });
    expect(a2).toEqual({
      budgetExceeded: true,
      usageId: null,
      reason: "account_budget_exceeded",
    });

    // Org B with same provider and same slug 'claude-shared-slug' reserves $4.50 without issue
    const b1 = await reserveProviderBudget(pool, {
      orgId: orgBId,
      provider: "anthropic",
      providerAccountId: acctBId,
      model: "claude-opus-5-5",
      purpose: "coding_patch",
      reserveUsdMicros: 4_500_000,
      monthlyBudgetUsd: 100,
    });
    expect(b1.budgetExceeded).toBe(false);
    expect(b1.usageId).not.toBeNull();

    // Cross-org providerAccountId is rejected (fail closed)
    const crossOrg = await reserveProviderBudget(pool, {
      orgId: orgBId,
      provider: "anthropic",
      providerAccountId: acctAId,
      model: "claude-opus-5-5",
      purpose: "coding_patch",
      reserveUsdMicros: 100_000,
      monthlyBudgetUsd: 100,
    });
    expect(crossOrg).toEqual({
      budgetExceeded: true,
      usageId: null,
      reason: "provider_account_unavailable",
    });
  });

  it("enforces instance cap across all orgs even when each org is within its own budget", async () => {
    await setOrgBudget(pool, {
      orgSlug: "budget-org-a",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 80_000_000n,
      githubUserId: allowlistedUserId,
    });
    await setOrgBudget(pool, {
      orgSlug: "budget-org-b",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 80_000_000n,
      githubUserId: allowlistedUserId,
    });

    const a1 = await reserveProviderBudget(pool, {
      orgId: orgAId,
      provider: "anthropic",
      model: "claude-opus-5-5",
      purpose: "manager_plan",
      reserveUsdMicros: 60_000_000,
      monthlyBudgetUsd: 100,
    });
    expect(a1.budgetExceeded).toBe(false);

    // Org B tries to reserve $50 -> org B budget is $80, but instance total would be $110 > $100
    const b1 = await reserveProviderBudget(pool, {
      orgId: orgBId,
      provider: "anthropic",
      model: "claude-opus-5-5",
      purpose: "manager_plan",
      reserveUsdMicros: 50_000_000,
      monthlyBudgetUsd: 100,
    });
    expect(b1).toEqual({
      budgetExceeded: true,
      usageId: null,
      reason: "instance_budget_exceeded",
    });
  });

  it("T07: >= 5 concurrent reservations on same org never exceed limit; duplicate idempotency key reserves once", async () => {
    await setOrgBudget(pool, {
      orgSlug: "budget-org-a",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 1_000_000n, // $1.00
      githubUserId: allowlistedUserId,
    });

    // 8 concurrent reservations of $0.30 each -> at most 3 can fit ($0.90 <= $1.00)
    const concurrent = await Promise.all(
      Array.from({ length: 8 }, () =>
        reserveProviderBudget(pool, {
          orgId: orgAId,
          provider: "anthropic",
          model: "claude-opus-5-5",
          purpose: "manager_plan",
          reserveUsdMicros: 300_000,
          monthlyBudgetUsd: 100,
        }),
      ),
    );
    const succeeded = concurrent.filter((r) => !r.budgetExceeded);
    const rejected = concurrent.filter((r) => r.budgetExceeded);
    expect(succeeded).toHaveLength(3);
    expect(rejected).toHaveLength(5);

    // Idempotency key: parallel calls with same key on Org B reserve exactly once
    await setOrgBudget(pool, {
      orgSlug: "budget-org-b",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 1_000_000n,
      githubUserId: allowlistedUserId,
    });
    const idemResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        reserveProviderBudget(pool, {
          orgId: orgBId,
          provider: "anthropic",
          model: "claude-opus-5-5",
          purpose: "manager_plan",
          reserveUsdMicros: 600_000, // if reserved twice would exceed $1.00
          monthlyBudgetUsd: 100,
          idempotencyKey: "req-idem-mo05-001",
        }),
      ),
    );
    expect(idemResults.every((r) => !r.budgetExceeded)).toBe(true);
    const uniqueIds = new Set(idemResults.map((r) => r.usageId));
    expect(uniqueIds.size).toBe(1);

    const orgBRows = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM provider_usage WHERE org_id = $1",
      [orgBId],
    );
    expect(orgBRows.rows[0]?.count).toBe(1);
  });

  it("T09: respects org_budgets.timezone at month boundaries (23:30 VN vs Tokyo/next month)", async () => {
    await setOrgBudget(pool, {
      orgSlug: "budget-org-a",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 1_000_000n, // $1.00
      githubUserId: allowlistedUserId,
      timezone: "Asia/Ho_Chi_Minh",
    });
    await setOrgBudget(pool, {
      orgSlug: "budget-org-b",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 1_000_000n, // $1.00
      githubUserId: allowlistedUserId,
      timezone: "Asia/Tokyo",
    });

    // 2026-12-31T16:30:00Z = 2026-12-31 23:30:00 Asia/Ho_Chi_Minh (Dec 2026)
    //                        = 2027-01-01 01:30:00 Asia/Tokyo (Jan 2027)
    // 2026-12-31T14:30:00Z = 2026-12-31 23:30:00 Asia/Tokyo (Dec 2026)
    const vnDec31_2330 = new Date("2026-12-31T16:30:00.000Z");
    const vnDec31_2345 = new Date("2026-12-31T16:45:00.000Z");
    const vnJan01_0005 = new Date("2026-12-31T17:05:00.000Z");
    const tokyoDec31_2330 = new Date("2026-12-31T14:30:00.000Z");

    // Org A (VN): usage at 23:30 Dec 31 VN ($0.80) counts in Dec -> $0.30 at 23:45 Dec 31 VN is blocked
    await pool.query(
      `INSERT INTO provider_usage (
         org_id, provider, model, purpose, status, reserved_usd_micros, cost_usd_micros, created_at, finished_at
       ) VALUES ($1, 'anthropic', 'claude-opus-5-5', 'manager_plan', 'completed', 800000, 800000, $2, $2)`,
      [orgAId, vnDec31_2330.toISOString()],
    );

    const aStillDec = await reserveProviderBudget(pool, {
      orgId: orgAId,
      provider: "anthropic",
      model: "claude-opus-5-5",
      purpose: "manager_plan",
      reserveUsdMicros: 300_000,
      monthlyBudgetUsd: 100,
      now: vnDec31_2345,
    });
    expect(aStillDec.budgetExceeded).toBe(true);
    expect(aStillDec.reason).toBe("org_budget_exceeded");

    // At 00:05 Jan 1 VN, Dec usage is in previous month -> succeeds
    const aNowJan = await reserveProviderBudget(pool, {
      orgId: orgAId,
      provider: "anthropic",
      model: "claude-opus-5-5",
      purpose: "manager_plan",
      reserveUsdMicros: 300_000,
      monthlyBudgetUsd: 100,
      now: vnJan01_0005,
    });
    expect(aNowJan.budgetExceeded).toBe(false);

    // Org B (Tokyo): usage at 23:30 Dec 31 Tokyo ($0.80) is ALREADY previous month at 16:45Z (01:45 Jan 1 Tokyo)
    await pool.query(
      `INSERT INTO provider_usage (
         org_id, provider, model, purpose, status, reserved_usd_micros, cost_usd_micros, created_at, finished_at
       ) VALUES ($1, 'anthropic', 'claude-opus-5-5', 'manager_plan', 'completed', 800000, 800000, $2, $2)`,
      [orgBId, tokyoDec31_2330.toISOString()],
    );

    const bInTokyoJan = await reserveProviderBudget(pool, {
      orgId: orgBId,
      provider: "anthropic",
      model: "claude-opus-5-5",
      purpose: "manager_plan",
      reserveUsdMicros: 300_000,
      monthlyBudgetUsd: 100,
      now: vnDec31_2345,
    });
    expect(bInTokyoJan.budgetExceeded).toBe(false);
  });

  it("completeProviderUsage and failProviderUsage scope updates with AND org_id = $n", async () => {
    await setOrgBudget(pool, {
      orgSlug: "budget-org-a",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 10_000_000n,
      githubUserId: allowlistedUserId,
    });

    const r1 = await reserveProviderBudget(pool, {
      orgId: orgAId,
      provider: "anthropic",
      model: "claude-opus-5-5",
      purpose: "manager_plan",
      reserveUsdMicros: 100_000,
      monthlyBudgetUsd: 100,
    });
    expect(r1.usageId).not.toBeNull();

    // Cross-org complete/fail must NOT mutate Org A's row
    await completeProviderUsage(pool, {
      orgId: orgBId,
      usageId: r1.usageId!,
      model: "claude-opus-5-5",
      costUsdMicros: 50_000,
      inputTokens: 100,
      outputTokens: 50,
    });
    await failProviderUsage(pool, {
      orgId: orgBId,
      usageId: r1.usageId!,
      costUsdMicros: 0,
    });

    const stillReserved = await pool.query<{ status: string }>(
      "SELECT status FROM provider_usage WHERE id = $1",
      [r1.usageId],
    );
    expect(stillReserved.rows[0]?.status).toBe("reserved");

    // Same-org complete succeeds
    await completeProviderUsage(pool, {
      orgId: orgAId,
      usageId: r1.usageId!,
      model: "claude-opus-5-5",
      costUsdMicros: 50_000,
      inputTokens: 100,
      outputTokens: 50,
    });
    const completed = await pool.query<{ status: string; cost_usd_micros: string }>(
      "SELECT status, cost_usd_micros::text FROM provider_usage WHERE id = $1",
      [r1.usageId],
    );
    expect(completed.rows[0]).toEqual({ status: "completed", cost_usd_micros: "50000" });
  });

  it("SUPPORT-CAP-1: purposeCap enforces monthly cap across all orgs for (provider, purpose), isolates other purposes/months, throws on invalid capUsd, and prevents concurrent over-spend", async () => {
    await setOrgBudget(pool, {
      orgSlug: "budget-org-a",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 50_000_000n,
      githubUserId: allowlistedUserId,
    });
    await setOrgBudget(pool, {
      orgSlug: "budget-org-b",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 50_000_000n,
      githubUserId: allowlistedUserId,
    });

    // Invalid purposeCap.capUsd values must throw (never silently skipped)
    for (const badCap of [0, -1, NaN, Infinity, -Infinity, "10" as unknown as number]) {
      await expect(
        reserveProviderBudget(pool, {
          orgId: orgAId,
          provider: "anthropic",
          model: "claude-haiku-5-5",
          purpose: "support_answer",
          reserveUsdMicros: 1_000,
          monthlyBudgetUsd: 100,
          purposeCap: { capUsd: badCap },
        }),
      ).rejects.toThrow(/purposeCap/);
    }
    expect((await pool.query("SELECT 1 FROM provider_usage")).rowCount).toBe(0);

    // Previous month's support_answer usage (2026-12 in Asia/Ho_Chi_Minh) must NOT count in 2027-01
    const decVn = new Date("2026-12-31T16:30:00.000Z"); // 23:30 Dec 31 VN
    const janVn = new Date("2027-01-01T10:00:00.000Z"); // 17:00 Jan 01 VN
    await pool.query(
      `INSERT INTO provider_usage (
         org_id, provider, model, purpose, status, reserved_usd_micros, cost_usd_micros, created_at, finished_at
       ) VALUES ($1, 'anthropic', 'claude-haiku-5-5', 'support_answer', 'completed', 5000000, 5000000, $2, $2)`,
      [orgAId, decVn.toISOString()],
    );

    // Other purpose (manager_plan, coding_patch) spend in the same month must NOT count toward support_answer cap
    await pool.query(
      `INSERT INTO provider_usage (
         org_id, provider, model, purpose, status, reserved_usd_micros, cost_usd_micros, created_at, finished_at
       ) VALUES ($1, 'anthropic', 'claude-opus-5-5', 'manager_plan', 'completed', 2000000, 2000000, $2, $2)`,
      [orgAId, janVn.toISOString()],
    );

    // Org A reserves $0.40 of $1.00 purposeCap -> allowed (under cap)
    const rUnder = await reserveProviderBudget(pool, {
      orgId: orgAId,
      provider: "anthropic",
      model: "claude-haiku-5-5",
      purpose: "support_answer",
      reserveUsdMicros: 400_000,
      monthlyBudgetUsd: 100,
      now: janVn,
      purposeCap: { capUsd: 1 },
      auditActionOnExceeded: "support_ticket.answer_rejected",
    });
    expect(rUnder.budgetExceeded).toBe(false);
    expect(rUnder.usageId).not.toBeNull();

    // Org B's support_answer usage counts toward the SAME purposeCap ($0.40 + $0.60 = $1.00 exact cap -> allowed)
    const rExact = await reserveProviderBudget(pool, {
      orgId: orgBId,
      provider: "anthropic",
      model: "claude-haiku-5-5",
      purpose: "support_answer",
      reserveUsdMicros: 600_000,
      monthlyBudgetUsd: 100,
      now: janVn,
      purposeCap: { capUsd: 1 },
      auditActionOnExceeded: "support_ticket.answer_rejected",
    });
    expect(rExact.budgetExceeded).toBe(false);
    expect(rExact.usageId).not.toBeNull();

    const usageCountBeforeReject = (await pool.query("SELECT 1 FROM provider_usage")).rowCount;

    // 1 micro over cap -> rejected with purpose_budget_exceeded, no new usage row, audit written
    const rOver = await reserveProviderBudget(pool, {
      orgId: orgAId,
      provider: "anthropic",
      model: "claude-haiku-5-5",
      purpose: "support_answer",
      reserveUsdMicros: 1,
      monthlyBudgetUsd: 100,
      now: janVn,
      purposeCap: { capUsd: 1 },
      auditActionOnExceeded: "support_ticket.answer_rejected",
    });
    expect(rOver).toEqual({
      budgetExceeded: true,
      usageId: null,
      reason: "purpose_budget_exceeded",
    });
    expect((await pool.query("SELECT 1 FROM provider_usage")).rowCount).toBe(usageCountBeforeReject);

    const auditRes = await pool.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events
        WHERE action = 'support_ticket.answer_rejected' AND org_id = $1
        ORDER BY id DESC LIMIT 1`,
      [orgAId],
    );
    expect(auditRes.rows[0]?.metadata).toMatchObject({
      reason: "purpose_budget_exceeded",
      provider: "anthropic",
      purpose: "support_answer",
      spentUsdMicros: 1_000_000,
      reserveUsdMicros: 1,
      budgetUsdMicros: 1_000_000,
    });

    // Manager and coding are NOT blocked by support_answer purposeCap
    const managerOk = await reserveProviderBudget(pool, {
      orgId: orgAId,
      provider: "anthropic",
      model: "claude-opus-5-5",
      purpose: "manager_plan",
      reserveUsdMicros: 500_000,
      monthlyBudgetUsd: 100,
      now: janVn,
    });
    expect(managerOk.budgetExceeded).toBe(false);

    const codingOk = await reserveProviderBudget(pool, {
      orgId: orgAId,
      provider: "anthropic",
      model: "claude-opus-5-5",
      purpose: "coding_patch",
      reserveUsdMicros: 500_000,
      monthlyBudgetUsd: 100,
      now: janVn,
    });
    expect(codingOk.budgetExceeded).toBe(false);

    // Concurrent calls sharing purposeCap never together exceed the cap ($1.00 used -> reset and test $1.00 cap with 8 x $0.30 across two orgs)
    await pool.query("DROP TRIGGER IF EXISTS provider_usage_enforce_mutation ON provider_usage");
    await pool.query("DROP TRIGGER IF EXISTS provider_usage_no_truncate ON provider_usage");
    await pool.query("TRUNCATE TABLE provider_usage");
    await pool.query(`
      CREATE TRIGGER provider_usage_no_truncate BEFORE TRUNCATE ON provider_usage
        FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
      CREATE TRIGGER provider_usage_enforce_mutation BEFORE UPDATE OR DELETE ON provider_usage
        FOR EACH ROW EXECUTE FUNCTION provider_usage_enforce_mutation();
    `);

    const concurrent = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        reserveProviderBudget(pool, {
          orgId: idx % 2 === 0 ? orgAId : orgBId,
          provider: "anthropic",
          model: "claude-haiku-5-5",
          purpose: "support_answer",
          reserveUsdMicros: 300_000,
          monthlyBudgetUsd: 100,
          purposeCap: { capUsd: 1 },
        }),
      ),
    );
    expect(concurrent.filter((r) => !r.budgetExceeded)).toHaveLength(3);
    expect(concurrent.filter((r) => r.budgetExceeded && r.reason === "purpose_budget_exceeded")).toHaveLength(5);
  });
});
