import Link from "next/link";
import { EmptyState } from "../app/components/ui";

export interface GuidedEmptyStateProps {
  title: string;
  description: string;
  readonlyDescription?: string;
  actionHref?: string;
  actionLabel?: string;
  canAction?: boolean;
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
  testId,
}: GuidedEmptyStateProps) {
  const showAction = Boolean(canAction && actionHref && actionLabel);
  const resolvedDescription = canAction ? description : (readonlyDescription ?? description);

  return (
    <EmptyState
      testId={testId}
      title={title}
      description={resolvedDescription}
      action={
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
        ) : undefined
      }
    />
  );
}
