"use client";

import { useEffect, useRef, useState } from "react";

export interface CopyBlockProps {
  content: string;
  label?: string;
  testId?: string;
}

export function selectNodeText(element: HTMLElement | null): boolean {
  if (!element || typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  const selection = window.getSelection();
  if (!selection) {
    return false;
  }
  const range = document.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

export async function copyTextWithFallback(
  text: string,
  element: HTMLElement | null,
): Promise<"copied" | "selected" | "failed"> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return "copied";
    } catch {
      // Fallback to text selection below.
    }
  }

  const selected = selectNodeText(element);
  if (selected && typeof document !== "undefined" && typeof document.execCommand === "function") {
    try {
      if (document.execCommand("copy")) {
        return "copied";
      }
    } catch {
      // Keep text selected for manual Ctrl+C.
    }
  }

  return selected ? "selected" : "failed";
}

export function CopyBlock({ content, label, testId }: CopyBlockProps) {
  const preRef = useRef<HTMLPreElement | null>(null);
  const [status, setStatus] = useState<"idle" | "copied" | "selected" | "failed">("idle");

  useEffect(() => {
    if (status === "idle") return;
    const timer = setTimeout(() => setStatus("idle"), 2500);
    return () => clearTimeout(timer);
  }, [status]);

  async function handleCopy() {
    const result = await copyTextWithFallback(content, preRef.current);
    setStatus(result);
  }

  const statusText =
    status === "copied"
      ? "Đã sao chép"
      : status === "selected"
        ? "Đã chọn — nhấn Ctrl+C để sao chép"
        : status === "failed"
          ? "Không thể sao chép tự động"
          : "";

  return (
    <div className="stack-sm" data-testid={testId}>
      <div className="cluster-between">
        {label ? <span className="muted">{label}</span> : <span />}
        <div className="cluster-sm">
          <span role="status" className="muted">
            {statusText}
          </span>
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={handleCopy}
            aria-label={label ? `Sao chép ${label}` : "Sao chép"}
          >
            Sao chép
          </button>
        </div>
      </div>
      <pre ref={preRef} className="code-block">
        {content}
      </pre>
    </div>
  );
}
