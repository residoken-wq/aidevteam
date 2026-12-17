import type { ProjectGithubResponse, Task, Worker } from "@aidevteam/contracts";
import { describe, expect, it } from "vitest";
import { computeProjectSetup, countTasksByStatus, filterProjectWorkers } from "./project-setup";

function makeWorker(overrides: Partial<Worker> = {}): Worker {
  return {
    slug: "worker-1",
    name: "Worker 1",
    type: "mock",
    workspacePath: "/srv/workers/worker-1",
    projectSlug: "demo-proj",
    enabled: true,
    description: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    archivedAt: null,
    ...overrides,
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    number: 1,
    projectSlug: "demo-proj",
    title: "First task",
    description: null,
    status: "TODO",
    priority: "medium",
    agentSlug: null,
    cancelReason: null,
    epicSlug: null,
    sprintNumber: null,
    requiredCapabilities: [],
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

function makeGithub(repos: ProjectGithubResponse["repos"] = []): ProjectGithubResponse {
  return { repos, pulls: [] };
}

const activeRepo: ProjectGithubResponse["repos"][number] = {
  id: 9000000901,
  fullName: "example-org/example-repo",
  private: true,
  archived: false,
  removed: false,
};

describe("computeProjectSetup", () => {
  it("marks all 4 steps done and links step 4 to the lowest-numbered TODO task", () => {
    const result = computeProjectSetup({
      projectSlug: "demo-proj",
      githubData: makeGithub([activeRepo]),
      workers: [makeWorker({ projectSlug: "demo-proj" })],
      tasks: [
        makeTask({ number: 5, status: "TODO", title: "Task 5" }),
        makeTask({ number: 2, status: "TODO", title: "Task 2" }),
        makeTask({ number: 1, status: "BACKLOG", title: "Task 1" }),
      ],
    });

    expect(result.completedCount).toBe(4);
    expect(result.totalCount).toBe(4);
    expect(result.nextStepId).toBeNull();
    expect(result.steps.map((s) => s.status)).toEqual(["done", "done", "done", "done"]);
    expect(result.steps.every((s) => !s.isNext)).toBe(true);
    expect(result.steps[3]?.actionHref).toBe("/projects/demo-proj/tasks/2");
  });

  it("highlights step 1 as next when GitHub repo is missing or removed", () => {
    const result = computeProjectSetup({
      projectSlug: "demo-proj",
      githubData: makeGithub([{ ...activeRepo, removed: true }]),
      workers: [makeWorker({ projectSlug: null })],
      tasks: [makeTask({ status: "TODO" })],
    });

    expect(result.nextStepId).toBe("github");
    expect(result.steps[0]?.status).toBe("todo");
    expect(result.steps[0]?.isNext).toBe(true);
    expect(result.steps[0]?.actionHref).toBe("/projects/demo-proj/github");
    expect(result.steps[1]?.status).toBe("done");
    expect(result.steps[2]?.status).toBe("done");
    expect(result.steps[3]?.status).toBe("done");
  });

  it("marks github step unknown when githubData is null and promotes step 2 as next when worker is missing", () => {
    const result = computeProjectSetup({
      projectSlug: "demo-proj",
      githubData: null,
      workers: [],
      tasks: [makeTask({ status: "TODO" })],
    });

    expect(result.steps[0]?.status).toBe("unknown");
    expect(result.steps[0]?.isNext).toBe(false);
    expect(result.steps[1]?.status).toBe("todo");
    expect(result.steps[1]?.isNext).toBe(true);
    expect(result.nextStepId).toBe("worker");
    expect(result.steps[1]?.actionHref).toBe("/projects/demo-proj/workers");
  });

  it("ignores disabled, archived, and other-project workers", () => {
    const workers: Worker[] = [
      makeWorker({ slug: "disabled", enabled: false, projectSlug: "demo-proj" }),
      makeWorker({ slug: "archived", archivedAt: "2026-12-02T00:00:00Z", projectSlug: "demo-proj" }),
      makeWorker({ slug: "other-proj", projectSlug: "other-proj" }),
    ];

    expect(filterProjectWorkers(workers, "demo-proj")).toEqual([]);

    const result = computeProjectSetup({
      projectSlug: "demo-proj",
      githubData: makeGithub([activeRepo]),
      workers,
      tasks: [makeTask({ status: "TODO" })],
    });

    expect(result.steps[1]?.status).toBe("todo");
    expect(result.steps[1]?.isNext).toBe(true);
    expect(result.nextStepId).toBe("worker");
  });

  it("accepts org-wide worker (projectSlug === null) for step 2", () => {
    const orgWide = makeWorker({ slug: "org-wide", projectSlug: null });
    expect(filterProjectWorkers([orgWide], "demo-proj")).toHaveLength(1);
  });

  it("highlights step 3 when tasks array is empty", () => {
    const result = computeProjectSetup({
      projectSlug: "demo-proj",
      githubData: makeGithub([activeRepo]),
      workers: [makeWorker()],
      tasks: [],
    });

    expect(result.nextStepId).toBe("task");
    expect(result.steps[2]?.status).toBe("todo");
    expect(result.steps[2]?.isNext).toBe(true);
    expect(result.steps[2]?.actionLabel).toBe("Tạo task");
    expect(result.steps[2]?.actionHref).toBe("/projects/demo-proj/tasks");
    expect(result.steps[3]?.status).toBe("todo");
    expect(result.steps[3]?.isNext).toBe(false);
  });

  it("highlights step 4 when tasks exist only in BACKLOG", () => {
    const result = computeProjectSetup({
      projectSlug: "demo-proj",
      githubData: makeGithub([activeRepo]),
      workers: [makeWorker()],
      tasks: [makeTask({ number: 1, status: "BACKLOG" })],
    });

    expect(result.nextStepId).toBe("todo_task");
    expect(result.steps[2]?.status).toBe("done");
    expect(result.steps[3]?.status).toBe("todo");
    expect(result.steps[3]?.isNext).toBe(true);
    expect(result.steps[3]?.actionHref).toBe("/projects/demo-proj/tasks");
  });

  it("marks worker and task steps unknown when API data is null", () => {
    const result = computeProjectSetup({
      projectSlug: "demo-proj",
      githubData: null,
      workers: null,
      tasks: null,
    });

    expect(result.steps.map((s) => s.status)).toEqual(["unknown", "unknown", "unknown", "unknown"]);
    expect(result.nextStepId).toBeNull();
    expect(result.completedCount).toBe(0);
  });

  it("counts tasks by all 6 statuses", () => {
    const counts = countTasksByStatus([
      makeTask({ number: 1, status: "BACKLOG" }),
      makeTask({ number: 2, status: "BACKLOG" }),
      makeTask({ number: 3, status: "TODO" }),
      makeTask({ number: 4, status: "DONE" }),
    ]);

    expect(counts).toEqual({
      BACKLOG: 2,
      TODO: 1,
      IN_PROGRESS: 0,
      IN_REVIEW: 0,
      DONE: 1,
      CANCELLED: 0,
    });
  });
});
