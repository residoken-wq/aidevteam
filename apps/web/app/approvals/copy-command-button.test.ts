import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CopyCommandButton, getCopyCommandStatusLabel } from "./copy-command-button";

describe("CopyCommandButton (UX-06)", () => {
  it("renders command inside <code> followed by Sao chép lệnh button", () => {
    const command = "/approve-production sha256:0123456789abcdef";
    const html = renderToStaticMarkup(createElement(CopyCommandButton, { command }));

    expect(html).toContain(`<code>${command}</code>`);
    expect(html).toContain("Sao chép lệnh");

    const codeIdx = html.indexOf(`<code>${command}</code>`);
    const btnIdx = html.indexOf("Sao chép lệnh");
    expect(codeIdx).toBeGreaterThanOrEqual(0);
    expect(btnIdx).toBeGreaterThan(codeIdx);
  });

  it("maps copy status to expected Vietnamese status label", () => {
    expect(getCopyCommandStatusLabel("idle")).toBe("");
    expect(getCopyCommandStatusLabel("copied")).toBe("Đã sao chép");
    expect(getCopyCommandStatusLabel("selected")).toBe("Đã chọn — nhấn Ctrl+C để sao chép");
    expect(getCopyCommandStatusLabel("failed")).toBe("Không thể sao chép tự động");
  });
});
