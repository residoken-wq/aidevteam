import { describe, expect, it } from "vitest";
import {
  AgentMonitorResponseSchema,
  deriveLiveStatus,
  type ActiveRunHeartbeatInput,
  type DeriveLiveStatusInput,
  type DeriveLiveStatusResult,
} from "./agent-monitor";

const NOW = new Date("2026-12-06T10:00:00.000Z");
const STALE_MS = 30_000;
const FRESH_HEARTBEAT = new Date(NOW.getTime() - 5_000);
const BOUNDARY_HEARTBEAT = new Date(NOW.getTime() - STALE_MS);
const JUST_FRESH_HEARTBEAT = new Date(NOW.getTime() - STALE_MS + 1);
const FUTURE_LEASE = new Date(NOW.getTime() + 10_000);
const BOUNDARY_LEASE = new Date(NOW.getTime());
const JUST_VALID_LEASE = new Date(NOW.getTime() + 1);

function confirmedRun(): ActiveRunHeartbeatInput {
  return {
    status: "RUNNING",
    lease_expires_at: FUTURE_LEASE,
    instance: {
      last_heartbeat_at: FRESH_HEARTBEAT,
      stopped_at: null,
    },
  };
}

function queuedRun(): ActiveRunHeartbeatInput {
  return {
    status: "QUEUED",
    lease_expires_at: null,
    instance: null,
  };
}

function baseInput(overrides: Partial<DeriveLiveStatusInput> = {}): DeriveLiveStatusInput {
  return {
    runs: [],
    enabled: true,
    archived: false,
    liveInstanceCount: 1,
    now: NOW,
    staleMs: STALE_MS,
    ...overrides,
  };
}

describe("deriveLiveStatus (P7-01)", () => {
  const cases: Array<{ name: string; input: DeriveLiveStatusInput; expected: DeriveLiveStatusResult }> = [
    {
      name: "idle when enabled, not archived, no active runs, liveInstanceCount > 0",
      input: baseInput({ liveInstanceCount: 2 }),
      expected: { status: "idle", disabled: false, running_confirmed: 0, running_unconfirmed: 0, queued: 0 },
    },
    {
      name: "offline when enabled, no active runs, liveInstanceCount = 0",
      input: baseInput({ liveInstanceCount: 0 }),
      expected: { status: "offline", disabled: false, running_confirmed: 0, running_unconfirmed: 0, queued: 0 },
    },
    {
      name: "disabled when enabled=false and no active runs (even with liveInstanceCount > 0)",
      input: baseInput({ enabled: false, liveInstanceCount: 2 }),
      expected: { status: "disabled", disabled: true, running_confirmed: 0, running_unconfirmed: 0, queued: 0 },
    },
    {
      name: "disabled when archived=true and no active runs",
      input: baseInput({ archived: true, liveInstanceCount: 0 }),
      expected: { status: "disabled", disabled: true, running_confirmed: 0, running_unconfirmed: 0, queued: 0 },
    },
    {
      name: "queued when QUEUED run exists and liveInstanceCount > 0",
      input: baseInput({ runs: [queuedRun()], liveInstanceCount: 1 }),
      expected: { status: "queued", disabled: false, running_confirmed: 0, running_unconfirmed: 0, queued: 1 },
    },
    {
      name: "offline when QUEUED run exists and liveInstanceCount = 0",
      input: baseInput({ runs: [queuedRun()], liveInstanceCount: 0 }),
      expected: { status: "offline", disabled: false, running_confirmed: 0, running_unconfirmed: 0, queued: 1 },
    },
    {
      name: "running when RUNNING run has valid lease and fresh unstopped instance heartbeat",
      input: baseInput({ runs: [confirmedRun()], liveInstanceCount: 1 }),
      expected: { status: "running", disabled: false, running_confirmed: 1, running_unconfirmed: 0, queued: 0 },
    },
    {
      name: "unknown when RUNNING run has null instance",
      input: baseInput({
        runs: [{ status: "RUNNING", lease_expires_at: FUTURE_LEASE, instance: null }],
      }),
      expected: { status: "unknown", disabled: false, running_confirmed: 0, running_unconfirmed: 1, queued: 0 },
    },
    {
      name: "unknown when RUNNING run has null lease_expires_at",
      input: baseInput({
        runs: [
          {
            status: "RUNNING",
            lease_expires_at: null,
            instance: { last_heartbeat_at: FRESH_HEARTBEAT, stopped_at: null },
          },
        ],
      }),
      expected: { status: "unknown", disabled: false, running_confirmed: 0, running_unconfirmed: 1, queued: 0 },
    },
    {
      name: "unknown when RUNNING run instance has stopped_at set",
      input: baseInput({
        runs: [
          {
            status: "RUNNING",
            lease_expires_at: FUTURE_LEASE,
            instance: { last_heartbeat_at: FRESH_HEARTBEAT, stopped_at: new Date(NOW.getTime() - 1000) },
          },
        ],
      }),
      expected: { status: "unknown", disabled: false, running_confirmed: 0, running_unconfirmed: 1, queued: 0 },
    },
    {
      name: "unknown at boundary: heartbeat exactly equal to now - staleMs is stale",
      input: baseInput({
        runs: [
          {
            status: "RUNNING",
            lease_expires_at: FUTURE_LEASE,
            instance: { last_heartbeat_at: BOUNDARY_HEARTBEAT, stopped_at: null },
          },
        ],
      }),
      expected: { status: "unknown", disabled: false, running_confirmed: 0, running_unconfirmed: 1, queued: 0 },
    },
    {
      name: "running when heartbeat is 1ms newer than now - staleMs",
      input: baseInput({
        runs: [
          {
            status: "RUNNING",
            lease_expires_at: FUTURE_LEASE,
            instance: { last_heartbeat_at: JUST_FRESH_HEARTBEAT, stopped_at: null },
          },
        ],
      }),
      expected: { status: "running", disabled: false, running_confirmed: 1, running_unconfirmed: 0, queued: 0 },
    },
    {
      name: "unknown at boundary: lease_expires_at exactly equal to now is expired",
      input: baseInput({
        runs: [
          {
            status: "RUNNING",
            lease_expires_at: BOUNDARY_LEASE,
            instance: { last_heartbeat_at: FRESH_HEARTBEAT, stopped_at: null },
          },
        ],
      }),
      expected: { status: "unknown", disabled: false, running_confirmed: 0, running_unconfirmed: 1, queued: 0 },
    },
    {
      name: "running when lease_expires_at is 1ms after now",
      input: baseInput({
        runs: [
          {
            status: "RUNNING",
            lease_expires_at: JUST_VALID_LEASE,
            instance: { last_heartbeat_at: FRESH_HEARTBEAT, stopped_at: null },
          },
        ],
      }),
      expected: { status: "running", disabled: false, running_confirmed: 1, running_unconfirmed: 0, queued: 0 },
    },
    {
      name: "disabled with confirmed RUNNING run still returns running and disabled=true",
      input: baseInput({ enabled: false, runs: [confirmedRun()] }),
      expected: { status: "running", disabled: true, running_confirmed: 1, running_unconfirmed: 0, queued: 0 },
    },
    {
      name: "archived with QUEUED run and 0 instances returns offline and disabled=true",
      input: baseInput({ archived: true, runs: [queuedRun()], liveInstanceCount: 0 }),
      expected: { status: "offline", disabled: true, running_confirmed: 0, running_unconfirmed: 0, queued: 1 },
    },
    {
      name: "1 confirmed RUNNING + 1 unconfirmed RUNNING returns running with accurate counts",
      input: baseInput({
        runs: [
          confirmedRun(),
          {
            status: "RUNNING",
            lease_expires_at: BOUNDARY_LEASE,
            instance: { last_heartbeat_at: FRESH_HEARTBEAT, stopped_at: null },
          },
          queuedRun(),
        ],
      }),
      expected: { status: "running", disabled: false, running_confirmed: 1, running_unconfirmed: 1, queued: 1 },
    },
    {
      name: "unconfirmed RUNNING takes precedence over QUEUED",
      input: baseInput({
        runs: [
          { status: "RUNNING", lease_expires_at: null, instance: null },
          queuedRun(),
        ],
        liveInstanceCount: 1,
      }),
      expected: { status: "unknown", disabled: false, running_confirmed: 0, running_unconfirmed: 1, queued: 1 },
    },
  ];

  it.each(cases)("$name", ({ input, expected }) => {
    expect(deriveLiveStatus(input)).toEqual(expected);
  });

  it("AgentMonitorResponseSchema rejects extra sensitive fields (strict mode)", () => {
    expect(() =>
      AgentMonitorResponseSchema.parse({
        generated_at: NOW.toISOString(),
        stale_ms: STALE_MS,
        live_instance_count: 1,
        workers: [
          {
            slug: "mock-w",
            name: "Mock W",
            status: "idle",
            disabled: false,
            running_confirmed: 0,
            running_unconfirmed: 0,
            queued: 0,
            oldest_queued_at: null,
            last_run_finished_at: null,
            workspace_path: "/srv/workers/mock-w",
          },
        ],
        agents: [],
      }),
    ).toThrow();
  });
});
