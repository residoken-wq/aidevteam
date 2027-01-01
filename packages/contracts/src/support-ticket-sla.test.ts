import { describe, expect, it } from "vitest";
import * as barrel from "./index";
import { DEFAULT_SUPPORT_SLA_TARGETS, type SupportSeverity } from "./support-severity";
import {
  computeTicketSla,
  SUPPORT_TICKET_SLA_DUE_SOON_RATIO,
  SUPPORT_TICKET_SLA_STATES,
  SupportTicketSlaSchema,
} from "./support-ticket-sla";

const MINUTE_MS = 60_000;

function addMs(iso: string, deltaMs: number): string {
  return new Date(Date.parse(iso) + deltaMs).toISOString();
}

describe("support-ticket-sla contracts (TICKET-SLA-1)", () => {
  const createdAt = "2026-12-30T00:00:00.000Z";

  it("exports SLA helpers and schemas from barrel", () => {
    expect(barrel.computeTicketSla).toBe(computeTicketSla);
    expect(barrel.SupportTicketSlaSchema).toBe(SupportTicketSlaSchema);
    expect(SUPPORT_TICKET_SLA_STATES).toEqual([
      "no_severity",
      "on_track",
      "due_soon",
      "overdue",
      "stopped",
    ]);
    expect(SUPPORT_TICKET_SLA_DUE_SOON_RATIO).toBe(0.25);
  });

  it("returns no_severity with no deadlines when human severity is null", () => {
    const now = addMs(createdAt, 120 * MINUTE_MS);
    const sla = computeTicketSla({
      severity: null,
      status: "open",
      createdAt,
      closedAt: null,
      responses: [],
      now,
    });

    expect(sla).toEqual({
      state: "no_severity",
      severity: null,
      targets: null,
      first_response: null,
      next_update: null,
      active_due_at: null,
      remaining_minutes: null,
      overdue_minutes: null,
      clock_stopped_at: null,
      evaluated_at: now,
      continuous_24x7: true,
    });
    expect(SupportTicketSlaSchema.safeParse(sla).success).toBe(true);
  });

  it("evaluates due_soon at <= 25% remaining and exact deadline vs 1 ms overdue for every SEV", () => {
    const severities: readonly SupportSeverity[] = ["SEV1", "SEV2", "SEV3", "SEV4"];

    for (const severity of severities) {
      const target = DEFAULT_SUPPORT_SLA_TARGETS[severity];
      const intervalMs = target.first_response_minutes * MINUTE_MS;
      const dueSoonWindowMs = intervalMs * 0.25;
      const deadlineAt = addMs(createdAt, intervalMs);

      // 1 ms before the 25% threshold -> on_track
      const beforeDueSoon = computeTicketSla({
        severity,
        status: "open",
        createdAt,
        closedAt: null,
        responses: [],
        now: addMs(deadlineAt, -(dueSoonWindowMs + 1)),
      });
      expect(beforeDueSoon.state).toBe("on_track");
      expect(beforeDueSoon.targets).toEqual(target);
      expect(beforeDueSoon.first_response?.status).toBe("pending");
      expect(beforeDueSoon.first_response?.due_at).toBe(deadlineAt);
      expect(beforeDueSoon.next_update).toBeNull();

      // Exactly 25% remaining -> due_soon
      const atDueSoon = computeTicketSla({
        severity,
        status: "open",
        createdAt,
        closedAt: null,
        responses: [],
        now: addMs(deadlineAt, -dueSoonWindowMs),
      });
      expect(atDueSoon.state).toBe("due_soon");
      expect(atDueSoon.first_response?.status).toBe("pending");

      // Exact deadline -> NOT overdue yet (still due_soon, 0 min remaining)
      const atExactDeadline = computeTicketSla({
        severity,
        status: "triaged",
        createdAt,
        closedAt: null,
        responses: [],
        now: deadlineAt,
      });
      expect(atExactDeadline.state).toBe("due_soon");
      expect(atExactDeadline.remaining_minutes).toBe(0);
      expect(atExactDeadline.overdue_minutes).toBeNull();
      expect(atExactDeadline.first_response?.status).toBe("pending");

      // 1 ms past deadline -> overdue
      const pastOneMs = computeTicketSla({
        severity,
        status: "open",
        createdAt,
        closedAt: null,
        responses: [],
        now: addMs(deadlineAt, 1),
      });
      expect(pastOneMs.state).toBe("overdue");
      expect(pastOneMs.remaining_minutes).toBeNull();
      expect(pastOneMs.overdue_minutes).toBe(1);
      expect(pastOneMs.first_response?.status).toBe("breached");
      expect(pastOneMs.first_response?.overdue_minutes).toBe(1);
    }
  });

  it("checks exact deadline vs 1 ms breach on actual first response and computes next_update from latest response", () => {
    const firstDue = addMs(createdAt, 15 * MINUTE_MS); // SEV1: 15m / 30m

    // Responded exactly on deadline -> met; next update is 30m after response
    const metOnBoundary = computeTicketSla({
      severity: "SEV1",
      status: "triaged",
      createdAt,
      closedAt: null,
      responses: [firstDue],
      now: addMs(firstDue, 10 * MINUTE_MS),
    });
    expect(metOnBoundary.first_response?.status).toBe("met");
    expect(metOnBoundary.first_response?.responded_at).toBe(firstDue);
    expect(metOnBoundary.next_update).toEqual({
      due_at: addMs(firstDue, 30 * MINUTE_MS),
      target_minutes: 30,
      status: "pending",
      last_response_at: firstDue,
      remaining_minutes: 20,
      overdue_minutes: null,
    });
    expect(metOnBoundary.state).toBe("on_track");
    expect(metOnBoundary.remaining_minutes).toBe(20);

    // Responded 1 ms after deadline -> first_response breached, next_update active from latest response
    const lateFirst = addMs(firstDue, 1);
    const secondResp = addMs(firstDue, 20 * MINUTE_MS);
    const updateDue = addMs(secondResp, 30 * MINUTE_MS);

    // Out-of-order responses array must produce identical result to chronological order
    const unsorted = computeTicketSla({
      severity: "SEV1",
      status: "triaged",
      createdAt,
      closedAt: null,
      responses: [secondResp, lateFirst],
      now: addMs(updateDue, -7 * MINUTE_MS), // 7m left of 30m = 23.3% <= 25% -> due_soon
    });
    expect(unsorted.first_response?.status).toBe("breached");
    expect(unsorted.first_response?.responded_at).toBe(lateFirst);
    expect(unsorted.first_response?.overdue_minutes).toBe(1);
    expect(unsorted.next_update?.last_response_at).toBe(secondResp);
    expect(unsorted.next_update?.due_at).toBe(updateDue);
    expect(unsorted.state).toBe("due_soon");
    expect(unsorted.remaining_minutes).toBe(7);

    // 1 ms past next_update deadline -> overdue
    const updateMissed = computeTicketSla({
      severity: "SEV1",
      status: "triaged",
      createdAt,
      closedAt: null,
      responses: [secondResp, lateFirst],
      now: addMs(updateDue, 1),
    });
    expect(updateMissed.state).toBe("overdue");
    expect(updateMissed.overdue_minutes).toBe(1);
    expect(updateMissed.next_update?.status).toBe("breached");
    expect(updateMissed.next_update?.overdue_minutes).toBe(1);
  });

  it("stops clock at closedAt with no next_update, and evaluates closed-without-response against first_response deadline", () => {
    const firstDue = addMs(createdAt, 60 * MINUTE_MS); // SEV2: 60m / 120m

    // Closed exactly at deadline without response -> met, stopped
    const closedOnTime = computeTicketSla({
      severity: "SEV2",
      status: "closed",
      createdAt,
      closedAt: firstDue,
      responses: [],
      now: addMs(firstDue, 500 * MINUTE_MS),
    });
    expect(closedOnTime.state).toBe("stopped");
    expect(closedOnTime.clock_stopped_at).toBe(firstDue);
    expect(closedOnTime.next_update).toBeNull();
    expect(closedOnTime.active_due_at).toBeNull();
    expect(closedOnTime.first_response?.status).toBe("met");
    expect(closedOnTime.first_response?.responded_at).toBeNull();

    // Closed 1 ms after deadline without response -> breached, stopped
    const closedLateAt = addMs(firstDue, 1);
    const closedLate = computeTicketSla({
      severity: "SEV2",
      status: "closed",
      createdAt,
      closedAt: closedLateAt,
      responses: [],
      now: addMs(firstDue, 500 * MINUTE_MS),
    });
    expect(closedLate.state).toBe("stopped");
    expect(closedLate.clock_stopped_at).toBe(closedLateAt);
    expect(closedLate.next_update).toBeNull();
    expect(closedLate.first_response?.status).toBe("breached");
    expect(closedLate.first_response?.overdue_minutes).toBe(1);

    // Closed after a response -> clock stopped, no next_update even if now is far later
    const respAt = addMs(createdAt, 10 * MINUTE_MS);
    const closedAfterResp = computeTicketSla({
      severity: "SEV2",
      status: "closed",
      createdAt,
      closedAt: addMs(createdAt, 20 * MINUTE_MS),
      responses: [respAt],
      now: addMs(createdAt, 1000 * MINUTE_MS),
    });
    expect(closedAfterResp.state).toBe("stopped");
    expect(closedAfterResp.first_response?.status).toBe("met");
    expect(closedAfterResp.next_update).toBeNull();

    // A message published after closing (the "closed" notice) is not a first response: the clock had stopped.
    const noticeAfterClose = computeTicketSla({
      severity: "SEV2",
      status: "closed",
      createdAt,
      closedAt: firstDue,
      responses: [addMs(firstDue, 50 * MINUTE_MS)],
      now: addMs(createdAt, 1000 * MINUTE_MS),
    });
    expect(noticeAfterClose.first_response).toEqual(closedOnTime.first_response);
  });

  it("resumes SLA clock when ticket is reopened (closedAt is null)", () => {
    const respAt = addMs(createdAt, 10 * MINUTE_MS);
    // SEV3: first_response 240m, update_interval 1440m
    const reopened = computeTicketSla({
      severity: "SEV3",
      status: "open",
      createdAt,
      closedAt: null,
      responses: [respAt],
      now: addMs(respAt, 100 * MINUTE_MS),
    });
    expect(reopened.state).toBe("on_track");
    expect(reopened.clock_stopped_at).toBeNull();
    expect(reopened.first_response?.status).toBe("met");
    expect(reopened.next_update?.due_at).toBe(addMs(respAt, 1440 * MINUTE_MS));
    expect(reopened.remaining_minutes).toBe(1340);

    // Reopened without any prior response after deadline has already passed -> overdue
    const reopenedNoResp = computeTicketSla({
      severity: "SEV3",
      status: "open",
      createdAt,
      closedAt: null,
      responses: [],
      now: addMs(createdAt, 241 * MINUTE_MS),
    });
    expect(reopenedNoResp.state).toBe("overdue");
    expect(reopenedNoResp.overdue_minutes).toBe(1);
    expect(reopenedNoResp.first_response?.status).toBe("breached");
  });
});
