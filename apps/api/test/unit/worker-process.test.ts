import { describe, expect, it } from "vitest";
import type { MockRunner } from "../../src/runs/mock-runner";
import type { ClaimedRun, CompleteRunInput } from "../../src/runs/run-queue.service";
import { WorkerProcess, type RunQueuePort } from "../../src/runs/worker-process";

/** RUN-CANCEL-1: what the worker loop does with a runner that outlives its timeout. No DB, no real runner. */
describe("WorkerProcess runner timeout", () => {
  const job = (id: string): ClaimedRun => ({
    id,
    orgId: "acme",
    taskId: "",
    attempt: 1,
    taskNumber: 1,
    claimToken: `claim-${id}`,
    leaseOwner: "instance",
    leaseExpiresAt: null,
  });

  function setup(runner: MockRunner, runnerStopGraceMs: number, completeError?: Error) {
    const events: string[] = [];
    const completed: CompleteRunInput[] = [];
    let n = 0;
    const runQueue: RunQueuePort = {
      registerInstance: async () => "instance",
      stopInstance: async () => {
        events.push("instance stopped");
      },
      claim: async () => job(`run-${++n}`),
      heartbeat: async () => ({ renewed: [], lost: [] }),
      reapExpiredRuns: async () => [],
      complete: async (runId, _token, result) => {
        events.push(`complete ${runId}`);
        completed.push(result);
        if (completeError) throw completeError;
        return { applied: true, status: result.status };
      },
      releaseRun: (runId) => {
        events.push(`release ${runId}`);
      },
    };
    const worker = new WorkerProcess(
      null,
      { workerLabel: "test", concurrency: 1, heartbeatMs: 60_000, leaseMs: 120_000, runnerTimeoutMs: 30 },
      { runQueue, runner, runnerStopGraceMs },
    );
    return { worker, events, completed };
  }

  const until = async (cond: () => boolean) => {
    const deadline = Date.now() + 5_000;
    while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 2));
    expect(cond()).toBe(true);
  };

  /** Cleans up for as long as the test wants after the abort, then rejects (as a runner that lost its job might). */
  function slowToStop() {
    let finish: () => void = () => undefined;
    const finished = new Promise<void>((r) => {
      finish = r;
    });
    const signals: AbortSignal[] = [];
    const runner: MockRunner = {
      run: async ({ signal }) => {
        signals.push(signal!);
        await finished;
        throw new Error("late failure");
      },
    };
    return { runner, signals, finish };
  }

  it("aborts the runner before completing, and holds the slot until the runner has stopped", async () => {
    // A late rejection must stay handled: vitest fails the run on an unhandled one.
    for (const completeError of [undefined, new Error("network")]) {
      const { runner, signals, finish } = slowToStop();
      const { worker, events, completed } = setup(runner, 60_000, completeError);
      (worker as unknown as { instanceId: string }).instanceId = "instance";
      await worker.pollAndClaim();
      expect(signals[0]!.aborted).toBe(false);
      signals[0]!.addEventListener("abort", () => events.push("abort"));
      await until(() => completed.length === 1);
      expect(completed[0]).toMatchObject({ status: "FAILED", errorCode: "timeout" });

      expect(await worker.pollAndClaim()).toBeNull();
      expect(events).toEqual(["abort", "complete run-1"]);

      finish();
      await until(() => worker.getActiveJobCount() === 0);
      expect(events).toEqual(["abort", "complete run-1", "release run-1"]);
      expect((await worker.pollAndClaim())?.id).toBe("run-2");
      await worker.stop();
    }
  });

  it("stop() waits for a timed-out runner to finish its cleanup", async () => {
    const { runner, finish } = slowToStop();
    const { worker, events, completed } = setup(runner, 60_000);
    (worker as unknown as { instanceId: string }).instanceId = "instance";
    await worker.pollAndClaim();
    await until(() => completed.length === 1);
    const stopping = worker.stop();
    // Longer than runnerTimeoutMs, so the drain limit must leave room for the cleanup too.
    await new Promise((r) => setTimeout(r, 100));
    expect(events).not.toContain("instance stopped");
    finish();
    await stopping;
    expect(events.slice(-2)).toEqual(["release run-1", "instance stopped"]);
  });

  it("gives the slot back after the grace period when a runner ignores the abort", async () => {
    const { worker, events, completed } = setup({ run: () => new Promise(() => undefined) }, 40);
    (worker as unknown as { instanceId: string }).instanceId = "instance";
    await worker.pollAndClaim();
    await until(() => worker.getActiveJobCount() === 0);
    expect(completed).toHaveLength(1);
    expect(events).toEqual(["complete run-1", "release run-1"]);
    await worker.stop();
  });
});
