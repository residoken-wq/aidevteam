import Link from "next/link";
import { EmptyState } from "../app/components/ui";

export interface GuidedEmptyStateProps {
  title: string;
  description: string;
  readonlyDescription?: string;
  actionHref?: string;
  actionLabel?: string;
  canAction?: boolean;
  showGuideLink?: boolean;
  testId?: string;
}

/**
 * Shared empty state with 1-sentence guidance and a permission-gated primary CTA.
 */
export function GuidedEmptyState({
  title,
  description,
  readonlyDescription,
  actionHref,
  actionLabel,
  canAction = true,
  showGuideLink = false,
  testId,
}: GuidedEmptyStateProps) {
  const showAction = Boolean(canAction && actionHref && actionLabel);
  const resolvedDescription = canAction ? description : (readonlyDescription ?? description);
  const primaryAction =
    showAction && actionHref && actionLabel ? (
      actionHref.startsWith("#") ? (
        <a href={actionHref} className="btn btn-primary btn-sm">
          {actionLabel}
        </a>
      ) : (
        <Link href={actionHref} className="btn btn-primary btn-sm">
          {actionLabel}
        </Link>
      )
    ) : null;

  const guideLink = showGuideLink ? (
    <Link href="/guide" className="btn btn-secondary btn-sm">
      Xem hướng dẫn
    </Link>
  ) : null;

  const action =
    primaryAction && guideLink ? (
      <div className="cluster-sm">
        {primaryAction}
        {guideLink}
      </div>
    ) : (
      primaryAction ?? guideLink ?? undefined
    );

  return (
    <EmptyState
      testId={testId}
      title={title}
      description={resolvedDescription}
      action={action}
    />
  );
}
