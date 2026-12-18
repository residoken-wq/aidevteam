import { describe, expect, it } from "vitest";
import type { Dashboard } from "@aidevteam/contracts";
import type { Me } from "./server-api";
import { computeOnboardingSteps, isOnboardingComplete } from "./onboarding";

function makeMe(permissions: string[]): Me {
  return {
    githubUserId: 900000001,
    githubLogin: "test-user",
    orgs: [{ slug: "demo-org", roles: ["maintainer"] }],
    activeOrg: { slug: "demo-org", roles: ["maintainer"], permissions },
    platformPermissions: [],
  };
}

function makeDashboard(overrides?: Partial<Dashboard>): Dashboard {
  return {
    projects: { active: 0 },
    agents: { enabled: 0, disabled: 0 },
    workers: { enabled: 0, disabled: 0 },
    tasks: {
      BACKLOG: 0,
      TODO: 0,
      IN_PROGRESS: 0,
      IN_REVIEW: 0,
      DONE: 0,
      CANCELLED: 0,
    },
    runs7d: {
      QUEUED: 0,
      RUNNING: 0,
      SUCCEEDED: 0,
      FAILED: 0,
      CANCELLED: 0,
      INTERRUPTED: 0,
    },
    recentRuns: [],
    ...overrides,
  };
}

describe("onboarding (UXR-7)", () => {
  it("marks all 5 steps pending for a fresh org when user has write permissions", () => {
    const me = makeMe([
      "dashboard:read",
      "project:read",
      "project:write",
      "agent:write",
      "worker:write",
      "task:read",
      "task:write",
    ]);
    const steps = computeOnboardingSteps({
      me,
      dashboard: makeDashboard(),
      firstProjectSlug: null,
      githubReposCount: null,
      hasAssignedTask: false,
    });

    expect(steps).toHaveLength(5);
    expect(steps.map((s) => s.status)).toEqual(["pending", "pending", "pending", "pending", "pending"]);
    expect(steps[0]?.href).toBe("/projects");
    expect(steps[1]?.href).toBe("/agents");
    expect(steps[2]?.href).toBe("/workers");
    expect(isOnboardingComplete(steps)).toBe(false);
  });

  it("marks github step as unknown ('Không xác định') when project exists but github data cannot be read", () => {
    const me = makeMe([
      "dashboard:read",
      "project:read",
      "project:write",
      "agent:write",
      "worker:write",
      "task:read",
      "task:write",
    ]);
    const steps = computeOnboardingSteps({
      me,
      dashboard: makeDashboard({ projects: { active: 1 } }),
      firstProjectSlug: "alpha",
      githubReposCount: null,
      hasAssignedTask: false,
    });

    expect(steps[0]?.status).toBe("done");
    expect(steps[3]?.status).toBe("unknown");
    expect(steps[3]?.statusLabel).toBe("Không xác định");
    expect(steps[3]?.href).toBe("/projects/alpha/github");
    expect(steps[4]?.href).toBe("/projects/alpha/tasks");
  });

  it("marks missing-permission steps as 'Cần quyền' instead of failing", () => {
    const me = makeMe(["dashboard:read", "project:read"]);
    const steps = computeOnboardingSteps({
      me,
      dashboard: makeDashboard(),
      firstProjectSlug: null,
      githubReposCount: null,
      hasAssignedTask: null,
    });

    expect(steps[0]?.status).toBe("no_permission");
    expect(steps[0]?.statusLabel).toBe("Cần quyền");
    expect(steps[1]?.status).toBe("no_permission");
    expect(steps[2]?.status).toBe("no_permission");
    expect(steps[4]?.status).toBe("no_permission");
  });

  it("reports complete when all 5 steps are done", () => {
    const me = makeMe([
      "dashboard:read",
      "project:read",
      "project:write",
      "agent:write",
      "worker:write",
      "task:read",
      "task:write",
    ]);
    const steps = computeOnboardingSteps({
      me,
      dashboard: makeDashboard({
        projects: { active: 1 },
        agents: { enabled: 1, disabled: 0 },
        workers: { enabled: 1, disabled: 0 },
      }),
      firstProjectSlug: "alpha",
      githubReposCount: 1,
      hasAssignedTask: true,
    });

    expect(steps.every((s) => s.status === "done")).toBe(true);
    expect(isOnboardingComplete(steps)).toBe(true);
  });
});
