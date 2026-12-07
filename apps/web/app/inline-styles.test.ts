import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function walkAppSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkAppSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("UI compliance checks (UX-01)", () => {
  const appDir = path.resolve(__dirname);
  const files = walkAppSourceFiles(appDir);

  it("keeps inline style={{ occurrences in apps/web/app/** <= 15", () => {
    let count = 0;
    const found: Array<{ file: string; count: number }> = [];

    for (const file of files) {
      const content = fs.readFileSync(file, "utf-8");
      const matches = content.match(/style=\{\{/g);
      if (matches && matches.length > 0) {
        count += matches.length;
        found.push({ file: path.relative(appDir, file), count: matches.length });
      }
    }

    expect(count, `Found inline styles: ${JSON.stringify(found)}`).toBeLessThanOrEqual(15);
  });

  it("wraps every <table> in apps/web/app/** with TableWrap", () => {
    for (const file of files) {
      const content = fs.readFileSync(file, "utf-8");
      const tableMatches = content.match(/<table\b/g) ?? [];
      if (tableMatches.length === 0) continue;
      const wrapMatches = content.match(/<TableWrap\b/g) ?? [];
      expect(
        wrapMatches.length,
        `${path.relative(appDir, file)} has ${tableMatches.length} <table> but ${wrapMatches.length} <TableWrap>`,
      ).toBeGreaterThanOrEqual(tableMatches.length);
    }
  });
});
