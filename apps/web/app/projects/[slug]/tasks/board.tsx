"use client";

import {
  isAllowedTransition,
  TASK_STATUSES,
  TASK_TRANSITIONS,
  type Epic,
  type Sprint,
  type Task,
  type TaskContract,
  type TaskDependencies,
  type TaskStatus,
} from "@aidevteam/contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type DragEvent, type FormEvent } from "react";
import { sendJson } from "../../../../lib/api-errors";
import {
  buildContractFromTemplate,
  getTaskTemplate,
  TASK_TEMPLATES,
  type TaskTemplateKey,
} from "../../../../lib/task-templates";
import { splitNonEmptyLines } from "./[number]/contract/contract-form-model";
import { DispatchMockForm } from "./dispatch-form";
import {
  buildKanbanQuery,
  filterKanbanTasks,
  hasActiveKanbanFilters,
} from "../../../../lib/kanban-filter";
import { getKanbanCardPrimaryAction } from "../../../../lib/kanban-card-action";
import {
  loadScrollPosition,
  saveScrollPosition,
  type ScrollPosition,
} from "../../../../lib/scroll-storage";
import { TaskDrawer } from "./task-drawer";
import { FilterToolbar } from "../../../components/filter-toolbar";
import { EmptyState } from "../../../components/ui";

const LABELS: Record<TaskStatus, string> = {
  BACKLOG: "Backlog",
  TODO: "Cần làm",
  IN_PROGRESS: "Đang làm",
  IN_REVIEW: "Đang review",
  DONE: "Hoàn thành",
  CANCELLED: "Đã hủy",
};
const PRIORITY: Record<Task["priority"], string> = { low: "Thấp", medium: "Trung bình", high: "Cao" };

/**
 * Kanban for one project (P3-04 / P3-04r).
 * Features:
 * - Server-enforced transitions & drag/drop
 * - Client-side filters for priority, agent, title search (q) combined with server epic/sprint
 * - Accessible task drawer (<dialog>) opened via card title button, URL synced (?task=n), Esc closes
 * - Scroll position preserved across router.refresh() and page reload (sessionStorage)
 * - Plain text rendering only (no raw HTML injection)
 */
export function Board({
  projectSlug,
  initial,
  initialDeps = {},
  canWrite,
  canDispatch = false,
  agents,
  workers = [],
  epics = [],
  sprints = [],
  currentEpic,
  currentSprint,
  currentPriority,
  currentAgent,
  currentQ,
  initialTaskNumber,
  timezone,
}: {
  projectSlug: string;
  initial: Task[];
  initialDeps?: Record<number, TaskDependencies>;
  canWrite: boolean;
  canDispatch?: boolean;
  agents: string[];
  workers?: Array<{ slug: string; name: string }>;
  epics?: Epic[];
  sprints?: Sprint[];
  currentEpic?: string;
  currentSprint?: string;
  currentPriority?: string;
  currentAgent?: string;
  currentQ?: string;
  initialTaskNumber?: number;
  timezone?: string | null;
}) {
  const router = useRouter();
  const [tasks, setTasks] = useState(initial);
  const [deps, setDeps] = useState<Record<number, TaskDependencies>>(initialDeps);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  // Client-side filter states
  const [priorityFilter, setPriorityFilter] = useState(currentPriority ?? "");
  const [agentFilter, setAgentFilter] = useState(currentAgent ?? "");
  const [qFilter, setQFilter] = useState(currentQ ?? "");

  // Drawer state
  const [selectedTaskNumber, setSelectedTaskNumber] = useState<number | null>(initialTaskNumber ?? null);
  const lastOpenedTaskNumberRef = useRef<number | null>(initialTaskNumber ?? null);
  const taskButtonRefs = useRef<Record<number, HTMLButtonElement | null>>({});

  // Scroll preservation
  const boardRef = useRef<HTMLDivElement>(null);
  const preservedScrollRef = useRef<ScrollPosition | null>(null);

  function captureCurrentScroll(): ScrollPosition {
    return {
      scrollY: typeof window !== "undefined" ? window.scrollY : 0,
      scrollX: typeof window !== "undefined" ? window.scrollX : 0,
      boardScrollLeft: boardRef.current ? boardRef.current.scrollLeft : 0,
    };
  }

  function restoreScroll(pos: ScrollPosition) {
    if (typeof window === "undefined") return;
    window.scrollTo(pos.scrollX, pos.scrollY);
    if (boardRef.current) {
      boardRef.current.scrollLeft = pos.boardScrollLeft;
    }
  }

  function recordScrollForRefresh() {
    const pos = captureCurrentScroll();
    preservedScrollRef.current = pos;
    if (typeof window !== "undefined") {
      saveScrollPosition(projectSlug, window.location.search, pos);
    }
  }

  // Restore scroll on mount from sessionStorage
  useEffect(() => {
    if (typeof window === "undefined") return;
    const saved = loadScrollPosition(projectSlug, window.location.search);
    if (saved) {
      const apply = () => restoreScroll(saved);
      requestAnimationFrame(apply);
      setTimeout(apply, 50);
      setTimeout(apply, 150);
      setTimeout(apply, 300);
    }
  }, [projectSlug]);

  // Debounced listener to persist scroll position in sessionStorage
  useEffect(() => {
    if (typeof window === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    function onScroll() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const pos = captureCurrentScroll();
        saveScrollPosition(projectSlug, window.location.search, pos);
      }, 100);
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    const boardEl = boardRef.current;
    if (boardEl) {
      boardEl.addEventListener("scroll", onScroll, { passive: true });
    }
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("scroll", onScroll);
      if (boardEl) boardEl.removeEventListener("scroll", onScroll);
    };
  }, [projectSlug]);

  // Update tasks and restore scroll on initial prop update (e.g. router.refresh())
  useEffect(() => {
    setTasks(initial);
    // Only restore a position recorded right before our own router.refresh(), once. Falling back to the saved
    // position here re-applied a stale scroll after later refreshes and fought the user scrolling (R-29);
    // sessionStorage restore on first load is handled by the mount effect above.
    const pos = preservedScrollRef.current;
    preservedScrollRef.current = null;
    if (pos) {
      const apply = () => restoreScroll(pos);
      requestAnimationFrame(apply);
      setTimeout(apply, 50);
      setTimeout(apply, 150);
    }
  }, [initial, projectSlug]);

  useEffect(() => setDeps(initialDeps), [initialDeps]);
  useEffect(() => setPriorityFilter(currentPriority ?? ""), [currentPriority]);
  useEffect(() => setAgentFilter(currentAgent ?? ""), [currentAgent]);
  useEffect(() => setQFilter(currentQ ?? ""), [currentQ]);

  // Open drawer if initialTaskNumber is specified
  useEffect(() => {
    if (initialTaskNumber) {
      setSelectedTaskNumber(initialTaskNumber);
      lastOpenedTaskNumberRef.current = initialTaskNumber;
    }
  }, [initialTaskNumber]);

  // When drawer closes, restore focus to the trigger button
  useEffect(() => {
    if (selectedTaskNumber === null && lastOpenedTaskNumberRef.current !== null) {
      const taskNum = lastOpenedTaskNumberRef.current;
      const returnFocus = () => {
        const btn =
          (document.querySelector(`[data-testid="task-${taskNum}-title-btn"]`) as HTMLButtonElement | null) ??
          taskButtonRefs.current[taskNum];
        btn?.focus();
      };
      returnFocus();
      requestAnimationFrame(() => {
        returnFocus();
        requestAnimationFrame(returnFocus);
      });
      setTimeout(returnFocus, 50);
    } else if (selectedTaskNumber !== null) {
      lastOpenedTaskNumberRef.current = selectedTaskNumber;
    }
  }, [selectedTaskNumber]);

  // Listen for browser Back/Forward (popstate) to sync drawer with ?task= parameter
  useEffect(() => {
    if (typeof window === "undefined") return;
    function onPopState() {
      const sp = new URLSearchParams(window.location.search);
      const t = sp.get("task");
      if (t) {
        const num = parseInt(t, 10);
        if (Number.isInteger(num) && num > 0) {
          setSelectedTaskNumber(num);
          lastOpenedTaskNumberRef.current = num;
          return;
        }
      }
      setSelectedTaskNumber(null);
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  function openDrawer(taskNumber: number) {
    lastOpenedTaskNumberRef.current = taskNumber;
    setSelectedTaskNumber(taskNumber);
    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      sp.set("task", String(taskNumber));
      const qs = sp.toString();
      const newUrl = `${window.location.pathname}${qs ? `?${qs}` : ""}`;
      // Next.js syncs history.replaceState with its router; a router.replace here would also refetch the page
      // from the server and, if that response lands after closeDrawer(), re-open the drawer (R-29).
      window.history.replaceState(null, "", newUrl);
    }
  }

  function closeDrawer() {
    const taskNum = selectedTaskNumber ?? lastOpenedTaskNumberRef.current;
    setSelectedTaskNumber(null);
    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      sp.delete("task");
      const qs = sp.toString();
      const newUrl = `${window.location.pathname}${qs ? `?${qs}` : ""}`;
      window.history.replaceState(null, "", newUrl); // see openDrawer: no router.replace
    }
    if (taskNum !== null) {
      const returnFocus = () => {
        const btn =
          (document.querySelector(`[data-testid="task-${taskNum}-title-btn"]`) as HTMLButtonElement | null) ??
          taskButtonRefs.current[taskNum];
        btn?.focus();
      };
      returnFocus();
      requestAnimationFrame(() => {
        returnFocus();
        requestAnimationFrame(returnFocus);
      });
      setTimeout(returnFocus, 50);
    }
  }

  function onFilterSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = new FormData(form);
    const newEpic = String(d.get("epic") ?? "").trim();
    const newSprint = String(d.get("sprint") ?? "").trim();
    const newPriority = String(d.get("priority") ?? "").trim();
    const newAgent = String(d.get("agent") ?? "").trim();
    const newQ = String(d.get("q") ?? "").trim();

    setPriorityFilter(newPriority);
    setAgentFilter(newAgent);
    setQFilter(newQ);

    const query = buildKanbanQuery({
      epic: newEpic,
      sprint: newSprint,
      priority: newPriority,
      agent: newAgent,
      q: newQ,
      ...(selectedTaskNumber ? { task: selectedTaskNumber } : {}),
    });

    router.push(`/projects/${encodeURIComponent(projectSlug)}/tasks${query ? `?${query}` : ""}`, { scroll: false });
  }

  async function reloadDeps(n: number) {
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectSlug)}/tasks/${n}/dependencies`);
      if (res.ok) {
        const data = (await res.json()) as TaskDependencies;
        setDeps((prev) => ({ ...prev, [n]: data }));
      }
    } catch {
      // ignore
    }
  }

  async function removeDep(taskNumber: number, dependsOnNumber: number) {
    recordScrollForRefresh();
    const r = await sendJson(
      "DELETE",
      `/api/projects/${encodeURIComponent(projectSlug)}/tasks/${taskNumber}/dependencies`,
      { dependsOn: dependsOnNumber },
    );
    if (!r.ok) {
      setError(r.error);
      return;
    }
    await reloadDeps(taskNumber);
    router.refresh();
  }

  async function move(task: Task, to: TaskStatus) {
    if (task.status === to) return;
    if (!isAllowedTransition(task.status, to)) {
      return setError(`Không thể chuyển từ "${LABELS[task.status]}" sang "${LABELS[to]}".`);
    }
    const body: Record<string, unknown> = { expectedFrom: task.status, to };
    if (to === "DONE") {
      if (!window.confirm(`Xác nhận task #${task.number} đã đạt acceptance criteria, có test và đã được người review?`)) return;
      body.confirmReviewed = true;
    }
    if (to === "CANCELLED") {
      const reason = window.prompt(`Lý do hủy task #${task.number}:`)?.trim();
      if (!reason) return setError("Cần nhập lý do để hủy task.");
      body.reason = reason;
    }
    recordScrollForRefresh();
    const before = tasks;
    setTasks(tasks.map((t) => (t.number === task.number ? { ...t, status: to } : t))); // optimistic
    const r = await sendJson("POST", `/api/projects/${encodeURIComponent(projectSlug)}/tasks/${task.number}/transitions`, body);
    if (!r.ok) {
      setTasks(before); // roll back on screen
      setError(r.error);
      router.refresh(); // pick up the real state (e.g. someone else moved it)
      return;
    }
    setError(null);
    router.refresh();
  }

  function onDrop(e: DragEvent<HTMLElement>, to: TaskStatus) {
    e.preventDefault();
    const n = Number(e.dataTransfer.getData("text/plain"));
    const task = tasks.find((t) => t.number === n);
    if (task) void move(task, to);
  }

  // Filter tasks client-side
  const displayedTasks = filterKanbanTasks(tasks, {
    priority: priorityFilter,
    agent: agentFilter,
    q: qFilter,
  });

  const isFiltered = hasActiveKanbanFilters({
    epic: currentEpic,
    sprint: currentSprint,
    priority: priorityFilter,
    agent: agentFilter,
    q: qFilter,
  });

  // Collect all known agent slugs for filter options
  const allAgentOptions = Array.from(
    new Set([...agents, ...(tasks.map((t) => t.agentSlug).filter(Boolean) as string[])]),
  ).sort();

  const activeDrawerTask = tasks.find((t) => t.number === selectedTaskNumber) ?? null;
  const activeFilterCount =
    (currentEpic ? 1 : 0) +
    (currentSprint ? 1 : 0) +
    (priorityFilter ? 1 : 0) +
    (agentFilter ? 1 : 0) +
    (qFilter.trim() ? 1 : 0);

  return (
    <div className="stack">
      <FilterToolbar activeCount={activeFilterCount} testId="kanban-filter-toolbar">
        <form
          method="get"
          aria-label="Bộ lọc task"
          onSubmit={onFilterSubmit}
          className="toolbar"
        >
        <label htmlFor="kanban-filter-epic" className="field">
          Epic:{" "}
          <select id="kanban-filter-epic" name="epic" defaultValue={currentEpic ?? ""}>
            <option value="">Tất cả epic</option>
            {epics.map((e) => (
              <option key={e.slug} value={e.slug}>
                {e.title}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor="kanban-filter-sprint" className="field">
          Sprint:{" "}
          <select id="kanban-filter-sprint" name="sprint" defaultValue={currentSprint ?? ""}>
            <option value="">Tất cả sprint</option>
            {sprints.map((s) => (
              <option key={s.number} value={String(s.number)}>
                Sprint #{s.number} — {s.name}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor="kanban-filter-priority" className="field">
          Ưu tiên:{" "}
          <select
            id="kanban-filter-priority"
            name="priority"
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
          >
            <option value="">Tất cả ưu tiên</option>
            <option value="low">Thấp</option>
            <option value="medium">Trung bình</option>
            <option value="high">Cao</option>
          </select>
        </label>
        <label htmlFor="kanban-filter-agent" className="field">
          Agent:{" "}
          <select
            id="kanban-filter-agent"
            name="agent"
            value={agentFilter}
            onChange={(e) => setAgentFilter(e.target.value)}
          >
            <option value="">Tất cả agent</option>
            <option value="unassigned">Chưa gán</option>
            {allAgentOptions.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor="kanban-filter-q" className="field">
          Tìm:{" "}
          <input
            id="kanban-filter-q"
            type="text"
            name="q"
            value={qFilter}
            onChange={(e) => setQFilter(e.target.value)}
            placeholder="Tìm theo tiêu đề..."
          />
        </label>
        <button type="submit" className="btn-primary">Lọc</button>
        {isFiltered ? (
          <Link href={`/projects/${encodeURIComponent(projectSlug)}/tasks`} scroll={false} className="btn btn-secondary">
            Xóa lọc
          </Link>
        ) : null}
      </form>
      </FilterToolbar>

      {canWrite ? (
        <div className="stack-sm">
          <div className="cluster-between">
            <button
              type="button"
              className="btn btn-primary"
              aria-expanded={createOpen}
              onClick={() => setCreateOpen((prev) => !prev)}
              data-testid="toggle-create-task-panel"
            >
              {createOpen ? "Ẩn biểu mẫu" : "+ Tạo task"}
            </button>
          </div>
          {createOpen ? (
            <CreateTaskForm
              projectSlug={projectSlug}
              agents={agents}
              epics={epics}
              sprints={sprints}
            />
          ) : null}
        </div>
      ) : null}
      {tasks.length === 0 ? (
        <EmptyState
          testId="empty-project-tasks"
          title="Chưa có task nào trong dự án."
          description={
            canWrite
              ? "Tạo task đầu tiên ở biểu mẫu phía trên để bắt đầu bảng Kanban."
              : "Chưa có task nào được tạo trong dự án này."
          }
        />
      ) : null}
      {error ? <p role="alert" className="alert-error">{error}</p> : null}

      <div
        ref={boardRef}
        data-testid="kanban-board-container"
        className="kanban-board"
      >
        {TASK_STATUSES.map((status) => {
          const items = displayedTasks.filter((t) => t.status === status);
          const droppable = canWrite;
          return (
            <section
              key={status}
              aria-label={LABELS[status]}
              data-testid={`col-${status}`}
              onDragOver={droppable ? (e) => e.preventDefault() : undefined}
              onDrop={droppable ? (e) => onDrop(e, status) : undefined}
              className="kanban-col"
            >
              <h2 className="kanban-col-title">
                {LABELS[status]} ({items.length})
              </h2>
              {items.map((t) => {
                const taskDeps = deps[t.number];
                const isBlocked = (taskDeps?.blockedBy?.length ?? 0) > 0;
                const primaryAction = getKanbanCardPrimaryAction(projectSlug, t.number, t.status);
                return (
                  <article
                    key={t.number}
                    data-testid={`task-${t.number}`}
                    draggable={canWrite && TASK_TRANSITIONS[t.status].length > 0}
                    onDragStart={(e) => e.dataTransfer.setData("text/plain", String(t.number))}
                    className="kanban-card stack-sm"
                  >
                    <div className="cluster-sm">
                      <strong>
                        <button
                          type="button"
                          data-testid={`task-${t.number}-title-btn`}
                          onClick={() => openDrawer(t.number)}
                          aria-haspopup="dialog"
                          aria-label={`Chi tiết task #${t.number}: ${t.title}`}
                          ref={(el) => {
                            taskButtonRefs.current[t.number] = el;
                          }}
                          className="btn-link"
                        >
                          #{t.number} {t.title}
                        </button>
                      </strong>
                      {isBlocked ? (
                        <span data-testid={`task-${t.number}-blocked`} className="badge badge-danger">
                          Bị chặn
                        </span>
                      ) : null}
                    </div>
                    {t.epicSlug || (t.sprintNumber !== null && t.sprintNumber !== undefined) ? (
                      <div className="cluster-sm">
                        {t.epicSlug ? (
                          <span data-testid={`badge-epic-${t.number}`} className="badge badge-info">
                            Epic: {epics.find((e) => e.slug === t.epicSlug)?.title ?? t.epicSlug}
                          </span>
                        ) : null}
                        {t.sprintNumber !== null && t.sprintNumber !== undefined ? (
                          <span data-testid={`badge-sprint-${t.number}`} className="badge badge-warning">
                            Sprint #{t.sprintNumber}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                    <div>
                      <small className="muted">
                        Ưu tiên: {PRIORITY[t.priority]}
                        {t.agentSlug ? ` · Agent: ${t.agentSlug}` : ""}
                      </small>
                    </div>
                    <div>
                      <Link
                        href={primaryAction.href}
                        data-testid={`task-${t.number}-primary-action`}
                        className={primaryAction.variant === "primary" ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
                      >
                        {primaryAction.label}
                      </Link>
                    </div>
                    <details data-testid={`task-${t.number}-actions`}>
                      <summary>Thao tác</summary>
                      <div className="stack-sm mt-1">
                        {t.requiredCapabilities && t.requiredCapabilities.length > 0 ? (
                          <div>
                            <small className="muted">Yêu cầu: {t.requiredCapabilities.join(", ")}</small>
                          </div>
                        ) : null}
                        {t.description ? (
                          <details>
                            <summary>Mô tả</summary>
                            <p className="pre-wrap">{t.description}</p>
                          </details>
                        ) : null}
                        {t.cancelReason ? (
                          <div>
                            <small>Lý do hủy: {t.cancelReason}</small>
                          </div>
                        ) : null}
                        <details data-testid={`task-${t.number}-deps`}>
                          <summary>Phụ thuộc ({taskDeps?.dependsOn?.length ?? 0})</summary>
                          <div className="card-subtle mt-1">
                            <div>
                              <small><strong>Phụ thuộc vào:</strong></small>
                              {(!taskDeps?.dependsOn || taskDeps.dependsOn.length === 0) ? (
                                <div><small>(Không có)</small></div>
                              ) : (
                                <ul className="list-compact">
                                  {taskDeps.dependsOn.map((dep) => (
                                    <li key={dep.number}>
                                      #{dep.number} {dep.title} ({LABELS[dep.status]})
                                      {canWrite ? (
                                        <button
                                          type="button"
                                          className="btn-secondary btn-sm"
                                          onClick={() => removeDep(t.number, dep.number)}
                                          aria-label={`Gỡ phụ thuộc #${dep.number}`}
                                        >
                                          Gỡ
                                        </button>
                                      ) : null}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>

                            {isBlocked ? (
                              <div className="mt-1">
                                <small className="alert-error">
                                  <strong>Bị chặn bởi:</strong>{" "}
                                  {(taskDeps?.blockedBy ?? []).map((b) => `#${b.number} (${LABELS[b.status]})`).join(", ")}
                                </small>
                              </div>
                            ) : null}

                            {taskDeps?.dependents && taskDeps.dependents.length > 0 ? (
                              <div className="mt-1">
                                <small><strong>Task phụ thuộc vào task này:</strong></small>
                                <ul className="list-compact">
                                  {taskDeps.dependents.map((dep) => (
                                    <li key={dep.number}>
                                      #{dep.number} {dep.title} ({LABELS[dep.status]})
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            ) : null}

                            {canWrite && t.status !== "DONE" && t.status !== "CANCELLED" ? (
                              <AddDependencyForm
                                projectSlug={projectSlug}
                                taskNumber={t.number}
                                onBeforeRefresh={recordScrollForRefresh}
                                onAdded={async () => {
                                  await reloadDeps(t.number);
                                  router.refresh();
                                }}
                              />
                            ) : null}
                          </div>
                        </details>
                        <div>
                          <small>
                            <Link href={`/projects/${encodeURIComponent(projectSlug)}/tasks/${t.number}/runs`}>Lịch sử chạy</Link>
                          </small>
                        </div>
                        {canWrite && TASK_TRANSITIONS[t.status].length > 0 ? <MoveControl task={t} onMove={move} /> : null}
                        {canDispatch && (t.status === "TODO" || t.status === "IN_PROGRESS") ? (
                          <DispatchMockForm projectSlug={projectSlug} taskNumber={t.number} workers={workers} />
                        ) : null}
                      </div>
                    </details>
                  </article>
                );
              })}
            </section>
          );
        })}
      </div>

      <TaskDrawer
        open={selectedTaskNumber !== null}
        task={activeDrawerTask}
        projectSlug={projectSlug}
        deps={selectedTaskNumber ? deps[selectedTaskNumber] : undefined}
        epics={epics}
        sprints={sprints}
        timezone={timezone}
        onClose={closeDrawer}
      />
    </div>
  );
}

/** Keyboard/screen-reader alternative to drag and drop: only the allowed next states are offered. */
function MoveControl({ task, onMove }: { task: Task; onMove: (t: Task, to: TaskStatus) => Promise<void> }) {
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const to = String(new FormData(e.currentTarget).get("to") ?? "") as TaskStatus;
    if (to) void onMove(task, to);
  }
  return (
    <form onSubmit={submit} aria-label={`Chuyển task #${task.number}`} className="form-inline-compact">
      <select name="to" defaultValue="" aria-label="Chuyển sang">
        <option value="" disabled>
          Chuyển sang…
        </option>
        {TASK_TRANSITIONS[task.status].map((s) => (
          <option key={s} value={s}>
            {LABELS[s]}
          </option>
        ))}
      </select>
      <button type="submit" className="btn-secondary">Chuyển</button>
    </form>
  );
}

function CreateTaskForm({
  projectSlug,
  agents,
  epics = [],
  sprints = [],
}: {
  projectSlug: string;
  agents: string[];
  epics?: Epic[];
  sprints?: Sprint[];
}) {
  const router = useRouter();
  const errorId = useId();
  const allowedPathsHintId = useId();
  const templateHintId = useId();
  const [templateKey, setTemplateKey] = useState<TaskTemplateKey>("custom");
  const [allowedPathsText, setAllowedPathsText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const selectedTemplate = getTaskTemplate(templateKey);
  const isTemplateActive = templateKey !== "custom";

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = new FormData(form);
    const title = String(d.get("title") ?? "");
    const description = String(d.get("description") ?? "");
    const agentSlug = String(d.get("agentSlug") ?? "");
    const epicSlug = String(d.get("epicSlug") ?? "");
    const sprintNumberStr = String(d.get("sprintNumber") ?? "");
    const sprintNumber = sprintNumberStr ? Number(sprintNumberStr) : undefined;
    const reqCapsRaw = String(d.get("requiredCapabilities") ?? "");
    const requiredCapabilities = reqCapsRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const allowedPaths = splitNonEmptyLines(allowedPathsText);
    if (isTemplateActive && allowedPaths.length === 0) {
      setError("Vui lòng nhập ít nhất 1 đường dẫn/glob trong mục File agent được phép sửa.");
      return;
    }

    setBusy(true);
    setError(null);
    const r = await sendJson<Task>("POST", `/api/projects/${encodeURIComponent(projectSlug)}/tasks`, {
      title,
      priority: String(d.get("priority") ?? "medium"),
      ...(description ? { description } : {}),
      ...(agentSlug ? { agentSlug } : {}),
      ...(epicSlug ? { epicSlug } : {}),
      ...(sprintNumber !== undefined ? { sprintNumber } : {}),
      ...(requiredCapabilities.length > 0 ? { requiredCapabilities } : {}),
    });
    if (!r.ok) {
      setBusy(false);
      return setError(r.error);
    }

    let contractErrorQuery = "";
    const contractPayload = buildContractFromTemplate(templateKey, {
      title,
      description,
      allowedPaths,
    });
    if (contractPayload) {
      const putRes = await sendJson<TaskContract>(
        "PUT",
        `/api/projects/${encodeURIComponent(projectSlug)}/tasks/${r.data.number}/contract`,
        contractPayload,
      );
      if (!putRes.ok) {
        // Only a flag travels in the URL: query text is attacker-controllable, so the page shows a fixed message.
        contractErrorQuery = "?contractError=1";
      }
    }

    setBusy(false);
    setError(null);
    form.reset();
    setTemplateKey("custom");
    setAllowedPathsText("");
    router.push(`/projects/${encodeURIComponent(projectSlug)}/tasks/${r.data.number}${contractErrorQuery}`);
  }

  return (
    <form onSubmit={onSubmit} aria-label="Tạo task" className="card stack">
      <div className="stack">
        <div className="field">
          <label htmlFor="create-task-template">Mẫu</label>
          <select
            id="create-task-template"
            name="template"
            value={templateKey}
            onChange={(e) => {
              setTemplateKey(e.target.value as TaskTemplateKey);
              setError(null);
            }}
            disabled={busy}
            aria-describedby={templateHintId}
            data-testid="create-task-template"
          >
            {TASK_TEMPLATES.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </select>
          <span id={templateHintId} className="field-hint" data-testid="create-task-template-hint">
            {selectedTemplate.hint}
          </span>
        </div>
        <label className="field">
          Tiêu đề <input name="title" required maxLength={200} aria-describedby={error ? errorId : undefined} />
        </label>
        <label className="field input-md">
          Mô tả{" "}
          <textarea
            name="description"
            maxLength={10000}
            rows={3}
            placeholder={selectedTemplate.descriptionPlaceholder}
          />
        </label>
        {isTemplateActive ? (
          <div className="field">
            <label htmlFor="create-task-allowed-paths">File agent được phép sửa</label>
            <textarea
              id="create-task-allowed-paths"
              name="allowedPaths"
              rows={3}
              required
              value={allowedPathsText}
              onChange={(e) => setAllowedPathsText(e.target.value)}
              disabled={busy}
              className="input-mono"
              placeholder="Ví dụ: src/visitor/** — đường dẫn theo repo của dự án"
              aria-describedby={error ? `${allowedPathsHintId} ${errorId}` : allowedPathsHintId}
              data-testid="create-task-allowed-paths"
            />
            <span id={allowedPathsHintId} className="field-hint">
              Agent chỉ sửa được file có sẵn khớp các dòng này
            </span>
          </div>
        ) : null}
      </div>
      <details data-testid="create-task-more-options">
        <summary>Tuỳ chọn khác</summary>
        <div className="form-inline mt-2">
          <label className="field">
            Ưu tiên{" "}
            <select name="priority" defaultValue="medium">
              {Object.entries(PRIORITY).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Agent{" "}
            <select name="agentSlug" defaultValue="">
              <option value="">(chưa giao)</option>
              {agents.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Epic{" "}
            <select name="epicSlug" defaultValue="">
              <option value="">(không có)</option>
              {epics
                .filter((e) => !e.archivedAt)
                .map((e) => (
                  <option key={e.slug} value={e.slug}>
                    {e.title}
                  </option>
                ))}
            </select>
          </label>
          <label className="field">
            Sprint{" "}
            <select name="sprintNumber" defaultValue="">
              <option value="">(không có)</option>
              {sprints
                .filter((s) => s.status !== "CLOSED")
                .map((s) => (
                  <option key={s.number} value={s.number}>
                    Sprint #{s.number} — {s.name}
                  </option>
                ))}
            </select>
          </label>
          <label className="field">
            Năng lực yêu cầu (cách nhau bởi dấu phẩy) <input name="requiredCapabilities" placeholder="backend, nodejs" />
          </label>
        </div>
      </details>
      <div className="sticky-form-actions">
        <button type="submit" disabled={busy} className="btn-primary">
          {busy ? "Đang tạo..." : "Tạo task"}
        </button>
      </div>
      {error ? <p id={errorId} role="alert" className="alert-error">{error}</p> : null}
    </form>
  );
}

function AddDependencyForm({
  projectSlug,
  taskNumber,
  onAdded,
  onBeforeRefresh,
}: {
  projectSlug: string;
  taskNumber: number;
  onAdded: () => Promise<void>;
  onBeforeRefresh?: () => void;
}) {
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = new FormData(form);
    const dependsOn = Number(d.get("dependsOn") ?? "");
    if (!dependsOn || dependsOn <= 0) {
      setError("Vui lòng nhập số task.");
      return;
    }
    setLoading(true);
    setError(null);
    const r = await sendJson(
      "POST",
      `/api/projects/${encodeURIComponent(projectSlug)}/tasks/${taskNumber}/dependencies`,
      { dependsOn },
    );
    if (!r.ok) {
      setError(r.error);
      setLoading(false);
      return;
    }
    form.reset();
    setLoading(false);
    onBeforeRefresh?.();
    await onAdded();
  }

  return (
    <form onSubmit={onSubmit} aria-label={`Thêm phụ thuộc cho task #${taskNumber}`} className="form-inline-compact mt-2">
      <label className="cluster-sm">
        Số task phụ thuộc:{" "}
        <input
          type="number"
          name="dependsOn"
          min={1}
          required
          aria-label="Số task phụ thuộc"
          aria-describedby={error ? errorId : undefined}
          className="input-sm"
        />
      </label>
      <button type="submit" disabled={loading} className="btn-secondary">
        Thêm phụ thuộc
      </button>
      {error ? (
        <p id={errorId} role="alert" className="alert-error text-sm mt-1">
          {error}
        </p>
      ) : null}
    </form>
  );
}
