"use client";

import { useEffect, useRef, useState } from "react";
import { copyTextWithFallback } from "../../lib/copy-block";

export type CopyCommandStatus = "idle" | "copied" | "selected" | "failed";

export function getCopyCommandStatusLabel(status: CopyCommandStatus): string {
  switch (status) {
    case "copied":
      return "Đã sao chép";
    case "selected":
      return "Đã chọn — nhấn Ctrl+C để sao chép";
    case "failed":
      return "Không thể sao chép tự động";
    case "idle":
      return "";
  }
}

export function CopyCommandButton({ command }: { command: string }) {
  const codeRef = useRef<HTMLElement | null>(null);
  const [status, setStatus] = useState<CopyCommandStatus>("idle");

  useEffect(() => {
    if (status === "idle") return;
    const timer = setTimeout(() => setStatus("idle"), 2500);
    return () => clearTimeout(timer);
  }, [status]);

  async function handleCopy() {
    const result = await copyTextWithFallback(command, codeRef.current);
    setStatus(result);
  }

  const statusText = getCopyCommandStatusLabel(status);

  return (
    <>
      <code ref={codeRef}>{command}</code>
      <button type="button" onClick={handleCopy}>
        Sao chép lệnh
      </button>
      {statusText ? (
        <span role="status" className="text-xs muted">
          {statusText}
        </span>
      ) : null}
    </>
  );
}
