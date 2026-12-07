import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function parseHexToRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Expected 6-digit hex color, got "${hex}"`);
  }
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r8, g8, b8] = parseHexToRgb(hex);
  const toLinear = (c8: number) => {
    const s = c8 / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r8) + 0.7152 * toLinear(g8) + 0.0722 * toLinear(b8);
}

export function wcagContrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractVars(block: string): Record<string, string> {
  const vars: Record<string, string> = {};
  const re = /(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(block)) !== null) {
    vars[m[1]!] = m[2]!;
  }
  return vars;
}

describe("Design tokens WCAG AA contrast & media queries (UX-01 AC-4)", () => {
  const css = fs.readFileSync(path.resolve(__dirname, "./globals.css"), "utf-8");

  const darkSectionIdx = css.indexOf("@media (prefers-color-scheme: dark)");
  const lightBlock = css.slice(0, darkSectionIdx);
  const darkBlock = css.slice(darkSectionIdx, css.indexOf("html, body"));

  const lightVars = extractVars(lightBlock);
  const darkVars = extractVars(darkBlock);

  const pairs: Array<{ name: string; fg: string; bg: string; min: number }> = [
    { name: "Body text on page bg", fg: "--text-primary", bg: "--bg-page", min: 4.5 },
    { name: "Body text on surface bg", fg: "--text-primary", bg: "--bg-surface", min: 4.5 },
    { name: "Body text on elevated bg", fg: "--text-primary", bg: "--bg-elevated", min: 4.5 },
    { name: "Body text on subtle bg", fg: "--text-primary", bg: "--bg-subtle", min: 4.5 },
    { name: "Muted text on page bg", fg: "--text-muted", bg: "--bg-page", min: 4.5 },
    { name: "Muted text on surface bg", fg: "--text-muted", bg: "--bg-surface", min: 4.5 },
    { name: "Muted text on elevated bg", fg: "--text-muted", bg: "--bg-elevated", min: 4.5 },
    { name: "Link on page bg", fg: "--link-color", bg: "--bg-page", min: 4.5 },
    { name: "Link on surface bg", fg: "--link-color", bg: "--bg-surface", min: 4.5 },
    { name: "Link on active nav bg", fg: "--link-color", bg: "--bg-active", min: 4.5 },
    { name: "Primary button text on bg", fg: "--btn-primary-text", bg: "--btn-primary-bg", min: 4.5 },
    { name: "Secondary button text on bg", fg: "--btn-secondary-text", bg: "--btn-secondary-bg", min: 4.5 },
    { name: "Success badge text on bg", fg: "--status-success-text", bg: "--status-success-bg", min: 4.5 },
    { name: "Warning badge/banner text on bg", fg: "--status-warning-text", bg: "--status-warning-bg", min: 4.5 },
    { name: "Danger badge/banner text on bg", fg: "--status-danger-text", bg: "--status-danger-bg", min: 4.5 },
    { name: "Info badge/banner text on bg", fg: "--status-info-text", bg: "--status-info-bg", min: 4.5 },
    { name: "Neutral badge text on bg", fg: "--status-neutral-text", bg: "--status-neutral-bg", min: 4.5 },
  ];

  it("supports prefers-color-scheme: dark and prefers-reduced-motion: reduce", () => {
    expect(css).toContain("@media (prefers-color-scheme: dark)");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });

  it("all main light theme color pairs meet WCAG AA (>= 4.5:1)", () => {
    for (const pair of pairs) {
      const fg = lightVars[pair.fg];
      const bg = lightVars[pair.bg];
      expect(fg, `missing light ${pair.fg}`).toBeDefined();
      expect(bg, `missing light ${pair.bg}`).toBeDefined();
      const ratio = wcagContrastRatio(fg!, bg!);
      expect(ratio, `Light ${pair.name} (${fg} on ${bg}) ratio=${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(pair.min);
    }
  });

  it("all main dark theme color pairs meet WCAG AA (>= 4.5:1)", () => {
    for (const pair of pairs) {
      const fg = darkVars[pair.fg];
      const bg = darkVars[pair.bg];
      expect(fg, `missing dark ${pair.fg}`).toBeDefined();
      expect(bg, `missing dark ${pair.bg}`).toBeDefined();
      const ratio = wcagContrastRatio(fg!, bg!);
      expect(ratio, `Dark ${pair.name} (${fg} on ${bg}) ratio=${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(pair.min);
    }
  });
});
