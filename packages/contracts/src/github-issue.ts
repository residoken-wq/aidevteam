import { z } from "zod";
import { getEffectiveForbiddenPaths, type TaskContract } from "./task-contract";

export const ISSUE_TITLE_MAX_LENGTH = 256;
export const ISSUE_BODY_MAX_LENGTH = 60_000;
export const ZERO_WIDTH_SPACE = "\u200B";

export const CreateGithubIssueRequestSchema = z
  .object({
    repoId: z.number().int().positive(),
  })
  .strict();

export type CreateGithubIssueRequest = z.infer<typeof CreateGithubIssueRequestSchema>;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

const Utf8Encoder = (
  globalThis as unknown as { TextEncoder: new () => { encode(input: string): Uint8Array } }
).TextEncoder;

export function utf8ByteLength(input: string): number {
  return new Utf8Encoder().encode(input).length;
}

/** Pure-JS FIPS 180-4 SHA-256 hex digest so contracts stays free of node:* imports (safe in browser & Node). */
export function sha256Hex(input: string): string {
  const bytes = new Utf8Encoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}

/** Deterministic canonical JSON serialization with lexicographically sorted object keys. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const val = obj[key];
      if (val === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${canonicalJson(val)}`);
    }
    return `{${parts.join(",")}}`;
  }
  return "null";
}

/** SHA-256 hex digest of the canonical JSON representation of a task contract. */
export function canonicalContractSha256(contract: TaskContract | Record<string, unknown>): string {
  return sha256Hex(canonicalJson(contract));
}

/**
 * Neutralize untrusted Markdown/text before sending to GitHub:
 * - escape `<` and `>` so no raw HTML or HTML comments can be injected;
 * - insert a zero-width space after `@` so GitHub does not ping users/teams;
 * - insert a zero-width space after `#` before digits so `owner/repo#123` and `#123` do not auto-link.
 */
export function sanitizeUntrustedGithubMarkdown(input: string): string {
  return input
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/@(?!\u200B)/g, `@${ZERO_WIDTH_SPACE}`)
    .replace(/#(?!\u200B)(?=\d)/g, `#${ZERO_WIDTH_SPACE}`);
}

export interface IssueRenderTask {
  id: string;
  number: number;
  title: string;
}

export interface IssueRenderLinks {
  projectSlug: string;
  publicBaseUrl?: string;
  contractUrl?: string;
}

export interface RenderedGithubIssue {
  title: string;
  body: string;
}

export function truncateSafe(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  let end = maxLen;
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    // Avoid splitting a UTF-16 surrogate pair
    if (code >= 0xd800 && code <= 0xdbff) {
      end--;
    }
  }
  return text.slice(0, end);
}

/**
 * Shared `[<project-slug>#<number>] <title>` formatter capped at ISSUE_TITLE_MAX_LENGTH (256 chars).
 */
export function formatTaskBracketTitle(projectSlug: string, taskNumber: number, title: string): string {
  const clean = title.replace(/[\r\n\t]+/g, " ").trim();
  const rawTitle = clean.length > 0 ? `[${projectSlug}#${taskNumber}] ${clean}` : `[${projectSlug}#${taskNumber}]`;
  return rawTitle.length > ISSUE_TITLE_MAX_LENGTH
    ? `${truncateSafe(rawTitle, ISSUE_TITLE_MAX_LENGTH - 3)}...`
    : rawTitle;
}

/**
 * Pure function rendering a GitHub issue `{ title, body }` from a task and its approved contract.
 * Never embeds emails, secret_ref, user names, or session data.
 */
export function renderIssueFromContract(
  task: IssueRenderTask,
  contract: TaskContract,
  links: IssueRenderLinks,
): RenderedGithubIssue {
  const cleanTaskTitle = sanitizeUntrustedGithubMarkdown(task.title.replace(/[\r\n\t]+/g, " ").trim());
  const title = formatTaskBracketTitle(links.projectSlug, task.number, cleanTaskTitle);

  const contractPath = `/projects/${encodeURIComponent(links.projectSlug)}/tasks/${task.number}/contract`;
  const controlCenterUrl = links.contractUrl
    ? links.contractUrl
    : links.publicBaseUrl
      ? `${links.publicBaseUrl.replace(/\/+$/, "")}${contractPath}`
      : contractPath;

  const effectiveForbidden = getEffectiveForbiddenPaths(contract);

  const acLines = contract.acceptanceCriteria
    .map((ac) => {
      const cleanId = sanitizeUntrustedGithubMarkdown(ac.id.replace(/[\r\n]+/g, " ").trim());
      const cleanText = sanitizeUntrustedGithubMarkdown(ac.text.replace(/[\r\n]+/g, " ").trim());
      return `- [ ] ${cleanId}: ${cleanText}`;
    })
    .join("\n");

  const allowedLines =
    contract.allowedPaths.length > 0
      ? contract.allowedPaths.map((p) => `- \`${sanitizeUntrustedGithubMarkdown(p)}\``).join("\n")
      : "- (all repository files except forbidden paths)";

  const forbiddenLines = effectiveForbidden
    .map((p) => `- \`${sanitizeUntrustedGithubMarkdown(p)}\``)
    .join("\n");

  const outOfScopeLines =
    contract.outOfScope.length > 0
      ? contract.outOfScope
          .map((item) => `- ${sanitizeUntrustedGithubMarkdown(item.replace(/[\r\n]+/g, " ").trim())}`)
          .join("\n")
      : "- (none specified)";

  const sections: string[] = [
    `**Task ID:** \`${task.id}\``,
    `**Control Center:** ${controlCenterUrl}`,
    "",
    "## Objective",
    sanitizeUntrustedGithubMarkdown(contract.objective.trim()),
    "",
    "## Acceptance Criteria",
    acLines,
    "",
    "## Security Boundaries",
    "### Allowed Paths (`allowedPaths`)",
    allowedLines,
    "",
    "### Forbidden Paths (`forbiddenPaths` + mandatory denylist)",
    forbiddenLines,
    "",
    "### Out of Scope (`outOfScope`)",
    outOfScopeLines,
  ];

  if (contract.testCommands.length > 0) {
    sections.push(
      "",
      "### Test Commands (`testCommands`)",
      contract.testCommands
        .map((cmd) => `- \`${sanitizeUntrustedGithubMarkdown(JSON.stringify(cmd))}\``)
        .join("\n"),
    );
  }

  if (contract.notes && contract.notes.trim().length > 0) {
    sections.push("", "### Notes", sanitizeUntrustedGithubMarkdown(contract.notes.trim()));
  }

  const marker = `<!-- aidevteam:task:${task.id} -->`;
  const content = sections.join("\n");
  const fullBody = `${content}\n\n${marker}`;

  if (fullBody.length <= ISSUE_BODY_MAX_LENGTH) {
    return { title, body: fullBody };
  }

  const truncationSuffix = `\n\n...[truncated]\n\n${marker}`;
  const maxContentLen = Math.max(0, ISSUE_BODY_MAX_LENGTH - truncationSuffix.length);
  const body = `${truncateSafe(content, maxContentLen)}${truncationSuffix}`;
  return { title, body };
}
