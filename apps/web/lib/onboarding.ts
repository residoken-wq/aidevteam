import type { Dashboard } from "@aidevteam/contracts";
import { can, type Me } from "./server-api";

export type OnboardingStepStatus = "done" | "pending" | "unknown" | "no_permission";

export interface OnboardingStep {
  id: "project" | "agent" | "worker" | "github" | "task";
  order: number;
  title: string;
  description: string;
  status: OnboardingStepStatus;
  statusLabel: string;
  href: string | null;
  actionLabel: string;
}

export interface OnboardingInput {
  me: Me | null;
  dashboard: Dashboard | null;
  firstProjectSlug: string | null;
  githubReposCount: number | null;
  hasAssignedTask: boolean | null;
}

const STATUS_LABELS: Record<OnboardingStepStatus, string> = {
  done: "Hoàn thành",
  pending: "Chưa xong",
  unknown: "Không xác định",
  no_permission: "Cần quyền",
};

function makeStep(
  partial: Omit<OnboardingStep, "statusLabel">,
): OnboardingStep {
  return {
    ...partial,
    statusLabel: STATUS_LABELS[partial.status],
  };
}

/**
 * Computes the 5-step onboarding checklist for first-time users on the dashboard.
 */
export function computeOnboardingSteps(input: OnboardingInput): OnboardingStep[] {
  const { me, dashboard, firstProjectSlug, githubReposCount, hasAssignedTask } = input;

  // 1. Tạo dự án
  const projectDone = dashboard !== null && dashboard.projects.active >= 1;
  const projectStatus: OnboardingStepStatus = projectDone
    ? "done"
    : can(me, "project:write")
      ? "pending"
      : "no_permission";

  // 2. Tạo agent
  const agentDone = dashboard !== null && dashboard.agents.enabled >= 1;
  const agentStatus: OnboardingStepStatus = agentDone
    ? "done"
    : can(me, "agent:write")
      ? "pending"
      : "no_permission";

  // 3. Tạo worker
  const workerDone = dashboard !== null && dashboard.workers.enabled >= 1;
  const workerStatus: OnboardingStepStatus = workerDone
    ? "done"
    : can(me, "worker:write")
      ? "pending"
      : "no_permission";

  // 4. Gắn repo GitHub cho dự án
  let githubStatus: OnboardingStepStatus;
  if (!can(me, "project:read")) {
    githubStatus = "no_permission";
  } else if (firstProjectSlug === null) {
    githubStatus = can(me, "project:write") ? "pending" : "no_permission";
  } else if (githubReposCount === null) {
    githubStatus = "unknown";
  } else {
    githubStatus = githubReposCount >= 1 ? "done" : "pending";
  }

  // 5. Tạo task đầu tiên và giao agent
  let taskStatus: OnboardingStepStatus;
  if (!can(me, "task:read")) {
    taskStatus = "no_permission";
  } else if (hasAssignedTask === true) {
    taskStatus = "done";
  } else if (!can(me, "task:write")) {
    taskStatus = "no_permission";
  } else if (hasAssignedTask === null) {
    taskStatus = "unknown";
  } else {
    taskStatus = "pending";
  }

  return [
    makeStep({
      id: "project",
      order: 1,
      title: "Tạo dự án",
      description: "Khởi tạo ít nhất 1 dự án để quản lý task và mã nguồn.",
      status: projectStatus,
      href: projectStatus === "no_permission" ? null : "/projects",
      actionLabel: projectDone ? "Xem dự án" : "Tạo dự án",
    }),
    makeStep({
      id: "agent",
      order: 2,
      title: "Tạo agent",
      description: "Thêm và bật ít nhất 1 agent để nhận và xử lý task.",
      status: agentStatus,
      href: agentStatus === "no_permission" ? null : "/agents",
      actionLabel: agentDone ? "Xem agent" : "Tạo agent",
    }),
    makeStep({
      id: "worker",
      order: 3,
      title: "Tạo worker",
      description: "Đăng ký và bật ít nhất 1 worker để thực thi lượt chạy.",
      status: workerStatus,
      href: workerStatus === "no_permission" ? null : "/workers",
      actionLabel: workerDone ? "Xem worker" : "Tạo worker",
    }),
    makeStep({
      id: "github",
      order: 4,
      title: "Gắn repo GitHub cho dự án",
      description: "Liên kết repository GitHub vào dự án đầu tiên để đồng bộ PR và branch.",
      status: githubStatus,
      href:
        githubStatus === "no_permission"
          ? null
          : firstProjectSlug
            ? `/projects/${firstProjectSlug}/github`
            : "/projects",
      actionLabel: firstProjectSlug ? "Mở tab GitHub" : "Tạo dự án trước",
    }),
    makeStep({
      id: "task",
      order: 5,
      title: "Tạo task đầu tiên và giao agent",
      description: "Tạo một task trong dự án đầu tiên và phân công cho agent.",
      status: taskStatus,
      href:
        taskStatus === "no_permission"
          ? null
          : firstProjectSlug
            ? `/projects/${firstProjectSlug}/tasks`
            : "/tasks",
      actionLabel: firstProjectSlug ? "Mở Task dự án" : "Xem Task",
    }),
  ];
}

export function isOnboardingComplete(steps: readonly OnboardingStep[]): boolean {
  return steps.length > 0 && steps.every((s) => s.status === "done");
}
