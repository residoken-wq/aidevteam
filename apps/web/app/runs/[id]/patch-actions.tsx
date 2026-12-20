"use client";

import { useEffect, useState } from "react";
import { copyTextWithFallback } from "../../../lib/copy-block";

export function PatchActions({
  patch,
  fileName,
  diffElementId,
}: {
  patch: string;
  fileName: string;
  /** id of the <pre> showing this patch; selected for manual Ctrl+C when clipboard write is blocked. */
  diffElementId: string;
}) {
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "selected" | "failed">("idle");

  useEffect(() => {
    if (copyStatus === "idle") return;
    const timer = setTimeout(() => setCopyStatus("idle"), 2500);
    return () => clearTimeout(timer);
  }, [copyStatus]);

  async function handleCopy() {
    const element = document.getElementById(diffElementId);
    const details = element?.closest("details");
    if (details && !details.open) details.open = true;
    const result = await copyTextWithFallback(patch, element);
    setCopyStatus(result);
  }

  function handleDownload() {
    const blob = new Blob([patch], { type: "text/x-patch;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  const statusText =
    copyStatus === "copied"
      ? "Đã sao chép patch"
      : copyStatus === "selected"
        ? "Đã chọn — nhấn Ctrl+C để sao chép"
        : copyStatus === "failed"
          ? "Không thể sao chép tự động"
          : "";

  return (
    <div className="cluster-sm">
      <button type="button" className="btn btn-secondary btn-sm" onClick={handleCopy}>
        Sao chép patch
      </button>
      <button type="button" className="btn btn-secondary btn-sm" onClick={handleDownload}>
        Tải file .patch
      </button>
      {statusText ? (
        <span role="status" className="text-xs muted">
          {statusText}
        </span>
      ) : null}
    </div>
  );
}
