// Client-safe part of the onboarding model: no imports from server-api (next/headers), so client components can use it.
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

export function isOnboardingComplete(steps: readonly OnboardingStep[]): boolean {
  return steps.length > 0 && steps.every((s) => s.status === "done");
}
