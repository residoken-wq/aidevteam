"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { isOnboardingComplete, type OnboardingStep, type OnboardingStepStatus } from "../../lib/onboarding-step";

const STATUS_BADGE_CLASS: Record<OnboardingStepStatus, string> = {
  done: "badge badge-success",
  pending: "badge badge-warning",
  unknown: "badge badge-neutral",
  no_permission: "badge badge-neutral",
};

function getStorageKey(orgSlug: string | null): string {
  return orgSlug ? `aidevteam.onboarding.dismissed:${orgSlug}` : "aidevteam.onboarding.dismissed";
}

export function QuickStartCard({
  steps,
  orgSlug,
}: {
  steps: OnboardingStep[];
  orgSlug: string | null;
}) {
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(getStorageKey(orgSlug)) === "1") {
        setDismissed(true);
      }
    } catch {
      // Ignore storage errors in restricted environments
    }
  }, [orgSlug]);

  if (dismissed || isOnboardingComplete(steps)) {
    return null;
  }

  function handleDismiss() {
    setDismissed(true);
    try {
      window.localStorage.setItem(getStorageKey(orgSlug), "1");
    } catch {
      // Ignore storage errors
    }
  }

  const doneCount = steps.filter((s) => s.status === "done").length;

  return (
    <section className="card stack-sm" data-testid="dashboard-quick-start">
      <div className="cluster-between">
        <div>
          <div className="cluster-sm">
            <h2>Bắt đầu nhanh</h2>
            <Link href="/guide" className="btn btn-link btn-sm" data-testid="quick-start-guide-link">
              Xem hướng dẫn đầy đủ
            </Link>
          </div>
          <p className="muted todo-meta">
            Hoàn thành {doneCount}/{steps.length} bước để sẵn sàng giao task cho agent.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={handleDismiss}
          data-testid="quick-start-dismiss"
        >
          Ẩn hướng dẫn
        </button>
      </div>

      <ol className="todo-list">
        {steps.map((step) => (
          <li key={step.id} className="todo-item" data-testid={`onboarding-step-${step.id}`}>
            <div>
              <strong>
                {step.order}. {step.title}
              </strong>
              <p className="muted todo-meta">{step.description}</p>
            </div>
            <div className="cluster-sm">
              <span
                className={STATUS_BADGE_CLASS[step.status]}
                data-testid={`onboarding-status-${step.id}`}
              >
                {step.statusLabel}
              </span>
              {step.href ? (
                <Link href={step.href} className="btn btn-secondary btn-sm">
                  {step.actionLabel}
                </Link>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
