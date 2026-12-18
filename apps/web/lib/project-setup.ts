import {
  TASK_STATUSES,
  type AgentMonitorResponse,
  type ProjectGithubResponse,
  type Task,
  type TaskStatus,
  type Worker,
} from "@aidevteam/contracts";
import {
  buildWorkerLiveStatusMap,
  isWorkerOnlineStatus,
  resolveWorkerLiveStatus,
} from "./worker-status";

export type SetupStepId = "github" | "worker" | "task" | "todo_task";
export type SetupStepStatus = "done" | "todo" | "unknown";

export interface ProjectSetupStep {
  id: SetupStepId;
  stepNumber: 1 | 2 | 3 | 4;
  title: string;
  description: string;
  note?: string;
  status: SetupStepStatus;
  isNext: boolean;
  actionLabel: string;
  actionHref: string;
}

export interface ProjectSetupSummary {
  steps: ProjectSetupStep[];
  nextStepId: SetupStepId | null;
  completedCount: number;
  totalCount: number;
}

/**
 * Pure helper shared between Project Hub checklist and Project Workers page:
 * a worker is eligible for a project when it is enabled, not archived, and scoped
 * to this project or org-wide (`projectSlug === null`).
 */
export function isProjectWorkerEligible(worker: Worker, projectSlug: string): boolean {
  return (
    worker.enabled &&
    worker.archivedAt === null &&
    (worker.projectSlug === projectSlug || worker.projectSlug === null)
  );
}

export function filterProjectWorkers(workers: readonly Worker[], projectSlug: string): Worker[] {
  return workers.filter((w) => isProjectWorkerEligible(w, projectSlug));
}

export function countTasksByStatus(tasks: readonly Task[]): Record<TaskStatus, number> {
  const counts = Object.fromEntries(TASK_STATUSES.map((s) => [s, 0])) as Record<TaskStatus, number>;
  for (const task of tasks) {
    counts[task.status] = (counts[task.status] ?? 0) + 1;
  }
  return counts;
}

export function findFirstTodoTask(tasks: readonly Task[]): Task | null {
  const todoTasks = tasks.filter((t) => t.status === "TODO");
  if (todoTasks.length === 0) return null;
  todoTasks.sort((a, b) => a.number - b.number);
  return todoTasks[0] ?? null;
}

export function computeProjectSetup(input: {
  projectSlug: string;
  githubData: ProjectGithubResponse | null;
  workers: readonly Worker[] | null;
  tasks: readonly Task[] | null;
  monitor?: AgentMonitorResponse | null;
}): ProjectSetupSummary {
  const slugPath = encodeURIComponent(input.projectSlug);

  // Step 1: GitHub repository linked
  let githubStatus: SetupStepStatus;
  let githubDescription: string;
  if (input.githubData === null) {
    githubStatus = "unknown";
    githubDescription = "Không xác định được trạng thái repo GitHub (thiếu dữ liệu hoặc quyền xem).";
  } else {
    const activeRepos = input.githubData.repos.filter((r) => !r.removed);
    if (activeRepos.length > 0) {
      githubStatus = "done";
      githubDescription = `Đã gắn ${activeRepos.length} repo (${activeRepos.map((r) => r.fullName).join(", ")}).`;
    } else {
      githubStatus = "todo";
      githubDescription = "Chưa có repo GitHub hoạt động được gắn với dự án.";
    }
  }

  // Step 2: Eligible worker for this project
  let workerStatus: SetupStepStatus;
  let workerDescription: string;
  let workerNote: string | undefined;
  if (input.workers === null) {
    workerStatus = "unknown";
    workerDescription = "Không xác định được worker khả dụng (thiếu quyền xem worker).";
  } else {
    const eligible = filterProjectWorkers(input.workers, input.projectSlug);
    if (eligible.length > 0) {
      workerStatus = "done";
      if (input.monitor) {
        const liveStatusBySlug = buildWorkerLiveStatusMap(input.monitor);
        const onlineCount = eligible.filter((w) =>
          isWorkerOnlineStatus(resolveWorkerLiveStatus(w, liveStatusBySlug)),
        ).length;
        workerDescription = `Có ${eligible.length} worker đang bật sẵn sàng cho dự án (${onlineCount} đang online).`;
        if (onlineCount === 0) {
          workerNote = "Chưa có worker online — mở Hướng dẫn kết nối";
        }
      } else {
        workerDescription = `Có ${eligible.length} worker đang bật sẵn sàng cho dự án.`;
      }
    } else {
      workerStatus = "todo";
      workerDescription = "Chưa có worker đang bật cho dự án này hoặc dùng chung toàn tổ chức.";
    }
  }

  // Step 3: At least one task
  let taskStatus: SetupStepStatus;
  let taskDescription: string;
  if (input.tasks === null) {
    taskStatus = "unknown";
    taskDescription = "Không xác định được danh sách task (thiếu quyền xem task).";
  } else if (input.tasks.length > 0) {
    taskStatus = "done";
    taskDescription = `Dự án đang có ${input.tasks.length} task.`;
  } else {
    taskStatus = "todo";
    taskDescription = "Dự án chưa có task nào. Hãy tạo task đầu tiên.";
  }

  // Step 4: First TODO task ready for contract & dispatch
  let todoStatus: SetupStepStatus;
  let todoDescription: string;
  let todoHref = `/projects/${slugPath}/tasks`;
  let todoActionLabel = "Chuyển task sang TODO";

  if (input.tasks === null) {
    todoStatus = "unknown";
    todoDescription = "Không xác định được task đang ở trạng thái TODO (thiếu quyền xem task).";
    todoActionLabel = "Mở tab Task";
  } else {
    const firstTodo = findFirstTodoTask(input.tasks);
    if (firstTodo !== null) {
      todoStatus = "done";
      todoDescription = `Task #${firstTodo.number} (${firstTodo.title}) đang ở trạng thái TODO, sẵn sàng soạn hợp đồng và giao agent.`;
      todoHref = `/projects/${slugPath}/tasks/${firstTodo.number}`;
      todoActionLabel = `Mở task #${firstTodo.number}`;
    } else {
      todoStatus = "todo";
      todoDescription =
        input.tasks.length === 0
          ? "Cần tạo task và chuyển sang trạng thái TODO để soạn hợp đồng và giao agent."
          : "Chưa có task nào đang TODO. Hãy chuyển một task sang TODO để soạn hợp đồng và giao agent.";
    }
  }

  const rawSteps: Omit<ProjectSetupStep, "isNext">[] = [
    {
      id: "github",
      stepNumber: 1,
      title: "Gắn repo GitHub",
      description: githubDescription,
      status: githubStatus,
      actionLabel: githubStatus === "done" ? "Xem GitHub" : "Mở tab GitHub",
      actionHref: `/projects/${slugPath}/github`,
    },
    {
      id: "worker",
      stepNumber: 2,
      title: "Có worker cho dự án",
      description: workerDescription,
      ...(workerNote ? { note: workerNote } : {}),
      status: workerStatus,
      actionLabel: workerStatus === "done" ? "Xem Worker" : "Thiết lập Worker",
      actionHref: `/projects/${slugPath}/workers`,
    },
    {
      id: "task",
      stepNumber: 3,
      title: "Có ít nhất một task",
      description: taskDescription,
      status: taskStatus,
      actionLabel: taskStatus === "done" ? "Xem Task" : "Tạo task",
      actionHref: `/projects/${slugPath}/tasks`,
    },
    {
      id: "todo_task",
      stepNumber: 4,
      title: "Task đầu tiên đang TODO",
      description: todoDescription,
      status: todoStatus,
      actionLabel: todoActionLabel,
      actionHref: todoHref,
    },
  ];

  const nextStepId = rawSteps.find((s) => s.status === "todo")?.id ?? null;
  const steps: ProjectSetupStep[] = rawSteps.map((s) => ({
    ...s,
    isNext: s.id === nextStepId,
  }));

  return {
    steps,
    nextStepId,
    completedCount: steps.filter((s) => s.status === "done").length,
    totalCount: steps.length,
  };
}
