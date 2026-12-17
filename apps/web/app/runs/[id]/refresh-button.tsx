"use client";

import { useRouter } from "next/navigation";

export function RefreshRunButton() {
  const router = useRouter();

  return (
    <button type="button" onClick={() => router.refresh()} className="btn btn-secondary btn-sm">
      Tải lại
    </button>
  );
}
