import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CopyBlock, copyTextWithFallback } from "./copy-block";

describe("CopyBlock (UXR-5)", () => {
  it("renders pre block, Sao chép button, and role=status region", () => {
    const html = renderToStaticMarkup(
      createElement(CopyBlock, {
        content: "WORKER_LABEL=runner-1\nWORKER_CONCURRENCY=1",
        label: "remote-worker.env",
        testId: "copy-env",
      }),
    );

    expect(html).toContain('data-testid="copy-env"');
    expect(html).toContain("remote-worker.env");
    expect(html).toContain("WORKER_LABEL=runner-1");
    expect(html).toContain("Sao chép");
    expect(html).toContain('role="status"');
    expect(html).toContain("<pre");
  });

  it("uses navigator.clipboard.writeText when available", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    try {
      const result = await copyTextWithFallback("echo hello", null);
      expect(result).toBe("copied");
      expect(writeText).toHaveBeenCalledWith("echo hello");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("returns failed when clipboard and DOM selection are unavailable", async () => {
    vi.stubGlobal("navigator", {});
    try {
      const result = await copyTextWithFallback("echo hello", null);
      expect(result).toBe("failed");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
