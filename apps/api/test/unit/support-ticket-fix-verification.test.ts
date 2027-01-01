import { ConflictException, ForbiddenException, UnprocessableEntityException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { SupportTicketsService } from "../../src/support/tickets/support-tickets.service";
import { testConfig } from "../helpers";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const PRODUCT_ID = "33333333-3333-4333-8333-333333333333";
const PROJECT_ID = "44444444-4444-4444-8444-444444444444";
const TICKET_ID = "55555555-5555-4555-8555-555555555555";
const RELEASE_ID = "66666666-6666-4666-8666-666666666666";
const DEPLOY_ID = "77777777-7777-4777-8777-777777777777";
const VER_ID = "88888888-8888-4888-8888-888888888888";

function makeTicketRow(kind: "bug" | "question" = "bug") {
  return {
    id: TICKET_ID,
    project_id: PROJECT_ID,
    product_id: PRODUCT_ID,
    product_env_id: "99999999-9999-4999-8999-999999999999",
    environment: "production",
    conversation_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    tenant_hash: "a".repeat(64),
    end_user_ref: "usr_01",
    release_version: null,
    release_version_unverified: true,
    kind,
    title: "Bug title",
    description: "Bug description",
    evidence: null,
    evidence_consent: false,
    consent_at: null,
    status: "triaged",
    created_at: new Date("2026-12-30T00:00:00.000Z"),
  };
}

describe("SupportTicketsService fix verification guards & transaction behavior (TICKET-FIXED-1)", () => {
  it("denies recordFixVerification (403) when actor lacks task:write without opening DB connection", async () => {
    const fakePool = { connect: vi.fn() } as unknown as ConstructorParameters<
      typeof SupportTicketsService
    >[0];
    const service = new SupportTicketsService(fakePool, testConfig(), {} as never);

    await expect(
      service.recordFixVerification(
        ORG_ID,
        {
          userId: USER_ID,
          githubUserId: 900000001,
          roles: ["viewer"],
          permissions: new Set(["support_ticket:read"]),
        },
        PRODUCT_ID,
        TICKET_ID,
        { outcome: "fixed", product_release_id: RELEASE_ID, method: "uat" },
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(fakePool.connect).not.toHaveBeenCalled();
  });

  it("rejects non-bug tickets with 422 ticket_not_a_bug", async () => {
    const executed: string[] = [];
    const fakeClient = {
      query: vi.fn(async (sql: string) => {
        executed.push(sql);
        if (sql === "BEGIN" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
        if (sql.includes("FROM support_products")) return { rows: [{ id: PRODUCT_ID }], rowCount: 1 };
        if (sql.includes("FROM support_tickets")) return { rows: [makeTicketRow("question")], rowCount: 1 };
        if (sql.includes("FROM projects")) {
          return { rows: [{ id: PROJECT_ID, slug: "proj", archived_at: null }], rowCount: 1 };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
      release: vi.fn(),
    };
    const fakePool = {
      connect: vi.fn(async () => fakeClient),
    } as unknown as ConstructorParameters<typeof SupportTicketsService>[0];
    const service = new SupportTicketsService(fakePool, testConfig(), {} as never);

    await expect(
      service.recordFixVerification(
        ORG_ID,
        {
          userId: USER_ID,
          githubUserId: 900000001,
          roles: ["org_admin"],
          permissions: new Set(["support_ticket:read", "task:write"]),
        },
        PRODUCT_ID,
        TICKET_ID,
        { outcome: "not_fixed", reason: "Question ticket cannot be verified" },
      ),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(executed).toContain("ROLLBACK");
    expect(executed).not.toContain("COMMIT");
  });

  it("rolls back the entire fix verification insert when audit write fails", async () => {
    const executed: string[] = [];
    const fakeClient = {
      query: vi.fn(async (sql: string) => {
        executed.push(sql);
        if (sql === "BEGIN" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
        if (sql.includes("FROM support_products")) return { rows: [{ id: PRODUCT_ID }], rowCount: 1 };
        if (sql.includes("FROM support_tickets")) return { rows: [makeTicketRow("bug")], rowCount: 1 };
        if (sql.includes("FROM projects")) {
          return { rows: [{ id: PROJECT_ID, slug: "proj", archived_at: null }], rowCount: 1 };
        }
        if (sql.includes("FROM support_product_releases")) {
          return {
            rows: [
              {
                id: RELEASE_ID,
                release_version: "1.2.3",
                target_sha: "a".repeat(40),
                release_manifest_digest: `sha256:${"b".repeat(64)}`,
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("AS older FROM deployment_records")) return { rows: [{ older: false }], rowCount: 1 };
        if (sql.includes("FROM deployment_records") && sql.includes("kind = 'deployed'")) {
          return {
            rows: [
              {
                id: DEPLOY_ID,
                seq: 10,
                release_manifest_digest: `sha256:${"b".repeat(64)}`,
                target_sha: "a".repeat(40),
                deployed_at: new Date("2026-12-30T01:00:00.000Z"),
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM deployment_records") && sql.includes("kind = 'withdrawn'")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("WITH latest_reopen AS")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("INSERT INTO support_ticket_fix_verifications")) {
          return {
            rows: [{ id: VER_ID, seq: 1, created_at: new Date("2026-12-30T02:00:00.000Z") }],
            rowCount: 1,
          };
        }
        if (sql.includes("INSERT INTO audit_events")) {
          throw new Error("simulated audit failure");
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
      release: vi.fn(),
    };
    const fakePool = {
      connect: vi.fn(async () => fakeClient),
    } as unknown as ConstructorParameters<typeof SupportTicketsService>[0];
    const service = new SupportTicketsService(fakePool, testConfig(), {} as never);

    await expect(
      service.recordFixVerification(
        ORG_ID,
        {
          userId: USER_ID,
          githubUserId: 900000001,
          roles: ["maintainer"],
          permissions: new Set(["support_ticket:read", "task:write"]),
        },
        PRODUCT_ID,
        TICKET_ID,
        { outcome: "fixed", product_release_id: RELEASE_ID, method: "smoke" },
      ),
    ).rejects.toThrow("simulated audit failure");

    expect(executed.some((s) => s.includes("INSERT INTO support_ticket_fix_verifications"))).toBe(true);
    expect(executed).toContain("ROLLBACK");
    expect(executed).not.toContain("COMMIT");
    expect(fakeClient.release).toHaveBeenCalledTimes(1);
  });

  it("locks the ticket row FOR UPDATE inside a transaction when reading status feedback draft", async () => {
    const executed: string[] = [];
    const fakeClient = {
      query: vi.fn(async (sql: string) => {
        executed.push(sql);
        if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
        if (sql.includes("FROM support_products")) return { rows: [{ id: PRODUCT_ID }], rowCount: 1 };
        if (sql.includes("FROM support_tickets")) return { rows: [makeTicketRow("bug")], rowCount: 1 };
        if (sql.includes("FROM support_ticket_fix_verifications")) return { rows: [], rowCount: 0 };
        if (sql.includes("INSERT INTO audit_events")) return { rows: [], rowCount: 1 };
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
      release: vi.fn(),
    };
    const fakePool = {
      connect: vi.fn(async () => fakeClient),
    } as unknown as ConstructorParameters<typeof SupportTicketsService>[0];
    const service = new SupportTicketsService(fakePool, testConfig(), {} as never);

    const draft = await service.getTicketStatusFeedback(
      ORG_ID,
      { userId: USER_ID, githubUserId: 900000001 },
      PRODUCT_ID,
      TICKET_ID,
      { locale: "vi" },
    );

    expect(draft.messageKind).toBe("in_progress");
    expect(executed[0]).toBe("BEGIN");
    expect(executed.some((s) => s.includes("FROM support_tickets") && s.includes("FOR UPDATE OF t"))).toBe(true);
    expect(executed).toContain("COMMIT");
  });

  it("rejects re-confirming fixed after reopen with 409 newer_deployment_required when deployment seq is not newer (TICKET-REOPEN-1)", async () => {
    const executed: string[] = [];
    const fakeClient = {
      query: vi.fn(async (sql: string) => {
        executed.push(sql);
        if (sql === "BEGIN" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
        if (sql.includes("FROM support_products")) return { rows: [{ id: PRODUCT_ID }], rowCount: 1 };
        if (sql.includes("FROM support_tickets")) return { rows: [makeTicketRow("bug")], rowCount: 1 };
        if (sql.includes("FROM projects")) {
          return { rows: [{ id: PROJECT_ID, slug: "proj", archived_at: null }], rowCount: 1 };
        }
        if (sql.includes("FROM support_product_releases")) {
          return {
            rows: [
              {
                id: RELEASE_ID,
                release_version: "1.2.3",
                target_sha: "a".repeat(40),
                release_manifest_digest: `sha256:${"b".repeat(64)}`,
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("AS older FROM deployment_records")) return { rows: [{ older: false }], rowCount: 1 };
        if (sql.includes("FROM deployment_records") && sql.includes("kind = 'deployed'")) {
          return {
            rows: [
              {
                id: DEPLOY_ID,
                seq: "10",
                release_manifest_digest: `sha256:${"b".repeat(64)}`,
                target_sha: "a".repeat(40),
                deployed_at: new Date("2026-12-30T01:00:00.000Z"),
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM deployment_records") && sql.includes("kind = 'withdrawn'")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("WITH latest_reopen AS")) {
          return {
            rows: [{ deployment_record_id: DEPLOY_ID, deployment_seq: "10" }],
            rowCount: 1,
          };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
      release: vi.fn(),
    };
    const fakePool = {
      connect: vi.fn(async () => fakeClient),
    } as unknown as ConstructorParameters<typeof SupportTicketsService>[0];
    const service = new SupportTicketsService(fakePool, testConfig(), {} as never);

    let caught: unknown;
    try {
      await service.recordFixVerification(
        ORG_ID,
        {
          userId: USER_ID,
          githubUserId: 900000001,
          roles: ["maintainer"],
          permissions: new Set(["support_ticket:read", "task:write"]),
        },
        PRODUCT_ID,
        TICKET_ID,
        { outcome: "fixed", product_release_id: RELEASE_ID, method: "uat" },
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ConflictException);
    expect((caught as ConflictException).getResponse()).toMatchObject({
      statusCode: 409,
      message: "newer_deployment_required",
    });
    expect(executed.some((s) => s.includes("INSERT INTO support_ticket_fix_verifications"))).toBe(false);
    expect(executed.some((s) => s.includes("INSERT INTO audit_events"))).toBe(false);
    expect(executed).toContain("ROLLBACK");
    expect(executed).not.toContain("COMMIT");
  });

  it("allows re-confirming fixed after reopen when deployment_records.seq is strictly newer and allows not_fixed unconditionally", async () => {
    const newerDeployId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const fakeClient = {
      query: vi.fn(async (sql: string) => {
        if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
        if (sql.includes("FROM support_products")) return { rows: [{ id: PRODUCT_ID }], rowCount: 1 };
        if (sql.includes("FROM support_tickets")) return { rows: [makeTicketRow("bug")], rowCount: 1 };
        if (sql.includes("FROM projects")) {
          return { rows: [{ id: PROJECT_ID, slug: "proj", archived_at: null }], rowCount: 1 };
        }
        if (sql.includes("FROM support_product_releases")) {
          return {
            rows: [
              {
                id: RELEASE_ID,
                release_version: "1.2.4",
                target_sha: "c".repeat(40),
                release_manifest_digest: `sha256:${"d".repeat(64)}`,
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("AS older FROM deployment_records")) return { rows: [{ older: false }], rowCount: 1 };
        if (sql.includes("FROM deployment_records") && sql.includes("kind = 'deployed'")) {
          return {
            rows: [
              {
                id: newerDeployId,
                seq: "11",
                release_manifest_digest: `sha256:${"d".repeat(64)}`,
                target_sha: "c".repeat(40),
                deployed_at: new Date("2026-12-30T02:00:00.000Z"),
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM deployment_records") && sql.includes("kind = 'withdrawn'")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("WITH latest_reopen AS")) {
          return {
            rows: [{ deployment_record_id: DEPLOY_ID, deployment_seq: "10" }],
            rowCount: 1,
          };
        }
        if (sql.includes("INSERT INTO support_ticket_fix_verifications")) {
          return {
            rows: [{ id: VER_ID, seq: 2, created_at: new Date("2026-12-30T03:00:00.000Z") }],
            rowCount: 1,
          };
        }
        if (sql.includes("INSERT INTO audit_events")) return { rows: [], rowCount: 1 };
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
      release: vi.fn(),
    };
    const fakePool = {
      connect: vi.fn(async () => fakeClient),
    } as unknown as ConstructorParameters<typeof SupportTicketsService>[0];
    const service = new SupportTicketsService(fakePool, testConfig(), {} as never);

    const fixedRes = await service.recordFixVerification(
      ORG_ID,
      {
        userId: USER_ID,
        githubUserId: 900000001,
        roles: ["maintainer"],
        permissions: new Set(["support_ticket:read", "task:write"]),
      },
      PRODUCT_ID,
      TICKET_ID,
      { outcome: "fixed", product_release_id: RELEASE_ID, method: "smoke" },
    );
    expect(fixedRes.effective).toBe(true);
    expect(fixedRes.verification.deployment_record_id).toBe(newerDeployId);

    const notFixedRes = await service.recordFixVerification(
      ORG_ID,
      {
        userId: USER_ID,
        githubUserId: 900000001,
        roles: ["maintainer"],
        permissions: new Set(["support_ticket:read", "task:write"]),
      },
      PRODUCT_ID,
      TICKET_ID,
      { outcome: "not_fixed", reason: "Vẫn tái hiện" },
    );
    expect(notFixedRes.effective).toBe(false);
    expect(notFixedRes.invalid_reason).toBe("not_fixed");
  });
});
