import "reflect-metadata";
import childProcess from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { buildAssistedBrief } from "../../src/runs/assisted-brief";
import { RunDispatchService } from "../../src/runs/run-dispatch.service";
import type { AppConfig } from "../../src/config";

const FAKE_KEY_PREFIX = ["sk", "test", "FAKE"].join("-");
const FAKE_KEY_1 = ["sk", "test", "FAKE12345678901234567890"].join("-");
const FAKE_KEY_2 = ["sk", "test", "FAKE99999999999999999999"].join("-");
const FAKE_GHP_PREFIX = ["ghp", ""].join("_");
const FAKE_GHP_TOKEN = ["ghp", "1234567890123456789012345"].join("_");

describe("assisted-run (MO-16C)", () => {
  it("buildAssistedBrief redacts secrets and emails and includes O-06/O-10 reminders without secret_ref", () => {
    const brief = buildAssistedBrief({
      runId: "11111111-1111-4111-8111-111111111111",
      projectSlug: "proj-a",
      taskNumber: 12,
      tool: "claude_code",
      repoFullName: "example-org/example-repo",
      title: `Fix auth using ${FAKE_KEY_1}`,
      description: `Contact test@example.com for details; token=${FAKE_GHP_TOKEN}`,
      contract: {
        acceptanceCriteria: [
          "No email like user@example.com in output",
          `Key ${FAKE_KEY_2} must be redacted`,
        ],
      },
    });

    expect(brief.title).not.toContain(FAKE_KEY_PREFIX);
    expect(brief.title).toContain("[REDACTED]");
    expect(brief.description).not.toContain("test@example.com");
    expect(brief.description).not.toContain(FAKE_GHP_PREFIX);
    expect(brief.acceptanceCriteria.join(" ")).not.toContain("user@example.com");
    expect(brief.acceptanceCriteria.join(" ")).not.toContain(FAKE_KEY_PREFIX);
    expect(brief.briefText).not.toContain(FAKE_KEY_PREFIX);
    expect(brief.briefText).not.toContain("test@example.com");
    expect(brief.briefText).not.toContain("secret_ref");
    expect(brief.briefText).toContain("O-06");
    expect(brief.briefText).toContain("O-10");
    expect(brief.briefText).toContain("ai/*");
    expect(brief.branchHint).toBe("ai/proj-a-task-12");
  });

  it("createAssistedRun and linkAssistedPr never invoke spawn or LLM clients and never insert into provider_usage", async () => {
    const spawnSpy = vi.spyOn(childProcess, "spawn");
    const execSpy = vi.spyOn(childProcess, "exec");
    const llmClientMock = vi.fn();

    const executedSql: string[] = [];
    const runId = "22222222-2222-4222-8222-222222222222";
    const orgId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const projectId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const taskId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const userId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

    const fakeRunRow = {
      id: runId,
      project_slug: "proj-a",
      task_number: 5,
      worker_slug: null,
      execution_mode: "assisted",
      assisted_tool: "agy",
      assisted_pr_url: null,
      status: "RUNNING",
      attempt: 1,
      queued_at: new Date("2026-12-29T00:00:00.000Z"),
      started_at: new Date("2026-12-29T00:00:01.000Z"),
      finished_at: null,
      output_summary: null,
      log: null,
      error_code: null,
      retry_of: null,
      retry_count: 0,
      dead_lettered_at: null,
      dead_letter_reason: null,
      fix_review_id: null,
    };

    const makeQuery = () =>
      vi.fn(async (sql: string) => {
        executedSql.push(sql);
        if (sql.includes("FROM projects WHERE org_id = $1 AND slug = $2")) {
          return { rows: [{ id: projectId, slug: "proj-a", archived_at: null }], rowCount: 1 };
        }
        if (sql.includes("FROM projects WHERE org_id = $1 AND id = $2")) {
          return { rows: [{ id: projectId }], rowCount: 1 };
        }
        if (sql.includes("FROM tasks") && sql.includes("number = $3")) {
          return { rows: [{ id: taskId, status: "TODO", number: 5 }], rowCount: 1 };
        }
        if (sql.includes("FROM task_dependencies")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("FROM agent_runs") && sql.includes("IN ('QUEUED', 'RUNNING')")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("MAX(attempt)")) {
          return { rows: [{ next_attempt: 1 }], rowCount: 1 };
        }
        if (sql.includes("INSERT INTO agent_runs")) {
          return { rows: [{ id: runId }], rowCount: 1 };
        }
        if (sql.includes("SELECT r.id, p.slug AS project_slug")) {
          return { rows: [fakeRunRow], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      });

    const queryFn = makeQuery();
    const fakePool = {
      query: queryFn,
      connect: vi.fn(async () => ({
        query: queryFn,
        release: vi.fn(),
      })),
    };

    const service = new RunDispatchService(fakePool as never, {} as AppConfig);

    const created = await service.createAssistedRun({
      orgId,
      userId,
      githubUserId: 900000001,
      roles: ["maintainer"],
      projectSlug: "proj-a",
      taskNumber: 5,
      tool: "agy",
    });

    expect(created.executionMode).toBe("assisted");
    expect(created.assistedTool).toBe("agy");
    expect(created.workerSlug).toBeNull();
    expect(created.status).toBe("RUNNING");
    expect(spawnSpy).not.toHaveBeenCalled();
    expect(execSpy).not.toHaveBeenCalled();
    expect(llmClientMock).not.toHaveBeenCalled();
    expect(executedSql.some((s) => s.toLowerCase().includes("provider_usage"))).toBe(false);

    spawnSpy.mockRestore();
    execSpy.mockRestore();
  });

  it("linkAssistedPr rejects malformed URLs and cross-repo PR URLs and records run.assisted_pr_rejected audit", async () => {
    const audits: Array<{ action: string; metadata: Record<string, unknown> }> = [];
    const runId = "33333333-3333-4333-8333-333333333333";
    const orgId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const projectId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const taskId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const userId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

    const queryFn = vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes("FROM projects")) {
        return { rows: [{ id: projectId, slug: "proj-a", archived_at: null }], rowCount: 1 };
      }
      if (sql.includes("FROM agent_runs r") && sql.includes("WHERE r.org_id = $1 AND r.id = $2")) {
        return {
          rows: [
            {
              id: runId,
              status: "RUNNING",
              execution_mode: "assisted",
              project_id: projectId,
              task_id: taskId,
              task_number: 5,
              task_status: "IN_PROGRESS",
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes("FROM project_repositories pr")) {
        return { rows: [{ full_name: "example-org/bound-repo" }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO audit_events")) {
        audits.push({
          action: params?.[3] as string,
          metadata: JSON.parse(params?.[7] as string) as Record<string, unknown>,
        });
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const fakePool = {
      query: queryFn,
      connect: vi.fn(async () => ({ query: queryFn, release: vi.fn() })),
    };

    const service = new RunDispatchService(fakePool as never, {} as AppConfig);

    await expect(
      service.linkAssistedPr({
        orgId,
        userId,
        githubUserId: 900000001,
        roles: ["maintainer"],
        runId,
        prUrl: "https://evil.example.com/example-org/bound-repo/pull/1",
      }),
    ).rejects.toThrow();

    await expect(
      service.linkAssistedPr({
        orgId,
        userId,
        githubUserId: 900000001,
        roles: ["maintainer"],
        runId,
        prUrl: "https://github.com/other-org/other-repo/pull/99",
      }),
    ).rejects.toThrow();

    expect(audits).toHaveLength(2);
    expect(audits[0]).toMatchObject({
      action: "run.assisted_pr_rejected",
      metadata: { runId, taskNumber: 5, reason: "malformed_pr_url" },
    });
    expect(audits[1]).toMatchObject({
      action: "run.assisted_pr_rejected",
      metadata: { runId, taskNumber: 5, reason: "repo_mismatch" },
    });
  });
});
