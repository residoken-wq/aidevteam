import { describe, expect, it, vi } from "vitest";
import { ApprovalVerifyLoop } from "../../src/release-approvals/approval-verify-loop";
import { LogApprovalNotificationPort } from "../../src/release-approvals/notification.port";

describe("ApprovalVerifyLoop", () => {
  it("does not start when disabled", async () => {
    const service = {
      reapExpiredVerifications: vi.fn(async () => 0),
      processBatch: vi.fn(async () => 0),
    };
    const loop = new ApprovalVerifyLoop(service, { enabled: false });
    expect(loop.start()).toBe(false);
    expect(loop.isRunning()).toBe(false);
    expect(service.reapExpiredVerifications).not.toHaveBeenCalled();
    expect(service.processBatch).not.toHaveBeenCalled();
    expect(await loop.stop()).toEqual({ drained: true });
  });

  it("reaps interrupted verifications on first tick and lease_expired on subsequent ticks", async () => {
    const calls: string[] = [];
    const service = {
      reapExpiredVerifications: vi.fn(async (reason: "interrupted" | "lease_expired") => {
        calls.push(`reap:${reason}`);
        return 0;
      }),
      processBatch: vi.fn(async () => {
        calls.push("processBatch");
        return 0;
      }),
    };

    const loop = new ApprovalVerifyLoop(service, {
      enabled: true,
      intervalMs: 60_000,
      initialDelayMs: 60_000,
    });
    expect(loop.start()).toBe(true);
    await loop.runTick();
    await loop.runTick();
    const stopped = await loop.stop();

    expect(stopped.drained).toBe(true);
    expect(calls).toEqual(["reap:interrupted", "processBatch", "reap:lease_expired", "processBatch"]);
  });
});

describe("LogApprovalNotificationPort", () => {
  it("logs a single redacted line without throwing", () => {
    const port = new LogApprovalNotificationPort();
    expect(() =>
      port.notify({
        kind: "release_approval",
        environment: "uat",
        digest: `sha256:${"a".repeat(64)}`,
        approverId: 900000001,
        commentUrl: "https://github.com/example-org/example-repo/pull/105#issuecomment-1001",
        outcome: "recorded",
      }),
    ).not.toThrow();
  });
});
