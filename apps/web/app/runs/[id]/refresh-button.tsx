"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { startAutoRefresh } from "../../../lib/auto-refresh";

/** Rendered only while the run is active, so the timer stops when the run reaches a final status. */
export function RefreshRunButton({ intervalMs }: { intervalMs: number }) {
  const router = useRouter();

  useEffect(() => startAutoRefresh(() => router.refresh(), intervalMs), [router, intervalMs]);

  return (
    <>
      <button type="button" onClick={() => router.refresh()} className="btn btn-secondary btn-sm">
        Tải lại
      </button>
      <span className="text-xs muted" data-testid="run-auto-refresh">
        Tự cập nhật mỗi {intervalMs / 1000} giây
      </span>
    </>
  );
}
