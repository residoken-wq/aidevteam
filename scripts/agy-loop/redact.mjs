export const REDACTED = "[REDACTED]";

// eslint-disable-next-line no-control-regex
const ANSI_OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
// eslint-disable-next-line no-control-regex
const ANSI_CSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex
const ANSI_OTHER_RE = /\x1b[@-Z\\-_]/g;

const RULES = [
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  {
    re: /\b([a-z][a-z0-9+.-]*:\/\/[^:/\s@]+:)[^@\s/]+@/gi,
    replace: (_m, p1) => `${p1}${REDACTED}@`,
  },
  {
    re: /\b(Bearer|token|Basic)\s+[A-Za-z0-9._~+/-]{8,}=*/gi,
    replace: (_m, p1) => `${p1} ${REDACTED}`,
  },
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g },
  { re: /\bsk-ant-[A-Za-z0-9_-]{16,}/g },
  { re: /\bsk-[A-Za-z0-9_-]{20,}/g },
  { re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  {
    re: /\b(password|passwd|pwd|secret|client_secret|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key)(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi,
    replace: (_m, k, sep) => `${k}${sep}${REDACTED}`,
  },
  { re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { re: /(?<![\w-])\d{12}(?![\w-])/g },
  { re: /(?<![\w+-])(?:\+?84|0)(?:[\s.-]?\d){9,10}(?![\w-])/g },
];

const SENSITIVE_KEY_RE =
  /^(password|passwd|pwd|secret|client_secret|token|access_token|refresh_token|api_?key|authorization|cookie|set-cookie|private_?key|code_verifier|session_token)$/i;

export function stripAnsi(text) {
  return String(text ?? "")
    .replace(ANSI_OSC_RE, "")
    .replace(ANSI_CSI_RE, "")
    .replace(ANSI_OTHER_RE, "");
}

export function redactText(text, extraSecrets = []) {
  let out = String(text ?? "");
  for (const secret of extraSecrets) {
    if (typeof secret === "string" && secret.length > 0) {
      out = out.split(secret).join(REDACTED);
      const basicB64 = Buffer.from(`x-access-token:${secret}`, "utf8").toString("base64");
      out = out.split(basicB64).join(REDACTED);
    }
  }
  for (const rule of RULES) {
    out = out.replace(rule.re, (...args) => (rule.replace ? rule.replace(...args) : REDACTED));
  }
  return out;
}

export function redactDeep(value, extraSecrets = [], depth = 0, seen = new WeakSet()) {
  if (depth > 8) return "[Truncated]";
  if (typeof value === "string") return redactText(value, extraSecrets);
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item, extraSecrets, depth + 1, seen));
  }
  if (value instanceof Error) {
    return { name: value.name, message: redactText(value.message, extraSecrets) };
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SENSITIVE_KEY_RE.test(k)
      ? REDACTED
      : redactDeep(v, extraSecrets, depth + 1, seen);
  }
  return out;
}

/**
 * Escapes `@` so GitHub comments and PR bodies never ping/mention users.
 */
export function escapeMentions(text) {
  return String(text ?? "").replace(/@/g, "&#64;");
}

export function tailLines(text, maxLines = 200) {
  const lines = String(text ?? "").split(/\r?\n/);
  if (lines.length <= maxLines) return lines.join("\n");
  return lines.slice(lines.length - maxLines).join("\n");
}
