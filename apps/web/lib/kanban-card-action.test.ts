import { TASK_STATUSES, type TaskStatus } from "@aidevteam/contracts";
import { describe, expect, it } from "vitest";
import { getKanbanCardPrimaryAction } from "./kanban-card-action";

describe("getKanbanCardPrimaryAction", () => {
  it("returns 'Giao agent' primary link for TODO and IN_PROGRESS", () => {
    for (const status of ["TODO", "IN_PROGRESS"] as const) {
      const action = getKanbanCardPrimaryAction("proj-alpha", 12, status);
      expect(action).toEqual({
        label: "Giao agent",
        href: "/projects/proj-alpha/tasks/12",
        variant: "primary",
      });
    }
  });

  it("returns 'Mở' secondary link for BACKLOG, IN_REVIEW, DONE, CANCELLED", () => {
    for (const status of ["BACKLOG", "IN_REVIEW", "DONE", "CANCELLED"] as const) {
      const action = getKanbanCardPrimaryAction("proj-alpha", 7, status);
      expect(action).toEqual({
        label: "Mở",
        href: "/projects/proj-alpha/tasks/7",
        variant: "secondary",
      });
    }
  });

  it("handles every TaskStatus defined in contracts", () => {
    for (const status of TASK_STATUSES) {
      const action = getKanbanCardPrimaryAction("proj-1", 1, status as TaskStatus);
      expect(action.href).toBe("/projects/proj-1/tasks/1");
      expect(["Giao agent", "Mở"]).toContain(action.label);
    }
  });

  it("URL-encodes projectSlug in href", () => {
    const action = getKanbanCardPrimaryAction("my project/slug", 5, "TODO");
    expect(action.href).toBe("/projects/my%20project%2Fslug/tasks/5");
  });
});
