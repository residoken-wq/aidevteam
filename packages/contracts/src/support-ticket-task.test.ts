import { describe, expect, it } from "vitest";
import {
  SUPPORT_TASK_BRIDGE_BODY_MAX_CHARS,
  SUPPORT_TASK_BRIDGE_TITLE_MAX_CHARS,
} from "./support-task-bridge";
import {
  SupportTicketTaskCreateResponseSchema,
  SupportTicketTaskCreateSchema,
} from "./support-ticket-task";

describe("SupportTicketTaskCreateSchema & response contracts (P8-08B)", () => {
  it("accepts a valid confirmed task creation payload", () => {
    const parsed = SupportTicketTaskCreateSchema.parse({
      confirm: true,
      title: "  Fix login timeout on mobile  ",
      body: "Detailed description after human review.",
      labels: ["from-support", "kind:bug"],
    });
    expect(parsed.confirm).toBe(true);
    expect(parsed.title).toBe("Fix login timeout on mobile");
    expect(parsed.labels).toEqual(["from-support", "kind:bug"]);
  });

  it("rejects confirm: false, missing confirm, unknown fields, and null bytes", () => {
    expect(() =>
      SupportTicketTaskCreateSchema.parse({
        confirm: false,
        title: "Valid title",
        body: "Valid body",
      }),
    ).toThrow();

    expect(() =>
      SupportTicketTaskCreateSchema.parse({
        title: "Valid title",
        body: "Valid body",
      }),
    ).toThrow();

    expect(() =>
      SupportTicketTaskCreateSchema.parse({
        confirm: true,
        title: "Valid title",
        body: "Valid body",
        project_id: "00000000-0000-0000-0000-000000000000",
      }),
    ).toThrow();

    expect(() =>
      SupportTicketTaskCreateSchema.parse({
        confirm: true,
        title: "Bad\u0000title",
        body: "Valid body",
      }),
    ).toThrow();
  });

  it("enforces P8-08A title and body max character limits", () => {
    expect(() =>
      SupportTicketTaskCreateSchema.parse({
        confirm: true,
        title: "x".repeat(SUPPORT_TASK_BRIDGE_TITLE_MAX_CHARS + 1),
        body: "Valid body",
      }),
    ).toThrow();

    expect(() =>
      SupportTicketTaskCreateSchema.parse({
        confirm: true,
        title: "Valid title",
        body: "x".repeat(SUPPORT_TASK_BRIDGE_BODY_MAX_CHARS + 1),
      }),
    ).toThrow();
  });

  it("validates SupportTicketTaskCreateResponseSchema strictly", () => {
    const res = SupportTicketTaskCreateResponseSchema.parse({
      ticket_id: "33333333-3333-4333-8333-333333333331",
      task: {
        project_slug: "demo-project",
        number: 42,
        id: "44444444-4444-4444-8444-444444444442",
      },
      created: true,
    });
    expect(res.created).toBe(true);
    expect(res.task.number).toBe(42);
  });
});
