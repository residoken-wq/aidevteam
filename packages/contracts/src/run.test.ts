import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AssistedBriefResponseSchema,
  CreateAssistedRunSchema,
  DispatchRunSchema,
  GITHUB_PR_URL_RE,
  isAllowedRunTransition,
  LinkAssistedPrSchema,
  MockOutputSchema,
  RUN_STATUSES,
  RUN_TRANSITIONS,
  RunSchema,
  RunsQuerySchema,
  RunsResponseSchema,
  StatusListQuerySchema,
} from "./run";

describe("STATE_MACHINES.md §2 mirrors RUN_TRANSITIONS", () => {
  const md = readFileSync(path.join(__dirname, "../../../docs/architecture/STATE_MACHINES.md"), "utf8");
  const section = md.split("## 2. Agent run")[1]!.split("## 3.")[0]!;

  it("§2 mentions all statuses and terminal behavior", () => {
    for (const status of RUN_STATUSES) {
      expect(section).toContain(status);
    }
  });

  it("the approved transitions and the code allow exactly the expected transitions", () => {
    expect(RUN_TRANSITIONS.QUEUED).toEqual(["RUNNING", "CANCELLED"]);
    expect(RUN_TRANSITIONS.RUNNING).toEqual(["SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"]);
    expect(RUN_TRANSITIONS.SUCCEEDED).toEqual([]);
    expect(RUN_TRANSITIONS.FAILED).toEqual([]);
    expect(RUN_TRANSITIONS.CANCELLED).toEqual([]);
    expect(RUN_TRANSITIONS.INTERRUPTED).toEqual([]);
  });

  it("SUCCEEDED, FAILED, CANCELLED, INTERRUPTED are terminal; nothing can transition out of them", () => {
    for (const term of ["SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"] as const) {
      expect(RUN_TRANSITIONS[term]).toEqual([]);
      for (const to of RUN_STATUSES) {
        expect(isAllowedRunTransition(term, to)).toBe(false);
      }
    }
  });

  it("QUEUED cannot skip straight to SUCCEEDED or FAILED", () => {
    expect(isAllowedRunTransition("QUEUED", "SUCCEEDED")).toBe(false);
    expect(isAllowedRunTransition("QUEUED", "FAILED")).toBe(false);
    expect(isAllowedRunTransition("QUEUED", "INTERRUPTED")).toBe(false);
  });
});

describe("run contracts", () => {
  it("MockOutputSchema accepts valid SUCCESS and FAILED outputs and rejects extras", () => {
    expect(MockOutputSchema.parse({ status: "SUCCESS", summary: "All done" })).toEqual({
      status: "SUCCESS",
      summary: "All done",
    });
    expect(MockOutputSchema.parse({ status: "FAILED", summary: "Something went wrong" })).toEqual({
      status: "FAILED",
      summary: "Something went wrong",
    });

    // Rejects invalid status
    expect(MockOutputSchema.safeParse({ status: "PENDING", summary: "ok" }).success).toBe(false);
    // Rejects extra fields
    expect(MockOutputSchema.safeParse({ status: "SUCCESS", summary: "ok", extra: 1 }).success).toBe(false);
    // Rejects summary > 2000 chars
    expect(MockOutputSchema.safeParse({ status: "SUCCESS", summary: "x".repeat(2001) }).success).toBe(false);
  });

  it("DispatchRunSchema validates workerSlug and rejects extra fields", () => {
    expect(DispatchRunSchema.parse({ workerSlug: "mock-worker-1" })).toEqual({ workerSlug: "mock-worker-1" });
    expect(DispatchRunSchema.safeParse({ workerSlug: "INVALID SLUG" }).success).toBe(false);
    expect(DispatchRunSchema.safeParse({ workerSlug: "valid-slug", extra: true }).success).toBe(false);
  });

  it("RunSchema validates run DTO and refuses orgId", () => {
    const validDto = {
      id: "a0000000-0000-4000-a000-000000000001",
      projectSlug: "proj-1",
      taskNumber: 42,
      workerSlug: "mock-1",
      status: "QUEUED",
      attempt: 1,
      queuedAt: "2026-11-27T08:00:00.000Z",
      startedAt: null,
      finishedAt: null,
      outputSummary: null,
      log: null,
      errorCode: null,
      retryOf: null,
      retryCount: 0,
      deadLetteredAt: null,
      deadLetterReason: null,
    };
    expect(RunSchema.parse(validDto)).toEqual(validDto);

    // Refuses orgId
    expect(RunSchema.safeParse({ ...validDto, orgId: "a0000000-0000-4000-a000-000000000000" }).success).toBe(false);

    // Valid with retry and dead letter info
    const retriedDto = {
      ...validDto,
      retryOf: "a0000000-0000-4000-a000-000000000002",
      retryCount: 3,
      deadLetteredAt: "2026-11-27T08:15:00.000Z",
      deadLetterReason: "max_retries" as const,
    };
    expect(RunSchema.parse(retriedDto)).toEqual(retriedDto);

    // Invalid retryCount (> 3)
    expect(RunSchema.safeParse({ ...validDto, retryCount: 4 }).success).toBe(false);

    // Invalid deadLetterReason
    expect(RunSchema.safeParse({ ...validDto, deadLetterReason: "invalid" }).success).toBe(false);

    // P2-05B: agentConfigVersion
    expect(RunSchema.parse({ ...validDto, agentConfigVersion: null }).agentConfigVersion).toBeNull();
    expect(
      RunSchema.parse({ ...validDto, agentConfigVersion: { version: 3, model: "claude-opus-5-5" } }).agentConfigVersion,
    ).toEqual({ version: 3, model: "claude-opus-5-5" });
    expect(
      RunSchema.safeParse({ ...validDto, agentConfigVersion: { version: 0, model: null } }).success,
    ).toBe(false);
    expect(
      RunSchema.safeParse({ ...validDto, agentConfigVersion: { version: 1, model: null, secretRef: "env:X" } }).success,
    ).toBe(false);
  });

  it("StatusListQuerySchema parses single, comma-separated, and array statuses", () => {
    expect(StatusListQuerySchema.parse("QUEUED")).toEqual(["QUEUED"]);
    expect(StatusListQuerySchema.parse("QUEUED,RUNNING")).toEqual(["QUEUED", "RUNNING"]);
    expect(StatusListQuerySchema.parse(["QUEUED", "RUNNING"])).toEqual(["QUEUED", "RUNNING"]);
    expect(StatusListQuerySchema.parse(["QUEUED,RUNNING", "FAILED"])).toEqual(["QUEUED", "RUNNING", "FAILED"]);
    expect(StatusListQuerySchema.parse(undefined)).toBeUndefined();
    expect(StatusListQuerySchema.parse("")).toBeUndefined();

    // Rejects invalid status
    expect(StatusListQuerySchema.safeParse("INVALID").success).toBe(false);
    expect(StatusListQuerySchema.safeParse("QUEUED,INVALID").success).toBe(false);
    expect(StatusListQuerySchema.safeParse(["INVALID"]).success).toBe(false);
  });

  it("RunsQuerySchema applies defaults, validates limits, and rejects unknown fields", () => {
    expect(RunsQuerySchema.parse({})).toEqual({
      limit: 50,
      offset: 0,
    });

    expect(
      RunsQuerySchema.parse({
        limit: "100",
        offset: "10",
        status: "QUEUED,RUNNING",
        project: "alpha-proj",
        worker: "mock-worker",
      }),
    ).toEqual({
      limit: 100,
      offset: 10,
      status: ["QUEUED", "RUNNING"],
      project: "alpha-proj",
      worker: "mock-worker",
    });

    // Limit > 100 is rejected (P3-09 decision 1: limit <= 100)
    expect(RunsQuerySchema.safeParse({ limit: "101" }).success).toBe(false);
    expect(RunsQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(RunsQuerySchema.safeParse({ offset: "-1" }).success).toBe(false);
    // Invalid slug
    expect(RunsQuerySchema.safeParse({ project: "INVALID SLUG" }).success).toBe(false);
    expect(RunsQuerySchema.safeParse({ worker: "INVALID WORKER" }).success).toBe(false);
    // Extra fields rejected (.strict())
    expect(RunsQuerySchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it("RunsResponseSchema validates total and items", () => {
    const valid = {
      items: [],
      total: 0,
      limit: 50,
      offset: 0,
    };
    expect(RunsResponseSchema.parse(valid)).toEqual(valid);
    expect(RunsResponseSchema.safeParse({ ...valid, total: -1 }).success).toBe(false);
    expect(RunsResponseSchema.safeParse({ ...valid, extra: true }).success).toBe(false);
  });

  it("FIX-02: rejects null bytes in MockOutputSchema.summary while accepting Vietnamese summary", () => {
    expect(MockOutputSchema.safeParse({ status: "SUCCESS", summary: "Hoàn tất\u0000lỗi" }).success).toBe(false);
    expect(MockOutputSchema.parse({ status: "SUCCESS", summary: "Hoàn tất chạy kiểm thử tiếng Việt ✅" })).toEqual({
      status: "SUCCESS",
      summary: "Hoàn tất chạy kiểm thử tiếng Việt ✅",
    });
  });

  it("MO-16C: validates assisted run schemas and GitHub PR URL pattern", () => {
    expect(CreateAssistedRunSchema.parse({ tool: "claude_code" })).toEqual({ tool: "claude_code" });
    expect(CreateAssistedRunSchema.parse({ tool: "codex" })).toEqual({ tool: "codex" });
    expect(CreateAssistedRunSchema.parse({ tool: "agy" })).toEqual({ tool: "agy" });
    expect(CreateAssistedRunSchema.safeParse({ tool: "other" }).success).toBe(false);

    expect(LinkAssistedPrSchema.parse({ prUrl: " https://github.com/org/repo/pull/12 " })).toEqual({
      prUrl: "https://github.com/org/repo/pull/12",
    });
    expect(LinkAssistedPrSchema.safeParse({ prUrl: "" }).success).toBe(false);

    expect(GITHUB_PR_URL_RE.test("https://github.com/example-org/example-repo/pull/123")).toBe(true);
    expect(GITHUB_PR_URL_RE.test("http://github.com/example-org/example-repo/pull/123")).toBe(false);
    expect(GITHUB_PR_URL_RE.test("https://evil.com/example-org/example-repo/pull/123")).toBe(false);
    expect(GITHUB_PR_URL_RE.test("https://github.com/example-org/example-repo/issues/123")).toBe(false);

    const assistedRun = {
      id: "a0000000-0000-4000-a000-000000000002",
      projectSlug: "proj-1",
      taskNumber: 7,
      workerSlug: null,
      executionMode: "assisted" as const,
      assistedTool: "agy" as const,
      assistedPrUrl: null,
      status: "RUNNING" as const,
      attempt: 1,
      queuedAt: "2026-12-29T00:00:00.000Z",
      startedAt: "2026-12-29T00:00:00.000Z",
      finishedAt: null,
      outputSummary: null,
      log: null,
      errorCode: null,
      retryOf: null,
      retryCount: 0,
      deadLetteredAt: null,
      deadLetterReason: null,
    };
    expect(RunSchema.parse(assistedRun)).toEqual(assistedRun);

    const brief = {
      runId: assistedRun.id,
      projectSlug: "proj-1",
      taskNumber: 7,
      tool: "agy" as const,
      repoFullName: "example-org/example-repo",
      branchHint: "ai/proj-1-task-7",
      title: "Fix bug",
      description: null,
      acceptanceCriteria: ["Tests pass"],
      reminders: ["O-06"],
      briefText: "brief",
    };
    expect(AssistedBriefResponseSchema.parse(brief)).toEqual(brief);
  });
});
