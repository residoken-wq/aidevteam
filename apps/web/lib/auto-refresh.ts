export const RUN_REFRESH_MS = 5_000;
/** Assisted runs wait on a person, so they change far less often. */
export const ASSISTED_RUN_REFRESH_MS = 15_000;

type VisibilityTarget = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;

/**
 * Calls `refresh` every `intervalMs` while the tab is visible, and once when a hidden tab becomes visible again.
 * Returns the cleanup function.
 */
export function startAutoRefresh(refresh: () => void, intervalMs: number, doc: VisibilityTarget = document): () => void {
  const refreshIfVisible = () => {
    if (doc.visibilityState === "visible") refresh();
  };
  const timer = setInterval(refreshIfVisible, intervalMs);
  doc.addEventListener("visibilitychange", refreshIfVisible);
  return () => {
    clearInterval(timer);
    doc.removeEventListener("visibilitychange", refreshIfVisible);
  };
}
