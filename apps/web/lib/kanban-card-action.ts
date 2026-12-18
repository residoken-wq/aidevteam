import type { TaskStatus } from "@aidevteam/contracts";

export interface KanbanCardPrimaryAction {
  label: "Giao agent" | "Mở";
  href: string;
  variant: "primary" | "secondary";
}

/**
 * Selects the single primary CTA link for a Kanban card based on task status.
 * TODO and IN_PROGRESS tasks highlight "Giao agent"; other states show "Mở".
 */
export function getKanbanCardPrimaryAction(
  projectSlug: string,
  taskNumber: number,
  status: TaskStatus,
): KanbanCardPrimaryAction {
  const href = `/projects/${encodeURIComponent(projectSlug)}/tasks/${taskNumber}`;
  if (status === "TODO" || status === "IN_PROGRESS") {
    return {
      label: "Giao agent",
      href,
      variant: "primary",
    };
  }
  return {
    label: "Mở",
    href,
    variant: "secondary",
  };
}
