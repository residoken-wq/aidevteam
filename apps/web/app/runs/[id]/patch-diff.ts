export type DiffLineKind = "add" | "del" | "hunk" | "header" | "context";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
}

/**
 * Classifies unified diff lines for CSS-only syntax coloring (no HTML injection).
 */
export function parseDiffLines(patch: string): DiffLine[] {
  if (!patch) return [];
  return patch.split("\n").map((text) => {
    if (
      text.startsWith("--- ") ||
      text.startsWith("+++ ") ||
      text.startsWith("diff --git ") ||
      text.startsWith("index ")
    ) {
      return { kind: "header", text };
    }
    if (text.startsWith("@@")) {
      return { kind: "hunk", text };
    }
    if (text.startsWith("+")) {
      return { kind: "add", text };
    }
    if (text.startsWith("-")) {
      return { kind: "del", text };
    }
    return { kind: "context", text };
  });
}

export function diffLineClass(kind: DiffLineKind): string {
  switch (kind) {
    case "add":
      return "diff-line diff-line-add";
    case "del":
      return "diff-line diff-line-del";
    case "hunk":
      return "diff-line diff-line-hunk";
    case "header":
      return "diff-line diff-line-header";
    default:
      return "diff-line";
  }
}

export function buildPatchFileName(runId: string, index: number): string {
  const safeId = runId.replace(/[^a-zA-Z0-9_-]/g, "");
  const n = Number.isInteger(index) && index > 0 ? index : 1;
  return `run-${safeId}-${n}.patch`;
}

export function isLongPatch(patch: string): boolean {
  return patch.length > 3000 || patch.split("\n").length > 40;
}
